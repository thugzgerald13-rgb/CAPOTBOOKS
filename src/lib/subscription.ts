// subscription.ts — Trial + module entitlements (server is the sole source of truth).
//
// HARDENED MODEL:
//   * No localStorage fallback for paid entitlements — if get_my_entitlements()
//     is unreachable, paid modules fail closed so DevTools tampering cannot
//     unlock features offline.
//   * Business Owner accounts are strictly capped at 1 workspace (Free, Trial,
//     and Paid) — buying a single module never unlocks unlimited workspaces.
//   * Accountant / Bookkeeper accounts get tiered client workspace limits from
//     the server (10 / 30 / Unlimited on Practice plans; 1 on expired Free Core).
import { useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import {
  ALL_PAID_MODULE_IDS,
  BUSINESS_MAX_WORKSPACES,
  DEFAULT_PAID_STORAGE_GB,
  isAccountantRole,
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

export function isTrialActive(s: EntitlementState): boolean {
  return Boolean(s.trialEndsAt) && new Date(s.trialEndsAt!).getTime() > nowMs(s);
}
export function trialDaysLeft(s: EntitlementState): number {
  if (!s.trialEndsAt) return 0;
  return Math.max(0, Math.ceil((new Date(s.trialEndsAt).getTime() - nowMs(s)) / DAY_MS));
}
export function hasTrialEnded(s: EntitlementState): boolean {
  return Boolean(s.trialEndsAt) && !isTrialActive(s);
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
  if (isAdmin || s.isServerAdmin) return false;
  if (s.status === 'idle' || s.status === 'loading') return false;
  if (s.status === 'unavailable') return true;
  return !isTrialActive(s) && !hasAnyPaidModule(s);
}

/**
 * Effective client workspace cap (`null` = unlimited).
 * - Developer/admin: unlimited (`null`)
 * - Business Owner: strictly 1 workspace (Free, Trial, and Paid)
 * - Accountant / Bookkeeper: server-sourced cap (10 / 30 / unlimited on Practice tiers; 1 on expired Free Core)
 */
export function getWorkspaceLimit(
  s: EntitlementState,
  userRole?: string | null,
  isAdmin = false,
): number | null {
  if (isAdmin || s.isServerAdmin) return null;
  if (!isAccountantRole(userRole)) return BUSINESS_MAX_WORKSPACES;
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
 * Is `id` usable right now? Core is always true. Paid modules require a confirmed
 * server entitlement or active trial; an unavailable entitlement service fails closed.
 */
/** Effective receipt/file storage cap in bytes (`null` = unlimited, `0` = uploads locked on Free Core). */
export function getStorageLimitBytes(s: EntitlementState, isAdmin = false): number | null {
  if (isAdmin || s.isServerAdmin) return null;
  if (isFreeTierOnly(s, isAdmin)) return 0;
  if (s.storageLimitGb === null) return null;
  const gb = s.storageLimitGb > 0 ? s.storageLimitGb : DEFAULT_PAID_STORAGE_GB;
  return gb * 1024 * 1024 * 1024;
}

/**
 * True when the user holds an active Annual (or legacy/admin) entitlement for `id`.
 * Blocks 1-month hit-and-run subscribers and trial accounts from dumping full-year
 * AFS drafts or annual BIR Alphalist/2316 filings.
 */
/**
 * True ONLY when the user has an active paid module (or admin) — strictly false
 * during a free trial. Use to gate bulk CSV/backup exports and bulk imports so
 * users cannot export -> delete -> re-import into a fresh trial.
 */
export function hasPaidOnlyFeature(s: EntitlementState, isAdmin = false): boolean {
  if (isAdmin || s.isServerAdmin) return true;
  if (s.status !== 'ready') return false;
  return hasAnyPaidModule(s);
}

export function hasAnnualEntitlement(s: EntitlementState, id: ModuleId, isAdmin = false): boolean {
  if (isAdmin || s.isServerAdmin) return true;
  if (s.status !== 'ready') return false;
  if (!isPaidActive(s, id)) return false;
  const p = s.paid[id];
  if (!p) return false;
  return p.billingCycle === 'annual' || p.source === 'admin' || p.source === 'legacy_plan';
}

export function isModuleUnlocked(s: EntitlementState, id: ModuleKey, isAdmin = false): boolean {
  if (id === 'core' || isAdmin || s.isServerAdmin) return true;
  if (s.status !== 'ready') return false;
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
    if (!prev || (expires && prev.expiresAt && new Date(expires) > new Date(prev.expiresAt))) {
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
  if (state !== EMPTY) setState(EMPTY);
}
