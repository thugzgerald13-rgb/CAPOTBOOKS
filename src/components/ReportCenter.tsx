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
} from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { getClientLegalDisplayName, getCurrentYear } from '../lib/accountingBalances';
import { cn, generateCSV } from '../lib/utils';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';
import {
  REPORT_SOURCES,
  REPORT_SOURCE_LIST,
  executeReport,
  extractSourceRows,
  formatReportCell,
  type DatePreset,
  type FilterOperator,
  type ReportCategory,
  type ReportDefinition,
  type ReportFilter,
  type ReportSourceId,
} from '../lib/reportEngine';
import { BUILT_IN_REPORT_PRESETS, REPORT_CATEGORY_META } from '../lib/reportPresets';

type ActiveView = 'library' | 'viewer' | 'builder';
type CategoryTab = 'all' | 'favorites' | 'recommended' | ReportCategory;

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
    sortBy: src.dateField || src.defaultColumns[0],
    sortDir: 'desc',
    isBuiltIn: false,
  };
};

export function ReportCenter() {
  const { currentClient } = useAccounting();
  const { user } = useAuth();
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
  const [drilldownTarget, setDrilldownTarget] = useState<DrilldownTarget | null>(null);

  // Custom report builder draft
  const [draft, setDraft] = useState<ReportDefinition>(() => makeBlankCustomReport('sales'));
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Load saved custom reports + favorites (Supabase if available, localStorage fallback)
  useEffect(() => {
    if (!currentClient) return;
    let cancelled = false;

    try {
      const localRaw = localStorage.getItem(customStorageKey(clientId));
      if (localRaw) setCustomReports(JSON.parse(localRaw));
      else setCustomReports([]);

      const favRaw = localStorage.getItem(favStorageKey(clientId));
      if (favRaw) setFavoriteIds(JSON.parse(favRaw));
      else setFavoriteIds(['fin-gl-account-summary', 'sales-by-customer', 'pur-by-supplier']);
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
            // ignore storage quota errors
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [clientId, currentClient, user?.id]);

  const persistCustomLocal = (list: ReportDefinition[]) => {
    setCustomReports(list);
    try {
      localStorage.setItem(customStorageKey(clientId), JSON.stringify(list));
    } catch {
      // ignore storage quota errors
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

  const filteredLibrary = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return allReports.filter(rep => {
      if (categoryTab === 'favorites' && !favoriteIds.includes(rep.id)) return false;
      if (categoryTab === 'recommended') {
        if (!rep.industries.includes(clientIndustry as any) && !rep.industries.includes('all')) {
          return false;
        }
      } else if (categoryTab !== 'all' && categoryTab !== 'favorites' && rep.category !== categoryTab) {
        return false;
      }

      if (!q) return true;
      const srcLabel = REPORT_SOURCES[rep.sourceId]?.label || '';
      const hay = `${rep.name} ${rep.description} ${srcLabel} ${rep.category}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allReports, categoryTab, clientIndustry, favoriteIds, libraryQuery]);

  // Live row counts per data source (helpful inside the Custom Report Builder)
  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (!currentClient) return counts;
    REPORT_SOURCE_LIST.forEach(src => {
      counts[src.id] = extractSourceRows(currentClient, src.id).length;
    });
    return counts;
  }, [currentClient]);

  // Execute active report
  const execution = useMemo(() => {
    if (!activeReport) return null;
    return executeReport(currentClient, activeReport, viewerSearch);
  }, [activeReport, currentClient, viewerSearch]);

  // Live preview count for Custom Builder
  const builderPreview = useMemo(() => {
    if (view !== 'builder') return null;
    return executeReport(currentClient, draft, '');
  }, [currentClient, draft, view]);

  const handleOpenReport = (rep: ReportDefinition) => {
    setActiveReport({ ...rep, filters: (rep.filters || []).map(f => ({ ...f })) });
    setViewerSearch('');
    setView('viewer');
  };

  const handleCustomizeReport = (rep: ReportDefinition) => {
    const cloned: ReportDefinition = {
      ...rep,
      id: rep.isBuiltIn ? `custom-${Date.now()}` : rep.id,
      name: rep.isBuiltIn ? `${rep.name} (Custom)` : rep.name,
      category: 'custom',
      isBuiltIn: false,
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

  // Builder helpers
  const builderSource = REPORT_SOURCES[draft.sourceId];

  const handleBuilderSourceChange = (nextSourceId: ReportSourceId) => {
    const src = REPORT_SOURCES[nextSourceId];
    setDraft(prev => ({
      ...prev,
      sourceId: nextSourceId,
      columns: [...src.defaultColumns],
      filters: [],
      groupBy: '',
      datePreset: src.dateField ? 'this_year' : 'all_time',
      sortBy: src.dateField || src.defaultColumns[0],
      sortDir: 'desc',
    }));
  };

  const toggleDraftColumn = (fieldKey: string) => {
    setDraft(prev => {
      const exists = prev.columns.includes(fieldKey);
      if (exists && prev.columns.length === 1) return prev; // Keep at least 1 column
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

  return (
    <div className="space-y-5 pb-12">
      {/* Top Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 print:hidden">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                Report Center &amp; Custom Builder
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {legalName} · {BUILT_IN_REPORT_PRESETS.length} built-in Philippine &amp; industry reports + Advanced Custom Reporting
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
            Report Library ({allReports.length})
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
          {/* Search + Category Pills */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={libraryQuery}
                onChange={e => setLibraryQuery(e.target.value)}
                placeholder="Search reports by name, tax form (2550Q, 2307, EWT, EIS), supplier, customer, inventory..."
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

          {/* Report Cards Grid */}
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
                          {rep.groupBy && (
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

                      <button
                        onClick={() => handleOpenReport(rep)}
                        className="text-left block w-full"
                      >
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
      {/* VIEW 2: REPORT VIEWER                                             */}
      {/* ================================================================= */}
      {view === 'viewer' && activeReport && execution && (
        <div className="space-y-4">
          {/* Action Toolbar */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                onClick={() => setView('library')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Library
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleCustomizeReport(activeReport)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Customize Columns &amp; Filters
                </button>
                <button
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  Export CSV
                </button>
                <button
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / PDF
                </button>
              </div>
            </div>

            {/* Live Period & Search Controls */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              {REPORT_SOURCES[activeReport.sourceId]?.dateField && (
                <>
                  <select
                    value={activeReport.datePreset}
                    onChange={e =>
                      setActiveReport(prev =>
                        prev ? { ...prev, datePreset: e.target.value as DatePreset } : prev
                      )
                    }
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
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
                </>
              )}

              {/* Quick Group-By Switcher */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">Group by:</span>
                <select
                  value={activeReport.groupBy || ''}
                  onChange={e =>
                    setActiveReport(prev =>
                      prev ? { ...prev, groupBy: e.target.value || undefined } : prev
                    )
                  }
                  className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                >
                  <option value="">None (Detail Rows)</option>
                  {REPORT_SOURCES[activeReport.sourceId].fields
                    .filter(f => f.groupable)
                    .map(f => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                </select>
              </div>

              <div className="relative flex-1 min-w-[200px]">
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

          {/* Printable Report Sheet */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            {/* Report Header */}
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

            {/* Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700">
                    {execution.columns.map(col => (
                      <th
                        key={col.key}
                        onClick={() => handleSortClick(col.key)}
                        className={cn(
                          'px-3.5 py-2.5 font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap cursor-pointer select-none hover:text-blue-600 dark:hover:text-blue-400',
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
                      <td
                        colSpan={execution.columns.length}
                        className="px-6 py-10 text-center text-slate-400"
                      >
                        No matching records found for {execution.dateRangeLabel}. Try switching the date range to <strong>All Dates</strong> or adjusting filters.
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
                          const formatted = formatReportCell(row[col.key], col.type);
                          return (
                            <td
                              key={col.key}
                              className={cn(
                                'px-3.5 py-2 whitespace-nowrap',
                                col.align === 'right'
                                  ? 'text-right font-mono tabular-nums text-slate-900 dark:text-slate-100'
                                  : 'text-left text-slate-700 dark:text-slate-300'
                              )}
                            >
                              {canDrill ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDrilldownTarget({
                                      accountId: String(row._drilldownAccountId),
                                      accountName: String(row._drilldownAccountName || row._drilldownAccountId),
                                      year: getCurrentYear(),
                                      mode: 'ytd',
                                    })
                                  }
                                  className="text-blue-600 dark:text-blue-400 hover:underline font-semibold"
                                  title="Click to inspect General Ledger transactions"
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
                            'px-3.5 py-2.5 whitespace-nowrap',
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
      {/* VIEW 3: CUSTOM REPORT BUILDER ("ADVANCED REPORTING")              */}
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
                  placeholder="e.g., Monthly Sales by Customer (VAT)"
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

            {/* Step 2: Fields / Columns Picker */}
            <div className="space-y-2">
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

            {/* Step 3: Period, Grouping & Sorting */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Default Date Range
                </label>
                <select
                  value={draft.datePreset}
                  disabled={!builderSource.dateField}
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
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Group By &amp; Summarize
                </label>
                <select
                  value={draft.groupBy || ''}
                  onChange={e =>
                    setDraft(prev => ({ ...prev, groupBy: e.target.value || undefined }))
                  }
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value="">None (Show Individual Rows)</option>
                  {builderSource.fields
                    .filter(f => f.groupable)
                    .map(f => (
                      <option key={f.key} value={f.key}>
                        Group by {f.label}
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

            {/* Step 4: Dynamic Filters */}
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

            {/* Live Preview Strip */}
            {builderPreview && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900">
                <div className="text-xs text-blue-900 dark:text-blue-200">
                  <strong>Live Preview:</strong> {builderPreview.rows.length.toLocaleString()}{' '}
                  {builderPreview.isGrouped ? 'grouped rows' : 'matching rows'} ({builderPreview.dateRangeLabel}) across{' '}
                  {builderPreview.columns.length} columns.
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

      {/* Clickable GL Drill-Down Modal */}
      <AccountDrilldownModal
        client={currentClient}
        target={drilldownTarget}
        onClose={() => setDrilldownTarget(null)}
      />
    </div>
  );
}
