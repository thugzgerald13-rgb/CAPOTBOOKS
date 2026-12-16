import React, { useEffect, useMemo, useState } from 'react';
import { FileDown, Printer, Users, UserRound } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { printReportPage } from '../lib/reportPrint';
import { generateCSV } from '../lib/utils';
import { GeneralLedgerAccount, GeneralLedgerEntry } from '../types';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts } from '../lib/journalDefaults';
import { entryDateKey } from '../lib/accountingBalances';
import { buildBirBookHeaderRows } from '../lib/specialJournals';
import { assertPaidExportAllowed } from '../lib/subscription';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ALL_PARTIES_VALUE = '__ALL_PARTIES__';

type PartyType = 'customer' | 'supplier';

const amountOf = (value: unknown): number => {
  const parsed = Number.parseFloat(String(value ?? '').replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const entryDate = (entry: GeneralLedgerEntry): string => entryDateKey(entry);
const signedAmount = (entry: GeneralLedgerEntry): number => amountOf(entry.debit) - amountOf(entry.credit);
const formatAmount = (value: number): string => Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatBalance = (value: number): string => `${value < -0.004 ? '(' : ''}${formatAmount(value)}${value < -0.004 ? ')' : ''}`;

function accountMatchesPartyType(account: GeneralLedgerAccount, partyType: PartyType): boolean {
  const name = String(account.accountTitle || '').toLowerCase();
  if (/\b(vat|tax|withholding|output|input|sss|philhealth|pag-?ibig)\b/.test(name)) return false;
  return partyType === 'customer'
    ? /accounts? receivable|trade receivable|trade debtors?/.test(name)
    : /accounts? payable|trade payable|trade creditors?/.test(name);
}

interface PartyCard {
  partyName: string;
  tin: string;
  address: string;
  beginningBalance: number;
  periodEntries: GeneralLedgerEntry[];
  totalDebit: number;
  totalCredit: number;
  endingBalance: number;
}

export function SubsidiaryGeneralLedger({ fixedPartyType }: { fixedPartyType?: PartyType } = {}) {
  const { currentClient, currentClientId } = useAccounting();
  const canExport = usePermission('export_data');
  const [selectedPartyType, setSelectedPartyType] = useState<PartyType>(fixedPartyType || 'customer');
  const partyType: PartyType = fixedPartyType || selectedPartyType;
  const [accountId, setAccountId] = useState('');
  const [partyName, setPartyName] = useState(ALL_PARTIES_VALUE);
  const [month, setMonth] = useState(0); // Default Full Year for complete BIR Subsidiary Book
  const [year, setYear] = useState(new Date().getFullYear());

  const ledgers = useMemo(() => {
    if (!currentClient) return [] as GeneralLedgerAccount[];
    const synced = (currentClient.glAccounts || []) as GeneralLedgerAccount[];
    const accounts = currentClient.accounts?.length
      ? currentClient.accounts
      : getDefaultAccountsForIndustry(currentClient.industry, currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric', {
          taxpayerClassification: currentClient.taxpayerClassification,
          vatRegistrationType: currentClient.vatRegistrationType,
        });
    return getPostableCoaAccounts(accounts).map(account => {
      const existing = synced.find(ledger => String(ledger.accountId || ledger.id) === String(account.id));
      return existing || ({
        id: account.id,
        accountId: account.id,
        accountTitle: account.name,
        accountType: account.type,
        entries: [],
      } as GeneralLedgerAccount);
    });
  }, [currentClient]);

  const accountOptions = useMemo(
    () => ledgers.filter(account => accountMatchesPartyType(account, partyType)),
    [ledgers, partyType]
  );

  useEffect(() => {
    if (!accountOptions.length) {
      if (accountId) setAccountId('');
      return;
    }
    if (!accountOptions.some(account => String(account.accountId || account.id) === accountId)) {
      const preferred = accountOptions.find(account =>
        partyType === 'customer'
          ? /accounts? receivable/i.test(account.accountTitle)
          : /accounts? payable/i.test(account.accountTitle)
      );
      setAccountId(String(preferred?.accountId || preferred?.id || accountOptions[0].accountId || accountOptions[0].id));
    }
  }, [accountOptions, accountId, partyType]);

  const selectedAccount = accountOptions.find(account => String(account.accountId || account.id) === accountId) || null;

  const directoryMap = useMemo(() => {
    const dir = partyType === 'customer'
      ? (currentClient?.tinLibrary?.customers || [])
      : (currentClient?.tinLibrary?.suppliers || []);
    const map = new Map<string, { tin: string; address: string; name: string }>();
    dir.forEach(item => {
      const key = String(item.name || '').trim().toLocaleLowerCase();
      if (key && !map.has(key)) {
        map.set(key, { name: String(item.name || '').trim(), tin: String(item.tin || ''), address: String(item.address || '') });
      }
    });
    return map;
  }, [currentClient, partyType]);

  const partyOptions = useMemo(() => {
    const names = [
      ...Array.from(directoryMap.values()).map(d => d.name),
      ...(selectedAccount?.entries || [])
        .filter(entry => entry.partyType === partyType)
        .map(entry => String(entry.partyName || '').trim()),
    ].filter(Boolean);
    const unique = new Map<string, string>();
    names.forEach(name => {
      const key = name.toLocaleLowerCase();
      if (!unique.has(key)) unique.set(key, name);
    });
    return Array.from(unique.values()).sort((a, b) => a.localeCompare(b));
  }, [directoryMap, selectedAccount, partyType]);

  useEffect(() => {
    if (partyName !== ALL_PARTIES_VALUE && !partyOptions.some(n => n.toLocaleLowerCase() === partyName.toLocaleLowerCase())) {
      setPartyName(ALL_PARTIES_VALUE);
    }
  }, [partyOptions, partyName]);

  const years = useMemo(() => {
    const currentYear = new Date().getFullYear();
    return Array.from({ length: 11 }, (_, index) => currentYear + 2 - index);
  }, []);

  const { start, end } = useMemo(() => {
    if (month === 0) {
      return { start: `${year}-01-01`, end: `${year + 1}-01-01` };
    }
    const s = `${year}-${String(month).padStart(2, '0')}-01`;
    const nextMonth = new Date(Date.UTC(year, month, 1));
    const e = `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}-01`;
    return { start: s, end: e };
  }, [month, year]);

  const periodLabel = month === 0 ? `January 1, ${year} to December 31, ${year}` : `${MONTHS[month - 1]} ${year}`;
  const pageTitle = fixedPartyType
    ? (fixedPartyType === 'customer' ? 'Accounts Receivable Ledger' : 'Accounts Payable Ledger')
    : 'Subsidiary General Ledger';
  const exportSlug = fixedPartyType
    ? (fixedPartyType === 'customer' ? 'accounts-receivable-ledger' : 'accounts-payable-ledger')
    : `subsidiary-ledger-${partyType}`;
  const bookTitle = partyType === 'customer'
    ? 'ACCOUNTS RECEIVABLE LEDGER (CUSTOMERS)'
    : 'ACCOUNTS PAYABLE LEDGER (SUPPLIERS)';

  const partyCards: PartyCard[] = useMemo(() => {
    if (!selectedAccount) return [];
    const targetNames = partyName === ALL_PARTIES_VALUE
      ? partyOptions
      : partyOptions.filter(n => n.toLocaleLowerCase() === partyName.toLocaleLowerCase());

    const cards = targetNames.map(name => {
      const key = name.toLocaleLowerCase();
      const dirInfo = directoryMap.get(key);
      const allEntries = (selectedAccount.entries || [])
        .filter(e => e.partyType === partyType && String(e.partyName || '').trim().toLocaleLowerCase() === key)
        .slice()
        .sort((a, b) => entryDate(a).localeCompare(entryDate(b)) || String(a.id).localeCompare(String(b.id)));
      const beginningBalance = allEntries
        .filter(e => entryDate(e) && entryDate(e) < start)
        .reduce((bal, e) => bal + signedAmount(e), 0);
      const periodEntries = allEntries.filter(e => {
        const d = entryDate(e);
        return d >= start && d < end;
      });
      const totalDebit = periodEntries.reduce((s, e) => s + amountOf(e.debit), 0);
      const totalCredit = periodEntries.reduce((s, e) => s + amountOf(e.credit), 0);
      const endingBalance = beginningBalance + totalDebit - totalCredit;
      return {
        partyName: name,
        tin: dirInfo?.tin || '',
        address: dirInfo?.address || '',
        beginningBalance,
        periodEntries,
        totalDebit,
        totalCredit,
        endingBalance,
      };
    });

    return partyName === ALL_PARTIES_VALUE
      ? cards.filter(c => Math.abs(c.beginningBalance) >= 0.005 || c.periodEntries.length > 0 || Math.abs(c.endingBalance) >= 0.005)
      : cards;
  }, [selectedAccount, partyName, partyOptions, directoryMap, partyType, start, end]);

  const formatPartyBalance = (val: number) => formatBalance(partyType === 'supplier' ? -val : val);
  const grandEnding = partyCards.reduce((s, c) => s + (partyType === 'supplier' ? -c.endingBalance : c.endingBalance), 0);

  if (!currentClient || !currentClientId) return null;

  const buildExportRows = () => {
    const headerBlock = buildBirBookHeaderRows(currentClient, bookTitle, periodLabel);
    const colHeader = [
      partyType === 'customer' ? 'Customer Name' : 'Supplier Name',
      'TIN',
      'Registered Address',
      'Date',
      'Particulars',
      'Reference',
      'Debit',
      'Credit',
      'Balance',
    ];
    const body: any[][] = [];
    for (const card of partyCards) {
      body.push([
        card.partyName,
        card.tin,
        card.address,
        '',
        'Beginning Balance',
        '',
        card.beginningBalance > 0.004 ? Number(card.beginningBalance.toFixed(2)) : '',
        card.beginningBalance < -0.004 ? Number(Math.abs(card.beginningBalance).toFixed(2)) : '',
        Number((partyType === 'supplier' ? -card.beginningBalance : card.beginningBalance).toFixed(2)),
      ]);
      let running = card.beginningBalance;
      for (const e of card.periodEntries) {
        running += signedAmount(e);
        body.push([
          card.partyName,
          card.tin,
          card.address,
          entryDate(e),
          e.particularsDr || e.particularsCr || '',
          e.refDr || e.refCr || '',
          amountOf(e.debit) || '',
          amountOf(e.credit) || '',
          Number((partyType === 'supplier' ? -running : running).toFixed(2)),
        ]);
      }
      body.push([
        card.partyName,
        card.tin,
        card.address,
        '',
        'Period Total / Ending Balance',
        '',
        Number(card.totalDebit.toFixed(2)),
        Number(card.totalCredit.toFixed(2)),
        Number((partyType === 'supplier' ? -card.endingBalance : card.endingBalance).toFixed(2)),
      ]);
      body.push([]);
    }
    body.push([
      'SUBSIDIARY TOTAL',
      `${partyCards.length} ${partyType}(s)`,
      '',
      '',
      '',
      '',
      Number(partyCards.reduce((s, c) => s + c.totalDebit, 0).toFixed(2)),
      Number(partyCards.reduce((s, c) => s + c.totalCredit, 0).toFixed(2)),
      Number(grandEnding.toFixed(2)),
    ]);
    return [...headerBlock, colHeader, ...body];
  };

  const handleExportCsv = () => {
    generateCSV(`${exportSlug}-${year}-${month || 'full-year'}.csv`, buildExportRows());
  };

  const handleExportExcel = async () => {
    if (!assertPaidExportAllowed(`${pageTitle} Excel exports`)) return;
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.aoa_to_sheet(buildExportRows());
    ws['!cols'] = [{ wch: 28 }, { wch: 18 }, { wch: 30 }, { wch: 12 }, { wch: 30 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 18 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, partyType === 'customer' ? 'AR Ledger' : 'AP Ledger');
    XLSX.writeFile(wb, `${exportSlug}-${year}-${month || 'full-year'}.xlsx`);
  };

  const PartyIcon = partyType === 'customer' ? UserRound : Users;

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title={pageTitle}
        icon={<PartyIcon />}
        actions={
          <div className="flex items-center gap-2 no-print">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!canExport || !partyCards.length}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              title={canExport ? `Export ${pageTitle} to CSV` : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void handleExportExcel()}
              disabled={!canExport || !partyCards.length}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors disabled:opacity-40"
              title={canExport ? `Export ${pageTitle} to Excel (.xlsx)` : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> Excel
            </button>
            <button
              type="button"
              onClick={() => printReportPage(bookTitle, { subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        }
      />

      <div className="p-4 md:p-6 flex-1 space-y-5">
        <BirBookHeader
          client={currentClient}
          bookTitle={bookTitle}
          periodLabel={periodLabel}
        />

        <div className="no-print flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
          {!fixedPartyType && (
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Subsidiary Type</label>
              <select
                value={partyType}
                onChange={event => {
                  setSelectedPartyType(event.target.value as PartyType);
                  setAccountId('');
                  setPartyName(ALL_PARTIES_VALUE);
                }}
                className="form-input text-sm py-2 min-w-[175px]"
              >
                <option value="customer">Customer Ledger (A/R)</option>
                <option value="supplier">Supplier Ledger (A/P)</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Control Account</label>
            <select
              value={accountId}
              onChange={event => {
                setAccountId(event.target.value);
                setPartyName(ALL_PARTIES_VALUE);
              }}
              className="form-input text-sm py-2 min-w-[220px]"
            >
              <option value="">Select Account</option>
              {accountOptions.map(account => (
                <option key={account.id} value={account.accountId || account.id}>
                  {account.accountId} — {account.accountTitle}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              {partyType === 'customer' ? 'Customer' : 'Supplier'}
            </label>
            <select
              value={partyName}
              onChange={event => setPartyName(event.target.value)}
              className="form-input text-sm py-2 min-w-[240px]"
              disabled={!partyOptions.length}
            >
              <option value={ALL_PARTIES_VALUE}>
                All Active {partyType === 'customer' ? 'Customers' : 'Suppliers'} (Complete Subsidiary Book)
              </option>
              {partyOptions.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Period</label>
            <div className="flex gap-2">
              <select value={month} onChange={event => setMonth(Number(event.target.value))} className="form-input text-sm py-2 min-w-[165px]">
                <option value={0}>All Months (Full Year)</option>
                {MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
              </select>
              <select value={year} onChange={event => setYear(Number(event.target.value))} className="form-input text-sm py-2">
                {years.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-slate-800 dark:text-slate-100">
              Control Account: {selectedAccount ? `${selectedAccount.accountId} — ${selectedAccount.accountTitle}` : 'No control account selected'}
            </h2>
            <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
              <PartyIcon className="w-3.5 h-3.5" />
              {partyCards.length} {partyType}(s) shown · {periodLabel}
            </div>
          </div>
          <div className="text-right">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total Subsidiary Ending Balance</div>
            <div className="text-xl font-black font-mono tabular-nums text-slate-800 dark:text-slate-100">
              ₱{formatBalance(grandEnding)}
            </div>
          </div>
        </div>

        {!accountOptions.length ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500">
            No {partyType === 'customer' ? 'Accounts Receivable' : 'Accounts Payable'} control account found in this client’s Chart of Accounts.
          </div>
        ) : !partyCards.length ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500">
            No tagged {partyType} transactions or balances for {periodLabel}.
          </div>
        ) : (
          <div className="space-y-5">
            {partyCards.map(card => (
              <div key={card.partyName} className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm">
                <div className="bg-slate-100 dark:bg-slate-800 px-4 py-2.5 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-sm text-slate-900 dark:text-white">{card.partyName}</div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      TIN: <span className="font-mono font-semibold">{card.tin || '—'}</span>
                      {card.address ? ` · ${card.address}` : ''}
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-xs font-bold text-slate-800 dark:text-slate-200">
                    Ending: ₱{formatPartyBalance(card.endingBalance)}
                  </div>
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950 text-left text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="px-4 py-2">Date</th>
                      <th className="px-4 py-2">Particulars</th>
                      <th className="px-4 py-2">Invoice / Ref</th>
                      <th className="px-4 py-2 text-right">Debit</th>
                      <th className="px-4 py-2 text-right">Credit</th>
                      <th className="px-4 py-2 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 italic">
                      <td className="px-4 py-2"></td>
                      <td className="px-4 py-2 font-medium">Beginning Balance</td>
                      <td className="px-4 py-2"></td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{card.beginningBalance > 0.004 ? formatAmount(card.beginningBalance) : ''}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{card.beginningBalance < -0.004 ? formatAmount(card.beginningBalance) : ''}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums font-semibold">{formatPartyBalance(card.beginningBalance)}</td>
                    </tr>
                    {(() => {
                      let runningBalance = card.beginningBalance;
                      return card.periodEntries.map(entry => {
                        runningBalance += signedAmount(entry);
                        return (
                          <tr key={entry.id} className="border-t border-slate-100 dark:border-slate-800">
                            <td className="px-4 py-2 whitespace-nowrap font-mono">{entryDate(entry)}</td>
                            <td className="px-4 py-2">{entry.particularsDr || entry.particularsCr || ''}</td>
                            <td className="px-4 py-2 font-mono">{entry.refDr || entry.refCr || ''}</td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums">{amountOf(entry.debit) > 0 ? formatAmount(amountOf(entry.debit)) : ''}</td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums">{amountOf(entry.credit) > 0 ? formatAmount(amountOf(entry.credit)) : ''}</td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums font-semibold whitespace-nowrap">{formatPartyBalance(runningBalance)}</td>
                          </tr>
                        );
                      });
                    })()}
                    {!card.periodEntries.length && (
                      <tr>
                        <td colSpan={6} className="px-4 py-5 text-center text-slate-400">
                          No movements in this period.
                        </td>
                      </tr>
                    )}
                    <tr className="border-t-2 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 font-bold">
                      <td className="px-4 py-2"></td>
                      <td className="px-4 py-2">Period Total / Ending Balance</td>
                      <td className="px-4 py-2"></td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{formatAmount(card.totalDebit)}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{formatAmount(card.totalCredit)}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap">{formatPartyBalance(card.endingBalance)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Synchronized from the General Ledger &amp; TIN Library. {partyType === 'customer' ? 'Customer' : 'Supplier'} TINs/addresses populate automatically from the TIN Library and source {partyType === 'customer' ? 'Sales' : 'Purchases'} records.
        </p>
      </div>
    </div>
  );
}

export function AccountsReceivableLedger() {
  return <SubsidiaryGeneralLedger fixedPartyType="customer" />;
}

export function AccountsPayableLedger() {
  return <SubsidiaryGeneralLedger fixedPartyType="supplier" />;
}
