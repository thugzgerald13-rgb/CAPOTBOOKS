// documentSequences.ts — Server-side BIR Annex B 6-digit sequential serials.
//
// Calls the atomic PostgreSQL RPC `public.next_document_serial(...)` created by
// `scripts/phase1_bir_annex_b_hardening.sql` so concurrent users cannot produce
// duplicate or skipped invoice/voucher numbers. Falls back cleanly to a 6-digit
// zero-padded local suggestion if the SQL migration has not yet been applied.

import { supabase } from './supabase';

export type DocumentSerialType = 'SI' | 'BI' | 'JV' | 'CV' | 'CM' | 'DM' | 'OR';

export interface NextSerialOptions {
  prefix?: string;
  year?: number;
  minDigits?: number;
  /** Existing references used ONLY as a fallback if the server RPC is not yet deployed. */
  existingNumbers?: string[];
}

export function formatLocalFallbackSerial(
  docType: DocumentSerialType,
  options: NextSerialOptions = {},
): string {
  const prefix = (options.prefix || docType).trim().toUpperCase();
  const year = options.year || new Date().getFullYear();
  const digits = Math.max(options.minDigits ?? 6, 6);
  const existing = options.existingNumbers || [];
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`^${escaped}-(?:${year}-)?(\\d+)$`, 'i');

  let maxSeq = 0;
  for (const raw of existing) {
    const m = String(raw || '').trim().match(rx);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `${prefix}-${year}-${String(maxSeq + 1).padStart(digits, '0')}`;
}

export async function getNextDocumentSerial(
  clientId: string | null | undefined,
  docType: DocumentSerialType,
  options: NextSerialOptions = {},
): Promise<{ serial: string; source: 'server' | 'fallback' }> {
  const year = options.year || new Date().getFullYear();
  const prefix = (options.prefix || docType).trim().toUpperCase();
  const minDigits = Math.max(options.minDigits ?? 6, 6);

  if (clientId) {
    try {
      const { data, error } = await supabase.rpc('next_document_serial', {
        p_client_id: clientId,
        p_doc_type: docType,
        p_prefix: prefix,
        p_year: year,
        p_min_digits: minDigits,
      });
      if (!error && typeof data === 'string' && data.trim()) {
        return { serial: data.trim(), source: 'server' };
      }
      if (error && error.code !== '42883' && !String(error.message || '').includes('Could not find the function')) {
        console.warn('[documentSequences] Server serial RPC returned error, using fallback:', error.message);
      }
    } catch (err) {
      console.warn('[documentSequences] Server serial RPC failed, using fallback:', err);
    }
  }

  return {
    serial: formatLocalFallbackSerial(docType, { ...options, prefix, year, minDigits }),
    source: 'fallback',
  };
}
