// ---------------------------------------------------------------------------
// BIR Books of Accounts helpers: cross-footing, statutory header metadata,
// ORUS / Loose-Leaf registration persistence, BIR Excel/CSV book exports, and
// cloud-synced + audit-logged period locks (RR No. 9-2009 / RMC No. 3-2023).
// ---------------------------------------------------------------------------
import type { Client } from '../types';
import { getClientLegalDisplayName } from './accountingBalances';
import { logAudit } from './accessControl';
import { supabase } from './supabase';
import { generateCSV } from './utils';

export interface JournalColumnLike {
  id: string;
  name?: string;
  category?: 'Dr' | 'Cr' | string;
  type?: string;
}
export interface JournalEntryLike {
  values?: Record<string, string | number>;
  [k: string]: any;
}

const num = (v: unknown): number => {
  if (v == null || v === '') return 0;
  const n = Number(String(v).replace(/,/g, ''));
  return isFinite(n) ? n : 0;
};

/** Cross-foot a special journal: sum all Dr-category columns vs Cr-category columns. */
export function crossFootValidation(
  entries: JournalEntryLike[],
  columns: JournalColumnLike[],
  getValue?: (entry: any, col: JournalColumnLike) => unknown
): { debitTotal: number; creditTotal: number; balanced: boolean; difference: number; columnTotals: Record<string, number> } {
  const columnTotals: Record<string, number> = {};
  for (const c of columns) {
    columnTotals[c.id] = entries.reduce((s, e) => {
      const raw = getValue ? getValue(e, c) : (e.values?.[c.id] ?? (e as any)[c.id]);
      return s + num(raw);
    }, 0);
  }
  let debitTotal = 0;
  let creditTotal = 0;
  for (const c of columns) {
    const cat = String(c.category || '').toLowerCase();
    if (cat === 'dr' || cat === 'debit') debitTotal += columnTotals[c.id] || 0;
    else if (cat === 'cr' || cat === 'credit') creditTotal += columnTotals[c.id] || 0;
  }
  const difference = debitTotal - creditTotal;
  return { debitTotal, creditTotal, balanced: Math.abs(difference) < 0.01, difference, columnTotals };
}

// ---- BIR ORUS / Loose-Leaf Book Registration Metadata ----------------------

export type BirBookRegistrationMode = 'CBA (ORUS)' | 'Loose-Leaf (ORUS)' | 'Manual Reference';

export interface BirBookRegistration {
  mode: BirBookRegistrationMode;
  orusControlNo: string;
  registrationDate: string;
  volumeNo: string;
}

const BIR_REG_STORAGE_KEY = 'capot.birBookReg.v1';
const CLOUD_META_REG_KEY = 'capot_bir_books_v1';
const CLOUD_META_LOCKS_KEY = 'capot_period_locks_v1';

function readAllRegistrations(): Record<string, BirBookRegistration> {
  try {
    return JSON.parse(localStorage.getItem(BIR_REG_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

export function loadBirBookRegistration(clientId: string): BirBookRegistration {
  const map = readAllRegistrations();
  return (
    map[clientId] || {
      mode: 'CBA (ORUS)',
      orusControlNo: '',
      registrationDate: '',
      volumeNo: 'Vol. 1',
    }
  );
}

export function saveBirBookRegistration(clientId: string, next: BirBookRegistration): void {
  const map = { ...readAllRegistrations(), [clientId]: next };
  try {
    localStorage.setItem(BIR_REG_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota */
  }
  void (async () => {
    try {
      await supabase.auth.updateUser({ data: { [CLOUD_META_REG_KEY]: map } });
    } catch {
      /* offline / unauthenticated fallback */
    }
  })();
}

export async function syncBirBookSettingsFromCloud(): Promise<void> {
  try {
    const { data } = await supabase.auth.getUser();
    const meta = data?.user?.user_metadata || {};
    if (meta[CLOUD_META_REG_KEY] && typeof meta[CLOUD_META_REG_KEY] === 'object') {
      const merged = { ...meta[CLOUD_META_REG_KEY], ...readAllRegistrations() };
      localStorage.setItem(BIR_REG_STORAGE_KEY, JSON.stringify(merged));
    }
    if (meta[CLOUD_META_LOCKS_KEY] && typeof meta[CLOUD_META_LOCKS_KEY] === 'object') {
      const locksMap = meta[CLOUD_META_LOCKS_KEY] as Record<string, string[]>;
      for (const [cid, list] of Object.entries(locksMap)) {
        if (Array.isArray(list)) {
          const cur = loadPeriodLocks(cid);
          const union = Array.from(new Set([...list, ...cur]));
          localStorage.setItem(lockKey(cid), JSON.stringify(union));
        }
      }
    }
  } catch {
    /* ignore */
  }
}

// ---- BIR Statutory Taxpayer Header Builder ---------------------------------

export function formatBirTinWithBranch(tin?: string | null): string {
  const raw = String(tin || '').trim();
  if (!raw) return '— (Set TIN in Profile)';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 9) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 9)}-00000`;
  }
  if (digits.length >= 12) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 9)}-${digits.slice(9, 14).padEnd(5, '0')}`;
  }
  return raw;
}

export function formatBirTaxpayerAddress(client?: Partial<Client> | null): string {
  if (!client) return '';
  return [client.substreet, client.street, client.barangay, client.district, client.city, client.zipCode]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(', ');
}

export function formatBirVatStatus(client?: Partial<Client> | null): string {
  const v = client?.vatRegistrationType;
  if (v === 'vat') return 'VAT-Registered';
  if (v === 'non-vat') return 'Non-VAT / Percentage Tax';
  if (v === 'exempt') return 'VAT-Exempt';
  if (v === 'zero-rated') return 'Zero-Rated VAT';
  return 'VAT-Registered';
}

export interface BirBookExportMeta {
  client?: Client | null;
  bookTitle: string;
  periodLabel: string;
  getValue?: (entry: any, col: JournalColumnLike) => unknown;
}

export function buildBirBookHeaderRows(
  client: Client | null | undefined,
  bookTitle: string,
  periodLabel: string
): string[][] {
  const registeredName = client ? getClientLegalDisplayName(client) : '';
  const tradeName = String(client?.tradeName || '').trim();
  const tin = formatBirTinWithBranch(client?.tin);
  const rdo = String(client?.rdoCode || '—');
  const address = formatBirTaxpayerAddress(client) || '—';
  const vat = formatBirVatStatus(client);
  const reg = client?.id ? loadBirBookRegistration(client.id) : null;

  const rows: string[][] = [
    ['REPUBLIC OF THE PHILIPPINES — BUREAU OF INTERNAL REVENUE COMPLIANT BOOK OF ACCOUNTS'],
    ['Registered Taxpayer Name:', registeredName, 'TIN (with Branch Code):', tin],
  ];
  if (tradeName && tradeName.toLowerCase() !== registeredName.toLowerCase()) {
    rows.push(['Trade / Business Name:', tradeName, 'RDO Code:', rdo]);
  } else {
    rows.push(['Tax Registration:', vat, 'RDO Code:', rdo]);
  }
  rows.push(['Registered Address:', address, 'Tax Regime:', vat]);
  rows.push([
    'Book of Accounts:',
    bookTitle.toUpperCase(),
    'Taxable Period Covered:',
    periodLabel || 'All Recorded Periods',
  ]);
  if (reg) {
    rows.push([
      'BIR Book Registration:',
      `${reg.mode}${reg.orusControlNo ? ` · ORUS/PTU/ACCN: ${reg.orusControlNo}` : ''}${reg.registrationDate ? ` (${reg.registrationDate})` : ''}`,
      'Volume:',
      reg.volumeNo || 'Vol. 1',
    ]);
  }
  rows.push([]);
  return rows;
}

import { assertPaidExportAllowed } from './subscription';

/** Export a Book of Accounts to Excel (.xlsx) with BIR statutory header block + cross-foot check. */
export async function exportJournalToExcel(
  entries: JournalEntryLike[],
  columns: JournalColumnLike[],
  filename: string,
  meta?: BirBookExportMeta
) {
  if (!assertPaidExportAllowed('Excel Book of Accounts exports')) return;
  const XLSX = await import('xlsx');
  const getVal = meta?.getValue;
  const headerBlock = meta
    ? buildBirBookHeaderRows(meta.client, meta.bookTitle, meta.periodLabel)
    : [];
  const header = columns.map(c =>
    c.category === 'Dr' || c.category === 'Cr' ? `${c.name || c.id} (${c.category})` : (c.name || c.id)
  );
  const rows = entries.map(e =>
    columns.map(c => {
      const v = getVal ? getVal(e, c) : (e.values?.[c.id] ?? (e as any)[c.id] ?? '');
      if (c.type === 'number') {
        const parsed = num(v);
        return parsed === 0 && (v === '' || v == null) ? '' : parsed;
      }
      return v ?? '';
    })
  );
  const cf = crossFootValidation(entries, columns, getVal);
  const totals = columns.map((c, idx) => {
    if (c.type === 'number') return Number((cf.columnTotals[c.id] || 0).toFixed(2));
    return idx === 0 ? 'TOTAL' : '';
  });
  const checkRow = [
    'CROSS-FOOT CHECK',
    `Total Debits: ${cf.debitTotal.toFixed(2)}`,
    `Total Credits: ${cf.creditTotal.toFixed(2)}`,
    cf.balanced ? 'BALANCED (Dr = Cr)' : `OUT OF BALANCE (${cf.difference.toFixed(2)})`,
  ];
  const aoa = [...headerBlock, header, ...rows, totals, [], checkRow];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = columns.map(() => ({ wch: 20 }));
  const wb = XLSX.utils.book_new();
  const sheetName = (meta?.bookTitle || 'Journal').slice(0, 31).replace(/[\\/?*[\]:]/g, '');
  XLSX.utils.book_append_sheet(wb, ws, sheetName || 'Journal');
  XLSX.writeFile(wb, filename);
}

/** Export a Book of Accounts to CSV (.csv) with BIR statutory header block + cross-foot check. */
export function exportJournalToCsv(
  entries: JournalEntryLike[],
  columns: JournalColumnLike[],
  filename: string,
  meta?: BirBookExportMeta
) {
  const getVal = meta?.getValue;
  const headerBlock = meta
    ? buildBirBookHeaderRows(meta.client, meta.bookTitle, meta.periodLabel)
    : [];
  const header = columns.map(c =>
    c.category === 'Dr' || c.category === 'Cr' ? `${c.name || c.id} (${c.category})` : (c.name || c.id)
  );
  const rows = entries.map(e =>
    columns.map(c => {
      const v = getVal ? getVal(e, c) : (e.values?.[c.id] ?? (e as any)[c.id] ?? '');
      if (c.type === 'number') {
        const parsed = num(v);
        return parsed === 0 && (v === '' || v == null) ? '' : parsed.toFixed(2);
      }
      return String(v ?? '');
    })
  );
  const cf = crossFootValidation(entries, columns, getVal);
  const totals = columns.map((c, idx) => {
    if (c.type === 'number') return (cf.columnTotals[c.id] || 0).toFixed(2);
    return idx === 0 ? 'TOTAL' : '';
  });
  const checkRow = [
    'CROSS-FOOT CHECK',
    `Total Debits: ${cf.debitTotal.toFixed(2)}`,
    `Total Credits: ${cf.creditTotal.toFixed(2)}`,
    cf.balanced ? 'BALANCED (Dr = Cr)' : `OUT OF BALANCE (${cf.difference.toFixed(2)})`,
  ];
  generateCSV(filename, [...headerBlock, header, ...rows, totals, [], checkRow]);
}

// ---- RR No. 9-2009 Period Locks (Cloud-Synced + Append-Only Audit Log) -----

const lockKey = (clientId: string) => `capot.periodLocks.${clientId}`;

export function loadPeriodLocks(clientId: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(lockKey(clientId)) || '[]');
  } catch {
    return [];
  }
}

export function togglePeriodLock(clientId: string, periodKey: string, userEmail = 'system'): string[] {
  const cur = loadPeriodLocks(clientId);
  const unlocking = cur.includes(periodKey);
  const next = unlocking ? cur.filter(p => p !== periodKey) : [...cur, periodKey];
  try {
    localStorage.setItem(lockKey(clientId), JSON.stringify(next));
  } catch {
    /* ignore */
  }

  logAudit({
    userEmail,
    action: unlocking ? 'UNLOCK_PERIOD' : 'LOCK_PERIOD',
    entity: 'accounting_period',
    entityId: periodKey,
    clientId,
    details: `${unlocking ? 'Re-opened' : 'Locked'} accounting period ${periodKey} under RR No. 9-2009 controls`,
  });

  void (async () => {
    try {
      const { data } = await supabase.auth.getUser();
      const existing = (data?.user?.user_metadata?.[CLOUD_META_LOCKS_KEY] as Record<string, string[]>) || {};
      await supabase.auth.updateUser({
        data: { [CLOUD_META_LOCKS_KEY]: { ...existing, [clientId]: next } },
      });
    } catch {
      /* ignore offline */
    }
  })();

  return next;
}

export function isPeriodLocked(clientId: string, periodKey: string): boolean {
  return loadPeriodLocks(clientId).includes(periodKey);
}

/** Checks whether an ISO date (`YYYY-MM-DD`) falls in a locked `YYYY-MM` or `YYYY` period. */
export function isDateInLockedPeriod(clientId: string, isoDate?: string | null): boolean {
  if (!clientId || !isoDate) return false;
  const clean = String(isoDate).trim();
  const m = clean.match(/^(\d{4})-(\d{2})/);
  if (!m) return false;
  const locks = loadPeriodLocks(clientId);
  const ym = `${m[1]}-${m[2]}`;
  const yr = m[1];
  return locks.includes(ym) || locks.includes(yr);
}
