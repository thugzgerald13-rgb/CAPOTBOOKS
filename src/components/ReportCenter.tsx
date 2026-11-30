import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  SlidersHorizontal,
  Search,
  Star,
  Play,
  Copy,
  Trash2,
  Plus,
  FileDown,
  Printer,
  ArrowLeft,
  ArrowUpDown,
  Filter,
  Save,
  Sparkles,
  Layers,
  X,
  Check,
  Database,
  Table2,
  GitCompare,
  Target,
  Shield,
  TrendingUp,
  TrendingDown,
  FolderKanban,
  CalendarClock,
  FileSpreadsheet,
} from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  getAccountBalances,
  getClientLegalDisplayName,
  getProfitAndLossTotals,
} from '../lib/accountingBalances';
import { exportAfBundle, toComparativeRows, type AfsSheetRow } from '../lib/afsExport';
import { cn, generateCSV } from '../lib/utils';
import { printReportPage } from '../lib/reportPrint';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';
import {
  REPORT_SOURCES,
  REPORT_SOURCE_LIST,
  computeBudgetVsActual,
  executeReport,
  extractSourceRows,
  formatReportCell,
  type ChartDatum,
  type DatePreset,
  type FilterOperator,
  type ReportCategory,
  type ReportDefinition,
  type ReportFilter,
  type ReportSourceId,
  type ReportViewMode,
} from '../lib/reportEngine';
import { BUILT_IN_REPORT_PRESETS, REPORT_CATEGORY_META } from '../lib/reportPresets';
import {
  EMPTY_DIMENSIONS,
  deleteDimensionCatalogCloud,
  loadDimensionsCloud,
  loadDimensionsLocal,
  loadSchedulesCloud,
  loadSchedulesLocal,
  saveDimensionsLocal,
  saveSchedulesLocal,
  txDimensionKey,
  upsertDimensionCatalogCloud,
  upsertTxDimensionCloud,
  type ClientDimensionsState,
  type DimensionTxType,
  type ScheduledReportPack,
  type TransactionDimensionTag,
} from '../lib/dimensions';
import { DimensionsAndJobCostingPanel, ScheduledPacksPanel } from './ReportPhase3Panels';
import { StatementWriterPanel } from './StatementWriterPanel';

type ActiveView = 'library' | 'viewer' | 'builder' | 'budget' | 'dimensions' | 'schedules' | 'statements';
type CategoryTab = 'all' | 'favorites' | 'recommended' | 'matrix' | 'comparative' | ReportCategory;

const DATE_PRESET_OPTIONS: Array<{ value: DatePreset; label: string }> = [
  { value: 'this_year', label: 'This Year' },
  { value: 'last_year', label: 'Last Year' },
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: 'this_quarter', label: 'This Quarter' },
  { value: 'last_quarter', label: 'Last Quarter' },
  { value: 'all_time', label: 'All Dates' },
  { value: 'custom', label: 'Custom Range' },
];

const FILTER_OPERATOR_OPTIONS: Array<{ value: FilterOperator; label: string }> = [
  { value: 'contains', label: 'contains' },
  { value: 'equals', label: 'equals' },
  { value: 'not_equals', label: 'does not equal' },
  { value: 'starts_with', label: 'starts with' },
  { value: 'gt', label: '>' },
  { value: 'gte', label: '>=' },
  { value: 'lt', label: '<' },
  { value: 'lte', label: '<=' },
  { value: 'is_not_empty', label: 'is not empty' },
  { value: 'is_empty', label: 'is empty' },
];

const INDUSTRY_LABELS: Record<string, string> = {
  retail: 'Retail / Trading',
  'general-services': 'General Services',
  manufacturing: 'Manufacturing',
  construction: 'Construction',
};

const customStorageKey = (clientId: string) => `capotbooks_custom_reports_${clientId}`;
const favStorageKey = (clientId: string) => `capotbooks_fav_reports_${clientId}`;
const budgetStorageKey = (clientId: string, year: number) => `capotbooks_budgets_${clientId}_${year}`;

const makeBlankCustomReport = (sourceId: ReportSourceId = 'sales'): ReportDefinition => {
  const src = REPORT_SOURCES[sourceId];
  return {
    id: `custom-${Date.now()}`,
    name: '',
    description: '',
    category: 'custom',
    industries: ['all'],
    sourceId,
    columns: [...src.defaultColumns],
    datePreset: src.dateField ? 'this_year' : 'all_time',
    filters: [],
    groupBy: '',
    viewMode: 'table',
    pivotMetric: src.defaultMetric,
    pivotYear: new Date().getFullYear(),
    comparePrior: false,
    sortBy: src.dateField || src.defaultColumns[0],
    sortDir: 'desc',
    isBuiltIn: false,
  };
};

function fmtPeso(n: number): string {
  const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
}

/** Lightweight zero-dependency visual chart for Matrix (12-Month Columns) & Grouped (Horizontal Bars). */
function ReportVisualChart({
  data,
  title,
  isMonthly,
  hasPrior,
}: {
  data: ChartDatum[];
  title: string;
  isMonthly: boolean;
  hasPrior: boolean;
}) {
  if (!data || data.length === 0) return null;
  const maxVal = Math.max(
    1,
    ...data.map(d => Math.max(Math.abs(d.value), Math.abs(d.priorValue ?? 0)))
  );

  if (isMonthly) {
    return (
      <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/30 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-bold text-slate-700 dark:text-slate-200">{title}</span>
          <span className="text-[11px] text-slate-400">Jan – Dec Totals</span>
        </div>
        <div className="grid grid-cols-12 gap-2 items-end h-36 pt-4">
          {data.map(d => {
            const pct = Math.max(2, Math.round((Math.abs(d.value) / maxVal) * 100));
            const isNeg = d.value < -0.004;
            return (
              <div key={d.label} className="flex flex-col items-center gap-1 h-full justify-end group">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity truncate max-w-full">
                  {Math.abs(d.value) >= 1000
                    ? `${(d.value / 1000).toFixed(1)}k`
                    : d.value.toFixed(0)}
                </span>
                <div className="w-full flex items-end justify-center h-24">
                  <div
                    title={`${d.label}: ${fmtPeso(d.value)}`}
                    style={{ height: `${d.value === 0 ? 3 : pct}%` }}
                    className={cn(
                      'w-full max-w-[28px] rounded-t-md transition-all',
                      d.value === 0
                        ? 'bg-slate-200 dark:bg-slate-700'
                        : isNeg
                        ? 'bg-rose-500/80 hover:bg-rose-600'
                        : 'bg-blue-600/85 hover:bg-blue-700'
                    )}
                  />
                </div>
                <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {d.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/30 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-slate-700 dark:text-slate-200">{title}</span>
        {hasPrior && (
          <div className="flex items-center gap-3 text-[10px] font-semibold text-slate-500">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-600 inline-block" /> Current
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-300 dark:bg-slate-600 inline-block" /> Prior
            </span>
          </div>
        )}
      </div>
      <div className="space-y-2">
        {data.map(d => {
          const curPct = Math.max(1, Math.round((Math.abs(d.value) / maxVal) * 100));
          const priorPct =
            d.priorValue !== undefined
              ? Math.max(1, Math.round((Math.abs(d.priorValue) / maxVal) * 100))
              : 0;
          return (
            <div key={d.label} className="grid grid-cols-12 items-center gap-2 text-xs">
              <div className="col-span-4 sm:col-span-3 truncate font-semibold text-slate-700 dark:text-slate-300" title={d.label}>
                {d.label}
              </div>
              <div className="col-span-5 sm:col-span-7 space-y-1">
                <div className="w-full h-3 rounded-full bg-slate-200/70 dark:bg-slate-800 overflow-hidden">
                  <div
                    style={{ width: `${d.value === 0 ? 0 : curPct}%` }}
                    className={cn(
                      'h-full rounded-full transition-all',
                      d.value < 0 ? 'bg-rose-500' : 'bg-blue-600'
                    )}
                  />
                </div>
                {hasPrior && d.priorValue !== undefined && (
                  <div className="w-full h-2 rounded-full bg-slate-200/50 dark:bg-slate-800/70 overflow-hidden">
                    <div
                      style={{ width: `${d.priorValue === 0 ? 0 : priorPct}%` }}
                      className="h-full rounded-full bg-slate-400 dark:bg-slate-500 transition-all"
                    />
                  </div>
                )}
              </div>
              <div className="col-span-3 sm:col-span-2 text-right font-mono tabular-nums text-[11px] font-bold text-slate-800 dark:text-slate-200">
                {fmtPeso(d.value)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ReportCenter() {
  const { currentClient } = useAccounting();
  const { user, isAdmin } = useAuth();
  const clientId = currentClient ? String(currentClient.id) : 'none';
  const clientIndustry = currentClient?.industry || 'retail';

  const [view, setView] = useState<ActiveView>('library');
  const [categoryTab, setCategoryTab] = useState<CategoryTab>('all');
  const [libraryQuery, setLibraryQuery] = useState('');

  const [customReports, setCustomReports] = useState<ReportDefinition[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [cloudSynced, setCloudSynced] = useState(false);

  // Active report being viewed
  const [activeReport, setActiveReport] = useState<ReportDefinition | null>(null);
  const [viewerSearch, setViewerSearch] = useState('');
  const [showChart, setShowChart] = useState(true);
  const [drilldownTarget, setDrilldownTarget] = useState<DrilldownTarget | null>(null);

  // Custom report builder draft
  const [draft, setDraft] = useState<ReportDefinition>(() => makeBlankCustomReport('sales'));
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Phase 2: Budget vs. Actual state
  const [budgetYear, setBudgetYear] = useState<number>(() => new Date().getFullYear());
  const [budgetsByAccount, setBudgetsByAccount] = useState<Record<string, number>>({});

  // Phase 3: Dimensions (Branch/Project) & Scheduled Report Packs
  const [dimensions, setDimensions] = useState<ClientDimensionsState>(EMPTY_DIMENSIONS);
  const [schedules, setSchedules] = useState<ScheduledReportPack[]>([]);

  // Load saved custom reports + favorites
  useEffect(() => {
    if (!currentClient || !isAdmin) return;
    let cancelled = false;

    try {
      const localRaw = localStorage.getItem(customStorageKey(clientId));
      if (localRaw) setCustomReports(JSON.parse(localRaw));
      else setCustomReports([]);

      const favRaw = localStorage.getItem(favStorageKey(clientId));
      if (favRaw) setFavoriteIds(JSON.parse(favRaw));
      else setFavoriteIds(['mat-sales-customer-12m', 'cmp-expenses-account-yoy', 'fin-gl-account-summary']);
    } catch {
      setCustomReports([]);
    }

    if (isSupabaseConfigured && user?.id) {
      supabase
        .from('saved_reports')
        .select('id, name, description, definition, updated_at')
        .eq('user_id', user.id)
        .eq('client_id', clientId)
        .order('updated_at', { ascending: false })
        .then(({ data, error }) => {
          if (cancelled || error || !data) return;
          setCloudSynced(true);
          const mapped: ReportDefinition[] = data.map((row: any) => ({
            ...(row.definition || {}),
            id: String(row.id),
            name: row.name,
            description: row.description || '',
            category: 'custom',
            isBuiltIn: false,
            updatedAt: row.updated_at,
          }));
          setCustomReports(mapped);
          try {
            localStorage.setItem(customStorageKey(clientId), JSON.stringify(mapped));
          } catch {
            // ignore
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [clientId, currentClient, isAdmin, user?.id]);

  // Phase 3: Load dimensions & scheduled packs (cloud + localStorage fallback)
  useEffect(() => {
    if (!currentClient || !isAdmin) return;
    let cancelled = false;
    setDimensions(loadDimensionsLocal(clientId));
    setSchedules(loadSchedulesLocal(clientId));

    if (isSupabaseConfigured && user?.id) {
      loadDimensionsCloud(user.id, clientId).then(cloudDim => {
        if (cancelled || !cloudDim) return;
        setDimensions(cloudDim);
        saveDimensionsLocal(clientId, cloudDim);
      });
      loadSchedulesCloud(user.id, clientId).then(cloudSched => {
        if (cancelled || !cloudSched) return;
        setSchedules(cloudSched);
        saveSchedulesLocal(clientId, cloudSched);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [clientId, currentClient, isAdmin, user?.id]);

  const handleAddDimension = (dimType: 'branch' | 'project', name: string) => {
    setDimensions(prev => {
      const listKey = dimType === 'branch' ? 'branches' : 'projects';
      if (prev[listKey].includes(name)) return prev;
      const next: ClientDimensionsState = {
        ...prev,
        [listKey]: [...prev[listKey], name].sort(),
      };
      saveDimensionsLocal(clientId, next);
      return next;
    });
    upsertDimensionCatalogCloud(user?.id, clientId, dimType, name);
  };

  const handleRemoveDimension = (dimType: 'branch' | 'project', name: string) => {
    setDimensions(prev => {
      const listKey = dimType === 'branch' ? 'branches' : 'projects';
      const next: ClientDimensionsState = {
        ...prev,
        [listKey]: prev[listKey].filter(x => x !== name),
      };
      saveDimensionsLocal(clientId, next);
      return next;
    });
    deleteDimensionCatalogCloud(user?.id, clientId, dimType, name);
  };

  const handleAssignTxDimension = (
    txType: DimensionTxType,
    txId: string | number,
    tag: TransactionDimensionTag
  ) => {
    const key = txDimensionKey(txType, txId);
    setDimensions(prev => {
      const next: ClientDimensionsState = {
        ...prev,
        assignments: { ...prev.assignments, [key]: tag },
      };
      saveDimensionsLocal(clientId, next);
      return next;
    });
    upsertTxDimensionCloud(user?.id, clientId, txType, txId, tag);
  };

  const handleBulkAssignDimensions = (
    items: Array<{ txType: DimensionTxType; txId: string | number }>,
    patch: Partial<TransactionDimensionTag>
  ) => {
    setDimensions(prev => {
      const nextAssignments = { ...prev.assignments };
      items.forEach(({ txType, txId }) => {
        const key = txDimensionKey(txType, txId);
        const cur = nextAssignments[key] || { branchTag: '', projectTag: '' };
        const updated: TransactionDimensionTag = {
          branchTag: 'branchTag' in patch ? patch.branchTag || '' : cur.branchTag,
          projectTag: 'projectTag' in patch ? patch.projectTag || '' : cur.projectTag,
        };
        nextAssignments[key] = updated;
        upsertTxDimensionCloud(user?.id, clientId, txType, txId, updated);
      });
      const next = { ...prev, assignments: nextAssignments };
      saveDimensionsLocal(clientId, next);
      return next;
    });
  };

  const handleSaveSchedule = async (pack: ScheduledReportPack) => {
    let finalPack = pack;
    if (isSupabaseConfigured && user?.id) {
      try {
        const { data, error } = await supabase
          .from('report_schedules')
          .insert({
            user_id: user.id,
            client_id: clientId,
            name: pack.name,
            frequency: pack.frequency,
            schedule_day: pack.scheduleDay,
            recipients: pack.recipients,
            report_ids: pack.reportIds,
            is_active: pack.isActive,
          })
          .select('id')
          .single();
        if (!error && data?.id) {
          finalPack = { ...pack, id: String(data.id) };
        }
      } catch {
        // Fallback to localStorage
      }
    }
    setSchedules(prev => {
      const next = [finalPack, ...prev];
      saveSchedulesLocal(clientId, next);
      return next;
    });
  };

  const handleDeleteSchedule = (id: string) => {
    setSchedules(prev => {
      const next = prev.filter(s => s.id !== id);
      saveSchedulesLocal(clientId, next);
      return next;
    });
    if (isSupabaseConfigured && user?.id && /^[0-9a-f-]{36}$/i.test(id)) {
      supabase.from('report_schedules').delete().eq('id', id).eq('user_id', user.id).then(() => {});
    }
  };

  const handleToggleSchedule = (id: string) => {
    setSchedules(prev => {
      const next = prev.map(s => (s.id === id ? { ...s, isActive: !s.isActive } : s));
      saveSchedulesLocal(clientId, next);
      const target = next.find(s => s.id === id);
      if (target && isSupabaseConfigured && user?.id && /^[0-9a-f-]{36}$/i.test(id)) {
        supabase
          .from('report_schedules')
          .update({ is_active: target.isActive, updated_at: new Date().toISOString() })
          .eq('id', id)
          .eq('user_id', user.id)
          .then(() => {});
      }
      return next;
    });
  };

  // Load budgets for active client & year
  useEffect(() => {
    if (!currentClient || !isAdmin) return;
    try {
      const raw = localStorage.getItem(budgetStorageKey(clientId, budgetYear));
      setBudgetsByAccount(raw ? JSON.parse(raw) : {});
    } catch {
      setBudgetsByAccount({});
    }
  }, [budgetYear, clientId, currentClient, isAdmin]);

  const updateAccountBudget = (accountId: string, rawVal: string) => {
    const cleaned = parseFloat(rawVal.replace(/,/g, ''));
    const num = Number.isFinite(cleaned) && cleaned >= 0 ? cleaned : 0;
    setBudgetsByAccount(prev => {
      const next = { ...prev, [accountId]: num };
      try {
        localStorage.setItem(budgetStorageKey(clientId, budgetYear), JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const persistCustomLocal = (list: ReportDefinition[]) => {
    setCustomReports(list);
    try {
      localStorage.setItem(customStorageKey(clientId), JSON.stringify(list));
    } catch {
      // ignore
    }
  };

  const toggleFavorite = (reportId: string) => {
    setFavoriteIds(prev => {
      const next = prev.includes(reportId)
        ? prev.filter(id => id !== reportId)
        : [...prev, reportId];
      try {
        localStorage.setItem(favStorageKey(clientId), JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const allReports = useMemo(
    () => [...customReports, ...BUILT_IN_REPORT_PRESETS],
    [customReports]
  );

  const matrixCount = useMemo(
    () => allReports.filter(r => r.viewMode === 'pivot_monthly').length,
    [allReports]
  );
  const comparativeCount = useMemo(
    () => allReports.filter(r => r.comparePrior).length,
    [allReports]
  );

  const filteredLibrary = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return allReports.filter(rep => {
      if (categoryTab === 'favorites' && !favoriteIds.includes(rep.id)) return false;
      if (categoryTab === 'matrix' && rep.viewMode !== 'pivot_monthly') return false;
      if (categoryTab === 'comparative' && !rep.comparePrior) return false;
      if (categoryTab === 'recommended') {
        if (!rep.industries.includes(clientIndustry as any) && !rep.industries.includes('all')) {
          return false;
        }
      } else if (
        categoryTab !== 'all' &&
        categoryTab !== 'favorites' &&
        categoryTab !== 'matrix' &&
        categoryTab !== 'comparative' &&
        rep.category !== categoryTab
      ) {
        return false;
      }

      if (!q) return true;
      const srcLabel = REPORT_SOURCES[rep.sourceId]?.label || '';
      const hay = `${rep.name} ${rep.description} ${srcLabel} ${rep.category}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allReports, categoryTab, clientIndustry, favoriteIds, libraryQuery]);

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (!currentClient) return counts;
    REPORT_SOURCE_LIST.forEach(src => {
      counts[src.id] = extractSourceRows(currentClient, src.id).length;
    });
    return counts;
  }, [currentClient]);

  const execution = useMemo(() => {
    if (!activeReport) return null;
    return executeReport(currentClient, activeReport, viewerSearch, dimensions);
  }, [activeReport, currentClient, viewerSearch, dimensions]);

  const builderPreview = useMemo(() => {
    if (view !== 'builder') return null;
    return executeReport(currentClient, draft, '', dimensions);
  }, [currentClient, draft, view, dimensions]);

  const budgetRows = useMemo(
    () => (view === 'budget' ? computeBudgetVsActual(currentClient, budgetYear, budgetsByAccount) : []),
    [budgetYear, budgetsByAccount, currentClient, view]
  );

  const handleOpenReport = (rep: ReportDefinition) => {
    setActiveReport({
      ...rep,
      pivotYear: rep.pivotYear || new Date().getFullYear(),
      filters: (rep.filters || []).map(f => ({ ...f })),
    });
    setViewerSearch('');
    setShowChart(true);
    setView('viewer');
  };

  const handleCustomizeReport = (rep: ReportDefinition) => {
    const cloned: ReportDefinition = {
      ...rep,
      id: rep.isBuiltIn ? `custom-${Date.now()}` : rep.id,
      name: rep.isBuiltIn ? `${rep.name} (Custom)` : rep.name,
      category: 'custom',
      isBuiltIn: false,
      pivotYear: rep.pivotYear || new Date().getFullYear(),
      filters: (rep.filters || []).map(f => ({ ...f })),
      columns: [...rep.columns],
    };
    setDraft(cloned);
    setSaveNotice(null);
    setView('builder');
  };

  const handleNewCustomReport = () => {
    setDraft(makeBlankCustomReport('sales'));
    setSaveNotice(null);
    setView('builder');
  };

  const handleSaveCustomReport = async (repToSave: ReportDefinition, openAfter = false) => {
    const cleanName = repToSave.name.trim() || `Custom ${REPORT_SOURCES[repToSave.sourceId].shortLabel} Report`;
    const nowIso = new Date().toISOString();
    const normalized: ReportDefinition = {
      ...repToSave,
      name: cleanName,
      category: 'custom',
      isBuiltIn: false,
      updatedAt: nowIso,
      createdAt: repToSave.createdAt || nowIso,
    };

    const existingIdx = customReports.findIndex(r => r.id === normalized.id);
    let savedId = normalized.id;

    if (isSupabaseConfigured && user?.id) {
      try {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized.id);
        if (isUuid && existingIdx >= 0) {
          const { error } = await supabase
            .from('saved_reports')
            .update({
              name: normalized.name,
              description: normalized.description,
              definition: normalized,
              updated_at: nowIso,
            })
            .eq('id', normalized.id)
            .eq('user_id', user.id);
          if (!error) setCloudSynced(true);
        } else {
          const { data, error } = await supabase
            .from('saved_reports')
            .insert({
              user_id: user.id,
              client_id: clientId,
              name: normalized.name,
              description: normalized.description,
              definition: normalized,
            })
            .select('id')
            .single();
          if (!error && data?.id) {
            savedId = String(data.id);
            setCloudSynced(true);
          }
        }
      } catch {
        // Fallback silently to localStorage if saved_reports table hasn't been created yet
      }
    }

    const finalRep = { ...normalized, id: savedId };
    const nextList =
      existingIdx >= 0
        ? customReports.map((r, i) => (i === existingIdx ? finalRep : r))
        : [finalRep, ...customReports];

    persistCustomLocal(nextList);
    setDraft(finalRep);
    setSaveNotice('Saved to My Custom Reports.');

    if (openAfter) {
      setActiveReport(finalRep);
      setViewerSearch('');
      setView('viewer');
    }
  };

  const handleDeleteCustomReport = async (reportId: string) => {
    const nextList = customReports.filter(r => r.id !== reportId);
    persistCustomLocal(nextList);
    if (isSupabaseConfigured && user?.id) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reportId);
      if (isUuid) {
        supabase.from('saved_reports').delete().eq('id', reportId).eq('user_id', user.id).then(() => {});
      }
    }
    if (activeReport?.id === reportId) {
      setActiveReport(null);
      setView('library');
    }
  };

  const handleSortClick = (colKey: string) => {
    if (!activeReport) return;
    setActiveReport(prev => {
      if (!prev) return prev;
      const nextDir = prev.sortBy === colKey && prev.sortDir === 'desc' ? 'asc' : 'desc';
      return { ...prev, sortBy: colKey, sortDir: nextDir };
    });
  };

  const handleExportCsv = () => {
    if (!activeReport || !execution || !currentClient) return;
    const legalName = getClientLegalDisplayName(currentClient);
    const headerRow = execution.columns.map(c => c.label);
    const dataRows = execution.rows.map(r =>
      execution.columns.map(c => {
        const val = r[c.key];
        if (c.type === 'currency' || c.type === 'number' || c.type === 'percent') {
          return typeof val === 'number' ? Number(val.toFixed(2)) : val ?? '';
        }
        return val ?? '';
      })
    );
    const totalRow = execution.columns.map((c, idx) => {
      if (idx === 0) return 'TOTAL';
      if (c.key in execution.totals) return Number(execution.totals[c.key].toFixed(2));
      return '';
    });

    const rows: any[][] = [
      [legalName],
      [activeReport.name],
      ['Period', execution.dateRangeLabel],
      [],
      headerRow,
      ...dataRows,
      totalRow,
    ];
    const slug = activeReport.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    generateCSV(`${slug || 'custom-report'}.csv`, rows);
  };

  const handleExportBudgetCsv = () => {
    if (!currentClient) return;
    const legalName = getClientLegalDisplayName(currentClient);
    const rows: any[][] = [
      [legalName],
      [`Budget vs. Actual (${budgetYear})`],
      [],
      ['Account Code', 'Account Title', 'Type', 'Annual Budget', 'YTD Actual', 'Variance', '% of Budget', 'Status'],
      ...budgetRows.map(r => [
        r.accountId,
        r.accountTitle,
        r.accountType,
        Number(r.annualBudget.toFixed(2)),
        Number(r.actualYtd.toFixed(2)),
        Number(r.variance.toFixed(2)),
        r.pctUsed !== null ? `${r.pctUsed.toFixed(1)}%` : '',
        r.status,
      ]),
    ];
    generateCSV(`budget-vs-actual-${budgetYear}.csv`, rows);
  };

  // Builder helpers
  const builderSource = REPORT_SOURCES[draft.sourceId];
  const builderMetricFields = builderSource.fields.filter(f => f.type === 'currency' || f.type === 'number');

  const handleBuilderSourceChange = (nextSourceId: ReportSourceId) => {
    const src = REPORT_SOURCES[nextSourceId];
    setDraft(prev => ({
      ...prev,
      sourceId: nextSourceId,
      columns: [...src.defaultColumns],
      filters: [],
      groupBy: '',
      viewMode: src.dateField ? prev.viewMode || 'table' : 'table',
      pivotMetric: src.defaultMetric,
      datePreset: src.dateField ? 'this_year' : 'all_time',
      sortBy: src.dateField || src.defaultColumns[0],
      sortDir: 'desc',
    }));
  };

  const toggleDraftColumn = (fieldKey: string) => {
    setDraft(prev => {
      const exists = prev.columns.includes(fieldKey);
      if (exists && prev.columns.length === 1) return prev;
      return {
        ...prev,
        columns: exists
          ? prev.columns.filter(k => k !== fieldKey)
          : [...prev.columns, fieldKey],
      };
    });
  };

  const addDraftFilter = () => {
    const firstField = builderSource.fields[0]?.key || '';
    const newFilter: ReportFilter = {
      id: `flt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      field: firstField,
      operator: 'contains',
      value: '',
    };
    setDraft(prev => ({ ...prev, filters: [...prev.filters, newFilter] }));
  };

  const updateDraftFilter = (id: string, patch: Partial<ReportFilter>) => {
    setDraft(prev => ({
      ...prev,
      filters: prev.filters.map(f => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const removeDraftFilter = (id: string) => {
    setDraft(prev => ({
      ...prev,
      filters: prev.filters.filter(f => f.id !== id),
    }));
  };

  if (!currentClient) {
    return (
      <div className="p-8 text-center text-slate-500 dark:text-slate-400">
        Select a client or complete your Business Profile to access Report Center.
      </div>
    );
  }

  const legalName = getClientLegalDisplayName(currentClient);
  const currentYr = new Date().getFullYear();
  const yearChoices = [currentYr + 1, currentYr, currentYr - 1, currentYr - 2, currentYr - 3];

  return (
    <div className="space-y-5 pb-12">
      {/* Top Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 no-print print:hidden">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                  Report Center &amp; Custom Builder
                </h1>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
                  <Shield className="w-3 h-3" />
                  Dev Only
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {legalName} · {BUILT_IN_REPORT_PRESETS.length} built-in presets, 12-month pivot matrices, YoY comparisons &amp; Budget vs. Actual
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setView('library')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-all',
              view === 'library'
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            Library ({allReports.length})
          </button>

          <button
            onClick={() => setView('statements')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-all',
              view === 'statements'
                ? 'bg-cyan-600 text-white border-cyan-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Statement Writer
          </button>

          <button
            onClick={() => setView('budget')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-all',
              view === 'budget'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <Target className="w-3.5 h-3.5" />
            Budget vs. Actual
          </button>

          <button
            onClick={() => setView('dimensions')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-all',
              view === 'dimensions'
                ? 'bg-purple-600 text-white border-purple-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <FolderKanban className="w-3.5 h-3.5" />
            Branches &amp; Jobs
          </button>

          <button
            onClick={() => setView('schedules')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-all',
              view === 'schedules'
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <CalendarClock className="w-3.5 h-3.5" />
            Scheduled Packs ({schedules.length})
          </button>

          <button
            onClick={handleNewCustomReport}
            className={cn(
              'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all shadow-sm',
              view === 'builder'
                ? 'bg-amber-600 text-white'
                : 'bg-blue-600 hover:bg-blue-700 text-white'
            )}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            New Custom Report
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* VIEW 1: REPORT LIBRARY                                            */}
      {/* ================================================================= */}
      {view === 'library' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={libraryQuery}
                onChange={e => setLibraryQuery(e.target.value)}
                placeholder="Search reports by name, 12-month matrix, YoY, tax form (2550Q, 2307, EWT, EIS), supplier, customer..."
                className="w-full pl-10 pr-9 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {libraryQuery && (
                <button
                  onClick={() => setLibraryQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: `All (${allReports.length})` },
                  { id: 'matrix', label: `12-Month Matrices (${matrixCount})` },
                  { id: 'comparative', label: `YoY Comparisons (${comparativeCount})` },
                  { id: 'favorites', label: `Favorites (${favoriteIds.length})` },
                  { id: 'recommended', label: `For ${INDUSTRY_LABELS[clientIndustry] || 'Your Industry'}` },
                  { id: 'custom', label: `My Custom (${customReports.length})` },
                  { id: 'financial', label: REPORT_CATEGORY_META.financial.label },
                  { id: 'sales', label: REPORT_CATEGORY_META.sales.label },
                  { id: 'billing', label: REPORT_CATEGORY_META.billing.label },
                  { id: 'purchases', label: REPORT_CATEGORY_META.purchases.label },
                  { id: 'tax', label: REPORT_CATEGORY_META.tax.label },
                  { id: 'inventory', label: REPORT_CATEGORY_META.inventory.label },
                ] as Array<{ id: CategoryTab; label: string }>
              ).map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setCategoryTab(tab.id)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-bold transition-all',
                    categoryTab === tab.id
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredLibrary.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                No reports match your current filter.
              </p>
              <button
                onClick={handleNewCustomReport}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
              >
                <Plus className="w-3.5 h-3.5" />
                Build a Custom Report Instead
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {filteredLibrary.map(rep => {
                const isFav = favoriteIds.includes(rep.id);
                const src = REPORT_SOURCES[rep.sourceId];
                return (
                  <div
                    key={rep.id}
                    className="group bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between gap-3 hover:border-blue-400 dark:hover:border-blue-600 hover:shadow-md transition-all"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {src?.shortLabel || rep.sourceId}
                          </span>
                          {rep.viewMode === 'pivot_monthly' && (
                            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-50 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300">
                              <Table2 className="w-2.5 h-2.5" />
                              12-Mo Matrix
                            </span>
                          )}
                          {rep.comparePrior && (
                            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300">
                              <GitCompare className="w-2.5 h-2.5" />
                              YoY Variance
                            </span>
                          )}
                          {rep.groupBy && rep.viewMode !== 'pivot_monthly' && !rep.comparePrior && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300">
                              Grouped
                            </span>
                          )}
                          {!rep.isBuiltIn && (
                            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">
                              <Sparkles className="w-2.5 h-2.5" />
                              Custom
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => toggleFavorite(rep.id)}
                          title={isFav ? 'Remove from favorites' : 'Pin to favorites'}
                          className={cn(
                            'p-1 rounded-lg transition-colors',
                            isFav
                              ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-900/20'
                              : 'text-slate-300 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                          )}
                        >
                          <Star className={cn('w-4 h-4', isFav && 'fill-amber-400')} />
                        </button>
                      </div>

                      <button onClick={() => handleOpenReport(rep)} className="text-left block w-full">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                          {rep.name}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                          {rep.description || 'Custom report definition.'}
                        </p>
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                      <button
                        onClick={() => handleOpenReport(rep)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 text-xs font-bold transition-colors"
                      >
                        <Play className="w-3 h-3" />
                        Run Report
                      </button>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleCustomizeReport(rep)}
                          title="Customize fields, filters & grouping"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Copy className="w-3 h-3" />
                          Customize
                        </button>
                        {!rep.isBuiltIn && (
                          <button
                            onClick={() => handleDeleteCustomReport(rep.id)}
                            title="Delete custom report"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: REPORT VIEWER (WITH MATRIX, COMPARISON & CHARTS)          */}
      {/* ================================================================= */}
      {view === 'viewer' && activeReport && execution && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm no-print print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                onClick={() => setView('library')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Library
              </button>

              <div className="flex flex-wrap items-center gap-2">
                {execution.chartData.length > 0 && (
                  <button
                    onClick={() => setShowChart(s => !s)}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors',
                      showChart
                        ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    )}
                  >
                    <BarChart3 className="w-3.5 h-3.5" />
                    {showChart ? 'Hide Chart' : 'Show Chart'}
                  </button>
                )}
                <button
                  onClick={() => handleCustomizeReport(activeReport)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Customize
                </button>
                <button
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  Export CSV
                </button>
                <button
                  onClick={() => printReportPage(activeReport.name, { orientation: execution.columns.length >= 6 ? 'landscape' : 'portrait', subtitle: execution.dateRangeLabel })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / PDF
                </button>
              </div>
            </div>

            {/* Live Phase 2 Controls: Table vs 12-Month Matrix, Compare vs Prior, Period, Group By */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              {REPORT_SOURCES[activeReport.sourceId]?.dateField && (
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() =>
                      setActiveReport(prev => (prev ? { ...prev, viewMode: 'table' } : prev))
                    }
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-bold transition-all',
                      activeReport.viewMode !== 'pivot_monthly'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    )}
                  >
                    Table
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveReport(prev =>
                        prev
                          ? {
                              ...prev,
                              viewMode: 'pivot_monthly',
                              comparePrior: false,
                              pivotYear: prev.pivotYear || currentYr,
                            }
                          : prev
                      )
                    }
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition-all',
                      activeReport.viewMode === 'pivot_monthly'
                        ? 'bg-purple-600 text-white shadow-sm'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    )}
                  >
                    <Table2 className="w-3 h-3" />
                    12-Mo Matrix
                  </button>
                </div>
              )}

              {activeReport.viewMode === 'pivot_monthly' ? (
                <>
                  <select
                    value={activeReport.pivotYear || currentYr}
                    onChange={e =>
                      setActiveReport(prev =>
                        prev ? { ...prev, pivotYear: Number(e.target.value) } : prev
                      )
                    }
                    className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                  >
                    {yearChoices.map(y => (
                      <option key={y} value={y}>
                        Year {y}
                      </option>
                    ))}
                  </select>
                  <select
                    value={activeReport.pivotMetric || REPORT_SOURCES[activeReport.sourceId].defaultMetric || ''}
                    onChange={e =>
                      setActiveReport(prev => (prev ? { ...prev, pivotMetric: e.target.value } : prev))
                    }
                    className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                  >
                    {REPORT_SOURCES[activeReport.sourceId].fields
                      .filter(f => f.type === 'currency' || f.type === 'number')
                      .map(f => (
                        <option key={f.key} value={f.key}>
                          Metric: {f.label}
                        </option>
                      ))}
                  </select>
                </>
              ) : (
                <>
                  {(REPORT_SOURCES[activeReport.sourceId]?.dateField || activeReport.sourceId === 'gl_accounts') && (
                    <>
                      <select
                        value={activeReport.datePreset}
                        onChange={e =>
                          setActiveReport(prev =>
                            prev ? { ...prev, datePreset: e.target.value as DatePreset } : prev
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                      >
                        {DATE_PRESET_OPTIONS.map(opt => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>

                      {activeReport.datePreset === 'custom' && (
                        <div className="flex items-center gap-1.5 text-xs">
                          <input
                            type="date"
                            value={activeReport.customStartDate || ''}
                            onChange={e =>
                              setActiveReport(prev =>
                                prev ? { ...prev, customStartDate: e.target.value } : prev
                              )
                            }
                            className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                          />
                          <span className="text-slate-400">to</span>
                          <input
                            type="date"
                            value={activeReport.customEndDate || ''}
                            onChange={e =>
                              setActiveReport(prev =>
                                prev ? { ...prev, customEndDate: e.target.value } : prev
                              )
                            }
                            className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                          />
                        </div>
                      )}

                      {activeReport.datePreset !== 'all_time' && (
                        <button
                          type="button"
                          onClick={() =>
                            setActiveReport(prev =>
                              prev ? { ...prev, comparePrior: !prev.comparePrior } : prev
                            )
                          }
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors',
                            activeReport.comparePrior
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                          )}
                        >
                          <GitCompare className="w-3.5 h-3.5" />
                          Compare vs. Prior
                        </button>
                      )}
                    </>
                  )}
                </>
              )}

              {/* Quick Group-By Switcher */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">
                  {activeReport.viewMode === 'pivot_monthly' ? 'Rows:' : 'Group by:'}
                </span>
                <select
                  value={activeReport.groupBy || ''}
                  onChange={e =>
                    setActiveReport(prev =>
                      prev ? { ...prev, groupBy: e.target.value || undefined } : prev
                    )
                  }
                  className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                >
                  {activeReport.viewMode !== 'pivot_monthly' && (
                    <option value="">None (Detail Rows)</option>
                  )}
                  {REPORT_SOURCES[activeReport.sourceId].fields
                    .filter(f => f.groupable && (activeReport.viewMode !== 'pivot_monthly' || (f.key !== 'month' && f.key !== 'date')))
                    .map(f => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                </select>
              </div>

              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={viewerSearch}
                  onChange={e => setViewerSearch(e.target.value)}
                  placeholder="Filter visible rows..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                />
              </div>
            </div>
          </div>

          {/* Phase 2: Period-over-Period KPI Summary Cards */}
          {execution.comparison && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Current ({execution.dateRangeLabel})
                </div>
                <div className="text-xl font-black font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                  {fmtPeso(execution.comparison.currentTotal)}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Metric: {execution.comparison.metricLabel}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Prior ({execution.comparison.priorPeriodLabel})
                </div>
                <div className="text-xl font-black font-mono tabular-nums text-slate-700 dark:text-slate-200 mt-1">
                  {fmtPeso(execution.comparison.priorTotal)}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">Baseline period</div>
              </div>

              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Variance
                </div>
                <div
                  className={cn(
                    'text-xl font-black font-mono tabular-nums mt-1 flex items-center gap-1.5',
                    execution.comparison.varianceAmount >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  )}
                >
                  {execution.comparison.varianceAmount >= 0 ? (
                    <TrendingUp className="w-5 h-5" />
                  ) : (
                    <TrendingDown className="w-5 h-5" />
                  )}
                  {fmtPeso(execution.comparison.varianceAmount)}
                </div>
                <div className="text-[11px] font-semibold text-slate-500 mt-0.5">
                  {execution.comparison.variancePct !== null
                    ? `${execution.comparison.variancePct >= 0 ? '+' : ''}${execution.comparison.variancePct.toFixed(1)}% vs. prior`
                    : 'No prior-period baseline'}
                </div>
              </div>
            </div>
          )}

          {/* Printable Report Sheet */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 text-center space-y-1">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {legalName}
              </div>
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                {activeReport.name}
              </h2>
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center flex-wrap gap-2">
                <span>{execution.dateRangeLabel}</span>
                <span>·</span>
                <span>Source: {REPORT_SOURCES[activeReport.sourceId].label}</span>
                <span>·</span>
                <span>
                  {execution.rows.length.toLocaleString()} {execution.isGrouped ? 'groups' : 'rows'}
                  {execution.isGrouped ? ` (${execution.filteredRowCount.toLocaleString()} records)` : ''}
                </span>
              </div>
            </div>

            {/* Phase 2 Visual Chart */}
            {showChart && execution.chartData.length > 0 && (
              <ReportVisualChart
                data={execution.chartData}
                title={execution.chartTitle}
                isMonthly={execution.isMatrix}
                hasPrior={Boolean(execution.comparison)}
              />
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700">
                    {execution.columns.map(col => (
                      <th
                        key={col.key}
                        onClick={() => handleSortClick(col.key)}
                        className={cn(
                          'px-3 py-2.5 font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap cursor-pointer select-none hover:text-blue-600 dark:hover:text-blue-400',
                          col.align === 'right' ? 'text-right' : 'text-left'
                        )}
                      >
                        <span className="inline-flex items-center gap-1">
                          {col.label}
                          <ArrowUpDown
                            className={cn(
                              'w-3 h-3',
                              activeReport.sortBy === col.key ? 'text-blue-600' : 'opacity-30'
                            )}
                          />
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {execution.rows.length === 0 ? (
                    <tr>
                      <td colSpan={execution.columns.length} className="px-6 py-10 text-center text-slate-400">
                        No matching records found for {execution.dateRangeLabel}. Try switching the date range or year.
                      </td>
                    </tr>
                  ) : (
                    execution.rows.map(row => (
                      <tr
                        key={row._rowKey}
                        className="hover:bg-blue-50/40 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        {execution.columns.map(col => {
                          const canDrill =
                            Boolean(row._drilldownAccountId) &&
                            (col.key === 'accountId' || col.key === 'accountTitle' || col.key === 'endingBalance');
                          const rawVal = row[col.key];
                          const formatted = formatReportCell(rawVal, col.type);
                          const isVarCol = col.key === '_varAmt' || col.key === '_varPct';
                          const varNum = typeof rawVal === 'number' ? rawVal : 0;
                          return (
                            <td
                              key={col.key}
                              className={cn(
                                'px-3 py-2 whitespace-nowrap',
                                col.align === 'right'
                                  ? 'text-right font-mono tabular-nums text-slate-900 dark:text-slate-100'
                                  : 'text-left text-slate-700 dark:text-slate-300',
                                col.key === '_matrixTotal' && 'font-bold bg-slate-50/70 dark:bg-slate-800/40',
                                isVarCol &&
                                  rawVal !== null &&
                                  (varNum > 0.004
                                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                    : varNum < -0.004
                                    ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                    : 'text-slate-400')
                              )}
                            >
                              {canDrill ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDrilldownTarget({
                                      accountId: String(row._drilldownAccountId),
                                      accountName: String(row._drilldownAccountName || row._drilldownAccountId),
                                      year: activeReport.pivotYear || currentYr,
                                      mode: 'ytd',
                                    })
                                  }
                                  className="text-blue-600 dark:text-blue-400 hover:underline font-semibold"
                                  title="Click to inspect General Ledger transactions"
                                  data-print-text="true"
                                >
                                  {formatted}
                                </button>
                              ) : (
                                formatted
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
                {execution.rows.length > 0 && (
                  <tfoot>
                    <tr className="bg-slate-100/90 dark:bg-slate-800 border-t-2 border-slate-300 dark:border-slate-700 font-bold">
                      {execution.columns.map((col, idx) => (
                        <td
                          key={col.key}
                          className={cn(
                            'px-3 py-2.5 whitespace-nowrap',
                            col.align === 'right'
                              ? 'text-right font-mono tabular-nums text-slate-900 dark:text-white'
                              : 'text-left text-slate-900 dark:text-white'
                          )}
                        >
                          {idx === 0
                            ? 'TOTAL'
                            : col.key in execution.totals
                            ? formatReportCell(execution.totals[col.key], col.type)
                            : ''}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 3: PHASE 2 BUDGET VS. ACTUAL TRACKER                         */}
      {/* ================================================================= */}
      {view === 'budget' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm no-print print:hidden">
            <div className="flex items-center gap-3">
              <Target className="w-4 h-4 text-emerald-600" />
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white">
                  Annual Budget vs. Actual ({budgetYear})
                </h2>
                <p className="text-xs text-slate-500">
                  Enter an annual budget per Revenue or Expense account — variance and % used update live.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={budgetYear}
                onChange={e => setBudgetYear(Number(e.target.value))}
                className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
              >
                {yearChoices.map(y => (
                  <option key={y} value={y}>
                    Year {y}
                  </option>
                ))}
              </select>
              <button
                onClick={handleExportBudgetCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <FileDown className="w-3.5 h-3.5" />
                Export CSV
              </button>
              <button
                onClick={() => printReportPage(`Budget vs. Actual (${budgetYear})`, { orientation: 'landscape' })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
              >
                <Printer className="w-3.5 h-3.5" />
                Print / PDF
              </button>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700">
                    <th className="px-4 py-2.5 text-left font-bold text-slate-600 dark:text-slate-300">Account</th>
                    <th className="px-4 py-2.5 text-left font-bold text-slate-600 dark:text-slate-300">Category</th>
                    <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Annual Budget (₱)</th>
                    <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">YTD Actual</th>
                    <th className="px-4 py-2.5 text-right font-bold text-slate-600 dark:text-slate-300">Variance</th>
                    <th className="px-4 py-2.5 text-left font-bold text-slate-600 dark:text-slate-300 w-36">Progress</th>
                    <th className="px-4 py-2.5 text-left font-bold text-slate-600 dark:text-slate-300">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {budgetRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                        No active Revenue or Expense General Ledger accounts found for {budgetYear}.
                      </td>
                    </tr>
                  ) : (
                    budgetRows.map(row => {
                      const barPct = row.pctUsed !== null ? Math.min(100, Math.max(0, row.pctUsed)) : 0;
                      const badgeTone =
                        row.status === 'Over Budget' || row.status === 'Behind'
                          ? 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300'
                          : row.status === 'Near Limit'
                          ? 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300'
                          : row.status === 'No Budget'
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                          : 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300';
                      return (
                        <tr key={row.accountId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                setDrilldownTarget({
                                  accountId: row.accountId,
                                  accountName: row.accountTitle,
                                  year: budgetYear,
                                  mode: 'ytd',
                                })
                              }
                              className="text-left text-blue-600 dark:text-blue-400 hover:underline font-semibold"
                              data-print-text="true"
                            >
                              <span className="font-mono mr-1.5 text-slate-400">{row.accountId}</span>
                              {row.accountTitle}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">{row.accountType}</td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <input
                              type="number"
                              min="0"
                              step="100"
                              value={budgetsByAccount[row.accountId] ?? ''}
                              onChange={e => updateAccountBudget(row.accountId, e.target.value)}
                              placeholder="0.00"
                              className="w-28 text-right font-mono tabular-nums px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                            />
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {fmtPeso(row.actualYtd)}
                          </td>
                          <td
                            className={cn(
                              'px-4 py-2.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap',
                              row.annualBudget <= 0
                                ? 'text-slate-400'
                                : row.variance >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            )}
                          >
                            {row.annualBudget > 0 ? fmtPeso(row.variance) : '—'}
                          </td>
                          <td className="px-4 py-2.5">
                            {row.pctUsed !== null ? (
                              <div className="space-y-1">
                                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                  <div
                                    style={{ width: `${barPct}%` }}
                                    className={cn(
                                      'h-full rounded-full',
                                      !row.isRevenue && row.pctUsed > 100
                                        ? 'bg-rose-500'
                                        : !row.isRevenue && row.pctUsed >= 85
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500'
                                    )}
                                  />
                                </div>
                                <div className="text-[10px] font-mono text-slate-500">
                                  {row.pctUsed.toFixed(1)}%
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', badgeTone)}>
                              {row.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 4: CUSTOM REPORT BUILDER ("ADVANCED REPORTING")              */}
      {/* ================================================================= */}
      {view === 'builder' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-blue-600" />
                <h2 className="text-base font-black text-slate-900 dark:text-white">
                  Custom Report Builder
                </h2>
                {cloudSynced && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300">
                    Cloud Synced
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setView('library')}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleSaveCustomReport(draft, false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Report
                </button>
                <button
                  onClick={() => handleSaveCustomReport(draft, true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <Play className="w-3.5 h-3.5" />
                  Save &amp; Run
                </button>
              </div>
            </div>

            {saveNotice && (
              <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <Check className="w-4 h-4" />
                {saveNotice}
              </div>
            )}

            {/* Step 1: Report Identity & Data Source */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Report Name
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={e => setDraft(prev => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g., 12-Month Expenses by Supplier"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Description (Optional)
                </label>
                <input
                  type="text"
                  value={draft.description}
                  onChange={e => setDraft(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="Short note on what this report tracks"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <Database className="w-3.5 h-3.5 text-blue-600" />
                  Database Source
                </label>
                <select
                  value={draft.sourceId}
                  onChange={e => handleBuilderSourceChange(e.target.value as ReportSourceId)}
                  className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {REPORT_SOURCE_LIST.map(src => (
                    <option key={src.id} value={src.id}>
                      {src.label} ({sourceCounts[src.id] ?? 0} rows)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Step 2: Phase 2 Display Mode & Comparison */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Layout Mode
                </label>
                <select
                  value={draft.viewMode || 'table'}
                  disabled={!builderSource.dateField}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      viewMode: e.target.value as ReportViewMode,
                      comparePrior: e.target.value === 'pivot_monthly' ? false : prev.comparePrior,
                    }))
                  }
                  className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-50"
                >
                  <option value="table">Standard / Grouped Table</option>
                  <option value="pivot_monthly">12-Month Pivot Matrix (Jan–Dec)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Primary Metric (for Matrix / Variance / Chart)
                </label>
                <select
                  value={draft.pivotMetric || builderSource.defaultMetric || ''}
                  onChange={e => setDraft(prev => ({ ...prev, pivotMetric: e.target.value }))}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {builderMetricFields.map(f => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer w-full">
                  <input
                    type="checkbox"
                    disabled={draft.viewMode === 'pivot_monthly' || (!builderSource.dateField && draft.sourceId !== 'gl_accounts')}
                    checked={Boolean(draft.comparePrior)}
                    onChange={e => setDraft(prev => ({ ...prev, comparePrior: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  Compare vs. Prior Period (YoY / MoM)
                </label>
              </div>
            </div>

            {/* Step 3: Fields / Columns Picker */}
            {draft.viewMode !== 'pivot_monthly' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Fields / Columns ({draft.columns.length} selected)
                  </label>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft(prev => ({
                          ...prev,
                          columns: builderSource.fields.map(f => f.key),
                        }))
                      }
                      className="font-semibold text-blue-600 hover:underline"
                    >
                      Select All
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft(prev => ({
                          ...prev,
                          columns: [...builderSource.defaultColumns],
                        }))
                      }
                      className="font-semibold text-slate-500 hover:underline"
                    >
                      Reset Defaults
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {builderSource.fields.map(field => {
                    const selected = draft.columns.includes(field.key);
                    return (
                      <button
                        key={field.key}
                        type="button"
                        onClick={() => toggleDraftColumn(field.key)}
                        className={cn(
                          'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all',
                          selected
                            ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                            : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                        )}
                      >
                        {selected && <Check className="w-3 h-3" />}
                        {field.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Step 4: Period, Grouping & Sorting */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {draft.viewMode === 'pivot_monthly' ? 'Matrix Year' : 'Default Date Range'}
                </label>
                {draft.viewMode === 'pivot_monthly' ? (
                  <select
                    value={draft.pivotYear || currentYr}
                    onChange={e => setDraft(prev => ({ ...prev, pivotYear: Number(e.target.value) }))}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {yearChoices.map(y => (
                      <option key={y} value={y}>
                        Year {y}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select
                    value={draft.datePreset}
                    disabled={!builderSource.dateField && draft.sourceId !== 'gl_accounts'}
                    onChange={e =>
                      setDraft(prev => ({ ...prev, datePreset: e.target.value as DatePreset }))
                    }
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-50"
                  >
                    {DATE_PRESET_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {draft.viewMode === 'pivot_monthly' ? 'Matrix Row Dimension' : 'Group By & Summarize'}
                </label>
                <select
                  value={draft.groupBy || ''}
                  onChange={e =>
                    setDraft(prev => ({ ...prev, groupBy: e.target.value || undefined }))
                  }
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {draft.viewMode !== 'pivot_monthly' && (
                    <option value="">None (Show Individual Rows)</option>
                  )}
                  {builderSource.fields
                    .filter(f => f.groupable && (draft.viewMode !== 'pivot_monthly' || (f.key !== 'month' && f.key !== 'date')))
                    .map(f => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Sort Order
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={draft.sortBy || ''}
                    onChange={e => setDraft(prev => ({ ...prev, sortBy: e.target.value }))}
                    className="flex-1 px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {builderSource.fields.map(f => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={draft.sortDir || 'desc'}
                    onChange={e =>
                      setDraft(prev => ({ ...prev, sortDir: e.target.value as 'asc' | 'desc' }))
                    }
                    className="w-24 px-2 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="desc">Desc</option>
                    <option value="asc">Asc</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Step 5: Dynamic Filters */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-blue-600" />
                  Filters ({draft.filters.length})
                </label>
                <button
                  type="button"
                  onClick={addDraftFilter}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  <Plus className="w-3 h-3" />
                  Add Filter
                </button>
              </div>

              {draft.filters.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No field filters applied — all rows within the date range will be included.
                </p>
              ) : (
                <div className="space-y-2">
                  {draft.filters.map(flt => (
                    <div key={flt.id} className="flex flex-wrap items-center gap-2">
                      <select
                        value={flt.field}
                        onChange={e => updateDraftFilter(flt.id, { field: e.target.value })}
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                      >
                        {builderSource.fields.map(f => (
                          <option key={f.key} value={f.key}>
                            {f.label}
                          </option>
                        ))}
                      </select>

                      <select
                        value={flt.operator}
                        onChange={e =>
                          updateDraftFilter(flt.id, { operator: e.target.value as FilterOperator })
                        }
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                      >
                        {FILTER_OPERATOR_OPTIONS.map(op => (
                          <option key={op.value} value={op.value}>
                            {op.label}
                          </option>
                        ))}
                      </select>

                      {flt.operator !== 'is_empty' && flt.operator !== 'is_not_empty' && (
                        <input
                          type="text"
                          value={flt.value}
                          onChange={e => updateDraftFilter(flt.id, { value: e.target.value })}
                          placeholder="Value..."
                          className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => removeDraftFilter(flt.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20"
                        aria-label="Remove filter"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {builderPreview && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900">
                <div className="text-xs text-blue-900 dark:text-blue-200">
                  <strong>Live Preview:</strong> {builderPreview.rows.length.toLocaleString()}{' '}
                  {builderPreview.isMatrix
                    ? 'matrix rows'
                    : builderPreview.isGrouped
                    ? 'grouped rows'
                    : 'matching rows'}{' '}
                  ({builderPreview.dateRangeLabel}) across {builderPreview.columns.length} columns.
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenReport(draft)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-50"
                >
                  <Play className="w-3 h-3" />
                  Preview Without Saving
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 5: PHASE 3 BRANCHES / CLASSES & JOB COSTING                  */}
      {/* ================================================================= */}
      {view === 'dimensions' && (
        <DimensionsAndJobCostingPanel
          client={currentClient}
          dimensions={dimensions}
          onAddDimension={handleAddDimension}
          onRemoveDimension={handleRemoveDimension}
          onAssignTx={handleAssignTxDimension}
          onBulkAssign={handleBulkAssignDimensions}
        />
      )}

      {/* ================================================================= */}
      {/* VIEW 6: PHASE 3 SCHEDULED REPORT PACKS                            */}
      {/* ================================================================= */}
      {view === 'schedules' && (
        <ScheduledPacksPanel
          client={currentClient}
          dimensions={dimensions}
          allReports={allReports}
          schedules={schedules}
          onSaveSchedule={handleSaveSchedule}
          onDeleteSchedule={handleDeleteSchedule}
          onToggleActive={handleToggleSchedule}
        />
      )}

      {/* ================================================================= */}
      {/* VIEW 7: FINANCIAL STATEMENT WRITER (QSW-STYLE PFRS DESIGNER)      */}
      {/* ================================================================= */}
      {view === 'statements' && (
        <StatementWriterPanel
          client={currentClient}
          onDrilldown={setDrilldownTarget}
        />
      )}

      {/* Clickable GL Drill-Down Modal */}
      <AccountDrilldownModal
        client={currentClient}
        target={drilldownTarget}
        onClose={() => setDrilldownTarget(null)}
      />
    </div>
  );
}
