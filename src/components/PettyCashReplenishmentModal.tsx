import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Search, Coins } from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAccounting } from '../context/AccountingContext';
import { getAccountBalances, getCoaAccounts } from '../lib/accountingBalances';
import { getLocalTodayIso, MONTHS } from '../lib/utils';
import type { Client, CoaAccount, JournalVoucher, JournalVoucherLine, Purchase } from '../types';

export interface PettyCashReplenishmentModalProps {
  open: boolean;
  onClose: () => void;
  onPosted?: (count: number) => void;
}

export interface UnreplenishedPettyCashItem {
  purchaseId: string;
  pcvNo: string;
  date: string;
  reference: string;
  payee: string;
  accountTitle: string;
  netCashOut: number;
  purchase: Purchase;
}

const round2 = (n: number) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const peso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const normalizeText = (v?: string | null) => String(v || '').trim().toLowerCase();

const purchaseNetCashOut = (p: Purchase) => {
  const gross =
    (Number(p.amount) || 0) +
    (Number(p.inputTax) || 0) +
    (Number(p.exemptAmount) || 0) +
    (Number(p.zeroRatedAmount) || 0);
  const wht = p.withholdingOption === 'with' ? Number(p.whtAmount) || 0 : 0;
  return round2(Math.max(0, gross - wht));
};

const extractReplenishedIds = (text?: string | null): string[] => {
  const s = String(text || '');
  const ids: string[] = [];
  const re = /\[PCF-REPLENISH:([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    m[1]
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .forEach((id) => ids.push(id));
  }
  return ids;
};

export function getPurchasePcvNo(p: Purchase): string {
  if (normalizeText(p.paymentMethod) !== 'petty cash') return '';
  const direct = String(p.checkNumber || '').trim();
  if (direct) return direct;
  const m = String((p as any).transactionDetails || '').match(/\[PCV:([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

export function suggestNextPcvNo(purchases: Purchase[] = [], dateStr?: string): string {
  const yr = String(dateStr || getLocalTodayIso()).slice(0, 4) || String(new Date().getFullYear());
  const prefix = `PCV-${yr}-`;
  let maxSeq = 0;
  for (const p of purchases) {
    if ((p as any).isVoided || (p as any).is_voided) continue;
    const pcv = getPurchasePcvNo(p);
    if (!pcv) continue;
    const m = pcv.match(new RegExp(`^PCV-${yr}-(\\d+)$`, 'i')) || pcv.match(/(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export function computeUnreplenishedPettyCash(client: Client | null | undefined): UnreplenishedPettyCashItem[] {
  if (!client) return [];
  const activePurchases = (client.purchases || []).filter((p) => !(p as any).isVoided && !(p as any).is_voided);
  const activeJvs = (client.journalVouchers || []).filter((jv) => !jv.isVoided && !(jv as any).is_voided);

  const replenishedIds = new Set<string>();
  for (const p of activePurchases) {
    extractReplenishedIds((p as any).transactionDetails).forEach((id) => replenishedIds.add(id));
  }
  for (const jv of activeJvs) {
    extractReplenishedIds(jv.memo).forEach((id) => replenishedIds.add(id));
  }

  const items: UnreplenishedPettyCashItem[] = [];
  for (const p of activePurchases) {
    if (normalizeText(p.paymentMethod) !== 'petty cash') continue;
    const pid = String(p.id);
    if (replenishedIds.has(pid)) continue;
    const netCashOut = purchaseNetCashOut(p);
    if (netCashOut <= 0.004) continue;
    items.push({
      purchaseId: pid,
      pcvNo: getPurchasePcvNo(p),
      date: String(p.date || ''),
      reference: String(p.invoiceNo || ''),
      payee: String(p.supplierName || 'Petty Cash Expense'),
      accountTitle: String(p.accountTitle || 'Operating Expense'),
      netCashOut,
      purchase: p,
    });
  }

  return items.sort((a, b) => {
    const d = String(a.date || '').localeCompare(String(b.date || ''));
    if (d !== 0) return d;
    return String(a.pcvNo || '').localeCompare(String(b.pcvNo || ''));
  });
}

const findCoaMatch = (
  coaAccounts: CoaAccount[],
  patterns: RegExp[],
  fallbackName: string,
): { id: string; name: string } => {
  for (const pat of patterns) {
    const match = coaAccounts.find((a) => !a.hidden && pat.test(String(a.name || '')));
    if (match) return { id: match.id, name: match.name };
  }
  return { id: fallbackName, name: fallbackName };
};

export function PettyCashReplenishmentModal({ open, onClose, onPosted }: PettyCashReplenishmentModalProps) {
  const { currentClient, currentClientId, savePurchase, saveJournalVoucher, showToast } = useAccounting();

  const [replenishDate, setReplenishDate] = useState(getLocalTodayIso());
  const [paymentMethod, setPaymentMethod] = useState<'Check' | 'Cash' | 'E-payments'>('Check');
  const [bankName, setBankName] = useState('');
  const [checkNumber, setCheckNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [manualAmountInput, setManualAmountInput] = useState('');

  // Optional Cash Short / Over
  const [varianceType, setVarianceType] = useState<'none' | 'short' | 'over'>('none');
  const [varianceInput, setVarianceInput] = useState('');
  const [varianceAccount, setVarianceAccount] = useState('');

  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');

  const coaAccounts = useMemo(
    () => (currentClient ? getCoaAccounts(currentClient) : []),
    [currentClient],
  );

  const unreplenishedItems = useMemo(
    () => computeUnreplenishedPettyCash(currentClient),
    [currentClient],
  );

  const pettyCashAccount = useMemo(
    () =>
      findCoaMatch(
        coaAccounts,
        [/^petty\s+cash\s+fund$/i, /^petty\s+cash$/i, /petty\s+cash/i, /petty/i],
        'Petty Cash Fund',
      ),
    [coaAccounts],
  );

  const pettyCashGlBalance = useMemo(() => {
    if (!currentClient) return 0;
    const balances = getAccountBalances(currentClient);
    const hit = balances.find(
      (b) =>
        normalizeText(b.account.id) === normalizeText(pettyCashAccount.id) ||
        normalizeText(b.account.name) === normalizeText(pettyCashAccount.name),
    );
    return hit ? round2(hit.balance) : 0;
  }, [currentClient, pettyCashAccount]);

  const defaultVarianceAccount = useMemo(
    () =>
      findCoaMatch(
        coaAccounts,
        [/cash\s*short/i, /short\s*(or|and|\/)\s*over/i, /miscellaneous\s*expense/i, /other\s*income/i],
        'Cash Short or Over',
      ),
    [coaAccounts],
  );

  const visibleCoaOptions = useMemo(
    () => coaAccounts.filter((a) => !a.hidden).map((a) => ({ id: a.id, name: a.name })),
    [coaAccounts],
  );

  useEffect(() => {
    if (!open) return;
    setReplenishDate(getLocalTodayIso());
    setPaymentMethod('Check');
    setBankName('');
    setCheckNumber('');
    setNotes('');
    setSearch('');
    setManualAmountInput('');
    setVarianceType('none');
    setVarianceInput('');
    setVarianceAccount(defaultVarianceAccount.name);
    setError('');

    const initSelected: Record<string, boolean> = {};
    for (const item of unreplenishedItems) {
      initSelected[item.purchaseId] = true;
    }
    setSelectedIds(initSelected);
  }, [open, unreplenishedItems, defaultVarianceAccount]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return unreplenishedItems;
    return unreplenishedItems.filter(
      (i) =>
        i.pcvNo.toLowerCase().includes(q) ||
        i.payee.toLowerCase().includes(q) ||
        i.reference.toLowerCase().includes(q) ||
        i.accountTitle.toLowerCase().includes(q) ||
        i.date.toLowerCase().includes(q),
    );
  }, [unreplenishedItems, search]);

  const selectedItems = useMemo(
    () => unreplenishedItems.filter((i) => selectedIds[i.purchaseId]),
    [unreplenishedItems, selectedIds],
  );

  const selectedTotal = useMemo(
    () => round2(selectedItems.reduce((sum, i) => sum + i.netCashOut, 0)),
    [selectedItems],
  );

  const manualAmount = round2(Math.max(0, parseFloat(manualAmountInput.replace(/,/g, '')) || 0));
  const baseReplenishAmount = selectedItems.length > 0 ? selectedTotal : manualAmount;
  const varianceAmt =
    varianceType === 'none' ? 0 : round2(Math.max(0, parseFloat(varianceInput.replace(/,/g, '')) || 0));
  const netCashDisbursed = round2(
    baseReplenishAmount + (varianceType === 'short' ? varianceAmt : 0) - (varianceType === 'over' ? varianceAmt : 0),
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleSelectAll = () => {
    const allChecked = filteredItems.length > 0 && filteredItems.every((i) => selectedIds[i.purchaseId]);
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const i of filteredItems) next[i.purchaseId] = !allChecked;
      return next;
    });
  };

  const resolveAccountRef = (name: string) => {
    const match = coaAccounts.find((a) => normalizeText(a.name) === normalizeText(name));
    return {
      accountId: match?.id || name,
      accountName: match?.name || name,
    };
  };

  const resolveCashCreditAccount = () => {
    if (paymentMethod === 'Cash') {
      const m = findCoaMatch(coaAccounts, [/cash\s+on\s+hand/i, /^cash$/i], 'Cash on Hand');
      return { accountId: m.id, accountName: m.name };
    }
    const bankTrim = bankName.trim();
    if (bankTrim) {
      const exactBank = coaAccounts.find(
        (a) => !a.hidden && /cash/i.test(a.name) && !/petty/i.test(a.name) && a.name.toLowerCase().includes(bankTrim.toLowerCase()),
      );
      if (exactBank) return { accountId: exactBank.id, accountName: exactBank.name };
    }
    const m = findCoaMatch(coaAccounts, [/cash\s+in\s+bank/i, /cash\s*-\s*bank/i, /^cash$/i], 'Cash in Bank');
    return { accountId: m.id, accountName: m.name };
  };

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (posting) return;
    setError('');

    if (baseReplenishAmount <= 0) {
      setError('Select at least one unreplenished Petty Cash expense or enter a fund establishment / top-up amount.');
      return;
    }

    if (varianceType === 'over' && varianceAmt > baseReplenishAmount + 0.01) {
      setError(`Cash Over (${peso(varianceAmt)}) cannot exceed the replenishment amount (${peso(baseReplenishAmount)}).`);
      return;
    }

    if (netCashDisbursed < -0.005) {
      setError('Net cash disbursed cannot be negative.');
      return;
    }

    setPosting(true);
    try {
      const dateStr = replenishDate || getLocalTodayIso();
      const parts = dateStr.split('-').map(Number);
      const datMonthYear =
        parts.length === 3 && parts[0] > 1900 && parts[1] >= 1 && parts[1] <= 12
          ? `${MONTHS[parts[1] - 1]} ${parts[0]}`
          : '';

      const pcfTag =
        selectedItems.length > 0
          ? `[PCF-REPLENISH:${selectedItems.map((i) => i.purchaseId).join(',')}]`
          : '';
      const uniquePcvs = Array.from(new Set(selectedItems.map((i) => i.pcvNo).filter(Boolean)));
      const pcvSummary = uniquePcvs.length > 0 ? ` — ${uniquePcvs.join(', ')}` : '';
      const modeLabel =
        selectedItems.length > 0
          ? `Petty Cash Replenishment (${selectedItems.length} ${selectedItems.length === 1 ? 'item' : 'items'}${pcvSummary})`
          : 'Petty Cash Fund Establishment / Top-Up';

      if (varianceAmt > 0) {
        if (!currentClientId) throw new Error('No active client selected.');

        const voucherId = `pcf_rep_jv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const refNo =
          checkNumber.trim() ||
          `PCF-${dateStr.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

        const lines: JournalVoucherLine[] = [
          {
            id: `${voucherId}_dr_pcf`,
            accountId: pettyCashAccount.id,
            accountName: pettyCashAccount.name,
            debit: baseReplenishAmount,
            credit: 0,
          },
        ];

        const varAcct = resolveAccountRef(varianceAccount || defaultVarianceAccount.name);
        if (varianceType === 'short') {
          lines.push({
            id: `${voucherId}_dr_short`,
            accountId: varAcct.accountId,
            accountName: varAcct.accountName,
            debit: varianceAmt,
            credit: 0,
          });
        } else if (varianceType === 'over') {
          lines.push({
            id: `${voucherId}_cr_over`,
            accountId: varAcct.accountId,
            accountName: varAcct.accountName,
            debit: 0,
            credit: varianceAmt,
          });
        }

        if (netCashDisbursed > 0.004) {
          const cashAcct = resolveCashCreditAccount();
          lines.push({
            id: `${voucherId}_cr_cash`,
            accountId: cashAcct.accountId,
            accountName: cashAcct.accountName,
            debit: 0,
            credit: netCashDisbursed,
          });
        }

        const memo = [
          `${modeLabel} (${paymentMethod}${bankName.trim() ? ` · ${bankName.trim()}` : ''})`,
          varianceType === 'short' ? `[Cash Short +${peso(varianceAmt)}]` : `[Cash Over -${peso(varianceAmt)}]`,
          notes.trim() ? `· ${notes.trim()}` : '',
          pcfTag,
        ]
          .filter(Boolean)
          .join(' ');

        const voucher: JournalVoucher = {
          id: voucherId,
          date: dateStr,
          reference: refNo,
          memo,
          lines,
          isRecurring: false,
        };

        await saveJournalVoucher(currentClientId, voucher, []);
        showToast(`${modeLabel} posted (${peso(netCashDisbursed)} net cash disbursed).`);
        onPosted?.(selectedItems.length || 1);
        onClose();
        return;
      }

      // Standard Replenishment / Fund Establishment (no Cash Short/Over):
      // Post via savePurchase (Other Payments -> CDJ + GL: DR Petty Cash Fund / CR Cash in Bank)
      const payId = `pcf_rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const details = [
        modeLabel,
        notes.trim() ? `· ${notes.trim()}` : '',
        pcfTag,
      ]
        .filter(Boolean)
        .join(' ');

      await savePurchase(payId, {
        id: payId,
        datMonthYear,
        date: dateStr,
        paymentMethod,
        bankName: bankName.trim() || undefined,
        checkNumber: checkNumber.trim() || undefined,
        invoiceNo: checkNumber.trim() || `PCF-${dateStr.replace(/-/g, '')}`,
        supplierName: 'Petty Cash Custodian',
        supplierAddress: '',
        supplierTin: '',
        amount: 0,
        vatType: 'non-vat',
        exemptAmount: baseReplenishAmount,
        zeroRatedAmount: 0,
        inputTax: 0,
        withholdingOption: 'w/o',
        atcCode: null,
        whtRate: null,
        whtAmount: 0,
        accountId: pettyCashAccount.id,
        accountTitle: pettyCashAccount.name,
        transactionDetails: details,
        entrySource: 'other-payments',
        otherPaymentEntries: [
          {
            accountId: pettyCashAccount.id,
            accountTitle: pettyCashAccount.name,
            amount: baseReplenishAmount,
          },
        ],
        isRecurring: false,
      });

      showToast(`${modeLabel} posted (${peso(baseReplenishAmount)}).`);
      onPosted?.(selectedItems.length || 1);
      onClose();
    } catch (err) {
      setError(`Unable to post Petty Cash replenishment: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPosting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Petty Cash Fund & Replenishment" size="xl">
      <form onSubmit={handlePost} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Fund Status KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {pettyCashAccount.name} (GL Balance)
            </div>
            <div className={`text-base font-black font-mono tabular-nums mt-0.5 ${pettyCashGlBalance < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-slate-100'}`}>
              {peso(pettyCashGlBalance)}
            </div>
          </div>
          <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Unreplenished PCVs ({unreplenishedItems.length})
            </div>
            <div className="text-base font-black font-mono tabular-nums text-amber-800 dark:text-amber-300 mt-0.5">
              {peso(round2(unreplenishedItems.reduce((s, i) => s + i.netCashOut, 0)))}
            </div>
          </div>
          <div className="rounded-xl border border-teal-200 dark:border-teal-800/60 bg-teal-50/70 dark:bg-teal-950/20 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-teal-700 dark:text-teal-400">
              Projected Balance After Replenishment
            </div>
            <div className="text-base font-black font-mono tabular-nums text-teal-800 dark:text-teal-300 mt-0.5">
              {peso(round2(pettyCashGlBalance + baseReplenishAmount))}
            </div>
          </div>
        </div>

        {/* Replenishment Payment Details */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="form-label">Replenishment Date</label>
            <input
              type="date"
              value={replenishDate}
              onChange={(e) => setReplenishDate(e.target.value)}
              className="form-input"
              required
            />
          </div>
          <div>
            <label className="form-label">Source Method</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as 'Check' | 'Cash' | 'E-payments')}
              className="form-input"
            >
              <option value="Check">Check</option>
              <option value="Cash">Cash</option>
              <option value="E-payments">E-payments / Bank Transfer</option>
            </select>
          </div>
          <div>
            <label className="form-label">Bank / Account</label>
            <input
              type="text"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="e.g. BDO, BPI"
              className="form-input"
            />
          </div>
          <div>
            <label className="form-label">Check / Voucher No.</label>
            <input
              type="text"
              value={checkNumber}
              onChange={(e) => setCheckNumber(e.target.value)}
              placeholder="e.g. CV-2026-019"
              className="form-input"
            />
          </div>
        </div>

        <div>
          <label className="form-label">Notes / Custodian Remarks (optional)</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Weekly petty cash replenishment — Custodian: Juan Dela Cruz"
            className="form-input"
          />
        </div>

        {/* Unreplenished Petty Cash Vouchers Table OR Establish / Top-Up Input */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
          <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <Coins className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span>Unreplenished Petty Cash Expenses ({unreplenishedItems.length})</span>
            </div>
            {unreplenishedItems.length > 0 && (
              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search PCV #, supplier, account..."
                  className="w-full pl-8 pr-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                />
              </div>
            )}
          </div>

          {unreplenishedItems.length === 0 ? (
            <div className="p-4 space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No unreplenished Petty Cash expenses found. To record a petty cash expense, select <strong>Petty Cash</strong> as the Payment Method in Purchases. Or enter an amount below to establish / top up your Petty Cash Fund now:
              </p>
              <div className="max-w-xs">
                <label className="form-label">Establish / Top-Up Petty Cash Fund (₱)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={manualAmountInput}
                  onChange={(e) => setManualAmountInput(e.target.value)}
                  placeholder="e.g. 10000.00"
                  className="form-input font-mono tabular-nums"
                />
              </div>
            </div>
          ) : (
            <div className="max-h-60 overflow-y-auto overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50/90 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-center w-9">
                      <input
                        type="checkbox"
                        checked={filteredItems.length > 0 && filteredItems.every((i) => selectedIds[i.purchaseId])}
                        onChange={toggleSelectAll}
                        className="rounded border-slate-300"
                      />
                    </th>
                    <th className="px-3 py-2 text-left">Date</th>
                    <th className="px-3 py-2 text-left">PCV #</th>
                    <th className="px-3 py-2 text-left">Supplier / Payee</th>
                    <th className="px-3 py-2 text-left">Inv / OR #</th>
                    <th className="px-3 py-2 text-left">Expense Account</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredItems.map((item) => {
                    const checked = Boolean(selectedIds[item.purchaseId]);
                    return (
                      <tr
                        key={item.purchaseId}
                        className={`transition-colors ${
                          checked ? 'bg-teal-50/60 dark:bg-teal-950/20' : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelect(item.purchaseId)}
                            className="rounded border-slate-300 cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {item.date || '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {item.pcvNo ? (
                            <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300">
                              {item.pcvNo}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400 italic">Unassigned</span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[180px]" title={item.payee}>
                          {item.payee}
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">
                          {item.reference || '—'}
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300 truncate max-w-[200px]" title={item.accountTitle}>
                          {item.accountTitle}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {peso(item.netCashOut)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Optional Cash Short / Over */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 bg-slate-50/60 dark:bg-slate-900/40 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Cash Short / Over Variance (Optional)
            </span>
            <div className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-800 p-0.5 border border-slate-200 dark:border-slate-700 text-[11px]">
              <button
                type="button"
                onClick={() => setVarianceType('none')}
                className={`px-2.5 py-0.5 rounded font-semibold cursor-pointer ${
                  varianceType === 'none'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                None
              </button>
              <button
                type="button"
                onClick={() => setVarianceType('short')}
                className={`px-2.5 py-0.5 rounded font-semibold cursor-pointer ${
                  varianceType === 'short'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                Cash Short (+ Cash)
              </button>
              <button
                type="button"
                onClick={() => setVarianceType('over')}
                className={`px-2.5 py-0.5 rounded font-semibold cursor-pointer ${
                  varianceType === 'over'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                Cash Over (− Cash)
              </button>
            </div>
          </div>

          {varianceType !== 'none' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="form-label">
                  {varianceType === 'short' ? 'Shortage Amount (DR)' : 'Overage Amount (CR)'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={varianceInput}
                  onChange={(e) => setVarianceInput(e.target.value)}
                  placeholder="0.00"
                  className="form-input font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="form-label">Variance Account</label>
                <select
                  value={varianceAccount}
                  onChange={(e) => setVarianceAccount(e.target.value)}
                  className="form-input"
                >
                  {!visibleCoaOptions.some((a) => normalizeText(a.name) === normalizeText(varianceAccount)) && (
                    <option value={varianceAccount}>{varianceAccount}</option>
                  )}
                  {visibleCoaOptions.map((a) => (
                    <option key={`var-${a.id}`} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Accounting Preview + Action Footer */}
        <div className="rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5 max-w-xl">
            <div className="font-bold text-slate-800 dark:text-slate-100">
              Auto-Posted Entry (CDJ / GL): DR {pettyCashAccount.name} ({peso(baseReplenishAmount)})
              {varianceType === 'short' && varianceAmt > 0 ? ` + DR ${varianceAccount} (${peso(varianceAmt)})` : ''}
              {' / '}
              {varianceType === 'over' && varianceAmt > 0 ? `CR ${varianceAccount} (${peso(varianceAmt)}) + ` : ''}
              CR {paymentMethod === 'Cash' ? 'Cash' : bankName.trim() || 'Cash in Bank'} ({peso(Math.max(0, netCashDisbursed))})
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Individual Petty Cash expenses credit {pettyCashAccount.name}; replenishing restores the fund and records the bank/check disbursement in CDJ.
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] uppercase tracking-wider font-bold text-slate-500 dark:text-slate-400">
              Net Replenishment Cash
            </div>
            <div className="text-lg font-black font-mono tabular-nums text-teal-700 dark:text-teal-400">
              {peso(Math.max(0, netCashDisbursed))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={posting}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Cancel
          </button>
          <button
            type="submit"
            disabled={posting || baseReplenishAmount <= 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white shadow-sm disabled:opacity-40 cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {posting
              ? 'Posting...'
              : selectedItems.length > 0
                ? 'Post Replenishment'
                : 'Establish / Top Up Fund'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
