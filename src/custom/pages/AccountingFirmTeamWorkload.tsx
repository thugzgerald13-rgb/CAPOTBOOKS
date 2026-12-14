/**
 * AccountingFirmTeamWorkload.tsx — CPA Firm Staff Capacity & Portfolio Assignment Hub
 * Custom UI Variant for Accounting Firms & Bookkeeping Practices (slot: `page.team`).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Users,
  UserPlus,
  UserCheck,
  ClipboardCheck,
  AlertTriangle,
  Search,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Download,
  CheckCircle2,
  Briefcase,
  Building2,
  X,
  ShieldCheck,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { listMySubusers } from '../../lib/subusers';
import { PageHeader } from '../../components/ui/PageHeader';
import { Badge, type BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { toast } from '../../components/ui/Toast';
import { cn, generateCSV } from '../../lib/utils';
import type { Client, TeamMember } from '../../types';
import {
  FIRM_TAX_MATRIX_FORMS,
  defaultEngagementForClient,
  isFormApplicableToClient,
  makeTaxWorkflowKey,
  computeFormDueDate,
  loadFirmEngagements,
  saveFirmEngagement,
  loadFirmPeriodCloses,
  loadFirmTaxWorkflows,
  loadCrossClientPortfolioMetrics,
  type ClientPortfolioSummary,
  type CloseStatus,
  type EngagementStatus,
  type FirmClientEngagement,
  type FirmPeriodCloseRecord,
  type FirmTaxWorkflowRecord,
} from '../../lib/firmPracticeStore';

export interface AccountingFirmTeamWorkloadProps {
  Universal?: React.ComponentType<any>;
}

type TeamViewMode = 'workload' | 'accounts';
type MatrixFilter = 'all' | 'unassigned' | 'missing_reviewer' | 'open_close' | 'overdue';
type CapacityLevel = 'Available' | 'Optimal' | 'High Load';

interface StaffUtilizationRow {
  key: string;
  displayName: string;
  email: string;
  roleLabel: string;
  accountKind: 'active_login' | 'invited' | 'named_only';
  preparerClientIds: string[];
  reviewerClientIds: string[];
  uniqueClientIds: string[];
  preparerRetainerTotal: number;
  supervisedRetainerTotal: number;
  closesCompleted: number;
  closesOpen: number;
  pendingFilings: number;
  overdueFilings: number;
  capacity: CapacityLevel;
}

interface ClientFilingRollup {
  applicableCount: number;
  filedCount: number;
  pendingCount: number;
  overdueCount: number;
}

const ENGAGEMENT_STATUS_OPTIONS: ReadonlyArray<{
  value: EngagementStatus;
  label: string;
  badgeVariant: BadgeVariant;
}> = [
  { value: 'active', label: 'Active', badgeVariant: 'success' },
  { value: 'onboarding', label: 'Onboarding', badgeVariant: 'info' },
  { value: 'on_hold', label: 'On Hold', badgeVariant: 'warning' },
  { value: 'annual_only', label: 'Annual Only', badgeVariant: 'neutral' },
];

const CLOSE_STATUS_META: Record<CloseStatus, { label: string; cls: string }> = {
  open: {
    label: 'Open',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  in_progress: {
    label: 'In Progress',
    cls: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800',
  },
  for_review: {
    label: 'For Review',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800',
  },
  closed: {
    label: 'Closed',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800',
  },
};

const defaultPeriodYm = (): string => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const shiftPeriodYm = (ym: string, deltaMonths: number): string => {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = (Number(mStr) || 1) - 1;
  const dt = new Date(y, m + deltaMonths, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
};

const formatPeriodLabel = (ym: string): string => {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) return ym;
  return new Date(y, m - 1, 1).toLocaleDateString('en-PH', { month: 'short', year: 'numeric' });
};

const fmtPeso = (value?: number | null): string => {
  const n = Number(value || 0);
  const abs = Math.abs(n).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

const fmtInt = (n: number): string => n.toLocaleString('en-PH');

function formatTin(tin?: string): string {
  const raw = String(tin || '').trim();
  if (!raw) return 'No TIN';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 9) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 9)}-${digits.slice(9, 14) || '00000'}`;
  }
  return raw;
}

function isVatClient(c: Client): boolean {
  const v = String(c.vatRegistrationType || 'non-vat').toLowerCase();
  return v === 'vat' || v === 'zero-rated';
}

function roleDisplayLabel(role?: string | null): string {
  switch (role) {
    case 'accountant':
      return 'CPA / Accountant';
    case 'bookkeeper':
      return 'Bookkeeper';
    case 'staff':
      return 'Staff Associate';
    case 'viewer':
      return 'Reviewer / Viewer';
    default:
      return 'Practice Staff';
  }
}

function staffInitials(name: string, email?: string): string {
  const src = (name || email || '?').trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

function capacityForStaff(totalClients: number, overdueFilings: number): CapacityLevel {
  if (totalClients > 10 || overdueFilings > 0) return 'High Load';
  if (totalClients >= 4) return 'Optimal';
  return 'Available';
}

function capacityBadgeVariant(cap: CapacityLevel): BadgeVariant {
  if (cap === 'High Load') return 'warning';
  if (cap === 'Optimal') return 'success';
  return 'info';
}

const emptyPortfolioSummary = (clientId: string): ClientPortfolioSummary => ({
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

export default function AccountingFirmTeamWorkload({ Universal }: AccountingFirmTeamWorkloadProps) {
  const canExportWorkload = usePermission('export_data');
  const { clients, ownerClientId, setCurrentClientId, navigateToPage } = useAccounting();
  const { teamMembers: authTeamMembers } = useAuth();

  const [viewMode, setViewMode] = useState<TeamViewMode>('workload');
  const [periodYm, setPeriodYm] = useState<string>(defaultPeriodYm);
  const [search, setSearch] = useState('');
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>('all');
  const [selectedStaffKey, setSelectedStaffKey] = useState<string | null>(null);

  const [subusers, setSubusers] = useState<TeamMember[]>([]);
  const [engagements, setEngagements] = useState<Record<string, FirmClientEngagement>>({});
  const [periodCloses, setPeriodCloses] = useState<Record<string, FirmPeriodCloseRecord>>({});
  const [taxWorkflows, setTaxWorkflows] = useState<Record<string, FirmTaxWorkflowRecord>>({});
  const [portfolioMetrics, setPortfolioMetrics] = useState<Record<string, ClientPortfolioSummary>>({});
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [savingClientId, setSavingClientId] = useState<string | null>(null);

  // Local inline text drafts for preparerName & reviewerName so typing is smooth
  // and commits cleanly on blur or Enter.
  const [inlineDrafts, setInlineDrafts] = useState<
    Record<string, { preparerName: string; reviewerName: string }>
  >({});

  const externalClients = useMemo<Client[]>(() => {
    const all = Object.values(clients || {}) as Client[];
    const filtered = ownerClientId ? all.filter((c) => c.id !== ownerClientId) : all;
    const base = filtered.length > 0 ? filtered : all;
    return [...base].sort((a, b) =>
      (getClientLegalDisplayName(a) || a.name || '').localeCompare(
        getClientLegalDisplayName(b) || b.name || ''
      )
    );
  }, [clients, ownerClientId]);

  const clientIds = useMemo(() => externalClients.map((c) => c.id), [externalClients]);
  const clientIdsSig = useMemo(() => clientIds.join('|'), [clientIds]);

  const loadWorkloadHub = useCallback(async () => {
    setIsLoading(true);
    try {
      const [membersRes, engRes, closeRes, taxRes, metRes] = await Promise.allSettled([
        listMySubusers(),
        loadFirmEngagements(clientIds),
        loadFirmPeriodCloses(periodYm, clientIds),
        loadFirmTaxWorkflows(periodYm, clientIds),
        loadCrossClientPortfolioMetrics(clientIds, clients as Record<string, Client>),
      ]);

      if (membersRes.status === 'fulfilled' && Array.isArray(membersRes.value)) {
        setSubusers(membersRes.value);
      } else {
        setSubusers(Array.isArray(authTeamMembers) ? authTeamMembers : []);
      }

      const loadedEng = engRes.status === 'fulfilled' ? engRes.value : {};
      setEngagements(loadedEng);
      setPeriodCloses(closeRes.status === 'fulfilled' ? closeRes.value : {});
      setTaxWorkflows(taxRes.status === 'fulfilled' ? taxRes.value : {});
      setPortfolioMetrics(metRes.status === 'fulfilled' ? metRes.value : {});

      // Sync inline drafts from loaded engagements
      const nextDrafts: Record<string, { preparerName: string; reviewerName: string }> = {};
      for (const cid of clientIds) {
        const e = loadedEng[cid] || defaultEngagementForClient(cid);
        nextDrafts[cid] = {
          preparerName: e.preparerName || '',
          reviewerName: e.reviewerName || '',
        };
      }
      setInlineDrafts(nextDrafts);
    } catch {
      toast.error('Could not refresh staff workload metrics');
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientIdsSig, periodYm]);

  useEffect(() => {
    if (viewMode === 'workload') {
      void loadWorkloadHub();
    }
  }, [loadWorkloadHub, viewMode]);

  // Merge live subusers list with AuthContext teamMembers if listMySubusers was empty while offline
  const activeTeamAccounts = useMemo<TeamMember[]>(() => {
    const source = subusers.length > 0 ? subusers : authTeamMembers || [];
    return source.filter((m) => m.status !== 'disabled');
  }, [subusers, authTeamMembers]);

  const getEngagement = useCallback(
    (clientId: string): FirmClientEngagement => engagements[clientId] || defaultEngagementForClient(clientId),
    [engagements]
  );

  const getCloseStatus = useCallback(
    (clientId: string): CloseStatus => periodCloses[clientId]?.status || 'open',
    [periodCloses]
  );

  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const periodMonthNum = useMemo(() => Number(periodYm.split('-')[1]) || 1, [periodYm]);

  // Per-client filing rollup combining FirmTaxWorkflows + CrossClientPortfolioMetrics
  const clientFilingsById = useMemo<Record<string, ClientFilingRollup>>(() => {
    const out: Record<string, ClientFilingRollup> = {};
    for (const client of externalClients) {
      const applicable = FIRM_TAX_MATRIX_FORMS.filter((f) =>
        isFormApplicableToClient(client, f.code, periodMonthNum)
      );
      let filedCount = 0;
      let pendingCount = 0;
      let workflowOverdue = 0;

      for (const form of applicable) {
        const wf = taxWorkflows[makeTaxWorkflowKey(client.id, periodYm, form.code)];
        const stage = wf?.workflowStatus || 'not_started';
        const dueDate = wf?.dueDate || computeFormDueDate(periodYm, form.dueDay);
        if (stage === 'filed') {
          filedCount += 1;
        } else {
          pendingCount += 1;
          if (dueDate < todayIso) workflowOverdue += 1;
        }
      }

      const metricOverdue = portfolioMetrics[client.id]?.overdueFilingsCount || 0;
      out[client.id] = {
        applicableCount: applicable.length,
        filedCount,
        pendingCount,
        overdueCount: Math.max(workflowOverdue, metricOverdue),
      };
    }
    return out;
  }, [externalClients, periodMonthNum, periodYm, taxWorkflows, todayIso, portfolioMetrics]);

  // Build unified Staff Utilization & Capacity roster (merging listMySubusers + named preparers/reviewers)
  const { staffRows, clientStaffKeys } = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        displayName: string;
        email: string;
        roleLabel: string;
        accountKind: 'active_login' | 'invited' | 'named_only';
        preparerSet: Set<string>;
        reviewerSet: Set<string>;
      }
    >();
    const aliasToKey = new Map<string, string>();

    const registerAliases = (key: string, name?: string | null, email?: string | null) => {
      const n = String(name || '').trim().toLowerCase();
      const e = String(email || '').trim().toLowerCase();
      if (n) aliasToKey.set(`name:${n}`, key);
      if (e) {
        aliasToKey.set(`email:${e}`, key);
        aliasToKey.set(`name:${e}`, key);
      }
    };

    for (const m of activeTeamAccounts) {
      const key = `acct:${m.id || m.userId || m.email.toLowerCase()}`;
      const name = (m.displayName || '').trim() || m.email.trim();
      map.set(key, {
        key,
        displayName: name,
        email: m.email.trim(),
        roleLabel: roleDisplayLabel(m.memberRole),
        accountKind: m.status === 'invited' ? 'invited' : 'active_login',
        preparerSet: new Set(),
        reviewerSet: new Set(),
      });
      registerAliases(key, m.displayName, m.email);
    }

    const resolveOrAddPerson = (
      rawName?: string,
      rawEmail?: string,
      fallbackRole = 'Practice Staff'
    ): string | null => {
      const name = String(rawName || '').trim();
      const email = String(rawEmail || '').trim();
      if (!name && !email) return null;

      const byEmail = email ? aliasToKey.get(`email:${email.toLowerCase()}`) : undefined;
      if (byEmail && map.has(byEmail)) return byEmail;

      const byName = name ? aliasToKey.get(`name:${name.toLowerCase()}`) : undefined;
      if (byName && map.has(byName)) return byName;

      const syntheticKey = `named:${(email || name).toLowerCase()}`;
      if (!map.has(syntheticKey)) {
        map.set(syntheticKey, {
          key: syntheticKey,
          displayName: name || email,
          email,
          roleLabel: fallbackRole,
          accountKind: 'named_only',
          preparerSet: new Set(),
          reviewerSet: new Set(),
        });
      }
      registerAliases(syntheticKey, name, email);
      return syntheticKey;
    };

    const perClientKeys: Record<string, { preparerKey: string | null; reviewerKey: string | null }> = {};

    for (const client of externalClients) {
      const eng = getEngagement(client.id);
      const pKey = resolveOrAddPerson(eng.preparerName, eng.preparerEmail, 'Lead Preparer');
      const rKey = resolveOrAddPerson(eng.reviewerName, eng.reviewerEmail, 'Senior / Reviewer');
      if (pKey) map.get(pKey)?.preparerSet.add(client.id);
      if (rKey) map.get(rKey)?.reviewerSet.add(client.id);
      perClientKeys[client.id] = { preparerKey: pKey, reviewerKey: rKey };
    }

    const rows: StaffUtilizationRow[] = Array.from(map.values()).map((entry) => {
      const preparerClientIds = Array.from(entry.preparerSet);
      const reviewerClientIds = Array.from(entry.reviewerSet);
      const uniqueSet = new Set<string>([...preparerClientIds, ...reviewerClientIds]);
      const uniqueClientIds = Array.from(uniqueSet);

      const preparerRetainerTotal = preparerClientIds.reduce(
        (sum, cid) => sum + Number(getEngagement(cid).retainerFee || 0),
        0
      );
      const supervisedRetainerTotal = uniqueClientIds.reduce(
        (sum, cid) => sum + Number(getEngagement(cid).retainerFee || 0),
        0
      );

      let closesCompleted = 0;
      let closesOpen = 0;
      let pendingFilings = 0;
      let overdueFilings = 0;

      for (const cid of uniqueClientIds) {
        const cs = getCloseStatus(cid);
        if (cs === 'closed') closesCompleted += 1;
        else closesOpen += 1;

        const fl = clientFilingsById[cid];
        if (fl) {
          pendingFilings += fl.pendingCount;
          overdueFilings += fl.overdueCount;
        }
      }

      return {
        key: entry.key,
        displayName: entry.displayName,
        email: entry.email,
        roleLabel: entry.roleLabel,
        accountKind: entry.accountKind,
        preparerClientIds,
        reviewerClientIds,
        uniqueClientIds,
        preparerRetainerTotal,
        supervisedRetainerTotal,
        closesCompleted,
        closesOpen,
        pendingFilings,
        overdueFilings,
        capacity: capacityForStaff(uniqueClientIds.length, overdueFilings),
      };
    });

    rows.sort((a, b) => {
      if (b.uniqueClientIds.length !== a.uniqueClientIds.length) {
        return b.uniqueClientIds.length - a.uniqueClientIds.length;
      }
      return a.displayName.localeCompare(b.displayName);
    });

    return { staffRows: rows, clientStaffKeys: perClientKeys };
  }, [activeTeamAccounts, externalClients, getEngagement, getCloseStatus, clientFilingsById]);

  // Datalist suggestions from team members + existing named preparers/reviewers
  const staffSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ value: string; email: string; role: string }> = [];
    for (const m of activeTeamAccounts) {
      const label = (m.displayName || '').trim() || m.email.trim();
      if (!label) continue;
      const lower = label.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      list.push({ value: label, email: m.email.trim(), role: roleDisplayLabel(m.memberRole) });
    }
    for (const s of staffRows) {
      const lower = s.displayName.trim().toLowerCase();
      if (!lower || seen.has(lower)) continue;
      seen.add(lower);
      list.push({ value: s.displayName.trim(), email: s.email, role: s.roleLabel });
    }
    return list;
  }, [activeTeamAccounts, staffRows]);

  // 4 KPI Summary Metrics
  const kpis = useMemo(() => {
    const activeLogins = activeTeamAccounts.filter((m) => m.status === 'active').length;
    const distinctPreparers = staffRows.filter((s) => s.preparerClientIds.length > 0).length;
    const distinctReviewers = staffRows.filter((s) => s.reviewerClientIds.length > 0).length;

    let fullyAssigned = 0;
    let withPreparer = 0;
    let unassigned = 0;

    let openCloses = 0;
    let inProgressCloses = 0;
    let forReviewCloses = 0;
    let closedCloses = 0;

    let assignedPendingFilings = 0;
    let assignedOverdueFilings = 0;
    let totalPendingFilings = 0;
    let totalOverdueFilings = 0;

    for (const client of externalClients) {
      const eng = getEngagement(client.id);
      const hasPrep = Boolean((eng.preparerName || eng.preparerEmail || '').trim());
      const hasRev = Boolean((eng.reviewerName || eng.reviewerEmail || '').trim());
      if (hasPrep) withPreparer += 1;
      if (hasPrep && hasRev) fullyAssigned += 1;
      if (!hasPrep && !hasRev) unassigned += 1;

      const cs = getCloseStatus(client.id);
      if (cs === 'closed') {
        closedCloses += 1;
      } else {
        openCloses += 1;
        if (cs === 'in_progress') inProgressCloses += 1;
        else if (cs === 'for_review') forReviewCloses += 1;
      }

      const fl = clientFilingsById[client.id] || {
        applicableCount: 0,
        filedCount: 0,
        pendingCount: 0,
        overdueCount: 0,
      };
      totalPendingFilings += fl.pendingCount;
      totalOverdueFilings += fl.overdueCount;
      if (hasPrep || hasRev) {
        assignedPendingFilings += fl.pendingCount;
        assignedOverdueFilings += fl.overdueCount;
      }
    }

    return {
      totalStaffPool: staffRows.length,
      activeLogins,
      distinctPreparers,
      distinctReviewers,
      totalClients: externalClients.length,
      fullyAssigned,
      withPreparer,
      unassigned,
      openCloses,
      inProgressCloses,
      forReviewCloses,
      closedCloses,
      assignedPendingFilings,
      assignedOverdueFilings,
      totalPendingFilings,
      totalOverdueFilings,
    };
  }, [activeTeamAccounts, staffRows, externalClients, getEngagement, getCloseStatus, clientFilingsById]);

  // Match typed staff name against activeTeamAccounts to auto-fill email cleanly
  const resolveMatchedEmail = useCallback(
    (typedName: string, previousEmail?: string): string => {
      const trimmed = typedName.trim();
      if (!trimmed) return '';
      const lower = trimmed.toLowerCase();
      const matched = activeTeamAccounts.find(
        (m) =>
          (m.displayName || '').trim().toLowerCase() === lower ||
          m.email.trim().toLowerCase() === lower
      );
      if (matched && matched.email.includes('@')) return matched.email.trim();
      if (trimmed.includes('@')) return trimmed;
      return previousEmail || '';
    },
    [activeTeamAccounts]
  );

  const commitInlineAssignment = useCallback(
    async (
      client: Client,
      patch: Partial<Pick<FirmClientEngagement, 'preparerName' | 'reviewerName' | 'engagementStatus'>>
    ) => {
      const current = getEngagement(client.id);
      const nextPreparer =
        patch.preparerName !== undefined ? patch.preparerName.trim() : (current.preparerName || '').trim();
      const nextReviewer =
        patch.reviewerName !== undefined ? patch.reviewerName.trim() : (current.reviewerName || '').trim();
      const nextStatus = patch.engagementStatus ?? current.engagementStatus;

      const unchanged =
        nextPreparer === (current.preparerName || '').trim() &&
        nextReviewer === (current.reviewerName || '').trim() &&
        nextStatus === current.engagementStatus;
      if (unchanged) return;

      const updated: FirmClientEngagement = {
        ...current,
        clientId: client.id,
        engagementStatus: nextStatus,
        preparerName: nextPreparer,
        preparerEmail:
          patch.preparerName !== undefined
            ? resolveMatchedEmail(nextPreparer, current.preparerEmail)
            : current.preparerEmail,
        reviewerName: nextReviewer,
        reviewerEmail:
          patch.reviewerName !== undefined
            ? resolveMatchedEmail(nextReviewer, current.reviewerEmail)
            : current.reviewerEmail,
      };

      setSavingClientId(client.id);
      setEngagements((prev) => ({ ...prev, [client.id]: updated }));
      try {
        await saveFirmEngagement(updated);
        toast.success(`Saved assignment for ${getClientLegalDisplayName(client) || client.name}`);
      } catch {
        toast.error('Could not save client assignment');
      } finally {
        setSavingClientId((cur) => (cur === client.id ? null : cur));
      }
    },
    [getEngagement, resolveMatchedEmail]
  );

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return externalClients.filter((client) => {
      const eng = getEngagement(client.id);
      const cs = getCloseStatus(client.id);
      const fl = clientFilingsById[client.id];
      const keys = clientStaffKeys[client.id];

      if (selectedStaffKey) {
        if (keys?.preparerKey !== selectedStaffKey && keys?.reviewerKey !== selectedStaffKey) {
          return false;
        }
      }

      const hasPrep = Boolean((eng.preparerName || eng.preparerEmail || '').trim());
      const hasRev = Boolean((eng.reviewerName || eng.reviewerEmail || '').trim());

      if (matrixFilter === 'unassigned' && (hasPrep || hasRev)) return false;
      if (matrixFilter === 'missing_reviewer' && hasRev) return false;
      if (matrixFilter === 'open_close' && cs === 'closed') return false;
      if (matrixFilter === 'overdue' && !(fl && fl.overdueCount > 0)) return false;

      if (!q) return true;
      const hay = [
        getClientLegalDisplayName(client),
        client.name,
        client.tin,
        client.rdoCode,
        eng.preparerName,
        eng.preparerEmail,
        eng.reviewerName,
        eng.reviewerEmail,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [
    externalClients,
    search,
    matrixFilter,
    selectedStaffKey,
    getEngagement,
    getCloseStatus,
    clientFilingsById,
    clientStaffKeys,
  ]);

  const handleOpenClose = (clientId: string) => {
    setCurrentClientId(clientId);
    navigateToPage('books');
  };

  const handleExportWorkloadCsv = () => {
    const header = [
      'Staff Member',
      'Email / Handle',
      'Role',
      'Account Type',
      'Preparer Clients',
      'Reviewer Clients',
      'Total Unique Clients',
      'Preparer Monthly Retainer (PHP)',
      'Supervised Retainer Portfolio (PHP)',
      `Closes Completed (${periodYm})`,
      `Closes Open (${periodYm})`,
      `Pending Filings (${periodYm})`,
      'Overdue Filings',
      'Capacity Status',
    ];
    const rows = staffRows.map((s) => [
      s.displayName,
      s.email,
      s.roleLabel,
      s.accountKind,
      s.preparerClientIds.length,
      s.reviewerClientIds.length,
      s.uniqueClientIds.length,
      s.preparerRetainerTotal.toFixed(2),
      s.supervisedRetainerTotal.toFixed(2),
      s.closesCompleted,
      s.closesOpen,
      s.pendingFilings,
      s.overdueFilings,
      s.capacity,
    ]);
    if (!canExportWorkload) { toast.error('You do not have permission to export staff workload reports.'); return; }
    if (!assertPaidExportAllowed('Staff Workload CSV exports')) return;
    generateCSV(`firm-staff-workload-${periodYm}.csv`, [header, ...rows]);
    toast.success(`Exported ${staffRows.length} staff workload row${staffRows.length === 1 ? '' : 's'}`);
  };

  const modeSwitcher = (
    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-900">
      {(
        [
          ['workload', 'Staff Workload & Client Assignments'],
          ['accounts', 'Team Accounts, Invites & Permissions'],
        ] as const
      ).map(([m, label]) => (
        <button
          key={m}
          type="button"
          onClick={() => setViewMode(m)}
          className={cn(
            'px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap',
            viewMode === m
              ? 'bg-white dark:bg-slate-800 text-cyan-700 dark:text-cyan-300 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const pageHeader = (
    <PageHeader
      title="Firm Staff & Portfolio Workload"
      icon={<Users className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />}
      badge={
        <Badge variant="info" size="sm">
          CPA Practice
        </Badge>
      }
      actions={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {modeSwitcher}
          {viewMode === 'workload' && (
            <Button
              size="sm"
              leftIcon={<UserPlus className="w-4 h-4" />}
              onClick={() => setViewMode('accounts')}
            >
              + Add / Manage Staff Accounts
            </Button>
          )}
        </div>
      }
    />
  );

  if (viewMode === 'accounts') {
    return (
      <div className="min-h-full bg-slate-50/50 dark:bg-slate-950/30">
        {pageHeader}
        <div className="p-4 sm:p-6">
          {Universal ? (
            <Universal />
          ) : null}
        </div>
      </div>
    );
  }

  const selectedStaffObj = selectedStaffKey
    ? staffRows.find((s) => s.key === selectedStaffKey) || null
    : null;

  return (
    <div className="min-h-full bg-slate-50/50 dark:bg-slate-950/30">
      {pageHeader}

      <datalist id="firm-staff-suggestions">
        {staffSuggestions.map((item) => (
          <option
            key={item.value}
            value={item.value}
            label={item.email && item.email !== item.value ? `${item.role} · ${item.email}` : item.role}
          />
        ))}
      </datalist>

      <div className="p-4 sm:p-6 space-y-6">
        {/* Toolbar: Close / Filing Period Selector & Quick Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Practice Close &amp; Filing Period
            </span>
            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setPeriodYm((p) => shiftPeriodYm(p, -1))}
                aria-label="Previous month"
                className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                type="month"
                value={periodYm}
                onChange={(e) => {
                  if (e.target.value) setPeriodYm(e.target.value);
                }}
                aria-label="Selected close period"
                className="px-2.5 py-1 bg-transparent text-xs font-bold font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPeriodYm((p) => shiftPeriodYm(p, 1))}
                aria-label="Next month"
                className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Showing close progress &amp; BIR obligations for{' '}
              <strong className="text-slate-700 dark:text-slate-200">{formatPeriodLabel(periodYm)}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className={cn('w-3.5 h-3.5', isLoading && 'animate-spin')} />}
              onClick={() => {
                void loadWorkloadHub();
              }}
            >
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Download className="w-3.5 h-3.5" />}
              onClick={handleExportWorkloadCsv}
              disabled={staffRows.length === 0}
            >
              Export Capacity CSV
            </Button>
          </div>
        </div>

        {/* 4 KPI Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* KPI 1 */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Active Practice Staff &amp; Reviewers
                </p>
                <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  {fmtInt(kpis.totalStaffPool)}
                </p>
              </div>
              <span className="flex items-center justify-center w-10 h-10 rounded-xl bg-cyan-50 text-cyan-600 dark:bg-cyan-900/30 dark:text-cyan-400 shrink-0">
                <Users className="w-5 h-5" />
              </span>
            </div>
            <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {fmtInt(kpis.activeLogins)} logins · {fmtInt(kpis.distinctPreparers)} preparers ·{' '}
              {fmtInt(kpis.distinctReviewers)} reviewers
            </p>
          </div>

          {/* KPI 2 */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Client Assignment Coverage
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {fmtInt(kpis.fullyAssigned)} / {fmtInt(kpis.totalClients)}
                  </span>
                  <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    Preparer + Reviewer
                  </span>
                </div>
              </div>
              <span className="flex items-center justify-center w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400 shrink-0">
                <UserCheck className="w-5 h-5" />
              </span>
            </div>
            <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {fmtInt(kpis.withPreparer)} w/ Lead Preparer ·{' '}
              <span
                className={cn(
                  kpis.unassigned > 0
                    ? 'font-semibold text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                )}
              >
                {fmtInt(kpis.unassigned)} unassigned
              </span>
            </p>
          </div>

          {/* KPI 3 */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Open Month-End Closes ({formatPeriodLabel(periodYm)})
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {fmtInt(kpis.openCloses)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    of {fmtInt(kpis.totalClients)} open
                  </span>
                </div>
              </div>
              <span className="flex items-center justify-center w-10 h-10 rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400 shrink-0">
                <ClipboardCheck className="w-5 h-5" />
              </span>
            </div>
            <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {fmtInt(kpis.inProgressCloses)} in progress · {fmtInt(kpis.forReviewCloses)} for review ·{' '}
              <span className="text-emerald-600 dark:text-emerald-400">{fmtInt(kpis.closedCloses)} closed</span>
            </p>
          </div>

          {/* KPI 4 */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Pending / Overdue BIR Filings
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {fmtInt(kpis.assignedPendingFilings)}
                  </span>
                  <span
                    className={cn(
                      'text-xs font-semibold font-mono tabular-nums',
                      kpis.assignedOverdueFilings > 0
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    )}
                  >
                    ({fmtInt(kpis.assignedOverdueFilings)} overdue)
                  </span>
                </div>
              </div>
              <span
                className={cn(
                  'flex items-center justify-center w-10 h-10 rounded-xl shrink-0',
                  kpis.assignedOverdueFilings > 0
                    ? 'bg-amber-50 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400'
                    : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400'
                )}
              >
                <AlertTriangle className="w-5 h-5" />
              </span>
            </div>
            <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Across assigned portfolios ({fmtInt(kpis.totalPendingFilings)} total firm pending)
            </p>
          </div>
        </div>

        {/* Section 1: Staff Utilization & Capacity Table */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                Staff Utilization &amp; Capacity Roster
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Click any staff member row to filter client assignments below. High Load triggers above 10 clients or when overdue filings exist.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <Badge variant="info" size="sm" dot>
                Available (0–3)
              </Badge>
              <Badge variant="success" size="sm" dot>
                Optimal (4–10)
              </Badge>
              <Badge variant="warning" size="sm" dot>
                High Load (&gt;10 or Overdue)
              </Badge>
            </div>
          </div>

          {staffRows.length === 0 ? (
            <div className="p-8 text-center">
              <Users className="w-9 h-9 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                No staff accounts or assigned preparers yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
                Add staff logins or type Lead Preparer &amp; Reviewer names directly in the Client Assignment Matrix below.
              </p>
              <Button
                size="sm"
                leftIcon={<UserPlus className="w-4 h-4" />}
                onClick={() => setViewMode('accounts')}
              >
                + Add / Manage Staff Accounts
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/50 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-4">Staff / Reviewer</th>
                    <th className="py-3 px-3">Role</th>
                    <th className="py-3 px-3 text-right">As Preparer</th>
                    <th className="py-3 px-3 text-right">As Reviewer</th>
                    <th className="py-3 px-4 text-right">Monthly Retainer Portfolio</th>
                    <th className="py-3 px-4">Closes (Done vs Open)</th>
                    <th className="py-3 px-3 text-right">Overdue Filings</th>
                    <th className="py-3 px-4 text-right">Capacity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60 text-sm">
                  {staffRows.map((staff) => {
                    const isSelected = selectedStaffKey === staff.key;
                    const totalCloses = staff.closesCompleted + staff.closesOpen;
                    const pctDone = totalCloses > 0 ? Math.round((staff.closesCompleted / totalCloses) * 100) : 0;

                    return (
                      <tr
                        key={staff.key}
                        onClick={() =>
                          setSelectedStaffKey((prev) => (prev === staff.key ? null : staff.key))
                        }
                        className={cn(
                          'cursor-pointer transition-colors',
                          isSelected
                            ? 'bg-cyan-50/80 dark:bg-cyan-900/20'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-700/40'
                        )}
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="flex items-center justify-center w-8 h-8 rounded-full bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300 text-xs font-bold shrink-0">
                              {staffInitials(staff.displayName, staff.email)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {staff.displayName}
                                </span>
                                {staff.accountKind === 'active_login' && (
                                  <ShieldCheck
                                    className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                                    title="Active Team Account"
                                  />
                                )}
                                {staff.accountKind === 'invited' && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                                    Invite Pending
                                  </span>
                                )}
                              </div>
                              {staff.email && staff.email !== staff.displayName && (
                                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                                  {staff.email}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-slate-100 text-slate-700 dark:bg-slate-700/70 dark:text-slate-200">
                            {staff.roleLabel}
                          </span>
                        </td>

                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-100">
                          {fmtInt(staff.preparerClientIds.length)}
                        </td>

                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-100">
                          {fmtInt(staff.reviewerClientIds.length)}
                        </td>

                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {fmtPeso(
                              staff.preparerClientIds.length > 0
                                ? staff.preparerRetainerTotal
                                : staff.supervisedRetainerTotal
                            )}
                          </div>
                          {staff.reviewerClientIds.length > 0 && staff.preparerClientIds.length > 0 && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {fmtPeso(staff.supervisedRetainerTotal)} total supervised
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-4">
                          {totalCloses === 0 ? (
                            <span className="text-xs text-slate-400 dark:text-slate-500">No assigned clients</span>
                          ) : (
                            <div className="space-y-1 min-w-[130px]">
                              <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                  {fmtInt(staff.closesCompleted)} done
                                </span>
                                <span className="text-slate-500 dark:text-slate-400">
                                  {fmtInt(staff.closesOpen)} open
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-emerald-500 transition-all"
                                  style={{ width: `${pctDone}%` }}
                                />
                              </div>
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {staff.overdueFilings > 0 ? (
                            <Badge variant="danger" size="sm">
                              {fmtInt(staff.overdueFilings)} overdue
                            </Badge>
                          ) : (
                            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">0</span>
                          )}
                        </td>

                        <td className="py-3 px-4 text-right">
                          <Badge variant={capacityBadgeVariant(staff.capacity)} size="sm" dot>
                            {staff.capacity}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Section 2: Quick Client-to-Staff Assignment Matrix */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-700 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                  Quick Client-to-Staff Assignment Matrix
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Assign Lead Preparers, Senior Reviewers, and engagement statuses inline — changes save immediately to the practice store.
                </p>
              </div>

              {selectedStaffObj && (
                <button
                  type="button"
                  onClick={() => setSelectedStaffKey(null)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-cyan-50 text-cyan-700 border border-cyan-200 dark:bg-cyan-900/30 dark:text-cyan-300 dark:border-cyan-800"
                >
                  Filtered by: {selectedStaffObj.displayName}
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search client name, TIN, RDO, preparer or reviewer…"
                  className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', `All (${externalClients.length})`],
                    ['unassigned', `Unassigned (${kpis.unassigned})`],
                    ['missing_reviewer', 'Missing Reviewer'],
                    ['open_close', `Open Close (${kpis.openCloses})`],
                    ['overdue', 'Overdue Filings'],
                  ] as const
                ).map(([fKey, label]) => (
                  <button
                    key={fKey}
                    type="button"
                    onClick={() => setMatrixFilter(fKey)}
                    className={cn(
                      'px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors',
                      matrixFilter === fKey
                        ? 'border-cyan-500 bg-cyan-50 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300 dark:border-cyan-700'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {externalClients.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No client profiles found yet. Onboard external clients in the Clients menu to assign preparers and reviewers.
            </div>
          ) : filteredClients.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No clients match the current filter criteria.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/50 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-4">Client &amp; TIN</th>
                    <th className="py-3 px-3">Engagement Status</th>
                    <th className="py-3 px-3">Lead Preparer</th>
                    <th className="py-3 px-3">Senior / Reviewer</th>
                    <th className="py-3 px-3 text-right">Monthly Retainer</th>
                    <th className="py-3 px-3">Close &amp; BIR ({formatPeriodLabel(periodYm)})</th>
                    <th className="py-3 px-4 text-right">Workspace</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60 text-sm">
                  {filteredClients.map((client) => {
                    const eng = getEngagement(client.id);
                    const draft = inlineDrafts[client.id] ?? {
                      preparerName: eng.preparerName || '',
                      reviewerName: eng.reviewerName || '',
                    };
                    const closeStatus = getCloseStatus(client.id);
                    const closeMeta = CLOSE_STATUS_META[closeStatus];
                    const filings = clientFilingsById[client.id] || {
                      applicableCount: 0,
                      filedCount: 0,
                      pendingCount: 0,
                      overdueCount: 0,
                    };
                    const isRowSaving = savingClientId === client.id;

                    return (
                      <tr
                        key={client.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-700/30 transition-colors"
                      >
                        {/* Client & TIN */}
                        <td className="py-3 px-4 min-w-[210px]">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {getClientLegalDisplayName(client) || client.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {formatTin(client.tin)}
                            </span>
                            {client.rdoCode && (
                              <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500">
                                · RDO {client.rdoCode}
                              </span>
                            )}
                            <span
                              className={cn(
                                'px-1.5 py-0.2 rounded text-[10px] font-bold uppercase',
                                isVatClient(client)
                                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                              )}
                            >
                              {isVatClient(client) ? 'VAT' : 'Non-VAT'}
                            </span>
                          </div>
                        </td>

                        {/* Engagement Status */}
                        <td className="py-3 px-3 min-w-[145px]">
                          <select
                            aria-label={`Engagement status for ${client.name}`}
                            value={eng.engagementStatus}
                            onChange={(e) => {
                              void commitInlineAssignment(client, {
                                engagementStatus: e.target.value as EngagementStatus,
                              });
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                          >
                            {ENGAGEMENT_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </td>

                        {/* Lead Preparer */}
                        <td className="py-3 px-3 min-w-[185px]">
                          <input
                            type="text"
                            list="firm-staff-suggestions"
                            aria-label={`Lead Preparer for ${client.name}`}
                            placeholder="Assign preparer…"
                            value={draft.preparerName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setInlineDrafts((prev) => ({
                                ...prev,
                                [client.id]: { ...draft, preparerName: val },
                              }));
                              // If user picked an exact suggestion from <datalist>, save immediately
                              if (
                                staffSuggestions.some(
                                  (s) => s.value.toLowerCase() === val.trim().toLowerCase()
                                )
                              ) {
                                void commitInlineAssignment(client, { preparerName: val });
                              }
                            }}
                            onBlur={(e) => {
                              void commitInlineAssignment(client, { preparerName: e.target.value });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.currentTarget.blur();
                              }
                            }}
                            className={cn(
                              'w-full px-2.5 py-1.5 rounded-lg border text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500 bg-white dark:bg-slate-900',
                              draft.preparerName.trim()
                                ? 'border-slate-200 dark:border-slate-700 font-medium'
                                : 'border-dashed border-amber-300 dark:border-amber-700/70'
                            )}
                          />
                        </td>

                        {/* Senior / Reviewer */}
                        <td className="py-3 px-3 min-w-[185px]">
                          <input
                            type="text"
                            list="firm-staff-suggestions"
                            aria-label={`Reviewer for ${client.name}`}
                            placeholder="Assign reviewer…"
                            value={draft.reviewerName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setInlineDrafts((prev) => ({
                                ...prev,
                                [client.id]: { ...draft, reviewerName: val },
                              }));
                              if (
                                staffSuggestions.some(
                                  (s) => s.value.toLowerCase() === val.trim().toLowerCase()
                                )
                              ) {
                                void commitInlineAssignment(client, { reviewerName: val });
                              }
                            }}
                            onBlur={(e) => {
                              void commitInlineAssignment(client, { reviewerName: e.target.value });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.currentTarget.blur();
                              }
                            }}
                            className={cn(
                              'w-full px-2.5 py-1.5 rounded-lg border text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500 bg-white dark:bg-slate-900',
                              draft.reviewerName.trim()
                                ? 'border-slate-200 dark:border-slate-700 font-medium'
                                : 'border-dashed border-slate-300 dark:border-slate-700'
                            )}
                          />
                        </td>

                        {/* Monthly Retainer */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {fmtPeso(eng.retainerFee)}
                        </td>

                        {/* Close & BIR Status */}
                        <td className="py-3 px-3 min-w-[175px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border',
                                closeMeta.cls
                              )}
                            >
                              {closeMeta.label}
                            </span>
                            {filings.overdueCount > 0 ? (
                              <Badge variant="danger" size="sm">
                                {fmtInt(filings.overdueCount)} overdue
                              </Badge>
                            ) : filings.pendingCount > 0 ? (
                              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {fmtInt(filings.pendingCount)} pending
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="w-3 h-3" /> Filed
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 1-Click Open Close */}
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {isRowSaving && (
                              <RefreshCw
                                className="w-3.5 h-3.5 animate-spin text-cyan-600 dark:text-cyan-400"
                                aria-label="Saving"
                              />
                            )}
                            <Button
                              variant="secondary"
                              size="sm"
                              leftIcon={<FolderOpen className="w-3.5 h-3.5" />}
                              onClick={() => handleOpenClose(client.id)}
                            >
                              Open Close
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
