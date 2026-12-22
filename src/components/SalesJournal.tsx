import React, { useEffect, useState } from 'react';
import { printReportPage } from '../lib/reportPrint';
import { Receipt, Plus, Trash2, Settings, X, Check, Calendar, Printer, FileDown, AlertTriangle, Search } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { JournalColumn, JournalEntry } from '../types';
import { cn, parseDateToISO, periodPreset } from '../lib/utils';
import { supabase } from '../lib/supabase';
import { crossFootValidation, exportJournalToCsv, exportJournalToExcel, isDateInLockedPeriod } from '../lib/specialJournals';

import { DEFAULT_SJ_COLUMNS } from '../lib/journalDefaults';
export { DEFAULT_SJ_COLUMNS };

export function SalesJournal() {
  const canDelete = usePermission('delete_transactions');
  const canExport = usePermission('export_data');

  const { currentClient, currentClientId, saveJournalColumns, saveJournalEntries, deleteJournalEntry } = useAccounting();

  const [isEditingHeaders, setIsEditingHeaders] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColCategory, setNewColCategory] = useState<'Dr' | 'Cr'>('Dr');
  const [journalSales, setJournalSales] = useState<any[]>([]);
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    let cancelled = false;

    const loadJournalSales = async () => {
      if (!currentClientId) {
        setJournalSales([]);
        return;
      }

      const { data, error } = await supabase
        .from('sales')
        .select('id,date,ref,buyer_tin,buyer_name,buyer_address,amount,vat_type,net_of_vat,output_tax,income_type,payment_type,withholding_option,wht_amount')
        .eq('client_id', currentClientId)
        .in('payment_type', ['Credit Card', 'On Account'])
        .order('date', { ascending: true });

      if (cancelled) return;
      if (error) {
        console.error('Failed to load Sales Journal source sales:', error);
        setJournalSales([]);
        return;
      }
      setJournalSales(data || []);
    };

    void loadJournalSales();
    return () => {
      cancelled = true;
    };
  }, [currentClientId, currentClient?.sales?.length]);

  if (!currentClient || !currentClientId) return null;

  const savedColumns = currentClient.sjColumns || [];
  const requiredIds = new Set(DEFAULT_SJ_COLUMNS.map(col => col.id));
  const legacyMergedIds = new Set(['exempt_zero_rated', 'exempt']);

  // Enforce BIR RR 16-2005 Sec. 4.113-3 required Sales Journal columns first
  // (separate VATable, VAT-Exempt, Zero-Rated, Output VAT, and CWT 2307).
  const columns = [
    ...DEFAULT_SJ_COLUMNS.map(required => {
      const existing = savedColumns.find(col => col.id === required.id);
      return existing
        ? { ...required, name: required.name, type: required.type, category: required.category, isSystem: true }
        : required;
    }),
    ...savedColumns.filter(col => !requiredIds.has(col.id) && !legacyMergedIds.has(col.id)),
  ];

  // Fallback to hydrated client.sales if Supabase query has not returned yet
  const rawSalesRows = journalSales.length
    ? journalSales
    : (currentClient.sales || []).filter((s: any) => s.paymentType === 'Credit Card' || s.paymentType === 'On Account');

  const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const autoEntries: JournalEntry[] = rawSalesRows.map((sale: any) => {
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
    const netReceivable = gross - wht;
    const paymentType = String(sale.payment_type ?? sale.paymentType ?? '');
    const nz = (v: number) => Math.abs(v) >= 0.005;

    const values: Record<string, any> = {
      date: sale.date || '',
      invoice_no: sale.ref || '',
      customer_tin: sale.buyer_tin ?? sale.buyerTin ?? '',
      customer_name: sale.buyer_name ?? sale.buyerName ?? '',
      customer_address: sale.buyer_address ?? sale.buyerAddress ?? '',
      account_title: sale.income_type ?? sale.incomeType ?? 'Sales',
      accounts_receivable: paymentType === 'On Account' && nz(netReceivable) ? fmt(netReceivable) : '',
      credit_card: paymentType === 'Credit Card' && nz(netReceivable) ? fmt(netReceivable) : '',
      cwt: nz(wht) ? fmt(wht) : '',
      net_of_vat: isVatable && nz(net) ? fmt(net) : '',
      vat_exempt: isExempt && nz(gross) ? fmt(gross) : '',
      zero_rated: isZeroRated && nz(gross) ? fmt(gross) : '',
      output_vat: isVatable && nz(vat) ? fmt(vat) : '',
    };

    return {
      id: `sale_${sale.id}`,
      values,
      auto: true,
    };
  });

  const manualEntries = (currentClient.sjEntries || []).filter((entry: any) => !entry.auto);
  const entries = [...autoEntries, ...manualEntries];

  const getEntryValue = (entry: JournalEntry, colId: string): string => {
    const v = entry.values || {};
    if (colId === 'vat_exempt') {
      if (v.vat_exempt !== undefined && v.vat_exempt !== '') return String(v.vat_exempt);
      if (v.exempt !== undefined && v.exempt !== '') return String(v.exempt);
      // Legacy combined exempt_zero_rated fallback when zero_rated isn't set
      if (!v.zero_rated && v.exempt_zero_rated !== undefined && v.exempt_zero_rated !== '') {
        return String(v.exempt_zero_rated);
      }
    }
    return String(v[colId] ?? '');
  };

  const filteredEntries = (periodFrom || periodTo || searchTerm)
    ? entries.filter(e => {
        const d = parseDateToISO(e.values?.date ?? (e as any).date);
        if (periodFrom && d && d < periodFrom) return false;
        if (periodTo && d && d > periodTo) return false;
        if (searchTerm) {
          const haystack = columns.map(c => getEntryValue(e, c.id)).join(' ').toLowerCase();
          if (!haystack.includes(searchTerm.toLowerCase())) return false;
        }
        return true;
      })
    : entries;

  const handleSaveColumns = async (newCols: JournalColumn[]) => {
    try {
      await saveJournalColumns(currentClientId, 'SJ', newCols);
    } catch (error) {
      console.error('Failed to save Sales Journal columns:', error);
    }
  };

  const handleSaveEntries = async (newEntries: JournalEntry[]) => {
    try {
      await saveJournalEntries(currentClientId, 'SJ', newEntries);
    } catch (error) {
      console.error('Failed to save Sales Journal entries:', error);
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
    void handleSaveColumns([...columns, newCol]);
    setNewColName('');
  };

  const removeColumn = (id: string) => {
    if (confirm('Are you sure you want to remove this column? Data in this column for existing entries may be lost.')) {
      void handleSaveColumns(columns.filter(c => c.id !== id));
    }
  };

  const addEntry = () => {
    const newEntry: JournalEntry = {
      id: crypto.randomUUID(),
      values: { date: new Date().toISOString().slice(0, 10) },
    };
    if (isDateInLockedPeriod(currentClientId, newEntry.values.date)) {
      alert('Cannot add entry: current period is locked under RR No. 9-2009.');
      return;
    }
    void handleSaveEntries([...manualEntries, newEntry]);
  };

  const updateEntry = (id: string, colId: string, val: string) => {
    const target = manualEntries.find(e => e.id === id);
    const checkDate = colId === 'date' ? parseDateToISO(val) : parseDateToISO(target?.values?.date);
    if (checkDate && isDateInLockedPeriod(currentClientId, checkDate)) {
      alert(`Cannot modify entry in locked period (${checkDate.slice(0, 7)}).`);
      return;
    }
    const updated = manualEntries.map(entry =>
      entry.id === id ? { ...entry, values: { ...entry.values, [colId]: val } } : entry
    );
    void handleSaveEntries(updated);
  };

  const deleteEntry = async (id: string) => {
    const target = manualEntries.find(e => e.id === id);
    const d = parseDateToISO(target?.values?.date);
    if (d && isDateInLockedPeriod(currentClientId, d)) {
      alert(`Cannot delete entry in locked period (${d.slice(0, 7)}).`);
      return;
    }
    try {
      await deleteJournalEntry(currentClientId, 'SJ', id);
    } catch (error) {
      console.error('Failed to delete Sales Journal entry:', error);
    }
  };

  const cf = crossFootValidation(filteredEntries, columns, (e, c) => getEntryValue(e, c.id));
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
    bookTitle: 'SUBSIDIARY SALES JOURNAL',
    periodLabel,
    getValue: (e: JournalEntry, c: { id: string }) => getEntryValue(e, c.id),
  };

  const firstNumIdx = columns.findIndex(c => c.type === 'number');
  const labelSpan = 1 + (firstNumIdx < 0 ? columns.length : firstNumIdx);
  const tailColumns = firstNumIdx < 0 ? [] : columns.slice(firstNumIdx);

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title="Subsidiary Sales Journal"
        icon={<Receipt />}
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
              onClick={() => exportJournalToCsv(filteredEntries, columns, `sales-journal-${lockPeriodKey}.csv`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR Sales Journal to CSV' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void exportJournalToExcel(filteredEntries, columns, `sales-journal-${lockPeriodKey}.xlsx`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR Sales Journal to Excel' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> Excel
            </button>
            <button
              type="button"
              onClick={() => printReportPage('Subsidiary Sales Journal', { orientation: 'landscape', subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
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
          bookTitle="SUBSIDIARY SALES JOURNAL"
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
              placeholder="Search customer, TIN, or invoice…"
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
            <h4 className="text-sm font-bold text-slate-700 dark:text-slate-300 mb-4">Manage Sales Journal Columns</h4>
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
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">New Column Name</label>
                <input
                  type="text"
                  value={newColName}
                  onChange={e => setNewColName(e.target.value)}
                  className="form-input text-sm py-1.5"
                  placeholder="e.g. Sales Discount"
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

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto shadow-sm">
          <table className="w-full text-xs text-left whitespace-nowrap min-w-[1400px]">
            <thead>
              <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 uppercase tracking-wider font-bold border-b border-slate-200 dark:border-slate-700">
                <th className="px-3 py-3 w-10 text-center">#</th>
                {columns.map(col => (
                  <th key={col.id} className={cn('px-3 py-3', col.type === 'number' ? 'text-right' : 'text-left')}>
                    {col.name} {col.category !== 'None' ? `(${col.category})` : ''}
                  </th>
                ))}
                <th className="px-3 py-3 w-10 text-center no-print">Action</th>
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
                        value={getEntryValue(entry, col.id)}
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
                            updateEntry(
                              entry.id,
                              col.id,
                              parseFloat(raw).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                            );
                          }
                        }}
                        className={cn(
                          'w-full bg-transparent border border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 rounded px-2 py-1.5 transition-all outline-none',
                          col.type === 'number' ? 'text-right font-mono tabular-nums' : '',
                          col.id === 'customer_tin' || col.id === 'invoice_no' || col.id === 'date' ? 'font-mono' : '',
                          (entry as any).auto ? 'cursor-default' : ''
                        )}
                        placeholder={col.type === 'number' ? '0.00' : ''}
                      />
                    </td>
                  ))}
                  <td className="px-3 py-2 text-center no-print">
                    {!(entry as any).auto && (
                      <button
                        onClick={() => void deleteEntry(entry.id)}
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
                  <td colSpan={columns.length + 2} className="px-6 py-10 text-center text-slate-500 dark:text-slate-400">
                    No Subsidiary Sales Journal entries yet (records On Account &amp; Credit Card sales per RR 16-2005).
                  </td>
                </tr>
              )}
            </tbody>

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
                <td className="no-print" />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="no-print print:hidden mt-4 flex flex-wrap justify-between items-center gap-4 bg-slate-100 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
          <div className="flex gap-8">
            <div>
              <p className="text-xs text-slate-500 font-bold mb-1 uppercase tracking-wider">Total Debits</p>
              <p className="text-lg font-black text-slate-800 dark:text-slate-200 font-mono tabular-nums">
                ₱{totalDr.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </p>
            </div>
            <div className="w-px bg-slate-300 dark:bg-slate-600" />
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
                <X className="w-5 h-5" />
                Out of Balance: ₱{Math.abs(totalDr - totalCr).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
