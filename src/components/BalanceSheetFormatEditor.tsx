import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, RotateCcw, Save, Trash2, X, AlertTriangle } from 'lucide-react';
import type { ClientIndustry } from '../types';
import {
  BS_ACCOUNT_TYPES,
  INDUSTRY_FORMAT_LABELS,
  UNMAPPED_ASSETS_ID,
  UNMAPPED_EQUITY_ID,
  UNMAPPED_LIABILITIES_ID,
  getDefaultBalanceSheetTemplate,
  isValidBsPattern,
  newBsLineId,
  type BalanceSheetTemplate,
  type BsComputation,
  type BsLineKind,
  type BsSide,
  type BsTemplateLine,
} from '../lib/balanceSheetTemplates';
import { formatAccountAmount } from '../lib/accountingBalances';

interface Props {
  draft: BalanceSheetTemplate;
  onChange: (next: BalanceSheetTemplate) => void;
  onSave: () => void;
  onCancel: () => void;
  saving?: boolean;
  computation: BsComputation;
  clientIndustry: ClientIndustry;
  showCodes: boolean;
  initialTab?: 'layout' | 'mapping';
}

const input = 'w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500';
const btn = 'inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40';
const kindBadge: Record<BsLineKind, string> = {
  header: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  group: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300',
  net_income: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  subtotal: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
};
const kindName: Record<BsLineKind, string> = {
  header: 'Section',
  group: 'Line group',
  net_income: 'Net Income',
  subtotal: 'Subtotal',
};

const SIDE_LABELS: Record<BsSide, string> = {
  assets: 'Assets',
  liabilities: 'Liabilities',
  equity: 'Equity',
};

export function BalanceSheetFormatEditor({
  draft,
  onChange,
  onSave,
  onCancel,
  saving,
  computation,
  clientIndustry,
  showCodes,
  initialTab = 'layout',
}: Props) {
  const [expandedRules, setExpandedRules] = useState<Record<string, boolean>>({});
  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});
  const [groupAccountSearch, setGroupAccountSearch] = useState<Record<string, string>>({});
  const [mapFilter, setMapFilter] = useState('');
  const [tab, setTab] = useState<'layout' | 'mapping'>(initialTab);

  const set = (patch: Partial<BalanceSheetTemplate>) => onChange({ ...draft, ...patch, customized: true });
  const setLines = (lines: BsTemplateLine[]) => set({ lines });
  const updateLine = (id: string, patch: Partial<BsTemplateLine>) =>
    setLines(draft.lines.map(l => (l.id === id ? { ...l, ...patch } : l)));

  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= draft.lines.length) return;
    const next = [...draft.lines];
    [next[idx], next[j]] = [next[j], next[idx]];
    setLines(next);
  };

  const remove = (id: string) => {
    const line = draft.lines.find(l => l.id === id);
    if (!line) return;
    if (
      !window.confirm(
        `Remove "${line.label}"?${
          line.kind === 'group'
            ? ' Accounts in this group will fall back to the next matching group (or "Unmapped").'
            : ''
        }`
      )
    ) {
      return;
    }
    const assignments = Object.fromEntries(Object.entries(draft.assignments).filter(([, g]) => g !== id));
    onChange({ ...draft, lines: draft.lines.filter(l => l.id !== id), assignments, customized: true });
  };

  const inferSideNear = (afterIdx?: number): BsSide => {
    const idx = afterIdx != null ? afterIdx : draft.lines.length - 1;
    for (let i = Math.min(idx, draft.lines.length - 1); i >= 0; i--) {
      if (draft.lines[i].side) return draft.lines[i].side!;
    }
    return 'assets';
  };

  const add = (kind: BsLineKind, afterIdx?: number) => {
    const side = inferSideNear(afterIdx);
    const line: BsTemplateLine =
      kind === 'header'
        ? { id: newBsLineId(kind), kind, label: 'NEW SECTION', level: 2, side }
        : kind === 'group'
        ? {
            id: newBsLineId(kind),
            kind,
            label: 'New line group',
            side,
            showDetail: true,
            accountTypes: [],
          }
        : kind === 'net_income'
        ? { id: newBsLineId(kind), kind, label: 'Current Year Net Income (Loss)', side: 'equity' }
        : {
            id: newBsLineId(kind),
            kind,
            label: 'NEW SUBTOTAL',
            mode: 'section',
            side,
            emphasis: 'strong',
          };
    const next = [...draft.lines];
    let at: number;
    if (afterIdx != null) at = afterIdx + 1;
    else {
      const last = next[next.length - 1];
      at = last?.kind === 'subtotal' && last.emphasis === 'final' ? next.length - 1 : next.length;
    }
    next.splice(at, 0, line);
    setLines(next);
  };

  const resetTo = (industry: ClientIndustry) => {
    if (
      !window.confirm(
        `Replace the current Balance Sheet format with the ${INDUSTRY_FORMAT_LABELS[industry]} default? Your custom sections and account mappings will be discarded (not saved until you click Save).`
      )
    ) {
      return;
    }
    onChange({
      ...getDefaultBalanceSheetTemplate(industry),
      hideZeroLines: draft.hideZeroLines,
      customized: industry !== clientIndustry,
    });
  };

  const groups = draft.lines.filter(l => l.kind === 'group');
  const groupLabel = (id?: string) => {
    if (id === UNMAPPED_ASSETS_ID) return 'Other Assets (Unmapped)';
    if (id === UNMAPPED_LIABILITIES_ID) return 'Other Liabilities (Unmapped)';
    if (id === UNMAPPED_EQUITY_ID) return 'Other Equity (Unmapped)';
    return groups.find(g => g.id === id)?.label || '—';
  };
  const badPatterns = draft.lines.filter(
    l =>
      l.kind === 'group' &&
      (!isValidBsPattern(l.namePattern) || !isValidBsPattern(l.ancestorPattern) || !isValidBsPattern(l.excludePattern))
  );

  const mapRows = useMemo(() => {
    const q = mapFilter.trim().toLowerCase();
    return computation.accounts
      .filter(a => !q || `${a.account_id} ${a.account_name} ${a.account_type}`.toLowerCase().includes(q))
      .sort((a, b) => a.account_id.localeCompare(b.account_id, undefined, { numeric: true }));
  }, [computation.accounts, mapFilter]);

  const setAssignment = (accountId: string, groupId: string) => {
    const assignments = { ...draft.assignments };
    if (groupId) assignments[accountId] = groupId;
    else delete assignments[accountId];
    set({ assignments });
  };

  return (
    <div className="no-print mx-4 md:mx-6 mt-3 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-slate-900/60 p-4 text-xs">
      <div className="flex flex-wrap items-center gap-2 justify-between mb-3">
        <div>
          <div className="text-sm font-bold text-slate-900 dark:text-white">Customize Balance Sheet Format</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Based on <b>{INDUSTRY_FORMAT_LABELS[draft.industry]}</b> format
            {draft.customized ? ' (customized)' : ' (industry default)'} · changes preview live below · Assets = Liabilities + Equity always ties to the General Ledger.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className={`${input} w-auto`}
            value=""
            onChange={e => {
              if (e.target.value) resetTo(e.target.value as ClientIndustry);
            }}
            title="Start over from an industry default"
          >
            <option value="">Reset / start from industry…</option>
            {(Object.keys(INDUSTRY_FORMAT_LABELS) as ClientIndustry[]).map(k => (
              <option key={k} value={k}>
                {INDUSTRY_FORMAT_LABELS[k]}
                {k === clientIndustry ? ' (client industry)' : ''}
              </option>
            ))}
          </select>
          <button type="button" className={btn} onClick={() => resetTo(clientIndustry)}>
            <RotateCcw className="h-3 w-3" />
            Reset to default
          </button>
          <button type="button" className={btn} onClick={onCancel}>
            <X className="h-3 w-3" />
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || badPatterns.length > 0}
            onClick={onSave}
            className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Save className="h-3 w-3" />
            {saving ? 'Saving…' : 'Save format'}
          </button>
        </div>
      </div>

      {computation.unmapped.length > 0 && (
        <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-2 text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <div>
            {computation.unmapped.length} account(s) don't match any line group and are shown under <b>Unmapped</b>. Assign them in the{' '}
            <button type="button" className="underline font-semibold" onClick={() => setTab('mapping')}>
              Account Mapping
            </button>{' '}
            tab.
          </div>
        </div>
      )}
      {badPatterns.length > 0 && (
        <div className="mb-3 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-2 text-rose-700 dark:text-rose-300">
          Invalid matching pattern in: {badPatterns.map(b => b.label).join(', ')}. Fix before saving.
        </div>
      )}

      <div className="flex gap-1 mb-3">
        {(['layout', 'mapping'] as const).map(t => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-3 py-1 rounded-md text-[11px] font-bold border ${
              tab === t
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            {t === 'layout' ? 'Layout & Subtotals' : `Account Mapping (${computation.accounts.length})`}
          </button>
        ))}
        <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={draft.hideZeroLines}
            onChange={e => set({ hideZeroLines: e.target.checked })}
          />
          Hide zero-balance lines
        </label>
      </div>

      {tab === 'layout' && (
        <div className="space-y-1.5">
          {draft.lines.map((l, idx) => {
            const g = computation.rows.find(r => r.id === l.id);
            const amount = g && g.kind !== 'header' ? g.cur : null;
            const memberCount = g && g.kind === 'group' ? g.accounts.length : 0;
            const open = !!expandedRules[l.id];
            const acctOpen = !!expandedAccounts[l.id];
            const acctQuery = (groupAccountSearch[l.id] || '').trim().toLowerCase();
            return (
              <div
                key={l.id}
                className={`rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-2 ${
                  l.kind === 'group' || l.kind === 'net_income' ? 'ml-4' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${kindBadge[l.kind]}`}>
                    {kindName[l.kind]}
                  </span>
                  <input
                    className={`${input} flex-1 min-w-[180px] ${l.kind !== 'group' && l.kind !== 'net_income' ? 'font-bold uppercase' : ''}`}
                    value={l.label}
                    onChange={e => updateLine(l.id, { label: e.target.value })}
                  />
                  {l.kind === 'header' && (
                    <select
                      className={`${input} w-auto`}
                      value={String(l.level || 2)}
                      onChange={e => updateLine(l.id, { level: Number(e.target.value) === 1 ? 1 : 2 })}
                      title="Heading level"
                    >
                      <option value="1">Major Header</option>
                      <option value="2">Sub-section</option>
                    </select>
                  )}
                  {l.kind === 'group' && (
                    <>
                      <select
                        className={`${input} w-auto`}
                        value={l.side || 'assets'}
                        onChange={e => updateLine(l.id, { side: e.target.value as BsSide })}
                        title="Balance Sheet side"
                      >
                        <option value="assets">Assets</option>
                        <option value="liabilities">Liabilities</option>
                        <option value="equity">Equity</option>
                      </select>
                      <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={l.showDetail !== false}
                          onChange={e => updateLine(l.id, { showDetail: e.target.checked })}
                        />
                        List accounts
                      </label>
                      <button
                        type="button"
                        className={btn}
                        onClick={() => setExpandedAccounts(s => ({ ...s, [l.id]: !acctOpen }))}
                        title="Pick COA accounts for this line"
                      >
                        {acctOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        Accounts ({memberCount})
                      </button>
                      <button
                        type="button"
                        className={btn}
                        onClick={() => setExpandedRules(s => ({ ...s, [l.id]: !open }))}
                      >
                        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        Rules
                      </button>
                    </>
                  )}
                  {l.kind === 'subtotal' && (
                    <>
                      <select
                        className={`${input} w-auto`}
                        value={l.mode || 'section'}
                        onChange={e => updateLine(l.id, { mode: e.target.value as any })}
                      >
                        <option value="section">Section total (since previous subtotal)</option>
                        <option value="side">Major side total (Assets / Liab / Equity)</option>
                        <option value="liab_equity">Total Liabilities &amp; Equity</option>
                      </select>
                      {l.mode === 'side' && (
                        <select
                          className={`${input} w-auto`}
                          value={l.side || 'assets'}
                          onChange={e => updateLine(l.id, { side: e.target.value as BsSide })}
                        >
                          <option value="assets">Total Assets</option>
                          <option value="liabilities">Total Liabilities</option>
                          <option value="equity">Total Equity</option>
                        </select>
                      )}
                      <select
                        className={`${input} w-auto`}
                        value={l.emphasis || 'strong'}
                        onChange={e => updateLine(l.id, { emphasis: e.target.value as any })}
                      >
                        <option value="normal">Normal</option>
                        <option value="strong">Bold</option>
                        <option value="final">Final (double rule)</option>
                      </select>
                    </>
                  )}
                  {amount !== null && (
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 w-28 text-right">
                      {formatAccountAmount(amount)}
                    </span>
                  )}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className={btn}
                      disabled={idx === 0}
                      onClick={() => move(idx, -1)}
                      title="Move up"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      className={btn}
                      disabled={idx === draft.lines.length - 1}
                      onClick={() => move(idx, 1)}
                      title="Move down"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <select
                      className={`${input} w-auto`}
                      value=""
                      onChange={e => {
                        if (e.target.value) add(e.target.value as BsLineKind, idx);
                      }}
                      title="Insert below"
                    >
                      <option value="">+ below</option>
                      <option value="header">Section</option>
                      <option value="group">Line group</option>
                      <option value="subtotal">Subtotal</option>
                    </select>
                    <button
                      type="button"
                      className={`${btn} text-rose-600`}
                      onClick={() => remove(l.id)}
                      title="Remove"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {l.kind === 'group' && acctOpen && (
                  <div className="mt-2 border-t border-slate-100 dark:border-slate-800 pt-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                      <span className="text-[10px] font-bold uppercase text-slate-500">
                        Select COA accounts for "{l.label}"
                      </span>
                      <input
                        className={`${input} max-w-[220px]`}
                        placeholder="Search COA accounts…"
                        value={groupAccountSearch[l.id] || ''}
                        onChange={e => setGroupAccountSearch(s => ({ ...s, [l.id]: e.target.value }))}
                      />
                    </div>
                    <div className="max-h-48 overflow-y-auto grid gap-1 sm:grid-cols-2 rounded border border-slate-100 dark:border-slate-800 p-2 bg-slate-50/60 dark:bg-slate-900/50">
                      {computation.accounts
                        .filter(
                          a =>
                            !acctQuery ||
                            `${a.account_id} ${a.account_name} ${a.account_type}`.toLowerCase().includes(acctQuery)
                        )
                        .sort((a, b) => a.account_id.localeCompare(b.account_id, undefined, { numeric: true }))
                        .map(a => {
                          const assignedGroup = computation.groupOf.get(a.account_id);
                          const isHere = assignedGroup === l.id;
                          const isManualHere = draft.assignments[a.account_id] === l.id;
                          return (
                            <label
                              key={a.account_id}
                              className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] cursor-pointer ${
                                isHere
                                  ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200 font-medium'
                                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isHere}
                                onChange={e => {
                                  if (e.target.checked) setAssignment(a.account_id, l.id);
                                  else if (isManualHere) setAssignment(a.account_id, '');
                                  else {
                                    const fallback = groups.find(gr => gr.id !== l.id && gr.side === l.side) || groups.find(gr => gr.id !== l.id);
                                    if (fallback) setAssignment(a.account_id, fallback.id);
                                  }
                                }}
                              />
                              <span className="font-mono text-[10px] text-slate-500">{a.account_id}</span>
                              <span className="truncate flex-1">{a.account_name}</span>
                              {!isHere && assignedGroup && (
                                <span className="text-[10px] text-slate-400 truncate max-w-[110px]">
                                  → {groupLabel(assignedGroup)}
                                </span>
                              )}
                            </label>
                          );
                        })}
                    </div>
                  </div>
                )}

                {l.kind === 'group' && open && (
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 border-t border-slate-100 dark:border-slate-800 pt-2">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500 mb-1">Auto-match account types</div>
                      <div className="flex flex-wrap gap-1.5">
                        {BS_ACCOUNT_TYPES.map(t => {
                          const on = (l.accountTypes || []).includes(t);
                          return (
                            <label key={t} className="inline-flex items-center gap-1 text-[11px] capitalize">
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={e => {
                                  const setTypes = new Set(l.accountTypes || []);
                                  if (e.target.checked) setTypes.add(t);
                                  else setTypes.delete(t);
                                  updateLine(l.id, { accountTypes: Array.from(setTypes) });
                                }}
                              />
                              {t}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">
                          Match account or parent header (regex, optional)
                        </label>
                        <input
                          className={`${input} ${!isValidBsPattern(l.ancestorPattern) ? 'border-rose-500' : ''}`}
                          placeholder="e.g. cash|bank|petty cash"
                          value={l.ancestorPattern || ''}
                          onChange={e => updateLine(l.id, { ancestorPattern: e.target.value || undefined })}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <div>
                          <label className="text-[10px] font-bold uppercase text-slate-500">Account name regex</label>
                          <input
                            className={`${input} ${!isValidBsPattern(l.namePattern) ? 'border-rose-500' : ''}`}
                            placeholder="optional"
                            value={l.namePattern || ''}
                            onChange={e => updateLine(l.id, { namePattern: e.target.value || undefined })}
                          />
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-slate-500">Exclude regex</label>
                          <input
                            className={`${input} ${!isValidBsPattern(l.excludePattern) ? 'border-rose-500' : ''}`}
                            placeholder="optional"
                            value={l.excludePattern || ''}
                            onChange={e => updateLine(l.id, { excludePattern: e.target.value || undefined })}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button type="button" className={btn} onClick={() => add('header')}>
              <Plus className="h-3 w-3" />
              Add section
            </button>
            <button type="button" className={btn} onClick={() => add('group')}>
              <Plus className="h-3 w-3" />
              Add line group
            </button>
            <button type="button" className={btn} onClick={() => add('subtotal')}>
              <Plus className="h-3 w-3" />
              Add subtotal
            </button>
          </div>
        </div>
      )}

      {tab === 'mapping' && (
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <input
              className={`${input} max-w-xs`}
              placeholder="Filter accounts by code, name or type…"
              value={mapFilter}
              onChange={e => setMapFilter(e.target.value)}
            />
            <span className="text-[11px] text-slate-500">
              {Object.keys(draft.assignments).length} manual override(s)
            </span>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase text-slate-500">
                <tr>
                  <th className="py-1.5 px-2 text-left">Account</th>
                  <th className="py-1.5 px-2 text-left">Type</th>
                  <th className="py-1.5 px-2 text-right">Current</th>
                  <th className="py-1.5 px-2 text-left">Assigned line group</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {mapRows.map(a => {
                  const manual = draft.assignments[a.account_id] || '';
                  const effective = computation.groupOf.get(a.account_id);
                  return (
                    <tr key={a.account_id}>
                      <td className="py-1 px-2 text-slate-800 dark:text-slate-100">
                        {showCodes && <span className="font-mono text-[10px] text-slate-400 mr-1.5">{a.account_id}</span>}
                        {a.account_name}
                      </td>
                      <td className="py-1 px-2 text-slate-500">{a.account_type}</td>
                      <td className="py-1 px-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatAccountAmount(a.cur)}
                      </td>
                      <td className="py-1 px-2">
                        <select
                          className={`${input} ${manual ? 'border-blue-400 dark:border-blue-600' : ''}`}
                          value={manual}
                          onChange={e => setAssignment(a.account_id, e.target.value)}
                        >
                          <option value="">Auto ({groupLabel(effective)})</option>
                          {groups.map(gr => (
                            <option key={gr.id} value={gr.id}>
                              [{SIDE_LABELS[gr.side || 'assets']}] {gr.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
                {mapRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-slate-400">
                      No matching Balance Sheet accounts.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
