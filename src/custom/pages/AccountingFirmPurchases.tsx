/**
 * AccountingFirmPurchases.tsx — Custom UI Variant for Accounting Firms
 * (slot `page.purchases`).
 *
 * Wraps the universal Purchases workspace and adds a dedicated "Client Advances"
 * entry mode with:
 *   - Client dropdown (from Client Roster, TIN Library, and Billing Customers)
 *   - Agency tag selector (BIR, SSS, HDMF, PhilHealth, SEC/LGU, Other)
 *   - Auto-mapped Advances COA account (from company defaultAdvanceAccountId or
 *     TRADE & OTHER RECEIVABLES / Advances to Clients postable accounts)
 *   - Direct persistence to `purchases` (entrySource: 'other-payments', Non-VAT)
 *     so AccountingFirmBilling's "Pull Unbilled Advances" picks them up cleanly
 *     with zero client-name typos.
 *   - Live Client Advances Register showing Unbilled vs. Billed status + quick
 *     navigation to Billing.
 *
 * Assigned from Developer System Config -> UI Variants -> slot `page.purchases`.
 */
import React, { useMemo, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePermission } from '../../lib/teamPermissions';
import { assertPaidExportAllowed } from '../../lib/subscription';
import {
  ShoppingCart,
  Landmark,
  Plus,
  Search,
  Trash2,
  CheckCircle2,
  Clock,
  ArrowRight,
  Sparkles,
  FileDown,
} from 'lucide-react';
import { Purchases } from '../../components/Purchases';
import { PageHeader } from '../../components/ui/PageHeader';
import { useAccounting } from '../../context/AccountingContext';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts } from '../../lib/journalDefaults';
import { MONTHS, generateCSV } from '../../lib/utils';
import { toast } from '../../components/ui/Toast';

type AgencyTag = 'BIR' | 'SSS' | 'HDMF' | 'PhilHealth' | 'SEC/LGU' | 'Other';

const AGENCY_OPTIONS: Array<{ tag: AgencyTag; label: string; placeholder: string; badgeClass: string }> = [
  { tag: 'BIR', label: 'BIR', placeholder: 'e.g., 2550Q VAT / 1601-EQ / 0619-E Tax Payment', badgeClass: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' },
  { tag: 'SSS', label: 'SSS', placeholder: 'e.g., Monthly SSS Contributions (PRN)', badgeClass: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' },
  { tag: 'HDMF', label: 'HDMF (Pag-IBIG)', placeholder: 'e.g., Monthly Pag-IBIG Contributions / Calamity Loan', badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  { tag: 'PhilHealth', label: 'PhilHealth', placeholder: 'e.g., Monthly PhilHealth SPA / Premium', badgeClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' },
  { tag: 'SEC/LGU', label: 'SEC / LGU', placeholder: 'e.g., SEC GIS / AFS Filing Fee / Mayor Permit Renewal', badgeClass: 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300' },
  { tag: 'Other', label: 'Other Agency', placeholder: 'e.g., Notarial / Courier / Government Processing Fee', badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200' },
];

const peso = (n: number): string =>
  `₱${Number(n || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const todayIso = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function extractAgencyTag(details?: string): AgencyTag {
  const txt = String(details || '');
  const m = txt.match(/^\[(BIR|SSS|HDMF|PhilHealth|SEC\/LGU|Other)\]/i);
  if (m) {
    const raw = m[1].toUpperCase();
    if (raw === 'BIR') return 'BIR';
    if (raw === 'SSS') return 'SSS';
    if (raw === 'HDMF') return 'HDMF';
    if (raw === 'PHILHEALTH') return 'PhilHealth';
    if (raw === 'SEC/LGU') return 'SEC/LGU';
    return 'Other';
  }
  const lower = txt.toLowerCase();
  if (/\b(bir|efps|2550|1601|1701|1702|0619)\b/.test(lower)) return 'BIR';
  if (/\bsss\b/.test(lower)) return 'SSS';
  if (/\b(hdmf|pag-?ibig)\b/.test(lower)) return 'HDMF';
  if (/\b(philhealth|phic)\b/.test(lower)) return 'PhilHealth';
  if (/\b(sec|lgu|mayor|permit|barangay|gis)\b/.test(lower)) return 'SEC/LGU';
  return 'Other';
}

export default function AccountingFirmPurchases() {
  const {
    clients,
    currentClient,
    currentDat,
    savePurchase,
    deletePurchase,
    showToast,
  } = useAccounting();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'advances' | 'standard'>('advances');

  // Form state for Client Advance entry
  const [date, setDate] = useState<string>(todayIso());
  const [selectedClientName, setSelectedClientName] = useState<string>('');
  const [customClientMode, setCustomClientMode] = useState<boolean>(false);
  const [customClientName, setCustomClientName] = useState<string>('');
  const [agency, setAgency] = useState<AgencyTag>('BIR');
  const [referenceNo, setReferenceNo] = useState<string>('');
  const [purpose, setPurpose] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('Bank Transfer');
  const [bankName, setBankName] = useState<string>('');
  const [checkNumber, setCheckNumber] = useState<string>('');
  const [accountTitle, setAccountTitle] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);

  // Register filters
  const [filterSearch, setFilterSearch] = useState<string>('');
  const [filterAgency, setFilterAgency] = useState<'ALL' | AgencyTag>('ALL');
  const [filterStatus, setFilterStatus] = useState<'UNBILLED' | 'BILLED' | 'ALL'>('UNBILLED');

  // Resolve postable Advances COA accounts (matches AccountingFirmBilling logic)
  const coaAccounts = useMemo(() => {
    const custom = currentClient?.coaAccounts;
    if (Array.isArray(custom) && custom.length > 0) return custom;
    return getDefaultAccountsForIndustry(currentClient?.industryType || currentClient?.businessProfile?.industryType);
  }, [currentClient]);

  const advanceAccountOptions = useMemo(() => {
    const postable = getPostableCoaAccounts(coaAccounts);
    const normalize = (v: unknown) =>
      String(v || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/&/g, ' AND ')
        .replace(/[^A-Z0-9]+/g, ' ')
        .trim();

    const targetGroupIds = new Set(
      coaAccounts
        .filter((a) => normalize(a.name) === 'TRADE AND OTHER RECEIVABLES')
        .map((a) => String(a.id)),
    );
    const byId = new Map(coaAccounts.map((a) => [String(a.id), a]));

    const underReceivables = postable.filter((acc) => {
      let pid = acc.parentId ? String(acc.parentId) : '';
      const visited = new Set<string>();
      while (pid && !visited.has(pid)) {
        if (targetGroupIds.has(pid)) return true;
        visited.add(pid);
        pid = String(byId.get(pid)?.parentId || '');
      }
      return false;
    });

    const keywordMatches = postable.filter((acc) =>
      /advance|reimburs|due from client/i.test(String(acc.name || '')),
    );

    const seen = new Set<string>();
    const combined: typeof postable = [];
    for (const acc of [...keywordMatches, ...underReceivables]) {
      const key = String(acc.name || '').trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.add(key);
        combined.push(acc);
      }
    }
    return combined;
  }, [coaAccounts]);

  // Auto-map default Advances account
  const autoMappedAdvanceAccount = useMemo(() => {
    if (currentClient?.defaultAdvanceAccountTitle) {
      return currentClient.defaultAdvanceAccountTitle;
    }
    if (currentClient?.defaultAdvanceAccountId) {
      const found = advanceAccountOptions.find(
        (a) => String(a.id) === String(currentClient.defaultAdvanceAccountId),
      );
      if (found?.name) return found.name;
    }
    const preferred = advanceAccountOptions.find((a) =>
      /advances?\s+to\s+client|due\s+from\s+client|reimburs/i.test(String(a.name || '')),
    );
    return preferred?.name || advanceAccountOptions[0]?.name || 'Advances to Clients';
  }, [advanceAccountOptions, currentClient]);

  useEffect(() => {
    if (!accountTitle && autoMappedAdvanceAccount) {
      setAccountTitle(autoMappedAdvanceAccount);
    }
  }, [autoMappedAdvanceAccount, accountTitle]);

  // Build deduplicated Client dropdown options from Roster + TIN Library + Billing Customers
  const clientOptions = useMemo(() => {
    const map = new Map<string, { name: string; tin: string; address: string }>();
    const add = (name?: string, tin?: string, address?: string) => {
      const clean = String(name || '').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { name: clean, tin: String(tin || '').trim(), address: String(address || '').trim() });
      }
    };

    (clients || []).forEach((c) => {
      if (c.id === currentClient?.id) return; // exclude the accounting firm itself
      add(
        c.businessProfile?.tradeName || c.businessProfile?.registeredName || c.name,
        c.businessProfile?.tin,
        c.businessProfile?.city,
      );
    });
    (currentClient?.billingInvoices || []).forEach((inv) => {
      add(inv.customerName, inv.customerTin, inv.customerAddress);
    });
    (currentClient?.tinLibrary || []).forEach((t: any) => {
      add(t.name || t.registeredName || t.tradeName, t.tin, t.address);
    });

    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [clients, currentClient]);

  // Identify billed purchase IDs from Billing Invoices
  const billedPurchaseIds = useMemo(() => {
    const set = new Set<string>();
    (currentClient?.billingInvoices || []).forEach((inv) => {
      (inv.lineItems || []).forEach((li) => {
        if (li.sourcePurchaseId) set.add(String(li.sourcePurchaseId));
      });
    });
    return set;
  }, [currentClient?.billingInvoices]);

  // Extract all Client Advance purchases from currentClient.purchases
  const advancePurchases = useMemo(() => {
    const advTitles = new Set(
      advanceAccountOptions.map((a) => String(a.name || '').trim().toLowerCase()),
    );
    return (currentClient?.purchases || [])
      .filter((p) => {
        const acctLower = String(p.accountTitle || '').trim().toLowerCase();
        return (
          advTitles.has(acctLower) ||
          /advance|reimburs|due from client/i.test(acctLower)
        );
      })
      .map((p) => ({
        ...p,
        agencyTag: extractAgencyTag(p.transactionDetails),
        isBilled: billedPurchaseIds.has(String(p.id)),
      }))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [currentClient?.purchases, advanceAccountOptions, billedPurchaseIds]);

  const unbilledCount = useMemo(
    () => advancePurchases.filter((p) => !p.isBilled).length,
    [advancePurchases],
  );

  const summary = useMemo(() => {
    let unbilledTotal = 0;
    let billedTotal = 0;
    const clientSet = new Set<string>();
    for (const p of advancePurchases) {
      const amt = Number(p.amount || 0);
      if (p.isBilled) billedTotal += amt;
      else unbilledTotal += amt;
      if (p.supplierName) clientSet.add(p.supplierName.trim().toLowerCase());
    }
    return { unbilledTotal, billedTotal, clientCount: clientSet.size };
  }, [advancePurchases]);

  const filteredAdvances = useMemo(() => {
    const q = filterSearch.trim().toLowerCase();
    return advancePurchases.filter((p) => {
      if (filterStatus === 'UNBILLED' && p.isBilled) return false;
      if (filterStatus === 'BILLED' && !p.isBilled) return false;
      if (filterAgency !== 'ALL' && p.agencyTag !== filterAgency) return false;
      if (!q) return true;
      return (
        String(p.supplierName || '').toLowerCase().includes(q) ||
        String(p.transactionDetails || '').toLowerCase().includes(q) ||
        String(p.invoiceNo || '').toLowerCase().includes(q) ||
        String(p.accountTitle || '').toLowerCase().includes(q)
      );
    });
  }, [advancePurchases, filterStatus, filterAgency, filterSearch]);

  const handleSaveAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedClientName = (customClientMode ? customClientName : selectedClientName).trim();
    const parsedAmount = parseFloat(String(amount).replace(/,/g, ''));
    const resolvedAccount = (accountTitle || autoMappedAdvanceAccount).trim();

    if (!resolvedClientName) {
      toast.error('Select or enter a Client Name.');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      toast.error('Enter a valid amount greater than zero.');
      return;
    }
    if (!resolvedAccount) {
      toast.error('Select an Advances COA account.');
      return;
    }

    const matchedClient = clientOptions.find(
      (c) => c.name.toLowerCase() === resolvedClientName.toLowerCase(),
    );
    const [yStr, mStr] = (date || todayIso()).split('-');
    const monthIdx = Math.max(0, Math.min(11, (parseInt(mStr, 10) || 1) - 1));
    const datMonthYear = currentDat?.formatted || `${MONTHS[monthIdx]} ${yStr}`;
    const taggedDetails = `[${agency}] ${purpose.trim() || `${agency} Client Disbursement`}`;
    const newId = Date.now();

    setSaving(true);
    try {
      await savePurchase(String(newId), {
        id: newId,
        datMonthYear,
        date: date || todayIso(),
        paymentMethod,
        bankName: paymentMethod === 'Check' ? bankName.trim() || null : null,
        checkNumber: paymentMethod === 'Check' ? checkNumber.trim() || null : null,
        invoiceNo: referenceNo.trim() || `${agency}-${String(newId).slice(-5)}`,
        supplierName: resolvedClientName,
        supplierTin: matchedClient?.tin || '',
        supplierAddress: matchedClient?.address || '',
        amount: parsedAmount,
        vatType: 'non-vat',
        entrySource: 'other-payments',
        accountTitle: resolvedAccount,
        transactionDetails: taggedDetails,
        inputTax: 0,
        withholdingOption: 'w/o',
      });
      if (showToast) {
        showToast(`Recorded ${agency} advance (${peso(parsedAmount)}) for ${resolvedClientName}.`);
      } else {
        toast.success(`Recorded ${agency} advance (${peso(parsedAmount)}) for ${resolvedClientName}.`);
      }
      setReferenceNo('');
      setPurpose('');
      setAmount('');
      setCheckNumber('');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to record client advance.');
    } finally {
      setSaving(false);
    }
  };

  const canDeleteAdvance = usePermission('delete_transactions');
  const canExportAdvances = usePermission('export_data');

  const handleDeleteAdvance = async (id: number | string) => {
    if (!canDeleteAdvance) { toast.error('You do not have permission to delete client advances.'); return; }
    if (!window.confirm('Delete this unbilled client advance disbursement?')) return;
    try {
      await deletePurchase(String(id));
      toast.success('Client advance deleted.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not delete advance.');
    }
  };

  const handleExportCsv = () => {
    if (!canExportAdvances) { toast.error('You do not have permission to export data.'); return; }
    if (!assertPaidExportAllowed('Client Advances CSV exports')) return;
    const headers = ['Date', 'Client', 'Agency', 'Ref / OR #', 'Purpose', 'Advances Account', 'Payment Method', 'Status', 'Amount'];
    const rows = filteredAdvances.map((p) => [
      p.date || '',
      p.supplierName || '',
      p.agencyTag,
      p.invoiceNo || '',
      p.transactionDetails || '',
      p.accountTitle || '',
      p.paymentMethod || '',
      p.isBilled ? 'Billed' : 'Unbilled',
      Number(p.amount || 0).toFixed(2),
    ]);
    generateCSV(`client-advances-${filterStatus.toLowerCase()}.csv`, [headers, ...rows]);
  };

  const activeAgencyMeta = AGENCY_OPTIONS.find((a) => a.tag === agency) || AGENCY_OPTIONS[0];

  return (
    <div className="space-y-4">
      {/* Mode Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-800 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMode('advances')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors ${
              mode === 'advances'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            <Landmark className="w-4 h-4" />
            Client Advances (BIR / SSS / HDMF / PhilHealth)
            {unbilledCount > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  mode === 'advances'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                }`}
              >
                {unbilledCount} unbilled
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setMode('standard')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors ${
              mode === 'standard'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            <ShoppingCart className="w-4 h-4" />
            Standard Purchases &amp; Bills
          </button>
        </div>

        <button
          type="button"
          onClick={() => navigate('/billing')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
        >
          Pull into Billing <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {mode === 'standard' ? (
        <Purchases />
      ) : (
        <div className="space-y-5">
          <PageHeader
            title="Client Advances & Government Disbursements"
            subtitle="Record reimbursable BIR, SSS, HDMF, PhilHealth, and SEC/LGU payments paid on behalf of clients. Auto-mapped to your Advances account for 1-click import in Billing."
            icon={Landmark}
            actions={
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                <FileDown className="w-3.5 h-3.5" />
                Export CSV
              </button>
            }
          />

          {/* KPI Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Unbilled Client Advances ({unbilledCount})
              </div>
              <div className="mt-1 text-xl font-black text-amber-600 dark:text-amber-400 font-mono">
                {peso(summary.unbilledTotal)}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Already Billed to Clients
              </div>
              <div className="mt-1 text-xl font-black text-emerald-600 dark:text-emerald-400 font-mono">
                {peso(summary.billedTotal)}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Clients with Advances
              </div>
              <div className="mt-1 text-xl font-black text-slate-900 dark:text-white font-mono">
                {summary.clientCount}
              </div>
            </div>
          </div>

          {/* Client Advance Quick Entry Form */}
          <form
            onSubmit={handleSaveAdvance}
            className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-5 space-y-4 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-700 pb-3">
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white">
                  Record Client Advance Disbursement
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Posted as Non-VAT cash disbursement (excluded from Input VAT &amp; SLP) and queued for Billing reimbursement.
                </p>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                <Sparkles className="w-3 h-3" /> Auto-mapped: {accountTitle || autoMappedAdvanceAccount}
              </span>
            </div>

            {/* Agency Tag Pills */}
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                Government Agency / Category
              </label>
              <div className="flex flex-wrap gap-2">
                {AGENCY_OPTIONS.map((opt) => (
                  <button
                    key={opt.tag}
                    type="button"
                    onClick={() => setAgency(opt.tag)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
                      agency === opt.tag
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Row 1: Date, Client Dropdown, Amount */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Disbursement Date *
                </label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>

              <div className="md:col-span-6">
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Client *
                  </label>
                  <button
                    type="button"
                    onClick={() => setCustomClientMode((v) => !v)}
                    className="text-[10px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {customClientMode ? 'Pick from Client List' : 'Type new client name'}
                  </button>
                </div>
                {customClientMode || clientOptions.length === 0 ? (
                  <input
                    type="text"
                    value={customClientMode ? customClientName : selectedClientName}
                    onChange={(e) =>
                      customClientMode
                        ? setCustomClientName(e.target.value)
                        : setSelectedClientName(e.target.value)
                    }
                    placeholder="Enter exact Client Name"
                    required
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  />
                ) : (
                  <select
                    value={selectedClientName}
                    onChange={(e) => setSelectedClientName(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  >
                    <option value="">-- Select Client --</option>
                    {clientOptions.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                        {c.tin ? ` (${c.tin})` : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Amount Paid (₱) *
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  required
                  className="w-full px-3 py-2 text-xs font-mono font-bold rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {/* Row 2: Ref #, Purpose, Advances Account */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Ref / PRN / Validation #
                </label>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="e.g., eFPS / PRN / OR #"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>

              <div className="md:col-span-5">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Payment Purpose / Tax Period
                </label>
                <input
                  type="text"
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  placeholder={activeAgencyMeta.placeholder}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>

              <div className="md:col-span-4">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Advances COA Account *
                </label>
                {advanceAccountOptions.length > 0 ? (
                  <select
                    value={accountTitle}
                    onChange={(e) => setAccountTitle(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  >
                    {advanceAccountOptions.map((acc) => (
                      <option key={acc.id} value={acc.name}>
                        {acc.code ? `${acc.code} — ` : ''}
                        {acc.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={accountTitle}
                    onChange={(e) => setAccountTitle(e.target.value)}
                    placeholder="Advances to Clients"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  />
                )}
              </div>
            </div>

            {/* Row 3: Payment Method + Optional Check Fields + Submit */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Payment Method
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  <option value="Bank Transfer">Bank Transfer / Online</option>
                  <option value="Cash">Cash / Petty Cash</option>
                  <option value="GCash / Maya">GCash / Maya</option>
                  <option value="Check">Check</option>
                </select>
              </div>

              {paymentMethod === 'Check' && (
                <>
                  <div className="md:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Bank Name
                    </label>
                    <input
                      type="text"
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      placeholder="e.g., BDO / BPI"
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Check #
                    </label>
                    <input
                      type="text"
                      value={checkNumber}
                      onChange={(e) => setCheckNumber(e.target.value)}
                      placeholder="Check number"
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                </>
              )}

              <div className={paymentMethod === 'Check' ? 'md:col-span-3 flex justify-end' : 'md:col-span-9 flex justify-end'}>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white shadow-sm transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  {saving ? 'Recording...' : 'Record Client Advance'}
                </button>
              </div>
            </div>
          </form>

          {/* Client Advances Register */}
          <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden shadow-sm">
            <div className="p-3.5 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                  placeholder="Search client, purpose, ref #, or account..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={filterAgency}
                  onChange={(e) => setFilterAgency(e.target.value as 'ALL' | AgencyTag)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                >
                  <option value="ALL">All Agencies</option>
                  {AGENCY_OPTIONS.map((a) => (
                    <option key={a.tag} value={a.tag}>
                      {a.label}
                    </option>
                  ))}
                </select>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value as 'UNBILLED' | 'BILLED' | 'ALL')}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                >
                  <option value="UNBILLED">Unbilled Only</option>
                  <option value="BILLED">Billed Only</option>
                  <option value="ALL">All Advances</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-[11px] uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Client</th>
                    <th className="py-2.5 px-3">Agency</th>
                    <th className="py-2.5 px-3">Purpose &amp; Ref #</th>
                    <th className="py-2.5 px-3">Advances Account</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                  {filteredAdvances.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        No client advance disbursements match this filter.
                      </td>
                    </tr>
                  ) : (
                    filteredAdvances.map((p) => {
                      const agencyMeta =
                        AGENCY_OPTIONS.find((a) => a.tag === p.agencyTag) || AGENCY_OPTIONS[5];
                      return (
                        <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-700/30">
                          <td className="py-2.5 px-3 whitespace-nowrap font-mono text-slate-600 dark:text-slate-300">
                            {p.date}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white">
                            {p.supplierName}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${agencyMeta.badgeClass}`}
                            >
                              {agencyMeta.tag}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 max-w-[260px]">
                            <div className="truncate text-slate-700 dark:text-slate-200">
                              {p.transactionDetails || 'Client Advance'}
                            </div>
                            <div className="text-[10px] text-slate-400 font-mono">
                              {p.invoiceNo || '—'} · {p.paymentMethod}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                            {p.accountTitle}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {p.isBilled ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                                <CheckCircle2 className="w-3 h-3" /> Billed
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                <Clock className="w-3 h-3" /> Unbilled
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 dark:text-white">
                            {peso(p.amount)}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {!p.isBilled ? (
                              <button
                                type="button"
                                onClick={() => handleDeleteAdvance(p.id)}
                                className="p-1 text-slate-400 hover:text-rose-600 transition-colors"
                                title="Delete unbilled advance"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-400">Locked</span>
                            )}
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
      )}
    </div>
  );
}
