/**
 * AccountingFirmTaxMatrix.tsx — Cross-Client BIR & Statutory Filing Matrix
 * Custom UI Variant for Accounting Firms & Bookkeeping Practices
 * (slot: `page.compliance-tracker`).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import {
  ShieldCheck,
  CalendarClock,
  Search,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  AlertTriangle,
  FileClock,
  ClipboardCheck,
  CheckCircle2,
  ExternalLink,
  UserCheck,
  Building2,
  Filter,
  FileSpreadsheet,
  Sparkles,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { PageHeader } from '../../components/ui/PageHeader';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { toast } from '../../components/ui/Toast';
import { cn, generateCSV, MONTHS } from '../../lib/utils';
import type { Client } from '../../types';
import {
  FIRM_TAX_MATRIX_FORMS,
  type FirmTaxFormMeta,
  type FirmTaxWorkflowRecord,
  type TaxWorkflowStage,
  type FirmClientEngagement,
  isFormApplicableToClient,
  resolveIncomeTaxFormLabel,
  makeTaxWorkflowKey,
  computeFormDueDate,
  loadFirmTaxWorkflows,
  saveFirmTaxWorkflow,
  loadFirmEngagements,
} from '../../lib/firmPracticeStore';

interface AccountingFirmTaxMatrixProps {
  Universal?: React.ComponentType<any>;
}

type MatrixViewMode = 'matrix' | 'single-calendar';
type MatrixStatusFilter = 'all' | 'urgent' | 'waiting_docs' | 'for_review' | 'filed';
type MatrixVatFilter = 'all' | 'vat' | 'non-vat';

const STAGE_OPTIONS: ReadonlyArray<{
  value: TaxWorkflowStage;
  label: string;
  shortLabel: string;
  pillCls: string;
  activeRingCls: string;
  dotCls: string;
}> = [
  {
    value: 'not_started',
    label: 'Not Started',
    shortLabel: 'Not Started',
    pillCls:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    activeRingCls: 'ring-2 ring-slate-400/50 border-slate-400 dark:border-slate-500',
    dotCls: 'bg-slate-400 dark:bg-slate-500',
  },
  {
    value: 'waiting_docs',
    label: 'Waiting on Client Docs',
    shortLabel: 'Waiting Docs',
    pillCls:
      'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800',
    activeRingCls: 'ring-2 ring-amber-500/40 border-amber-500',
    dotCls: 'bg-amber-500',
  },
  {
    value: 'draft_ready',
    label: 'Draft Prepared',
    shortLabel: 'Draft Ready',
    pillCls:
      'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-900/30 dark:text-cyan-300 dark:border-cyan-800',
    activeRingCls: 'ring-2 ring-cyan-500/40 border-cyan-500',
    dotCls: 'bg-cyan-500',
  },
  {
    value: 'for_review',
    label: 'For Partner Review',
    shortLabel: 'For Review',
    pillCls:
      'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800',
    activeRingCls: 'ring-2 ring-blue-500/40 border-blue-500',
    dotCls: 'bg-blue-500',
  },
  {
    value: 'approved',
    label: 'Approved to File',
    shortLabel: 'Approved',
    pillCls:
      'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-900/30 dark:text-teal-300 dark:border-teal-800',
    activeRingCls: 'ring-2 ring-teal-500/40 border-teal-500',
    dotCls: 'bg-teal-500',
  },
  {
    value: 'filed',
    label: 'Filed & Paid',
    shortLabel: 'Filed',
    pillCls:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800',
    activeRingCls: 'ring-2 ring-emerald-500/40 border-emerald-500',
    dotCls: 'bg-emerald-500',
  },
];

const STAGE_META_MAP: Record<TaxWorkflowStage, (typeof STAGE_OPTIONS)[number]> = STAGE_OPTIONS.reduce(
  (acc, item) => {
    acc[item.value] = item;
    return acc;
  },
  {} as Record<TaxWorkflowStage, (typeof STAGE_OPTIONS)[number]>
);

function getDefaultFilingPeriodYm(): string {
  const now = new Date();
  // From the 1st through 25th, firms are actively filing the prior month's returns;
  // after the 25th, focus moves to the current return period.
  const target =
    now.getDate() <= 25
      ? new Date(now.getFullYear(), now.getMonth() - 1, 1)
      : new Date(now.getFullYear(), now.getMonth(), 1);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}`;
}

function shiftPeriodYm(periodYm: string, deltaMonths: number): string {
  const [yStr, mStr] = periodYm.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = (Number(mStr) || 1) - 1;
  const shifted = new Date(y, m + deltaMonths, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}`;
}

function formatPeriodDisplay(periodYm: string): string {
  const [yStr, mStr] = periodYm.split('-');
  const y = Number(yStr);
  const mIdx = (Number(mStr) || 1) - 1;
  if (!y || mIdx < 0 || mIdx > 11) return periodYm;
  const q = Math.floor(mIdx / 3) + 1;
  const isQuarterEnd = [2, 5, 8, 11].includes(mIdx);
  return `${MONTHS[mIdx]} ${y} · Q${q}${isQuarterEnd ? ' Quarter-End' : ''}`;
}

function formatDisplayTin(tin?: string): string {
  const raw = String(tin || '').trim();
  if (!raw) return 'No TIN';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 9) {
    const p1 = digits.slice(0, 3);
    const p2 = digits.slice(3, 6);
    const p3 = digits.slice(6, 9);
    const branch = digits.slice(9, 14) || '00000';
    return `${p1}-${p2}-${p3}-${branch}`;
  }
  return raw;
}

const fmtPeso = (value?: number | null) => {
  const n = Number(value || 0);
  const abs = Math.abs(n).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

function isClientVatRegistered(client: Client): boolean {
  const v = String(client.vatRegistrationType || 'non-vat').toLowerCase();
  return v === 'vat' || v === 'zero-rated';
}

function clientVatBadgeLabel(client: Client): string {
  const v = String(client.vatRegistrationType || 'non-vat').toLowerCase();
  if (v === 'vat') return 'VAT';
  if (v === 'zero-rated') return 'ZERO-RATED';
  if (v === 'exempt') return 'EXEMPT';
  return 'NON-VAT';
}

interface ActiveModalSelection {
  client: Client;
  form: FirmTaxFormMeta;
}

interface WorkflowDraftState {
  workflowStatus: TaxWorkflowStage;
  dueDate: string;
  refNo: string;
  dateFiled: string;
  amountPaid: string;
  preparedBy: string;
  reviewedBy: string;
  notes: string;
}

export default function AccountingFirmTaxMatrix({ Universal }: AccountingFirmTaxMatrixProps) {
  const canExportMatrix = usePermission('export_data');
  const {
    clients,
    currentClient,
    currentClientId,
    ownerClientId,
    setCurrentClientId,
    navigateToPage,
  } = useAccounting();

  const [viewMode, setViewMode] = useState<MatrixViewMode>('matrix');
  const [periodYm, setPeriodYm] = useState<string>(getDefaultFilingPeriodYm);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<MatrixStatusFilter>('all');
  const [vatFilter, setVatFilter] = useState<MatrixVatFilter>('all');

  const [workflows, setWorkflows] = useState<Record<string, FirmTaxWorkflowRecord>>({});
  const [engagements, setEngagements] = useState<Record<string, FirmClientEngagement>>({});
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  const [modalSelection, setModalSelection] = useState<ActiveModalSelection | null>(null);
  const [draft, setDraft] = useState<WorkflowDraftState>({
    workflowStatus: 'not_started',
    dueDate: '',
    refNo: '',
    dateFiled: '',
    amountPaid: '',
    preparedBy: '',
    reviewedBy: '',
    notes: '',
  });
  const [isSavingWorkflow, setIsSavingWorkflow] = useState<boolean>(false);

  // External client workspaces (falling back to all clients if firm hasn't onboarded external clients yet)
  const portfolioClients = useMemo(() => {
    const all = Object.values(clients || {}) as Client[];
    const external = ownerClientId ? all.filter((c) => c.id !== ownerClientId) : all;
    const base = external.length > 0 ? external : all;
    return [...base].sort((a, b) =>
      (getClientLegalDisplayName(a) || a.name || '').localeCompare(
        getClientLegalDisplayName(b) || b.name || ''
      )
    );
  }, [clients, ownerClientId]);

  const portfolioClientIds = useMemo(
    () => portfolioClients.map((c) => c.id),
    [portfolioClients]
  );

  const clientIdsSignature = useMemo(() => portfolioClientIds.join('|'), [portfolioClientIds]);

  const loadMatrixData = useCallback(async () => {
    if (portfolioClientIds.length === 0) {
      setWorkflows({});
      setEngagements({});
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const [wfMap, engMap] = await Promise.all([
        loadFirmTaxWorkflows(periodYm, portfolioClientIds),
        loadFirmEngagements(portfolioClientIds),
      ]);
      setWorkflows(wfMap);
      setEngagements(engMap);
    } finally {
      setIsLoading(false);
    }
  }, [periodYm, portfolioClientIds]);

  useEffect(() => {
    void loadMatrixData();
  }, [loadMatrixData, clientIdsSignature, refreshTick]);

  const monthNum = useMemo(() => {
    const parts = periodYm.split('-');
    const m = Number(parts[1]);
    return m >= 1 && m <= 12 ? m : new Date().getMonth() + 1;
  }, [periodYm]);

  const todayIso = useMemo(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }, []);

  const dueSoonIso = useMemo(() => {
    const soon = new Date();
    soon.setDate(soon.getDate() + 5);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}`;
  }, []);

  const formDueDates = useMemo(() => {
    const map: Record<string, string> = {};
    for (const form of FIRM_TAX_MATRIX_FORMS) {
      map[form.code] = computeFormDueDate(periodYm, form.dueDay);
    }
    return map;
  }, [periodYm]);

  const getCellState = useCallback(
    (client: Client, form: FirmTaxFormMeta) => {
      const applicable = isFormApplicableToClient(client, form.code, monthNum);
      const key = makeTaxWorkflowKey(client.id, periodYm, form.code);
      const record = workflows[key];
      const status: TaxWorkflowStage = record?.workflowStatus || 'not_started';
      const dueDate = record?.dueDate || formDueDates[form.code] || computeFormDueDate(periodYm, form.dueDay);
      const isOverdue = applicable && status !== 'filed' && dueDate < todayIso;
      const isDueWithin5d = applicable && status !== 'filed' && dueDate >= todayIso && dueDate <= dueSoonIso;
      const isUrgent = isOverdue || isDueWithin5d;
      return {
        applicable,
        key,
        record,
        status,
        dueDate,
        isOverdue,
        isDueWithin5d,
        isUrgent,
      };
    },
    [monthNum, periodYm, workflows, formDueDates, todayIso, dueSoonIso]
  );

  // Clients matching search + VAT filter (used as denominator for status pills & KPI summary)
  const baseFilteredClients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return portfolioClients.filter((client) => {
      if (vatFilter === 'vat' && !isClientVatRegistered(client)) return false;
      if (vatFilter === 'non-vat' && isClientVatRegistered(client)) return false;

      if (q) {
        const eng = engagements[client.id];
        const haystack = [
          getClientLegalDisplayName(client),
          client.name,
          client.registeredName,
          client.tradeName,
          client.tin,
          formatDisplayTin(client.tin),
          client.rdoCode,
          eng?.preparerName,
          eng?.reviewerName,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [portfolioClients, vatFilter, searchQuery, engagements]);

  // Portfolio-wide KPI Summary across baseFilteredClients & applicable forms for periodYm
  const kpiMetrics = useMemo(() => {
    let totalApplicable = 0;
    let overdueCount = 0;
    let dueSoonCount = 0;
    let waitingDocsCount = 0;
    let forReviewCount = 0;
    let approvedCount = 0;
    let filedCount = 0;
    let totalAmountPaid = 0;

    for (const client of baseFilteredClients) {
      for (const form of FIRM_TAX_MATRIX_FORMS) {
        const cell = getCellState(client, form);
        if (!cell.applicable) continue;
        totalApplicable += 1;
        if (cell.isOverdue) overdueCount += 1;
        else if (cell.isDueWithin5d) dueSoonCount += 1;

        if (cell.status === 'waiting_docs') waitingDocsCount += 1;
        else if (cell.status === 'for_review') forReviewCount += 1;
        else if (cell.status === 'approved') approvedCount += 1;
        else if (cell.status === 'filed') {
          filedCount += 1;
          totalAmountPaid += Number(cell.record?.amountPaid || 0);
        }
      }
    }

    const urgentCount = overdueCount + dueSoonCount;
    const completionPct =
      totalApplicable > 0 ? Math.round((filedCount / totalApplicable) * 100) : 0;

    return {
      totalApplicable,
      overdueCount,
      dueSoonCount,
      urgentCount,
      waitingDocsCount,
      forReviewCount,
      approvedCount,
      filedCount,
      completionPct,
      totalAmountPaid,
    };
  }, [baseFilteredClients, getCellState]);

  // Visible rows after applying statusFilter pill
  const visibleClients = useMemo(() => {
    if (statusFilter === 'all') return baseFilteredClients;
    return baseFilteredClients.filter((client) => {
      const cells = FIRM_TAX_MATRIX_FORMS.map((f) => getCellState(client, f)).filter(
        (c) => c.applicable
      );
      if (cells.length === 0) return false;
      if (statusFilter === 'urgent') return cells.some((c) => c.isUrgent);
      if (statusFilter === 'waiting_docs') return cells.some((c) => c.status === 'waiting_docs');
      if (statusFilter === 'for_review') return cells.some((c) => c.status === 'for_review');
      if (statusFilter === 'filed') return cells.every((c) => c.status === 'filed') || cells.some((c) => c.status === 'filed');
      return true;
    });
  }, [baseFilteredClients, statusFilter, getCellState]);

  const openWorkflowModal = useCallback(
    (client: Client, form: FirmTaxFormMeta) => {
      const cell = getCellState(client, form);
      if (!cell.applicable) return;
      const eng = engagements[client.id];
      const rec = cell.record;
      setModalSelection({ client, form });
      setDraft({
        workflowStatus: rec?.workflowStatus || 'not_started',
        dueDate: rec?.dueDate || cell.dueDate,
        refNo: rec?.refNo || '',
        dateFiled: rec?.dateFiled || '',
        amountPaid:
          rec?.amountPaid !== undefined && rec?.amountPaid !== null
            ? String(rec.amountPaid)
            : '',
        preparedBy: rec?.preparedBy || eng?.preparerName || '',
        reviewedBy: rec?.reviewedBy || eng?.reviewerName || '',
        notes: rec?.notes || '',
      });
    },
    [getCellState, engagements]
  );

  const handleSelectDraftStage = (stage: TaxWorkflowStage) => {
    setDraft((prev) => ({
      ...prev,
      workflowStatus: stage,
      dateFiled: stage === 'filed' && !prev.dateFiled ? todayIso : prev.dateFiled,
    }));
  };

  const handleSaveWorkflow = async () => {
    if (!modalSelection) return;
    const { client, form } = modalSelection;
    setIsSavingWorkflow(true);
    try {
      const parsedAmount =
        draft.amountPaid.trim() !== '' ? Number(draft.amountPaid) : undefined;
      const key = makeTaxWorkflowKey(client.id, periodYm, form.code);
      const payload: FirmTaxWorkflowRecord = {
        key,
        clientId: client.id,
        periodYm,
        formCode: form.code,
        workflowStatus: draft.workflowStatus,
        dueDate: draft.dueDate || computeFormDueDate(periodYm, form.dueDay),
        refNo: draft.refNo.trim() || undefined,
        dateFiled: draft.dateFiled || undefined,
        amountPaid: Number.isFinite(parsedAmount as number) ? parsedAmount : undefined,
        preparedBy: draft.preparedBy.trim() || undefined,
        reviewedBy: draft.reviewedBy.trim() || undefined,
        notes: draft.notes.trim() || undefined,
      };
      await saveFirmTaxWorkflow(payload);
      setWorkflows((prev) => ({
        ...prev,
        [key]: { ...payload, updatedAt: new Date().toISOString() },
      }));
      const displayLabel =
        form.code === '1701Q-1702Q' ? resolveIncomeTaxFormLabel(client) : form.shortLabel;
      toast.success(`Saved ${displayLabel} workflow for ${getClientLegalDisplayName(client)}`, {
        description: `Status: ${STAGE_META_MAP[draft.workflowStatus].label}`,
      });
      setModalSelection(null);
    } catch {
      toast.error('Failed to save tax filing workflow');
    } finally {
      setIsSavingWorkflow(false);
    }
  };

  const handleDeepLinkToWorkspace = (client: Client, form: FirmTaxFormMeta) => {
    setModalSelection(null);
    setCurrentClientId(client.id);
    navigateToPage(form.targetPage);
    toast.info(`Switched to ${getClientLegalDisplayName(client)}`, {
      description: `Opened ${form.shortLabel} workspace`,
    });
  };

  const handleExportCsv = () => {
    const headers = [
      'Client Name',
      'TIN',
      'RDO Code',
      'Tax Classification',
      'ITR Form',
      'Assigned Preparer',
      'Assigned Reviewer',
      'Return Period',
      ...FIRM_TAX_MATRIX_FORMS.flatMap((f) => [
        `${f.shortLabel} Status`,
        `${f.shortLabel} Due Date`,
        `${f.shortLabel} Ref No.`,
        `${f.shortLabel} Tax Paid (PHP)`,
      ]),
    ];

    const rows = visibleClients.map((client) => {
      const eng = engagements[client.id];
      const formCols = FIRM_TAX_MATRIX_FORMS.flatMap((form) => {
        const cell = getCellState(client, form);
        if (!cell.applicable) {
          return ['N/A', '', '', ''];
        }
        const stageLabel = STAGE_META_MAP[cell.status].shortLabel;
        const overdueSuffix = cell.isOverdue ? ' (OVERDUE)' : '';
        return [
          `${stageLabel}${overdueSuffix}`,
          cell.dueDate,
          cell.record?.refNo || '',
          cell.record?.amountPaid != null ? Number(cell.record.amountPaid).toFixed(2) : '',
        ];
      });

      return [
        getClientLegalDisplayName(client) || client.name || '',
        formatDisplayTin(client.tin),
        client.rdoCode || '',
        clientVatBadgeLabel(client),
        resolveIncomeTaxFormLabel(client),
        eng?.preparerName || 'Unassigned',
        eng?.reviewerName || 'Unassigned',
        periodYm,
        ...formCols,
      ];
    });

    if (!canExportMatrix) { toast.error('You do not have permission to export tax filing matrices.'); return; }
    if (!assertPaidExportAllowed('Tax Filing Matrix CSV exports')) return;
    generateCSV(`firm_tax_filing_matrix_${periodYm}.csv`, [headers, ...rows]);
    toast.success(`Exported ${rows.length} client filing rows for ${periodYm}`);
  };

  const ViewModeSwitcher = (
    <div
      role="tablist"
      aria-label="Compliance View Mode"
      className="inline-flex items-center rounded-xl bg-slate-100 dark:bg-slate-900/90 p-1 border border-slate-200 dark:border-slate-700"
    >
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === 'matrix'}
        onClick={() => setViewMode('matrix')}
        className={cn(
          'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
          viewMode === 'matrix'
            ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs border border-slate-200/80 dark:border-slate-700'
            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
        )}
      >
        <ShieldCheck className="w-3.5 h-3.5" />
        Firm Filing Matrix (All Clients)
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === 'single-calendar'}
        onClick={() => setViewMode('single-calendar')}
        className={cn(
          'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
          viewMode === 'single-calendar'
            ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs border border-slate-200/80 dark:border-slate-700'
            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
        )}
      >
        <CalendarClock className="w-3.5 h-3.5" />
        Single-Client Compliance Calendar
      </button>
    </div>
  );

  if (viewMode === 'single-calendar') {
    return (
      <div className="w-full space-y-4">
        <section className="card-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            {ViewModeSwitcher}
            <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 pl-2 border-l border-slate-200 dark:border-slate-700">
              <Building2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Viewing single-client calendar for:</span>
              <select
                aria-label="Select client for compliance calendar"
                value={currentClientId || ''}
                onChange={(e) => {
                  if (e.target.value) setCurrentClientId(e.target.value);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-900 dark:text-slate-100"
              >
                {portfolioClients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {getClientLegalDisplayName(c) || c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<ShieldCheck className="w-3.5 h-3.5" />}
            onClick={() => setViewMode('matrix')}
          >
            Back to All-Clients Matrix
          </Button>
        </section>

        <div>{Universal ? <Universal /> : null}</div>
      </div>
    );
  }

  return (
    <div className="w-full space-y-5">
      <PageHeader
        icon={<ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />}
        title="Firm BIR & Statutory Filing Matrix"
        badge={
          <Badge variant="brand" size="sm" className="font-mono tabular-nums">
            {portfolioClients.length} {portfolioClients.length === 1 ? 'Client' : 'Clients'}
          </Badge>
        }
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="hidden xl:block">{ViewModeSwitcher}</div>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={
                <RefreshCw className={cn('w-3.5 h-3.5', isLoading && 'animate-spin')} />
              }
              onClick={() => setRefreshTick((t) => t + 1)}
              title="Refresh cross-client tax workflow statuses"
            >
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Download className="w-3.5 h-3.5" />}
              onClick={handleExportCsv}
              disabled={visibleClients.length === 0}
            >
              Export CSV
            </Button>
          </div>
        }
      />

      {/* Mobile / Tablet View Mode Switcher */}
      <div className="xl:hidden flex items-center justify-between gap-3 px-1">
        {ViewModeSwitcher}
      </div>

      {/* KPI Summary Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
        {/* 1. Total Applicable Filings */}
        <div
          onClick={() => setStatusFilter('all')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && setStatusFilter('all')}
          className={cn(
            'card-surface p-4 cursor-pointer transition-all hover:border-blue-400 dark:hover:border-blue-500',
            statusFilter === 'all' && 'ring-2 ring-blue-500/25 border-blue-500/60'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Applicable Filings
            </span>
            <span className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              <FileSpreadsheet className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
              {kpiMetrics.totalApplicable}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              returns in <span className="font-mono tabular-nums">{periodYm}</span>
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            Across <span className="font-mono tabular-nums font-semibold">{baseFilteredClients.length}</span> active client entities
          </p>
        </div>

        {/* 2. Overdue / Due <= 5 Days */}
        <div
          onClick={() => setStatusFilter(statusFilter === 'urgent' ? 'all' : 'urgent')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) =>
            e.key === 'Enter' && setStatusFilter(statusFilter === 'urgent' ? 'all' : 'urgent')
          }
          className={cn(
            'card-surface p-4 cursor-pointer transition-all hover:border-red-400 dark:hover:border-red-500',
            statusFilter === 'urgent' && 'ring-2 ring-red-500/30 border-red-500',
            kpiMetrics.overdueCount > 0 &&
              'border-red-200 dark:border-red-900/70 bg-red-50/30 dark:bg-red-950/15'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Overdue / Due ≤ 5d
            </span>
            <span
              className={cn(
                'p-1.5 rounded-lg',
                kpiMetrics.urgentCount > 0
                  ? 'bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-300'
                  : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
              )}
            >
              <AlertTriangle className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={cn(
                'text-2xl font-extrabold font-mono tabular-nums',
                kpiMetrics.overdueCount > 0
                  ? 'text-red-600 dark:text-red-400'
                  : kpiMetrics.dueSoonCount > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              )}
            >
              {kpiMetrics.urgentCount}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">urgent items</span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {kpiMetrics.overdueCount} overdue · {kpiMetrics.dueSoonCount} due ≤ 5d
          </p>
        </div>

        {/* 3. Waiting on Client Docs */}
        <div
          onClick={() =>
            setStatusFilter(statusFilter === 'waiting_docs' ? 'all' : 'waiting_docs')
          }
          role="button"
          tabIndex={0}
          onKeyDown={(e) =>
            e.key === 'Enter' &&
            setStatusFilter(statusFilter === 'waiting_docs' ? 'all' : 'waiting_docs')
          }
          className={cn(
            'card-surface p-4 cursor-pointer transition-all hover:border-amber-400 dark:hover:border-amber-500',
            statusFilter === 'waiting_docs' && 'ring-2 ring-amber-500/30 border-amber-500'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Waiting Client Docs
            </span>
            <span className="p-1.5 rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/30 dark:text-amber-300">
              <FileClock className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {kpiMetrics.waitingDocsCount}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">blocked on PBC</span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            Pending 2307s, invoices, or payroll registers
          </p>
        </div>

        {/* 4. Ready for Partner Review */}
        <div
          onClick={() =>
            setStatusFilter(statusFilter === 'for_review' ? 'all' : 'for_review')
          }
          role="button"
          tabIndex={0}
          onKeyDown={(e) =>
            e.key === 'Enter' &&
            setStatusFilter(statusFilter === 'for_review' ? 'all' : 'for_review')
          }
          className={cn(
            'card-surface p-4 cursor-pointer transition-all hover:border-blue-400 dark:hover:border-blue-500',
            statusFilter === 'for_review' && 'ring-2 ring-blue-500/30 border-blue-500'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              For Partner Review
            </span>
            <span className="p-1.5 rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-300">
              <ClipboardCheck className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold font-mono tabular-nums text-blue-600 dark:text-blue-400">
              {kpiMetrics.forReviewCount}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">in review queue</span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            +{kpiMetrics.approvedCount} approved &amp; ready to e-file
          </p>
        </div>

        {/* 5. Filed & Paid + Completion Progress */}
        <div
          onClick={() => setStatusFilter(statusFilter === 'filed' ? 'all' : 'filed')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) =>
            e.key === 'Enter' && setStatusFilter(statusFilter === 'filed' ? 'all' : 'filed')
          }
          className={cn(
            'card-surface p-4 cursor-pointer transition-all hover:border-emerald-400 dark:hover:border-emerald-500',
            statusFilter === 'filed' && 'ring-2 ring-emerald-500/30 border-emerald-500'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Filed &amp; Paid
            </span>
            <span className="p-1.5 rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-extrabold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {kpiMetrics.filedCount}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                / {kpiMetrics.totalApplicable}
              </span>
            </div>
            <span className="text-xs font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {kpiMetrics.completionPct}%
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(0, kpiMetrics.completionPct))}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
            Remitted: {fmtPeso(kpiMetrics.totalAmountPaid)}
          </p>
        </div>
      </section>

      {/* Period Selector + Search + Filter Bar */}
      <section className="card-surface p-4 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Period Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1">
              Return Period:
            </span>
            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 p-0.5">
              <button
                type="button"
                onClick={() => setPeriodYm((p) => shiftPeriodYm(p, -1))}
                aria-label="Previous filing month"
                className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors"
                title="Previous Month"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                type="month"
                aria-label="Filing return period YYYY-MM"
                value={periodYm}
                onChange={(e) => {
                  if (e.target.value) setPeriodYm(e.target.value);
                }}
                className="bg-transparent px-2.5 py-1 text-xs font-bold font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPeriodYm((p) => shiftPeriodYm(p, 1))}
                aria-label="Next filing month"
                className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors"
                title="Next Month"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <Badge variant="neutral" size="sm" className="font-medium">
              {formatPeriodDisplay(periodYm)}
            </Badge>
            {periodYm !== getDefaultFilingPeriodYm() && (
              <button
                type="button"
                onClick={() => setPeriodYm(getDefaultFilingPeriodYm())}
                className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
              >
                Reset to Active Period
              </button>
            )}
          </div>

          {/* Search + Tax Type Filter */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 sm:w-72 min-w-[210px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search client, TIN, RDO, preparer..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            {/* Tax Type Filter */}
            <div
              role="group"
              aria-label="Filter by VAT classification"
              className="inline-flex items-center rounded-xl bg-slate-100 dark:bg-slate-900/90 p-0.5 border border-slate-200 dark:border-slate-700"
            >
              {(
                [
                  { id: 'all', label: 'All Tax Types' },
                  { id: 'vat', label: 'VAT' },
                  { id: 'non-vat', label: 'Non-VAT' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setVatFilter(opt.id)}
                  className={cn(
                    'px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
                    vatFilter === opt.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Status Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
              <Filter className="w-3 h-3" />
              Stage Filter:
            </span>
            {(
              [
                { id: 'all', label: 'All', count: baseFilteredClients.length },
                {
                  id: 'urgent',
                  label: 'Overdue / Due ≤ 5d',
                  count: kpiMetrics.urgentCount,
                },
                {
                  id: 'waiting_docs',
                  label: 'Waiting on Client Docs',
                  count: kpiMetrics.waitingDocsCount,
                },
                {
                  id: 'for_review',
                  label: 'For Partner Review',
                  count: kpiMetrics.forReviewCount,
                },
                {
                  id: 'filed',
                  label: 'Filed',
                  count: kpiMetrics.filedCount,
                },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border transition-all',
                    active
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  <span>{pill.label}</span>
                  <span
                    className={cn(
                      'px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums',
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                    )}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>

          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Click any applicable cell to update workflow, record eBIRForms/eFPS ref, or jump to client workspace.
          </span>
        </div>
      </section>

      {/* Interactive Client x BIR Form Matrix Table */}
      <section className="card-surface overflow-hidden">
        {visibleClients.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
              No client rows match your current filters
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Adjust your search term, VAT classification filter, or workflow stage filter to view client filing obligations for {periodYm}.
            </p>
            {(searchQuery || statusFilter !== 'all' || vatFilter !== 'all') && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('all');
                  setVatFilter('all');
                }}
              >
                Clear All Filters
              </Button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/90 border-b border-slate-200 dark:border-slate-700">
                  <th className="sticky left-0 z-20 bg-slate-50 dark:bg-slate-800 px-4 py-3 min-w-[265px] font-bold uppercase tracking-wider text-[11px] text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-700">
                    Client Entity / TIN / RDO / Preparer
                  </th>
                  {FIRM_TAX_MATRIX_FORMS.map((form) => {
                    const colDue = formDueDates[form.code];
                    const isPastColDue = colDue < todayIso;
                    return (
                      <th
                        key={form.code}
                        title={`${form.title} — Statutory Due: ${colDue}`}
                        className="px-3 py-2.5 min-w-[136px] text-center align-middle border-r last:border-r-0 border-slate-200/70 dark:border-slate-700/70"
                      >
                        <div className="flex flex-col items-center gap-0.5">
                          <span className="font-bold text-xs text-slate-800 dark:text-slate-100 whitespace-nowrap">
                            {form.shortLabel}
                          </span>
                          <span
                            className={cn(
                              'font-mono tabular-nums text-[10px] font-medium whitespace-nowrap',
                              isPastColDue
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-500 dark:text-slate-400'
                            )}
                          >
                            Due {colDue}
                          </span>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {visibleClients.map((client) => {
                  const displayName = getClientLegalDisplayName(client) || client.name || 'Unnamed Client';
                  const eng = engagements[client.id];
                  const isVat = isClientVatRegistered(client);
                  const itrLabel = resolveIncomeTaxFormLabel(client);
                  const isActiveWorkspace = client.id === currentClientId;

                  return (
                    <tr
                      key={client.id}
                      className="group bg-white dark:bg-slate-900 hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      {/* Sticky Client Metadata Cell */}
                      <td className="sticky left-0 z-10 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800/90 px-4 py-3 border-r border-slate-200 dark:border-slate-700 transition-colors">
                        <div className="flex flex-col gap-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={() => {
                                setCurrentClientId(client.id);
                                setViewMode('single-calendar');
                              }}
                              title="Switch to client & view Single-Client Compliance Calendar"
                              className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 truncate text-left transition-colors"
                            >
                              {displayName}
                            </button>
                            {isActiveWorkspace && (
                              <span
                                title="Currently selected workspace"
                                className="w-2 h-2 rounded-full bg-blue-500 shrink-0"
                              />
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            <span>TIN {formatDisplayTin(client.tin)}</span>
                            <span className="text-slate-300 dark:text-slate-600">•</span>
                            <span>RDO {client.rdoCode || '—'}</span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                            <span
                              className={cn(
                                'inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border',
                                isVat
                                  ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800'
                                  : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                              )}
                            >
                              {clientVatBadgeLabel(client)}
                            </span>
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold font-mono tabular-nums bg-cyan-50 text-cyan-700 border border-cyan-200 dark:bg-cyan-900/30 dark:text-cyan-300 dark:border-cyan-800">
                              {itrLabel}
                            </span>
                            {client.incomeTaxRegime === '8_percent_flat' && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800">
                                8% Flat
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400 ml-0.5 truncate max-w-[140px]">
                              <UserCheck className="w-3 h-3 shrink-0 text-slate-400" />
                              <span className="truncate">
                                {eng?.preparerName || 'Unassigned'}
                              </span>
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Form Matrix Cells */}
                      {FIRM_TAX_MATRIX_FORMS.map((form) => {
                        const cell = getCellState(client, form);

                        if (!cell.applicable) {
                          return (
                            <td
                              key={form.code}
                              className="px-2.5 py-3 text-center align-middle border-r last:border-r-0 border-slate-100 dark:border-slate-800/80 bg-slate-50/40 dark:bg-slate-900/40"
                            >
                              <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-400 dark:bg-slate-800/70 dark:text-slate-500 border border-slate-200/70 dark:border-slate-700/60 select-none">
                                N/A
                              </span>
                            </td>
                          );
                        }

                        const meta = STAGE_META_MAP[cell.status];
                        const cellFormSub =
                          form.code === '1701Q-1702Q' ? itrLabel : undefined;

                        return (
                          <td
                            key={form.code}
                            className={cn(
                              'px-2 py-2.5 text-center align-middle border-r last:border-r-0 border-slate-100 dark:border-slate-800/80',
                              cell.isOverdue && 'bg-red-50/35 dark:bg-red-950/20'
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => openWorkflowModal(client, form)}
                              className={cn(
                                'w-full rounded-xl px-2 py-1.5 border text-center transition-all hover:scale-[1.02] hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500',
                                meta.pillCls,
                                cell.isOverdue &&
                                  'border-red-300 dark:border-red-700 ring-1 ring-red-400/35'
                              )}
                            >
                              <div className="flex items-center justify-center gap-1.5">
                                {cell.isOverdue ? (
                                  <span
                                    title={`Overdue since ${cell.dueDate}`}
                                    className="w-2 h-2 rounded-full bg-red-500 ring-2 ring-red-500/30 animate-pulse shrink-0"
                                  />
                                ) : cell.isDueWithin5d ? (
                                  <span
                                    title={`Due soon: ${cell.dueDate}`}
                                    className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
                                  />
                                ) : (
                                  <span
                                    className={cn('w-1.5 h-1.5 rounded-full shrink-0', meta.dotCls)}
                                  />
                                )}
                                <span className="text-[11px] font-bold whitespace-nowrap">
                                  {meta.shortLabel}
                                </span>
                              </div>

                              {/* Secondary micro-caption: ITR subtype, Overdue label, or Filed Ref/Amount */}
                              {cell.status === 'filed' &&
                              (cell.record?.refNo || cell.record?.amountPaid != null) ? (
                                <div className="mt-0.5 text-[10px] font-mono tabular-nums opacity-85 truncate max-w-[118px] mx-auto">
                                  {cell.record?.refNo
                                    ? `#${cell.record.refNo}`
                                    : fmtPeso(cell.record?.amountPaid)}
                                </div>
                              ) : cell.isOverdue ? (
                                <div className="mt-0.5 text-[10px] font-bold text-red-600 dark:text-red-400 whitespace-nowrap">
                                  Overdue
                                </div>
                              ) : cell.isDueWithin5d ? (
                                <div className="mt-0.5 text-[10px] font-semibold font-mono tabular-nums text-amber-700 dark:text-amber-300 whitespace-nowrap">
                                  Due ≤ 5d
                                </div>
                              ) : cellFormSub ? (
                                <div className="mt-0.5 text-[10px] font-mono tabular-nums opacity-75">
                                  {cellFormSub}
                                </div>
                              ) : null}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Filing Workflow Modal / Drawer */}
      <Modal
        open={Boolean(modalSelection)}
        onClose={() => setModalSelection(null)}
        size="lg"
        title={
          modalSelection ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>{getClientLegalDisplayName(modalSelection.client)}</span>
              <Badge variant="brand" size="sm" className="font-mono tabular-nums">
                {modalSelection.form.code === '1701Q-1702Q'
                  ? resolveIncomeTaxFormLabel(modalSelection.client)
                  : modalSelection.form.shortLabel}
              </Badge>
            </div>
          ) : (
            'Filing Workflow'
          )
        }
        description={
          modalSelection ? (
            <span className="font-mono tabular-nums text-xs">
              {modalSelection.form.title} · Return Period {periodYm} · TIN{' '}
              {formatDisplayTin(modalSelection.client.tin)} · RDO{' '}
              {modalSelection.client.rdoCode || '—'}
            </span>
          ) : undefined
        }
        footer={
          modalSelection ? (
            <div className="w-full flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<ExternalLink className="w-3.5 h-3.5" />}
                onClick={() =>
                  handleDeepLinkToWorkspace(modalSelection.client, modalSelection.form)
                }
              >
                Switch to Client &amp; Open {modalSelection.form.shortLabel} Workspace
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setModalSelection(null)}
                  disabled={isSavingWorkflow}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={isSavingWorkflow}
                  leftIcon={<Sparkles className="w-3.5 h-3.5" />}
                  onClick={handleSaveWorkflow}
                >
                  Save Workflow
                </Button>
              </div>
            </div>
          ) : undefined
        }
      >
        {modalSelection && (
          <div className="space-y-5">
            {/* Stage Pipeline Selector */}
            <div>
              <label className="label-base">Workflow Stage</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {STAGE_OPTIONS.map((stage, idx) => {
                  const isSelected = draft.workflowStatus === stage.value;
                  return (
                    <button
                      key={stage.value}
                      type="button"
                      onClick={() => handleSelectDraftStage(stage.value)}
                      className={cn(
                        'flex items-center gap-2 px-3 py-2.5 rounded-xl border text-left text-xs font-semibold transition-all',
                        isSelected
                          ? cn(stage.pillCls, stage.activeRingCls)
                          : 'bg-white dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      )}
                    >
                      <span className="font-mono tabular-nums text-[10px] opacity-65">
                        {idx + 1}.
                      </span>
                      <span className={cn('w-2 h-2 rounded-full shrink-0', stage.dotCls)} />
                      <span className="truncate">{stage.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Filing & Payment Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="label-base" htmlFor="wf-due-date">
                  Statutory Due Date
                </label>
                <input
                  id="wf-due-date"
                  type="date"
                  value={draft.dueDate}
                  onChange={(e) => setDraft((p) => ({ ...p, dueDate: e.target.value }))}
                  className="input-base font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="label-base" htmlFor="wf-date-filed">
                  Date Filed
                </label>
                <input
                  id="wf-date-filed"
                  type="date"
                  value={draft.dateFiled}
                  onChange={(e) => setDraft((p) => ({ ...p, dateFiled: e.target.value }))}
                  className="input-base font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="label-base" htmlFor="wf-amount-paid">
                  Actual Tax Paid (₱)
                </label>
                <input
                  id="wf-amount-paid"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  value={draft.amountPaid}
                  onChange={(e) => setDraft((p) => ({ ...p, amountPaid: e.target.value }))}
                  className="input-base font-mono tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="label-base" htmlFor="wf-ref-no">
                eBIRForms / eFPS Confirmation / Bank Reference No.
              </label>
              <input
                id="wf-ref-no"
                type="text"
                placeholder="e.g. EBIR-202610-8841209 / AAB Ack #009412"
                value={draft.refNo}
                onChange={(e) => setDraft((p) => ({ ...p, refNo: e.target.value }))}
                className="input-base font-mono tabular-nums"
              />
            </div>

            {/* Staff Sign-off */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="label-base" htmlFor="wf-prepared-by">
                  Prepared By (Associate / Senior)
                </label>
                <input
                  id="wf-prepared-by"
                  type="text"
                  placeholder="Associate / Bookkeeper name"
                  value={draft.preparedBy}
                  onChange={(e) => setDraft((p) => ({ ...p, preparedBy: e.target.value }))}
                  className="input-base"
                />
              </div>
              <div>
                <label className="label-base" htmlFor="wf-reviewed-by">
                  Reviewed By (CPA Partner / Manager)
                </label>
                <input
                  id="wf-reviewed-by"
                  type="text"
                  placeholder="Partner / Tax Reviewer name"
                  value={draft.reviewedBy}
                  onChange={(e) => setDraft((p) => ({ ...p, reviewedBy: e.target.value }))}
                  className="input-base"
                />
              </div>
            </div>

            <div>
              <label className="label-base" htmlFor="wf-notes">
                Review Notes &amp; Filing Remarks
              </label>
              <textarea
                id="wf-notes"
                rows={3}
                placeholder="Record tie-out observations, 2307 credit carryforwards, penalty computations, or client instructions..."
                value={draft.notes}
                onChange={(e) => setDraft((p) => ({ ...p, notes: e.target.value }))}
                className="input-base resize-y"
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
