import React, { useEffect, useMemo, useState } from 'react';
import { Printer, FileDown } from 'lucide-react';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import {
  formatAccountAmount,
  getClientLegalDisplayName,
  getCurrentYear,
  getProfitAndLossForRange,
  getProfitAndLossTotals,
} from '../lib/accountingBalances';
import { generateCSV } from '../lib/utils';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';

type BalanceItem = { account_id: string; account_name: string; period_debit?: number; period_credit?: number; balance?: number };
type PeriodPreset = 'full_year' | 'q1' | 'q2' | 'q3' | 'q4' | 'this_month' | 'ytd' | 'custom';

function resolveRange(year: number, preset: PeriodPreset, customStart: string, customEnd: string) {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  switch (preset) {
    case 'q1':
      return { start: `${year}-01-01`, end: `${year}-03-31`, priorStart: `${year - 1}-01-01`, priorEnd: `${year - 1}-03-31`, label: `Q1 ${year} (Jan 1 – Mar 31, ${year})` };
    case 'q2':
      return { start: `${year}-04-01`, end: `${year}-06-30`, priorStart: `${year - 1}-04-01`, priorEnd: `${year - 1}-06-30`, label: `Q2 ${year} (Apr 1 – Jun 30, ${year})` };
    case 'q3':
      return { start: `${year}-07-01`, end: `${year}-09-30`, priorStart: `${year - 1}-07-01`, priorEnd: `${year - 1}-09-30`, label: `Q3 ${year} (Jul 1 – Sep 30, ${year})` };
    case 'q4':
      return { start: `${year}-10-01`, end: `${year}-12-31`, priorStart: `${year - 1}-10-01`, priorEnd: `${year - 1}-12-31`, label: `Q4 ${year} (Oct 1 – Dec 31, ${year})` };
    case 'this_month': {
      const m = now.getMonth();
      const last = new Date(year, m + 1, 0).getDate();
      const mName = new Date(year, m, 1).toLocaleString('en-US', { month: 'long' });
      return {
        start: `${year}-${pad(m + 1)}-01`,
        end: `${year}-${pad(m + 1)}-${pad(last)}`,
        priorStart: `${year - 1}-${pad(m + 1)}-01`,
        priorEnd: `${year - 1}-${pad(m + 1)}-${pad(new Date(year - 1, m + 1, 0).getDate())}`,
        label: `${mName} ${year}`,
      };
    }
    case 'ytd': {
      const end = year === now.getFullYear() ? todayIso : `${year}-12-31`;
      const priorEnd = `${year - 1}${end.slice(4)}`;
      return { start: `${year}-01-01`, end, priorStart: `${year - 1}-01-01`, priorEnd, label: `Year-to-Date (${year}-01-01 to ${end})` };
    }
    case 'custom': {
      const s = customStart || `${year}-01-01`;
      const e = customEnd || `${year}-12-31`;
      const shiftBack = (iso: string) => `${Math.max(1900, Number(iso.slice(0, 4)) - 1)}${iso.slice(4)}`;
      return { start: s, end: e, priorStart: shiftBack(s), priorEnd: shiftBack(e), label: `For the period ${s} to ${e}` };
    }
    case 'full_year':
    default:
      return { start: `${year}-01-01`, end: `${year}-12-31`, priorStart: `${year - 1}-01-01`, priorEnd: `${year - 1}-12-31`, label: `For the year ended December 31, ${year}` };
  }
}

const fmtPct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`);
const fmtVarPct = (cur: number, prior: number) => {
  if (Math.abs(prior) < 0.005) return '—';
  const pct = ((cur - prior) / Math.abs(prior)) * 100;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
};

export function ProfitAndLoss() {
  const canEdit = usePermission('edit_transactions');
  const { currentClient, currentClientId, saveFinancialReportSnapshot } = useAccounting();

  const glYear = getCurrentYear(currentClient || ({ glAccounts: [] } as any));
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const year = selectedYear ?? glYear;
  const [preset, setPreset] = useState<PeriodPreset>('full_year');
  const [customStart, setCustomStart] = useState<string>(`${glYear}-01-01`);
  const [customEnd, setCustomEnd] = useState<string>(`${glYear}-12-31`);
  const [showVerticalPct, setShowVerticalPct] = useState<boolean>(false);
  const [showVariance, setShowVariance] = useState<boolean>(false);
  const [showCodes, setShowCodes] = useState<boolean>(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [drilldown, setDrilldown] = useState<DrilldownTarget | null>(null);

  useEffect(() => {
    setSelectedYear(null);
    setPreset('full_year');
  }, [currentClientId]);

  const range = useMemo(
    () => resolveRange(year, preset, customStart, customEnd),
    [year, preset, customStart, customEnd]
  );

  const totals = useMemo(() => {
    const cli = currentClient || ({ glAccounts: [] } as any);
    if (preset === 'full_year') return getProfitAndLossTotals(cli, year);
    return getProfitAndLossForRange(cli, range.start, range.end);
  }, [currentClient, preset, range.end, range.start, year]);

  const priorTotals = useMemo(() => {
    const cli = currentClient || ({ glAccounts: [] } as any);
    if (preset === 'full_year') return null; // Full year uses existing opening/prior math below
    return getProfitAndLossForRange(cli, range.priorStart, range.priorEnd);
  }, [currentClient, preset, range.priorEnd, range.priorStart]);

  const priorMap = useMemo(() => {
    if (!priorTotals) return null;
    return new Map(priorTotals.balances.map(b => [b.account_id, b]));
  }, [priorTotals]);

  const balances = totals.balances;

  useEffect(() => {
    if (!currentClientId) { setReportError(null); return; }
    setReportError(balances.length ? null : 'No accounts found.');
  }, [currentClientId, balances]);

  if (!currentClient || !currentClientId) return null;

  const { revenue, costs, expenses } = totals;
  const money = 'w-28 py-1.5 text-right font-mono pr-2 whitespace-nowrap';
  const pctCls = 'w-20 py-1.5 text-right font-mono text-xs text-slate-500 pr-2 whitespace-nowrap';

  const cur = (x: BalanceItem, sign: 'revenue' | 'debit') =>
    sign === 'revenue'
      ? Math.max(0, -Number(x.balance || 0))
      : Math.max(0, Number(x.balance || 0));

  const prior = (x: BalanceItem, sign: 'revenue' | 'debit') => {
    if (priorMap) {
      const pm = priorMap.get(x.account_id);
      if (!pm) return 0;
      return sign === 'revenue' ? Math.max(0, -Number(pm.balance || 0)) : Math.max(0, Number(pm.balance || 0));
    }
    const priorSigned = Number(x.balance || 0) - (Number(x.period_debit || 0) - Number(x.period_credit || 0));
    return sign === 'revenue' ? Math.max(0, -priorSigned) : Math.max(0, priorSigned);
  };

  const revenueTotal = revenue.reduce((n, x) => n + cur(x, 'revenue'), 0);
  const costTotal = costs.reduce((n, x) => n + cur(x, 'debit'), 0);
  const expenseTotal = expenses.reduce((n, x) => n + cur(x, 'debit'), 0);
  const grossIncome = revenueTotal - costTotal;
  const netIncome = grossIncome - expenseTotal;

  const priorRevenueTotal = revenue.reduce((n, x) => n + prior(x, 'revenue'), 0);
  const priorCostTotal = costs.reduce((n, x) => n + prior(x, 'debit'), 0);
  const priorExpenseTotal = expenses.reduce((n, x) => n + prior(x, 'debit'), 0);
  const priorGrossIncome = priorRevenueTotal - priorCostTotal;
  const priorNetIncome = priorGrossIncome - priorExpenseTotal;

  const pctOfRev = (v: number) => (Math.abs(revenueTotal) > 0.004 ? (v / revenueTotal) * 100 : null);

  const data = currentClient.plData || {
    companyName: getClientLegalDisplayName(currentClient),
    address: [currentClient.street, currentClient.barangay, currentClient.city, currentClient.zipCode].filter(Boolean).join(', ') || '',
    reportName: 'INCOME STATEMENT',
    period: range.label,
    revenue: [], costOfRevenue: [], operatingExpenses: [], provisionForIncomeTax: '0.00'
  };
  const update = (field: 'companyName' | 'address' | 'reportName', value: string) =>
    saveFinancialReportSnapshot('P&L', { ...data, [field]: value });

  const openDrilldown = (accountId: string, accountName: string) =>
    setDrilldown({ accountId: String(accountId), accountName, year, mode: 'ytd' });

  const extraCols = (showVerticalPct ? 1 : 0) + (showVariance ? 2 : 0);
  const totalColSpan = 3 + extraCols;

  const renderMetricCells = (curVal: number, priorVal: number, isBold = false) => {
    const diff = curVal - priorVal;
    return (
      <>
        <td className={`${money} ${isBold ? 'font-bold' : 'font-semibold group-hover:text-cyan-700 dark:group-hover:text-cyan-300'}`}>
          {formatAccountAmount(curVal)}
        </td>
        {showVerticalPct && <td className={pctCls}>{fmtPct(pctOfRev(curVal))}</td>}
        <td className={`${money} text-slate-400`}>{formatAccountAmount(priorVal)}</td>
        {showVariance && (
          <>
            <td className={`${money} text-xs ${diff > 0.004 ? 'text-emerald-600' : diff < -0.004 ? 'text-rose-600' : 'text-slate-400'}`}>
              {formatAccountAmount(diff)}
            </td>
            <td className={`${pctCls} ${diff > 0.004 ? 'text-emerald-600' : diff < -0.004 ? 'text-rose-600' : 'text-slate-400'}`}>
              {fmtVarPct(curVal, priorVal)}
            </td>
          </>
        )}
      </>
    );
  };

  const renderAccounts = (items: BalanceItem[], sign: 'revenue' | 'debit') => items.length ? items.map(x => (
    <tr
      key={x.account_id}
      onClick={() => openDrilldown(x.account_id, x.account_name)}
      title="Click to inspect General Ledger transactions"
      className="cursor-pointer hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20 transition-colors group"
    >
      <td className="pl-6 py-1.5 group-hover:text-cyan-700 dark:group-hover:text-cyan-300 group-hover:underline underline-offset-2">{showCodes ? (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name) : x.account_name}</td>
      {renderMetricCells(cur(x, sign), prior(x, sign))}
    </tr>
  )) : <tr><td colSpan={totalColSpan} className="pl-6 py-2 text-slate-400">No accounts in this category.</td></tr>;

  type CostLine = (typeof costs)[number];
  const costAmt = (x: CostLine) => cur(x, 'debit');
  const costPrior = (x: CostLine) => prior(x, 'debit');
  const sumCost = (g: CostLine[]) => g.reduce((n, x) => n + costAmt(x), 0);
  const sumCostPrior = (g: CostLine[]) => g.reduce((n, x) => n + costPrior(x), 0);
  const rawMaterials = costs.filter(x => /purchase|raw.?material|materials? used/i.test(x.account_name));
  const directLabor = costs.filter(x => /direct.?labor|wages|salaries|payroll|labor/i.test(x.account_name));
  const factoryOverhead = costs.filter(x => !rawMaterials.includes(x) && !directLabor.includes(x));

  const costItemRow = (x: CostLine) => (
    <tr
      key={x.account_id}
      onClick={() => openDrilldown(x.account_id, x.account_name)}
      title="Click to inspect General Ledger transactions"
      className="cursor-pointer hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20 transition-colors group"
    >
      <td className="pl-6 py-1.5 group-hover:text-cyan-700 dark:group-hover:text-cyan-300 group-hover:underline underline-offset-2">{showCodes ? (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name) : x.account_name}</td>
      {renderMetricCells(costAmt(x), costPrior(x))}
    </tr>
  );

  const colHeaders = (
    <tr className="text-[10px] uppercase text-slate-400 font-bold">
      <td className="pl-6 py-1"></td>
      <td className="w-28 text-right pr-2">{year}</td>
      {showVerticalPct && <td className="w-20 text-right pr-2">% Inc</td>}
      <td className="w-28 text-right pr-2">{year - 1}</td>
      {showVariance && (
        <>
          <td className="w-28 text-right pr-2">Change</td>
          <td className="w-20 text-right pr-2">% Chg</td>
        </>
      )}
    </tr>
  );

  const handleExportCsv = () => {
    const header = ['Section', 'Account', String(year), ...(showVerticalPct ? ['% of Income'] : []), String(year - 1), ...(showVariance ? ['Change', '% Change'] : [])];
    const rowOf = (sec: string, label: string, c: number, p: number) => [
      sec,
      label,
      Number(c.toFixed(2)),
      ...(showVerticalPct ? [fmtPct(pctOfRev(c))] : []),
      Number(p.toFixed(2)),
      ...(showVariance ? [Number((c - p).toFixed(2)), fmtVarPct(c, p)] : []),
    ];
    const rows: any[][] = [
      [data.companyName],
      [data.reportName],
      [range.label],
      [],
      header,
      ...revenue.map(x => rowOf('Revenue', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), cur(x, 'revenue'), prior(x, 'revenue'))),
      rowOf('Revenue', 'TOTAL REVENUE', revenueTotal, priorRevenueTotal),
      ...costs.map(x => rowOf('Cost of Revenue', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), costAmt(x), costPrior(x))),
      rowOf('Cost of Revenue', 'TOTAL COST OF REVENUE', costTotal, priorCostTotal),
      rowOf('Summary', 'GROSS INCOME', grossIncome, priorGrossIncome),
      ...expenses.map(x => rowOf('Operating Expenses', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), cur(x, 'debit'), prior(x, 'debit'))),
      rowOf('Operating Expenses', 'TOTAL OPERATING EXPENSES', expenseTotal, priorExpenseTotal),
      rowOf('Summary', 'NET INCOME (LOSS)', netIncome, priorNetIncome),
    ];
    generateCSV(`profit-and-loss-${year}-${preset}.csv`, rows);
  };

  const yearChoices = [glYear + 1, glYear, glYear - 1, glYear - 2, glYear - 3];

  return (
    <div className="w-full flex flex-col">

      {/* QuickBooks-Style Period & Analysis Toolbar */}
      <div className="no-print px-4 md:px-6 pt-3 flex flex-wrap items-center justify-center gap-2">
        <select
          value={year}
          onChange={e => setSelectedYear(Number(e.target.value))}
          className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
        >
          {yearChoices.map(y => <option key={y} value={y}>Year {y}</option>)}
        </select>

        <select
          value={preset}
          onChange={e => setPreset(e.target.value as PeriodPreset)}
          className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
        >
          <option value="full_year">Full Year</option>
          <option value="ytd">Year-to-Date (YTD)</option>
          <option value="this_month">This Month</option>
          <option value="q1">Q1 (Jan – Mar)</option>
          <option value="q2">Q2 (Apr – Jun)</option>
          <option value="q3">Q3 (Jul – Sep)</option>
          <option value="q4">Q4 (Oct – Dec)</option>
          <option value="custom">Custom Date Range</option>
        </select>

        {preset === 'custom' && (
          <div className="flex items-center gap-1.5 text-xs">
            <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200" />
            <span className="text-slate-400">to</span>
            <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200" />
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowVerticalPct(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${showVerticalPct ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}
        >
          % of Income
        </button>

        <button
          type="button"
          onClick={() => setShowVariance(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${showVariance ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}
        >
          ₱ &amp; % Change
        </button>
        <button
          type="button"
          onClick={() => setShowCodes(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${showCodes ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}
        >
          Show Codes
        </button>
        <button type="button" onClick={handleExportCsv} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700">
          <FileDown className="h-3.5 w-3.5" />CSV
        </button>
        <button type="button" onClick={() => printReportPage('Profit and Loss', { orientation: showVariance || showVerticalPct ? 'landscape' : 'portrait', subtitle: range.label })} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90">
          <Printer className="h-3.5 w-3.5" />Print
        </button>
      </div>

      <div className="p-4 md:p-6 flex-1">
        <div className="p-6 md:p-8 text-sm">
          <div className="text-center mb-8">
            <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.companyName} onChange={e => update('companyName', e.target.value)}
              className="text-xl font-bold text-center uppercase tracking-wide bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto" />
            <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.address} onChange={e => update('address', e.target.value)}
              className="text-center bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto mt-1" />
            <div className="mt-6">
              <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.reportName} onChange={e => update('reportName', e.target.value)}
                className="text-lg font-medium text-center uppercase bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto" />
              <div className="text-center font-medium mt-1">{range.label} (accrual basis)</div>
            </div>
          </div>
          {reportError && <div className="text-sm text-red-600 bg-red-50 dark:bg-red-950/30 rounded-lg p-3 mb-6">{reportError}</div>}
          <div className="max-w-4xl mx-auto space-y-6 overflow-x-auto">
            <section>
              <div className="uppercase mb-2 font-bold">REVENUE</div>
              <table className="w-full"><tbody>{colHeaders}{renderAccounts(revenue, 'revenue')}
                <tr className="font-bold border-t"><td className="pl-6 py-2">TOTAL REVENUE</td>{renderMetricCells(revenueTotal, priorRevenueTotal, true)}</tr>
              </tbody></table>
            </section>
            <section>
              <div className="uppercase mb-2 font-bold">COST OF REVENUE</div>
              <table className="w-full"><tbody>{colHeaders}
                {rawMaterials.length > 0 && (
                  <>
                    <tr><td colSpan={totalColSpan} className="py-1.5 font-bold uppercase">Raw Materials Used:</td></tr>
                    {rawMaterials.map(x => costItemRow(x))}
                    {rawMaterials.length > 1 && (
                      <tr className="font-bold border-t"><td className="pl-6 py-2">Subtotal — Raw Materials</td>{renderMetricCells(sumCost(rawMaterials), sumCostPrior(rawMaterials), true)}</tr>
                    )}
                  </>
                )}
                {directLabor.length > 0 && directLabor.length === 1 && (
                  <tr className="font-bold"><td className="py-2 uppercase">Direct Labor</td>{renderMetricCells(sumCost(directLabor), sumCostPrior(directLabor), true)}</tr>
                )}
                {directLabor.length > 1 && (
                  <>
                    <tr><td colSpan={totalColSpan} className="py-1.5 font-bold uppercase">Direct Labor:</td></tr>
                    {directLabor.map(x => costItemRow(x))}
                    <tr className="font-bold border-t"><td className="pl-6 py-2">Subtotal — Direct Labor</td>{renderMetricCells(sumCost(directLabor), sumCostPrior(directLabor), true)}</tr>
                  </>
                )}
                {factoryOverhead.length > 0 && (
                  <>
                    <tr><td colSpan={totalColSpan} className="py-1.5 font-bold uppercase">Factory Overhead:</td></tr>
                    {factoryOverhead.map(x => costItemRow(x))}
                    {factoryOverhead.length > 1 && (
                      <tr className="font-bold border-t"><td className="pl-6 py-2">Subtotal — Factory Overhead</td>{renderMetricCells(sumCost(factoryOverhead), sumCostPrior(factoryOverhead), true)}</tr>
                    )}
                  </>
                )}
                {costs.length === 0 && <tr><td colSpan={totalColSpan} className="pl-6 py-2 text-slate-400">No accounts in this category.</td></tr>}
                {costs.length > 0 && (
                  <tr className="font-bold border-t"><td className="pl-6 py-2">TOTAL COST OF REVENUE</td>{renderMetricCells(costTotal, priorCostTotal, true)}</tr>
                )}
              </tbody></table>
            </section>
            <table className="w-full"><tbody>
              <tr className="font-bold border-t border-b border-slate-300 dark:border-slate-700">
                <td className="py-2 uppercase">GROSS INCOME</td>
                {renderMetricCells(grossIncome, priorGrossIncome, true)}
              </tr>
            </tbody></table>
            <section>
              <div className="uppercase mb-2 font-bold">OPERATING EXPENSES</div>
              <table className="w-full"><tbody>{colHeaders}{renderAccounts(expenses, 'debit')}
                <tr className="font-bold border-t"><td className="pl-6 py-2">TOTAL OPERATING EXPENSES</td>{renderMetricCells(expenseTotal, priorExpenseTotal, true)}</tr>
              </tbody></table>
            </section>
            <table className="w-full"><tbody>
              <tr className="border-t-2 border-slate-800 dark:border-slate-200 font-bold text-base">
                <td className="py-3 uppercase">NET INCOME (LOSS)</td>
                {renderMetricCells(netIncome, priorNetIncome, true)}
              </tr>
            </tbody></table>
          </div>
        </div>
      </div>
      <AccountDrilldownModal client={currentClient} target={drilldown} onClose={() => setDrilldown(null)} />
    </div>
  );
}
