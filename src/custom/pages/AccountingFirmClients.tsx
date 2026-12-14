/**
 * AccountingFirmClients.tsx — Practice Portfolio & Client Onboarding
 * Custom UI Variant for Accounting Firms (slot: `page.clients`).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Users,
  Search,
  Download,
  RefreshCw,
  Settings2,
  Receipt,
  FolderOpen,
  Pencil,
  UserPlus,
  AlertTriangle,
  UserCheck,
  Wallet,
  Building2,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { PageHeader } from '../../components/ui/PageHeader';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { toast } from '../../components/ui/Toast';
import { cn, generateCSV } from '../../lib/utils';
import type { Client } from '../../types';
import {
  RETAINER_EWT_OPTIONS,
  defaultEngagementForClient,
  loadFirmEngagements,
  saveFirmEngagement,
  loadCrossClientPortfolioMetrics,
  type ClientPortfolioSummary,
  type EngagementStatus,
  type FirmClientEngagement,
  type FirmServiceScope,
  type RetainerEwtAtc,
} from '../../lib/firmPracticeStore';

interface AccountingFirmClientsProps {
  Universal?: React.ComponentType<any>;
}

type ViewMode = 'portfolio' | 'onboarding';
type StatusFilter = 'all' | EngagementStatus;
type VatFilter = 'all' | 'vat' | 'non-vat';

const STATUS_OPTIONS: ReadonlyArray<{ value: EngagementStatus; label: string; variant: 'success' | 'info' | 'warning' | 'neutral' }> = [
  { value: 'active', label: 'Active', variant: 'success' },
  { value: 'onboarding', label: 'Onboarding', variant: 'info' },
  { value: 'on_hold', label: 'On Hold', variant: 'warning' },
  { value: 'annual_only', label: 'Annual Only', variant: 'neutral' },
];

const SCOPE_OPTIONS: readonly FirmServiceScope[] = [
  'Bookkeeping',
  'Tax Filing',
  'Payroll',
  'Annual AFS/ITR',
  'Audit / Advisory',
];

const fmtPeso = (value?: number | null) => {
  const n = Number(value || 0);
  const abs = Math.abs(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

const fmtInt = (n: number) => n.toLocaleString('en-PH');

function isVatClient(c: Client): boolean {
  const v = String(c.vatRegistrationType || 'non-vat').toLowerCase();
  return v === 'vat' || v === 'zero-rated';
}

function formatTin(tin?: string): string {
  const raw = String(tin || '').trim();
  if (!raw) return '';
  const d = raw.replace(/\D/g, '');
  if (d.length >= 9) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6, 9)}-${d.slice(9, 14) || '00000'}`;
  return raw;
}

function ewtRateFor(atc: RetainerEwtAtc): number {
  return RETAINER_EWT_OPTIONS.find((o) => o.atc === atc)?.rate ?? 0;
}

const emptySummary = (clientId: string): ClientPortfolioSummary => ({
  clientId,
  salesCount: 0,
  purchasesCount: 0,
  missingTinCount: 0,
  overdueFilingsCount: 0,
  upcomingFilingsCount: 0,
  unbilledAdvancesCount: 0,
  unbilledAdvancesTotal: 0,
  lockDate: null,
  lastActivityDate: null,
});

export default function AccountingFirmClients({ Universal }: AccountingFirmClientsProps) {
  const canExportPortfolio = usePermission('export_data');
  const { clients, ownerClientId, setCurrentClientId, navigateToPage } = useAccounting();
  const navigate = useNavigate();

  const [viewMode, setViewMode] = useState<ViewMode>('portfolio');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [vatFilter, setVatFilter] = useState<VatFilter>('all');
  const [alertsOnly, setAlertsOnly] = useState(false);

  const [engagements, setEngagements] = useState<Record<string, FirmClientEngagement>>({});
  const [metrics, setMetrics] = useState<Record<string, ClientPortfolioSummary>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  const [editing, setEditing] = useState<Client | null>(null);
  const [draft, setDraft] = useState<FirmClientEngagement | null>(null);
  const [feeText, setFeeText] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const portfolioClients = useMemo(() => {
    const all = Object.values(clients || {}) as Client[];
    const external = ownerClientId ? all.filter((c) => c.id !== ownerClientId) : all;
    const base = external.length > 0 ? external : all;
    return [...base].sort((a, b) =>
      (getClientLegalDisplayName(a) || a.name || '').localeCompare(getClientLegalDisplayName(b) || b.name || '')
    );
  }, [clients, ownerClientId]);

  const clientIds = useMemo(() => portfolioClients.map((c) => c.id), [portfolioClients]);
  const idsSignature = useMemo(() => clientIds.join('|'), [clientIds]);

  const loadData = useCallback(async () => {
    if (clientIds.length === 0) {
      setEngagements({});
      setMetrics({});
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const [eng, met] = await Promise.all([
        loadFirmEngagements(clientIds),
        loadCrossClientPortfolioMetrics(clientIds, clients as Record<string, Client>),
      ]);
      setEngagements(eng);
      setMetrics(met);
    } catch {
      toast.error('Failed to load practice portfolio');
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientIds]);

  useEffect(() => {
    void loadData();
  }, [loadData, idsSignature, refreshTick]);

  const getEng = useCallback(
    (id: string): FirmClientEngagement => engagements[id] || defaultEngagementForClient(id),
    [engagements]
  );
  const getMet = useCallback((id: string): ClientPortfolioSummary => metrics[id] || emptySummary(id), [metrics]);

  const hasAlert = useCallback(
    (c: Client) => {
      const m = getMet(c.id);
      return !String(c.tin || '').trim() || m.missingTinCount > 0 || m.overdueFilingsCount > 0;
    },
    [getMet]
  );

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return portfolioClients.filter((c) => {
      const eng = getEng(c.id);
      if (statusFilter !== 'all' && eng.engagementStatus !== statusFilter) return false;
      if (vatFilter === 'vat' && !isVatClient(c)) return false;
      if (vatFilter === 'non-vat' && isVatClient(c)) return false;
      if (alertsOnly && !hasAlert(c)) return false;
      if (q) {
        const hay = `${getClientLegalDisplayName(c)} ${c.name} ${c.tin || ''} ${c.rdoCode || ''} ${eng.preparerName || ''} ${eng.reviewerName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [portfolioClients, search, statusFilter, vatFilter, alertsOnly, getEng, hasAlert]);

  const kpis = useMemo(() => {
    let vat = 0;
    let nonVat = 0;
    let gross = 0;
    let ewt = 0;
    let alerts = 0;
    let covered = 0;
    for (const c of portfolioClients) {
      if (isVatClient(c)) vat += 1;
      else nonVat += 1;
      const eng = getEng(c.id);
      if (eng.engagementStatus === 'active' || eng.engagementStatus === 'annual_only') {
        const fee = Number(eng.retainerFee || 0);
        gross += fee;
        ewt += fee * (eng.ewtRate ?? ewtRateFor(eng.ewtAtc));
      }
      if (hasAlert(c)) alerts += 1;
      if ((eng.preparerName || '').trim() && (eng.reviewerName || '').trim()) covered += 1;
    }
    return { vat, nonVat, gross, ewt, net: gross - ewt, alerts, covered, total: portfolioClients.length };
  }, [portfolioClients, getEng, hasAlert]);

  const openConfigure = (c: Client) => {
    const eng = getEng(c.id);
    setEditing(c);
    setDraft({ ...eng, serviceScopes: [...(eng.serviceScopes || [])] });
    setFeeText(eng.retainerFee ? String(eng.retainerFee) : '');
  };

  const closeConfigure = () => {
    setEditing(null);
    setDraft(null);
  };

  const feeNum = Math.max(0, parseFloat(feeText) || 0);
  const draftRate = draft ? ewtRateFor(draft.ewtAtc) : 0;
  const draftEwt = feeNum * draftRate;
  const draftNet = feeNum - draftEwt;

  const handleSave = async () => {
    if (!editing || !draft) return;
    setIsSaving(true);
    try {
      const entry: FirmClientEngagement = {
        ...draft,
        clientId: editing.id,
        retainerFee: feeNum,
        ewtRate: draftRate,
        billingDay: Math.min(31, Math.max(1, Math.round(Number(draft.billingDay) || 1))),
      };
      await saveFirmEngagement(entry);
      setEngagements((prev) => ({ ...prev, [editing.id]: entry }));
      toast.success(`Engagement saved for ${getClientLegalDisplayName(editing)}`);
      closeConfigure();
    } catch {
      toast.error('Failed to save engagement');
    } finally {
      setIsSaving(false);
    }
  };

  const toggleScope = (scope: FirmServiceScope) => {
    setDraft((p) => {
      if (!p) return p;
      const has = p.serviceScopes.includes(scope);
      return { ...p, serviceScopes: has ? p.serviceScopes.filter((s) => s !== scope) : [...p.serviceScopes, scope] };
    });
  };

  const billRetainer = (c: Client) => {
    setCurrentClientId(ownerClientId || c.id);
    navigate(`/billing?billClient=${encodeURIComponent(c.id)}`);
  };

  const openWorkspace = (c: Client) => {
    setCurrentClientId(c.id);
    navigateToPage('books');
  };

  const editProfile = (c: Client) => {
    setCurrentClientId(c.id);
    navigateToPage('business');
  };

  const exportCsv = () => {
    const header = [
      'Client', 'TIN', 'RDO', 'VAT Status', 'Engagement Status', 'Retainer Fee', 'EWT ATC', 'EWT Rate',
      'EWT Amount', 'Net Receivable', 'Billing Day', 'Scopes', 'Preparer', 'Preparer Email', 'Reviewer',
      'Reviewer Email', 'Sales Count', 'Purchases Count', 'Missing TIN (Purchases)', 'Overdue Filings', 'Lock Date',
    ];
    const body = rows.map((c) => {
      const e = getEng(c.id);
      const m = getMet(c.id);
      const fee = Number(e.retainerFee || 0);
      const rate = e.ewtRate ?? ewtRateFor(e.ewtAtc);
      return [
        getClientLegalDisplayName(c), c.tin || '', c.rdoCode || '', isVatClient(c) ? 'VAT' : 'Non-VAT',
        e.engagementStatus, fee.toFixed(2), e.ewtAtc, rate, (fee * rate).toFixed(2), (fee - fee * rate).toFixed(2),
        e.billingDay, (e.serviceScopes || []).join('; '), e.preparerName || '', e.preparerEmail || '',
        e.reviewerName || '', e.reviewerEmail || '', m.salesCount, m.purchasesCount, m.missingTinCount,
        m.overdueFilingsCount, m.lockDate || '',
      ];
    });
    if (!canExportPortfolio) { toast.error('You do not have permission to export client portfolios.'); return; }
    if (!assertPaidExportAllowed('Practice Portfolio CSV exports')) return;
    generateCSV(`practice-portfolio-${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date())}.csv`, [header, ...body]);
    toast.success(`Exported ${rows.length} client${rows.length === 1 ? '' : 's'}`);
  };

  const modeSwitch = (
    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-800">
      {([
        ['portfolio', 'Practice Portfolio'],
        ['onboarding', 'Client Onboarding & COR 2303'],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          onClick={() => setViewMode(mode)}
          className={cn(
            'px-3 py-1.5 text-xs font-semibold rounded-md transition-colors',
            viewMode === mode
              ? 'bg-white dark:bg-slate-900 text-brand-700 dark:text-brand-300 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const header = (
    <PageHeader
      title="Clients"
      icon={<Users className="w-5 h-5" />}
      actions={
        <div className="flex items-center gap-2">
          {modeSwitch}
          {viewMode === 'portfolio' && (
            <Button size="sm" leftIcon={<UserPlus className="w-4 h-4" />} onClick={() => setViewMode('onboarding')}>
              Onboard Client
            </Button>
          )}
        </div>
      }
    />
  );

  if (viewMode === 'onboarding') {
    return (
      <div>
        {header}
        {Universal ? (
          <Universal />
        ) : (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">Onboarding module unavailable.</div>
        )}
      </div>
    );
  }

  const kpiCard = (label: string, value: React.ReactNode, sub: React.ReactNode, icon: React.ReactNode, tone = '') => (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
      <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        <span>{label}</span>
        {icon}
      </div>
      <div className={cn('mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100', tone)}>{value}</div>
      <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">{sub}</div>
    </div>
  );

  return (
    <div className="pb-10">
      {header}

      <div className="p-4 sm:p-6 space-y-4">
        {/* KPI strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {kpiCard(
            'Clients',
            fmtInt(kpis.total),
            `${fmtInt(kpis.vat)} VAT · ${fmtInt(kpis.nonVat)} non-VAT`,
            <Building2 className="w-4 h-4" />
          )}
          {kpiCard(
            'Retainer Run-Rate / mo',
            fmtPeso(kpis.net),
            `Gross ${fmtPeso(kpis.gross)} − EWT ${fmtPeso(kpis.ewt)}`,
            <Wallet className="w-4 h-4" />
          )}
          {kpiCard(
            'Health Alerts',
            fmtInt(kpis.alerts),
            'Missing TIN or overdue filings',
            <AlertTriangle className="w-4 h-4" />,
            kpis.alerts > 0 ? 'text-red-600 dark:text-red-400' : ''
          )}
          {kpiCard(
            'Staff Coverage',
            `${fmtInt(kpis.covered)}/${fmtInt(kpis.total)}`,
            'Preparer + reviewer assigned',
            <UserCheck className="w-4 h-4" />
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search client, TIN, RDO, staff..."
              className="input-base pl-9 w-full"
            />
          </div>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} className="input-base w-auto">
            <option value="all">All statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
          <select value={vatFilter} onChange={(e) => setVatFilter(e.target.value as VatFilter)} className="input-base w-auto">
            <option value="all">VAT &amp; Non-VAT</option>
            <option value="vat">VAT only</option>
            <option value="non-vat">Non-VAT only</option>
          </select>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={alertsOnly} onChange={(e) => setAlertsOnly(e.target.checked)} />
            Alerts only
          </label>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="secondary" size="sm" leftIcon={<RefreshCw className={cn('w-4 h-4', isLoading && 'animate-spin')} />} onClick={() => setRefreshTick((t) => t + 1)}>
              Refresh
            </Button>
            <Button variant="secondary" size="sm" leftIcon={<Download className="w-4 h-4" />} onClick={exportCsv} disabled={rows.length === 0}>
              Export CSV
            </Button>
          </div>
        </div>

        {/* Table */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60">
                  <th className="px-3 py-2.5 font-semibold">Client</th>
                  <th className="px-3 py-2.5 font-semibold">TIN / RDO</th>
                  <th className="px-3 py-2.5 font-semibold">Retainer</th>
                  <th className="px-3 py-2.5 font-semibold">Scopes</th>
                  <th className="px-3 py-2.5 font-semibold">Preparer / Reviewer</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Sales</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Purch.</th>
                  <th className="px-3 py-2.5 font-semibold text-right">No-TIN</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Overdue</th>
                  <th className="px-3 py-2.5 font-semibold">Lock Date</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={11} className="px-3 py-10 text-center text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800">
                      {isLoading ? 'Loading portfolio…' : 'No clients match the current filters.'}
                    </td>
                  </tr>
                )}
                {rows.map((c) => {
                  const e = getEng(c.id);
                  const m = getMet(c.id);
                  const st = STATUS_OPTIONS.find((s) => s.value === e.engagementStatus) || STATUS_OPTIONS[0];
                  const fee = Number(e.retainerFee || 0);
                  const rate = e.ewtRate ?? ewtRateFor(e.ewtAtc);
                  const tinMissing = !String(c.tin || '').trim();
                  return (
                    <tr key={c.id} className="border-t border-slate-100 dark:border-slate-800 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{getClientLegalDisplayName(c) || c.name}</div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <Badge size="sm" variant={st.variant}>{st.label}</Badge>
                          <Badge size="sm" variant={isVatClient(c) ? 'brand' : 'outline'}>{isVatClient(c) ? 'VAT' : 'Non-VAT'}</Badge>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-xs">
                        {tinMissing ? (
                          <span className="text-red-600 dark:text-red-400 font-semibold">No TIN</span>
                        ) : (
                          <span className="text-slate-700 dark:text-slate-300">{formatTin(c.tin)}</span>
                        )}
                        <div className="text-slate-500 dark:text-slate-400">RDO {c.rdoCode || '—'}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-xs">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{fmtPeso(fee)}</div>
                        <div className="text-slate-500 dark:text-slate-400">
                          Net {fmtPeso(fee - fee * rate)} · day {e.billingDay}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1 max-w-[200px]">
                          {(e.serviceScopes || []).length === 0 && <span className="text-xs text-slate-400">—</span>}
                          {(e.serviceScopes || []).map((s) => (
                            <Badge key={s} size="sm" variant="neutral">{s}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <div className="text-slate-800 dark:text-slate-200">
                          <span className="text-slate-400">P:</span> {e.preparerName || <span className="text-amber-600 dark:text-amber-400">Unassigned</span>}
                        </div>
                        <div className="text-slate-800 dark:text-slate-200">
                          <span className="text-slate-400">R:</span> {e.reviewerName || <span className="text-amber-600 dark:text-amber-400">Unassigned</span>}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{fmtInt(m.salesCount)}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{fmtInt(m.purchasesCount)}</td>
                      <td className={cn('px-3 py-2.5 text-right font-mono tabular-nums', m.missingTinCount > 0 && 'text-red-600 dark:text-red-400 font-semibold')}>
                        {fmtInt(m.missingTinCount)}
                      </td>
                      <td className={cn('px-3 py-2.5 text-right font-mono tabular-nums', m.overdueFilingsCount > 0 && 'text-red-600 dark:text-red-400 font-semibold')}>
                        {fmtInt(m.overdueFilingsCount)}
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400">{m.lockDate || '—'}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="ghost" size="sm" title="Configure engagement" onClick={() => openConfigure(c)} leftIcon={<Settings2 className="w-4 h-4" />}>
                            Configure
                          </Button>
                          <Button variant="ghost" size="sm" title="Bill retainer" onClick={() => billRetainer(c)} leftIcon={<Receipt className="w-4 h-4" />}>
                            Bill
                          </Button>
                          <Button variant="ghost" size="sm" title="Open workspace" onClick={() => openWorkspace(c)} leftIcon={<FolderOpen className="w-4 h-4" />}>
                            Open
                          </Button>
                          <Button variant="ghost" size="sm" title="Edit profile" onClick={() => editProfile(c)} leftIcon={<Pencil className="w-4 h-4" />}>
                            Profile
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Configure engagement modal */}
      <Modal
        open={!!editing && !!draft}
        onClose={closeConfigure}
        size="lg"
        title={editing ? `Engagement — ${getClientLegalDisplayName(editing)}` : 'Engagement'}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={closeConfigure}>Cancel</Button>
            <Button onClick={handleSave} loading={isSaving}>Save Engagement</Button>
          </div>
        }
      >
        {draft && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label-base" htmlFor="eng-status">Engagement Status</label>
                <select
                  id="eng-status"
                  className="input-base"
                  value={draft.engagementStatus}
                  onChange={(e) => setDraft({ ...draft, engagementStatus: e.target.value as EngagementStatus })}
                >
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-base" htmlFor="eng-day">Billing Day (1–31)</label>
                <input
                  id="eng-day"
                  type="number"
                  min={1}
                  max={31}
                  className="input-base font-mono tabular-nums"
                  value={draft.billingDay}
                  onChange={(e) => setDraft({ ...draft, billingDay: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="label-base" htmlFor="eng-fee">Monthly Retainer Fee (₱, gross)</label>
                <input
                  id="eng-fee"
                  type="number"
                  min={0}
                  step="0.01"
                  className="input-base font-mono tabular-nums"
                  value={feeText}
                  onChange={(e) => setFeeText(e.target.value)}
                />
              </div>
              <div>
                <label className="label-base" htmlFor="eng-atc">Creditable EWT (ATC)</label>
                <select
                  id="eng-atc"
                  className="input-base"
                  value={draft.ewtAtc}
                  onChange={(e) => {
                    const atc = e.target.value as RetainerEwtAtc;
                    setDraft({ ...draft, ewtAtc: atc, ewtRate: ewtRateFor(atc) });
                  }}
                >
                  {RETAINER_EWT_OPTIONS.map((o) => (
                    <option key={o.atc} value={o.atc}>{o.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 grid grid-cols-3 gap-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Gross Fee</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{fmtPeso(feeNum)}</div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">EWT ({(draftRate * 100).toFixed(0)}%)</div>
                <div className="font-mono tabular-nums font-semibold text-red-600 dark:text-red-400">−{fmtPeso(draftEwt)}</div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Net Receivable</div>
                <div className="font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">{fmtPeso(draftNet)}</div>
              </div>
            </div>

            <div>
              <div className="label-base">Service Scopes</div>
              <div className="flex flex-wrap gap-2">
                {SCOPE_OPTIONS.map((scope) => {
                  const on = draft.serviceScopes.includes(scope);
                  return (
                    <button
                      key={scope}
                      type="button"
                      onClick={() => toggleScope(scope)}
                      className={cn(
                        'px-2.5 py-1 rounded-full border text-xs font-medium transition-colors',
                        on
                          ? 'bg-brand-50 border-brand-300 text-brand-700 dark:bg-brand-900/30 dark:border-brand-700 dark:text-brand-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                      )}
                    >
                      {scope}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label-base" htmlFor="eng-pn">Preparer Name</label>
                <input id="eng-pn" className="input-base" value={draft.preparerName || ''} onChange={(e) => setDraft({ ...draft, preparerName: e.target.value })} />
              </div>
              <div>
                <label className="label-base" htmlFor="eng-pe">Preparer Email</label>
                <input id="eng-pe" type="email" className="input-base" value={draft.preparerEmail || ''} onChange={(e) => setDraft({ ...draft, preparerEmail: e.target.value })} />
              </div>
              <div>
                <label className="label-base" htmlFor="eng-rn">Reviewer Name</label>
                <input id="eng-rn" className="input-base" value={draft.reviewerName || ''} onChange={(e) => setDraft({ ...draft, reviewerName: e.target.value })} />
              </div>
              <div>
                <label className="label-base" htmlFor="eng-re">Reviewer Email</label>
                <input id="eng-re" type="email" className="input-base" value={draft.reviewerEmail || ''} onChange={(e) => setDraft({ ...draft, reviewerEmail: e.target.value })} />
              </div>
            </div>

            <div>
              <label className="label-base" htmlFor="eng-notes">Notes</label>
              <textarea
                id="eng-notes"
                rows={3}
                className="input-base resize-y"
                value={draft.notes || ''}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
