// Reconciliation auto-match rules & cloud persistence: user-defined rules that suggest
// an account title for a bank transaction based on description keywords, plus dual
// localStorage + Supabase (`bank_reconciliation_states` & `bank_reconciliation_history`) sync.

import { supabase, isSupabaseConfigured } from './supabase';

export interface ReconcileRule {
  id: string;
  contains: string; // keyword to match in description (case-insensitive)
  accountTitle: string; // suggested COA account title
  type: 'expense' | 'income';
}

export interface CloudReconcileHistoryItem {
  id: string;
  accountId: string;
  accountName: string;
  statementEndDate: string;
  statementEndingBalance: number;
  clearedBookBalance: number;
  clearedCount: number;
  unclearedCount: number;
  difference: number;
  reconciledAt: string;
}

export interface CloudReconcileStateResult {
  hasAccountRow: boolean;
  clearedIds: Record<string, boolean> | null;
  rules: ReconcileRule[] | null;
}

const key = (clientId: string) => `capot.reconcileRules.${clientId}`;

export function loadReconcileRules(clientId: string): ReconcileRule[] {
  try { return JSON.parse(localStorage.getItem(key(clientId)) || '[]'); } catch { return []; }
}

export function saveReconcileRules(clientId: string, rules: ReconcileRule[]) {
  try { localStorage.setItem(key(clientId), JSON.stringify(rules)); } catch { /* ignore */ }
}

/** Default starter rules for PH businesses. */
export const DEFAULT_RECONCILE_RULES: ReconcileRule[] = [
  { id: 'r-meralco', contains: 'meralco', accountTitle: 'Utilities Expense', type: 'expense' },
  { id: 'r-maynilad', contains: 'maynilad', accountTitle: 'Utilities Expense', type: 'expense' },
  { id: 'r-salary', contains: 'salary', accountTitle: 'Salaries Expense', type: 'expense' },
  { id: 'r-rent', contains: 'rent', accountTitle: 'Rent Expense', type: 'expense' },
  { id: 'r-customer', contains: 'payment', accountTitle: 'Accounts Receivable', type: 'income' },
  { id: 'r-gcash', contains: 'gcash', accountTitle: 'Cash on Hand', type: 'income' },
];

/** Match a bank transaction against rules; returns the suggested account title (or null). */
export function matchTransaction(description: string, rules: ReconcileRule[]): ReconcileRule | null {
  const desc = (description || '').toLowerCase();
  for (const rule of rules) {
    if (rule.contains && desc.includes(rule.contains.toLowerCase())) return rule;
  }
  return null;
}

/**
 * Fetch cleared GL IDs for `(clientId, accountId)` and latest client rules from
 * `public.bank_reconciliation_states`. Returns `null` if offline or table is not migrated.
 */
export async function fetchCloudReconcileState(
  clientId: string,
  accountId: string,
): Promise<CloudReconcileStateResult | null> {
  if (!isSupabaseConfigured || !clientId || !accountId) return null;
  try {
    const { data, error } = await supabase
      .from('bank_reconciliation_states')
      .select('account_id, cleared_ids, rules_json, updated_at')
      .eq('client_id', clientId)
      .order('updated_at', { ascending: false });
    if (error) return null;
    const rows = Array.isArray(data) ? data : [];
    const accountRow = rows.find((r: any) => String(r.account_id) === String(accountId));
    const rulesSource =
      (accountRow && Array.isArray(accountRow.rules_json) && accountRow.rules_json.length > 0
        ? accountRow
        : rows.find((r: any) => Array.isArray(r.rules_json) && r.rules_json.length > 0)) || null;

    const clearedIds =
      accountRow && accountRow.cleared_ids && typeof accountRow.cleared_ids === 'object' && !Array.isArray(accountRow.cleared_ids)
        ? (accountRow.cleared_ids as Record<string, boolean>)
        : null;
    const rules = rulesSource ? (rulesSource.rules_json as ReconcileRule[]) : null;

    return {
      hasAccountRow: Boolean(accountRow),
      clearedIds,
      rules,
    };
  } catch {
    return null;
  }
}

/**
 * Upsert cleared GL IDs and/or categorization rules for `(clientId, accountId)`
 * into `public.bank_reconciliation_states`. Silently returns `false` on error.
 */
export async function upsertCloudReconcileState(
  clientId: string,
  accountId: string,
  payload: { clearedIds?: Record<string, boolean>; rules?: ReconcileRule[] },
): Promise<boolean> {
  if (!isSupabaseConfigured || !clientId || !accountId) return false;
  try {
    const row: Record<string, unknown> = {
      client_id: clientId,
      account_id: accountId,
      updated_at: new Date().toISOString(),
    };
    if (payload.clearedIds !== undefined) {
      row.cleared_ids = payload.clearedIds;
    }
    if (payload.rules !== undefined) {
      row.rules_json = payload.rules;
    }
    const { error } = await supabase
      .from('bank_reconciliation_states')
      .upsert(row, { onConflict: 'client_id,account_id' });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Fetch saved reconciliation snapshots for `clientId` from `public.bank_reconciliation_history`.
 * Returns `null` if offline or table is not migrated.
 */
export async function fetchCloudReconcileHistory(
  clientId: string,
): Promise<CloudReconcileHistoryItem[] | null> {
  if (!isSupabaseConfigured || !clientId) return null;
  try {
    const { data, error } = await supabase
      .from('bank_reconciliation_history')
      .select('*')
      .eq('client_id', clientId)
      .order('reconciled_at', { ascending: false })
      .limit(50);
    if (error) return null;
    return (data || []).map((r: any) => ({
      id: String(r.id),
      accountId: String(r.account_id || ''),
      accountName: String(r.account_name || ''),
      statementEndDate: String(r.statement_end_date || ''),
      statementEndingBalance: Number(r.statement_ending_balance || 0),
      clearedBookBalance: Number(r.cleared_book_balance || 0),
      clearedCount: Number(r.cleared_count || 0),
      unclearedCount: Number(r.uncleared_count || 0),
      difference: Number(r.difference || 0),
      reconciledAt: String(r.reconciled_at || ''),
    }));
  } catch {
    return null;
  }
}

/**
 * Save a reconciliation snapshot into `public.bank_reconciliation_history`.
 */
export async function saveCloudReconcileHistoryItem(
  clientId: string,
  item: any,
): Promise<boolean> {
  if (!isSupabaseConfigured || !clientId || !item?.id) return false;
  try {
    const row = {
      id: String(item.id),
      client_id: clientId,
      account_id: String(item.accountId ?? item.account_id ?? ''),
      account_name: String(item.accountName ?? item.account_name ?? ''),
      statement_end_date: String(item.statementEndDate ?? item.statement_end_date ?? ''),
      statement_ending_balance: Number(item.statementEndingBalance ?? item.statement_ending_balance ?? 0),
      cleared_book_balance: Number(item.clearedBookBalance ?? item.cleared_book_balance ?? 0),
      cleared_count: Number(item.clearedCount ?? item.cleared_count ?? 0),
      uncleared_count: Number(item.unclearedCount ?? item.uncleared_count ?? 0),
      difference: Number(item.difference ?? 0),
      reconciled_at: String(item.reconciledAt ?? item.reconciled_at ?? new Date().toISOString()),
    };
    const { error } = await supabase
      .from('bank_reconciliation_history')
      .upsert(row, { onConflict: 'id' });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Delete a reconciliation snapshot from `public.bank_reconciliation_history`.
 */
export async function deleteCloudReconcileHistoryItem(id: string): Promise<boolean> {
  if (!isSupabaseConfigured || !id) return false;
  try {
    const { error } = await supabase
      .from('bank_reconciliation_history')
      .delete()
      .eq('id', id);
    return !error;
  } catch {
    return false;
  }
}

