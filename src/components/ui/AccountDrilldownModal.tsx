import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, ExternalLink, FileDown, Search, LineChart } from 'lucide-react';
import type { Client, GeneralLedgerAccount, GeneralLedgerEntry } from '../../types';
import { entryDateKey, glAccountBalanceBefore } from '../../lib/accountingBalances';
import { generateCSV } from '../../lib/utils';

export interface DrilldownTarget {
  accountId: string;
  accountName: string;
  year: number;
  /** 'ytd' = full calendar year (P&L / Trial Balance), 'asof' = cumulative through Dec 31 of year (Balance Sheet). */
  mode: 'ytd' | 'asof';
}

interface AccountDrilldownModalProps {
  client: Client | null;
  target: DrilldownTarget | null;
  onClose: () => void;
}

const parseAmt = (v: unknown): number => {
  const n = parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

const fmtNum = (n: number): string => {
  const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < -0.004 ? `-${abs}` : abs;
};

export function AccountDrilldownModal({ client, target, onClose }: AccountDrilldownModalProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  useEffect(() => {
    setQuery('');
  }, [target?.accountId, target?.year]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  const glAccount: GeneralLedgerAccount | null = useMemo(() => {
    if (!client || !target) return null;
    return (client.glAccounts || []).find(
      (g: GeneralLedgerAccount) => String(g.accountId || g.id) === String(target.accountId)
    ) || null;
  }, [client, target]);

  const { beginningBalance, entries, totalDebit, totalCredit, endingBalance } = useMemo(() => {
    if (!target) {
      return { beginningBalance: 0, entries: [] as GeneralLedgerEntry[], totalDebit: 0, totalCredit: 0, endingBalance: 0 };
    }
    const yearStart = `${target.year}-01-01`;
    const yearEnd = `${target.year + 1}-01-01`;
    const all = (glAccount?.entries || []).slice().sort((a, b) => entryDateKey(a).localeCompare(entryDateKey(b)));

    const beg = glAccount
      ? glAccountBalanceBefore(glAccount, target.mode === 'ytd' ? yearStart : '0000-01-01')
      : 0;

    const scoped = all.filter(e => {
      const d = entryDateKey(e);
      if (!d) return true;
      if (target.mode === 'ytd') return d >= yearStart && d < yearEnd;
      return d < yearEnd;
    });

    const dr = scoped.reduce((s, e) => s + parseAmt(e.debit), 0);
    const cr = scoped.reduce((s, e) => s + parseAmt(e.credit), 0);
    const end = beg + dr - cr;
    return { beginningBalance: beg, entries: scoped, totalDebit: dr, totalCredit: cr, endingBalance: end };
  }, [glAccount, target]);

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(e => {
      const hay = `${entryDateKey(e)} ${e.particularsDr || ''} ${e.particularsCr || ''} ${e.refDr || ''} ${e.refCr || ''} ${e.autoSource || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [entries, query]);

  if (!target || !client) return null;

  const periodLabel = target.mode === 'asof'
    ? `As of December 31, ${target.year}`
    : `Full Year ${target.year}`;

  const handleOpenInLedger = () => {
    const params = new URLSearchParams({
      account: String(target.accountId),
      year: String(target.year),
      month: '0',
    });
    onClose();
    navigate(`/ledger?${params.toString()}`);
  };

  const handleExportCsv = () => {
    let running = beginningBalance;
    const rows: any[][] = [
      ['Account Drill-Down'],
      ['Account', `${target.accountId} — ${target.accountName}`],
      ['Period', periodLabel],
      [],
      ['Date', 'Source', 'Ref', 'Particulars', 'Debit', 'Credit', 'Running Balance'],
      ['', '', '', 'Beginning Balance', '', '', fmtNum(beginningBalance)],
      ...filteredEntries.map(e => {
        running += parseAmt(e.debit) - parseAmt(e.credit);
        return [
          entryDateKey(e),
          e.autoSource || 'Manual',
          e.refDr || e.refCr || '',
          e.particularsDr || e.particularsCr || '',
          e.debit || '',
          e.credit || '',
          fmtNum(running),
        ];
      }),
      ['', '', '', 'Ending Balance', fmtNum(totalDebit), fmtNum(totalCredit), fmtNum(endingBalance)],
    ];
    generateCSV(`drilldown-${target.accountId}-${target.year}.csv`, rows);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/50 backdrop-blur-[1px] no-print"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Transactions for ${target.accountName}`}
    >
      <div
        className="w-full max-w-3xl h-full bg-white dark:bg-slate-900 shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-cyan-600 dark:text-cyan-400">
              <LineChart className="w-4 h-4 shrink-0" />
              <span>General Ledger Drill-Down</span>
              <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px]">
                {periodLabel}
              </span>
            </div>
            <h2 className="mt-1 text-lg font-black text-slate-900 dark:text-white truncate">
              {target.accountId} — {target.accountName}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close drill-down"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary Strip */}
        <div className="px-5 py-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800">
          <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] font-bold uppercase text-slate-400">Beginning</div>
            <div className="text-sm font-black font-mono text-slate-700 dark:text-slate-200 mt-0.5">{fmtNum(beginningBalance)}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] font-bold uppercase text-slate-400">Total Debits</div>
            <div className="text-sm font-black font-mono text-emerald-700 dark:text-emerald-400 mt-0.5">{fmtNum(totalDebit)}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] font-bold uppercase text-slate-400">Total Credits</div>
            <div className="text-sm font-black font-mono text-rose-600 dark:text-rose-400 mt-0.5">{fmtNum(totalCredit)}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] font-bold uppercase text-slate-400">Ending Balance</div>
            <div className="text-sm font-black font-mono text-cyan-700 dark:text-cyan-400 mt-0.5">{fmtNum(endingBalance)}</div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Filter by date, ref, source, or particulars…"
              className="form-input text-xs pl-8 py-1.5 w-full"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <FileDown className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={handleOpenInLedger}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-bold"
            >
              Open in General Ledger <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Transactions Table */}
        <div className="flex-1 overflow-auto p-5">
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 text-left uppercase tracking-wider text-slate-500">
                  <th className="px-3 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Source</th>
                  <th className="px-3 py-2.5">Ref</th>
                  <th className="px-3 py-2.5">Particulars</th>
                  <th className="px-3 py-2.5 text-right">Debit</th>
                  <th className="px-3 py-2.5 text-right">Credit</th>
                  <th className="px-3 py-2.5 text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                <tr className="bg-slate-50/60 dark:bg-slate-950/40 italic">
                  <td className="px-3 py-2"></td>
                  <td className="px-3 py-2"></td>
                  <td className="px-3 py-2"></td>
                  <td className="px-3 py-2 font-medium">Beginning Balance</td>
                  <td className="px-3 py-2"></td>
                  <td className="px-3 py-2"></td>
                  <td className="px-3 py-2 text-right font-mono font-semibold whitespace-nowrap">{fmtNum(beginningBalance)}</td>
                </tr>
                {(() => {
                  let running = beginningBalance;
                  return filteredEntries.map(e => {
                    running += parseAmt(e.debit) - parseAmt(e.credit);
                    return (
                      <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 whitespace-nowrap font-mono">{entryDateKey(e)}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                            {e.autoSource || 'Manual'}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-mono text-slate-500">{e.refDr || e.refCr || '—'}</td>
                        <td className="px-3 py-2">{e.particularsDr || e.particularsCr || '—'}</td>
                        <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{e.debit || ''}</td>
                        <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{e.credit || ''}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold whitespace-nowrap">{fmtNum(running)}</td>
                      </tr>
                    );
                  });
                })()}
                {filteredEntries.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      No transactions found for this account in {periodLabel}.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2 border-slate-300 dark:border-slate-700">
                  <td colSpan={4} className="px-3 py-2.5">Ending Balance ({entries.length} transaction{entries.length === 1 ? '' : 's'})</td>
                  <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap">{fmtNum(totalDebit)}</td>
                  <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap">{fmtNum(totalCredit)}</td>
                  <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap">{fmtNum(endingBalance)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
