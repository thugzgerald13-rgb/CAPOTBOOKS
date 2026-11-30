/**
 * AccountingFirmCloseWorkspace.tsx — Month-End Close Workspace for Accounting Firms.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, Lock, Unlock, ExternalLink, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { PageHeader } from '../../components/ui/PageHeader';
import { toast } from '../../components/ui/Toast';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { getPeriodLockDate, setPeriodLockDate } from '../../lib/accessControl';
import {
  loadFirmPeriodCloses,
  saveFirmPeriodClose,
  STANDARD_CPA_CLOSE_STEPS,
  loadCrossClientPortfolioMetrics,
  type FirmPeriodCloseRecord,
  type ClientPortfolioSummary,
  type CloseStatus,
} from '../../lib/firmPracticeStore';

interface Props {
  Universal?: React.ComponentType<any>;
}

const STATUS_STYLE: Record<CloseStatus, string> = {
  open: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  in_progress: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  for_review: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  closed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
};

const defaultPeriod = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

const fmt = (n: number) => n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const emptyRecord = (clientId: string, periodYm: string): FirmPeriodCloseRecord => ({
  clientId,
  periodYm,
  status: 'open',
  steps: {},
});

export default function AccountingFirmCloseWorkspace({ Universal }: Props) {
  const { clients, currentClient, currentClientId, ownerClientId, setCurrentClientId, navigateToPage } = useAccounting();
  const { user } = useAuth() as any;
  const actor: string = user?.email || 'user';

  const [mode, setMode] = useState<'close' | 'books'>('close');
  const [periodYm, setPeriodYm] = useState<string>(defaultPeriod);
  const [closes, setCloses] = useState<Record<string, FirmPeriodCloseRecord>>({});
  const [metrics, setMetrics] = useState<Record<string, ClientPortfolioSummary>>({});
  const [lockDate, setLockDate] = useState<string | null>(null);

  const externalIds = useMemo(
    () => Object.keys(clients || {}).filter((id) => id !== ownerClientId),
    [clients, ownerClientId]
  );

  const reload = useCallback(async () => {
    const ids = currentClientId && !externalIds.includes(currentClientId) ? [...externalIds, currentClientId] : externalIds;
    const c = await loadFirmPeriodCloses(periodYm, ids);
    setCloses(c);
  }, [externalIds, periodYm, currentClientId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    let alive = true;
    loadCrossClientPortfolioMetrics(externalIds, clients as any).then((m) => alive && setMetrics(m)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [externalIds, clients]);

  useEffect(() => {
    setLockDate(currentClientId ? getPeriodLockDate(currentClientId) : null);
  }, [currentClientId, periodYm]);

  const record: FirmPeriodCloseRecord | null = currentClientId
    ? closes[currentClientId] || emptyRecord(currentClientId, periodYm)
    : null;

  const persist = async (next: FirmPeriodCloseRecord) => {
    setCloses((prev) => ({ ...prev, [next.clientId]: next }));
    await saveFirmPeriodClose(next);
    await reload();
  };

  const updateStep = (stepId: string, patch: Partial<{ done: boolean; wpRef: string; note: string }>) => {
    if (!record) return;
    const prev = record.steps[stepId] || { done: false };
    const step = { ...prev, ...patch };
    if (patch.done !== undefined) {
      step.completedBy = patch.done ? actor : undefined;
      step.completedAt = patch.done ? new Date().toISOString() : undefined;
    }
    void persist({ ...record, steps: { ...record.steps, [stepId]: step } });
  };

  const telemetry = useMemo(() => {
    const c: any = currentClient;
    const inPeriod = (d?: string) => String(d || '').slice(0, 7) === periodYm;
    const sales = ((c?.sales as any[]) || []).filter((s) => inPeriod(s.date));
    const purchases = ((c?.purchases as any[]) || []).filter((p) => inPeriod(p.date));
    const jvs = ((c?.journalVouchers as any[]) || []).filter((j) => inPeriod(j.date));
    const missingTin = purchases.filter((p) => Number(p.amount || 0) >= 1000 && !String(p.supplierTin || '').trim()).length;
    return {
      salesCount: sales.length,
      salesGross: sales.reduce((s, r) => s + Number(r.amount || 0), 0),
      purchasesCount: purchases.length,
      missingTin,
      jvCount: jvs.length,
    };
  }, [currentClient, periodYm]);

  const lockThroughMonthEnd = () => {
    if (!currentClientId) return;
    const end = monthEnd(periodYm);
    setPeriodLockDate(end, currentClientId, actor);
    setLockDate(getPeriodLockDate(currentClientId));
    toast.success(`Period locked through ${end}`);
  };
  const unlock = () => {
    if (!currentClientId) return;
    setPeriodLockDate(null, currentClientId, actor);
    setLockDate(getPeriodLockDate(currentClientId));
    toast.info('Period unlocked');
  };

  const signOff = async () => {
    if (!record) return;
    if (!record.preparedBy || !record.reviewedBy) {
      toast.error('Prepared-by and reviewed-by are required for sign-off');
      return;
    }
    if (record.preparedBy.trim().toLowerCase() === record.reviewedBy.trim().toLowerCase()) {
      toast.error('Maker-checker: reviewer must differ from preparer');
      return;
    }
    await persist({ ...record, signedOffAt: new Date().toISOString() });
    toast.success('Close sign-off saved');
  };

  const saveSignoff = async () => {
    if (!record) return;
    await persist(record);
    toast.success('Sign-off details saved');
  };

  const setSignField = (patch: Partial<FirmPeriodCloseRecord>) => {
    if (!record) return;
    setCloses((prev) => ({ ...prev, [record.clientId]: { ...record, ...patch } }));
  };

  const doneCount = record ? STANDARD_CPA_CLOSE_STEPS.filter((s) => record.steps[s.id]?.done).length : 0;
  const inputCls =
    'rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-sm text-slate-900 dark:text-slate-100';
  const cardCls = 'rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4';

  const modeSwitch = (
    <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden text-sm">
      {([['close', 'Month-End Close'], ['books', 'Books Directory']] as const).map(([k, label]) => (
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
      <PageHeader
        title="Close Workspace"
        icon={<ClipboardCheck className="w-5 h-5 text-blue-600" />}
        actions={modeSwitch}
      />
      {mode === 'books' ? (
        Universal ? <Universal /> : <div className="p-6 text-sm text-slate-500">Books directory unavailable.</div>
      ) : (
        <div className="p-5 space-y-5">
          <div className="flex items-center gap-3">
            <label className="text-sm text-slate-600 dark:text-slate-400">Period</label>
            <input type="month" value={periodYm} onChange={(e) => e.target.value && setPeriodYm(e.target.value)} className={`${inputCls} font-mono tabular-nums`} />
          </div>

          <div className={cardCls}>
            <h3 className="text-sm font-semibold mb-3 text-slate-800 dark:text-slate-100">Firm-wide close status</h3>
            {externalIds.length === 0 ? (
              <p className="text-sm text-slate-500">No external clients.</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {externalIds.map((id) => {
                  const rec = closes[id];
                  const status: CloseStatus = rec?.status || 'open';
                  const done = rec ? STANDARD_CPA_CLOSE_STEPS.filter((s) => rec.steps[s.id]?.done).length : 0;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCurrentClientId(id)}
                      className={`text-left rounded-md border p-2 hover:bg-slate-50 dark:hover:bg-slate-800 ${
                        id === currentClientId ? 'border-blue-500' : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="text-sm font-medium truncate text-slate-800 dark:text-slate-100">
                        {getClientLegalDisplayName((clients as any)[id]) || id}
                      </div>
                      <div className="flex items-center justify-between mt-1 text-xs">
                        <span className={`px-1.5 py-0.5 rounded ${STATUS_STYLE[status]}`}>{status.replace('_', ' ')}</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {done}/{STANDARD_CPA_CLOSE_STEPS.length}
                          {metrics[id]?.lockDate ? ` · 🔒 ${metrics[id].lockDate}` : ''}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {!record || !currentClient ? (
            <p className="text-sm text-slate-500">Select a client to begin the close.</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  ['Sales', String(telemetry.salesCount)],
                  ['Gross Sales', `₱${fmt(telemetry.salesGross)}`],
                  ['Purchases', String(telemetry.purchasesCount)],
                  ['Missing TIN ≥1k', String(telemetry.missingTin), telemetry.missingTin > 0],
                  ['JVs', String(telemetry.jvCount)],
                  ['Lock Date', lockDate || 'Unlocked'],
                ].map(([label, value, warn]) => (
                  <div key={label as string} className={cardCls}>
                    <div className="text-xs text-slate-500">{label}</div>
                    <div className={`font-mono tabular-nums text-sm font-semibold ${warn ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-100'}`}>
                      {warn ? <AlertTriangle className="inline w-3.5 h-3.5 mr-1" /> : null}
                      {value as string}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex gap-2">
                <button type="button" onClick={lockThroughMonthEnd} className="inline-flex items-center gap-1 rounded-md bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 px-3 py-1.5 text-sm">
                  <Lock className="w-4 h-4" /> Lock Period Through Month-End
                </button>
                <button type="button" onClick={unlock} disabled={!lockDate} className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-sm text-slate-700 dark:text-slate-200 disabled:opacity-50">
                  <Unlock className="w-4 h-4" /> Unlock
                </button>
              </div>

              <div className={cardCls}>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {getClientLegalDisplayName(currentClient)} — Close Checklist
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {doneCount}/{STANDARD_CPA_CLOSE_STEPS.length} done
                  </span>
                </div>
                <div className="space-y-2">
                  {STANDARD_CPA_CLOSE_STEPS.map((step) => {
                    const st = record.steps[step.id] || { done: false };
                    return (
                      <div key={step.id} className="rounded-md border border-slate-200 dark:border-slate-800 p-3">
                        <div className="flex items-start gap-3">
                          <input type="checkbox" checked={!!st.done} onChange={(e) => updateStep(step.id, { done: e.target.checked })} className="mt-1" />
                          <div className="flex-1 min-w-0">
                            <div className={`text-sm font-medium ${st.done ? 'line-through text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}>{step.title}</div>
                            <div className="text-xs text-slate-500">{step.description}</div>
                            <div className="mt-2 flex flex-wrap gap-2">
                              <input
                                className={`${inputCls} w-28 font-mono`}
                                placeholder="WP ref"
                                value={st.wpRef ?? step.wpRef}
                                onChange={(e) => setCloses((p) => ({ ...p, [record.clientId]: { ...record, steps: { ...record.steps, [step.id]: { ...st, wpRef: e.target.value } } } }))}
                                onBlur={(e) => updateStep(step.id, { wpRef: e.target.value })}
                              />
                              <input
                                className={`${inputCls} flex-1 min-w-[12rem]`}
                                placeholder="Note"
                                value={st.note || ''}
                                onChange={(e) => setCloses((p) => ({ ...p, [record.clientId]: { ...record, steps: { ...record.steps, [step.id]: { ...st, note: e.target.value } } } }))}
                                onBlur={(e) => updateStep(step.id, { note: e.target.value })}
                              />
                              {step.targetPage && (
                                <button type="button" onClick={() => navigateToPage(step.targetPage!)} className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs text-slate-700 dark:text-slate-200">
                                  <ExternalLink className="w-3.5 h-3.5" /> Open Module
                                </button>
                              )}
                            </div>
                            {st.done && st.completedBy && (
                              <div className="text-[11px] text-slate-400 mt-1">
                                <CheckCircle2 className="inline w-3 h-3 mr-1" />
                                {st.completedBy} · {String(st.completedAt || '').slice(0, 10)}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className={cardCls}>
                <h3 className="text-sm font-semibold mb-3 text-slate-800 dark:text-slate-100">Maker-Checker Sign-Off</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-slate-500">
                    Prepared by
                    <input className={`${inputCls} w-full mt-1`} value={record.preparedBy || ''} onChange={(e) => setSignField({ preparedBy: e.target.value })} />
                  </label>
                  <label className="text-xs text-slate-500">
                    Reviewed by
                    <input className={`${inputCls} w-full mt-1`} value={record.reviewedBy || ''} onChange={(e) => setSignField({ reviewedBy: e.target.value })} />
                  </label>
                </div>
                <label className="block text-xs text-slate-500 mt-3">
                  Review notes
                  <textarea rows={3} className={`${inputCls} w-full mt-1`} value={record.reviewNotes || ''} onChange={(e) => setSignField({ reviewNotes: e.target.value })} />
                </label>
                <div className="flex items-center gap-2 mt-3">
                  <button type="button" onClick={saveSignoff} className="rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-sm text-slate-700 dark:text-slate-200">
                    Save Details
                  </button>
                  <button type="button" onClick={signOff} className="rounded-md bg-emerald-600 text-white px-3 py-1.5 text-sm">
                    Sign Off Close
                  </button>
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {record.signedOffAt ? `Signed off ${record.signedOffAt.slice(0, 16).replace('T', ' ')}` : 'Not signed off'}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
