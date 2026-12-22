import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Search, ChevronDown, ChevronUp } from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAccounting } from '../context/AccountingContext';
import { entryDateKey, getAccountBalances, getCoaAccounts } from '../lib/accountingBalances';
import { getLocalTodayIso, MONTHS } from '../lib/utils';
import type { Client, CoaAccount, JournalVoucher, JournalVoucherLine, Purchase } from '../types';

export interface ApPaymentModalProps {
  open: boolean;
  onClose: () => void;
  initialBillId?: string | number | null;
  onPosted?: (count: number) => void;
}

export interface OpenApBill {
  source: 'purchase' | 'gl';
  billId: string;
  date: string;
  reference: string;
  payee: string;
  supplierAddress?: string;
  supplierTin?: string;
  payableAccountId?: string;
  payableAccountTitle: string;
  grossAmount: number;
  netPayable: number;
  paidAmount: number;
  remaining: number;
  bill?: Purchase;
}

const round2 = (n: number) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const peso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const normalizeText = (v?: string | null) => String(v || '').trim().toLowerCase();

const isApAccountTitle = (title?: string | null) =>
  /accounts?\s*payable/i.test(String(title || ''));

const isGlPayableAccount = (account: CoaAccount): boolean => {
  const title = String(account.name || '').trim();
  const typeNorm = normalizeText(account.type);

  // Exclude unearned/deferred revenue unless explicitly labeled Payable
  if (/(unearned|deferred)\s+(revenue|income)/i.test(title) && !/payable/i.test(title)) {
    return false;
  }

  if (typeNorm.includes('liability')) {
    return true;
  }

  return /\b(payable|payables|accrued|due\s+to|advances?\s+from|withholding|sss|philhealth|pag-?ibig|loans?\s+payable|notes?\s+payable)\b/i.test(
    title,
  );
};

const purchaseGross = (p: Purchase) =>
  round2(
    (Number(p.amount) || 0) +
      (Number(p.inputTax) || 0) +
      (Number(p.exemptAmount) || 0) +
      (Number(p.zeroRatedAmount) || 0),
  );

// Parse compound AP settlement tags embedded in JV memos for Purchase bills:
// [AP-SETTLE:purchase:<billId>:<amount>]
const extractPurchaseSettleTags = (memo?: string | null): Array<{ id: string; amount: number }> => {
  const text = String(memo || '');
  const results: Array<{ id: string; amount: number }> = [];
  const purchaseRe = /\[AP-SETTLE:purchase:([^:\]]+):([0-9.]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = purchaseRe.exec(text)) !== null) {
    const amt = round2(parseFloat(m[2]) || 0);
    if (amt > 0) results.push({ id: m[1], amount: amt });
  }
  return results;
};

export function computeOpenApBills(clientOrPurchases: Client | Purchase[] | null | undefined): OpenApBill[] {
  if (!clientOrPurchases) return [];
  const isClient = !Array.isArray(clientOrPurchases);
  const client = isClient ? clientOrPurchases : null;
  const purchases = isClient ? clientOrPurchases.purchases || [] : clientOrPurchases;
  const journalVouchers = client?.journalVouchers || [];
  const coaAccounts = client ? getCoaAccounts(client, { includeHidden: true }) : [];

  const activePurchases = purchases.filter((p) => !(p as any).isVoided && !(p as any).is_voided);
  const apBills = activePurchases.filter((p) => normalizeText(p.paymentMethod) === 'on account');
  const nonCreditPurchases = activePurchases.filter((p) => normalizeText(p.paymentMethod) !== 'on account');

  const defaultApCoa = coaAccounts.find((a) => isApAccountTitle(a.name));
  const defaultApTitle = defaultApCoa?.name || 'Accounts Payable';
  const defaultApId = defaultApCoa?.id;

  // 1. Track prior settlements against Purchase On Account (A/P) bills
  const paidByBillId = new Map<string, number>();
  const paidBySupplierInv = new Map<string, number>();

  for (const pay of nonCreditPurchases) {
    const payAmt = purchaseGross(pay);
    if (payAmt <= 0) continue;

    const parentId = pay.parentPurchaseId ? String(pay.parentPurchaseId) : '';
    if (parentId) {
      paidByBillId.set(parentId, round2((paidByBillId.get(parentId) || 0) + payAmt));
      continue;
    }

    const isApPay =
      isApAccountTitle(pay.accountTitle) ||
      (Array.isArray(pay.otherPaymentEntries) && pay.otherPaymentEntries.some((e) => isApAccountTitle(e.accountTitle)));
    const supKey = normalizeText(pay.supplierName);
    const invKey = normalizeText(pay.invoiceNo);
    if (isApPay && supKey && invKey) {
      const key = `${supKey}::${invKey}`;
      paidBySupplierInv.set(key, round2((paidBySupplierInv.get(key) || 0) + payAmt));
    }
  }

  // Also include compound AP settlements posted via Journal Voucher (with Discount/Interest/Bank Charges/Penalties)
  const activeJvs = journalVouchers.filter((jv) => !jv.isVoided && !(jv as any).is_voided);
  for (const jv of activeJvs) {
    for (const tag of extractPurchaseSettleTags(jv.memo)) {
      paidByBillId.set(tag.id, round2((paidByBillId.get(tag.id) || 0) + tag.amount));
    }
  }

  const purchaseResults: OpenApBill[] = [];
  let totalOpenPurchaseAp = 0;

  // 2. Open Purchase On Account (A/P) bills (bill-by-bill supplier tracking)
  for (const bill of apBills) {
    const billId = String(bill.id);
    const grossAmount = purchaseGross(bill);
    const wht = Number(bill.whtAmount || 0);
    const netPayable = round2(Math.max(0, grossAmount - (bill.withholdingOption === 'with' ? wht : 0)));
    const supKey = normalizeText(bill.supplierName);
    const invKey = normalizeText(bill.invoiceNo);
    const matchedPaid =
      (paidByBillId.get(billId) || 0) +
      (supKey && invKey ? paidBySupplierInv.get(`${supKey}::${invKey}`) || 0 : 0);
    const paidAmount = round2(Math.min(netPayable, matchedPaid));
    const remaining = round2(Math.max(0, netPayable - paidAmount));
    if (remaining > 0.004) {
      totalOpenPurchaseAp = round2(totalOpenPurchaseAp + remaining);
      purchaseResults.push({
        source: 'purchase',
        billId,
        date: String(bill.date || ''),
        reference: String(bill.invoiceNo || ''),
        payee: String(bill.supplierName || 'Unnamed Supplier'),
        supplierAddress: bill.supplierAddress || '',
        supplierTin: bill.supplierTin || '',
        payableAccountId: defaultApId,
        payableAccountTitle: defaultApTitle,
        grossAmount,
        netPayable,
        paidAmount,
        remaining,
        bill,
      });
    }
  }

  // 3. General Ledger Payables (live credit balances from getAccountBalances)
  const glResults: OpenApBill[] = [];
  if (client) {
    const glBalances = getAccountBalances(client);
    const glAccountsList = client.glAccounts || [];

    for (const row of glBalances) {
      if (!isGlPayableAccount(row.account)) continue;
      // In accountingBalances.ts: balance = debit - credit, so credit balance = credit - debit
      const glCreditBalance = round2(row.credit - row.debit);
      if (glCreditBalance <= 0.004) continue;

      const isApAcct = isApAccountTitle(row.account.name);
      // Avoid double-counting Accounts Payable already represented by individual open Purchase A/P bills.
      // Any remaining GL balance (from Opening Balance, JV, Payroll, or manual GL entries) is shown here.
      const effectiveRemaining = isApAcct
        ? round2(Math.max(0, glCreditBalance - totalOpenPurchaseAp))
        : glCreditBalance;
      if (effectiveRemaining <= 0.004) continue;

      const glAcct = glAccountsList.find((g) => g.accountId === row.account.id || g.id === row.account.id);
      let latestCreditDate = '';
      if (glAcct?.entries && glAcct.entries.length > 0) {
        for (const entry of glAcct.entries) {
          if (Number(entry.credit || 0) > 0) {
            const d = entryDateKey(entry);
            if (d && d > latestCreditDate) latestCreditDate = d;
          }
        }
      }

      const acctCode = (row.account as any).code || row.account.id;
      glResults.push({
        source: 'gl',
        billId: `gl:${row.account.id}`,
        date: latestCreditDate || 'GL Balance',
        reference: String(acctCode || ''),
        payee: isApAcct ? `${row.account.name} (GL Unlinked)` : row.account.name,
        payableAccountId: row.account.id,
        payableAccountTitle: row.account.name,
        grossAmount: isApAcct ? effectiveRemaining : round2(row.credit),
        netPayable: isApAcct ? effectiveRemaining : round2(row.credit),
        paidAmount: isApAcct ? 0 : round2(row.debit),
        remaining: effectiveRemaining,
      });
    }
  }

  purchaseResults.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  glResults.sort((a, b) => String(a.payableAccountTitle || '').localeCompare(String(b.payableAccountTitle || '')));

  return [...purchaseResults, ...glResults];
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

export function ApPaymentModal({ open, onClose, initialBillId = null, onPosted }: ApPaymentModalProps) {
  const { currentClient, currentClientId, savePurchase, saveJournalVoucher, showToast } = useAccounting();

  const [paymentDate, setPaymentDate] = useState(getLocalTodayIso());
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'Check' | 'E-payments'>('Check');
  const [bankName, setBankName] = useState('');
  const [checkNumber, setCheckNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'purchase' | 'gl'>('all');
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [payAmounts, setPayAmounts] = useState<Record<string, string>>({});

  // Optional Settlement Adjustments
  const [showAdjustments, setShowAdjustments] = useState(false);
  const [discountInput, setDiscountInput] = useState('');
  const [discountAccount, setDiscountAccount] = useState('');
  const [interestInput, setInterestInput] = useState('');
  const [interestAccount, setInterestAccount] = useState('');
  const [bankChargesInput, setBankChargesInput] = useState('');
  const [bankChargesAccount, setBankChargesAccount] = useState('');
  const [penaltiesInput, setPenaltiesInput] = useState('');
  const [penaltiesAccount, setPenaltiesAccount] = useState('');

  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');

  const coaAccounts = useMemo(
    () => (currentClient ? getCoaAccounts(currentClient) : []),
    [currentClient],
  );

  const openBills = useMemo(
    () => computeOpenApBills(currentClient),
    [currentClient],
  );

  const purchaseOpenCount = useMemo(
    () => openBills.filter((b) => b.source === 'purchase').length,
    [openBills],
  );
  const glOpenCount = useMemo(
    () => openBills.filter((b) => b.source === 'gl').length,
    [openBills],
  );

  const defaultApAccount = useMemo(() => {
    const match = coaAccounts.find((a) => isApAccountTitle(a.name));
    return {
      id: match?.id || undefined,
      title: match?.name || 'Accounts Payable',
    };
  }, [coaAccounts]);

  const defaultAdjAccounts = useMemo(
    () => ({
      discount: findCoaMatch(
        coaAccounts,
        [/purchase\s*discount/i, /early\s*payment\s*discount/i, /discount\s*earned/i, /other\s*income/i],
        'Purchase Discounts',
      ),
      interest: findCoaMatch(
        coaAccounts,
        [/interest\s*expense/i, /finance\s*cost/i, /interest/i],
        'Interest Expense',
      ),
      bankCharges: findCoaMatch(
        coaAccounts,
        [/bank\s*charges?/i, /bank\s*fees?/i, /bank\s*service/i],
        'Bank Charges',
      ),
      penalties: findCoaMatch(
        coaAccounts,
        [/penalt/i, /surcharge/i, /fines/i, /late\s*fee/i, /miscellaneous\s*expense/i],
        'Penalties and Surcharges',
      ),
    }),
    [coaAccounts],
  );

  const visibleCoaOptions = useMemo(
    () => coaAccounts.filter((a) => !a.hidden).map((a) => ({ id: a.id, name: a.name })),
    [coaAccounts],
  );

  // Reset form when modal opens
  useEffect(() => {
    if (!open) return;
    setPaymentDate(getLocalTodayIso());
    setPaymentMethod('Check');
    setBankName('');
    setCheckNumber('');
    setNotes('');
    setSearch('');
    setSourceFilter('all');
    setShowAdjustments(false);
    setDiscountInput('');
    setDiscountAccount(defaultAdjAccounts.discount.name);
    setInterestInput('');
    setInterestAccount(defaultAdjAccounts.interest.name);
    setBankChargesInput('');
    setBankChargesAccount(defaultAdjAccounts.bankCharges.name);
    setPenaltiesInput('');
    setPenaltiesAccount(defaultAdjAccounts.penalties.name);
    setError('');

    const initSelected: Record<string, boolean> = {};
    const initAmounts: Record<string, string> = {};
    for (const item of openBills) {
      initAmounts[item.billId] = item.remaining.toFixed(2);
      if (initialBillId != null && String(initialBillId) === item.billId) {
        initSelected[item.billId] = true;
      }
    }
    setSelectedIds(initSelected);
    setPayAmounts(initAmounts);
  }, [open, initialBillId, openBills, defaultAdjAccounts]);

  const filteredBills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return openBills.filter((b) => {
      if (sourceFilter !== 'all' && b.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        b.payee.toLowerCase().includes(q) ||
        b.reference.toLowerCase().includes(q) ||
        b.payableAccountTitle.toLowerCase().includes(q) ||
        b.date.toLowerCase().includes(q)
      );
    });
  }, [openBills, search, sourceFilter]);

  const selectedItems = useMemo(
    () => openBills.filter((b) => selectedIds[b.billId]),
    [openBills, selectedIds],
  );

  const totalPayableSettled = useMemo(
    () =>
      round2(
        selectedItems.reduce((sum, item) => {
          const val = parseFloat(String(payAmounts[item.billId] ?? item.remaining).replace(/,/g, '')) || 0;
          return sum + Math.max(0, val);
        }, 0),
      ),
    [selectedItems, payAmounts],
  );

  const discountAmt = round2(Math.max(0, parseFloat(discountInput.replace(/,/g, '')) || 0));
  const interestAmt = round2(Math.max(0, parseFloat(interestInput.replace(/,/g, '')) || 0));
  const bankChargesAmt = round2(Math.max(0, parseFloat(bankChargesInput.replace(/,/g, '')) || 0));
  const penaltiesAmt = round2(Math.max(0, parseFloat(penaltiesInput.replace(/,/g, '')) || 0));
  const hasAdjustments = discountAmt > 0 || interestAmt > 0 || bankChargesAmt > 0 || penaltiesAmt > 0;
  const netCashOutflow = round2(totalPayableSettled - discountAmt + interestAmt + bankChargesAmt + penaltiesAmt);

  const toggleSelect = (billId: string) => {
    setSelectedIds((prev) => ({ ...prev, [billId]: !prev[billId] }));
  };

  const toggleSelectAllFiltered = () => {
    const allChecked = filteredBills.length > 0 && filteredBills.every((b) => selectedIds[b.billId]);
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const b of filteredBills) {
        next[b.billId] = !allChecked;
      }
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
      const m = findCoaMatch(coaAccounts, [/cash\s+on\s+hand/i, /petty\s+cash/i, /^cash$/i], 'Cash on Hand');
      return { accountId: m.id, accountName: m.name };
    }
    const bankTrim = bankName.trim();
    if (bankTrim) {
      const exactBank = coaAccounts.find(
        (a) => !a.hidden && /cash/i.test(a.name) && a.name.toLowerCase().includes(bankTrim.toLowerCase()),
      );
      if (exactBank) return { accountId: exactBank.id, accountName: exactBank.name };
    }
    const m = findCoaMatch(coaAccounts, [/cash\s+in\s+bank/i, /cash\s*-\s*bank/i, /cash/i], 'Cash in Bank');
    return { accountId: m.id, accountName: m.name };
  };

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (posting || selectedItems.length === 0) return;
    setError('');

    // Validate amounts
    for (const item of selectedItems) {
      const val = round2(parseFloat(String(payAmounts[item.billId] ?? '').replace(/,/g, '')) || 0);
      if (val <= 0) {
        setError(`Enter a valid payment amount greater than ₱0.00 for ${item.payee} (${item.reference || item.billId}).`);
        return;
      }
      if (val > item.remaining + 0.01) {
        setError(`Payment amount (${peso(val)}) exceeds remaining balance (${peso(item.remaining)}) for ${item.payee}.`);
        return;
      }
    }

    if (discountAmt > totalPayableSettled + 0.01) {
      setError(`Discount (${peso(discountAmt)}) cannot exceed total payable being settled (${peso(totalPayableSettled)}).`);
      return;
    }

    if (netCashOutflow < -0.005) {
      setError('Net cash outflow cannot be negative. Check your discount amount.');
      return;
    }

    setPosting(true);
    try {
      const dateStr = paymentDate || getLocalTodayIso();
      const parts = dateStr.split('-').map(Number);
      const datMonthYear =
        parts.length === 3 && parts[0] > 1900 && parts[1] >= 1 && parts[1] <= 12
          ? `${MONTHS[parts[1] - 1]} ${parts[0]}`
          : '';

      if (hasAdjustments) {
        // Post as a single balanced compound Cash Payment Voucher so Discount (CR) and
        // Interest/Bank Charges/Penalties (DR) post cleanly to CDJ + GL + Trial Balance.
        if (!currentClientId) {
          throw new Error('No active client selected.');
        }

        const voucherId = `ap_pay_jv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const refNo =
          checkNumber.trim() ||
          `APPAY-${dateStr.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

        const lines: JournalVoucherLine[] = [];
        const settleTags: string[] = [];
        const refSummaries: string[] = [];

        selectedItems.forEach((item, idx) => {
          const payAmt = round2(parseFloat(String(payAmounts[item.billId] ?? item.remaining).replace(/,/g, '')) || 0);
          const debitAcctId = item.payableAccountId || defaultApAccount.id || item.payableAccountTitle;
          const debitAcctTitle = item.payableAccountTitle || defaultApAccount.title;
          lines.push({
            id: `${voucherId}_dr_ap_${idx}`,
            accountId: debitAcctId,
            accountName: debitAcctTitle,
            debit: payAmt,
            credit: 0,
          });
          if (item.source === 'purchase') {
            settleTags.push(`[AP-SETTLE:purchase:${item.billId}:${payAmt.toFixed(2)}]`);
          }
          refSummaries.push(`${item.payee}${item.reference ? ` (${item.reference})` : ''}`);
        });

        if (interestAmt > 0) {
          const acct = resolveAccountRef(interestAccount || defaultAdjAccounts.interest.name);
          lines.push({
            id: `${voucherId}_dr_int`,
            accountId: acct.accountId,
            accountName: acct.accountName,
            debit: interestAmt,
            credit: 0,
          });
        }

        if (bankChargesAmt > 0) {
          const acct = resolveAccountRef(bankChargesAccount || defaultAdjAccounts.bankCharges.name);
          lines.push({
            id: `${voucherId}_dr_bank`,
            accountId: acct.accountId,
            accountName: acct.accountName,
            debit: bankChargesAmt,
            credit: 0,
          });
        }

        if (penaltiesAmt > 0) {
          const acct = resolveAccountRef(penaltiesAccount || defaultAdjAccounts.penalties.name);
          lines.push({
            id: `${voucherId}_dr_pen`,
            accountId: acct.accountId,
            accountName: acct.accountName,
            debit: penaltiesAmt,
            credit: 0,
          });
        }

        if (discountAmt > 0) {
          const acct = resolveAccountRef(discountAccount || defaultAdjAccounts.discount.name);
          lines.push({
            id: `${voucherId}_cr_disc`,
            accountId: acct.accountId,
            accountName: acct.accountName,
            debit: 0,
            credit: discountAmt,
          });
        }

        if (netCashOutflow > 0.004) {
          const cashAcct = resolveCashCreditAccount();
          lines.push({
            id: `${voucherId}_cr_cash`,
            accountId: cashAcct.accountId,
            accountName: cashAcct.accountName,
            debit: 0,
            credit: netCashOutflow,
          });
        }

        const adjParts = [
          discountAmt > 0 ? `Discount -${peso(discountAmt)}` : '',
          interestAmt > 0 ? `Interest +${peso(interestAmt)}` : '',
          bankChargesAmt > 0 ? `Bank Charges +${peso(bankChargesAmt)}` : '',
          penaltiesAmt > 0 ? `Penalties +${peso(penaltiesAmt)}` : '',
        ].filter(Boolean);

        const memo = [
          `AP Payment (${paymentMethod}${bankName.trim() ? ` · ${bankName.trim()}` : ''}): ${refSummaries.join(', ')}`,
          adjParts.length > 0 ? `[${adjParts.join(' | ')}]` : '',
          notes.trim() ? `· ${notes.trim()}` : '',
          settleTags.join(' '),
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
        showToast(
          `Posted AP Payment for ${selectedItems.length} ${selectedItems.length === 1 ? 'item' : 'items'} (Payable settled: ${peso(totalPayableSettled)} · Net cash: ${peso(netCashOutflow)}).`,
        );
        onPosted?.(selectedItems.length);
        onClose();
        return;
      }

      // Standard AP Payment (no adjustments): post via savePurchase (Other Payments -> CDJ + GL)
      let postedCount = 0;
      for (const item of selectedItems) {
        const payAmt = round2(parseFloat(String(payAmounts[item.billId] ?? item.remaining).replace(/,/g, '')) || 0);
        const payId = `ap_pay_${Date.now().toString(36)}_${postedCount}_${Math.random().toString(36).slice(2, 6)}`;
        const debitAcctId = item.payableAccountId || defaultApAccount.id;
        const debitAcctTitle = item.payableAccountTitle || defaultApAccount.title;
        const isGl = item.source === 'gl';
        const refLabel = isGl
          ? `AP Payment for GL Payable: ${debitAcctTitle}`
          : `AP Payment for ${item.reference ? `Invoice #${item.reference}` : 'A/P Bill'}`;
        const refNote = [
          refLabel,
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
          invoiceNo: isGl ? (checkNumber.trim() || item.reference || '') : (item.reference || ''),
          supplierName: item.payee || debitAcctTitle,
          supplierAddress: item.supplierAddress || '',
          supplierTin: item.supplierTin || '',
          amount: 0,
          vatType: 'non-vat',
          exemptAmount: payAmt,
          zeroRatedAmount: 0,
          inputTax: 0,
          withholdingOption: 'w/o',
          atcCode: null,
          whtRate: null,
          whtAmount: 0,
          accountId: debitAcctId,
          accountTitle: debitAcctTitle,
          transactionDetails: refNote,
          entrySource: 'other-payments',
          parentPurchaseId: isGl ? undefined : item.billId,
          otherPaymentEntries: [
            {
              accountId: debitAcctId,
              accountTitle: debitAcctTitle,
              amount: payAmt,
            },
          ],
          isRecurring: false,
        });
        postedCount++;
      }

      showToast(`Posted ${postedCount} AP Payment${postedCount === 1 ? '' : 's'} totaling ${peso(totalPayableSettled)}.`);
      onPosted?.(postedCount);
      onClose();
    } catch (err) {
      setError(`Unable to post AP Payment: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPosting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="AP Payment (Settle Open Payables)" maxWidth="max-w-5xl">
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
              placeholder="e.g. BDO, BPI, GCash"
              className="form-input"
            />
          </div>
          <div>
            <label className="form-label">Check / Reference No.</label>
            <input
              type="text"
              value={checkNumber}
              onChange={(e) => setCheckNumber(e.target.value)}
              placeholder="e.g. CHK-10245"
              className="form-input"
            />
          </div>
        </div>

        <div>
          <label className="form-label">Payment Notes (optional)</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Settled via online transfer / check voucher #CV-2026-014"
            className="form-input"
          />
        </div>

        {/* Open Payables Table (Purchases A/P + General Ledger Payables) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
          <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                Open Payables ({openBills.length})
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-800 p-0.5 border border-slate-200 dark:border-slate-700 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSourceFilter('all')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sourceFilter === 'all'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  All ({openBills.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSourceFilter('purchase')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sourceFilter === 'purchase'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  Purchases A/P ({purchaseOpenCount})
                </button>
                <button
                  type="button"
                  onClick={() => setSourceFilter('gl')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sourceFilter === 'gl'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  General Ledger ({glOpenCount})
                </button>
              </div>
            </div>
            <div className="relative w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search payee, account, code..."
                className="w-full pl-8 pr-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          {filteredBills.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {openBills.length === 0
                ? 'No open payables found in Purchases or General Ledger.'
                : 'No open payables match your current filter or search.'}
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50/90 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-center w-9">
                      <input
                        type="checkbox"
                        checked={filteredBills.length > 0 && filteredBills.every((b) => selectedIds[b.billId])}
                        onChange={toggleSelectAllFiltered}
                        className="rounded border-slate-300"
                      />
                    </th>
                    <th className="px-3 py-2 text-left">Date</th>
                    <th className="px-3 py-2 text-left">Source / Account</th>
                    <th className="px-3 py-2 text-left">Supplier / GL Payable</th>
                    <th className="px-3 py-2 text-left">Inv # / Acct Code</th>
                    <th className="px-3 py-2 text-right">Total Credits</th>
                    <th className="px-3 py-2 text-right">Paid / DR</th>
                    <th className="px-3 py-2 text-right">Open Balance</th>
                    <th className="px-3 py-2 text-right w-32">Payable Settled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredBills.map((item) => {
                    const checked = Boolean(selectedIds[item.billId]);
                    const isGl = item.source === 'gl';
                    return (
                      <tr
                        key={item.billId}
                        className={`transition-colors ${
                          checked ? 'bg-emerald-50/70 dark:bg-emerald-950/20' : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelect(item.billId)}
                            className="rounded border-slate-300 cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {item.date || '—'}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-col gap-0.5">
                            <span
                              className={`inline-flex w-fit px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                isGl
                                  ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                                  : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                              }`}
                            >
                              {isGl ? 'General Ledger' : 'Purchase'}
                            </span>
                            <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300 truncate max-w-[165px]" title={item.payableAccountTitle}>
                              {item.payableAccountTitle}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[180px]" title={item.payee}>
                          {item.payee}
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">
                          {item.reference || '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {peso(item.netPayable)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {peso(item.paidAmount)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                          {peso(item.remaining)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            max={item.remaining}
                            disabled={!checked}
                            value={payAmounts[item.billId] ?? item.remaining.toFixed(2)}
                            onChange={(e) =>
                              setPayAmounts((prev) => ({ ...prev, [item.billId]: e.target.value }))
                            }
                            className="w-28 text-right font-mono tabular-nums px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 disabled:opacity-40"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Optional Settlement Adjustments (Discount, Interest, Bank Charges, Penalties) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdjustments((prev) => !prev)}
            className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/70 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <span>Settlement Adjustments (Optional: Discount, Interest, Bank Charges, Penalties)</span>
              {hasAdjustments && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                  Active
                </span>
              )}
            </div>
            {showAdjustments ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {showAdjustments && (
            <div className="p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-white dark:bg-slate-950/30 border-t border-slate-200 dark:border-slate-700">
              <div className="space-y-1.5">
                <label className="form-label text-emerald-700 dark:text-emerald-400">
                  Discount (− Cash · CR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  placeholder="0.00"
                  className="form-input font-mono tabular-nums"
                />
                <select
                  value={discountAccount}
                  onChange={(e) => setDiscountAccount(e.target.value)}
                  className="w-full text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  {!visibleCoaOptions.some((a) => normalizeText(a.name) === normalizeText(discountAccount)) && (
                    <option value={discountAccount}>{discountAccount}</option>
                  )}
                  {visibleCoaOptions.map((a) => (
                    <option key={`disc-${a.id}`} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="form-label text-amber-700 dark:text-amber-400">
                  Interest (+ Cash · DR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={interestInput}
                  onChange={(e) => setInterestInput(e.target.value)}
                  placeholder="0.00"
                  className="form-input font-mono tabular-nums"
                />
                <select
                  value={interestAccount}
                  onChange={(e) => setInterestAccount(e.target.value)}
                  className="w-full text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  {!visibleCoaOptions.some((a) => normalizeText(a.name) === normalizeText(interestAccount)) && (
                    <option value={interestAccount}>{interestAccount}</option>
                  )}
                  {visibleCoaOptions.map((a) => (
                    <option key={`int-${a.id}`} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="form-label text-amber-700 dark:text-amber-400">
                  Bank Charges (+ Cash · DR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={bankChargesInput}
                  onChange={(e) => setBankChargesInput(e.target.value)}
                  placeholder="0.00"
                  className="form-input font-mono tabular-nums"
                />
                <select
                  value={bankChargesAccount}
                  onChange={(e) => setBankChargesAccount(e.target.value)}
                  className="w-full text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  {!visibleCoaOptions.some((a) => normalizeText(a.name) === normalizeText(bankChargesAccount)) && (
                    <option value={bankChargesAccount}>{bankChargesAccount}</option>
                  )}
                  {visibleCoaOptions.map((a) => (
                    <option key={`bank-${a.id}`} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="form-label text-rose-700 dark:text-rose-400">
                  Penalties / Other (+ Cash · DR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={penaltiesInput}
                  onChange={(e) => setPenaltiesInput(e.target.value)}
                  placeholder="0.00"
                  className="form-input font-mono tabular-nums"
                />
                <select
                  value={penaltiesAccount}
                  onChange={(e) => setPenaltiesAccount(e.target.value)}
                  className="w-full text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  {!visibleCoaOptions.some((a) => normalizeText(a.name) === normalizeText(penaltiesAccount)) && (
                    <option value={penaltiesAccount}>{penaltiesAccount}</option>
                  )}
                  {visibleCoaOptions.map((a) => (
                    <option key={`pen-${a.id}`} value={a.name}>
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
              {hasAdjustments
                ? `Balanced Compound Entry (CDJ / GL): DR Payable (${peso(totalPayableSettled)})${
                    interestAmt > 0 ? ` + DR Interest (${peso(interestAmt)})` : ''
                  }${bankChargesAmt > 0 ? ` + DR Bank Charges (${peso(bankChargesAmt)})` : ''}${
                    penaltiesAmt > 0 ? ` + DR Penalties (${peso(penaltiesAmt)})` : ''
                  } / ${discountAmt > 0 ? `CR Discount (${peso(discountAmt)}) + ` : ''}CR ${
                    paymentMethod === 'Cash' ? 'Cash' : bankName.trim() || 'Cash in Bank'
                  } (${peso(netCashOutflow)})`
                : `Auto-Posted Entry: DR [Payable Account] / CR ${paymentMethod === 'Cash' ? 'Cash' : bankName.trim() || 'Cash in Bank'}`}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              General Ledger payables update live from your GL balances; Purchase A/P bills decrease by exact Payable Settled ({peso(totalPayableSettled)}).
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] uppercase tracking-wider font-bold text-slate-500 dark:text-slate-400">
              Net Cash / Bank Paid ({selectedItems.length} {selectedItems.length === 1 ? 'item' : 'items'})
            </div>
            <div className="text-lg font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {peso(Math.max(0, netCashOutflow))}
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
            disabled={posting || selectedItems.length === 0 || totalPayableSettled <= 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm disabled:opacity-40 cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {posting ? 'Posting AP Payment...' : 'Post AP Payment'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
