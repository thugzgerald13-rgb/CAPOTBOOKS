import React, { useEffect, useMemo, useState } from 'react';
import { Printer, FileDown, SlidersHorizontal, EyeOff, Eye, AlertTriangle } from 'lucide-react';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { usePermission } from '../lib/teamPermissions';
import { useEntitlements, isModuleUnlocked } from '../lib/subscription';
import { useUiVariants, resolveComponentVariant } from '../lib/uiVariants';
import {
  formatAccountAmount,
  getAccountBalancesForRange,
  getClientLegalDisplayName,
  getCoaAccounts,
  getCurrentYear,
  getProfitAndLossForRange,
  getProfitAndLossTotals,
} from '../lib/accountingBalances';
import { getNormalSide } from '../lib/journalDefaults';
import {
  INDUSTRY_FORMAT_LABELS,
  INDUSTRY_REPORT_TITLES,
  computeIncomeStatement,
  normalizeIndustry,
  resolveIncomeStatementTemplate,
  type IncomeStatementTemplate,
  type IsAccountInput,
} from '../lib/incomeStatementTemplates';
import { generateCSV } from '../lib/utils';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';
import { computeMixedCorporateTax1702MX } from '../lib/taxEngine';
import { IncomeStatementFormatEditor } from './IncomeStatementFormatEditor';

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

const BEG_INVENTORY_GROUP_IDS = new Set([
  'cos_beg_inv',
  'cogm_rm_beg',
  'cogm_wip_beg',
  'cogm_fg_beg',
]);
const END_INVENTORY_GROUP_IDS = new Set([
  'cos_end_inv',
  'cogm_rm_end',
  'cogm_wip_end',
  'cogm_fg_end',
]);
const MANUAL_INV_PREFIX = '__manual_inv__:';

type ManualInventoryMap = Record<string, Record<string, number>>;

export function ProfitAndLoss() {
  const canEdit = usePermission('edit_transactions');
  const { isAdmin, userRole } = useAuth();
  const ent = useEntitlements();
  useUiVariants();
  const { currentClient, currentClientId, saveFinancialReportSnapshot } = useAccounting();

  // Beginning inventory (previous year) and Ending inventory (current year) are manually
  // editable when the user's inventory is the universal variant OR not included in their subscription.
  const hasInventoryModule = isModuleUnlocked(ent, 'inventory', isAdmin, userRole);
  const isUniversalInventory = !resolveComponentVariant('page.inventory');
  const canManualEditInventory = canEdit && (!hasInventoryModule || isUniversalInventory);

  const [invDrafts, setInvDrafts] = useState<Record<string, string>>({});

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

  // Format customization state
  const [isCustomizing, setIsCustomizing] = useState<boolean>(false);
  const [editorInitialTab, setEditorInitialTab] = useState<'layout' | 'mapping'>('layout');
  const [draftTemplate, setDraftTemplate] = useState<IncomeStatementTemplate | null>(null);
  const [savingTemplate, setSavingTemplate] = useState<boolean>(false);

  useEffect(() => {
    setSelectedYear(null);
    setPreset('full_year');
    setIsCustomizing(false);
    setDraftTemplate(null);
    setInvDrafts({});
  }, [currentClientId]);

  useEffect(() => {
    setInvDrafts({});
  }, [year]);

  const range = useMemo(
    () => resolveRange(year, preset, customStart, customEnd),
    [year, preset, customStart, customEnd]
  );

  const coa = useMemo(
    () => (currentClient ? getCoaAccounts(currentClient) : []),
    [currentClient]
  );

  const clientIndustry = normalizeIndustry(currentClient?.industry);

  const savedTemplate = useMemo(
    () => resolveIncomeStatementTemplate(currentClient?.plData?.layout, clientIndustry),
    [currentClient?.plData?.layout, clientIndustry]
  );

  const activeTemplate = isCustomizing && draftTemplate ? draftTemplate : savedTemplate;

  const totals = useMemo(() => {
    const cli = currentClient || ({ glAccounts: [] } as any);
    if (preset === 'full_year') return getProfitAndLossTotals(cli, year);
    return getProfitAndLossForRange(cli, range.start, range.end);
  }, [currentClient, preset, range.end, range.start, year]);

  const priorTotals = useMemo(() => {
    const cli = currentClient || ({ glAccounts: [] } as any);
    if (preset === 'full_year') return getProfitAndLossTotals(cli, year - 1);
    return getProfitAndLossForRange(cli, range.priorStart, range.priorEnd);
  }, [currentClient, preset, range.priorEnd, range.priorStart, year]);

  const priorMap = useMemo(
    () => new Map(priorTotals.balances.map(b => [b.account_id, b])),
    [priorTotals]
  );

  const coaById = useMemo(
    () => new Map(coa.map(a => [String(a.id), a])),
    [coa]
  );

  // Build credit-positive signed inputs (income +, contra-revenue / costs / expenses −)
  // so contra accounts and reversals net identically to getProfitAndLossTotals & Trial Balance.
  const rawAccounts: IsAccountInput[] = useMemo(() => {
    return totals.balances.map(b => {
      const curSigned = -Number(b.balance || 0);
      const pm = priorMap.get(b.account_id);
      let priorSigned = pm ? -Number(pm.balance || 0) : 0;
      if (
        preset === 'full_year' &&
        year === glYear &&
        Math.abs(priorSigned) < 0.0005 &&
        pm &&
        Math.abs(Number(pm.period_debit || 0)) < 0.0005 &&
        Math.abs(Number(pm.period_credit || 0)) < 0.0005
      ) {
        const acct = coaById.get(b.account_id) as any;
        const prevBal = Number(acct?.previousYearBalance ?? acct?.openingBalance ?? 0);
        if (Number.isFinite(prevBal) && Math.abs(prevBal) >= 0.005) {
          const normal = acct?.normalSide || getNormalSide(b.account_type || '');
          priorSigned = normal === 'credit' ? prevBal : -prevBal;
        }
      }
      return {
        account_id: b.account_id,
        account_name: b.account_name,
        account_type: b.account_type,
        cur: curSigned,
        prior: priorSigned,
      };
    });
  }, [totals.balances, priorMap, preset, year, glYear, coaById]);

  const savedManualInventory: ManualInventoryMap = useMemo(() => {
    const raw = (currentClient?.plData as any)?.manualInventory;
    return raw && typeof raw === 'object' ? (raw as ManualInventoryMap) : {};
  }, [currentClient?.plData]);

  const getManualInvAmount = (targetYear: number, groupId: string): number | undefined => {
    const draftKey = `${targetYear}:${groupId}`;
    if (draftKey in invDrafts) {
      const trimmed = invDrafts[draftKey].trim();
      if (trimmed === '') return undefined;
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
    }
    const yrMap = savedManualInventory[String(targetYear)];
    const val = yrMap ? yrMap[groupId] : undefined;
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
  };

  // Balance Sheet Inventory (Asset 114xxx) Beginning & Ending schedule values for
  // Retail/Trading and Manufacturing when no separate Costs-type Beg/End accounts exist.
  const inventoryMemoByGroup = useMemo(() => {
    const map = new Map<string, { cur: number; prior: number; accountId?: string; accountName?: string }>();
    if (!currentClient || (activeTemplate.industry !== 'retail' && activeTemplate.industry !== 'manufacturing')) {
      return map;
    }
    const curRange = getAccountBalancesForRange(currentClient, range.start, range.end);
    const priorRange = getAccountBalancesForRange(currentClient, range.priorStart, range.priorEnd);
    const priorById = new Map(priorRange.map(r => [String(r.account.id), r]));

    const isInvAsset = (r: (typeof curRange)[number]) =>
      String(r.account.type || '').toLowerCase() === 'asset' &&
      !r.account.isHeader &&
      /inventor|merchandise|raw\s*material|work\s*in\s*process|\bwip\b|finished\s*good/i.test(String(r.account.name || '')) &&
      !/accumulated|allowance|obsolesc|shrinkage|supplies|consumable/i.test(String(r.account.name || ''));

    const invAssets = curRange.filter(isInvAsset);

    const summarize = (predicate: (name: string) => boolean, side: 'beg' | 'end') => {
      const matched = invAssets.filter(r => predicate(String(r.account.name || '')));
      const curRaw = matched.reduce((sum, r) => sum + (side === 'beg' ? r.beginningBalance : r.endingBalance), 0);
      const priorRaw = matched.reduce((sum, r) => {
        const pr = priorById.get(String(r.account.id));
        return sum + (pr ? (side === 'beg' ? pr.beginningBalance : pr.endingBalance) : 0);
      }, 0);
      const sign = side === 'end' ? -1 : 1;
      const primary = matched.length === 1 ? matched[0].account : undefined;
      return {
        cur: sign * curRaw,
        prior: sign * priorRaw,
        accountId: primary ? String(primary.id) : undefined,
        accountName: primary ? primary.name : undefined,
      };
    };

    if (activeTemplate.industry === 'retail') {
      const matchRetail = (n: string) => /merchandise|inventor/i.test(n);
      map.set('cos_beg_inv', summarize(matchRetail, 'beg'));
      map.set('cos_end_inv', summarize(matchRetail, 'end'));
    } else if (activeTemplate.industry === 'manufacturing') {
      const matchRm = (n: string) => /raw\s*material/i.test(n);
      const matchWip = (n: string) => /work\s*in\s*process|\bwip\b/i.test(n);
      const matchFg = (n: string) => /finished\s*good/i.test(n);
      map.set('cogm_rm_beg', summarize(matchRm, 'beg'));
      map.set('cogm_rm_end', summarize(matchRm, 'end'));
      map.set('cogm_wip_beg', summarize(matchWip, 'beg'));
      map.set('cogm_wip_end', summarize(matchWip, 'end'));
      map.set('cogm_fg_beg', summarize(matchFg, 'beg'));
      map.set('cogm_fg_end', summarize(matchFg, 'end'));
    }
    return map;
  }, [currentClient, activeTemplate.industry, range.start, range.end, range.priorStart, range.priorEnd]);

  // Inject paired Beginning (+cost) and Less: Ending (-cost) inventory values into
  // Cost of Sales / COGM whenever manual periodic inventory is entered for that year,
  // so Total Cost of Sales = Beginning Inventory + Purchases/Costs - Ending Inventory
  // for BOTH the current year and the previous year.
  const { effectiveTemplate, effectiveAccounts } = useMemo(() => {
    if (activeTemplate.industry !== 'retail' && activeTemplate.industry !== 'manufacturing') {
      return { effectiveTemplate: activeTemplate, effectiveAccounts: rawAccounts };
    }
    const pairs = activeTemplate.industry === 'retail'
      ? [{ begId: 'cos_beg_inv', endId: 'cos_end_inv' }]
      : [
          { begId: 'cogm_rm_beg', endId: 'cogm_rm_end' },
          { begId: 'cogm_wip_beg', endId: 'cogm_wip_end' },
          { begId: 'cogm_fg_beg', endId: 'cogm_fg_end' },
        ];

    const extraAccounts: IsAccountInput[] = [];
    const extraAssignments: Record<string, string> = {};

    for (const { begId, endId } of pairs) {
      const begMemo = inventoryMemoByGroup.get(begId);
      const endMemo = inventoryMemoByGroup.get(endId);
      const manualEndCur = getManualInvAmount(year, endId);
      const manualBegPrior = getManualInvAmount(year - 1, begId);
      const manualEndPrior = getManualInvAmount(year - 1, endId);

      // Current year periodic formula applies when user entered current-year Ending Inventory
      const hasCurPeriodic = manualEndCur !== undefined;
      const curBegSigned = hasCurPeriodic ? -(begMemo ? begMemo.cur : 0) : 0;
      const curEndSigned = hasCurPeriodic ? manualEndCur : 0;

      // Previous year periodic formula applies when user entered prior-year Beginning (or Ending) Inventory:
      // Total Cost of Sales (Prior) = Beginning Inventory (Prior) + Purchases/Costs (Prior) - Ending Inventory (Prior)
      const hasPriorPeriodic = manualBegPrior !== undefined || manualEndPrior !== undefined;
      const priorBegAmount = manualBegPrior !== undefined ? manualBegPrior : (begMemo ? begMemo.prior : 0);
      const priorEndAmount = manualEndPrior !== undefined ? manualEndPrior : Math.abs(endMemo ? endMemo.prior : 0);
      const priorBegSigned = hasPriorPeriodic ? -priorBegAmount : 0;
      const priorEndSigned = hasPriorPeriodic ? priorEndAmount : 0;

      if (hasCurPeriodic || hasPriorPeriodic) {
        const synBegId = `${MANUAL_INV_PREFIX}${begId}`;
        extraAccounts.push({
          account_id: synBegId,
          account_name: 'Beginning Inventory (Periodic)',
          account_type: 'Costs',
          cur: curBegSigned,
          prior: priorBegSigned,
        });
        extraAssignments[synBegId] = begId;

        const synEndId = `${MANUAL_INV_PREFIX}${endId}`;
        extraAccounts.push({
          account_id: synEndId,
          account_name: 'Ending Inventory (Periodic)',
          account_type: 'Costs',
          cur: curEndSigned,
          prior: priorEndSigned,
        });
        extraAssignments[synEndId] = endId;
      }
    }

    if (extraAccounts.length === 0) {
      return { effectiveTemplate: activeTemplate, effectiveAccounts: rawAccounts };
    }
    return {
      effectiveTemplate: {
        ...activeTemplate,
        assignments: { ...activeTemplate.assignments, ...extraAssignments },
      },
      effectiveAccounts: [...rawAccounts, ...extraAccounts],
    };
  }, [activeTemplate, rawAccounts, savedManualInventory, invDrafts, year, inventoryMemoByGroup]);

  const computation = useMemo(
    () => computeIncomeStatement(effectiveTemplate, effectiveAccounts, coa),
    [effectiveTemplate, effectiveAccounts, coa]
  );

  useEffect(() => {
    if (!currentClientId) { setReportError(null); return; }
    setReportError(totals.balances.length ? null : 'No accounts found.');
  }, [currentClientId, totals.balances.length]);

  if (!currentClient || !currentClientId) return null;

  const rawPlData = currentClient.plData || {
    companyName: getClientLegalDisplayName(currentClient),
    address: [currentClient.street, currentClient.barangay, currentClient.city, currentClient.zipCode].filter(Boolean).join(', ') || '',
    reportName: INDUSTRY_REPORT_TITLES[clientIndustry] || 'INCOME STATEMENT',
    period: range.label,
    revenue: [],
    costOfRevenue: [],
    operatingExpenses: [],
    provisionForIncomeTax: '0.00',
  };
  const legalDisplayName = getClientLegalDisplayName(currentClient);
  const savedPlName = String(rawPlData.companyName || '').trim();
  const data = {
    ...rawPlData,
    companyName:
      !savedPlName || /^new\s+client\s*\d*$/i.test(savedPlName)
        ? legalDisplayName
        : savedPlName,
  };

  const update = (field: 'companyName' | 'address' | 'reportName', value: string) =>
    saveFinancialReportSnapshot('P&L', { ...data, [field]: value, layout: savedTemplate });

  const openEditor = (tab: 'layout' | 'mapping' = 'layout') => {
    setEditorInitialTab(tab);
    setDraftTemplate(JSON.parse(JSON.stringify(savedTemplate)));
    setIsCustomizing(true);
  };

  const handleSaveTemplate = async () => {
    if (!draftTemplate) return;
    setSavingTemplate(true);
    try {
      const stamped: IncomeStatementTemplate = {
        ...draftTemplate,
        updatedAt: new Date().toISOString(),
      };
      await saveFinancialReportSnapshot('P&L', {
        ...data,
        period: range.label,
        layout: stamped,
      });
      setIsCustomizing(false);
      setDraftTemplate(null);
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleToggleHideZero = () => {
    const nextHide = !activeTemplate.hideZeroLines;
    if (isCustomizing && draftTemplate) {
      setDraftTemplate({ ...draftTemplate, hideZeroLines: nextHide });
      return;
    }
    if (canEdit) {
      void saveFinancialReportSnapshot('P&L', {
        ...data,
        layout: { ...savedTemplate, hideZeroLines: nextHide, updatedAt: new Date().toISOString() },
      });
    }
  };

  const commitManualInventory = (targetYear: number, groupId: string, rawValue: string) => {
    const draftKey = `${targetYear}:${groupId}`;
    const trimmed = rawValue.trim();
    const nextManual: ManualInventoryMap = { ...savedManualInventory };
    const yrKey = String(targetYear);
    const nextYearMap: Record<string, number> = { ...(nextManual[yrKey] || {}) };

    if (trimmed === '') {
      delete nextYearMap[groupId];
    } else {
      const parsed = Math.max(0, Number(trimmed));
      if (!Number.isFinite(parsed)) {
        setInvDrafts(prev => { const n = { ...prev }; delete n[draftKey]; return n; });
        return;
      }
      nextYearMap[groupId] = Math.round(parsed * 100) / 100;
    }

    if (Object.keys(nextYearMap).length === 0) {
      delete nextManual[yrKey];
    } else {
      nextManual[yrKey] = nextYearMap;
    }

    setInvDrafts(prev => { const n = { ...prev }; delete n[draftKey]; return n; });
    void saveFinancialReportSnapshot('P&L', {
      ...data,
      manualInventory: nextManual,
      layout: savedTemplate,
    } as any);
  };

  const openDrilldown = (accountId: string, accountName: string) =>
    setDrilldown({ accountId: String(accountId), accountName, year, mode: 'ytd' });

  // Vertical % base: Net Revenue subtotal if present, otherwise sum of credit-display revenue groups
  const revenueBase = useMemo(() => {
    const netRevRow = computation.rows.find(r => r.kind === 'subtotal' && r.id === 'net_revenue');
    if (netRevRow && netRevRow.kind === 'subtotal' && Math.abs(netRevRow.cur) > 0.004) return netRevRow.cur;
    const revSum = computation.rows
      .filter((r): r is Extract<(typeof computation.rows)[number], { kind: 'group' }> => r.kind === 'group' && r.display === 'credit')
      .reduce((n, r) => n + r.cur, 0);
    return revSum;
  }, [computation.rows]);

  const pctOfRev = (v: number) => (Math.abs(revenueBase) > 0.004 ? (v / revenueBase) * 100 : null);

  const money = 'w-32 py-1.5 text-right font-mono tabular-nums pr-2 whitespace-nowrap';
  const pctCls = 'w-20 py-1.5 text-right font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400 pr-2 whitespace-nowrap';
  const extraCols = (showVerticalPct ? 1 : 0) + (showVariance ? 2 : 0);
  const totalColSpan = 3 + extraCols;

  const renderMetricCells = (curVal: number, priorVal: number, isBold = false) => {
    const diff = curVal - priorVal;
    return (
      <>
        <td className={`${money} ${isBold ? 'font-bold text-slate-900 dark:text-slate-100' : 'font-semibold text-slate-800 dark:text-slate-200 group-hover:text-blue-700 dark:group-hover:text-blue-300'}`}>
          {formatAccountAmount(curVal)}
        </td>
        {showVerticalPct && <td className={pctCls}>{fmtPct(pctOfRev(curVal))}</td>}
        <td className={`${money} text-slate-500 dark:text-slate-400`}>{formatAccountAmount(priorVal)}</td>
        {showVariance && (
          <>
            <td className={`${money} text-xs ${diff > 0.004 ? 'text-emerald-600 dark:text-emerald-400' : diff < -0.004 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'}`}>
              {formatAccountAmount(diff)}
            </td>
            <td className={`${pctCls} ${diff > 0.004 ? 'text-emerald-600 dark:text-emerald-400' : diff < -0.004 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'}`}>
              {fmtVarPct(curVal, priorVal)}
            </td>
          </>
        )}
      </>
    );
  };

  const formatLabel = (accountId: string, accountName: string) =>
    showCodes ? `${accountId} — ${accountName}` : accountName;

  const handleExportCsv = () => {
    const header = [
      'Section',
      'Particulars',
      String(year),
      ...(showVerticalPct ? ['% of Income'] : []),
      String(year - 1),
      ...(showVariance ? ['Change', '% Change'] : []),
    ];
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
      [`Format: ${INDUSTRY_FORMAT_LABELS[activeTemplate.industry]}${activeTemplate.customized ? ' (Customized)' : ' (Industry Default)'}`],
      [],
      header,
    ];
    let currentSection = '';
    for (const r of computation.rows) {
      if (r.hidden) continue;
      if (r.kind === 'header') {
        currentSection = r.label;
        continue;
      }
      if (r.kind === 'group') {
        const realAccounts = r.accounts.filter(a => !String(a.account_id).startsWith(MANUAL_INV_PREFIX));
        const visibleAccounts = realAccounts.filter(a => !a.hidden);
        if (!r.showDetail || visibleAccounts.length === 0) {
          const invMemo = visibleAccounts.length === 0 ? inventoryMemoByGroup.get(r.id) : undefined;
          const manualCur = END_INVENTORY_GROUP_IDS.has(r.id) ? getManualInvAmount(year, r.id) : undefined;
          const manualPrior = BEG_INVENTORY_GROUP_IDS.has(r.id) ? getManualInvAmount(year - 1, r.id) : undefined;
          const hasManual = manualCur !== undefined || manualPrior !== undefined;
          const cVal = manualCur !== undefined ? -manualCur : (invMemo ? invMemo.cur : r.cur);
          const pVal = manualPrior !== undefined ? manualPrior : (invMemo ? invMemo.prior : r.prior);
          const label = hasManual
            ? `${r.label} (Manual)`
            : (invMemo && (Math.abs(invMemo.cur) >= 0.005 || Math.abs(invMemo.prior) >= 0.005) ? `${r.label} (BS Memo)` : r.label);
          rows.push(rowOf(currentSection, label, cVal, pVal));
        } else {
          for (const a of visibleAccounts) {
            rows.push(rowOf(currentSection || r.label, formatLabel(a.account_id, a.account_name), a.cur, a.prior));
          }
          if (visibleAccounts.length > 1) {
            rows.push(rowOf(currentSection, `Subtotal — ${r.label}`, r.cur, r.prior));
          }
        }
        continue;
      }
      rows.push(rowOf('Summary', r.label, r.cur, r.prior));
    }
    generateCSV(`income-statement-${year}-${preset}.csv`, rows);
  };

  const yearChoices = [glYear + 1, glYear, glYear - 1, glYear - 2, glYear - 3];

  return (
    <div className="w-full flex flex-col">
      {/* Period, Analysis & Format Toolbar */}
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

        <button
          type="button"
          onClick={handleToggleHideZero}
          disabled={!canEdit && !isCustomizing}
          title="Show or hide ₱0.00 accounts and empty sections"
          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${activeTemplate.hideZeroLines ? 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700' : 'bg-amber-600 text-white border-amber-600'}`}
        >
          {activeTemplate.hideZeroLines ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {activeTemplate.hideZeroLines ? '₱0 Hidden' : 'Showing ₱0'}
        </button>

        <span
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300"
          title="Active Income Statement format for this profile"
        >
          Format: <strong className="text-slate-900 dark:text-slate-100">{INDUSTRY_FORMAT_LABELS[activeTemplate.industry]}</strong>
          {activeTemplate.customized && <span className="text-blue-600 dark:text-blue-400">(Custom)</span>}
        </span>

        {canEdit && !isCustomizing && (
          <button
            type="button"
            onClick={() => openEditor('layout')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />Customize Format
          </button>
        )}

        <button type="button" onClick={handleExportCsv} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700">
          <FileDown className="h-3.5 w-3.5" />CSV
        </button>
        <button type="button" onClick={() => printReportPage('Profit and Loss', { orientation: showVariance || showVerticalPct ? 'landscape' : 'portrait', subtitle: range.label })} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-700 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90">
          <Printer className="h-3.5 w-3.5" />Print
        </button>
      </div>

      {isCustomizing && draftTemplate && (
        <IncomeStatementFormatEditor
          draft={draftTemplate}
          onChange={setDraftTemplate}
          onSave={handleSaveTemplate}
          onCancel={() => { setIsCustomizing(false); setDraftTemplate(null); }}
          saving={savingTemplate}
          computation={computation}
          clientIndustry={clientIndustry}
          showCodes={showCodes}
          initialTab={editorInitialTab}
        />
      )}

      {!isCustomizing && computation.unmapped.length > 0 && (
        <div className="no-print mx-4 md:mx-6 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              <strong>{computation.unmapped.length}</strong> P&amp;L account(s) aren't matched to a line group in your custom format and are shown under <strong>Other Items (Unmapped)</strong> so Net Income still ties to the General Ledger.
            </span>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={() => openEditor('mapping')}
              className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-700"
            >
              Map Accounts
            </button>
          )}
        </div>
      )}

      <div className="p-4 md:p-6 flex-1">
        <div className="p-6 md:p-8 text-sm">
          <div className="text-center mb-8">
            <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.companyName} onChange={e => update('companyName', e.target.value)}
              className="text-xl font-bold text-center uppercase tracking-wide bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-500 focus:outline-none block w-full max-w-md mx-auto text-slate-900 dark:text-slate-100" />
            <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.address} onChange={e => update('address', e.target.value)}
              className="text-center bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-500 focus:outline-none block w-full max-w-md mx-auto mt-1 text-slate-700 dark:text-slate-300" />
            <div className="mt-6">
              <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.reportName} onChange={e => update('reportName', e.target.value)}
                className="text-lg font-medium text-center uppercase bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-500 focus:outline-none block w-full max-w-md mx-auto text-slate-900 dark:text-slate-100" />
              <div className="text-center font-medium mt-1 text-slate-600 dark:text-slate-400">{range.label} (accrual basis)</div>
            </div>
          </div>

          {reportError && <div className="text-sm text-rose-600 bg-rose-50 dark:bg-rose-950/30 rounded-lg p-3 mb-6">{reportError}</div>}

          <div className="max-w-4xl mx-auto overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="text-[10px] uppercase text-slate-400 dark:text-slate-500 font-bold border-b border-slate-200 dark:border-slate-800">
                  <th className="text-left py-2">Particulars</th>
                  <th className="w-32 text-right pr-2 py-2">{year}</th>
                  {showVerticalPct && <th className="w-20 text-right pr-2 py-2">% Inc</th>}
                  <th className="w-32 text-right pr-2 py-2">{year - 1}</th>
                  {showVariance && (
                    <>
                      <th className="w-32 text-right pr-2 py-2">Change</th>
                      <th className="w-20 text-right pr-2 py-2">% Chg</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {computation.rows.map(row => {
                  if (row.hidden) return null;

                  if (row.kind === 'header') {
                    return (
                      <tr key={row.id}>
                        <td colSpan={totalColSpan} className="pt-5 pb-1.5 font-bold uppercase tracking-wide text-slate-900 dark:text-slate-100">
                          {row.label}
                        </td>
                      </tr>
                    );
                  }

                  if (row.kind === 'group') {
                    const realAccounts = row.accounts.filter(a => !String(a.account_id).startsWith(MANUAL_INV_PREFIX));
                    const visibleAccounts = realAccounts.filter(a => !a.hidden);
                    const isBegInvGroup = BEG_INVENTORY_GROUP_IDS.has(row.id);
                    const isEndInvGroup = END_INVENTORY_GROUP_IDS.has(row.id);
                    const isEditableInvGroup = (isBegInvGroup || isEndInvGroup) && visibleAccounts.length === 0;

                    if (isEditableInvGroup) {
                      const invMemo = inventoryMemoByGroup.get(row.id);
                      const manualCur = isEndInvGroup ? getManualInvAmount(year, row.id) : undefined;
                      const manualPrior = isBegInvGroup ? getManualInvAmount(year - 1, row.id) : undefined;
                      const curVal = manualCur !== undefined ? -manualCur : (invMemo ? invMemo.cur : 0);
                      const priorVal = manualPrior !== undefined ? manualPrior : (invMemo ? invMemo.prior : 0);
                      const diff = curVal - priorVal;
                      const hasMemoBadge = manualCur === undefined && manualPrior === undefined && Boolean(invMemo && (Math.abs(invMemo.cur) >= 0.005 || Math.abs(invMemo.prior) >= 0.005));
                      const hasManualBadge = manualCur !== undefined || manualPrior !== undefined;

                      const curDraftKey = `${year}:${row.id}`;
                      const priorDraftKey = `${year - 1}:${row.id}`;
                      const curInputVal = curDraftKey in invDrafts ? invDrafts[curDraftKey] : (manualCur !== undefined ? String(manualCur) : '');
                      const priorInputVal = priorDraftKey in invDrafts ? invDrafts[priorDraftKey] : (manualPrior !== undefined ? String(manualPrior) : '');

                      return (
                        <tr key={row.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/15 transition-colors">
                          <td className="pl-4 py-1.5 font-medium text-slate-700 dark:text-slate-300">
                            <span>{row.label}</span>
                            {hasManualBadge && (
                              <span className="ml-2 inline-block rounded bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                                Manual
                              </span>
                            )}
                            {hasMemoBadge && (
                              <span className="ml-2 inline-block rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                BS Memo
                              </span>
                            )}
                          </td>
                          {/* Current Year Column — editable for Ending Inventory when eligible */}
                          <td className={`${money} font-semibold text-slate-800 dark:text-slate-200`}>
                            {canManualEditInventory && isEndInvGroup ? (
                              <>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={curInputVal}
                                  placeholder={Math.abs(invMemo?.cur || 0) >= 0.005 ? Math.abs(invMemo!.cur).toFixed(2) : '0.00'}
                                  onChange={e => setInvDrafts(prev => ({ ...prev, [curDraftKey]: e.target.value }))}
                                  onBlur={e => commitManualInventory(year, row.id, e.target.value)}
                                  onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                                  title="Enter current year ending inventory (deducted from Cost of Sales). Clear to revert to Balance Sheet memo."
                                  aria-label={`${row.label} (${year})`}
                                  className="no-print w-28 px-2 py-0.5 text-right font-mono text-xs font-semibold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                />
                                <span className="hidden print:inline">{formatAccountAmount(curVal)}</span>
                              </>
                            ) : (
                              formatAccountAmount(curVal)
                            )}
                          </td>
                          {showVerticalPct && <td className={pctCls}>{fmtPct(pctOfRev(curVal))}</td>}
                          {/* Previous Year Column — editable for Beginning Inventory when eligible */}
                          <td className={`${money} text-slate-500 dark:text-slate-400`}>
                            {canManualEditInventory && isBegInvGroup ? (
                              <>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={priorInputVal}
                                  placeholder={Math.abs(invMemo?.prior || 0) >= 0.005 ? Math.abs(invMemo!.prior).toFixed(2) : '0.00'}
                                  onChange={e => setInvDrafts(prev => ({ ...prev, [priorDraftKey]: e.target.value }))}
                                  onBlur={e => commitManualInventory(year - 1, row.id, e.target.value)}
                                  onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                                  title="Enter previous year beginning inventory (added to prior year Cost of Sales). Clear to revert to Balance Sheet memo."
                                  aria-label={`${row.label} (${year - 1})`}
                                  className="no-print w-28 px-2 py-0.5 text-right font-mono text-xs font-semibold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                />
                                <span className="hidden print:inline">{formatAccountAmount(priorVal)}</span>
                              </>
                            ) : (
                              formatAccountAmount(priorVal)
                            )}
                          </td>
                          {showVariance && (
                            <>
                              <td className={`${money} text-xs ${diff > 0.004 ? 'text-emerald-600 dark:text-emerald-400' : diff < -0.004 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'}`}>
                                {formatAccountAmount(diff)}
                              </td>
                              <td className={`${pctCls} ${diff > 0.004 ? 'text-emerald-600 dark:text-emerald-400' : diff < -0.004 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'}`}>
                                {fmtVarPct(curVal, priorVal)}
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    }

                    // Summarized single-line group (e.g. Provision for Income Tax or user-collapsed group)
                    if (!row.showDetail) {
                      const singleAcct = row.accounts.length === 1 ? row.accounts[0] : null;
                      return (
                        <tr
                          key={row.id}
                          onClick={singleAcct ? () => openDrilldown(singleAcct.account_id, singleAcct.account_name) : undefined}
                          title={singleAcct ? 'Click to inspect General Ledger transactions' : undefined}
                          className={`${singleAcct ? 'cursor-pointer hover:bg-blue-50/60 dark:hover:bg-blue-950/20' : ''} transition-colors group`}
                        >
                          <td className="pl-4 py-1.5 font-medium text-slate-800 dark:text-slate-200 group-hover:text-blue-700 dark:group-hover:text-blue-300">
                            {row.label}
                          </td>
                          {renderMetricCells(row.cur, row.prior)}
                        </tr>
                      );
                    }

                    // Detailed group with 0 P&L accounts (e.g. always-visible Beginning/Ending Inventory or when hideZeroLines is false)
                    if (visibleAccounts.length === 0) {
                      const invMemo = inventoryMemoByGroup.get(row.id);
                      const hasMemoVal = Boolean(invMemo && (Math.abs(invMemo.cur) >= 0.005 || Math.abs(invMemo.prior) >= 0.005));
                      return (
                        <tr
                          key={row.id}
                          onClick={invMemo?.accountId ? () => openDrilldown(invMemo.accountId!, invMemo.accountName || row.label) : undefined}
                          title={invMemo ? 'Balance Sheet inventory balance (memo — Perpetual COGS already reflects inventory movement so Net Income stays tied to the General Ledger)' : undefined}
                          className={invMemo?.accountId ? 'cursor-pointer hover:bg-blue-50/60 dark:hover:bg-blue-950/20 transition-colors group' : undefined}
                        >
                          <td className={`pl-4 py-1.5 ${invMemo ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-400 dark:text-slate-500'}`}>
                            <span>{row.label}</span>
                            {hasMemoVal && (
                              <span className="ml-2 inline-block rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                BS Memo
                              </span>
                            )}
                          </td>
                          {renderMetricCells(invMemo ? invMemo.cur : 0, invMemo ? invMemo.prior : 0)}
                        </tr>
                      );
                    }

                    const singleMatchesGroup =
                      visibleAccounts.length === 1 &&
                      visibleAccounts[0].account_name.trim().toLowerCase() === row.label.trim().toLowerCase();

                    return (
                      <React.Fragment key={row.id}>
                        {!singleMatchesGroup && (
                          <tr>
                            <td colSpan={totalColSpan} className={`pl-3 pt-2 pb-1 text-xs font-bold uppercase tracking-wide ${row.synthetic ? 'text-amber-700 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300'}`}>
                              {row.label}
                            </td>
                          </tr>
                        )}
                        {visibleAccounts.map(a => (
                          <tr
                            key={a.account_id}
                            onClick={() => openDrilldown(a.account_id, a.account_name)}
                            title="Click to inspect General Ledger transactions"
                            className="cursor-pointer hover:bg-blue-50/60 dark:hover:bg-blue-950/20 transition-colors group"
                          >
                            <td className="pl-6 py-1.5 text-slate-800 dark:text-slate-200 group-hover:text-blue-700 dark:group-hover:text-blue-300 group-hover:underline underline-offset-2">
                              {formatLabel(a.account_id, a.account_name)}
                            </td>
                            {renderMetricCells(a.cur, a.prior)}
                          </tr>
                        ))}
                        {visibleAccounts.length > 1 && (
                          <tr className="font-semibold border-t border-slate-200 dark:border-slate-800">
                            <td className="pl-6 py-1.5 text-xs uppercase text-slate-600 dark:text-slate-400">
                              Subtotal — {row.label}
                            </td>
                            {renderMetricCells(row.cur, row.prior, true)}
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  }

                  // Subtotal row
                  const isFinal = row.emphasis === 'final';
                  const isStrong = row.emphasis === 'strong' || isFinal;
                  const isRunning = row.mode === 'running';
                  const rowCls = isFinal
                    ? 'border-t-2 border-b-4 border-double border-slate-800 dark:border-slate-200 font-bold text-base'
                    : isStrong
                      ? `font-bold border-t ${isRunning ? 'border-b ' : ''}border-slate-300 dark:border-slate-700`
                      : 'font-semibold border-t border-slate-200 dark:border-slate-800';

                  return (
                    <tr key={row.id} className={rowCls}>
                      <td className={`${isFinal ? 'py-3' : 'py-2'} ${isRunning ? '' : 'pl-3'} uppercase text-slate-900 dark:text-slate-100`}>
                        {isFinal && (currentClient?.taxpayerSubClassification === 'non_profit_mixed' || currentClient?.taxpayerSubClassification === 'cooperative')
                          ? 'Excess of Revenues over Expenses (Surplus / Deficit)'
                          : row.label}
                      </td>
                      {renderMetricCells(row.cur, row.prior, isStrong)}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {(currentClient?.taxpayerSubClassification === 'non_profit_mixed' ||
            currentClient?.taxpayerSubClassification === 'ecozone' ||
            currentClient?.incomeTaxRegime === 'corp_special_5') && (() => {
            const mx = computeMixedCorporateTax1702MX({
              sales: currentClient?.sales || [],
              purchases: currentClient?.purchases || [],
              startDate: range.start,
              endDate: range.end,
              subClassification: currentClient?.taxpayerSubClassification,
              incomeTaxRegime: currentClient?.incomeTaxRegime,
              deductionMethod: currentClient?.deductionMethod,
              totalAssetsExcludingLand: currentClient?.totalAssetsExcludingLand,
              yearsOfOperation: currentClient?.yearsOfOperation,
            });
            const fmtPeso = (n: number) => `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            return (
              <div className="mt-6 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h4 className="text-sm font-bold text-indigo-950 dark:text-indigo-200">
                      BIR Form 1702-MX Regime Breakdown ({range.start} to {range.end})
                    </h4>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      Splits transactions by 1702-MX Tax Regime tag (or VAT Type fallback) into Exempt, Special 5% GIE, and Regular Taxable columns.
                    </p>
                  </div>
                  <div className="text-right font-mono text-xs">
                    <div className="font-bold text-indigo-900 dark:text-indigo-200">Est. Total Tax Due: {fmtPeso(mx.totalIncomeTaxDue)}</div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      BIR Share: <strong>{fmtPeso(mx.birPayableShare)}</strong> · LGU (2% GIE): <strong>{fmtPeso(mx.lguPayableShare)}</strong>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3">
                    <div className="font-bold text-emerald-700 dark:text-emerald-400 mb-1">Exempt / Non-Profit / ITH (0%)</div>
                    <div className="flex justify-between"><span>Gross Receipts:</span><span className="font-mono">{fmtPeso(mx.exemptGross)}</span></div>
                    <div className="flex justify-between"><span>Costs / Expenses:</span><span className="font-mono">{fmtPeso(mx.exemptExpenses)}</span></div>
                    <div className="flex justify-between font-bold border-t border-slate-100 dark:border-slate-800 mt-1 pt-1"><span>Net Exempt:</span><span className="font-mono">{fmtPeso(mx.exemptNet)}</span></div>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3">
                    <div className="font-bold text-indigo-700 dark:text-indigo-400 mb-1">Special 5% GIE (PEZA / SBMA)</div>
                    <div className="flex justify-between"><span>Gross Income Earned:</span><span className="font-mono">{fmtPeso(mx.specialGie)}</span></div>
                    <div className="flex justify-between"><span>3% National (BIR):</span><span className="font-mono">{fmtPeso(mx.specialNationalShare)}</span></div>
                    <div className="flex justify-between"><span>2% Local (LGU):</span><span className="font-mono">{fmtPeso(mx.specialLguShare)}</span></div>
                    <div className="flex justify-between font-bold border-t border-slate-100 dark:border-slate-800 mt-1 pt-1"><span>Total 5% GIE Tax:</span><span className="font-mono">{fmtPeso(mx.specialTaxDue)}</span></div>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3">
                    <div className="font-bold text-amber-700 dark:text-amber-400 mb-1">Regular Taxable ({Math.round(mx.regularTaxRate * 100)}% CIT)</div>
                    <div className="flex justify-between"><span>Taxable Gross:</span><span className="font-mono">{fmtPeso(mx.regularGross)}</span></div>
                    <div className="flex justify-between"><span>Allowable Deductions:</span><span className="font-mono">{fmtPeso(mx.regularDeductions)}</span></div>
                    <div className="flex justify-between"><span>Net Taxable Income:</span><span className="font-mono">{fmtPeso(mx.regularNet)}</span></div>
                    <div className="flex justify-between font-bold border-t border-slate-100 dark:border-slate-800 mt-1 pt-1">
                      <span>{mx.mcitApplied ? 'MCIT Due (2%):' : 'Regular CIT Due:'}</span>
                      <span className="font-mono">{fmtPeso(mx.mcitApplied ? mx.mcitDue : mx.regularTaxDue)}</span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      </div>

      <AccountDrilldownModal client={currentClient} target={drilldown} onClose={() => setDrilldown(null)} />
    </div>
  );
}
