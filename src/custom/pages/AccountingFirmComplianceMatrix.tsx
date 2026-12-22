/**
 * AccountingFirmComplianceMatrix.tsx — Custom UI Variant for Accounting Firms &
 * Bookkeeping Practices (slot `page.compliance-tracker`).
 *
 * Multi-Client Compliance Matrix:
 *   - Rows: all firm clients (with optional Own Firm toggle)
 *   - Columns: 2550Q / 2551Q, 1601-EQ, 1701Q / 1702Q, SSS / HDMF / PhilHealth, AFS / GIS
 *   - Interactive status pills (Pending -> Filed -> Paid) with instant Supabase persistence
 *   - Overdue filters across the entire roster + quick Filing Details modal + CSV export
 *   - Toggle to view the standard single-client Compliance Tracker (`Universal`)
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.compliance-tracker`.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  FileCheck2,
  Filter,
  LayoutGrid,
  ListChecks,
  RefreshCw,
  Search,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { assertPaidExportAllowed } from '../../lib/subscription';
import { adjustDeadlineForWeekend } from '../../lib/complianceUtils';
import { resolveBusinessWorkflow, isEwtApplicableForProfile } from '../../lib/taxEngine';
import { isSecAfsApplicable } from '../../lib/workspaceVisibility';
import { supabase } from '../../lib/supabase';
import { cn } from '../../lib/utils';
import type { Client, TaxDeadline } from '../../types';

interface AccountingFirmComplianceMatrixProps {
  Universal?: React.ComponentType<any>;
}

type MatrixStatus = 'Pending' | 'Filed' | 'Paid';
type ColumnKey = 'vat_pt' | 'ewt_1601eq' | 'itr_q' | 'statutory' | 'afs_gis';

interface MatrixColumnDef {
  key: ColumnKey;
  shortLabel: string;
  subtitle: string;
  frequency: 'Quarterly' | 'Monthly' | 'Annual';
  formCodeForClient: (client: Client) => string;
  dueDateForPeriod: (year: number, quarter: number, month: number, client: Client) => string;
  periodLabel: (year: number, quarter: number, month: number) => string;
  matchFormTypes: string[];
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const pad2 = (n: number) => String(n).padStart(2, '0');

function isCorporateClient(client: Client): boolean {
  const cls = (client.taxpayerClassification || '').toLowerCase();
  const sub = (client.taxpayerSubClassification || '').toLowerCase();
  return (
    cls.includes('corp') ||
    cls.includes('partner') ||
    cls.includes('opc') ||
    sub.includes('corp') ||
    sub.includes('partner') ||
    sub.includes('gpp')
  );
}

function isNonVatClient(client: Client): boolean {
  const cls = (client.taxpayerClassification || '').toLowerCase();
  const regime = (client.incomeTaxRegime || '').toLowerCase();
  return cls.includes('non-vat') || cls.includes('percentage') || regime.includes('8%');
}

function lastDayOfMonth(year: number, month1Based: number): string {
  const d = new Date(year, month1Based, 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function quarterEndMonth(quarter: number): number {
  return quarter * 3;
}

function nextMonthDate(year: number, month1Based: number, day: number): string {
  const nextM = month1Based === 12 ? 1 : month1Based + 1;
  const nextY = month1Based === 12 ? year + 1 : year;
  const maxDay = new Date(nextY, nextM, 0).getDate();
  return `${nextY}-${pad2(nextM)}-${pad2(Math.min(day, maxDay))}`;
}

const MATRIX_COLUMNS: MatrixColumnDef[] = [
  {
    key: 'vat_pt',
    shortLabel: '2550Q / 2551Q',
    subtitle: 'Quarterly VAT / % Tax',
    frequency: 'Quarterly',
    formCodeForClient: (c) => (isNonVatClient(c) ? '2551Q' : '2550Q'),
    dueDateForPeriod: (year, quarter) =>
      adjustDeadlineForWeekend(nextMonthDate(year, quarterEndMonth(quarter), 25)),
    periodLabel: (year, quarter) => `Q${quarter} ${year}`,
    matchFormTypes: ['2550Q', '2551Q'],
  },
  {
    key: 'ewt_1601eq',
    shortLabel: '1601-EQ',
    subtitle: 'Quarterly EWT + QAP',
    frequency: 'Quarterly',
    formCodeForClient: () => '1601-EQ',
    dueDateForPeriod: (year, quarter) => {
      const qEnd = quarterEndMonth(quarter);
      const nextM = qEnd === 12 ? 1 : qEnd + 1;
      const nextY = qEnd === 12 ? year + 1 : year;
      return adjustDeadlineForWeekend(lastDayOfMonth(nextY, nextM));
    },
    periodLabel: (year, quarter) => `Q${quarter} ${year}`,
    matchFormTypes: ['1601-EQ', '1601EQ'],
  },
  {
    key: 'itr_q',
    shortLabel: '1701Q / 1702Q',
    subtitle: 'Quarterly Income Tax',
    frequency: 'Quarterly',
    formCodeForClient: (c) => (isCorporateClient(c) ? '1702Q' : '1701Q'),
    dueDateForPeriod: (year, quarter, _month, client) => {
      const qEnd = quarterEndMonth(quarter);
      if (isCorporateClient(client)) {
        const end = new Date(year, qEnd, 0);
        end.setDate(end.getDate() + 60);
        return adjustDeadlineForWeekend(
          `${end.getFullYear()}-${pad2(end.getMonth() + 1)}-${pad2(end.getDate())}`
        );
      }
      if (quarter === 4) {
        return adjustDeadlineForWeekend(`${year + 1}-04-15`);
      }
      const dueM = qEnd + 2;
      return adjustDeadlineForWeekend(`${year}-${pad2(dueM)}-15`);
    },
    periodLabel: (year, quarter) => (quarter === 4 ? `Annual ${year}` : `Q${quarter} ${year}`),
    matchFormTypes: ['1701Q', '1702Q', '1701', '1701A', '1702-RT', '1702-EX', '1702-MX'],
  },
  {
    key: 'statutory',
    shortLabel: 'SSS / HDMF / PHIC',
    subtitle: 'Monthly Statutory',
    frequency: 'Monthly',
    formCodeForClient: () => 'SSS/HDMF/PhilHealth',
    dueDateForPeriod: (year, _quarter, month) =>
      adjustDeadlineForWeekend(nextMonthDate(year, month, 15)),
    periodLabel: (year, _quarter, month) => `${MONTH_NAMES[month - 1]} ${year}`,
    matchFormTypes: ['SSS/HDMF/PhilHealth', 'SSS', 'Pag-IBIG/HDMF', 'PhilHealth'],
  },
  {
    key: 'afs_gis',
    shortLabel: 'AFS / GIS',
    subtitle: 'Annual BIR & SEC',
    frequency: 'Annual',
    formCodeForClient: (c) => (isCorporateClient(c) ? 'AFS / GIS' : 'AFS'),
    dueDateForPeriod: (year) => adjustDeadlineForWeekend(`${year + 1}-04-15`),
    periodLabel: (year) => `FY ${year}`,
    matchFormTypes: ['AFS / GIS', 'AFS', 'GIS'],
  },
];

interface MatrixRecord {
  id: string;
  clientId: string;
  formType: string;
  title: string;
  period: string;
  dueDate: string;
  status: MatrixStatus;
  taxStatus?: 'With Payable' | 'W/O Payable';
  amountDue?: number;
  dateFiled?: string;
  datePaid?: string;
  referenceNo?: string;
  confirmationNo?: string;
  notes?: string;
}

function normalizeStatus(raw?: string | null): MatrixStatus {
  if (raw === 'Paid') return 'Paid';
  if (raw === 'Filed') return 'Filed';
  return 'Pending';
}

function nextStatus(current: MatrixStatus): MatrixStatus {
  if (current === 'Pending') return 'Filed';
  if (current === 'Filed') return 'Paid';
  return 'Pending';
}

function buildDeterministicId(clientId: string, colKey: ColumnKey, period: string): string {
  const safePeriod = period.replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();
  return `mtx_${clientId}_${colKey}_${safePeriod}`;
}


function isMatrixColumnApplicable(colKey: ColumnKey, client: Client): boolean {
  const wf = resolveBusinessWorkflow(client);
  if (colKey === 'vat_pt') return wf.businessTaxForm !== null;
  if (colKey === 'ewt_1601eq') return isEwtApplicableForProfile(client);
  if (colKey === 'statutory') return wf.hasEmployees;
  if (colKey === 'afs_gis') return isSecAfsApplicable(client);
  return true;
}

export default function AccountingFirmComplianceMatrix({
  Universal,
}: AccountingFirmComplianceMatrixProps) {
  const {
    clients,
    currentClientId,
    setCurrentClientId,
    ownerClientId,
    showToast,
  } = useAccounting();

  const now = useMemo(() => new Date(), []);
  const todayISO = useMemo(
    () => `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`,
    [now]
  );

  const [viewMode, setViewMode] = useState<'matrix' | 'single'>('matrix');
  const [selectedYear, setSelectedYear] = useState<number>(now.getFullYear());
  const [selectedQuarter, setSelectedQuarter] = useState<number>(
    Math.floor(now.getMonth() / 3) + 1
  );
  const [selectedMonth, setSelectedMonth] = useState<number>(now.getMonth() + 1);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'overdue' | 'pending' | 'clear'>('all');
  const [columnFilter, setColumnFilter] = useState<'all' | ColumnKey>('all');
  const [includeOwnFirm, setIncludeOwnFirm] = useState(false);

  const [recordsByClient, setRecordsByClient] = useState<Record<string, MatrixRecord[]>>({});
  const [loading, setLoading] = useState(false);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);

  const [editingCell, setEditingCell] = useState<{
    client: Client;
    col: MatrixColumnDef;
    record: MatrixRecord;
  } | null>(null);

  const allClients = useMemo(() => {
    const list = Object.values(clients || {});
    return list
      .filter((c) => includeOwnFirm || c.id !== ownerClientId)
      .sort((a, b) =>
        getClientLegalDisplayName(a).localeCompare(getClientLegalDisplayName(b))
      );
  }, [clients, includeOwnFirm, ownerClientId]);

  const clientIdsKey = useMemo(
    () => allClients.map((c) => c.id).join(','),
    [allClients]
  );

  const fetchAllDeadlines = useCallback(async () => {
    const ids = allClients.map((c) => c.id);
    if (ids.length === 0) {
      setRecordsByClient({});
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('tax_deadlines')
        .select('*')
        .in('client_id', ids);

      if (error) throw error;

      const grouped: Record<string, MatrixRecord[]> = {};
      for (const id of ids) grouped[id] = [];

      for (const row of data || []) {
        const cid = String(row.client_id);
        if (!grouped[cid]) grouped[cid] = [];
        grouped[cid].push({
          id: String(row.id),
          clientId: cid,
          formType: String(row.form_type || ''),
          title: String(row.title || ''),
          period: String(row.period || ''),
          dueDate: row.due_date ? String(row.due_date).slice(0, 10) : '',
          status: normalizeStatus(row.status),
          taxStatus: row.tax_status || undefined,
          amountDue: row.amount_due != null ? Number(row.amount_due) : undefined,
          dateFiled: row.date_filed ? String(row.date_filed).slice(0, 10) : undefined,
          datePaid: row.date_paid ? String(row.date_paid).slice(0, 10) : undefined,
          referenceNo: row.reference_no || undefined,
          confirmationNo: row.confirmation_no || undefined,
          notes: row.notes || undefined,
        });
      }
      setRecordsByClient(grouped);
    } catch (err) {
      console.error('[ComplianceMatrix] Failed to load tax_deadlines:', err);
      const fallback: Record<string, MatrixRecord[]> = {};
      for (const c of allClients) {
        const list = ((c as any).taxDeadlines || []) as TaxDeadline[];
        fallback[c.id] = list.map((d) => ({
          id: String(d.id),
          clientId: c.id,
          formType: String(d.formType || ''),
          title: String(d.title || ''),
          period: String(d.period || ''),
          dueDate: d.dueDate ? String(d.dueDate).slice(0, 10) : '',
          status: normalizeStatus(d.status),
          taxStatus: d.taxStatus,
          amountDue: d.amountDue,
          dateFiled: d.dateFiled,
          datePaid: d.datePaid,
          referenceNo: d.referenceNo,
          confirmationNo: d.confirmationNo,
          notes: d.notes,
        }));
      }
      setRecordsByClient(fallback);
    } finally {
      setLoading(false);
    }
  }, [clientIdsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (viewMode === 'matrix') {
      fetchAllDeadlines();
    }
  }, [fetchAllDeadlines, viewMode]);

  const resolveCellRecord = useCallback(
    (client: Client, col: MatrixColumnDef): MatrixRecord => {
      const period = col.periodLabel(selectedYear, selectedQuarter, selectedMonth);
      const detId = buildDeterministicId(client.id, col.key, period);
      const list = recordsByClient[client.id] || [];

      const exact = list.find((r) => r.id === detId);
      if (exact) return exact;

      const byFormAndPeriod = list.find(
        (r) =>
          col.matchFormTypes.some(
            (ft) => ft.toLowerCase() === (r.formType || '').toLowerCase()
          ) && (r.period || '').toLowerCase() === period.toLowerCase()
      );
      if (byFormAndPeriod) return byFormAndPeriod;

      const formCode = col.formCodeForClient(client);
      const dueDate = col.dueDateForPeriod(selectedYear, selectedQuarter, selectedMonth, client);
      return {
        id: detId,
        clientId: client.id,
        formType: formCode,
        title: `${formCode} — ${col.subtitle}`,
        period,
        dueDate,
        status: 'Pending',
      };
    },
    [recordsByClient, selectedYear, selectedQuarter, selectedMonth]
  );

  const isCellOverdue = useCallback(
    (rec: MatrixRecord): boolean => {
      if (rec.status === 'Filed' || rec.status === 'Paid') return false;
      if (!rec.dueDate) return false;
      return rec.dueDate < todayISO;
    },
    [todayISO]
  );

  const persistRecord = useCallback(
    async (updated: MatrixRecord, cellKey: string) => {
      setSavingCellKey(cellKey);
      setRecordsByClient((prev) => {
        const list = prev[updated.clientId] || [];
        const exists = list.some((r) => r.id === updated.id);
        const nextList = exists
          ? list.map((r) => (r.id === updated.id ? updated : r))
          : [...list, updated];
        return { ...prev, [updated.clientId]: nextList };
      });

      try {
        const payload = {
          id: updated.id,
          client_id: updated.clientId,
          form_type: updated.formType,
          title: updated.title,
          period: updated.period,
          due_date: updated.dueDate || null,
          status: updated.status,
          tax_status: updated.taxStatus ?? null,
          amount_due: updated.amountDue ?? null,
          date_filed: updated.dateFiled || null,
          date_paid: updated.datePaid || null,
          reference_no: updated.referenceNo || null,
          confirmation_no: updated.confirmationNo || null,
          notes: updated.notes || null,
        };
        const { error } = await supabase
          .from('tax_deadlines')
          .upsert(payload, { onConflict: 'id' });
        if (error) throw error;
        showToast(`${updated.formType} (${updated.period}) marked ${updated.status}`);
      } catch (err) {
        console.error('[ComplianceMatrix] Save failed:', err);
        showToast('Failed to save status to cloud — retrying on refresh');
        fetchAllDeadlines();
      } finally {
        setSavingCellKey(null);
      }
    },
    [fetchAllDeadlines, showToast]
  );

  const handleCycleStatus = useCallback(
    (client: Client, col: MatrixColumnDef) => {
      const current = resolveCellRecord(client, col);
      const next = nextStatus(current.status);
      const updated: MatrixRecord = {
        ...current,
        status: next,
        dateFiled:
          next === 'Filed' || next === 'Paid'
            ? current.dateFiled || todayISO
            : undefined,
        datePaid: next === 'Paid' ? current.datePaid || todayISO : undefined,
      };
      persistRecord(updated, `${client.id}:${col.key}`);
    },
    [persistRecord, resolveCellRecord, todayISO]
  );

  const visibleColumns = useMemo(
    () =>
      columnFilter === 'all'
        ? MATRIX_COLUMNS
        : MATRIX_COLUMNS.filter((c) => c.key === columnFilter),
    [columnFilter]
  );

  const { filteredRows, kpis } = useMemo(() => {
    let totalCells = 0;
    let overdueCells = 0;
    let pendingCells = 0;
    let completedCells = 0;

    const q = searchQuery.trim().toLowerCase();

    const rows = allClients.map((client) => {
      const cells = MATRIX_COLUMNS.map((col) => {
        const rec = resolveCellRecord(client, col);
        const overdue = isCellOverdue(rec);
        return { col, rec, overdue };
      });

      const relevantCells =
        columnFilter === 'all'
          ? cells
          : cells.filter((c) => c.col.key === columnFilter);

      for (const c of relevantCells) {
        totalCells++;
        if (c.overdue) overdueCells++;
        if (c.rec.status === 'Pending') pendingCells++;
        if (c.rec.status === 'Filed' || c.rec.status === 'Paid') completedCells++;
      }

      const hasOverdue = relevantCells.some((c) => c.overdue);
      const hasPending = relevantCells.some((c) => c.rec.status === 'Pending');
      const allClear = relevantCells.every(
        (c) => c.rec.status === 'Filed' || c.rec.status === 'Paid'
      );

      return { client, cells, hasOverdue, hasPending, allClear };
    });

    const filtered = rows.filter((row) => {
      if (q) {
        const name = getClientLegalDisplayName(row.client).toLowerCase();
        const trade = (row.client.tradeName || '').toLowerCase();
        const tin = (row.client.tin || '').toLowerCase();
        const rdo = (row.client.rdoCode || '').toLowerCase();
        if (!name.includes(q) && !trade.includes(q) && !tin.includes(q) && !rdo.includes(q)) {
          return false;
        }
      }
      if (statusFilter === 'overdue') return row.hasOverdue;
      if (statusFilter === 'pending') return row.hasPending;
      if (statusFilter === 'clear') return row.allClear;
      return true;
    });

    const completionRate = totalCells > 0 ? Math.round((completedCells / totalCells) * 100) : 0;

    return {
      filteredRows: filtered,
      kpis: {
        totalClients: allClients.length,
        overdueCells,
        pendingCells,
        completionRate,
      },
    };
  }, [allClients, columnFilter, isCellOverdue, resolveCellRecord, searchQuery, statusFilter]);

  const handleExportCsv = () => {
    if (!assertPaidExportAllowed('Compliance Matrix CSV exports')) return;
    const headers = [
      'Client Name',
      'TIN',
      'RDO',
      ...visibleColumns.map((c) => `${c.shortLabel} (${c.periodLabel(selectedYear, selectedQuarter, selectedMonth)})`),
    ];
    const lines = [headers.map((h) => `"${h.replace(/"/g, '""')}"`).join(',')];
    for (const row of filteredRows) {
      const vals = [
        getClientLegalDisplayName(row.client),
        row.client.tin || '',
        row.client.rdoCode || '',
        ...visibleColumns.map((col) => {
          const cell = row.cells.find((c) => c.col.key === col.key);
          if (!cell) return '';
          const tag = cell.overdue ? 'OVERDUE' : cell.rec.status;
          return `${tag} (Due ${cell.rec.dueDate})`;
        }),
      ];
      lines.push(vals.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `CAPOTBOOKS-Compliance-Matrix-${selectedYear}-Q${selectedQuarter}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenSingleClient = (clientId: string) => {
    setCurrentClientId(clientId);
    setViewMode('single');
  };

  if (viewMode === 'single' && Universal) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2.5">
            <ListChecks className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Single-Client Compliance Tracker
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Viewing detailed compliance deadlines for the active client
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setViewMode('matrix')}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
          >
            <LayoutGrid className="h-4 w-4" />
            Back to Multi-Client Matrix
          </button>
        </div>
        <Universal />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <FileCheck2 className="h-3.5 w-3.5" />
              Accounting Firm Practice
            </span>
          </div>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-2xl">
            Multi-Client Compliance Matrix
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 sm:text-sm">
            Click any status pill to cycle Pending → Filed → Paid. Click the edit icon for filing dates & reference numbers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchAllDeadlines}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          {Universal && (
            <button
              type="button"
              onClick={() => setViewMode('single')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
            >
              <ListChecks className="h-3.5 w-3.5" />
              Single-Client Tracker
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Firm Roster
            </span>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white">
            {kpis.totalClients}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Active client entities
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            setStatusFilter((prev) => (prev === 'overdue' ? 'all' : 'overdue'))
          }
          className={cn(
            'rounded-xl border p-3.5 text-left shadow-sm transition',
            statusFilter === 'overdue'
              ? 'border-rose-400 bg-rose-50 ring-2 ring-rose-200 dark:border-rose-700 dark:bg-rose-950/40 dark:ring-rose-900/50'
              : 'border-slate-200 bg-white hover:border-rose-300 dark:border-slate-800 dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-rose-600 dark:text-rose-400">
              Overdue Filings
            </span>
            <ShieldAlert className="h-4 w-4 text-rose-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-rose-700 dark:text-rose-300">
            {kpis.overdueCells}
          </p>
          <p className="text-[11px] text-rose-600/80 dark:text-rose-400/80">
            {statusFilter === 'overdue' ? 'Filtered — click to clear' : 'Click to filter overdue'}
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setStatusFilter((prev) => (prev === 'pending' ? 'all' : 'pending'))
          }
          className={cn(
            'rounded-xl border p-3.5 text-left shadow-sm transition',
            statusFilter === 'pending'
              ? 'border-amber-400 bg-amber-50 ring-2 ring-amber-200 dark:border-amber-700 dark:bg-amber-950/40 dark:ring-amber-900/50'
              : 'border-slate-200 bg-white hover:border-amber-300 dark:border-slate-800 dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
              Pending Filings
            </span>
            <Clock className="h-4 w-4 text-amber-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-amber-700 dark:text-amber-300">
            {kpis.pendingCells}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Awaiting filing or payment
          </p>
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              Filed / Paid Rate
            </span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-emerald-700 dark:text-emerald-300">
            {kpis.completionRate}%
          </p>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${kpis.completionRate}%` }}
            />
          </div>
        </div>
      </div>

      {/* Period & Filter Controls */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
            <Calendar className="h-4 w-4 text-indigo-500" />
            <span>Period:</span>
          </div>

          <select
            value={selectedYear}
            onChange={(e) => setSelectedYear(Number(e.target.value))}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            {[now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
            {[1, 2, 3, 4].map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setSelectedQuarter(q)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-semibold transition',
                  selectedQuarter === q
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                )}
              >
                Q{q}
              </button>
            ))}
          </div>

          <select
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(Number(e.target.value))}
            aria-label="Statutory remittance month"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            {MONTH_NAMES.map((m, idx) => (
              <option key={m} value={idx + 1}>
                Statutory: {m} {selectedYear}
              </option>
            ))}
          </select>

          <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={includeOwnFirm}
              onChange={(e) => setIncludeOwnFirm(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Include Own Firm
          </label>
        </div>

        <div className="flex flex-col gap-2.5 border-t border-slate-100 pt-2.5 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search client, TIN, or RDO..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            {(
              [
                ['all', 'All Roster'],
                ['overdue', 'Overdue Only'],
                ['pending', 'Has Pending'],
                ['clear', 'All Clear'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-[11px] font-semibold transition',
                  statusFilter === val
                    ? val === 'overdue'
                      ? 'bg-rose-600 text-white'
                      : 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                )}
              >
                {label}
              </button>
            ))}

            <select
              value={columnFilter}
              onChange={(e) => setColumnFilter(e.target.value as 'all' | ColumnKey)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="all">All Filing Columns</option>
              {MATRIX_COLUMNS.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.shortLabel}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Matrix Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800">
            <thead className="bg-slate-50 dark:bg-slate-800/70">
              <tr>
                <th className="sticky left-0 z-10 min-w-[220px] bg-slate-50 px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:bg-slate-800/95 dark:text-slate-300">
                  Client Entity
                </th>
                {visibleColumns.map((col) => (
                  <th
                    key={col.key}
                    className="min-w-[155px] px-3 py-3 text-center text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"
                  >
                    <div>{col.shortLabel}</div>
                    <div className="mt-0.5 text-[10px] font-normal normal-case text-slate-400">
                      {col.periodLabel(selectedYear, selectedQuarter, selectedMonth)}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={visibleColumns.length + 1}
                    className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400"
                  >
                    {allClients.length === 0
                      ? 'No client entities found. Add clients from the Client Switcher to populate the matrix.'
                      : 'No clients match the current search or overdue filter.'}
                  </td>
                </tr>
              ) : (
                filteredRows.map(({ client, cells, hasOverdue }) => {
                  const displayName = getClientLegalDisplayName(client);
                  const isActive = client.id === currentClientId;
                  return (
                    <tr
                      key={client.id}
                      className={cn(
                        'transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40',
                        hasOverdue && 'bg-rose-50/20 dark:bg-rose-950/10'
                      )}
                    >
                      <td className="sticky left-0 z-10 bg-white px-4 py-3 align-middle shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] dark:bg-slate-900">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => handleOpenSingleClient(client.id)}
                              className="group flex items-center gap-1.5 text-left text-xs font-semibold text-slate-900 hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-400"
                              title="Open single-client Compliance Tracker"
                            >
                              <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-indigo-500" />
                              <span className="truncate">{displayName}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 opacity-0 transition group-hover:opacity-100" />
                            </button>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                              {client.tin && <span>TIN {client.tin}</span>}
                              {client.rdoCode && <span>• RDO {client.rdoCode}</span>}
                              {isActive && (
                                <span className="rounded bg-indigo-50 px-1.5 py-0.2 font-semibold text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                                  Active
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {visibleColumns.map((col) => {
                        if (!isMatrixColumnApplicable(col.key, client)) {
                          return (
                            <td key={col.key} className="px-2.5 py-2.5 text-center align-middle">
                              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] font-semibold text-slate-400 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-500">
                                N/A
                              </span>
                            </td>
                          );
                        }
                        const cell = cells.find((c) => c.col.key === col.key)!;
                        const { rec, overdue } = cell;
                        const cellKey = `${client.id}:${col.key}`;
                        const isSaving = savingCellKey === cellKey;

                        const pillClasses =
                          rec.status === 'Paid'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : rec.status === 'Filed'
                            ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
                            : overdue
                            ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                            : 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300';

                        return (
                          <td key={col.key} className="px-2.5 py-2.5 text-center align-middle">
                            <div className="flex flex-col items-center gap-1">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => handleCycleStatus(client, col)}
                                  title={`Click to cycle status (${rec.formType} — Due ${rec.dueDate})`}
                                  className={cn(
                                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition active:scale-95 disabled:opacity-60',
                                    pillClasses
                                  )}
                                >
                                  {overdue && <AlertTriangle className="h-3 w-3 shrink-0" />}
                                  {rec.status === 'Paid' && (
                                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                                  )}
                                  <span>{overdue ? 'Overdue' : rec.status}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell({ client, col, record: rec })}
                                  title="Edit filing details (dates, reference no., amount)"
                                  className="rounded p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                                >
                                  <Edit3 className="h-3 w-3" />
                                </button>
                              </div>
                              <div className="text-[10px] text-slate-400 dark:text-slate-500">
                                <span className="font-medium text-slate-500 dark:text-slate-400">
                                  {rec.formType}
                                </span>{' '}
                                · {rec.dueDate.slice(5)}
                              </div>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Filing Details Modal */}
      {editingCell && (
        <FilingDetailModal
          clientName={getClientLegalDisplayName(editingCell.client)}
          record={editingCell.record}
          onClose={() => setEditingCell(null)}
          onSave={(updated) => {
            persistRecord(updated, `${editingCell.client.id}:${editingCell.col.key}`);
            setEditingCell(null);
          }}
        />
      )}
    </div>
  );
}

interface FilingDetailModalProps {
  clientName: string;
  record: MatrixRecord;
  onClose: () => void;
  onSave: (updated: MatrixRecord) => void;
}

function FilingDetailModal({
  clientName,
  record,
  onClose,
  onSave,
}: FilingDetailModalProps) {
  const [status, setStatus] = useState<MatrixStatus>(record.status);
  const [dueDate, setDueDate] = useState(record.dueDate || '');
  const [dateFiled, setDateFiled] = useState(record.dateFiled || '');
  const [datePaid, setDatePaid] = useState(record.datePaid || '');
  const [amountDue, setAmountDue] = useState(
    record.amountDue != null ? String(record.amountDue) : ''
  );
  const [referenceNo, setReferenceNo] = useState(record.referenceNo || '');
  const [notes, setNotes] = useState(record.notes || '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...record,
      status,
      dueDate,
      dateFiled: dateFiled || undefined,
      datePaid: datePaid || undefined,
      amountDue: amountDue !== '' ? Number(amountDue) : undefined,
      referenceNo: referenceNo.trim() || undefined,
      notes: notes.trim() || undefined,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
              {record.formType} • {record.period}
            </p>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {clientName}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as MatrixStatus)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="Pending">Pending</option>
                <option value="Filed">Filed</option>
                <option value="Paid">Paid</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Due Date
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Date Filed
              </label>
              <input
                type="date"
                value={dateFiled}
                onChange={(e) => setDateFiled(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Date Paid
              </label>
              <input
                type="date"
                value={datePaid}
                onChange={(e) => setDatePaid(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Tax / Amount Due (₱)
              </label>
              <input
                type="number"
                step="0.01"
                value={amountDue}
                onChange={(e) => setAmountDue(e.target.value)}
                placeholder="0.00"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                eBIR / Payment Ref No.
              </label>
              <input
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="e.g. eBIR-2026-..."
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional remarks, PRN, or filing notes..."
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
            >
              Save Filing
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
