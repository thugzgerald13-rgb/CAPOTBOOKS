// AfsStatementPages.tsx — Dedicated BIR / SEC Complete Set of Audited Financial Statements
// (Separate from general management Reports dropdown pages).
//
// Implements formal PAS 1 / PAS 7 / PAS 16 / PFRS / PFRS for SMEs / PFRS for Small Entities /
// PFRF for Cooperatives / SEC Revised SRC Rule 68 / SEC MC 4-2026 / PSA 700 (Revised) formats:
//   1. AfsStatementOfFinancialPosition    (/afs-financial-position)
//   2. AfsStatementOfComprehensiveIncome  (/afs-income-statements)
//   3. AfsStatementOfChangesInEquity      (/afs-equity-retained-earnings)
//   4. AfsStatementOfCashFlows            (/afs-cash-flows)
//   5. AfsScheduleOfPpe                   (/afs-ppe)
//
// Accounting invariants:
//   - Preserves true signed balances (no Math.max(0, bal) clipping on contra-assets,
//     contra-revenues, drawings, or deficit) so Assets = Liabilities + Equity always ties to GL.
//   - Timezone-safe ISO date parsing via parseIsoDateParts (never new Date("YYYY-MM-DD")).
//   - Zero sample client data.

import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  FileSpreadsheet,
  Landmark,
  Printer,
  Scale,
  ShieldCheck,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import {
  formatAccountAmount,
  getAccountBalances,
  getClientLegalDisplayName,
  getCurrentYear,
  getProfitAndLossTotals,
  parseIsoDateParts,
  type AccountBalance,
} from '../lib/accountingBalances';
import { printReportPage } from '../lib/reportPrint';
import { exportAfBundle } from '../lib/afsExport';
import {
  resolveTaxpayerComplianceBlueprint,
  type ResolvedComplianceBlueprint,
} from '../lib/taxpayerComplianceMatrix';
import { formatPfrsNotesAsText, generateMatrixPfrsNotes } from '../lib/pfrsNotesEngine';
import type { Client } from '../types';

type AfsTabKey =
  | 'afs-financial-position'
  | 'afs-income-statements'
  | 'afs-equity-retained-earnings'
  | 'afs-cash-flows'
  | 'afs-notes'
  | 'afs-ppe';

const AFS_NAV_TABS: Array<{ id: AfsTabKey; label: string }> = [
  { id: 'afs-financial-position', label: 'Statement of Financial Position' },
  { id: 'afs-income-statements', label: 'Statement of Comprehensive Income' },
  { id: 'afs-equity-retained-earnings', label: 'Statement of Changes in Equity' },
  { id: 'afs-cash-flows', label: 'Statement of Cash Flows' },
  { id: 'afs-notes', label: 'Notes to Financial Statements' },
  { id: 'afs-ppe', label: 'Schedule of PPE' },
];

function fmtPeso(n: number): string {
  const rounded = Math.abs(n) < 0.005 ? 0 : n;
  return formatAccountAmount(rounded);
}

function classifyBalanceSheetAccounts(balances: AccountBalance[]) {
  const currentAssets: AccountBalance[] = [];
  const nonCurrentAssets: AccountBalance[] = [];
  const currentLiabilities: AccountBalance[] = [];
  const nonCurrentLiabilities: AccountBalance[] = [];
  const equityAccounts: AccountBalance[] = [];

  for (const row of balances) {
    const type = String(row.account.type || '').toLowerCase();
    const name = String(row.account.name || '').toLowerCase();
    const code = String(row.account.code || '');

    if (type.includes('asset')) {
      const isNonCurrent =
        type.includes('non-current') ||
        type.includes('noncurrent') ||
        type.includes('fixed') ||
        /property|plant|equipment|accumulated depreciation|intangible|leasehold|building|land|vehicle|furniture|computer|right-of-use|long-term/.test(
          name,
        ) ||
        code.startsWith('15') ||
        code.startsWith('16') ||
        code.startsWith('17') ||
        code.startsWith('18');
      if (isNonCurrent) nonCurrentAssets.push(row);
      else currentAssets.push(row);
    } else if (type.includes('liab')) {
      const isNonCurrent =
        type.includes('non-current') ||
        type.includes('noncurrent') ||
        type.includes('long-term') ||
        /long-term|mortgage|bonds|retirement|deferred tax liab|lease liab/.test(name) ||
        code.startsWith('25') ||
        code.startsWith('26') ||
        code.startsWith('27');
      if (isNonCurrent) nonCurrentLiabilities.push(row);
      else currentLiabilities.push(row);
    } else if (type.includes('equity') || type.includes('capital') || type.includes('retained')) {
      equityAccounts.push(row);
    }
  }

  return {
    currentAssets,
    nonCurrentAssets,
    currentLiabilities,
    nonCurrentLiabilities,
    equityAccounts,
  };
}

function sumBal(rows: AccountBalance[]): number {
  return rows.reduce((s, r) => s + r.balance, 0);
}

function getPriorYearBalance(row: AccountBalance): number {
  // Prior year cumulative balance = ending cumulative balance minus current year net movement
  return row.balance - row.currentYearBalance;
}

function sumPriorBal(rows: AccountBalance[]): number {
  return rows.reduce((s, r) => s + getPriorYearBalance(r), 0);
}

function estimateIncomeTax(preTaxIncome: number, blueprint: ResolvedComplianceBlueprint): number {
  if (preTaxIncome <= 0) return 0;
  const regime = blueprint.workflow.incomeTaxRegime;
  if (regime === 'corp_gpp_exempt') return 0;
  if (regime === 'corp_special_5') return preTaxIncome * 0.05;
  if (regime === 'corp_20_msme' || regime === 'corp_20_osd') return preTaxIncome * 0.20;
  if (regime === 'corp_25_regular' || regime === 'corp_25_osd') return preTaxIncome * 0.25;
  if (regime === '8_percent_flat') {
    const exempt = blueprint.workflow.subClassification === 'mixed_income' ? 0 : 250_000;
    return Math.max(0, preTaxIncome - exempt) * 0.08;
  }
  // TRAIN Graduated Individual Income Tax Table (2023+ rates)
  if (preTaxIncome <= 250_000) return 0;
  if (preTaxIncome <= 400_000) return (preTaxIncome - 250_000) * 0.15;
  if (preTaxIncome <= 800_000) return 22_500 + (preTaxIncome - 400_000) * 0.20;
  if (preTaxIncome <= 2_000_000) return 102_500 + (preTaxIncome - 800_000) * 0.25;
  if (preTaxIncome <= 8_000_000) return 402_500 + (preTaxIncome - 2_000_000) * 0.30;
  return 2_202_500 + (preTaxIncome - 8_000_000) * 0.35;
}

interface AfsShellProps {
  activeTab: AfsTabKey;
  pageTitle: string;
  statementTitle: string;
  periodSubtitle: string;
  pfrsCitation: string;
  icon: React.ReactNode;
  reportingYear: number;
  setReportingYear: (y: number) => void;
  blueprint: ResolvedComplianceBlueprint;
  entityName: string;
  tinDisplay: string;
  rdoDisplay: string;
  printContainerId: string;
  onExportBundle: () => void;
  children: React.ReactNode;
}

function AfsStatementShell({
  activeTab,
  pageTitle,
  statementTitle,
  periodSubtitle,
  pfrsCitation,
  icon,
  reportingYear,
  setReportingYear,
  blueprint,
  entityName,
  tinDisplay,
  rdoDisplay,
  printContainerId,
  onExportBundle,
  children,
}: AfsShellProps) {
  const { navigateToPage } = useAccounting();
  const baseYear = new Date().getFullYear();
  const years = [baseYear + 1, baseYear, baseYear - 1, baseYear - 2, baseYear - 3];

  const wf = blueprint.workflow;
  const smrSignatories =
    wf.subClassification === 'opc'
      ? ['Single Stockholder / President', 'Treasurer']
      : wf.subClassification === 'gpp' || wf.subClassification === 'partnership'
        ? ['Managing Partner', 'Partner-in-Charge of Finance']
        : wf.classification === 'Non-Individual'
          ? ['Chairman of the Board', 'President / Chief Executive Officer', 'Treasurer / Chief Financial Officer']
          : ['Proprietor / Owner'];

  return (
    <div className="space-y-5 pb-10">
      <PageHeader
        title={pageTitle}
        subtitle={`SEC / BIR Audited Financial Statements Draft — ${pfrsCitation}`}
        icon={icon}
      />

      {/* Complete Set Quick Switcher + Controls */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {AFS_NAV_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => navigateToPage(t.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${
                t.id === activeTab
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">
              <ShieldCheck className="w-3.5 h-3.5" />
              {blueprint.profileId}
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
              {blueprint.pfrs.label}
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
              {blueprint.pfrs.auditRequired === 'always'
                ? 'PSA 700 Audited FS Required'
                : blueprint.pfrs.auditRequired === 'above_3m'
                  ? 'AFS if > ₱3M / Sworn SMR (SEC MC 4-2026)'
                  : 'Income Tax Basis / Unaudited'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={reportingYear}
              onChange={(e) => setReportingYear(Number(e.target.value))}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-bold font-mono text-slate-700 dark:text-slate-200"
              aria-label="Reporting Fiscal Year"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  FY {y} (vs. {y - 1})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={onExportBundle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              Export AFS Excel Bundle
            </button>

            <button
              type="button"
              onClick={() =>
                printReportPage(`${statementTitle} — ${entityName}`, {
                  sourceSelector: `#${printContainerId}`,
                  subtitle: periodSubtitle,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / PDF
            </button>
          </div>
        </div>
      </div>

      {/* Formal BIR / SEC Printable Statement Container */}
      <div
        id={printContainerId}
        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-sm space-y-6"
      >
        {/* PAS 1.51 / SEC SRC Rule 68 Header */}
        <div className="text-center border-b-2 border-slate-800 dark:border-slate-300 pb-4 space-y-1">
          <h2 className="text-base font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
            {entityName}
          </h2>
          <p className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
            {statementTitle}
          </p>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300">{periodSubtitle}</p>
          <p className="text-[11px] italic text-slate-500 dark:text-slate-400">
            (Amounts in Philippine Pesos · {pfrsCitation})
          </p>
          <p className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
            TIN: {tinDisplay} · RDO: {rdoDisplay} · EOPT Tier: {wf.sizeTier.toUpperCase()}
          </p>
        </div>

        {/* Statement Body */}
        {children}

        {/* Mandatory PAS 1 Cross-Reference Footer */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-700 text-center">
          <p className="text-xs italic font-medium text-slate-600 dark:text-slate-300">
            See accompanying Notes to Financial Statements.
          </p>
        </div>

        {/* Formal BIR / SEC / PSA Signatory Blocks */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-200 dark:border-slate-700 text-[11px]">
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3.5 space-y-2">
            <div className="font-bold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              Statement of Management&apos;s Responsibility (SEC Revised SRC Rule 68 / MC 4-2026)
            </div>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Management is responsible for the preparation and fair presentation of these financial statements in accordance with {blueprint.pfrs.label}, and for such internal control as management determines is necessary.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              {smrSignatories.map((role) => (
                <div key={role} className="pt-4 border-t border-slate-300 dark:border-slate-600">
                  <div className="font-semibold text-slate-700 dark:text-slate-200">{role}</div>
                  <div className="text-[10px] text-slate-400">Signature over Printed Name / TIN</div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3.5 space-y-2">
            <div className="font-bold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              Independent Auditor&apos;s Report Reference (PSA 700 Revised)
            </div>
            {blueprint.pfrs.auditRequired === 'never' ? (
              <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Independent CPA audit is not mandatory for this profile ({blueprint.pfrs.auditBasis}). Accompany filing with Sworn Statement of Management&apos;s Responsibility if SEC-registered.
              </p>
            ) : (
              <div className="space-y-1 text-[10px] text-slate-600 dark:text-slate-300 font-mono">
                <p className="font-sans text-slate-500 dark:text-slate-400 mb-1.5">
                  Attach signed Independent Auditor&apos;s Report (PSA 700 Revised) &amp; Supplemental Written Statement (SRC Rule 68):
                </p>
                <div>CPA Name: __________________________________</div>
                <div>PRC License No.: _____________ · PTR No.: _____________</div>
                <div>BOA / PRC Accreditation No.: ________________________</div>
                <div>BIR / SEC Accreditation No.: ________________________</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function useAfsData() {
  const { currentClient, businessProfile } = useAccounting();
  const { userRole, isAdmin } = useAuth();
  const entity = currentClient || businessProfile;
  const defaultYear = currentClient ? getCurrentYear(currentClient) : new Date().getFullYear();
  const [reportingYear, setReportingYear] = useState<number>(defaultYear);

  const blueprint = useMemo(
    () => resolveTaxpayerComplianceBlueprint(entity, { userRole, isAdmin }),
    [entity, userRole, isAdmin],
  );

  const entityName = getClientLegalDisplayName(entity as Partial<Client> | null) || '[Entity Registered Name]';
  const tinDisplay = entity?.tin ? `${entity.tin}${entity.branchCode ? `-${entity.branchCode}` : ''}` : '[000-000-000-000]';
  const rdoDisplay = entity?.rdoCode || '[RDO]';

  const balancesCurrent = useMemo(
    () => (currentClient ? getAccountBalances(currentClient, reportingYear) : []),
    [currentClient, reportingYear],
  );

  const pnlCurrent = useMemo(
    () => (currentClient ? getProfitAndLossTotals(currentClient, reportingYear) : null),
    [currentClient, reportingYear],
  );

  const pnlPrior = useMemo(
    () => (currentClient ? getProfitAndLossTotals(currentClient, reportingYear - 1) : null),
    [currentClient, reportingYear],
  );

  const bsGroups = useMemo(() => classifyBalanceSheetAccounts(balancesCurrent), [balancesCurrent]);

  const handleExportBundle = () => {
    const notes = formatPfrsNotesAsText(
      generateMatrixPfrsNotes(entity, { reportingYear, userRole, isAdmin }),
    );
    const bsRows = [
      ...bsGroups.currentAssets,
      ...bsGroups.nonCurrentAssets,
      ...bsGroups.currentLiabilities,
      ...bsGroups.nonCurrentLiabilities,
      ...bsGroups.equityAccounts,
    ].map((r) => ({
      account: `${r.account.code} — ${r.account.name}`,
      current: r.balance,
      prior: getPriorYearBalance(r),
    }));
    const isRows = [
      ...(pnlCurrent?.revenue || []),
      ...(pnlCurrent?.costs || []),
      ...(pnlCurrent?.expenses || []),
    ].map((l) => {
      const priorMatch = [
        ...(pnlPrior?.revenue || []),
        ...(pnlPrior?.costs || []),
        ...(pnlPrior?.expenses || []),
      ].find((p) => p.account_id === l.account_id);
      return {
        account: l.account_name,
        current: l.period_balance,
        prior: priorMatch?.period_balance ?? 0,
      };
    });
    const cashRows = bsGroups.currentAssets
      .filter((r) => /cash|bank/i.test(r.account.name))
      .map((r) => ({
        account: `${r.account.code} — ${r.account.name}`,
        current: r.balance,
        prior: getPriorYearBalance(r),
      }));

    exportAfBundle({
      company: entityName,
      period: `For the Years Ended December 31, ${reportingYear} and ${reportingYear - 1}`,
      balanceSheet: bsRows,
      incomeStatement: isRows,
      cashFlow: cashRows,
      notes,
      filename: `AFS_Complete_Set_${reportingYear}_${blueprint.profileId}.xlsx`,
    });
  };

  return {
    currentClient,
    entity,
    reportingYear,
    setReportingYear,
    blueprint,
    entityName,
    tinDisplay,
    rdoDisplay,
    balancesCurrent,
    pnlCurrent,
    pnlPrior,
    bsGroups,
    handleExportBundle,
  };
}

// ============================================================================
// 1. STATEMENT OF FINANCIAL POSITION (/afs-financial-position)
// ============================================================================
export function AfsStatementOfFinancialPosition() {
  const data = useAfsData();
  const { bsGroups, pnlCurrent, pnlPrior, reportingYear, blueprint } = data;

  const curAssetsCurr = sumBal(bsGroups.currentAssets);
  const curAssetsPrior = sumPriorBal(bsGroups.currentAssets);
  const nonCurAssetsCurr = sumBal(bsGroups.nonCurrentAssets);
  const nonCurAssetsPrior = sumPriorBal(bsGroups.nonCurrentAssets);
  const totalAssetsCurr = curAssetsCurr + nonCurAssetsCurr;
  const totalAssetsPrior = curAssetsPrior + nonCurAssetsPrior;

  const curLiabCurr = sumBal(bsGroups.currentLiabilities);
  const curLiabPrior = sumPriorBal(bsGroups.currentLiabilities);
  const nonCurLiabCurr = sumBal(bsGroups.nonCurrentLiabilities);
  const nonCurLiabPrior = sumPriorBal(bsGroups.nonCurrentLiabilities);
  const totalLiabCurr = curLiabCurr + nonCurLiabCurr;
  const totalLiabPrior = curLiabPrior + nonCurLiabPrior;

  const netIncCurr = pnlCurrent?.netIncome ?? 0;
  const netIncPrior = pnlPrior?.netIncome ?? 0;
  const equityBaseCurr = sumBal(bsGroups.equityAccounts);
  const equityBasePrior = sumPriorBal(bsGroups.equityAccounts);
  const totalEquityCurr = equityBaseCurr + netIncCurr;
  const totalEquityPrior = equityBasePrior + netIncPrior;

  const totalLiabEquityCurr = totalLiabCurr + totalEquityCurr;
  const totalLiabEquityPrior = totalLiabPrior + totalEquityPrior;
  const diffCurr = totalAssetsCurr - totalLiabEquityCurr;
  const isBalanced = Math.abs(diffCurr) < 0.05;

  const citation =
    blueprint.pfrs.framework === 'full_pfrs'
      ? 'PAS 1 (Par. 54–80A) — Full PFRS'
      : blueprint.pfrs.framework === 'pfrs_smes'
        ? 'PFRS for SMEs Section 4'
        : blueprint.pfrs.framework === 'pfrs_small_entities'
          ? 'PFRS for Small Entities Section 4'
          : blueprint.pfrs.framework === 'pfrf_cooperatives'
            ? 'PFRF for Cooperatives Chapter 4'
            : 'Income Tax Basis / SEC MC 4-2026';

  const renderSectionRows = (rows: AccountBalance[], noteRef: string) =>
    rows.length === 0 ? (
      <tr>
        <td className="px-3 py-1.5 pl-6 text-slate-400 italic" colSpan={4}>
          No posted accounts in this section
        </td>
      </tr>
    ) : (
      rows.map((r) => (
        <tr key={r.account.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
          <td className="px-3 py-1.5 pl-6 text-slate-700 dark:text-slate-200">
            {r.account.name}
          </td>
          <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">
            {noteRef}
          </td>
          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-100">
            {fmtPeso(r.balance)}
          </td>
          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {fmtPeso(getPriorYearBalance(r))}
          </td>
        </tr>
      ))
    );

  return (
    <AfsStatementShell
      activeTab="afs-financial-position"
      pageTitle="Statement of Financial Position"
      statementTitle="STATEMENTS OF FINANCIAL POSITION"
      periodSubtitle={`As of December 31, ${reportingYear} and ${reportingYear - 1}`}
      pfrsCitation={citation}
      icon={<Landmark className="w-5 h-5 text-indigo-500" />}
      reportingYear={reportingYear}
      setReportingYear={data.setReportingYear}
      blueprint={blueprint}
      entityName={data.entityName}
      tinDisplay={data.tinDisplay}
      rdoDisplay={data.rdoDisplay}
      printContainerId="afs-sfp-print"
      onExportBundle={data.handleExportBundle}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 dark:border-slate-300 text-slate-700 dark:text-slate-200">
              <th className="px-3 py-2 text-left font-extrabold uppercase">Particulars</th>
              <th className="px-3 py-2 text-center font-extrabold uppercase w-16">Note</th>
              <th className="px-3 py-2 text-right font-extrabold font-mono w-36">{reportingYear}</th>
              <th className="px-3 py-2 text-right font-extrabold font-mono w-36">{reportingYear - 1}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            <tr className="bg-slate-100/80 dark:bg-slate-800/80">
              <td colSpan={4} className="px-3 py-2 font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
                ASSETS
              </td>
            </tr>
            <tr className="bg-slate-50/70 dark:bg-slate-800/40">
              <td colSpan={4} className="px-3 py-1.5 font-bold text-slate-700 dark:text-slate-200">
                Current Assets
              </td>
            </tr>
            {renderSectionRows(bsGroups.currentAssets, '3')}
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Current Assets</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(curAssetsCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(curAssetsPrior)}</td>
            </tr>

            <tr className="bg-slate-50/70 dark:bg-slate-800/40">
              <td colSpan={4} className="px-3 py-1.5 font-bold text-slate-700 dark:text-slate-200">
                Non-Current Assets
              </td>
            </tr>
            {renderSectionRows(bsGroups.nonCurrentAssets, '6')}
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Non-Current Assets</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(nonCurAssetsCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(nonCurAssetsPrior)}</td>
            </tr>

            <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/70 dark:bg-slate-800/70 border-t-2 border-slate-800 dark:border-slate-300 border-b-4 border-double">
              <td className="px-3 py-2.5 uppercase">TOTAL ASSETS</td>
              <td />
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(totalAssetsCurr)}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(totalAssetsPrior)}</td>
            </tr>

            <tr className="bg-slate-100/80 dark:bg-slate-800/80">
              <td colSpan={4} className="px-3 py-2 font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
                LIABILITIES AND EQUITY
              </td>
            </tr>
            <tr className="bg-slate-50/70 dark:bg-slate-800/40">
              <td colSpan={4} className="px-3 py-1.5 font-bold text-slate-700 dark:text-slate-200">
                Current Liabilities
              </td>
            </tr>
            {renderSectionRows(bsGroups.currentLiabilities, '3')}
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Current Liabilities</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(curLiabCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(curLiabPrior)}</td>
            </tr>

            <tr className="bg-slate-50/70 dark:bg-slate-800/40">
              <td colSpan={4} className="px-3 py-1.5 font-bold text-slate-700 dark:text-slate-200">
                Non-Current Liabilities
              </td>
            </tr>
            {renderSectionRows(bsGroups.nonCurrentLiabilities, '7')}
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Non-Current Liabilities</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(nonCurLiabCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(nonCurLiabPrior)}</td>
            </tr>
            <tr className="font-bold bg-slate-50/60 dark:bg-slate-800/40">
              <td className="px-3 py-2">Total Liabilities</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(totalLiabCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(totalLiabPrior)}</td>
            </tr>

            <tr className="bg-slate-50/70 dark:bg-slate-800/40">
              <td colSpan={4} className="px-3 py-1.5 font-bold text-slate-700 dark:text-slate-200">
                Equity
              </td>
            </tr>
            {renderSectionRows(bsGroups.equityAccounts, '8')}
            <tr>
              <td className="px-3 py-1.5 pl-6 text-slate-700 dark:text-slate-200">
                Current Period Net Income (Loss)
              </td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">8</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncCurr)}</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncPrior)}</td>
            </tr>
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Equity</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(totalEquityCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(totalEquityPrior)}</td>
            </tr>

            <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/70 dark:bg-slate-800/70 border-t-2 border-slate-800 dark:border-slate-300 border-b-4 border-double">
              <td className="px-3 py-2.5 uppercase">TOTAL LIABILITIES AND EQUITY</td>
              <td />
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(totalLiabEquityCurr)}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(totalLiabEquityPrior)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold ${
        isBalanced
          ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
          : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200 border border-amber-200 dark:border-amber-800'
      }`}>
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        {isBalanced
          ? `Accounting Equation Verified: Assets = Liabilities + Equity (₱${fmtPeso(totalAssetsCurr)}).`
          : `Unbalanced Variance Detected: Assets minus (Liabilities + Equity) = ₱${fmtPeso(diffCurr)}. Review Trial Balance or Opening Balances.`}
      </div>
    </AfsStatementShell>
  );
}

// ============================================================================
// 2. STATEMENT OF COMPREHENSIVE INCOME (/afs-income-statements)
// ============================================================================
export function AfsStatementOfComprehensiveIncome() {
  const data = useAfsData();
  const { pnlCurrent, pnlPrior, reportingYear, blueprint } = data;
  const fw = blueprint.pfrs.framework;

  const revCurr = pnlCurrent?.revenueTotal ?? 0;
  const revPrior = pnlPrior?.revenueTotal ?? 0;
  const costCurr = pnlCurrent?.costTotal ?? 0;
  const costPrior = pnlPrior?.costTotal ?? 0;
  const grossCurr = revCurr - costCurr;
  const grossPrior = revPrior - costPrior;
  const expCurr = pnlCurrent?.expenseTotal ?? 0;
  const expPrior = pnlPrior?.expenseTotal ?? 0;
  const preTaxCurr = grossCurr - expCurr;
  const preTaxPrior = grossPrior - expPrior;

  const taxCurr = estimateIncomeTax(preTaxCurr, blueprint);
  const taxPrior = estimateIncomeTax(preTaxPrior, blueprint);
  const netCurr = preTaxCurr - taxCurr;
  const netPrior = preTaxPrior - taxPrior;

  const isStatementOfIncomeOnly = fw === 'pfrs_small_entities' || fw === 'income_tax_basis';
  const statementTitle = isStatementOfIncomeOnly
    ? 'STATEMENTS OF INCOME'
    : 'STATEMENTS OF COMPREHENSIVE INCOME';
  const citation =
    fw === 'full_pfrs'
      ? 'PAS 1 (Par. 81A–105) & PFRS 15 — Full PFRS'
      : fw === 'pfrs_smes'
        ? 'PFRS for SMEs Section 5 & Section 23'
        : fw === 'pfrs_small_entities'
          ? 'PFRS for Small Entities Section 5 (Statement of Income)'
          : fw === 'pfrf_cooperatives'
            ? 'PFRF for Cooperatives Chapter 5 (Statement of Operations)'
            : 'Income Tax Basis / SEC MC 4-2026';

  const priorLookup = (id: string) =>
    [...(pnlPrior?.revenue || []), ...(pnlPrior?.costs || []), ...(pnlPrior?.expenses || [])].find(
      (p) => p.account_id === id,
    )?.period_balance ?? 0;

  return (
    <AfsStatementShell
      activeTab="afs-income-statements"
      pageTitle="Statement of Comprehensive Income"
      statementTitle={statementTitle}
      periodSubtitle={`For the Years Ended December 31, ${reportingYear} and ${reportingYear - 1}`}
      pfrsCitation={citation}
      icon={<TrendingUp className="w-5 h-5 text-indigo-500" />}
      reportingYear={reportingYear}
      setReportingYear={data.setReportingYear}
      blueprint={blueprint}
      entityName={data.entityName}
      tinDisplay={data.tinDisplay}
      rdoDisplay={data.rdoDisplay}
      printContainerId="afs-sci-print"
      onExportBundle={data.handleExportBundle}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 dark:border-slate-300 text-slate-700 dark:text-slate-200">
              <th className="px-3 py-2 text-left font-extrabold uppercase">Particulars</th>
              <th className="px-3 py-2 text-center font-extrabold uppercase w-16">Note</th>
              <th className="px-3 py-2 text-right font-extrabold font-mono w-36">{reportingYear}</th>
              <th className="px-3 py-2 text-right font-extrabold font-mono w-36">{reportingYear - 1}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            <tr className="bg-slate-50/80 dark:bg-slate-800/50 font-bold">
              <td colSpan={4} className="px-3 py-1.5 uppercase">Revenue</td>
            </tr>
            {(pnlCurrent?.revenue || []).map((line) => (
              <tr key={line.account_id}>
                <td className="px-3 py-1.5 pl-6">{line.account_name}</td>
                <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">5</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(line.period_balance)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(priorLookup(line.account_id))}</td>
              </tr>
            ))}
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Revenue</td>
              <td className="px-3 py-2 text-center font-mono text-[11px] text-slate-500">5</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(revCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(revPrior)}</td>
            </tr>

            <tr className="bg-slate-50/80 dark:bg-slate-800/50 font-bold">
              <td colSpan={4} className="px-3 py-1.5 uppercase">Less: {blueprint.workflow.costSectionLabel}</td>
            </tr>
            {(pnlCurrent?.costs || []).map((line) => (
              <tr key={line.account_id}>
                <td className="px-3 py-1.5 pl-6">{line.account_name}</td>
                <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">5</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(line.period_balance)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(priorLookup(line.account_id))}</td>
              </tr>
            ))}
            <tr className="font-extrabold bg-slate-50/70 dark:bg-slate-800/40 border-t border-slate-400 dark:border-slate-500">
              <td className="px-3 py-2 uppercase">GROSS PROFIT</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(grossCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(grossPrior)}</td>
            </tr>

            <tr className="bg-slate-50/80 dark:bg-slate-800/50 font-bold">
              <td colSpan={4} className="px-3 py-1.5 uppercase">Less: Operating and Administrative Expenses</td>
            </tr>
            {(pnlCurrent?.expenses || []).map((line) => (
              <tr key={line.account_id}>
                <td className="px-3 py-1.5 pl-6">{line.account_name}</td>
                <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">3</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(line.period_balance)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(priorLookup(line.account_id))}</td>
              </tr>
            ))}
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Total Operating Expenses</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(expCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(expPrior)}</td>
            </tr>

            <tr className="font-bold bg-slate-50/70 dark:bg-slate-800/40">
              <td className="px-3 py-2 uppercase">INCOME (LOSS) BEFORE INCOME TAX</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(preTaxCurr)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(preTaxPrior)}</td>
            </tr>

            <tr>
              <td className="px-3 py-1.5 pl-4">Less: Income Tax Expense ({blueprint.workflow.incomeTaxRegime})</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">9</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(taxCurr)}</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(taxPrior)}</td>
            </tr>

            <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/70 dark:bg-slate-800/70 border-t-2 border-slate-800 dark:border-slate-300">
              <td className="px-3 py-2.5 uppercase">NET INCOME (LOSS) FOR THE YEAR</td>
              <td />
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(netCurr)}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(netPrior)}</td>
            </tr>

            {!isStatementOfIncomeOnly && (
              <>
                <tr>
                  <td className="px-3 py-1.5 pl-4 text-slate-600 dark:text-slate-300">
                    Other Comprehensive Income (Loss) — net of tax
                  </td>
                  <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">7</td>
                  <td className="px-3 py-1.5 text-right font-mono tabular-nums">0.00</td>
                  <td className="px-3 py-1.5 text-right font-mono tabular-nums">0.00</td>
                </tr>
                <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/90 dark:bg-slate-800/90 border-t border-slate-800 dark:border-slate-300 border-b-4 border-double">
                  <td className="px-3 py-2.5 uppercase">TOTAL COMPREHENSIVE INCOME (LOSS)</td>
                  <td />
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(netCurr)}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(netPrior)}</td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>
    </AfsStatementShell>
  );
}

// ============================================================================
// 3. STATEMENT OF CHANGES IN EQUITY (/afs-equity-retained-earnings)
// ============================================================================
export function AfsStatementOfChangesInEquity() {
  const data = useAfsData();
  const { bsGroups, pnlCurrent, pnlPrior, reportingYear, blueprint } = data;
  const sub = blueprint.workflow.subClassification;

  const col1Label =
    sub === 'cooperative'
      ? 'Members\' Share Capital'
      : sub === 'gpp' || sub === 'partnership'
        ? 'Partners\' Capital'
        : blueprint.workflow.classification === 'Non-Individual'
          ? 'Share Capital'
          : 'Owner\'s Capital';
  const col2Label =
    sub === 'cooperative'
      ? 'Statutory Funds & Surplus'
      : sub === 'gpp' || sub === 'partnership'
        ? 'Undistributed Profit / (Drawings)'
        : blueprint.workflow.classification === 'Non-Individual'
          ? 'Retained Earnings (Deficit)'
          : 'Accumulated Profit / (Drawings)';

  const capitalRows = bsGroups.equityAccounts.filter((r) =>
    /share capital|common stock|capital stock|paid-in|owner.*capital|partner.*capital/i.test(r.account.name),
  );
  const retainedRows = bsGroups.equityAccounts.filter((r) => !capitalRows.includes(r));

  const capPriorEnd = sumPriorBal(capitalRows);
  const capCurrMove = capitalRows.reduce((s, r) => s + r.currentYearBalance, 0);
  const capCurrEnd = capPriorEnd + capCurrMove;

  const rePriorEnd = sumPriorBal(retainedRows);
  const reCurrAdjust = retainedRows.reduce((s, r) => s + r.currentYearBalance, 0);
  const netIncPrior = pnlPrior?.netIncome ?? 0;
  const netIncCurr = pnlCurrent?.netIncome ?? 0;
  const rePriorBeg = rePriorEnd - netIncPrior;
  const reCurrEnd = rePriorEnd + netIncCurr + reCurrAdjust;

  const citation =
    blueprint.pfrs.framework === 'full_pfrs'
      ? 'PAS 1 (Par. 106–110) — Full PFRS'
      : blueprint.pfrs.framework === 'pfrs_smes'
        ? 'PFRS for SMEs Section 6'
        : blueprint.pfrs.framework === 'pfrs_small_entities'
          ? 'PFRS for Small Entities Section 6'
          : blueprint.pfrs.framework === 'pfrf_cooperatives'
            ? 'PFRF for Cooperatives Chapter 6 (RA 9520)'
            : 'Income Tax Basis / Capital Rollforward';

  return (
    <AfsStatementShell
      activeTab="afs-equity-retained-earnings"
      pageTitle="Statement of Changes in Equity"
      statementTitle="STATEMENTS OF CHANGES IN EQUITY"
      periodSubtitle={`For the Years Ended December 31, ${reportingYear} and ${reportingYear - 1}`}
      pfrsCitation={citation}
      icon={<Scale className="w-5 h-5 text-indigo-500" />}
      reportingYear={reportingYear}
      setReportingYear={data.setReportingYear}
      blueprint={blueprint}
      entityName={data.entityName}
      tinDisplay={data.tinDisplay}
      rdoDisplay={data.rdoDisplay}
      printContainerId="afs-sce-print"
      onExportBundle={data.handleExportBundle}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 dark:border-slate-300 text-slate-700 dark:text-slate-200">
              <th className="px-3 py-2 text-left font-extrabold uppercase">Particulars</th>
              <th className="px-3 py-2 text-center font-extrabold uppercase w-16">Note</th>
              <th className="px-3 py-2 text-right font-extrabold w-40">{col1Label}</th>
              <th className="px-3 py-2 text-right font-extrabold w-44">{col2Label}</th>
              <th className="px-3 py-2 text-right font-extrabold w-40">Total Equity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            <tr className="font-semibold">
              <td className="px-3 py-2">Balances at January 1, {reportingYear - 1}</td>
              <td className="px-3 py-2 text-center font-mono text-[11px] text-slate-500">8</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(capPriorEnd)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(rePriorBeg)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(capPriorEnd + rePriorBeg)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Net income (loss) for {reportingYear - 1}</td>
              <td />
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">0.00</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncPrior)}</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncPrior)}</td>
            </tr>
            <tr className="font-bold bg-slate-50/80 dark:bg-slate-800/60 border-t border-slate-400 dark:border-slate-500">
              <td className="px-3 py-2">Balances at December 31, {reportingYear - 1}</td>
              <td className="px-3 py-2 text-center font-mono text-[11px] text-slate-500">8</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(capPriorEnd)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(rePriorEnd)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(capPriorEnd + rePriorEnd)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Additional capital contributions / (redemptions)</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">8</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(capCurrMove)}</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">0.00</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(capCurrMove)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Net income (loss) for {reportingYear}</td>
              <td />
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">0.00</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncCurr)}</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncCurr)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Dividends declared / drawings / prior-period adjustments</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">8</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">0.00</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(reCurrAdjust)}</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(reCurrAdjust)}</td>
            </tr>
            <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/80 dark:bg-slate-800/80 border-t-2 border-slate-800 dark:border-slate-300 border-b-4 border-double">
              <td className="px-3 py-2.5 uppercase">Balances at December 31, {reportingYear}</td>
              <td className="px-3 py-2.5 text-center font-mono text-[11px]">8</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(capCurrEnd)}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(reCurrEnd)}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(capCurrEnd + reCurrEnd)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </AfsStatementShell>
  );
}

// ============================================================================
// 4. STATEMENT OF CASH FLOWS — INDIRECT METHOD (/afs-cash-flows)
// ============================================================================
export function AfsStatementOfCashFlows() {
  const data = useAfsData();
  const { bsGroups, pnlCurrent, reportingYear, blueprint } = data;

  const isCashAccount = (name: string) => /cash|bank|petty cash/i.test(name);
  const cashAccounts = bsGroups.currentAssets.filter((r) => isCashAccount(r.account.name));
  const nonCashCurrentAssets = bsGroups.currentAssets.filter((r) => !isCashAccount(r.account.name));

  const cashBeg = sumPriorBal(cashAccounts);
  const cashEnd = sumBal(cashAccounts);

  const netIncome = pnlCurrent?.netIncome ?? 0;
  const deprExpense = (pnlCurrent?.expenses || [])
    .filter((e) => /depreciation|amortization/i.test(e.account_name))
    .reduce((s, e) => s + e.period_balance, 0);

  // Working capital changes (increase in non-cash current asset = cash outflow; increase in current liab = cash inflow)
  const wcAssetChange = nonCashCurrentAssets.reduce((s, r) => s - r.currentYearBalance, 0);
  const wcLiabChange = bsGroups.currentLiabilities.reduce((s, r) => s + r.currentYearBalance, 0);
  const operatingCash = netIncome + deprExpense + wcAssetChange + wcLiabChange;

  // Investing activities (non-current asset additions excluding accumulated depreciation)
  const investingCash = bsGroups.nonCurrentAssets
    .filter((r) => !/accumulated depreciation/i.test(r.account.name))
    .reduce((s, r) => s - r.currentYearBalance, 0);

  // Financing activities (non-current liabilities + equity movements)
  const financingDebt = bsGroups.nonCurrentLiabilities.reduce((s, r) => s + r.currentYearBalance, 0);
  const financingEquity = bsGroups.equityAccounts.reduce((s, r) => s + r.currentYearBalance, 0);
  const financingCash = financingDebt + financingEquity;

  const netChangeCash = operatingCash + investingCash + financingCash;
  const computedCashEnd = cashBeg + netChangeCash;

  const citation =
    blueprint.pfrs.framework === 'full_pfrs'
      ? 'PAS 7 — Statement of Cash Flows (Indirect Method)'
      : blueprint.pfrs.framework === 'pfrs_smes'
        ? 'PFRS for SMEs Section 7 (Indirect Method)'
        : blueprint.pfrs.framework === 'pfrs_small_entities'
          ? 'PFRS for Small Entities Section 7 (Indirect Method)'
          : blueprint.pfrs.framework === 'pfrf_cooperatives'
            ? 'PFRF for Cooperatives Chapter 7'
            : 'Indirect Cash Flow Reconciliation';

  return (
    <AfsStatementShell
      activeTab="afs-cash-flows"
      pageTitle="Statement of Cash Flows"
      statementTitle="STATEMENTS OF CASH FLOWS"
      periodSubtitle={`For the Year Ended December 31, ${reportingYear} (Indirect Method)`}
      pfrsCitation={citation}
      icon={<ArrowLeftRight className="w-5 h-5 text-indigo-500" />}
      reportingYear={reportingYear}
      setReportingYear={data.setReportingYear}
      blueprint={blueprint}
      entityName={data.entityName}
      tinDisplay={data.tinDisplay}
      rdoDisplay={data.rdoDisplay}
      printContainerId="afs-scf-print"
      onExportBundle={data.handleExportBundle}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 dark:border-slate-300 text-slate-700 dark:text-slate-200">
              <th className="px-3 py-2 text-left font-extrabold uppercase">Particulars</th>
              <th className="px-3 py-2 text-center font-extrabold uppercase w-16">Note</th>
              <th className="px-3 py-2 text-right font-extrabold font-mono w-40">{reportingYear}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            <tr className="bg-slate-50/80 dark:bg-slate-800/50 font-bold">
              <td colSpan={3} className="px-3 py-1.5 uppercase">Cash Flows from Operating Activities</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Net income (loss) for the year</td>
              <td />
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(netIncome)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Adjustment for non-cash depreciation and amortization</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">6</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(deprExpense)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Decrease (increase) in receivables, inventories &amp; other current assets</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">3</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(wcAssetChange)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Increase (decrease) in trade payables &amp; other current liabilities</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">3</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(wcLiabChange)}</td>
            </tr>
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Net Cash Provided by (Used in) Operating Activities</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(operatingCash)}</td>
            </tr>

            <tr className="bg-slate-50/80 dark:bg-slate-800/50 font-bold">
              <td colSpan={3} className="px-3 py-1.5 uppercase">Cash Flows from Investing Activities</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Acquisitions (disposals) of property, plant and equipment &amp; non-current assets</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">6</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(investingCash)}</td>
            </tr>
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Net Cash Provided by (Used in) Investing Activities</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(investingCash)}</td>
            </tr>

            <tr className="bg-slate-50/80 dark:bg-slate-800/50 font-bold">
              <td colSpan={3} className="px-3 py-1.5 uppercase">Cash Flows from Financing Activities</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Proceeds (repayments) of long-term borrowings &amp; non-current liabilities</td>
              <td />
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(financingDebt)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-6">Capital contributions / (dividends &amp; drawings)</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">8</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(financingEquity)}</td>
            </tr>
            <tr className="font-bold border-t border-slate-300 dark:border-slate-600">
              <td className="px-3 py-2 pl-4">Net Cash Provided by (Used in) Financing Activities</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(financingCash)}</td>
            </tr>

            <tr className="font-bold bg-slate-50/70 dark:bg-slate-800/50">
              <td className="px-3 py-2 uppercase">NET INCREASE (DECREASE) IN CASH AND CASH EQUIVALENTS</td>
              <td />
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtPeso(netChangeCash)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-4">CASH AND CASH EQUIVALENTS AT BEGINNING OF YEAR</td>
              <td className="px-3 py-1.5 text-center font-mono text-[11px] text-slate-500">3</td>
              <td className="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPeso(cashBeg)}</td>
            </tr>
            <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/80 dark:bg-slate-800/80 border-t-2 border-slate-800 dark:border-slate-300 border-b-4 border-double">
              <td className="px-3 py-2.5 uppercase">CASH AND CASH EQUIVALENTS AT END OF YEAR</td>
              <td className="px-3 py-2.5 text-center font-mono text-[11px]">3</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(cashEnd)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        GL Ending Cash &amp; Cash Equivalents: <span className="font-mono font-bold text-slate-700 dark:text-slate-200">₱{fmtPeso(cashEnd)}</span> · Computed Indirect Rollforward: <span className="font-mono font-bold text-slate-700 dark:text-slate-200">₱{fmtPeso(computedCashEnd)}</span>
      </p>
    </AfsStatementShell>
  );
}

// ============================================================================
// 5. SCHEDULE OF PROPERTY, PLANT AND EQUIPMENT (/afs-ppe)
// ============================================================================
export function AfsScheduleOfPpe() {
  const data = useAfsData();
  const { currentClient, reportingYear, blueprint, bsGroups } = data;
  const items = currentClient?.assetLapsingSchedule || [];

  const rows = useMemo(() => {
    return items.map((asset) => {
      const purch = parseIsoDateParts(asset.datePurchased);
      const disp = asset.disposed && asset.disposalDate ? parseIsoDateParts(asset.disposalDate) : null;
      const cost = Number(asset.cost) || 0;
      const salvage = Number(asset.salvageValue) || 0;
      const life = Math.max(1, Number(asset.usefulLifeYears) || 1);
      const annualDep = Math.max(0, cost - salvage) / life;

      const isPurchasedPrior = purch ? purch.year < reportingYear : true;
      const isPurchasedCurr = purch ? purch.year === reportingYear : false;
      const isDisposedCurr = Boolean(disp && disp.year === reportingYear);

      const costBeg = isPurchasedPrior ? cost : 0;
      const costAdd = isPurchasedCurr ? cost : 0;
      const costDisp = isDisposedCurr ? -cost : 0;
      const costEnd = costBeg + costAdd + costDisp;

      const priorYears = purch && purch.year < reportingYear ? Math.min(life, reportingYear - 1 - purch.year + 1) : 0;
      const accumBeg = Math.min(Math.max(0, cost - salvage), Math.max(0, priorYears) * annualDep);
      const currDep =
        costEnd > 0 && accumBeg < Math.max(0, cost - salvage)
          ? Math.min(annualDep, Math.max(0, cost - salvage) - accumBeg)
          : 0;
      const accumEnd = isDisposedCurr ? 0 : accumBeg + currDep;
      const nbvCurr = costEnd - accumEnd;
      const nbvPrior = costBeg - accumBeg;

      return {
        id: asset.id,
        description: asset.description || 'Property / Equipment',
        datePurchased: asset.datePurchased,
        usefulLifeYears: life,
        costBeg,
        costAdd,
        costDisp,
        costEnd,
        accumBeg,
        currDep,
        accumEnd,
        nbvCurr,
        nbvPrior,
      };
    });
  }, [items, reportingYear]);

  const totals = rows.reduce(
    (acc, r) => ({
      costBeg: acc.costBeg + r.costBeg,
      costAdd: acc.costAdd + r.costAdd,
      costDisp: acc.costDisp + r.costDisp,
      costEnd: acc.costEnd + r.costEnd,
      accumBeg: acc.accumBeg + r.accumBeg,
      currDep: acc.currDep + r.currDep,
      accumEnd: acc.accumEnd + r.accumEnd,
      nbvCurr: acc.nbvCurr + r.nbvCurr,
      nbvPrior: acc.nbvPrior + r.nbvPrior,
    }),
    { costBeg: 0, costAdd: 0, costDisp: 0, costEnd: 0, accumBeg: 0, currDep: 0, accumEnd: 0, nbvCurr: 0, nbvPrior: 0 },
  );

  const glPpeNet = sumBal(
    bsGroups.nonCurrentAssets.filter((r) =>
      /property|plant|equipment|accumulated depreciation|building|land|vehicle|furniture|computer|leasehold/i.test(
        r.account.name,
      ),
    ),
  );

  const citation =
    blueprint.pfrs.framework === 'full_pfrs'
      ? 'PAS 16 (Par. 73(e)) & SEC SRC Rule 68 Schedule'
      : blueprint.pfrs.framework === 'pfrs_smes'
        ? 'PFRS for SMEs Section 17 (Par. 17.31)'
        : blueprint.pfrs.framework === 'pfrs_small_entities'
          ? 'PFRS for Small Entities Section 12'
          : blueprint.pfrs.framework === 'pfrf_cooperatives'
            ? 'PFRF for Cooperatives Chapter 12'
            : 'BIR Lapsing Schedule (NIRC Sec. 34(F))';

  return (
    <AfsStatementShell
      activeTab="afs-ppe"
      pageTitle="Property, Plant & Equipment (Schedule of PPE)"
      statementTitle="SCHEDULE OF PROPERTY, PLANT AND EQUIPMENT"
      periodSubtitle={`As of and for the Year Ended December 31, ${reportingYear}`}
      pfrsCitation={citation}
      icon={<Wrench className="w-5 h-5 text-indigo-500" />}
      reportingYear={reportingYear}
      setReportingYear={data.setReportingYear}
      blueprint={blueprint}
      entityName={data.entityName}
      tinDisplay={data.tinDisplay}
      rdoDisplay={data.rdoDisplay}
      printContainerId="afs-ppe-print"
      onExportBundle={data.handleExportBundle}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 dark:border-slate-300 text-slate-700 dark:text-slate-200">
              <th className="px-2.5 py-2 text-left font-extrabold uppercase">Asset Description</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Cost Beg.</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Additions</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Cost End</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Accum. Dep. Beg.</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Dep. {reportingYear}</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Accum. Dep. End</th>
              <th className="px-2.5 py-2 text-right font-extrabold font-mono">Carrying {reportingYear}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-slate-400 italic">
                  No property, plant, and equipment items recorded in the Asset Lapsing Schedule yet.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-2.5 py-1.5 font-medium text-slate-800 dark:text-slate-100">
                    {r.description}
                    <span className="block text-[10px] text-slate-400 font-mono">
                      Acquired: {r.datePurchased} · Life: {r.usefulLifeYears} yrs
                    </span>
                  </td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{fmtPeso(r.costBeg)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{fmtPeso(r.costAdd)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-semibold">{fmtPeso(r.costEnd)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{fmtPeso(r.accumBeg)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{fmtPeso(r.currDep)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{fmtPeso(r.accumEnd)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{fmtPeso(r.nbvCurr)}</td>
                </tr>
              ))
            )}
            <tr className="font-extrabold text-slate-900 dark:text-white bg-slate-100/80 dark:bg-slate-800/80 border-t-2 border-slate-800 dark:border-slate-300 border-b-4 border-double">
              <td className="px-2.5 py-2.5 uppercase">TOTAL PPE</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">{fmtPeso(totals.costBeg)}</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">{fmtPeso(totals.costAdd)}</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">{fmtPeso(totals.costEnd)}</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">{fmtPeso(totals.accumBeg)}</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">{fmtPeso(totals.currDep)}</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">{fmtPeso(totals.accumEnd)}</td>
              <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">₱{fmtPeso(totals.nbvCurr)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Schedule Net Carrying Amount: <span className="font-mono font-bold text-slate-700 dark:text-slate-200">₱{fmtPeso(totals.nbvCurr)}</span> · GL Net PPE Balance: <span className="font-mono font-bold text-slate-700 dark:text-slate-200">₱{fmtPeso(glPpeNet)}</span>
      </p>
    </AfsStatementShell>
  );
}
