// src/lib/cacheDB.ts
// TTL-aware IndexedDB cache for Supabase table fetches.
// Keys are pagination-aware: `client:<clientId>:<table>:<cursor>:<limit>`.
// On any write to a table, invalidate ALL cached pages for that table.
// All IndexedDB operations fail gracefully (returning null / no-op) so
// private-browsing or restricted WebViews never break data loading.

const DB_NAME = 'capot_cache';
const DB_VERSION = 1;
const STORE_NAME = 'table_cache';

export const DEFAULT_TTL = 5 * 60 * 1000; // 5 minutes

interface CacheEntry {
  key: string;
  data: unknown;
  timestamp: number;
  ttl: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function setCache<T>(key: string, data: T, ttl = DEFAULT_TTL): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ key, data, timestamp: Date.now(), ttl } as CacheEntry);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch {
    // Non-fatal: skip cache write when IndexedDB is unavailable or quota-full.
  }
}

export async function getCache<T>(key: string): Promise<T | null> {
  try {
    const db = await openDB();
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        db.close();
        const entry = req.result as CacheEntry | undefined;
        if (!entry) return resolve(null);
        if (Date.now() - entry.timestamp > entry.ttl) {
          void deleteCache(key);
          return resolve(null);
        }
        resolve(entry.data as T);
      };
      req.onerror = () => { db.close(); resolve(null); };
    });
  } catch {
    return null;
  }
}

export async function deleteCache(key: string): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    });
  } catch {
    // Non-fatal
  }
}

// Invalidate every cached page for a table (all cursors/limits).
export async function invalidateTable(clientId: string, table: string): Promise<void> {
  try {
    const prefix = `client:${clientId}:${table}:`;
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (String(cursor.key).startsWith(prefix)) cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    });
  } catch {
    // Non-fatal
  }
}

export async function clearAllCache(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    });
  } catch {
    // Non-fatal
  }
}

// Cross-tab invalidation: one tab saves -> all tabs drop their cache.
const CHANNEL = 'capot_cache_invalidate';
let bc: BroadcastChannel | null = null;
try {
  bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null;
} catch {
  bc = null;
}

export function setupCacheInvalidationListener(onInvalidate: (clientId: string, tables: string[]) => void): () => void {
  if (!bc) return () => {};
  const handler = (event: MessageEvent) => {
    if (event.data?.type === 'invalidate') onInvalidate(event.data.clientId, event.data.tables || []);
  };
  bc.addEventListener('message', handler);
  return () => { bc?.removeEventListener('message', handler); };
}

export function broadcastInvalidate(clientId: string, tables: string[]): void {
  void Promise.all(tables.map(t => invalidateTable(clientId, t)));
  try {
    bc?.postMessage({ type: 'invalidate', clientId, tables });
  } catch {
    // Non-fatal
  }
}
