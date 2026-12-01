import React, { useEffect, useMemo, useState } from 'react';
import {
  FileSpreadsheet,
  Plus,
  Save,
  Copy,
  Trash2,
  ArrowUp,
  ArrowDown,
  FileDown,
  Printer,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  SlidersHorizontal,
  Check,
  Sparkles,
} from 'lucide-react';
import type { Client } from '../types';
import { cn, generateCSV } from '../lib/utils';
import {
  formatAccountAmount,
  getClientLegalDisplayName,
  getCoaAccounts,
} from '../lib/accountingBalances';
import { printReportPage } from '../lib/reportPrint';
import {
  BUILT_IN_STATEMENT_TEMPLATES,
  evaluateStatementTemplate,
  loadSavedStatementTemplates,
  saveStatementTemplates,
  syncStatementTemplatesFromCloud,
  type StatementRowDef,
  type StatementTemplate,
} from '../lib/statementWriter';
import type { DrilldownTarget } from './ui/AccountDrilldownModal';

interface StatementWriterPanelProps {
  client: Client;
  onDrilldown: (target: DrilldownTarget) => void;
}

export function StatementWriterPanel({ client, onDrilldown }: StatementWriterPanelProps) {
  const currentYr = new Date().getFullYear();
  const [savedTemplates, setSavedTemplates] = useState<StatementTemplate[]>(() =>
    loadSavedStatementTemplates()
  );
  const allTemplates = useMemo(
    () => [...savedTemplates, ...BUILT_IN_STATEMENT_TEMPLATES],
    [savedTemplates]
  );

  const pickDefaultBuiltInForClient = (industry?: string | null): StatementTemplate => {
    const match = BUILT_IN_STATEMENT_TEMPLATES.find(
      t => t.statementType === 'income_statement' && t.industry === (industry || 'general-services')
    ) || BUILT_IN_STATEMENT_TEMPLATES[0];
    return {
      ...match,
      rows: match.rows.map(r => ({
        ...r,
        accountIds: r.accountIds ? [...r.accountIds] : undefined,
        formulaTerms: r.formulaTerms ? r.formulaTerms.map(t => ({ ...t })) : undefined,
      })),
    };
  };

  const [activeTemplate, setActiveTemplate] = useState<StatementTemplate>(() =>
    pickDefaultBuiltInForClient(client?.industry)
  );
  const [editMode, setEditMode] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);

  useEffect(() => {
    setEditMode(false);
    setSaveBanner(null);
    setActiveTemplate(prev => (prev.isBuiltIn ? pickDefaultBuiltInForClient(client?.industry) : prev));
  }, [client?.id, client?.industry]);

  // Sync memorized custom templates from Supabase across devices on mount
  useEffect(() => {
    let cancelled = false;
    void syncStatementTemplatesFromCloud().then(cloudTemplates => {
      if (cancelled || !cloudTemplates) return;
      setSavedTemplates(cloudTemplates);
      setActiveTemplate(prev => {
        const updated = cloudTemplates.find(t => t.id === prev.id);
        if (!updated) return prev;
        return {
          ...updated,
          rows: updated.rows.map(r => ({
            ...r,
            accountIds: r.accountIds ? [...r.accountIds] : undefined,
            formulaTerms: r.formulaTerms ? r.formulaTerms.map(t => ({ ...t })) : undefined,
          })),
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Period & display controls
  const [year, setYear] = useState<number>(currentYr);
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [showComparative, setShowComparative] = useState(true);
  const [showVariance, setShowVariance] = useState(false);
  const [showVerticalPct, setShowVerticalPct] = useState(false);
  const [showNotes, setShowNotes] = useState(true);
  const [expandedRowIds, setExpandedRowIds] = useState<string[]>([]);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);

  const startISO = customStart || `${year}-01-01`;
  const endISO = customEnd || `${year}-12-31`;
  const yearChoices = [currentYr + 1, currentYr, currentYr - 1, currentYr - 2, currentYr - 3];

  const coaAccounts = useMemo(() => getCoaAccounts(client), [client]);
  const evaluated = useMemo(
    () => evaluateStatementTemplate(client, activeTemplate, startISO, endISO),
    [activeTemplate, client, endISO, startISO]
  );

  const legalName = getClientLegalDisplayName(client);

  const handleSelectTemplate = (tpl: StatementTemplate) => {
    setActiveTemplate({
      ...tpl,
      rows: tpl.rows.map(r => ({
        ...r,
        accountIds: r.accountIds ? [...r.accountIds] : undefined,
        formulaTerms: r.formulaTerms ? r.formulaTerms.map(t => ({ ...t })) : undefined,
      })),
    });
    setEditMode(false);
    setEditingRowId(null);
    setSaveBanner(null);
  };

  const handleCloneToCustom = () => {
    const cloned: StatementTemplate = {
      ...activeTemplate,
      id: `stmt-custom-${Date.now()}`,
      name: `${activeTemplate.name} (Custom)`,
      isBuiltIn: false,
      rows: activeTemplate.rows.map(r => ({
        ...r,
        accountIds: r.accountIds ? [...r.accountIds] : undefined,
        formulaTerms: r.formulaTerms ? r.formulaTerms.map(t => ({ ...t })) : undefined,
      })),
    };
    setActiveTemplate(cloned);
    setEditMode(true);
    setSaveBanner(null);
  };

  const handleSaveTemplate = () => {
    const clean: StatementTemplate = {
      ...activeTemplate,
      id: activeTemplate.isBuiltIn ? `stmt-custom-${Date.now()}` : activeTemplate.id,
      name: activeTemplate.name.trim() || 'Custom Financial Statement',
      isBuiltIn: false,
      updatedAt: new Date().toISOString(),
    };
    const exists = savedTemplates.some(t => t.id === clean.id);
    const next = exists
      ? savedTemplates.map(t => (t.id === clean.id ? clean : t))
      : [clean, ...savedTemplates];
    setSavedTemplates(next);
    saveStatementTemplates(next);
    setActiveTemplate(clean);
    setSaveBanner('Template memorized — available across all your clients.');
  };

  const handleDeleteTemplate = (id: string) => {
    const next = savedTemplates.filter(t => t.id !== id);
    setSavedTemplates(next);
    saveStatementTemplates(next);
    if (activeTemplate.id === id) {
      handleSelectTemplate(BUILT_IN_STATEMENT_TEMPLATES[0]);
    }
  };

  // Row editor helpers
  const moveRow = (idx: number, delta: -1 | 1) => {
    setActiveTemplate(prev => {
      const target = idx + delta;
      if (target < 0 || target >= prev.rows.length) return prev;
      const rows = prev.rows.slice();
      const [item] = rows.splice(idx, 1);
      rows.splice(target, 0, item);
      return { ...prev, rows };
    });
  };

  const updateRow = (rowId: string, patch: Partial<StatementRowDef>) => {
    setActiveTemplate(prev => ({
      ...prev,
      rows: prev.rows.map(r => (r.id === rowId ? { ...r, ...patch } : r)),
    }));
  };

  const removeRow = (rowId: string) => {
    setActiveTemplate(prev => ({
      ...prev,
      rows: prev.rows.filter(r => r.id !== rowId),
    }));
    if (editingRowId === rowId) setEditingRowId(null);
  };

  const addNewRow = (kind: 'section_header' | 'account_group' | 'subtotal') => {
    const id = `row-${Date.now()}`;
    const newRow: StatementRowDef =
      kind === 'section_header'
        ? { id, kind, label: 'NEW SECTION' }
        : kind === 'account_group'
        ? {
            id,
            kind,
            label: 'New Combined Line',
            sign: activeTemplate.statementType === 'balance_sheet' ? 'debit' : 'debit',
            accountIds: [],
          }
        : { id, kind, label: 'New Subtotal', formulaTerms: [] };
    setActiveTemplate(prev => ({ ...prev, rows: [...prev.rows, newRow] }));
    setEditingRowId(id);
  };

  const assignUnmappedAccount = (accountId: string, targetRowId: string) => {
    if (!targetRowId) return;
    setActiveTemplate(prev => ({
      ...prev,
      rows: prev.rows.map(r => {
        if (r.id !== targetRowId) return r;
        const existing = r.accountIds ? [...r.accountIds] : [];
        if (!existing.includes(accountId)) existing.push(accountId);
        return { ...r, accountIds: existing };
      }),
    }));
  };

  const toggleExpandRow = (id: string) => {
    setExpandedRowIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleExportCsv = () => {
    const header = [
      'Line Item',
      ...(showNotes ? ['Note'] : []),
      String(year),
      ...(showVerticalPct ? ['%'] : []),
      ...(showComparative ? [String(year - 1)] : []),
      ...(showVariance ? ['Change', '% Change'] : []),
    ];
    const rows: any[][] = [
      [legalName],
      [activeTemplate.reportTitle],
      [evaluated.periodLabel],
      [],
      header,
      ...evaluated.rows.map(r => {
        if (r.def.kind === 'section_header') return [r.def.label];
        const isRatio = r.def.kind === 'ratio';
        const fmt = (v: number) => (isRatio ? `${v.toFixed(1)}%` : Number(v.toFixed(2)));
        return [
          r.def.label,
          ...(showNotes ? [r.def.noteRef || ''] : []),
          fmt(r.current),
          ...(showVerticalPct ? [r.verticalPct !== null ? `${r.verticalPct.toFixed(1)}%` : ''] : []),
          ...(showComparative ? [fmt(r.prior)] : []),
          ...(showVariance
            ? [
                isRatio ? `${r.variance.toFixed(1)}pp` : Number(r.variance.toFixed(2)),
                r.variancePct !== null ? `${r.variancePct.toFixed(1)}%` : '',
              ]
            : []),
        ];
      }),
    ];
    const slug = activeTemplate.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    generateCSV(`${slug}-${endISO}.csv`, rows);
  };

  const groupRowsForMapping = activeTemplate.rows.filter(
    r => r.kind === 'account_group' && !r.isNetIncomeLine
  );

  return (
    <div className="space-y-4">
      {/* Template Picker & Actions Bar */}
      <div className="no-print print:hidden bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-blue-600" />
            <h2 className="text-sm font-black text-slate-900 dark:text-white">
              Financial Statement Writer (PFRS / Custom Templates)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEditMode(v => !v)}
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all',
                editMode
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
              )}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {editMode ? 'Done Designing' : 'Design Layout'}
            </button>

            <button
              type="button"
              onClick={handleCloneToCustom}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              <Copy className="w-3.5 h-3.5" />
              Clone Template
            </button>

            <button
              type="button"
              onClick={handleSaveTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Save className="w-3.5 h-3.5" />
              Memorize Template
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              <FileDown className="w-3.5 h-3.5" />
              CSV
            </button>

            <button
              type="button"
              onClick={() =>
                printReportPage(activeTemplate.reportTitle, {
                  orientation: showVariance || showVerticalPct ? 'landscape' : 'portrait',
                  subtitle: evaluated.periodLabel,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / PDF
            </button>
          </div>
        </div>

        {/* Template Chips */}
        <div className="flex flex-wrap gap-1.5">
          {allTemplates.map(tpl => {
            const isActive = tpl.id === activeTemplate.id;
            return (
              <div key={tpl.id} className="inline-flex items-center">
                <button
                  type="button"
                  onClick={() => handleSelectTemplate(tpl)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all',
                    isActive
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                  )}
                >
                  {!tpl.isBuiltIn && <Sparkles className="w-3 h-3 text-amber-500" />}
                  {tpl.name}
                </button>
                {!tpl.isBuiltIn && (
                  <button
                    type="button"
                    onClick={() => handleDeleteTemplate(tpl.id)}
                    title="Delete custom template"
                    className="ml-0.5 p-1 text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Period & Column Toggles */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <select
            value={year}
            onChange={e => {
              setYear(Number(e.target.value));
              setCustomStart('');
              setCustomEnd('');
            }}
            className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          >
            {yearChoices.map(y => (
              <option key={y} value={y}>
                Year {y}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5 text-xs">
            <input
              type="date"
              value={startISO}
              onChange={e => setCustomStart(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
            <span className="text-slate-400">to</span>
            <input
              type="date"
              value={endISO}
              onChange={e => setCustomEnd(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowComparative(v => !v)}
            className={cn(
              'px-2.5 py-1.5 text-xs font-bold rounded-lg border',
              showComparative ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-50 dark:bg-slate-950 text-slate-600 border-slate-200 dark:border-slate-700'
            )}
          >
            Comparative ({year - 1})
          </button>
          <button
            type="button"
            onClick={() => setShowVerticalPct(v => !v)}
            className={cn(
              'px-2.5 py-1.5 text-xs font-bold rounded-lg border',
              showVerticalPct ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-50 dark:bg-slate-950 text-slate-600 border-slate-200 dark:border-slate-700'
            )}
          >
            Vertical %
          </button>
          <button
            type="button"
            onClick={() => setShowVariance(v => !v)}
            className={cn(
              'px-2.5 py-1.5 text-xs font-bold rounded-lg border',
              showVariance ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-slate-50 dark:bg-slate-950 text-slate-600 border-slate-200 dark:border-slate-700'
            )}
          >
            ₱ &amp; % Variance
          </button>
          <button
            type="button"
            onClick={() => setShowNotes(v => !v)}
            className={cn(
              'px-2.5 py-1.5 text-xs font-bold rounded-lg border',
              showNotes ? 'bg-slate-800 text-white border-slate-800 dark:bg-slate-200 dark:text-slate-900' : 'bg-slate-50 dark:bg-slate-950 text-slate-600 border-slate-200 dark:border-slate-700'
            )}
          >
            Note Refs
          </button>
        </div>

        {saveBanner && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold">
            <Check className="w-4 h-4" />
            {saveBanner}
          </div>
        )}
      </div>

      {/* Unmapped Active Accounts Alert (QSW Missing Accounts Toolbox) */}
      {evaluated.unmappedActiveAccounts.length > 0 && (
        <div className="no-print print:hidden bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4" />
            {evaluated.unmappedActiveAccounts.length} Active GL Account{evaluated.unmappedActiveAccounts.length === 1 ? '' : 's'} Not Yet Mapped to This Statement
          </div>
          <div className="space-y-1.5">
            {evaluated.unmappedActiveAccounts.map(acc => (
              <div key={acc.accountId} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white/80 dark:bg-slate-900/60 px-3 py-1.5 rounded-lg">
                <span>
                  <strong className="font-mono">{acc.accountId}</strong> — {acc.accountName}{' '}
                  <span className="text-slate-400">({acc.accountType} · {formatAccountAmount(acc.current)})</span>
                </span>
                <select
                  defaultValue=""
                  onChange={e => assignUnmappedAccount(acc.accountId, e.target.value)}
                  className="px-2 py-1 text-xs rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900"
                >
                  <option value="">Assign to line...</option>
                  {groupRowsForMapping.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Designer Controls (when Edit Mode is active) */}
      {editMode && (
        <div className="no-print print:hidden bg-white dark:bg-slate-900 rounded-2xl border-2 border-blue-200 dark:border-blue-800 p-4 space-y-3 shadow-sm">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Template Name</label>
              <input
                type="text"
                value={activeTemplate.name}
                onChange={e => setActiveTemplate(prev => ({ ...prev, name: e.target.value }))}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Statement Heading</label>
              <input
                type="text"
                value={activeTemplate.reportTitle}
                onChange={e => setActiveTemplate(prev => ({ ...prev, reportTitle: e.target.value }))}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Footer Note</label>
              <input
                type="text"
                value={activeTemplate.footerNote || ''}
                onChange={e => setActiveTemplate(prev => ({ ...prev, footerNote: e.target.value }))}
                placeholder="e.g., Prepared in accordance with PFRS for SMEs"
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <span className="text-xs font-bold text-slate-500">Add Row:</span>
            <button type="button" onClick={() => addNewRow('section_header')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-bold hover:bg-slate-200">
              <Plus className="w-3 h-3" /> Section Header
            </button>
            <button type="button" onClick={() => addNewRow('account_group')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-xs font-bold hover:bg-blue-100">
              <Plus className="w-3 h-3" /> Combined Account Line
            </button>
            <button type="button" onClick={() => addNewRow('subtotal')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100">
              <Plus className="w-3 h-3" /> Subtotal Row
            </button>
          </div>
        </div>
      )}

      {/* Printable Formal Financial Statement */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-6 md:p-8">
        <div className="text-center mb-6 space-y-1">
          <div className="text-base font-black uppercase tracking-wide text-slate-900 dark:text-white">
            {legalName}
          </div>
          <div className="text-sm font-bold uppercase text-slate-700 dark:text-slate-200">
            {activeTemplate.reportTitle}
          </div>
          <div className="text-xs text-slate-500">{evaluated.periodLabel}</div>
          <div className="text-[11px] text-slate-400">(Amounts in Philippine Peso)</div>
        </div>

        <div className="max-w-4xl mx-auto overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b-2 border-slate-800 dark:border-slate-200 text-xs uppercase text-slate-500 font-bold">
                <th className="py-2 text-left">Line Item</th>
                {showNotes && <th className="py-2 text-center w-20">Note</th>}
                <th className="py-2 text-right w-32">{year}</th>
                {showVerticalPct && <th className="py-2 text-right w-20">%</th>}
                {showComparative && <th className="py-2 text-right w-32">{year - 1}</th>}
                {showVariance && (
                  <>
                    <th className="py-2 text-right w-28">Change</th>
                    <th className="py-2 text-right w-20">% Chg</th>
                  </>
                )}
                {editMode && <th className="no-print py-2 text-right w-28">Layout</th>}
              </tr>
            </thead>
            <tbody>
              {evaluated.rows.map((r, idx) => {
                const isExpanded = expandedRowIds.includes(r.def.id);
                const isEditingThis = editMode && editingRowId === r.def.id;
                const isRatio = r.def.kind === 'ratio';
                const fmtVal = (v: number) => (isRatio ? `${v.toFixed(1)}%` : formatAccountAmount(v));

                if (r.def.kind === 'section_header') {
                  return (
                    <tr key={r.def.id}>
                      <td
                        colSpan={2 + (showNotes ? 1 : 0) + (showVerticalPct ? 1 : 0) + (showComparative ? 1 : 0) + (showVariance ? 2 : 0)}
                        className="pt-5 pb-1.5 font-black uppercase text-xs tracking-wider text-slate-900 dark:text-white"
                      >
                        {editMode ? (
                          <input
                            type="text"
                            value={r.def.label}
                            onChange={e => updateRow(r.def.id, { label: e.target.value })}
                            className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-black uppercase text-xs"
                          />
                        ) : (
                          r.def.label
                        )}
                      </td>
                      {editMode && (
                        <td className="no-print pt-5 pb-1.5 text-right whitespace-nowrap">
                          <button type="button" onClick={() => moveRow(idx, -1)} className="p-1 text-slate-400 hover:text-slate-700"><ArrowUp className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => moveRow(idx, 1)} className="p-1 text-slate-400 hover:text-slate-700"><ArrowDown className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => removeRow(r.def.id)} className="p-1 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                        </td>
                      )}
                    </tr>
                  );
                }

                return (
                  <React.Fragment key={r.def.id}>
                    <tr
                      className={cn(
                        r.def.kind === 'subtotal' && 'font-bold border-t border-slate-300 dark:border-slate-700',
                        r.def.isGrandTotal && 'border-t-2 border-b-4 border-double border-slate-900 dark:border-slate-100 text-base',
                        isRatio && 'italic text-xs text-slate-500'
                      )}
                    >
                      <td className={cn('py-1.5', r.def.kind === 'account_group' && 'pl-4')}>
                        <div className="flex items-center gap-1.5">
                          {r.def.kind === 'account_group' && r.matchedAccounts.length > 0 && (
                            <button
                              type="button"
                              onClick={() => toggleExpandRow(r.def.id)}
                              className="no-print p-0.5 text-slate-400 hover:text-blue-600"
                              title="Show/hide underlying accounts"
                            >
                              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            </button>
                          )}
                          {editMode ? (
                            <input
                              type="text"
                              value={r.def.label}
                              onChange={e => updateRow(r.def.id, { label: e.target.value })}
                              className="flex-1 px-2 py-0.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                            />
                          ) : (
                            <span>{r.def.label}</span>
                          )}
                        </div>
                      </td>

                      {showNotes && (
                        <td className="py-1.5 text-center text-xs text-slate-500">
                          {editMode ? (
                            <input
                              type="text"
                              value={r.def.noteRef || ''}
                              onChange={e => updateRow(r.def.id, { noteRef: e.target.value })}
                              placeholder="Note #"
                              className="w-16 text-center px-1 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                            />
                          ) : (
                            r.def.noteRef || ''
                          )}
                        </td>
                      )}

                      <td className="py-1.5 text-right font-mono tabular-nums">{fmtVal(r.current)}</td>

                      {showVerticalPct && (
                        <td className="py-1.5 text-right font-mono text-xs text-slate-500">
                          {r.verticalPct !== null ? `${r.verticalPct.toFixed(1)}%` : ''}
                        </td>
                      )}

                      {showComparative && (
                        <td className="py-1.5 text-right font-mono tabular-nums text-slate-500">
                          {fmtVal(r.prior)}
                        </td>
                      )}

                      {showVariance && (
                        <>
                          <td
                            className={cn(
                              'py-1.5 text-right font-mono text-xs',
                              r.variance > 0.004 ? 'text-emerald-600' : r.variance < -0.004 ? 'text-rose-600' : 'text-slate-400'
                            )}
                          >
                            {isRatio ? `${r.variance.toFixed(1)}pp` : formatAccountAmount(r.variance)}
                          </td>
                          <td className="py-1.5 text-right font-mono text-xs text-slate-500">
                            {r.variancePct !== null ? `${r.variancePct > 0 ? '+' : ''}${r.variancePct.toFixed(1)}%` : '—'}
                          </td>
                        </>
                      )}

                      {editMode && (
                        <td className="no-print py-1.5 text-right whitespace-nowrap">
                          {r.def.kind === 'account_group' && !r.def.isNetIncomeLine && (
                            <button
                              type="button"
                              onClick={() => setEditingRowId(isEditingThis ? null : r.def.id)}
                              className="px-1.5 py-0.5 mr-1 rounded text-[10px] font-bold bg-blue-50 text-blue-700 hover:bg-blue-100"
                            >
                              Map
                            </button>
                          )}
                          <button type="button" onClick={() => moveRow(idx, -1)} className="p-1 text-slate-400 hover:text-slate-700"><ArrowUp className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => moveRow(idx, 1)} className="p-1 text-slate-400 hover:text-slate-700"><ArrowDown className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => removeRow(r.def.id)} className="p-1 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                        </td>
                      )}
                    </tr>

                    {/* Expanded underlying GL accounts (with clickable drill-down) */}
                    {isExpanded &&
                      r.matchedAccounts.map(acc => (
                        <tr key={`${r.def.id}-${acc.accountId}`} className="text-xs text-slate-500 bg-slate-50/50 dark:bg-slate-800/30">
                          <td className="pl-10 py-1">
                            <button
                              type="button"
                              data-print-text="true"
                              onClick={() =>
                                onDrilldown({
                                  accountId: acc.accountId,
                                  accountName: acc.accountName,
                                  year,
                                  mode: activeTemplate.statementType === 'balance_sheet' ? 'asof' : 'ytd',
                                })
                              }
                              className="text-blue-600 dark:text-blue-400 hover:underline text-left"
                            >
                              {acc.accountId} — {acc.accountName}
                            </button>
                          </td>
                          {showNotes && <td />}
                          <td className="py-1 text-right font-mono">{formatAccountAmount(acc.current)}</td>
                          {showVerticalPct && <td />}
                          {showComparative && <td className="py-1 text-right font-mono">{formatAccountAmount(acc.prior)}</td>}
                          {showVariance && (
                            <>
                              <td />
                              <td />
                            </>
                          )}
                          {editMode && <td className="no-print" />}
                        </tr>
                      ))}

                    {/* Inline COA Account Mapper when "Map" is clicked in Edit Mode */}
                    {isEditingThis && (
                      <tr className="no-print bg-blue-50/60 dark:bg-blue-950/30">
                        <td
                          colSpan={3 + (showNotes ? 1 : 0) + (showVerticalPct ? 1 : 0) + (showComparative ? 1 : 0) + (showVariance ? 2 : 0)}
                          className="p-3"
                        >
                          <div className="text-xs font-bold text-blue-800 dark:text-blue-200 mb-2">
                            Select COA accounts to combine into "{r.def.label}":
                          </div>
                          <div className="max-h-40 overflow-y-auto flex flex-wrap gap-1.5">
                            {coaAccounts.map(a => {
                              const idStr = String(a.id);
                              const checked = Boolean(r.def.accountIds?.includes(idStr));
                              return (
                                <button
                                  key={idStr}
                                  type="button"
                                  onClick={() => {
                                    const cur = r.def.accountIds ? [...r.def.accountIds] : [];
                                    const next = checked
                                      ? cur.filter(x => x !== idStr)
                                      : [...cur, idStr];
                                    updateRow(r.def.id, { accountIds: next });
                                  }}
                                  className={cn(
                                    'px-2 py-1 rounded-md text-[11px] font-semibold border',
                                    checked
                                      ? 'bg-blue-600 text-white border-blue-600'
                                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                                  )}
                                >
                                  {idStr} — {a.name}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>

          {activeTemplate.footerNote && (
            <div className="mt-6 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 italic">
              {activeTemplate.footerNote}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
