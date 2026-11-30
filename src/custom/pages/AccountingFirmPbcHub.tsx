/**
 * AccountingFirmPbcHub.tsx — PBC (Prepared-By-Client) Document Request Hub.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { FolderCheck, Copy, Trash2, Plus } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { PageHeader } from '../../components/ui/PageHeader';
import { toast } from '../../components/ui/Toast';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import {
  loadFirmPbcRequests,
  saveFirmPbcRequestList,
  buildDefaultPbcChecklist,
  type FirmPbcRequestItem,
  type PbcItemStatus,
  type PbcCategory,
} from '../../lib/firmPracticeStore';

interface Props {
  Universal?: React.ComponentType<any>;
}

const CATEGORIES: PbcCategory[] = ['Bank', 'Sales', 'Purchases', 'Tax Certificates', 'Payroll', 'Corporate / Other'];
const NEXT: Record<PbcItemStatus, PbcItemStatus> = {
  requested: 'uploaded',
  uploaded: 'incomplete',
  incomplete: 'verified',
  verified: 'requested',
};
const STATUS_STYLE: Record<PbcItemStatus, string> = {
  requested: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  uploaded: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  incomplete: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  verified: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
};

const defaultPeriod = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export default function AccountingFirmPbcHub({ Universal }: Props) {
  const { currentClient } = useAccounting();
  const [mode, setMode] = useState<'pbc' | 'vault'>('pbc');
  const [periodYm, setPeriodYm] = useState<string>(defaultPeriod);
  const [items, setItems] = useState<FirmPbcRequestItem[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState<PbcCategory>('Corporate / Other');
  const [newWp, setNewWp] = useState('');
  const [newDue, setNewDue] = useState('');

  useEffect(() => {
    let alive = true;
    if (!currentClient) {
      setItems([]);
      return;
    }
    loadFirmPbcRequests(currentClient, periodYm).then((r) => alive && setItems(r)).catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [currentClient?.id, periodYm]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = ((currentClient as any)?.files as Array<{ id: string; name: string }>) || [];

  const commit = (next: FirmPbcRequestItem[]) => {
    setItems(next);
    if (currentClient) void saveFirmPbcRequestList(currentClient.id, periodYm, next);
  };
  const patch = (id: string, p: Partial<FirmPbcRequestItem>) =>
    commit(items.map((i) => (i.id === id ? { ...i, ...p } : i)));

  const counts = useMemo(() => {
    const c: Record<PbcItemStatus, number> = { requested: 0, uploaded: 0, incomplete: 0, verified: 0 };
    items.forEach((i) => c[i.status]++);
    return c;
  }, [items]);
  const pct = items.length ? Math.round((counts.verified / items.length) * 100) : 0;

  const addItem = () => {
    if (!currentClient || !newTitle.trim()) return;
    const item: FirmPbcRequestItem = {
      id: `pbc_custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      clientId: currentClient.id,
      periodYm,
      category: newCategory,
      title: newTitle.trim(),
      wpRef: newWp.trim() || 'WP X-10',
      status: 'requested',
      dueDate: newDue || undefined,
    };
    commit([...items, item]);
    setNewTitle('');
    setNewWp('');
    setNewDue('');
  };

  const copyFollowUp = async () => {
    const pending = items.filter((i) => i.status === 'requested' || i.status === 'incomplete');
    if (!pending.length) {
      toast.info('Nothing outstanding — no follow-up needed');
      return;
    }
    const name = getClientLegalDisplayName(currentClient as any);
    const lines = pending.map(
      (i) => `- ${i.title}${i.status === 'incomplete' ? ' (incomplete — please resubmit)' : ''}${i.dueDate ? ` — due ${i.dueDate}` : ''}`
    );
    const msg = `Hi ${name} team,\n\nFor the ${periodYm} close, we still need the following documents:\n\n${lines.join('\n')}\n\nKindly send these at your earliest convenience. Thank you!`;
    try {
      await navigator.clipboard.writeText(msg);
      toast.success('Follow-up message copied to clipboard');
    } catch {
      toast.error('Could not access clipboard');
    }
  };

  const inputCls =
    'rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-sm text-slate-900 dark:text-slate-100';
  const cardCls = 'rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4';

  const modeSwitch = (
    <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden text-sm">
      {([['pbc', 'PBC Requests'], ['vault', 'File Vault']] as const).map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => setMode(k)}
          className={`px-3 py-1.5 ${mode === k ? 'bg-blue-600 text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="min-h-full">
      <PageHeader title="PBC Hub" icon={<FolderCheck className="w-5 h-5 text-blue-600" />} actions={modeSwitch} />
      {mode === 'vault' ? (
        Universal ? <Universal /> : <div className="p-6 text-sm text-slate-500">File vault unavailable.</div>
      ) : !currentClient ? (
        <p className="p-6 text-sm text-slate-500">Select a client to manage PBC requests.</p>
      ) : (
        <div className="p-5 space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm text-slate-600 dark:text-slate-400">Period</label>
            <input type="month" value={periodYm} onChange={(e) => e.target.value && setPeriodYm(e.target.value)} className={`${inputCls} font-mono tabular-nums`} />
            <span className="text-sm text-slate-500">{getClientLegalDisplayName(currentClient)}</span>
            <button type="button" onClick={copyFollowUp} className="ml-auto inline-flex items-center gap-1 rounded-md bg-blue-600 text-white px-3 py-1.5 text-sm">
              <Copy className="w-4 h-4" /> Copy Client Follow-Up Message
            </button>
          </div>

          <div className="grid gap-3 grid-cols-2 lg:grid-cols-5">
            {([
              ['Total', items.length, ''],
              ['Requested', counts.requested, ''],
              ['Uploaded', counts.uploaded, ''],
              ['Incomplete', counts.incomplete, counts.incomplete ? 'text-red-600 dark:text-red-400' : ''],
              ['Verified', `${counts.verified} (${pct}%)`, 'text-emerald-600 dark:text-emerald-400'],
            ] as Array<[string, number | string, string]>).map(([l, v, c]) => (
              <div key={l} className={cardCls}>
                <div className="text-xs text-slate-500">{l}</div>
                <div className={`font-mono tabular-nums text-lg font-semibold ${c || 'text-slate-900 dark:text-slate-100'}`}>{v}</div>
              </div>
            ))}
          </div>
          <div className="h-2 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
          </div>

          <div className={`${cardCls} overflow-x-auto`}>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="py-1 pr-2">Category</th>
                  <th className="pr-2">Document</th>
                  <th className="pr-2">WP Ref</th>
                  <th className="pr-2">Due</th>
                  <th className="pr-2">Status</th>
                  <th className="pr-2">Linked File</th>
                  <th className="pr-2">Notes</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const custom = i.id.startsWith('pbc_custom_');
                  return (
                    <tr key={i.id} className="border-t border-slate-100 dark:border-slate-800 align-top">
                      <td className="py-2 pr-2 text-slate-600 dark:text-slate-300">{i.category}</td>
                      <td className="pr-2 text-slate-900 dark:text-slate-100">{i.title}</td>
                      <td className="pr-2">
                        <input className={`${inputCls} w-24 font-mono`} value={i.wpRef} onChange={(e) => patch(i.id, { wpRef: e.target.value })} />
                      </td>
                      <td className="pr-2 font-mono tabular-nums text-xs text-slate-500">{i.dueDate || '—'}</td>
                      <td className="pr-2">
                        <button type="button" title="Advance status" onClick={() => patch(i.id, { status: NEXT[i.status] })} className={`px-2 py-0.5 rounded text-xs ${STATUS_STYLE[i.status]}`}>
                          {i.status}
                        </button>
                      </td>
                      <td className="pr-2">
                        <select
                          className={`${inputCls} max-w-[10rem]`}
                          value={i.linkedFileId || ''}
                          onChange={(e) => {
                            const f = files.find((x) => x.id === e.target.value);
                            patch(i.id, {
                              linkedFileId: f?.id,
                              linkedFileName: f?.name,
                              status: f && i.status === 'requested' ? 'uploaded' : i.status,
                            });
                          }}
                        >
                          <option value="">— none —</option>
                          {files.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="pr-2">
                        <input className={`${inputCls} w-44`} value={i.notes || ''} onChange={(e) => patch(i.id, { notes: e.target.value })} />
                      </td>
                      <td>
                        {custom && (
                          <button type="button" aria-label="Remove item" onClick={() => commit(items.filter((x) => x.id !== i.id))} className="p-1 text-slate-400 hover:text-red-600">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">
                      No requests yet.{' '}
                      <button type="button" className="text-blue-600 underline" onClick={() => commit(buildDefaultPbcChecklist(currentClient, periodYm))}>
                        Load default checklist
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className={cardCls}>
            <h3 className="text-sm font-semibold mb-3 text-slate-800 dark:text-slate-100">Add Custom Item</h3>
            <div className="flex flex-wrap gap-2 items-end">
              <select className={inputCls} value={newCategory} onChange={(e) => setNewCategory(e.target.value as PbcCategory)}>
                {CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              <input className={`${inputCls} flex-1 min-w-[12rem]`} placeholder="Document title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
              <input className={`${inputCls} w-28 font-mono`} placeholder="WP ref" value={newWp} onChange={(e) => setNewWp(e.target.value)} />
              <input type="date" className={`${inputCls} font-mono`} value={newDue} onChange={(e) => setNewDue(e.target.value)} />
              <button type="button" onClick={addItem} disabled={!newTitle.trim()} className="inline-flex items-center gap-1 rounded-md bg-blue-600 text-white px-3 py-1.5 text-sm disabled:opacity-50">
                <Plus className="w-4 h-4" /> Add
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
