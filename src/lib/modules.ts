// modules.ts — ERP-style module catalog, Accountant-First bundles, and pricing (pure, no I/O).
//
// MODEL (Accountant-First, Zero Channel Conflict):
//   - Business Owner accounts: strictly 1 business workspace (Free, Trial, or Paid).
//     Operational modules only (Books, Reports, Billing, Inventory, Team & Payroll).
//     BIR Tax & Compliance stays exclusive to Accountant / Bookkeeper accounts.
//   - Accountant / Bookkeeper accounts: multi-client Practice tiers (10 / 30 / Unlimited
//     client workspaces) with all 6 modules including BIR Tax & Compliance.
//   - Free Core: 1 workspace, up to 30 transactions/month, COA & view-only History.

export type ModuleId = 'accounting_books' | 'reports' | 'billing' | 'compliance' | 'inventory' | 'team';
export type ModuleKey = 'core' | ModuleId;
export type BillingCycle = 'monthly' | 'annual';

export const FREE_TIER_MONTHLY_TX_LIMIT = 30;
export const BUSINESS_MAX_WORKSPACES = 1;
export const DEFAULT_PAID_STORAGE_GB = 2;

export const STORAGE_ADDON_PACK = {
  id: 'storage_10gb',
  label: 'High-Volume Storage Pack (+10 GB)',
  tagline: 'Extra receipt & document storage for high-volume businesses (500+ purchases & sales/mo)',
  monthly: 299,
  addedGb: 10,
} as const;

export interface ModuleDef {
  id: ModuleId;
  label: string;
  tagline: string;
  includes: string[];
  monthly: number; // PHP, a la carte
  accountantOnly?: boolean;
}

export const PAID_MODULES: ModuleDef[] = [
  {
    id: 'accounting_books',
    label: 'Accounting Books & Ledgers',
    tagline: 'Formal books, journals and ledger balances',
    includes: [
      'General Journal & Special Journals (Sales, Purchase, Cash)',
      'General Ledger, Accounts Receivable & Accounts Payable Ledgers',
      'A/R & A/P Aging Reports & Trial Balance',
      'Bank Reconciliation (CSV/OFX) & Journal Vouchers',
      'Receipt attachments & Excel/CSV book exports',
    ],
    monthly: 349,
  },
  {
    id: 'reports',
    label: 'Financial Reports',
    tagline: 'Management financial statements and depreciation schedules',
    includes: ['Balance Sheet', 'Profit & Loss', 'Cash Flow', 'Asset Lapsing'],
    monthly: 249,
  },
  {
    id: 'billing',
    label: 'Billing & Invoices',
    tagline: 'Invoice customers and track receivables',
    includes: ['Customer invoices', 'Branded invoice PDFs', 'Receivables tracking'],
    monthly: 249,
  },
  {
    id: 'compliance',
    label: 'Tax & Compliance (Accountant Exclusive)',
    tagline: 'BIR forms, RELIEF, Alphalist 1604-C/2316, and Audited Financial Statements (AFS)',
    includes: [
      'eBIRForms (1601, 2550, 1701, 1702…)',
      'RELIEF (SLSP) & Annual Alphalist 1604-C/E/F + 2316 (Annual plan)',
      'Audited Financial Statements (AFS) drafts & schedules (Annual plan)',
      'EIS Center & Compliance Tracker',
      'Multi-client firm compliance workflows',
    ],
    monthly: 499,
    accountantOnly: true,
  },
  {
    id: 'inventory',
    label: 'Inventory',
    tagline: 'Stock tracking and cost of goods sold',
    includes: ['Stock items & quantities', 'COGS valuation'],
    monthly: 349,
  },
  {
    id: 'team',
    label: 'Team & Payroll',
    tagline: 'Payroll, statutory remittances, and staff access controls',
    includes: [
      'Payroll & statutory remittances (SSS, PhilHealth, Pag-IBIG, WHT)',
      'Team members & invites',
      'Role-based permissions & audit controls',
    ],
    monthly: 499,
  },
];

export const ALL_PAID_MODULE_IDS: ModuleId[] = PAID_MODULES.map((m) => m.id);

export const CORE_MODULE = {
  label: 'Free Core',
  tagline: `Always free — 1 workspace, up to ${FREE_TIER_MONTHLY_TX_LIMIT} transactions/month & COA`,
  includes: [
    '1 business workspace',
    `Up to ${FREE_TIER_MONTHLY_TX_LIMIT} Income & Purchases entries per month (upgrade for unlimited)`,
    'Transaction History view & search (upgrade for receipt attachments & Excel/CSV exports)',
    'Chart of Accounts (create and manage accounts)',
  ],
};

export function isAccountantRole(userRole: string | null | undefined): boolean {
  const r = String(userRole || '').toLowerCase();
  return r === 'accountant' || r === 'bookkeeper' || r === 'accounting_firm';
}

export function isModuleAvailableForRole(id: ModuleId, userRole: string | null | undefined, isAdmin = false): boolean {
  if (isAdmin) return true;
  const mod = getModule(id);
  if (mod.accountantOnly && !isAccountantRole(userRole)) return false;
  return true;
}

export function getModule(id: ModuleId): ModuleDef {
  return PAID_MODULES.find((m) => m.id === id)!;
}
export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === 'string' && (ALL_PAID_MODULE_IDS as string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Bundles — Separated cleanly by role (Business = 1 workspace; Practice = tiered
// client capacity with all 6 modules including Accountant-exclusive Compliance).
// ---------------------------------------------------------------------------
export interface BundleDef {
  id: string;
  label: string;
  tagline: string;
  modules: ModuleId[];
  monthly: number;
  audience: 'owner' | 'accountant';
  /** Maximum client workspaces included. `null` means unlimited. */
  maxWorkspaces: number | null;
  /** Included receipt/file storage quota in GB. */
  storageGb: number;
}

export const BUNDLES: BundleDef[] = [
  // ---- Business Owner Tiers (Strictly 1 business workspace; operational modules only) ----
  {
    id: 'essentials',
    label: 'Business Essentials',
    tagline: 'Unlimited transactions · Books, reports & invoicing (1 business)',
    modules: ['accounting_books', 'reports', 'billing'],
    monthly: 699,
    audience: 'owner',
    maxWorkspaces: 1,
    storageGb: 2,
  },
  {
    id: 'retail',
    label: 'Retail & Trading',
    tagline: 'Unlimited transactions · Essentials + inventory & COGS (1 business)',
    modules: ['accounting_books', 'reports', 'billing', 'inventory'],
    monthly: 949,
    audience: 'owner',
    maxWorkspaces: 1,
    storageGb: 2,
  },
  {
    id: 'business_pro',
    label: 'Business Pro',
    tagline: 'Unlimited transactions · Full operations + Team & Payroll (1 business)',
    modules: ['accounting_books', 'reports', 'billing', 'inventory', 'team'],
    monthly: 1299,
    audience: 'owner',
    maxWorkspaces: 1,
    storageGb: 2,
  },

  // ---- Accounting Firm & Bookkeeper Tiers (All 6 modules + multi-client capacity) ----
  {
    id: 'practice_starter',
    label: 'Practice Starter',
    tagline: 'All 6 modules + BIR compliance · Up to 10 clients · Unlimited tx',
    modules: ['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance'],
    monthly: 1999,
    audience: 'accountant',
    maxWorkspaces: 10,
    storageGb: 10,
  },
  {
    id: 'practice_pro',
    label: 'Practice Pro',
    tagline: 'All 6 modules + BIR compliance · Up to 30 clients · Unlimited tx',
    modules: ['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance'],
    monthly: 3499,
    audience: 'accountant',
    maxWorkspaces: 30,
    storageGb: 25,
  },
  {
    id: 'firm_unlimited',
    label: 'Firm Unlimited',
    tagline: 'All 6 modules + BIR compliance · Unlimited clients & transactions',
    modules: ['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance'],
    monthly: 5499,
    audience: 'accountant',
    maxWorkspaces: null,
    storageGb: 50,
  },
];

export function bundlesForRole(userRole: string | null | undefined, isAdmin = false): BundleDef[] {
  if (isAdmin) return BUNDLES;
  const targetAudience = isAccountantRole(userRole) ? 'accountant' : 'owner';
  return BUNDLES.filter((b) => b.audience === targetAudience);
}

export function recommendedBundleId(userRole: string | null | undefined): string {
  return isAccountantRole(userRole) ? 'practice_pro' : 'essentials';
}

export interface TaxpayerFeatureProfile {
  taxpayerClassification?: string | null;
  taxpayerSubClassification?: string | null;
  vatRegistrationType?: string | null;
  incomeTaxRegime?: string | null;
  deductionMethod?: string | null;
  percentageTaxRate?: number | null;
  taxpayerTier?: string | null;
  industry?: string | null;
  category?: string | null;
  hasEmployees?: boolean | null;
  isTopWithholdingAgent?: boolean | null;
}

const NON_INVENTORY_SUBTYPES = new Set(['professional', 'gpp']);

export function isModuleApplicableForProfile(
  id: ModuleId,
  userRole: string | null | undefined,
  profile?: TaxpayerFeatureProfile | null,
  isAdmin = false,
): { applicable: boolean; reason?: string } {
  if (!isModuleAvailableForRole(id, userRole, isAdmin)) {
    return { applicable: false, reason: 'Exclusive to Accountant & Bookkeeper accounts.' };
  }
  if (isAdmin) return { applicable: true };
  if (!isAccountantRole(userRole) && profile) {
    const sub = String(profile.taxpayerSubClassification || '').trim().toLowerCase();
    const ind = String(profile.industry || '').trim().toLowerCase();
    if (id === 'inventory' && (ind === 'general-services' || NON_INVENTORY_SUBTYPES.has(sub))) {
      return {
        applicable: false,
        reason: 'Not needed for General Services / Professional / GPP profiles. Switch Industry to Retail, Manufacturing, or Construction in Business Profile to enable Inventory.',
      };
    }
  }
  return { applicable: true };
}

export function getProfileAdaptedModule(
  id: ModuleId,
  profile?: TaxpayerFeatureProfile | null,
  userRole?: string | null,
): ModuleDef {
  const base = getModule(id);
  const adapted: ModuleDef = { ...base, includes: [...base.includes] };
  if (isAccountantRole(userRole) || !profile) return adapted;

  const cls = String(profile.taxpayerClassification || '').trim().toLowerCase();
  const sub = String(profile.taxpayerSubClassification || '').trim().toLowerCase();
  const vat = String(profile.vatRegistrationType || 'vat').trim().toLowerCase();
  const regime = String(profile.incomeTaxRegime || '').trim().toLowerCase();
  const category = String(profile.category || 'private').trim().toLowerCase();
  const isVatSide = (vat === 'vat' || vat === 'zero-rated') && regime !== '8_percent_flat';

  if (id === 'accounting_books') {
    adapted.includes = [
      isVatSide
        ? 'Summary Lists of Sales & Purchases (SLS / SLP)'
        : 'Non-VAT Sales & Purchase Journals, CRJ & CDJ (no VAT SLSP needed)',
      'General Journal, General Ledger & Subsidiary Ledger',
      'A/R & A/P Aging Reports & Trial Balance',
      'Bank Reconciliation (CSV/OFX) & Journal Vouchers',
      ...(category === 'government' ? ['Government GMP Withholding (5% VAT / EWT) tracking'] : []),
      'Receipt attachments & Excel/CSV book exports',
    ];
  } else if (id === 'reports') {
    const showSecAfs = cls === 'non-individual' && sub !== 'cooperative' && regime !== '8_percent_flat';
    const hideAssetLapsing = cls === 'individual' && (regime === '8_percent_flat' || regime === 'graduated_osd');
    adapted.includes = [
      'Balance Sheet',
      'Profit & Loss',
      'Cash Flow',
      ...(!hideAssetLapsing ? ['Asset Lapsing'] : []),
      ...(showSecAfs ? ['SEC AFS drafts (Annual plan)'] : []),
    ];
  } else if (id === 'billing') {
    adapted.includes = [
      isVatSide
        ? 'VATable / Zero-Rated / Exempt BIR-compliant invoices'
        : 'BIR EOPT Non-VAT / Exempt compliant invoices',
      'Branded invoice PDFs',
      'Receivables tracking',
      ...(category === 'government' ? ['Government GMP withholding billing support'] : []),
    ];
  } else if (id === 'team' && profile.hasEmployees === false) {
    adapted.label = 'Team & Staff Access (Payroll Ready)';
    adapted.tagline = 'Staff logins, granular role permissions & payroll when ready';
    adapted.includes = [
      'Team members & managed staff logins',
      'Role-based permissions & audit controls',
      'Payroll & 1601-C/2316 auto-unlock when "With Employees" is enabled',
    ];
  }

  return adapted;
}

export function bundlesForProfile(
  userRole: string | null | undefined,
  profile?: TaxpayerFeatureProfile | null,
  isAdmin = false,
  activePaidModules?: Partial<Record<ModuleId, unknown>>,
): BundleDef[] {
  const roleBundles = bundlesForRole(userRole, isAdmin);
  if (isAdmin || isAccountantRole(userRole) || !profile) return roleBundles;
  const invApplicable = isModuleApplicableForProfile('inventory', userRole, profile, isAdmin).applicable;
  if (invApplicable || Boolean(activePaidModules?.inventory)) return roleBundles;
  return roleBundles.filter((b) => b.id !== 'retail');
}

export function recommendedBundleForProfile(
  userRole: string | null | undefined,
  profile?: TaxpayerFeatureProfile | null,
): string {
  if (isAccountantRole(userRole)) return 'practice_pro';
  const tier = normalizeEoptSizeTier(profile?.taxpayerTier);
  if (profile?.hasEmployees === true || tier === 'medium' || tier === 'large') return 'business_pro';
  const ind = String(profile?.industry || '').trim().toLowerCase();
  if (
    isModuleApplicableForProfile('inventory', userRole, profile, false).applicable &&
    ['retail', 'manufacturing', 'construction'].includes(ind)
  ) {
    return 'retail';
  }
  return 'essentials';
}

export function cheapestBundleForModule(
  moduleId: ModuleId,
  userRole?: string | null,
  profile?: TaxpayerFeatureProfile | null,
  isAdmin = false,
  activePaidModules?: Partial<Record<ModuleId, unknown>>,
): BundleDef | null {
  const candidates = bundlesForProfile(userRole, profile, isAdmin, activePaidModules)
    .filter((b) => b.modules.includes(moduleId))
    .sort((a, b) => a.monthly - b.monthly);
  return candidates[0] || null;
}

// ---------------------------------------------------------------------------
// Trial + billing cycle
// ---------------------------------------------------------------------------
// MUST match the interval in scripts/subscription_hardening.sql (get_my_entitlements).
export const TRIAL_DAYS = { owner: 14, accountant: 14 } as const;
export function trialDaysForRole(userRole: string | null | undefined): number {
  return isAccountantRole(userRole) ? TRIAL_DAYS.accountant : TRIAL_DAYS.owner;
}

/** Annual billing pays for 10 months and covers 12 (2 months free). */
export const ANNUAL_MONTHS_CHARGED = 10;
export function cycleDays(cycle: BillingCycle): number {
  return cycle === 'annual' ? 365 : 30;
}

// ---------------------------------------------------------------------------
// Taxpayer-category pricing for Business workspaces. MUST mirror the SQL helper
// `owner_price_multiplier()` in scripts/security_and_loophole_hardening.sql.
// Category = account owner's PRIMARY (oldest) workspace classification + VAT status.
// Unknown/blank classification => 1.0 (standard price).
// ---------------------------------------------------------------------------
export type TaxpayerPriceCategory =
  | 'individual_nonvat' | 'individual_vat' | 'nonindividual_nonvat' | 'nonindividual_vat' | 'standard';

export const TAXPAYER_PRICE_MULTIPLIERS: Record<TaxpayerPriceCategory, number> = {
  individual_nonvat: 0.8,
  individual_vat: 1.0,
  nonindividual_nonvat: 1.0,
  nonindividual_vat: 1.2,
  standard: 1.0,
};

export type EoptSizeTierKey = 'micro' | 'small' | 'medium' | 'large';

export const EOPT_SIZE_TIER_MULTIPLIERS: Record<EoptSizeTierKey, number> = {
  micro: 1.0,
  small: 1.15,
  medium: 1.4,
  large: 1.75,
};

export const EOPT_SIZE_TIER_LABELS: Record<EoptSizeTierKey, string> = {
  micro: 'EOPT Micro (< ₱3M)',
  small: 'EOPT Small (₱3M–₱20M)',
  medium: 'EOPT Medium (₱20M–₱1B)',
  large: 'EOPT Large (≥ ₱1B)',
};

export const TAXPAYER_PRICE_LABELS: Record<TaxpayerPriceCategory, string> = {
  individual_nonvat: 'Individual · Non-VAT',
  individual_vat: 'Individual · VAT',
  nonindividual_nonvat: 'Non-Individual · Non-VAT',
  nonindividual_vat: 'Non-Individual · VAT',
  standard: 'Standard',
};

export const MIN_TAXPAYER_PRICE_MULTIPLIER = 0.8;

export function normalizeEoptSizeTier(tier?: string | null): EoptSizeTierKey {
  const t = String(tier || '').trim().toLowerCase();
  if (t === 'small' || t === 'medium' || t === 'large') return t;
  return 'micro';
}

export function eoptTierPriceMultiplier(tier?: string | null): number {
  return EOPT_SIZE_TIER_MULTIPLIERS[normalizeEoptSizeTier(tier)];
}

export function taxpayerPriceCategory(
  classification?: string | null,
  vatRegistrationType?: string | null,
): TaxpayerPriceCategory {
  const c = String(classification || '').trim().toLowerCase();
  if (c !== 'individual' && c !== 'non-individual') return 'standard';
  const v = String(vatRegistrationType || 'vat').trim().toLowerCase();
  const isVat = v === 'vat' || v === 'zero-rated';
  if (c === 'individual') return isVat ? 'individual_vat' : 'individual_nonvat';
  return isVat ? 'nonindividual_vat' : 'nonindividual_nonvat';
}

export function taxpayerPriceMultiplier(
  classification?: string | null,
  vatRegistrationType?: string | null,
  taxpayerTier?: string | null,
): number {
  const base = TAXPAYER_PRICE_MULTIPLIERS[taxpayerPriceCategory(classification, vatRegistrationType)];
  const tierMult = eoptTierPriceMultiplier(taxpayerTier);
  return Math.round(base * tierMult * 10000) / 10000;
}

export function matrixPriceMultiplier(profile?: TaxpayerFeatureProfile | null): number {
  if (!profile) return 1;
  return taxpayerPriceMultiplier(
    profile.taxpayerClassification,
    profile.vatRegistrationType,
    profile.taxpayerTier,
  );
}

export function getMatrixVisibleModulesForBundle(
  bundle: BundleDef,
  profile?: TaxpayerFeatureProfile | null,
  userRole?: string | null,
  isAdmin = false,
): ModuleId[] {
  if (isAdmin || isAccountantRole(userRole) || !profile) return bundle.modules;
  return bundle.modules.filter((m) => isModuleApplicableForProfile(m, userRole, profile, isAdmin).applicable);
}

export function scaleMonthlyPrice(monthly: number, multiplier: number): number {
  return multiplier === 1 ? monthly : Math.round(monthly * multiplier);
}

// ---------------------------------------------------------------------------
// Quote: cheapest way to buy a selection (a la carte vs. role-eligible bundle).
// ---------------------------------------------------------------------------
export interface Quote {
  modules: ModuleId[];
  cycle: BillingCycle;
  monthlyEquivalent: number; // price per month before the annual discount
  total: number; // amount to pay now
  alaCarteMonthly: number;
  savingsMonthly: number;
  bundleId: string | null; // bundle applied, if any
}

export function quote(
  selection: ModuleId[],
  cycle: BillingCycle = 'monthly',
  userRole?: string | null,
  priceMultiplier = 1,
): Quote {
  // Reports and tax/compliance workflows depend on the underlying accounting books.
  const selected = new Set<ModuleId>(selection);
  if (selected.has('reports') || selected.has('compliance')) selected.add('accounting_books');
  const modules = ALL_PAID_MODULE_IDS.filter((id) => selected.has(id));
  const sum = (ids: ModuleId[]) => ids.reduce((acc, id) => acc + getModule(id).monthly, 0);
  const alaCarteMonthly = sum(modules);

  // Only match bundles for the caller's audience so Business Owners never collide
  // into Accountant Practice tiers.
  const eligibleBundles = userRole ? bundlesForRole(userRole) : BUNDLES.filter((b) => b.audience === 'owner');

  let best = { monthly: alaCarteMonthly, bundleId: null as string | null };
  for (const b of eligibleBundles) {
    if (!b.modules.every((m) => modules.includes(m))) continue;
    const rest = modules.filter((m) => !b.modules.includes(m));
    const monthly = b.monthly + sum(rest);
    if (monthly < best.monthly) best = { monthly, bundleId: b.id };
  }

  // Taxpayer-category pricing applies to Business (owner) pricing only, never Practice/Accountant.
  const mult = isAccountantRole(userRole) ? 1 : priceMultiplier;
  const bestMonthly = scaleMonthlyPrice(best.monthly, mult);
  const alaCarteScaled = scaleMonthlyPrice(alaCarteMonthly, mult);
  const total = cycle === 'annual' ? bestMonthly * ANNUAL_MONTHS_CHARGED : bestMonthly;
  return {
    modules,
    cycle,
    monthlyEquivalent: bestMonthly,
    total,
    alaCarteMonthly: alaCarteScaled,
    savingsMonthly: Math.max(0, alaCarteScaled - bestMonthly),
    bundleId: best.bundleId,
  };
}

/** What gets written to payment_requests and shown in the payment modal. */
export interface PaymentOrder {
  label: string;
  modules: ModuleId[];
  cycle: BillingCycle;
  amount: number;
  bundleId: string | null;
}

/** Build an exact PaymentOrder directly from a chosen bundle (preserves client-tier pricing). */
/** Build a PaymentOrder for the +10 GB High-Volume Storage Pack add-on. */
export function orderFromStoragePack(cycle: BillingCycle): PaymentOrder {
  const total = cycle === 'annual' ? STORAGE_ADDON_PACK.monthly * ANNUAL_MONTHS_CHARGED : STORAGE_ADDON_PACK.monthly;
  return {
    label: STORAGE_ADDON_PACK.label,
    modules: [],
    cycle,
    amount: total,
    bundleId: STORAGE_ADDON_PACK.id,
  };
}

export function orderFromBundle(bundle: BundleDef, cycle: BillingCycle, priceMultiplier = 1): PaymentOrder {
  const monthly = bundle.audience === 'owner' ? scaleMonthlyPrice(bundle.monthly, priceMultiplier) : bundle.monthly;
  const total = cycle === 'annual' ? monthly * ANNUAL_MONTHS_CHARGED : monthly;
  return {
    label: bundle.label,
    modules: [...bundle.modules],
    cycle,
    amount: total,
    bundleId: bundle.id,
  };
}

export function orderFromSelection(
  selection: ModuleId[],
  cycle: BillingCycle,
  userRole?: string | null,
  priceMultiplier = 1,
): PaymentOrder {
  const q = quote(selection, cycle, userRole, priceMultiplier);
  const bundle = q.bundleId ? BUNDLES.find((b) => b.id === q.bundleId) : null;
  const exactBundle = bundle && bundle.modules.length === q.modules.length;
  const label = exactBundle
    ? bundle!.label
    : q.modules.map((m) => getModule(m).label).join(' + ') || 'Modules';
  return { label, modules: q.modules, cycle, amount: q.total, bundleId: q.bundleId };
}

// ---------------------------------------------------------------------------
// Route -> module. Anything not listed here is Core (never locked).
// ---------------------------------------------------------------------------
const ROUTE_MODULES: [RegExp, ModuleId][] = [
  [/^\/(journal-voucher|journal|ledger|ar-ledger|ap-ledger|subsidiary-ledger|aging-reports|bank-reconciliation|trialbalance|sales-journal|purchase-journal|cash-receipt|cash-disbursement|books)$/, 'accounting_books'],
  [/^\/(pl|balancesheet|cashflow|assetlapsing|reports)$/, 'reports'],
  [/^\/afs-(financial-position|income-statements|equity-retained-earnings|cash-flows|notes|ppe)$/, 'compliance'],
  [/^\/billing$/, 'billing'],
  [/^\/(bir-forms|compliance-tracker|relief|alphalist|eis-center|taxnotes)$/, 'compliance'],
  [/^\/(inventory|bir-inventory-compliance)$/, 'inventory'],
  [/^\/(team|payroll(\/.*)?)$/, 'team'],
];

/** Module that gates `path`, or null when the route is Core. */
export function moduleForRoute(path: string): ModuleId | null {
  const clean = path.replace(/^#/, '').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  for (const [re, id] of ROUTE_MODULES) if (re.test(clean)) return id;
  return null;
}

/**
 * Full-year / once-a-year outputs that require an Annual subscription
 * (prevents 1-month "tax-season hit-and-run" subscribing and trial dumping).
 */
const ANNUAL_ONLY_ROUTES: RegExp[] = [
  /^\/afs-(financial-position|income-statements|equity-retained-earnings|cash-flows|notes|ppe)$/,
  /^\/alphalist$/,
  /^\/bir-inventory-compliance$/,
];

/** True if `path` requires an Annual entitlement on its gating module. */
export function routeRequiresAnnual(path: string): boolean {
  const clean = path.replace(/^#/, '').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  return ANNUAL_ONLY_ROUTES.some((re) => re.test(clean));
}

export const peso = (n: number) => `₱${Math.round(n).toLocaleString('en-PH')}`;
