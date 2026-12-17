// ---------------------------------------------------------------------------
// Income Statement formats — industry defaults + user-customizable layouts
// ---------------------------------------------------------------------------
// Every client gets a default Income Statement format that matches the
// industry chosen on its profile (Retail / General Services / Manufacturing /
// Construction). Users can rename, reorder, add or delete sections, line
// groups and subtotals, and re-map individual COA accounts. The format is
// stored per client inside the P&L snapshot JSON (`plData.layout`), so no
// schema migration is required.
//
// Integrity guarantee: every P&L account is assigned to exactly ONE group
// (manual assignment → pattern rule → account-type rule → "Unmapped" bucket),
// and the statement always ends in a running NET INCOME subtotal. Therefore
// the bottom line always ties to the General Ledger / Trial Balance net
// income no matter how the user rearranges the format.
// ---------------------------------------------------------------------------
import type { Client, ClientIndustry, CoaAccount, ProfitAndLossData } from '../types';

export type IsLineKind = 'header' | 'group' | 'subtotal';
/** credit = revenue-style (credits shown positive); debit = cost/expense-style (debits shown positive, deducted). */
export type IsDisplaySign = 'credit' | 'debit';
export type IsSubtotalMode = 'running' | 'section';
export type IsEmphasis = 'normal' | 'strong' | 'final';

export interface IsTemplateLine {
  id: string;
  kind: IsLineKind;
  label: string;
  // ---- group-only ----
  /** Lower-case COA account types this group auto-collects (e.g. 'revenue', 'costs'). */
  accountTypes?: string[];
  /** Regex (case-insensitive) tested against the account's own name. */
  namePattern?: string;
  /** Regex tested against the account's name AND every parent/header name above it. */
  ancestorPattern?: string;
  /** Regex — accounts whose own name matches are skipped by this group's rules. */
  excludePattern?: string;
  display?: IsDisplaySign;
  /** Show each account under the group (true) or a single summarized line (false). */
  showDetail?: boolean;
  /** Keep this group visible even when hideZeroLines is enabled and no P&L accounts match (e.g. Beginning/Ending Inventory). */
  alwaysShow?: boolean;
  // ---- subtotal-only ----
  /** running = everything above (e.g. Gross Profit, Net Income); section = groups since the previous subtotal (e.g. Total Cost of Sales). */
  mode?: IsSubtotalMode;
  emphasis?: IsEmphasis;
}

export interface IncomeStatementTemplate {
  version: 1;
  /** Industry the format was seeded from. */
  industry: ClientIndustry;
  /** True once the user has edited the seeded default. */
  customized: boolean;
  hideZeroLines: boolean;
  lines: IsTemplateLine[];
  /** Manual account → group overrides (account id → group line id). */
  assignments: Record<string, string>;
  updatedAt?: string;
}

export const INDUSTRY_FORMAT_LABELS: Record<ClientIndustry, string> = {
  retail: 'Retail / Trading',
  'general-services': 'General Services',
  manufacturing: 'Manufacturing',
  construction: 'Construction / Contracting',
};

export const INDUSTRY_REPORT_TITLES: Record<ClientIndustry, string> = {
  retail: 'INCOME STATEMENT',
  'general-services': 'STATEMENT OF INCOME',
  manufacturing: 'INCOME STATEMENT',
  construction: 'STATEMENT OF INCOME',
};

export const PL_ACCOUNT_TYPES = ['revenue', 'other income', 'cost', 'costs', 'expense', 'expenses', 'other expense'];
const REV = ['revenue'];
const COST = ['cost', 'costs'];
const EXP = ['expense', 'expenses'];
const CONTRA_REVENUE = 'return|allowance|discount';

// ---- builders ---------------------------------------------------------------
const header = (id: string, label: string): IsTemplateLine => ({ id, kind: 'header', label });
const group = (
  id: string,
  label: string,
  rule: Pick<IsTemplateLine, 'accountTypes' | 'namePattern' | 'ancestorPattern' | 'excludePattern'>,
  display: IsDisplaySign,
  showDetail = true,
  alwaysShow = false
): IsTemplateLine => ({ id, kind: 'group', label, ...rule, display, showDetail, ...(alwaysShow ? { alwaysShow: true } : {}) });
const subtotal = (id: string, label: string, mode: IsSubtotalMode, emphasis: IsEmphasis = 'strong', display: IsDisplaySign = 'credit'): IsTemplateLine =>
  ({ id, kind: 'subtotal', label, mode, emphasis, display });

function revenueBlock(sectionTitle: string, revenueLabel: string, contraLabel: string, netLabel: string): IsTemplateLine[] {
  return [
    header('rev_h', sectionTitle),
    group('revenue', revenueLabel, { accountTypes: REV }, 'credit'),
    group('revenue_contra', contraLabel, { accountTypes: REV, namePattern: CONTRA_REVENUE }, 'debit'),
    subtotal('net_revenue', netLabel, 'running'),
  ];
}

function operatingAndBelowTheLine(grossLabel = 'GROSS PROFIT'): IsTemplateLine[] {
  return [
    subtotal('gross_profit', grossLabel, 'running'),
    header('opex_h', 'OPERATING EXPENSES'),
    group('selling', 'Selling and Marketing Expenses', { accountTypes: EXP, ancestorPattern: 'selling' }, 'debit'),
    group('general_admin', 'General and Administrative Expenses', { accountTypes: EXP }, 'debit'),
    subtotal('opex_total', 'TOTAL OPERATING EXPENSES', 'section', 'strong', 'debit'),
    subtotal('operating_income', 'OPERATING INCOME (LOSS)', 'running'),
    header('other_h', 'OTHER INCOME (EXPENSES)'),
    group('other_income', 'Other Income', { accountTypes: ['other income'] }, 'credit'),
    group('other_expense', 'Finance Costs and Other Expenses', { accountTypes: ['other expense'] }, 'debit'),
    subtotal('income_before_tax', 'INCOME (LOSS) BEFORE INCOME TAX', 'running'),
    group('income_tax', 'Provision for Income Tax', { accountTypes: [...EXP, 'other expense'], namePattern: 'income tax' }, 'debit', false),
    subtotal('net_income', 'NET INCOME (LOSS)', 'running', 'final'),
  ];
}

const INDUSTRY_LINES: Record<ClientIndustry, () => IsTemplateLine[]> = {
  retail: () => [
    ...revenueBlock('REVENUE', 'Sales Revenue', 'Less: Sales Returns, Allowances and Discounts', 'NET SALES'),
    header('cost_h', 'COST OF SALES'),
    group('cos_beg_inv', 'Merchandise Inventory, Beginning', { accountTypes: COST, ancestorPattern: 'beginning.*inventor|inventor.*beginning|opening.*inventor|\\bbeg\\.?\\s*inv' }, 'debit', true, true),
    group('cos_purchases', 'Purchases / Cost of Merchandise Sold', { accountTypes: COST, ancestorPattern: 'purchase|cost of goods|merchandise|inventor', excludePattern: 'freight|packag|beginning|opening|ending|closing|\\bbeg\\b|\\bend\\b' }, 'debit'),
    group('cos_freight', 'Freight-In', { accountTypes: COST, ancestorPattern: 'freight' }, 'debit'),
    group('cos_packaging', 'Packaging Supplies', { accountTypes: COST, ancestorPattern: 'packag' }, 'debit'),
    group('cos_other', 'Other Costs of Sales', { accountTypes: COST, excludePattern: 'beginning|opening|ending|closing' }, 'debit'),
    group('cos_end_inv', 'Less: Merchandise Inventory, Ending', { accountTypes: COST, ancestorPattern: 'ending.*inventor|inventor.*ending|closing.*inventor|\\bend\\.?\\s*inv' }, 'debit', true, true),
    subtotal('cost_total', 'TOTAL COST OF SALES', 'section', 'strong', 'debit'),
    ...operatingAndBelowTheLine('GROSS PROFIT'),
  ],
  'general-services': () => [
    ...revenueBlock('SERVICE REVENUE', 'Professional and Service Revenue', 'Less: Discounts, Returns and Allowances', 'NET SERVICE REVENUE'),
    header('cost_h', 'COST OF SERVICES'),
    group('cos_professional', 'Professional Fees and Subcontracted Services', { accountTypes: COST, ancestorPattern: 'professional|subcontract|outsourc' }, 'debit'),
    group('cos_supplies', 'Supplies Used', { accountTypes: COST, ancestorPattern: 'suppl' }, 'debit'),
    group('cos_depreciation', 'Service Equipment Depreciation', { accountTypes: COST, ancestorPattern: 'depreciation' }, 'debit'),
    group('cos_direct', 'Direct Service Costs', { accountTypes: COST }, 'debit'),
    subtotal('cost_total', 'TOTAL COST OF SERVICES', 'section', 'strong', 'debit'),
    ...operatingAndBelowTheLine('GROSS INCOME'),
  ],
  manufacturing: () => [
    ...revenueBlock('REVENUE', 'Manufacturing Sales Revenue', 'Less: Sales Returns, Allowances and Discounts', 'NET SALES'),
    header('cost_h', 'COST OF GOODS MANUFACTURED AND SOLD'),
    group('cogm_rm_beg', 'Raw Materials Inventory, Beginning', { accountTypes: COST, ancestorPattern: '(raw\\s*material|direct\\s*material).*\\b(beg|beginning|opening)\\b|\\b(beg|beginning|opening)\\b.*(raw\\s*material|direct\\s*material)' }, 'debit', true, true),
    group('cogm_materials', 'Direct Materials Purchases & Freight-In', { accountTypes: COST, ancestorPattern: 'direct materials?|raw materials?|purchase|freight', excludePattern: 'beginning|opening|ending|closing|\\bbeg\\b|\\bend\\b' }, 'debit'),
    group('cogm_rm_end', 'Less: Raw Materials Inventory, Ending', { accountTypes: COST, ancestorPattern: '(raw\\s*material|direct\\s*material).*\\b(end|ending|closing)\\b|\\b(end|ending|closing)\\b.*(raw\\s*material|direct\\s*material)' }, 'debit', true, true),
    group('cogm_labor', 'Direct Labor', { accountTypes: COST, ancestorPattern: '\\bdirect\\b[^,]*lab(o|ou)r' }, 'debit'),
    group('cogm_overhead', 'Factory Overhead', { accountTypes: COST, ancestorPattern: 'overhead|indirect|factory|light and water|utilit|depreciation|quality|repair' }, 'debit'),
    group('cogm_wip_beg', 'Work in Process Inventory, Beginning', { accountTypes: COST, ancestorPattern: '(work\\s*in\\s*process|wip).*\\b(beg|beginning|opening)\\b|\\b(beg|beginning|opening)\\b.*(work\\s*in\\s*process|wip)' }, 'debit', true, true),
    group('cogm_wip_end', 'Less: Work in Process Inventory, Ending', { accountTypes: COST, ancestorPattern: '(work\\s*in\\s*process|wip).*\\b(end|ending|closing)\\b|\\b(end|ending|closing)\\b.*(work\\s*in\\s*process|wip)' }, 'debit', true, true),
    group('cogm_fg_beg', 'Finished Goods Inventory, Beginning', { accountTypes: COST, ancestorPattern: '(finished\\s*goods?).*\\b(beg|beginning|opening)\\b|\\b(beg|beginning|opening)\\b.*(finished\\s*goods?)|beginning.*inventor|inventor.*beginning|opening.*inventor' }, 'debit', true, true),
    group('cogm_other', 'Other Manufacturing Costs / Inventory Adjustments', { accountTypes: COST, excludePattern: 'beginning|opening|ending|closing' }, 'debit'),
    group('cogm_fg_end', 'Less: Finished Goods Inventory, Ending', { accountTypes: COST, ancestorPattern: '(finished\\s*goods?).*\\b(end|ending|closing)\\b|\\b(end|ending|closing)\\b.*(finished\\s*goods?)|ending.*inventor|inventor.*ending|closing.*inventor' }, 'debit', true, true),
    subtotal('cost_total', 'TOTAL COST OF GOODS MANUFACTURED AND SOLD', 'section', 'strong', 'debit'),
    ...operatingAndBelowTheLine('GROSS PROFIT'),
  ],
  construction: () => [
    ...revenueBlock('CONTRACT REVENUE', 'Contract Billings, Variations and Claims', 'Less: Returns, Allowances and Adjustments', 'NET CONTRACT REVENUE'),
    header('cost_h', 'COST OF CONTRACTS'),
    group('coc_materials', 'Direct Materials', { accountTypes: COST, ancestorPattern: 'direct materials?|materials|purchase|freight' }, 'debit'),
    group('coc_labor', 'Direct Labor', { accountTypes: COST, ancestorPattern: '\\bdirect\\b[^,]*lab(o|ou)r' }, 'debit'),
    group('coc_subcontract', 'Subcontracted Works', { accountTypes: COST, ancestorPattern: 'subcontract' }, 'debit'),
    group('coc_overhead', 'Contract Overhead', { accountTypes: COST, ancestorPattern: 'overhead|indirect|insurance|bond|site|equipment|permit|light and water|utilit|depreciation|mobiliz' }, 'debit'),
    group('coc_other', 'Other Contract Costs', { accountTypes: COST }, 'debit'),
    subtotal('cost_total', 'TOTAL COST OF CONTRACTS', 'section', 'strong', 'debit'),
    ...operatingAndBelowTheLine('GROSS CONTRACT PROFIT'),
  ],
};

export function normalizeIndustry(industry?: string | null): ClientIndustry {
  return industry && industry in INDUSTRY_LINES ? (industry as ClientIndustry) : 'general-services';
}

/** Fresh, un-customized default format for an industry. */
export function getDefaultIncomeStatementTemplate(industry?: ClientIndustry | string | null): IncomeStatementTemplate {
  const key = normalizeIndustry(industry);
  return { version: 1, industry: key, customized: false, hideZeroLines: true, lines: INDUSTRY_LINES[key](), assignments: {} };
}

/**
 * Builds or updates a client's `plData` snapshot so newly created profiles (and
 * un-customized profiles whose industry changes) receive the matching industry
 * Income Statement format automatically, while preserving any user-customized
 * format unless `forceReset` is true.
 */
export function buildSeededPlData(
  client: Partial<Client>,
  options: { existing?: ProfitAndLossData; forceReset?: boolean } = {}
): ProfitAndLossData {
  const industry = normalizeIndustry(client.industry);
  const existing = options.existing ?? client.plData;
  const keepCustomLayout = !options.forceReset && Boolean(existing?.layout?.customized);
  const layout = keepCustomLayout && existing?.layout
    ? resolveIncomeStatementTemplate(existing.layout, industry)
    : getDefaultIncomeStatementTemplate(industry);

  const personName = [client.firstName, client.middleName, client.lastName]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(' ');
  const companyName =
    existing?.companyName?.trim() ||
    (client.taxpayerClassification === 'Individual'
      ? (client.tradeName || personName || client.registeredName || client.name || '')
      : (client.registeredName || client.tradeName || client.name || ''));
  const address =
    existing?.address?.trim() ||
    [client.substreet, client.street, client.barangay, client.district, client.city, client.zipCode]
      .filter(Boolean)
      .join(', ');
  const year = new Date().getFullYear();

  return {
    companyName,
    address,
    reportName: existing?.reportName?.trim() || INDUSTRY_REPORT_TITLES[industry],
    period: existing?.period || `For the year ended December 31, ${year}`,
    revenue: existing?.revenue || [],
    costOfRevenue: existing?.costOfRevenue || [],
    operatingExpenses: existing?.operatingExpenses || [],
    provisionForIncomeTax: existing?.provisionForIncomeTax || '0.00',
    layout,
  };
}

/**
 * Returns the client's saved format, or the industry default when none is
 * saved. Saved formats are sanitized so malformed JSON can never crash the
 * P&L page.
 */
export function resolveIncomeStatementTemplate(saved: unknown, industry?: ClientIndustry | string | null): IncomeStatementTemplate {
  const t = saved as Partial<IncomeStatementTemplate> | null | undefined;
  if (!t || !Array.isArray(t.lines) || t.lines.length === 0) return getDefaultIncomeStatementTemplate(industry);
  const lines = t.lines
    .filter((l): l is IsTemplateLine => !!l && typeof l.id === 'string' && ['header', 'group', 'subtotal'].includes(String(l.kind)))
    .map(l => ({ ...l, label: String(l.label ?? '') }));
  if (!lines.length) return getDefaultIncomeStatementTemplate(industry);
  const resolvedIndustry = normalizeIndustry(industry || t.industry);
  const isCustomized = Boolean(t.customized);
  return {
    version: 1,
    industry: resolvedIndustry,
    customized: isCustomized,
    hideZeroLines: t.hideZeroLines !== false,
    // Non-customized templates always inherit the latest industry default lines
    // (e.g. Beginning & Ending Inventory lines for Retail/Trading and Manufacturing).
    lines: isCustomized ? lines : INDUSTRY_LINES[resolvedIndustry](),
    assignments: t.assignments && typeof t.assignments === 'object' ? { ...t.assignments } : {},
    updatedAt: t.updatedAt,
  };
}

export function newLineId(kind: IsLineKind): string {
  return `${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function isValidPattern(p?: string): boolean {
  if (!p) return true;
  try { new RegExp(p, 'i'); return true; } catch { return false; }
}
const compile = (p?: string): RegExp | null => {
  if (!p) return null;
  try { return new RegExp(p, 'i'); } catch { return null; }
};

// ---- computation -------------------------------------------------------------
export interface IsAccountInput {
  account_id: string;
  account_name: string;
  account_type: string;
  /** Credit-positive signed amount for the current period (revenue +, expense −). */
  cur: number;
  /** Credit-positive signed amount for the comparative period. */
  prior: number;
}

export interface IsAccountRow { account_id: string; account_name: string; cur: number; prior: number; hidden: boolean }

export type IsRenderRow =
  | { kind: 'header'; id: string; label: string; hidden: boolean }
  | { kind: 'group'; id: string; label: string; display: IsDisplaySign; showDetail: boolean; accounts: IsAccountRow[]; cur: number; prior: number; hidden: boolean; synthetic?: boolean }
  | { kind: 'subtotal'; id: string; label: string; mode: IsSubtotalMode; emphasis: IsEmphasis; cur: number; prior: number; hidden: boolean; synthetic?: boolean };

export interface IsComputation {
  rows: IsRenderRow[];
  /** account id → group line id actually used (after fallbacks). */
  groupOf: Map<string, string>;
  /** account id → how it was assigned. */
  assignedBy: Map<string, 'manual' | 'rule' | 'type' | 'unmapped'>;
  unmapped: IsAccountInput[];
  netIncome: { cur: number; prior: number };
  /** Accounts considered (excludes zero-balance header/parent rows). */
  accounts: IsAccountInput[];
}

const EPS = 0.005;
const isZero = (n: number) => Math.abs(n) < EPS;
const UNMAPPED_ID = '__unmapped__';
const AUTO_NET_ID = '__auto_net_income__';

function ancestorNames(accountId: string, byId: Map<string, CoaAccount>): string[] {
  const names: string[] = [];
  let cur = byId.get(accountId);
  let guard = 0;
  while (cur && guard++ < 12) {
    names.push(String(cur.name || ''));
    cur = cur.parentId ? byId.get(String(cur.parentId)) : undefined;
  }
  return names;
}

/** Decides which group each account belongs to. */
export function assignAccounts(template: IncomeStatementTemplate, accounts: IsAccountInput[], coa: CoaAccount[] = []) {
  const byId = new Map(coa.map(a => [String(a.id), a]));
  const groups = template.lines.filter(l => l.kind === 'group');
  const groupIds = new Set(groups.map(g => g.id));
  const groupOf = new Map<string, string>();
  const assignedBy = new Map<string, 'manual' | 'rule' | 'type' | 'unmapped'>();
  const compiled = groups.map(g => ({
    g,
    types: (g.accountTypes || []).map(t => t.toLowerCase()),
    name: compile(g.namePattern),
    anc: compile(g.ancestorPattern),
    excl: compile(g.excludePattern),
    hasPattern: Boolean(g.namePattern || g.ancestorPattern),
  }));

  for (const acc of accounts) {
    const manual = template.assignments[acc.account_id];
    if (manual && groupIds.has(manual)) { groupOf.set(acc.account_id, manual); assignedBy.set(acc.account_id, 'manual'); continue; }
    const type = acc.account_type.toLowerCase();
    const chain = ancestorNames(acc.account_id, byId);
    if (!chain.length) chain.push(acc.account_name);
    const typeOk = (c: (typeof compiled)[number]) => !c.types.length || c.types.includes(type);
    // Pass 1 — specific rules (name / hierarchy patterns), in display order.
    const ruleHit = compiled.find(c => c.hasPattern && typeOk(c) && !(c.excl && c.excl.test(acc.account_name))
      && (!c.name || c.name.test(acc.account_name)) && (!c.anc || chain.some(n => c.anc!.test(n))));
    if (ruleHit) { groupOf.set(acc.account_id, ruleHit.g.id); assignedBy.set(acc.account_id, 'rule'); continue; }
    // Pass 2 — catch-all groups by account type.
    const typeHit = compiled.find(c => !c.hasPattern && c.types.length > 0 && c.types.includes(type) && !(c.excl && c.excl.test(acc.account_name)));
    if (typeHit) { groupOf.set(acc.account_id, typeHit.g.id); assignedBy.set(acc.account_id, 'type'); continue; }
    groupOf.set(acc.account_id, UNMAPPED_ID);
    assignedBy.set(acc.account_id, 'unmapped');
  }
  return { groupOf, assignedBy };
}

/**
 * Filters raw P&L balance lines to the accounts that belong on the statement:
 * drops zero-balance header/parent rollup rows (they never carry postings).
 */
export function selectStatementAccounts(accounts: IsAccountInput[], coa: CoaAccount[] = []): IsAccountInput[] {
  const parentIds = new Set(coa.map(a => a.parentId).filter(Boolean).map(String));
  const headerIds = new Set(coa.filter(a => a.isHeader).map(a => String(a.id)));
  return accounts.filter(a => {
    const rollup = parentIds.has(a.account_id) || headerIds.has(a.account_id);
    return !(rollup && isZero(a.cur) && isZero(a.prior));
  });
}

export function computeIncomeStatement(template: IncomeStatementTemplate, rawAccounts: IsAccountInput[], coa: CoaAccount[] = []): IsComputation {
  const accounts = selectStatementAccounts(rawAccounts, coa);
  const { groupOf, assignedBy } = assignAccounts(template, accounts, coa);
  const unmapped = accounts.filter(a => groupOf.get(a.account_id) === UNMAPPED_ID);

  let lines = [...template.lines];
  const last = lines[lines.length - 1];
  const endsWithRunning = last?.kind === 'subtotal' && last.mode === 'running';
  if (unmapped.length) {
    const syn: IsTemplateLine = { id: UNMAPPED_ID, kind: 'group', label: 'Other Items (Unmapped)', display: 'debit', showDetail: true };
    lines = endsWithRunning ? [...lines.slice(0, -1), syn, last] : [...lines, syn];
  }
  if (!endsWithRunning) lines.push({ id: AUTO_NET_ID, kind: 'subtotal', label: 'NET INCOME (LOSS)', mode: 'running', emphasis: 'final', display: 'credit' });

  const hide = template.hideZeroLines;
  const rows: IsRenderRow[] = [];
  let runCur = 0, runPrior = 0, secCur = 0, secPrior = 0;
  for (const l of lines) {
    if (l.kind === 'header') { rows.push({ kind: 'header', id: l.id, label: l.label, hidden: false }); continue; }
    if (l.kind === 'group') {
      const members = accounts.filter(a => groupOf.get(a.account_id) === l.id);
      const sign = l.display === 'credit' ? 1 : -1;
      const sCur = members.reduce((n, a) => n + a.cur, 0);
      const sPrior = members.reduce((n, a) => n + a.prior, 0);
      runCur += sCur; runPrior += sPrior; secCur += sCur; secPrior += sPrior;
      rows.push({
        kind: 'group', id: l.id, label: l.label, display: l.display || 'debit', showDetail: l.showDetail !== false,
        accounts: members.map(a => ({ account_id: a.account_id, account_name: a.account_name, cur: sign * a.cur, prior: sign * a.prior, hidden: hide && isZero(a.cur) && isZero(a.prior) })),
        cur: sign * sCur, prior: sign * sPrior,
        hidden: !l.alwaysShow && hide && isZero(sCur) && isZero(sPrior) && members.every(a => isZero(a.cur) && isZero(a.prior)),
        synthetic: l.id === UNMAPPED_ID,
      });
      continue;
    }
    const mode = l.mode || 'running';
    const sign = (l.display || 'credit') === 'credit' ? 1 : -1;
    const c = mode === 'running' ? runCur : sign * secCur;
    const p = mode === 'running' ? runPrior : sign * secPrior;
    const final = l.emphasis === 'final';
    rows.push({ kind: 'subtotal', id: l.id, label: l.label, mode, emphasis: l.emphasis || 'strong', cur: c, prior: p, hidden: !final && hide && isZero(c) && isZero(p), synthetic: l.id === AUTO_NET_ID });
    secCur = 0; secPrior = 0;
  }

  // Hide section headers whose entire section (until next header / running subtotal) is hidden.
  if (hide) {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].kind !== 'header') continue;
      let j = i + 1, anyVisible = false;
      while (j < rows.length && rows[j].kind !== 'header' && !(rows[j].kind === 'subtotal' && (rows[j] as any).mode === 'running')) {
        if (!rows[j].hidden) anyVisible = true;
        j++;
      }
      rows[i].hidden = !anyVisible;
    }
  }

  return { rows, groupOf, assignedBy, unmapped, netIncome: { cur: runCur, prior: runPrior }, accounts };
}

export const UNMAPPED_GROUP_ID = UNMAPPED_ID;
