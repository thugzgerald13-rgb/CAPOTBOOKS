/**
 * r2Storage.ts — Hardened Cloudflare R2 storage gateway client.
 *
 * Drop-in replacement for `supabase.storage.from(bucket)`: exposes the same
 * { upload, remove, getPublicUrl, createSignedUrl, download } shape, so call
 * sites only change `supabase.storage.from('client-files')` →
 * `storageBucket('client-files')`.
 *
 * When `VITE_R2_ENABLED !== 'true'` (the default), every call falls back to
 * Supabase Storage unchanged — zero risk, can be toggled per deploy.
 *
 * Security (C-01 hardening):
 *   * Never embeds the user's Supabase access token in `?token=` URLs.
 *   * `createSignedUrl()` requests a short-lived, single-object HMAC URL
 *     (`?exp=&sig=`) from `POST /api/r2/<bucket>/<key>` (`X-R2-Action: sign`).
 *   * `upload()`, `remove()`, and `download()` send `Authorization: Bearer` headers.
 */
import { supabase } from './supabase';

export const R2_ENABLED = (import.meta as any)?.env?.VITE_R2_ENABLED === 'true';

let cachedToken = '';
supabase.auth.onAuthStateChange((_event, session) => {
  cachedToken = session?.access_token || '';
});
supabase.auth.getSession().then(({ data }) => {
  cachedToken = data.session?.access_token || '';
});

async function getAccessToken(): Promise<string> {
  if (cachedToken) return cachedToken;
  const { data } = await supabase.auth.getSession();
  cachedToken = data.session?.access_token || '';
  return cachedToken;
}

function r2Endpoint(bucket: string, key: string): string {
  return `/api/r2/${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

async function r2Upload(
  bucket: string,
  key: string,
  file: Blob | File | Uint8Array | ArrayBuffer,
  opts?: { contentType?: string; cacheControl?: string; upsert?: boolean },
): Promise<{ error: { message: string } | null }> {
  try {
    const token = await getAccessToken();
    if (!token) return { error: { message: 'Authentication required for upload.' } };
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (opts?.contentType) headers['Content-Type'] = opts.contentType;
    if (opts?.cacheControl) headers['X-Cache-Control'] = opts.cacheControl;
    if (opts?.upsert) headers['X-Upsert'] = 'true';
    const body: BodyInit =
      file instanceof Uint8Array
        ? file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)
        : (file as Blob);
    const res = await fetch(r2Endpoint(bucket, key), { method: 'PUT', headers, body });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { error: { message: `R2 upload failed (${res.status}): ${text.slice(0, 200)}` } };
    }
    return { error: null };
  } catch (e: any) {
    return { error: { message: e?.message || 'R2 upload failed' } };
  }
}

async function r2Remove(bucket: string, keys: string[]): Promise<{ error: { message: string } | null }> {
  try {
    const token = await getAccessToken();
    if (!token) return { error: { message: 'Authentication required for delete.' } };
    for (const key of keys) {
      const res = await fetch(r2Endpoint(bucket, key), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { error: { message: `R2 delete failed (${res.status})` } };
    }
    return { error: null };
  } catch (e: any) {
    return { error: { message: e?.message || 'R2 delete failed' } };
  }
}

async function r2CreateSignedUrl(bucket: string, key: string, ttlSec = 600): Promise<string> {
  const token = await getAccessToken();
  if (!token) throw new Error('Authentication required.');
  const res = await fetch(r2Endpoint(bucket, key), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-R2-Action': 'sign',
    },
    body: JSON.stringify({ expiresIn: ttlSec }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`R2 sign failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = await res.json();
  if (!data?.signedUrl) throw new Error('R2 sign response missing signedUrl.');
  return String(data.signedUrl);
}

/**
 * Supabase-compatible bucket handle.
 * Return type is intentionally loose (`any`) so it is a drop-in for
 * `supabase.storage.from(bucket)` at every existing call site.
 */
export function storageBucket(bucket: 'client-files' | 'receipts' | string): any {
  if (!R2_ENABLED) return supabase.storage.from(bucket as any);

  return {
    upload: (path: string, file: any, opts?: any) => r2Upload(bucket, path, file, opts),
    remove: (paths: string[]) => r2Remove(bucket, paths),
    // Never append raw Bearer JWTs to synchronous public URLs; callers should prefer createSignedUrl().
    getPublicUrl: (path: string) => ({ data: { publicUrl: r2Endpoint(bucket, path) } }),
    createSignedUrl: async (path: string, ttlSec = 600) => {
      try {
        const signedUrl = await r2CreateSignedUrl(bucket, path, ttlSec);
        return { data: { signedUrl }, error: null };
      } catch (e: any) {
        return { data: null, error: { message: e?.message || 'R2 sign failed' } };
      }
    },
    download: async (path: string) => {
      try {
        const token = await getAccessToken();
        if (!token) return { data: null, error: { message: 'Authentication required.' } };
        const res = await fetch(r2Endpoint(bucket, path), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return { data: null, error: { message: `R2 download failed (${res.status})` } };
        const blob = await res.blob();
        return { data: blob, error: null };
      } catch (e: any) {
        return { data: null, error: { message: e?.message || 'R2 download failed' } };
      }
    },
  };
}
