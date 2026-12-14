/**
 * AccountingFirmAging.tsx — Custom UI Variant for Accounting Firms &
 * Bookkeeping Practices (slot `page.aging-reports`).
 *
 * Firm Receivables & Advances Aging:
 *   - Splits Professional Fees A/R vs. Client Advances (Unbilled + Billed) per client
 *   - Ages balances into Current, 1-30, 31-60, 61-90, and 90+ Days buckets as of any date
 *   - Expandable per-client drill-down showing open invoices & unbilled advance disbursements
 *   - Direct 1-click jump buttons to "Bill Advances" (pre-loads Pull Unbilled Advances in Billing)
 *     or "Generate SOA" (opens straight to the SOA tab in Billing)
 *   - Toggle to view the standard universal A/R & A/P Aging Reports (`Universal`)
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.aging-reports`.
 */
import React, { useMemo, useState } from 'react';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock3,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  HandCoins,
  Layers,
  Receipt,
  Search,
  Wallet,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { cn, generateCSV } from '../../lib/utils';
import type { BillingInvoice, BillingInvoiceLineItem } from '../../types';

interface AccountingFirmAgingProps {
  Universal?: React.ComponentType<any>;
}

type AgingScope = 'combined' | 'fees' | 'advances';
type RosterFilter = 'all' | 'unbilled' | 'overdue' | 'billed_adv';

interface AgingBuckets {
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90plus: number;
}

interface InvoiceSplitItem {
  invoice: BillingInvoice;
  totalBalance: number;
  feesBalance: number;
  billedAdvancesBalance: number;
  daysPastDue: number;
  bucket: keyof AgingBuckets;
}

interface UnbilledAdvanceItem {
  id: string;
  date: string;
  invoiceNo: string;
  supplierName: string;
  supplierTin: string;
  accountTitle: string;
  transactionDetails: string;
  amount: number;
  daysOld: number;
  bucket: keyof AgingBuckets;
}

interface ClientExposureRow {
  key: string;
  clientName: string;
  clientTin: string;
  clientAddress: string;
  profFeesAr: number;
  billedAdvances: number;
  unbilledAdvances: number;
  totalAdvances: number;
  totalExposure: number;
  overdueAmount: number;
  bucketsCombined: AgingBuckets;
  bucketsFees: AgingBuckets;
  bucketsAdvances: AgingBuckets;
  openInvoices: InvoiceSplitItem[];
  unbilledItems: UnbilledAdvanceItem[];
}

const BILLING_HANDOFF_KEY = 'capot_billing_handoff';

const todayLocal = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const fmtPeso = (n: number): string => {
  const val = Number(n) || 0;
  const abs = Math.abs(val).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return val < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

const emptyBuckets = (): AgingBuckets => ({
  current: 0,
  d1_30: 0,
  d31_60: 0,
  d61_90: 0,
  d90plus: 0,
});

function diffDaysISO(fromISO: string, toISO: string): number {
  if (!fromISO || !toISO) return 0;
  const f = new Date(fromISO.slice(0, 10) + 'T00:00:00Z').getTime();
  const t = new Date(toISO.slice(0, 10) + 'T00:00:00Z').getTime();
  if (!Number.isFinite(f) || !Number.isFinite(t)) return 0;
  return Math.floor((t - f) / 86400000);
}

function classifyBucket(daysPast: number): keyof AgingBuckets {
  if (daysPast <= 0) return 'current';
  if (daysPast <= 30) return 'd1_30';
  if (daysPast <= 60) return 'd31_60';
  if (daysPast <= 90) return 'd61_90';
  return 'd90plus';
}

function normalizeClientKey(name: string, tin?: string): string {
  const cleanName = (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const cleanTin = (tin || '').replace(/[^0-9]/g, '').slice(0, 9);
  if (cleanName) return cleanName;
  if (cleanTin) return `tin:${cleanTin}`;
  return 'unassigned';
}

function isAdvanceLineItem(li: BillingInvoiceLineItem): boolean {
  if (li.natureBilling === 'Advances') return true;
  if (li.sourcePurchaseId) return true;
  if (li.advanceAccountId) return true;
  const title = `${li.advanceAccountTitle || ''} ${li.accountTitle || ''} ${li.description || ''}`.toLowerCase();
  return /\b(advance|reimburs|due from client)\b/i.test(title);
}

function lineItemAmount(li: BillingInvoiceLineItem): number {
  if (li.amount != null && Number.isFinite(Number(li.amount))) {
    return Math.max(0, Number(li.amount));
  }
  return Math.max(0, (Number(li.qty) || 0) * (Number(li.unitPrice) || 0));
}

function splitInvoiceBalance(inv: BillingInvoice): {
  totalBalance: number;
  feesBalance: number;
  billedAdvancesBalance: number;
} {
  const gross = Math.max(0, Number(inv.amount || 0));
  const paid = Math.max(0, Number(inv.amountPaid || 0));
  const isPaid = inv.status === 'Paid' || paid >= gross - 0.01;
  if (isPaid || gross <= 0.004) {
    return { totalBalance: 0, feesBalance: 0, billedAdvancesBalance: 0 };
  }
  const remaining = Math.max(0, gross - paid);
  const items = inv.lineItems || [];
  if (items.length === 0) {
    return { totalBalance: remaining, feesBalance: remaining, billedAdvancesBalance: 0 };
  }

  let advSum = 0;
  let feeSum = 0;
  for (const li of items) {
    const amt = lineItemAmount(li);
    if (isAdvanceLineItem(li)) advSum += amt;
    else feeSum += amt;
  }

  const lineTotal = advSum + feeSum;
  if (lineTotal <= 0.004) {
    return { totalBalance: remaining, feesBalance: remaining, billedAdvancesBalance: 0 };
  }

  // Prorate remaining unpaid balance proportionally across Fees vs. Billed Advances
  const advRatio = advSum / lineTotal;
  const billedAdvancesBalance = Math.round(remaining * advRatio * 100) / 100;
  const feesBalance = Math.max(0, Math.round((remaining - billedAdvancesBalance) * 100) / 100);
  return { totalBalance: remaining, feesBalance, billedAdvancesBalance };
}

export default function AccountingFirmAging({ Universal }: AccountingFirmAgingProps) {
  const canExportAging = usePermission('export_data');
  const { currentClient, navigateToPage, showToast } = useAccounting();

  const [viewMode, setViewMode] = useState<'firm' | 'universal'>('firm');
  const [asOfDate, setAsOfDate] = useState<string>(todayLocal);
  const [agingScope, setAgingScope] = useState<AgingScope>('combined');
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Build per-client split of Professional Fees A/R vs. Client Advances (Billed + Unbilled)
  const { rows, totals } = useMemo(() => {
    const invoices = currentClient?.billingInvoices || [];
    const purchases = (currentClient?.purchases || []) as any[];
    const effectiveAsOf = asOfDate || todayLocal();

    const billedPurchaseIds = new Set<string>();
    invoices.forEach((inv) => {
      (inv.lineItems || []).forEach((li) => {
        if (li.sourcePurchaseId) billedPurchaseIds.add(String(li.sourcePurchaseId));
      });
    });

    const map = new Map<string, ClientExposureRow>();

    const ensureRow = (name: string, tin = '', address = ''): ClientExposureRow => {
      const displayName = (name || '').trim() || 'Unassigned Client';
      const key = normalizeClientKey(displayName, tin);
      let row = map.get(key);
      if (!row) {
        row = {
          key,
          clientName: displayName,
          clientTin: (tin || '').trim(),
          clientAddress: (address || '').trim(),
          profFeesAr: 0,
          billedAdvances: 0,
          unbilledAdvances: 0,
          totalAdvances: 0,
          totalExposure: 0,
          overdueAmount: 0,
          bucketsCombined: emptyBuckets(),
          bucketsFees: emptyBuckets(),
          bucketsAdvances: emptyBuckets(),
          openInvoices: [],
          unbilledItems: [],
        };
        map.set(key, row);
      } else {
        if (!row.clientTin && tin) row.clientTin = tin.trim();
        if (!row.clientAddress && address) row.clientAddress = address.trim();
      }
      return row;
    };

    // 1. Open Billing Invoices -> Professional Fees A/R + Billed Client Advances
    for (const inv of invoices) {
      if (inv.date && inv.date.slice(0, 10) > effectiveAsOf) continue;
      const split = splitInvoiceBalance(inv);
      if (split.totalBalance <= 0.004) continue;

      const row = ensureRow(inv.customerName, inv.customerTin, inv.customerAddress);
      const dueRef = inv.dueDate || inv.date || effectiveAsOf;
      const daysPastDue = diffDaysISO(dueRef, effectiveAsOf);
      const bucket = classifyBucket(daysPastDue);

      row.profFeesAr += split.feesBalance;
      row.billedAdvances += split.billedAdvancesBalance;
      if (daysPastDue > 0) {
        row.overdueAmount += split.totalBalance;
      }

      row.bucketsCombined[bucket] += split.totalBalance;
      row.bucketsFees[bucket] += split.feesBalance;
      row.bucketsAdvances[bucket] += split.billedAdvancesBalance;

      row.openInvoices.push({
        invoice: inv,
        totalBalance: split.totalBalance,
        feesBalance: split.feesBalance,
        billedAdvancesBalance: split.billedAdvancesBalance,
        daysPastDue,
        bucket,
      });
    }

    // 2. Unbilled Client Advances from Purchases / Cash Disbursements
    for (const p of purchases) {
      const pid = String(p.id);
      if (billedPurchaseIds.has(pid)) continue;
      const pDate = p.date ? String(p.date).slice(0, 10) : '';
      if (pDate && pDate > effectiveAsOf) continue;

      const acctLower = String(p.accountTitle || '').trim().toLowerCase();
      const detailsLower = `${p.supplierName || ''} ${p.transactionDetails || ''} ${p.invoiceNo || ''}`.toLowerCase();
      const isAdvAccount = /advance|reimburs|receivable|due from client/i.test(acctLower);
      const isStatutoryKeyword = /\b(sss|hdmf|pag-?ibig|philhealth|phic|bir|efps|2550|1601|1701|1702|0619)\b/i.test(detailsLower);
      if (!(isAdvAccount || (isStatutoryKeyword && /advance|receivable|payable|tax|statutory/i.test(acctLower)))) {
        continue;
      }

      const amt = Math.max(0, Number(p.amount || 0));
      if (amt <= 0.004) continue;

      const row = ensureRow(p.supplierName || 'Unassigned Client', p.supplierTin || '', p.supplierAddress || '');
      const daysOld = Math.max(0, diffDaysISO(pDate || effectiveAsOf, effectiveAsOf));
      const bucket = classifyBucket(daysOld);

      row.unbilledAdvances += amt;
      row.bucketsCombined[bucket] += amt;
      row.bucketsAdvances[bucket] += amt;

      row.unbilledItems.push({
        id: pid,
        date: pDate,
        invoiceNo: String(p.invoiceNo || ''),
        supplierName: String(p.supplierName || ''),
        supplierTin: String(p.supplierTin || ''),
        accountTitle: String(p.accountTitle || ''),
        transactionDetails: String(p.transactionDetails || ''),
        amount: amt,
        daysOld,
        bucket,
      });
    }

    const list = Array.from(map.values()).map((r) => {
      r.totalAdvances = r.billedAdvances + r.unbilledAdvances;
      r.totalExposure = r.profFeesAr + r.totalAdvances;
      r.openInvoices.sort((a, b) => b.daysPastDue - a.daysPastDue);
      r.unbilledItems.sort((a, b) => b.daysOld - a.daysOld);
      return r;
    });

    list.sort((a, b) => b.totalExposure - a.totalExposure);

    const agg = {
      profFeesAr: 0,
      billedAdvances: 0,
      unbilledAdvances: 0,
      totalAdvances: 0,
      totalExposure: 0,
      overdueAmount: 0,
      over90Amount: 0,
      clientsWithUnbilled: 0,
      bucketsCombined: emptyBuckets(),
      bucketsFees: emptyBuckets(),
      bucketsAdvances: emptyBuckets(),
    };

    for (const r of list) {
      agg.profFeesAr += r.profFeesAr;
      agg.billedAdvances += r.billedAdvances;
      agg.unbilledAdvances += r.unbilledAdvances;
      agg.totalAdvances += r.totalAdvances;
      agg.totalExposure += r.totalExposure;
      agg.overdueAmount += r.overdueAmount;
      agg.over90Amount += r.bucketsCombined.d90plus;
      if (r.unbilledAdvances > 0.004) agg.clientsWithUnbilled += 1;

      (['current', 'd1_30', 'd31_60', 'd61_90', 'd90plus'] as const).forEach((b) => {
        agg.bucketsCombined[b] += r.bucketsCombined[b];
        agg.bucketsFees[b] += r.bucketsFees[b];
        agg.bucketsAdvances[b] += r.bucketsAdvances[b];
      });
    }

    return { rows: list, totals: agg };
  }, [asOfDate, currentClient?.billingInvoices, currentClient?.purchases]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (q) {
        const hay = `${r.clientName} ${r.clientTin}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (rosterFilter === 'unbilled') return r.unbilledAdvances > 0.004;
      if (rosterFilter === 'overdue') return r.overdueAmount > 0.004;
      if (rosterFilter === 'billed_adv') return r.billedAdvances > 0.004;
      return true;
    });
  }, [rosterFilter, rows, searchQuery]);

  const getScopedBuckets = (r: ClientExposureRow): AgingBuckets => {
    if (agingScope === 'fees') return r.bucketsFees;
    if (agingScope === 'advances') return r.bucketsAdvances;
    return r.bucketsCombined;
  };

  const scopedTotals = useMemo(() => {
    const out = {
      profFeesAr: 0,
      billedAdvances: 0,
      unbilledAdvances: 0,
      totalExposure: 0,
      buckets: emptyBuckets(),
    };
    for (const r of filteredRows) {
      out.profFeesAr += r.profFeesAr;
      out.billedAdvances += r.billedAdvances;
      out.unbilledAdvances += r.unbilledAdvances;
      out.totalExposure += r.totalExposure;
      const b = getScopedBuckets(r);
      (['current', 'd1_30', 'd31_60', 'd61_90', 'd90plus'] as const).forEach((k) => {
        out.buckets[k] += b[k];
      });
    }
    return out;
  }, [agingScope, filteredRows]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleJumpBillAdvances = (row: ClientExposureRow) => {
    try {
      sessionStorage.setItem(
        BILLING_HANDOFF_KEY,
        JSON.stringify({
          action: 'bill-advances',
          customerName: row.clientName,
          customerTin: row.clientTin,
          customerAddress: row.clientAddress,
          purchaseIds: row.unbilledItems.map((u) => u.id),
        })
      );
    } catch {
      // ignore storage quota errors
    }
    showToast(`Opening Billing to pull unbilled advances for ${row.clientName}`);
    navigateToPage('billing');
  };

  const handleJumpSoa = (row: ClientExposureRow) => {
    try {
      sessionStorage.setItem(
        BILLING_HANDOFF_KEY,
        JSON.stringify({
          action: 'soa',
          customerName: row.clientName,
          customerTin: row.clientTin,
        })
      );
    } catch {
      // ignore storage quota errors
    }
    showToast(`Opening Statement of Account for ${row.clientName}`);
    navigateToPage('billing');
  };

  const handleExportCsv = () => {
    const headers = [
      'Client Name',
      'TIN',
      'Professional Fees A/R',
      'Billed Client Advances',
      'Unbilled Client Advances',
      'Total Client Advances',
      'Total Exposure',
      'Current',
      '1-30 Days',
      '31-60 Days',
      '61-90 Days',
      '90+ Days',
    ];
    const dataRows = filteredRows.map((r) => {
      const b = getScopedBuckets(r);
      return [
        r.clientName,
        r.clientTin,
        r.profFeesAr.toFixed(2),
        r.billedAdvances.toFixed(2),
        r.unbilledAdvances.toFixed(2),
        r.totalAdvances.toFixed(2),
        r.totalExposure.toFixed(2),
        b.current.toFixed(2),
        b.d1_30.toFixed(2),
        b.d31_60.toFixed(2),
        b.d61_90.toFixed(2),
        b.d90plus.toFixed(2),
      ];
    });
    if (!canExportAging) { toast.error('You do not have permission to export aging reports.'); return; }
    if (!assertPaidExportAllowed('Firm Aging CSV exports')) return;
    generateCSV(
      `CAPOTBOOKS-Firm-Receivables-Advances-Aging-${asOfDate}.csv`,
      [headers, ...dataRows]
    );
  };

  if (viewMode === 'universal' && Universal) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2.5">
            <Clock3 className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Standard A/R & A/P Aging Report
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Viewing general ledger party aging
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setViewMode('firm')}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
          >
            <Layers className="h-4 w-4" />
            Back to Firm Receivables & Advances Aging
          </button>
        </div>
        <Universal />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            <HandCoins className="h-3.5 w-3.5" />
            Accounting Firm Practice
          </span>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-2xl">
            Firm Receivables & Advances Aging
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 sm:text-sm">
            Separates Professional Fees A/R from reimbursable Client Advances (Billed + Unbilled) with 1-click Billing and SOA jumps.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          {Universal && (
            <button
              type="button"
              onClick={() => setViewMode('universal')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
            >
              <Clock3 className="h-3.5 w-3.5" />
              Standard A/R & A/P Aging
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
              Professional Fees A/R
            </span>
            <Receipt className="h-4 w-4 text-indigo-500" />
          </div>
          <p className="mt-1.5 text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">
            {fmtPeso(totals.profFeesAr)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Open billed retainer & service fees
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            setRosterFilter((p) => (p === 'billed_adv' ? 'all' : 'billed_adv'))
          }
          className={cn(
            'rounded-xl border p-3.5 text-left shadow-sm transition',
            rosterFilter === 'billed_adv'
              ? 'border-blue-400 bg-blue-50 ring-2 ring-blue-200 dark:border-blue-700 dark:bg-blue-950/40'
              : 'border-slate-200 bg-white hover:border-blue-300 dark:border-slate-800 dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Billed Advances
            </span>
            <FileText className="h-4 w-4 text-blue-500" />
          </div>
          <p className="mt-1.5 text-xl font-bold text-blue-700 dark:text-blue-300 sm:text-2xl">
            {fmtPeso(totals.billedAdvances)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Invoiced reimbursements awaiting collection
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setRosterFilter((p) => (p === 'unbilled' ? 'all' : 'unbilled'))
          }
          className={cn(
            'rounded-xl border p-3.5 text-left shadow-sm transition',
            rosterFilter === 'unbilled'
              ? 'border-amber-400 bg-amber-50 ring-2 ring-amber-200 dark:border-amber-700 dark:bg-amber-950/40'
              : 'border-slate-200 bg-white hover:border-amber-300 dark:border-slate-800 dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
              Unbilled Advances
            </span>
            <Wallet className="h-4 w-4 text-amber-500" />
          </div>
          <p className="mt-1.5 text-xl font-bold text-amber-700 dark:text-amber-300 sm:text-2xl">
            {fmtPeso(totals.unbilledAdvances)}
          </p>
          <p className="text-[11px] text-amber-600/90 dark:text-amber-400/80">
            {totals.clientsWithUnbilled} client{totals.clientsWithUnbilled === 1 ? '' : 's'} ready to bill
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setRosterFilter((p) => (p === 'overdue' ? 'all' : 'overdue'))
          }
          className={cn(
            'rounded-xl border p-3.5 text-left shadow-sm transition',
            rosterFilter === 'overdue'
              ? 'border-rose-400 bg-rose-50 ring-2 ring-rose-200 dark:border-rose-700 dark:bg-rose-950/40'
              : 'border-slate-200 bg-white hover:border-rose-300 dark:border-slate-800 dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-rose-600 dark:text-rose-400">
              Total Exposure
            </span>
            <AlertTriangle className="h-4 w-4 text-rose-500" />
          </div>
          <p className="mt-1.5 text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">
            {fmtPeso(totals.totalExposure)}
          </p>
          <p className="text-[11px] text-rose-600 dark:text-rose-400">
            Overdue A/R: {fmtPeso(totals.overdueAmount)}
          </p>
        </button>
      </div>

      {/* Controls Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <Calendar className="h-4 w-4 text-indigo-500" />
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              As of:
            </span>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
            {(
              [
                ['combined', 'Combined Aging'],
                ['fees', 'Prof. Fees Only'],
                ['advances', 'Advances Only'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setAgingScope(id)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-semibold transition',
                  agingScope === id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative ml-auto min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search client or TIN..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <Filter className="h-3.5 w-3.5 text-slate-400" />
          {(
            [
              ['all', 'All Clients'],
              ['unbilled', 'Has Unbilled Advances'],
              ['billed_adv', 'Has Billed Advances'],
              ['overdue', 'Has Overdue A/R'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setRosterFilter(id)}
              className={cn(
                'rounded-full px-2.5 py-1 text-[11px] font-semibold transition',
                rosterFilter === id
                  ? id === 'overdue'
                    ? 'bg-rose-600 text-white'
                    : id === 'unbilled'
                    ? 'bg-amber-600 text-white'
                    : 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Aging Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800">
            <thead className="bg-slate-50 dark:bg-slate-800/70">
              <tr>
                <th className="sticky left-0 z-10 min-w-[210px] bg-slate-50 px-3.5 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:bg-slate-800/95 dark:text-slate-300">
                  Client
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                  Prof. Fees A/R
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                  Billed Adv.
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  Unbilled Adv.
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Current
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  1–30d
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  31–60d
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  61–90d
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                  90+d
                </th>
                <th className="px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-900 dark:text-white">
                  Total
                </th>
                <th className="min-w-[185px] px-3 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Quick Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={11}
                    className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400"
                  >
                    {rows.length === 0
                      ? 'No open receivables or unbilled client advances found as of this date.'
                      : 'No clients match your current search or filter.'}
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isOpen = !!expandedKeys[row.key];
                  const b = getScopedBuckets(row);
                  return (
                    <React.Fragment key={row.key}>
                      <tr className="transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="sticky left-0 z-10 bg-white px-3.5 py-3 align-middle shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] dark:bg-slate-900">
                          <button
                            type="button"
                            onClick={() => toggleExpand(row.key)}
                            className="flex w-full items-start gap-2 text-left"
                          >
                            {isOpen ? (
                              <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
                            ) : (
                              <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                                <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                <span className="truncate">{row.clientName}</span>
                              </div>
                              <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                {row.clientTin ? `TIN ${row.clientTin} · ` : ''}
                                {row.openInvoices.length} open inv · {row.unbilledItems.length} unbilled adv
                              </div>
                            </div>
                          </button>
                        </td>

                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                          {row.profFeesAr > 0.004 ? fmtPeso(row.profFeesAr) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-semibold text-blue-700 dark:text-blue-300">
                          {row.billedAdvances > 0.004 ? fmtPeso(row.billedAdvances) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-semibold text-amber-700 dark:text-amber-300">
                          {row.unbilledAdvances > 0.004 ? fmtPeso(row.unbilledAdvances) : '—'}
                        </td>

                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-600 dark:text-slate-300">
                          {b.current > 0.004 ? fmtPeso(b.current) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-600 dark:text-slate-300">
                          {b.d1_30 > 0.004 ? fmtPeso(b.d1_30) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-amber-700 dark:text-amber-300">
                          {b.d31_60 > 0.004 ? fmtPeso(b.d31_60) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-orange-700 dark:text-orange-300">
                          {b.d61_90 > 0.004 ? fmtPeso(b.d61_90) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-semibold text-rose-600 dark:text-rose-400">
                          {b.d90plus > 0.004 ? fmtPeso(b.d90plus) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-bold text-slate-900 dark:text-white">
                          {fmtPeso(row.totalExposure)}
                        </td>

                        <td className="whitespace-nowrap px-3 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleJumpBillAdvances(row)}
                              disabled={row.unbilledItems.length === 0}
                              title={
                                row.unbilledItems.length > 0
                                  ? `Pull ${row.unbilledItems.length} unbilled advance(s) into Billing`
                                  : 'No unbilled advances for this client'
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/60"
                            >
                              <Wallet className="h-3 w-3" />
                              Bill Advances
                            </button>
                            <button
                              type="button"
                              onClick={() => handleJumpSoa(row)}
                              title="Open Statement of Account generator"
                              className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
                            >
                              <FileSpreadsheet className="h-3 w-3" />
                              SOA
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Expanded Client Breakdown */}
                      {isOpen && (
                        <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                          <td colSpan={11} className="px-4 py-3.5">
                            <div className="grid gap-4 lg:grid-cols-2">
                              {/* Open Invoices Breakdown */}
                              <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
                                <div className="mb-2 flex items-center justify-between">
                                  <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                                    Open Billed Invoices ({row.openInvoices.length})
                                  </h4>
                                  <span className="text-[11px] text-slate-500">
                                    Fees: {fmtPeso(row.profFeesAr)} · Adv: {fmtPeso(row.billedAdvances)}
                                  </span>
                                </div>
                                {row.openInvoices.length === 0 ? (
                                  <p className="py-3 text-xs text-slate-400">
                                    No open invoices for this client.
                                  </p>
                                ) : (
                                  <div className="space-y-1.5">
                                    {row.openInvoices.map((item) => (
                                      <div
                                        key={item.invoice.id}
                                        className="flex items-center justify-between gap-2 rounded-md border border-slate-100 px-2.5 py-1.5 text-xs dark:border-slate-800"
                                      >
                                        <div className="min-w-0">
                                          <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                                            <span>{item.invoice.invoiceNo || 'Draft SI'}</span>
                                            <span
                                              className={cn(
                                                'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                                                item.daysPastDue > 0
                                                  ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                              )}
                                            >
                                              {item.daysPastDue > 0
                                                ? `${item.daysPastDue}d past due`
                                                : 'Current'}
                                            </span>
                                          </div>
                                          <p className="text-[10px] text-slate-500">
                                            Due {item.invoice.dueDate || item.invoice.date} · Fees{' '}
                                            {fmtPeso(item.feesBalance)} · Adv{' '}
                                            {fmtPeso(item.billedAdvancesBalance)}
                                          </p>
                                        </div>
                                        <span className="shrink-0 font-mono text-xs font-bold text-slate-900 dark:text-white">
                                          {fmtPeso(item.totalBalance)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>

                              {/* Unbilled Client Advances Breakdown */}
                              <div className="rounded-lg border border-amber-200/80 bg-white p-3 dark:border-amber-900/50 dark:bg-slate-900">
                                <div className="mb-2 flex items-center justify-between">
                                  <h4 className="text-xs font-bold text-amber-800 dark:text-amber-300">
                                    Unbilled Client Advances ({row.unbilledItems.length})
                                  </h4>
                                  {row.unbilledItems.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => handleJumpBillAdvances(row)}
                                      className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-amber-700"
                                    >
                                      Bill All ({fmtPeso(row.unbilledAdvances)})
                                      <ArrowUpRight className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                                {row.unbilledItems.length === 0 ? (
                                  <p className="py-3 text-xs text-slate-400">
                                    All client advances have been billed.
                                  </p>
                                ) : (
                                  <div className="space-y-1.5">
                                    {row.unbilledItems.map((u) => (
                                      <div
                                        key={u.id}
                                        className="flex items-center justify-between gap-2 rounded-md border border-amber-100 bg-amber-50/30 px-2.5 py-1.5 text-xs dark:border-amber-950/60 dark:bg-amber-950/10"
                                      >
                                        <div className="min-w-0">
                                          <div className="truncate font-semibold text-slate-800 dark:text-slate-100">
                                            {u.transactionDetails || u.accountTitle || 'Client Advance'}
                                          </div>
                                          <p className="text-[10px] text-slate-500">
                                            {u.date} ({u.daysOld}d ago)
                                            {u.invoiceNo ? ` · Ref ${u.invoiceNo}` : ''}
                                          </p>
                                        </div>
                                        <span className="shrink-0 font-mono text-xs font-bold text-amber-800 dark:text-amber-300">
                                          {fmtPeso(u.amount)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>

            {/* Totals Footer */}
            {filteredRows.length > 0 && (
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold dark:border-slate-700 dark:bg-slate-800/80">
                <tr>
                  <td className="sticky left-0 z-10 bg-slate-50 px-3.5 py-3 text-xs uppercase tracking-wider text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    Totals ({filteredRows.length} clients)
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-indigo-700 dark:text-indigo-300">
                    {fmtPeso(scopedTotals.profFeesAr)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-blue-700 dark:text-blue-300">
                    {fmtPeso(scopedTotals.billedAdvances)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-amber-700 dark:text-amber-300">
                    {fmtPeso(scopedTotals.unbilledAdvances)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-700 dark:text-slate-200">
                    {fmtPeso(scopedTotals.buckets.current)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-700 dark:text-slate-200">
                    {fmtPeso(scopedTotals.buckets.d1_30)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-amber-700 dark:text-amber-300">
                    {fmtPeso(scopedTotals.buckets.d31_60)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-orange-700 dark:text-orange-300">
                    {fmtPeso(scopedTotals.buckets.d61_90)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-rose-600 dark:text-rose-400">
                    {fmtPeso(scopedTotals.buckets.d90plus)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-slate-900 dark:text-white">
                    {fmtPeso(scopedTotals.totalExposure)}
                  </td>
                  <td className="px-3 py-3" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
