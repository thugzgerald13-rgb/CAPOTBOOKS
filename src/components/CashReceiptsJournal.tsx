import React, { useEffect, useState } from 'react';
import { printReportPage } from '../lib/reportPrint';
import { Wallet, Plus, Trash2, Settings, X, Check, Calendar, Printer, FileDown, AlertTriangle, Search } from 'lucide-react';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { JournalColumn, CashReceipt } from '../types';
import { cn, parseDateToISO, periodPreset } from '../lib/utils';
import { supabase } from '../lib/supabase';
import { crossFootValidation, exportJournalToCsv, exportJournalToExcel, isDateInLockedPeriod } from '../lib/specialJournals';

import { DEFAULT_CRJ_COLUMNS } from '../lib/journalDefaults';
export { DEFAULT_CRJ_COLUMNS };

export function CashReceiptsJournal() {
  const canDelete = usePermission('delete_transactions');
  const canExport = usePermission('export_data');

  const { currentClient, currentClientId, saveJournalColumns, saveJournalEntry, deleteJournalEntry, activeDevice } = useAccounting();

  const [isEditingHeaders, setIsEditingHeaders] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColCategory, setNewColCategory] = useState<'Dr' | 'Cr'>('Dr');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [incomeRows, setIncomeRows] = useState<any[]>([]);

  useEffect(() => {
    let cancelled = false;
    const loadIncomeForCRJ = async () => {
      if (!currentClientId) {
        setIncomeRows([]);
        return;
      }

      const { data, error } = await supabase
        .from('sales')
        .select('id,date,ref,payment_type,buyer_tin,buyer_name,buyer_address,vat_type,amount,net_of_vat,output_tax,income_type,description,withholding_option,wht_amount')
        .eq('client_id', currentClientId)
        .not('payment_type', 'in', '(Credit Card,On Account)')
        .order('date', { ascending: true });

      if (cancelled) return;
      if (error) {
        console.error('Failed to load Income History for Cash Receipts Journal:', error);
        setIncomeRows([]);
        return;
      }
      setIncomeRows(data || []);
    };

    void loadIncomeForCRJ();
    return () => {
      cancelled = true;
    };
  }, [currentClientId, currentClient?.sales?.length]);

  if (!currentClient || !currentClientId) return null;

  const savedColumns = currentClient.crjColumns || [];
  const requiredIds = new Set(DEFAULT_CRJ_COLUMNS.map(c => c.id));
  const customColumns = savedColumns.filter(c => !requiredIds.has(c.id));

  // Enforce BIR RR 16-2005 / EOPT required Cash Receipts Journal system columns
  const columns: JournalColumn[] = [
    ...DEFAULT_CRJ_COLUMNS.map(required => {
      const existing = savedColumns.find(c => c.id === required.id);
      return existing ? { ...required, isSystem: true } : required;
    }),
    ...customColumns,
  ];

  const manualEntries = (currentClient.crjEntries || []).filter((entry: any) => !entry.auto);
  const fmtAmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Fallback to hydrated client.sales when Supabase query is empty/offline
  const rawCashSales = incomeRows.length
    ? incomeRows
    : (currentClient.sales || []).filter((s: any) => s.paymentType !== 'Credit Card' && s.paymentType !== 'On Account');

  const autoEntries: CashReceipt[] = rawCashSales.map((sale: any) => {
    const gross = Number(sale.amount) || 0;
    const vatType = String(sale.vat_type ?? sale.vatType ?? '');
    const isExempt = vatType === 'VAT Exempt' || vatType === 'Non-VAT';
    const isZeroRated = vatType === 'Zero-Rated';
    const isAdvances = vatType === 'Advances';
    const isVatable = !isExempt && !isZeroRated && !isAdvances;
    const net = Number(sale.net_of_vat ?? sale.netOfVat ?? gross) || 0;
    const vat = Number(sale.output_tax ?? sale.outputTax ?? 0) || 0;
    const wht = (sale.withholding_option === 'with' || sale.withholdingOption === 'with')
      ? (Number(sale.wht_amount ?? sale.whtAmount ?? 0) || 0)
      : 0;
    const netCash = gross - wht;
    const nz = (v: number) => Math.abs(v) >= 0.005;

    const values: Record<string, string> = {
      date: sale.date || '',
      reference: sale.ref || '',
      payor: sale.buyer_name ?? sale.buyerName ?? '',
      post_ref: sale.buyer_tin ?? sale.buyerTin ?? '',
      description: sale.income_type ?? sale.incomeType ?? sale.description ?? sale.desc ?? 'Sales',
      cash: nz(netCash) ? fmtAmt(netCash) : '',
      cwt: nz(wht) ? fmtAmt(wht) : '',
      sales_disc: '',
      ar: '',
      sales: isVatable && nz(net) ? fmtAmt(net) : '',
      vat_exempt_sales: isExempt && nz(gross) ? fmtAmt(gross) : '',
      zero_rated_sales: isZeroRated && nz(gross) ? fmtAmt(gross) : '',
      output_vat: isVatable && nz(vat) ? fmtAmt(vat) : '',
      sundry: isAdvances && nz(gross) ? fmtAmt(gross) : '',
    };
    return { id: `income_${sale.id}`, values, auto: true } as CashReceipt;
  });

  // Also synthesize A/R collections from Paid Billing Invoices that were not yet
  // recorded as a `billing-payment-*` CRJ entry
  const manualIds = new Set(manualEntries.map(e => String(e.id)));
  const billingCollectionEntries: CashReceipt[] = (currentClient.billingInvoices || [])
    .filter(inv => (inv.status === 'Paid' || inv.status === 'Partial') && inv.paymentType && inv.paymentType !== 'On Account')
    .flatMap((inv): CashReceipt[] => {
      if (Array.isArray(inv.payments) && inv.payments.length > 0) {
        return inv.payments
          .filter(p => !manualIds.has(`billing-payment-${inv.id}-${p.id}`) && !manualIds.has(`billing-payment-${inv.id}`))
          .map(p => ({
            id: `auto-billing-payment-${inv.id}-${p.id}`,
            auto: true,
            values: {
              date: p.date || inv.datePaid || inv.date,
              reference: p.reference ? `${p.reference} (${inv.invoiceNo})` : inv.invoiceNo,
              payor: inv.customerName || '',
              post_ref: inv.customerTin || '',
              description: `Collection of Accounts Receivable — ${p.paymentType || inv.paymentType}`,
              cash: fmtAmt(Number(p.amount) || 0),
              cwt: '',
              sales_disc: '',
              ar: fmtAmt(Number(p.amount) || 0),
              sales: '',
              vat_exempt_sales: '',
              zero_rated_sales: '',
              output_vat: '',
              sundry: '',
            },
          }));
      }
      if (manualIds.has(`billing-payment-${inv.id}`)) return [];
      const paidAmt = Number(inv.amountPaid ?? inv.amount ?? 0);
      if (paidAmt <= 0) return [];
      return [
        {
          id: `auto-billing-payment-${inv.id}`,
          auto: true,
          values: {
            date: inv.datePaid || inv.date,
            reference: inv.invoiceNo || '',
            payor: inv.customerName || '',
            post_ref: inv.customerTin || '',
            description: `Collection of Accounts Receivable — ${inv.paymentType}`,
            cash: fmtAmt(paidAmt),
            cwt: '',
            sales_disc: '',
            ar: fmtAmt(paidAmt),
            sales: '',
            vat_exempt_sales: '',
            zero_rated_sales: '',
            output_vat: '',
            sundry: '',
          },
        },
      ];
    });

  const entries: CashReceipt[] = [...autoEntries, ...billingCollectionEntries, ...manualEntries];

  const filteredEntries = (periodFrom || periodTo || searchTerm)
    ? entries.filter(e => {
        const d = parseDateToISO(e.values?.date);
        if (periodFrom && d && d < periodFrom) return false;
        if (periodTo && d && d > periodTo) return false;
        if (searchTerm) {
          const haystack = Object.values(e.values || {}).join(' ').toLowerCase();
          if (!haystack.includes(searchTerm.toLowerCase())) return false;
        }
        return true;
      })
    : entries;

  const handleSaveColumns = (newCols: JournalColumn[]) => {
    void saveJournalColumns(currentClientId, 'CRJ', newCols);
  };

  const handleSaveEntries = (newEntries: CashReceipt[]) => {
    const manualNext = newEntries.filter(e => !(e as any).auto);
    const previous = new Map(manualEntries.map(e => [String(e.id), e]));
    const next = new Map(manualNext.map(e => [String(e.id), e]));
    for (const e of manualNext) {
      const old = previous.get(String(e.id));
      if (!old || JSON.stringify(old) !== JSON.stringify(e)) void saveJournalEntry(currentClientId, 'CRJ', e);
    }
    for (const e of manualEntries) {
      if (!next.has(String(e.id))) void deleteJournalEntry(currentClientId, 'CRJ', String(e.id));
    }
  };

  const addColumn = () => {
    if (!newColName.trim()) return;
    const newCol: JournalColumn = {
      id: `col_${crypto.randomUUID()}`,
      name: newColName.trim(),
      type: 'number',
      category: newColCategory,
      isSystem: false,
    };
    handleSaveColumns([...columns, newCol]);
    setNewColName('');
  };

  const removeColumn = (id: string) => {
    if (confirm('Are you sure you want to remove this column? Data in this column for existing entries may be lost.')) {
      handleSaveColumns(columns.filter(c => c.id !== id));
    }
  };

  const addEntry = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (isDateInLockedPeriod(currentClientId, today)) {
      alert('Cannot add entry: current period is locked under RR No. 9-2009.');
      return;
    }
    const newEntry: CashReceipt = {
      id: crypto.randomUUID(),
      values: { date: today },
    };
    handleSaveEntries([...manualEntries, newEntry]);
  };

  const updateEntry = (id: string, colId: string, val: string) => {
    const target = manualEntries.find(e => e.id === id);
    if (!target) return;
    const checkDate = colId === 'date' ? parseDateToISO(val) : parseDateToISO(target.values?.date);
    if (checkDate && isDateInLockedPeriod(currentClientId, checkDate)) {
      alert(`Cannot modify entry in locked period (${checkDate.slice(0, 7)}).`);
      return;
    }
    const updated = manualEntries.map(e => (e.id === id ? { ...e, values: { ...e.values, [colId]: val } } : e));
    handleSaveEntries(updated);
  };

  const deleteEntry = (id: string) => {
    const target = manualEntries.find(e => e.id === id);
    const d = parseDateToISO(target?.values?.date);
    if (d && isDateInLockedPeriod(currentClientId, d)) {
      alert(`Cannot delete entry in locked period (${d.slice(0, 7)}).`);
      return;
    }
    handleSaveEntries(manualEntries.filter(e => e.id !== id));
  };

  const cf = crossFootValidation(filteredEntries, columns);
  const totals = cf.columnTotals;
  const totalDr = cf.debitTotal;
  const totalCr = cf.creditTotal;
  const isBalanced = cf.balanced;

  const currentYear = String(new Date().getFullYear());
  const periodLabel = periodFrom || periodTo
    ? `${periodFrom || 'Beginning'} to ${periodTo || 'Present'}`
    : `All Recorded Periods (${currentYear})`;
  const lockPeriodKey = periodFrom && /^\d{4}-\d{2}/.test(periodFrom) ? periodFrom.slice(0, 7) : currentYear;

  const exportMeta = {
    client: currentClient,
    bookTitle: 'CASH RECEIPTS JOURNAL',
    periodLabel,
  };

  const firstNumIdx = columns.findIndex(c => c.type === 'number');
  const labelSpan = 1 + (firstNumIdx < 0 ? columns.length : firstNumIdx);
  const tailColumns = firstNumIdx < 0 ? [] : columns.slice(firstNumIdx);

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title="Cash Receipts Journal"
        icon={<Wallet />}
        actions={
          <div className="flex flex-wrap items-center gap-2 no-print">
            <button
              type="button"
              onClick={addEntry}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 transition-colors"
            >
              <Plus className="w-4 h-4" /> Manual Row
            </button>
            <button
              type="button"
              onClick={() => exportJournalToCsv(filteredEntries, columns, `cash-receipts-journal-${lockPeriodKey}.csv`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR Cash Receipts Journal to CSV' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void exportJournalToExcel(filteredEntries, columns, `cash-receipts-journal-${lockPeriodKey}.xlsx`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR Cash Receipts Journal to Excel' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> Excel
            </button>
            <button
              type="button"
              onClick={() => printReportPage('Cash Receipts Journal', { orientation: 'landscape', subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
              title="Print Cash Receipts Journal"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        }
      />

      {!isBalanced && filteredEntries.length > 0 && (
        <div className="mx-4 md:mx-6 mt-2 no-print rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-4 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            <strong>Cross-foot warning:</strong> Debits (₱{totalDr.toLocaleString('en-US', { minimumFractionDigits: 2 })}) ≠ Credits (₱{totalCr.toLocaleString('en-US', { minimumFractionDigits: 2 })}). Difference: ₱{Math.abs(cf.difference).toLocaleString('en-US', { minimumFractionDigits: 2 })}.
          </span>
        </div>
      )}

      <div className="p-4 md:p-6 flex-1">
        <BirBookHeader
          client={currentClient}
          bookTitle="CASH RECEIPTS JOURNAL"
          periodLabel={periodLabel}
          lockPeriodKey={lockPeriodKey}
        />

        <div className="no-print flex flex-wrap items-center gap-3 mb-6 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
            <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span className="text-xs font-bold uppercase tracking-wider">Period</span>
          </div>
          <input
            type="date"
            value={periodFrom}
            onChange={e => setPeriodFrom(e.target.value)}
            className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-blue-500 text-slate-900 dark:text-white"
          />
          <span className="text-slate-400 text-xs font-semibold">to</span>
          <input
            type="date"
            value={periodTo}
            onChange={e => setPeriodTo(e.target.value)}
            className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-blue-500 text-slate-900 dark:text-white"
          />
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="Search payor, TIN, or OR/Invoice…"
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-lg outline-none focus:border-blue-500 text-slate-900 dark:text-white"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(['this-month', 'last-month', 'this-quarter', 'this-year'] as const).map(p => (
              <button
                key={p}
                onClick={() => {
                  const [f, t] = periodPreset(p);
                  setPeriodFrom(f);
                  setPeriodTo(t);
                }}
                className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-blue-900/20 dark:hover:text-blue-400 transition-colors capitalize"
              >
                {p.replace('-', ' ')}
              </button>
            ))}
            {(periodFrom || periodTo) && (
              <button
                onClick={() => {
                  setPeriodFrom('');
                  setPeriodTo('');
                }}
                className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/50 text-rose-600 dark:text-rose-400 hover:bg-rose-100 transition-colors flex items-center gap-1"
              >
                <X className="w-3 h-3" /> Clear
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={() => setIsEditingHeaders(!isEditingHeaders)}
              className={cn(
                'p-2 rounded-lg transition-colors',
                isEditingHeaders
                  ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              )}
              title="Customize Columns"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isEditingHeaders && (
          <div className="no-print mb-6 p-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700">
            <h4 className="text-sm font-bold text-slate-700 dark:text-slate-300 mb-4">Manage Custom Columns</h4>
            <div className="flex flex-wrap gap-2 mb-4">
              {columns.map(col => (
                <div
                  key={col.id}
                  className={cn(
                    'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold border',
                    col.isSystem
                      ? 'bg-white dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'
                      : 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800'
                  )}
                >
                  <span>
                    {col.name} {col.category !== 'None' ? `(${col.category})` : ''}
                  </span>
                  {!col.isSystem && (
                    <button onClick={() => removeColumn(col.id)} className="text-rose-400 hover:text-rose-600">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-end gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">New Column Name</label>
                <input
                  type="text"
                  value={newColName}
                  onChange={e => setNewColName(e.target.value)}
                  className="form-input text-sm py-1.5"
                  placeholder="e.g. Service Income"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">Dr/Cr</label>
                <select
                  value={newColCategory}
                  onChange={e => setNewColCategory(e.target.value as 'Dr' | 'Cr')}
                  className="form-input text-sm py-1.5"
                >
                  <option value="Dr">Debit (Dr)</option>
                  <option value="Cr">Credit (Cr)</option>
                </select>
              </div>
              <button
                onClick={addColumn}
                disabled={!newColName.trim()}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1"
              >
                <Plus className="w-4 h-4" /> Add Column
              </button>
            </div>
          </div>
        )}

        {activeDevice === 'mobile' ? (
          <div className="flex flex-col gap-4">
            {filteredEntries.map((entry, idx) => (
              <div key={entry.id} className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 flex flex-col gap-3 relative shadow-sm">
                <div className="flex justify-between items-center pb-2 border-b border-slate-200 dark:border-slate-700/60">
                  <span className="font-mono text-xs text-slate-500 font-extrabold bg-slate-200 dark:bg-slate-700 px-2 py-0.5 rounded">#{idx + 1}</span>
                  {!(entry as any).auto && (
                    <button
                      onClick={() => deleteEntry(entry.id)}
                      disabled={!canDelete}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg transition-colors text-xs flex items-center gap-1 font-bold disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {columns.map(col => (
                    <div key={col.id} className="col-span-1">
                      <label className="block text-[10px] uppercase font-bold text-slate-400 mb-1">{col.name}</label>
                      <input
                        type="text"
                        readOnly={Boolean((entry as any).auto)}
                        value={entry.values[col.id] || ''}
                        onChange={e => !(entry as any).auto && updateEntry(entry.id, col.id, e.target.value)}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-xl px-2.5 py-1.5 text-xs outline-none text-slate-900 dark:text-white"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {filteredEntries.length === 0 && (
              <div className="py-8">
                <EmptyState compact icon={<Wallet className="w-7 h-7" />} title="No Cash Receipts entries yet" description="Cash & e-wallet sales and A/R invoice collections automatically populate this BIR Cash Receipts Journal." />
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto shadow-sm">
            <table className="w-full text-xs text-left whitespace-nowrap min-w-[1450px]">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 uppercase tracking-wider font-bold border-b border-slate-200 dark:border-slate-700">
                  <th className="px-3 py-3 w-10 text-center">#</th>
                  {columns.map(col => (
                    <th key={col.id} className={cn('px-3 py-3', col.type === 'number' ? 'text-right' : 'text-left')}>
                      {col.name} {col.category !== 'None' ? `(${col.category})` : ''}
                    </th>
                  ))}
                  <th className="px-3 py-3 w-10 text-center no-print"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/50">
                {filteredEntries.map((entry, idx) => (
                  <tr key={entry.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 group">
                    <td className="px-3 py-2 text-center text-slate-400 font-mono">{idx + 1}</td>
                    {columns.map(col => (
                      <td key={col.id} className="px-2 py-1">
                        <input
                          type="text"
                          readOnly={Boolean((entry as any).auto)}
                          value={entry.values[col.id] || ''}
                          onChange={e => {
                            if ((entry as any).auto) return;
                            const val = e.target.value;
                            if (col.type === 'number') {
                              if (/^[0-9.,-]*$/.test(val)) updateEntry(entry.id, col.id, val);
                            } else {
                              updateEntry(entry.id, col.id, val);
                            }
                          }}
                          onBlur={e => {
                            if ((entry as any).auto || col.type !== 'number') return;
                            const raw = e.target.value.replace(/,/g, '');
                            if (raw && !isNaN(parseFloat(raw))) {
                              updateEntry(entry.id, col.id, parseFloat(raw).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
                            }
                          }}
                          className={cn(
                            'w-full bg-transparent border border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 rounded px-2 py-1.5 transition-all outline-none',
                            col.type === 'number' ? 'text-right font-mono tabular-nums' : '',
                            col.id === 'post_ref' || col.id === 'reference' || col.id === 'date' ? 'font-mono' : '',
                            (entry as any).auto ? 'cursor-default' : ''
                          )}
                          placeholder={col.type === 'number' ? '0.00' : ''}
                        />
                      </td>
                    ))}
                    <td className="px-3 py-2 text-center no-print">
                      {!(entry as any).auto && (
                        <button
                          onClick={() => deleteEntry(entry.id)}
                          disabled={!canDelete}
                          title={canDelete ? 'Delete entry' : 'Delete Transactions permission not granted'}
                          className="p-1.5 text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-md transition-colors disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredEntries.length === 0 && (
                  <tr>
                    <td colSpan={columns.length + 2} className="px-6 py-8 text-center text-slate-500">
                      No Cash Receipts Journal entries yet.
                    </td>
                  </tr>
                )}
              </tbody>
              {filteredEntries.length > 0 && (
                <tfoot className="bg-slate-50 dark:bg-slate-800/80 font-bold border-t-2 border-slate-200 dark:border-slate-700">
                  <tr>
                    <td className="px-3 py-3 text-right" colSpan={labelSpan}>
                      Total
                    </td>
                    {tailColumns.map(col => (
                      <td key={col.id} className="px-3 py-3 text-right text-slate-800 dark:text-slate-200 font-mono tabular-nums text-[11px]">
                        {col.type === 'number'
                          ? (totals[col.id] || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                          : ''}
                      </td>
                    ))}
                    <td className="no-print"></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}

        {filteredEntries.length > 0 && (
          <div className="no-print print:hidden mt-4 flex flex-wrap justify-between items-center gap-3 bg-slate-100 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
            <div className="flex gap-8">
              <div>
                <p className="text-xs text-slate-500 font-bold mb-1 uppercase tracking-wider">Total Debits</p>
                <p className="text-lg font-black text-slate-800 dark:text-slate-200 font-mono tabular-nums">
                  ₱{totalDr.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </div>
              <div className="w-px bg-slate-300 dark:bg-slate-600"></div>
              <div>
                <p className="text-xs text-slate-500 font-bold mb-1 uppercase tracking-wider">Total Credits</p>
                <p className="text-lg font-black text-slate-800 dark:text-slate-200 font-mono tabular-nums">
                  ₱{totalCr.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </div>
            </div>
            <div
              className={cn(
                'px-4 py-2 rounded-xl font-bold flex items-center gap-2',
                isBalanced
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                  : 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400'
              )}
            >
              {isBalanced ? (
                <>
                  <Check className="w-5 h-5" /> Balanced
                </>
              ) : (
                <>
                  <X className="w-5 h-5" /> Out of Balance: ₱{Math.abs(totalDr - totalCr).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
