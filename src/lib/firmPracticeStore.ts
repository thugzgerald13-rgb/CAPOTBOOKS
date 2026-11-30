/**
 * firmPracticeStore.ts — Unified Data & Workflow Layer for Accounting Firms.
 *
 * Powers cross-client CPA practice pages:
 *   1. Client Engagements, Retainer Contracts & Staff Assignments
 *   2. Cross-Client BIR & Statutory Tax Filing Workflow Matrix
 *   3. Month-End Close Checklists & Working Paper Sign-Offs
 *   4. Prepared-By-Client (PBC) Document Request & Intake Tracker
 *   5. Lightweight Cross-Client Portfolio Metrics (solving lazy single-client hydration)
 *
 * Persistence strategy:
 *   - Dual-writes to Supabase (`firm_client_engagements`, `firm_tax_workflows`,
 *     `client_period_closes`, `pbc_requests`) AND localStorage cache so every
 *     feature works immediately even before running `scripts/accounting_firm_upgrade.sql`
 *     or while offline.
 */
import { supabase } from './supabase';
import type { Client } from '../types';

// ---------------------------------------------------------------------------
// Local cache helpers
// ---------------------------------------------------------------------------

function readLocalJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJson<T>(key: string, value: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota errors
  }
}

// ---------------------------------------------------------------------------
// 1. Client Engagement, Retainer & Staff Assignment Store
// ---------------------------------------------------------------------------

export type EngagementStatus = 'active' | 'onboarding' | 'on_hold' | 'annual_only';
export type FirmServiceScope =
  | 'Bookkeeping'
  | 'Tax Filing'
  | 'Payroll'
  | 'Annual AFS/ITR'
  | 'Audit / Advisory';

export type RetainerEwtAtc = 'WI010' | 'WI011' | 'WC010' | 'WC011' | 'NONE';

export const RETAINER_EWT_OPTIONS: ReadonlyArray<{
  atc: RetainerEwtAtc;
  rate: number;
  label: string;
}> = [
  { atc: 'NONE', rate: 0, label: 'No Creditable EWT (0%)' },
  { atc: 'WI010', rate: 0.05, label: 'WI010 — Individual Professional (5%)' },
  { atc: 'WI011', rate: 0.1, label: 'WI011 — Individual Prof > ₱3M (10%)' },
  { atc: 'WC010', rate: 0.1, label: 'WC010 — Corporate / GPP Prof ≤ ₱720k (10%)' },
  { atc: 'WC011', rate: 0.15, label: 'WC011 — Corporate / GPP Prof > ₱720k (15%)' },
];

export interface FirmClientEngagement {
  clientId: string;
  engagementStatus: EngagementStatus;
  retainerFee: number;
  billingDay: number;
  ewtAtc: RetainerEwtAtc;
  ewtRate: number;
  serviceScopes: FirmServiceScope[];
  preparerName?: string;
  preparerEmail?: string;
  reviewerName?: string;
  reviewerEmail?: string;
  notes?: string;
  updatedAt?: string;
}

const ENGAGEMENTS_LS_KEY = 'capot.firm.engagements.v1';

export function defaultEngagementForClient(clientId: string): FirmClientEngagement {
  return {
    clientId,
    engagementStatus: 'active',
    retainerFee: 0,
    billingDay: 5,
    ewtAtc: 'WC010',
    ewtRate: 0.1,
    serviceScopes: ['Bookkeeping', 'Tax Filing'],
    preparerName: '',
    preparerEmail: '',
    reviewerName: '',
    reviewerEmail: '',
    notes: '',
  };
}

export async function loadFirmEngagements(
  clientIds: string[]
): Promise<Record<string, FirmClientEngagement>> {
  const cached = readLocalJson<Record<string, FirmClientEngagement>>(ENGAGEMENTS_LS_KEY, {});
  const out: Record<string, FirmClientEngagement> = { ...cached };
  if (!clientIds.length) return out;

  try {
    const { data, error } = await supabase
      .from('firm_client_engagements')
      .select('*')
      .in('client_id', clientIds);
    if (!error && Array.isArray(data)) {
      for (const row of data as any[]) {
        const cid = String(row.client_id || '');
        if (!cid) continue;
        out[cid] = {
          clientId: cid,
          engagementStatus: (row.engagement_status as EngagementStatus) || 'active',
          retainerFee: Number(row.retainer_fee || 0),
          billingDay: Number(row.billing_day || 5),
          ewtAtc: (row.ewt_atc as RetainerEwtAtc) || 'NONE',
          ewtRate: Number(row.ewt_rate || 0),
          serviceScopes: Array.isArray(row.service_scopes)
            ? row.service_scopes
            : ['Bookkeeping', 'Tax Filing'],
          preparerName: row.preparer_name || '',
          preparerEmail: row.preparer_email || '',
          reviewerName: row.reviewer_name || '',
          reviewerEmail: row.reviewer_email || '',
          notes: row.notes || '',
          updatedAt: row.updated_at || undefined,
        };
      }
      writeLocalJson(ENGAGEMENTS_LS_KEY, out);
    }
  } catch {
    // Graceful fallback to localStorage when table is not yet migrated
  }
  return out;
}

export async function saveFirmEngagement(entry: FirmClientEngagement): Promise<void> {
  const nowIso = new Date().toISOString();
  const updated: FirmClientEngagement = { ...entry, updatedAt: nowIso };
  const cached = readLocalJson<Record<string, FirmClientEngagement>>(ENGAGEMENTS_LS_KEY, {});
  cached[entry.clientId] = updated;
  writeLocalJson(ENGAGEMENTS_LS_KEY, cached);

  try {
    await supabase.from('firm_client_engagements').upsert(
      {
        client_id: updated.clientId,
        engagement_status: updated.engagementStatus,
        retainer_fee: updated.retainerFee,
        billing_day: updated.billingDay,
        ewt_atc: updated.ewtAtc,
        ewt_rate: updated.ewtRate,
        service_scopes: updated.serviceScopes,
        preparer_name: updated.preparerName || null,
        preparer_email: updated.preparerEmail || null,
        reviewer_name: updated.reviewerName || null,
        reviewer_email: updated.reviewerEmail || null,
        notes: updated.notes || null,
        updated_at: nowIso,
      },
      { onConflict: 'client_id' }
    );
  } catch {
    // Saved locally; Supabase sync optional if unmigrated
  }
}

// ---------------------------------------------------------------------------
// 2. Cross-Client BIR & Statutory Tax Filing Matrix Store
// ---------------------------------------------------------------------------

export type TaxWorkflowStage =
  | 'not_started'
  | 'waiting_docs'
  | 'draft_ready'
  | 'for_review'
  | 'approved'
  | 'filed';

export interface FirmTaxFormMeta {
  code: string;
  shortLabel: string;
  title: string;
  agency: 'BIR' | 'Statutory';
  dueDay: number;
  quarterOnly?: boolean;
  annualOnly?: boolean;
  targetPage: string;
}

export const FIRM_TAX_MATRIX_FORMS: readonly FirmTaxFormMeta[] = [
  {
    code: '0619-E',
    shortLabel: '0619-E',
    title: 'Monthly Expanded Withholding Tax Remittance',
    agency: 'BIR',
    dueDay: 10,
    targetPage: 'bir-forms',
  },
  {
    code: '1601-C',
    shortLabel: '1601-C',
    title: 'Monthly Withholding Tax on Compensation',
    agency: 'BIR',
    dueDay: 10,
    targetPage: 'bir-forms',
  },
  {
    code: 'SSS-PHIC-HDMF',
    shortLabel: 'SSS/PHIC/HDMF',
    title: 'Monthly Employer & Employee Statutory Remittances',
    agency: 'Statutory',
    dueDay: 15,
    targetPage: 'payroll',
  },
  {
    code: '2550Q',
    shortLabel: '2550Q (VAT)',
    title: 'Quarterly Value-Added Tax Return',
    agency: 'BIR',
    dueDay: 25,
    quarterOnly: true,
    targetPage: 'bir-forms',
  },
  {
    code: 'SLSP',
    shortLabel: 'RELIEF / SLSP',
    title: 'Summary List of Sales & Purchases (.DAT)',
    agency: 'BIR',
    dueDay: 25,
    quarterOnly: true,
    targetPage: 'relief',
  },
  {
    code: '2551Q',
    shortLabel: '2551Q (PT)',
    title: 'Quarterly Percentage Tax Return',
    agency: 'BIR',
    dueDay: 25,
    quarterOnly: true,
    targetPage: 'bir-forms',
  },
  {
    code: '1601-EQ',
    shortLabel: '1601-EQ + QAP',
    title: 'Quarterly Expanded Withholding Tax & Alphalist',
    agency: 'BIR',
    dueDay: 30,
    quarterOnly: true,
    targetPage: 'alphalist',
  },
  {
    code: '1701Q-1702Q',
    shortLabel: '1701Q / 1702Q',
    title: 'Quarterly Income Tax Return (Individual / Corporate)',
    agency: 'BIR',
    dueDay: 29,
    quarterOnly: true,
    targetPage: 'bir-forms',
  },
];

/**
 * Determines whether a specific BIR / statutory form applies to a client in a
 * given calendar month (`monthNum` is 1..12, representing the filing month or
 * return period).
 */
export function isFormApplicableToClient(
  client: Client,
  formCode: string,
  monthNum: number
): boolean {
  const vat = String(client.vatRegistrationType || 'non-vat').toLowerCase();
  const isVat = vat === 'vat' || vat === 'zero-rated';
  const isExempt = vat === 'exempt';
  const regime = String(client.incomeTaxRegime || '').toLowerCase();
  const is8Pct = regime === '8_percent_flat';
  const extras = (client.additionalBirForms || []).map((f) => f.toUpperCase());
  // Quarter-end months (Mar=3, Jun=6, Sep=9, Dec=12) or filing months (Jan=1, Apr=4, Jul=7, Oct=10)
  const isQuarterRelevant = [1, 3, 4, 6, 7, 9, 10, 12].includes(monthNum);

  switch (formCode) {
    case '2550Q':
    case 'SLSP':
      return isVat && isQuarterRelevant;
    case '2551Q':
      if (isVat || isExempt || is8Pct) return extras.includes('2551Q');
      return isQuarterRelevant;
    case '1601-C':
    case 'SSS-PHIC-HDMF':
      return client.hasEmployees !== false || extras.includes('1601-C');
    case '0619-E':
      // Filed in Months 1 & 2 of each quarter; Month 3 uses 1601-EQ
      return ![3, 6, 9, 12].includes(monthNum) || extras.includes('0619-E');
    case '1601-EQ':
      return isQuarterRelevant;
    case '1701Q-1702Q':
      return isQuarterRelevant;
    default:
      return true;
  }
}

export function resolveIncomeTaxFormLabel(client: Client): string {
  const cls = String(client.taxpayerClassification || '').toLowerCase();
  const sub = String(client.taxpayerSubClassification || '').toLowerCase();
  if (sub === 'gpp' || String(client.incomeTaxRegime || '') === 'corp_gpp_exempt') {
    return '1702-EX';
  }
  if (cls === 'non-individual' || sub.includes('corp') || sub === 'opc' || sub === 'partnership') {
    return '1702Q';
  }
  return '1701Q';
}

export interface FirmTaxWorkflowRecord {
  key: string; // `${clientId}::${periodYm}::${formCode}`
  clientId: string;
  periodYm: string;
  formCode: string;
  workflowStatus: TaxWorkflowStage;
  dueDate: string;
  refNo?: string;
  dateFiled?: string;
  amountPaid?: number;
  preparedBy?: string;
  reviewedBy?: string;
  notes?: string;
  updatedAt?: string;
}

const TAX_WORKFLOW_LS_KEY = 'capot.firm.taxWorkflows.v1';

export function makeTaxWorkflowKey(clientId: string, periodYm: string, formCode: string): string {
  return `${clientId}::${periodYm}::${formCode}`;
}

export function computeFormDueDate(periodYm: string, dueDay: number): string {
  const [yStr, mStr] = periodYm.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || 1; // 1..12 period month -> due in following month
  const nextMonthDate = new Date(y, m, 1); // m is 0-indexed next month!
  const ny = nextMonthDate.getFullYear();
  const nm = nextMonthDate.getMonth() + 1;
  const maxDay = new Date(ny, nm, 0).getDate();
  const d = Math.min(dueDay, maxDay);
  // Weekend roll-forward (BIR rule: Saturday/Sunday rolls to next working Monday)
  const dt = new Date(ny, nm - 1, d);
  if (dt.getDay() === 6) dt.setDate(dt.getDate() + 2);
  else if (dt.getDay() === 0) dt.setDate(dt.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

export async function loadFirmTaxWorkflows(
  periodYm: string,
  clientIds: string[]
): Promise<Record<string, FirmTaxWorkflowRecord>> {
  const cached = readLocalJson<Record<string, FirmTaxWorkflowRecord>>(TAX_WORKFLOW_LS_KEY, {});
  const out: Record<string, FirmTaxWorkflowRecord> = {};
  for (const [k, v] of Object.entries(cached)) {
    if (v.periodYm === periodYm && clientIds.includes(v.clientId)) out[k] = v;
  }
  if (!clientIds.length) return out;

  try {
    const [wfRes, dlRes] = await Promise.allSettled([
      supabase
        .from('firm_tax_workflows')
        .select('*')
        .eq('period_ym', periodYm)
        .in('client_id', clientIds),
      supabase
        .from('tax_deadlines')
        .select('*')
        .in('client_id', clientIds),
    ]);

    if (dlRes.status === 'fulfilled' && !dlRes.value.error && Array.isArray(dlRes.value.data)) {
      for (const dl of dlRes.value.data as any[]) {
        const due = String(dl.due_date || '');
        if (!due) continue;
        // Match deadlines whose period or due month corresponds to periodYm
        const formRaw = String(dl.form_no || dl.form_name || '').toUpperCase();
        let matchedCode = '';
        if (formRaw.includes('0619')) matchedCode = '0619-E';
        else if (formRaw.includes('1601-C') || formRaw.includes('1601C')) matchedCode = '1601-C';
        else if (formRaw.includes('2550')) matchedCode = '2550Q';
        else if (formRaw.includes('2551')) matchedCode = '2551Q';
        else if (formRaw.includes('1601-EQ') || formRaw.includes('1601EQ')) matchedCode = '1601-EQ';
        else if (formRaw.includes('1701Q') || formRaw.includes('1702Q')) matchedCode = '1701Q-1702Q';
        else if (formRaw.includes('SLSP') || formRaw.includes('RELIEF')) matchedCode = 'SLSP';
        if (!matchedCode) continue;

        const expectedDuePrefix = computeFormDueDate(periodYm, 10).slice(0, 7);
        if (!due.startsWith(periodYm) && !due.startsWith(expectedDuePrefix)) continue;

        const cid = String(dl.client_id);
        const key = makeTaxWorkflowKey(cid, periodYm, matchedCode);
        if (!out[key] && String(dl.status || '').toLowerCase() === 'filed') {
          out[key] = {
            key,
            clientId: cid,
            periodYm,
            formCode: matchedCode,
            workflowStatus: 'filed',
            dueDate: due,
            refNo: dl.receipt_no || '',
            dateFiled: dl.date_filed || '',
            amountPaid: dl.amount_paid != null ? Number(dl.amount_paid) : undefined,
          };
        }
      }
    }

    if (wfRes.status === 'fulfilled' && !wfRes.value.error && Array.isArray(wfRes.value.data)) {
      for (const row of wfRes.value.data as any[]) {
        const cid = String(row.client_id || '');
        const fc = String(row.form_code || '');
        if (!cid || !fc) continue;
        const key = makeTaxWorkflowKey(cid, periodYm, fc);
        out[key] = {
          key,
          clientId: cid,
          periodYm,
          formCode: fc,
          workflowStatus: (row.workflow_status as TaxWorkflowStage) || 'not_started',
          dueDate: row.due_date || computeFormDueDate(periodYm, 10),
          refNo: row.ref_no || '',
          dateFiled: row.date_filed || '',
          amountPaid: row.amount_paid != null ? Number(row.amount_paid) : undefined,
          preparedBy: row.prepared_by || '',
          reviewedBy: row.reviewed_by || '',
          notes: row.notes || '',
          updatedAt: row.updated_at || undefined,
        };
      }
    }
  } catch {
    // Use local cache seamlessly
  }

  return out;
}

export async function saveFirmTaxWorkflow(record: FirmTaxWorkflowRecord): Promise<void> {
  const nowIso = new Date().toISOString();
  const key = makeTaxWorkflowKey(record.clientId, record.periodYm, record.formCode);
  const updated: FirmTaxWorkflowRecord = { ...record, key, updatedAt: nowIso };
  const cached = readLocalJson<Record<string, FirmTaxWorkflowRecord>>(TAX_WORKFLOW_LS_KEY, {});
  cached[key] = updated;
  writeLocalJson(TAX_WORKFLOW_LS_KEY, cached);

  try {
    await supabase.from('firm_tax_workflows').upsert(
      {
        client_id: updated.clientId,
        period_ym: updated.periodYm,
        form_code: updated.formCode,
        workflow_status: updated.workflowStatus,
        due_date: updated.dueDate,
        ref_no: updated.refNo || null,
        date_filed: updated.dateFiled || null,
        amount_paid: updated.amountPaid ?? null,
        prepared_by: updated.preparedBy || null,
        reviewed_by: updated.reviewedBy || null,
        notes: updated.notes || null,
        updated_at: nowIso,
      },
      { onConflict: 'client_id,period_ym,form_code' }
    );
  } catch {
    // Local cache preserved
  }
}

// ---------------------------------------------------------------------------
// 3. Month-End Close Checklist & Working Paper Sign-Off Store
// ---------------------------------------------------------------------------

export type CloseStatus = 'open' | 'in_progress' | 'for_review' | 'closed';

export interface CloseStepState {
  done: boolean;
  completedBy?: string;
  completedAt?: string;
  wpRef?: string;
  note?: string;
}

export interface FirmPeriodCloseRecord {
  clientId: string;
  periodYm: string;
  status: CloseStatus;
  steps: Record<string, CloseStepState>;
  preparedBy?: string;
  reviewedBy?: string;
  signedOffAt?: string;
  reviewNotes?: string;
  updatedAt?: string;
}

export interface CloseStepDefinition {
  id: string;
  wpRef: string;
  title: string;
  description: string;
  targetPage?: string;
}

export const STANDARD_CPA_CLOSE_STEPS: readonly CloseStepDefinition[] = [
  {
    id: 'sales_encoded',
    wpRef: 'WP B-10',
    title: 'Sales, Service Invoices & Official Receipts Encoded',
    description: 'Verify completeness of SI/OR series, Output VAT classification, and customer 2307s.',
    targetPage: 'sales',
  },
  {
    id: 'purchases_2307_encoded',
    wpRef: 'WP C-10',
    title: 'Purchases, Disbursements & Supplier TINs Verified',
    description: 'Confirm Input VAT substantiation (≥ ₱1,000 TIN/address complete) and EWT ATC rates.',
    targetPage: 'purchases',
  },
  {
    id: 'payroll_statutory_posted',
    wpRef: 'WP F-10',
    title: 'Payroll & Statutory Contributions Posted',
    description: 'Accrue salaries, 1601-C compensation WHT, and SSS / PhilHealth / Pag-IBIG employer shares.',
    targetPage: 'payroll',
  },
  {
    id: 'bank_reconciled',
    wpRef: 'WP A-10',
    title: 'Bank Accounts Reconciled to Statements',
    description: 'Match cleared items, record bank charges/interest income, and tie ending book cash.',
    targetPage: 'bank-reconciliation',
  },
  {
    id: 'adjusting_jvs_posted',
    wpRef: 'WP G-10',
    title: 'Depreciation, Accruals & Adjusting JVs Posted',
    description: 'Post monthlyPPE lapsing depreciation, prepaid amortization, and reclassification JVs.',
    targetPage: 'journal-voucher',
  },
  {
    id: 'vat_ewt_tb_tieout',
    wpRef: 'WP D-20',
    title: 'RELIEF / Alphalist Tied Out to Trial Balance',
    description: 'Reconcile Output/Input VAT and Expanded WHT payable per GL against SLSP & QAP schedules.',
    targetPage: 'trialbalance',
  },
  {
    id: 'reviewer_wp_signoff',
    wpRef: 'WP Z-10',
    title: 'Senior / CPA Partner Analytical Review & Sign-Off',
    description: 'Review Trial Balance, P&L variance, Balance Sheet balances, and clear review notes.',
    targetPage: 'pl',
  },
  {
    id: 'period_hard_locked',
    wpRef: 'LOCK',
    title: 'Period Hard-Locked Against Backdated Edits',
    description: 'Set client accounting period lock date through month-end to protect filed balances.',
  },
];

const PERIOD_CLOSE_LS_KEY = 'capot.firm.periodCloses.v1';

export async function loadFirmPeriodCloses(
  periodYm: string,
  clientIds: string[]
): Promise<Record<string, FirmPeriodCloseRecord>> {
  const cached = readLocalJson<Record<string, FirmPeriodCloseRecord>>(PERIOD_CLOSE_LS_KEY, {});
  const out: Record<string, FirmPeriodCloseRecord> = {};
  for (const cid of clientIds) {
    const k = `${cid}::${periodYm}`;
    if (cached[k]) out[cid] = cached[k];
  }
  if (!clientIds.length) return out;

  try {
    const { data, error } = await supabase
      .from('client_period_closes')
      .select('*')
      .eq('period_ym', periodYm)
      .in('client_id', clientIds);
    if (!error && Array.isArray(data)) {
      for (const row of data as any[]) {
        const cid = String(row.client_id || '');
        if (!cid) continue;
        const rec: FirmPeriodCloseRecord = {
          clientId: cid,
          periodYm,
          status: (row.status as CloseStatus) || 'open',
          steps: (row.checklist_json && typeof row.checklist_json === 'object') ? row.checklist_json : {},
          preparedBy: row.prepared_by || '',
          reviewedBy: row.reviewed_by || '',
          signedOffAt: row.signed_off_at || undefined,
          reviewNotes: row.review_notes || '',
          updatedAt: row.updated_at || undefined,
        };
        out[cid] = rec;
        cached[`${cid}::${periodYm}`] = rec;
      }
      writeLocalJson(PERIOD_CLOSE_LS_KEY, cached);
    }
  } catch {
    // Fallback to local cache
  }
  return out;
}

export async function saveFirmPeriodClose(record: FirmPeriodCloseRecord): Promise<void> {
  const nowIso = new Date().toISOString();
  const doneCount = STANDARD_CPA_CLOSE_STEPS.filter((s) => record.steps[s.id]?.done).length;
  let computedStatus: CloseStatus = record.status;
  if (doneCount === 0) computedStatus = 'open';
  else if (doneCount === STANDARD_CPA_CLOSE_STEPS.length && record.reviewedBy) computedStatus = 'closed';
  else if (doneCount >= 6 && computedStatus !== 'closed') computedStatus = 'for_review';
  else if (doneCount > 0 && computedStatus === 'open') computedStatus = 'in_progress';

  const updated: FirmPeriodCloseRecord = { ...record, status: computedStatus, updatedAt: nowIso };
  const cached = readLocalJson<Record<string, FirmPeriodCloseRecord>>(PERIOD_CLOSE_LS_KEY, {});
  cached[`${record.clientId}::${record.periodYm}`] = updated;
  writeLocalJson(PERIOD_CLOSE_LS_KEY, cached);

  try {
    await supabase.from('client_period_closes').upsert(
      {
        client_id: updated.clientId,
        period_ym: updated.periodYm,
        status: updated.status,
        checklist_json: updated.steps,
        prepared_by: updated.preparedBy || null,
        reviewed_by: updated.reviewedBy || null,
        signed_off_at: updated.signedOffAt || null,
        review_notes: updated.reviewNotes || null,
        updated_at: nowIso,
      },
      { onConflict: 'client_id,period_ym' }
    );
  } catch {
    // Preserved locally
  }
}

// ---------------------------------------------------------------------------
// 4. Prepared-By-Client (PBC) Document Request & Working Paper Binder Store
// ---------------------------------------------------------------------------

export type PbcItemStatus = 'requested' | 'uploaded' | 'incomplete' | 'verified';
export type PbcCategory =
  | 'Bank'
  | 'Sales'
  | 'Purchases'
  | 'Tax Certificates'
  | 'Payroll'
  | 'Corporate / Other';

export interface FirmPbcRequestItem {
  id: string;
  clientId: string;
  periodYm: string;
  category: PbcCategory;
  title: string;
  wpRef: string;
  status: PbcItemStatus;
  dueDate?: string;
  linkedFileId?: string;
  linkedFileName?: string;
  notes?: string;
  updatedAt?: string;
}

const PBC_LS_KEY = 'capot.firm.pbcRequests.v1';

export function buildDefaultPbcChecklist(client: Client, periodYm: string): FirmPbcRequestItem[] {
  const isVat = String(client.vatRegistrationType || '').toLowerCase() === 'vat';
  const dueIso = computeFormDueDate(periodYm, 5); // Request docs by the 5th of next month
  const base: Array<Omit<FirmPbcRequestItem, 'id' | 'clientId' | 'periodYm' | 'status'>> = [
    {
      category: 'Bank',
      wpRef: 'WP A-10',
      title: 'Monthly Bank Statement(s) & Passbook Scans (PDF / CSV)',
      dueDate: dueIso,
      notes: 'Include all checking, savings, and e-wallet merchant settlement statements.',
    },
    {
      category: 'Sales',
      wpRef: 'WP B-10',
      title: isVat
        ? 'Issued VAT Sales / Service Invoices (Sequential Series + Cancelled Copies)'
        : 'Issued Non-VAT Service / Sales Invoices & POS Z-Readings',
      dueDate: dueIso,
      notes: 'Include voided/cancelled booklets so sequence gaps are documented.',
    },
    {
      category: 'Purchases',
      wpRef: 'WP C-10',
      title: 'Supplier Invoices, Utility Bills, Rent & Official Receipts',
      dueDate: dueIso,
      notes: isVat
        ? 'Ensure Client Registered Name, TIN & Address appear on VAT invoices ≥ ₱1,000.'
        : 'Organize paid vs unpaid bills for AP & expense posting.',
    },
    {
      category: 'Tax Certificates',
      wpRef: 'WP E-10',
      title: 'Creditable Withholding Tax Certificates Received from Customers (BIR Form 2307)',
      dueDate: dueIso,
      notes: 'Required for SAWT attachment and quarterly income tax credits.',
    },
  ];

  if (client.hasEmployees !== false) {
    base.push({
      category: 'Payroll',
      wpRef: 'WP F-10',
      title: 'Monthly Payroll Register & SSS / PhilHealth / Pag-IBIG Payment Receipts',
      dueDate: dueIso,
      notes: 'Needed prior to 10th-of-month BIR Form 1601-C filing.',
    });
  }

  return base.map((item, idx) => ({
    ...item,
    id: `pbc_${client.id}_${periodYm}_${idx + 1}`,
    clientId: client.id,
    periodYm,
    status: 'requested',
  }));
}

export async function loadFirmPbcRequests(
  client: Client,
  periodYm: string
): Promise<FirmPbcRequestItem[]> {
  const bucketKey = `${client.id}::${periodYm}`;
  const cachedAll = readLocalJson<Record<string, FirmPbcRequestItem[]>>(PBC_LS_KEY, {});
  let items = cachedAll[bucketKey] || [];

  try {
    const { data, error } = await supabase
      .from('pbc_requests')
      .select('*')
      .eq('client_id', client.id)
      .eq('period_ym', periodYm)
      .order('created_at', { ascending: true });
    if (!error && Array.isArray(data) && data.length > 0) {
      items = (data as any[]).map((r) => ({
        id: String(r.id),
        clientId: String(r.client_id),
        periodYm: String(r.period_ym),
        category: (r.category as PbcCategory) || 'Corporate / Other',
        title: String(r.title || ''),
        wpRef: String(r.wp_ref || 'WP-00'),
        status: (r.status as PbcItemStatus) || 'requested',
        dueDate: r.due_date || undefined,
        linkedFileId: r.linked_file_id || undefined,
        linkedFileName: r.linked_file_name || undefined,
        notes: r.notes || undefined,
        updatedAt: r.updated_at || undefined,
      }));
      cachedAll[bucketKey] = items;
      writeLocalJson(PBC_LS_KEY, cachedAll);
    }
  } catch {
    // Use localStorage cache
  }

  if (items.length === 0) {
    const seeded = buildDefaultPbcChecklist(client, periodYm);
    cachedAll[bucketKey] = seeded;
    writeLocalJson(PBC_LS_KEY, cachedAll);
    return seeded;
  }

  return items;
}

export async function saveFirmPbcRequestList(
  clientId: string,
  periodYm: string,
  items: FirmPbcRequestItem[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const bucketKey = `${clientId}::${periodYm}`;
  const cachedAll = readLocalJson<Record<string, FirmPbcRequestItem[]>>(PBC_LS_KEY, {});
  cachedAll[bucketKey] = items.map((i) => ({ ...i, updatedAt: nowIso }));
  writeLocalJson(PBC_LS_KEY, cachedAll);

  try {
    if (items.length > 0) {
      await supabase.from('pbc_requests').upsert(
        items.map((i) => ({
          id: i.id,
          client_id: clientId,
          period_ym: periodYm,
          category: i.category,
          title: i.title,
          wp_ref: i.wpRef,
          status: i.status,
          due_date: i.dueDate || null,
          linked_file_id: i.linkedFileId || null,
          linked_file_name: i.linkedFileName || null,
          notes: i.notes || null,
          updated_at: nowIso,
        })),
        { onConflict: 'id' }
      );
    }
  } catch {
    // Local cache saved
  }
}

// ---------------------------------------------------------------------------
// 5. Lightweight Cross-Client Portfolio Metrics Loader
// ---------------------------------------------------------------------------

export interface ClientPortfolioSummary {
  clientId: string;
  salesCount: number;
  purchasesCount: number;
  missingTinCount: number;
  overdueFilingsCount: number;
  upcomingFilingsCount: number;
  unbilledAdvancesCount: number;
  unbilledAdvancesTotal: number;
  lockDate: string | null;
  lastActivityDate: string | null;
}

export async function loadCrossClientPortfolioMetrics(
  clientIds: string[],
  inMemoryClients?: Record<string, Client>
): Promise<Record<string, ClientPortfolioSummary>> {
  const out: Record<string, ClientPortfolioSummary> = {};
  const todayIso = new Date().toISOString().slice(0, 10);
  const soonIso = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

  for (const cid of clientIds) {
    const mem = inMemoryClients?.[cid];
    out[cid] = {
      clientId: cid,
      salesCount: mem?.sales?.length || 0,
      purchasesCount: mem?.purchases?.length || 0,
      missingTinCount: 0,
      overdueFilingsCount: 0,
      upcomingFilingsCount: 0,
      unbilledAdvancesCount: 0,
      unbilledAdvancesTotal: 0,
      lockDate:
        typeof window !== 'undefined'
          ? window.localStorage.getItem(`capot.periodLockDate.${cid}`)
          : null,
      lastActivityDate: null,
    };
  }

  if (!clientIds.length) return out;

  try {
    const [salesRes, purchRes, dlRes, lockRes] = await Promise.allSettled([
      supabase.from('sales').select('id, client_id, date').in('client_id', clientIds),
      supabase
        .from('purchases')
        .select('id, client_id, date, amount, supplier_tin, input_tax, wht_amount, account_title, supplier_name, transaction_details')
        .in('client_id', clientIds),
      supabase
        .from('tax_deadlines')
        .select('id, client_id, due_date, status')
        .in('client_id', clientIds),
      supabase
        .from('accounting_period_locks')
        .select('client_id, lock_date')
        .in('client_id', clientIds),
    ]);

    if (salesRes.status === 'fulfilled' && !salesRes.value.error && Array.isArray(salesRes.value.data)) {
      const counts: Record<string, number> = {};
      for (const r of salesRes.value.data as any[]) {
        const cid = String(r.client_id || '');
        if (!out[cid]) continue;
        counts[cid] = (counts[cid] || 0) + 1;
        const dt = String(r.date || '');
        if (dt && (!out[cid].lastActivityDate || dt > out[cid].lastActivityDate!)) {
          out[cid].lastActivityDate = dt;
        }
      }
      for (const [cid, cnt] of Object.entries(counts)) out[cid].salesCount = cnt;
    }

    if (purchRes.status === 'fulfilled' && !purchRes.value.error && Array.isArray(purchRes.value.data)) {
      const counts: Record<string, number> = {};
      for (const r of purchRes.value.data as any[]) {
        const cid = String(r.client_id || '');
        if (!out[cid]) continue;
        counts[cid] = (counts[cid] || 0) + 1;
        const amt = Number(r.amount || 0);
        const hasTax = Number(r.input_tax || 0) > 0 || Number(r.wht_amount || 0) > 0;
        if (amt >= 1000 && hasTax && !String(r.supplier_tin || '').trim()) {
          out[cid].missingTinCount += 1;
        }
        const acctLower = String(r.account_title || '').toLowerCase();
        const detailsLower = `${r.supplier_name || ''} ${r.transaction_details || ''}`.toLowerCase();
        if (
          /advance|reimburs|due from client/i.test(acctLower) ||
          (/\b(sss|hdmf|pag-?ibig|philhealth|phic|bir|efps|2550|1601|1701|1702|0619)\b/i.test(detailsLower) &&
            /advance|receivable/i.test(acctLower))
        ) {
          out[cid].unbilledAdvancesCount += 1;
          out[cid].unbilledAdvancesTotal += amt;
        }
        const dt = String(r.date || '');
        if (dt && (!out[cid].lastActivityDate || dt > out[cid].lastActivityDate!)) {
          out[cid].lastActivityDate = dt;
        }
      }
      for (const [cid, cnt] of Object.entries(counts)) out[cid].purchasesCount = cnt;
    }

    if (dlRes.status === 'fulfilled' && !dlRes.value.error && Array.isArray(dlRes.value.data)) {
      for (const r of dlRes.value.data as any[]) {
        const cid = String(r.client_id || '');
        if (!out[cid]) continue;
        if (String(r.status || '').toLowerCase() === 'filed') continue;
        const due = String(r.due_date || '');
        if (!due) continue;
        if (due < todayIso) out[cid].overdueFilingsCount += 1;
        else if (due <= soonIso) out[cid].upcomingFilingsCount += 1;
      }
    }

    if (lockRes.status === 'fulfilled' && !lockRes.value.error && Array.isArray(lockRes.value.data)) {
      for (const r of lockRes.value.data as any[]) {
        const cid = String(r.client_id || '');
        if (out[cid] && r.lock_date) out[cid].lockDate = String(r.lock_date);
      }
    }
  } catch {
    // Fallback to in-memory summary
  }

  return out;
}
