// workspaceVisibility.ts — Pure role, Philippine BIR taxpayer-type, EOPT size,
// and industry-aware navigation visibility policy.
//
// Keeps the sidebar clean and relevant to each user's role and active client
// taxpayer profile without deleting data or blocking admins. Non-admin users
// can flip "Show all pages" (Accountant View) in the sidebar footer at any
// time to inspect every page their role/plan allows.

import type { Client } from '../types';

export interface WorkspaceVisibilityContext {
  userRole: string | null | undefined;
  client: Partial<Client> | null | undefined;
  isAdmin?: boolean;
  showAllOverride?: boolean;
  /** Number of client workspaces currently owned/accessible by the account. */
  clientCount?: number;
}

export interface PageVisibilityDecision {
  visible: boolean;
  reason?: string;
}

const SHOW_ALL_STORAGE_KEY = 'capot.sidebar.showAllPages';

export function loadShowAllPages(): boolean {
  try {
    return localStorage.getItem(SHOW_ALL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveShowAllPages(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(SHOW_ALL_STORAGE_KEY, '1');
    else localStorage.removeItem(SHOW_ALL_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

const PRACTICE_ROLES = new Set(['accountant', 'accounting_firm', 'bookkeeper']);

/** True for accounting firms, CPAs, and independent bookkeepers. */
export function isPracticeRole(userRole: string | null | undefined): boolean {
  return PRACTICE_ROLES.has(String(userRole || '').toLowerCase());
}

/** Pages intended primarily for accountants/bookkeepers (hidden by default for single-entity business owners unless Accountant View is toggled on). */
const ACCOUNTANT_VIEW_PAGES = new Set<string>([
  'journal-voucher',
  'journal',
  'ledger',
  'subsidiary-ledger',
  'trialbalance',
  'afs-financial-position',
  'afs-income-statements',
  'afs-equity-retained-earnings',
  'afs-ppe',
  'taxnotes',
]);

const AFS_PAGES = new Set<string>([
  'afs-financial-position',
  'afs-income-statements',
  'afs-equity-retained-earnings',
  'afs-ppe',
]);

const NON_INVENTORY_SUBTYPES = new Set<string>(['gpp', 'professional']);

/**
 * Determines whether a sidebar/nav page is applicable for the current user's
 * role and active client's Philippine BIR taxpayer profile.
 */
export function isPageApplicableForWorkspace(
  pageId: string | null,
  ctx: WorkspaceVisibilityContext,
): PageVisibilityDecision {
  if (!pageId) return { visible: true };
  if (ctx.isAdmin || ctx.showAllOverride) return { visible: true };

  const role = String(ctx.userRole || '').toLowerCase();
  const isPractice = isPracticeRole(role);
  const isOwner = role === 'owner' || role === 'business';
  const client = ctx.client || null;

  // 1. Role-based defaults
  if (pageId === 'clients') {
    // Multi-client list is for accounting firms/bookkeepers, or business owners who already manage 2+ workspaces.
    if (!isPractice && (ctx.clientCount ?? 1) <= 1) {
      return { visible: false, reason: 'Multi-client workspace list is for accounting firms and bookkeepers.' };
    }
  }

  if (isOwner && ACCOUNTANT_VIEW_PAGES.has(pageId)) {
    return { visible: false, reason: 'Enable Accountant View to access formal books, journal vouchers, and AFS drafts.' };
  }

  // 2. Philippine BIR Taxpayer Type & Regime rules (active workspace)
  if (client) {
    const vatType = client.vatRegistrationType;
    const regime = client.incomeTaxRegime;
    const subType = client.taxpayerSubClassification;
    const tier = client.taxpayerTier;

    // RELIEF (SLSP) is strictly for VAT-registered / zero-rated taxpayers; never for Non-VAT, Exempt, or 8% Flat.
    if (pageId === 'relief') {
      if (vatType === 'non-vat' || vatType === 'exempt' || regime === '8_percent_flat') {
        return { visible: false, reason: 'RELIEF (SLSP) applies only to VAT-registered and zero-rated taxpayers.' };
      }
    }

    // BIR E-Invoicing (EIS) applies primarily to Large & Medium taxpayers under EOPT (RA 11976).
    if (pageId === 'eis-center') {
      if (tier === 'micro' || tier === 'small') {
        return { visible: false, reason: 'BIR EIS applies to Medium/Large or EIS-mandated taxpayers.' };
      }
    }

    // Individual 8% Flat Income Tax taxpayers file simplified 1701A/1701Q (no itemized depreciation or SEC AFS).
    if (regime === '8_percent_flat') {
      if (AFS_PAGES.has(pageId) || pageId === 'assetlapsing') {
        return { visible: false, reason: 'Simplified 8% Flat Income Tax filers do not require AFS or Asset Lapsing schedules.' };
      }
    }

    // 3. Operational / Industry rules
    if (pageId === 'inventory') {
      if (client.industry === 'general-services' || (subType && NON_INVENTORY_SUBTYPES.has(subType))) {
        return { visible: false, reason: 'Inventory is hidden for service-only, professional, and GPP workspaces.' };
      }
    }

    if (pageId === 'payroll' || pageId === 'payroll/settings') {
      if (client.hasEmployees === false) {
        return { visible: false, reason: 'Payroll is hidden when the workspace has no employees.' };
      }
    }
  }

  return { visible: true };
}
