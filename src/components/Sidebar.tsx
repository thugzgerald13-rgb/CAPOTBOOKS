import { useState, useRef, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../lib/utils';
import { prefetchRoute } from '../lib/routePrefetch';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { useEntitlements, isTrialActive, trialDaysLeft, hasTrialEnded } from '../lib/subscription';
import type { Permission } from '../lib/accessControl';
import { canAccessAdminOrPilotPage, featureAllows, routeRequiresPermission } from '../lib/pagePermissions';
import { useFeatureVisibility } from '../lib/featureVisibility';
import {
  isFeatureVisibleForClient,
  isPageApplicableForWorkspace,
  isPracticeRole,
  isReliefAndSlspApplicable,
  isStrictSwitchedClientMode,
  resolveActiveMatrixClient,
  useShowAllPages,
} from '../lib/workspaceVisibility';
import { resolveTaxpayerComplianceBlueprint } from '../lib/taxpayerComplianceMatrix';
import { actionPermissionKey, dropdownPermissionKey, moduleIdForSidebarPage, modulePermissionKey } from '../lib/granularPermissions';
import { supabase } from '../lib/supabase';
import { 
  Users, Building2, BookText, BookOpen, 
  LineChart, Scale, Receipt, ShoppingCart, 
  TrendingUp, BarChart3, FileText, FileDown, Library, FolderClock, History,
  ChevronDown, ChevronLeft, ChevronRight, Settings, Key, Banknote, Wallet, CreditCard, ShieldAlert, RefreshCw, LogOut, Shield, FolderUp,
  Boxes, CheckCircle2, FileSignature, Home, Landmark, ArrowLeftRight, Wrench, UserCircle, Search, X, Clock3,
  ScanBarcode,
} from 'lucide-react';

interface SidebarProps {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}

/** Pages hidden from everyone except the developer account (isAdmin) until built out. */

export function Sidebar({ isOpen, setIsOpen }: SidebarProps) {
  useFeatureVisibility();
  const {
    navigateToPage,
    setHistoryTab,
    setBirFormTab,
    birFormTab,
    setReliefTab,
    syncData,
    isSyncing,
    isSidebarCollapsed: isCollapsed,
    setSidebarCollapsed: setIsCollapsed,
    activePage,
    historyTab,
    reliefTab,
    currentClient,
    currentClientId,
    ownerClientId,
    clients,
    businessProfile,
  } = useAccounting();
  const { user, isAdmin, userRole, isSubuser, hasPermission, signOut } = useAuth();
  const ent = useEntitlements();
  const [showAllPages, setShowAllPages] = useShowAllPages();
  const toggleShowAllPages = () => {
    setShowAllPages(!showAllPages);
  };
  const isSwitchedClient = isStrictSwitchedClientMode(currentClientId, ownerClientId);
  const activeMatrixClient = resolveActiveMatrixClient(currentClient, businessProfile, currentClientId, ownerClientId);
  const activeMatrixBlueprint = isSwitchedClient && activeMatrixClient
    ? resolveTaxpayerComplianceBlueprint(activeMatrixClient, { userRole, isAdmin })
    : null;
  const slspVisible = isFeatureVisibleForClient(isReliefAndSlspApplicable(activeMatrixClient), {
    isAdmin,
    showAllPages,
    isSwitchedClient,
    isSubuser,
  });
  const isPracticeAccount = isPracticeRole(userRole);
  const trialOn = isTrialActive(ent, isAdmin);
  const trialOver = hasTrialEnded(ent, isAdmin) && Object.keys(ent.paid).length === 0;
  const planButtonLabel = trialOn
    ? `Trial · ${trialDaysLeft(ent, isAdmin)} day${trialDaysLeft(ent, isAdmin) === 1 ? '' : 's'} left`
    : trialOver ? 'Trial ended · Upgrade' : 'Plan & Billing';
  const isSharedClient = Boolean(
    user?.id && currentClient?.userId && String(currentClient.userId) !== String(user.id)
  );
  const mustEnforceClientPerms = isSubuser || isSharedClient;
  const canUse = (permission: Permission) => !mustEnforceClientPerms || hasPermission(permission);
  const canAny = (...permissions: Permission[]) => !mustEnforceClientPerms || permissions.some((permission) => hasPermission(permission));
  const [pendingApprovals, setPendingApprovals] = useState(0);

  // Pending-approval badge (developer only): count users waiting for approval,
  // refreshed every 60s so the developer notices new signups at a glance.
  useEffect(() => {
    if (!isAdmin) { setPendingApprovals(0); return; }
    let cancelled = false;
    const fetchCount = async () => {
      try {
        const { count, error } = await supabase
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .eq('approved', false);
        if (!error && !cancelled) setPendingApprovals(count ?? 0);
      } catch { /* ignore — badge is best-effort */ }
    };
    fetchCount();
    const id = setInterval(fetchCount, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, [isAdmin]);
  const navigate = useNavigate();
  const location = useLocation();
  const [isTransactionsOpen, setIsTransactionsOpen] = useState(false);
  const [isReportsOpen, setIsReportsOpen] = useState(false);
  const [isAfsDraftOpen, setIsAfsDraftOpen] = useState(false);
  const [isFormsOpen, setIsFormsOpen] = useState(false);
  const [isBirOpen, setIsBirOpen] = useState(false);
  const [isSecOpen, setIsSecOpen] = useState(false);
  const [isFilesOpen, setIsFilesOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isBooksOpen, setIsBooksOpen] = useState(false);
  const [isDevOpen, setIsDevOpen] = useState(false);

  // Desktop-only collapse (icon rail). Mobile keeps the existing slide-in drawer
  // behavior. Collapse state itself now lives in AccountingContext, synced to
  // the Supabase `profiles` table — this effect just reacts to it locally.
  useEffect(() => {
    // Close any open dropdowns when the rail collapses so submenus don't
    // linger, disconnected from their (now icon-only) parent.
    if (isCollapsed) {
      setIsTransactionsOpen(false);
      setIsReportsOpen(false);
      setIsAfsDraftOpen(false);
      setIsFormsOpen(false);
      setIsBirOpen(false);
      setIsSecOpen(false);
      setIsSettingsOpen(false);
      setIsBooksOpen(false);
      setIsDevOpen(false);
    }
  }, [isCollapsed]);

  const sidebarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (sidebarRef.current && !sidebarRef.current.contains(event.target as Node)) {
        setIsTransactionsOpen(false);
        setIsReportsOpen(false);
        setIsAfsDraftOpen(false);
        setIsFormsOpen(false);
        setIsBirOpen(false);
        setIsSecOpen(false);
        setIsSettingsOpen(false);
        setIsBooksOpen(false);
        setIsDevOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const toggleDropdown = (dropdown: string) => {
    // If the rail is collapsed, expand it first and open the requested section
    // rather than toggling a submenu the user can't see.
    if (isCollapsed) {
      setIsCollapsed(false);
      setIsTransactionsOpen(dropdown === 'transactions');
      setIsBooksOpen(dropdown === 'books');
      setIsReportsOpen(dropdown === 'reports');
      setIsFormsOpen(dropdown === 'forms');
      setIsSettingsOpen(dropdown === 'settings');
      setIsDevOpen(dropdown === 'dev');
      return;
    }
    setIsTransactionsOpen(dropdown === 'transactions' ? !isTransactionsOpen : false);
    setIsBooksOpen(dropdown === 'books' ? !isBooksOpen : false);
    setIsReportsOpen(dropdown === 'reports' ? !isReportsOpen : false);
    setIsFormsOpen(dropdown === 'forms' ? !isFormsOpen : false);
    setIsSettingsOpen(dropdown === 'settings' ? !isSettingsOpen : false);
    setIsDevOpen(dropdown === 'dev' ? !isDevOpen : false);
  };

  const handleNavClick = (pageId: string, historyType?: string) => {
    if (!canUsePage(pageId)) return;

    if (historyType) {
      setHistoryTab(historyType);
    }

    setPendingPage(pageId);
    navigateToPage(pageId);

    if (!historyType) {
      setIsOpen(false);
    }
  };

  const navItems = [
    { id: 'files', label: 'Upload Files', icon: FolderUp, permission: 'edit_transactions' as Permission },
    { id: 'inventory', label: 'Inventory', icon: Boxes, permission: 'edit_transactions' as Permission },
  ];

  const historyItems = [
    { id: 'expenses', label: 'Expense History', icon: ShoppingCart },
    { id: 'income', label: 'Income History', icon: Receipt },
  ];

  const reportItems = [
    { id: 'reports', label: 'Report Center & Builder', icon: BarChart3 },
    { id: 'trialbalance', label: 'Trial Balance', icon: Scale },
    { id: 'balancesheet', label: 'Balance Sheet', icon: Landmark },
    { id: 'pl', label: 'Profit & Loss', icon: TrendingUp },
    { id: 'assetlapsing', label: 'Asset Lapsing', icon: Wrench },
    { id: 'financial-forecasting', label: 'FS Forecasting (3-Yr)', icon: LineChart },
  ];

  const bookItems = [
    { id: 'journal', label: 'General Journal', icon: BookText },
    { id: 'ledger', label: 'General Ledger', icon: LineChart },
    { id: 'ar-ledger', label: 'Accounts Receivable Ledger', icon: Users },
    { id: 'ap-ledger', label: 'Accounts Payable Ledger', icon: Building2 },
    { id: 'aging-reports', label: 'A/R & A/P Aging Reports', icon: Clock3 },
    { id: 'sales-journal', label: 'Sales Journal', icon: Receipt },
    { id: 'purchase-journal', label: 'Purchase Journal', icon: ShoppingCart },
    { id: 'cash-disbursement', label: 'Cash Disbursement Book', icon: CreditCard },
    { id: 'cash-receipt', label: 'Cash Receipt Journal', icon: Wallet },
    { id: 'bank-reconciliation', label: 'Bank Reconciliation', icon: Landmark },
    { id: 'specialized-books', label: 'Specialized Books (Dev)', icon: BookText },
  ];

  // Sidebar inline search (Run 002 / T002): flat index of every navigable
  // page; typing filters it in an overlay below the search box.
  const [sidebarQuery, setSidebarQuery] = useState('');
  // Optimistic active page so the sidebar highlight snaps immediately on click
  // instead of lingering on the previous route while a lazy-loaded chunk resolves.
  const [pendingPage, setPendingPage] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setPendingPage(undefined);
  }, [activePage]);
  const displayPage = pendingPage !== undefined ? pendingPage : activePage;
  const SIDEBAR_NAV_INDEX: { label: string; pageId: string | null; icon: any; historyTab?: string; keywords: string }[] = [
    { label: 'Dashboard', pageId: null, icon: Home, keywords: 'home overview kpi' },
    { label: 'BIR Inventory Compliance', pageId: 'bir-inventory-compliance', icon: Boxes, keywords: 'bir inventory compliance rmc 8-2023 57-2015 annex a b c d sworn declaration usb dvd' },
    { label: 'Chart of Accounts', pageId: 'coa', icon: BookOpen, keywords: 'accounts coa ledger' },
    { label: 'Billing / Invoices', pageId: 'billing', icon: CreditCard, keywords: 'invoice billing invoicing' },
    { label: 'Payroll', pageId: 'payroll', icon: Banknote, keywords: 'payroll salary employee attendance dtr payslip wages' },
    { label: 'Payroll Settings', pageId: 'payroll/settings', icon: Settings, keywords: 'payroll settings statutory contributions withholding tax overtime work hours' },
    { label: 'Income / Sales', pageId: 'sales', icon: Receipt, keywords: 'income sales revenue' },
    { label: 'Purchases / Bills', pageId: 'purchases', icon: ShoppingCart, keywords: 'purchases bills expenses payable' },
    { label: 'Journal Voucher', pageId: 'journal-voucher', icon: FileSignature, keywords: 'journal entry je voucher' },
    { label: 'Expense History', pageId: 'history', historyTab: 'expenses', icon: ShoppingCart, keywords: 'expense history purchases' },
    { label: 'Income History', pageId: 'history', historyTab: 'income', icon: Receipt, keywords: 'income history sales' },
    { label: 'Summary List of Purchases (SLP)', pageId: 'history', historyTab: 'slp', icon: FolderClock, keywords: 'slp summary list of purchases bir input vat' },
    { label: 'Summary List of Sales (SLS)', pageId: 'history', historyTab: 'sls', icon: FolderClock, keywords: 'sls summary list of sales bir output vat' },
    { label: 'Compliance Tracker', pageId: 'compliance-tracker', icon: Shield, keywords: 'compliance filing deadline bir' },
    { label: 'BIR Forms', pageId: 'bir-forms', icon: FileText, keywords: 'bir forms tax 1701 2550 1601' },
    { label: 'BIR E-Invoicing (EIS)', pageId: 'eis-center', icon: FileSignature, keywords: 'eis einvoice e-invoicing bir invoice json pti certification transmit' },
    { label: 'Cash Flow', pageId: 'cashflow', icon: Wallet, keywords: 'cash flow statement' },
    { label: 'General Journal', pageId: 'journal', icon: BookText, keywords: 'general journal gj book' },
    { label: 'General Ledger', pageId: 'ledger', icon: LineChart, keywords: 'general ledger gl book' },
    { label: 'Accounts Receivable Ledger', pageId: 'ar-ledger', icon: Users, keywords: 'accounts receivable ledger ar customer subsidiary ledger sl receivables' },
    { label: 'Accounts Payable Ledger', pageId: 'ap-ledger', icon: Building2, keywords: 'accounts payable ledger ap supplier vendor subsidiary ledger sl payables' },
    { label: 'A/R & A/P Aging Reports', pageId: 'aging-reports', icon: Clock3, keywords: 'aging accounts receivable accounts payable overdue current 30 60 90 customer supplier' },
    { label: 'Sales Journal', pageId: 'sales-journal', icon: Receipt, keywords: 'sales journal book' },
    { label: 'Purchase Journal', pageId: 'purchase-journal', icon: ShoppingCart, keywords: 'purchase journal book' },
    { label: 'Cash Disbursement Book', pageId: 'cash-disbursement', icon: CreditCard, keywords: 'cash disbursement cdb book' },
    { label: 'Cash Receipt Journal', pageId: 'cash-receipt', icon: Wallet, keywords: 'cash receipt crj book' },
    { label: 'Bank Reconciliation', pageId: 'bank-reconciliation', icon: Landmark, keywords: 'bank reconciliation statement csv ofx bdo bpi gcash maya cleared uncleared match' },
    { label: 'Specialized Books (Dev)', pageId: 'specialized-books', icon: BookText, keywords: 'specialized auxiliary books sales returns credit memo purchase returns debit memo cash book bank ledger petty cash imprest check voucher register project cost center loan equity dividend dev' },
    { label: 'Report Center & Builder', pageId: 'reports', icon: BarChart3, keywords: 'report center custom report builder advanced reporting presets vat ewt sales expenses inventory' },
    { label: 'Trial Balance', pageId: 'trialbalance', icon: Scale, keywords: 'trial balance tb report' },
    { label: 'Balance Sheet', pageId: 'balancesheet', icon: Landmark, keywords: 'balance sheet bs financial position' },
    { label: 'Profit & Loss', pageId: 'pl', icon: TrendingUp, keywords: 'profit loss pnl income statement' },
    { label: 'Asset Lapsing', pageId: 'assetlapsing', icon: Wrench, keywords: 'asset lapsing fixed depreciation' },
    { label: 'FS Forecasting (3-Yr)', pageId: 'financial-forecasting', icon: LineChart, keywords: 'forecast forecasting projection 3 year financial statements budget scenario cash flow' },
    { label: 'Upload Files', pageId: 'files', icon: FolderUp, keywords: 'upload files receipts documents' },
    { label: 'Inventory', pageId: 'inventory', icon: Boxes, keywords: 'inventory stock items' },
    { label: 'Pharmacy POS', pageId: 'pos', icon: ScanBarcode, keywords: 'pos cashier pharmacy sale scan barcode senior pwd discount cart checkout receipt' },
    { label: 'Clients', pageId: 'clients', icon: Users, keywords: 'clients entities' },
    { label: 'Business Profile', pageId: 'business', icon: Building2, keywords: 'business profile tin rdo setup' },
    { label: 'Account Settings', pageId: 'account-settings', icon: UserCircle, keywords: 'account settings profile' },
    { label: 'System Config Overview', pageId: 'developertools/systemconfig', icon: Settings, keywords: 'developer admin system config overview index superuser' },
    { label: 'Taxpayer Config & Test Bench', pageId: 'developertools/systemconfig/taxpayer-config', icon: Scale, keywords: 'developer taxpayer profile manager category test bench matrix vat bir' },
    { label: 'Users, Health & Audit', pageId: 'developertools/systemconfig/users', icon: Users, keywords: 'developer registered users approvals temporary unlocks account health monitor role permissions matrix audit trail' },
    { label: 'Access Controls & UI Variants', pageId: 'developertools/systemconfig/access-controls', icon: Shield, keywords: 'developer global feature visibility targeted feature access rules ui variant assignments' },
    { label: 'Dev Tools & System Status', pageId: 'developertools/systemconfig/tools', icon: Wrench, keywords: 'developer view switcher feature flags backup restore active client context system status' },
    { label: 'Developer Diagnostics', pageId: 'developertools/diagnostics', icon: LineChart, keywords: 'developer diagnostics egress environment supabase' },
  ];
  // Must stay aligned with src/lib/pagePermissions.ts ROUTE_PERMISSIONS so a
  // team member never SEES a page the URL guard would bounce them out of.
  // Owners / standalone accounts bypass via canUse() (!isSubuser).
  const pagePermission = (pageId: string | null): Permission | null => {
    if (!pageId) return null;
    return routeRequiresPermission(`/${pageId.replace(/^\/+/, '')}`);
  };

  const canUsePage = (pageId: string | null): boolean => {
    if (!isAdmin && !featureAllows(pageId)) return false;
    if (!isPageApplicableForWorkspace(pageId, {
      userRole,
      isSubuser,
      client: activeMatrixClient,
      isAdmin,
      showAllOverride: showAllPages,
      clientCount: Object.keys(clients || {}).length,
      isSwitchedClient,
    }).visible) return false;
    const permission = pagePermission(pageId);
    if (permission && !canUse(permission)) return false;
    const moduleId = moduleIdForSidebarPage(pageId);
    return !moduleId || (hasPermission(modulePermissionKey(moduleId)) && hasPermission(actionPermissionKey(moduleId, 'view')));
  };

  const sidebarFiltered = sidebarQuery.trim()
    ? SIDEBAR_NAV_INDEX.filter(i =>
        i.label.toLowerCase().includes(sidebarQuery.trim().toLowerCase()) ||
        i.keywords.includes(sidebarQuery.trim().toLowerCase())).filter(i => {
        if ((i.historyTab === 'slp' || i.historyTab === 'sls') && !isAdmin) {
          return false;
        }
        return canUsePage(i.pageId);
      }).filter(i => canAccessAdminOrPilotPage(i.pageId, isAdmin))
        .filter(i => isAdmin || featureAllows(i.pageId))
    : [];

  // Persistent "selected" highlight — applied to the nav button whose page
  // matches the current route, so the active selection stays highlighted.
  const activeIndigo = "bg-indigo-100/70 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300";
  const activeBlue = "bg-blue-100/70 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300";
  const activeAmber = "bg-amber-100/70 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300";
  const activeCyan = "bg-cyan-100/70 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300";
  const activeEmerald = "bg-emerald-100/80 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800";

  return (
    <>
      {/* Mobile overlay */}
      {isOpen && (
        <div 
          className="fixed inset-0 bg-black/20 z-40 md:hidden" 
          onClick={() => setIsOpen(false)}
        />
      )}

      <div ref={sidebarRef} className={cn(
        "fixed md:static inset-y-0 left-0 w-64 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col z-50 transform transition-all duration-300 md:translate-x-0 h-screen",
        isCollapsed ? "md:w-20" : "md:w-64",
        isOpen ? "translate-x-0" : "-translate-x-full"
      )}>
        <div className="relative p-6 border-b border-slate-200 dark:border-slate-800 text-center shrink-0 overflow-visible">
          <h2 className="text-2xl font-black tracking-tighter text-blue-900 dark:text-blue-400 flex items-center justify-center whitespace-nowrap">
            <span className={cn(isCollapsed && "md:hidden")}>
              CAPOT<span className="text-amber-500 italic">BOOKS</span>
            </span>
            <span className={cn("hidden", isCollapsed && "md:inline")}>
              C<span className="text-amber-500 italic">B</span>
            </span>
          </h2>

          {/* Desktop-only collapse toggle */}
          <button
            onClick={() => setIsCollapsed(!isCollapsed)}
            className="hidden md:flex items-center justify-center absolute -right-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 transition-all z-10"
            title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className={cn("flex-1 overflow-y-auto pt-4 pb-8 px-3 flex flex-col gap-1 custom-scrollbar", isCollapsed && "md:px-2")}>
          {/* Inline nav search (Run 002 / T002) — filters every page by label/keyword */}
          <div className={cn("relative mb-2", isCollapsed && "md:hidden")}>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-slate-500 pointer-events-none" />
              <input
                value={sidebarQuery}
                onChange={e => setSidebarQuery(e.target.value)}
                placeholder="Search pages…"
                className="w-full pl-9 pr-8 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
              />
              {sidebarQuery && (
                <button
                  onClick={() => setSidebarQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {sidebarFiltered.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-xl max-h-[55vh] overflow-y-auto py-1 animate-scale-in">
                {sidebarFiltered.map(item => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.label}
                      disabled={!canUsePage(item.pageId)}
                      onClick={() => {
                        if (item.historyTab) setHistoryTab(item.historyTab);
                        setPendingPage(item.pageId); navigateToPage(item.pageId);
                        setSidebarQuery('');
                        setIsOpen(false);
                      }}
                      className={cn(
                        "w-full flex items-center gap-2.5 px-3 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-blue-900/20 hover:text-blue-700 dark:hover:text-blue-300 transition-colors text-left",
                        !canUsePage(item.pageId) && "opacity-40 grayscale cursor-not-allowed pointer-events-none"
                      )}
                    >
                      <Icon className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {sidebarQuery.trim() && sidebarFiltered.length === 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-xl px-3 py-4 text-center text-xs text-slate-400">
                No pages match “{sidebarQuery}”
              </div>
            )}
          </div>
          {canUsePage(null) && (
            <button
              onClick={() => {
                if (!canUsePage(null)) return;
                setPendingPage(null); navigateToPage(null);
                setIsOpen(false);
              }}
              title={isCollapsed ? "Dashboard" : undefined}
              className={cn(
                "flex items-center gap-3 px-4 py-3 text-sm rounded-xl transition-all w-full text-left group mb-1 shrink-0",
                !displayPage
                  ? "font-bold text-blue-700 dark:text-blue-400 bg-blue-50/80 dark:bg-blue-900/25 hover:bg-blue-100 dark:hover:bg-blue-900/30"
                  : "font-medium text-slate-700 dark:text-slate-300 hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <Home className="w-5 h-5 opacity-80 group-hover:opacity-100 transition-opacity shrink-0" />
              <span className={cn(isCollapsed && "md:hidden")}>Dashboard</span>
            </button>
          )}

          {canUsePage('clients') && (
            <button
              onClick={() => {
                if (!canUsePage('clients')) return;
                handleNavClick('clients');
              }}
              title={isCollapsed ? "Client Portfolio" : undefined}
              className={cn(
                "flex items-center gap-3 px-4 py-3 text-sm rounded-xl transition-all w-full text-left group mb-1 shrink-0",
                displayPage === 'clients'
                  ? "font-bold text-blue-700 dark:text-blue-400 bg-blue-50/80 dark:bg-blue-900/25"
                  : "font-medium text-slate-700 dark:text-slate-300 hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <Users className="w-5 h-5 opacity-80 group-hover:opacity-100 transition-opacity shrink-0" />
              <span className={cn(isCollapsed && "md:hidden")}>Client Portfolio</span>
            </button>
          )}

          {/* Transactions Collapsible Dropdown (Income + Expenses + Transaction History, merged) */}
          {canAny('edit_transactions', 'view_reports', 'manage_settings') && ['coa','billing','sales','purchases','journal-voucher','history','pos'].some(canUsePage) && (
          <div className="flex flex-col">
            <button
              onClick={() => toggleDropdown('transactions')}
              title={isCollapsed ? "Transactions" : undefined}
              className={cn(
                "flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl transition-all w-full text-left group",
                (isTransactionsOpen || ['coa','billing','sales','journal-voucher','history','pos'].includes(displayPage) || displayPage?.startsWith('purchases')) ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-900/20 dark:text-indigo-400" : "hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <div className="flex items-center gap-3">
                <History className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>Transactions</span>
              </div>
              <ChevronDown className={cn("w-4 h-4 transition-transform duration-300", isTransactionsOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
            </button>

            <AnimatePresence>
              {isTransactionsOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0"
                >
                  {canUse('manage_settings') && canUsePage('coa') && (
                    <button
                      onClick={() => {
                        handleNavClick('coa');
                        setIsOpen(false);
                      }}
                      className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'coa' && activeIndigo)}
                    >
                      <BookOpen className="w-4 h-4" />
                      Chart of Accounts
                    </button>
                  )}
                  {canUse('edit_transactions') && canUsePage('billing') && (isAdmin || featureAllows('billing')) && (
                    <button
                      onClick={() => {
                        handleNavClick('billing');
                        setIsOpen(false);
                      }}
                      className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'billing' && activeIndigo)}
                    >
                      <CreditCard className="w-4 h-4" />
                      Billing
                    </button>
                  )}
                  {canUse('edit_transactions') && canUsePage('sales') && (isAdmin || featureAllows('sales')) && (
                    <button
                      onClick={() => {
                        handleNavClick('sales');
                        setIsOpen(false);
                      }}
                      className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'sales' && activeIndigo)}
                    >
                      <Receipt className="w-4 h-4" />
                      Income
                    </button>
                  )}
                  {canUse('edit_transactions') && canUsePage('purchases') && (
                    <button
                      onClick={() => {
                          handleNavClick('purchases');
                          setIsOpen(false);
                      }}
                      className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage?.startsWith('purchases') && activeIndigo)}
                    >
                      <ShoppingCart className="w-4 h-4" />
                      Purchases
                    </button>
                  )}
                  {canUse('edit_transactions') && canUsePage('journal-voucher') && (
                    <button
                      onClick={() => {
                        setPendingPage('journal-voucher'); navigateToPage('journal-voucher');
                        setIsOpen(false);
                      }}
                      className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'journal-voucher' && activeIndigo)}
                    >
                      <FileSignature className="w-4 h-4" />
                      Journal Voucher
                    </button>
                  )}
                  {/* Pharmacy POS — developer account only for now; hidden on non-retail switched clients. */}
                  {canAccessAdminOrPilotPage('pos', isAdmin) && canUsePage('pos') && (
                    <button
                      disabled={!canUse('edit_transactions')}
                      onClick={() => {
                        handleNavClick('pos');
                        setIsOpen(false);
                      }}
                      className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'pos' && activeIndigo)}
                    >
                      <ScanBarcode className="w-4 h-4" />
                      Pharmacy POS
                      <span className="ml-auto text-[9px] font-black uppercase tracking-wide bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 rounded px-1.5 py-0.5">Dev</span>
                    </button>
                  )}

                  <hr className="border-slate-100 dark:border-slate-800 my-1" />

                  {historyItems.filter((item) => (isAdmin || featureAllows('history')) && canUsePage('history') && hasPermission(dropdownPermissionKey('history', 'history_type', item.id))).map((subItem) => {
                    const SubIcon = subItem.icon;
                    return (
                      <button
                        key={subItem.id}
                        disabled={!canUse('view_reports')}
                        onClick={() => {
                          handleNavClick('history', subItem.id);
                          setIsOpen(false);
                        }}
                        className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'history' && historyTab === subItem.id && activeIndigo)}
                      >
                        <SubIcon className="w-4 h-4" />
                        {subItem.label}
                      </button>
                    );
                  })}
                  {isAdmin && (
                    <>
                      {canUsePage('purchase-journal') && (
                        <button
                          disabled={!canUse('view_reports')}
                          onClick={() => {
                            handleNavClick('history', 'slp');
                            setIsOpen(false);
                          }}
                          className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'history' && historyTab === 'slp' && activeIndigo)}
                        >
                          <FolderClock className="w-4 h-4" />
                          Summary List of Purchases (SLP)
                        </button>
                      )}
                      {canUsePage('sales-journal') && (
                        <button
                          disabled={!canUse('view_reports')}
                          onClick={() => {
                            handleNavClick('history', 'sls');
                            setIsOpen(false);
                          }}
                          className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'history' && historyTab === 'sls' && activeIndigo)}
                        >
                          <FolderClock className="w-4 h-4" />
                          Summary List of Sales (SLS)
                        </button>
                      )}
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          )}

          {/* Payroll workspace integrated from Paykaya Enterprise Hub */}
          {canUse('edit_transactions') && canUsePage('payroll') && (isAdmin || featureAllows('payroll')) && (
            <button
              onClick={() => handleNavClick('payroll')}
              title={isCollapsed ? "Payroll" : undefined}
              className={cn(
                "flex items-center gap-3 px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-slate-800 dark:hover:text-emerald-400 transition-all w-full text-left group",
                displayPage === 'payroll' && "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <Banknote className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
              <span className={cn(isCollapsed && "md:hidden")}>Payroll</span>
            </button>
          )}

          {/* Compliance Collapsible Dropdown */}
          {canAny('view_reports', 'edit_transactions') && ['compliance-tracker','bir-forms','eis-center','alphalist','relief','bir-inventory-compliance','afs-financial-position','afs-income-statements','afs-equity-retained-earnings','afs-cash-flows','afs-notes','afs-ppe'].some(canUsePage) && (
          <div className="flex flex-col">
            <button
              onClick={() => toggleDropdown('forms')}
              title={isCollapsed ? "Compliance" : undefined}
              className={cn(
                "flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl transition-all w-full text-left group",
                (isFormsOpen || ['compliance-tracker', 'bir-forms', 'eis-center', 'alphalist', 'relief', 'bir-inventory-compliance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe'].includes(displayPage)) ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-900/20 dark:text-indigo-400" : "hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <div className="flex items-center gap-3">
                <FileText className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>Compliance</span>
              </div>
              <ChevronDown className={cn("w-4 h-4 transition-transform duration-300", isFormsOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
            </button>

            <AnimatePresence>
            {isFormsOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0"
              >
                {canUse('view_reports') && canUsePage('compliance-tracker') && (
                  <button
                    onClick={() => {
                      handleNavClick('compliance-tracker');
                      setIsOpen(false);
                    }}
                    className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-emerald-600 dark:text-emerald-400 rounded-lg bg-emerald-50/50 dark:bg-emerald-950/10 border border-emerald-100/30 hover:bg-emerald-100/50 dark:hover:bg-emerald-900/20 transition-all w-full text-left", displayPage === 'compliance-tracker' && activeEmerald)}
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    Compliance Tracker
                  </button>
                )}
                {/* BIR — nested collapsible; Forms lives under it */}
                {(['bir-forms','eis-center','alphalist','relief'].some(canUsePage) || (canAccessAdminOrPilotPage('bir-inventory-compliance', isAdmin) && canUsePage('bir-inventory-compliance'))) && (
                <div className="flex flex-col">
                  <button
                    onClick={() => setIsBirOpen(!isBirOpen)}
                    className={cn("flex items-center justify-between gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", (displayPage === 'bir-forms' || displayPage === 'eis-center' || displayPage === 'relief' || displayPage === 'alphalist' || displayPage === 'bir-inventory-compliance') && activeIndigo)}
                  >
                    <span className="flex items-center gap-3">
                      <Landmark className="w-4 h-4" />
                      BIR
                    </span>
                    <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", isBirOpen ? "rotate-180" : "")} />
                  </button>
                  <AnimatePresence>
                    {isBirOpen && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="overflow-hidden flex flex-col gap-1 pl-4"
                      >
                        {canUse('view_reports') && canUsePage('bir-forms') && (
                          <button
                            onClick={() => {
                              setBirFormTab('ebirforms');
                              handleNavClick('bir-forms');
                              setIsOpen(false);
                            }}
                            className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'bir-forms' && birFormTab === 'ebirforms' && activeIndigo)}
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            eBIRForms
                          </button>
                        )}
                        {canUse('edit_transactions') && canUsePage('eis-center') && (
                          <button
                            onClick={() => {
                              handleNavClick('eis-center');
                              setIsOpen(false);
                            }}
                            className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'eis-center' && activeIndigo)}
                          >
                            <FileSignature className="w-3.5 h-3.5" />
                            E-Invoicing (EIS)
                          </button>
                        )}
                        {canUse('view_reports') && canUsePage('alphalist') && (
                          <button
                            onClick={() => {
                              handleNavClick('alphalist');
                              setIsOpen(false);
                            }}
                            className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'alphalist' && activeIndigo)}
                          >
                            <Users className="w-3.5 h-3.5" />
                            Alphalist (1604-E/CF)
                          </button>
                        )}
                        {/* RELIEF — single link; Sales / Purchases / Importation are tabs inside the page.
                            Hidden & locked for Non-VAT / VAT-Exempt / 8%-Flat taxpayers (no RELIEF filing obligation). */}
                        {canUsePage('relief') && (
                          <button
                            disabled={!canUse('view_reports')}
                            onClick={() => {
                              handleNavClick('relief');
                              setIsOpen(false);
                            }}
                            className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'relief' && activeIndigo)}
                          >
                            <FileText className="w-3.5 h-3.5" />
                            Relief
                          </button>
                        )}
                        {/* BIR Inventory Compliance (RMC 8-2023) — developer-only first (Business + Firm editions) */}
                        {canAccessAdminOrPilotPage('bir-inventory-compliance', isAdmin) && canUsePage('bir-inventory-compliance') && (
                          <button
                            onClick={() => {
                              navigateToPage('bir-inventory-compliance');
                              setIsOpen(false);
                            }}
                            className={cn("flex items-center justify-between gap-2 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'bir-inventory-compliance' && activeIndigo)}
                          >
                            <span className="flex items-center gap-3">
                              <Boxes className="w-3.5 h-3.5" />
                              BIR Inventory Compliance
                            </span>
                            <span className="rounded bg-amber-100 dark:bg-amber-900/50 px-1.5 py-0.5 text-[9px] font-extrabold text-amber-800 dark:text-amber-300">
                              DEV
                            </span>
                          </button>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                )}
                {/* SEC — nested collapsible; AFS Draft lives under it */}
                {['afs-financial-position','afs-income-statements','afs-equity-retained-earnings','afs-cash-flows','afs-notes','afs-ppe'].some(canUsePage) && (
                <div className="flex flex-col">
                  <button
                    disabled={!canUse('view_reports')}
                    onClick={() => setIsSecOpen(!isSecOpen)}
                    className={cn("flex items-center justify-between gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", ['afs-financial-position','afs-income-statements','afs-equity-retained-earnings','afs-cash-flows','afs-notes','afs-ppe'].includes(displayPage) && activeIndigo)}
                  >
                    <span className="flex items-center gap-3">
                      <Building2 className="w-4 h-4" />
                      SEC
                    </span>
                    <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", isSecOpen ? "rotate-180" : "")} />
                  </button>
                  <AnimatePresence>
                    {isSecOpen && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="overflow-hidden flex flex-col gap-1 pl-4"
                      >
                        {/* AFS Draft - separate financial statement drafts */}
                        <div className="flex flex-col">
                          <button
                            disabled={!canUse('view_reports')}
                            onClick={() => setIsAfsDraftOpen(!isAfsDraftOpen)}
                            className={cn("flex items-center justify-between gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", ['afs-financial-position','afs-income-statements','afs-equity-retained-earnings','afs-cash-flows','afs-notes','afs-ppe'].includes(displayPage) && activeIndigo)}
                          >
                            <span className="flex items-center gap-3">
                              <FileText className="w-3.5 h-3.5" />
                              AFS Draft
                            </span>
                            <ChevronDown className={cn("w-3 h-3 transition-transform", isAfsDraftOpen ? "rotate-180" : "")} />
                          </button>
                          <AnimatePresence>
                            {isAfsDraftOpen && (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.15 }}
                                className="overflow-hidden flex flex-col gap-1 pl-4"
                              >
                                {canUsePage('afs-financial-position') && (
                                  <button disabled={!canUse('view_reports')} onClick={() => handleNavClick('afs-financial-position')} className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'afs-financial-position' && activeIndigo)}>
                                    <Landmark className="w-3.5 h-3.5 shrink-0" /> Statement of Financial Position
                                  </button>
                                )}
                                {canUsePage('afs-income-statements') && (
                                  <button disabled={!canUse('view_reports')} onClick={() => handleNavClick('afs-income-statements')} className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'afs-income-statements' && activeIndigo)}>
                                    <TrendingUp className="w-3.5 h-3.5 shrink-0" /> Statement of Comprehensive Income
                                  </button>
                                )}
                                {canUsePage('afs-equity-retained-earnings') && (
                                  <button disabled={!canUse('view_reports')} onClick={() => handleNavClick('afs-equity-retained-earnings')} className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'afs-equity-retained-earnings' && activeIndigo)}>
                                    <Scale className="w-3.5 h-3.5 shrink-0" /> Statement of Changes in Equity
                                  </button>
                                )}
                                {canUsePage('afs-cash-flows') && (
                                  <button disabled={!canUse('view_reports')} onClick={() => handleNavClick('afs-cash-flows')} className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'afs-cash-flows' && activeIndigo)}>
                                    <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" /> Statement of Cash Flows
                                  </button>
                                )}
                                {canUsePage('afs-notes') && (
                                  <button disabled={!canUse('view_reports')} onClick={() => handleNavClick('afs-notes')} className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'afs-notes' && activeIndigo)}>
                                    <BookText className="w-3.5 h-3.5 shrink-0" /> Notes to Financial Statements
                                  </button>
                                )}
                                {canUsePage('afs-ppe') && (
                                  <button disabled={!canUse('view_reports')} onClick={() => handleNavClick('afs-ppe')} className={cn("flex items-center gap-3 px-4 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400 transition-all w-full text-left", displayPage === 'afs-ppe' && activeIndigo)}>
                                    <Wrench className="w-3.5 h-3.5 shrink-0" /> Property, Plant & Equipment (PPE)
                                  </button>
                                )}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          )}

          {navItems.filter((i) => i.id !== 'files' && canAccessAdminOrPilotPage(i.id, isAdmin) && (isAdmin || featureAllows(i.id)) && canUsePage(i.id) && canUse(i.permission)).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                onClick={() => handleNavClick(item.id)}
                disabled={!canUse(item.permission)}
                title={isCollapsed ? item.label : (!canUse(item.permission) ? `${item.label} is not enabled for your role` : undefined)}
                className={cn(
                  "flex items-center gap-3 px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800 dark:hover:text-blue-400 transition-all w-full text-left group",
                  displayPage === item.id && activeBlue,
                  isCollapsed && "md:justify-center md:px-2"
                )}
              >
                <Icon className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>{item.label}</span>
              </button>
            );
          })}

          {/* Upload Files Collapsible Dropdown — Income / Expense / Other files */}
          {canUse('edit_transactions') && (isAdmin || featureAllows('files')) && canUsePage('files') && (
          <div className="flex flex-col">
            <button
              onClick={() => setIsFilesOpen(!isFilesOpen)}
              title={isCollapsed ? "Upload Files" : undefined}
              className={cn(
                "flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl transition-all w-full text-left group",
                (isFilesOpen || displayPage === 'files') ? "bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400" : "hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <div className="flex items-center gap-3">
                <FolderUp className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>Upload Files</span>
              </div>
              <ChevronDown className={cn("w-4 h-4 transition-transform duration-300", isFilesOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
            </button>
            <AnimatePresence>
              {isFilesOpen && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0">
                  {([['income','Income Files'],['expense','Expense Files'],['other','Other Files']] as const).map(([key,label]) => (
                    <button key={key} disabled={!canUse('edit_transactions')}
                      onClick={() => { setPendingPage(`files/${key}`); navigateToPage(`files/${key}`); setIsOpen(false); setIsFilesOpen(false); }}
                      className="flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-slate-800 dark:hover:text-blue-400 transition-all w-full text-left">
                      <FolderUp className="w-3.5 h-3.5" /> {label}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          )}
          {/* Reports Collapsible Dropdown */}
          {canUse('view_reports') && reportItems.some((i) => canAccessAdminOrPilotPage(i.id, isAdmin) && (isAdmin || featureAllows(i.id)) && canUsePage(i.id)) && (
          <div className="flex flex-col">
            <button
              onClick={() => toggleDropdown('reports')}
              title={isCollapsed ? "Reports" : undefined}
              className={cn(
                "flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl transition-all w-full text-left group",
                (isReportsOpen || ['reports','trialbalance','balancesheet','pl','assetlapsing','financial-forecasting'].includes(displayPage)) ? "bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400" : "hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <div className="flex items-center gap-3">
                <FileText className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>Reports</span>
              </div>
              <ChevronDown className={cn("w-4 h-4 transition-transform duration-300", isReportsOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
            </button>

            <AnimatePresence>
              {isReportsOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0"
                >
                  {reportItems.filter((i) => canAccessAdminOrPilotPage(i.id, isAdmin) && (isAdmin || featureAllows(i.id)) && canUsePage(i.id)).map((subItem) => {
                    const SubIcon = subItem.icon;
                    return (
                      <button
                        key={subItem.id}
                        disabled={!canUse('view_reports')}
                        onMouseEnter={() => prefetchRoute(subItem.id)}
                        onClick={() => handleNavClick(subItem.id)}
                        className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-amber-50 hover:text-amber-600 dark:hover:bg-slate-800 dark:hover:text-amber-400 transition-all w-full text-left", displayPage === subItem.id && activeAmber, !canUse('view_reports') && "opacity-40 grayscale cursor-not-allowed pointer-events-none")}
                      >
                        <SubIcon className="w-4 h-4" />
                        {subItem.label}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          )}

          {/* Books Collapsible Dropdown */}
          {canAny('view_reports', 'edit_transactions') && bookItems.some((i) => (isAdmin || featureAllows(i.id)) && canUsePage(i.id)) && (
          <div className="flex flex-col">
            <button
              onClick={() => toggleDropdown('books')}
              title={isCollapsed ? "Books" : undefined}
              className={cn(
                "flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl transition-all w-full text-left group",
                (isBooksOpen || ['journal','ledger','ar-ledger','ap-ledger','subsidiary-ledger','aging-reports','sales-journal','purchase-journal','cash-disbursement','cash-receipt','bank-reconciliation','specialized-books'].includes(displayPage)) ? "bg-cyan-50 text-cyan-700 dark:bg-cyan-900/20 dark:text-cyan-400" : "hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <div className="flex items-center gap-3">
                <Library className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>Books</span>
              </div>
              <ChevronDown className={cn("w-4 h-4 transition-transform duration-300", isBooksOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
            </button>

            <AnimatePresence>
              {isBooksOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0"
                >
                  {bookItems.filter((i) => (isAdmin || featureAllows(i.id)) && canUsePage(i.id)).map((subItem) => {
                    const SubIcon = subItem.icon;
                    return (
                      <button
                        key={subItem.id}
                        disabled={!canAny('view_reports', 'edit_transactions')}
                        onMouseEnter={() => prefetchRoute(subItem.id)}
                        onClick={() => handleNavClick(subItem.id)}
                        className={cn("flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-cyan-50 hover:text-cyan-600 dark:hover:bg-slate-800 dark:hover:text-cyan-400 transition-all w-full text-left", displayPage === subItem.id && activeCyan, !canAny('view_reports', 'edit_transactions') && "opacity-40 grayscale cursor-not-allowed pointer-events-none")}
                      >
                        <SubIcon className="w-4 h-4" />
                        {subItem.label}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          )}

          {/* Settings Collapsible Dropdown */}
          <div className="flex flex-col">
            <button
              onClick={() => toggleDropdown('settings')}
              title={isCollapsed ? "Settings" : undefined}
              className={cn(
                "flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-xl transition-all w-full text-left group",
                (isSettingsOpen || ['business','tinlibrary','account-settings','team'].includes(displayPage)) ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100" : "hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-slate-800",
                isCollapsed && "md:justify-center md:px-2"
              )}
            >
              <div className="flex items-center gap-3">
                <Settings className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>Settings</span>
              </div>
              <ChevronDown className={cn("w-4 h-4 transition-transform duration-300", isSettingsOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
            </button>

            <AnimatePresence>
              {isSettingsOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0"
                >
                  {canUse('manage_settings') && canUsePage('business') && (
                    <button
                      onClick={() => handleNavClick('business')}
                      className="flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-all w-full text-left"
                    >
                      <Building2 className="w-4 h-4" />
                      Business Profiles
                    </button>
                  )}
                  {canUse('manage_settings') && canUsePage('tinlibrary') && (
                    <button
                      onClick={() => handleNavClick('tinlibrary')}
                      className="flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-all w-full text-left"
                    >
                      <Building2 className="w-4 h-4" />
                      TIN Library
                    </button>
                  )}
                  <button
                    onClick={() => handleNavClick('account-settings')}
                    className="flex items-center gap-3 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 rounded-lg hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-all w-full text-left"
                  >
                    <UserCircle className="w-4 h-4" />
                    Account Settings
                  </button>
                  {canUse('manage_users') && canUsePage('team') && (
                    <button
                      onClick={() => handleNavClick('team')}
                      className={`flex items-center gap-3 px-4 py-2 text-xs font-bold rounded-lg transition-all w-full text-left ${displayPage === 'team' ? 'bg-cyan-50 text-cyan-700 dark:bg-cyan-900/20 dark:text-cyan-400' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-200'}`}
                    >
                      <Users className="w-4 h-4" />
                      Team &amp; Subusers
                    </button>
                  )}
                  <button
                    onClick={() => {
                       syncData();
                       setIsOpen(false);
                    }}
                    disabled={isSyncing}
                    className="flex items-center gap-3 px-4 py-2 text-xs font-bold text-blue-600 dark:text-blue-400 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-all w-full text-left disabled:opacity-50"
                  >
                    <RefreshCw className={cn("w-4 h-4", isSyncing && "animate-spin")} />
                    {isSyncing ? 'Syncing...' : 'Sync Data Now'}
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Developer Tools Dropdown for Admin */}
          {isAdmin && (
            <div className="flex flex-col mt-4 pt-4 border-t border-slate-200 dark:border-slate-800">
              <button
                onClick={() => toggleDropdown('dev')}
                title={isCollapsed ? "Developer Tools" : undefined}
                className={cn(
                  "flex items-center justify-between px-4 py-3 text-sm font-medium rounded-xl transition-all w-full text-left group",
                  isDevOpen || location.pathname.startsWith('/developertools/')
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400"
                    : "text-emerald-600 dark:text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-900/10",
                  isCollapsed && "md:justify-center md:px-2"
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <ShieldAlert className="w-5 h-5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0" />
                  <span className={cn("flex items-center gap-2 truncate", isCollapsed && "md:hidden")}>
                    Developer Tools
                    {pendingApprovals > 0 && !isDevOpen && (
                      <span
                        title={`${pendingApprovals} user(s) pending approval`}
                        className="bg-amber-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 min-w-[18px] text-center animate-pulse"
                      >
                        {pendingApprovals}
                      </span>
                    )}
                  </span>
                </div>
                <ChevronDown className={cn("w-4 h-4 transition-transform duration-300 shrink-0", isDevOpen ? "rotate-180" : "", isCollapsed && "md:hidden")} />
              </button>

              <AnimatePresence>
                {isDevOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden flex flex-col gap-1 mt-1 pl-4 pb-1 shrink-0"
                  >
                    {[
                      { path: '/developertools/systemconfig', label: 'System Config Overview', icon: Settings },
                      { path: '/developertools/systemconfig/taxpayer-config', label: 'Taxpayer Config & Test Bench', icon: Scale },
                      { path: '/developertools/systemconfig/users', label: 'Users, Health & Audit', icon: Users, badge: pendingApprovals },
                      { path: '/developertools/systemconfig/access-controls', label: 'Access Controls & UI Variants', icon: Shield },
                      { path: '/developertools/systemconfig/tools', label: 'Dev Tools & System Status', icon: Wrench },
                      { path: '/developertools/diagnostics', label: 'Diagnostics', icon: LineChart },
                    ].map((devItem) => {
                      const DevIcon = devItem.icon;
                      const isActive = location.pathname.replace(/\/+$/, '') === devItem.path;
                      return (
                        <button
                          key={devItem.path}
                          onClick={() => {
                            navigate(devItem.path);
                            setIsOpen(false);
                            setIsDevOpen(false);
                          }}
                          className={cn(
                            "flex items-center gap-3 px-4 py-2 text-xs font-bold rounded-lg transition-all w-full text-left",
                            isActive
                              ? activeEmerald
                              : "text-slate-500 dark:text-slate-400 hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-900/20 dark:hover:text-emerald-400"
                          )}
                        >
                          <DevIcon className="w-4 h-4 shrink-0" />
                          <span className="flex items-center gap-2 min-w-0">
                            <span className="truncate">{devItem.label}</span>
                            {devItem.badge && devItem.badge > 0 ? (
                              <span
                                title={`${devItem.badge} user(s) pending approval`}
                                className="bg-amber-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 min-w-[18px] text-center animate-pulse shrink-0"
                              >
                                {devItem.badge}
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

        </div>

        {user && (
          <div className={cn("p-4 border-t border-slate-200 dark:border-slate-800 shrink-0 flex flex-col gap-2 bg-slate-50 dark:bg-slate-900/50", isCollapsed && "md:px-2")}>
            <div
              className={cn(
                "text-xs text-slate-500 dark:text-slate-400 truncate text-center font-medium bg-slate-100 dark:bg-slate-800 py-2 px-3 rounded-lg mx-1 flex items-center justify-center gap-2",
                isCollapsed && "md:px-2 md:mx-0"
              )}
              title={user.email || ''}
            >
               <span className={cn("truncate", isCollapsed && "md:hidden")}>{user.email}</span>
               {isAdmin && (
                 <Shield className="w-3 h-3 text-emerald-500 shrink-0" title="Developer" />
               )}
            </div>
            {isSwitchedClient ? (
              activeMatrixBlueprint && (
                <div
                  title={`Client Matrix Active: ${activeMatrixBlueprint.profileId} — ${activeMatrixBlueprint.profileLabel}. Only modules applicable to this client are shown.`}
                  className={cn(
                    "flex items-center justify-center gap-2 w-full py-2 px-2.5 rounded-xl text-[11px] font-bold border bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800/60",
                    isCollapsed && "md:px-2"
                  )}
                >
                  <Shield className="w-3.5 h-3.5 shrink-0" />
                  <span className={cn("truncate", isCollapsed && "md:hidden")}>
                    Matrix: {activeMatrixBlueprint.profileId}
                  </span>
                </div>
              )
            ) : !isAdmin && !isSubuser && (
              <button
                type="button"
                onClick={toggleShowAllPages}
                title={
                  isPracticeAccount
                    ? (showAllPages
                        ? 'Showing all modules on your own firm workspace (switched clients remain matrix-filtered)'
                        : 'Override your firm taxpayer-profile filter to show all modules on your own workspace')
                    : (showAllPages
                        ? 'Showing all pages (click to return to simplified business view)'
                        : 'Show hidden accountant & taxpayer-specific pages')
                }
                className={cn(
                  "flex items-center justify-center gap-2 w-full py-2 rounded-xl text-xs font-bold transition-all border",
                  showAllPages
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-900/20 dark:text-emerald-300 dark:border-emerald-800/60"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-slate-800/70 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800",
                  isCollapsed && "md:px-2"
                )}
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" />
                <span className={cn(isCollapsed && "md:hidden")}>
                  {isPracticeAccount
                    ? (showAllPages ? 'Full Firm View: ON' : 'Full Firm View: OFF')
                    : (showAllPages ? 'Accountant View: ON' : 'Accountant View: OFF')}
                </span>
              </button>
            )}
            <button
              onClick={() => { window.location.hash = '#/plan-billing'; setIsOpen(false); }}
              title={isCollapsed ? planButtonLabel : undefined}
              className={cn(
                "flex items-center justify-center gap-2 w-full py-2.5 rounded-xl text-sm font-bold transition-all shadow-sm mb-2",
                trialOver
                  ? "bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-900/10 dark:text-amber-400 dark:hover:bg-amber-900/30"
                  : "bg-indigo-50 text-indigo-600 hover:bg-indigo-100 dark:bg-indigo-900/10 dark:text-indigo-400 dark:hover:bg-indigo-900/30",
                isCollapsed && "md:px-2"
              )}
            >
              <CreditCard className="w-4 h-4 shrink-0" />
              <span className={cn(isCollapsed && "md:hidden")}>{planButtonLabel}</span>
            </button>
            <button
              onClick={signOut}
              title={isCollapsed ? "Logout" : undefined}
              className={cn(
                "flex items-center justify-center gap-2 w-full bg-red-50 text-red-600 hover:bg-red-100 dark:bg-red-900/10 dark:text-red-400 dark:hover:bg-red-900/30 py-2.5 rounded-xl text-sm font-bold transition-all shadow-sm",
                isCollapsed && "md:px-2"
              )}
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span className={cn(isCollapsed && "md:hidden")}>Logout</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
