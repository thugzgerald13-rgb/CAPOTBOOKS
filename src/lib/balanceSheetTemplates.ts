// ---------------------------------------------------------------------------
// Balance Sheet formats — industry defaults + user-customizable layouts
// ---------------------------------------------------------------------------
// Every client gets a default Balance Sheet (Statement of Financial Position)
// format matching the industry chosen on its profile (Retail / General Services
// / Manufacturing / Construction). Users can rename, reorder, add or delete
// sections, line groups and subtotals, toggle detail vs summary per group, and
// re-map individual COA accounts. The format is stored per client inside the
// Balance Sheet snapshot JSON (`bsData.layout`), so no schema migration is
// required.
//
// Accounting integrity guarantee:
// - Every Balance Sheet COA account (Assets, Liabilities, Equity) is assigned
//   to exactly ONE group (manual override -> pattern rule -> type rule ->
//   side-specific "Unmapped" bucket). No account is ever silently dropped.
// - Contra accounts (e.g. Accumulated Depreciation, Allowance for Doubtful
//   Accounts, Owner's Drawings) keep their true signed balances so they
//   properly reduce their parent section instead of being clipped to zero.
// - Total Assets, Total Liabilities, Total Equity (including Current Year Net
//   Income), and Total Liabilities & Equity always tie to the General Ledger
//   and Trial Balance regardless of how the user rearranges the layout.
// ---------------------------------------------------------------------------
import type { BalanceSheetData, Client, ClientIndustry, CoaAccount } from '../types';
import { INDUSTRY_FORMAT_LABELS, normalizeIndustry } from './incomeStatementTemplates';

export { INDUSTRY_FORMAT_LABELS, normalizeIndustry };

export type BsLineKind = 'header' | 'group' | 'net_income' | 'subtotal';
export type BsSide = 'assets' | 'liabilities' | 'equity';
export type BsSubtotalMode = 'section' | 'side' | 'liab_equity';
export type BsEmphasis = 'normal' | 'strong' | 'final';

export interface BsTemplateLine {
  id: string;
  kind: BsLineKind;
  label: string;
  /** Major header (level 1, e.g. ASSETS) vs subsection header (level 2, e.g. CURRENT ASSETS). */
  level?: 1 | 2;
  /** Which Balance Sheet side this group/subtotal belongs to. */
  side?: BsSide;
  // ---- group-only ----
  /** Lower-case COA account types this group auto-collects (e.g. 'asset', 'liability', 'equity'). */
  accountTypes?: string[];
  /** Regex (case-insensitive) tested against the account's own name. */
  namePattern?: string;
  /** Regex tested against the account's name AND every parent/header name above it. */
  ancestorPattern?: string;
  /** Regex — accounts whose own name matches are skipped by this group's rules. */
  excludePattern?: string;
  /** Show each account under the group (true) or a single summarized line (false). */
  showDetail?: boolean;
  // ---- subtotal-only ----
  /**
   * section = groups since previous subtotal/header (e.g. TOTAL CURRENT ASSETS);
   * side = all groups on `side` (e.g. TOTAL ASSETS, TOTAL LIABILITIES, TOTAL EQUITY);
   * liab_equity = TOTAL LIABILITIES + TOTAL EQUITY.
   */
  mode?: BsSubtotalMode;
  emphasis?: BsEmphasis;
}

export interface BalanceSheetTemplate {
  version: 1;
  /** Industry the format was seeded from. */
  industry: ClientIndustry;
  /** True once the user has edited the seeded default. */
  customized: boolean;
  hideZeroLines: boolean;
  lines: BsTemplateLine[];
  /** Manual account -> group overrides (account id -> group line id). */
  assignments: Record<string, string>;
  updatedAt?: string;
}

export const INDUSTRY_BS_REPORT_TITLES: Record<ClientIndustry, string> = {
  retail: 'STATEMENT OF FINANCIAL POSITION',
  'general-services': 'STATEMENT OF FINANCIAL POSITION',
  manufacturing: 'STATEMENT OF FINANCIAL POSITION',
  construction: 'STATEMENT OF FINANCIAL POSITION',
};

export const BS_ACCOUNT_TYPES = ['asset', 'assets', 'liability', 'liabilities', 'equity', 'equities', 'capital'];
const ASSET = ['asset', 'assets'];
const LIAB = ['liability', 'liabilities'];
const EQUITY = ['equity', 'equities', 'capital'];

export const UNMAPPED_ASSETS_ID = '__unmapped_assets__';
export const UNMAPPED_LIABILITIES_ID = '__unmapped_liabilities__';
export const UNMAPPED_EQUITY_ID = '__unmapped_equity__';

// ---- builders ---------------------------------------------------------------
const header = (id: string, label: string, level: 1 | 2 = 2, side?: BsSide): BsTemplateLine =>
  ({ id, kind: 'header', label, level, side });

const group = (
  id: string,
  label: string,
  side: BsSide,
  rule: Pick<BsTemplateLine, 'accountTypes' | 'namePattern' | 'ancestorPattern' | 'excludePattern'>,
  showDetail = true
): BsTemplateLine => ({ id, kind: 'group', label, side, ...rule, showDetail });

const netIncomeLine = (id = 'current_year_net_income', label = 'Current Year Net Income (Loss)'): BsTemplateLine =>
  ({ id, kind: 'net_income', label, side: 'equity' });

const subtotal = (
  id: string,
  label: string,
  mode: BsSubtotalMode,
  side?: BsSide,
  emphasis: BsEmphasis = 'strong'
): BsTemplateLine => ({ id, kind: 'subtotal', label, mode, side, emphasis });

function nonCurrentAssetsBlock(ppeLabel = 'Property, Plant and Equipment (Net)'): BsTemplateLine[] {
  return [
    header('nca_h', 'NON-CURRENT ASSETS', 2, 'assets'),
    group('bs_ppe', ppeLabel, 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'property, plant|plant and equipment|equipment|land\\b|building|machinery|furniture|fixture|transportation equipment|vehicle|accumulated depreciation|leasehold',
      excludePattern: 'investment property|freight-in|transportation in',
    }),
    group('bs_intangibles', 'Intangible Assets', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'intangible|software|goodwill|patent|trademark|franchise',
    }),
    group('bs_other_nca', 'Other Non-Current Assets', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'noncurrent|non-current|long-term|investment property|deferred tax asset|biological assets - long',
    }),
    subtotal('total_nca', 'TOTAL NON-CURRENT ASSETS', 'section', 'assets', 'strong'),
    subtotal('total_assets', 'TOTAL ASSETS', 'side', 'assets', 'final'),
  ];
}

function standardLiabilitiesAndEquity(options: {
  tradePayablesLabel?: string;
  extraCurrentLiab?: BsTemplateLine[];
} = {}): BsTemplateLine[] {
  const { tradePayablesLabel = 'Trade and Other Payables', extraCurrentLiab = [] } = options;
  return [
    header('le_h', 'LIABILITIES AND EQUITY', 1),
    header('cl_h', 'CURRENT LIABILITIES', 2, 'liabilities'),
    ...extraCurrentLiab,
    group('bs_taxes_payable', 'Taxes and Statutory Payables', 'liabilities', {
      accountTypes: LIAB,
      namePattern: 'vat payable|withholding|percentage tax|income tax|sss|philhealth|pag-ibig|bir|tax payable',
    }),
    group('bs_accrued', 'Accrued Expenses and Payroll Liabilities', 'liabilities', {
      accountTypes: LIAB,
      ancestorPattern: 'accrued|salaries|wages|payroll|bonus|13th month',
    }),
    group('bs_st_borrowings', 'Short-Term Borrowings and Current Lease Liabilities', 'liabilities', {
      accountTypes: LIAB,
      ancestorPattern: 'short-term|current portion|lease liabilities - current|bank overdraft|notes payable',
      excludePattern: 'long-term|non-current|noncurrent',
    }),
    group('bs_trade_payables', tradePayablesLabel, 'liabilities', {
      accountTypes: LIAB,
      excludePattern: 'noncurrent|non-current|long-term',
    }),
    subtotal('total_cl', 'TOTAL CURRENT LIABILITIES', 'section', 'liabilities', 'strong'),
    header('ncl_h', 'NON-CURRENT LIABILITIES', 2, 'liabilities'),
    group('bs_lt_borrowings', 'Long-Term Borrowings', 'liabilities', {
      accountTypes: LIAB,
      ancestorPattern: 'long-term|bonds payable|mortgage payable',
    }),
    group('bs_other_ncl', 'Lease Liabilities and Other Non-Current Liabilities', 'liabilities', {
      accountTypes: LIAB,
      ancestorPattern: 'noncurrent|non-current|deferred tax liab|retirement',
    }),
    subtotal('total_ncl', 'TOTAL NON-CURRENT LIABILITIES', 'section', 'liabilities', 'strong'),
    subtotal('total_liabilities', 'TOTAL LIABILITIES', 'side', 'liabilities', 'strong'),
    header('eq_h', 'EQUITY', 2, 'equity'),
    group('bs_capital', "Share / Owner's Capital", 'equity', {
      accountTypes: EQUITY,
      ancestorPattern: 'share capital|capital|paid-in|common stock|preferred stock',
      excludePattern: 'drawing|withdrawal|retained|earnings|prior period',
    }),
    group('bs_retained', 'Retained Earnings and Prior Period Adjustments', 'equity', {
      accountTypes: EQUITY,
      ancestorPattern: 'retained|earnings|prior period|surplus|reserve',
      excludePattern: 'drawing|withdrawal',
    }),
    group('bs_drawings', "Less: Owner's Drawings", 'equity', {
      accountTypes: EQUITY,
      ancestorPattern: 'drawing|withdrawal|dividend',
    }),
    group('bs_other_equity', 'Other Equity', 'equity', {
      accountTypes: EQUITY,
    }),
    netIncomeLine('current_year_net_income', 'Current Year Net Income (Loss)'),
    subtotal('total_equity', 'TOTAL EQUITY', 'side', 'equity', 'strong'),
    subtotal('total_liab_equity', 'TOTAL LIABILITIES AND EQUITY', 'liab_equity', undefined, 'final'),
  ];
}

const INDUSTRY_BS_LINES: Record<ClientIndustry, () => BsTemplateLine[]> = {
  retail: () => [
    header('assets_h', 'ASSETS', 1, 'assets'),
    header('ca_h', 'CURRENT ASSETS', 2, 'assets'),
    group('bs_cash', 'Cash and Cash Equivalents', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'cash|petty cash|bank',
    }),
    group('bs_receivables', 'Trade and Other Receivables (Net)', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'receivable|doubtful',
      excludePattern: 'input vat|creditable|withholding',
    }),
    group('bs_inventory', 'Merchandise Inventory', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'inventor|merchandise',
    }),
    group('bs_tax_credits', 'Input VAT and Creditable Taxes', 'assets', {
      accountTypes: ASSET,
      namePattern: 'input vat|creditable|withholding tax|tax credit',
    }),
    group('bs_other_ca', 'Prepayments, Deposits and Other Current Assets', 'assets', {
      accountTypes: ASSET,
      excludePattern: 'noncurrent|non-current|long-term|property, plant|plant and equipment|equipment|land\\b|building|machinery|furniture|fixture|transportation equipment|vehicle|accumulated depreciation|intangible|software|investment property',
    }),
    subtotal('total_ca', 'TOTAL CURRENT ASSETS', 'section', 'assets', 'strong'),
    ...nonCurrentAssetsBlock('Property, Plant and Equipment (Net)'),
    ...standardLiabilitiesAndEquity(),
  ],

  'general-services': () => [
    header('assets_h', 'ASSETS', 1, 'assets'),
    header('ca_h', 'CURRENT ASSETS', 2, 'assets'),
    group('bs_cash', 'Cash and Cash Equivalents', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'cash|petty cash|bank',
    }),
    group('bs_receivables', 'Trade and Other Receivables (Net)', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'receivable|doubtful',
      excludePattern: 'input vat|creditable|withholding',
    }),
    group('bs_tax_credits', 'Input VAT and Creditable Taxes', 'assets', {
      accountTypes: ASSET,
      namePattern: 'input vat|creditable|withholding tax|tax credit',
    }),
    group('bs_other_ca', 'Prepayments, Deposits and Other Current Assets', 'assets', {
      accountTypes: ASSET,
      excludePattern: 'noncurrent|non-current|long-term|property, plant|plant and equipment|equipment|land\\b|building|machinery|furniture|fixture|transportation equipment|vehicle|accumulated depreciation|intangible|software|investment property',
    }),
    subtotal('total_ca', 'TOTAL CURRENT ASSETS', 'section', 'assets', 'strong'),
    ...nonCurrentAssetsBlock('Property and Equipment (Net)'),
    ...standardLiabilitiesAndEquity(),
  ],

  manufacturing: () => [
    header('assets_h', 'ASSETS', 1, 'assets'),
    header('ca_h', 'CURRENT ASSETS', 2, 'assets'),
    group('bs_cash', 'Cash and Cash Equivalents', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'cash|petty cash|bank',
    }),
    group('bs_receivables', 'Trade and Other Receivables (Net)', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'receivable|doubtful',
      excludePattern: 'input vat|creditable|withholding',
    }),
    group('bs_inventory', 'Inventories (Raw Materials, WIP & Finished Goods)', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'inventor|raw material|work in process|finished good|factory suppl',
    }),
    group('bs_tax_credits', 'Input VAT and Creditable Taxes', 'assets', {
      accountTypes: ASSET,
      namePattern: 'input vat|creditable|withholding tax|tax credit',
    }),
    group('bs_other_ca', 'Prepayments, Deposits and Other Current Assets', 'assets', {
      accountTypes: ASSET,
      excludePattern: 'noncurrent|non-current|long-term|property, plant|plant and equipment|equipment|land\\b|building|machinery|furniture|fixture|transportation equipment|vehicle|accumulated depreciation|intangible|software|investment property',
    }),
    subtotal('total_ca', 'TOTAL CURRENT ASSETS', 'section', 'assets', 'strong'),
    ...nonCurrentAssetsBlock('Property, Plant and Equipment (Net)'),
    ...standardLiabilitiesAndEquity(),
  ],

  construction: () => [
    header('assets_h', 'ASSETS', 1, 'assets'),
    header('ca_h', 'CURRENT ASSETS', 2, 'assets'),
    group('bs_cash', 'Cash and Cash Equivalents', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'cash|petty cash|bank',
    }),
    group('bs_contract_assets', 'Contract Assets, Unbilled and Retention Receivables', 'assets', {
      accountTypes: ASSET,
      namePattern: 'contract asset|unbilled|retention receivable|progress billing',
    }),
    group('bs_receivables', 'Trade and Other Receivables (Net)', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'receivable|doubtful',
      excludePattern: 'input vat|creditable|withholding|contract asset|unbilled|retention',
    }),
    group('bs_inventory', 'Construction Materials Inventory', 'assets', {
      accountTypes: ASSET,
      ancestorPattern: 'inventor|construction material',
    }),
    group('bs_advances', 'Advances to Suppliers and Subcontractors', 'assets', {
      accountTypes: ASSET,
      namePattern: 'advance.*supplier|subcontractor',
    }),
    group('bs_tax_credits', 'Input VAT and Creditable Taxes', 'assets', {
      accountTypes: ASSET,
      namePattern: 'input vat|creditable|withholding tax|tax credit',
    }),
    group('bs_other_ca', 'Prepayments, Deposits and Other Current Assets', 'assets', {
      accountTypes: ASSET,
      excludePattern: 'noncurrent|non-current|long-term|property, plant|plant and equipment|equipment|land\\b|building|machinery|furniture|fixture|transportation equipment|vehicle|accumulated depreciation|intangible|software|investment property',
    }),
    subtotal('total_ca', 'TOTAL CURRENT ASSETS', 'section', 'assets', 'strong'),
    ...nonCurrentAssetsBlock('Construction Equipment, Property and Plant (Net)'),
    ...standardLiabilitiesAndEquity({
      tradePayablesLabel: 'Trade and Subcontractor Payables',
      extraCurrentLiab: [
        group('bs_contract_liab', 'Contract Liabilities, Customer Advances and Retention Payable', 'liabilities', {
          accountTypes: LIAB,
          namePattern: 'contract liab|customer advance|unearned|retention payable|mobilization',
        }),
      ],
    }),
  ],
};

/** Fresh, un-customized default Balance Sheet format for an industry. */
export function getDefaultBalanceSheetTemplate(industry?: ClientIndustry | string | null): BalanceSheetTemplate {
  const key = normalizeIndustry(industry);
  return {
    version: 1,
    industry: key,
    customized: false,
    hideZeroLines: true,
    lines: INDUSTRY_BS_LINES[key](),
    assignments: {},
  };
}

/**
 * Builds or updates a client's `bsData` snapshot so newly created profiles (and
 * un-customized profiles whose industry changes) receive the matching industry
 * Balance Sheet format automatically, while preserving any user-customized
 * format unless `forceReset` is true.
 */
export function buildSeededBsData(
  client: Partial<Client>,
  options: { existing?: BalanceSheetData; forceReset?: boolean } = {}
): BalanceSheetData {
  const industry = normalizeIndustry(client.industry);
  const existing = options.existing ?? client.bsData;
  const keepCustomLayout = !options.forceReset && Boolean(existing?.layout?.customized);
  const layout = keepCustomLayout && existing?.layout
    ? resolveBalanceSheetTemplate(existing.layout, industry)
    : getDefaultBalanceSheetTemplate(industry);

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
    reportName: existing?.reportName?.trim() || INDUSTRY_BS_REPORT_TITLES[industry],
    asOfDate: existing?.asOfDate || `As of December 31, ${year}`,
    currentYearLabel: existing?.currentYearLabel || String(year),
    priorYearLabel: existing?.priorYearLabel || String(year - 1),
    currentAssets: existing?.currentAssets || [],
    ppe: existing?.ppe || [],
    currentLiabilities: existing?.currentLiabilities || [],
    capital: existing?.capital || [],
    certifiedBy: existing?.certifiedBy || '',
    notes: existing?.notes,
    layout,
  };
}

/**
 * Returns the client's saved Balance Sheet format, or the industry default
 * when none is saved. Sanitizes malformed JSON so the page can never crash.
 */
export function resolveBalanceSheetTemplate(saved: unknown, industry?: ClientIndustry | string | null): BalanceSheetTemplate {
  const t = saved as Partial<BalanceSheetTemplate> | null | undefined;
  if (!t || !Array.isArray(t.lines) || t.lines.length === 0) return getDefaultBalanceSheetTemplate(industry);
  const lines = t.lines
    .filter((l): l is BsTemplateLine => !!l && typeof l.id === 'string' && ['header', 'group', 'net_income', 'subtotal'].includes(String(l.kind)))
    .map(l => ({ ...l, label: String(l.label ?? '') }));
  if (!lines.length) return getDefaultBalanceSheetTemplate(industry);
  return {
    version: 1,
    industry: normalizeIndustry(t.industry || industry),
    customized: Boolean(t.customized),
    hideZeroLines: t.hideZeroLines !== false,
    lines,
    assignments: t.assignments && typeof t.assignments === 'object' ? { ...t.assignments } : {},
    updatedAt: t.updatedAt,
  };
}

export function newBsLineId(kind: BsLineKind): string {
  return `bs_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function isValidBsPattern(p?: string): boolean {
  if (!p) return true;
  try { new RegExp(p, 'i'); return true; } catch { return false; }
}

const compile = (p?: string): RegExp | null => {
  if (!p) return null;
  try { return new RegExp(p, 'i'); } catch { return null; }
};

export interface BsAccountInput {
  account_id: string;
  account_name: string;
  account_type: string;
  /**
   * Presentation-signed balances:
   * - Assets: debit-positive (contra-assets like Accumulated Depreciation are negative)
   * - Liabilities & Equity: credit-positive (contra-equity like Owner's Drawings are negative)
   */
  cur: number;
  prior: number;
}

export type BsComputedRow =
  | { kind: 'header'; id: string; label: string; level: 1 | 2; side?: BsSide }
  | {
      kind: 'group';
      id: string;
      label: string;
      side: BsSide;
      showDetail: boolean;
      accounts: BsAccountInput[];
      cur: number;
      prior: number;
      unmapped?: boolean;
    }
  | { kind: 'net_income'; id: string; label: string; side: 'equity'; cur: number; prior: number }
  | {
      kind: 'subtotal';
      id: string;
      label: string;
      mode: BsSubtotalMode;
      side?: BsSide;
      emphasis: BsEmphasis;
      cur: number;
      prior: number;
    };

export interface BsComputation {
  rows: BsComputedRow[];
  /** Filtered Balance Sheet accounts. */
  accounts: BsAccountInput[];
  /** Effective group ID assigned to each BS account. */
  groupOf: Map<string, string>;
  /** Accounts that fell into an Unmapped bucket. */
  unmapped: BsAccountInput[];
  totals: {
    assetsCur: number;
    assetsPrior: number;
    liabilitiesCur: number;
    liabilitiesPrior: number;
    equityCur: number;
    equityPrior: number;
    netIncomeCur: number;
    netIncomePrior: number;
    liabEquityCur: number;
    liabEquityPrior: number;
  };
}

export function inferSideFromType(accountType: string): BsSide | null {
  const t = String(accountType || '').trim().toLowerCase();
  if (ASSET.includes(t)) return 'assets';
  if (LIAB.includes(t)) return 'liabilities';
  if (EQUITY.includes(t)) return 'equity';
  return null;
}

function buildAncestorPath(accountId: string, coaMap: Map<string, CoaAccount>, fallbackName: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let cur: CoaAccount | undefined = coaMap.get(accountId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.name) names.push(cur.name);
    cur = cur.parentId ? coaMap.get(cur.parentId) : undefined;
  }
  if (!names.length && fallbackName) names.push(fallbackName);
  return names.join(' / ');
}

/**
 * Assigns every Balance Sheet account to exactly one group and evaluates all
 * section, side, and Liabilities & Equity subtotals.
 */
export function computeBalanceSheet(
  template: BalanceSheetTemplate,
  rawAccounts: BsAccountInput[],
  coa: CoaAccount[],
  netIncome: { cur: number; prior: number }
): BsComputation {
  const bsAccounts = rawAccounts.filter(a => inferSideFromType(a.account_type) !== null);
  const coaMap = new Map(coa.map(a => [String(a.id), a]));

  const groups = template.lines.filter(l => l.kind === 'group');
  const groupById = new Map(groups.map(g => [g.id, g]));

  // Compile patterns once per render
  const compiled = groups.map(g => ({
    g,
    types: new Set((g.accountTypes || []).map(t => t.toLowerCase())),
    nameRe: compile(g.namePattern),
    ancRe: compile(g.ancestorPattern),
    excRe: compile(g.excludePattern),
    hasPattern: Boolean(g.namePattern || g.ancestorPattern),
  }));

  // Evaluate specific pattern rules first, then broad catch-all groups
  const orderedRules = [
    ...compiled.filter(r => r.hasPattern),
    ...compiled.filter(r => !r.hasPattern),
  ];

  const groupMembers = new Map<string, BsAccountInput[]>();
  for (const g of groups) groupMembers.set(g.id, []);
  const unmappedBySide: Record<BsSide, BsAccountInput[]> = { assets: [], liabilities: [], equity: [] };
  const groupOf = new Map<string, string>();
  const unmapped: BsAccountInput[] = [];

  for (const acct of bsAccounts) {
    const manualId = template.assignments[acct.account_id];
    if (manualId && groupById.has(manualId)) {
      groupMembers.get(manualId)!.push(acct);
      groupOf.set(acct.account_id, manualId);
      continue;
    }

    const acctType = (acct.account_type || '').toLowerCase();
    const acctName = acct.account_name || '';
    const ancestorPath = buildAncestorPath(acct.account_id, coaMap, acctName);

    let matchedId: string | null = null;
    for (const rule of orderedRules) {
      if (rule.types.size > 0 && !rule.types.has(acctType)) continue;
      if (rule.types.size === 0 && !rule.hasPattern) continue;
      if (rule.excRe && (rule.excRe.test(acctName) || rule.excRe.test(ancestorPath))) continue;
      if (rule.nameRe && !rule.nameRe.test(acctName)) continue;
      if (rule.ancRe && !rule.ancRe.test(ancestorPath)) continue;
      matchedId = rule.g.id;
      break;
    }

    if (matchedId) {
      groupMembers.get(matchedId)!.push(acct);
      groupOf.set(acct.account_id, matchedId);
    } else {
      const side = inferSideFromType(acct.account_type) || 'assets';
      unmappedBySide[side].push(acct);
      const bucketId =
        side === 'assets' ? UNMAPPED_ASSETS_ID : side === 'liabilities' ? UNMAPPED_LIABILITIES_ID : UNMAPPED_EQUITY_ID;
      groupOf.set(acct.account_id, bucketId);
      unmapped.push(acct);
    }
  }

  // Compute side totals across all mapped groups + unmapped buckets
  const sideTotals: Record<BsSide, { cur: number; prior: number }> = {
    assets: { cur: 0, prior: 0 },
    liabilities: { cur: 0, prior: 0 },
    equity: { cur: 0, prior: 0 },
  };

  for (const g of groups) {
    const members = groupMembers.get(g.id) || [];
    const side: BsSide = g.side || 'assets';
    for (const a of members) {
      sideTotals[side].cur += a.cur;
      sideTotals[side].prior += a.prior;
    }
  }
  for (const side of ['assets', 'liabilities', 'equity'] as BsSide[]) {
    for (const a of unmappedBySide[side]) {
      sideTotals[side].cur += a.cur;
      sideTotals[side].prior += a.prior;
    }
  }

  // Net income is always part of Equity
  sideTotals.equity.cur += netIncome.cur;
  sideTotals.equity.prior += netIncome.prior;

  const hasExplicitNetIncome = template.lines.some(l => l.kind === 'net_income');

  // Build rows in template order, inserting any side-specific unmapped bucket right before its side's total
  const rows: BsComputedRow[] = [];
  let sectionCur = 0;
  let sectionPrior = 0;
  const emittedUnmapped = new Set<BsSide>();
  let emittedNetIncome = false;

  const pushUnmappedForSide = (side: BsSide) => {
    if (emittedUnmapped.has(side)) return;
    const list = unmappedBySide[side];
    if (!list.length) return;
    emittedUnmapped.add(side);
    const cur = list.reduce((s, a) => s + a.cur, 0);
    const prior = list.reduce((s, a) => s + a.prior, 0);
    const id = side === 'assets' ? UNMAPPED_ASSETS_ID : side === 'liabilities' ? UNMAPPED_LIABILITIES_ID : UNMAPPED_EQUITY_ID;
    const label = side === 'assets' ? 'Other Assets (Unmapped)' : side === 'liabilities' ? 'Other Liabilities (Unmapped)' : 'Other Equity (Unmapped)';
    rows.push({ kind: 'group', id, label, side, showDetail: true, accounts: list, cur, prior, unmapped: true });
    sectionCur += cur;
    sectionPrior += prior;
  };

  for (const line of template.lines) {
    if (line.kind === 'header') {
      sectionCur = 0;
      sectionPrior = 0;
      rows.push({ kind: 'header', id: line.id, label: line.label, level: line.level || 2, side: line.side });
    } else if (line.kind === 'group') {
      const members = groupMembers.get(line.id) || [];
      const cur = members.reduce((s, a) => s + a.cur, 0);
      const prior = members.reduce((s, a) => s + a.prior, 0);
      sectionCur += cur;
      sectionPrior += prior;
      rows.push({
        kind: 'group',
        id: line.id,
        label: line.label,
        side: line.side || 'assets',
        showDetail: line.showDetail !== false,
        accounts: members,
        cur,
        prior,
      });
    } else if (line.kind === 'net_income') {
      emittedNetIncome = true;
      sectionCur += netIncome.cur;
      sectionPrior += netIncome.prior;
      rows.push({
        kind: 'net_income',
        id: line.id,
        label: line.label || 'Current Year Net Income (Loss)',
        side: 'equity',
        cur: netIncome.cur,
        prior: netIncome.prior,
      });
    } else if (line.kind === 'subtotal') {
      const mode: BsSubtotalMode = line.mode || 'section';
      const side = line.side;
      if (mode === 'side' && side) {
        pushUnmappedForSide(side);
        if (side === 'equity' && !emittedNetIncome && !hasExplicitNetIncome) {
          emittedNetIncome = true;
          rows.push({
            kind: 'net_income',
            id: 'current_year_net_income',
            label: 'Current Year Net Income (Loss)',
            side: 'equity',
            cur: netIncome.cur,
            prior: netIncome.prior,
          });
        }
      }
      if (mode === 'liab_equity') {
        pushUnmappedForSide('liabilities');
        pushUnmappedForSide('equity');
        if (!emittedNetIncome && !hasExplicitNetIncome) {
          emittedNetIncome = true;
          rows.push({
            kind: 'net_income',
            id: 'current_year_net_income',
            label: 'Current Year Net Income (Loss)',
            side: 'equity',
            cur: netIncome.cur,
            prior: netIncome.prior,
          });
        }
      }

      let cur = sectionCur;
      let prior = sectionPrior;
      if (mode === 'side' && side) {
        cur = sideTotals[side].cur;
        prior = sideTotals[side].prior;
      } else if (mode === 'liab_equity') {
        cur = sideTotals.liabilities.cur + sideTotals.equity.cur;
        prior = sideTotals.liabilities.prior + sideTotals.equity.prior;
      }

      rows.push({
        kind: 'subtotal',
        id: line.id,
        label: line.label,
        mode,
        side,
        emphasis: line.emphasis || 'strong',
        cur,
        prior,
      });
      sectionCur = 0;
      sectionPrior = 0;
    }
  }

  // Emit any remaining unmapped buckets if the user removed the side subtotal
  for (const side of ['assets', 'liabilities', 'equity'] as BsSide[]) {
    pushUnmappedForSide(side);
  }

  return {
    rows,
    accounts: bsAccounts,
    groupOf,
    unmapped,
    totals: {
      assetsCur: sideTotals.assets.cur,
      assetsPrior: sideTotals.assets.prior,
      liabilitiesCur: sideTotals.liabilities.cur,
      liabilitiesPrior: sideTotals.liabilities.prior,
      equityCur: sideTotals.equity.cur,
      equityPrior: sideTotals.equity.prior,
      netIncomeCur: netIncome.cur,
      netIncomePrior: netIncome.prior,
      liabEquityCur: sideTotals.liabilities.cur + sideTotals.equity.cur,
      liabEquityPrior: sideTotals.liabilities.prior + sideTotals.equity.prior,
    },
  };
}
