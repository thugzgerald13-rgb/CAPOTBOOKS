// supabase/functions/eis-transmit/index.ts
//
// Hardened server-side BIR EIS transmitter (C-02 remediation):
//   1. Authenticates the caller via Supabase Auth (`admin.auth.getUser(token)`),
//      rejecting anonymous/public-key requests.
//   2. Verifies Accountant/Bookkeeper (or admin) role + active `compliance`
//      module entitlement (paid `compliance` required for production EIS).
//   3. Locks target environment to server-configured `EIS_ENVIRONMENT` so a
//      request body cannot escalate a sandbox deployment to live BIR production.
//   4. Verifies every submitted invoice's Seller TIN belongs to a client
//      workspace accessible by the authenticated caller, and never returns raw
//      RS256 JWS signatures (`jws`) back to the browser (no signing oracle).

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const ENDPOINTS = {
  sandbox: {
    auth: 'https://eis-cert.bir.gov.ph/eis/v1/authenticate',
    submit: 'https://eis-cert.bir.gov.ph/eis/v1/invoice/issuance',
    inquiry: 'https://eis-cert.bir.gov.ph/eis/v1/invoice/inquiry',
  },
  production: {
    auth: 'https://eis.bir.gov.ph/eis/v1/authenticate',
    submit: 'https://eis.bir.gov.ph/eis/v1/invoice/issuance',
    inquiry: 'https://eis.bir.gov.ph/eis/v1/invoice/inquiry',
  },
} as const;

type Env = keyof typeof ENDPOINTS;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// --- base64url helpers ---------------------------------------------------
function bufToB64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function strToBuf(s: string): Uint8Array { return new TextEncoder().encode(s); }

// --- JWS RS256 sign ------------------------------------------------------
async function signJws(payload: object, privateJwk: JsonWebKey, keyId: string): Promise<string> {
  const key = await crypto.subtle.importKey('jwk', privateJwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const header = { alg: 'RS256', typ: 'JWT', kid: keyId };
  const h = bufToB64Url(strToBuf(JSON.stringify(header)));
  const p = bufToB64Url(strToBuf(JSON.stringify(payload)));
  const input = `${h}.${p}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, strToBuf(input));
  return `${input}.${bufToB64Url(sig)}`;
}

// --- AES-256-GCM + RSA-OAEP wrap -----------------------------------------
async function generateAesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}
async function encryptAes(plaintext: string, key: CryptoKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const buf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, strToBuf(plaintext));
  const bytes = new Uint8Array(buf);
  return {
    ciphertext: bufToB64Url(bytes.slice(0, bytes.length - 16)),
    tag: bufToB64Url(bytes.slice(bytes.length - 16)),
    iv: bufToB64Url(iv),
  };
}
async function wrapKey(aesKey: CryptoKey, birJwk: JsonWebKey): Promise<string> {
  const birKey = await crypto.subtle.importKey('jwk', birJwk, { name: 'RSA-OAEP', hash: 'SHA-1' }, false, ['wrapKey']);
  const wrapped = await crypto.subtle.wrapKey('raw', aesKey, birKey, { name: 'RSA-OAEP' });
  return bufToB64Url(wrapped);
}

// --- HMAC-SHA256 request signature ---------------------------------------
async function hmacSig(method: string, path: string, ts: string, body: string, appKey: string) {
  const bodyHash = bufToB64Url(await crypto.subtle.digest('SHA-256', strToBuf(body)));
  const canonical = `${method.toUpperCase()}\n${path}\n${ts}\n${bodyHash}`;
  const key = await crypto.subtle.importKey('raw', strToBuf(appKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, strToBuf(canonical));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

let cachedTokens: Partial<Record<Env, { token: string; expiresAt: number }>> = {};

async function authenticateEis(env: Env, appKey: string, birJwk: JsonWebKey): Promise<string> {
  const hit = cachedTokens[env];
  if (hit && hit.expiresAt > Date.now()) return hit.token;
  const ep = ENDPOINTS[env];
  const aesKey = await generateAesKey();
  const wrapped = await wrapKey(aesKey, birJwk);
  const ts = new Date().toISOString();
  const body = JSON.stringify({ applicationKey: appKey, wrappedSessionKey: wrapped });
  const sig = await hmacSig('POST', new URL(ep.auth).pathname, ts, body, appKey);
  const res = await fetch(ep.auth, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EIS-Timestamp': ts, 'X-EIS-Signature': sig, 'X-EIS-AppKey': appKey },
    body,
  });
  if (!res.ok) throw new Error(`EIS auth failed: ${res.status} ${await res.text()}`);
  const data: any = await res.json();
  const token = data.token || data.accessToken || data.authToken;
  if (!token) throw new Error('EIS auth response missing access token');
  cachedTokens[env] = { token, expiresAt: Date.now() + 5.5 * 3600 * 1000 };
  return token;
}

function normalizeTin9(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 9);
}

function extractInvoiceSellerTin9(inv: any): string {
  const candidate =
    inv?.sellerInfo?.tin ??
    inv?.seller?.tin ??
    inv?.sellerTin ??
    inv?.taxpayerTin ??
    inv?.tin ??
    '';
  return normalizeTin9(candidate);
}

async function authorizeCallerForEis(
  req: Request,
  admin: ReturnType<typeof createClient>,
  targetEnv: Env,
): Promise<{ callerId: string; ownerId: string; isAdmin: boolean; allowedTins: Set<string> }> {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    throw Object.assign(new Error('Authentication required'), { status: 401 });
  }
  const jwt = authHeader.slice('Bearer '.length).trim();
  const { data: authData, error: authErr } = await admin.auth.getUser(jwt);
  if (authErr || !authData?.user) {
    throw Object.assign(new Error('Invalid or expired user session'), { status: 401 });
  }
  const callerId = authData.user.id;

  // Resolve entitlement owner if caller is an active team member
  let ownerId = callerId;
  const { data: link } = await admin
    .from('account_team_links')
    .select('owner_user_id')
    .eq('member_user_id', callerId)
    .eq('status', 'active')
    .maybeSingle();
  if (link?.owner_user_id) ownerId = link.owner_user_id;

  const { data: callerProfile } = await admin
    .from('profiles')
    .select('role, blocked')
    .eq('id', callerId)
    .maybeSingle();
  if (callerProfile?.blocked) {
    throw Object.assign(new Error('Account access is blocked'), { status: 403 });
  }
  const isAdmin = callerProfile?.role === 'admin';

  const { data: ownerProfile } = await admin
    .from('profiles')
    .select('role, user_role, trial_ends_at, subscription_plan, subscription_status, subscription_expires_at')
    .eq('id', ownerId)
    .maybeSingle();

  const ownerRole = String(ownerProfile?.user_role || '').toLowerCase();
  if (!isAdmin && !['accountant', 'bookkeeper', 'accounting_firm'].includes(ownerRole)) {
    throw Object.assign(
      new Error('BIR EIS transmission is restricted to Accounting Firm, Accountant, and Bookkeeper accounts.'),
      { status: 403 },
    );
  }

  const nowIso = new Date().toISOString();
  const { data: compMod } = await admin
    .from('account_modules')
    .select('module, expires_at')
    .eq('user_id', ownerId)
    .eq('module', 'compliance')
    .gt('expires_at', nowIso)
    .maybeSingle();

  const legacyPaid =
    ['pro', 'enterprise'].includes(String(ownerProfile?.subscription_plan || '')) &&
    String(ownerProfile?.subscription_status || 'active') === 'active' &&
    (!ownerProfile?.subscription_expires_at || new Date(ownerProfile.subscription_expires_at).getTime() > Date.now());

  const hasPaidCompliance = isAdmin || Boolean(compMod) || legacyPaid;
  const trialActive =
    Boolean(ownerProfile?.trial_ends_at) &&
    new Date(ownerProfile.trial_ends_at).getTime() > Date.now();

  if (targetEnv === 'production' && !hasPaidCompliance) {
    throw Object.assign(
      new Error('Live production BIR EIS transmission requires an active paid Tax & Compliance subscription.'),
      { status: 403 },
    );
  }
  if (!hasPaidCompliance && !trialActive) {
    throw Object.assign(
      new Error('Active Tax & Compliance entitlement required to use BIR EIS.'),
      { status: 403 },
    );
  }

  // Load allowed 9-digit TINs: owners/admins can transmit for all owned client workspaces;
  // team subusers can transmit ONLY for clients where they explicitly hold edit_transactions permission.
  const allowedTins = new Set<string>();
  if (callerId === ownerId || isAdmin) {
    const { data: ownedClients } = await admin
      .from('clients')
      .select('id, tin')
      .eq('user_id', ownerId);
    for (const c of ownedClients || []) {
      const t = normalizeTin9(c.tin);
      if (t.length === 9) allowedTins.add(t);
    }
  } else {
    const { data: permClients } = await admin
      .from('account_team_client_permissions')
      .select('client_id, permissions')
      .eq('member_user_id', callerId);
    const editableIds = (permClients || [])
      .filter((p: any) => p?.permissions?.edit_transactions === true)
      .map((p: any) => String(p.client_id));
    if (editableIds.length > 0) {
      const { data: sharedRows } = await admin
        .from('clients')
        .select('tin')
        .eq('user_id', ownerId)
        .in('id', editableIds);
      for (const c of sharedRows || []) {
        const t = normalizeTin9(c.tin);
        if (t.length === 9) allowedTins.add(t);
      }
    }
  }

  return { callerId, ownerId, isAdmin, allowedTins };
}

async function handleSubmit(
  env: Env,
  invoices: any[],
  secrets: { appKey: string; privateJwk: JsonWebKey; birJwk: JsonWebKey; keyId: string },
) {
  if (!Array.isArray(invoices) || invoices.length === 0 || invoices.length > 100) {
    throw new Error('Batch must contain 1–100 invoices');
  }
  const token = await authenticateEis(env, secrets.appKey, secrets.birJwk);
  const signed = await Promise.all(invoices.map(inv => signJws(inv, secrets.privateJwk, secrets.keyId)));
  const aesKey = await generateAesKey();
  const enc = await encryptAes(JSON.stringify({ invoices: signed }), aesKey);
  const wrapped = await wrapKey(aesKey, secrets.birJwk);
  const ep = ENDPOINTS[env];
  const ts = new Date().toISOString();
  const body = JSON.stringify({ wrappedSessionKey: wrapped, iv: enc.iv, tag: enc.tag, ciphertext: enc.ciphertext });
  const sig = await hmacSig('POST', new URL(ep.submit).pathname, ts, body, secrets.appKey);
  const res = await fetch(ep.submit, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-EIS-Timestamp': ts, 'X-EIS-Signature': sig, 'X-EIS-AppKey': secrets.appKey },
    body,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`EIS submit failed: ${res.status} ${JSON.stringify(data)}`);
  // Security (C-02): never echo raw RS256 `jws` strings back to callers.
  return {
    batchId: data.batchId || data.submissionId || `batch-${Date.now()}`,
    submittedAt: new Date().toISOString(),
    rawResponse: data,
  };
}

async function handleInquiry(env: Env, ids: string[], secrets: { appKey: string; birJwk: JsonWebKey }) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100) {
    throw new Error('Inquiry must contain 1–100 EIS unique IDs');
  }
  const token = await authenticateEis(env, secrets.appKey, secrets.birJwk);
  const ep = ENDPOINTS[env];
  const ts = new Date().toISOString();
  const body = JSON.stringify({ eisUniqueIds: ids });
  const sig = await hmacSig('POST', new URL(ep.inquiry).pathname, ts, body, secrets.appKey);
  const res = await fetch(ep.inquiry, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-EIS-Timestamp': ts, 'X-EIS-Signature': sig, 'X-EIS-AppKey': secrets.appKey },
    body,
  });
  if (!res.ok) throw new Error(`EIS inquiry failed: ${res.status}`);
  const data: any = await res.json();
  return { results: (data.results || []).map((r: any) => ({ eisUniqueId: r.eisUniqueId, code: r.code || r.ackCode || 'UNKNOWN', message: r.message, receivedAt: r.receivedAt })) };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: 'Server configuration is incomplete' }, 500);
  }
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const body = await req.json().catch(() => ({}));
    const configuredEnv: Env = Deno.env.get('EIS_ENVIRONMENT') === 'production' ? 'production' : 'sandbox';
    const requestedEnv = body?.environment === 'production' ? 'production' : 'sandbox';
    if (requestedEnv === 'production' && configuredEnv !== 'production') {
      return json({ error: 'Production EIS environment is not enabled on this server.' }, 403);
    }
    const env: Env = requestedEnv;

    const authz = await authorizeCallerForEis(req, admin, env);

    const appKey = Deno.env.get('EIS_APP_KEY');
    const privateJwkRaw = Deno.env.get('EIS_SIGNING_PRIVATE_JWK');
    const birJwkRaw = Deno.env.get('EIS_BIR_PUBLIC_JWK');
    if (!appKey || !privateJwkRaw || !birJwkRaw) {
      return json({ error: 'EIS secrets not configured (EIS_APP_KEY, EIS_SIGNING_PRIVATE_JWK, EIS_BIR_PUBLIC_JWK)' }, 500);
    }
    const privateJwk = JSON.parse(privateJwkRaw);
    const birJwk = JSON.parse(birJwkRaw);
    const keyId = Deno.env.get('EIS_SIGNING_KEY_ID') || 'default';
    const secrets = { appKey, privateJwk, birJwk, keyId };

    let result: any;
    if (body.action === 'submit') {
      const invoices: any[] = Array.isArray(body.payload?.invoices) ? body.payload.invoices : [];
      if (!authz.isAdmin) {
        for (const inv of invoices) {
          const sellerTin = extractInvoiceSellerTin9(inv);
          if (!sellerTin || !authz.allowedTins.has(sellerTin)) {
            return json(
              { error: 'Forbidden: invoice Seller TIN does not match an authorized client workspace.' },
              403,
            );
          }
        }
      }
      result = await handleSubmit(env, invoices, secrets);
    } else if (body.action === 'inquiry') {
      result = await handleInquiry(env, body.payload?.eisUniqueIds || [], { appKey, birJwk });
    } else if (body.action === 'auth-test') {
      await authenticateEis(env, appKey, birJwk);
      result = { ok: true, message: 'Authenticated to EIS ' + env };
    } else {
      return json({ error: 'Unknown action: ' + String(body.action || '') }, 400);
    }

    return json(result, 200);
  } catch (e: any) {
    const status = typeof e?.status === 'number' ? e.status : 500;
    return json({ error: e?.message || String(e) }, status);
  }
});
