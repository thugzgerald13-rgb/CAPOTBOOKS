import React, { useEffect, useState } from 'react';
import { printReportPage } from '../lib/reportPrint';
import { Wallet, Plus, Trash2, Settings, X, Check, Calendar, Printer, FileDown, AlertTriangle, Search } from 'lucide-react';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { JournalColumn, JournalEntry, CoaAccount } from '../types';
import { cn, parseDateToISO, periodPreset } from '../lib/utils';
import { crossFootValidation, exportJournalToCsv, exportJournalToExcel, isDateInLockedPeriod } from '../lib/specialJournals';

import {
  CDJ_CASH_ON_HAND_BANK_ID,
  CDJ_WHT_PAYABLE_ID,
  CDJ_SUNDRY_ACCOUNT_TITLE_ID,
  CDJ_SUNDRY_DEBIT_ID,
  CDJ_SUNDRY_CREDIT_ID,
  CDJ_SUNDRY_AMOUNT_ID,
  DEFAULT_CDJ_COLUMNS,
  getDefaultAccountsForIndustry,
} from '../lib/journalDefaults';
export {
  CDJ_CASH_ON_HAND_BANK_ID,
  CDJ_WHT_PAYABLE_ID,
  CDJ_SUNDRY_ACCOUNT_TITLE_ID,
  CDJ_SUNDRY_DEBIT_ID,
  CDJ_SUNDRY_CREDIT_ID,
  CDJ_SUNDRY_AMOUNT_ID,
  DEFAULT_CDJ_COLUMNS,
};

const MAX_CDJ_ACCOUNT_COLUMNS = 10;
const CDJ_ACCOUNT_PREFIX = 'cdj_coa_';

function accountColumnId(accountId: string) {
  return `${CDJ_ACCOUNT_PREFIX}${accountId}`;
}

function accountIdFromColumn(column: JournalColumn): string | undefined {
  return column.id.startsWith(CDJ_ACCOUNT_PREFIX) ? column.id.slice(CDJ_ACCOUNT_PREFIX.length) : undefined;
}

function getAllClientAccounts(client: any): CoaAccount[] {
  if (client?.accounts && client.accounts.length > 0) return client.accounts;
  return getDefaultAccountsForIndustry(
    client?.industry,
    client?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric'
  );
}

function getInputTaxAccount(accounts: CoaAccount[]): CoaAccount | undefined {
  const normalized = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return (
    accounts.find(a => normalized(a.name) === 'input tax') ||
    accounts.find(a => normalized(a.name) === 'vat input receivable') ||
    accounts.find(a => normalized(a.name) === 'input vat') ||
    accounts.find(a => normalized(a.name) === 'vat input')
  );
}

function getWithholdingTaxAccount(accounts: CoaAccount[]): CoaAccount | undefined {
  const normalized = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return (
    accounts.find(a => normalized(a.name) === 'withholding tax payable expanded') ||
    accounts.find(a => normalized(a.name) === 'expanded withholding tax payable') ||
    accounts.find(a => normalized(a.name) === 'withholding tax payable')
  );
}

function normalizeCdjColumns(columns: JournalColumn[] | undefined, accounts: CoaAccount[]): JournalColumn[] {
  // Base BIR columns: Date, CV/Check No., Invoice/Ref No., Payee/Supplier, Payee TIN, Cash on Hand/Bank (Cr), Expanded WHT Payable (Cr)
  const sundryIdx = DEFAULT_CDJ_COLUMNS.findIndex(c => c.id === CDJ_SUNDRY_ACCOUNT_TITLE_ID);
  const base = DEFAULT_CDJ_COLUMNS.slice(0, sundryIdx);
  const sundries = DEFAULT_CDJ_COLUMNS.slice(sundryIdx); // Sundry Account Title, Sundry Debit (Dr), Sundry Credit (Cr)

  const inputTaxAccount = getInputTaxAccount(accounts);
  const inputTaxColumn: JournalColumn | undefined = inputTaxAccount
    ? {
        id: accountColumnId(inputTaxAccount.id),
        name: inputTaxAccount.name,
        type: 'number',
        category: 'Dr',
        isSystem: true,
      }
    : undefined;

  if (!columns || columns.length === 0) {
    return inputTaxColumn ? [...base, inputTaxColumn, ...sundries] : [...base, ...sundries];
  }

  const accountCols: JournalColumn[] = [];
  const used = new Set<string>();
  const whtAccountId = getWithholdingTaxAccount(accounts)?.id;

  if (inputTaxAccount) {
    used.add(inputTaxAccount.id);
    accountCols.push(inputTaxColumn!);
  }

  columns.forEach(c => {
    const accountId = accountIdFromColumn(c);
    if (!accountId || accountId === whtAccountId || accountCols.filter(col => !col.isSystem).length >= MAX_CDJ_ACCOUNT_COLUMNS || used.has(accountId)) return;
    const account = accounts.find(a => a.id === accountId);
    if (!account) return;
    used.add(account.id);
    accountCols.push({
      id: accountColumnId(account.id),
      name: account.name,
      type: 'number',
      category: account.normalSide === 'credit' ? 'Cr' : 'Dr',
      isSystem: false,
    });
  });

  columns
    .filter(c => c.type === 'number' && !c.isSystem)
    .forEach(c => {
      if (accountCols.filter(col => !col.isSystem).length >= MAX_CDJ_ACCOUNT_COLUMNS) return;
      const match = accounts.find(
        a => a.id === c.id || a.name.trim().toLowerCase() === c.name.trim().toLowerCase()
      );
      if (!match || match.id === whtAccountId || used.has(match.id)) return;
      used.add(match.id);
      accountCols.push({
        id: accountColumnId(match.id),
        name: match.name,
        type: 'number',
        category: match.normalSide === 'credit' ? 'Cr' : 'Dr',
        isSystem: false,
      });
    });

  return [...base, ...accountCols, ...sundries];
}

function getDebitAllocation(entry: JournalEntry, columns: JournalColumn[], accounts: CoaAccount[]) {
  const values = entry.values || {};
  const title = String(values.account_title ?? values.accountTitle ?? values[CDJ_SUNDRY_ACCOUNT_TITLE_ID] ?? '').trim();
  const amountRaw = values.amount ?? values.debitAmount ?? values.debit_amount ?? values[CDJ_SUNDRY_DEBIT_ID] ?? '';
  const amount = Number(String(amountRaw).replace(/,/g, ''));
  if (!title || !Number.isFinite(amount) || amount <= 0) {
    return { title: '', amount: '' as string, matchedColumnId: undefined as string | undefined };
  }

  const normalizeAccountLabel = (s: string) =>
    String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const exact = accounts.find(a => a.id === title || normalizeAccountLabel(a.name) === normalizeAccountLabel(title));
  const account =
    exact ||
    accounts.find(a => {
      const t = new Set(normalizeAccountLabel(title).split(' ').filter(Boolean));
      const n = new Set(normalizeAccountLabel(a.name).split(' ').filter(Boolean));
      if (!t.size || !n.size) return false;
      let overlap = 0;
      t.forEach(token => {
        if (n.has(token)) overlap++;
      });
      return overlap > 0 && overlap === Math.min(t.size, n.size);
    });
  const fmt = amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!account) {
    return { title, amount: fmt, matchedColumnId: undefined };
  }

  const matched = columns.find(c => accountIdFromColumn(c) === account.id);
  return {
    title: account.name,
    amount: fmt,
    matchedColumnId: matched?.id,
  };
}

function getInputTaxValue(entry: JournalEntry): string {
  const values = entry.values || {};
  for (const candidate of [values.input_tax, values.inputTax, values['Input Tax']]) {
    if (candidate !== undefined && candidate !== null && String(candidate).trim() !== '') {
      const n = Number(String(candidate).replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) {
        return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
    }
  }
  return '';
}

function getWithholdingTaxValue(entry: JournalEntry): string {
  const values = entry.values || {};
  for (const candidate of [values[CDJ_WHT_PAYABLE_ID], values.wht, values.withholding_tax, values.whtAmount, values['Withholding Tax']]) {
    if (candidate !== undefined && candidate !== null && String(candidate).trim() !== '') {
      const n = Number(String(candidate).replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) {
        return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
    }
  }
  return '';
}

function getCreditedCashValue(entry: JournalEntry): string {
  const values = entry.values || {};
  for (const candidate of [values[CDJ_CASH_ON_HAND_BANK_ID], values.cash_on_hand_bank, values.cash, values.cashAmount, values.cash_amount]) {
    if (candidate !== undefined && candidate !== null && String(candidate).trim() !== '') {
      const n = Number(String(candidate).replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) {
        return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      return String(candidate);
    }
  }
  return '';
}

function getCdjDisplayValue(
  entry: JournalEntry,
  column: JournalColumn,
  columns: JournalColumn[],
  accounts: CoaAccount[],
  suppliers: Array<{ name?: string; tin?: string }>
): string {
  const values = entry.values || {};

  if (column.id === 'payee_tin') {
    if (values.payee_tin && String(values.payee_tin).trim()) return String(values.payee_tin);
    const payee = String(values.payee || '').trim().toLowerCase();
    if (payee) {
      const match = suppliers.find(s => String(s.name || '').trim().toLowerCase() === payee);
      if (match?.tin) return String(match.tin);
    }
    return '';
  }

  if (entry.auto) {
    if (column.id === CDJ_CASH_ON_HAND_BANK_ID) return getCreditedCashValue(entry);
    if (column.id === CDJ_WHT_PAYABLE_ID) return getWithholdingTaxValue(entry);

    const inputTaxAccount = getInputTaxAccount(accounts);
    if (inputTaxAccount && accountIdFromColumn(column) === inputTaxAccount.id) {
      return getInputTaxValue(entry);
    }

    const allocation = getDebitAllocation(entry, columns, accounts);
    const accountId = accountIdFromColumn(column);
    if (accountId && allocation.matchedColumnId === column.id) return allocation.amount;

    // With Expanded WHT Payable in its own dedicated Cr column, Sundry Debit
    // cleanly retains the unmatched expense debit so every disbursement cross-foots.
    if (column.id === CDJ_SUNDRY_ACCOUNT_TITLE_ID) {
      return allocation.matchedColumnId ? '' : allocation.title;
    }
    if (column.id === CDJ_SUNDRY_DEBIT_ID) {
      return allocation.matchedColumnId ? '' : allocation.amount;
    }
    if (column.id === CDJ_SUNDRY_CREDIT_ID) {
      return '';
    }
  } else {
    // Manual row backward-compatibility for legacy signed `sundry_amount`
    if (column.id === CDJ_SUNDRY_DEBIT_ID && !values[CDJ_SUNDRY_DEBIT_ID] && values[CDJ_SUNDRY_AMOUNT_ID]) {
      const n = parseFloat(String(values[CDJ_SUNDRY_AMOUNT_ID]).replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (column.id === CDJ_SUNDRY_CREDIT_ID && !values[CDJ_SUNDRY_CREDIT_ID] && values[CDJ_SUNDRY_AMOUNT_ID]) {
      const n = parseFloat(String(values[CDJ_SUNDRY_AMOUNT_ID]).replace(/,/g, ''));
      if (Number.isFinite(n) && n < 0) return Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (column.id === CDJ_WHT_PAYABLE_ID && !values[CDJ_WHT_PAYABLE_ID]) {
      return getWithholdingTaxValue(entry);
    }
  }

  return values[column.id] === undefined || values[column.id] === null ? '' : String(values[column.id]);
}

export function CashDisbursementsJournal() {
  const canDelete = usePermission('delete_transactions');
  const canExport = usePermission('export_data');

  const { currentClient, currentClientId, saveJournalColumn, saveJournalColumns, deleteJournalColumn, saveJournalEntry, deleteJournalEntry, activeDevice } = useAccounting();

  const [isEditingHeaders, setIsEditingHeaders] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [localColumns, setLocalColumns] = useState<JournalColumn[] | null>(null);
  const [localEntries, setLocalEntries] = useState<JournalEntry[] | null>(null);
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    setLocalColumns(null);
    setLocalEntries(null);
  }, [currentClientId]);

  const accounts = getAllClientAccounts(currentClient);
  const visibleAccounts = accounts.filter(a => !a.hidden);
  const suppliers = currentClient?.tinLibrary?.suppliers || [];
  const rawColumns = currentClient?.cdjColumns;
  const columns = localColumns || normalizeCdjColumns(rawColumns, accounts);
  const entries = localEntries || currentClient?.cdjEntries || [];

  // One-time non-looping column normalization on client switch
  const migrationClientRef = React.useRef<string | null>(null);
  useEffect(() => {
    if (!currentClient || !currentClientId) return;
    if (migrationClientRef.current === currentClientId) return;
    migrationClientRef.current = currentClientId;

    const raw = currentClient.cdjColumns || [];
    const normalized = normalizeCdjColumns(raw, accounts);
    if (JSON.stringify(raw) === JSON.stringify(normalized)) return;
    void saveJournalColumns('CDJ', normalized);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentClientId]);

  if (!currentClient || !currentClientId) return null;

  const filteredEntries = (periodFrom || periodTo || searchTerm)
    ? entries.filter(e => {
        const d = parseDateToISO(e.values?.date);
        if (periodFrom && d && d < periodFrom) return false;
        if (periodTo && d && d > periodTo) return false;
        if (searchTerm) {
          const haystack = columns.map(c => getCdjDisplayValue(e, c, columns, accounts, suppliers)).join(' ').toLowerCase();
          if (!haystack.includes(searchTerm.toLowerCase())) return false;
        }
        return true;
      })
    : entries;

  const handleSaveColumns = async (newCols: JournalColumn[]) => {
    const previous = columns;
    try {
      const previousIds = new Set(previous.map(c => c.id));
      const nextIds = new Set(newCols.map(c => c.id));
      await Promise.all(
        newCols
          .filter(c => !previousIds.has(c.id) || JSON.stringify(c) !== JSON.stringify(previous.find(p => p.id === c.id)))
          .map(c => saveJournalColumn('CDJ', c))
      );
      await Promise.all(previous.filter(c => !nextIds.has(c.id)).map(c => deleteJournalColumn('CDJ', c.id)));
      setLocalColumns(newCols);
    } catch (error) {
      console.error('CDJ column save failed:', error);
    }
  };

  const handleSaveEntries = async (newEntries: JournalEntry[]) => {
    const previous = entries;
    try {
      const previousIds = new Set(previous.map(e => String(e.id)));
      const nextIds = new Set(newEntries.map(e => String(e.id)));
      await Promise.all(
        newEntries
          .filter(e => !e.auto && (!previousIds.has(String(e.id)) || JSON.stringify(e) !== JSON.stringify(previous.find(p => String(p.id) === String(e.id)))))
          .map(e => saveJournalEntry('CDJ', e))
      );
      await Promise.all(
        previous.filter(e => !nextIds.has(String(e.id)) && !e.auto).map(e => deleteJournalEntry('CDJ', String(e.id)))
      );
      setLocalEntries(newEntries);
    } catch (error) {
      console.error('CDJ entry save failed:', error);
    }
  };

  const addColumn = () => {
    if (!selectedAccountId) return;
    if (columns.filter(c => accountIdFromColumn(c) && !c.isSystem).length >= MAX_CDJ_ACCOUNT_COLUMNS) return;
    if (columns.some(c => accountIdFromColumn(c) === selectedAccountId)) return;
    const account = accounts.find(a => a.id === selectedAccountId);
    if (!account) return;
    const newCol: JournalColumn = {
      id: accountColumnId(account.id),
      name: account.name,
      type: 'number',
      category: account.normalSide === 'credit' ? 'Cr' : 'Dr',
      isSystem: false,
    };
    const sundryIndex = columns.findIndex(c => c.id === CDJ_SUNDRY_ACCOUNT_TITLE_ID);
    const next = [...columns];
    next.splice(sundryIndex < 0 ? next.length : sundryIndex, 0, newCol);
    void handleSaveColumns(next);
    setSelectedAccountId('');
  };

  const removeColumn = (id: string) => {
    if (confirm('Are you sure you want to remove this Chart of Accounts column? Data in this column for existing entries may be lost.')) {
      void handleSaveColumns(columns.filter(c => c.id !== id));
    }
  };

  const addEntry = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (isDateInLockedPeriod(currentClientId, today)) {
      alert('Cannot add entry: current period is locked under RR No. 9-2009.');
      return;
    }
    const newEntry: JournalEntry = {
      id: crypto.randomUUID(),
      values: { date: today },
    };
    void handleSaveEntries([...entries, newEntry]);
  };

  const updateEntry = (id: string, colId: string, val: string) => {
    const target = entries.find(e => e.id === id);
    if (!target || target.auto) return;
    const checkDate = colId === 'date' ? parseDateToISO(val) : parseDateToISO(target.values?.date);
    if (checkDate && isDateInLockedPeriod(currentClientId, checkDate)) {
      alert(`Cannot modify entry in locked period (${checkDate.slice(0, 7)}).`);
      return;
    }
    const updated = entries.map(e => (e.id === id ? { ...e, values: { ...e.values, [colId]: val } } : e));
    void handleSaveEntries(updated);
  };

  const deleteEntry = (id: string) => {
    const target = entries.find(e => e.id === id);
    const d = parseDateToISO(target?.values?.date);
    if (d && isDateInLockedPeriod(currentClientId, d)) {
      alert(`Cannot delete entry in locked period (${d.slice(0, 7)}).`);
      return;
    }
    void handleSaveEntries(entries.filter(e => e.id !== id || e.auto));
  };

  const cf = crossFootValidation(filteredEntries, columns, (e, c) =>
    getCdjDisplayValue(e, c as JournalColumn, columns, accounts, suppliers)
  );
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
    bookTitle: 'CASH DISBURSEMENTS BOOK',
    periodLabel,
    getValue: (e: JournalEntry, c: { id: string }) =>
      getCdjDisplayValue(e, columns.find(col => col.id === c.id) || (c as JournalColumn), columns, accounts, suppliers),
  };

  const firstNumIdx = columns.findIndex(c => c.type === 'number');
  const labelSpan = 1 + (firstNumIdx < 0 ? columns.length : firstNumIdx);
  const tailColumns = firstNumIdx < 0 ? [] : columns.slice(firstNumIdx);

  const whtAcctId = getWithholdingTaxAccount(accounts)?.id;
  const usedAcctIds = new Set(columns.map(c => accountIdFromColumn(c)).filter(Boolean));
  const selectableAccounts = visibleAccounts.filter(a => !usedAcctIds.has(a.id) && a.id !== whtAcctId && !a.isHeader);

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title="Cash Disbursements Book"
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
              onClick={() => exportJournalToCsv(filteredEntries, columns, `cash-disbursements-book-${lockPeriodKey}.csv`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR Cash Disbursements Book to CSV' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void exportJournalToExcel(filteredEntries, columns, `cash-disbursements-book-${lockPeriodKey}.xlsx`, exportMeta)}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR Cash Disbursements Book to Excel' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> Excel
            </button>
            <button
              type="button"
              onClick={() => printReportPage('Cash Disbursements Book', { orientation: 'landscape', subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
              title="Print Cash Disbursements Book"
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
          bookTitle="CASH DISBURSEMENTS BOOK"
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
              placeholder="Search payee, TIN, check/CV, or invoice…"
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
              title="Customize COA Columns"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isEditingHeaders && (
          <div className="no-print mb-6 p-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700">
            <h4 className="text-sm font-bold text-slate-700 dark:text-slate-300 mb-3">
              Manage COA Columns ({columns.filter(c => accountIdFromColumn(c) && !c.isSystem).length}/{MAX_CDJ_ACCOUNT_COLUMNS})
            </h4>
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
              <div className="min-w-[260px]">
                <label className="block text-xs font-bold text-slate-500 mb-1">Add Dedicated COA Account Column</label>
                <select
                  value={selectedAccountId}
                  onChange={e => setSelectedAccountId(e.target.value)}
                  className="form-input text-sm py-1.5"
                >
                  <option value="">Select COA account…</option>
                  {selectableAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.id} — {a.name} ({a.normalSide === 'credit' ? 'Cr' : 'Dr'})
                    </option>
                  ))}
                </select>
              </div>
              <button
                onClick={addColumn}
                disabled={!selectedAccountId}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1"
              >
                <Plus className="w-4 h-4" /> Add COA Column
              </button>
            </div>
          </div>
        )}

        {activeDevice === 'mobile' ? (
          <div className="flex flex-col gap-4">
            {filteredEntries.map((entry, idx) => (
              <div key={entry.id} className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 flex flex-col gap-3 shadow-sm">
                <div className="flex justify-between items-center pb-2 border-b border-slate-200 dark:border-slate-700/60">
                  <span className="font-mono text-xs text-slate-500 font-extrabold bg-slate-200 dark:bg-slate-700 px-2 py-0.5 rounded">#{idx + 1}</span>
                  {!entry.auto && (
                    <button
                      onClick={() => deleteEntry(entry.id)}
                      disabled={!canDelete}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg text-xs flex items-center gap-1 font-bold disabled:opacity-40"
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
                        readOnly={Boolean(entry.auto)}
                        value={getCdjDisplayValue(entry, col, columns, accounts, suppliers)}
                        onChange={e => !entry.auto && updateEntry(entry.id, col.id, e.target.value)}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-xl px-2.5 py-1.5 text-xs outline-none text-slate-900 dark:text-white"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {filteredEntries.length === 0 && (
              <div className="py-8">
                <EmptyState compact icon={<Wallet className="w-7 h-7" />} title="No Cash Disbursements yet" description="Paid purchases, check vouchers, and cash payment vouchers automatically populate this BIR Cash Disbursements Book." />
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto shadow-sm">
            <table className="w-full text-xs text-left whitespace-nowrap min-w-[1500px]">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 uppercase tracking-wider font-bold border-b border-slate-200 dark:border-slate-700">
                  <th className="px-3 py-3 w-10 text-center">#</th>
                  {columns.map(col => (
                    <th key={col.id} className={cn('px-3 py-3', col.type === 'number' ? 'text-right' : 'text-left')}>
                      {col.name} {col.category !== 'None' ? `(${col.category})` : ''}
                    </th>
                  ))}
                  <th className="px-3 py-3 w-12 text-center no-print"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/50">
                {filteredEntries.map((entry, idx) => {
                  const isAuto = Boolean(entry.auto);
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 group">
                      <td className="px-3 py-2 text-center text-slate-400 font-mono">{idx + 1}</td>
                      {columns.map(col => (
                        <td key={col.id} className="px-2 py-1">
                          <input
                            type="text"
                            readOnly={isAuto}
                            value={getCdjDisplayValue(entry, col, columns, accounts, suppliers)}
                            onChange={e => {
                              if (isAuto) return;
                              const val = e.target.value;
                              if (col.type === 'number') {
                                if (/^[0-9.,-]*$/.test(val)) updateEntry(entry.id, col.id, val);
                              } else {
                                updateEntry(entry.id, col.id, val);
                              }
                            }}
                            onBlur={e => {
                              if (isAuto || col.type !== 'number') return;
                              const raw = e.target.value.replace(/,/g, '');
                              if (raw && !isNaN(parseFloat(raw))) {
                                updateEntry(entry.id, col.id, parseFloat(raw).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
                              }
                            }}
                            title={isAuto ? `Auto-posted from ${entry.autoSource} — edit at the source` : undefined}
                            className={cn(
                              'w-full bg-transparent border rounded px-2 py-1.5 transition-all outline-none',
                              isAuto
                                ? 'border-transparent text-slate-700 dark:text-slate-300 cursor-default'
                                : 'border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-blue-500 focus:ring-1 focus:ring-blue-500',
                              (col.id === 'date' || col.id === 'check_no' || col.id === 'folio_f' || col.id === 'payee_tin') && 'font-mono min-w-[105px]',
                              col.id === 'payee' && 'min-w-[170px]',
                              col.id === CDJ_SUNDRY_ACCOUNT_TITLE_ID && 'min-w-[200px]',
                              col.type === 'number' ? 'min-w-[110px] text-right font-mono tabular-nums' : ''
                            )}
                            placeholder={col.type === 'number' ? '0.00' : ''}
                          />
                        </td>
                      ))}
                      <td className="px-3 py-2 text-center no-print">
                        {isAuto ? (
                          <span
                            title={`Auto-posted from ${entry.autoSource} — edit at the source`}
                            className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300"
                          >
                            Auto
                          </span>
                        ) : (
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
                  );
                })}
                {filteredEntries.length === 0 && (
                  <tr>
                    <td colSpan={columns.length + 2} className="px-6 py-8 text-center text-slate-500">
                      No Cash Disbursements Book entries yet.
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
