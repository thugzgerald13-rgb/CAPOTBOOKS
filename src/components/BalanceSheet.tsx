import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, FileDown, Printer, SlidersHorizontal } from 'lucide-react';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import {
  formatAccountAmount,
  getAccountBalances,
  getAccountBalancesForRange, getPriorUnclosedEarnings, lastDayOfMonthUtc,
  getClientLegalDisplayName,
  getCoaAccounts,
  getCurrentYear,
} from '../lib/accountingBalances';
import {
  INDUSTRY_BS_REPORT_TITLES,
  INDUSTRY_FORMAT_LABELS,
  computeBalanceSheet,
  inferSideFromType,
  normalizeIndustry,
  resolveBalanceSheetTemplate,
  type BalanceSheetTemplate,
  type BsAccountInput,
} from '../lib/balanceSheetTemplates';
import { generateCSV } from '../lib/utils';
import { resolveBusinessWorkflow } from '../lib/taxEngine';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';
import { BalanceSheetFormatEditor } from './BalanceSheetFormatEditor';
import { NET_INCOME_ID } from '../utils/fileParser';
import ImportDataModal from './ImportDataModal';
import { useImportedData, ImportedDataToolbar, ReportYearSelect, ReportAmount } from './ImportedData';

type Line = {
  account_id: string;
  account_name: string;
  account_type: string;
  balance: number;
  period_debit: number;
  period_credit: number;
  period_balance: number;
  prior_period_debit: number;
  prior_period_credit: number;
};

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
  const canEdit = usePermission('edit_transactions');

  const { currentClient, currentClientId, saveFinancialReportSnapshot } = useAccounting();
  const isIndividualProfile = useMemo(
    () => resolveBusinessWorkflow(currentClient).classification === 'Individual',
    [currentClient]
  );
  const formatOwnershipLabel = (label: string): string => {
    if (!isIndividualProfile) return label;
    return String(label || '')
      .replace(/STOCKHOLDERS['’]?\s+EQUITY/g, 'CAPITAL')
      .replace(/SHAREHOLDERS['’]?\s+EQUITY/g, 'CAPITAL')
      .replace(/OWNER['’]?S\s+EQUITY/g, "OWNER'S CAPITAL")
      .replace(/Stockholders['’]?\s+Equity/gi, "Owner's Capital")
      .replace(/Shareholders['’]?\s+Equity/gi, "Owner's Capital")
      .replace(/Owner['’]?s\s+Equity/gi, "Owner's Capital")
      .replace(/\bEQUITY\b/g, 'CAPITAL')
      .replace(/\bEquity\b/g, 'Capital');
  };
  const [balances, setBalances] = useState<Line[]>([]);
  const [reportError, setReportError] = useState<string | null>(null);

  const glYear = getCurrentYear(currentClient || ({ glAccounts: [] } as any));
  const [reportYear, setReportYear] = useState<number | null>(null);
  const year = reportYear ?? glYear;
  const [customAsOf, setCustomAsOf] = useState<string>('');
  const [showPctAssets, setShowPctAssets] = useState<boolean>(false);
  const [showVariance, setShowVariance] = useState<boolean>(false);
  const [showCodes, setShowCodes] = useState<boolean>(false);
  const [drilldown, setDrilldown] = useState<DrilldownTarget | null>(null);

  // Format customization state
  const [isCustomizing, setIsCustomizing] = useState<boolean>(false);
  const [editorInitialTab, setEditorInitialTab] = useState<'layout' | 'mapping'>('layout');
  const [draftTemplate, setDraftTemplate] = useState<BalanceSheetTemplate | null>(null);
  const [savingTemplate, setSavingTemplate] = useState<boolean>(false);

  useEffect(() => {
    setReportYear(null);
    setCustomAsOf('');
    setIsCustomizing(false);
    setDraftTemplate(null);
  }, [currentClientId]);

  const effectiveAsOf = customAsOf || `${year}-12-31`;
  const effectiveYear = customAsOf ? Number(customAsOf.slice(0, 4)) || year : year;

  // ---- Balance Sheet import ----
  const [importModalOpen, setImportModalOpen] = useState(false);
  const importStorageKey = `bs_import_${currentClientId}`;
  const imported = useImportedData(importStorageKey);
  const importAccounts = useMemo(
    () =>
      ((currentClient?.glAccounts || []) as any[]).map(a => ({
        id: String(a.accountId || a.id || ''),
        title: String(a.accountTitle || ''),
        type: String(a.accountType || ''),
      })),
    [currentClient]
  );
  const impYear = imported.selectedYear ?? imported.years[0] ?? null;
  const impMap = impYear !== null ? imported.amountsFor(impYear) : null;
  const hasImport = impMap !== null;

  useEffect(() => {
    if (!currentClientId || !currentClient) {
      setBalances([]);
      setReportError(null);
      return;
    }

    // Always compute real (Asset/Liability/Equity) accounts cumulatively as of effectiveAsOf
    // so multi-year postings are never omitted, and clamp leap-day dates for the prior year.
    const activeAsOf = customAsOf ? effectiveAsOf : `${year}-12-31`;
    const activeYr = customAsOf ? effectiveYear : year;
    const yrStart = `${activeYr}-01-01`;
    const priorYear = activeYr - 1;
    const asOfMonth = Number(activeAsOf.slice(5, 7)) || 12;
    const asOfDay = Number(activeAsOf.slice(8, 10)) || 31;
    const clampedPriorDay = Math.min(asOfDay, lastDayOfMonthUtc(priorYear, asOfMonth));
    const priorAsOf = `${priorYear}-${String(asOfMonth).padStart(2, '0')}-${String(clampedPriorDay).padStart(2, '0')}`;

    const curRange = getAccountBalancesForRange(currentClient, yrStart, activeAsOf);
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

    // Roll forward any unclosed prior-year nominal earnings into Equity so Assets = L + E
    const priorUnclosedCur = getPriorUnclosedEarnings(currentClient, yrStart);
    const priorUnclosedPrior = getPriorUnclosedEarnings(currentClient, `${priorYear}-01-01`);
    if (Math.abs(priorUnclosedCur) > 0.004 || Math.abs(priorUnclosedPrior) > 0.004) {
      mapped.push({
        account_id: '__PRIOR_UNCLOSED_EARNINGS__',
        account_name: isIndividualProfile ? "Owner's Capital (Prior Years Unclosed)" : 'Retained Earnings (Prior Years Unclosed)',
        account_type: isIndividualProfile ? 'Capital' : 'Equity',
        balance: -priorUnclosedCur,
        period_debit: 0,
        period_credit: priorUnclosedCur - priorUnclosedPrior,
        period_balance: -(priorUnclosedCur - priorUnclosedPrior),
        prior_period_debit: 0,
        prior_period_credit: 0,
      });
    }

    setBalances(mapped);
    setReportError(mapped.length ? null : 'No accounts found.');
  }, [currentClientId, currentClient, year, customAsOf, effectiveAsOf, effectiveYear]);

  const coa = useMemo(() => (currentClient ? getCoaAccounts(currentClient) : []), [currentClient]);
  const clientIndustry = normalizeIndustry(currentClient?.industry);

  const savedTemplate = useMemo(
    () => resolveBalanceSheetTemplate(currentClient?.bsData?.layout, clientIndustry),
    [currentClient?.bsData?.layout, clientIndustry]
  );

  const activeTemplate = isCustomizing && draftTemplate ? draftTemplate : savedTemplate;

  // Build signed Balance Sheet account inputs so contra accounts (Accumulated Depreciation,
  // Allowance for Doubtful Accounts, Owner's Drawings, Retained Earnings Deficit) preserve
  // their true sign and never throw Assets = Liabilities + Equity out of balance.
  const rawAccounts: BsAccountInput[] = useMemo(() => {
    const out: BsAccountInput[] = [];
    for (const x of balances) {
      const side = inferSideFromType(x.account_type);
      if (!side) continue;
      const curBal = x.balance;
      const priorBal = x.balance - x.period_balance;
      const cur = side === 'assets' ? curBal : -curBal;
      let prior = side === 'assets' ? priorBal : -priorBal;
      if (hasImport && impMap!.has(x.account_id)) {
        const importedVal = impMap!.get(x.account_id)!;
        const isDraw = side === 'equity' && (x.account_name || '').toLowerCase().includes('drawing');
        prior = isDraw ? -Math.abs(importedVal) : importedVal;
      }
      out.push({
        account_id: x.account_id,
        account_name: x.account_name,
        account_type: x.account_type,
        cur,
        prior,
      });
    }
    return out;
  }, [balances, hasImport, impMap]);

  // True signed net income (credit - debit across all P&L accounts) so contra-revenues
  // and expense reversals tie identically to Profit & Loss and Trial Balance.
  const netIncome = useMemo(() => {
    const plTypes = new Set(['revenue', 'other income', 'cost', 'costs', 'expense', 'expenses', 'other expense']);
    let cur = 0;
    let priorGl = 0;
    for (const x of balances) {
      if (!plTypes.has((x.account_type || '').toLowerCase())) continue;
      cur += x.period_credit - x.period_debit;
      priorGl += x.prior_period_credit - x.prior_period_debit;
    }
    const prior = hasImport && impMap!.has(NET_INCOME_ID) ? impMap!.get(NET_INCOME_ID)! : priorGl;
    return { cur, prior };
  }, [balances, hasImport, impMap]);

  const computation = useMemo(
    () => computeBalanceSheet(activeTemplate, rawAccounts, coa, netIncome),
    [activeTemplate, rawAccounts, coa, netIncome]
  );

  if (!currentClient || !currentClientId) return null;

  const { totals } = computation;
  const diffCur = totals.assetsCur - totals.liabEquityCur;
  const diffPrior = totals.assetsPrior - totals.liabEquityPrior;
  const pctOfAssets = (v: number) => (Math.abs(totals.assetsCur) > 0.004 ? (v / totals.assetsCur) * 100 : null);

  const rawBsData = currentClient.bsData || {
    companyName: getClientLegalDisplayName(currentClient),
    address:
      [currentClient.street, currentClient.barangay, currentClient.city, currentClient.zipCode]
        .filter(Boolean)
        .join(', ') || '',
    reportName: INDUSTRY_BS_REPORT_TITLES[clientIndustry] || 'STATEMENT OF FINANCIAL POSITION',
    asOfDate: formatAsOfLabel(effectiveAsOf),
    currentYearLabel: String(effectiveYear),
    priorYearLabel: String(effectiveYear - 1),
    currentAssets: [],
    ppe: [],
    currentLiabilities: [],
    capital: [],
    certifiedBy: '',
  };
  const legalDisplayName = getClientLegalDisplayName(currentClient);
  const savedBsName = String(rawBsData.companyName || '').trim();
  const data = {
    ...rawBsData,
    companyName:
      !savedBsName || /^new\s+client\s*\d*$/i.test(savedBsName)
        ? legalDisplayName
        : savedBsName,
  };

  const update = (field: 'companyName' | 'address' | 'reportName', value: string) =>
    saveFinancialReportSnapshot('Balance Sheet', { ...data, [field]: value, layout: savedTemplate });

  const openEditor = (tab: 'layout' | 'mapping' = 'layout') => {
    setEditorInitialTab(tab);
    setDraftTemplate(JSON.parse(JSON.stringify(savedTemplate)));
    setIsCustomizing(true);
  };

  const handleSaveTemplate = async () => {
    if (!draftTemplate) return;
    setSavingTemplate(true);
    try {
      const stamped: BalanceSheetTemplate = {
        ...draftTemplate,
        updatedAt: new Date().toISOString(),
      };
      await saveFinancialReportSnapshot('Balance Sheet', { ...data, layout: stamped });
      setIsCustomizing(false);
      setDraftTemplate(null);
    } finally {
      setSavingTemplate(false);
    }
  };

  const toggleHideZero = () => {
    const next: BalanceSheetTemplate = {
      ...activeTemplate,
      hideZeroLines: !activeTemplate.hideZeroLines,
      updatedAt: new Date().toISOString(),
    };
    if (isCustomizing) {
      setDraftTemplate(next);
    } else if (canEdit) {
      saveFinancialReportSnapshot('Balance Sheet', { ...data, layout: next });
    }
  };

  const isZero = (c: number, p: number) => Math.abs(c) < 0.005 && Math.abs(p) < 0.005;

  const handleExportCsv = () => {
    const header = [
      'Section',
      'Line / Account',
      String(effectiveYear),
      ...(showPctAssets ? ['% of Assets'] : []),
      hasImport ? `${impYear} (Imported)` : String(effectiveYear - 1),
      ...(showVariance ? ['Change', '% Change'] : []),
    ];
    const rowOf = (sec: string, label: string, c: number, p: number) => [
      sec,
      label,
      Number(c.toFixed(2)),
      ...(showPctAssets ? [fmtPct(pctOfAssets(c))] : []),
      Number(p.toFixed(2)),
      ...(showVariance ? [Number((c - p).toFixed(2)), fmtVarPct(c, p)] : []),
    ];

    const rows: any[][] = [
      [data.companyName],
      [data.reportName],
      [formatAsOfLabel(effectiveAsOf)],
      [`Format: ${INDUSTRY_FORMAT_LABELS[activeTemplate.industry]}${activeTemplate.customized ? ' (Customized)' : ''}`],
      [],
      header,
    ];

    let curSection = '';
    for (const r of computation.rows) {
      if (r.kind === 'header') {
        curSection = r.label;
        rows.push([r.label]);
      } else if (r.kind === 'group') {
        const visibleAccts = activeTemplate.hideZeroLines
          ? r.accounts.filter(a => !isZero(a.cur, a.prior))
          : r.accounts;
        if (activeTemplate.hideZeroLines && isZero(r.cur, r.prior) && visibleAccts.length === 0) continue;
        if (r.showDetail && visibleAccts.length > 0) {
          rows.push([curSection, r.label]);
          for (const a of visibleAccts) {
            rows.push(
              rowOf(curSection, showCodes ? `${a.account_id} — ${a.account_name}` : a.account_name, a.cur, a.prior)
            );
          }
        } else {
          rows.push(rowOf(curSection, r.label, r.cur, r.prior));
        }
      } else if (r.kind === 'net_income') {
        rows.push(rowOf(formatOwnershipLabel(curSection || 'Equity'), formatOwnershipLabel(r.label), r.cur, r.prior));
      } else if (r.kind === 'subtotal') {
        rows.push(rowOf(curSection, r.label, r.cur, r.prior));
      }
    }
    generateCSV(`balance-sheet-${effectiveAsOf}.csv`, rows);
  };

  const money = 'w-28 py-1.5 text-right font-mono tabular-nums pr-2 whitespace-nowrap';
  const pctCls = 'w-20 py-1.5 text-right font-mono tabular-nums text-xs text-slate-500 pr-2 whitespace-nowrap';

  const priorCell = (accountId: string, value: number) => {
    if (hasImport && impMap!.has(accountId)) {
      return (
        <ReportAmount
          api={imported}
          year={impYear as number}
          accountId={accountId}
          value={value}
          className={`${money} text-slate-400`}
        />
      );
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

  const totalCols = 3 + (showPctAssets ? 1 : 0) + (showVariance ? 2 : 0);

  const openDrilldown = (accountId: string, accountName: string) =>
    setDrilldown({ accountId: String(accountId), accountName, year: effectiveYear, mode: 'asof' });

  return (
    <div className="w-full flex flex-col">
      <div className="no-print px-4 md:px-6 pt-4 flex flex-wrap items-center gap-2.5 mb-2">
        <ReportYearSelect
          year={year}
          glYear={glYear}
          importedYears={imported.years}
          onChange={y => {
            setReportYear(y);
            setCustomAsOf('');
          }}
        />
        <div className="inline-flex items-center gap-1.5 text-xs">
          <span className="font-semibold text-slate-500">As of:</span>
          <input
            type="date"
            value={customAsOf || `${year}-12-31`}
            onChange={e => setCustomAsOf(e.target.value)}
            className="px-2 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          />
          {customAsOf && (
            <button
              type="button"
              onClick={() => setCustomAsOf('')}
              className="text-[11px] font-semibold text-blue-600 hover:underline"
            >
              Reset Year-End
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowPctAssets(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
            showPctAssets
              ? 'bg-blue-600 text-white border-blue-600'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          % of Assets
        </button>
        <button
          type="button"
          onClick={() => setShowVariance(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
            showVariance
              ? 'bg-emerald-600 text-white border-emerald-600'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          ₱ &amp; % Change
        </button>
        <button
          type="button"
          onClick={() => setShowCodes(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
            showCodes
              ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          Show Codes
        </button>
        <button
          type="button"
          onClick={toggleHideZero}
          title="Hide or show zero-balance accounts and empty groups"
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
            activeTemplate.hideZeroLines
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-600'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          {activeTemplate.hideZeroLines ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {activeTemplate.hideZeroLines ? 'Hiding zeros' : 'Showing zeros'}
        </button>
        <ImportedDataToolbar api={imported} pageType="balance-sheet" onImportClick={() => setImportModalOpen(true)} />
        <div className="ml-auto flex items-center gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={() => (isCustomizing ? (setIsCustomizing(false), setDraftTemplate(null)) : openEditor('layout'))}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold border transition-colors ${
                isCustomizing
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {isCustomizing ? 'Close Editor' : 'Customize Format'}
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
          >
            <FileDown className="h-3.5 w-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() =>
              printReportPage('Balance Sheet', {
                orientation: showVariance || showPctAssets ? 'landscape' : 'portrait',
                subtitle: formatAsOfLabel(effectiveAsOf),
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90"
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </button>
        </div>
      </div>

      {/* Format badge & unmapped warning */}
      <div className="no-print px-4 md:px-6 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-0.5 font-semibold text-slate-700 dark:text-slate-200">
          {INDUSTRY_FORMAT_LABELS[activeTemplate.industry]} format ·{' '}
          {activeTemplate.customized ? 'Customized' : 'Industry default'}
        </span>
        {!isCustomizing && computation.unmapped.length > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-0.5 text-amber-800 dark:text-amber-200 font-semibold">
            <AlertTriangle className="h-3 w-3" />
            {computation.unmapped.length} unmapped account(s)
            {canEdit && (
              <button type="button" onClick={() => openEditor('mapping')} className="underline ml-1">
                Map now
              </button>
            )}
          </span>
        )}
      </div>

      {isCustomizing && draftTemplate && (
        <BalanceSheetFormatEditor
          draft={draftTemplate}
          onChange={setDraftTemplate}
          onSave={handleSaveTemplate}
          onCancel={() => {
            setIsCustomizing(false);
            setDraftTemplate(null);
          }}
          saving={savingTemplate}
          computation={computation}
          clientIndustry={clientIndustry}
          showCodes={showCodes}
          initialTab={editorInitialTab}
        />
      )}

      <div className="p-4 md:p-6 flex-1">
        <div className="p-6 md:p-8 text-sm">
          <div className="text-center mb-8">
            <input
              disabled={!canEdit}
              title={canEdit ? undefined : 'Edit Transactions permission not granted'}
              value={data.companyName}
              onChange={e => update('companyName', e.target.value)}
              className="text-xl font-bold text-center uppercase tracking-wide bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto"
            />
            <input
              disabled={!canEdit}
              title={canEdit ? undefined : 'Edit Transactions permission not granted'}
              value={data.address}
              onChange={e => update('address', e.target.value)}
              className="text-center bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto mt-1"
            />
            <div className="mt-6">
              <input
                disabled={!canEdit}
                title={canEdit ? undefined : 'Edit Transactions permission not granted'}
                value={data.reportName}
                onChange={e => update('reportName', e.target.value)}
                className="text-lg font-medium text-center uppercase bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto"
              />
              <div className="text-center font-medium mt-1">{formatAsOfLabel(effectiveAsOf)}</div>
            </div>
          </div>

          {reportError && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{reportError}</div>}
          {!reportError && balances.length === 0 && (
            <div className="mb-4 text-center text-sm text-slate-400">No accounts found for this client.</div>
          )}

          <div className="max-w-4xl mx-auto space-y-6 overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-[10px] uppercase text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2 text-left pl-2">Particulars</th>
                  <th className="w-28 text-right pr-2 py-2">{effectiveYear}</th>
                  {showPctAssets && <th className="w-20 text-right pr-2 py-2">% Assets</th>}
                  <th className="w-28 text-right pr-2 py-2">
                    {hasImport ? `${impYear} ·imported` : effectiveYear - 1}
                  </th>
                  {showVariance && (
                    <>
                      <th className="w-28 text-right pr-2 py-2">Change</th>
                      <th className="w-20 text-right pr-2 py-2">% Chg</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {computation.rows.map(row => {
                  if (row.kind === 'header') {
                    const isMajor = row.level === 1;
                    return (
                      <tr key={row.id}>
                        <td
                          colSpan={totalCols}
                          className={
                            isMajor
                              ? 'pt-6 pb-2 pl-2 text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-white border-b border-slate-300 dark:border-slate-700'
                              : 'pt-4 pb-1.5 pl-4 text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300'
                          }
                        >
                          {formatOwnershipLabel(row.label)}
                        </td>
                      </tr>
                    );
                  }

                  if (row.kind === 'group') {
                    const visibleAccts = activeTemplate.hideZeroLines
                      ? row.accounts.filter(a => !isZero(a.cur, a.prior))
                      : row.accounts;
                    if (activeTemplate.hideZeroLines && isZero(row.cur, row.prior) && visibleAccts.length === 0) {
                      return null;
                    }

                    // Summarized single line (showDetail === false)
                    if (!row.showDetail || visibleAccts.length === 0) {
                      return (
                        <tr
                          key={row.id}
                          className={row.unmapped ? 'bg-amber-50/40 dark:bg-amber-950/20' : undefined}
                        >
                          <td className="pl-6 py-1.5 font-medium text-slate-800 dark:text-slate-100">{formatOwnershipLabel(row.label)}</td>
                          <td className={`${money} font-semibold`}>{formatAccountAmount(row.cur)}</td>
                          {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(row.cur))}</td>}
                          <td className={`${money} text-slate-400`}>{formatAccountAmount(row.prior)}</td>
                          {varianceCells(row.cur, row.prior)}
                        </tr>
                      );
                    }

                    // Detailed group: group sub-label + individual drillable accounts + group subtotal if >1 account
                    return (
                      <React.Fragment key={row.id}>
                        <tr className={row.unmapped ? 'bg-amber-50/40 dark:bg-amber-950/20' : undefined}>
                          <td
                            colSpan={totalCols}
                            className="pl-6 pt-2 pb-0.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
                          >
                            {formatOwnershipLabel(row.label)}
                          </td>
                        </tr>
                        {visibleAccts.map(a => (
                          <tr
                            key={a.account_id}
                            onClick={() => openDrilldown(a.account_id, a.account_name)}
                            title="Click to inspect General Ledger transactions"
                            className="cursor-pointer hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20 transition-colors group"
                          >
                            <td className="pl-10 py-1.5 text-slate-700 dark:text-slate-200 group-hover:text-cyan-700 dark:group-hover:text-cyan-300 group-hover:underline underline-offset-2">
                              {showCodes ? `${a.account_id} — ${a.account_name}` : a.account_name}
                            </td>
                            <td className={`${money} group-hover:text-cyan-700 dark:group-hover:text-cyan-300 font-semibold`}>
                              {formatAccountAmount(a.cur)}
                            </td>
                            {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(a.cur))}</td>}
                            {priorCell(a.account_id, a.prior)}
                            {varianceCells(a.cur, a.prior)}
                          </tr>
                        ))}
                        {visibleAccts.length > 1 && (
                          <tr className="text-xs text-slate-600 dark:text-slate-400">
                            <td className="pl-8 py-1 italic">Total {formatOwnershipLabel(row.label)}</td>
                            <td className={`${money} border-t border-slate-200 dark:border-slate-700 font-semibold`}>
                              {formatAccountAmount(row.cur)}
                            </td>
                            {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(row.cur))}</td>}
                            <td className={`${money} border-t border-slate-200 dark:border-slate-700 text-slate-400`}>
                              {formatAccountAmount(row.prior)}
                            </td>
                            {varianceCells(row.cur, row.prior)}
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  }

                  if (row.kind === 'net_income') {
                    return (
                      <tr key={row.id}>
                        <td className="pl-6 py-1.5 font-medium text-slate-800 dark:text-slate-100">{formatOwnershipLabel(row.label)}</td>
                        <td className={`${money} font-semibold`}>{formatAccountAmount(row.cur)}</td>
                        {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(row.cur))}</td>}
                        {priorCell(NET_INCOME_ID, row.prior)}
                        {varianceCells(row.cur, row.prior)}
                      </tr>
                    );
                  }

                  // subtotal
                  const isFinal = row.emphasis === 'final';
                  const isStrong = row.emphasis === 'strong';
                  const rowCls = isFinal
                    ? 'font-extrabold border-t-2 border-b-4 border-double border-slate-800 dark:border-slate-200 bg-slate-50/70 dark:bg-slate-900/50'
                    : isStrong
                    ? 'font-bold border-t border-slate-300 dark:border-slate-700'
                    : 'font-semibold border-t border-slate-200 dark:border-slate-800';
                  return (
                    <tr key={row.id} className={rowCls}>
                      <td className="pl-4 py-2 uppercase">{formatOwnershipLabel(row.label)}</td>
                      <td className={money}>{formatAccountAmount(row.cur)}</td>
                      {showPctAssets && <td className={pctCls}>{fmtPct(pctOfAssets(row.cur))}</td>}
                      <td className={`${money} text-slate-500 dark:text-slate-400`}>{formatAccountAmount(row.prior)}</td>
                      {varianceCells(row.cur, row.prior)}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div
              className={`p-3 rounded-lg text-center font-bold ${
                Math.abs(diffCur) < 0.01
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/60'
                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60'
              }`}
            >
              {Math.abs(diffCur) < 0.01
                ? `BALANCED (${effectiveYear}) — Assets equal Liabilities & ${isIndividualProfile ? 'Capital' : 'Equity'}`
                : `UNBALANCED (${effectiveYear}) — Difference: ${formatAccountAmount(diffCur)}`}
              {Math.abs(diffPrior) >= 0.01 && (
                <div className="text-xs font-medium mt-1">
                  {effectiveYear - 1} column differs by {formatAccountAmount(diffPrior)}
                </div>
              )}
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
        onImported={y => {
          imported.reload();
          imported.setSelectedYear(y);
        }}
      />
      <AccountDrilldownModal client={currentClient} target={drilldown} onClose={() => setDrilldown(null)} />
    </div>
  );
}
