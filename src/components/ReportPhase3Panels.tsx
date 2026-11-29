import React, { useMemo, useState } from 'react';
import {
  Building2,
  FolderKanban,
  Plus,
  Trash2,
  FileDown,
  Tag,
  CalendarClock,
  Copy,
  Check,
  Search,
  Play,
  Mail,
} from 'lucide-react';
import type { Client } from '../types';
import { cn, generateCSV } from '../lib/utils';
import { getClientLegalDisplayName, normalizeIsoDate } from '../lib/accountingBalances';
import {
  computeDimensionProfitability,
  txDimensionKey,
  type ClientDimensionsState,
  type DimensionTxType,
  type ScheduledReportPack,
  type TransactionDimensionTag,
} from '../lib/dimensions';
import { executeReport, type ReportDefinition } from '../lib/reportEngine';

function fmtPeso(n: number): string {
  const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
}

interface DimensionsPanelProps {
  client: Client;
  dimensions: ClientDimensionsState;
  onAddDimension: (dimType: 'branch' | 'project', name: string) => void;
  onRemoveDimension: (dimType: 'branch' | 'project', name: string) => void;
  onAssignTx: (txType: DimensionTxType, txId: string | number, tag: TransactionDimensionTag) => void;
  onBulkAssign: (
    items: Array<{ txType: DimensionTxType; txId: string | number }>,
    patch: Partial<TransactionDimensionTag>
  ) => void;
}

export function DimensionsAndJobCostingPanel({
  client,
  dimensions,
  onAddDimension,
  onRemoveDimension,
  onAssignTx,
  onBulkAssign,
}: DimensionsPanelProps) {
  const currentYr = new Date().getFullYear();
  const [pnlMode, setPnlMode] = useState<'branch' | 'project'>('branch');
  const [pnlYear, setPnlYear] = useState<number>(currentYr);
  const [newBranch, setNewBranch] = useState('');
  const [newProject, setNewProject] = useState('');

  // Tagging workbench state
  const [txTab, setTxTab] = useState<DimensionTxType>('sales');
  const [txSearch, setTxSearch] = useState('');
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [bulkBranch, setBulkBranch] = useState('');
  const [bulkProject, setBulkProject] = useState('');

  const yearChoices = [currentYr + 1, currentYr, currentYr - 1, currentYr - 2];

  const pnlRows = useMemo(
    () => computeDimensionProfitability(client, dimensions, pnlMode, pnlYear),
    [client, dimensions, pnlMode, pnlYear]
  );

  const pnlTotals = useMemo(() => {
    const rev = pnlRows.reduce((s, r) => s + r.revenue, 0);
    const exp = pnlRows.reduce((s, r) => s + r.expenses, 0);
    const net = rev - exp;
    return {
      revenue: rev,
      expenses: exp,
      netProfit: net,
      marginPct: rev > 0.004 ? (net / rev) * 100 : null,
    };
  }, [pnlRows]);

  const txRows = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    let list: Array<{
      id: string | number;
      key: string;
      date: string;
      ref: string;
      party: string;
      desc: string;
      amount: number;
      tag: TransactionDimensionTag;
    }> = [];

    if (txTab === 'sales') {
      list = (client.sales || []).map(s => {
        const key = txDimensionKey('sales', s.id);
        return {
          id: s.id,
          key,
          date: normalizeIsoDate(s.date),
          ref: s.ref || '',
          party: s.buyerName || 'Walk-in',
          desc: s.incomeType || s.desc || 'Sale',
          amount: Number(s.amount || 0),
          tag: dimensions.assignments[key] || { branchTag: '', projectTag: '' },
        };
      });
    } else if (txTab === 'purchases') {
      list = (client.purchases || []).map(p => {
        const key = txDimensionKey('purchases', p.id);
        return {
          id: p.id,
          key,
          date: normalizeIsoDate(p.date),
          ref: p.invoiceNo || '',
          party: p.supplierName || 'Supplier',
          desc: p.accountTitle || p.transactionDetails || 'Purchase',
          amount: Number(p.amount || 0),
          tag: dimensions.assignments[key] || { branchTag: '', projectTag: '' },
        };
      });
    } else {
      list = (client.journalVouchers || []).map(jv => {
        const key = txDimensionKey('jv', jv.id);
        const totalDr = (jv.lines || []).reduce((s, l) => s + Number(l.debit || 0), 0);
        return {
          id: jv.id,
          key,
          date: normalizeIsoDate(jv.date),
          ref: jv.reference || '',
          party: 'Journal Voucher',
          desc: jv.memo || '',
          amount: totalDr,
          tag: dimensions.assignments[key] || { branchTag: '', projectTag: '' },
        };
      });
    }

    return list
      .filter(r => {
        if (onlyUnassigned && (r.tag.branchTag || r.tag.projectTag)) return false;
        if (!q) return true;
        return `${r.date} ${r.ref} ${r.party} ${r.desc} ${r.tag.branchTag} ${r.tag.projectTag}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [client, dimensions.assignments, onlyUnassigned, txSearch, txTab]);

  const handleExportPnlCsv = () => {
    const legalName = getClientLegalDisplayName(client);
    const title = pnlMode === 'branch' ? `P&L by Branch / Class (${pnlYear})` : `Job / Project Profitability (${pnlYear})`;
    const rows: any[][] = [
      [legalName],
      [title],
      [],
      [pnlMode === 'branch' ? 'Branch / Class' : 'Project / Job', 'Sales Txns', 'Expense Txns', 'Net Revenue', 'Net Expenses', 'Net Profit', 'Margin %'],
      ...pnlRows.map(r => [
        r.label,
        r.salesCount,
        r.purchaseCount,
        Number(r.revenue.toFixed(2)),
        Number(r.expenses.toFixed(2)),
        Number(r.netProfit.toFixed(2)),
        r.marginPct !== null ? `${r.marginPct.toFixed(1)}%` : '',
      ]),
      [
        'TOTAL',
        pnlRows.reduce((s, r) => s + r.salesCount, 0),
        pnlRows.reduce((s, r) => s + r.purchaseCount, 0),
        Number(pnlTotals.revenue.toFixed(2)),
        Number(pnlTotals.expenses.toFixed(2)),
        Number(pnlTotals.netProfit.toFixed(2)),
        pnlTotals.marginPct !== null ? `${pnlTotals.marginPct.toFixed(1)}%` : '',
      ],
    ];
    generateCSV(`${pnlMode}-profitability-${pnlYear}.csv`, rows);
  };

  const toggleSelectRow = (key: string) => {
    setSelectedKeys(prev => (prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]));
  };

  const applyBulk = () => {
    if (selectedKeys.length === 0) return;
    const patch: Partial<TransactionDimensionTag> = {};
    if (bulkBranch) patch.branchTag = bulkBranch === '__CLEAR__' ? '' : bulkBranch;
    if (bulkProject) patch.projectTag = bulkProject === '__CLEAR__' ? '' : bulkProject;
    if (!('branchTag' in patch) && !('projectTag' in patch)) return;

    const items = selectedKeys.map(k => {
      const idx = k.indexOf(':');
      return { txType: k.slice(0, idx) as DimensionTxType, txId: k.slice(idx + 1) };
    });
    onBulkAssign(items, patch);
    setSelectedKeys([]);
    setBulkBranch('');
    setBulkProject('');
  };

  return (
    <div className="space-y-5">
      {/* 1. Catalog Setup: Branches/Classes & Projects/Jobs */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-black text-slate-900 dark:text-white">
              Branches / Classes ({dimensions.branches.length})
            </h3>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newBranch}
              onChange={e => setNewBranch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && newBranch.trim()) {
                  onAddDimension('branch', newBranch.trim());
                  setNewBranch('');
                }
              }}
              placeholder="e.g., Main Branch, Makati, Online Store..."
              className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => {
                if (!newBranch.trim()) return;
                onAddDimension('branch', newBranch.trim());
                setNewBranch('');
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5" />
              Add
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {dimensions.branches.length === 0 ? (
              <span className="text-xs text-slate-400">No branches or classes defined yet.</span>
            ) : (
              dimensions.branches.map(b => (
                <span
                  key={b}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300"
                >
                  {b}
                  <button
                    type="button"
                    onClick={() => onRemoveDimension('branch', b)}
                    className="hover:text-rose-600"
                    aria-label={`Remove ${b}`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm">
          <div className="flex items-center gap-2">
            <FolderKanban className="w-4 h-4 text-purple-600" />
            <h3 className="text-sm font-black text-slate-900 dark:text-white">
              Projects / Jobs ({dimensions.projects.length})
            </h3>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newProject}
              onChange={e => setNewProject(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && newProject.trim()) {
                  onAddDimension('project', newProject.trim());
                  setNewProject('');
                }
              }}
              placeholder="e.g., Fit-Out Project A, Q4 Retainer..."
              className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => {
                if (!newProject.trim()) return;
                onAddDimension('project', newProject.trim());
                setNewProject('');
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5" />
              Add
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {dimensions.projects.length === 0 ? (
              <span className="text-xs text-slate-400">No projects or jobs defined yet.</span>
            ) : (
              dimensions.projects.map(p => (
                <span
                  key={p}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-purple-50 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300"
                >
                  {p}
                  <button
                    type="button"
                    onClick={() => onRemoveDimension('project', p)}
                    className="hover:text-rose-600"
                    aria-label={`Remove ${p}`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      {/* 2. Instant P&L by Branch / Job Profitability Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setPnlMode('branch')}
                className={cn(
                  'px-3 py-1 rounded-md text-xs font-bold transition-all',
                  pnlMode === 'branch'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                )}
              >
                P&amp;L by Branch / Class
              </button>
              <button
                type="button"
                onClick={() => setPnlMode('project')}
                className={cn(
                  'px-3 py-1 rounded-md text-xs font-bold transition-all',
                  pnlMode === 'project'
                    ? 'bg-purple-600 text-white shadow-sm'
                    : 'text-slate-500'
                )}
              >
                Job / Project Profitability
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={pnlYear}
              onChange={e => setPnlYear(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
            >
              {yearChoices.map(y => (
                <option key={y} value={y}>
                  Year {y}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleExportPnlCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <FileDown className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700">
                <th className="px-4 py-2.5 text-left font-bold text-slate-600 dark:text-slate-300">
                  {pnlMode === 'branch' ? 'Branch / Class' : 'Project / Job'}
                </th>
                <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Sales Txns</th>
                <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Expense Txns</th>
                <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Net Revenue</th>
                <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Net Expenses</th>
                <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Net Profit</th>
                <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Margin %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {pnlRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-slate-400">
                    No sales or purchase transactions found for {pnlYear}.
                  </td>
                </tr>
              ) : (
                pnlRows.map(r => (
                  <tr key={r.label} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-bold text-slate-900 dark:text-white">{r.label}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-600 dark:text-slate-300">{r.salesCount}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-600 dark:text-slate-300">{r.purchaseCount}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">{fmtPeso(r.revenue)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">{fmtPeso(r.expenses)}</td>
                    <td
                      className={cn(
                        'px-4 py-2.5 text-right font-mono tabular-nums font-bold',
                        r.netProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                      )}
                    >
                      {fmtPeso(r.netProfit)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {r.marginPct !== null ? `${r.marginPct.toFixed(1)}%` : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {pnlRows.length > 0 && (
              <tfoot>
                <tr className="bg-slate-100/90 dark:bg-slate-800 border-t-2 border-slate-300 dark:border-slate-700 font-bold">
                  <td className="px-4 py-2.5 text-slate-900 dark:text-white">TOTAL</td>
                  <td className="px-4 py-2.5 text-right font-mono">{pnlRows.reduce((s, r) => s + r.salesCount, 0)}</td>
                  <td className="px-4 py-2.5 text-right font-mono">{pnlRows.reduce((s, r) => s + r.purchaseCount, 0)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{fmtPeso(pnlTotals.revenue)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{fmtPeso(pnlTotals.expenses)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{fmtPeso(pnlTotals.netProfit)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {pnlTotals.marginPct !== null ? `${pnlTotals.marginPct.toFixed(1)}%` : '—'}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* 3. Transaction Tagging Workbench */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                Transaction Tagging Workbench
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'sales', label: `Sales (${(client.sales || []).length})` },
                  { id: 'purchases', label: `Purchases (${(client.purchases || []).length})` },
                  { id: 'jv', label: `JVs (${(client.journalVouchers || []).length})` },
                ] as Array<{ id: DimensionTxType; label: string }>
              ).map(t => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setTxTab(t.id);
                    setSelectedKeys([]);
                  }}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-bold transition-all',
                    txTab === t.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={txSearch}
                onChange={e => setTxSearch(e.target.value)}
                placeholder="Search transactions by ref, party, account, or tag..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
              />
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyUnassigned}
                onChange={e => setOnlyUnassigned(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Unassigned only
            </label>
          </div>

          {selectedKeys.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900">
              <span className="text-xs font-bold text-blue-800 dark:text-blue-200">
                {selectedKeys.length} selected:
              </span>
              <select
                value={bulkBranch}
                onChange={e => setBulkBranch(e.target.value)}
                className="px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Set Branch...</option>
                <option value="__CLEAR__">(Clear Branch)</option>
                {dimensions.branches.map(b => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <select
                value={bulkProject}
                onChange={e => setBulkProject(e.target.value)}
                className="px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Set Project...</option>
                <option value="__CLEAR__">(Clear Project)</option>
                {dimensions.projects.map(p => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={applyBulk}
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
              >
                Apply to Selected
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 z-10">
              <tr>
                <th className="px-3 py-2 w-8">
                  <input
                    type="checkbox"
                    checked={txRows.length > 0 && selectedKeys.length === txRows.length}
                    onChange={e => setSelectedKeys(e.target.checked ? txRows.map(r => r.key) : [])}
                    className="rounded border-slate-300 text-blue-600"
                  />
                </th>
                <th className="px-3 py-2 text-left font-bold text-slate-600 dark:text-slate-300">Date</th>
                <th className="px-3 py-2 text-left font-bold text-slate-600 dark:text-slate-300">Ref</th>
                <th className="px-3 py-2 text-left font-bold text-slate-600 dark:text-slate-300">Party / Account</th>
                <th className="px-3 py-2 text-right font-bold text-slate-600 dark:text-slate-300">Amount</th>
                <th className="px-3 py-2 text-left font-bold text-slate-600 dark:text-slate-300">Branch / Class</th>
                <th className="px-3 py-2 text-left font-bold text-slate-600 dark:text-slate-300">Project / Job</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {txRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-slate-400">
                    No matching transactions.
                  </td>
                </tr>
              ) : (
                txRows.slice(0, 150).map(r => (
                  <tr key={r.key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selectedKeys.includes(r.key)}
                        onChange={() => toggleSelectRow(r.key)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                    </td>
                    <td className="px-3 py-2 font-mono whitespace-nowrap">{r.date || '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap font-semibold">{r.ref || '—'}</td>
                    <td className="px-3 py-2 max-w-[240px] truncate" title={`${r.party} — ${r.desc}`}>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{r.party}</span>
                      {r.desc ? <span className="text-slate-400 ml-1">· {r.desc}</span> : null}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">{fmtPeso(r.amount)}</td>
                    <td className="px-3 py-2">
                      <select
                        value={r.tag.branchTag}
                        onChange={e =>
                          onAssignTx(txTab, r.id, { ...r.tag, branchTag: e.target.value })
                        }
                        className="px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                      >
                        <option value="">Unassigned</option>
                        {dimensions.branches.map(b => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <select
                        value={r.tag.projectTag}
                        onChange={e =>
                          onAssignTx(txTab, r.id, { ...r.tag, projectTag: e.target.value })
                        }
                        className="px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                      >
                        <option value="">Unassigned</option>
                        {dimensions.projects.map(p => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

interface ScheduledPacksProps {
  client: Client;
  dimensions: ClientDimensionsState;
  allReports: ReportDefinition[];
  schedules: ScheduledReportPack[];
  onSaveSchedule: (pack: ScheduledReportPack) => void;
  onDeleteSchedule: (id: string) => void;
  onToggleActive: (id: string) => void;
}

export function ScheduledPacksPanel({
  client,
  dimensions,
  allReports,
  schedules,
  onSaveSchedule,
  onDeleteSchedule,
  onToggleActive,
}: ScheduledPacksProps) {
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<'weekly' | 'monthly' | 'quarterly'>('monthly');
  const [scheduleDay, setScheduleDay] = useState('1');
  const [recipients, setRecipients] = useState('');
  const [selectedReportIds, setSelectedReportIds] = useState<string[]>([
    'mat-sales-customer-12m',
    'cmp-expenses-account-yoy',
    'fin-gl-account-summary',
  ]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const toggleRep = (id: string) => {
    setSelectedReportIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const handleCreate = () => {
    if (selectedReportIds.length === 0) return;
    const pack: ScheduledReportPack = {
      id: `pack-${Date.now()}`,
      name: name.trim() || `${frequency.charAt(0).toUpperCase() + frequency.slice(1)} Executive Report Pack`,
      frequency,
      scheduleDay,
      recipients: recipients.trim(),
      reportIds: [...selectedReportIds],
      isActive: true,
      updatedAt: new Date().toISOString(),
    };
    onSaveSchedule(pack);
    setName('');
    setRecipients('');
  };

  const handleDownloadPackCsv = (pack: ScheduledReportPack) => {
    const legalName = getClientLegalDisplayName(client);
    const rows: any[][] = [
      [legalName],
      [`Report Pack: ${pack.name}`],
      [`Generated: ${new Date().toISOString().slice(0, 10)}`],
      [],
    ];

    pack.reportIds.forEach(rid => {
      const def = allReports.find(r => r.id === rid);
      if (!def) return;
      const res = executeReport(client, def, '', dimensions);
      rows.push([`=== ${def.name} (${res.dateRangeLabel}) ===`]);
      rows.push(res.columns.map(c => c.label));
      res.rows.forEach(r => {
        rows.push(res.columns.map(c => r[c.key] ?? ''));
      });
      rows.push(
        res.columns.map((c, idx) =>
          idx === 0 ? 'TOTAL' : c.key in res.totals ? Number(res.totals[c.key].toFixed(2)) : ''
        )
      );
      rows.push([]);
    });

    const slug = pack.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    generateCSV(`${slug || 'report-pack'}.csv`, rows);
  };

  const handleCopyDigest = async (pack: ScheduledReportPack) => {
    const legalName = getClientLegalDisplayName(client);
    const lines: string[] = [
      `${legalName} — ${pack.name}`,
      `Generated: ${new Date().toLocaleDateString()}`,
      '',
    ];

    pack.reportIds.forEach(rid => {
      const def = allReports.find(r => r.id === rid);
      if (!def) return;
      const res = executeReport(client, def, '', dimensions);
      const totalStr = Object.entries(res.totals)
        .filter(([k]) => k !== '_groupCount' && k !== '_varPct')
        .slice(0, 3)
        .map(([k, v]) => {
          const col = res.columns.find(c => c.key === k);
          return `${col?.label || k}: ${fmtPeso(v)}`;
        })
        .join(' | ');
      lines.push(`• ${def.name} (${res.dateRangeLabel}) — ${res.rows.length} rows${totalStr ? ` · ${totalStr}` : ''}`);
    });

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedId(pack.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-5">
      {/* Create New Pack */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-sm">
        <div className="flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-blue-600" />
          <h3 className="text-sm font-black text-slate-900 dark:text-white">
            Create Scheduled Report Pack
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            type="text"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Pack Name (e.g., Monthly Client Digest)"
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
          <select
            value={frequency}
            onChange={e => setFrequency(e.target.value as any)}
            className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
          </select>
          <input
            type="text"
            value={scheduleDay}
            onChange={e => setScheduleDay(e.target.value)}
            placeholder="Day (e.g., Monday or 1st)"
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
          <input
            type="text"
            value={recipients}
            onChange={e => setRecipients(e.target.value)}
            placeholder="Recipients (comma-separated emails)"
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
            Included Reports ({selectedReportIds.length} selected)
          </div>
          <div className="max-h-44 overflow-y-auto flex flex-wrap gap-1.5 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {allReports.map(rep => {
              const active = selectedReportIds.includes(rep.id);
              return (
                <button
                  key={rep.id}
                  type="button"
                  onClick={() => toggleRep(rep.id)}
                  className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-all',
                    active
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                  )}
                >
                  {active && <Check className="w-3 h-3" />}
                  {rep.name}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={selectedReportIds.length === 0}
            onClick={handleCreate}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold"
          >
            <Plus className="w-3.5 h-3.5" />
            Save Scheduled Pack
          </button>
        </div>
      </div>

      {/* Existing Packs */}
      <div className="space-y-3">
        {schedules.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-400">
            No scheduled report packs saved yet. Create one above to bundle multi-report CSV exports or copy executive email digests in 1 click.
          </div>
        ) : (
          schedules.map(pack => (
            <div
              key={pack.id}
              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 shadow-sm"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">{pack.name}</h4>
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                      pack.isActive
                        ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    )}
                  >
                    {pack.isActive ? `${pack.frequency} · Day ${pack.scheduleDay}` : 'Paused'}
                  </span>
                </div>
                <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                  <span>{pack.reportIds.length} reports bundled</span>
                  {pack.recipients && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <Mail className="w-3 h-3" />
                        {pack.recipients}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadPackCsv(pack)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  <Play className="w-3 h-3" />
                  Run &amp; Export Pack CSV
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyDigest(pack)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold"
                >
                  {copiedId === pack.id ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === pack.id ? 'Copied Digest!' : 'Copy Email Digest'}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleActive(pack.id)}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {pack.isActive ? 'Pause' : 'Resume'}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteSchedule(pack.id)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20"
                  aria-label="Delete schedule"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
