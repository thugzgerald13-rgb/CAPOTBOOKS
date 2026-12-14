// subscription.ts — Trial + module entitlements (server is the sole source of truth).
//
// HARDENED MODEL:
//   * No localStorage fallback for paid entitlements — if get_my_entitlements()
//     is unreachable, paid modules fail closed so DevTools tampering cannot
//     unlock features offline.
//   * Business Owner accounts are strictly capped at 1 workspace (Free, Trial,
//     and Paid) — buying a single module never unlocks unlimited workspaces.
//   * Accountant / Bookkeeper accounts get tiered client workspace limits from
//     the server (10 / 30 / Unlimited on Practice plans; 1 on expired Free Core
//     OR single a-la-carte module without a Practice bundle).
import { useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import { toast } from '../components/ui/Toast';
import {
  ALL_PAID_MODULE_IDS,
  BUSINESS_MAX_WORKSPACES,
  DEFAULT_PAID_STORAGE_GB,
  FREE_TIER_MONTHLY_TX_LIMIT,
  isAccountantRole,
  isModuleAvailableForRole,
  isModuleId,
  type ModuleId,
  type ModuleKey,
} from './modules';

export interface PaidEntitlement {
  expiresAt: string | null;
  source: string; // 'purchase' | 'admin' | 'legacy_plan'
  billingCycle?: 'monthly' | 'annual';
}

export interface EntitlementState {
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  userId: string | null;
  isTeamMember: boolean;
  isServerAdmin: boolean;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  paid: Partial<Record<ModuleId, PaidEntitlement>>;
  /** Server-enforced workspace limit (`null` = unlimited). */
  maxWorkspaces: number | null;
  /** Active bundle id recorded on the owner profile (e.g. 'practice_starter'). */
  activeBundle: string | null;
  /** Server-enforced receipt/file storage quota in GB (`null` = unlimited). */
  storageLimitGb: number | null;
  /** serverNow - clientNow at fetch time; keeps expiry checks honest if the device clock is wrong. */
  clockSkewMs: number;
}

const EMPTY: EntitlementState = {
  status: 'idle',
  userId: null,
  isTeamMember: false,
  isServerAdmin: false,
  trialStartedAt: null,
  trialEndsAt: null,
  paid: {},
  maxWorkspaces: 1,
  activeBundle: null,
  storageLimitGb: DEFAULT_PAID_STORAGE_GB,
  clockSkewMs: 0,
};

const CACHE_TTL_MS = 60_000;

let state: EntitlementState = EMPTY;
let clientAdminOverride = false;
let lastFetchAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function setState(next: EntitlementState) {
  state = next;
  listeners.forEach((l) => l());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function getSnapshot() { return state; }

/** Sync developer/admin email status from AuthContext so pure export helpers respect isAdmin. */
export function setClientAdminOverride(isAdmin: boolean) {
  clientAdminOverride = Boolean(isAdmin);
}

/** React hook — re-renders when entitlements load or change. */
export function useEntitlements(): EntitlementState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
export function getEntitlements(): EntitlementState { return state; }

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------
const DAY_MS = 86_400_000;
const nowMs = (s: EntitlementState) => Date.now() + s.clockSkewMs;

export function isTrialActive(s: EntitlementState, isAdmin = false): boolean {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return false;
  return Boolean(s.trialEndsAt) && new Date(s.trialEndsAt!).getTime() > nowMs(s);
}
export function trialDaysLeft(s: EntitlementState, isAdmin = false): number {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return 0;
  if (!s.trialEndsAt) return 0;
  return Math.max(0, Math.ceil((new Date(s.trialEndsAt).getTime() - nowMs(s)) / DAY_MS));
}
export function hasTrialEnded(s: EntitlementState, isAdmin = false): boolean {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return false;
  return Boolean(s.trialEndsAt) && !isTrialActive(s, isAdmin);
}
export function isPaidActive(s: EntitlementState, id: ModuleId): boolean {
  const p = s.paid[id];
  if (!p) return false;
  return !p.expiresAt || new Date(p.expiresAt).getTime() > nowMs(s);
}

/** Maximum client workspaces allowed when an account is on Free Core only. */
export const FREE_TIER_MAX_WORKSPACES = 1;

/** True if the account has at least one active paid module entitlement. */
export function hasAnyPaidModule(s: EntitlementState): boolean {
  return ALL_PAID_MODULE_IDS.some((id) => isPaidActive(s, id));
}

/**
 * True when the user is on the Free Core tier only (trial expired and no active
 * paid modules). Admins and server-admins are exempt; while entitlements are
 * still loading (`idle`/`loading`), returns false so UI controls do not flash
 * locked prematurely. Fails closed (`true`) if the entitlement RPC is unavailable.
 */
export function isFreeTierOnly(s: EntitlementState, isAdmin = false): boolean {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return false;
  if (s.status === 'idle' || s.status === 'loading') return false;
  if (s.status === 'unavailable') return true;
  return !isTrialActive(s) && !hasAnyPaidModule(s);
}

/**
 * Effective client workspace cap (`null` = unlimited).
 * - Developer/admin: unlimited (`null`)
 * - Team member: trusts `s.maxWorkspaces` resolved from the account owner's profile
 * - Business Owner: strictly 1 workspace (Free, Trial, and Paid)
 * - Accountant / Bookkeeper: server-sourced cap (10 / 30 / unlimited on Practice tiers;
 *   1 on expired Free Core or single a-la-carte module without a Practice bundle)
 */
export function getWorkspaceLimit(
  s: EntitlementState,
  userRole?: string | null,
  isAdmin = false,
): number | null {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return null;
  if (!s.isTeamMember && !isAccountantRole(userRole)) return BUSINESS_MAX_WORKSPACES;
  if (s.status !== 'ready') return FREE_TIER_MAX_WORKSPACES;
  if (!isTrialActive(s) && !hasAnyPaidModule(s)) return FREE_TIER_MAX_WORKSPACES;
  return s.maxWorkspaces;
}

/** True if the user is allowed to create another client workspace right now. */
export function canCreateWorkspace(
  s: EntitlementState,
  currentWorkspaceCount: number,
  userRole?: string | null,
  isAdmin = false,
): boolean {
  const limit = getWorkspaceLimit(s, userRole, isAdmin);
  if (limit === null) return true;
  return currentWorkspaceCount < limit;
}

/**
 * True if `targetClientId` falls within the owner's active writable workspace limit (`H-04` & `H-02`).
 * Prevents an Accountant from creating 10 workspaces during Free Trial and keeping all 10 writable
 * on a single ₱249 a-la-carte module (where `maxWorkspaces === 1`).
 */
export function isWorkspaceWritable(
  s: EntitlementState,
  clientsMap: Record<string, any> | null | undefined,
  targetClientId: string | null | undefined,
  ownerUserId?: string | null,
  userRole?: string | null,
  isAdmin = false,
): boolean {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return true;
  if (s.status === 'idle' || s.status === 'loading') return true;
  if (s.status === 'unavailable') return false;
  if (!targetClientId || !clientsMap || !clientsMap[targetClientId]) return true;

  const target = clientsMap[targetClientId];
  // Shared clients owned by a separate Business Owner (invited external accountant) are governed by that owner's 1-workspace entitlement.
  if (ownerUserId && target?.userId && String(target.userId) !== String(ownerUserId)) {
    return true;
  }

  const limit = getWorkspaceLimit(s, userRole, isAdmin);
  if (limit === null) return true;

  const owned = Object.values(clientsMap).filter(
    (c: any) => c && (!ownerUserId || !c.userId || String(c.userId) === String(ownerUserId)),
  );
  if (owned.length <= limit) return true;

  owned.sort((a: any, b: any) => {
    const aTime = a?.createdAt ? String(a.createdAt) : '';
    const bTime = b?.createdAt ? String(b.createdAt) : '';
    if (aTime !== bTime) return aTime < bTime ? -1 : 1;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });

  const idx = owned.findIndex((c: any) => String(c?.id) === String(targetClientId));
  return idx === -1 ? owned.length < limit : idx < limit;
}

/**
 * Count current-month Sales + Purchases across the owner's workspaces for the Free Core
 * 30 transactions/month cap (`H-02`). Uses timezone-safe `YYYY-MM` prefix comparison.
 */
export function countMonthlyRecordedTransactions(
  clientsMap: Record<string, any> | null | undefined,
  ownerUserId?: string | null,
  referenceMs?: number,
): number {
  if (!clientsMap) return 0;
  const ref = new Date(referenceMs ?? nowMs(state));
  const ymPrefix = `${ref.getUTCFullYear()}-${String(ref.getUTCMonth() + 1).padStart(2, '0')}`;
  let count = 0;

  for (const client of Object.values(clientsMap)) {
    if (!client) continue;
    if (ownerUserId && client.userId && String(client.userId) !== String(ownerUserId)) continue;
    for (const sale of Array.isArray(client.sales) ? client.sales : []) {
      const stamp = String(sale?.createdAt || sale?.created_at || sale?.date || '').slice(0, 7);
      if (stamp === ymPrefix) count++;
    }
    for (const purchase of Array.isArray(client.purchases) ? client.purchases : []) {
      const stamp = String(purchase?.createdAt || purchase?.created_at || purchase?.date || '').slice(0, 7);
      if (stamp === ymPrefix) count++;
    }
  }
  return count;
}

/** Remaining Free Core monthly transactions (`null` when unlimited on Trial / Paid). */
export function getFreeTierRemainingMonthlyTx(
  s: EntitlementState,
  clientsMap: Record<string, any> | null | undefined,
  ownerUserId?: string | null,
  isAdmin = false,
): number | null {
  if (!isFreeTierOnly(s, isAdmin)) return null;
  const used = countMonthlyRecordedTransactions(clientsMap, ownerUserId);
  return Math.max(0, FREE_TIER_MONTHLY_TX_LIMIT - used);
}

/** Effective receipt/file storage cap in bytes (`null` = unlimited, `0` = uploads locked on Free Core). */
export function getStorageLimitBytes(s: EntitlementState, isAdmin = false): number | null {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return null;
  if (isFreeTierOnly(s, isAdmin)) return 0;
  if (s.storageLimitGb === null) return null;
  const gb = s.storageLimitGb > 0 ? s.storageLimitGb : DEFAULT_PAID_STORAGE_GB;
  return gb * 1024 * 1024 * 1024;
}

/**
 * True ONLY when the user has an active paid module (or admin) — strictly false
 * during a free trial. Use to gate bulk CSV/backup exports and bulk imports so
 * users cannot export -> delete -> re-import into a fresh trial.
 */
export function hasPaidOnlyFeature(s: EntitlementState, isAdmin = false): boolean {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return true;
  if (s.status !== 'ready') return false;
  return hasAnyPaidModule(s);
}

/**
 * True when the user holds an active Annual (or legacy/admin) entitlement for `id`.
 * Blocks 1-month hit-and-run subscribers and trial accounts from dumping full-year
 * AFS drafts or annual BIR Alphalist/2316 filings.
 */
export function hasAnnualEntitlement(s: EntitlementState, id: ModuleId, isAdmin = false): boolean {
  if (isAdmin || clientAdminOverride || s.isServerAdmin) return true;
  if (s.status !== 'ready') return false;
  if (!isPaidActive(s, id)) return false;
  const p = s.paid[id];
  if (!p) return false;
  return p.billingCycle === 'annual' || p.source === 'admin' || p.source === 'legacy_plan';
}

/**
 * Central export/backup guardrail (`H-05`): blocks CSV, Excel, JSON backup, XML,
 * and printable BIR tax certificates on Free Trial and Free Core (and enforces
 * Annual subscription when `opts.annualModule` is specified).
 */
export function assertPaidExportAllowed(
  featureLabel = 'CSV, Excel & filing exports',
  opts?: { annualModule?: ModuleId; isAdmin?: boolean },
): boolean {
  const effectiveAdmin = Boolean(opts?.isAdmin || clientAdminOverride || state.isServerAdmin);
  if (effectiveAdmin) return true;

  if (!hasPaidOnlyFeature(state, effectiveAdmin)) {
    toast.warning(`${featureLabel} require an active paid plan`, {
      description: 'Exports and full backups are disabled during Free Trial and on Free Core. Upgrade in Plan & Billing.',
    });
    if (typeof window !== 'undefined') {
      const target = opts?.annualModule
        ? `#/plan-billing?buy=${opts.annualModule}&cycle=annual`
        : '#/plan-billing';
      window.location.hash = target;
    }
    return false;
  }

  if (opts?.annualModule && !hasAnnualEntitlement(state, opts.annualModule, effectiveAdmin)) {
    toast.warning(`${featureLabel} require an Annual subscription`, {
      description: 'Switch to an Annual plan (2 months free) in Plan & Billing to export annual filings and AFS bundles.',
    });
    if (typeof window !== 'undefined') {
      window.location.hash = `#/plan-billing?buy=${opts.annualModule}&cycle=annual`;
    }
    return false;
  }

  return true;
}

export function isModuleUnlocked(
  s: EntitlementState,
  id: ModuleKey,
  isAdmin = false,
  userRole?: string | null,
): boolean {
  if (id === 'core' || isAdmin || clientAdminOverride || s.isServerAdmin) return true;
  if (s.status !== 'ready') return false;
  if (userRole !== undefined && !isModuleAvailableForRole(id, userRole, false)) return false;
  return isTrialActive(s) || isPaidActive(s, id);
}
/** True while the first server answer is still pending. */
export function isResolving(s: EntitlementState): boolean {
  return s.status === 'idle' || s.status === 'loading';
}

export type ModuleAccess = 'trial' | 'active' | 'locked';
export function moduleAccess(s: EntitlementState, id: ModuleId): ModuleAccess {
  if (isPaidActive(s, id)) return 'active';
  if (isTrialActive(s)) return 'trial';
  return 'locked';
}

// ---------------------------------------------------------------------------
// Loading (server-only — no localStorage unlock fallback)
// ---------------------------------------------------------------------------
function parse(userId: string, raw: any): EntitlementState {
  const serverNow = raw?.server_now ? new Date(raw.server_now).getTime() : Date.now();
  const paid: EntitlementState['paid'] = {};
  for (const row of Array.isArray(raw?.modules) ? raw.modules : []) {
    if (!isModuleId(row?.module)) continue;
    const expires = row.expires_at ? String(row.expires_at) : null;
    const prev = paid[row.module];
    const shouldReplace =
      !prev ||
      (expires === null && prev.expiresAt !== null) ||
      (expires !== null && prev.expiresAt !== null && new Date(expires) > new Date(prev.expiresAt));
    if (shouldReplace) {
      paid[row.module] = {
        expiresAt: expires,
        source: String(row.source || 'purchase'),
        billingCycle: row.billing_cycle === 'annual' ? 'annual' : 'monthly',
      };
    }
  }
  const rawMax = raw?.max_workspaces;
  const rawStorage = raw?.storage_limit_gb;
  const storageLimitGb =
    rawStorage === null ? null : typeof rawStorage === 'number' && Number.isFinite(rawStorage) ? rawStorage : DEFAULT_PAID_STORAGE_GB;
  const maxWorkspaces =
    rawMax === null ? null : typeof rawMax === 'number' && Number.isFinite(rawMax) ? rawMax : 1;

  return {
    status: 'ready',
    userId,
    isTeamMember: Boolean(raw?.is_team_member),
    isServerAdmin: Boolean(raw?.is_admin),
    trialStartedAt: raw?.trial_started_at ? String(raw.trial_started_at) : null,
    trialEndsAt: raw?.trial_ends_at ? String(raw.trial_ends_at) : null,
    paid,
    maxWorkspaces,
    activeBundle: raw?.active_bundle ? String(raw.active_bundle) : null,
    storageLimitGb,
    clockSkewMs: serverNow - Date.now(),
  };
}

/** Fetch entitlements for the signed-in user. Safe to call often (60s cache in memory only). */
export function loadEntitlements(userId: string | null | undefined, opts: { force?: boolean } = {}): Promise<void> {
  if (!userId) { resetEntitlements(); return Promise.resolve(); }
  if (state.userId === userId && state.status === 'ready' && !opts.force && Date.now() - lastFetchAt < CACHE_TTL_MS) {
    return Promise.resolve();
  }
  if (inflight) return inflight;

  if (state.userId !== userId) setState({ ...EMPTY, status: 'loading', userId });
  else if (state.status === 'idle') setState({ ...state, status: 'loading' });

  inflight = (async () => {
    try {
      const { data, error } = await supabase.rpc('get_my_entitlements');
      if (error) throw error;
      const next = parse(userId, data);
      lastFetchAt = Date.now();
      setState(next);
    } catch (err) {
      console.warn('Entitlements unavailable — failing closed to Free Core.', err);
      lastFetchAt = Date.now();
      // Security: never trust localStorage fallback for paid entitlements.
      setState({ ...EMPTY, status: 'unavailable', userId });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function invalidateEntitlements() { lastFetchAt = 0; }

export function resetEntitlements() {
  lastFetchAt = 0;
  inflight = null;
  clientAdminOverride = false;
  if (state !== EMPTY) setState(EMPTY);
}
