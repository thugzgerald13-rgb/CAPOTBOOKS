// supabase/functions/managed-staff/index.ts
//
// Managed staff login provisioning. Staff are NOT independent CAPOT webapp
// accounts. The inviter owns the staff credential, membership and workspace.
// A hidden Supabase auth identity is used only as the technical login/session
// identity; it is never treated as a standalone CAPOT business/account owner.
//
// Serve pattern matches the proven eis-transmit function (deno.land/std serve).
// The supabase-js client is pinned to a specific esm.sh release so the Edge
// Function bundles reliably and the CORS preflight (OPTIONS) always answers
// with HTTP 200 + Access-Control headers, even before any business logic runs.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://capotbooks.pages.dev',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
];

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || '';
  const extra = (Deno.env.get('STAFF_ALLOWED_ORIGINS') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowlist = new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra]);
  const allowedOrigin = allowlist.has(origin) ? origin : 'https://capotbooks.pages.dev';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Vary': 'Origin',
    'Access-Control-Allow-Headers':
      'authorization, x-client-info, apikey, content-type, prefer, x-client-ref',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
  };
}

function httpError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  });
}

function normalizeLogin(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

async function getCaller(req: Request, admin: ReturnType<typeof createClient>) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) throw httpError('Not authenticated', 401);
  const token = authHeader.slice('Bearer '.length);
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw httpError('Not authenticated', 401);
  return data.user;
}

serve(async (req) => {
  // CORS preflight — answer FIRST, before any env / auth / DB work, so the
  // browser never sees a non-200 on OPTIONS (which surfaces as a CORS error).
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: getCorsHeaders(req) });
  }
  if (req.method !== 'POST') return json(req, { error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return json(req, { error: 'Server configuration is incomplete' }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const caller = await getCaller(req, admin);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? 'create');

    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('role, user_role, display_name, blocked, trial_ends_at, subscription_plan, subscription_status, subscription_expires_at')
      .eq('id', caller.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (profile?.blocked) {
      throw httpError('Your account access is currently blocked', 403);
    }

    const isServerAdmin = profile?.role === 'admin';
    if (
      !isServerAdmin &&
      !['owner', 'business', 'accountant', 'bookkeeper', 'accounting_firm'].includes(
        String(profile?.user_role ?? '').toLowerCase()
      )
    ) {
      throw httpError('Only a Business Owner, Accountant, or Bookkeeper can manage staff', 403);
    }

    // Security (H-06): Creating or resetting managed staff credentials requires an
    // active `team` module entitlement or active trial (`remove` stays allowed so
    // an expired owner can always revoke staff credentials).
    if (action !== 'remove' && !isServerAdmin) {
      const nowIso = new Date().toISOString();
      const { data: teamMod } = await admin
        .from('account_modules')
        .select('module, expires_at')
        .eq('user_id', caller.id)
        .eq('module', 'team')
        .gt('expires_at', nowIso)
        .maybeSingle();
      const trialActive =
        Boolean(profile?.trial_ends_at) &&
        new Date(profile.trial_ends_at).getTime() > Date.now();
      const legacyEnterprise =
        String(profile?.subscription_plan || '') === 'enterprise' &&
        String(profile?.subscription_status || 'active') === 'active' &&
        (!profile?.subscription_expires_at || new Date(profile.subscription_expires_at).getTime() > Date.now());
      if (!teamMod && !trialActive && !legacyEnterprise) {
        throw httpError('Managing staff logins requires an active Team & Payroll subscription.', 403);
      }
    }

    // ---- create / reactivate a managed staff login ----------------------
    if (action === 'create') {
      const loginName = normalizeLogin(body.loginName);
      const password = String(body.password ?? '');
      const displayName = String(body.displayName ?? '').trim() || null;

      if (!/^[a-z0-9._-]{3,32}$/.test(loginName)) {
        throw httpError(
          'Staff Login must be 3-32 characters using lowercase letters, numbers, dot, underscore, or hyphen',
          400
        );
      }
      if (password.length < 10) throw httpError('Staff password must be at least 10 characters', 400);

      const { count: ownerClientCount, error: clientsError } = await admin
        .from('clients')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', caller.id);
      if (clientsError) throw clientsError;
      if (!ownerClientCount) {
        throw httpError('Create at least one client before creating managed staff logins', 400);
      }

      const { data: existing, error: existingError } = await admin
        .from('account_managed_staff_credentials')
        .select('id, auth_user_id, owner_user_id, is_active')
        .eq('login_name', loginName)
        .maybeSingle();
      if (existingError) throw existingError;

      let authUserId: string;
      const syntheticEmailSuffix = existing?.auth_user_id ?? crypto.randomUUID();
      let memberEmail = `staff+${syntheticEmailSuffix}@staff.capot.app`;

      if (existing && existing.owner_user_id !== caller.id) {
        throw httpError('That Staff Login is already in use. Choose another login.', 409);
      }

      if (existing) {
        authUserId = existing.auth_user_id;
        const { data: existingAuth } = await admin.auth.admin.getUserById(authUserId);
        if (existingAuth?.user?.email) {
          memberEmail = existingAuth.user.email;
        }
        const { error } = await admin.auth.admin.updateUserById(authUserId, {
          password,
          ban_duration: 'none',
          user_metadata: {
            managed_staff: true,
            managed_by_owner_id: caller.id,
            display_name: displayName,
          },
        });
        if (error) throw error;
      } else {
        const { data: created, error } = await admin.auth.admin.createUser({
          email: memberEmail,
          password,
          email_confirm: true,
          user_metadata: {
            managed_staff: true,
            managed_by_owner_id: caller.id,
            display_name: displayName,
          },
          app_metadata: { managed_staff: true },
        });
        if (error || !created.user) throw error ?? new Error('Could not create managed staff login');
        authUserId = created.user.id;
      }

      const { error: linkError } = await admin
        .from('account_team_links')
        .upsert(
          {
            owner_user_id: caller.id,
            member_user_id: authUserId,
            member_email: memberEmail,
            display_name: displayName,
            member_role: 'staff',
            member_kind: 'managed',
            status: 'active',
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'member_user_id' }
        );
      if (linkError) throw linkError;

      const { error: credentialError } = await admin
        .from('account_managed_staff_credentials')
        .upsert(
          {
            owner_user_id: caller.id,
            auth_user_id: authUserId,
            login_name: loginName,
            display_name: displayName,
            is_active: true,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'auth_user_id' }
        );
      if (credentialError) throw credentialError;

      const { error: profileUpsertError } = await admin
        .from('profiles')
        .upsert(
          {
            id: authUserId,
            user_role: 'staff',
            display_name: displayName,
            approved: true,
            approved_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        );
      if (profileUpsertError) throw profileUpsertError;

      return json(req, { loginName, displayName, memberRole: 'staff', managed: true });
    }

    // ---- reset / remove operate on an existing team member ---------------
    const userId = String(body.userId ?? '');
    if (!userId) throw httpError('Staff member is required', 400);

    const { data: link, error: linkQueryError } = await admin
      .from('account_team_links')
      .select('id, owner_user_id, member_user_id, member_kind, member_role, status')
      .eq('owner_user_id', caller.id)
      .eq('member_user_id', userId)
      .maybeSingle();
    if (linkQueryError) throw linkQueryError;
    if (!link) throw httpError('Team member not found', 404);

    if (action === 'reset') {
      if (link.member_kind !== 'managed' || link.member_role !== 'staff') {
        throw httpError('Only managed staff credentials can be reset here', 403);
      }
      const temporaryPassword = `${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}Aa1!`;
      const { error } = await admin.auth.admin.updateUserById(userId, { password: temporaryPassword });
      if (error) throw error;
      return json(req, { temporaryPassword });
    }

    if (action === 'remove') {
      if (link.member_kind === 'managed') {
        const { error: credentialError } = await admin
          .from('account_managed_staff_credentials')
          .update({ is_active: false, updated_at: new Date().toISOString() })
          .eq('owner_user_id', caller.id)
          .eq('auth_user_id', userId);
        if (credentialError) throw credentialError;
      }
      const { error: disableError } = await admin
        .from('account_team_links')
        .update({ status: 'disabled', updated_at: new Date().toISOString() })
        .eq('owner_user_id', caller.id)
        .eq('member_user_id', userId);
      if (disableError) throw disableError;
      if (link.member_kind === 'managed') {
        // Revoke active sessions and prevent refresh token reuse for removed managed staff.
        const { error: banError } = await admin.auth.admin.updateUserById(userId, { ban_duration: '876000h' });
        if (banError) throw banError;
      }
      return json(req, { removed: true });
    }

    throw httpError('Unsupported staff action', 400);
  } catch (error: any) {
    const status = typeof error?.status === 'number' ? error.status : 500;
    if (status >= 500) {
      console.error('managed-staff error:', error);
      return json(req, { error: 'Unable to complete staff management request. Please try again.' }, 500);
    }
    const message = error instanceof Error ? error.message : 'Request rejected';
    return json(req, { error: message }, status);
  }
});
