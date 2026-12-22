import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Search, ChevronDown, ChevronUp } from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAccounting } from '../context/AccountingContext';
import { getCoaAccounts } from '../lib/accountingBalances';
import { getLocalTodayIso, MONTHS } from '../lib/utils';
import type { Client, CoaAccount, JournalVoucher, JournalVoucherLine, Purchase } from '../types';

export interface ApPaymentModalProps {
  open: boolean;
  onClose: () => void;
  initialBillId?: string | number | null;
  onPosted?: (count: number) => void;
}

export interface OpenApBill {
  source: 'purchase' | 'jv';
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
  jv?: JournalVoucher;
}

const round2 = (n: number) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const peso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const normalizeText = (v?: string | null) => String(v || '').trim().toLowerCase();

const isApAccountTitle = (title?: string | null) =>
  /accounts?\s*payable/i.test(String(title || ''));

const isPayableAccount = (
  accountId?: string | null,
  accountName?: string | null,
  coaAccounts: CoaAccount[] = [],
): { matched: boolean; coa?: CoaAccount } => {
  const idNorm = normalizeText(accountId);
  const nameNorm = normalizeText(accountName);
  const coa = coaAccounts.find(
    (a) =>
      (idNorm && normalizeText(a.id) === idNorm) ||
      (nameNorm && normalizeText(a.name) === nameNorm),
  );

  // Strict COA rule: never include accounts whose COA type is Asset (or Equity/Capital/Revenue/Expense).
  // Only COA Liability accounts are eligible as payables.
  if (coa) {
    const typeNorm = normalizeText(coa.type);
    if (typeNorm.includes('asset')) {
      return { matched: false, coa };
    }
    if (!typeNorm.includes('liability')) {
      return { matched: false, coa };
    }
    const title = coa.name || accountName || '';
    if (/(unearned|deferred)\s+(revenue|income)/i.test(title) && !/payable/i.test(title)) {
      return { matched: false, coa };
    }
    return { matched: true, coa };
  }

  // Fallback only when account is not present in COA: still exclude obvious Asset account names.
  const title = String(accountName || '').trim();
  if (
    /\b(receivable|receivables|cash|bank|prepaid|inventory|asset|equipment|property|creditable|input\s+vat|input\s+tax|advances?\s+to|deposit)\b/i.test(
      title,
    )
  ) {
    return { matched: false, coa: undefined };
  }
  if (/(unearned|deferred)\s+(revenue|income)/i.test(title) && !/payable/i.test(title)) {
    return { matched: false, coa: undefined };
  }
  if (/\b(payable|payables|accrued\s+expense|accrued\s+liabilit|due\s+to|advances?\s+from)\b/i.test(title)) {
    return { matched: true, coa: undefined };
  }

  return { matched: false, coa: undefined };
};

const purchaseGross = (p: Purchase) =>
  round2(
    (Number(p.amount) || 0) +
      (Number(p.inputTax) || 0) +
      (Number(p.exemptAmount) || 0) +
      (Number(p.zeroRatedAmount) || 0),
  );

const extractJvRefTag = (details?: string | null): string | null => {
  const m = String(details || '').match(/\[Ref:(jv:[^\]]+)\]/i);
  return m ? m[1] : null;
};

// Parse compound AP settlement tags embedded in JV memos:
// [AP-SETTLE:purchase:<billId>:<amount>] or [AP-SETTLE:jv:<jvId>:<lineId>:<amount>]
const extractApSettleTags = (memo?: string | null): Array<{ source: 'purchase' | 'jv'; id: string; amount: number }> => {
  const text = String(memo || '');
  const results: Array<{ source: 'purchase' | 'jv'; id: string; amount: number }> = [];
  const purchaseRe = /\[AP-SETTLE:purchase:([^:\]]+):([0-9.]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = purchaseRe.exec(text)) !== null) {
    const amt = round2(parseFloat(m[2]) || 0);
    if (amt > 0) results.push({ source: 'purchase', id: m[1], amount: amt });
  }
  const jvRe = /\[AP-SETTLE:(jv:[^:\]]+:[^:\]]+):([0-9.]+)\]/gi;
  while ((m = jvRe.exec(text)) !== null) {
    const amt = round2(parseFloat(m[2]) || 0);
    if (amt > 0) results.push({ source: 'jv', id: m[1], amount: amt });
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

  const defaultApCoa = coaAccounts.find((a) => isApAccountTitle(a.name) && !normalizeText(a.type).includes('asset'));
  const defaultApTitle = defaultApCoa?.name || 'Accounts Payable';
  const defaultApId = defaultApCoa?.id;

  // 1. Track prior settlements from Purchases (Other Payments / Cash / Check / E-payments)
  const paidByBillId = new Map<string, number>();
  const paidBySupplierInv = new Map<string, number>();
  const paidByJvRefTag = new Map<string, number>();
  const paidByAcctRef = new Map<string, number>();

  for (const pay of nonCreditPurchases) {
    const payAmt = purchaseGross(pay);
    if (payAmt <= 0) continue;

    // 1a. Tagged JV settlement via [Ref:jv:...] in transactionDetails
    const jvTag = extractJvRefTag((pay as any).transactionDetails);
    if (jvTag) {
      paidByJvRefTag.set(jvTag, round2((paidByJvRefTag.get(jvTag) || 0) + payAmt));
      continue;
    }

    // 1b. Direct parentPurchaseId match (Purchase A/P bill settlement)
    const parentId = pay.parentPurchaseId ? String(pay.parentPurchaseId) : '';
    if (parentId) {
      paidByBillId.set(parentId, round2((paidByBillId.get(parentId) || 0) + payAmt));
      continue;
    }

    // 1c. Fallback: manual settlement on Accounts Payable matched by supplier + invoiceNo
    const isApPay =
      isApAccountTitle(pay.accountTitle) ||
      (Array.isArray(pay.otherPaymentEntries) && pay.otherPaymentEntries.some((e) => isApAccountTitle(e.accountTitle)));
    const supKey = normalizeText(pay.supplierName);
    const invKey = normalizeText(pay.invoiceNo);
    if (isApPay && supKey && invKey) {
      const key = `${supKey}::${invKey}`;
      paidBySupplierInv.set(key, round2((paidBySupplierInv.get(key) || 0) + payAmt));
    }

    // 1d. Fallback: manual Other Payment debiting a specific payable account with matching JV reference in invoiceNo
    if (invKey) {
      const entries =
        Array.isArray(pay.otherPaymentEntries) && pay.otherPaymentEntries.length > 0
          ? pay.otherPaymentEntries
          : [{ accountId: (pay as any).accountId, accountTitle: pay.accountTitle, amount: payAmt }];
      for (const entry of entries) {
        const entryAmt = round2(Number(entry.amount) || 0);
        if (entryAmt <= 0) continue;
        const acctCheck = isPayableAccount(entry.accountId, entry.accountTitle, coaAccounts);
        if (acctCheck.matched) {
          const acctKey = normalizeText(acctCheck.coa?.name || entry.accountTitle);
          const k = `${acctKey}::${invKey}`;
          paidByAcctRef.set(k, round2((paidByAcctRef.get(k) || 0) + entryAmt));
        }
      }
    }
  }

  // 1e. Track compound AP settlements posted via Journal Voucher (with Discount/Interest/Bank Charges/Penalties)
  const activeJvs = journalVouchers.filter((jv) => !jv.isVoided && !(jv as any).is_voided);
  const compoundApSettleJvIds = new Set<string>();
  for (const jv of activeJvs) {
    const tags = extractApSettleTags(jv.memo);
    if (tags.length === 0) continue;
    compoundApSettleJvIds.add(String(jv.id));
    for (const tag of tags) {
      if (tag.source === 'purchase') {
        paidByBillId.set(tag.id, round2((paidByBillId.get(tag.id) || 0) + tag.amount));
      } else {
        paidByJvRefTag.set(tag.id, round2((paidByJvRefTag.get(tag.id) || 0) + tag.amount));
      }
    }
  }

  const results: OpenApBill[] = [];

  // 2. Open Purchase On Account (A/P) bills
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
      results.push({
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

  // 3. Open Payables initially recorded via Journal Voucher (JV) — strictly Liability accounts only (no COA Assets)
  const jvDebitOffsetsByVoucherRef = new Map<string, number>();
  for (const jv of activeJvs) {
    if (compoundApSettleJvIds.has(String(jv.id))) continue;
    const refText = normalizeText(`${jv.reference || ''} ${jv.memo || ''}`);
    const parentJvId = jv.parentVoucherId ? String(jv.parentVoucherId) : '';
    for (const line of jv.lines || []) {
      const dr = round2(Number(line.debit) || 0);
      if (dr <= 0) continue;
      const acctCheck = isPayableAccount(line.accountId, line.accountName, coaAccounts);
      if (!acctCheck.matched) continue;
      const acctNorm = normalizeText(acctCheck.coa?.name || line.accountName);
      if (parentJvId) {
        const k = `id:${parentJvId}::${acctNorm}`;
        jvDebitOffsetsByVoucherRef.set(k, round2((jvDebitOffsetsByVoucherRef.get(k) || 0) + dr));
      } else if (refText) {
        const k = `text:${jv.id}::${acctNorm}`;
        jvDebitOffsetsByVoucherRef.set(k, round2((jvDebitOffsetsByVoucherRef.get(k) || 0) + dr));
      }
    }
  }

  for (const jv of activeJvs) {
    if (compoundApSettleJvIds.has(String(jv.id))) continue;
    const jvRefNorm = normalizeText(jv.reference);
    for (const line of jv.lines || []) {
      const cr = round2(Number(line.credit) || 0);
      if (cr <= 0) continue;

      const acctCheck = isPayableAccount(line.accountId, line.accountName, coaAccounts);
      if (!acctCheck.matched) continue;

      const payableTitle = acctCheck.coa?.name || line.accountName || 'Accounts Payable';
      const payableId = acctCheck.coa?.id || line.accountId || undefined;
      const acctNorm = normalizeText(payableTitle);
      const itemId = `jv:${jv.id}:${line.id}`;

      let matchedPaid = paidByJvRefTag.get(itemId) || 0;
      if (jvRefNorm) {
        matchedPaid = round2(matchedPaid + (paidByAcctRef.get(`${acctNorm}::${jvRefNorm}`) || 0));
      }
      matchedPaid = round2(matchedPaid + (jvDebitOffsetsByVoucherRef.get(`id:${jv.id}::${acctNorm}`) || 0));
      if (jvRefNorm && jvRefNorm.length >= 3) {
        for (const otherJv of activeJvs) {
          if (String(otherJv.id) === String(jv.id)) continue;
          if (compoundApSettleJvIds.has(String(otherJv.id))) continue;
          if (otherJv.parentVoucherId && String(otherJv.parentVoucherId) === String(jv.id)) continue;
          const otherText = normalizeText(`${otherJv.reference || ''} ${otherJv.memo || ''}`);
          if (!otherText.includes(jvRefNorm)) continue;
          const offset = jvDebitOffsetsByVoucherRef.get(`text:${otherJv.id}::${acctNorm}`) || 0;
          if (offset > 0) {
            matchedPaid = round2(matchedPaid + offset);
          }
        }
      }

      const paidAmount = round2(Math.min(cr, matchedPaid));
      const remaining = round2(Math.max(0, cr - paidAmount));
      if (remaining > 0.004) {
        results.push({
          source: 'jv',
          billId: itemId,
          date: String(jv.date || ''),
          reference: String(jv.reference || jv.id),
          payee: String(jv.memo || '').trim() || `JV ${jv.reference || jv.id}`,
          payableAccountId: payableId,
          payableAccountTitle: payableTitle,
          grossAmount: cr,
          netPayable: cr,
          paidAmount,
          remaining,
          jv,
        });
      }
    }
  }

  return results.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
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
  const [sourceFilter, setSourceFilter] = useState<'all' | 'purchase' | 'jv'>('all');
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
  const jvOpenCount = useMemo(
    () => openBills.filter((b) => b.source === 'jv').length,
    [openBills],
  );

  const defaultApAccount = useMemo(() => {
    const match = coaAccounts.find((a) => isApAccountTitle(a.name) && !normalizeText(a.type).includes('asset'));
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
          settleTags.push(
            item.source === 'jv'
              ? `[AP-SETTLE:${item.billId}:${payAmt.toFixed(2)}]`
              : `[AP-SETTLE:purchase:${item.billId}:${payAmt.toFixed(2)}]`,
          );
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
        const isJv = item.source === 'jv';
        const refLabel = isJv
          ? `AP Payment for JV ${item.reference} (${debitAcctTitle})`
          : `AP Payment for ${item.reference ? `Invoice #${item.reference}` : 'A/P Bill'}`;
        const refNote = [
          refLabel,
          payAmt < item.remaining - 0.01 ? '(Partial)' : '(Full)',
          notes.trim() ? `· ${notes.trim()}` : '',
          isJv ? `[Ref:${item.billId}]` : '',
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
          invoiceNo: item.reference || '',
          supplierName: item.payee || '',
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
          parentPurchaseId: isJv ? undefined : item.billId,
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

        {/* Open Payables Table (Purchases A/P + JV Payables) */}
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
                  onClick={() => setSourceFilter('jv')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sourceFilter === 'jv'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  JV Payables ({jvOpenCount})
                </button>
              </div>
            </div>
            <div className="relative w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search payee, account, ref..."
                className="w-full pl-8 pr-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          {filteredBills.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {openBills.length === 0
                ? 'No open payables found. Record an On Account (A/P) purchase bill or a JV crediting a COA Liability account first.'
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
                    <th className="px-3 py-2 text-left">Payee / Memo</th>
                    <th className="px-3 py-2 text-left">Ref / Inv #</th>
                    <th className="px-3 py-2 text-right">Net Payable</th>
                    <th className="px-3 py-2 text-right">Paid</th>
                    <th className="px-3 py-2 text-right">Balance</th>
                    <th className="px-3 py-2 text-right w-32">Payable Settled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredBills.map((item) => {
                    const checked = Boolean(selectedIds[item.billId]);
                    const isJv = item.source === 'jv';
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
                                isJv
                                  ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                                  : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                              }`}
                            >
                              {isJv ? 'JV' : 'Purchase'}
                            </span>
                            <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300 truncate max-w-[165px]" title={item.payableAccountTitle}>
                              {item.payableAccountTitle}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[170px]" title={item.payee}>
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
              Open payable balance decreases by exact Payable Settled ({peso(totalPayableSettled)}) regardless of discount or extra charges. COA Asset accounts are excluded.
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
