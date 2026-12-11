import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Menu, Moon, Sun, Search, Plus, Bell, ChevronDown, LogOut, UserCircle, RefreshCw, CheckCircle2, FileText, Receipt, ShoppingCart, FileSignature, FolderUp, X, CreditCard } from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { CommandPalette } from './ui/CommandPalette';
import { Badge } from './ui/Badge';
import { ClientSwitcher, clientDisplayName } from './ClientSwitcher';
import { cn, getLocalTodayIso } from '../lib/utils';
import { isAccountantRole } from '../lib/modules';
import { applyActionOverride, useUiVariants } from '../lib/uiVariants';
import {
  isPageApplicableForWorkspace,
  isStrictSwitchedClientMode,
  resolveActiveMatrixClient,
  saveShowAllPages,
  useShowAllPages,
} from '../lib/workspaceVisibility';

interface HeaderProps {
  onMenuClick: () => void;
}

function useClickOutside<T extends HTMLElement>(onOutside: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onOutside]);
  return ref;
}

export function Header({ onMenuClick }: HeaderProps) {
  const { clients, currentClient, currentClientId, setCurrentClientId, activePage, isDarkMode, setDarkMode, isSyncing, navigateToPage, showToast, ownerClientId, businessProfile } = useAccounting();
  const { user, isAdmin, userRole, signOut, isSubuser, hasPermission } = useAuth();
  const [showAllPages] = useShowAllPages();
  const canUse = (permission: string) => !isSubuser || hasPermission(permission);
  const navigate = useNavigate();
  // Managed staff / team members reach only the clients they were granted
  // (AccountingContext filters the list server-side). When more than one is
  // available, the company name becomes a clickable client switcher — the
  // /clients management page itself is locked behind `manage_settings`, which
  // staff never hold, so this header control is their only switch surface.
  const clientCount = Object.keys(clients).length;
  const isSwitchedClient = isStrictSwitchedClientMode(currentClientId, ownerClientId);
  const activeEntity = resolveActiveMatrixClient(currentClient, businessProfile, currentClientId, ownerClientId);
  const visibilityCtx = {
    userRole,
    isSubuser,
    client: activeEntity,
    isAdmin,
    showAllOverride: showAllPages,
    clientCount,
    isSwitchedClient,
  };
  const canOpenComplianceTracker = isPageApplicableForWorkspace('compliance-tracker', visibilityCtx).visible;
  const canSwitchClient = clientCount > 1 || (isAccountantRole(userRole) && clientCount > 0);
  const todayIso = getLocalTodayIso();
  const todayMidnightMs = new Date(`${todayIso}T00:00:00`).getTime();
  const deadlineAlerts = (currentClient?.taxDeadlines || [])
    .filter(d => d.status !== 'Filed' && d.status !== 'Paid' && d.dueDate)
    .map(d => {
      const dueKey = String(d.dueDate).slice(0, 10);
      const days = Math.round((new Date(`${dueKey}T00:00:00`).getTime() - todayMidnightMs) / 86400000);
      return { d, days };
    })
    .filter(x => Number.isFinite(x.days) && x.days <= 14)
    .sort((a, b) => a.days - b.days)
    .slice(0, 8);
  const handleSwitchClient = (id: string) => {
    const target = clients[id];
    const targetIsSwitched = isStrictSwitchedClientMode(id, ownerClientId);
    // Clear any prior Accountant View override so the newly selected client's
    // 4-axis compliance matrix strictly governs visible modules & buttons.
    if (targetIsSwitched) saveShowAllPages(false);
    setCurrentClientId(id);
    const targetEntity = resolveActiveMatrixClient(target, businessProfile, id, ownerClientId);
    const currentPageAllowed = isPageApplicableForWorkspace(activePage, {
      userRole,
      isSubuser,
      client: targetEntity,
      isAdmin,
      showAllOverride: targetIsSwitched ? false : showAllPages,
      clientCount,
      isSwitchedClient: targetIsSwitched,
    }).visible;
    // Land on Dashboard if subuser or if the current page is hidden for the switched client's matrix.
    if (isSubuser || !currentPageAllowed) navigate('/');
    if (target) showToast(`Switched to ${clientDisplayName(target)}`);
  };
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const quickAddRef = useClickOutside<HTMLDivElement>(() => setQuickAddOpen(false));
  const notifRef = useClickOutside<HTMLDivElement>(() => setNotifOpen(false));
  const userMenuRef = useClickOutside<HTMLDivElement>(() => setUserMenuOpen(false));

  // Publish the live height of this sticky bar as --app-header-h so page title
  // bars and table headers can freeze directly beneath it (see index.css).
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const publish = () => document.documentElement.style.setProperty('--app-header-h', `${el.offsetHeight}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Global Cmd/Ctrl+K opens the command palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(o => !o);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Universal quick-add buttons. A developer-assigned UI variant (src/custom/registry.ts)
  // may relabel, re-icon, retarget, replace the action of, or hide any of them.
  useUiVariants();
  const quickAddItems = [
    { label: 'New Invoice', icon: FileText, page: 'billing' },
    { label: 'New Bill / Expense', icon: ShoppingCart, page: 'purchases' },
    { label: 'New Income / Sale', icon: Receipt, page: 'sales' },
    { label: 'Journal Voucher', icon: FileSignature, page: 'journal-voucher' },
    { label: 'Upload Receipt / File', icon: FolderUp, page: 'files' },
  ].flatMap(base => {
    if (!isPageApplicableForWorkspace(base.page, visibilityCtx).visible) return [];
    const item = applyActionOverride(`action.header.quick-add.${base.page}`, base);
    return item ? [{ ...item, slotKey: base.page }] : [];
  });

  const initial = (user?.email || 'U').charAt(0).toUpperCase();

  return (
    <div ref={headerRef} className="sticky top-0 z-30 w-full bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-700">
      <div className="max-w-[1400px] mx-auto flex items-center justify-between gap-3 px-4 md:px-8 py-2.5">
        {/* Left: menu + company name + sync status */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            className="md:hidden p-2 bg-slate-200/60 dark:bg-white/10 hover:bg-slate-300/60 dark:hover:bg-white/20 rounded-xl transition-colors"
            onClick={onMenuClick}
            aria-label="Toggle menu"
          >
            <Menu className="w-5 h-5 text-slate-700 dark:text-white" />
          </button>
          <div className="flex flex-col min-w-0">
            {canSwitchClient ? (
              <ClientSwitcher
                clients={clients}
                currentClientId={currentClientId}
                onSwitch={handleSwitchClient}
                ownerClientId={ownerClientId}
                buttonClassName="text-lg md:text-xl font-bold text-slate-800 dark:text-white"
              />
            ) : (
              <h1 className="text-lg md:text-xl font-bold flex flex-wrap items-center gap-2 text-slate-800 dark:text-white truncate">
                {currentClient ? clientDisplayName(currentClient) : 'CAPO Accounting Setup'}
              </h1>
            )}
            <span className={cn(
              "text-[10px] flex items-center gap-1 font-semibold uppercase tracking-widest",
              isSyncing ? "text-blue-500 dark:text-blue-300 animate-pulse" : "text-emerald-600 dark:text-emerald-400",
            )}>
              {isSyncing ? (
                <>
                  <RefreshCw className="w-3 h-3 animate-spin" /> Syncing with Cloud…
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3 h-3" />
                  All changes saved
                </>
              )}
            </span>
          </div>
        </div>

        {/* Right: search + quick-add + notifications + dark toggle + user menu */}
        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          {/* Search / command palette trigger */}
          <button
            onClick={() => setPaletteOpen(true)}
            className="hidden sm:flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-400 dark:text-slate-500 hover:border-blue-400 dark:hover:border-blue-500 transition-colors text-sm w-44 lg:w-56"
            aria-label="Search (Ctrl+K)"
          >
            <Search className="w-4 h-4 shrink-0" />
            <span className="flex-1 text-left truncate">Search…</span>
            <kbd className="text-[10px] font-semibold px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-700">⌘K</kbd>
          </button>
          <button
            onClick={() => setPaletteOpen(true)}
            className="sm:hidden p-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400"
            aria-label="Search"
          >
            <Search className="w-4 h-4" />
          </button>

          {/* Quick-add (+) menu — hidden entirely for team members without edit_transactions */}
          <div className="relative" ref={quickAddRef} style={canUse('edit_transactions') && quickAddItems.length > 0 ? undefined : { display: 'none' }}>
            <button
              onClick={() => { setQuickAddOpen(o => !o); setNotifOpen(false); setUserMenuOpen(false); }}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-sm shadow-blue-600/30 transition-colors"
              aria-label="Quick add"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden md:inline">New</span>
            </button>
            {quickAddOpen && (
              <div className="absolute right-0 mt-2 w-60 card-surface shadow-pop py-1.5 animate-scale-in z-40">
                <p className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">Create new</p>
                {quickAddItems.map(item => (
                  <button
                    key={item.slotKey}
                    onClick={() => { if (item.onSelect) item.onSelect({ navigateToPage }); else navigateToPage(item.page); setQuickAddOpen(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-text-primary hover:bg-surface-subtle transition-colors text-left"
                  >
                    <item.icon className="w-4 h-4 text-text-muted" />
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Notifications bell */}
          <div className="relative" ref={notifRef}>
            <button
              onClick={() => { setNotifOpen(o => !o); setQuickAddOpen(false); setUserMenuOpen(false); }}
              className="relative p-2 rounded-lg hover:bg-slate-200/60 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-5 h-5" />
              {deadlineAlerts.length > 0 && <span className={cn("absolute top-1.5 right-1.5 w-2 h-2 rounded-full ring-2 ring-slate-50 dark:ring-slate-900", deadlineAlerts.some(x => x.days < 0) ? "bg-red-500" : "bg-amber-500")} />}
            </button>
            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 card-surface shadow-pop animate-scale-in z-40 overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2.5 border-b border-border">
                  <span className="text-sm font-bold text-text-primary">Notifications</span>
                  <button onClick={() => setNotifOpen(false)} className="text-text-muted hover:text-text-primary"><X className="w-4 h-4" /></button>
                </div>
                <div className="max-h-72 overflow-y-auto py-2">
                  {deadlineAlerts.map(({ d, days }) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        if (canOpenComplianceTracker) navigateToPage('compliance-tracker');
                        setNotifOpen(false);
                      }}
                      className={cn("w-full text-left px-4 py-3 flex gap-3", canOpenComplianceTracker ? "hover:bg-surface-subtle cursor-pointer" : "cursor-default")}
                    >
                      <div className={cn("w-8 h-8 rounded-full flex items-center justify-center shrink-0", days < 0 ? "bg-red-100 dark:bg-red-900/40" : "bg-amber-100 dark:bg-amber-900/40")}>
                        <Bell className={cn("w-4 h-4", days < 0 ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400")} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-text-primary truncate">{d.title || d.formType} · {d.period}</p>
                        <p className="text-xs text-text-muted">{days < 0 ? `Overdue by ${-days} day${days === -1 ? '' : 's'}` : days === 0 ? 'Due today' : `Due in ${days} day${days === 1 ? '' : 's'}`} ({d.dueDate})</p>
                      </div>
                    </button>
                  ))}
                  <div className="px-4 py-3 text-center space-y-2">
                    {deadlineAlerts.length === 0 && <Badge variant="success" dot>You're all caught up</Badge>}
                    {canOpenComplianceTracker && (
                      <button onClick={() => { navigateToPage('compliance-tracker'); setNotifOpen(false); }} className="block w-full text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline">Open Compliance Tracker</button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Dark/Light toggle */}
          <button
            onClick={() => setDarkMode(!isDarkMode)}
            className="flex items-center gap-2 bg-slate-200/60 dark:bg-white/10 hover:bg-slate-300/60 dark:hover:bg-white/20 px-3 py-2 rounded-lg text-sm font-medium transition-colors border border-slate-300 dark:border-white/10 text-slate-700 dark:text-white"
            aria-label="Toggle theme"
          >
            {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* User menu */}
          <div className="relative" ref={userMenuRef}>
            <button
              onClick={() => { setUserMenuOpen(o => !o); setQuickAddOpen(false); setNotifOpen(false); }}
              className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg hover:bg-slate-200/60 dark:hover:bg-white/10 transition-colors"
              aria-label="Account menu"
            >
              <span className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 text-white flex items-center justify-center text-sm font-bold">
                {initial}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 hidden sm:block" />
            </button>
            {userMenuOpen && (
              <div className="absolute right-0 mt-2 w-64 card-surface shadow-pop animate-scale-in z-40 overflow-hidden">
                <div className="px-4 py-3 border-b border-border bg-surface-muted">
                  <p className="text-sm font-bold text-text-primary truncate">{user?.email || 'User'}</p>
                  <div className="flex items-center gap-2 mt-1">
                    <Badge variant="brand" size="sm">{userRole || 'User'}</Badge>
                    {isAdmin && <Badge variant="warning" size="sm">Admin</Badge>}
                  </div>
                </div>
                <div className="py-1.5">
                  <button
                    onClick={() => { navigateToPage('account-settings'); setUserMenuOpen(false); }}
                    className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-text-primary hover:bg-surface-subtle transition-colors text-left"
                  >
                    <UserCircle className="w-4 h-4 text-text-muted" /> Account Settings
                  </button>
                  {!isAdmin && (
                    <button
                      onClick={() => { navigate('/plan-billing'); setUserMenuOpen(false); }}
                      className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-text-primary hover:bg-surface-subtle transition-colors text-left"
                    >
                      <CreditCard className="w-4 h-4 text-text-muted" /> Upgrade / Plan &amp; Billing
                    </button>
                  )}
                  <button
                    onClick={() => { signOut(); setUserMenuOpen(false); }}
                    className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-danger-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors text-left"
                  >
                    <LogOut className="w-4 h-4" /> Sign out
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
