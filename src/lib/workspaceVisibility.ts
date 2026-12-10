// workspaceVisibility.ts — Pure role, Philippine BIR taxpayer-type, EOPT size,
// income-tax regime, and industry/counterparty navigation & feature policy.
//
// Keeps navigation, route guards, and in-page features aligned with each user's
// role and active client's taxpayer profile without deleting data or blocking
// admins. Non-admin users can toggle "Accountant View" in the sidebar footer to
// inspect pages gated only for simplified view (hard role-exclusive modules
// remain locked per subscription/role policy).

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
}

export interface PageVisibilityDecision {
  visible: boolean;
  reason?: string;
  dimension?: 'role' | 'accountant_view' | 'classification' | 'vat' | 'regime' | 'eopt_counterparty';
  canOverrideWithAccountantView?: boolean;
}

const SHOW_ALL_STORAGE_KEY = 'capot.sidebar.showAllPages';
const showAllListeners = new Set<() => void>();

export function loadShowAllPages(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(SHOW_ALL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveShowAllPages(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (enabled) localStorage.setItem(SHOW_ALL_STORAGE_KEY, '1');
      else localStorage.removeItem(SHOW_ALL_STORAGE_KEY);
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

/** Pages intended primarily for accountants/bookkeepers (hidden by default for single-entity business owners unless Accountant View is toggled on). */
const ACCOUNTANT_VIEW_PAGES = new Set<string>([
  'journal-voucher',
  'journal',
  'ledger',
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
// Authoritative 4-dimension profile feature predicates
// ---------------------------------------------------------------------------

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

/** Expanded Withholding Tax (0619-E / 1601-EQ / 1604-E) applies to Corporations and Top Withholding Agents. */
export function isExpandedWithholdingApplicable(entity?: Partial<Client & BusinessProfile> | null): boolean {
  if (!entity) return true;
  const wf = resolveBusinessWorkflow(entity);
  return wf.classification === 'Non-Individual' || wf.isTopWithholdingAgent;
}

/**
 * Determines whether a sidebar/nav page or route is applicable for the current user's
 * role and active client's Philippine BIR taxpayer profile.
 */
export function isPageApplicableForWorkspace(
  pageId: string | null,
  ctx: WorkspaceVisibilityContext,
): PageVisibilityDecision {
  const norm = normalizeWorkspacePageId(pageId);
  if (!norm) return { visible: true };
  if (ALWAYS_OPEN_WORKSPACE_PAGES.has(norm)) return { visible: true };
  if (ctx.isAdmin) return { visible: true };

  // Hard role-exclusive check (NOT overridden by Accountant View toggle — subusers inherit owner's account grants)
  const routeMod = moduleForRoute(`/${norm}`);
  if (!ctx.isSubuser && routeMod !== null && !isModuleAvailableForRole(routeMod, ctx.userRole, Boolean(ctx.isAdmin))) {
    return {
      visible: false,
      dimension: 'role',
      canOverrideWithAccountantView: false,
      reason: 'BIR Tax & Compliance modules are exclusive to Accountant and Bookkeeper practice accounts.',
    };
  }

  if (ctx.showAllOverride) return { visible: true };

  const role = String(ctx.userRole || '').toLowerCase();
  const isPractice = isPracticeRole(role);
  const isOwner = role === 'owner' || role === 'business';
  const client = ctx.client || null;

  // 1. Role-based & Practice defaults
  if (norm === 'clients') {
    if (!isPractice && (ctx.clientCount ?? 1) <= 1) {
      return {
        visible: false,
        dimension: 'role',
        canOverrideWithAccountantView: true,
        reason: 'Multi-client workspace portfolio is for accounting firms and bookkeepers.',
      };
    }
  }

  // SEC AFS Drafts: visible for SEC-registered Corporations/OPCs/Partnerships (even Business Owners with Reports access),
  // hidden for Individual taxpayers, Cooperatives, and 8% Flat filers.
  if (AFS_PAGES.has(norm)) {
    if (client && !isSecAfsApplicable(client)) {
      return {
        visible: false,
        dimension: 'classification',
        canOverrideWithAccountantView: true,
        reason: 'SEC Audited Financial Statement (AFS) drafts apply only to SEC-registered corporations, OPCs, and partnerships.',
      };
    }
    return { visible: true };
  }

  if (isOwner && ACCOUNTANT_VIEW_PAGES.has(norm)) {
    return {
      visible: false,
      dimension: 'accountant_view',
      canOverrideWithAccountantView: true,
      reason: 'Enable Accountant View in the sidebar to access formal double-entry books, journal vouchers, and trial balance.',
    };
  }

  // 2. Philippine BIR Taxpayer Type, VAT, Income Tax Regime, EOPT Tier & Operational Rules
  if (client) {
    if (norm === 'relief' && !isReliefAndSlspApplicable(client)) {
      return {
        visible: false,
        dimension: 'vat',
        canOverrideWithAccountantView: true,
        reason: 'RELIEF (SLSP) applies only to VAT-Registered and Zero-Rated taxpayers (not Non-VAT, VAT-Exempt, or 8% Flat filers).',
      };
    }

    if (norm === 'assetlapsing' && !isAssetLapsingApplicable(client)) {
      return {
        visible: false,
        dimension: 'regime',
        canOverrideWithAccountantView: true,
        reason: 'Asset Lapsing & itemized depreciation schedules are hidden under Individual 8% Flat and 40% OSD regimes.',
      };
    }

    if (norm === 'eis-center' && !isEisApplicable(client)) {
      return {
        visible: false,
        dimension: 'eopt_counterparty',
        canOverrideWithAccountantView: true,
        reason: 'BIR E-Invoicing (EIS) is mandated for Medium and Large EOPT taxpayers (enable Accountant View for voluntary sandbox testing).',
      };
    }

    if ((norm === 'inventory' || norm === 'bir-inventory-compliance') && !isInventoryApplicable(client)) {
      return {
        visible: false,
        dimension: 'classification',
        canOverrideWithAccountantView: true,
        reason: 'Inventory & COGS tracking is hidden for General Services, Freelancers/Professionals, and GPPs.',
      };
    }

    if ((norm === 'payroll' || norm === 'payroll/settings') && !isPayrollAndCompensationApplicable(client)) {
      return {
        visible: false,
        dimension: 'eopt_counterparty',
        canOverrideWithAccountantView: true,
        reason: 'Payroll is hidden because this workspace is set to "No Employees". Turn on "With Employees" in Business/Client Profile to enable Payroll, 1601-C, and Form 2316.',
      };
    }
  }

  return { visible: true };
}
