/**
 * AccountingFirmIncomeRegister.tsx — Custom UI Variant for Accounting Firms
 * (slot `page.sales`).
 *
 * Replaces the standalone manual Income entry form with a read-only Billed
 * Income & Service Invoice Register so accounting firm staff do not
 * accidentally double-record revenue outside of AccountingFirmBilling.
 * Excludes non-VAT Client Advances rows so totals match the BIR SLS.
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.sales`.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Receipt,
  FilePlus2,
  Search,
  ArrowRight,
  Info,
  FileDown,
  CheckCircle2,
  Clock,
  AlertTriangle,
} from 'lucide-react';
import { PageHeader } from '../../components/ui/PageHeader';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import { toast } from '../../components/ui/Toast';
import { useAccounting } from '../../context/AccountingContext';
import { generateCSV } from '../../lib/utils';

const peso = (n: number): string =>
  `₱${Number(n || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

interface AccountingFirmIncomeRegisterProps {
  Universal?: React.ComponentType<any>;
}

export default function AccountingFirmIncomeRegister({ Universal }: AccountingFirmIncomeRegisterProps) {
  const canExportIncome = usePermission('export_data');
  const { currentClient, currentClientId, ownerClientId } = useAccounting();
  const navigate = useNavigate();
  const isExternalClient = Boolean(ownerClientId && currentClientId && currentClientId !== ownerClientId);
  // External client books default to encoding client sales; firm books default to the Billed Service Register
  // (with an opt-in "One-Time / Direct Income" tab for unbilled walk-in fees or non-operating income).
  const [mode, setMode] = useState<'encode' | 'register'>(isExternalClient ? 'encode' : 'register');
  useEffect(() => {
    setMode(isExternalClient ? 'encode' : 'register');
  }, [isExternalClient, currentClientId]);
  const today = new Date().toISOString().slice(0, 10);
  const [search, setSearch] = useState('');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PAID' | 'OPEN'>('ALL');

  const sales = currentClient?.sales || [];
  const invoices = currentClient?.billingInvoices || [];

  // Map invoiceNo -> BillingInvoice for live payment status badges
  const invoiceByRef = useMemo(() => {
    const map = new Map<string, typeof invoices[number]>();
    for (const inv of invoices) {
      if (inv.invoiceNo) map.set(inv.invoiceNo.trim().toLowerCase(), inv);
    }
    return map;
  }, [invoices]);

  type RegisterStatus = 'Paid' | 'Partial' | 'Outstanding' | 'Overdue';
  const statusOf = (inv?: (typeof invoices)[number]): RegisterStatus => {
    if (!inv) return 'Paid';
    const paidAmt = Number(inv.amountPaid || 0);
    if (inv.status === 'Paid' || (inv.amount > 0 && paidAmt >= inv.amount - 0.01)) return 'Paid';
    if (inv.dueDate && inv.dueDate < today) return 'Overdue';
    if (inv.status === 'Partial' || paidAmt > 0.004) return 'Partial';
    return 'Outstanding';
  };

  // Exclude Client Advances (non-VAT balance sheet items) so register matches SLS
  const feeSales = useMemo(() => {
    return sales
      .filter((s) => {
        const vt = (s.vatType || '').toLowerCase();
        const it = (s.incomeType || '').toLowerCase();
        if (vt === 'advances' || it.includes('advances to client')) return false;
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [sales]);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const s of feeSales) {
      if (s.date && s.date.length >= 7) set.add(s.date.slice(0, 7));
    }
    return Array.from(set).sort().reverse();
  }, [feeSales]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return feeSales.filter((s) => {
      if (monthFilter !== 'ALL' && !(s.date || '').startsWith(monthFilter)) return false;
      const linkedInv = s.ref ? invoiceByRef.get(s.ref.trim().toLowerCase()) : undefined;
      const isPaid = statusOf(linkedInv) === 'Paid';
      if (statusFilter === 'PAID' && !isPaid) return false;
      if (statusFilter === 'OPEN' && isPaid) return false;
      if (!q) return true;
      return (
        (s.buyerName || '').toLowerCase().includes(q) ||
        (s.buyerTin || '').toLowerCase().includes(q) ||
        (s.ref || '').toLowerCase().includes(q) ||
        (s.desc || '').toLowerCase().includes(q) ||
        (s.incomeType || '').toLowerCase().includes(q)
      );
    });
  }, [feeSales, monthFilter, statusFilter, search, invoiceByRef]);

  const totals = useMemo(() => {
    return filtered.reduce(
      (acc, s) => {
        acc.gross += Number(s.amount || 0);
        acc.net += Number(s.netOfVat || 0);
        acc.vat += Number(s.outputTax || 0);
        return acc;
      },
      { gross: 0, net: 0, vat: 0 },
    );
  }, [filtered]);

  const handleExportCsv = () => {
    const headers = ['Date', 'Ref / SI #', 'Client Name', 'TIN', 'Income Account', 'Description', 'VAT Type', 'Net of VAT', '12% Output VAT', 'Gross Amount'];
    const rows = filtered.map((s) => [
      s.date || '',
      s.ref || '',
      s.buyerName || '',
      s.buyerTin || '',
      s.incomeType || '',
      s.desc || '',
      s.vatType || '',
      Number(s.netOfVat || 0).toFixed(2),
      Number(s.outputTax || 0).toFixed(2),
      Number(s.amount || 0).toFixed(2),
    ]);
    if (!canExportIncome) { toast.error('You do not have permission to export income registers.'); return; }
    if (!assertPaidExportAllowed('Billed Income Register CSV exports')) return;
    generateCSV(`billed-income-register-${monthFilter.toLowerCase()}.csv`, [headers, ...rows]);
  };

  const modeTabs = isExternalClient
    ? ([['encode', 'Encode Client Sales'], ['register', 'Billed Service Register']] as const)
    : ([['register', 'Billed Service Register'], ['encode', 'One-Time / Direct Income']] as const);

  const modeSwitcher = (
    <div className="inline-flex flex-wrap gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
      {modeTabs.map(([key, label]) => (
        <button
          key={key}
          type="button"
          onClick={() => setMode(key)}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition ${mode === key ? 'bg-indigo-600 text-white shadow' : 'text-slate-600 dark:text-slate-300 hover:text-indigo-600'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  if (mode === 'encode' && Universal) {
    return (
      <div className="space-y-4">
        {modeSwitcher}
        {!isExternalClient && (
          <div className="flex flex-wrap items-start justify-between gap-3 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">One-Time / Direct Income (Unbilled):</span> Use this form for walk-in consultations, one-off registrations, bank interest, referral commissions, or other income that does not need a client billing invoice. Do not re-enter billed retainers already recorded in{' '}
                <button
                  type="button"
                  onClick={() => navigate('/billing')}
                  className="underline font-bold hover:text-amber-700 dark:hover:text-amber-100"
                >
                  Billing &amp; Invoices
                </button>
                .
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMode('register')}
              className="inline-flex items-center gap-1 font-bold text-amber-800 dark:text-amber-200 hover:underline shrink-0"
            >
              View Register <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <Universal />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {Universal && modeSwitcher}
      <PageHeader
        title="Billed Income & Service Invoice Register"
        icon={<Receipt className="w-5 h-5 text-indigo-500" />}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
            >
              <FileDown className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => navigate('/billing')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-sm transition-colors"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              New Billing / Service Invoice
            </button>
          </div>
        }
      />

      {/* Info Banner */}
      <div className="flex items-start justify-between gap-3 p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-xs text-blue-900 dark:text-blue-200">
        <div className="flex items-start gap-2.5">
          <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Single-Source Billing Workflow Active:</span> Record all client retainers, professional fees, and reimbursable advances in{' '}
            <button
              type="button"
              onClick={() => navigate('/billing')}
              className="underline font-bold hover:text-blue-700 dark:hover:text-blue-100"
            >
              Billing &amp; Invoices
            </button>
            . Fee lines automatically post here and feed your BIR Summary List of Sales (SLS), while Client Advances stay excluded from SLS.
            {!isExternalClient && Universal && (
              <>
                {' '}For one-time unbilled income (walk-in fees, bank interest, etc.), switch to{' '}
                <button
                  type="button"
                  onClick={() => setMode('encode')}
                  className="underline font-bold hover:text-blue-700 dark:hover:text-blue-100"
                >
                  One-Time / Direct Income
                </button>
                .
              </>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/history')}
          className="inline-flex items-center gap-1 font-bold text-blue-700 dark:text-blue-300 hover:underline shrink-0"
        >
          Open History <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Gross Billed Fees ({filtered.length})
          </div>
          <div className="mt-1 text-xl font-black text-slate-900 dark:text-white font-mono">
            {peso(totals.gross)}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Net of VAT (Taxable Base)
          </div>
          <div className="mt-1 text-xl font-black text-emerald-700 dark:text-emerald-400 font-mono">
            {peso(totals.net)}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            12% Output VAT (SLS)
          </div>
          <div className="mt-1 text-xl font-black text-blue-700 dark:text-blue-400 font-mono">
            {peso(totals.vat)}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2.5 bg-white dark:bg-slate-800 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search client, TIN, SI/Ref #, or description..."
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <select
          value={monthFilter}
          onChange={(e) => setMonthFilter(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
        >
          <option value="ALL">All Months</option>
          {availableMonths.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'PAID' | 'OPEN')}
          className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
        >
          <option value="ALL">All Statuses</option>
          <option value="PAID">Collected / Paid</option>
          <option value="OPEN">Open / Partial</option>
        </select>
      </div>

      {/* Register Table */}
      <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-900/70 text-[11px] uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Ref / SI #</th>
                <th className="py-2.5 px-3">Client</th>
                <th className="py-2.5 px-3">Description / Account</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Net of VAT</th>
                <th className="py-2.5 px-3 text-right">Output VAT</th>
                <th className="py-2.5 px-3 text-right">Gross</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    No billed fee entries match your filter. Create a new invoice in{' '}
                    <button
                      type="button"
                      onClick={() => navigate('/billing')}
                      className="text-blue-600 dark:text-blue-400 font-semibold hover:underline"
                    >
                      Billing &amp; Invoices
                    </button>
                    .
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const linkedInv = s.ref ? invoiceByRef.get(s.ref.trim().toLowerCase()) : undefined;
                  const status = statusOf(linkedInv);
                  const isPaid = status === 'Paid';
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-700/30">
                      <td className="py-2.5 px-3 whitespace-nowrap font-mono text-slate-600 dark:text-slate-300">
                        {s.date}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-semibold text-slate-800 dark:text-slate-100">
                        {s.ref || '—'}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-800 dark:text-slate-100">{s.buyerName}</div>
                        {s.buyerTin && <div className="text-[10px] text-slate-400 font-mono">{s.buyerTin}</div>}
                      </td>
                      <td className="py-2.5 px-3 max-w-[260px]">
                        <div className="truncate text-slate-700 dark:text-slate-200">{s.desc || s.incomeType}</div>
                        <div className="text-[10px] text-slate-400">{s.incomeType} · {s.vatType}</div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {isPaid ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3" /> {linkedInv ? 'Paid' : 'Direct / Paid'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                            <Clock className="w-3 h-3" /> {status}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200">
                        {peso(s.netOfVat)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-blue-600 dark:text-blue-400">
                        {peso(s.outputTax)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 dark:text-white">
                        {peso(s.amount)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
