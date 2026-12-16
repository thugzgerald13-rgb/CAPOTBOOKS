import React, { useEffect, useMemo, useState } from 'react';
import { PageHeader } from './ui/PageHeader';
import { printReportPage } from '../lib/reportPrint';
import { printHtml } from '../lib/reliefInquiry';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { MONTHS, formatTIN } from '../lib/utils';
import { downloadBir2307Pdf, printBir2307Html, buildProfileAddress } from '../lib/birCertificatePdf';
import { lastDayOfMonthUtc } from '../lib/accountingBalances';
import { ALPHALIST_ATC_BY_MODULE, type AlphalistAtcEntry } from '../lib/alphalistAtc';
import {
  buildMonthlyAlphalistRows,
  buildMonthlyAlphalistPrintHtml,
  type MonthlyAlphalistPayeeRow,
  type MonthlyAlphalistWorkflowState,
  type MonthlyAlphalistTransfer,
  type MonthlyAlphalistFiledMonth,
} from '../lib/monthlyAlphalist';
import { usePermission } from '../lib/teamPermissions';
import { useEntitlements, hasPaidOnlyFeature, assertPaidExportAllowed } from '../lib/subscription';
import {
  useShowAllPages,
  isExpandedWithholdingApplicable,
  isFeatureVisibleForClient,
  isGovernmentCounterpartyApplicable,
  isPayrollAndCompensationApplicable,
  isStrictSwitchedClientMode,
  resolveActiveMatrixClient,
} from '../lib/workspaceVisibility';
import { CompensationAlphalistPanel } from './CompensationAlphalistPanel';
import { BirCertificatesPanel } from './BirCertificatesPanel';
import {
  FileSpreadsheet, Plus, Trash2, ShieldCheck, Save, Users, Receipt, Landmark, X, Printer,
  Lock, Unlock, ArrowRightLeft, RotateCcw, RefreshCw, Sparkles, FileDown, CheckCircle2,
} from 'lucide-react';

/**
 * BIR Alphalist Data Entry & Validation Module — reverse-engineered from
 * "Alphalist Data Entry and Validation ver. 7.4" (Visual FoxPro, efsbir.dbc).
 *
 * Original architecture (evidence-based, not guessed):
 *  - Two executables: Data Entry (menu BIR1604.MPR → forms mn1600/mn1604e/mn1604cf)
 *    and Validation (VALRLF.MPR).
 *  - Three monthly data-entry forms: 1600de (VT Schedule I), 1601ede (Expanded
 *    Withholding / 1604-E alphalist), 1601fde (Final Withholding / Compensation /
 *    1604-CF alphalist). All bind to the same master table DATA/alphadtl.dbf
 *    (FORM_TYPE distinguishes the module).
 *  - Bound fields (ControlSource extraction from *.SCT): period ("For the month of"),
 *    schedule_num, sequence_num (auto), tin (mandatory), branch_code, registered_name,
 *    last_name/first_name/middle_name, atc_code (validated via seek in reg_atcs),
 *    tax_rate (auto from ATC), income_payment, actual_amt_wthld (auto = income × rate).
 *  - Validation rules (exact messagebox strings from SCT): "TIN must be entered!",
 *    "TIN is invalid" — valid TINs start with 0, 1, 2, 3, 4 & 9 (4-series added
 *    2010-11-15); "Invalid ATC entered!" if not found in reg_atcs; mandatory-field
 *    check via valid_fields() ("There are a mandatory field").
 *  - Export: validation module builds comma-separated output — numerics formatted
 *    alltrim(str(value,20,2)) then joined with ',' (strings extracted from SCT).
 *
 * Annual returns 1604-E and 1604-CF are the aggregation of monthly 1601E / 1601F
 * entries; the "Annual Summary" tab below aggregates by ATC for the selected year.
 */

type AlphaModule = '1600' | '1601E' | '1601F';
type AlphaView = 'auto' | 'entry' | 'annual';

const MODULES: { id: AlphaModule; label: string; sub: string; icon: React.ReactNode; form: string }[] = [
  { id: '1600', label: '1600 — VT', sub: 'Monthly %/VT Withholding (Schedule I)', icon: <Landmark className="w-4 h-4" />, form: 'BIR Form 1600' },
  { id: '1601E', label: '1601E — Expanded', sub: 'Creditable / Expanded Withholding (→ 1604-E alphalist)', icon: <Receipt className="w-4 h-4" />, form: 'BIR Form 1601-E' },
  { id: '1601F', label: '1601F — Final', sub: 'Final Withholding / Compensation (→ 1604-CF alphalist)', icon: <Users className="w-4 h-4" />, form: 'BIR Form 1601-F' },
];

interface AlphaEntry {
  id: string;
  formType: AlphaModule;
  returnPeriod: string; // YYYY-MM-01
  scheduleNum: string;
  sequenceNum: number;
  tin: string;
  branchCode: string;
  registeredName: string;
  lastName: string;
  firstName: string;
  middleName: string;
  atcCode: string;
  taxRate: number;
  incomePayment: number;
  actualAmtWthld: number;
}

const VALID_TIN_PREFIX = ['0', '1', '2', '3', '4', '9']; // exact: "Valid values for TIN starts with 0, 1, 2, 3, 4 & 9"

/** Mirror of the original valid_fields() + TIN + ATC validation. Returns error messages. */
export function validateAlphaEntry(e: Partial<AlphaEntry>, atcList: AlphalistAtcEntry[]): string[] {
  const errs: string[] = [];
  const tinDigits = (e.tin || '').replace(/\D/g, '');
  if (!tinDigits) errs.push('TIN must be entered!');
  else if (tinDigits.length !== 9) errs.push('TIN is invalid — must be 9 digits.');
  else if (!VALID_TIN_PREFIX.includes(tinDigits[0])) errs.push('TIN is invalid — valid values for TIN start with 0, 1, 2, 3, 4 & 9.');
  if (!(e.registeredName || '').trim() && !((e.lastName || '').trim() && (e.firstName || '').trim())) {
    errs.push('Registered Name, or Last + First Name, is mandatory.');
  }
  if (!e.atcCode) errs.push('ATC Code is mandatory.');
  else if (!atcList.some(a => a.code === e.atcCode)) errs.push('Invalid ATC entered!');
  if (!(e.incomePayment && e.incomePayment > 0)) errs.push('Amount of Income Payment is mandatory.');
  return errs;
}

/** CSV export mirroring the validation module: numerics alltrim(str(n,20,2)) joined by ','. */
function fmt202(n: number): string {
  return n.toFixed(2).padStart(20, ' ').trim();
}

const workflowStorageKey = (clientId: string) => `capot.alphalistWorkflow.${clientId}`;
const entriesFallbackKey = (clientId: string, mod: AlphaModule, period: string) =>
  `capot.alphalistEntries.${clientId}.${mod}.${period}`;

interface StoredWorkflowFallback extends MonthlyAlphalistWorkflowState {
  cloudSynced?: boolean;
}

function loadLocalAlphalistWorkflow(clientId: string): StoredWorkflowFallback {
  try {
    const raw = localStorage.getItem(workflowStorageKey(clientId));
    if (!raw) return { transfers: {}, filedMonths: {}, cloudSynced: true };
    const parsed = JSON.parse(raw);
    return {
      transfers: parsed?.transfers && typeof parsed.transfers === 'object' ? parsed.transfers : {},
      filedMonths: parsed?.filedMonths && typeof parsed.filedMonths === 'object' ? parsed.filedMonths : {},
      cloudSynced: parsed?.cloudSynced !== false,
    };
  } catch {
    return { transfers: {}, filedMonths: {}, cloudSynced: true };
  }
}

function saveLocalAlphalistWorkflow(
  clientId: string,
  state: MonthlyAlphalistWorkflowState,
  cloudSynced: boolean,
): void {
  try {
    localStorage.setItem(
      workflowStorageKey(clientId),
      JSON.stringify({ transfers: state.transfers, filedMonths: state.filedMonths, cloudSynced }),
    );
  } catch {
    // ignore storage quota errors
  }
}

function loadLocalEntriesFallback(clientId: string, mod: AlphaModule, period: string): AlphaEntry[] {
  try {
    const raw = localStorage.getItem(entriesFallbackKey(clientId, mod, period));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalEntriesFallback(clientId: string, mod: AlphaModule, period: string, rows: AlphaEntry[]): void {
  try {
    localStorage.setItem(entriesFallbackKey(clientId, mod, period), JSON.stringify(rows));
  } catch {
    // ignore quota errors
  }
}

function parseTin9AndBranch(rawTin: string): { tin9: string; branchCode: string } {
  const digits = (rawTin || '').replace(/\D/g, '');
  const tin9 = digits.slice(0, 9);
  const branchCode = digits.length > 9 ? digits.slice(9, 13).padStart(4, '0') : '0000';
  return { tin9, branchCode };
}

export function Alphalist() {
  const { currentClient, businessProfile, currentClientId, ownerClientId, showToast } = useAccounting();
  const { isAdmin, isSubuser } = useAuth();
  const [showAllPages] = useShowAllPages();
  const canAdd = usePermission('edit_transactions');
  const canDelete = usePermission('delete_transactions');
  const canExport = usePermission('export_data');
  const canPrint = usePermission('print_reports');
  const entitlements = useEntitlements();
  const canPaidExport = hasPaidOnlyFeature(entitlements, isAdmin);
  const requirePaidForExport = (label = 'Alphalist & BIR 2307 exports') => {
    if (canPaidExport) return true;
    return assertPaidExportAllowed(label);
  };

  const isSwitchedClient = isStrictSwitchedClientMode(currentClientId, ownerClientId);
  const profileTarget = resolveActiveMatrixClient(currentClient, businessProfile, currentClientId, ownerClientId);
  const showGov1600 = isFeatureVisibleForClient(isGovernmentCounterpartyApplicable(profileTarget), { isAdmin, showAllPages, isSwitchedClient, isSubuser });
  const showComp1604C = isFeatureVisibleForClient(isPayrollAndCompensationApplicable(profileTarget), { isAdmin, showAllPages, isSwitchedClient, isSubuser });
  const showEwtModules = isFeatureVisibleForClient(isExpandedWithholdingApplicable(profileTarget), { isAdmin, showAllPages, isSwitchedClient, isSubuser });
  const visibleModules = useMemo(
    () => MODULES.filter((m) => {
      if (m.id === '1600') return showGov1600;
      if (m.id === '1601E' || m.id === '1604E') return showEwtModules;
      return true;
    }),
    [showGov1600, showEwtModules],
  );

  const [module, setModule] = useState<AlphaModule>(() => visibleModules[0]?.id || '1601E');
  const [compMode, setCompMode] = useState<boolean>(false);

  useEffect(() => {
    if (!showGov1600 && module === '1600') {
      setModule(visibleModules[0]?.id || '1601E');
    }
    if (!showEwtModules && (module === '1601E' || module === '1604E')) {
      if (visibleModules.length > 0) {
        setModule(visibleModules[0].id);
      } else if (showComp1604C && !compMode) {
        setCompMode(true);
      }
    }
    if (!showComp1604C && compMode) {
      setCompMode(false);
    }
  }, [showGov1600, showEwtModules, showComp1604C, visibleModules, module, compMode]);
  const [view, setView] = useState<AlphaView>('auto');
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());

  const make2307Data = (payee: { tin: string; name: string; address?: string; atc: string; income: number; taxWithheld: number; desc?: string }) => {
    const endDay = lastDayOfMonthUtc(year, month);
    const periodFrom = `${String(month).padStart(2, '0')}/01/${year}`;
    const periodTo = `${String(month).padStart(2, '0')}/${String(endDay).padStart(2, '0')}/${year}`;
    const monthSlot = ((month - 1) % 3);
    const payor = (currentClient || {}) as any;
    return {
      periodFrom,
      periodTo,
      payeeTin: payee.tin,
      payeeName: payee.name,
      payeeAddress: payee.address || '',
      payorTin: payor.tin || '',
      payorBranchCode: payor.branchCode || '00000',
      payorName: payor.registeredName || payor.tradeName || payor.name || 'Taxpayer',
      payorAddress: buildProfileAddress(payor),
      payorVatStatus: (String(payor.vatRegistrationType || '').toLowerCase().includes('non') ? 'non-vat' : 'vat') as 'vat' | 'non-vat',
      rows: [{
        incomePayment: payee.desc || `Income Payment (${payee.atc})`,
        atc: payee.atc,
        month1: monthSlot === 0 ? payee.income : 0,
        month2: monthSlot === 1 ? payee.income : 0,
        month3: monthSlot === 2 ? payee.income : 0,
        total: payee.income,
        taxWithheld: payee.taxWithheld,
      }],
    };
  };
  const years = useMemo(() => Array.from({ length: 7 }, (_, i) => now.getFullYear() - 3 + i), []);

  const atcList = ALPHALIST_ATC_BY_MODULE[module] || [];

  // Monthly Alphalist workflow state (transfers & filed snapshots)
  const [workflowState, setWorkflowState] = useState<MonthlyAlphalistWorkflowState>({
    transfers: {},
    filedMonths: {},
  });
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [syncingAuto, setSyncingAuto] = useState(false);
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});

  // Form state
  const [scheduleNum, setScheduleNum] = useState('D1');
  const [tin, setTin] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [registeredName, setRegisteredName] = useState('');
  const [lastName, setLastName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [middleName, setMiddleName] = useState('');
  const [atcCode, setAtcCode] = useState('');
  const [incomePayment, setIncomePayment] = useState('');
  const [formErrors, setFormErrors] = useState<string[]>([]);

  const [entries, setEntries] = useState<AlphaEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [validationResults, setValidationResults] = useState<{ id: string; seq: number; name: string; errors: string[] }[] | null>(null);

  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const returnPeriod = `${monthKey}-01`;

  const selectedAtc = atcList.find(a => a.code === atcCode);
  const taxRate = selectedAtc?.rate ?? 0;
  const incomeNum = parseFloat(incomePayment.replace(/,/g, '')) || 0;
  const actualAmtWthld = Math.round(incomeNum * taxRate * 100) / 100;

  // Hydrate Monthly Alphalist workflow state from localStorage + public.relief_records
  useEffect(() => {
    if (!currentClientId) {
      setWorkflowState({ transfers: {}, filedMonths: {} });
      return;
    }
    let cancelled = false;
    const localState = loadLocalAlphalistWorkflow(currentClientId);
    setWorkflowState({
      transfers: localState.transfers,
      filedMonths: localState.filedMonths,
    });

    (async () => {
      try {
        const { data, error } = await supabase
          .from('relief_records')
          .select('record_type,record_id,data')
          .eq('client_id', currentClientId)
          .in('record_type', ['alphalist_transfer', 'alphalist_filed']);

        if (cancelled || error) return;

        const records = data || [];
        const cloudTransfers: Record<string, MonthlyAlphalistTransfer> = {};
        const cloudFiledMonths: Record<string, MonthlyAlphalistFiledMonth> = {};

        for (const r of records) {
          if (r.record_type === 'alphalist_transfer' && r.record_id && r.data?.fromMonth && r.data?.toMonth) {
            cloudTransfers[String(r.record_id)] = {
              fromMonth: String(r.data.fromMonth),
              toMonth: String(r.data.toMonth),
            };
          } else if (r.record_type === 'alphalist_filed' && r.record_id) {
            cloudFiledMonths[String(r.record_id)] = {
              filedAt: String(r.data?.filedAt || ''),
              purchaseIds: Array.isArray(r.data?.purchaseIds)
                ? r.data.purchaseIds.map((id: unknown) => String(id))
                : [],
            };
          }
        }

        // Preserve unsynced local fallback writes if relief_records hasn't been migrated with alphalist_* check constraint yet
        if (records.length > 0 || localState.cloudSynced !== false) {
          const nextState: MonthlyAlphalistWorkflowState = {
            transfers: cloudTransfers,
            filedMonths: cloudFiledMonths,
          };
          setWorkflowState(nextState);
          saveLocalAlphalistWorkflow(currentClientId, nextState, true);
        }
      } catch {
        // silent fallback to localStorage
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentClientId]);

  // Load entries for module + period.
  useEffect(() => {
    if (!currentClientId) { setEntries([]); return; }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const { data, error } = await supabase
          .from('alphalist_entries')
          .select('*')
          .eq('client_id', currentClientId)
          .eq('form_type', module)
          .eq('return_period', returnPeriod)
          .order('schedule_num')
          .order('sequence_num');
        if (cancelled) return;
        setLoading(false);
        if (error) {
          console.warn('[Alphalist] load failed:', error.message);
          const fallback = loadLocalEntriesFallback(currentClientId, module, returnPeriod);
          setEntries(fallback);
          return;
        }
        const mapped: AlphaEntry[] = (data || []).map((r: any) => ({
          id: r.id, formType: r.form_type, returnPeriod: r.return_period, scheduleNum: r.schedule_num,
          sequenceNum: r.sequence_num, tin: r.tin, branchCode: r.branch_code, registeredName: r.registered_name,
          lastName: r.last_name, firstName: r.first_name, middleName: r.middle_name, atcCode: r.atc_code,
          taxRate: Number(r.tax_rate || 0), incomePayment: Number(r.income_payment || 0), actualAmtWthld: Number(r.actual_amt_wthld || 0),
        }));
        setEntries(mapped);
        saveLocalEntriesFallback(currentClientId, module, returnPeriod, mapped);
      } catch {
        if (cancelled) return;
        setLoading(false);
        setEntries(loadLocalEntriesFallback(currentClientId, module, returnPeriod));
      }
    })();
    return () => { cancelled = true; };
  }, [currentClientId, module, returnPeriod]);

  const autoRows = useMemo(
    () => buildMonthlyAlphalistRows(currentClient, month, year, workflowState),
    [currentClient, month, year, workflowState]
  );

  const autoTotals = useMemo(
    () => ({
      payees: autoRows.length,
      purchases: autoRows.reduce((sum, r) => sum + r.purchaseSources.length, 0),
      income: autoRows.reduce((sum, r) => sum + r.incomePayment, 0),
      withheld: autoRows.reduce((sum, r) => sum + r.taxWithheld, 0),
    }),
    [autoRows]
  );

  const filedSnapshot = workflowState.filedMonths[monthKey] || null;
  const isMonthLocked = Boolean(filedSnapshot);

  // Available forward months in the same calendar year that are not locked
  const forwardMonthChoices = useMemo(() => {
    const list: { key: string; label: string; locked: boolean }[] = [];
    for (let m = month + 1; m <= 12; m++) {
      const k = `${year}-${String(m).padStart(2, '0')}`;
      list.push({
        key: k,
        label: `${MONTHS[m - 1]} ${year}`,
        locked: Boolean(workflowState.filedMonths[k]),
      });
    }
    return list;
  }, [month, year, workflowState.filedMonths]);

  // Purchases natively from this month that were explicitly transferred out to a later month
  const outboundTransfers = useMemo(() => {
    const purchasesById = new Map(
      (currentClient?.purchases || []).map(p => [String(p.id), p])
    );
    return Object.entries(workflowState.transfers)
      .filter(([, tr]) => tr.fromMonth === monthKey)
      .map(([purchaseId, tr]) => {
        const p = purchasesById.get(purchaseId);
        const destLocked = Boolean(workflowState.filedMonths[tr.toMonth]?.purchaseIds.includes(purchaseId));
        return {
          purchaseId,
          toMonth: tr.toMonth,
          supplierName: p?.supplierName || `Purchase #${purchaseId}`,
          atcCode: p?.atcCode || '—',
          whtAmount: Number(p?.whtAmount || 0),
          locked: isMonthLocked || destLocked,
        };
      });
  }, [currentClient?.purchases, workflowState.transfers, workflowState.filedMonths, monthKey, isMonthLocked]);

  const nextSequence = useMemo(() => {
    const forSched = entries.filter(e => e.scheduleNum === scheduleNum);
    return forSched.length ? Math.max(...forSched.map(e => e.sequenceNum)) + 1 : 1;
  }, [entries, scheduleNum]);

  const totals = useMemo(() => ({
    income: entries.reduce((s, e) => s + e.incomePayment, 0),
    withheld: entries.reduce((s, e) => s + e.actualAmtWthld, 0),
  }), [entries]);

  // Annual summary (1604-E / 1604-CF aggregation by ATC) for the selected year.
  const [annualRows, setAnnualRows] = useState<{ atcCode: string; rate: number; income: number; withheld: number; count: number }[]>([]);
  useEffect(() => {
    if (!currentClientId || view !== 'annual') { setAnnualRows([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await supabase
          .from('alphalist_entries')
          .select('atc_code,tax_rate,income_payment,actual_amt_wthld')
          .eq('client_id', currentClientId)
          .eq('form_type', module)
          .gte('return_period', `${year}-01-01`)
          .lte('return_period', `${year}-12-31`);
        if (cancelled) return;
        let sourceData: any[] = data || [];
        if (error) {
          sourceData = [];
          for (let m = 1; m <= 12; m++) {
            const p = `${year}-${String(m).padStart(2, '0')}-01`;
            const localRows = loadLocalEntriesFallback(currentClientId, module, p);
            localRows.forEach(lr => {
              sourceData.push({
                atc_code: lr.atcCode,
                tax_rate: lr.taxRate,
                income_payment: lr.incomePayment,
                actual_amt_wthld: lr.actualAmtWthld,
              });
            });
          }
        }
        const agg = new Map<string, { rate: number; income: number; withheld: number; count: number }>();
        sourceData.forEach((r: any) => {
          const k = r.atc_code;
          const cur = agg.get(k) || { rate: Number(r.tax_rate || 0), income: 0, withheld: 0, count: 0 };
          cur.income += Number(r.income_payment || 0); cur.withheld += Number(r.actual_amt_wthld || 0); cur.count += 1;
          agg.set(k, cur);
        });
        setAnnualRows(Array.from(agg.entries()).map(([atcCode, v]) => ({ atcCode, ...v })).sort((a, b) => a.atcCode.localeCompare(b.atcCode)));
      } catch {
        if (!cancelled) setAnnualRows([]);
      }
    })();
    return () => { cancelled = true; };
  }, [currentClientId, module, year, view]);

  const handleCarryForwardRow = async (row: MonthlyAlphalistPayeeRow, targetMonth: string) => {
    if (!canAdd) {
      showToast('You do not have permission to transfer alphalist purchases.');
      return;
    }
    if (!currentClientId || !targetMonth) return;
    if (workflowState.filedMonths[targetMonth]) {
      showToast(`Cannot transfer into ${targetMonth} because that month is already filed & locked.`);
      return;
    }
    const rowLockedInSnapshot = row.purchaseSources.some(src =>
      Object.values(workflowState.filedMonths).some(f => f.purchaseIds.includes(src.id))
    );
    if (rowLockedInSnapshot) {
      showToast('This payee row belongs to a filed & locked month snapshot. Amend the month first.');
      return;
    }

    const nextTransfers: Record<string, MonthlyAlphalistTransfer> = { ...workflowState.transfers };
    const dbRows: Array<{
      client_id: string;
      record_type: string;
      record_id: string;
      data: MonthlyAlphalistTransfer;
    }> = [];

    for (const src of row.purchaseSources) {
      if (targetMonth <= src.sourceMonth || targetMonth.slice(0, 4) !== src.sourceMonth.slice(0, 4)) {
        continue;
      }
      const tr: MonthlyAlphalistTransfer = { fromMonth: src.sourceMonth, toMonth: targetMonth };
      nextTransfers[src.id] = tr;
      dbRows.push({
        client_id: currentClientId,
        record_type: 'alphalist_transfer',
        record_id: src.id,
        data: tr,
      });
    }

    if (!dbRows.length) {
      showToast('Transfers must move forward to a later month in the same calendar year.');
      return;
    }

    setWorkflowBusy(true);
    let cloudOk = false;
    try {
      const { error } = await supabase
        .from('relief_records')
        .upsert(dbRows, { onConflict: 'client_id,record_type,record_id' });
      cloudOk = !error;
    } catch {
      cloudOk = false;
    }
    setWorkflowBusy(false);

    const nextState: MonthlyAlphalistWorkflowState = {
      ...workflowState,
      transfers: nextTransfers,
    };
    setWorkflowState(nextState);
    saveLocalAlphalistWorkflow(currentClientId, nextState, cloudOk);
    showToast(`Carried forward "${row.name}" (${dbRows.length} purchase${dbRows.length === 1 ? '' : 's'}) to ${targetMonth}.`);
  };

  const handleResetTransfers = async (purchaseIds: string[], label: string) => {
    if (!canAdd) {
      showToast('You do not have permission to reset alphalist transfers.');
      return;
    }
    if (!currentClientId || !purchaseIds.length) return;

    const locked = purchaseIds.some(pid =>
      Object.values(workflowState.filedMonths).some(f => f.purchaseIds.includes(pid))
    );
    if (locked) {
      showToast('Cannot reset a transfer locked inside a filed month snapshot. Amend that month first.');
      return;
    }

    setWorkflowBusy(true);
    let cloudOk = false;
    try {
      const { error } = await supabase
        .from('relief_records')
        .delete()
        .eq('client_id', currentClientId)
        .eq('record_type', 'alphalist_transfer')
        .in('record_id', purchaseIds);
      cloudOk = !error;
    } catch {
      cloudOk = false;
    }
    setWorkflowBusy(false);

    const nextTransfers = { ...workflowState.transfers };
    purchaseIds.forEach(pid => {
      delete nextTransfers[pid];
    });
    const nextState: MonthlyAlphalistWorkflowState = {
      ...workflowState,
      transfers: nextTransfers,
    };
    setWorkflowState(nextState);
    saveLocalAlphalistWorkflow(currentClientId, nextState, cloudOk);
    showToast(`Reset claim-month transfer for ${label}.`);
  };

  const handleMarkMonthFiled = async () => {
    if (!canAdd) {
      showToast('You do not have permission to lock monthly alphalist filings.');
      return;
    }
    if (!currentClientId || isMonthLocked) return;

    const purchaseIds = Array.from(
      new Set(autoRows.flatMap(r => r.purchaseSources.map(s => s.id)))
    );
    const snapshot: MonthlyAlphalistFiledMonth = {
      filedAt: new Date().toISOString(),
      purchaseIds,
    };

    setWorkflowBusy(true);
    let cloudOk = false;
    try {
      const { error } = await supabase.from('relief_records').insert({
        client_id: currentClientId,
        record_type: 'alphalist_filed',
        record_id: monthKey,
        data: snapshot,
      });
      cloudOk = !error;
    } catch {
      cloudOk = false;
    }
    setWorkflowBusy(false);

    const nextState: MonthlyAlphalistWorkflowState = {
      ...workflowState,
      filedMonths: {
        ...workflowState.filedMonths,
        [monthKey]: snapshot,
      },
    };
    setWorkflowState(nextState);
    saveLocalAlphalistWorkflow(currentClientId, nextState, cloudOk);
    showToast(
      `Monthly Alphalist for ${MONTHS[month - 1]} ${year} marked Filed & Locked (${purchaseIds.length} purchase${purchaseIds.length === 1 ? '' : 's'}). Late purchases will roll forward automatically.`
    );
  };

  const handleAmendFiledMonth = async () => {
    if (!canAdd) {
      showToast('You do not have permission to amend filed months.');
      return;
    }
    if (!currentClientId || !isMonthLocked) return;

    setWorkflowBusy(true);
    let cloudOk = false;
    try {
      const { error: rpcError } = await supabase.rpc('amend_alphalist_month', {
        p_client_id: currentClientId,
        p_month_key: monthKey,
      });
      if (!rpcError) {
        cloudOk = true;
      } else {
        const { error: delError } = await supabase
          .from('relief_records')
          .delete()
          .eq('client_id', currentClientId)
          .eq('record_type', 'alphalist_filed')
          .eq('record_id', monthKey);
        cloudOk = !delError;
      }
    } catch {
      cloudOk = false;
    }
    setWorkflowBusy(false);

    const nextFiled = { ...workflowState.filedMonths };
    delete nextFiled[monthKey];
    const nextState: MonthlyAlphalistWorkflowState = {
      ...workflowState,
      filedMonths: nextFiled,
    };
    setWorkflowState(nextState);
    saveLocalAlphalistWorkflow(currentClientId, nextState, cloudOk);
    showToast(`Unlocked ${MONTHS[month - 1]} ${year} for amendment.`);
  };

  const handleSyncAutoTo1601ETable = async () => {
    if (!canAdd) {
      showToast('You do not have permission to sync alphalist entries.');
      return;
    }
    if (!currentClientId || !autoRows.length) {
      showToast('No auto-synced withholding purchases found for this month.');
      return;
    }

    setSyncingAuto(true);
    try {
      // Load current 1601E entries for returnPeriod so we merge cleanly without duplicating
      let existingRows: AlphaEntry[] =
        module === '1601E'
          ? [...entries]
          : loadLocalEntriesFallback(currentClientId, '1601E', returnPeriod);

      try {
        const { data, error } = await supabase
          .from('alphalist_entries')
          .select('*')
          .eq('client_id', currentClientId)
          .eq('form_type', '1601E')
          .eq('return_period', returnPeriod)
          .order('sequence_num');
        if (!error && data) {
          existingRows = data.map((r: any) => ({
            id: r.id,
            formType: r.form_type,
            returnPeriod: r.return_period,
            scheduleNum: r.schedule_num,
            sequenceNum: r.sequence_num,
            tin: r.tin,
            branchCode: r.branch_code,
            registeredName: r.registered_name,
            lastName: r.last_name,
            firstName: r.first_name,
            middleName: r.middle_name,
            atcCode: r.atc_code,
            taxRate: Number(r.tax_rate || 0),
            incomePayment: Number(r.income_payment || 0),
            actualAmtWthld: Number(r.actual_amt_wthld || 0),
          }));
        }
      } catch {
        // use local fallback rows
      }

      let maxSeq = existingRows.reduce((m, e) => Math.max(m, e.sequenceNum || 0), 0);
      const mergedMap = new Map<string, AlphaEntry>();
      existingRows.forEach(e => {
        mergedMap.set(e.id, e);
      });

      const dbUpsertRows: any[] = [];
      for (const r of autoRows) {
        const { tin9, branchCode: br } = parseTin9AndBranch(r.tin);
        const matchExisting = Array.from(mergedMap.values()).find(e => {
          const sameAtc = (e.atcCode || '').toUpperCase() === (r.atcCode || '').toUpperCase();
          if (!sameAtc) return false;
          if (tin9) return (e.tin || '').replace(/\D/g, '') === tin9;
          return (e.registeredName || '').trim().toLowerCase() === r.name.trim().toLowerCase();
        });

        const seq = matchExisting ? matchExisting.sequenceNum : ++maxSeq;
        const sched = matchExisting?.scheduleNum || 'D1';
        const rowId = matchExisting?.id || `${currentClientId}_1601E_${returnPeriod}_${sched}_${seq}`;

        const entryObj: AlphaEntry = {
          id: rowId,
          formType: '1601E',
          returnPeriod,
          scheduleNum: sched,
          sequenceNum: seq,
          tin: tin9,
          branchCode: br,
          registeredName: r.name.trim(),
          lastName: matchExisting?.lastName || '',
          firstName: matchExisting?.firstName || '',
          middleName: matchExisting?.middleName || '',
          atcCode: r.atcCode,
          taxRate: r.taxRate,
          incomePayment: r.incomePayment,
          actualAmtWthld: r.taxWithheld,
        };
        mergedMap.set(rowId, entryObj);
        dbUpsertRows.push({
          id: rowId,
          client_id: currentClientId,
          form_type: '1601E',
          return_period: returnPeriod,
          schedule_num: sched,
          sequence_num: seq,
          tin: tin9,
          branch_code: br,
          registered_name: entryObj.registeredName,
          last_name: entryObj.lastName,
          first_name: entryObj.firstName,
          middle_name: entryObj.middleName,
          atc_code: entryObj.atcCode,
          tax_rate: entryObj.taxRate,
          income_payment: entryObj.incomePayment,
          actual_amt_wthld: entryObj.actualAmtWthld,
        });
      }

      const sortedMerged = Array.from(mergedMap.values()).sort(
        (a, b) => a.scheduleNum.localeCompare(b.scheduleNum) || a.sequenceNum - b.sequenceNum
      );
      saveLocalEntriesFallback(currentClientId, '1601E', returnPeriod, sortedMerged);

      let cloudSyncWarning = false;
      try {
        const { error: syncErr } = await supabase.from('alphalist_entries').upsert(dbUpsertRows, { onConflict: 'id' });
        if (syncErr) cloudSyncWarning = true;
      } catch {
        cloudSyncWarning = true;
      }

      setModule('1601E');
      setEntries(sortedMerged);
      setValidationResults(null);
      setView('entry');
      showToast(
        cloudSyncWarning
          ? `Synced ${autoRows.length} payee row${autoRows.length === 1 ? '' : 's'} locally, but cloud sync failed — retry when online.`
          : `Synced ${autoRows.length} payee row${autoRows.length === 1 ? '' : 's'} into the 1601E .DAT table for ${MONTHS[month - 1]} ${year}.`
      );
    } finally {
      setSyncingAuto(false);
    }
  };

  const handlePrintMap = () => {
    if (!canPrint) { showToast('You do not have permission to print reports.'); return; }
    if (!requirePaidForExport('Alphalist printouts')) return;
    const html = buildMonthlyAlphalistPrintHtml(currentClient, month, year, autoRows);
    printHtml(html);
  };

  const resetForm = () => {
    setTin(''); setBranchCode(''); setRegisteredName(''); setLastName(''); setFirstName(''); setMiddleName('');
    setAtcCode(''); setIncomePayment(''); setFormErrors([]);
  };

  const handleSave = async () => {
    if (!canAdd) { showToast('You do not have permission to add alphalist entries.'); return; }
    if (!currentClientId) return;
    const draft: Partial<AlphaEntry> = { tin, registeredName, lastName, firstName, atcCode, incomePayment: incomeNum };
    const errs = validateAlphaEntry(draft, atcList);
    if (errs.length) { setFormErrors(errs); showToast('Validation failed — see errors below the form.'); return; }
    setFormErrors([]);
    setSaving(true);
    const id = `${currentClientId}_${module}_${returnPeriod}_${scheduleNum}_${nextSequence}`;
    const cleanTin = tin.replace(/\D/g, '');
    const cleanBranch = branchCode.slice(0, 4);
    const row = {
      id, client_id: currentClientId, form_type: module, return_period: returnPeriod, schedule_num: scheduleNum,
      sequence_num: nextSequence, tin: cleanTin, branch_code: cleanBranch,
      registered_name: registeredName.trim(), last_name: lastName.trim(), first_name: firstName.trim(),
      middle_name: middleName.trim(), atc_code: atcCode, tax_rate: taxRate,
      income_payment: incomeNum, actual_amt_wthld: actualAmtWthld,
    };
    const nextEntry: AlphaEntry = {
      id, formType: module, returnPeriod, scheduleNum, sequenceNum: nextSequence,
      tin: cleanTin, branchCode: cleanBranch, registeredName: registeredName.trim(),
      lastName: lastName.trim(), firstName: firstName.trim(), middleName: middleName.trim(),
      atcCode, taxRate, incomePayment: incomeNum, actualAmtWthld,
    };
    try {
      const { error } = await supabase.from('alphalist_entries').upsert(row);
      if (error && !error.message.includes('does not exist')) {
        setSaving(false);
        showToast(`Save failed: ${error.message}`);
        return;
      }
    } catch {
      // fallback to local storage
    }
    setSaving(false);
    setEntries(prev => {
      const updated = [...prev, nextEntry];
      saveLocalEntriesFallback(currentClientId, module, returnPeriod, updated);
      return updated;
    });
    showToast(`Alphalist entry #${nextSequence} saved (${atcCode} @ ${(taxRate * 100).toFixed(1)}%, withheld ₱${actualAmtWthld.toLocaleString()}).`);
    resetForm();
  };

  const handleDelete = async (id: string) => {
    if (!canDelete) { showToast('You do not have permission to delete alphalist entries.'); return; }
    try {
      const { error } = await supabase.from('alphalist_entries').delete().eq('id', id);
      if (error && !error.message.includes('does not exist')) {
        showToast(`Delete failed: ${error.message}`);
        return;
      }
    } catch {
      // fallback to local storage
    }
    setEntries(prev => {
      const updated = prev.filter(e => e.id !== id);
      if (currentClientId) saveLocalEntriesFallback(currentClientId, module, returnPeriod, updated);
      return updated;
    });
    showToast('Alphalist entry deleted.');
  };

  const handleValidateAll = () => {
    const results = entries.map(e => ({
      id: e.id, seq: e.sequenceNum, name: e.registeredName || `${e.lastName}, ${e.firstName}`,
      errors: validateAlphaEntry(e, atcList),
    }));
    setValidationResults(results);
    const bad = results.filter(r => r.errors.length);
    showToast(bad.length ? `${bad.length} of ${entries.length} entries failed validation.` : `All ${entries.length} entries passed validation.`);
  };

  const handleExportCsv = () => {
    if (!canExport) { showToast('You do not have permission to export.'); return; }
    if (!requirePaidForExport('Alphalist CSV exports')) return;
    if (!entries.length) { showToast('No entries to export for this period.'); return; }
    const header = ['FORM_TYPE','RETURN_PERIOD','SCHEDULE_NUM','SEQUENCE_NUM','TIN','BRANCH_CODE','REGISTERED_NAME','LAST_NAME','FIRST_NAME','MIDDLE_NAME','ATC_CODE','TAX_RATE','INCOME_PAYMENT','ACTUAL_AMT_WTHLD'];
    const lines = [header.join(',')];
    entries.forEach(e => {
      lines.push([
        e.formType, e.returnPeriod, e.scheduleNum, String(e.sequenceNum), e.tin, e.branchCode || '',
        `"${(e.registeredName || '').replace(/"/g, '""')}"`, `"${(e.lastName || '').replace(/"/g, '""')}"`,
        `"${(e.firstName || '').replace(/"/g, '""')}"`, `"${(e.middleName || '').replace(/"/g, '""')}"`,
        e.atcCode, fmt202(e.taxRate * 100), fmt202(e.incomePayment), fmt202(e.actualAmtWthld),
      ].join(','));
    });
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `ALPHALIST_${module}_${year}${String(month).padStart(2, '0')}.csv`; a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${entries.length} alphalist entries (CSV, numerics formatted STR(20,2) per BIR validation module).`);
  };

  const handleExportDat = () => {
    if (!canExport) { showToast('You do not have permission to export.'); return; }
    if (!requirePaidForExport('BIR Alphalist .DAT exports')) return;
    if (!entries.length) { showToast('No entries to export for this period.'); return; }
    const { tin9: agentTin, branchCode: agentBranch } = parseTin9AndBranch(currentClient?.tin || '000000000');
    const lastDayUtc = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const mmddyyyy = `${String(month).padStart(2, '0')}/${String(lastDayUtc).padStart(2, '0')}/${year}`;
    const agentName = (currentClient?.registeredName || currentClient?.tradeName || currentClient?.name || 'TAXPAYER').replace(/"/g, '').slice(0, 50);
    const rdo = (currentClient?.rdoCode || '000').replace(/\D/g, '').slice(0, 3).padStart(3, '0');
    const normSchedDigits = (raw?: string) => (String(raw || '1').trim().replace(/^[DC]/i, '') || '1');
    const cleanField = (val: string, maxLen: number) => String(val || '').replace(/[\r\n]+/g, ' ').trim().slice(0, maxLen).replace(/"/g, '""');

    const lines: string[] = [
      `H${module},${agentTin || '000000000'},${(agentBranch || '0000').replace(/\D/g, '').slice(0, 4).padStart(4, '0')},"${agentName}",${mmddyyyy},${rdo}`,
    ];
    entries.forEach(e => {
      const schedDigits = normSchedDigits(e.scheduleNum);
      const payeeBranch = (e.branchCode || '0000').replace(/\D/g, '').slice(0, 4).padStart(4, '0');
      lines.push([
        `D${schedDigits}`,
        e.formType,
        String(e.sequenceNum),
        (e.tin || '').replace(/\D/g, '').slice(0, 9),
        payeeBranch,
        `"${cleanField(e.registeredName || '', 50)}"`,
        `"${cleanField(e.lastName || '', 30)}"`,
        `"${cleanField(e.firstName || '', 30)}"`,
        `"${cleanField(e.middleName || '', 30)}"`,
        mmddyyyy,
        e.atcCode,
        fmt202(e.taxRate * 100),
        fmt202(e.incomePayment),
        fmt202(e.actualAmtWthld),
      ].join(','));
    });
    const ctrlSchedDigits = normSchedDigits(entries[0]?.scheduleNum);
    lines.push(
      `C${ctrlSchedDigits},${module},${agentTin || '000000000'},${(agentBranch || '0000').replace(/\D/g, '').slice(0, 4).padStart(4, '0')},${mmddyyyy},${fmt202(totals.income)},${fmt202(totals.withheld)}`
    );

    const fileName = `${agentTin || '000000000'}${(agentBranch || '0000').replace(/\D/g, '').slice(0, 4).padStart(4, '0')}${String(month).padStart(2, '0')}${year}${module}.DAT`;
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported BIR v7.4 ${fileName} (${entries.length} detail row${entries.length === 1 ? '' : 's'}).`);
  };

  const mod = MODULES.find(m => m.id === module)!;

  return (
    <div className="w-full flex flex-col">
      <PageHeader
        title="Alphalist Data Entry & Validation"
        icon={<Users className="w-5 h-5 text-indigo-500" />}
        actions={
          <button
            type="button"
            onClick={() => { if (!canPrint) { showToast('You do not have permission to print reports.'); return; } if (!requirePaidForExport('Alphalist printouts')) return; if (view === 'auto') handlePrintMap(); else printReportPage('Alphalist'); }}
            className="no-print inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-white px-3 py-2 text-xs font-bold text-white dark:text-slate-900 hover:opacity-90"
          >
            <Printer className="h-4 w-4" />
            Print
          </button>
        }
      />

      <div className="p-4 md:p-6 flex-1 flex flex-col gap-5">
        {/* Module tabs */}
        <div className="flex flex-wrap items-center gap-2 no-print">
          {visibleModules.map(m => (
            <button
              key={m.id}
              onClick={() => {
                setCompMode(false);
                setModule(m.id);
                setValidationResults(null);
                if (m.id !== '1601E' && view === 'auto') setView('entry');
              }}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all border ${
                !compMode && module === m.id
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-md'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
              }`}
            >
              {m.icon}
              <span>{m.label}</span>
            </button>
          ))}
          {showComp1604C && (
            <button
              type="button"
              onClick={() => {
                setCompMode(true);
                setValidationResults(null);
              }}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                compMode
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-md'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>1604-C — Compensation &amp; 2316</span>
            </button>
          )}
        </div>
        <BirCertificatesPanel />

        <p className="text-xs text-slate-500 -mt-3 no-print">
          {compMode
            ? 'Monthly Payroll Encoder → Auto Annual Summary, Per-Employee BIR Form 2316, 1604-C .DAT / Excel & BIR Submission Packet · BIR Form 1604-C / 2316'
            : `${mod.sub} · ${mod.form}`}
        </p>

        {compMode ? (
          <CompensationAlphalistPanel year={year} onYearChange={setYear} />
        ) : (
        <>
        {/* View mode tab pills */}
        <div className="no-print flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
          <button
            type="button"
            onClick={() => {
              setModule('1601E');
              setView('auto');
            }}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
              view === 'auto'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Auto-Synced Purchases (0619-E / 1601-EQ)
          </button>
          <button
            type="button"
            onClick={() => setView('entry')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
              view === 'entry'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Manual 7.4 Entry &amp; .DAT ({entries.length})
          </button>
          <button
            type="button"
            onClick={() => setView('annual')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
              view === 'annual'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <Landmark className="w-3.5 h-3.5" />
            Annual Summary
          </button>
        </div>

        {/* Shared Period Selector */}
        <div className="no-print flex flex-wrap items-center gap-3 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200 dark:border-slate-700">
          <span className="text-xs font-bold text-slate-500 uppercase">
            {view === 'annual' ? 'Taxable Year:' : 'For the month of:'}
          </span>
          {view !== 'annual' && (
            <select
              value={month}
              onChange={e => setMonth(parseInt(e.target.value))}
              className="text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100"
            >
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>{m}</option>
              ))}
            </select>
          )}
          <select
            value={year}
            onChange={e => setYear(parseInt(e.target.value))}
            className="text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100"
          >
            {years.map(y => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>

          <div className="flex-1" />

          {view === 'auto' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSyncAutoTo1601ETable}
                disabled={!canAdd || !autoRows.length || syncingAuto}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-40 shadow-sm"
              >
                {syncingAuto ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                Sync Auto Rows → 1601E .DAT Table
              </button>
              <button
                type="button"
                onClick={handlePrintMap}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Monthly Alphalist (MAP)
              </button>
              {isMonthLocked ? (
                <button
                  type="button"
                  onClick={handleAmendFiledMonth}
                  disabled={!canAdd || workflowBusy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-40"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  Amend Filed Month
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleMarkMonthFiled}
                  disabled={!canAdd || workflowBusy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Mark Month Filed &amp; Lock
                </button>
              )}
            </div>
          )}

          {view === 'entry' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleValidateAll}
                disabled={!entries.length}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-xl bg-amber-500 hover:bg-amber-600 text-white disabled:opacity-40"
              >
                <ShieldCheck className="w-4 h-4" /> Validate All ({entries.length})
              </button>
              <button
                onClick={handleExportDat}
                disabled={!entries.length}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-40"
              >
                <FileDown className="w-4 h-4" /> Export .DAT
              </button>
              <button
                onClick={handleExportCsv}
                disabled={!entries.length}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
              >
                <FileSpreadsheet className="w-4 h-4" /> Export CSV
              </button>
            </div>
          )}
        </div>

        {/* VIEW 1: Auto-Synced Purchases (0619-E / 1601-EQ) */}
        {view === 'auto' && (
          <div className="space-y-4">
            {/* 4 KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Payees (MAP)</div>
                <div className="mt-1 text-2xl font-black tabular-nums text-slate-900 dark:text-white">
                  {autoTotals.payees}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  Aggregated from {autoTotals.purchases} EWT purchase{autoTotals.purchases === 1 ? '' : 's'}
                </div>
              </div>

              <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Income Payments</div>
                <div className="mt-1 text-xl font-black tabular-nums text-emerald-600 dark:text-emerald-400">
                  ₱{autoTotals.income.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">Net tax base before VAT</div>
              </div>

              <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Creditable EWT Withheld</div>
                <div className="mt-1 text-xl font-black tabular-nums text-orange-600 dark:text-orange-400">
                  ₱{autoTotals.withheld.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">Ties to BIR 0619-E / 1601-EQ</div>
              </div>

              <div
                className={`p-4 rounded-2xl border ${
                  isMonthLocked
                    ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Month Status</div>
                <div
                  className={`mt-1 text-base font-black flex items-center gap-1.5 ${
                    isMonthLocked
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-slate-800 dark:text-slate-100'
                  }`}
                >
                  {isMonthLocked ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      Filed &amp; Locked
                    </>
                  ) : (
                    <>
                      <Unlock className="w-4 h-4 shrink-0 text-slate-400" />
                      Open
                    </>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
                  {isMonthLocked && filedSnapshot?.filedAt
                    ? `Filed ${new Date(filedSnapshot.filedAt).toLocaleString()}`
                    : 'Late purchases after lock roll to next open month'}
                </div>
              </div>
            </div>

            {/* Auto-Aggregated Payee Rows Table */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                    Monthly Alphalist of Payees (MAP) — {MONTHS[month - 1]} {year}
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Auto-aggregated from Expense History purchases with EWT. Claim-month transfers affect reporting period only—GL &amp; source bills are never altered.
                  </p>
                </div>
              </div>

              {autoRows.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <Receipt className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                    No creditable withholding purchases in {MONTHS[month - 1]} {year}.
                  </p>
                  <p className="text-[11px] text-slate-400 max-w-md mx-auto">
                    Record bills or expenses with Expanded Withholding Tax (EWT / ATC code) in Expense History and they will automatically aggregate here by payee &amp; ATC.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2.5 text-left w-8">#</th>
                        <th className="px-3 py-2.5 text-left">TIN</th>
                        <th className="px-3 py-2.5 text-left">Payee Name</th>
                        <th className="px-3 py-2.5 text-left">ATC</th>
                        <th className="px-3 py-2.5 text-left">Nature of Payment</th>
                        <th className="px-3 py-2.5 text-right">Income Payment</th>
                        <th className="px-3 py-2.5 text-right">Rate %</th>
                        <th className="px-3 py-2.5 text-right">Tax Withheld</th>
                        <th className="px-3 py-2.5 text-center">Source Purchases</th>
                        <th className="px-3 py-2.5 text-right no-print">Claim-Month Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {autoRows.map((row, idx) => {
                        const rowKey = `${row.tin}_${row.atcCode}_${row.name}_${idx}`;
                        const activeTransferIds = row.purchaseSources
                          .filter(s => Boolean(workflowState.transfers[s.id]))
                          .map(s => s.id);
                        const carriedFromMonths = Array.from(
                          new Set(
                            row.purchaseSources
                              .filter(s => s.sourceMonth !== monthKey)
                              .map(s => s.sourceMonth)
                          )
                        );
                        const rowLockedInSnapshot = row.purchaseSources.some(src =>
                          Object.values(workflowState.filedMonths).some(f => f.purchaseIds.includes(src.id))
                        );
                        const openForwardMonths = forwardMonthChoices.filter(m => !m.locked);
                        const selectedTarget =
                          transferTargets[rowKey] && openForwardMonths.some(m => m.key === transferTargets[rowKey])
                            ? transferTargets[rowKey]
                            : openForwardMonths[0]?.key || '';

                        return (
                          <tr key={rowKey} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-3 py-2.5 font-bold text-slate-400">{idx + 1}</td>
                            <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                              {row.tin ? formatTIN(row.tin) : <span className="text-amber-600 font-semibold">Missing TIN</span>}
                            </td>
                            <td className="px-3 py-2.5 font-semibold text-slate-800 dark:text-slate-100">
                              {row.name}
                            </td>
                            <td className="px-3 py-2.5 font-mono font-bold text-indigo-600 dark:text-indigo-400">
                              {row.atcCode || '—'}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">
                              {row.natureOfPayment}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-800 dark:text-slate-100">
                              ₱{row.incomePayment.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                              {(row.taxRate * 100).toFixed(row.taxRate * 100 % 1 ? 2 : 0)}%
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-orange-600 dark:text-orange-400">
                              ₱{row.taxWithheld.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-3 py-2.5 text-center">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                {row.purchaseSources.length} bill{row.purchaseSources.length === 1 ? '' : 's'}
                              </span>
                              {carriedFromMonths.length > 0 && (
                                <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-semibold mt-0.5">
                                  From {carriedFromMonths.join(', ')}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right no-print">
                              <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => { if (!canExport) { showToast('You do not have permission to export.'); return; } if (!requirePaidForExport('BIR Form 2307 PDF exports')) return; downloadBir2307Pdf(make2307Data({ tin: row.tin, name: row.name, atc: row.atcCode, income: row.incomePayment, taxWithheld: row.taxWithheld })); }}
                                  title="Download BIR Form 2307 PDF"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-[11px] font-bold"
                                >
                                  <FileDown className="w-3 h-3" />
                                  2307
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { if (!canPrint) { showToast('You do not have permission to print.'); return; } if (!requirePaidForExport('BIR Form 2307 printouts')) return; printBir2307Html(make2307Data({ tin: row.tin, name: row.name, atc: row.atcCode, income: row.incomePayment, taxWithheld: row.taxWithheld })); }}
                                  title="Print BIR Form 2307"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold"
                                >
                                  <Printer className="w-3 h-3" />
                                </button>
                                {openForwardMonths.length > 0 && (
                                  <>
                                    <select
                                      value={selectedTarget}
                                      disabled={!canAdd || workflowBusy || rowLockedInSnapshot}
                                      onChange={e =>
                                        setTransferTargets(prev => ({ ...prev, [rowKey]: e.target.value }))
                                      }
                                      className="px-2 py-1 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40"
                                    >
                                      {forwardMonthChoices.map(mc => (
                                        <option key={mc.key} value={mc.key} disabled={mc.locked}>
                                          → {mc.label}{mc.locked ? ' (Locked)' : ''}
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      disabled={!canAdd || workflowBusy || rowLockedInSnapshot || !selectedTarget}
                                      onClick={() => handleCarryForwardRow(row, selectedTarget)}
                                      title="Carry forward / transfer to later month in the same year"
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-[11px] font-bold disabled:opacity-40"
                                    >
                                      <ArrowRightLeft className="w-3 h-3" />
                                      Carry Forward
                                    </button>
                                  </>
                                )}
                                {activeTransferIds.length > 0 && (
                                  <button
                                    type="button"
                                    disabled={!canAdd || workflowBusy || rowLockedInSnapshot}
                                    onClick={() => handleResetTransfers(activeTransferIds, row.name)}
                                    title="Reset claim-month transfer back to original purchase month"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-rose-600 text-[11px] font-bold disabled:opacity-40"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    Reset Transfer
                                  </button>
                                )}
                                {openForwardMonths.length === 0 && activeTransferIds.length === 0 && (
                                  <span className="text-[11px] text-slate-400">
                                    {month === 12 ? 'Year-end month' : 'No open forward month'}
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-50 dark:bg-slate-950 font-black">
                      <tr>
                        <td colSpan={5} className="px-3 py-2.5 text-right text-slate-500">TOTALS</td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          ₱{autoTotals.income.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td />
                        <td className="px-3 py-2.5 text-right font-mono text-orange-600 dark:text-orange-400">
                          ₱{autoTotals.withheld.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-3 py-2.5 text-center text-[11px] text-slate-500">{autoTotals.purchases} bills</td>
                        <td className="no-print" />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>

            {/* Outbound Transfers from Current Month */}
            {outboundTransfers.length > 0 && (
              <div className="no-print bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-900 rounded-2xl p-4 space-y-2">
                <div className="text-xs font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-2">
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  {outboundTransfers.length} Purchase{outboundTransfers.length === 1 ? '' : 's'} Carried Forward Out of {MONTHS[month - 1]} {year}
                </div>
                <div className="divide-y divide-indigo-100 dark:divide-indigo-900/50">
                  {outboundTransfers.map(item => (
                    <div key={item.purchaseId} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="text-slate-700 dark:text-slate-200">
                        <span className="font-bold">{item.supplierName}</span>
                        <span className="mx-1.5 text-slate-400">·</span>
                        <span className="font-mono text-indigo-600 dark:text-indigo-400">{item.atcCode}</span>
                        <span className="mx-1.5 text-slate-400">·</span>
                        <span>Withheld ₱{item.whtAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                        <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300">
                          Transferred → {item.toMonth}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={!canAdd || workflowBusy || item.locked}
                        onClick={() => handleResetTransfers([item.purchaseId], item.supplierName)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:text-rose-600 text-[11px] font-bold disabled:opacity-40"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reset Transfer
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* VIEW 2: Manual 7.4 Entry & .DAT */}
        {view === 'entry' && (
          <>
            {/* Data entry form — exact fields from original 1600de/1601ede/1601fde */}
            {canAdd && (
              <div className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 mb-4 flex items-center gap-2">
                  <Plus className="w-4 h-4 text-indigo-500" /> Add Alphalist Entry — Sequence #{nextSequence} (auto)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div>
                    <label className="form-label">Schedule</label>
                    <input value={scheduleNum} onChange={e => setScheduleNum(e.target.value.toUpperCase())} maxLength={4} className="form-input font-mono font-bold" />
                  </div>
                  <div>
                    <label className="form-label text-red-500">Taxpayer TIN *</label>
                    <input value={tin} onChange={e => { const v = e.target.value.replace(/[^\d-]/g, ''); setTin(v.length <= 12 ? v : v.slice(0, 12)); }} onBlur={() => tin.replace(/\D/g, '').length === 9 && setTin(formatTIN(tin))} placeholder="000-000-000" className="form-input font-mono" />
                  </div>
                  <div>
                    <label className="form-label">Branch Code</label>
                    <input value={branchCode} onChange={e => setBranchCode(e.target.value.toUpperCase().slice(0, 4))} maxLength={4} placeholder="0000" className="form-input font-mono" />
                  </div>
                  <div>
                    <label className="form-label">Registered Name (corporate)</label>
                    <input value={registeredName} onChange={e => setRegisteredName(e.target.value)} className="form-input" />
                  </div>
                  <div>
                    <label className="form-label">Last Name</label>
                    <input value={lastName} onChange={e => setLastName(e.target.value)} className="form-input" />
                  </div>
                  <div>
                    <label className="form-label">First Name</label>
                    <input value={firstName} onChange={e => setFirstName(e.target.value)} className="form-input" />
                  </div>
                  <div>
                    <label className="form-label">Middle Name</label>
                    <input value={middleName} onChange={e => setMiddleName(e.target.value)} className="form-input" />
                  </div>
                  <div>
                    <label className="form-label text-red-500">ATC Code *</label>
                    <select value={atcCode} onChange={e => setAtcCode(e.target.value)} className="form-input">
                      <option value="">— Select ATC —</option>
                      {atcList.map(a => <option key={a.code} value={a.code}>{a.code} — {(a.rate * 100).toFixed(a.rate * 100 % 1 ? 1 : 0)}% — {a.description.slice(0, 60)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="form-label">Tax Rate (auto)</label>
                    <input readOnly value={selectedAtc ? `${(taxRate * 100).toFixed(2)}%` : '—'} className="form-input bg-slate-100 dark:bg-slate-800 font-bold text-emerald-600 cursor-not-allowed" />
                  </div>
                  <div>
                    <label className="form-label text-red-500">Amount of Income Payment *</label>
                    <input value={incomePayment} onChange={e => /^[0-9.,]*$/.test(e.target.value) && setIncomePayment(e.target.value)} placeholder="0.00" className="form-input text-right font-bold text-amber-900 dark:text-amber-300" />
                  </div>
                  <div>
                    <label className="form-label">Amount of Tax Withheld (auto)</label>
                    <input readOnly value={actualAmtWthld ? `₱${actualAmtWthld.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : '—'} className="form-input bg-slate-100 dark:bg-slate-800 font-bold text-orange-600 cursor-not-allowed" />
                  </div>
                  <div className="flex items-end">
                    <button onClick={handleSave} disabled={saving}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-black uppercase rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50">
                      <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save Entry'}
                    </button>
                  </div>
                </div>
                {formErrors.length > 0 && (
                  <div className="mt-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl">
                    <p className="text-xs font-bold text-red-600 dark:text-red-400 mb-1">Validation errors (mirrors BIR module messages):</p>
                    <ul className="text-xs text-red-500 list-disc list-inside space-y-0.5">{formErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                  </div>
                )}
              </div>
            )}

            {/* Validation results */}
            {validationResults && (
              <div className="no-print bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 rounded-2xl p-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-amber-500" /> Validation Results</h3>
                  <button onClick={() => setValidationResults(null)} className="p-1 text-slate-400 hover:text-slate-600"><X className="w-4 h-4" /></button>
                </div>
                <div className="space-y-1.5 max-h-64 overflow-y-auto">
                  {validationResults.map(r => (
                    <div key={r.id} className={`text-xs p-2 rounded-lg ${r.errors.length ? 'bg-red-50 dark:bg-red-900/20 text-red-600' : 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600'}`}>
                      <span className="font-bold">#{r.seq} {r.name}:</span>{' '}
                      {r.errors.length ? r.errors.join(' ') : 'PASSED'}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Entries list */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">Entries — {MONTHS[month - 1]} {year} ({entries.length})</h3>
                <div className="text-xs text-slate-500">Income: <b className="text-emerald-600">₱{totals.income.toLocaleString(undefined, { minimumFractionDigits: 2 })}</b> · Withheld: <b className="text-orange-600">₱{totals.withheld.toLocaleString(undefined, { minimumFractionDigits: 2 })}</b></div>
              </div>
              {loading ? <p className="p-8 text-center text-xs text-slate-400">Loading…</p> : entries.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-400">No alphalist entries for this period yet. Add one above or sync from Auto-Synced Purchases.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-500 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2 text-left">#</th><th className="px-3 py-2 text-left">Sched</th>
                        <th className="px-3 py-2 text-left">TIN</th><th className="px-3 py-2 text-left">Payee Name</th>
                        <th className="px-3 py-2 text-left">ATC</th><th className="px-3 py-2 text-right">Rate</th>
                        <th className="px-3 py-2 text-right">Income Payment</th><th className="px-3 py-2 text-right">Tax Withheld</th>
                        <th className="px-3 py-2 no-print"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {entries.map(e => (
                        <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2 font-bold text-slate-400">{e.sequenceNum}</td>
                          <td className="px-3 py-2 font-mono font-bold">{e.scheduleNum}</td>
                          <td className="px-3 py-2 font-mono">{formatTIN(e.tin)}{e.branchCode ? `-${e.branchCode}` : ''}</td>
                          <td className="px-3 py-2 font-semibold text-slate-700 dark:text-slate-200">{e.registeredName || `${e.lastName}, ${e.firstName} ${e.middleName}`}</td>
                          <td className="px-3 py-2 font-mono font-bold text-indigo-600">{e.atcCode}</td>
                          <td className="px-3 py-2 text-right text-emerald-600 font-bold">{(e.taxRate * 100).toFixed(2)}%</td>
                          <td className="px-3 py-2 text-right font-bold">₱{e.incomePayment.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                          <td className="px-3 py-2 text-right font-bold text-orange-600">₱{e.actualAmtWthld.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                          <td className="px-3 py-2 text-right no-print">
                            <div className="inline-flex items-center justify-end gap-1">
                              <button type="button" onClick={() => { if (!canExport) { showToast('You do not have permission to export.'); return; } if (!requirePaidForExport('BIR Form 2307 PDF exports')) return; downloadBir2307Pdf(make2307Data({ tin: e.tin, name: e.registeredName || `${e.lastName}, ${e.firstName} ${e.middleName}`, atc: e.atcCode, income: e.incomePayment, taxWithheld: e.actualAmtWthld })); }} title="Download BIR Form 2307 PDF" className="px-2 py-1 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 text-[10px] font-bold">2307 PDF</button>
                              <button type="button" onClick={() => { if (!canPrint) { showToast('You do not have permission to print.'); return; } if (!requirePaidForExport('BIR Form 2307 printouts')) return; printBir2307Html(make2307Data({ tin: e.tin, name: e.registeredName || `${e.lastName}, ${e.firstName} ${e.middleName}`, atc: e.atcCode, income: e.incomePayment, taxWithheld: e.actualAmtWthld })); }} title="Print BIR Form 2307" className="p-1 text-slate-400 hover:text-indigo-600"><Printer className="w-3.5 h-3.5" /></button>
                              {canDelete && <button onClick={() => handleDelete(e.id)} className="p-1 text-slate-300 hover:text-red-500"><Trash2 className="w-4 h-4" /></button>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50 dark:bg-slate-800/50 font-black">
                      <tr>
                        <td colSpan={6} className="px-3 py-2 text-right text-slate-500">TOTALS</td>
                        <td className="px-3 py-2 text-right">₱{totals.income.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                        <td className="px-3 py-2 text-right text-orange-600">₱{totals.withheld.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                        <td className="no-print"></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        {/* VIEW 3: Annual 1604 summary (aggregation by ATC) */}
        {view === 'annual' && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">Annual 1604 Summary — {module} · {year} (aggregated by ATC)</h3>
              <p className="text-[11px] text-slate-400 mt-1">1604-E aggregates monthly 1601E; 1604-CF aggregates monthly 1601F. Use with the official eBIRForms package for final submission.</p>
            </div>
            {annualRows.length === 0 ? <p className="p-8 text-center text-xs text-slate-400">No entries for {year} in this module.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-500 uppercase text-[10px]">
                    <tr><th className="px-3 py-2 text-left">ATC</th><th className="px-3 py-2 text-right">Rate</th><th className="px-3 py-2 text-right"># Payees</th><th className="px-3 py-2 text-right">Total Income Payment</th><th className="px-3 py-2 text-right">Total Tax Withheld</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {annualRows.map(r => (
                      <tr key={r.atcCode} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono font-bold text-indigo-600">{r.atcCode}</td>
                        <td className="px-3 py-2 text-right text-emerald-600 font-bold">{(r.rate * 100).toFixed(2)}%</td>
                        <td className="px-3 py-2 text-right">{r.count}</td>
                        <td className="px-3 py-2 text-right font-bold">₱{r.income.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                        <td className="px-3 py-2 text-right font-bold text-orange-600">₱{r.withheld.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 dark:bg-slate-800/50 font-black">
                    <tr>
                      <td colSpan={3} className="px-3 py-2 text-right text-slate-500">TOTAL</td>
                      <td className="px-3 py-2 text-right">₱{annualRows.reduce((s, r) => s + r.income, 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                      <td className="px-3 py-2 text-right text-orange-600">₱{annualRows.reduce((s, r) => s + r.withheld, 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
}
