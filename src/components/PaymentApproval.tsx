import { useEffect, useState, useCallback } from 'react';
import { CheckCircle2, XCircle, Clock, RefreshCw, Receipt as ReceiptIcon, ShieldAlert, ExternalLink, Loader2, Banknote, Landmark, Plus, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { storageBucket } from '../lib/r2Storage';
import { toast } from './ui/Toast';
import {
  ANNUAL_MONTHS_CHARGED,
  BUNDLES,
  STORAGE_ADDON_PACK,
  quote,
  getModule,
  isModuleId,
  peso,
  MIN_TAXPAYER_PRICE_MULTIPLIER,
  type BillingCycle,
  type ModuleId,
} from '../lib/modules';

// Legacy flat-plan names (requests filed before modules existed).
const LEGACY_PLAN_NAMES: Record<string, string> = { starter: 'Starter Plan', pro: 'Pro Plan', enterprise: 'Enterprise Plan' };

type RequestStatus = 'pending' | 'approved' | 'rejected';
interface PaymentRequestRow {
  id: string;
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  plan: string;
  modules: string[] | null;
  billing_cycle: string | null;
  amount: number;
  receipt_url: string | null; // storage path in 'receipts' bucket
  status: RequestStatus;
  admin_notes: string | null;
  created_at: string;
  reviewed_at: string | null;
  payment_method?: string | null;
  cheque_number?: string | null;
  bank_name?: string | null;
  reference_no?: string | null;
}

const FILTERS: Array<{ id: RequestStatus | 'all'; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All' },
];

function computeExpectedCatalogAmount(planRaw: string | null | undefined, modules: ModuleId[], cycle: BillingCycle): number | null {
  const plan = String(planRaw || '').trim().toLowerCase();
  const mult = cycle === 'annual' ? ANNUAL_MONTHS_CHARGED : 1;
  if (plan === STORAGE_ADDON_PACK.id) {
    return STORAGE_ADDON_PACK.monthly * mult;
  }
  const matchedBundle = BUNDLES.find((b) => b.id === plan || (plan === 'practice' && b.id === 'practice_starter'));
  // Business pricing varies by taxpayer category (server decides); use the lowest tier as the floor
  // so only genuinely under-priced requests are flagged.
  if (matchedBundle) {
    const extraModules = modules.filter((m) => !matchedBundle.modules.includes(m));
    const extraMonthly = extraModules.reduce((sum, m) => sum + getModule(m).monthly, 0);
    const floor = matchedBundle.audience === 'owner' ? MIN_TAXPAYER_PRICE_MULTIPLIER : 1;
    return Math.round((matchedBundle.monthly + extraMonthly) * floor) * mult;
  }
  if (modules.length > 0) {
    const roleHint = modules.includes('compliance') ? 'accountant' : 'owner';
    return quote(modules, cycle, roleHint, MIN_TAXPAYER_PRICE_MULTIPLIER).total;
  }
  return null;
}

function resolveOrderLabel(planRaw: string | null | undefined, modules: ModuleId[]): string {
  const plan = String(planRaw || '').trim().toLowerCase();
  if (plan === STORAGE_ADDON_PACK.id) return STORAGE_ADDON_PACK.label;
  const matchedBundle = BUNDLES.find((b) => b.id === plan || (plan === 'practice' && b.id === 'practice_starter'));
  if (matchedBundle) {
    const extraModules = modules.filter((m) => !matchedBundle.modules.includes(m));
    return extraModules.length > 0
      ? `${matchedBundle.label} + ${extraModules.map((m) => getModule(m).label).join(' + ')}`
      : matchedBundle.label;
  }
  if (modules.length > 0) {
    return modules.map((m) => getModule(m).label).join(' + ');
  }
  return LEGACY_PLAN_NAMES[plan] || planRaw || 'Custom Plan';
}

function useReceiptUrl(path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!path) {
      setUrl(null);
      return;
    }
    (async () => {
      try {
        const bucket = storageBucket('receipts');
        const { data, error } = await bucket.createSignedUrl(path, 600);
        if (active && !error && data?.signedUrl) {
          setUrl(data.signedUrl);
          return;
        }
      } catch { /* fall through */ }
      try {
        const pub = storageBucket('receipts').getPublicUrl(path)?.data?.publicUrl || null;
        if (active) setUrl(pub);
      } catch {
        if (active) setUrl(null);
      }
    })();
    return () => { active = false; };
  }, [path]);
  return url;
}

function statusBadge(status: RequestStatus) {
  if (status === 'approved') return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900';
  if (status === 'rejected') return 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400 border-rose-200 dark:border-rose-900';
  return 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border-amber-200 dark:border-amber-900';
}

function RequestCard({
  req, onApproved, onRejected, busy,
}: {
  req: PaymentRequestRow;
  onApproved: (id: string) => void;
  onRejected: (id: string) => void;
  busy: boolean;
}) {
  const [rejectMode, setRejectMode] = useState(false);
  const [notes, setNotes] = useState('');
  const [actionBusy, setActionBusy] = useState<'approve' | 'reject' | null>(null);
  const imgUrl = useReceiptUrl(req.receipt_url);
  const reqModules = (req.modules || []).filter(isModuleId) as ModuleId[];
  const cycle: BillingCycle = req.billing_cycle === 'annual' ? 'annual' : 'monthly';
  const isStorageOrder = String(req.plan || '').toLowerCase() === STORAGE_ADDON_PACK.id;
  const isModuleOrder = isStorageOrder || reqModules.length > 0;
  const planLabel = resolveOrderLabel(req.plan, reqModules);
  const expected = computeExpectedCatalogAmount(req.plan, reqModules, cycle);
  const amountMismatch = expected === null || Math.round(Number(req.amount)) !== expected;

  const handleApprove = async () => {
    setActionBusy('approve');
    try {
      const { error } = await supabase.rpc('approve_payment_request', { p_request_id: req.id });
      if (error) throw error;
      toast.success(`Approved — ${planLabel} unlocked for ${req.user_email || req.user_id}`);
      onApproved(req.id);
    } catch (err) {
      toast.error('Approve failed', { description: err instanceof Error ? err.message : 'Unknown error' });
    } finally { setActionBusy(null); }
  };

  const handleReject = async () => {
    setActionBusy('reject');
    try {
      const { error } = await supabase.rpc('reject_payment_request', { p_request_id: req.id, p_notes: notes.trim() || null });
      if (error) throw error;
      toast.info('Payment request rejected.');
      onRejected(req.id);
    } catch (err) {
      toast.error('Reject failed', { description: err instanceof Error ? err.message : 'Unknown error' });
    } finally { setActionBusy(null); }
  };

  return (
    <div className="bg-white dark:bg-slate-900/30 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
      <div className="flex flex-col md:flex-row gap-4">
        {/* Receipt */}
        <div className="shrink-0">
          {imgUrl ? (
            <a href={imgUrl} target="_blank" rel="noreferrer" className="block group relative">
              <img src={imgUrl} alt="Payment receipt" className="w-32 h-32 object-cover rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800" />
              <span className="absolute inset-0 flex items-center justify-center bg-slate-900/0 group-hover:bg-slate-900/40 rounded-xl transition-colors">
                <ExternalLink className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
              </span>
            </a>
          ) : (
            <div className="w-32 h-32 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-400">
              <ReceiptIcon className="w-6 h-6" />
            </div>
          )}
        </div>

        {/* Details */}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="font-bold text-sm text-slate-800 dark:text-slate-100 truncate">{req.user_email || req.user_name || req.user_id}</span>
            <span className={`text-[10px] font-black uppercase tracking-wide px-2 py-0.5 rounded-full border ${statusBadge(req.status)}`}>{req.status}</span>
            {(req.payment_method === 'cash' || req.payment_method === 'cheque' || /^\[(CASH|CHEQUE)/i.test(String(req.admin_notes || ''))) && (
              <span className="text-[10px] font-black uppercase tracking-wide px-2 py-0.5 rounded-full border bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-800">
                {req.payment_method ? req.payment_method : (/^\[CHEQUE/i.test(String(req.admin_notes || '')) ? 'cheque' : 'cash')}
              </span>
            )}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 space-y-0.5">
            <div><span className="font-bold text-slate-600 dark:text-slate-300">{isStorageOrder ? 'Add-on:' : isModuleOrder ? 'Order:' : 'Plan:'}</span> {planLabel}{isModuleOrder && <> · <span className="font-bold text-slate-600 dark:text-slate-300">Term:</span> {cycle === 'annual' ? '12 months' : '30 days'}</>}</div>
            <div><span className="font-bold text-slate-600 dark:text-slate-300">Amount paid:</span> {peso(Number(req.amount))}{expected !== null && <> · <span className="font-bold text-slate-600 dark:text-slate-300">Catalog price:</span> {peso(expected)}</>}</div>
            {amountMismatch && (
              <div className="inline-flex items-center gap-1.5 mt-1 px-2 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-bold">
                <ShieldAlert className="w-3.5 h-3.5" /> Amount or legacy plan differs from current catalog price — verify receipt in GCash before approving.
              </div>
            )}
            <div><span className="font-bold text-slate-600 dark:text-slate-300">Submitted:</span> {new Date(req.created_at).toLocaleString()}</div>
            {req.reviewed_at && <div><span className="font-bold text-slate-600 dark:text-slate-300">Reviewed:</span> {new Date(req.reviewed_at).toLocaleString()}</div>}
            {req.admin_notes && <div><span className="font-bold text-slate-600 dark:text-slate-300">Notes:</span> {req.admin_notes}</div>}
          </div>

          {req.status === 'pending' && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {!rejectMode ? (
                <>
                  <button
                    type="button"
                    onClick={handleApprove}
                    disabled={busy || actionBusy !== null}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                  >
                    {actionBusy === 'approve' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    Approve & Unlock Modules
                  </button>
                  <button
                    type="button"
                    onClick={() => setRejectMode(true)}
                    disabled={busy || actionBusy !== null}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50"
                  >
                    <XCircle className="w-3.5 h-3.5" /> Reject
                  </button>
                </>
              ) : (
                <div className="flex flex-col sm:flex-row gap-2 w-full">
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Reason for rejection (optional, shown in records)"
                    className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleReject}
                    disabled={busy || actionBusy !== null}
                    className="px-4 py-2 text-xs font-bold rounded-xl bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {actionBusy === 'reject' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <XCircle className="w-3.5 h-3.5" />}
                    Confirm Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRejectMode(false); setNotes(''); }}
                    disabled={actionBusy !== null}
                    className="px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-600 text-slate-500 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function PaymentApproval() {
  const { isAdmin } = useAuth();
  const [requests, setRequests] = useState<PaymentRequestRow[]>([]);
  const [filter, setFilter] = useState<RequestStatus | 'all'>('pending');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showOfflineForm, setShowOfflineForm] = useState(false);
  const [offlineUsers, setOfflineUsers] = useState<Array<{ id: string; email: string | null; display_name: string | null; user_role: string | null }>>([]);
  const [offlineUserId, setOfflineUserId] = useState('');
  const [offlineMethod, setOfflineMethod] = useState<'cash' | 'cheque'>('cash');
  const [offlinePlan, setOfflinePlan] = useState<string>('essentials');
  const [offlineCycle, setOfflineCycle] = useState<BillingCycle>('monthly');
  const [offlineModules, setOfflineModules] = useState<ModuleId[]>(['accounting_books', 'reports', 'billing']);
  const [offlineAmount, setOfflineAmount] = useState<string>('699');
  const [offlineChequeNo, setOfflineChequeNo] = useState('');
  const [offlineBankName, setOfflineBankName] = useState('');
  const [offlineRefNo, setOfflineRefNo] = useState('');
  const [offlineNotes, setOfflineNotes] = useState('');
  const [offlineSaving, setOfflineSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('payment_requests')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw error;
      setRequests((data as PaymentRequestRow[]) || []);
    } catch (err) {
      toast.error('Could not load payment requests', { description: err instanceof Error ? err.message : 'Unknown error' });
    } finally { setLoading(false); }
  }, []);

  const loadOfflineUsers = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('profiles')
        .select('id, email, display_name, user_role')
        .order('updated_at', { ascending: false });
      if (Array.isArray(data)) {
        setOfflineUsers(data.filter((u: any) => String(u.email || '').toLowerCase() !== 'thugz.gerald13@gmail.com'));
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { if (isAdmin) { load(); loadOfflineUsers(); } }, [isAdmin, load, loadOfflineUsers]);

  const recalcOfflinePrice = (planVal: string, modsVal: ModuleId[], cycleVal: BillingCycle) => {
    const mult = cycleVal === 'annual' ? ANNUAL_MONTHS_CHARGED : 1;
    if (planVal === STORAGE_ADDON_PACK.id) {
      setOfflineAmount(String(STORAGE_ADDON_PACK.monthly * mult));
      return;
    }
    const b = BUNDLES.find(x => x.id === planVal);
    if (b) {
      setOfflineAmount(String(b.monthly * mult));
      setOfflineModules([...b.modules]);
      return;
    }
    const q = quote(modsVal, cycleVal, 1);
    setOfflineAmount(String(q.total));
  };

  const handleRecordOfflinePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offlineUserId) {
      toast.error('Select a user to unlock.');
      return;
    }
    if (offlineMethod === 'cheque' && !offlineChequeNo.trim()) {
      toast.error('Cheque number is required for cheque payments.');
      return;
    }
    const modsToSend = offlinePlan === STORAGE_ADDON_PACK.id
      ? []
      : offlinePlan === 'custom'
        ? offlineModules
        : (BUNDLES.find(b => b.id === offlinePlan)?.modules || offlineModules);
    if (offlinePlan !== STORAGE_ADDON_PACK.id && modsToSend.length === 0) {
      toast.error('Select at least one module to unlock.');
      return;
    }
    setOfflineSaving(true);
    try {
      const { error } = await supabase.rpc('developer_record_offline_payment_and_unlock', {
        p_target_user_id: offlineUserId,
        p_payment_method: offlineMethod,
        p_plan: offlinePlan,
        p_modules: modsToSend,
        p_billing_cycle: offlineCycle,
        p_amount: Math.max(0, Number(offlineAmount) || 0),
        p_reference_no: offlineRefNo.trim() || null,
        p_cheque_number: offlineMethod === 'cheque' ? offlineChequeNo.trim() : null,
        p_bank_name: offlineMethod === 'cheque' ? (offlineBankName.trim() || null) : null,
        p_notes: offlineNotes.trim() || null,
      });
      if (error) throw error;
      const targetUser = offlineUsers.find(u => u.id === offlineUserId);
      toast.success(`Recorded ${offlineMethod.toUpperCase()} payment & unlocked ${targetUser?.email || offlineUserId}`);
      setShowOfflineForm(false);
      setOfflineChequeNo('');
      setOfflineBankName('');
      setOfflineRefNo('');
      setOfflineNotes('');
      await load();
    } catch (err) {
      toast.error('Failed to record payment', { description: err instanceof Error ? err.message : 'Apply scripts/developer_unlock_and_offline_payment.sql first.' });
    } finally {
      setOfflineSaving(false);
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-8 flex flex-col items-center gap-3 text-center">
        <ShieldAlert className="w-10 h-10 text-rose-400" />
        <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">Admin access required</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm">The payment approval dashboard is only available to the developer / admin account.</p>
      </div>
    );
  }

  const counts = requests.reduce<Record<string, number>>((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
  const visible = filter === 'all' ? requests : requests.filter(r => r.status === filter);

  return (
    <div className="w-full p-4 md:p-6 space-y-4">
      <div className="sticky-page-title flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400 flex items-center justify-center">
            <ReceiptIcon className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Payment Approval</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">Verify GCash receipts and unlock the purchased modules.</p>
          </div>
        </div>
        {showOfflineForm && (
        <form onSubmit={handleRecordOfflinePayment} className="rounded-2xl border border-cyan-200 dark:border-cyan-900 bg-white dark:bg-slate-900 p-4 md:p-5 space-y-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">Unlock User via Cash or Cheque Payment</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Records an approved payment entry and immediately activates the selected plan or modules.</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">User Account</label>
              <select
                value={offlineUserId}
                onChange={(e) => setOfflineUserId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Select user…</option>
                {offlineUsers.map(u => (
                  <option key={u.id} value={u.id}>
                    {(u.display_name || u.email || u.id)} ({u.email || 'no email'}) — {u.user_role || 'user'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Payment Method</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOfflineMethod('cash')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold ${offlineMethod === 'cash' ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
                >
                  <Banknote className="w-3.5 h-3.5" /> Cash
                </button>
                <button
                  type="button"
                  onClick={() => setOfflineMethod('cheque')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold ${offlineMethod === 'cheque' ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
                >
                  <Landmark className="w-3.5 h-3.5" /> Cheque
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Billing Cycle</label>
              <div className="grid grid-cols-2 gap-2">
                {(['monthly', 'annual'] as BillingCycle[]).map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => { setOfflineCycle(c); recalcOfflinePrice(offlinePlan, offlineModules, c); }}
                    className={`px-3 py-2 rounded-xl border text-xs font-bold capitalize ${offlineCycle === c ? 'bg-cyan-600 border-cyan-600 text-white' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
                  >
                    {c === 'annual' ? 'Annual (365d)' : 'Monthly (30d)'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Plan / Bundle</label>
              <select
                value={offlinePlan}
                onChange={(e) => { setOfflinePlan(e.target.value); recalcOfflinePrice(e.target.value, offlineModules, offlineCycle); }}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
              >
                {BUNDLES.map(b => (
                  <option key={b.id} value={b.id}>{b.label} ({peso(b.monthly)}/mo)</option>
                ))}
                <option value="custom">Custom A-la-Carte Modules</option>
                <option value={STORAGE_ADDON_PACK.id}>{STORAGE_ADDON_PACK.label}</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Amount Received (₱)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={offlineAmount}
                onChange={(e) => setOfflineAmount(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">OR / Receipt / Ref #</label>
              <input
                type="text"
                value={offlineRefNo}
                onChange={(e) => setOfflineRefNo(e.target.value)}
                placeholder="e.g. OR-2026-0042"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          {offlineMethod === 'cheque' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Cheque Number *</label>
                <input
                  type="text"
                  value={offlineChequeNo}
                  onChange={(e) => setOfflineChequeNo(e.target.value)}
                  required
                  placeholder="e.g. 00048192"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Issuing Bank</label>
                <input
                  type="text"
                  value={offlineBankName}
                  onChange={(e) => setOfflineBankName(e.target.value)}
                  placeholder="e.g. BDO / BPI / Metrobank"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
                />
              </div>
            </div>
          )}

          {offlinePlan === 'custom' && (
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Select Modules</label>
              <div className="flex flex-wrap gap-2">
                {(['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance'] as ModuleId[]).map(modId => {
                  const checked = offlineModules.includes(modId);
                  return (
                    <label key={modId} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${checked ? 'border-cyan-500 bg-cyan-50/70 dark:bg-cyan-950/30 text-cyan-800 dark:text-cyan-200' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          const next = checked ? offlineModules.filter(m => m !== modId) : [...offlineModules, modId];
                          setOfflineModules(next);
                          recalcOfflinePrice('custom', next, offlineCycle);
                        }}
                        className="accent-cyan-600"
                      />
                      {getModule(modId)?.label || modId}
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Notes (Optional)</label>
            <input
              type="text"
              value={offlineNotes}
              onChange={(e) => setOfflineNotes(e.target.value)}
              placeholder="e.g. Cleared cheque / Paid in person at office"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowOfflineForm(false)}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={offlineSaving}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-bold text-white"
            >
              {offlineSaving ? 'Unlocking…' : 'Record Payment & Unlock User'}
            </button>
          </div>
        </form>
      )}

      <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowOfflineForm(v => !v)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white shadow-sm"
          >
            {showOfflineForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {showOfflineForm ? 'Close Cash / Cheque Form' : 'Record Cash / Cheque Payment'}
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {FILTERS.map(f => {
          const count = f.id === 'all' ? requests.length : (counts[f.id] || 0);
          const active = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-full border transition-colors ${
                active
                  ? 'bg-cyan-600 border-cyan-600 text-white'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-cyan-400'
              }`}
            >
              {f.id === 'pending' && <Clock className="w-3 h-3" />}
              {f.id === 'approved' && <CheckCircle2 className="w-3 h-3" />}
              {f.id === 'rejected' && <XCircle className="w-3 h-3" />}
              {f.label}
              <span className={`px-1.5 rounded-full text-[10px] ${active ? 'bg-white/20' : 'bg-slate-100 dark:bg-slate-800'}`}>{count}</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-12 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-cyan-500" /></div>
      ) : visible.length === 0 ? (
        <div className="py-12 flex flex-col items-center gap-2 text-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-400" />
          <p className="text-sm font-bold text-slate-600 dark:text-slate-300">No {filter === 'all' ? '' : filter} payment requests</p>
          <p className="text-xs text-slate-400">New GCash payments submitted by users will appear here.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map(req => (
            <RequestCard
              key={req.id}
              req={req}
              busy={busy}
              onApproved={() => { setBusy(false); load(); }}
              onRejected={() => { setBusy(false); load(); }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
