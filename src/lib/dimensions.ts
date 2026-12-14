// dimensions.ts — Phase 3 Branch/Class, Project/Job Costing tags, and
// Scheduled Report Pack persistence (Supabase cloud sync with seamless
// localStorage fallback when tables have not yet been migrated).

import type { Client } from '../types';
import { isSupabaseConfigured, supabase } from './supabase';

export type DimensionTxType = 'sales' | 'purchases' | 'jv';

export interface TransactionDimensionTag {
  branchTag: string;
  projectTag: string;
}

export interface ClientDimensionsState {
  branches: string[];
  projects: string[];
  /** Key format: `${txType}:${txId}` */
  assignments: Record<string, TransactionDimensionTag>;
}

export interface DimensionPnlRow {
  label: string;
  salesCount: number;
  purchaseCount: number;
  revenue: number;
  expenses: number;
  netProfit: number;
  marginPct: number | null;
}

export interface ScheduledReportPack {
  id: string;
  name: string;
  frequency: 'weekly' | 'monthly' | 'quarterly';
  scheduleDay: string;
  recipients: string;
  reportIds: string[];
  isActive: boolean;
  lastRunAt?: string;
  updatedAt?: string;
}

const dimStorageKey = (clientId: string) => `capotbooks_dimensions_v1_${clientId}`;
const schedStorageKey = (clientId: string) => `capotbooks_report_schedules_v1_${clientId}`;

export const txDimensionKey = (txType: DimensionTxType, txId: string | number): string =>
  `${txType}:${String(txId)}`;

export const EMPTY_DIMENSIONS: ClientDimensionsState = {
  branches: [],
  projects: [],
  assignments: {},
};

export function loadDimensionsLocal(clientId: string): ClientDimensionsState {
  try {
    const raw = localStorage.getItem(dimStorageKey(clientId));
    if (!raw) return { branches: [], projects: [], assignments: {} };
    const parsed = JSON.parse(raw);
    return {
      branches: Array.isArray(parsed.branches) ? parsed.branches : [],
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      assignments: parsed.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {},
    };
  } catch {
    return { branches: [], projects: [], assignments: {} };
  }
}

export function saveDimensionsLocal(clientId: string, state: ClientDimensionsState): void {
  try {
    localStorage.setItem(dimStorageKey(clientId), JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export async function loadDimensionsCloud(
  userId: string,
  clientId: string
): Promise<ClientDimensionsState | null> {
  if (!isSupabaseConfigured || !userId) return null;
  try {
    const [dimRes, txRes] = await Promise.all([
      supabase
        .from('client_dimensions')
        .select('dim_type, name')
        .eq('user_id', userId)
        .eq('client_id', clientId)
        .eq('is_active', true),
      supabase
        .from('transaction_dimensions')
        .select('tx_type, tx_id, branch_tag, project_tag')
        .eq('user_id', userId)
        .eq('client_id', clientId),
    ]);

    if (dimRes.error || txRes.error) return null;

    const branches: string[] = [];
    const projects: string[] = [];
    (dimRes.data || []).forEach((r: any) => {
      if (r.dim_type === 'branch' && r.name) branches.push(String(r.name));
      if (r.dim_type === 'project' && r.name) projects.push(String(r.name));
    });

    const assignments: Record<string, TransactionDimensionTag> = {};
    (txRes.data || []).forEach((r: any) => {
      const k = txDimensionKey(r.tx_type as DimensionTxType, r.tx_id);
      assignments[k] = {
        branchTag: String(r.branch_tag || ''),
        projectTag: String(r.project_tag || ''),
      };
    });

    return {
      branches: Array.from(new Set(branches)).sort(),
      projects: Array.from(new Set(projects)).sort(),
      assignments,
    };
  } catch {
    return null;
  }
}

export async function upsertDimensionCatalogCloud(
  userId: string | undefined,
  clientId: string,
  dimType: 'branch' | 'project',
  name: string
): Promise<boolean> {
  if (!isSupabaseConfigured || !userId || !name.trim()) return false;
  try {
    const { error } = await supabase.from('client_dimensions').upsert(
      {
        user_id: userId,
        client_id: clientId,
        dim_type: dimType,
        name: name.trim(),
        is_active: true,
      },
      { onConflict: 'user_id,client_id,dim_type,name' }
    );
    return !error;
  } catch {
    return false;
  }
}

export async function deleteDimensionCatalogCloud(
  userId: string | undefined,
  clientId: string,
  dimType: 'branch' | 'project',
  name: string
): Promise<boolean> {
  if (!isSupabaseConfigured || !userId) return false;
  try {
    const { error } = await supabase
      .from('client_dimensions')
      .delete()
      .eq('user_id', userId)
      .eq('client_id', clientId)
      .eq('dim_type', dimType)
      .eq('name', name);
    return !error;
  } catch {
    return false;
  }
}

export async function upsertTxDimensionCloud(
  userId: string | undefined,
  clientId: string,
  txType: DimensionTxType,
  txId: string | number,
  tag: TransactionDimensionTag
): Promise<boolean> {
  if (!isSupabaseConfigured || !userId) return false;
  try {
    const { error } = await supabase.from('transaction_dimensions').upsert(
      {
        user_id: userId,
        client_id: clientId,
        tx_type: txType,
        tx_id: String(txId),
        branch_tag: tag.branchTag || '',
        project_tag: tag.projectTag || '',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,client_id,tx_type,tx_id' }
    );
    return !error;
  } catch {
    return false;
  }
}

/** Compute P&L by Branch/Class or Job/Project Profitability across Sales & Purchases. */
export function computeDimensionProfitability(
  client: Client | null,
  dimensions: ClientDimensionsState,
  mode: 'branch' | 'project',
  year?: number
): DimensionPnlRow[] {
  if (!client) return [];
  const yrStr = year ? String(year) : null;
  const map = new Map<string, DimensionPnlRow>();

  const ensure = (label: string): DimensionPnlRow => {
    const key = label.trim() || 'Unassigned';
    let row = map.get(key);
    if (!row) {
      row = {
        label: key,
        salesCount: 0,
        purchaseCount: 0,
        revenue: 0,
        expenses: 0,
        netProfit: 0,
        marginPct: null,
      };
      map.set(key, row);
    }
    return row;
  };

  (client.sales || []).forEach(s => {
    if ((s as any)?.isVoided || (s as any)?.is_voided || (s as any)?.voidedAt) return;
    if (yrStr && !String(s.date || '').includes(yrStr)) return;
    const tag = dimensions.assignments[txDimensionKey('sales', s.id)];
    const label = mode === 'branch' ? tag?.branchTag || '' : tag?.projectTag || '';
    const row = ensure(label);
    const rev = Number(s.netOfVat ?? s.amount ?? 0);
    row.salesCount += 1;
    row.revenue += Number.isFinite(rev) ? rev : 0;
  });

  (client.purchases || []).forEach(p => {
    if ((p as any)?.isVoided || (p as any)?.is_voided || (p as any)?.voidedAt) return;
    if (yrStr && !String(p.date || '').includes(yrStr)) return;
    const tag = dimensions.assignments[txDimensionKey('purchases', p.id)];
    const label = mode === 'branch' ? tag?.branchTag || '' : tag?.projectTag || '';
    const row = ensure(label);
    // Purchases.tsx stores p.amount as net-of-VAT; add exempt & zero-rated components and preserve signed returns/credit memos
    const netExp = Number(p.amount || 0) + Number((p as any).exemptAmount || 0) + Number((p as any).zeroRatedAmount || 0);
    row.purchaseCount += 1;
    row.expenses += Number.isFinite(netExp) ? netExp : 0;
  });

  const rows = Array.from(map.values()).map(r => {
    const netProfit = r.revenue - r.expenses;
    const marginPct = r.revenue > 0.004 ? (netProfit / r.revenue) * 100 : null;
    return { ...r, netProfit, marginPct };
  });

  return rows.sort((a, b) => {
    if (a.label === 'Unassigned') return 1;
    if (b.label === 'Unassigned') return -1;
    return b.netProfit - a.netProfit;
  });
}

// ---------------------------------------------------------------------------
// Scheduled Report Packs (localStorage + optional Supabase cloud sync)
// ---------------------------------------------------------------------------
export function loadSchedulesLocal(clientId: string): ScheduledReportPack[] {
  try {
    const raw = localStorage.getItem(schedStorageKey(clientId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveSchedulesLocal(clientId: string, list: ScheduledReportPack[]): void {
  try {
    localStorage.setItem(schedStorageKey(clientId), JSON.stringify(list));
  } catch {
    // ignore
  }
}

export async function loadSchedulesCloud(
  userId: string,
  clientId: string
): Promise<ScheduledReportPack[] | null> {
  if (!isSupabaseConfigured || !userId) return null;
  try {
    const { data, error } = await supabase
      .from('report_schedules')
      .select('id, name, frequency, schedule_day, recipients, report_ids, is_active, last_run_at, updated_at')
      .eq('user_id', userId)
      .eq('client_id', clientId)
      .order('updated_at', { ascending: false });
    if (error || !data) return null;
    return data.map((r: any) => ({
      id: String(r.id),
      name: r.name,
      frequency: r.frequency,
      scheduleDay: String(r.schedule_day || '1'),
      recipients: String(r.recipients || ''),
      reportIds: Array.isArray(r.report_ids) ? r.report_ids : [],
      isActive: Boolean(r.is_active),
      lastRunAt: r.last_run_at || undefined,
      updatedAt: r.updated_at || undefined,
    }));
  } catch {
    return null;
  }
}
