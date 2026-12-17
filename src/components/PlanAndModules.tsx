import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, Lock, Clock, Sparkles, Briefcase, HardDrive } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAccounting } from '../context/AccountingContext';
import { supabase } from '../lib/supabase';
import {
  useEntitlements, loadEntitlements, isTrialActive, trialDaysLeft, hasTrialEnded, moduleAccess, hasAnyPaidModule,
} from '../lib/subscription';
import {
  PAID_MODULES, CORE_MODULE, ANNUAL_MONTHS_CHARGED, STORAGE_ADDON_PACK, orderFromBundle, orderFromStoragePack,
  peso, isModuleId, getModule, isAccountantRole,
  isModuleAvailableForRole, getProfileAdaptedModule, bundlesForProfile, recommendedBundleForProfile,
  cheapestBundleForModule, taxpayerPriceCategory, taxpayerPriceMultiplier, scaleMonthlyPrice, TAXPAYER_PRICE_LABELS,
  type BillingCycle, type ModuleId, type PaymentOrder,
} from '../lib/modules';
import { resolveBusinessWorkflow } from '../lib/taxEngine';
import { PaymentInstructions } from './PaymentInstructions';

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '';

// Modules temporarily hidden from Plan & Billing status list until perfected.
const HIDDEN_BILLING_MODULES = new Set<ModuleId>([]);

interface PendingRequest { modules: string[] | null; billing_cycle: string | null; plan: string }

/** Plan & Billing section: trial status, role-scoped subscription tiers, active access overview, and storage add-on. */
export function PlanAndModules() {
  const { user, userRole, isSubuser, isAdmin } = useAuth();
  const ent = useEntitlements();
  const { clients, businessProfile } = useAccounting();

  // Taxpayer-category pricing & workflow: taken from the owner's PRIMARY (oldest) workspace — same rule as the server.
  const primaryClient: any = useMemo(() => {
    const list = Object.values(clients || {}) as any[];
    return list.sort((a, b) => String(a?.createdAt || '9999').localeCompare(String(b?.createdAt || '9999')))[0] || businessProfile || null;
  }, [clients, businessProfile]);
  const priceCategory = taxpayerPriceCategory(primaryClient?.taxpayerClassification, primaryClient?.vatRegistrationType);
  const priceMult = taxpayerPriceMultiplier(primaryClient?.taxpayerClassification, primaryClient?.vatRegistrationType);
  const activeWorkflow = useMemo(() => (primaryClient ? resolveBusinessWorkflow(primaryClient) : null), [primaryClient]);

  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [highlightedBundleId, setHighlightedBundleId] = useState<string | null>(null);
  const [order, setOrder] = useState<PaymentOrder | null>(null);
  const [pending, setPending] = useState<PendingRequest | null>(null);

  const isFirm = isAccountantRole(userRole);
  const visibleBundles = useMemo(
    () => bundlesForProfile(userRole, primaryClient, isAdmin, ent.paid),
    [userRole, primaryClient, isAdmin, ent.paid],
  );
  const recommended = recommendedBundleForProfile(userRole, primaryClient);
  const trialOn = isTrialActive(ent, isAdmin);
  const trialOver = hasTrialEnded(ent, isAdmin);
  const daysLeft = trialDaysLeft(ent, isAdmin);
  const canBuy = !isSubuser;

  const refresh = async () => {
    if (!user || isAdmin) return;
    await loadEntitlements(user.id, { force: true });
    try {
      const { data } = await supabase
        .from('payment_requests')
        .select('plan, status, modules, billing_cycle')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      setPending(data && data.status === 'pending' ? (data as PendingRequest) : null);
    } catch { /* table not migrated yet */ }
  };
  useEffect(() => { refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [user?.id]);

  // Deep link from a locked page: #/plan-billing?plan=business_pro&cycle=annual (or legacy ?buy=team)
  useEffect(() => {
    const q = window.location.hash.split('?')[1];
    const params = q ? new URLSearchParams(q) : null;
    const reqPlan = params?.get('plan') || null;
    const buy = params?.get('buy') || null;
    const reqCycle = params?.get('cycle');
    if (reqCycle === 'annual') setCycle('annual');

    let targetBundleId: string | null = null;
    if (reqPlan && visibleBundles.some((b) => b.id === reqPlan)) {
      targetBundleId = reqPlan;
    } else if (buy && isModuleId(buy)) {
      const matched = cheapestBundleForModule(buy, userRole, primaryClient, isAdmin, ent.paid);
      if (matched) targetBundleId = matched.id;
    }

    if (targetBundleId) {
      setHighlightedBundleId(targetBundleId);
      setTimeout(() => document.getElementById('plan-modules')?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
  }, [userRole, primaryClient, isAdmin, ent.paid, visibleBundles]);

  const price = (monthly: number) =>
    cycle === 'annual' ? `${peso(monthly * ANNUAL_MONTHS_CHARGED)}/yr` : `${peso(monthly)}/mo`;

  const pendingLabel = pending?.modules?.length
    ? pending.modules.map((m) => (isModuleId(m) ? getModule(m).label : m)).join(', ')
    : pending?.plan;

  return (
    <div id="plan-modules" className="space-y-4">
      {/* Status banner */}
      {ent.isTeamMember ? (
        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-300">
          You are working inside a team account. Subscription plans and billing are managed by the account owner.
        </div>
      ) : trialOn ? (
        <div className="p-3 rounded-xl border border-cyan-200 dark:border-cyan-900 bg-cyan-50 dark:bg-cyan-950/20 flex items-start gap-2">
          <Sparkles className="w-4 h-4 text-cyan-600 shrink-0 mt-0.5" />
          <div className="text-xs text-cyan-800 dark:text-cyan-200">
            <span className="font-bold">Free trial — {daysLeft} day{daysLeft === 1 ? '' : 's'} left</span> (ends {fmtDate(ent.trialEndsAt)}).
            After your trial, Free Core stays free (1 workspace, up to 30 transactions/month, COA &amp; History); choose a plan below for unlimited recording and full access.
          </div>
        </div>
      ) : trialOver ? (
        <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/20 flex items-start gap-2">
          <Clock className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 dark:text-amber-200">
            <span className="font-bold">Your free trial ended {fmtDate(ent.trialEndsAt)}.</span> Your existing data is safe and untouched.
            Free Core allows up to 30 transactions/month on 1 workspace; choose a plan below to unlock unlimited recording and formal books.
          </div>
        </div>
      ) : null}

      {/* Core */}
      <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/10">
        <div className="flex items-center gap-2 text-xs font-black text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4" /> {CORE_MODULE.label} — {CORE_MODULE.tagline}
        </div>
        <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80 mt-1">{CORE_MODULE.includes.join(' · ')}</p>
      </div>

      {canBuy && (
        <>
          {/* Billing cycle */}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              {isFirm ? 'Accounting Firm & Bookkeeper Plans' : 'Business Plans (1 Workspace)'}
            </div>
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-xs font-bold">
              {(['monthly', 'annual'] as BillingCycle[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCycle(c)}
                  className={`px-3 py-1.5 ${cycle === c ? 'bg-cyan-600 text-white' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'}`}
                >
                  {c === 'monthly' ? 'Monthly' : 'Annual · 2 months free'}
                </button>
              ))}
            </div>
          </div>

          {!isFirm && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/20 px-3.5 py-2.5 text-[11px] text-indigo-700 dark:text-indigo-300 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div>
                  Business pricing &amp; plans configured for:{' '}
                  <span className="font-black">{TAXPAYER_PRICE_LABELS[priceCategory]}</span>
                  {priceCategory === 'standard'
                    ? ' — set your workspace Taxpayer Classification and VAT status in Business Profile to get tailored plans and category pricing.'
                    : ' — based on your primary workspace’s taxpayer profile.'}
                </div>
                {activeWorkflow && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200">
                      {activeWorkflow.classification} · {activeWorkflow.subClassification.replace(/_/g, ' ')}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200">
                      {activeWorkflow.vatLabel}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200 uppercase">
                      {activeWorkflow.incomeTaxRegime.replace(/_/g, ' ')}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200 capitalize">
                      EOPT {activeWorkflow.sizeTier} · {activeWorkflow.category} · {activeWorkflow.hasEmployees ? 'With Employees' : 'No Employees'}
                    </span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => { window.location.hash = '#/business'; }}
                className="shrink-0 px-2.5 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40"
              >
                Edit Business Profile
              </button>
            </div>
          )}

          {/* Plan Tiers */}
          <div className={`grid gap-3 ${visibleBundles.length === 1 ? 'md:grid-cols-1 max-w-md' : visibleBundles.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'}`}>
            {visibleBundles.map((b) => {
              const bundleMonthly = b.audience === 'owner' ? scaleMonthlyPrice(b.monthly, priceMult) : b.monthly;
              const isRec = b.id === recommended;
              const isHighlighted = b.id === highlightedBundleId;
              const capLabel =
                b.maxWorkspaces === null
                  ? 'Unlimited client workspaces'
                  : b.maxWorkspaces === 1
                  ? '1 business workspace'
                  : `Up to ${b.maxWorkspaces} client workspaces`;
              return (
                <div
                  key={b.id}
                  className={`relative rounded-xl border p-4 flex flex-col justify-between transition-shadow ${
                    isHighlighted
                      ? 'border-cyan-500 ring-2 ring-cyan-400/40 bg-cyan-50 dark:bg-cyan-950/30'
                      : isRec
                      ? 'border-cyan-400 dark:border-cyan-600 bg-cyan-50 dark:bg-cyan-950/20'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900'
                  }`}
                >
                  <div>
                    {(isHighlighted || isRec) && (
                      <span className="absolute -top-2 right-3 text-[10px] font-bold bg-cyan-600 text-white px-2 py-0.5 rounded-full">
                        {isHighlighted ? 'REQUIRED PLAN' : 'RECOMMENDED'}
                      </span>
                    )}
                    <div className="text-sm font-black text-slate-800 dark:text-slate-100">{b.label}</div>
                    <div className="text-[11px] text-slate-400">{b.tagline}</div>
                    <div className="text-lg font-black text-cyan-600 dark:text-cyan-400 my-1 font-mono tabular-nums">{price(bundleMonthly)}</div>
                    <div className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">{capLabel} · {b.storageGb} GB storage</div>
                    <ul className="space-y-1 mt-2">
                      {b.modules.map((m) => (
                        <li key={m} className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                          {getProfileAdaptedModule(m, primaryClient, userRole).label}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    disabled={pending !== null}
                    onClick={() => setOrder(orderFromBundle(b, cycle, priceMult))}
                    className={`mt-3 w-full text-xs font-bold py-2 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      isRec || isHighlighted
                        ? 'bg-cyan-600 hover:bg-cyan-700 text-white'
                        : 'border border-slate-300 dark:border-slate-600 hover:bg-white dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >{pending !== null ? 'Payment Pending' : 'Subscribe'}</button>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Read-only module access overview (no per-module checkout) */}
      <div className="pt-2 space-y-2">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Included Features &amp; Access Status</div>
        <div className="grid sm:grid-cols-2 gap-2">
          {PAID_MODULES.filter((m) => !HIDDEN_BILLING_MODULES.has(m.id)).map((baseMod) => {
            const m = getProfileAdaptedModule(baseMod.id, primaryClient, userRole);
            const allowedForRole = isModuleAvailableForRole(m.id, userRole, isAdmin);
            const access = moduleAccess(ent, m.id);
            const paid = ent.paid[m.id];

            if (!allowedForRole) {
              return (
                <div
                  key={m.id}
                  className="flex items-start gap-2.5 p-3 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20"
                >
                  <Briefcase className="w-4 h-4 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-100">{m.label}</span>
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300">
                        Accountant Exclusive
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Reserved for Accounting Firm &amp; Bookkeeper plans so CAPOTBOOKS works alongside your accountant.
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={m.id}
                className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">{m.label}</span>
                    {isAdmin ? (
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                        Dev Unlocked
                      </span>
                    ) : (
                      <>
                        {access === 'active' && (
                          <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                            Active{paid?.expiresAt ? ` · until ${fmtDate(paid.expiresAt)}` : ''}
                          </span>
                        )}
                        {access === 'trial' && (
                          <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300">In trial</span>
                        )}
                        {access === 'locked' && ent.status === 'ready' && (
                          <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-300 inline-flex items-center gap-1">
                            <Lock className="w-2.5 h-2.5" /> Locked
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{m.tagline}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {canBuy && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
          <div className="flex items-start gap-3 min-w-0">
            <HardDrive className="w-5 h-5 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
            <div>
              <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                {STORAGE_ADDON_PACK.label} <span className="text-cyan-600 dark:text-cyan-400 font-mono tabular-nums">· {price(STORAGE_ADDON_PACK.monthly)}</span>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {STORAGE_ADDON_PACK.tagline}. {!trialOn && !hasAnyPaidModule(ent) && !isAdmin
                  ? 'Subscribe to a paid plan above before adding extra storage.'
                  : 'Paid plans include unlimited transactions; add extra storage only when you need it.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={pending !== null || (!trialOn && !hasAnyPaidModule(ent) && !isAdmin)}
            title={!trialOn && !hasAnyPaidModule(ent) && !isAdmin ? 'Requires an active paid plan' : undefined}
            onClick={() => setOrder(orderFromStoragePack(cycle))}
            className="px-4 py-2 text-xs font-bold rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {pending !== null ? 'Payment Pending' : 'Add +10 GB Storage'}
          </button>
        </div>
      )}

      {pending && (
        <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/20 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-700 dark:text-amber-300">
            <span className="font-bold">Payment pending verification.</span> Your receipt for <span className="font-bold">{pendingLabel}</span> was submitted.
            We'll verify it in GCash and activate your plan within 24 hours.
          </div>
        </div>
      )}

      <PaymentInstructions order={order} onClose={() => setOrder(null)} onSubmitted={refresh} />
    </div>
  );
}
