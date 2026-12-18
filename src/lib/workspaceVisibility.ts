import { isFeatureExplicitlyEnabled } from './featureVisibility';
// workspaceVisibility.ts — Pure role, Philippine BIR taxpayer-type, EOPT size,
// income-tax regime, and industry/counterparty navigation & feature policy.
//
// Keeps navigation, route guards, and in-page features aligned with each user's
// role and active client's 4-axis compliance matrix without deleting data.
// When an accountant/bookkeeper (or admin) switches to another client workspace,
// ONLY the modules, functions, features, and buttons applicable to that client's
// compliance matrix appear — everything else is hidden.

import { useEffect, useState } from 'react';
import type { BusinessProfile, Client } from '../types';
import { resolveBusinessWorkflow } from './taxEngine';
import { isModuleAvailableForRole, moduleForRoute } from './modules';

export interface WorkspaceVisibilityContext {
  userRole: string | null | undefined;
  isSubuser?: boolean;
  client: Partial<Client & BusinessProfile> | null | undefined;
  isAdmin?: boolean;
  showAllOverride?: boolean;
  /** Number of client workspaces currently owned/accessible by the account. */
  clientCount?: number;
  /**
   * True when the user has switched into a client workspace distinct from their
   * own owner workspace (e.g., an accountant/bookkeeper managing a client).
   * Enforces strict matrix-only visibility so non-applicable modules/buttons
   * are always hidden for that client.
   */
  isSwitchedClient?: boolean;
}

export interface PageVisibilityDecision {
  visible: boolean;
  reason?: string;
  dimension?: 'role' | 'accountant_view' | 'classification' | 'vat' | 'regime' | 'eopt_counterparty';
  canOverrideWithAccountantView?: boolean;
}

const SHOW_ALL_STORAGE_KEY = 'capot.sidebar.showAllPages';
const showAllListeners = new Set<() => void>();
let inMemoryShowAll: boolean | null = null;

export function loadShowAllPages(): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SHOW_ALL_STORAGE_KEY);
      if (raw === '1') {
        inMemoryShowAll = true;
        return true;
      }
      if (raw === null && inMemoryShowAll !== null) {
        return inMemoryShowAll;
      }
      return false;
    }
  } catch {
    // fall back to in-memory toggle when storage is unavailable (e.g. private mode / quota)
  }
  return inMemoryShowAll ?? false;
}

export function saveShowAllPages(enabled: boolean): void {
  inMemoryShowAll = enabled;
  try {
    if (typeof localStorage !== 'undefined') {
      if (enabled) localStorage.setItem(SHOW_ALL_STORAGE_KEY, '1');
      else localStorage.removeItem(SHOW_ALL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors; inMemoryShowAll preserves the toggle for this session
  }
  showAllListeners.forEach((listener) => listener());
}

/** Resets Accountant View / Full View in both localStorage and memory (used on sign-out and client switch). */
export function resetShowAllPages(): void {
  inMemoryShowAll = false;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SHOW_ALL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  showAllListeners.forEach((listener) => listener());
}

/** Reactive hook synced across Sidebar, Header, CommandPalette, Dashboard, and App. */
export function useShowAllPages(): [boolean, (next: boolean) => void] {
  const [showAll, setShowAllState] = useState<boolean>(() => loadShowAllPages());

  useEffect(() => {
    const sync = () => setShowAllState(loadShowAllPages());
    showAllListeners.add(sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key === SHOW_ALL_STORAGE_KEY || e.key === null) sync();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
    }
    return () => {
      showAllListeners.delete(sync);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
      }
    };
  }, []);

  return [showAll, saveShowAllPages];
}

const PRACTICE_ROLES = new Set(['accountant', 'accounting_firm', 'bookkeeper']);

/** True for accounting firms, CPAs, and independent bookkeepers. */
export function isPracticeRole(userRole: string | null | undefined): boolean {
  return PRACTICE_ROLES.has(String(userRole || '').toLowerCase());
}

/**
 * Returns the active entity used for 4-axis compliance matrix evaluation.
 * Never mixes the signed-in owner's `businessProfile` into a switched client.
 */
export function resolveActiveMatrixClient(
  currentClient: Partial<Client> | null | undefined,
  businessProfile: Partial<BusinessProfile> | null | undefined,
  currentClientId?: string | null,
  ownerClientId?: string | null,
): Partial<Client & BusinessProfile> | null {
  const switched = Boolean(currentClientId && ownerClientId && currentClientId !== ownerClientId);
  if (switched) {
    return (currentClient as Partial<Client & BusinessProfile>) || null;
  }
  return (currentClient as Partial<Client & BusinessProfile>) || (businessProfile as Partial<Client & BusinessProfile>) || null;
}

/**
 * True when strict matrix-only filtering is active for a switched client workspace
 * (accountant/bookkeeper or admin switched to another client).
 */
export function isStrictSwitchedClientMode(
  currentClientId?: string | null,
  ownerClientId?: string | null,
): boolean {
  return Boolean(currentClientId && ownerClientId && currentClientId !== ownerClientId);
}

/**
 * Unified helper for in-page tabs/buttons (e.g., History SLP/SLS, Alphalist 1600/1604-C,
 * BIR Form 2316/2307). Enforces strict client matrix visibility when switched to a client,
 * even for admin or when Accountant View was previously toggled.
 */
export function isFeatureVisibleForClient(
  predicateResult: boolean,
  options: { isAdmin?: boolean; showAllPages?: boolean; isSwitchedClient?: boolean; isSubuser?: boolean },
): boolean {
  if (options.isSwitchedClient) return predicateResult;
  if (options.isAdmin) return true;
  if (options.showAllPages && !options.isSubuser) return true;
  return predicateResult;
}

/** Pages intended primarily for accountants/bookkeepers (hidden by default for single-entity business owners unless Accountant View is toggled on). */
const ACCOUNTANT_VIEW_PAGES = new Set<string>([
  'journal-voucher',
  'journal',
  'ledger',
  'ar-ledger',
  'ap-ledger',
  'subsidiary-ledger',
  'trialbalance',
  'taxnotes',
]);

const AFS_PAGES = new Set<string>([
  'afs-financial-position',
  'afs-income-statements',
  'afs-equity-retained-earnings',
  'afs-cash-flows',
  'afs-notes',
  'afs-ppe',
]);

const ALWAYS_OPEN_WORKSPACE_PAGES = new Set<string>([
  'business',
  'account-settings',
  'plan-billing',
  'functions',
  'payment-approval',
]);

const NON_INVENTORY_SUBTYPES = new Set<string>(['gpp', 'professional']);

export function normalizeWorkspacePageId(pageIdOrPath: string | null | undefined): string | null {
  if (pageIdOrPath == null) return null;
  const clean = String(pageIdOrPath).trim().replace(/^#/, '').replace(/^\/+/, '').split(/[?#]/)[0];
  if (!clean) return null;
  if (clean === 'purchases' || clean.startsWith('purchases/') || clean === 'ap-workspace') return 'purchases';
  if (clean === 'files' || clean.startsWith('files/')) return 'files';
  if (clean === 'payroll/settings') return 'payroll/settings';
  return clean;
}

// ---------------------------------------------------------------------------
// Authoritative 4-dimension profile feature predicates (synced 1:1 with
// taxpayerComplianceMatrix.ts profiles & counterparty overlays)
// ---------------------------------------------------------------------------

/** Simplified-books-only Individual 8% Flat regime (IND-01, IND-02: Cash Receipts & Disbursements only; no PFRS FS). */
export function isSimplifiedBooksOnly(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return false;
  const wf = resolveBusinessWorkflow(entity);
  return wf.classification === 'Individual' && wf.incomeTaxRegime === '8_percent_flat';
}

/** SEC Audited Financial Statement (AFS) drafts apply to SEC-registered Non-Individual entities (not Cooperatives or 8% Flat). */
export function isSecAfsApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return false;
  const wf = resolveBusinessWorkflow(entity);
  return wf.classification === 'Non-Individual' && wf.subClassification !== 'cooperative' && wf.incomeTaxRegime !== '8_percent_flat';
}

/** Fixed-Asset Lapsing is hidden for simplified Individual 8% Flat & 40% OSD filers unless schedules already exist. */
export function isAssetLapsingApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  if (((entity as Partial<Client>)?.assetLapsingSchedule?.length ?? 0) > 0) return true;
  const wf = resolveBusinessWorkflow(entity);
  if (wf.classification === 'Individual' && (wf.incomeTaxRegime === '8_percent_flat' || wf.incomeTaxRegime === 'graduated_osd')) {
    return false;
  }
  return true;
}

/** SEC AFS Schedule of Property, Plant & Equipment (PPE). */
export function isAfsPpeApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  return isSecAfsApplicable(entity) && isAssetLapsingApplicable(entity);
}

/** RELIEF (SLSP) applies strictly to VAT-Registered and Zero-Rated taxpayers (never Non-VAT, Exempt, or 8% Flat). */
export function isReliefAndSlspApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return false;
  const wf = resolveBusinessWorkflow(entity);
  return wf.isReliefApplicable && wf.incomeTaxRegime !== '8_percent_flat';
}

/** BIR E-Invoicing (EIS) is mandated for Medium and Large EOPT Act taxpayers (RA 11976). */
export function isEisApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return false;
  const wf = resolveBusinessWorkflow(entity);
  return wf.sizeTier === 'medium' || wf.sizeTier === 'large';
}

/** Inventory & COGS tracking is hidden for pure General Services, Freelancers/Professionals, and GPPs unless items exist. */
export function isInventoryApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  if (((entity as Partial<Client>)?.inventoryItems?.length ?? 0) > 0) return true;
  const wf = resolveBusinessWorkflow(entity);
  if (wf.industry === 'general-services' || (wf.subClassification && NON_INVENTORY_SUBTYPES.has(wf.subClassification))) {
    return false;
  }
  return true;
}

/** Payroll, 1601-C, 1604-C & Form 2316 apply only when the workspace has employees. */
export function isPayrollAndCompensationApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  return resolveBusinessWorkflow(entity).hasEmployees;
}

/** Form 1600-VT & Government Money Payment (5% VAT/Percentage Withholding) apply for Government counterparties. */
export function isGovernmentCounterpartyApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return false;
  return resolveBusinessWorkflow(entity).category === 'government';
}

/** Expanded Withholding Tax (0619-E / 1601-EQ / 1604-E) applies to Corporations/Non-Individuals and Top Withholding Agents. */
export function isExpandedWithholdingApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  const wf = resolveBusinessWorkflow(entity);
  return wf.classification === 'Non-Individual' || wf.isTopWithholdingAgent;
}

/** Alphalist (1604-E / 1604-C / QAP / 1600) applies when EWT, Payroll, or Government GMP withholding is active. */
export function isAlphalistApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  return (
    isExpandedWithholdingApplicable(entity) ||
    isPayrollAndCompensationApplicable(entity) ||
    isGovernmentCounterpartyApplicable(entity)
  );
}

/** General Journal, General Ledger & Journal Voucher apply to all full-bookkeeping profiles (hidden for 8% Flat simplified books). */
export function isGeneralJournalAndLedgerApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  return !isSimplifiedBooksOnly(entity);
}

/** Trial Balance, Balance Sheet, Cash Flow, Aging, Bank Rec & Tax Notes apply to double-entry profiles (hidden for 8% Flat simplified books). */
export function isTrialBalanceAndFullFsApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  return !isSimplifiedBooksOnly(entity);
}

/** Subsidiary General Ledger applies to VAT/Itemized, Medium/Large EOPT, and Non-Micro VAT Non-Individual profiles. */
export function isSubsidiaryLedgerApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  const wf = resolveBusinessWorkflow(entity);
  if (isSimplifiedBooksOnly(entity)) return false;
  if (wf.sizeTier === 'medium' || wf.sizeTier === 'large') return true;
  if (wf.isVatRegistered && wf.incomeTaxRegime === 'graduated_itemized') return true;
  if (wf.classification === 'Non-Individual' && wf.isVatRegistered && wf.sizeTier !== 'micro') return true;
  return false;
}

/** Sales Journal & Purchase Journal apply to VAT-registered, Non-Individual, or Non-Micro Itemized profiles (hidden for 8% Flat & Micro OSD individuals). */
export function isSalesAndPurchaseJournalApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  if (isSimplifiedBooksOnly(entity)) return false;
  const wf = resolveBusinessWorkflow(entity);
  if (isReliefAndSlspApplicable(entity)) return true;
  if (wf.classification === 'Non-Individual') return true;
  if (wf.incomeTaxRegime === 'graduated_itemized' && wf.sizeTier !== 'micro') return true;
  return false;
}

/**
 * Determines whether a sidebar/nav page or route is applicable for the current user's
 * role and active client's Philippine BIR 4-axis taxpayer compliance matrix.
 */
export function isPageApplicableForWorkspace(
  pageId: string | null,
  ctx: WorkspaceVisibilityContext,
): PageVisibilityDecision {
  const norm = normalizeWorkspacePageId(pageId);
  if (!norm) return { visible: true };
  if (ALWAYS_OPEN_WORKSPACE_PAGES.has(norm)) return { visible: true };
  // Explicit developer targeted user/plan enable overrides default role/matrix hiding on the user's own workspace.
  if (!ctx.isSwitchedClient && isFeatureExplicitlyEnabled(norm)) return { visible: true };

  const strictSwitchedClient = Boolean(ctx.isSwitchedClient);

  // Admin on their own workspace (not switched to a client) keeps full developer visibility.
  // When switched to another client, admin STILL sees strictly that client's matrix modules.
  if (ctx.isAdmin && !strictSwitchedClient) return { visible: true };

  // Hard role-exclusive check (NOT overridden by Accountant View toggle — subusers inherit owner's account grants)
  const routeMod = moduleForRoute(`/${norm}`);
  if (!ctx.isAdmin && !ctx.isSubuser && routeMod !== null && !isModuleAvailableForRole(routeMod, ctx.userRole, Boolean(ctx.isAdmin))) {
    return {
      visible: false,
      dimension: 'role',
      canOverrideWithAccountantView: false,
      reason: 'BIR Tax & Compliance modules are exclusive to Accountant and Bookkeeper practice accounts.',
    };
  }

  const role = String(ctx.userRole || '').toLowerCase();
  const isPractice = isPracticeRole(role);
  const isOwner = role === 'owner' || role === 'business';
  const client = ctx.client || null;
  const allowOverride = !strictSwitchedClient && !ctx.isSubuser;

  // 1. Role-based & Practice defaults (NEVER overridden by Accountant View for single-entity business owners)
  if (norm === 'clients') {
    if (!ctx.isAdmin && !isPractice && (ctx.clientCount ?? 1) <= 1) {
      return {
        visible: false,
        dimension: 'role',
        canOverrideWithAccountantView: false,
        reason: 'Multi-client workspace portfolio is for accounting firms and bookkeepers.',
      };
    }
    return { visible: true };
  }

  // Accountant View override applies ONLY on the user's own workspace — NEVER for subusers or switched clients.
  if (ctx.showAllOverride && allowOverride) return { visible: true };

  // Dev-only POS page: when switched to a client, hide unless retail industry & admin.
  if (norm === 'pos' && strictSwitchedClient && client) {
    const wf = resolveBusinessWorkflow(client);
    if (wf.industry !== 'retail') {
      return {
        visible: false,
        dimension: 'classification',
        canOverrideWithAccountantView: false,
        reason: 'POS is only applicable to Retail & Trading client profiles.',
      };
    }
  }

  // SEC AFS Drafts: visible for SEC-registered Corporations/OPCs/Partnerships (not Individuals, Cooperatives, or 8% Flat).
  if (AFS_PAGES.has(norm)) {
    if (client) {
      if (norm === 'afs-ppe' && !isAfsPpeApplicable(client)) {
        return {
          visible: false,
          dimension: 'classification',
          canOverrideWithAccountantView: allowOverride,
          reason: 'Schedule of Property, Plant & Equipment (PPE) applies only to SEC-registered entities with itemized depreciation schedules.',
        };
      }
      if (!isSecAfsApplicable(client)) {
        return {
          visible: false,
          dimension: 'classification',
          canOverrideWithAccountantView: allowOverride,
          reason: 'SEC Audited Financial Statement (AFS) drafts apply only to SEC-registered corporations, OPCs, and partnerships.',
        };
      }
    }
    return { visible: true };
  }

  if (isOwner && !strictSwitchedClient && ACCOUNTANT_VIEW_PAGES.has(norm)) {
    return {
      visible: false,
      dimension: 'accountant_view',
      canOverrideWithAccountantView: allowOverride,
      reason: 'Enable Accountant View in the sidebar to access formal double-entry books, journal vouchers, and trial balance.',
    };
  }

  // 2. Philippine BIR 4-Axis Compliance Matrix Rules (Taxpayer Type, VAT, Income Tax Regime, EOPT Tier & Overlays)
  if (client) {
    if (norm === 'relief' && !isReliefAndSlspApplicable(client)) {
      return {
        visible: false,
        dimension: 'vat',
        canOverrideWithAccountantView: allowOverride,
        reason: 'RELIEF (SLSP) applies only to VAT-Registered and Zero-Rated taxpayers (not Non-VAT, VAT-Exempt, or 8% Flat filers).',
      };
    }

    if (norm === 'alphalist' && !isAlphalistApplicable(client)) {
      return {
        visible: false,
        dimension: 'eopt_counterparty',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Alphalist (1604-E / 1604-C / QAP) applies only when Expanded Withholding, Payroll Compensation, or Government GMP applies.',
      };
    }

    if (norm === 'assetlapsing' && !isAssetLapsingApplicable(client)) {
      return {
        visible: false,
        dimension: 'regime',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Asset Lapsing & itemized depreciation schedules are hidden under Individual 8% Flat and 40% OSD regimes.',
      };
    }

    if (norm === 'eis-center' && !isEisApplicable(client)) {
      return {
        visible: false,
        dimension: 'eopt_counterparty',
        canOverrideWithAccountantView: allowOverride,
        reason: 'BIR E-Invoicing (EIS) is mandated only for Medium and Large EOPT taxpayers (RA 11976).',
      };
    }

    if ((norm === 'inventory' || norm === 'bir-inventory-compliance') && !isInventoryApplicable(client)) {
      return {
        visible: false,
        dimension: 'classification',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Inventory & COGS tracking is hidden for General Services, Freelancers/Professionals, and GPPs.',
      };
    }

    if ((norm === 'payroll' || norm === 'payroll/settings') && !isPayrollAndCompensationApplicable(client)) {
      return {
        visible: false,
        dimension: 'eopt_counterparty',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Payroll is hidden because this client is set to "No Employees". Turn on "With Employees" in Client Profile to enable Payroll, 1601-C, and Form 2316.',
      };
    }

    if ((norm === 'journal-voucher' || norm === 'journal' || norm === 'ledger') && !isGeneralJournalAndLedgerApplicable(client)) {
      return {
        visible: false,
        dimension: 'regime',
        canOverrideWithAccountantView: allowOverride,
        reason: 'General Journal, General Ledger, and Journal Vouchers are hidden for Individual 8% Flat taxpayers using Simplified Books (Cash Receipts & Cash Disbursements).',
      };
    }

    if ((norm === 'ar-ledger' || norm === 'ap-ledger' || norm === 'subsidiary-ledger') && !isSubsidiaryLedgerApplicable(client)) {
      return {
        visible: false,
        dimension: 'eopt_counterparty',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Accounts Receivable & Accounts Payable Ledgers are enabled for VAT Itemized, Medium/Large EOPT, and Non-Micro VAT corporate profiles.',
      };
    }

    if ((norm === 'sales-journal' || norm === 'purchase-journal') && !isSalesAndPurchaseJournalApplicable(client)) {
      return {
        visible: false,
        dimension: 'vat',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Sales Journal and Purchase Journal are hidden for Simplified Books (8% Flat) and Micro OSD Individual taxpayers.',
      };
    }

    if (
      (norm === 'trialbalance' ||
        norm === 'balancesheet' ||
        norm === 'cashflow' ||
        norm === 'aging-reports' ||
        norm === 'bank-reconciliation' ||
        norm === 'taxnotes') &&
      !isTrialBalanceAndFullFsApplicable(client)
    ) {
      return {
        visible: false,
        dimension: 'regime',
        canOverrideWithAccountantView: allowOverride,
        reason: 'Full double-entry financial statements and trial balance are hidden for Individual 8% Flat taxpayers (Simplified Books & Profit/Loss summary apply).',
      };
    }
  }

  return { visible: true };
}
