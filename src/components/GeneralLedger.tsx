import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LineChart, ChevronDown, ChevronUp, Printer, FileDown, BookOpen } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { GeneralLedgerAccount, GeneralLedgerEntry } from '../types';
import { getNormalSide } from './ChartOfAccounts';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts, glOpeningBalance } from '../lib/journalDefaults';
import { SUSPENSE_ACCOUNT_ID } from '../lib/glPosting';
import { generateCSV } from '../lib/utils';
import { entryDateKey, glAccountBalanceBefore } from '../lib/accountingBalances';
import { buildBirBookHeaderRows } from '../lib/specialJournals';
import { assertPaidExportAllowed } from '../lib/subscription';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ALL_ACCOUNTS_VALUE = '__ALL_ACCOUNTS__';

const dateRange = (month: number, year: number) => {
  if (month === 0) {
    return { start: `${year}-01-01`, end: `${year + 1}-01-01` };
  }
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const endDate = new Date(Date.UTC(year, month, 1));
  const end = `${endDate.getUTCFullYear()}-${String(endDate.getUTCMonth() + 1).padStart(2, '0')}-01`;
  return { start, end };
};

const parseNum = (v: unknown) => parseFloat(String(v ?? '').replace(/,/g, '')) || 0;
const formatAmount = (n: number) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatBalance = (n: number) => {
  if (Math.abs(n) < 0.005) return '0.00';
  const formatted = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `${formatted} Cr` : `${formatted} Dr`;
};

const entryDate = (entry: GeneralLedgerEntry) => entryDateKey(entry);

interface PreparedLedgerBookAccount {
  id: string;
  accountId: string;
  accountTitle: string;
  accountType: string;
  normalSide: 'debit' | 'credit';
  opening: number;
  entries: GeneralLedgerEntry[];
  periodDebit: number;
  periodCredit: number;
  endingBalance: number;
}

export function GeneralLedger() {
  const canExport = usePermission('export_data');
  const { currentClient, currentClientId } = useAccounting();
  const [searchParams] = useSearchParams();
  const [typeFilter, setTypeFilter] = useState('All');
  const [accountFilter, setAccountFilter] = useState(() => searchParams.get('account') || ALL_ACCOUNTS_VALUE);
  const [month, setMonth] = useState(() => {
    const m = searchParams.get('month');
    if (m !== null && /^\d+$/.test(m)) return Number(m);
    return 0; // Default to Full Year for complete BIR book visibility
  });
  const [year, setYear] = useState(() => {
    const y = searchParams.get('year');
    if (y !== null && /^\d{4}$/.test(y)) return Number(y);
    return new Date().getFullYear();
  });
  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const qAcct = searchParams.get('account');
    const qYear = searchParams.get('year');
    const qMonth = searchParams.get('month');
    if (qAcct) setAccountFilter(qAcct);
    if (qYear && /^\d{4}$/.test(qYear)) setYear(Number(qYear));
    if (qMonth !== null && /^\d+$/.test(qMonth)) setMonth(Number(qMonth));
  }, [searchParams]);

  const coaAccounts = useMemo(() => {
    if (!currentClient) return [];
    const list = currentClient.accounts && currentClient.accounts.length > 0
      ? currentClient.accounts
      : getDefaultAccountsForIndustry(currentClient.industry, currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric');
    return getPostableCoaAccounts(list);
  }, [currentClient]);

  const years = useMemo(() => {
    const now = new Date().getFullYear();
    return Array.from({ length: 11 }, (_, i) => now + 2 - i);
  }, []);

  useEffect(() => {
    if (!accountFilter) {
      setAccountFilter(ALL_ACCOUNTS_VALUE);
      return;
    }
    if (accountFilter !== ALL_ACCOUNTS_VALUE && accountFilter !== SUSPENSE_ACCOUNT_ID && coaAccounts.length && !coaAccounts.some(a => a.id === accountFilter)) {
      setAccountFilter(ALL_ACCOUNTS_VALUE);
    }
  }, [coaAccounts, accountFilter]);

  const { start, end } = useMemo(() => dateRange(month, year), [month, year]);
  const periodLabel = month === 0 ? `January 1, ${year} to December 31, ${year}` : `${MONTHS[month - 1]} ${year}`;
  const lockPeriodKey = month === 0 ? String(year) : `${year}-${String(month).padStart(2, '0')}`;

  // Prepare complete synchronized General Ledger accounts for the selected period
  const preparedAccounts: PreparedLedgerBookAccount[] = useMemo(() => {
    if (!currentClient) return [];
    const glById = new Map<string, GeneralLedgerAccount>();
    (currentClient.glAccounts || []).forEach(g => {
      if (g.accountId) glById.set(String(g.accountId), g);
    });

    const buildOne = (
      id: string,
      name: string,
      type: string,
      normal: 'debit' | 'credit',
      coaOpening: number
    ): PreparedLedgerBookAccount => {
      const glRecord = glById.get(id);
      const synthetic: GeneralLedgerAccount = glRecord || {
        id,
        accountId: id,
        accountTitle: name,
        accountType: type,
        entries: [],
        openingBalance: coaOpening,
        normalSide: normal,
      };
      const opening = glAccountBalanceBefore(synthetic, start);
      const entries = (synthetic.entries || []).filter(e => {
        const d = entryDate(e);
        return d >= start && d < end;
      });
      const periodDebit = entries.reduce((s, e) => s + parseNum(e.debit), 0);
      const periodCredit = entries.reduce((s, e) => s + parseNum(e.credit), 0);
      const endingBalance = opening + periodDebit - periodCredit;
      return {
        id,
        accountId: id,
        accountTitle: name,
        accountType: type,
        normalSide: normal,
        opening,
        entries,
        periodDebit,
        periodCredit,
        endingBalance,
      };
    };

    const list = coaAccounts.map(a =>
      buildOne(
        a.id,
        a.name,
        a.type,
        a.normalSide || getNormalSide(a.type || ''),
        glOpeningBalance(a)
      )
    );

    const suspense = glById.get(SUSPENSE_ACCOUNT_ID);
    if (suspense && (suspense.entries || []).length > 0) {
      const suspCard = buildOne(
        SUSPENSE_ACCOUNT_ID,
        suspense.accountTitle || 'Unmapped / Suspense Account',
        'Asset',
        'debit',
        0
      );
      if (Math.abs(suspCard.opening) >= 0.005 || suspCard.entries.length > 0) {
        list.push(suspCard);
      }
    }

    return list;
  }, [currentClient, coaAccounts, start, end]);

  const visibleAccounts = useMemo(() => {
    const byType = preparedAccounts.filter(
      a => typeFilter === 'All' || (a.accountType || '').toLowerCase() === typeFilter.toLowerCase()
    );
    if (accountFilter === ALL_ACCOUNTS_VALUE) {
      // In Full BIR Book mode, include every account with an opening balance or period activity
      return byType.filter(
        a => Math.abs(a.opening) >= 0.005 || a.entries.length > 0 || Math.abs(a.endingBalance) >= 0.005
      );
    }
    return byType.filter(a => a.accountId === accountFilter);
  }, [preparedAccounts, typeFilter, accountFilter]);

  const grandTotals = useMemo(() => {
    const dr = visibleAccounts.reduce((s, a) => s + a.periodDebit, 0);
    const cr = visibleAccounts.reduce((s, a) => s + a.periodCredit, 0);
    return { dr, cr, balanced: Math.abs(dr - cr) < 0.01 };
  }, [visibleAccounts]);

  const runDateLabel = useMemo(() => new Date().toLocaleString('en-PH', {
    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  }), [month, year, accountFilter, visibleAccounts.length]);

  if (!currentClient || !currentClientId) return null;

  const availableTypes = Array.from(new Set(coaAccounts.map(a => a.type).filter(Boolean))).sort((a, b) =>
    String(a).localeCompare(String(b))
  );

  const toggleAccount = (id: string) =>
    setExpandedAccounts(p => ({ ...p, [id]: !(p[id] ?? true) }));

  const buildExportSheetRows = () => {
    const exportStamp = new Date().toLocaleString('en-PH', {
      year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
    });
    const headerBlock = [
      ...buildBirBookHeaderRows(currentClient, 'GENERAL LEDGER', periodLabel),
      ['Run Date/Time:', exportStamp],
    ];
    const colHeader = [
      'Account Code',
      'Account Title',
      'Account Type',
      'Date',
      'Particulars',
      'Source Book',
      'Posting Ref (PR)',
      'Debit',
      'Credit',
      'Running Balance (Dr positive / Cr negative)',
    ];
    const body: any[][] = [];
    for (const acct of visibleAccounts) {
      body.push([
        acct.accountId,
        acct.accountTitle,
        acct.accountType,
        '',
        'Beginning Balance',
        '',
        '',
        acct.opening > 0.004 ? Number(acct.opening.toFixed(2)) : '',
        acct.opening < -0.004 ? Number(Math.abs(acct.opening).toFixed(2)) : '',
        Number(acct.opening.toFixed(2)),
      ]);
      let running = acct.opening;
      for (const e of acct.entries) {
        const d = parseNum(e.debit);
        const c = parseNum(e.credit);
        running += d - c;
        body.push([
          acct.accountId,
          acct.accountTitle,
          acct.accountType,
          entryDate(e),
          e.particularsDr || e.particularsCr || '',
          e.autoSource || 'Manual GL',
          e.refDr || e.refCr || '',
          d > 0 ? Number(d.toFixed(2)) : '',
          c > 0 ? Number(c.toFixed(2)) : '',
          Number(running.toFixed(2)),
        ]);
      }
      body.push([
        acct.accountId,
        acct.accountTitle,
        acct.accountType,
        '',
        'Period Totals / Ending Balance',
        '',
        '',
        Number(acct.periodDebit.toFixed(2)),
        Number(acct.periodCredit.toFixed(2)),
        Number(acct.endingBalance.toFixed(2)),
      ]);
      body.push([]);
    }
    body.push([
      'GRAND TOTAL',
      `${visibleAccounts.length} Account(s)`,
      '',
      '',
      grandTotals.balanced ? 'BALANCED (Dr = Cr)' : 'VARIANCE DETECTED',
      '',
      '',
      Number(grandTotals.dr.toFixed(2)),
      Number(grandTotals.cr.toFixed(2)),
      Number((grandTotals.dr - grandTotals.cr).toFixed(2)),
    ]);
    return [...headerBlock, colHeader, ...body];
  };

  const handleExportCsv = () => {
    const scope = accountFilter === ALL_ACCOUNTS_VALUE ? 'complete' : accountFilter;
    generateCSV(`general-ledger-${year}-${month || 'full-year'}-${scope}.csv`, buildExportSheetRows());
  };

  const handleExportExcel = async () => {
    if (!assertPaidExportAllowed('General Ledger Excel exports')) return;
    const XLSX = await import('xlsx');
    const aoa = buildExportSheetRows();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 14 }, { wch: 30 }, { wch: 14 }, { wch: 12 }, { wch: 32 }, { wch: 22 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 20 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'General Ledger');
    const scope = accountFilter === ALL_ACCOUNTS_VALUE ? 'complete' : accountFilter;
    XLSX.writeFile(wb, `general-ledger-${year}-${month || 'full-year'}-${scope}.xlsx`);
  };

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title="General Ledger"
        icon={<LineChart />}
        actions={
          <div className="flex flex-wrap items-center gap-2 no-print">
            <button
              type="button"
              onClick={() => setAccountFilter(prev => (prev === ALL_ACCOUNTS_VALUE ? (coaAccounts[0]?.id || ALL_ACCOUNTS_VALUE) : ALL_ACCOUNTS_VALUE))}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-bold transition-colors ${
                accountFilter === ALL_ACCOUNTS_VALUE
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title="Toggle complete multi-account General Ledger for BIR ORUS / Loose-Leaf submission"
            >
              <BookOpen className="w-4 h-4" />
              {accountFilter === ALL_ACCOUNTS_VALUE ? 'Full BIR Book (All Accounts)' : 'Single Account View'}
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR General Ledger to CSV' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void handleExportExcel()}
              disabled={!canExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors disabled:opacity-40"
              title={canExport ? 'Export BIR General Ledger to Excel (.xlsx)' : 'Export Data permission not granted'}
            >
              <FileDown className="w-4 h-4" /> Excel
            </button>
            <button
              type="button"
              onClick={() => printReportPage('General Ledger', { subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
              title="Print BIR General Ledger"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        }
      />

      <div className="p-4 md:p-6 flex-1">
        <BirBookHeader
          client={currentClient}
          bookTitle="GENERAL LEDGER"
          periodLabel={periodLabel}
          lockPeriodKey={lockPeriodKey}
        />
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono mb-3 px-1">
          <span>Read-Only System Report (BIR Annex B)</span>
          <span>Run Date/Time: {runDateLabel}</span>
        </div>

        <div className="no-print flex flex-col gap-3 mb-6 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-3.5">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Period</label>
              <div className="flex gap-2">
                <select value={month} onChange={e => setMonth(Number(e.target.value))} className="form-input text-sm py-2 min-w-[165px]">
                  <option value={0}>All Months (Full Year)</option>
                  {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
                <select value={year} onChange={e => setYear(Number(e.target.value))} className="form-input text-sm py-2">
                  {years.map(y => <option key={y} value={y}>{y}</option>)}
                </select>
              </div>
            </div>
            <div className="flex-1 min-w-[260px]">
              <label className="block text-xs font-semibold text-slate-500 mb-1">Account Scope</label>
              <select value={accountFilter} onChange={e => setAccountFilter(e.target.value)} className="form-input text-sm py-2 w-full">
                <option value={ALL_ACCOUNTS_VALUE}>All Active Accounts — Complete BIR General Ledger</option>
                {coaAccounts.map(a => <option key={a.id} value={a.id}>{a.id} — {a.name}</option>)}
              </select>
            </div>
            {availableTypes.length > 1 && (
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Account Type</label>
                <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className="form-input text-sm py-2">
                  <option value="All">All Types</option>
                  {availableTypes.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Showing <strong>{visibleAccounts.length}</strong> ledger account(s) for <strong>{periodLabel}</strong>, synchronized from Cash Receipts, Cash Disbursements, Sales, Purchases, and General Journals.
          </p>
        </div>

        <div className="space-y-6">
          {visibleAccounts.map(account => {
            const isExpanded = expandedAccounts[account.id] ?? true;
            return (
              <div key={account.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
                <div
                  className="bg-slate-100 dark:bg-slate-800 px-4 py-3 flex justify-between items-center cursor-pointer border-b border-slate-200 dark:border-slate-700"
                  onClick={() => toggleAccount(account.id)}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-500 dark:text-slate-400">{account.accountId}</span>
                    <h3 className="font-bold text-slate-800 dark:text-slate-200 tracking-wider uppercase text-sm">{account.accountTitle}</h3>
                    {account.accountType && (
                      <span className="text-[10px] font-bold px-2 py-0.5 bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 rounded uppercase tracking-wide">
                        {account.accountType}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono tabular-nums text-xs font-bold text-slate-700 dark:text-slate-300">
                      End: {formatBalance(account.endingBalance)}
                    </span>
                    {isExpanded ? <ChevronUp className="w-5 h-5 text-slate-400 no-print" /> : <ChevronDown className="w-5 h-5 text-slate-400 no-print" />}
                  </div>
                </div>

                {isExpanded && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-[11px] uppercase text-slate-500 bg-slate-50 dark:bg-slate-950">
                          <th className="px-4 py-2">Date</th>
                          <th className="px-4 py-2">Particulars</th>
                          <th className="px-4 py-2">Source Book</th>
                          <th className="px-4 py-2">PR / Ref</th>
                          <th className="px-4 py-2 text-right">Debit</th>
                          <th className="px-4 py-2 text-right">Credit</th>
                          <th className="px-4 py-2 text-right whitespace-nowrap">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className="border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 italic">
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2 font-medium">Beginning Balance</td>
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">{account.opening > 0.004 ? formatAmount(account.opening) : ''}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">{account.opening < -0.004 ? formatAmount(account.opening) : ''}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums font-semibold whitespace-nowrap">{formatBalance(account.opening)}</td>
                        </tr>
                        {(() => {
                          let runningBalance = account.opening;
                          return account.entries.map(e => {
                            const debit = parseNum(e.debit);
                            const credit = parseNum(e.credit);
                            runningBalance += debit - credit;
                            return (
                              <tr key={e.id} className="border-t border-slate-100 dark:border-slate-800">
                                <td className="px-4 py-2 whitespace-nowrap font-mono">{entryDate(e)}</td>
                                <td className="px-4 py-2">{e.particularsDr || e.particularsCr}</td>
                                <td className="px-4 py-2 text-slate-500 dark:text-slate-400">{e.autoSource || 'Manual GL'}</td>
                                <td className="px-4 py-2 font-mono">{e.refDr || e.refCr}</td>
                                <td className="px-4 py-2 text-right font-mono tabular-nums">{debit > 0 ? formatAmount(debit) : ''}</td>
                                <td className="px-4 py-2 text-right font-mono tabular-nums">{credit > 0 ? formatAmount(credit) : ''}</td>
                                <td className="px-4 py-2 text-right font-mono tabular-nums font-semibold whitespace-nowrap">{formatBalance(runningBalance)}</td>
                              </tr>
                            );
                          });
                        })()}
                        {!account.entries.length && (
                          <tr>
                            <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                              No ledger movements in this period.
                            </td>
                          </tr>
                        )}
                        <tr className="border-t-2 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 font-bold">
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2">Period Movement Totals &amp; Ending Balance</td>
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">{formatAmount(account.periodDebit)}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">{formatAmount(account.periodCredit)}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap">{formatBalance(account.endingBalance)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}

          {!visibleAccounts.length && (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-400 py-12 text-sm">
              No General Ledger accounts with balances or movements in {periodLabel}.
            </div>
          )}

          {accountFilter === ALL_ACCOUNTS_VALUE && visibleAccounts.length > 0 && (
            <div className="no-print print:hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap gap-6">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total Period Debits</div>
                  <div className="text-base font-black font-mono tabular-nums text-slate-900 dark:text-white">₱{formatAmount(grandTotals.dr)}</div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total Period Credits</div>
                  <div className="text-base font-black font-mono tabular-nums text-slate-900 dark:text-white">₱{formatAmount(grandTotals.cr)}</div>
                </div>
              </div>
              <div className={`px-3.5 py-1.5 rounded-lg text-xs font-bold ${grandTotals.balanced ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300'}`}>
                {grandTotals.balanced
                  ? `Complete General Ledger Balanced (${visibleAccounts.length} accounts)`
                  : `Period Variance: ₱${formatAmount(grandTotals.dr - grandTotals.cr)}`}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
