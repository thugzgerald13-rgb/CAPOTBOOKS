/**
 * AccountingFirmDashboard.tsx — Custom UI Variant for Accounting Firms &
 * Bookkeeping Practices (slot `page.dashboard`).
 *
 * Adds a multi-client Practice Hub (Active Clients, Unbilled Client Advances
 * for SSS/HDMF/PhilHealth/BIR, Open & Partial Receivables, Recurring Retainers
 * Due, searchable Client Roster with 1-click switching, and PH Statutory/BIR
 * Deadlines) on top of the universal entity financial Dashboard.
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.dashboard`.
 */
import React, { useMemo, useState } from 'react';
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
  LineChart,
  CheckCircle2,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { cn } from '../../lib/utils';
import type { Client } from '../../types';

interface AccountingFirmDashboardProps {
  Universal?: React.ComponentType<any>;
}

const fmtPeso = (n: number) => {
  const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
    const d = new Date(y, m, day);
    const iso = `${y}-${pad(m + 1)}-${pad(day)}`;
    const daysLeft = Math.round((d.getTime() - todayMid) / 86400000);
    return { iso, daysLeft };
  };

  const items: DeadlineItem[] = [];
  const d10 = makeDate(10);
  items.push({
    id: 'bir-0619e',
    title: 'BIR 0619-E & 1601-C (eBIRForms / Manual)',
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
    const d30 = makeDate(Math.min(30, new Date(y, m + 1, 0).getDate()));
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

export default function AccountingFirmDashboard({ Universal }: AccountingFirmDashboardProps) {
  const {
    clients,
    currentClient,
    currentClientId,
    setCurrentClientId,
    navigateToPage,
  } = useAccounting();

  const [sectionView, setSectionView] = useState<'both' | 'practice' | 'entity'>('both');
  const [clientQuery, setClientQuery] = useState('');
  const todayIso = new Date().toISOString().slice(0, 10);

  // Practice-level metrics for active firm entity & client roster
  const practiceMetrics = useMemo(() => {
    const allClients: Client[] = clients || [];
    const vatCount = allClients.filter(
      c => String(c.vatRegistrationType || '').toLowerCase() === 'vat'
    ).length;

    const invoices = currentClient?.billingInvoices || [];
    const billedPurchaseIds = new Set<string>();
    let openBalance = 0;
    let overdueCount = 0;
    let partialCount = 0;
    let retainersDue = 0;

    invoices.forEach(inv => {
      (inv.lineItems || []).forEach(li => {
        if (li.sourcePurchaseId) billedPurchaseIds.add(String(li.sourcePurchaseId));
      });
      const paidAmt = Number(inv.amountPaid || 0);
      const isPaid = inv.status === 'Paid' || paidAmt >= inv.amount - 0.01;
      if (!isPaid) {
        const bal = Math.max(0, Number(inv.amount || 0) - paidAmt);
        openBalance += bal;
        if (paidAmt > 0.004 || inv.status === 'Partial') partialCount += 1;
        if (inv.dueDate && inv.dueDate < todayIso) overdueCount += 1;
      }
      if (inv.isRecurring && inv.nextBillingDate && inv.nextBillingDate <= todayIso) {
        retainersDue += 1;
      }
    });

    // Unbilled Client Advances (SSS, HDMF, PhilHealth, BIR tax disbursements)
    const unbilledAdvances = (currentClient?.purchases || []).filter((p: any) => {
      if (billedPurchaseIds.has(String(p.id))) return false;
      const acctLower = String(p.accountTitle || '').toLowerCase();
      const detailsLower = `${p.supplierName || ''} ${p.transactionDetails || ''} ${p.invoiceNo || ''}`.toLowerCase();
      const isAdvAcct = /advance|reimburs|receivable|due from client/i.test(acctLower);
      const isStatutory = /\b(sss|hdmf|pag-?ibig|philhealth|phic|bir|efps|2550|1601|1701|1702|0619)\b/i.test(detailsLower);
      return isAdvAcct || (isStatutory && /advance|receivable|payable|tax|statutory/i.test(acctLower));
    });
    const unbilledAdvancesTotal = unbilledAdvances.reduce(
      (s: number, p: any) => s + Number(p.amount || 0),
      0
    );

    return {
      totalClients: allClients.length,
      vatCount,
      nonVatCount: Math.max(0, allClients.length - vatCount),
      unbilledAdvancesCount: unbilledAdvances.length,
      unbilledAdvancesTotal,
      openBalance,
      overdueCount,
      partialCount,
      retainersDue,
    };
  }, [clients, currentClient, todayIso]);

  const filteredClients = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    return (clients || []).filter(c => {
      if (!q) return true;
      const hay = `${getClientLegalDisplayName(c)} ${c.tin || ''} ${c.industry || ''} ${c.vatRegistrationType || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [clients, clientQuery]);

  const deadlines = useMemo(() => buildMonthlyPhDeadlines(), []);

  return (
    <div className="space-y-6">
      {/* Practice Hub Header & View Switcher */}
      <div className="px-4 md:px-6 pt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-black text-slate-900 dark:text-white tracking-tight">
              Accounting Practice Hub
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Active entity: <strong className="text-slate-800 dark:text-slate-200">{getClientLegalDisplayName(currentClient) || 'None selected'}</strong>
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 p-0.5 bg-white dark:bg-slate-900 self-start sm:self-auto">
          {(
            [
              { id: 'both', label: 'Practice + Entity' },
              { id: 'practice', label: 'Practice Hub' },
              { id: 'entity', label: 'Entity Financials' },
            ] as const
          ).map(opt => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSectionView(opt.id)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-bold transition-all',
                sectionView === opt.id
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Practice Hub Content */}
      {sectionView !== 'entity' && (
        <div className="px-4 md:px-6 space-y-5">
          {/* 4 Practice KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <button
              type="button"
              onClick={() => navigateToPage('clients')}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-indigo-400 transition-all shadow-sm"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-400">
                <span>Client Roster</span>
                <Users className="w-4 h-4 text-indigo-500" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
                {practiceMetrics.totalClients}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {practiceMetrics.vatCount} VAT · {practiceMetrics.nonVatCount} Non-VAT / Exempt
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigateToPage('billing')}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-amber-400 transition-all shadow-sm"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-400">
                <span>Unbilled Advances</span>
                <Receipt className="w-4 h-4 text-amber-500" />
              </div>
              <div className="text-2xl font-black font-mono text-amber-600 dark:text-amber-400 mt-1">
                {fmtPeso(practiceMetrics.unbilledAdvancesTotal)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {practiceMetrics.unbilledAdvancesCount} SSS/HDMF/PHIC/BIR items ready to bill
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigateToPage('billing')}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-blue-400 transition-all shadow-sm"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-400">
                <span>Open Receivables</span>
                <CreditCard className="w-4 h-4 text-blue-500" />
              </div>
              <div className="text-2xl font-black font-mono text-slate-900 dark:text-white mt-1">
                {fmtPeso(practiceMetrics.openBalance)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {practiceMetrics.overdueCount} overdue · {practiceMetrics.partialCount} partial
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigateToPage('billing')}
              className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 hover:border-emerald-400 transition-all shadow-sm"
            >
              <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-400">
                <span>Retainers Due</span>
                <RefreshCw className="w-4 h-4 text-emerald-500" />
              </div>
              <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1">
                {practiceMetrics.retainersDue}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Recurring client bills ready to generate
              </div>
            </button>
          </div>

          {/* Client Roster + Upcoming PH Statutory / BIR Deadlines */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* Client Roster (2 cols) */}
            <div className="xl:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Client Roster Quick-Switch ({filteredClients.length})
                </h2>
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={clientQuery}
                    onChange={e => setClientQuery(e.target.value)}
                    placeholder="Filter clients or TIN..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {filteredClients.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    No matching clients found.
                  </div>
                ) : (
                  filteredClients.map(c => {
                    const isActive = String(c.id) === String(currentClientId);
                    const vatLabel = String(c.vatRegistrationType || 'non-vat').toUpperCase();
                    return (
                      <div
                        key={c.id}
                        className={cn(
                          'px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition-colors',
                          isActive ? 'bg-indigo-50/60 dark:bg-indigo-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        )}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 dark:text-white truncate">
                              {getClientLegalDisplayName(c)}
                            </span>
                            {isActive && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-indigo-600 text-white">
                                <CheckCircle2 className="w-2.5 h-2.5" /> Active
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {vatLabel}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            TIN {c.tin || '—'} · {c.industry || 'General'}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setCurrentClientId(String(c.id));
                              navigateToPage('trialbalance');
                            }}
                            title="Open Trial Balance"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-indigo-600"
                          >
                            <Scale className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCurrentClientId(String(c.id));
                              navigateToPage('ledger');
                            }}
                            title="Open General Ledger"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-indigo-600"
                          >
                            <LineChart className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setCurrentClientId(String(c.id))}
                            className={cn(
                              'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold',
                              isActive
                                ? 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300'
                                : 'bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-slate-700 dark:text-slate-200'
                            )}
                          >
                            {isActive ? 'Selected' : 'Switch'}
                            {!isActive && <ArrowRight className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Upcoming PH Deadlines (1 col) */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-rose-500" />
                <h2 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  PH Filing &amp; Remittance Dates
                </h2>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {deadlines.map(d => {
                  const badgeCls =
                    d.daysLeft < 0
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                      : d.daysLeft <= 3
                      ? 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300'
                      : 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300';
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
                        <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0', badgeCls)}>
                          {badgeText}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex items-center justify-between">
                        <span>{d.agency}</span>
                        <span className="font-mono">{d.dueDate}</span>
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
      {sectionView !== 'practice' && Universal && <Universal />}
    </div>
  );
}
