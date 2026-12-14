/**
 * AccountingFirmDashboard.tsx — Custom UI Variant for Accounting Firms &
 * Bookkeeping Practices (slot `page.dashboard`).
 *
 * True Cross-Client & Firm-Books Practice Hub:
 *   - Safely separates Firm Practice Books (`ownerClientId`) from external
 *     Client Workspaces (`Record<string, Client>` -> `Object.values(clients)`).
 *   - Hydrates cross-client portfolio metrics (`loadCrossClientPortfolioMetrics`)
 *     and engagement/retainer contracts (`loadFirmEngagements`).
 *   - Computes Firm Practice Billing KPIs (`Open Receivables`, `Retainers Due`,
 *     `Unbilled Client Advances`) + Cross-Client BIR Filing & Missing TIN alerts.
 *   - Provides a searchable Client Roster Quick-Switch Table with 1-click jumps
 *     to Compliance, Close / Books, Trial Balance, Bill Client, and Workspace Switch.
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.dashboard`.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Users,
  Receipt,
  CreditCard,
  RefreshCw,
  CalendarClock,
  Search,
  ArrowRight,
  Building2,
  Scale,
  CheckCircle2,
  ShieldAlert,
  Lock,
  Unlock,
  ClipboardCheck,
  FolderOpen,
  Briefcase,
  AlertTriangle,
  BookOpenCheck,
  UserCheck,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { cn } from '../../lib/utils';
import {
  loadCrossClientPortfolioMetrics,
  loadFirmEngagements,
  type ClientPortfolioSummary,
  type FirmClientEngagement,
} from '../../lib/firmPracticeStore';
import type { Client } from '../../types';

interface AccountingFirmDashboardProps {
  Universal?: React.ComponentType<any>;
}

const fmtPeso = (n: number) => {
  const abs = Math.abs(Number(n) || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

interface DeadlineItem {
  id: string;
  title: string;
  agency: 'BIR' | 'SSS / HDMF / PHIC';
  dueDate: string;
  daysLeft: number;
  note: string;
}

function buildMonthlyPhDeadlines(now = new Date()): DeadlineItem[] {
  const y = now.getFullYear();
  const m = now.getMonth(); // 0-indexed
  const pad = (n: number) => String(n).padStart(2, '0');
  const todayMid = new Date(y, m, now.getDate()).getTime();
  const makeDate = (day: number) => {
    const maxDay = new Date(y, m + 1, 0).getDate();
    const clampedDay = Math.min(day, maxDay);
    const d = new Date(y, m, clampedDay);
    // Weekend roll-forward per BIR rule
    if (d.getDay() === 6) d.setDate(d.getDate() + 2);
    else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const daysLeft = Math.round((d.getTime() - todayMid) / 86400000);
    return { iso, daysLeft };
  };

  const items: DeadlineItem[] = [];
  const d10 = makeDate(10);
  items.push({
    id: 'bir-0619e',
    title: 'BIR 0619-E & 1601-C (eBIRForms / eFPS)',
    agency: 'BIR',
    dueDate: d10.iso,
    daysLeft: d10.daysLeft,
    note: 'Monthly Expanded & Compensation Withholding Tax remittance',
  });

  const d15 = makeDate(15);
  items.push({
    id: 'stat-phic-hdmf',
    title: 'Pag-IBIG (HDMF) & PhilHealth Monthly Remittance',
    agency: 'SSS / HDMF / PHIC',
    dueDate: d15.iso,
    daysLeft: d15.daysLeft,
    note: 'Monthly employer & employee statutory remittances',
  });

  const isQuarterFilingMonth = [0, 3, 6, 9].includes(m); // Jan, Apr, Jul, Oct
  if (isQuarterFilingMonth) {
    const d25 = makeDate(25);
    items.push({
      id: 'bir-2550q',
      title: 'BIR 2550Q (VAT) & 2551Q (Percentage Tax)',
      agency: 'BIR',
      dueDate: d25.iso,
      daysLeft: d25.daysLeft,
      note: 'Quarterly VAT / Percentage Tax filing + RELIEF SLSP DAT',
    });
    const d30 = makeDate(30);
    items.push({
      id: 'bir-1601eq',
      title: 'BIR 1601-EQ & Quarterly Alphalist (QAP)',
      agency: 'BIR',
      dueDate: d30.iso,
      daysLeft: d30.daysLeft,
      note: 'Quarterly Expanded Withholding Tax & Form 2307 tie-out',
    });
  } else {
    const lastDay = new Date(y, m + 1, 0).getDate();
    const dEnd = makeDate(lastDay);
    items.push({
      id: 'sss-month-end',
      title: 'SSS Monthly Contribution Remittance (PRN)',
      agency: 'SSS / HDMF / PHIC',
      dueDate: dEnd.iso,
      daysLeft: dEnd.daysLeft,
      note: 'End-of-month SSS PRN payment deadline',
    });
  }

  return items.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

const STATUTORY_ADVANCE_REGEX =
  /\b(sss|hdmf|pag-?ibig|philhealth|phic|bir|efps|2550|1601|1701|1702|0619|sec|dti|lgu)\b/i;

export default function AccountingFirmDashboard({ Universal, ...rest }: AccountingFirmDashboardProps & Record<string, any>) {
  const {
    clients,
    currentClient,
    currentClientId,
    ownerClientId,
    setCurrentClientId,
    navigateToPage,
  } = useAccounting();
  const navigate = useNavigate();

  const [sectionView, setSectionView] = useState<'both' | 'practice' | 'entity'>('both');
  const [clientQuery, setClientQuery] = useState('');
  const [rosterFilter, setRosterFilter] = useState<'all' | 'vat' | 'non-vat' | 'alerts'>('all');
  const [portfolioMetrics, setPortfolioMetrics] = useState<Record<string, ClientPortfolioSummary>>({});
  const [engagements, setEngagements] = useState<Record<string, FirmClientEngagement>>({});
  const [isLoadingPortfolio, setIsLoadingPortfolio] = useState(false);

  const nowLocal = new Date();
  const todayIso = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
  const currentYm = todayIso.slice(0, 7);

  // Safely convert clients dictionary (`Record<string, Client>`) into Firm Books + External Portfolio
  const allClientsList = useMemo<Client[]>(() => Object.values(clients || {}), [clients]);

  const firmClient = useMemo<Client | undefined>(
    () => (ownerClientId && clients ? clients[ownerClientId] : undefined),
    [clients, ownerClientId]
  );

  const externalClients = useMemo<Client[]>(
    () => allClientsList.filter((c) => c.id !== ownerClientId),
    [allClientsList, ownerClientId]
  );

  const externalClientIdsKey = useMemo(
    () => externalClients.map((c) => c.id).sort().join(','),
    [externalClients]
  );

  // Load cross-client metrics & retainer engagements asynchronously for all external client IDs
  useEffect(() => {
    let cancelled = false;
    const ids = externalClients.map((c) => c.id);
    if (ids.length === 0) {
      setPortfolioMetrics({});
      setEngagements({});
      setIsLoadingPortfolio(false);
      return;
    }

    setIsLoadingPortfolio(true);
    Promise.all([
      loadCrossClientPortfolioMetrics(ids, clients || {}),
      loadFirmEngagements(ids),
    ])
      .then(([metricsMap, engMap]) => {
        if (cancelled) return;
        setPortfolioMetrics(metricsMap);
        setEngagements(engMap);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPortfolio(false);
      });

    return () => {
      cancelled = true;
    };
  }, [externalClientIdsKey, clients]);

  const isFirmBooksActive = Boolean(ownerClientId && currentClientId === ownerClientId);

  // Practice-level KPIs sourced from Firm Books + Cross-Client Portfolio + Engagements
  const practiceMetrics = useMemo(() => {
    const vatCount = externalClients.filter((c) => {
      const reg = String(c.vatRegistrationType || '').toLowerCase();
      return reg === 'vat' || reg === 'zero-rated';
    }).length;

    // Source Open Receivables & Retainers primarily from Firm Books (`firmClient.billingInvoices`),
    // falling back to `currentClient.billingInvoices` if `firmClient` has none.
    const firmHasInvoices = Boolean(firmClient?.billingInvoices && firmClient.billingInvoices.length > 0);
    const billingClientSource = firmHasInvoices ? firmClient : currentClient;
    const invoices = billingClientSource?.billingInvoices || [];
    const paidCrjIds = new Set(
      (billingClientSource?.crjEntries || []).map((e: any) => String(e.id || ''))
    );

    const billedPurchaseIds = new Set<string>();
    for (const inv of firmClient?.billingInvoices || []) {
      for (const li of inv.lineItems || []) {
        if (li.sourcePurchaseId) billedPurchaseIds.add(String(li.sourcePurchaseId));
      }
    }
    for (const inv of currentClient?.billingInvoices || []) {
      for (const li of inv.lineItems || []) {
        if (li.sourcePurchaseId) billedPurchaseIds.add(String(li.sourcePurchaseId));
      }
    }

    let openBalance = 0;
    let overdueInvoicesCount = 0;
    let partialCount = 0;
    let recurringInvoicesDue = 0;

    for (const inv of invoices) {
      const paidAmt = Number(inv.amountPaid || 0);
      const isPaid =
        inv.status === 'Paid' ||
        paidAmt >= Number(inv.amount || 0) - 0.01 ||
        paidCrjIds.has(`billing-payment-${inv.id}`);
      if (!isPaid) {
        const bal = Math.max(0, Number(inv.amount || 0) - paidAmt);
        openBalance += bal;
        if (paidAmt > 0.004 || inv.status === 'Partial') partialCount += 1;
        if (inv.dueDate && inv.dueDate < todayIso) overdueInvoicesCount += 1;
      }
      if (inv.isRecurring && inv.nextBillingDate && inv.nextBillingDate <= todayIso) {
        recurringInvoicesDue += 1;
      }
    }

    // Active monthly retainer contracts from engagements
    let activeRetainerContracts = 0;
    let monthlyRetainerMrr = 0;
    let unbilledMonthlyRetainers = 0;

    for (const c of externalClients) {
      const eng = engagements[c.id];
      if (!eng || eng.engagementStatus !== 'active' || Number(eng.retainerFee || 0) <= 0) continue;
      activeRetainerContracts += 1;
      monthlyRetainerMrr += Number(eng.retainerFee || 0);

      const cTinDigits = String(c.tin || '').replace(/\D/g, '');
      const cNameLower = getClientLegalDisplayName(c).trim().toLowerCase();
      const billedThisMonth = invoices.some((inv) => {
        if (!String(inv.date || '').startsWith(currentYm)) return false;
        const invTinDigits = String(inv.customerTin || '').replace(/\D/g, '');
        if (cTinDigits && invTinDigits && cTinDigits === invTinDigits) return true;
        return Boolean(cNameLower && String(inv.customerName || '').trim().toLowerCase() === cNameLower);
      });
      if (!billedThisMonth) {
        unbilledMonthlyRetainers += 1;
      }
    }

    const retainersDue = recurringInvoicesDue + unbilledMonthlyRetainers;

    // Aggregate Unbilled Client Advances across BOTH `firmClient` AND external clients (`portfolioMetrics[cid]`)
    const firmPurchasesSource = firmClient?.purchases || (!ownerClientId ? currentClient?.purchases || [] : []);
    const firmUnbilledAdvances = firmPurchasesSource.filter((p: any) => {
      if (billedPurchaseIds.has(String(p.id))) return false;
      const acctLower = String(p.accountTitle || '').toLowerCase();
      const detailsLower = `${p.supplierName || ''} ${p.transactionDetails || ''} ${p.invoiceNo || ''}`.toLowerCase();
      const isAdvAcct = /advance|reimburs|receivable|due from client/i.test(acctLower);
      const isStatutory = STATUTORY_ADVANCE_REGEX.test(detailsLower);
      return isAdvAcct || (isStatutory && /advance|receivable|payable|tax|statutory/i.test(acctLower));
    });

    let unbilledAdvancesCount = firmUnbilledAdvances.length;
    let unbilledAdvancesTotal = firmUnbilledAdvances.reduce(
      (sum: number, p: any) => sum + Number(p.amount || 0),
      0
    );

    // Cross-client compliance & unbilled advances aggregation
    let overdueFilingsCount = 0;
    let dueSoonFilingsCount = 0;
    let missingClientProfileTins = 0;
    let missingSupplierTins = 0;

    const soonDate = new Date(Date.now() + 7 * 86400000); const soonIso = `${soonDate.getFullYear()}-${String(soonDate.getMonth() + 1).padStart(2, '0')}-${String(soonDate.getDate()).padStart(2, '0')}`;

    for (const c of externalClients) {
      if (!String(c.tin || '').replace(/\D/g, '')) {
        missingClientProfileTins += 1;
      }
      const m = portfolioMetrics[c.id];
      if (m) {
        unbilledAdvancesCount += Number(m.unbilledAdvancesCount || 0);
        unbilledAdvancesTotal += Number(m.unbilledAdvancesTotal || 0);
        overdueFilingsCount += Number(m.overdueFilingsCount || 0);
        dueSoonFilingsCount += Number(m.upcomingFilingsCount || 0);
        missingSupplierTins += Number(m.missingTinCount || 0);
      } else if (Array.isArray(c.taxDeadlines)) {
        for (const dl of c.taxDeadlines) {
          if (dl.status === 'Filed' || dl.status === 'Paid') continue;
          if (dl.dueDate && dl.dueDate < todayIso) overdueFilingsCount += 1;
          else if (dl.dueDate && dl.dueDate <= soonIso) dueSoonFilingsCount += 1;
        }
      }
    }

    return {
      totalClients: externalClients.length,
      vatCount,
      nonVatCount: Math.max(0, externalClients.length - vatCount),
      unbilledAdvancesCount,
      unbilledAdvancesTotal,
      openBalance,
      overdueInvoicesCount,
      partialCount,
      retainersDue,
      recurringInvoicesDue,
      activeRetainerContracts,
      monthlyRetainerMrr,
      overdueFilingsCount,
      dueSoonFilingsCount,
      missingClientProfileTins,
      missingSupplierTins,
      totalMissingTins: missingClientProfileTins + missingSupplierTins,
    };
  }, [
    externalClients,
    firmClient,
    currentClient,
    ownerClientId,
    engagements,
    portfolioMetrics,
    todayIso,
    currentYm,
  ]);

  const filteredClients = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    return externalClients.filter((c) => {
      const reg = String(c.vatRegistrationType || 'non-vat').toLowerCase();
      const isVat = reg === 'vat' || reg === 'zero-rated';
      const m = portfolioMetrics[c.id];
      const eng = engagements[c.id];
      const hasMissingTin = !String(c.tin || '').replace(/\D/g, '') || Number(m?.missingTinCount || 0) > 0;
      const hasOverdue = Number(m?.overdueFilingsCount || 0) > 0;

      if (rosterFilter === 'vat' && !isVat) return false;
      if (rosterFilter === 'non-vat' && isVat) return false;
      if (rosterFilter === 'alerts' && !hasMissingTin && !hasOverdue) return false;

      if (!q) return true;
      const hay = `${getClientLegalDisplayName(c)} ${c.tin || ''} ${c.industry || ''} ${c.vatRegistrationType || ''} ${eng?.preparerName || ''} ${eng?.reviewerName || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [externalClients, clientQuery, rosterFilter, portfolioMetrics, engagements]);

  const deadlines = useMemo(() => buildMonthlyPhDeadlines(), []);

  const handleBillClient = (targetClientId: string) => {
    if (ownerClientId) {
      setCurrentClientId(ownerClientId);
    }
    navigate(`/billing?billClient=${encodeURIComponent(targetClientId)}`);
  };

  const handleOpenFirmBilling = () => {
    if (ownerClientId && firmClient) {
      setCurrentClientId(ownerClientId);
    }
    navigate('/billing');
  };

  const totalComplianceAlerts =
    practiceMetrics.overdueFilingsCount +
    practiceMetrics.dueSoonFilingsCount +
    practiceMetrics.totalMissingTins;

  return (
    <div className="space-y-5">
      {/* Practice Hub Top Header & Workspace Context */}
      <div className="px-4 md:px-6 pt-5 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200/80 dark:border-blue-800/70 text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-black text-slate-900 dark:text-white tracking-tight">
                  Accounting Practice Hub
                </h1>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border',
                    isFirmBooksActive
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70'
                      : 'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-800/70'
                  )}
                >
                  <Briefcase className="w-3 h-3" />
                  {isFirmBooksActive ? 'Firm Practice Books' : 'Client Workspace'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                <span>
                  Active books:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {getClientLegalDisplayName(currentClient) || 'None selected'}
                  </strong>
                </span>
                {!isFirmBooksActive && ownerClientId && firmClient && (
                  <button
                    type="button"
                    onClick={() => setCurrentClientId(ownerClientId)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Switch to Firm Books ({getClientLegalDisplayName(firmClient)})
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 p-0.5 bg-white dark:bg-slate-900 self-start lg:self-auto">
            {(
              [
                { id: 'both', label: 'Practice + Entity' },
                { id: 'practice', label: 'Practice Hub' },
                { id: 'entity', label: 'Entity Financials' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSectionView(opt.id)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs font-bold transition-all',
                  sectionView === opt.id
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Quick Practice Hub Navigation Pills */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 mr-1">
            Practice Shortcuts:
          </span>
          <button
            type="button"
            onClick={() => navigate('/compliance-tracker')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:text-blue-600 dark:hover:border-blue-500 dark:hover:text-blue-300 transition-colors shadow-2xs"
          >
            <ClipboardCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            Tax Filing Matrix
          </button>
          <button
            type="button"
            onClick={() => navigate('/clients')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 hover:border-cyan-400 hover:text-cyan-700 dark:hover:border-cyan-500 dark:hover:text-cyan-300 transition-colors shadow-2xs"
          >
            <Users className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
            Client Portfolio ({practiceMetrics.totalClients})
          </button>
          <button
            type="button"
            onClick={() => navigate('/books')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 hover:border-emerald-400 hover:text-emerald-700 dark:hover:border-emerald-500 dark:hover:text-emerald-300 transition-colors shadow-2xs"
          >
            <BookOpenCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            Month-End Close
          </button>
          <button
            type="button"
            onClick={() => navigate('/files')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 hover:border-amber-400 hover:text-amber-700 dark:hover:border-amber-500 dark:hover:text-amber-300 transition-colors shadow-2xs"
          >
            <FolderOpen className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            PBC Requests
          </button>
          <button
            type="button"
            onClick={handleOpenFirmBilling}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors shadow-2xs"
          >
            <CreditCard className="w-3.5 h-3.5" />
            Firm Billing
          </button>
        </div>
      </div>

      {/* Practice Hub Content */}
      {sectionView !== 'entity' && (
        <div className="px-4 md:px-6 space-y-4">
          {/* 5 Practice KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
            {/* 1. Client Portfolio */}
            <button
              type="button"
              onClick={() => navigateToPage('clients')}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-cyan-400 dark:hover:border-cyan-600 transition-all shadow-xs"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                <span>Client Portfolio</span>
                <Users className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
              </div>
              <div className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                {practiceMetrics.totalClients}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {practiceMetrics.vatCount} VAT · {practiceMetrics.nonVatCount} Non-VAT / Exempt
              </div>
            </button>

            {/* 2. Open Receivables */}
            <button
              type="button"
              onClick={handleOpenFirmBilling}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-blue-400 dark:hover:border-blue-600 transition-all shadow-xs"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                <span>Open Receivables</span>
                <CreditCard className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                {fmtPeso(practiceMetrics.openBalance)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                {practiceMetrics.overdueInvoicesCount} overdue · {practiceMetrics.partialCount} partial
              </div>
            </button>

            {/* 3. Retainers Due */}
            <button
              type="button"
              onClick={handleOpenFirmBilling}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-emerald-400 dark:hover:border-emerald-600 transition-all shadow-xs"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                <span>Retainers Due</span>
                <RefreshCw className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="text-2xl font-black font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
                {practiceMetrics.retainersDue}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {practiceMetrics.activeRetainerContracts > 0
                  ? `${practiceMetrics.activeRetainerContracts} active (${fmtPeso(practiceMetrics.monthlyRetainerMrr)}/mo)`
                  : 'Recurring client retainers ready'}
              </div>
            </button>

            {/* 4. Unbilled Client Advances */}
            <button
              type="button"
              onClick={handleOpenFirmBilling}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-amber-400 dark:hover:border-amber-600 transition-all shadow-xs"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                <span>Unbilled Advances</span>
                <Receipt className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              </div>
              <div className="text-2xl font-black font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-1">
                {fmtPeso(practiceMetrics.unbilledAdvancesTotal)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                <span className="font-mono tabular-nums">{practiceMetrics.unbilledAdvancesCount}</span>{' '}
                SSS/HDMF/PHIC/BIR items
              </div>
            </button>

            {/* 5. BIR Filings & Missing TINs */}
            <button
              type="button"
              onClick={() => navigateToPage('compliance-tracker')}
              className={cn(
                'text-left bg-white dark:bg-slate-900 rounded-2xl border p-4 transition-all shadow-xs',
                practiceMetrics.overdueFilingsCount > 0
                  ? 'border-rose-300 dark:border-rose-800/80 hover:border-rose-400'
                  : 'border-slate-200 dark:border-slate-800 hover:border-rose-400 dark:hover:border-rose-600'
              )}
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                <span>BIR &amp; TIN Alerts</span>
                <ShieldAlert
                  className={cn(
                    'w-4 h-4',
                    practiceMetrics.overdueFilingsCount > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : totalComplianceAlerts > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  )}
                />
              </div>
              <div
                className={cn(
                  'text-2xl font-black font-mono tabular-nums mt-1',
                  practiceMetrics.overdueFilingsCount > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : totalComplianceAlerts > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                )}
              >
                {totalComplianceAlerts}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                {practiceMetrics.overdueFilingsCount} overdue · {practiceMetrics.dueSoonFilingsCount} due ·{' '}
                {practiceMetrics.totalMissingTins} TIN
              </div>
            </button>
          </div>

          {/* Cross-Client Compliance & Missing TIN Alert Strip */}
          {totalComplianceAlerts > 0 && (
            <div
              className={cn(
                'rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs',
                practiceMetrics.overdueFilingsCount > 0
                  ? 'bg-rose-50/90 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60 text-rose-900 dark:text-rose-200'
                  : 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
              )}
            >
              <div className="flex items-start sm:items-center gap-2.5">
                <AlertTriangle
                  className={cn(
                    'w-4 h-4 shrink-0 mt-0.5 sm:mt-0',
                    practiceMetrics.overdueFilingsCount > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-amber-600 dark:text-amber-400'
                  )}
                />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-black uppercase tracking-wider text-[10px]">
                    Practice Compliance Watch:
                  </span>
                  {practiceMetrics.overdueFilingsCount > 0 && (
                    <span>
                      <strong className="font-mono tabular-nums">{practiceMetrics.overdueFilingsCount}</strong>{' '}
                      overdue BIR filing{practiceMetrics.overdueFilingsCount === 1 ? '' : 's'}
                    </span>
                  )}
                  {practiceMetrics.dueSoonFilingsCount > 0 && (
                    <span>
                      <strong className="font-mono tabular-nums">{practiceMetrics.dueSoonFilingsCount}</strong>{' '}
                      filing{practiceMetrics.dueSoonFilingsCount === 1 ? '' : 's'} due within 7 days
                    </span>
                  )}
                  {practiceMetrics.missingClientProfileTins > 0 && (
                    <span>
                      <strong className="font-mono tabular-nums">
                        {practiceMetrics.missingClientProfileTins}
                      </strong>{' '}
                      client profile{practiceMetrics.missingClientProfileTins === 1 ? '' : 's'} missing TIN
                    </span>
                  )}
                  {practiceMetrics.missingSupplierTins > 0 && (
                    <span>
                      <strong className="font-mono tabular-nums">{practiceMetrics.missingSupplierTins}</strong>{' '}
                      VAT/EWT purchase{practiceMetrics.missingSupplierTins === 1 ? '' : 's'} ≥ ₱1,000 missing supplier TIN
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setRosterFilter((f) => (f === 'alerts' ? 'all' : 'alerts'))}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-current/25 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                >
                  {rosterFilter === 'alerts' ? 'Show All Clients' : 'Filter Roster Alerts'}
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/compliance-tracker')}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg text-[11px] font-bold bg-slate-900 text-white dark:bg-white dark:text-slate-900 hover:opacity-90 transition-opacity"
                >
                  Open Tax Matrix <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}

          {/* Client Roster Quick-Switch Table + Upcoming PH Statutory / BIR Deadlines */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* Client Roster Quick-Switch Table (2 cols) */}
            <div className="xl:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    Client Roster Quick-Switch ({filteredClients.length})
                  </h2>
                  {isLoadingPortfolio && (
                    <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500">
                      Syncing metrics…
                    </span>
                  )}
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'vat', label: 'VAT' },
                        { id: 'non-vat', label: 'Non-VAT' },
                        { id: 'alerts', label: 'Alerts' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setRosterFilter(f.id)}
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors',
                          rosterFilter === f.id
                            ? 'bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                        )}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative w-full sm:w-60">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={clientQuery}
                    onChange={(e) => setClientQuery(e.target.value)}
                    placeholder="Filter client, TIN, or preparer..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                {filteredClients.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {externalClients.length === 0
                        ? 'No external client workspaces added yet.'
                        : 'No clients match your current search or filter.'}
                    </div>
                    {externalClients.length === 0 && (
                      <button
                        type="button"
                        onClick={() => navigate('/clients')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                      >
                        <Users className="w-3.5 h-3.5" /> Add First Client Workspace
                      </button>
                    )}
                  </div>
                ) : (
                  <table className="w-full min-w-[780px] text-xs text-left">
                    <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-950/90 text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3.5">Client &amp; TIN</th>
                        <th className="py-2.5 px-3">Engagement / Preparer</th>
                        <th className="py-2.5 px-3">Lock Date</th>
                        <th className="py-2.5 px-3">Filings</th>
                        <th className="py-2.5 px-3.5 text-right">1-Click Practice Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {filteredClients.map((c) => {
                        const isActive = String(c.id) === String(currentClientId);
                        const rawVat = String(c.vatRegistrationType || 'non-vat').toLowerCase();
                        const isVat = rawVat === 'vat' || rawVat === 'zero-rated';
                        const vatLabel = rawVat.toUpperCase();
                        const eng = engagements[c.id];
                        const metrics = portfolioMetrics[c.id];
                        const lockDate = metrics?.lockDate || null;
                        const overdueCount = Number(metrics?.overdueFilingsCount || 0);
                        const dueSoonCount = Number(metrics?.upcomingFilingsCount || 0);
                        const missingTin = !String(c.tin || '').replace(/\D/g, '');
                        const clientDisplayName = getClientLegalDisplayName(c) || c.name;

                        return (
                          <tr
                            key={c.id}
                            className={cn(
                              'transition-colors',
                              isActive
                                ? 'bg-blue-50/70 dark:bg-blue-950/25'
                                : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                            )}
                          >
                            {/* Client Name, TIN & VAT Badge */}
                            <td className="py-2.5 px-3.5 align-middle">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-slate-900 dark:text-white truncate max-w-[200px]">
                                  {clientDisplayName}
                                </span>
                                {isActive && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-blue-600 text-white">
                                    <CheckCircle2 className="w-2.5 h-2.5" /> Active
                                  </span>
                                )}
                                <span
                                  className={cn(
                                    'px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider border',
                                    isVat
                                      ? 'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-800/60'
                                      : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                                  )}
                                >
                                  {vatLabel}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                {missingTin ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                                    <AlertTriangle className="w-3 h-3" /> Missing TIN
                                  </span>
                                ) : (
                                  <span className="font-mono tabular-nums">TIN {c.tin}</span>
                                )}
                                {c.rdoCode && (
                                  <span className="font-mono tabular-nums text-[10px] text-slate-400">
                                    · RDO {c.rdoCode}
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* Engagement Retainer & Assigned Preparer */}
                            <td className="py-2.5 px-3 align-middle">
                              {eng && Number(eng.retainerFee || 0) > 0 ? (
                                <div className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                                  {fmtPeso(eng.retainerFee)}
                                  <span className="text-[10px] font-sans font-normal text-slate-400">/mo</span>
                                </div>
                              ) : (
                                <span className="text-[11px] text-slate-400 dark:text-slate-500">
                                  {eng?.engagementStatus === 'annual_only' ? 'Annual Engagement' : 'Per-engagement'}
                                </span>
                              )}
                              <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                {eng?.preparerName ? (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold truncate max-w-[140px]">
                                    <UserCheck className="w-2.5 h-2.5 text-blue-500 shrink-0" />
                                    {eng.preparerName}
                                  </span>
                                ) : (
                                  <span className="text-slate-400 dark:text-slate-500">Unassigned</span>
                                )}
                              </div>
                            </td>

                            {/* Books Lock Date */}
                            <td className="py-2.5 px-3 align-middle whitespace-nowrap">
                              {lockDate ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono tabular-nums font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                                  <Lock className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />
                                  {lockDate}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400 dark:text-slate-500">
                                  <Unlock className="w-2.5 h-2.5" /> Open
                                </span>
                              )}
                            </td>

                            {/* Overdue / Upcoming Filings Badge */}
                            <td className="py-2.5 px-3 align-middle whitespace-nowrap">
                              {overdueCount > 0 ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums font-bold bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70">
                                  {overdueCount} Overdue
                                </span>
                              ) : dueSoonCount > 0 ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70">
                                  {dueSoonCount} Due Soon
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60">
                                  Clear
                                </span>
                              )}
                            </td>

                            {/* 1-Click Action Buttons */}
                            <td className="py-2.5 px-3.5 align-middle text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCurrentClientId(c.id);
                                    navigateToPage('compliance-tracker');
                                  }}
                                  title="Open Client Tax Compliance"
                                  className="px-2 py-1 rounded-lg text-[10px] font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-300 transition-colors"
                                >
                                  Compliance
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCurrentClientId(c.id);
                                    navigateToPage('books');
                                  }}
                                  title="Open Month-End Close / Books"
                                  className="px-2 py-1 rounded-lg text-[10px] font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
                                >
                                  Close / Books
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCurrentClientId(c.id);
                                    navigateToPage('trialbalance');
                                  }}
                                  title="Open Trial Balance"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-cyan-400 hover:text-cyan-700 dark:hover:text-cyan-300 transition-colors"
                                >
                                  <Scale className="w-3 h-3" /> TB
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleBillClient(c.id)}
                                  title="Switch to Firm Practice Books & Bill this Client"
                                  className="px-2 py-1 rounded-lg text-[10px] font-bold border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors"
                                >
                                  Bill Client
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCurrentClientId(c.id)}
                                  className={cn(
                                    'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors',
                                    isActive
                                      ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300'
                                      : 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:bg-blue-600 dark:hover:bg-blue-400 dark:hover:text-slate-950'
                                  )}
                                >
                                  {isActive ? 'Selected' : 'Switch'}
                                  {!isActive && <ArrowRight className="w-3 h-3" />}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* Upcoming PH Deadlines (1 col) */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-rose-500" />
                  <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    PH Filing &amp; Remittance Dates
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/compliance-tracker')}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Matrix
                </button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1">
                {deadlines.map((d) => {
                  const badgeCls =
                    d.daysLeft < 0
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500'
                      : d.daysLeft <= 3
                      ? 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/60'
                      : 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60';
                  const badgeText =
                    d.daysLeft < 0
                      ? 'Passed'
                      : d.daysLeft === 0
                      ? 'Due Today'
                      : `In ${d.daysLeft}d`;
                  return (
                    <div key={d.id} className="px-4 py-3 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          {d.title}
                        </div>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums font-bold shrink-0',
                            badgeCls
                          )}
                        >
                          {badgeText}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{d.note}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between pt-0.5">
                        <span className="font-semibold">{d.agency}</span>
                        <span className="font-mono tabular-nums">{d.dueDate}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Existing Universal Entity Financial Dashboard */}
      {sectionView !== 'practice' && Universal && <Universal {...rest} />}
    </div>
  );
}
