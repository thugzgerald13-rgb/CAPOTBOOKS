// API keys + webhooks + payment gateway config (Run 024 / T024).
// Hardened (Wave 4A):
//   * Scoped per workspace (`scopeId`) when provided so tenants do not share browser storage keys.
//   * Raw API keys (`capot_sk_*`) and payment gateway `secretKey` values are NEVER persisted in
//     plaintext in localStorage — only masked prefixes + one-way SHA-256 digests are stored.

export interface ApiKey {
  id: string;
  label: string;
  key: string; // capot_sk_... (returned once at creation; always empty when persisted)
  prefix: string; // stored for display (capot_sk_****)
  keyHash?: string; // SHA-256 hex digest of raw key (when WebCrypto subtle is available)
  createdAt: string;
  lastUsed?: string;
  scopes: string[];
  revoked: boolean;
}

export interface WebhookConfig {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  secret: string; // masked preview when persisted; full secret only returned at creation
  secretPrefix?: string;
  createdAt: string;
}

export interface PaymentGateway {
  id: string;
  name: string; // 'GCash' | 'Maya' | 'Stripe' | 'PayMongo'
  enabled: boolean;
  publicKey: string;
  secretKey: string; // never persisted in plaintext; stored masked (last 4 chars only)
  secretConfigured?: boolean;
  webhookUrl?: string;
}

const KEYS_KEY = 'capot.apiKeys';
const WEBHOOKS_KEY = 'capot.webhooks';
const GATEWAYS_KEY = 'capot.paymentGateways';

const scopedKey = (base: string, scopeId?: string | null) =>
  scopeId ? `${base}.${scopeId}` : base;

const read = <T>(k: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) || 'null') || fallback;
  } catch {
    return fallback;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch { /* ignore */ }
};

function maskSecret(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('••••')) return trimmed;
  return trimmed.length <= 4 ? '••••••••' : `••••••••${trimmed.slice(-4)}`;
}

async function sha256Hex(input: string): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

export const WEBHOOK_EVENTS = ['invoice.created', 'invoice.paid', 'payment.received', 'journal.posted', 'client.updated'];

export function generateApiKey(label: string, scopes: string[] = ['read', 'write'], scopeId?: string | null): ApiKey {
  const raw = 'capot_sk_' + Array.from(crypto.getRandomValues(new Uint8Array(24))).map(b => b.toString(16).padStart(2, '0')).join('');
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const prefix = raw.slice(0, 12) + '••••';
  const storedRecord: ApiKey = { id, label, key: '', prefix, createdAt, scopes, revoked: false };
  const storageKey = scopedKey(KEYS_KEY, scopeId);
  const all = read<ApiKey[]>(storageKey, []).map((k) => ({ ...k, key: '' }));
  all.unshift(storedRecord);
  write(storageKey, all);
  // Asynchronously attach SHA-256 hash without ever writing the raw secret to localStorage.
  void sha256Hex(raw).then((hash) => {
    if (!hash) return;
    const current = read<ApiKey[]>(storageKey, []);
    write(storageKey, current.map((k) => (k.id === id ? { ...k, key: '', keyHash: hash } : { ...k, key: '' })));
  });
  return { ...storedRecord, key: raw };
}

export function listApiKeys(scopeId?: string | null): ApiKey[] {
  const storageKey = scopedKey(KEYS_KEY, scopeId);
  const rows = read<ApiKey[]>(storageKey, []);
  let needsSanitize = false;
  const sanitized = rows.map((k) => {
    if (k.key) {
      needsSanitize = true;
      return { ...k, key: '' };
    }
    return k;
  });
  if (needsSanitize) write(storageKey, sanitized);
  return sanitized;
}

export function revokeApiKey(id: string, scopeId?: string | null) {
  const storageKey = scopedKey(KEYS_KEY, scopeId);
  write(storageKey, read<ApiKey[]>(storageKey, []).map(k => k.id === id ? { ...k, key: '', revoked: true } : { ...k, key: '' }));
}

export function listWebhooks(scopeId?: string | null): WebhookConfig[] {
  const storageKey = scopedKey(WEBHOOKS_KEY, scopeId);
  return read<WebhookConfig[]>(storageKey, []);
}

export function saveWebhook(w: WebhookConfig, scopeId?: string | null) {
  const storageKey = scopedKey(WEBHOOKS_KEY, scopeId);
  const sanitized: WebhookConfig = {
    ...w,
    secretPrefix: w.secretPrefix || (w.secret ? w.secret.slice(0, 12) + '••••' : 'whsec_••••'),
    secret: maskSecret(w.secret),
  };
  const all = read<WebhookConfig[]>(storageKey, []);
  const idx = all.findIndex(x => x.id === sanitized.id);
  if (idx >= 0) all[idx] = sanitized; else all.unshift(sanitized);
  write(storageKey, all);
}

export function deleteWebhook(id: string, scopeId?: string | null) {
  const storageKey = scopedKey(WEBHOOKS_KEY, scopeId);
  write(storageKey, read<WebhookConfig[]>(storageKey, []).filter(w => w.id !== id));
}

export function generateWebhookSecret(): string {
  return 'whsec_' + Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
}

const DEFAULT_GATEWAYS: PaymentGateway[] = [
  { id: 'gcash', name: 'GCash', enabled: false, publicKey: '', secretKey: '', secretConfigured: false },
  { id: 'maya', name: 'Maya', enabled: false, publicKey: '', secretKey: '', secretConfigured: false },
  { id: 'paymongo', name: 'PayMongo', enabled: false, publicKey: '', secretKey: '', secretConfigured: false },
  { id: 'stripe', name: 'Stripe', enabled: false, publicKey: '', secretKey: '', secretConfigured: false },
];

export function listGateways(scopeId?: string | null): PaymentGateway[] {
  const storageKey = scopedKey(GATEWAYS_KEY, scopeId);
  const stored = read<PaymentGateway[]>(storageKey, []);
  if (!stored.length) return DEFAULT_GATEWAYS;
  return DEFAULT_GATEWAYS.map((d) => {
    const found = stored.find((s) => s.id === d.id);
    if (!found) return d;
    const configured = Boolean(found.secretConfigured || found.secretKey);
    return {
      ...d,
      ...found,
      secretConfigured: configured,
      secretKey: configured ? maskSecret(found.secretKey) : '',
    };
  });
}

export function saveGateway(g: PaymentGateway, scopeId?: string | null) {
  const storageKey = scopedKey(GATEWAYS_KEY, scopeId);
  const hasSecret = Boolean(String(g.secretKey || '').trim());
  const sanitized: PaymentGateway = {
    ...g,
    secretConfigured: hasSecret || Boolean(g.secretConfigured),
    secretKey: hasSecret ? maskSecret(g.secretKey) : (g.secretConfigured ? '••••••••' : ''),
  };
  const all = listGateways(scopeId).map(x => x.id === sanitized.id ? sanitized : x);
  write(storageKey, all);
}
