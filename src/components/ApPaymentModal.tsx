import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Search } from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAccounting } from '../context/AccountingContext';
import { getCoaAccounts } from '../lib/accountingBalances';
import { getLocalTodayIso, MONTHS } from '../lib/utils';
import type { Purchase } from '../types';

export interface ApPaymentModalProps {
  open: boolean;
  onClose: () => void;
  initialBillId?: string | number | null;
  onPosted?: (count: number) => void;
}

interface OpenApBill {
  bill: Purchase;
  billId: string;
  grossAmount: number;
  netPayable: number;
  paidAmount: number;
  remaining: number;
}

const round2 = (n: number) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const peso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const isApAccountTitle = (title?: string | null) =>
  /accounts?\s*payable/i.test(String(title || ''));

const purchaseGross = (p: Purchase) =>
  round2(
    (Number(p.amount) || 0) +
      (Number(p.inputTax) || 0) +
      (Number(p.exemptAmount) || 0) +
      (Number(p.zeroRatedAmount) || 0),
  );

export function computeOpenApBills(purchases: Purchase[]): OpenApBill[] {
  const active = (purchases || []).filter((p) => !(p as any).isVoided && !(p as any).is_voided);
  const apBills = active.filter(
    (p) => String(p.paymentMethod || '').trim().toLowerCase() === 'on account',
  );
  const apPayments = active.filter(
    (p) =>
      String(p.paymentMethod || '').trim().toLowerCase() !== 'on account' &&
      (isApAccountTitle(p.accountTitle) ||
        (Array.isArray(p.otherPaymentEntries) && p.otherPaymentEntries.some((e) => isApAccountTitle(e.accountTitle)))),
  );

  // Sum prior AP payments matched by parentPurchaseId first, or by supplier + invoiceNo
  const paidByBillId = new Map<string, number>();
  const paidBySupplierInv = new Map<string, number>();

  for (const pay of apPayments) {
    const payAmt = purchaseGross(pay);
    if (payAmt <= 0) continue;
    const parentId = pay.parentPurchaseId ? String(pay.parentPurchaseId) : '';
    if (parentId) {
      paidByBillId.set(parentId, round2((paidByBillId.get(parentId) || 0) + payAmt));
      continue;
    }
    const supKey = String(pay.supplierName || '').trim().toLowerCase();
    const invKey = String(pay.invoiceNo || '').trim().toLowerCase();
    if (supKey && invKey) {
      const key = `${supKey}::${invKey}`;
      paidBySupplierInv.set(key, round2((paidBySupplierInv.get(key) || 0) + payAmt));
    }
  }

  const results: OpenApBill[] = [];
  for (const bill of apBills) {
    const billId = String(bill.id);
    const grossAmount = purchaseGross(bill);
    const wht = Number(bill.whtAmount || 0);
    const netPayable = round2(Math.max(0, grossAmount - (bill.withholdingOption === 'with' ? wht : 0)));
    const supKey = String(bill.supplierName || '').trim().toLowerCase();
    const invKey = String(bill.invoiceNo || '').trim().toLowerCase();
    const matchedPaid =
      (paidByBillId.get(billId) || 0) +
      (supKey && invKey ? paidBySupplierInv.get(`${supKey}::${invKey}`) || 0 : 0);
    const paidAmount = round2(Math.min(netPayable, matchedPaid));
    const remaining = round2(Math.max(0, netPayable - paidAmount));
    if (remaining > 0.004) {
      results.push({ bill, billId, grossAmount, netPayable, paidAmount, remaining });
    }
  }

  return results.sort((a, b) => String(a.bill.date || '').localeCompare(String(b.bill.date || '')));
}

export function ApPaymentModal({ open, onClose, initialBillId = null, onPosted }: ApPaymentModalProps) {
  const { currentClient, savePurchase, showToast } = useAccounting();

  const [paymentDate, setPaymentDate] = useState(getLocalTodayIso());
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'Check' | 'E-payments'>('Check');
  const [bankName, setBankName] = useState('');
  const [checkNumber, setCheckNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [payAmounts, setPayAmounts] = useState<Record<string, string>>({});
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');

  const openBills = useMemo(
    () => computeOpenApBills(currentClient?.purchases || []),
    [currentClient?.purchases],
  );

  const apAccount = useMemo(() => {
    const coa = currentClient ? getCoaAccounts(currentClient) : [];
    const exact = coa.find((a) => !a.isHeader && /^accounts?\s*payable$/i.test(String(a.name || '').trim()));
    if (exact) return { id: String(exact.id), title: exact.name };
    const partial = coa.find((a) => !a.isHeader && /accounts?\s*payable/i.test(String(a.name || '')));
    if (partial) return { id: String(partial.id), title: partial.name };
    return { id: undefined, title: 'Accounts Payable' };
  }, [currentClient]);

  useEffect(() => {
    if (!open) return;
    setError('');
    setPaymentDate(getLocalTodayIso());
    setBankName('');
    setCheckNumber('');
    setNotes('');
    setSupplierFilter('');

    const initAmounts: Record<string, string> = {};
    for (const item of openBills) {
      initAmounts[item.billId] = item.remaining.toFixed(2);
    }
    setPayAmounts(initAmounts);

    if (initialBillId != null) {
      const target = openBills.find((b) => b.billId === String(initialBillId));
      setSelectedIds(target ? new Set([target.billId]) : new Set());
    } else {
      setSelectedIds(new Set());
    }
  }, [open, initialBillId, openBills]);

  const visibleBills = useMemo(() => {
    const q = supplierFilter.trim().toLowerCase();
    if (!q) return openBills;
    return openBills.filter(
      (item) =>
        String(item.bill.supplierName || '').toLowerCase().includes(q) ||
        String(item.bill.invoiceNo || '').toLowerCase().includes(q),
    );
  }, [openBills, supplierFilter]);

  const toggleBill = (billId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(billId)) next.delete(billId);
      else next.add(billId);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => openBills.filter((b) => selectedIds.has(b.billId)),
    [openBills, selectedIds],
  );

  const totalToPay = useMemo(
    () =>
      round2(
        selectedItems.reduce((sum, item) => {
          const val = parseFloat(String(payAmounts[item.billId] ?? item.remaining).replace(/,/g, '')) || 0;
          return sum + Math.max(0, val);
        }, 0),
      ),
    [selectedItems, payAmounts],
  );

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (posting || selectedItems.length === 0) return;
    setError('');

    // Validate amounts
    for (const item of selectedItems) {
      const val = round2(parseFloat(String(payAmounts[item.billId] ?? '').replace(/,/g, '')) || 0);
      if (val <= 0) {
        setError(`Enter a valid payment amount greater than ₱0.00 for ${item.bill.supplierName} (${item.bill.invoiceNo || item.billId}).`);
        return;
      }
      if (val > item.remaining + 0.01) {
        setError(`Payment amount (${peso(val)}) exceeds remaining balance (${peso(item.remaining)}) for ${item.bill.supplierName}.`);
        return;
      }
    }

    setPosting(true);
    try {
      const dateStr = paymentDate || getLocalTodayIso();
      const parts = dateStr.split('-').map(Number);
      const datMonthYear =
        parts.length === 3 && parts[0] > 1900 && parts[1] >= 1 && parts[1] <= 12
          ? `${MONTHS[parts[1] - 1]} ${parts[0]}`
          : '';

      let postedCount = 0;
      for (const item of selectedItems) {
        const payAmt = round2(parseFloat(String(payAmounts[item.billId] ?? item.remaining).replace(/,/g, '')) || 0);
        const payId = `ap_pay_${Date.now().toString(36)}_${postedCount}_${Math.random().toString(36).slice(2, 6)}`;
        const refNote = [
          `AP Payment for ${item.bill.invoiceNo ? `Invoice #${item.bill.invoiceNo}` : 'A/P Bill'}`,
          payAmt < item.remaining - 0.01 ? '(Partial)' : '(Full)',
          notes.trim() ? `· ${notes.trim()}` : '',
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
          invoiceNo: item.bill.invoiceNo || '',
          supplierName: item.bill.supplierName || '',
          supplierAddress: item.bill.supplierAddress || '',
          supplierTin: item.bill.supplierTin || '',
          amount: 0,
          vatType: 'non-vat',
          exemptAmount: payAmt,
          zeroRatedAmount: 0,
          inputTax: 0,
          withholdingOption: 'w/o',
          atcCode: null,
          whtRate: null,
          whtAmount: 0,
          accountId: apAccount.id,
          accountTitle: apAccount.title,
          transactionDetails: refNote,
          entrySource: 'other-payments',
          parentPurchaseId: item.billId,
          otherPaymentEntries: [
            {
              accountId: apAccount.id,
              accountTitle: apAccount.title,
              amount: payAmt,
            },
          ],
          isRecurring: false,
        });
        postedCount++;
      }

      showToast(`Posted ${postedCount} AP Payment${postedCount === 1 ? '' : 's'} totaling ${peso(totalToPay)}.`);
      onPosted?.(postedCount);
      onClose();
    } catch (err) {
      setError(`Unable to post AP Payment: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPosting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="AP Payment (Settle Open Accounts Payable)" maxWidth="max-w-4xl">
      <form onSubmit={handlePost} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="form-label">Payment Date</label>
            <input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              className="form-input"
              required
            />
          </div>
          <div>
            <label className="form-label">Payment Method</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as 'Cash' | 'Check' | 'E-payments')}
              className="form-input"
            >
              <option value="Cash">Cash</option>
              <option value="Check">Check</option>
              <option value="E-payments">E-payments / Bank Transfer</option>
            </select>
          </div>
          <div>
            <label className="form-label">Bank Name</label>
            <input
              type="text"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder={paymentMethod === 'Cash' ? 'Optional' : 'e.g. BDO / BPI'}
              className="form-input"
            />
          </div>
          <div>
            <label className="form-label">Check / Ref #</label>
            <input
              type="text"
              value={checkNumber}
              onChange={(e) => setCheckNumber(e.target.value)}
              placeholder="Check or Transfer Ref"
              className="form-input font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              placeholder="Filter supplier or invoice #..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Posts <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">Dr {apAccount.title} / Cr {paymentMethod}</span> to GL &amp; CDJ
          </div>
        </div>

        <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 sticky top-0 text-[10px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3 py-2 w-8"></th>
                <th className="px-2 py-2">Date</th>
                <th className="px-2 py-2">Invoice #</th>
                <th className="px-2 py-2">Supplier</th>
                <th className="px-2 py-2 text-right">Net A/P</th>
                <th className="px-2 py-2 text-right">Paid</th>
                <th className="px-2 py-2 text-right">Balance</th>
                <th className="px-2 py-2 text-right w-32">Pay Now (₱)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visibleBills.map((item) => {
                const checked = selectedIds.has(item.billId);
                return (
                  <tr
                    key={item.billId}
                    className={checked ? 'bg-emerald-50/50 dark:bg-emerald-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}
                  >
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBill(item.billId)}
                        className="accent-emerald-600"
                      />
                    </td>
                    <td className="px-2 py-2 font-mono text-[11px] whitespace-nowrap">{item.bill.date}</td>
                    <td className="px-2 py-2 font-mono font-semibold whitespace-nowrap">{item.bill.invoiceNo || '—'}</td>
                    <td className="px-2 py-2 max-w-[180px] truncate" title={item.bill.supplierName}>{item.bill.supplierName}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums">{peso(item.netPayable)}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-500">{item.paidAmount > 0 ? peso(item.paidAmount) : '—'}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums font-bold text-amber-700 dark:text-amber-300">{peso(item.remaining)}</td>
                    <td className="px-2 py-1.5 text-right">
                      <input
                        type="number"
                        min="0.01"
                        max={item.remaining}
                        step="0.01"
                        disabled={!checked}
                        value={payAmounts[item.billId] ?? item.remaining.toFixed(2)}
                        onChange={(e) => setPayAmounts((prev) => ({ ...prev, [item.billId]: e.target.value }))}
                        className="form-input text-xs py-1 px-2 text-right font-mono w-28 disabled:opacity-40"
                      />
                    </td>
                  </tr>
                );
              })}
              {visibleBills.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-8 text-slate-500 dark:text-slate-400">
                    No open On Account (A/P) bills found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
          <div>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional payment memo / notes..."
              className="form-input text-xs"
            />
          </div>
          <div className="flex items-center justify-end gap-3 text-xs font-mono">
            <span>Selected: <strong>{selectedItems.length}</strong> bill{selectedItems.length === 1 ? '' : 's'}</span>
            <span className="text-sm font-black text-emerald-700 dark:text-emerald-400">
              Total AP Payment: {peso(totalToPay)}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" /> Cancel
          </button>
          <button
            type="submit"
            disabled={posting || selectedItems.length === 0 || totalToPay <= 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {posting ? 'Posting…' : `Post AP Payment (${peso(totalToPay)})`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
