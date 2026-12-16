import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import {
  claimTeamInvitation,
  getMyAccountMembership,
  listMySubusers,
  SubusersNotEnabledError,
} from '../lib/subusers';
import type { TeamMember, AccountMembership } from '../types';
import { buildDefaultUiPermissions } from '../lib/granularPermissions';
import { resetEntitlements } from '../lib/subscription';

// Registered by AccountingContext so AuthContext can synchronously wipe all
// tenant-scoped IndexedDB/localStorage caches on sign-out without a circular import.
let registeredTenantCacheCleaner: (() => void) | null = null;
export function registerTenantCacheCleaner(fn: () => void) {
  registeredTenantCacheCleaner = fn;
}

function purgeTenantCachesFallback() {
  try {
    registeredTenantCacheCleaner?.();
  } catch { /* ignore */ }
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k === 'capot.lastClientId' ||
        k === 'capot.lastAuthUserId' ||
        k === 'capot.sidebar.showAllPages' ||
        k === 'billingPartialCache' ||
        k === 'capot.billingPartialCache.v1' ||
        k === 'clientProfileFlags' ||
        k === 'capot.apiKeys' ||
        k === 'capot.webhooks' ||
        k === 'capot.paymentGateways' ||
        k.startsWith('capot.branding.') ||
        k.startsWith('capot.taxSetup.') ||
        k.startsWith('capot.billingPartial.') ||
        k.startsWith('capot.clientFlags.') ||
        k.startsWith('capot.clientProfileFlags.') ||
        k.startsWith('capot.apiKeys.') ||
        k.startsWith('capot.webhooks.') ||
        k.startsWith('capot.paymentGateways.')
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch { /* ignore storage errors */ }
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  accountReady: boolean;
  pendingApproval: boolean;
  isAdmin: boolean;
  userRole: string | null;
  permissions: Record<string, boolean>;
  hasPermission: (permission: string) => boolean;
  setUserRole: (role: string | null) => void;
  signOut: () => Promise<void>;
  needsAccountSetup: boolean;
  completeAccountSetup: (password: string) => Promise<void>;
  subusersEnabled: boolean;
  membership: AccountMembership;
  isSubuser: boolean;
  teamMembers: TeamMember[];
  refreshTeamMembers: () => Promise<void>;
  setActivePermissionClientId: (clientId: string | null) => void;
}

const DEFAULT_MEMBERSHIP: AccountMembership = { isSubuser: false };
const AuthContext = createContext<AuthContextType>({
  user: null, loading: true, accountReady: false, pendingApproval: false, isAdmin: false, userRole: null, permissions: {},
  hasPermission: () => false, setUserRole: () => {}, signOut: async () => {},
  needsAccountSetup: false, completeAccountSetup: async () => {},
  subusersEnabled: false, membership: DEFAULT_MEMBERSHIP, isSubuser: false,
  teamMembers: [], refreshTeamMembers: async () => {}, setActivePermissionClientId: () => {},
});

export const useAuth = () => useContext(AuthContext);

type AuthProviderProps = { children: React.ReactNode };

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [accountReady, setAccountReady] = useState(false);
  const [userRole, setUserRoleState] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [rolePermissions, setRolePermissions] = useState<Record<string, boolean>>({});
  const [activePermissionClientId, setActivePermissionClientId] = useState<string | null>(null);
  const [needsAccountSetup, setNeedsAccountSetup] = useState(false);
  const [subusersEnabled, setSubusersEnabled] = useState(false);
  const [membership, setMembership] = useState<AccountMembership>(DEFAULT_MEMBERSHIP);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [pendingApproval, setPendingApproval] = useState(false);
  // Auth can emit SIGNED_IN followed quickly by TOKEN_REFRESHED. Do not run
  // overlapping profile/membership syncs for the same user: concurrent syncs
  // were resetting permissions and workspace membership during initial render,
  // which made the staff workspace appear to flicker.
  const syncingUserId = useRef<string | null>(null);
  const syncedUserId = useRef<string | null>(null);
  const syncGenerationRef = useRef(0);
  const currentUserIdRef = useRef<string | null>(null);
  // Watchdog: if getSession() or the background profile/RPC sync hangs (e.g. a
  // slow/unreachable Supabase call that never resolves OR rejects), the app
  // would otherwise spin forever on the loading spinner. Force the gate open
  // after a bounded wait so the user can always reach the UI; background sync
  // continues and updates state whenever it eventually completes.
  const loadingWatchdog = useRef<number | null>(null);
  const accountReadyWatchdog = useRef<number | null>(null);
  // Once flipped true by the hard backstop below, the auth gate stays open
  // forever — further setAccountReady(false) calls (from a storm of
  // SIGNED_IN / TOKEN_REFRESHED events while Supabase is unreachable) are
  // ignored, so the app can never get stuck on the full-screen spinner.
  const gateForcedOpen = useRef(false);
  const clearWatchdogs = () => {
    if (loadingWatchdog.current !== null) { clearTimeout(loadingWatchdog.current); loadingWatchdog.current = null; }
    if (accountReadyWatchdog.current !== null) { clearTimeout(accountReadyWatchdog.current); accountReadyWatchdog.current = null; }
  };

  const DEVELOPER_EMAIL = (import.meta.env.VITE_ADMIN_EMAIL || 'thugz.gerald13@gmail.com').trim().toLowerCase();
  const isAdmin = Boolean(DEVELOPER_EMAIL && user?.email && user.email.trim().toLowerCase() === DEVELOPER_EMAIL);

  const isGoogleUser = (usr: User) =>
    (usr.identities || []).some((identity) => identity.provider === 'google') ||
    usr.app_metadata?.provider === 'google' ||
    (Array.isArray(usr.app_metadata?.providers) && usr.app_metadata.providers.includes('google'));

  const syncAccountSetupState = (usr: User) => {
    const googleUser = isGoogleUser(usr);
    const hasPassword = Boolean(usr.user_metadata?.account_password_set);
    setNeedsAccountSetup(googleUser && !hasPassword);
  };

  useEffect(() => {
    let active = true;
    let initialSessionHandled = false;
    // Fail-safe: even if the initial Supabase getSession() never settles,
    // drop the loading spinner after 15s so the user can reach the Landing /
    // Login screen. Cleared by getSession()'s finally block below.
    loadingWatchdog.current = window.setTimeout(() => {
      if (!active) return;
      setLoading(false);
      if (!currentUserIdRef.current) setAccountReady(true);
    }, 15000);

    const clearAuthState = () => {
      if (!active) return;
      syncGenerationRef.current += 1;
      currentUserIdRef.current = null;
      syncingUserId.current = null;
      if (accountReadyWatchdog.current !== null) {
        clearTimeout(accountReadyWatchdog.current);
        accountReadyWatchdog.current = null;
      }
      purgeTenantCachesFallback();
      resetEntitlements();
      setUser(null);
      setAccountReady(false);
      setUserRoleState(null);
      setPermissions({});
      setRolePermissions({});
      setActivePermissionClientId(null);
      setNeedsAccountSetup(false);
      setMembership(DEFAULT_MEMBERSHIP);
      setTeamMembers([]);
      setSubusersEnabled(false);
      setPendingApproval(false);
      syncedUserId.current = null;
      gateForcedOpen.current = false;
    };

    const syncUser = async (usr: User) => {
      if (syncingUserId.current === usr.id) return;
      const syncGen = syncGenerationRef.current;
      const isStale = () => !active || syncGen !== syncGenerationRef.current || currentUserIdRef.current !== usr.id;
      syncingUserId.current = usr.id;
      let syncSucceeded = false;
      try {
        syncAccountSetupState(usr);

        // Keep profile/membership queries outside the auth state callback.
        // Supabase holds an internal auth lock while dispatching auth events;
        // awaiting another Supabase request from inside that callback can
        // deadlock initialization or leave the app stuck on the auth check.
        const { error: profileUpsertError } = await supabase.from('profiles').upsert({
          id: usr.id,
          email: usr.email,
          display_name: usr.user_metadata?.full_name ?? usr.user_metadata?.name ?? null,
          photo_url: usr.user_metadata?.avatar_url ?? null,
          last_login: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }, { onConflict: 'id' });

        if (profileUpsertError) {
          console.error('Profile sync error:', profileUpsertError);
        }

        // An independent invitation is claimed only after the invitee has
        // authenticated. This prevents creating a second CAPOT workspace for
        // an invited email and binds the membership to the authenticated user.
        if (isStale()) return;

        try {
          const claimedMembership = await claimTeamInvitation();
          if (isStale()) return;
          if (claimedMembership?.isSubuser) {
            setMembership(claimedMembership);
            setSubusersEnabled(true);
          }
        } catch (claimError) {
          console.error('Invitation claim error:', claimError);
        }

        const { data, error: roleError } = await supabase
          .from('profiles')
          .select('user_role, approved')
          .eq('id', usr.id)
          .maybeSingle();

        if (roleError) {
          console.error('Role load error:', roleError);
        }

        if (isStale()) return;
        setUserRoleState(data?.user_role ?? null);
        // Approval gate DISABLED — new users get into the app immediately.
        // Block/revoke remains fully enforced server-side via profiles.blocked
        // + is_user_blocked() + the capot_blocked_users_guard RLS policies.
        setPendingApproval(false);

        const { data: permissionData, error: permissionError } =
          await supabase.rpc('get_my_account_permissions');

        if (isStale()) return;
        if (permissionError) {
          console.error('Permission load error:', permissionError);
          setPermissions({});
          setRolePermissions({});
        } else {
          const loadedRolePermissions = (permissionData || {}) as Record<string, boolean>;
          setRolePermissions(loadedRolePermissions);
          // Until a client is selected, retain the account role and sensible
          // legacy-compatible module defaults. Client-scoped grants replace
          // these defaults after the active profile permission RPC completes.
          setPermissions({ ...loadedRolePermissions, ...buildDefaultUiPermissions(loadedRolePermissions) });
        }

        try {
          const mem = await getMyAccountMembership();
          if (isStale()) return;
          setMembership(mem);
          setSubusersEnabled(true);

          if (!mem.isSubuser) {
            try {
              const members = await listMySubusers();
              if (isStale()) return;
              setTeamMembers(members);
            } catch (teamError) {
              console.error('Subuser list error:', teamError);
              if (!isStale()) setTeamMembers([]);
            }
          } else {
            setTeamMembers([]);
          }
        } catch (memErr) {
          if (!(memErr instanceof SubusersNotEnabledError)) {
            console.error('Membership load error:', memErr);
          }
          if (isStale()) return;
          setSubusersEnabled(false);
          setMembership(DEFAULT_MEMBERSHIP);
          setTeamMembers([]);
        }
        syncSucceeded = true;
      } catch (error) {
        console.error('Auth sync error:', error);
        if (isStale()) return;
        setUserRoleState(null);
        setPermissions({});
        setRolePermissions({});
        setMembership(DEFAULT_MEMBERSHIP);
        setTeamMembers([]);
      } finally {
        if (accountReadyWatchdog.current !== null) {
          clearTimeout(accountReadyWatchdog.current);
          accountReadyWatchdog.current = null;
        }
        if (syncingUserId.current === usr.id) syncingUserId.current = null;
        if (!isStale()) {
          if (syncSucceeded) syncedUserId.current = usr.id;
          setAccountReady(true);
        }
      }
    };

    const deferUserSync = (usr: User) => {
      if (syncedUserId.current === usr.id) {
        if (active) setAccountReady(true);
        return;
      }
      // Arm the account-ready watchdog every time a user sync is deferred, so
      // a hanging background sync never leaves the app on the spinner — this
      // covers both initial session restore and later SIGNED_IN events.
      const syncGen = syncGenerationRef.current;
      if (accountReadyWatchdog.current !== null) clearTimeout(accountReadyWatchdog.current);
      accountReadyWatchdog.current = window.setTimeout(() => {
        if (!active || syncGen !== syncGenerationRef.current || currentUserIdRef.current !== usr.id) return;
        gateForcedOpen.current = true;
        setAccountReady(true);
      }, 12000);
      window.setTimeout(() => {
        if (active) void syncUser(usr);
      }, 0);
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;

      const nextUser = session?.user ?? null;
      const prevUserId = currentUserIdRef.current;
      currentUserIdRef.current = nextUser?.id ?? null;
      if (nextUser && prevUserId && prevUserId !== nextUser.id) {
        syncGenerationRef.current += 1;
        syncedUserId.current = null;
        gateForcedOpen.current = false;
      }
      setUser(nextUser);
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
        if (!nextUser || syncedUserId.current !== nextUser.id) {
          gateForcedOpen.current = false;
          setAccountReady(false);
        }
      }

      // INITIAL_SESSION is handled by the explicit getSession() call below.
      // For all later auth events, defer the database work until after the
      // auth callback has released Supabase's internal lock.
      if (event === 'INITIAL_SESSION') {
        initialSessionHandled = true;
        if (!nextUser) clearAuthState();
        return;
      }

      if (nextUser) {
        deferUserSync(nextUser);
      } else {
        clearAuthState();
      }
    });

    void (async () => {
      try {
        const { data: { session }, error } = await supabase.auth.getSession();

        if (!active) return;
        if (error) {
          console.error('Auth session check error:', error);
          clearAuthState();
          return;
        }

        const sessionUser = session?.user ?? null;
        currentUserIdRef.current = sessionUser?.id ?? null;
        setUser(sessionUser);
        if (!sessionUser || syncedUserId.current !== sessionUser.id) {
          gateForcedOpen.current = false;
          setAccountReady(false);
        }

        if (sessionUser) {
          // Do not block the auth gate on profile/RPC/database work.
          // deferUserSync() arms the single accountReadyWatchdog timer.
          deferUserSync(sessionUser);
        } else if (!initialSessionHandled) {
          clearAuthState();
        }
      } catch (error) {
        console.error('Failed to initialize auth session:', error);
        clearAuthState();
      } finally {
        if (loadingWatchdog.current !== null) {
          clearTimeout(loadingWatchdog.current);
          loadingWatchdog.current = null;
        }
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      clearWatchdogs();
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadClientPermissions = async () => {
      if (!user) {
        if (!cancelled) setPermissions({});
        return;
      }

      // Non-subusers: standalone Accountant / Bookkeeper accounts.
      // On their own dashboard they keep their full role permission set.
      // When a specific client is active, load the effective per-client grant
      // so a shared client (invited by a Business Owner) restricts exactly the
      // functions that were granted — own clients still resolve to all-true
      // server-side. Fallback to role permissions while loading / on error so
      // the route guard never flickers them into a redirect loop.
      if (!membership.isSubuser) {
        const fallbackRolePerms = { ...rolePermissions, ...buildDefaultUiPermissions(rolePermissions) };
        if (!activePermissionClientId) {
          if (!cancelled) setPermissions(fallbackRolePerms);
          return;
        }
        // Keep role permissions while loading so own workspaces never flicker to "Dashboard access is disabled".
        if (!cancelled) setPermissions(prev => (Object.keys(prev).length > 0 ? prev : fallbackRolePerms));
        try {
          const { data, error } = await supabase.rpc('get_my_client_permissions', {
            p_client_id: activePermissionClientId,
          });
          if (error) throw error;
          if (!cancelled) {
            const rawBase = (data && typeof data === 'object' ? data : {}) as Record<string, boolean>;
            const base = Object.keys(rawBase).length > 0 ? rawBase : rolePermissions;
            let ui: Record<string, boolean> = buildDefaultUiPermissions(base);
            try {
              const { data: uiData, error: uiError } = await supabase.rpc('get_my_client_ui_permissions', { p_client_id: activePermissionClientId });
              if (uiError) throw uiError;
              ui = { ...ui, ...((uiData || {}) as Record<string, boolean>) };
            } catch (uiError) {
              // Older deployments have not applied the granular migration yet.
              // Keep the pre-existing role-based access until that migration is installed.
              console.info('Granular UI permission migration not installed; using base permissions.', uiError);
            }
            setPermissions({ ...base, ...ui });
          }
        } catch {
          // Fallback to role permissions for non-subuser accounts so transient RPC errors never lock out the owner.
          if (!cancelled) setPermissions(fallbackRolePerms);
        }
        return;
      }

      // A team member without a selected/authorized client gets no effective
      // capabilities until a client grant is loaded. This prevents a previous
      // client's permissions from leaking while the user switches clients.
      if (!activePermissionClientId) {
        if (!cancelled) setPermissions({});
        return;
      }

      setPermissions({});
      try {
        const { data, error } = await supabase.rpc('get_my_client_permissions', {
          p_client_id: activePermissionClientId,
        });
        if (error) throw error;
        if (!cancelled) {
          const base = (data || {}) as Record<string, boolean>;
          let ui: Record<string, boolean> = buildDefaultUiPermissions(base);
          try {
            const { data: uiData, error: uiError } = await supabase.rpc('get_my_client_ui_permissions', { p_client_id: activePermissionClientId });
            if (uiError) throw uiError;
            ui = { ...ui, ...((uiData || {}) as Record<string, boolean>) };
          } catch (uiError) {
            // A missing migration must not break existing team access. The base
            // server permission RPC remains authoritative for legacy deployments.
            console.info('Granular UI permission migration not installed; using base permissions.', uiError);
          }
          setPermissions({ ...base, ...ui });
        }
      } catch (error) {
        console.error('Client permission load error:', error);
        if (!cancelled) setPermissions({});
      }
    };

    void loadClientPermissions();
    return () => { cancelled = true; };
  }, [user?.id, membership.isSubuser, activePermissionClientId, rolePermissions]);

  const hasPermission = (permission: string) => {
    // True account owners (and the developer) retain unrestricted access.
    // Standalone Accountant/Bookkeeper accounts use the role permissions
    // returned by get_my_account_permissions(), while team subusers use their
    // client-specific effective permissions.
    if (isAdmin || (userRole === 'owner' && !membership.isSubuser && !activePermissionClientId)) return true;
    // Standalone (non-subuser) accounts with no active permission client must not be locked out.
    if (
      !membership.isSubuser &&
      (userRole === 'owner' || userRole === 'accountant' || userRole === 'accounting_firm') &&
      Object.keys(permissions).length === 0
    ) return true;
    return Boolean(permissions[permission]);
  };

  const setUserRole = async (role: string | null) => {
    if (user) {
      const { error } = await supabase.from('profiles').upsert(
        { id: user.id, user_role: role, updated_at: new Date().toISOString() },
        { onConflict: 'id' }
      );
      if (error) {
        console.error('Set role error:', error);
        throw error;
      }
    }
    setUserRoleState(role);
    if (user && role) {
      try {
        const { data: permissionData, error: permissionError } =
          await supabase.rpc('get_my_account_permissions');
        if (!permissionError && permissionData) {
          const loadedRolePermissions = permissionData as Record<string, boolean>;
          setRolePermissions(loadedRolePermissions);
          if (!activePermissionClientId) {
            setPermissions({ ...loadedRolePermissions, ...buildDefaultUiPermissions(loadedRolePermissions) });
          }
        }
      } catch (permErr) {
        console.error('Role permission refresh error:', permErr);
      }
    }
  };

  const completeAccountSetup = async (password: string) => {
    if (!user) throw new Error('You must be signed in to complete account setup.');
    if (password.length < 10) throw new Error('Password must be at least 10 characters.');
    const { data, error } = await supabase.auth.updateUser({
      password,
      data: { ...user.user_metadata, account_password_set: true },
    });
    if (error) throw error;
    setUser(data.user || user);
    setNeedsAccountSetup(false);
  };

  const refreshTeamMembers = async () => {
    if (!subusersEnabled || membership.isSubuser) return;
    try { setTeamMembers(await listMySubusers()); } catch (e) { console.error(e); }
  };

  const signOut = async () => {
    syncGenerationRef.current += 1;
    currentUserIdRef.current = null;
    syncedUserId.current = null;
    gateForcedOpen.current = false;
    purgeTenantCachesFallback();
    resetEntitlements();
    setPermissions({});
    setRolePermissions({});
    setActivePermissionClientId(null);
    await supabase.auth.signOut();
  };

  // Developer-approval gate: a signed-in but not-yet-approved user sees only
  // this screen. Nothing in the app (data loads, writes, AccountingContext)
  // is reachable until an admin flips profiles.approved = true.
  if (pendingApproval) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0f172a', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ maxWidth: 420, width: '100%', background: '#1e293b', border: '1px solid #334155', borderRadius: 16, padding: 32, textAlign: 'center' }}>
          <div style={{ width: 56, height: 56, margin: '0 auto 16px', borderRadius: '50%', background: '#f59e0b22', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>⏳</div>
          <h1 style={{ color: '#f1f5f9', fontSize: 20, fontWeight: 700, margin: '0 0 8px' }}>Account Pending Approval</h1>
          <p style={{ color: '#94a3b8', fontSize: 14, lineHeight: 1.6, margin: '0 0 24px' }}>
            Your account <strong style={{ color: '#e2e8f0' }}>{user?.email}</strong> has been created and is waiting for the developer to approve it.
            You will be able to use the app once approval is granted — this usually takes less than 24 hours.
          </p>
          <button
            onClick={() => { void signOut(); }}
            style={{ background: '#0ea5e9', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 20px', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={{
      user, loading, accountReady, pendingApproval, isAdmin, userRole, permissions, hasPermission, setUserRole, signOut,
      needsAccountSetup, completeAccountSetup,
      subusersEnabled, membership, isSubuser: membership.isSubuser, teamMembers, refreshTeamMembers, setActivePermissionClientId,
    }}>
      {children}
    </AuthContext.Provider>
  );
}
