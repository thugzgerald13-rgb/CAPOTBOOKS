import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { Dashboard } from './components/Dashboard';
import { AccountingProvider, useAccounting } from './context/AccountingContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthContainer } from './components/AuthContainer';
import { LandingPage, loadPreselectedOnboardingCategory, type PreselectedOnboardingCategory } from './components/LandingPage';
import { RoleSelection } from './components/RoleSelection';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ToastContainer } from './components/ui/Toast';
import { routeRequiresPermission, routeIsAdminOnly, routeIsFeatureLocked } from './lib/pagePermissions';
import { moduleForRoute, routeRequiresAnnual, isModuleAvailableForRole } from './lib/modules';
import { setUiVariantAccountRole } from './lib/uiVariants';
import { useEntitlements, loadEntitlements, resetEntitlements, isModuleUnlocked, hasAnnualEntitlement, hasPaidOnlyFeature, isResolving, setClientAdminOverride } from './lib/subscription';
import {
  isPageApplicableForWorkspace,
  isStrictSwitchedClientMode,
  resolveActiveMatrixClient,
  useShowAllPages,
} from './lib/workspaceVisibility';
import { resolveBusinessWorkflow } from './lib/taxEngine';
import { ModuleLocked } from './components/ModuleLocked';
import { logAudit } from './lib/accessControl';
import { AIAssistant } from './components/AIAssistant';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PageSkeleton, EmptyState, Button } from './components/ui';
import { Wallet, KeyRound, ShieldCheck } from 'lucide-react';
import { moduleIdForRoute, moduleIdsForRoute, modulePermissionKey, actionPermissionKey } from './lib/granularPermissions';
import { supabase } from './lib/supabase';
import { useFeatureVisibility } from './lib/featureVisibility';
import { Swappable } from './components/Swappable';
import { prefetchCoreRoutesOnIdle } from './lib/routePrefetch';
// Registers developer-made customized pages/buttons (src/custom/registry.ts). Side-effect import.
import './custom/registry';

const Sales = lazy(() => import('./components/Sales').then(m => ({ default: m.Sales })));
const Billing = lazy(() => import('./components/Billing').then(m => ({ default: m.Billing })));
const JournalVoucher = lazy(() => import('./components/JournalVoucher').then(m => ({ default: m.JournalVoucher })));
const Purchases = lazy(() => import('./components/Purchases').then(m => ({ default: m.Purchases })));
const TinLibrary = lazy(() => import('./components/TinLibrary').then(m => ({ default: m.TinLibrary })));
const History = lazy(() => import('./components/History').then(m => ({ default: m.History })));
const ChartOfAccounts = lazy(() => import('./components/ChartOfAccounts').then(m => ({ default: m.ChartOfAccounts })));
const CashReceiptsJournal = lazy(() => import('./components/CashReceiptsJournal').then(m => ({ default: m.CashReceiptsJournal })));
const CashDisbursementsJournal = lazy(() => import('./components/CashDisbursementsJournal').then(m => ({ default: m.CashDisbursementsJournal })));
const PurchasesJournal = lazy(() => import('./components/PurchasesJournal').then(m => ({ default: m.PurchasesJournal })));
const SalesJournal = lazy(() => import('./components/SalesJournal').then(m => ({ default: m.SalesJournal })));
const GeneralJournal = lazy(() => import('./components/GeneralJournal').then(m => ({ default: m.GeneralJournal })));
const GeneralLedger = lazy(() => import('./components/GeneralLedger').then(m => ({ default: m.GeneralLedger })));
const SubsidiaryGeneralLedger = lazy(() => import('./components/SubsidiaryGeneralLedger').then(m => ({ default: m.SubsidiaryGeneralLedger })));
const AccountsReceivableLedger = lazy(() => import('./components/SubsidiaryGeneralLedger').then(m => ({ default: m.AccountsReceivableLedger })));
const AccountsPayableLedger = lazy(() => import('./components/SubsidiaryGeneralLedger').then(m => ({ default: m.AccountsPayableLedger })));
const AgingReports = lazy(() => import('./components/AgingReports').then(m => ({ default: m.AgingReports })));
const BankReconciliation = lazy(() => import('./components/BankReconciliation').then(m => ({ default: m.BankReconciliation })));
const ProfitAndLoss = lazy(() => import('./components/ProfitAndLoss').then(m => ({ default: m.ProfitAndLoss })));
const BalanceSheet = lazy(() => import('./components/BalanceSheet').then(m => ({ default: m.BalanceSheet })));
const CashFlow = lazy(() => import('./components/CashFlow').then(m => ({ default: m.CashFlow })));
const AssetLapsing = lazy(() => import('./components/AssetLapsing').then(m => ({ default: m.AssetLapsing })));
const NotesToFinancialStatements = lazy(() => import('./components/NotesToFinancialStatements').then(m => ({ default: m.NotesToFinancialStatements })));
const AfsStatementOfFinancialPosition = lazy(() => import('./components/AfsStatementPages').then(m => ({ default: m.AfsStatementOfFinancialPosition })));
const AfsStatementOfComprehensiveIncome = lazy(() => import('./components/AfsStatementPages').then(m => ({ default: m.AfsStatementOfComprehensiveIncome })));
const AfsStatementOfChangesInEquity = lazy(() => import('./components/AfsStatementPages').then(m => ({ default: m.AfsStatementOfChangesInEquity })));
const AfsStatementOfCashFlows = lazy(() => import('./components/AfsStatementPages').then(m => ({ default: m.AfsStatementOfCashFlows })));
const AfsScheduleOfPpe = lazy(() => import('./components/AfsStatementPages').then(m => ({ default: m.AfsScheduleOfPpe })));
const ReportCenter = lazy(() => import('./components/ReportCenter').then(m => ({ default: m.ReportCenter })));
const Extras = lazy(() => import('./components/Extras').then(m => ({ default: m.Extras })));
const AdminSettings = lazy(() => import('./components/AdminSettings').then(m => ({ default: m.AdminSettings })));
const Diagnostics = lazy(() => import('./components/Diagnostics').then(m => ({ default: m.Diagnostics })));
const FileManager = lazy(() => import('./components/FileManager').then(m => ({ default: m.FileManager })));
const Inventory = lazy(() => import('./components/Inventory').then(m => ({ default: m.Inventory })));
const BIRForms = lazy(() => import('./components/BIRForms').then(m => ({ default: m.BIRForms })));
const Relief = lazy(() => import('./components/Relief').then(m => ({ default: m.Relief })));
const Alphalist = lazy(() => import('./components/Alphalist').then(m => ({ default: m.Alphalist })));
const ComplianceTracker = lazy(() => import('./components/ComplianceTracker').then(m => ({ default: m.ComplianceTracker })));
const AccountSettings = lazy(() => import('./components/AccountSettings').then(m => ({ default: m.AccountSettings })));
const PlanBillingPage = lazy(() => import('./components/PlanBillingPage').then(m => ({ default: m.PlanBillingPage })));
const TeamSettings = lazy(() => import('./components/TeamSettings').then(m => ({ default: m.TeamSettings })));
const PaymentApproval = lazy(() => import('./components/PaymentApproval').then(m => ({ default: m.PaymentApproval })));
const EisCenter = lazy(() => import('./components/EisCenter').then(m => ({ default: m.EisCenter })));
const UniversalPayroll = lazy(() => import('./components/UniversalPayroll').then(m => ({ default: m.UniversalPayroll })));
const PharmacyPos = lazy(() => import('./components/pos/PharmacyPos').then(m => ({ default: m.default })));
const BirInventoryCompliance = lazy(() => import('./components/BirInventoryCompliance').then(m => ({ default: m.BirInventoryCompliance })));
const FinancialForecasting = lazy(() => import('./components/FinancialForecasting').then(m => ({ default: m.FinancialForecasting })));
const SpecializedBooks = lazy(() => import('./components/SpecializedBooks').then(m => ({ default: m.SpecializedBooks })));

/**
 * Route-level permission + module guard (Goal A). Wraps the whole <Routes> block so a
 * restricted user cannot open a sensitive page by typing its URL directly.
 * Mirrors the Sidebar `canUse` rule: every non-owner user (team subusers AND
 * standalone Accountant/Bookkeeper accounts viewing a shared client) is gated
 * by their client-scoped permissions; developer-only routes are blocked for
 * everyone except the developer account. Denied navigation bounces back to
 * the Dashboard ("/") and writes an audit-log entry.
 */
function RequirePermission({ children }: { children: React.ReactNode }) {
  useFeatureVisibility();
  const { hasPermission, isAdmin, user, userRole, isSubuser } = useAuth();
  const { currentClient, currentClientId, clients, businessProfile, navigateToPage, ownerClientId } = useAccounting();
  const [showAllPages, setShowAllPages] = useShowAllPages();
  const ent = useEntitlements();
  const location = useLocation();
  const path = location.pathname;

  useEffect(() => {
    setClientAdminOverride(isAdmin);
  }, [isAdmin]);

  const adminOnly = routeIsAdminOnly(path);
  const required = routeRequiresPermission(path);
  // Applies to BOTH invited team subusers AND standalone Accountant/Bookkeeper
  // accounts viewing a shared client — hasPermission() is client-scoped and
  // returns full access for the user's own clients. Owners/admins bypass via
  // hasPermission itself (returns true), so no role check is needed here.
  const uiModuleId = moduleIdForRoute(path);
  const requiredUiModules = moduleIdsForRoute(path);
  const uiModuleDenied = path !== '/' && requiredUiModules.some((moduleId) => (
    !hasPermission(modulePermissionKey(moduleId)) || !hasPermission(actionPermissionKey(moduleId, 'view'))
  ));
  const denied = (adminOnly ? !isAdmin : Boolean(required && !hasPermission(required))) || uiModuleDenied;
  // Hard feature allowlist: every page EXCEPT those explicitly allowed is
  // blocked for every non-developer user (new and existing alike). The
  // developer account (isAdmin) bypasses this lock entirely.
  const featureLocked = !isAdmin && routeIsFeatureLocked(path);
  // Module gate: Core routes are never locked. Paid-module routes need an
  // active trial or paid entitlement (the developer account is exempt), AND
  // role-exclusive modules (e.g. `compliance` reserved for Accountant/Bookkeeper)
  // remain locked for Business Owners even during a Free Trial (`H-05`).
  const moduleId = moduleForRoute(path);
  const roleRestricted = !isAdmin && !isSubuser && moduleId !== null && !isModuleAvailableForRole(moduleId, userRole, isAdmin);
  const moduleLocked = moduleId !== null && (roleRestricted || !isModuleUnlocked(ent, moduleId, isAdmin, isSubuser ? undefined : userRole));
  const annualLocked = !isAdmin && moduleId !== null && !moduleLocked && routeRequiresAnnual(path) && !hasAnnualEntitlement(ent, moduleId, isAdmin);

  useEffect(() => {
    if ((denied || featureLocked) && user) {
      logAudit({
        userEmail: user.email || 'unknown',
        action: 'route_access_denied',
        entity: path,
        details: featureLocked ? 'feature not in allowlist' : adminOnly ? 'admin-only route' : uiModuleDenied ? `missing module permission: ${uiModuleId}` : `missing permission: ${required}`, 
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [denied, featureLocked, path]);

  const isSwitchedClient = isStrictSwitchedClientMode(currentClientId, ownerClientId);
  const activeEntity = resolveActiveMatrixClient(currentClient, businessProfile, currentClientId, ownerClientId);
  const applicability = isPageApplicableForWorkspace(path, {
    userRole,
    isSubuser,
    client: activeEntity,
    isAdmin,
    showAllOverride: showAllPages,
    clientCount: Object.keys(clients || {}).length,
    isSwitchedClient,
  });

  // Keep all hooks strictly above conditional returns (Rules of Hooks).
  // When switching clients while standing on a page hidden by the newly selected client's matrix,
  // cleanly redirect back to Dashboard instead of stranding the user on a blocked view.
  const prevClientIdRef = useRef<string | null | undefined>(currentClientId);
  const clientHydratedForSwitch = !currentClientId || currentClient?.id === currentClientId;
  useEffect(() => {
    if (prevClientIdRef.current !== currentClientId && clientHydratedForSwitch) {
      prevClientIdRef.current = currentClientId;
      if (!applicability.visible) {
        navigateToPage(null);
      }
    }
  }, [currentClientId, clientHydratedForSwitch, applicability.visible, navigateToPage]);

  if (denied || featureLocked) return <Navigate to="/" replace />;
  if (moduleId && !isAdmin && isResolving(ent)) return <PageSkeleton />;
  if (moduleLocked && moduleId) return <ModuleLocked moduleId={moduleId} />;
  if (annualLocked && moduleId) return <ModuleLocked moduleId={moduleId} annualOnly />;
  if (!applicability.visible) {
    const wf = activeEntity ? resolveBusinessWorkflow(activeEntity) : null;
    return (
      <div className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm space-y-4">
        <div className="space-y-1">
          <div className="text-base font-black text-slate-900 dark:text-white">
            {applicability.dimension === 'accountant_view'
              ? 'Hidden in Simplified Business View'
              : 'Not Applicable to Active Taxpayer Profile'}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {applicability.reason || 'This feature is not active for the selected taxpayer configuration.'}
          </p>
        </div>
        {wf && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200">
              {wf.classification} · {wf.subClassification.replace(/_/g, ' ')}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200">
              {wf.vatLabel}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200 uppercase">
              {wf.incomeTaxRegime.replace(/_/g, ' ')}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200 capitalize">
              EOPT {wf.sizeTier} · {wf.category} · {wf.hasEmployees ? 'With Employees' : 'No Employees'}
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {applicability.canOverrideWithAccountantView && (
            <Button size="sm" onClick={() => setShowAllPages(true)}>
              Enable Accountant / Full View
            </Button>
          )}
          {!isSubuser && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigateToPage(isSwitchedClient ? 'clients' : 'business')}
            >
              Update Business / Client Profile
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => navigateToPage(null)}>
            Back to Dashboard
          </Button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

function AppLayout() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  useEffect(() => { prefetchCoreRoutesOnIdle(); }, []);
  const { clients, currentClient, navigateToPage, activePage, businessProfile } = useAccounting();
  const { userRole, isAdmin, isSubuser, hasPermission } = useAuth();
  const ent = useEntitlements();

  const hasClients = Object.keys(clients).length > 0;
  // Plan & Billing opens as a full-screen standalone page (no sidebar/header
  // chrome); its own Back / close button returns the user to Account Settings.
  const location = useLocation();
  const standaloneBilling = location.pathname === '/plan-billing';

  // Derive Payroll tier & watermark dynamically from live entitlements rather than hardcoding enterprise.
  const hasPaidTeam = isAdmin || (hasPaidOnlyFeature(ent, isAdmin) && isModuleUnlocked(ent, 'team', isAdmin));
  const payrollPlanId = isAdmin
    ? 'enterprise'
    : hasPaidTeam
      ? 'pro'
      : isModuleUnlocked(ent, 'team', isAdmin)
        ? 'trial'
        : 'free';
  const payrollWatermarkEnabled = !isAdmin && !hasPaidTeam;

  // Payroll company identity follows the same active profile used throughout
  // CAPOTBOOKS (currentClient), rather than always showing the account owner's
  // Business Profile when a Client Profile is selected.
  const payrollCompany = currentClient ? {
    name: currentClient.registeredName || currentClient.tradeName || currentClient.name || 'CAPOTBOOKS Business',
    tin: currentClient.tin || '',
    address: [currentClient.substreet, currentClient.street, currentClient.barangay, currentClient.district, currentClient.city, currentClient.zipCode].filter(Boolean).join(', '),
    email: currentClient.email || '',
    planId: payrollPlanId,
    watermarkEnabled: payrollWatermarkEnabled,
  } : {
    name: businessProfile?.tradeName || businessProfile?.registeredName || businessProfile?.name || 'CAPOTBOOKS Business',
    tin: businessProfile?.tin || '',
    address: [businessProfile?.substreet, businessProfile?.street, businessProfile?.barangay, businessProfile?.district, businessProfile?.city, businessProfile?.zipCode].filter(Boolean).join(', '),
    email: businessProfile?.email || '',
    planId: payrollPlanId,
    watermarkEnabled: payrollWatermarkEnabled,
  };

  useEffect(() => {
    setUiVariantAccountRole(userRole);
  }, [userRole]);

  // Onboarding gate: once a role (Business Owner or Accountant) is chosen,
  // the Business Profile must be completed — TIN, Taxpayer Classification,
  // Trade Name, Address and RDO Code — before any other page can be opened.
  useEffect(() => {
    if (!userRole) return;
    // Team members / managed staff work inside the OWNER's workspace — they do
    // not own a Business Profile and cannot open /business (it requires the
    // manage_settings capability, which staff/viewer roles never hold).
    // Force-navigating them to /business bounces them straight back to "/" via
    // the RequirePermission guard, and this effect re-fires on the return —
    // an infinite "/" <-> "/business" redirect loop that renders as constant
    // screen flickering after staff login. Skip the gate for any user who
    // cannot reach /business in the first place.
    if (isSubuser) return;
    if (!isAdmin && userRole !== 'owner' && !hasPermission('manage_settings')) return;
    if (activePage === 'business') return;
    const p = businessProfile;
    const tinDigits = String(p?.tin || '').replace(/\D/g, '').slice(0, 9);
    const isPlaceholderTin = !isAdmin && (
      tinDigits.length < 9
      || /^(\d)\1{8}$/.test(tinDigits)
      || tinDigits === '123456789'
      || tinDigits === '987654321'
      || tinDigits === '012345678'
    );
    const incomplete = !p
      || !String(p.tin || '').trim()
      || isPlaceholderTin
      || !String(p.taxpayerClassification || '').trim()
      || !(String(p.taxpayerClassification || '') === 'Non-Individual'
        ? (String(p.registeredName || '').trim() || String(p.tradeName || '').trim())
        : String(p.tradeName || '').trim())
      || ![p.substreet, p.street, p.barangay, p.district, p.city].some(v => String(v || '').trim())
      || !String(p.rdoCode || '').trim();
    if (incomplete) navigateToPage('business');
  }, [userRole, isAdmin, isSubuser, hasPermission, businessProfile, activePage, navigateToPage]);

  return (
    <div className={`${standaloneBilling ? 'block min-h-screen' : 'flex h-screen justify-center overflow-hidden'} bg-slate-50 dark:bg-slate-900 font-sans`}>
      {!standaloneBilling && <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} />}

      <main className={`${standaloneBilling ? 'block min-h-screen' : 'app-main flex-1 flex flex-col h-screen overflow-y-auto'} w-full relative`}>
        {!standaloneBilling && <Header onMenuClick={() => setIsSidebarOpen(true)} />}
        <ErrorBoundary key={`dash:${activePage || 'dashboard'}`}>
        <div className="app-content px-4 md:px-8 pt-[1.5px] pb-1 md:pb-2 max-w-[1400px] mx-auto w-full">
          {!activePage && (
            hasPermission('module.dashboard') && hasPermission('action.dashboard.view') ? (
              hasClients ? (
                <Swappable slot="page.dashboard" Universal={Dashboard} />
              ) : (
                <div className="mt-8 card-surface">
                  <EmptyState
                    icon={<Wallet className="w-7 h-7" />}
                    title={isSubuser ? 'No client workspaces assigned yet' : 'Welcome to your workspace'}
                    description={isSubuser ? 'Ask the account owner to grant you access to a client workspace. You will see it here once the permission is active.' : 'Set up your business profile (TIN, Taxpayer Classification, Trade Name, Address and RDO Code) to begin tracking transactions and generating reports.'}
                    action={!isSubuser ? <Button size="lg" onClick={() => navigateToPage('business')}>Set up Business Profile</Button> : undefined}
                  />
                </div>
              )
            ) : (
              <div className="mt-8 card-surface"><EmptyState icon={<Wallet className="w-7 h-7" />} title="Dashboard access is disabled" description="Your account owner has restricted the Dashboard. Open an enabled module from the sidebar, or ask your account owner to grant Dashboard access." /></div>
            )
          )}
        </div>

        </ErrorBoundary>
        {/* Global stacked toasts (Run 003 / T003) — imperative API via `toast` */}
        <ToastContainer />
        {/* AI Assistant — developer-only until built out (isAdmin = developer account) */}
        {isAdmin && <AIAssistant />}

        {/* Pages: React Router only mounts the component matching the current
            route, so navigating away actually unmounts the previous page
            (fresh state each visit) instead of keeping ~20 components alive
            and toggling visibility. */}
        <div className="app-content transaction-page-content px-4 md:px-8 pt-[1.5px] pb-4 md:pb-8 max-w-[1400px] mx-auto w-full">
          <ErrorBoundary key={`route:${activePage || 'root'}`}>
          <Suspense fallback={<PageSkeleton />}>
          <RequirePermission>
          <Routes>
            {/* HashRouter starts at "/" when the app is opened without a hash.
                Keep an explicit root route so React Router does not report
                "No routes matched location \"/\"" while the dashboard
                is rendered by AppLayout above. */}
            <Route path="/" element={null} />
            <Route path="/sales" element={<Swappable slot="page.sales" Universal={Sales} />} />
            <Route path="/billing" element={<Swappable slot="page.billing" Universal={Billing} />} />
            <Route path="/journal-voucher" element={<Swappable slot="page.journal-voucher" Universal={JournalVoucher} />} />
            {/* Purchases has two sub-workspaces (Invoiced and Other Payments),
                each with its own URL so they're bookmarkable and work with
                browser back/forward. AP bills use Invoiced → On Account (A/P),
                and AP Aging lives under Books → A/R & A/P Aging Reports. */}
            <Route path="/purchases" element={<Navigate to="/purchases/invoiced" replace />} />
            <Route path="/purchases/invoiced" element={<Swappable slot="page.purchases" Universal={Purchases} />} />
            <Route path="/purchases/other-payments" element={<Swappable slot="page.purchases" Universal={Purchases} />} />
            <Route path="/purchases/ap" element={<Navigate to="/purchases/invoiced?payment=on-account" replace />} />
            <Route path="/tinlibrary" element={<Swappable slot="page.tinlibrary" Universal={TinLibrary} />} />
            <Route path="/history" element={<Swappable slot="page.history" Universal={History} />} />
            <Route path="/coa" element={<Swappable slot="page.coa" Universal={ChartOfAccounts} />} />
            <Route path="/cash-receipt" element={<Swappable slot="page.cash-receipt" Universal={CashReceiptsJournal} />} />
            <Route path="/cash-disbursement" element={<Swappable slot="page.cash-disbursement" Universal={CashDisbursementsJournal} />} />
            <Route path="/purchase-journal" element={<Swappable slot="page.purchase-journal" Universal={PurchasesJournal} />} />
            <Route path="/journal" element={<Swappable slot="page.journal" Universal={GeneralJournal} />} />
            <Route path="/ledger" element={<Swappable slot="page.ledger" Universal={GeneralLedger} />} />
            <Route path="/ar-ledger" element={<Swappable slot="page.ar-ledger" Universal={AccountsReceivableLedger} />} />
            <Route path="/ap-ledger" element={<Swappable slot="page.ap-ledger" Universal={AccountsPayableLedger} />} />
            <Route path="/subsidiary-ledger" element={<Swappable slot="page.subsidiary-ledger" Universal={AccountsReceivableLedger} />} />
            <Route path="/aging-reports" element={<Swappable slot="page.aging-reports" Universal={AgingReports} />} />
            <Route path="/bank-reconciliation" element={<Swappable slot="page.bank-reconciliation" Universal={BankReconciliation} />} />
            {/* Specialized & Auxiliary Accounting Books — developer-only (ADMIN_ONLY_ROUTES) */}
            <Route path="/specialized-books" element={<SpecializedBooks />} />
            <Route path="/pl" element={<Swappable slot="page.pl" Universal={ProfitAndLoss} />} />
            {/* AFS Draft entries currently use the existing report components.
                Explicit routes prevent navigation to these sidebar entries from
                producing React Router "No routes matched" errors. */}
            <Route path="/afs-financial-position" element={<Swappable slot="page.afs-financial-position" Universal={AfsStatementOfFinancialPosition} />} />
            <Route path="/afs-income-statements" element={<Swappable slot="page.afs-income-statements" Universal={AfsStatementOfComprehensiveIncome} />} />
            <Route path="/afs-equity-retained-earnings" element={<Swappable slot="page.afs-equity-retained-earnings" Universal={AfsStatementOfChangesInEquity} />} />
            <Route path="/afs-cash-flows" element={<Swappable slot="page.afs-cash-flows" Universal={AfsStatementOfCashFlows} />} />
            <Route path="/afs-notes" element={<Swappable slot="page.afs-notes" Universal={NotesToFinancialStatements} />} />
            <Route path="/afs-ppe" element={<Swappable slot="page.afs-ppe" Universal={AfsScheduleOfPpe} />} />
            <Route path="/developertools/systemconfig" element={<AdminSettings section="overview" />} />
            <Route path="/developertools/systemconfig/taxpayer-config" element={<AdminSettings section="taxpayer-config" />} />
            <Route path="/developertools/systemconfig/users" element={<AdminSettings section="users" />} />
            <Route path="/developertools/systemconfig/access-controls" element={<AdminSettings section="access-controls" />} />
            <Route path="/developertools/systemconfig/tools" element={<AdminSettings section="tools" />} />
            <Route path="/developertools/diagnostics" element={<AdminSettings section="diagnostics" />} />
            <Route path="/admin/payments" element={<PaymentApproval />} />
            <Route path="/diagnostics" element={<Diagnostics />} />
            {/* Extras bundles several related pages in one file; each gets
                its own route but they all mount the same component, which
                internally shows only the section matching the current route. */}
            <Route path="/account-settings" element={<Swappable slot="page.account-settings" Universal={AccountSettings} />} />
            <Route path="/plan-billing" element={<PlanBillingPage />} />
            <Route path="/team" element={<Swappable slot="page.team" Universal={TeamSettings} />} />
            <Route path="/clients" element={<Swappable slot="page.clients" Universal={Extras} />} />
            <Route path="/business" element={<Swappable slot="page.business" Universal={Extras} />} />
            <Route path="/reports" element={<Swappable slot="page.reports" Universal={ReportCenter} />} />
            <Route path="/books" element={<Swappable slot="page.books" Universal={Extras} />} />
            <Route path="/taxnotes" element={<Swappable slot="page.taxnotes" Universal={Extras} />} />
            <Route path="/trialbalance" element={<Swappable slot="page.trialbalance" Universal={Extras} />} />
            <Route path="/balancesheet" element={<Swappable slot="page.balancesheet" Universal={BalanceSheet} />} />
            <Route path="/cashflow" element={<Swappable slot="page.cashflow" Universal={CashFlow} />} />
            <Route path="/assetlapsing" element={<Swappable slot="page.assetlapsing" Universal={AssetLapsing} />} />
            {/* Financial Statements Forecasting (up to 3-Year) — developer-only (ADMIN_ONLY_ROUTES) */}
            <Route path="/financial-forecasting" element={<FinancialForecasting />} />
            <Route path="/sales-journal" element={<Swappable slot="page.sales-journal" Universal={SalesJournal} />} />
            <Route path="/files" element={<Swappable slot="page.files" Universal={FileManager} />} />
            <Route path="/files/income" element={<Swappable slot="page.files" Universal={FileManager} />} />
            <Route path="/files/expense" element={<Swappable slot="page.files" Universal={FileManager} />} />
            <Route path="/files/other" element={<Swappable slot="page.files" Universal={FileManager} />} />
            <Route path="/inventory" element={<Swappable slot="page.inventory" Universal={Inventory} />} />
            {/* Pharmacy POS — developer-only (route guard ADMIN_ONLY_ROUTES); expose to users later via feature rules. */}
            <Route path="/pos" element={<PharmacyPos />} />
            <Route path="/bir-forms" element={<Swappable slot="page.bir-forms" Universal={BIRForms} />} />
            <Route path="/relief" element={<Swappable slot="page.relief" Universal={Relief} />} />
            <Route path="/alphalist" element={<Swappable slot="page.alphalist" Universal={Alphalist} />} />
            {/* BIR Inventory Compliance (RMC 8-2023) — developer-only first (ADMIN_ONLY_ROUTES) */}
            <Route path="/bir-inventory-compliance" element={<BirInventoryCompliance />} />
            <Route path="/compliance-tracker" element={<Swappable slot="page.compliance-tracker" Universal={ComplianceTracker} />} />
            <Route path="/eis-center" element={<Swappable slot="page.eis-center" Universal={EisCenter} />} />
            <Route path="/payroll" element={<Swappable slot="page.payroll" Universal={UniversalPayroll} componentProps={{ company: payrollCompany, initialPage: 'dashboard' as const }} />} />
            <Route path="/payroll/settings" element={<Swappable slot="page.payroll-settings" Universal={UniversalPayroll} componentProps={{ company: payrollCompany, initialPage: 'settings' as const }} />} />
            <Route path="/ap-workspace" element={<Navigate to="/purchases/invoiced?payment=on-account" replace />} />
            <Route path="/functions" element={<Navigate to="/account-settings" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </RequirePermission>
          </Suspense>
          </ErrorBoundary>
        </div>
      </main>
    </div>
  );
}


/**
 * Secondary users must re-verify their sign-in password before entering the
 * granted workspace. The password is never stored; successful verification is
 * kept only in this mounted app instance and is reset by reload/sign-out.
 */
function SubuserPasswordGate({ children }: { children: React.ReactNode }) {
  const { user, accountReady, isSubuser, needsAccountSetup, signOut } = useAuth();
  const [verifiedUserId, setVerifiedUserId] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setVerifiedUserId(null);
    setPassword('');
    setError('');
  }, [user?.id]);

  if (user && !accountReady) {
    return (
      <div className="min-h-screen grid place-items-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="text-sm font-medium text-slate-500 dark:text-slate-400">Verifying workspace access…</div>
      </div>
    );
  }
  if (!isSubuser) return <>{children}</>;
  if (needsAccountSetup) return <>{children}</>;
  if (!user?.id || !user.email) {
    return <div className="min-h-screen grid place-items-center bg-slate-50 dark:bg-slate-900 p-6"><div className="max-w-md text-center text-slate-600 dark:text-slate-300">This user profile requires password verification. Please sign in again.</div></div>;
  }
  if (verifiedUserId === user.id) return <>{children}</>;

  const verify = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (!password) { setError('Enter your password to continue.'); return; }
    setBusy(true);
    try {
      const { data, error: authError } = await supabase.auth.signInWithPassword({ email: user.email, password });
      if (authError) throw authError;
      if (!data.user || data.user.id !== user.id) {
        await supabase.auth.signOut();
        throw new Error('The password did not verify this user profile. Please sign in again.');
      }
      setVerifiedUserId(user.id);
      setPassword('');
    } catch {
      setError('Password verification failed. Check your password and try again.');
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 px-4 py-8">
      <form onSubmit={(event) => { void verify(event); }} className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl p-7">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300"><ShieldCheck className="h-7 w-7" /></div>
        <h1 className="text-xl font-bold text-center text-slate-900 dark:text-white">Verify your user profile</h1>
        <p className="mt-2 text-sm text-center text-slate-500 dark:text-slate-400">Enter your password again to access the modules and actions assigned to your profile.</p>
        <label htmlFor="subuser-access-password" className="mt-6 block text-sm font-semibold text-slate-700 dark:text-slate-200">Password</label>
        <div className="relative mt-2">
          <KeyRound className="absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
          <input id="subuser-access-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 py-3 pl-10 pr-3 text-sm text-slate-900 dark:text-white outline-none focus:border-cyan-500" autoFocus disabled={busy} />
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
        <button type="submit" disabled={busy || !password} className="mt-5 w-full rounded-xl bg-cyan-600 px-4 py-3 text-sm font-bold text-white hover:bg-cyan-700 disabled:opacity-50">{busy ? 'Verifying…' : 'Verify and continue'}</button>
        <button type="button" onClick={() => { void signOut(); }} className="mt-3 w-full rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-3 text-sm font-semibold text-slate-600 dark:text-slate-300">Sign out</button>
      </form>
    </div>
  );
}


function MainApp() {
  const { user, loading, accountReady, userRole, setUserRole } = useAuth();
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [selectedCategory, setSelectedCategory] = useState<PreselectedOnboardingCategory | null>(() =>
    loadPreselectedOnboardingCategory()
  );

  // Load trial + module entitlements from the server once the user has chosen a
  // role (the server starts the trial clock on this first call), then refresh
  // whenever the tab regains focus so a newly approved payment unlocks quickly.
  const entitlementUserId = user && userRole ? user.id : null;
  useEffect(() => {
    if (!entitlementUserId) { resetEntitlements(); return; }
    loadEntitlements(entitlementUserId);
    const onVisible = () => { if (document.visibilityState === 'visible') loadEntitlements(entitlementUserId); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [entitlementUserId]);

  if (loading || (user && !accountReady)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900 font-sans">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-cyan-600"></div>
      </div>
    );
  }

  if (!user) {
    if (!showAuth) {
      return (
        <LandingPage
          onNavigateAuth={(mode, category) => {
            if (category) setSelectedCategory(category);
            setAuthMode(mode);
            setShowAuth(true);
          }}
        />
      );
    }
    return (
      <AuthContainer
        initialMode={authMode}
        selectedCategory={selectedCategory}
        onBackToLanding={() => setShowAuth(false)}
      />
    );
  }

  // Primary role selection — shown FIRST after login so the user's role
  // (Business Owner vs Accountant) is persisted to their profile before the
  // workspace opens (the role also decides the trial length).
  const handleRoleSelect = (selectedRole: string) => {
    setUserRole(selectedRole);
  };

  if (!userRole) {
    return <RoleSelection onSelect={handleRoleSelect} preselectedCategory={selectedCategory} />;
  }

  return (
    <SubuserPasswordGate>
      <AccountingProvider>
        <AppLayout />
      </AccountingProvider>
    </SubuserPasswordGate>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <HashRouter>
        <AuthProvider>
          <MainApp />
        </AuthProvider>
      </HashRouter>
    </ErrorBoundary>
  );
}
