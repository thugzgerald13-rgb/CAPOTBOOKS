import React, { useState } from 'react';
import { printReportPage } from '../lib/reportPrint';
import { BookText, Plus, Settings, X, Check, Calendar, Printer, Search, FileDown } from 'lucide-react';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { JournalColumn, JournalEntry } from '../types';
import { cn, parseDateToISO, periodPreset } from '../lib/utils';
import { exportJournalToCsv, exportJournalToExcel } from '../lib/specialJournals';

export const DEFAULT_GJ_COLUMNS: JournalColumn[] = [
  { id: 'date', name: 'DATE', type: 'text', category: 'None', isSystem: true },
  { id: 'ref_no', name: 'JV / REF NO.', type: 'text', category: 'None', isSystem: true },
  { id: 'particulars', name: 'ACCOUNT TITLES & EXPLANATION', type: 'text', category: 'None', isSystem: true },
  { id: 'pr', name: 'PR (ACCT CODE)', type: 'text', category: 'None', isSystem: true },
  { id: 'debit', name: 'DEBIT', type: 'number', category: 'Dr', isSystem: true },
  { id: 'credit', name: 'CREDIT', type: 'number', category: 'Cr', isSystem: true },
];

/**
 * Checks whether a journal voucher represents a cash payment.
 * Cash payments belong in the Cash Disbursements Book, not the General Journal.
 */
function isCashPaymentVoucher(voucher: any): boolean {
  const lines = voucher.lines || [];
  return lines.some((line: any) => {
    const accountName = (line.accountName || '').toLowerCase();
    const isCashAccount = accountName.includes('cash');
    const isCredit = Number(line.credit || 0) > 0;
    return isCashAccount && isCredit;
  });
}

export function GeneralJournal() {
  const canExport = usePermission('export_data');
  const { currentClient, currentClientId, saveJournalColumns, saveJournalEntry, deleteJournalEntry, activeDevice } = useAccounting();

  const [isEditingHeaders, setIsEditingHeaders] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColCategory, setNewColCategory] = useState<'Dr' | 'Cr'>('Dr');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  if (!currentClient || !currentClientId) return null;

  const savedColumns = currentClient.gjColumns || [];
  const systemIds = new Set(DEFAULT_GJ_COLUMNS.map(c => c.id));
  const savedById = new Map(savedColumns.map(c => [c.id, c]));
  const columns: JournalColumn[] = [
    ...DEFAULT_GJ_COLUMNS.map(required => ({
      ...required,
      ...(savedById.has(required.id) ? { isSystem: true } : {}),
    })),
    ...savedColumns.filter(c => !systemIds.has(c.id)),
  ];

  // Derive BIR General Journal rows from non-cash Journal Vouchers:
  // - Debits listed first, Credits indented per Philippine accounting standard
  // - `PR (ACCT CODE)` holds the GL Account Code (`line.accountId`)
  // - `JV / REF NO.` holds the voucher number (`v.reference`)
  const vouchers = [...(currentClient.journalVouchers || [])].sort((a, b) =>
    String(a.date || '').localeCompare(String(b.date || '')) ||
    String(a.reference || '').localeCompare(String(b.reference || ''))
  );
  const gjColIds = new Set(columns.map(c => c.id));
  const derivedEntries: Array<JournalEntry & { _voucherId?: string; _memo?: string; _isCredit?: boolean }> = [];

  for (const v of vouchers) {
    if (isCashPaymentVoucher(v)) continue;
    const rawLines = [...(v.lines || [])];
    // Sort debit lines before credit lines within each voucher per BIR journal convention
    rawLines.sort((a, b) => (Number(b.debit || 0) > 0 ? 1 : 0) - (Number(a.debit || 0) > 0 ? 1 : 0));

    rawLines.forEach((line, idx) => {
      const isCredit = Number(line.credit || 0) > 0 && !(Number(line.debit || 0) > 0);
      const isLastLine = idx === rawLines.length - 1;
      const acctLabel = line.accountName || 'Account';
      const formattedParticulars = `${isCredit ? '    ' : ''}${acctLabel}${isLastLine && v.memo ? `  —  (${v.memo})` : ''}`;
      const values: Record<string, string> = {};
      if (gjColIds.has('date')) values['date'] = v.date || '';
      if (gjColIds.has('ref_no')) values['ref_no'] = v.reference || '';
      if (gjColIds.has('particulars')) values['particulars'] = formattedParticulars;
      if (gjColIds.has('pr')) values['pr'] = line.accountId || '';
      if (gjColIds.has('debit')) values['debit'] = line.debit > 0 ? Number(line.debit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
      if (gjColIds.has('credit')) values['credit'] = line.credit > 0 ? Number(line.credit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
      derivedEntries.push({
        id: `${v.id}__${line.id}`,
        values,
        _voucherId: v.id,
        _memo: v.memo,
        _isCredit: isCredit,
      });
    });
  }

  const entries = derivedEntries;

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

  const filteredGroupedDisplay: Array<{
    entry: (typeof entries)[number];
    isFirstInGroup: boolean;
    needsBlankRowBefore: boolean;
  }> = [];

  let filteredPrevGroupKey: string | null = null;
  const filteredSeenGroups = new Set<string>();

  filteredEntries.forEach(entry => {
    const groupKey = String(entry._voucherId || entry.values.ref_no || entry.id);
    const isFirstInGroup = !filteredSeenGroups.has(groupKey);
    const needsBlankRowBefore = isFirstInGroup && filteredPrevGroupKey !== null && filteredPrevGroupKey !== groupKey;
    if (isFirstInGroup) filteredSeenGroups.add(groupKey);
    filteredGroupedDisplay.push({ entry, isFirstInGroup, needsBlankRowBefore });
    filteredPrevGroupKey = groupKey;
  });

  const handleSaveColumns = async (newCols: JournalColumn[]) => {
    await saveJournalColumns(currentClientId, 'GJ', newCols);
  };

  const handleSaveEntries = async (newEntries: JournalEntry[]) => {
    const previousIds = new Set<string>(entries.map(e => String(e.id)));
    const nextIds = new Set<string>(newEntries.map(e => String(e.id)));
    for (const entry of newEntries) await saveJournalEntry(currentClientId, 'GJ', entry);
    for (const id of previousIds) {
      if (!nextIds.has(id)) await deleteJournalEntry(currentClientId, 'GJ', id);
    }
  };

  const addColumn = () => {
    if (!newColName) return;
    const newCol: JournalColumn = {
      id: `col_${crypto.randomUUID()}`,
      name: newColName,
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

  const updateEntry = (id: string, colId: string, val: string) => {
    const updated = entries.map(e => (e.id === id ? { ...e, values: { ...e.values, [colId]: val } } : e));
    void handleSaveEntries(updated);
  };

  const getTotals = (list: JournalEntry[] = entries) => {
    const t: Record<string, number> = {};
    columns.forEach(c => {
      if (c.type === 'number') {
        t[c.id] = list.reduce((sum, e) => {
          const val = parseFloat((e.values[c.id] || '').replace(/,/g, ''));
          return sum + (isNaN(val) ? 0 : val);
        }, 0);
      }
    });
    return t;
  };

  const totals = getTotals(filteredEntries);
  const totalDr = columns.filter(c => c.category === 'Dr').reduce((s, c) => s + (totals[c.id] || 0), 0);
  const totalCr = columns.filter(c => c.category === 'Cr').reduce((s, c) => s + (totals[c.id] || 0), 0);
  const isBalanced = Math.abs(totalDr - totalCr) < 0.01;

  type TableRow =
    | { kind: 'entry'; item: (typeof filteredGroupedDisplay)[number]; displayIdx: number }
    | { kind: 'blank'; key: string };

  const tableRows: TableRow[] = [];
  let entryCounter = 0;
  filteredGroupedDisplay.forEach(item => {
    if (item.needsBlankRowBefore) {
      tableRows.push({ kind: 'blank', key: `blank__${item.entry.id}` });
    }
    if (item.isFirstInGroup) entryCounter++;
    tableRows.push({ kind: 'entry', item, displayIdx: entryCounter });
  });

  const currentYear = String(new Date().getFullYear());
  const periodLabel = periodFrom || periodTo
    ? `${periodFrom || 'Beginning'} to ${periodTo || 'Present'}`
    : `All Recorded Periods (${currentYear})`;
  const lockPeriodKey = periodFrom && /^\d{4}-\d{2}/.test(periodFrom) ? periodFrom.slice(0, 7) : currentYear;

  const exportMeta = {
    client: currentClient,
    bookTitle: 'GENERAL JOURNAL',
    periodLabel,
  };

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title="General Journal"
        icon={<BookText />}
        actions={
          <div className="flex items-center gap-2 no-print">
            <button
              type="button"
              onClick={() => exportJournalToCsv(filteredEntries, columns, `general-journal-${lockPeriodKey}.csv`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR General Journal to CSV' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void exportJournalToExcel(filteredEntries, columns, `general-journal-${lockPeriodKey}.xlsx`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR General Journal to Excel (.xlsx)' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> Excel
            </button>
            <button
              type="button"
              onClick={() => printReportPage('General Journal', { subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
              title="Print General Journal"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        }
      />
      <div className="p-4 md:p-6 flex-1">
        <BirBookHeader
          client={currentClient}
          bookTitle="GENERAL JOURNAL"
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
              placeholder="Search JV #, account, code, or memo…"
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
            <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 tracking-wider hidden md:block">
              Synchronized from Journal Vouchers (non-cash)
            </span>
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
                  placeholder="e.g. Sub-account"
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
                disabled={!newColName}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1"
              >
                <Plus className="w-4 h-4" /> Add Column
              </button>
            </div>
          </div>
        )}

        {activeDevice === 'mobile' ? (
          <div className="flex flex-col gap-4">
            {filteredGroupedDisplay.map(({ entry, isFirstInGroup, needsBlankRowBefore }) => (
              <React.Fragment key={entry.id}>
                {needsBlankRowBefore && <div className="h-4" />}
                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 flex flex-col gap-3 relative shadow-sm">
                  <div className="flex justify-between items-center pb-2 border-b border-slate-200 dark:border-slate-700/60">
                    <span className="font-mono text-xs text-slate-600 dark:text-slate-300 font-extrabold bg-slate-200 dark:bg-slate-700 px-2 py-0.5 rounded">
                      {isFirstInGroup ? `JV: ${entry.values.ref_no || '—'}` : '  └ line'}
                    </span>
                    <span className="font-mono text-xs text-slate-500">PR: {entry.values.pr || '—'}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {columns.map(col => (
                      <div key={col.id} className="col-span-1">
                        <label className="block text-[10px] uppercase font-bold text-slate-400 mb-1">{col.name}</label>
                        <input
                          type="text"
                          readOnly
                          value={isFirstInGroup || (col.id !== 'date' && col.id !== 'ref_no') ? (entry.values[col.id] || '') : ''}
                          className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-xl px-2.5 py-1.5 text-xs outline-none text-slate-900 dark:text-white"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </React.Fragment>
            ))}
            {filteredEntries.length === 0 && (
              <div className="py-8">
                <EmptyState
                  compact
                  icon={<BookText className="w-7 h-7" />}
                  title="No General Journal entries yet"
                  description="Save a non-cash Journal Voucher to populate the General Journal. Cash payment vouchers are recorded in the Cash Disbursements Book."
                />
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto shadow-sm">
            <table className="w-full text-xs text-left whitespace-nowrap min-w-[780px]">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 uppercase tracking-wider font-bold border-b border-slate-200 dark:border-slate-700">
                  <th className="px-3 py-3 w-10 text-center">#</th>
                  {columns.map(col => (
                    <th key={col.id} className={cn('px-3 py-3', col.type === 'number' ? 'text-right' : 'text-left')}>
                      {col.name} {col.category !== 'None' ? `(${col.category})` : ''}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableRows.map(row => {
                  if (row.kind === 'blank') {
                    return (
                      <tr key={row.key} className="h-4 border-0">
                        <td colSpan={columns.length + 1} className="border-0"></td>
                      </tr>
                    );
                  }
                  const { entry, isFirstInGroup } = row.item;
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 group border-b border-slate-100 dark:border-slate-800/50">
                      <td className="px-3 py-2 text-center text-slate-400 font-mono">
                        {isFirstInGroup ? row.displayIdx : ''}
                      </td>
                      {columns.map(col => {
                        const shouldHideValue = !isFirstInGroup && (col.id === 'date' || col.id === 'ref_no');
                        const displayValue = shouldHideValue ? '' : (entry.values[col.id] || '');
                        return (
                          <td key={col.id} className="px-2 py-1">
                            <input
                              type="text"
                              readOnly
                              value={displayValue}
                              onChange={e => updateEntry(entry.id, col.id, e.target.value)}
                              className={cn(
                                'w-full bg-transparent border border-transparent rounded px-2 py-1.5 outline-none whitespace-pre',
                                col.type === 'number' ? 'text-right font-mono tabular-nums' : '',
                                col.id === 'pr' || col.id === 'ref_no' || col.id === 'date' ? 'font-mono' : '',
                                col.id === 'particulars' && entry._isCredit ? 'pl-6 text-slate-700 dark:text-slate-300' : ''
                              )}
                              placeholder={col.type === 'number' ? '0.00' : ''}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {filteredEntries.length === 0 && (
                  <tr>
                    <td colSpan={columns.length + 1} className="px-6 py-8 text-center text-slate-500">
                      No entries yet. Save a non-cash Journal Voucher to populate the General Journal. Cash payment vouchers are recorded in the Cash Disbursements Book.
                    </td>
                  </tr>
                )}
              </tbody>
              {filteredEntries.length > 0 && (
                <tfoot className="bg-slate-50 dark:bg-slate-800/80 font-bold border-t-2 border-slate-200 dark:border-slate-700">
                  <tr>
                    <td className="px-3 py-3 text-right" colSpan={columns.filter(c => c.type !== 'number').length + 1}>
                      Total
                    </td>
                    {columns.map(col => {
                      if (col.type === 'number') {
                        return (
                          <td key={col.id} className="px-3 py-3 text-right text-slate-800 dark:text-slate-200 font-mono tabular-nums text-[11px]">
                            {totals[col.id]?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                        );
                      }
                      return null;
                    })}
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
            <div className="flex items-center gap-3">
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
          </div>
        )}
      </div>
    </div>
  );
}
