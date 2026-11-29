import React, { useEffect, useMemo, useState } from 'react';
import { FileDown, Printer } from 'lucide-react';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import {
  formatAccountAmount,
  getAccountBalances,
  getAccountBalancesForRange,
  getClientLegalDisplayName,
  getCurrentYear,
} from '../lib/accountingBalances';
import { generateCSV } from '../lib/utils';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';
import { exportAfBundle, type AfsSheetRow } from '../lib/afsExport';
import { NET_INCOME_ID } from '../utils/fileParser';
import ImportDataModal from './ImportDataModal';
import { useImportedData, ImportedDataToolbar, ReportYearSelect, ReportAmount } from './ImportedData';

type Line = {
  account_id: string; account_name: string; account_type: string;
  balance: number; period_debit: number; period_credit: number; period_balance: number;
  prior_period_debit: number; prior_period_credit: number;
};
type Col = 'cur' | 'prior';

const isDrawing = (x: Line) => ['equity', 'equities', 'capital'].includes((x.account_type || '').toLowerCase()) && (x.account_name || '').toLowerCase().includes('drawing');
const fmtPct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`);
const fmtVarPct = (cur: number, prior: number) => {
  if (Math.abs(prior) < 0.005) return '—';
  const pct = ((cur - prior) / Math.abs(prior)) * 100;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
};

function formatAsOfLabel(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return `As of ${iso}`;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `As of ${d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`;
}

export function BalanceSheet() {
  const canExport = usePermission('export_data');
  const canEdit = usePermission('edit_transactions');

  const { currentClient, currentClientId, saveFinancialReportSnapshot } = useAccounting();
  const [balances, setBalances] = useState<Line[]>([]);
  const [reportError, setReportError] = useState<string | null>(null);

  const glYear = getCurrentYear(currentClient || ({ glAccounts: [] } as any));
  const [reportYear, setReportYear] = useState<number | null>(null);
  const year = reportYear ?? glYear;
  const [customAsOf, setCustomAsOf] = useState<string>('');
  const [showPctAssets, setShowPctAssets] = useState<boolean>(false);
  const [showVariance, setShowVariance] = useState<boolean>(false);
  const [showCodes, setShowCodes] = useState<boolean>(false);

  useEffect(() => {
    setReportYear(null);
    setCustomAsOf('');
  }, [currentClientId]);

  const effectiveAsOf = customAsOf || `${year}-12-31`;
  const effectiveYear = customAsOf ? Number(customAsOf.slice(0, 4)) || year : year;

  // ---- Balance Sheet import ----
  const [importModalOpen, setImportModalOpen] = useState(false);
  const importStorageKey = `bs_import_${currentClientId}`;
  const imported = useImportedData(importStorageKey);
  const importAccounts = useMemo(
    () => ((currentClient?.glAccounts || []) as any[]).map((a) => ({
      id: String(a.accountId || a.id || ''), title: String(a.accountTitle || ''), type: String(a.accountType || ''),
    })),
    [currentClient],
  );
  const impYear = imported.selectedYear ?? imported.years[0] ?? null;
  const impMap = impYear !== null ? imported.amountsFor(impYear) : null;
  const hasImport = impMap !== null;

  useEffect(() => {
    if (!currentClientId || !currentClient) { setBalances([]); setReportError(null); return; }

    if (customAsOf) {
      const yrStart = `${effectiveYear}-01-01`;
      const priorYear = effectiveYear - 1;
      const priorAsOf = `${priorYear}${effectiveAsOf.slice(4)}`;
      const curRange = getAccountBalancesForRange(currentClient, yrStart, effectiveAsOf);
      const priorRange = getAccountBalancesForRange(currentClient, `${priorYear}-01-01`, priorAsOf);
      const priorById = new Map(priorRange.map(b => [String(b.account.id), b]));

      const mapped: Line[] = curRange.map(b => {
        const pr = priorById.get(String(b.account.id));
        return {
          account_id: String(b.account.id),
          account_name: String(b.account.name || ''),
          account_type: String(b.account.type || ''),
          balance: b.endingBalance,
          period_debit: b.periodDebit,
          period_credit: b.periodCredit,
          period_balance: b.periodDebit - b.periodCredit,
          prior_period_debit: pr?.periodDebit || 0,
          prior_period_credit: pr?.periodCredit || 0,
        };
      });
      setBalances(mapped);
      setReportError(mapped.length ? null : 'No accounts found.');
      return;
    }

    const currentBalances = getAccountBalances(currentClient, year);
    const priorBalances = getAccountBalances(currentClient, year - 1);
    const priorById = new Map(priorBalances.map(b => [String(b.account.id), b]));

    const mapped: Line[] = currentBalances.map(b => {
      const prior = priorById.get(String(b.account.id));
      return {
        account_id: String(b.account.id),
        account_name: String(b.account.name || ''),
        account_type: String(b.account.type || ''),
        balance: b.currentYearBalance,
        period_debit: b.currentYearDebit,
        period_credit: b.currentYearCredit,
        period_balance: b.currentYearDebit - b.currentYearCredit,
        prior_period_debit: prior?.currentYearDebit || 0,
        prior_period_credit: prior?.currentYearCredit || 0,
      };
    });
    setBalances(mapped);
    setReportError(mapped.length ? null : 'No accounts found.');
  }, [currentClientId, currentClient, year, customAsOf, effectiveAsOf, effectiveYear]);

  if (!currentClient || !currentClientId) return null;

  const typeIs = (x: Line, list: string[]) => list.includes((x.account_type || '').toLowerCase());
  const assets = balances.filter(x => typeIs(x, ['asset', 'assets']));
  const liabilities = balances.filter(x => typeIs(x, ['liability', 'liabilities']));
  const equityAll = balances.filter(x => typeIs(x, ['equity', 'equities', 'capital']));
  const drawings = equityAll.filter(isDrawing);
  const equity = equityAll.filter(x => !isDrawing(x));

  const amt = (x: Line, sign: 'debit' | 'credit', col: Col) => {
    if (col === 'prior' && hasImport && impMap!.has(x.account_id)) return impMap!.get(x.account_id)!;
    const bal = col === 'cur' ? x.balance : x.balance - x.period_balance;
    return sign === 'debit' ? Math.max(0, bal) : Math.max(0, -bal);
  };
  const drawAmt = (x: Line, col: Col) => {
    if (col === 'prior' && hasImport && impMap!.has(x.account_id)) return Math.abs(impMap!.get(x.account_id)!);
    const bal = col === 'cur' ? x.balance : x.balance - x.period_balance;
    return Math.max(0, bal);
  };
  const glNetIncome = (col: Col) => {
    const d = (x: Line) => (col === 'cur' ? x.period_debit : x.prior_period_debit);
    const c = (x: Line) => (col === 'cur' ? x.period_credit : x.prior_period_credit);
    const rev = balances.filter(x => typeIs(x, ['revenue', 'other income'])).reduce((n, x) => n + Math.max(0, c(x) - d(x)), 0);
    const exp = balances.filter(x => typeIs(x, ['cost', 'costs', 'expense', 'expenses', 'other expense'])).reduce((n, x) => n + Math.max(0, d(x) - c(x)), 0);
    return rev - exp;
  };
  const netIncomeFor = (col: Col) =>
    col === 'prior' && hasImport && impMap!.has(NET_INCOME_ID) ? (impMap!.get(NET_INCOME_ID)!) : glNetIncome(col);

  const totalsFor = (col: Col) => {
    const assetTotal = assets.reduce((n, x) => n + amt(x, 'debit', col), 0);
    const liabilityTotal = liabilities.reduce((n, x) => n + amt(x, 'credit', col), 0);
    const equityAccountsTotal = equity.reduce((n, x) => n + amt(x, 'credit', col), 0);
    const drawingsTotal = drawings.reduce((n, x) => n + drawAmt(x, col), 0);
    const netIncome = netIncomeFor(col);
    const totalEquity = equityAccountsTotal - drawingsTotal + netIncome;
    return { assetTotal, liabilityTotal, netIncome, totalEquity, totalLiabEquity: liabilityTotal + totalEquity };
  };
  const T = totalsFor('cur');
  const P = totalsFor('prior');
  const diffCur = T.assetTotal - T.totalLiabEquity;
  const diffPrior = P.assetTotal - P.totalLiabEquity;

  const pctOfAssets = (v: number) => (Math.abs(T.assetTotal) > 0.004 ? (v / T.assetTotal) * 100 : null);

  const data = currentClient.bsData || {
    companyName: getClientLegalDisplayName(currentClient),
    address: [currentClient.street, currentClient.barangay, currentClient.city, currentClient.zipCode].filter(Boolean).join(', ') || '',
    reportName: 'BALANCE SHEET',
    asOfDate: formatAsOfLabel(effectiveAsOf),
    currentYearLabel: String(effectiveYear),
    priorYearLabel: String(effectiveYear - 1),
    currentAssets: [], ppe: [], currentLiabilities: [], capital: [], certifiedBy: ''
  };
  const update = (field: 'companyName' | 'address' | 'reportName', value: string) =>
    saveFinancialReportSnapshot('Balance Sheet', { ...data, [field]: value });

  const [notes, setNotes] = useState<string>(data.notes || '');
  const [drilldown, setDrilldown] = useState<DrilldownTarget | null>(null);
  const saveNotes = () => saveFinancialReportSnapshot('Balance Sheet', { ...data, notes });

  const rowsFor = (items: Line[], sign: 'debit' | 'credit'): AfsSheetRow[] =>
    items.map(x => ({ account: (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), current: amt(x, sign, 'cur'), prior: amt(x, sign, 'prior') }));

  const handleExportBundle = () => {
    exportAfBundle({
      company: data.companyName,
      period: formatAsOfLabel(effectiveAsOf),
      balanceSheet: [
        ...rowsFor(assets, 'debit'),
        { account: 'TOTAL ASSETS', current: T.assetTotal, prior: P.assetTotal },
        ...rowsFor(liabilities, 'credit'),
        { account: 'TOTAL LIABILITIES', current: T.liabilityTotal, prior: P.liabilityTotal },
        ...rowsFor(equity, 'credit'),
        { account: 'Current Year Net Income', current: T.netIncome, prior: P.netIncome },
        { account: 'TOTAL EQUITY', current: T.totalEquity, prior: P.totalEquity },
      ],
      incomeStatement: [],
      cashFlow: [],
      notes: notes || '(Notes to financial statements — to be completed by the accountant.)',
      filename: `AFS-bundle-${effectiveYear}.xlsx`,
    });
  };

  const handleExportCsv = () => {
    const header = [
      'Section', 'Account', String(effectiveYear),
      ...(showPctAssets ? ['% of Assets'] : []),
      hasImport ? `${impYear} (Imported)` : String(effectiveYear - 1),
      ...(showVariance ? ['Change', '% Change'] : []),
    ];
    const rowOf = (sec: string, label: string, c: number, p: number) => [
      sec, label, Number(c.toFixed(2)),
      ...(showPctAssets ? [fmtPct(pctOfAssets(c))] : []),
      Number(p.toFixed(2)),
      ...(showVariance ? [Number((c - p).toFixed(2)), fmtVarPct(c, p)] : []),
    ];
    const rows: any[][] = [
      [data.companyName],
      [data.reportName],
      [formatAsOfLabel(effectiveAsOf)],
      [],
      header,
      ...assets.map(x => rowOf('Assets', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), amt(x, 'debit', 'cur'), amt(x, 'debit', 'prior'))),
      rowOf('Assets', 'TOTAL ASSETS', T.assetTotal, P.assetTotal),
      ...liabilities.map(x => rowOf('Liabilities', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), amt(x, 'credit', 'cur'), amt(x, 'credit', 'prior'))),
      rowOf('Liabilities', 'TOTAL LIABILITIES', T.liabilityTotal, P.liabilityTotal),
      ...equity.map(x => rowOf('Equity', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), amt(x, 'credit', 'cur'), amt(x, 'credit', 'prior'))),
      ...drawings.map(x => rowOf('Equity', (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name), -drawAmt(x, 'cur'), -drawAmt(x, 'prior'))),
      rowOf('Equity', 'Current Year Net Income (Loss)', T.netIncome, P.netIncome),
      rowOf('Equity', 'TOTAL EQUITY', T.totalEquity, P.totalEquity),
      rowOf('Summary', 'TOTAL LIABILITIES & EQUITY', T.totalLiabEquity, P.totalLiabEquity),
    ];
    generateCSV(`balance-sheet-${effectiveAsOf}.csv`, rows);
  };

  const money = 'w-28 py-1.5 text-right font-mono pr-2 whitespace-nowrap';
  const pctCls = 'w-20 py-1.5 text-right font-mono text-xs text-slate-500 pr-2 whitespace-nowrap';

  const priorCell = (accountId: string, value: number) => {
    if (hasImport && impMap!.has(accountId)) {
      return <ReportAmount api={imported} year={impYear as number} accountId={accountId} value={value} className={`${money} text-slate-400`} />;
    }
    return <td className={`${money} text-slate-400`}>{formatAccountAmount(value)}</td>;
  };

  const varianceCells = (curVal: number, priorVal: number) => {
    if (!showVariance) return null;
    const diff = curVal - priorVal;
    const tone = diff > 0.004 ? 'text-emerald-600' : diff < -0.004 ? 'text-rose-600' : 'text-slate-400';
    return (
      <>
        <td className={`${money} text-xs ${tone}`}>{formatAccountAmount(diff)}</td>
        <td className={`${pctCls} ${tone}`}>{fmtVarPct(curVal, priorVal)}</td>
      </>
    );
  };

  const colHeaders = (
    <tr className="text-[10px] uppercase text-slate-400 font-bold">
      <td className="pl-6 py-1"></td>
      <td className="w-28 text-right pr-2">{effectiveYear}</td>
      {showPctAssets && <td className="w-20 text-right pr-2">% Assets</td>}
      <td className="w-28 text-right pr-2">{hasImport ? `${impYear} ·imported` : effectiveYear - 1}</td>
      {showVariance && (
        <>
          <td className="w-28 text-right pr-2">Change</td>
          <td className="w-20 text-right pr-2">% Chg</td>
        </>
      )}
    </tr>
  );

  const totalRow = (label: string, curVal: number, priorVal: number, cls = 'font-bold border-t') => (
    <tr className={cls}>
      <td className="pl-6 py-2">{label}</td>
      <td className="w-28 text-right font-mono pr-2">{formatAccountAmount(curVal)}</td>
      {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(curVal))}</td>}
      <td className="w-28 text-right font-mono pr-2 text-slate-400">{formatAccountAmount(priorVal)}</td>
      {varianceCells(curVal, priorVal)}
    </tr>
  );

  const openDrilldown = (accountId: string, accountName: string) =>
    setDrilldown({ accountId: String(accountId), accountName, year: effectiveYear, mode: 'asof' });

  const renderAccounts = (items: Line[], sign: 'debit' | 'credit') => items.map(x => {
    const cVal = amt(x, sign, 'cur');
    const pVal = amt(x, sign, 'prior');
    return (
      <tr
        key={x.account_id}
        onClick={() => openDrilldown(x.account_id, x.account_name)}
        title="Click to inspect General Ledger transactions"
        className="cursor-pointer hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20 transition-colors group"
      >
        <td className="pl-6 py-1.5 group-hover:text-cyan-700 dark:group-hover:text-cyan-300 group-hover:underline underline-offset-2">{showCodes ? (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name) : x.account_name}</td>
        <td className={`${money} group-hover:text-cyan-700 dark:group-hover:text-cyan-300 font-semibold`}>{formatAccountAmount(cVal)}</td>
        {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(cVal))}</td>}
        {priorCell(x.account_id, pVal)}
        {varianceCells(cVal, pVal)}
      </tr>
    );
  });

  return (
    <div className="w-full flex flex-col">

      <div className="no-print px-4 md:px-6 pt-4 flex flex-wrap items-center gap-2.5 mb-2">
        <ReportYearSelect year={year} glYear={glYear} importedYears={imported.years} onChange={(y) => { setReportYear(y); setCustomAsOf(''); }} />
        <div className="inline-flex items-center gap-1.5 text-xs">
          <span className="font-semibold text-slate-500">As of:</span>
          <input
            type="date"
            value={customAsOf || `${year}-12-31`}
            onChange={e => setCustomAsOf(e.target.value)}
            className="px-2 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          />
          {customAsOf && (
            <button type="button" onClick={() => setCustomAsOf('')} className="text-[11px] font-semibold text-blue-600 hover:underline">
              Reset Year-End
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowPctAssets(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${showPctAssets ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}
        >
          % of Assets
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
        <ImportedDataToolbar api={imported} pageType="balance-sheet" onImportClick={() => setImportModalOpen(true)} />
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={handleExportCsv} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700">
            <FileDown className="h-3.5 w-3.5" />CSV
          </button>
          <button type="button" onClick={() => printReportPage('Balance Sheet', { orientation: showVariance || showPctAssets ? 'landscape' : 'portrait', subtitle: formatAsOfLabel(effectiveAsOf) })} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90">
            <Printer className="h-3.5 w-3.5" />Print
          </button>
        </div>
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
              <div className="text-center font-medium mt-1">{formatAsOfLabel(effectiveAsOf)}</div>
            </div>
          </div>
          {reportError && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{reportError}</div>}
          {!reportError && balances.length === 0 && <div className="mb-4 text-center text-sm text-slate-400">No accounts found for this client.</div>}
          <div className="max-w-4xl mx-auto space-y-6 overflow-x-auto">
            <section>
              <div className="uppercase mb-2 font-bold">ASSETS</div>
              <table className="w-full"><tbody>{colHeaders}{renderAccounts(assets, 'debit')}
                {totalRow('TOTAL ASSETS', T.assetTotal, P.assetTotal)}
              </tbody></table>
            </section>
            <section>
              <div className="uppercase mb-2 font-bold">LIABILITIES</div>
              <table className="w-full"><tbody>{colHeaders}{renderAccounts(liabilities, 'credit')}
                {totalRow('TOTAL LIABILITIES', T.liabilityTotal, P.liabilityTotal)}
              </tbody></table>
            </section>
            <section>
              <div className="uppercase mb-2 font-bold">EQUITY</div>
              <table className="w-full"><tbody>{colHeaders}{renderAccounts(equity, 'credit')}
                {drawings.map(x => {
                  const dc = drawAmt(x, 'cur');
                  const dp = drawAmt(x, 'prior');
                  return (
                    <tr
                      key={x.account_id}
                      onClick={() => openDrilldown(x.account_id, x.account_name)}
                      title="Click to inspect General Ledger transactions"
                      className="cursor-pointer hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20 transition-colors group"
                    >
                      <td className="pl-6 py-1.5 group-hover:text-cyan-700 dark:group-hover:text-cyan-300 group-hover:underline underline-offset-2">{showCodes ? (showCodes ? `${x.account_id} — ${x.account_name}` : x.account_name) : x.account_name}</td>
                      <td className={`${money} group-hover:text-cyan-700 dark:group-hover:text-cyan-300 font-semibold`}>({formatAccountAmount(dc)})</td>
                      {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(-dc))}</td>}
                      {priorCell(x.account_id, dp)}
                      {varianceCells(-dc, -dp)}
                    </tr>
                  );
                })}
                <tr>
                  <td className="pl-6 py-1.5">Current Year Net Income (Loss)</td>
                  <td className={money}>{formatAccountAmount(T.netIncome)}</td>
                  {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(T.netIncome))}</td>}
                  {priorCell(NET_INCOME_ID, P.netIncome)}
                  {varianceCells(T.netIncome, P.netIncome)}
                </tr>
                {totalRow('TOTAL EQUITY', T.totalEquity, P.totalEquity)}
                {totalRow('TOTAL LIABILITIES & EQUITY', T.totalLiabEquity, P.totalLiabEquity, 'font-bold border-t-2 border-slate-800')}
              </tbody></table>
            </section>
            <div className={`p-3 rounded-lg text-center font-bold ${Math.abs(diffCur) < 0.01 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
              {Math.abs(diffCur) < 0.01
                ? `BALANCED (${effectiveYear}) — Assets equal Liabilities & Equity`
                : `UNBALANCED (${effectiveYear}) — Difference: ${formatAccountAmount(diffCur)}`}
              {Math.abs(diffPrior) >= 0.01 && (
                <div className="text-xs font-medium mt-1">{effectiveYear - 1} column differs by {formatAccountAmount(diffPrior)}</div>
              )}
            </div>
            <div className="no-print flex justify-end">
              <button type="button" onClick={handleExportBundle} disabled={!canExport} className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed" title={canExport ? 'Export AFS Bundle' : 'Export Data permission not granted'}>
                <FileDown className="w-4 h-4" /> Export AFS Bundle (.xlsx)
              </button>
            </div>
            <div className={`mt-4 ${notes.trim() ? "" : "no-print"}`}>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Notes to Financial Statements</div>
              <textarea
                disabled={!canEdit}
                title={canEdit ? undefined : 'Edit Transactions permission not granted'}
                value={notes}
                onChange={e => setNotes(e.target.value)}
                onBlur={saveNotes}
                placeholder="Enter notes to the financial statements here — saved automatically on blur."
                rows={5}
                className="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-xl p-3 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>

          </div>
        </div>
      </div>

      <ImportDataModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        pageLabel="Balance Sheet"
        kind="balance-sheet"
        storageKey={importStorageKey}
        accounts={importAccounts}
        onImported={(y) => { imported.reload(); imported.setSelectedYear(y); }}
      />
      <AccountDrilldownModal client={currentClient} target={drilldown} onClose={() => setDrilldown(null)} />
    </div>
  );
}
