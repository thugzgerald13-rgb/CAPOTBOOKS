import { ArrowLeft, CreditCard, Shield, CheckCircle2, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { PlanAndModules } from './PlanAndModules';

/**
 * Dedicated full-page Plan & Billing view (route: #/plan-billing).
 *
 * Reached from the sidebar plan/upgrade button, the Header user-menu
 * "Upgrade" entry, and locked-module deep-links (#/plan-billing?buy=...).
 * The developer account (isAdmin) is excluded from Plan & Billing and
 * retains unrestricted access to all modules, workspaces, and storage.
 */
export function PlanBillingPage() {
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const goBack = () => navigate('/account-settings');

  return (
    <div className="w-full p-4 md:p-6 space-y-4">
      {/* Top bar: back + close, so the page feels like a dedicated full-page
          view the user can always leave from either side. */}
      <div className="sticky-page-title flex items-center justify-between gap-3 mb-2">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={goBack}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shrink-0"
            title="Back to Account Settings"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Back</span>
          </button>
          <div className="w-10 h-10 rounded-xl bg-cyan-100 text-cyan-600 dark:bg-cyan-900/30 dark:text-cyan-400 flex items-center justify-center shrink-0">
            <CreditCard className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100 truncate">Plan &amp; Billing</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
              {isAdmin
                ? 'Developer account is excluded from subscription plans, trials, and billing.'
                : 'Free trial, then pay only for the modules you use.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={goBack}
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200 transition-colors shrink-0"
          title="Close (back to Account Settings)"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/40 p-5">
        {isAdmin ? (
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/20 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Shield className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
                  Developer Account — Excluded from Plan &amp; Billing
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  This account bypasses free trials, subscription plans, workspace seat caps, monthly transaction limits, and storage quotas.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              {[
                'All Modules Unlocked',
                'Unlimited Workspaces',
                'Unlimited Transactions',
                'Unlimited Cloud Storage',
              ].map((item) => (
                <div
                  key={item}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white/90 dark:bg-slate-900/60 border border-emerald-200/70 dark:border-emerald-800/50 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => navigate('/payment-approval')}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
              >
                Open Payment Approvals
              </button>
              <button
                type="button"
                onClick={goBack}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold transition-colors"
              >
                Back to Account Settings
              </button>
            </div>
          </div>
        ) : (
          <PlanAndModules />
        )}
      </div>
    </div>
  );
}
