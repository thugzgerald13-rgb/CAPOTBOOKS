import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, Clock, Sparkles, HardDrive } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAccounting } from '../context/AccountingContext';
import { supabase } from '../lib/supabase';
import {
  useEntitlements, loadEntitlements, isTrialActive, trialDaysLeft, hasTrialEnded, hasAnyPaidModule,
} from '../lib/subscription';
import {
  CORE_MODULE, ANNUAL_MONTHS_CHARGED, STORAGE_ADDON_PACK, orderFromBundle, orderFromStoragePack,
  peso, isModuleId, getModule, isAccountantRole,
  getProfileAdaptedModule, bundlesForProfile, recommendedBundleForProfile,
  cheapestBundleForModule, taxpayerPriceCategory, matrixPriceMultiplier, normalizeEoptSizeTier,
  EOPT_SIZE_TIER_LABELS, getMatrixVisibleModulesForBundle, scaleMonthlyPrice, TAXPAYER_PRICE_LABELS,
  type BillingCycle, type BundleDef, type EoptSizeTierKey, type PaymentOrder,
} from '../lib/modules';
import { resolveTaxpayerComplianceBlueprint } from '../lib/taxpayerComplianceMatrix';
import { PaymentInstructions } from './PaymentInstructions';

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '';

const fmtMult = (m: number) => `×${Number(m.toFixed(2))}`;

interface PendingRequest { modules: string[] | null; billing_cycle: string | null; plan: string }

/** Plan & Billing section: trial status, matrix-tailored subscription tiers, and storage add-on. */
export function PlanAndModules() {
  const { user, userRole, isSubuser, isAdmin } = useAuth();
  const ent = useEntitlements();
  const { clients, businessProfile } = useAccounting();

  // Taxpayer-matrix pricing & workflow: taken from the owner's PRIMARY (oldest) workspace — same rule as the server.
  const primaryClient: any = useMemo(() => {
    const list = Object.values(clients || {}) as any[];
    return list.sort((a, b) => String(a?.createdAt || '9999').localeCompare(String(b?.createdAt || '9999')))[0] || businessProfile || null;
  }, [clients, businessProfile]);

  const isFirm = isAccountantRole(userRole);

  // Developer-only preview controls so DEV can inspect Business matrix pricing & tiles across all 4 axes
  const [devPreviewClass, setDevPreviewClass] = useState<'Individual' | 'Non-Individual'>('Individual');
  const [devPreviewVat, setDevPreviewVat] = useState<'non-vat' | 'vat'>('non-vat');
  const [devPreviewTier, setDevPreviewTier] = useState<EoptSizeTierKey>('micro');
  const [devPreviewIndustry, setDevPreviewIndustry] = useState<'retail' | 'general-services'>('retail');
  const [devPreviewEmployees, setDevPreviewEmployees] = useState<boolean>(false);

  const effectiveBusinessProfile: any = useMemo(() => {
    if (!isAdmin) return primaryClient;
    return {
      ...(primaryClient || {}),
      taxpayerClassification: devPreviewClass,
      taxpayerSubClassification: devPreviewClass === 'Individual' ? 'sole_proprietor' : 'corporation',
      vatRegistrationType: devPreviewVat,
      taxpayerTier: devPreviewTier,
      industry: devPreviewIndustry,
      hasEmployees: devPreviewEmployees,
    };
  }, [isAdmin, primaryClient, devPreviewClass, devPreviewVat, devPreviewTier, devPreviewIndustry, devPreviewEmployees]);

  const priceCategory = taxpayerPriceCategory(
    effectiveBusinessProfile?.taxpayerClassification,
    effectiveBusinessProfile?.vatRegistrationType,
  );
  const sizeTierKey = normalizeEoptSizeTier(effectiveBusinessProfile?.taxpayerTier);
  const priceMult = matrixPriceMultiplier(effectiveBusinessProfile);
  const businessBlueprint = useMemo(
    () => (effectiveBusinessProfile ? resolveTaxpayerComplianceBlueprint(effectiveBusinessProfile, 'owner', false) : null),
    [effectiveBusinessProfile],
  );
  const activeWorkflow = businessBlueprint?.workflow || null;

  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [highlightedBundleId, setHighlightedBundleId] = useState<string | null>(null);
  const [order, setOrder] = useState<PaymentOrder | null>(null);
  const [pending, setPending] = useState<PendingRequest | null>(null);

  const visibleBundles = useMemo(
    () => bundlesForProfile(userRole, effectiveBusinessProfile, isAdmin, ent.paid),
    [userRole, effectiveBusinessProfile, isAdmin, ent.paid],
  );
  const businessBundles = useMemo(() => {
    if (!isAdmin) return visibleBundles.filter((b) => b.audience === 'owner');
    return bundlesForProfile('owner', effectiveBusinessProfile, false, ent.paid);
  }, [isAdmin, visibleBundles, effectiveBusinessProfile, ent.paid]);
  const accountantBundles = useMemo(
    () => visibleBundles.filter((b) => b.audience === 'accountant'),
    [visibleBundles],
  );

  const recommendedBusiness = recommendedBundleForProfile('owner', effectiveBusinessProfile);
  const recommendedFirm = recommendedBundleForProfile('accounting_firm', primaryClient);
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
      const matched = cheapestBundleForModule(buy, userRole, effectiveBusinessProfile, isAdmin, ent.paid);
      if (matched) targetBundleId = matched.id;
    }

    if (targetBundleId) {
      setHighlightedBundleId(targetBundleId);
      setTimeout(() => document.getElementById('plan-modules')?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
  }, [userRole, effectiveBusinessProfile, isAdmin, ent.paid, visibleBundles]);

  const price = (monthly: number) =>
    cycle === 'annual' ? `${peso(monthly * ANNUAL_MONTHS_CHARGED)}/yr` : `${peso(monthly)}/mo`;

  const pendingLabel = pending?.modules?.length
    ? pending.modules.map((m) => (isModuleId(m) ? getModule(m).label : m)).join(', ')
    : pending?.plan;

  const booksModeLabel = businessBlueprint?.booksMode.recommended === 'cas_cba'
    ? 'CAS / CBA Ready'
    : businessBlueprint?.booksMode.recommended === 'loose_leaf'
    ? 'Loose-Leaf / CAS Books'
    : 'Manual / Loose-Leaf Books';

  const renderBundleGrid = (bundles: BundleDef[], recId: string) => (
    <div className={`grid gap-3 ${bundles.length === 1 ? 'md:grid-cols-1 max-w-md' : bundles.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'}`}>
      {bundles.map((b) => {
        const isOwnerBundle = b.audience === 'owner';
        const bundleMonthly = isOwnerBundle ? scaleMonthlyPrice(b.monthly, priceMult) : b.monthly;
        const isRec = b.id === recId;
        const isHighlighted = b.id === highlightedBundleId;
        const tileModules = isOwnerBundle
          ? getMatrixVisibleModulesForBundle(b, effectiveBusinessProfile, 'owner', false)
          : b.modules;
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
                  {isHighlighted ? 'REQUIRED PLAN' : isOwnerBundle && businessBlueprint ? `RECOMMENDED · ${businessBlueprint.profileId}` : 'RECOMMENDED'}
                </span>
              )}
              <div className="text-sm font-black text-slate-800 dark:text-slate-100">{b.label}</div>
              <div className="text-[11px] text-slate-400">{b.tagline}</div>
              <div className="text-lg font-black text-cyan-600 dark:text-cyan-400 my-1 font-mono tabular-nums">{price(bundleMonthly)}</div>
              <div className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">{capLabel} · {b.storageGb} GB storage</div>
              {isOwnerBundle && businessBlueprint ? (
                <div className="mt-1.5 text-[10px] text-slate-500 dark:text-slate-400 bg-white/70 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 rounded-lg px-2 py-1">
                  <span className="font-bold text-slate-700 dark:text-slate-200">{businessBlueprint.profileId}</span> · {EOPT_SIZE_TIER_LABELS[sizeTierKey]} ({fmtMult(priceMult)}) · {businessBlueprint.pfrs.label}
                </div>
              ) : b.audience === 'accountant' ? (
                <div className="mt-1.5 text-[10px] text-slate-500 dark:text-slate-400 bg-white/70 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 rounded-lg px-2 py-1">
                  All 20 Philippine Taxpayer Matrix profiles &amp; 6 overlays included
                </div>
              ) : null}
              <ul className="space-y-1 mt-2.5">
                {tileModules.map((m) => (
                  <li key={m} className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                    {getProfileAdaptedModule(m, isOwnerBundle ? effectiveBusinessProfile : primaryClient, isOwnerBundle ? 'owner' : 'accounting_firm').label}
                  </li>
                ))}
              </ul>
            </div>
            <button
              type="button"
              disabled={pending !== null}
              onClick={() => setOrder(orderFromBundle(b, cycle, isOwnerBundle ? priceMult : 1))}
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
  );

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
          {/* Billing cycle bar */}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              {isAdmin
                ? 'Business Plans (1 Workspace · Matrix-Priced)'
                : isFirm
                ? 'Accounting Firm & Bookkeeper Plans'
                : 'Business Plans (1 Workspace · Matrix-Priced)'}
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

          {/* Business Owner section (shown for Business Owners and for DEV preview) */}
          {(isAdmin || !isFirm) && businessBundles.length > 0 && (
            <div className="space-y-3">
              <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/20 px-3.5 py-2.5 text-[11px] text-indigo-700 dark:text-indigo-300 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    Taxpayer Matrix Pricing:{' '}
                    <span className="font-black">
                      {businessBlueprint ? `${businessBlueprint.profileId} · ` : ''}
                      {TAXPAYER_PRICE_LABELS[priceCategory]} · {EOPT_SIZE_TIER_LABELS[sizeTierKey]} ({fmtMult(priceMult)})
                    </span>
                    {!isAdmin && (priceCategory === 'standard'
                      ? ' — set your Taxpayer Classification, VAT status, and EOPT Size Tier in Business Profile for matrix-tailored plans.'
                      : ' — tiles and rates are automatically tailored to your primary workspace matrix.')}
                  </div>
                  {!isAdmin && (
                    <button
                      type="button"
                      onClick={() => { window.location.hash = '#/business'; }}
                      className="shrink-0 px-2.5 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40"
                    >
                      Edit Business Profile
                    </button>
                  )}
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-indigo-200/70 dark:border-indigo-800/70 text-[11px]">
                    <span className="font-bold text-indigo-800 dark:text-indigo-200">Preview Matrix:</span>
                    <select
                      value={devPreviewClass}
                      onChange={(e) => setDevPreviewClass(e.target.value as 'Individual' | 'Non-Individual')}
                      className="px-2 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold"
                    >
                      <option value="Individual">Individual</option>
                      <option value="Non-Individual">Non-Individual</option>
                    </select>
                    <select
                      value={devPreviewVat}
                      onChange={(e) => setDevPreviewVat(e.target.value as 'non-vat' | 'vat')}
                      className="px-2 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold"
                    >
                      <option value="non-vat">Non-VAT</option>
                      <option value="vat">VAT</option>
                    </select>
                    <select
                      value={devPreviewTier}
                      onChange={(e) => setDevPreviewTier(e.target.value as EoptSizeTierKey)}
                      className="px-2 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold"
                    >
                      <option value="micro">EOPT Micro (&lt; ₱3M · ×1.00)</option>
                      <option value="small">EOPT Small (₱3M–₱20M · ×1.15)</option>
                      <option value="medium">EOPT Medium (₱20M–₱1B · ×1.40)</option>
                      <option value="large">EOPT Large (≥ ₱1B · ×1.75)</option>
                    </select>
                    <select
                      value={devPreviewIndustry}
                      onChange={(e) => setDevPreviewIndustry(e.target.value as 'retail' | 'general-services')}
                      className="px-2 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold"
                    >
                      <option value="retail">Retail / Inventory</option>
                      <option value="general-services">General Services (No Inventory)</option>
                    </select>
                    <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={devPreviewEmployees}
                        onChange={(e) => setDevPreviewEmployees(e.target.checked)}
                        className="w-3.5 h-3.5 rounded accent-cyan-600"
                      />
                      With Employees
                    </label>
                  </div>
                )}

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
                    {businessBlueprint && (
                      <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 font-bold text-indigo-700 dark:text-indigo-300">
                        {businessBlueprint.pfrs.label}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200 capitalize">
                      {booksModeLabel} · {activeWorkflow.hasEmployees ? 'With Employees' : 'No Employees'}
                    </span>
                  </div>
                )}
              </div>

              {renderBundleGrid(businessBundles, recommendedBusiness)}
            </div>
          )}

          {/* Accounting Firm & Bookkeeper section */}
          {(isAdmin || isFirm) && accountantBundles.length > 0 && (
            <div className="space-y-3 pt-2">
              {isAdmin && (
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Accounting Firm &amp; Bookkeeper Plans (Multi-Client)
                </div>
              )}
              {renderBundleGrid(accountantBundles, recommendedFirm)}
            </div>
          )}
        </>
      )}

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
