/**
 * AccountingFirmGppAllocation.tsx — Custom UI Variant for General Professional
 * Partnerships (GPPs) & Accounting Firms (slot `page.pl`).
 *
 * GPP Partner Allocation Schedule:
 *   - Computes live Distributable Net Income from CAPOTBOOKS P&L for the chosen year/period
 *   - Manages Partner roster (Name, TIN, Role, Profit-Sharing %, linked GL Capital & Drawing accounts)
 *   - Breaks down Net Income per partner + rolls forward Partner Capital & Drawings
 *   - Flags BIR Form 1702-EX / RR 11-2018 EWT tier (10% <= ₱720k, 15% > ₱720k)
 *   - Exports CSV for BIR Form 1702-EX & eAFS attachments + Print support
 *   - Toggle to view alongside or switch to the standard Profit & Loss (`Universal`)
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.pl`.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Download,
  Edit3,
  Equal,
  FileSpreadsheet,
  PieChart,
  Plus,
  Printer,
  Scale,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import {
  getAccountBalances,
  getClientLegalDisplayName,
  getCurrentYear,
  getProfitAndLossForRange,
  getProfitAndLossTotals,
} from '../../lib/accountingBalances';
import { printReportPage } from '../../lib/reportPrint';
import { cn, generateCSV } from '../../lib/utils';

interface AccountingFirmGppAllocationProps {
  Universal?: React.ComponentType<any>;
}

type PeriodKey = 'full_year' | 'q1' | 'q2' | 'q3' | 'q4' | 'ytd';

interface GppPartner {
  id: string;
  name: string;
  tin: string;
  role: 'Managing Partner' | 'General Partner' | 'Industrial Partner';
  sharePct: number;
  capitalAccountId: string;
  drawingAccountId: string;
  manualCapital: number;
  manualDrawings: number;
}

const fmtPeso = (n: number): string => {
  const val = Number(n) || 0;
  const abs = Math.abs(val).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return val < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

const pad2 = (n: number) => String(n).padStart(2, '0');

function resolvePeriodRange(year: number, period: PeriodKey) {
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  switch (period) {
    case 'q1':
      return { start: `${year}-01-01`, end: `${year}-03-31`, label: `Q1 ${year}` };
    case 'q2':
      return { start: `${year}-04-01`, end: `${year}-06-30`, label: `Q2 ${year}` };
    case 'q3':
      return { start: `${year}-07-01`, end: `${year}-09-30`, label: `Q3 ${year}` };
    case 'q4':
      return { start: `${year}-10-01`, end: `${year}-12-31`, label: `Q4 ${year}` };
    case 'ytd': {
      const end = year === now.getFullYear() ? todayIso : `${year}-12-31`;
      return { start: `${year}-01-01`, end, label: `YTD ${year} (thru ${end})` };
    }
    case 'full_year':
    default:
      return { start: `${year}-01-01`, end: `${year}-12-31`, label: `FY ${year}` };
  }
}

export default function AccountingFirmGppAllocation({
  Universal,
}: AccountingFirmGppAllocationProps) {
  const canExportGpp = usePermission('export_data');
  const { currentClient, currentClientId, showToast } = useAccounting();

  const defaultYear = useMemo(
    () => (currentClient ? getCurrentYear(currentClient) : new Date().getFullYear()),
    [currentClient]
  );

  const [viewMode, setViewMode] = useState<'both' | 'schedule' | 'pl'>('both');
  const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
  const [period, setPeriod] = useState<PeriodKey>('full_year');
  const [taxReconcilingAdj, setTaxReconcilingAdj] = useState<string>('0');
  const [partners, setPartners] = useState<GppPartner[]>([]);
  const [editingPartner, setEditingPartner] = useState<GppPartner | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  const storageKey = currentClientId ? `capot_gpp_partners_${currentClientId}` : '';

  // Load saved partners per client
  useEffect(() => {
    if (!storageKey) {
      setPartners([]);
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setPartners(parsed);
          return;
        }
      }
    } catch {
      // ignore corrupted storage
    }
    setPartners([]);
  }, [storageKey]);

  const persistPartners = (next: GppPartner[]) => {
    setPartners(next);
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  };

  // Compute P&L Net Income for selected period
  const plSummary = useMemo(() => {
    if (!currentClient) {
      return { revenue: 0, expenses: 0, netIncome: 0, label: `FY ${selectedYear}` };
    }
    const range = resolvePeriodRange(selectedYear, period);
    const totals =
      period === 'full_year'
        ? getProfitAndLossTotals(currentClient, selectedYear)
        : getProfitAndLossForRange(currentClient, range.start, range.end);

    const revenue = Number(totals.totalRevenue || 0);
    const expenses = Number(totals.totalExpenses || 0) + Number(totals.totalCostOfSales || 0);
    const netIncome = Number(totals.netIncome || 0);
    return { revenue, expenses, netIncome, label: range.label };
  }, [currentClient, period, selectedYear]);

  // Extract Equity / Capital / Drawing GL accounts for linking
  const equityAccounts = useMemo(() => {
    if (!currentClient) return [];
    const balances = getAccountBalances(currentClient, selectedYear);
    return balances
      .filter(({ account }) => {
        const t = String(account.type || '').toLowerCase();
        const n = String(account.name || '').toLowerCase();
        return (
          t.includes('equity') ||
          t.includes('capital') ||
          /capital|drawing|withdrawal|partner/i.test(n)
        );
      })
      .map(({ account, endingBalance }) => ({
        id: String(account.id),
        name: String(account.name || ''),
        code: String((account as any).code || ''),
        balance: Number(endingBalance || 0),
        isDrawing: /drawing|withdrawal/i.test(String(account.name || '')),
      }));
  }, [currentClient, selectedYear]);

  const equityBalanceById = useMemo(() => {
    const map = new Map<string, number>();
    equityAccounts.forEach((a) => map.set(a.id, a.balance));
    return map;
  }, [equityAccounts]);

  const adjNumber = Number(taxReconcilingAdj) || 0;
  const distributableNetIncome = plSummary.netIncome + adjNumber;

  const totalSharePct = useMemo(
    () => partners.reduce((s, p) => s + (Number(p.sharePct) || 0), 0),
    [partners]
  );
  const isShareBalanced = partners.length === 0 || Math.abs(totalSharePct - 100) < 0.01;

  // Compute per-partner rows
  const partnerRows = useMemo(() => {
    return partners.map((p) => {
      const pct = Number(p.sharePct) || 0;
      const netIncomeShare = Math.round(distributableNetIncome * (pct / 100) * 100) / 100;
      const capitalBal = p.capitalAccountId
        ? equityBalanceById.get(p.capitalAccountId) ?? 0
        : Number(p.manualCapital || 0);
      const drawingBal = p.drawingAccountId
        ? Math.abs(equityBalanceById.get(p.drawingAccountId) ?? 0)
        : Math.abs(Number(p.manualDrawings || 0));
      const endingCapital = capitalBal + netIncomeShare - drawingBal;
      // RR 11-2018: 10% EWT on GPP partner distributive share <= ₱720,000; 15% if > ₱720,000
      const ewtRate = netIncomeShare > 720000 ? 0.15 : 0.10;
      const estimatedEwt = netIncomeShare > 0 ? Math.round(netIncomeShare * ewtRate * 100) / 100 : 0;

      return {
        partner: p,
        capitalBal,
        netIncomeShare,
        drawingBal,
        endingCapital,
        ewtRate,
        estimatedEwt,
      };
    });
  }, [distributableNetIncome, equityBalanceById, partners]);

  const scheduleTotals = useMemo(() => {
    return partnerRows.reduce(
      (acc, r) => ({
        capital: acc.capital + r.capitalBal,
        share: acc.share + r.netIncomeShare,
        drawings: acc.drawings + r.drawingBal,
        ending: acc.ending + r.endingCapital,
        ewt: acc.ewt + r.estimatedEwt,
      }),
      { capital: 0, share: 0, drawings: 0, ending: 0, ewt: 0 }
    );
  }, [partnerRows]);

  const handleEqualSplit = () => {
    if (partners.length === 0) return;
    const base = Math.floor((10000 / partners.length)) / 100;
    const remainder = Math.round((100 - base * partners.length) * 100) / 100;
    const updated = partners.map((p, idx) => ({
      ...p,
      sharePct: idx === 0 ? Math.round((base + remainder) * 100) / 100 : base,
    }));
    persistPartners(updated);
    showToast('Applied equal profit-sharing split (100%)');
  };

  const handleSavePartner = (saved: GppPartner) => {
    const exists = partners.some((p) => p.id === saved.id);
    const next = exists
      ? partners.map((p) => (p.id === saved.id ? saved : p))
      : [...partners, saved];
    persistPartners(next);
    setEditingPartner(null);
    setIsAdding(false);
    showToast(`${exists ? 'Updated' : 'Added'} partner ${saved.name}`);
  };

  const handleDeletePartner = (id: string) => {
    const target = partners.find((p) => p.id === id);
    if (!target) return;
    if (!window.confirm(`Remove partner "${target.name}" from the allocation schedule?`)) return;
    persistPartners(partners.filter((p) => p.id !== id));
    showToast(`Removed partner ${target.name}`);
  };

  const handleExportCsv = () => {
    const headers = [
      'Partner Name',
      'TIN',
      'Role',
      'Profit-Sharing %',
      'Capital Balance (GL/Beg)',
      `Share in Net Income (${plSummary.label})`,
      'Less: Partner Drawings',
      'Ending Capital Balance',
      'Est. EWT Rate (RR 11-2018)',
      'Est. EWT Amount (Form 2307)',
    ];
    const rows = partnerRows.map((r) => [
      r.partner.name,
      r.partner.tin,
      r.partner.role,
      `${r.partner.sharePct.toFixed(2)}%`,
      r.capitalBal.toFixed(2),
      r.netIncomeShare.toFixed(2),
      r.drawingBal.toFixed(2),
      r.endingCapital.toFixed(2),
      `${(r.ewtRate * 100).toFixed(0)}%`,
      r.estimatedEwt.toFixed(2),
    ]);
    rows.push([
      'TOTAL',
      '',
      '',
      `${totalSharePct.toFixed(2)}%`,
      scheduleTotals.capital.toFixed(2),
      scheduleTotals.share.toFixed(2),
      scheduleTotals.drawings.toFixed(2),
      scheduleTotals.ending.toFixed(2),
      '',
      scheduleTotals.ewt.toFixed(2),
    ]);
    const entitySlug = (getClientLegalDisplayName(currentClient) || 'GPP')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .slice(0, 32);
    if (!canExportGpp) { toast.error('You do not have permission to export GPP schedules.'); return; }
    if (!assertPaidExportAllowed('GPP Partner Allocation CSV exports')) return;
    generateCSV(
      `CAPOTBOOKS-GPP-Partner-Allocation-${entitySlug}-${selectedYear}.csv`,
      [headers, ...rows]
    );
  };

  const entityName = getClientLegalDisplayName(currentClient) || 'Active Entity';

  return (
    <div className="space-y-6 pb-10">
      {/* Top Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            <Scale className="h-3.5 w-3.5" />
            GPP Practice · BIR Form 1702-EX Support
          </span>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-2xl">
            GPP Partner Allocation Schedule
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 sm:text-sm">
            {entityName} — Partner profit-sharing breakdown of Net Income, Capital & Drawings rollforward.
          </p>
        </div>

        {Universal && (
          <div className="inline-flex self-start rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:self-auto">
            {(
              [
                ['both', 'Allocation + P&L'],
                ['schedule', 'Allocation Only'],
                ['pl', 'Standard P&L'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewMode(id)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-semibold transition',
                  viewMode === id
                    ? 'bg-slate-900 text-white dark:bg-indigo-600'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* GPP Partner Allocation Section */}
      {viewMode !== 'pl' && (
        <div className="space-y-4">
          {/* Period & Action Controls */}
          <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
              <Calendar className="h-4 w-4 text-indigo-500" />
              <span>Period:</span>
            </div>

            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              {[defaultYear - 2, defaultYear - 1, defaultYear, defaultYear + 1].map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
              {(
                [
                  ['full_year', 'Full Year'],
                  ['q1', 'Q1'],
                  ['q2', 'Q2'],
                  ['q3', 'Q3'],
                  ['q4', 'Q4'],
                  ['ytd', 'YTD'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPeriod(id)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-semibold transition',
                    period === id
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                1702-EX Adj (₱):
              </label>
              <input
                type="number"
                step="0.01"
                value={taxReconcilingAdj}
                onChange={(e) => setTaxReconcilingAdj(e.target.value)}
                title="Optional reconciling adjustment (non-deductible / non-taxable items) to arrive at distributable taxable income"
                className="w-28 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-right font-mono text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {partners.length > 1 && (
                <button
                  type="button"
                  onClick={handleEqualSplit}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Equal className="h-3.5 w-3.5" />
                  Equal Split
                </button>
              )}
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={partners.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => printReportPage()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Printer className="h-3.5 w-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingPartner(null);
                  setIsAdding(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Partner
              </button>
            </div>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Distributable Net Income
                </span>
                <FileSpreadsheet className="h-4 w-4 text-indigo-500" />
              </div>
              <p className="mt-1.5 text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">
                {fmtPeso(distributableNetIncome)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                P&L Net Income ({plSummary.label}): {fmtPeso(plSummary.netIncome)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Partners & Share Total
                </span>
                <PieChart className="h-4 w-4 text-indigo-500" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <p className="text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">
                  {totalSharePct.toFixed(2)}%
                </p>
                {isShareBalanced ? (
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-emerald-600">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Balanced
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-rose-600">
                    <AlertTriangle className="h-3.5 w-3.5" /> Must equal 100%
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {partners.length} active partner{partners.length === 1 ? '' : 's'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                  Total Partner Drawings
                </span>
                <Users className="h-4 w-4 text-amber-500" />
              </div>
              <p className="mt-1.5 text-xl font-bold text-amber-700 dark:text-amber-300 sm:text-2xl">
                {fmtPeso(scheduleTotals.drawings)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Withdrawals / advances to partners
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  Total Ending Capital
                </span>
                <Scale className="h-4 w-4 text-emerald-500" />
              </div>
              <p className="mt-1.5 text-xl font-bold text-emerald-700 dark:text-emerald-300 sm:text-2xl">
                {fmtPeso(scheduleTotals.ending)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Est. EWT (2307): {fmtPeso(scheduleTotals.ewt)}
              </p>
            </div>
          </div>

          {/* Partner Allocation Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800">
                <thead className="bg-slate-50 dark:bg-slate-800/70">
                  <tr>
                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Partner & TIN
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Share %
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Capital Balance
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                      Share in Net Income
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                      Less: Drawings
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                      Ending Capital
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Est. EWT (10%/15%)
                    </th>
                    <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {partnerRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="px-6 py-10 text-center text-sm text-slate-500 dark:text-slate-400"
                      >
                        No partners configured yet. Click <strong>Add Partner</strong> to set up profit-sharing percentages and link Partner Capital / Drawing accounts.
                      </td>
                    </tr>
                  ) : (
                    partnerRows.map((row) => (
                      <tr
                        key={row.partner.id}
                        className="transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      >
                        <td className="px-4 py-3">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {row.partner.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                            <span>{row.partner.role}</span>
                            {row.partner.tin && <span>· TIN {row.partner.tin}</span>}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                          {row.partner.sharePct.toFixed(2)}%
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-700 dark:text-slate-300">
                          {fmtPeso(row.capitalBal)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          {fmtPeso(row.netIncomeShare)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-amber-700 dark:text-amber-300">
                          ({fmtPeso(row.drawingBal)})
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300">
                          {fmtPeso(row.endingCapital)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-600 dark:text-slate-300">
                          <div>{fmtPeso(row.estimatedEwt)}</div>
                          <div className="text-[10px] text-slate-400">
                            {(row.ewtRate * 100).toFixed(0)}% EWT
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setIsAdding(false);
                                setEditingPartner(row.partner);
                              }}
                              title="Edit partner"
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeletePartner(row.partner.id)}
                              title="Remove partner"
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {partnerRows.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold dark:border-slate-700 dark:bg-slate-800/80">
                    <tr>
                      <td className="px-4 py-3 text-xs uppercase tracking-wider text-slate-700 dark:text-slate-200">
                        Total Partners ({partnerRows.length})
                      </td>
                      <td
                        className={cn(
                          'whitespace-nowrap px-3 py-3 text-right font-mono text-xs',
                          isShareBalanced ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600'
                        )}
                      >
                        {totalSharePct.toFixed(2)}%
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-800 dark:text-slate-200">
                        {fmtPeso(scheduleTotals.capital)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-indigo-700 dark:text-indigo-300">
                        {fmtPeso(scheduleTotals.share)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-amber-700 dark:text-amber-300">
                        ({fmtPeso(scheduleTotals.drawings)})
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-emerald-700 dark:text-emerald-300">
                        {fmtPeso(scheduleTotals.ending)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-700 dark:text-slate-200">
                        {fmtPeso(scheduleTotals.ewt)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
              <strong>BIR Form 1702-EX Note:</strong> A General Professional Partnership (GPP) is exempt from corporate income tax, but must report each partner&apos;s distributive share in Net Income. Under RR 11-2018, partner distributions are subject to 10% EWT if gross share is ₱720,000 or less, or 15% if exceeding ₱720,000 (issue BIR Form 2307).
            </div>
          </div>
        </div>
      )}

      {/* Standard Profit & Loss Statement */}
      {viewMode !== 'schedule' && Universal && (
        <div className="pt-2">
          <Universal />
        </div>
      )}

      {/* Add / Edit Partner Modal */}
      {(isAdding || editingPartner) && (
        <PartnerModal
          initial={editingPartner}
          equityAccounts={equityAccounts}
          onClose={() => {
            setIsAdding(false);
            setEditingPartner(null);
          }}
          onSave={handleSavePartner}
        />
      )}
    </div>
  );
}

interface PartnerModalProps {
  initial: GppPartner | null;
  equityAccounts: Array<{ id: string; name: string; code: string; balance: number; isDrawing: boolean }>;
  onClose: () => void;
  onSave: (partner: GppPartner) => void;
}

function PartnerModal({ initial, equityAccounts, onClose, onSave }: PartnerModalProps) {
  const [name, setName] = useState(initial?.name || '');
  const [tin, setTin] = useState(initial?.tin || '');
  const [role, setRole] = useState<GppPartner['role']>(initial?.role || 'General Partner');
  const [sharePct, setSharePct] = useState(initial ? String(initial.sharePct) : '');
  const [capitalAccountId, setCapitalAccountId] = useState(initial?.capitalAccountId || '');
  const [drawingAccountId, setDrawingAccountId] = useState(initial?.drawingAccountId || '');
  const [manualCapital, setManualCapital] = useState(
    initial?.manualCapital ? String(initial.manualCapital) : ''
  );
  const [manualDrawings, setManualDrawings] = useState(
    initial?.manualDrawings ? String(initial.manualDrawings) : ''
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSave({
      id: initial?.id || crypto.randomUUID(),
      name: name.trim(),
      tin: tin.trim(),
      role,
      sharePct: Math.max(0, Math.min(100, Number(sharePct) || 0)),
      capitalAccountId,
      drawingAccountId,
      manualCapital: Number(manualCapital) || 0,
      manualDrawings: Number(manualDrawings) || 0,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            {initial ? 'Edit GPP Partner' : 'Add GPP Partner'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              Partner Full Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Juan Dela Cruz, CPA"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Partner TIN
              </label>
              <input
                type="text"
                value={tin}
                onChange={(e) => setTin(e.target.value)}
                placeholder="000-000-000-000"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Profit-Sharing % *
              </label>
              <input
                type="number"
                required
                step="0.01"
                min="0"
                max="100"
                value={sharePct}
                onChange={(e) => setSharePct(e.target.value)}
                placeholder="50.00"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              Partner Role
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as GppPartner['role'])}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="Managing Partner">Managing Partner</option>
              <option value="General Partner">General Partner</option>
              <option value="Industrial Partner">Industrial Partner</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Linked Capital GL Account
              </label>
              <select
                value={capitalAccountId}
                onChange={(e) => setCapitalAccountId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="">Manual / Unlinked</option>
                {equityAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code ? `${a.code} — ` : ''}{a.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Linked Drawing GL Account
              </label>
              <select
                value={drawingAccountId}
                onChange={(e) => setDrawingAccountId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="">Manual / Unlinked</option>
                {equityAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code ? `${a.code} — ` : ''}{a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {(!capitalAccountId || !drawingAccountId) && (
            <div className="grid grid-cols-2 gap-3">
              {!capitalAccountId && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Manual Capital Bal (₱)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualCapital}
                    onChange={(e) => setManualCapital(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
              )}
              {!drawingAccountId && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Manual Drawings (₱)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualDrawings}
                    onChange={(e) => setManualDrawings(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
            >
              {initial ? 'Update Partner' : 'Save Partner'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
