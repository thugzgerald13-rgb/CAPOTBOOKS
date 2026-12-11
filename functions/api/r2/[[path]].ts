/**
 * Cloudflare Pages Function — Hardened R2 object-storage gateway for CAPOT Books.
 *
 * Route:  /api/r2/<bucket>/<key...>
 *   PUT/POST — upload object body (authenticated user + tenant write permission + paid/trial storage check)
 *              OR POST with X-R2-Action: sign to mint a short-lived single-object signed GET URL
 *   GET/HEAD — download object (Authorization: Bearer <user_jwt> OR short-lived ?exp=&sig= HMAC)
 *   DELETE   — delete object (authenticated user + tenant delete/owner permission)
 *
 * Security controls (C-01 hardening):
 *   1. Strict JWT validation: requires HS256, role === 'authenticated', valid UUID `sub`, and unexpired `exp`
 *      (rejects public VITE_SUPABASE_ANON_KEY and forged tokens).
 *   2. Per-tenant path authorization against Supabase RLS / RPCs (`client-files/<clientId>/...` and
 *      `receipts/<userId>/...`) + Free Core upload block.
 *   3. Bounded stream reader enforcing MAX_UPLOAD_BYTES regardless of Content-Length / chunked encoding.
 *   4. Same-origin Stored XSS prevention: strict allowlist for inline MIME types, `X-Content-Type-Options: nosniff`,
 *      `Content-Security-Policy: sandbox`, and `Content-Disposition: attachment` for HTML/SVG/scripts.
 *   5. Short-lived object-scoped HMAC URLs (`?exp=&sig=`) instead of leaking raw Supabase JWTs in query params.
 */
export interface Env {
  FILES: R2Bucket;
  SUPABASE_JWT_SECRET?: string;
  R2_SIGNING_SECRET?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

interface AuthCaller {
  sub: string;
  email?: string;
  token: string;
}

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };
const ALLOWED_BUCKETS = new Set(['client-files', 'receipts']);
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB hard server cap per object
const MAX_SIGN_TTL_SEC = 900; // 15 minutes max for signed download URLs
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Strictly safe non-script MIME types allowed for inline preview (<img> / PDF <iframe>).
// HTML, SVG, XML, JS, etc. are always forced to `application/octet-stream` + `attachment`.
const SAFE_INLINE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

function getSigningSecretBytes(env: Env): Uint8Array {
  const configured = env.R2_SIGNING_SECRET || env.SUPABASE_JWT_SECRET;
  if (configured && configured.length >= 16) {
    return new TextEncoder().encode(`capot-r2-url-v1:${configured}`);
  }
  throw new Error('Configure R2_SIGNING_SECRET or SUPABASE_JWT_SECRET to sign download URLs.');
}

function hasStableSigningSecret(env: Env): boolean {
  const configured = env.R2_SIGNING_SECRET || env.SUPABASE_JWT_SECRET;
  return Boolean(configured && configured.length >= 16);
}

function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...(extraHeaders || {}) },
  });
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signObjectDownload(r2Key: string, expUnix: number, env: Env): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    getSigningSecretBytes(env),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const msg = new TextEncoder().encode(`GET\n${r2Key}\n${expUnix}`);
  const sig = await crypto.subtle.sign('HMAC', key, msg);
  return b64urlEncode(new Uint8Array(sig));
}

async function verifyObjectDownloadSig(r2Key: string, expRaw: string | null, sigRaw: string | null, env: Env): Promise<boolean> {
  if (!expRaw || !sigRaw || !/^\d+$/.test(expRaw)) return false;
  const expUnix = Number(expRaw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(expUnix) || expUnix < nowSec || expUnix > nowSec + MAX_SIGN_TTL_SEC + 60) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      getSigningSecretBytes(env),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const msg = new TextEncoder().encode(`GET\n${r2Key}\n${expUnix}`);
    return await crypto.subtle.verify('HMAC', key, b64urlDecode(sigRaw), msg);
  } catch {
    return false;
  }
}

async function authenticateSupabaseUser(token: string, env: Env): Promise<AuthCaller | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(headerB64)));
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(payloadB64)));

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload?.exp !== 'number' || payload.exp < nowSec) return null;
    // Reject `anon` / service keys lacking an authenticated end-user subject.
    if (payload?.role !== 'authenticated') return null;
    if (typeof payload?.sub !== 'string' || !UUID_RE.test(payload.sub)) return null;

    if (env.SUPABASE_JWT_SECRET) {
      if (header?.alg !== 'HS256') return null;
      const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(env.SUPABASE_JWT_SECRET),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
      const ok = await crypto.subtle.verify('HMAC', key, b64urlDecode(sigB64), data);
      if (!ok) return null;
      return { sub: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined, token };
    }

    const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
    const anon = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
    if (!url || !anon) return null;
    const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: anon, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const user: any = await res.json();
    if (!user?.id || !UUID_RE.test(String(user.id))) return null;
    return { sub: String(user.id), email: user.email, token };
  } catch {
    return null;
  }
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (auth && auth.slice(0, 7).toLowerCase() === 'bearer ') {
    const t = auth.slice(7).trim();
    return t || null;
  }
  return null;
}

function getSupabaseRestConfig(env: Env): { baseUrl: string; anonKey: string } | null {
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '';
  if (!url || !anonKey) return null;
  return { baseUrl: url, anonKey };
}

async function fetchCallerEntitlements(caller: AuthCaller, env: Env): Promise<any | null> {
  const cfg = getSupabaseRestConfig(env);
  if (!cfg) return null;
  const res = await fetch(`${cfg.baseUrl}/rest/v1/rpc/get_my_entitlements`, {
    method: 'POST',
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${caller.token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

async function isCallerServerAdmin(caller: AuthCaller, env: Env): Promise<boolean> {
  const ent = await fetchCallerEntitlements(caller, env);
  if (ent && ent.is_admin === true) return true;
  const cfg = getSupabaseRestConfig(env);
  if (!cfg) return false;
  const res = await fetch(
    `${cfg.baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(caller.sub)}&select=role`,
    { headers: { apikey: cfg.anonKey, Authorization: `Bearer ${caller.token}` } },
  );
  if (!res.ok) return false;
  const rows: any[] = await res.json().catch(() => []);
  return Array.isArray(rows) && rows[0]?.role === 'admin';
}

async function canCallerAccessClient(
  caller: AuthCaller,
  clientId: string,
  permission: 'read' | 'edit_transactions' | 'delete_transactions',
  env: Env,
): Promise<boolean> {
  const cfg = getSupabaseRestConfig(env);
  if (!cfg) return false;

  const rpcRes = await fetch(`${cfg.baseUrl}/rest/v1/rpc/can_access_client_operation`, {
    method: 'POST',
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${caller.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_client_id: clientId, p_permission: permission }),
  });

  if (rpcRes.ok) {
    const allowed = await rpcRes.json().catch(() => false);
    return allowed === true;
  }

  // Fallback only if `can_access_client_operation` migration is absent: check direct client ownership via RLS.
  if (rpcRes.status === 404) {
    const filter =
      permission === 'read'
        ? `id=eq.${encodeURIComponent(clientId)}&select=id`
        : `id=eq.${encodeURIComponent(clientId)}&user_id=eq.${encodeURIComponent(caller.sub)}&select=id`;
    const fallbackRes = await fetch(`${cfg.baseUrl}/rest/v1/clients?${filter}`, {
      headers: { apikey: cfg.anonKey, Authorization: `Bearer ${caller.token}` },
    });
    if (!fallbackRes.ok) return false;
    const rows: any[] = await fallbackRes.json().catch(() => []);
    return Array.isArray(rows) && rows.length > 0;
  }

  return false;
}

async function hasActiveStorageEntitlement(caller: AuthCaller, env: Env): Promise<boolean> {
  const ent = await fetchCallerEntitlements(caller, env);
  if (!ent) return false; // Fail closed when entitlements cannot be verified
  if (ent.is_admin === true) return true;
  const serverNow = ent.server_now ? new Date(ent.server_now).getTime() : Date.now();
  const trialActive = Boolean(ent.trial_ends_at) && new Date(ent.trial_ends_at).getTime() > serverNow;
  const paidModules = Array.isArray(ent.modules)
    ? ent.modules.filter((m: any) => !m?.expires_at || new Date(m.expires_at).getTime() > serverNow)
    : [];
  if (!trialActive && paidModules.length === 0) return false;
  if (typeof ent.storage_limit_gb === 'number' && ent.storage_limit_gb <= 0) return false;
  return true;
}

async function authorizeBucketOperation(
  caller: AuthCaller,
  bucket: string,
  key: string,
  op: 'read' | 'write' | 'delete',
  env: Env,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const firstSlash = key.indexOf('/');
  const scopeId = (firstSlash >= 0 ? key.slice(0, firstSlash) : '').trim();
  const remainder = firstSlash >= 0 ? key.slice(firstSlash + 1).trim() : '';
  if (!scopeId || !remainder || key.includes('..') || key.includes('\\') || /[\x00-\x1f]/.test(key)) {
    return { ok: false, status: 400, error: 'Invalid object key path.' };
  }

  if (bucket === 'client-files') {
    const perm = op === 'read' ? 'read' : op === 'write' ? 'edit_transactions' : 'delete_transactions';
    const allowed = await canCallerAccessClient(caller, scopeId, perm, env);
    if (!allowed) {
      return { ok: false, status: 403, error: 'Forbidden: insufficient client workspace permissions.' };
    }
    if (op === 'write') {
      const storageAllowed = await hasActiveStorageEntitlement(caller, env);
      if (!storageAllowed) {
        return { ok: false, status: 403, error: 'Cloud file uploads require an active trial or paid plan.' };
      }
    }
    return { ok: true };
  }

  if (bucket === 'receipts') {
    if (op === 'write') {
      if (scopeId !== caller.sub) {
        return { ok: false, status: 403, error: 'Forbidden: payment receipts must be uploaded under your own user ID.' };
      }
      return { ok: true };
    }
    if (op === 'read') {
      if (scopeId === caller.sub || (await isCallerServerAdmin(caller, env))) {
        return { ok: true };
      }
      return { ok: false, status: 403, error: 'Forbidden: receipt access denied.' };
    }
    if (op === 'delete') {
      if (await isCallerServerAdmin(caller, env)) return { ok: true };
      return { ok: false, status: 403, error: 'Forbidden: only admins may delete payment receipts.' };
    }
  }

  return { ok: false, status: 400, error: 'Unsupported bucket.' };
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        return null;
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function sanitizeFilename(key: string): string {
  const base = key.split('/').pop() || 'download';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'download';
}

function parseRange(range: string): R2Range {
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return { offset: 0 };
  const start = m[1] ? parseInt(m[1], 10) : undefined;
  const end = m[2] ? parseInt(m[2], 10) : undefined;
  if (start === undefined && end !== undefined) return { suffix: end };
  if (start === undefined) return { offset: 0 };
  if (end === undefined) return { offset: start };
  return { offset: start, length: Math.max(1, end - start + 1) };
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env, params } = context;
  const url = new URL(request.url);

  if (!env.FILES) {
    return json({ error: 'R2 bucket binding "FILES" is not configured.' }, 503);
  }

  const rawPathJoined = Array.isArray(params.path) ? params.path.join('/') : String(params.path || '');
  let rawPath: string;
  try {
    rawPath = decodeURIComponent(rawPathJoined);
  } catch {
    return json({ error: 'Malformed object path encoding.' }, 400);
  }
  const slashIdx = rawPath.indexOf('/');
  if (slashIdx < 0) return json({ error: 'Path must be /api/r2/<bucket>/<key>.' }, 400);

  const bucket = rawPath.slice(0, slashIdx);
  const key = rawPath.slice(slashIdx + 1);
  if (
    !ALLOWED_BUCKETS.has(bucket) ||
    !key ||
    key.startsWith('/') ||
    key.includes('..') ||
    key.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(key)
  ) {
    return json({ error: 'Invalid bucket or object key.' }, 400);
  }
  const r2Key = `${bucket}/${key}`;
  const method = request.method.toUpperCase();

  // ---- Download via short-lived object-scoped HMAC URL (?exp=&sig=) ----
  if ((method === 'GET' || method === 'HEAD') && !extractBearerToken(request)) {
    const expParam = url.searchParams.get('exp');
    const sigParam = url.searchParams.get('sig');
    if (!hasStableSigningSecret(env)) {
      return json({ error: 'Signed downloads are unavailable until R2_SIGNING_SECRET or SUPABASE_JWT_SECRET is configured.' }, 503);
    }
    if (!expParam || !sigParam || !(await verifyObjectDownloadSig(r2Key, expParam, sigParam, env))) {
      return json({ error: 'Unauthorized.' }, 401);
    }
  } else {
    // All other requests require a verified authenticated user Bearer JWT
    const bearer = extractBearerToken(request);
    const caller = bearer ? await authenticateSupabaseUser(bearer, env) : null;
    if (!caller) {
      return json({ error: 'Unauthorized.' }, 401);
    }

    // ---- Mint short-lived signed GET URL (POST + X-R2-Action: sign) ----
    if (method === 'POST' && request.headers.get('X-R2-Action') === 'sign') {
      if (!hasStableSigningSecret(env)) {
        return json({ error: 'Signed downloads are unavailable until R2_SIGNING_SECRET or SUPABASE_JWT_SECRET is configured.' }, 503);
      }
      const authz = await authorizeBucketOperation(caller, bucket, key, 'read', env);
      if (!authz.ok) return json({ error: authz.error }, authz.status);
      const body: any = await request.json().catch(() => ({}));
      const ttl = Math.max(30, Math.min(MAX_SIGN_TTL_SEC, Number(body?.expiresIn) || 600));
      const exp = Math.floor(Date.now() / 1000) + ttl;
      const sig = await signObjectDownload(r2Key, exp, env);
      const signedPath = `${url.pathname}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
      return json({ signedUrl: signedPath, expiresAt: exp });
    }

    const op: 'read' | 'write' | 'delete' =
      method === 'GET' || method === 'HEAD'
        ? 'read'
        : method === 'PUT' || method === 'POST'
        ? 'write'
        : method === 'DELETE'
        ? 'delete'
        : 'read';

    if (!['GET', 'HEAD', 'PUT', 'POST', 'DELETE'].includes(method)) {
      return json({ error: `Method ${method} not allowed.` }, 405, { Allow: 'GET, HEAD, PUT, POST, DELETE' });
    }

    const authz = await authorizeBucketOperation(caller, bucket, key, op, env);
    if (!authz.ok) return json({ error: authz.error }, authz.status);

    // ---- Upload ----
    if (method === 'PUT' || method === 'POST') {
      const declaredLen = Number(request.headers.get('Content-Length') || 0);
      if (declaredLen > MAX_UPLOAD_BYTES) {
        return json({ error: 'File exceeds 25 MB upload limit.' }, 413);
      }
      // Prevent silently overwriting payment receipts unless the caller is a verified server admin
      if (bucket === 'receipts') {
        const existing = await env.FILES.head(r2Key);
        if (existing) {
          const isAdmin = await isCallerServerAdmin(caller, env);
          if (!isAdmin || request.headers.get('X-Upsert') !== 'true') {
            return json({ error: 'Receipt already exists and cannot be overwritten.' }, 409);
          }
        }
      }
      const bytes = await readBoundedBody(request, MAX_UPLOAD_BYTES);
      if (bytes === null) {
        return json({ error: 'File exceeds 25 MB upload limit.' }, 413);
      }
      const rawContentType = (request.headers.get('Content-Type') || 'application/octet-stream')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const storedContentType = SAFE_INLINE_MIMES.has(rawContentType) || rawContentType === 'application/gzip'
        ? rawContentType
        : 'application/octet-stream';
      const obj = await env.FILES.put(r2Key, bytes, {
        httpMetadata: {
          contentType: storedContentType,
          cacheControl: 'private, max-age=300',
        },
      });
      return json({ key: r2Key, etag: obj.etag, size: obj.size });
    }

    // ---- Delete ----
    if (method === 'DELETE') {
      await env.FILES.delete(r2Key);
      return json({ key: r2Key, deleted: true });
    }
  }

  // ---- Download (GET / HEAD) with anti-XSS security headers ----
  if (method === 'GET' || method === 'HEAD') {
    const rangeHeader = request.headers.get('Range');
    const obj = rangeHeader
      ? await env.FILES.get(r2Key, { range: parseRange(rangeHeader) })
      : await env.FILES.get(r2Key);
    if (!obj) return json({ error: 'Object not found.' }, 404);

    const headers = new Headers();
    const rawMime = (obj.httpMetadata?.contentType || 'application/octet-stream')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const allowInline = SAFE_INLINE_MIMES.has(rawMime);
    const filename = sanitizeFilename(key);

    headers.set('Content-Type', allowInline ? rawMime : 'application/octet-stream');
    headers.set(
      'Content-Disposition',
      allowInline ? `inline; filename="${filename}"` : `attachment; filename="${filename}"`,
    );
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'SAMEORIGIN');
    headers.set(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    );
    headers.set('Cache-Control', 'private, max-age=300');
    headers.set('etag', obj.httpEtag);

    if (rangeHeader && obj.range) {
      const off = obj.range.offset ?? 0;
      const len = obj.range.length ?? (obj.size - off);
      headers.set('Content-Range', `bytes ${off}-${off + len - 1}/${obj.size}`);
      return new Response(method === 'HEAD' ? null : obj.body, { status: 206, headers });
    }
    return new Response(method === 'HEAD' ? null : obj.body, { status: 200, headers });
  }

  return json({ error: `Method ${method} not allowed.` }, 405, { Allow: 'GET, HEAD, PUT, POST, DELETE' });
};
