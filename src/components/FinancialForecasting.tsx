// FinancialForecasting.tsx — Dev-Only 3-Statement Financial Statements Forecasting (up to 3 Years)
//
// Integrated PFRS / PAS 1 / PAS 7 projection model:
//   - Income Statement (Revenue -> EBITDA -> EBIT -> EBT -> BIR/Custom Tax -> Net Income)
//   - Statement of Financial Position (Assets = Liabilities + Equity guaranteed to ₱0.00)
//   - Statement of Cash Flows (Indirect Method — Operating, Investing, Financing)
//   - Key Ratios & Multi-Year Visual Trend Chart
//
// Strictly gated as DEV-ONLY (ADMIN_ONLY_PAGES + ADMIN_ONLY_ROUTES).
// Zero sample client data: derives baseline strictly from active client GL.

import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Landmark,
  Printer,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Wallet,
  AlertTriangle,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import {
  formatAccountAmount,
  getClientLegalDisplayName,
  getCurrentYear,
} from '../lib/accountingBalances';
import { printReportPage } from '../lib/reportPrint';
import { resolveTaxpayerComplianceBlueprint } from '../lib/taxpayerComplianceMatrix';
import {
  buildForecastCsv,
  buildScenarioAssumptions,
  extractForecastBaseline,
  runFinancialForecast,
  type ForecastAssumptions,
  type ForecastHorizon,
  type ForecastScenarioKey,
  type ForecastYearColumn,
} from '../lib/financialForecastEngine';
import type { Client } from '../types';

type StatementTab = 'all' | 'is' | 'bs' | 'cf' | 'ratios';

function fmtPeso(n: number): string {
  const rounded = Math.abs(n) < 0.005 ? 0 : n;
  return formatAccountAmount(rounded);
}

function fmtPct(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(1)}%`;
}

function fmtRatio(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(2)}x`;
}

function fmtCompactPeso(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}₱${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${sign}₱${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}₱${(abs / 1_000).toFixed(0)}K`;
  return `${sign}₱${abs.toFixed(0)}`;
}

interface ForecastChartProps {
  columns: ForecastYearColumn[];
}

function ForecastTrendChart({ columns }: ForecastChartProps) {
  const maxVal = Math.max(
    1,
    ...columns.flatMap((c) => [Math.abs(c.revenue), Math.abs(c.netIncome), Math.abs(c.endingCash)]),
  );
  const chartHeight = 170;
  const barWidth = 22;
  const groupGap = 36;
  const groupWidth = barWidth * 3 + 12;
  const svgWidth = Math.max(360, columns.length * (groupWidth + groupGap) + 60);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Multi-Year Financial Trajectory
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Revenue, Net Income, and Ending Cash across Base Actual and Projected Years
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11px] font-semibold">
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span className="w-2.5 h-2.5 rounded-sm bg-blue-600 inline-block" /> Revenue
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" /> Net Income
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" /> Ending Cash
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${svgWidth} ${chartHeight + 54}`}
          className="w-full min-w-[360px] max-h-[240px]"
          role="img"
          aria-label="Financial Forecast Bar Chart"
        >
          {/* Horizontal gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = 20 + chartHeight * (1 - t);
            return (
              <g key={t}>
                <line
                  x1={48}
                  y1={y}
                  x2={svgWidth - 12}
                  y2={y}
                  className="stroke-slate-200 dark:stroke-slate-700"
                  strokeDasharray={t === 0 ? undefined : '3 3'}
                  strokeWidth={1}
                />
                <text
                  x={44}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-400 dark:fill-slate-500 text-[9px] font-mono"
                >
                  {fmtCompactPeso(maxVal * t)}
                </text>
              </g>
            );
          })}

          {columns.map((col, idx) => {
            const x0 = 64 + idx * (groupWidth + groupGap);
            const series = [
              { val: col.revenue, fill: '#2563eb', label: 'Rev' },
              { val: col.netIncome, fill: col.netIncome >= 0 ? '#10b981' : '#ef4444', label: 'NI' },
              { val: col.endingCash, fill: col.endingCash >= 0 ? '#f59e0b' : '#f43f5e', label: 'Cash' },
            ];
            return (
              <g key={col.year}>
                {series.map((s, sIdx) => {
                  const h = Math.max(2, (Math.abs(s.val) / maxVal) * chartHeight);
                  const y = 20 + chartHeight - h;
                  const x = x0 + sIdx * (barWidth + 4);
                  return (
                    <g key={s.label}>
                      <rect
                        x={x}
                        y={y}
                        width={barWidth}
                        height={h}
                        rx={3}
                        fill={s.fill}
                        opacity={col.isActual ? 0.78 : 0.95}
                      >
                        <title>{`${col.label} — ${s.label}: ${fmtPeso(s.val)}`}</title>
                      </rect>
                    </g>
                  );
                })}
                <text
                  x={x0 + groupWidth / 2}
                  y={chartHeight + 38}
                  textAnchor="middle"
                  className="fill-slate-700 dark:fill-slate-200 text-[10px] font-bold"
                >
                  FY {col.year}
                </text>
                <text
                  x={x0 + groupWidth / 2}
                  y={chartHeight + 50}
                  textAnchor="middle"
                  className="fill-slate-400 dark:fill-slate-500 text-[9px]"
                >
                  {col.isActual ? 'Actual' : `Proj Y${idx}`}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

interface StatementRowProps {
  label: string;
  values: Array<string>;
  bold?: boolean;
  indent?: boolean;
  subtle?: boolean;
  highlight?: 'none' | 'total' | 'accent' | 'check_ok' | 'check_err';
}

function StatementRow({
  label,
  values,
  bold = false,
  indent = false,
  subtle = false,
  highlight = 'none',
}: StatementRowProps) {
  const rowCls =
    highlight === 'total'
      ? 'bg-slate-100/90 dark:bg-slate-800/80 border-t border-b border-slate-300 dark:border-slate-600'
      : highlight === 'accent'
        ? 'bg-indigo-50/80 dark:bg-indigo-950/40 border-t-2 border-b-2 border-indigo-300 dark:border-indigo-700'
        : highlight === 'check_ok'
          ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-t border-emerald-200 dark:border-emerald-800'
          : highlight === 'check_err'
            ? 'bg-rose-50/80 dark:bg-rose-950/40 border-t border-rose-300 dark:border-rose-700'
            : 'border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50/70 dark:hover:bg-slate-800/40';

  return (
    <tr className={rowCls}>
      <td
        className={`py-2 px-3 text-xs ${
          indent ? 'pl-6' : ''
        } ${
          bold
            ? 'font-bold text-slate-900 dark:text-slate-100'
            : subtle
              ? 'text-slate-500 dark:text-slate-400'
              : 'text-slate-700 dark:text-slate-200'
        }`}
      >
        {label}
      </td>
      {values.map((val, i) => (
        <td
          key={i}
          className={`py-2 px-3 text-right text-xs font-mono tabular-nums whitespace-nowrap ${
            bold
              ? 'font-bold text-slate-900 dark:text-slate-100'
              : subtle
                ? 'text-slate-500 dark:text-slate-400'
                : 'text-slate-700 dark:text-slate-200'
          } ${i === 0 ? 'bg-slate-50/60 dark:bg-slate-800/30' : ''}`}
        >
          {val}
        </td>
      ))}
    </tr>
  );
}

export function FinancialForecasting() {
  const { currentClient, businessProfile } = useAccounting();
  const { userRole, isAdmin } = useAuth();

  const entity = currentClient || businessProfile;
  const defaultYear = currentClient ? getCurrentYear(currentClient) : new Date().getFullYear();
  const [baseYear, setBaseYear] = useState<number>(defaultYear);
  const [activeTab, setActiveTab] = useState<StatementTab>('all');
  const [showDrivers, setShowDrivers] = useState<boolean>(true);

  const blueprint = useMemo(
    () => resolveTaxpayerComplianceBlueprint(entity, { userRole, isAdmin }),
    [entity, userRole, isAdmin],
  );

  const entityName =
    getClientLegalDisplayName(entity as Partial<Client> | null) || 'Active Business Entity';

  const baseline = useMemo(
    () => extractForecastBaseline(currentClient || null, baseYear, blueprint),
    [currentClient, baseYear, blueprint],
  );

  const [assumptions, setAssumptions] = useState<ForecastAssumptions>(() =>
    buildScenarioAssumptions(baseline, 'base', 3),
  );

  // Re-anchor assumptions cleanly when active client or base year changes
  useEffect(() => {
    setAssumptions((prev) =>
      buildScenarioAssumptions(
        baseline,
        prev.scenario === 'custom' ? 'base' : prev.scenario,
        prev.horizonYears,
      ),
    );
  }, [baseline]);

  const forecast = useMemo(
    () => runFinancialForecast(baseline, assumptions, blueprint),
    [baseline, assumptions, blueprint],
  );

  const yearChoices = useMemo(() => {
    const nowY = new Date().getFullYear();
    return [nowY + 1, nowY, nowY - 1, nowY - 2, nowY - 3];
  }, []);

  const handleScenarioSelect = (scenario: Exclude<ForecastScenarioKey, 'custom'>) => {
    setAssumptions((prev) => ({
      ...buildScenarioAssumptions(baseline, scenario, prev.horizonYears),
      manualBaseRevenue: prev.manualBaseRevenue,
      manualBaseCash: prev.manualBaseCash,
      manualBaseEquity: prev.manualBaseEquity,
    }));
  };

  const handleHorizonChange = (h: ForecastHorizon) => {
    setAssumptions((prev) => ({ ...prev, horizonYears: h }));
  };

  const updateDriver = <K extends keyof ForecastAssumptions>(
    key: K,
    value: ForecastAssumptions[K],
  ) => {
    setAssumptions((prev) => ({
      ...prev,
      scenario: 'custom',
      [key]: value,
    }));
  };

  const updateGrowthRate = (index: 0 | 1 | 2, val: number) => {
    setAssumptions((prev) => {
      const next: [number, number, number] = [...prev.revenueGrowthRates] as [number, number, number];
      next[index] = Number.isFinite(val) ? val : 0;
      return { ...prev, scenario: 'custom', revenueGrowthRates: next };
    });
  };

  const handleExportCsv = () => {
    const csv = buildForecastCsv(entityName, forecast);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Financial_Forecast_${forecast.baseYear}_to_${forecast.baseYear + forecast.horizonYears}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    printReportPage(
      `${forecast.horizonYears}-Year Financial Statements Forecast — ${entityName}`,
      {
        sourceSelector: '#financial-forecast-print-root',
        subtitle: `Base FY ${forecast.baseYear} → Projected FY ${forecast.baseYear + 1}–${forecast.baseYear + forecast.horizonYears} | Tax Basis: ${forecast.taxRegimeLabel}`,
      },
    );
  };

  const lastCol = forecast.columns[forecast.columns.length - 1];

  const renderTableHeader = () => (
    <thead>
      <tr className="bg-slate-50 dark:bg-slate-800/90 border-b border-slate-200 dark:border-slate-700">
        <th className="py-2.5 px-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
          Account / Line Item (₱)
        </th>
        {forecast.columns.map((c) => (
          <th
            key={c.year}
            className={`py-2.5 px-3 text-right text-[11px] font-bold uppercase tracking-wide whitespace-nowrap ${
              c.isActual
                ? 'bg-slate-100/80 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                : 'text-indigo-700 dark:text-indigo-300'
            }`}
          >
            {c.label}
          </th>
        ))}
      </tr>
    </thead>
  );

  return (
    <div className="space-y-5 pb-10">
      <PageHeader
        title="Financial Statements Forecasting"
        subtitle={`Integrated 3-Statement Projection (Income Statement, Balance Sheet & Cash Flows) — Up to 3 Years`}
        icon={<TrendingUp className="w-6 h-6 text-amber-600 dark:text-amber-400" />}
      />

      {/* Top Controls Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Badges */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-mono font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
              <ShieldCheck className="w-3.5 h-3.5" />
              DEV ONLY
            </span>
            <span className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">
              {forecast.taxRegimeLabel}
            </span>
            <span className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              {blueprint.pfrs.label}
            </span>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={baseYear}
              onChange={(e) => setBaseYear(Number(e.target.value))}
              aria-label="Base Actual Fiscal Year"
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-bold font-mono text-slate-700 dark:text-slate-200"
            >
              {yearChoices.map((y) => (
                <option key={y} value={y}>
                  Base FY {y}
                </option>
              ))}
            </select>

            {/* Horizon selector: 1 / 2 / 3 Years */}
            <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-600 overflow-hidden">
              {([1, 2, 3] as ForecastHorizon[]).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => handleHorizonChange(h)}
                  className={`px-2.5 py-1.5 text-xs font-bold transition-colors ${
                    assumptions.horizonYears === h
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {h}Y
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Export CSV
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-indigo-600 text-white text-xs font-semibold hover:bg-slate-800 dark:hover:bg-indigo-700 transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Forecast
            </button>
          </div>
        </div>

        {/* Scenario Bar + Driver Drawer Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 mr-1">
              Scenario:
            </span>
            {(
              [
                { id: 'base', label: 'Base Case' },
                { id: 'optimistic', label: 'Optimistic' },
                { id: 'conservative', label: 'Conservative' },
              ] as const
            ).map((sc) => (
              <button
                key={sc.id}
                type="button"
                onClick={() => handleScenarioSelect(sc.id)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                  assumptions.scenario === sc.id
                    ? 'bg-amber-500 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-amber-50 dark:hover:bg-slate-700'
                }`}
              >
                {sc.label}
              </button>
            ))}
            {assumptions.scenario === 'custom' && (
              <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300">
                Custom
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleScenarioSelect('base')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
            <button
              type="button"
              onClick={() => setShowDrivers((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Assumptions
              {showDrivers ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Empty Ledger Manual Seed Notice (zero hardcoded sample client data) */}
      {!baseline.hasLedgerData && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/80 dark:bg-amber-950/30 p-4 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 dark:text-amber-200">
              <span className="font-bold">No posted ledger balances found for FY {baseYear}.</span>{' '}
              Post transactions in this client or enter optional starting baseline figures below to run a projection.
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                Starting Base Revenue (₱)
              </span>
              <input
                type="number"
                min={0}
                step={10000}
                value={assumptions.manualBaseRevenue ?? ''}
                placeholder="0"
                onChange={(e) =>
                  updateDriver(
                    'manualBaseRevenue',
                    e.target.value === '' ? undefined : Number(e.target.value),
                  )
                }
                className="mt-1 w-full rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                Starting Cash Balance (₱)
              </span>
              <input
                type="number"
                step={10000}
                value={assumptions.manualBaseCash ?? ''}
                placeholder="0"
                onChange={(e) =>
                  updateDriver(
                    'manualBaseCash',
                    e.target.value === '' ? undefined : Number(e.target.value),
                  )
                }
                className="mt-1 w-full rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                Starting Capital / Equity (₱)
              </span>
              <input
                type="number"
                step={10000}
                value={assumptions.manualBaseEquity ?? ''}
                placeholder="0"
                onChange={(e) =>
                  updateDriver(
                    'manualBaseEquity',
                    e.target.value === '' ? undefined : Number(e.target.value),
                  )
                }
                className="mt-1 w-full rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </label>
          </div>
        </div>
      )}

      {/* Collapsible Driver Assumptions Panel */}
      {showDrivers && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Growth & Margins */}
            <div className="space-y-2.5">
              <h4 className="text-[11px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                Revenue & Margins
              </h4>
              <div className="grid grid-cols-3 gap-1.5">
                {([0, 1, 2] as const).map((idx) => (
                  <label key={idx} className="block">
                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                      Y{idx + 1} Growth %
                    </span>
                    <input
                      type="number"
                      step={0.5}
                      disabled={idx + 1 > assumptions.horizonYears}
                      value={assumptions.revenueGrowthRates[idx]}
                      onChange={(e) => updateGrowthRate(idx, Number(e.target.value))}
                      className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100 disabled:opacity-40"
                    />
                  </label>
                ))}
              </div>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Cost of Sales (% of Revenue)
                </span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={assumptions.cogsPercentOfRevenue}
                  onChange={(e) => updateDriver('cogsPercentOfRevenue', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  OpEx Annual Growth (%)
                </span>
                <input
                  type="number"
                  step={0.5}
                  value={assumptions.opexGrowthRate}
                  onChange={(e) => updateDriver('opexGrowthRate', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>

            {/* Working Capital */}
            <div className="space-y-2.5">
              <h4 className="text-[11px] font-bold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                Working Capital (Days)
              </h4>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  A/R Days (DSO)
                </span>
                <input
                  type="number"
                  min={0}
                  max={365}
                  step={1}
                  value={assumptions.arDays}
                  onChange={(e) => updateDriver('arDays', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Inventory Days (DIO)
                </span>
                <input
                  type="number"
                  min={0}
                  max={365}
                  step={1}
                  value={assumptions.inventoryDays}
                  onChange={(e) => updateDriver('inventoryDays', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  A/P Days (DPO)
                </span>
                <input
                  type="number"
                  min={0}
                  max={365}
                  step={1}
                  value={assumptions.apDays}
                  onChange={(e) => updateDriver('apDays', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>

            {/* CapEx & PPE */}
            <div className="space-y-2.5">
              <h4 className="text-[11px] font-bold uppercase tracking-wide text-amber-600 dark:text-amber-400">
                CapEx & Fixed Assets
              </h4>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Annual CapEx (₱)
                </span>
                <input
                  type="number"
                  min={0}
                  step={5000}
                  value={assumptions.annualCapex}
                  onChange={(e) => updateDriver('annualCapex', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Depreciation Rate (% of Gross PPE)
                </span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={assumptions.depreciationRatePct}
                  onChange={(e) => updateDriver('depreciationRatePct', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Dividends / Drawings (% of Net Income)
                </span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={assumptions.dividendPayoutPct}
                  onChange={(e) => updateDriver('dividendPayoutPct', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>

            {/* Financing & Tax */}
            <div className="space-y-2.5">
              <h4 className="text-[11px] font-bold uppercase tracking-wide text-rose-600 dark:text-rose-400">
                Financing & Income Tax
              </h4>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="block">
                  <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                    Annual Debt Δ (₱)
                  </span>
                  <input
                    type="number"
                    step={10000}
                    value={assumptions.annualDebtChange}
                    onChange={(e) => updateDriver('annualDebtChange', Number(e.target.value))}
                    className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                    Interest Rate %
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={assumptions.interestRatePct}
                    onChange={(e) => updateDriver('interestRatePct', Number(e.target.value))}
                    className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                </label>
              </div>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Annual Capital Injection (₱)
                </span>
                <input
                  type="number"
                  min={0}
                  step={10000}
                  value={assumptions.annualEquityInjection}
                  onChange={(e) => updateDriver('annualEquityInjection', Number(e.target.value))}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <div className="flex items-end gap-1.5">
                <label className="block flex-1">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Tax Basis
                  </span>
                  <select
                    value={assumptions.taxMode}
                    onChange={(e) =>
                      updateDriver('taxMode', e.target.value as ForecastAssumptions['taxMode'])
                    }
                    className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="bir_blueprint">BIR Profile Auto</option>
                    <option value="custom_rate">Custom Rate %</option>
                  </select>
                </label>
                {assumptions.taxMode === 'custom_rate' && (
                  <label className="block w-20">
                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                      Rate %
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      step={1}
                      value={assumptions.customTaxRatePct}
                      onChange={(e) => updateDriver('customTaxRatePct', Number(e.target.value))}
                      className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                    />
                  </label>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>{forecast.horizonYears}Y Cumulative Revenue</span>
            <BarChart3 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          </div>
          <div className="mt-1.5 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {fmtPeso(forecast.cumulativeRevenue)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            CAGR: {fmtPct(forecast.revenueCagrPct)} · Y{forecast.horizonYears}: {fmtCompactPeso(lastCol.revenue)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>{forecast.horizonYears}Y Cumulative Net Income</span>
            <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div
            className={`mt-1.5 text-lg font-bold font-mono tabular-nums ${
              forecast.cumulativeNetIncome >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {fmtPeso(forecast.cumulativeNetIncome)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            Y{forecast.horizonYears} Net Margin: {fmtPct(lastCol.netMarginPct)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>Projected Ending Cash (FY {lastCol.year})</span>
            <Wallet className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          </div>
          <div
            className={`mt-1.5 text-lg font-bold font-mono tabular-nums ${
              lastCol.endingCash >= 0
                ? 'text-slate-900 dark:text-white'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {fmtPeso(lastCol.endingCash)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            {forecast.horizonYears}Y Free Cash Flow: {fmtCompactPeso(forecast.cumulativeFreeCashFlow)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>3-Statement Integrity</span>
            <Landmark className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 text-sm font-bold text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {forecast.allBalanced ? 'All Years Balanced' : 'Check Imbalance'}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            Y{forecast.horizonYears} Assets: {fmtCompactPeso(lastCol.totalAssets)}
          </div>
        </div>
      </div>

      {/* Multi-Year Chart */}
      <ForecastTrendChart columns={forecast.columns} />

      {/* Statement View Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { id: 'all', label: 'All 3 Statements' },
            { id: 'is', label: 'Income Statement' },
            { id: 'bs', label: 'Balance Sheet' },
            { id: 'cf', label: 'Cash Flow Statement' },
            { id: 'ratios', label: 'Financial Ratios' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
              activeTab === tab.id
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Printable 3-Statement Container */}
      <div id="financial-forecast-print-root" className="space-y-5">
        {/* 1. Projected Income Statement */}
        {(activeTab === 'all' || activeTab === 'is') && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Projected Statement of Comprehensive Income (Profit &amp; Loss)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {entityName} · {forecast.horizonYears}-Year Forecast (in Philippine Pesos)
                </p>
              </div>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                PAS 1
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                {renderTableHeader()}
                <tbody>
                  <StatementRow label="Revenue / Net Sales" values={forecast.columns.map((c) => fmtPeso(c.revenue))} bold />
                  <StatementRow
                    label="YoY Revenue Growth (%)"
                    values={forecast.columns.map((c) => fmtPct(c.revenueGrowthPct))}
                    subtle
                    indent
                  />
                  <StatementRow label="Less: Cost of Sales / Direct Costs" values={forecast.columns.map((c) => fmtPeso(-c.cogs))} indent />
                  <StatementRow label="Gross Profit" values={forecast.columns.map((c) => fmtPeso(c.grossProfit))} bold highlight="total" />
                  <StatementRow label="Less: Operating Expenses (excl. Dep & Int)" values={forecast.columns.map((c) => fmtPeso(-c.otherOpEx))} indent />
                  <StatementRow label="EBITDA" values={forecast.columns.map((c) => fmtPeso(c.ebitda))} bold highlight="total" />
                  <StatementRow label="Less: Depreciation & Amortization" values={forecast.columns.map((c) => fmtPeso(-c.depreciation))} indent />
                  <StatementRow label="Operating Income (EBIT)" values={forecast.columns.map((c) => fmtPeso(c.ebit))} bold />
                  <StatementRow label="Less: Interest Expense / Finance Costs" values={forecast.columns.map((c) => fmtPeso(-c.interestExpense))} indent />
                  <StatementRow label="Income Before Income Tax (EBT)" values={forecast.columns.map((c) => fmtPeso(c.ebt))} bold />
                  <StatementRow label={`Less: Income Tax (${forecast.taxRegimeLabel})`} values={forecast.columns.map((c) => fmtPeso(-c.incomeTax))} indent />
                  <StatementRow label="Net Income / (Loss)" values={forecast.columns.map((c) => fmtPeso(c.netIncome))} bold highlight="accent" />
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 2. Projected Balance Sheet */}
        {(activeTab === 'all' || activeTab === 'bs') && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Projected Statement of Financial Position (Balance Sheet)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  As of December 31 · Ending Cash linked to Indirect Cash Flow Statement
                </p>
              </div>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                PAS 1
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                {renderTableHeader()}
                <tbody>
                  <StatementRow label="ASSETS" values={forecast.columns.map(() => '')} bold />
                  <StatementRow label="Cash and Cash Equivalents" values={forecast.columns.map((c) => fmtPeso(c.cash))} indent />
                  <StatementRow label="Accounts Receivable" values={forecast.columns.map((c) => fmtPeso(c.accountsReceivable))} indent />
                  <StatementRow label="Inventory" values={forecast.columns.map((c) => fmtPeso(c.inventory))} indent />
                  <StatementRow label="Other Current Assets" values={forecast.columns.map((c) => fmtPeso(c.otherCurrentAssets))} indent />
                  <StatementRow label="Total Current Assets" values={forecast.columns.map((c) => fmtPeso(c.totalCurrentAssets))} bold highlight="total" />
                  <StatementRow label="Gross Property, Plant & Equipment" values={forecast.columns.map((c) => fmtPeso(c.grossPpe))} indent />
                  <StatementRow label="Less: Accumulated Depreciation" values={forecast.columns.map((c) => fmtPeso(-c.accumulatedDepreciation))} indent />
                  <StatementRow label="Net Property, Plant & Equipment" values={forecast.columns.map((c) => fmtPeso(c.netPpe))} indent bold />
                  <StatementRow label="Other Non-Current Assets" values={forecast.columns.map((c) => fmtPeso(c.otherNonCurrentAssets))} indent />
                  <StatementRow label="Total Non-Current Assets" values={forecast.columns.map((c) => fmtPeso(c.totalNonCurrentAssets))} bold highlight="total" />
                  <StatementRow label="TOTAL ASSETS" values={forecast.columns.map((c) => fmtPeso(c.totalAssets))} bold highlight="accent" />

                  <StatementRow label="LIABILITIES AND EQUITY" values={forecast.columns.map(() => '')} bold />
                  <StatementRow label="Accounts Payable" values={forecast.columns.map((c) => fmtPeso(c.accountsPayable))} indent />
                  <StatementRow label="Other Current Liabilities" values={forecast.columns.map((c) => fmtPeso(c.otherCurrentLiabilities))} indent />
                  <StatementRow label="Total Current Liabilities" values={forecast.columns.map((c) => fmtPeso(c.totalCurrentLiabilities))} bold highlight="total" />
                  <StatementRow label="Non-Current Liabilities / Long-Term Debt" values={forecast.columns.map((c) => fmtPeso(c.nonCurrentLiabilities))} indent />
                  <StatementRow label="Total Liabilities" values={forecast.columns.map((c) => fmtPeso(c.totalLiabilities))} bold highlight="total" />
                  <StatementRow label="Share / Owner Capital" values={forecast.columns.map((c) => fmtPeso(c.shareCapital))} indent />
                  <StatementRow label="Retained Earnings / Accumulated Profits" values={forecast.columns.map((c) => fmtPeso(c.retainedEarnings))} indent />
                  <StatementRow label="Total Equity" values={forecast.columns.map((c) => fmtPeso(c.totalEquity))} bold highlight="total" />
                  <StatementRow label="TOTAL LIABILITIES AND EQUITY" values={forecast.columns.map((c) => fmtPeso(c.totalLiabilitiesAndEquity))} bold highlight="accent" />
                  <StatementRow
                    label="Balance Check (Total Assets − Total L&E)"
                    values={forecast.columns.map((c) => fmtPeso(c.balanceCheckDiff))}
                    bold
                    highlight={forecast.allBalanced ? 'check_ok' : 'check_err'}
                  />
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 3. Projected Statement of Cash Flows */}
        {(activeTab === 'all' || activeTab === 'cf') && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Projected Statement of Cash Flows (Indirect Method)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Operating, Investing &amp; Financing cash movements driving Ending Cash
                </p>
              </div>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                PAS 7
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                {renderTableHeader()}
                <tbody>
                  <StatementRow label="Operating Activities" values={forecast.columns.map(() => '')} bold />
                  <StatementRow label="Net Income" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfNetIncome)))} indent />
                  <StatementRow label="Add: Depreciation & Amortization" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfDepreciation)))} indent />
                  <StatementRow label="Change in Accounts Receivable" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfChangeInAr)))} indent />
                  <StatementRow label="Change in Inventory" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfChangeInInventory)))} indent />
                  <StatementRow label="Change in Other Current Assets" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfChangeInOtherCA)))} indent />
                  <StatementRow label="Change in Accounts Payable" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfChangeInAp)))} indent />
                  <StatementRow label="Change in Other Current Liabilities" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfChangeInOtherCL)))} indent />
                  <StatementRow label="Net Cash from Operating Activities" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cashFromOperating)))} bold highlight="total" />

                  <StatementRow label="Investing Activities" values={forecast.columns.map(() => '')} bold />
                  <StatementRow label="Capital Expenditures (Additions to PPE)" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfCapex)))} indent />
                  <StatementRow label="Net Cash from Investing Activities" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cashFromInvesting)))} bold highlight="total" />

                  <StatementRow label="Financing Activities" values={forecast.columns.map(() => '')} bold />
                  <StatementRow label="Net Long-Term Debt Issuance / (Repayment)" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfDebtChange)))} indent />
                  <StatementRow label="Capital / Equity Injections" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfEquityInjection)))} indent />
                  <StatementRow label="Dividends / Owner Drawings Paid" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cfDividendsPaid)))} indent />
                  <StatementRow label="Net Cash from Financing Activities" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.cashFromFinancing)))} bold highlight="total" />

                  <StatementRow label="Net Increase / (Decrease) in Cash" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.netCashChange)))} bold />
                  <StatementRow label="Beginning Cash Balance" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.beginningCash)))} subtle indent />
                  <StatementRow label="Ending Cash and Cash Equivalents" values={forecast.columns.map((c) => fmtPeso(c.endingCash))} bold highlight="accent" />
                  <StatementRow label="Free Cash Flow (Operating CF − CapEx)" values={forecast.columns.map((c) => (c.isActual ? '—' : fmtPeso(c.freeCashFlow)))} bold />
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4. Key Financial Ratios */}
        {(activeTab === 'all' || activeTab === 'ratios') && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Projected Financial Ratios &amp; Margin Analysis
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                {renderTableHeader()}
                <tbody>
                  <StatementRow label="Gross Profit Margin (%)" values={forecast.columns.map((c) => fmtPct(c.grossMarginPct))} />
                  <StatementRow label="EBITDA Margin (%)" values={forecast.columns.map((c) => fmtPct(c.ebitdaMarginPct))} />
                  <StatementRow label="Net Profit Margin (%)" values={forecast.columns.map((c) => fmtPct(c.netMarginPct))} bold />
                  <StatementRow label="Current Ratio (Current Assets / Current Liab)" values={forecast.columns.map((c) => fmtRatio(c.currentRatio))} />
                  <StatementRow label="Debt-to-Equity Ratio (Total Liab / Equity)" values={forecast.columns.map((c) => fmtRatio(c.debtToEquity))} />
                  <StatementRow label="Return on Equity (ROE %)" values={forecast.columns.map((c) => fmtPct(c.roePct))} />
                  <StatementRow label="Return on Assets (ROA %)" values={forecast.columns.map((c) => fmtPct(c.roaPct))} />
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
