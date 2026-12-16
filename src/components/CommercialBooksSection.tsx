import React, { useMemo, useState } from 'react';
import {
  Plus,
  RefreshCw,
  Calculator,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  FileDown,
} from 'lucide-react';
import type { Client } from '../types';
import { Modal } from './ui/Modal';
import { toast } from './ui/Toast';
import { cn, generateCSV, getLocalTodayIso } from '../lib/utils';
import { formatPeso, isIsoDateInRange, sanitizeCsvCell } from '../lib/specializedBooks';
import {
  buildMergedPoGrniRows,
  computeActualForBudgetLine,
  computeFxMetrics,
  computeImportationTotals,
  computeNextMonthFirstDay,
  computePfrs16Schedule,
  type AccrualEntry,
  type BudgetActualEntry,
  type CardEwalletEntry,
  type CommercialBooksStore,
  type CommercialBookTab,
  type ConsignmentEntry,
  type DeferredRevenueEntry,
  type FxRevaluationEntry,
  type ImportationSliEntry,
  type IntercompanyEntry,
  type NolcoMcitEntry,
  type PdcEntry,
  type Pfrs16LeaseRecord,
  type PoGrniEntry,
  type PrepaymentEntry,
} from '../lib/commercialBooks';

interface CommercialBooksSectionProps {
  activeTab: CommercialBookTab;
  client: Client;
  clientId: string;
  store: CommercialBooksStore;
  onUpdateStore: (next: CommercialBooksStore) => void;
  periodFrom: string;
  periodTo: string;
  searchTerm: string;
  lockPeriodKey: string;
  canExport: boolean;
  onPostJv: (clientId: string, voucher: any) => Promise<void>;
}

export function CommercialBooksSection({
  activeTab,
  client,
  clientId,
  store,
  onUpdateStore,
  periodFrom,
  periodTo,
  searchTerm,
  lockPeriodKey,
  canExport,
  onPostJv,
}: CommercialBooksSectionProps) {
  const q = searchTerm.trim().toLowerCase();
  const today = getLocalTodayIso();

  // Add modal open state (keyed by activeTab)
  const [addOpen, setAddOpen] = useState(false);
  const [leaseScheduleTarget, setLeaseScheduleTarget] = useState<Pfrs16LeaseRecord | null>(null);

  // Generic drafts
  const [prepDraft, setPrepDraft] = useState({ refNo: '', description: '', vendorName: '', assetAccount: 'Prepaid Expenses', expenseAccount: 'Rent / Insurance Expense', startDate: today, totalAmount: '', termMonths: '12' });
  const [defDraft, setDefDraft] = useState({ refNo: '', customerName: '', description: '', liabilityAccount: 'Unearned Revenue', revenueAccount: 'Service Revenue', startDate: today, totalAmount: '', termMonths: '12' });
  const [accDraft, setAccDraft] = useState({ refNo: '', accrualDate: today, description: '', expenseAccount: 'Utilities / Accrued Expense', liabilityAccount: 'Accrued Expenses Payable', amount: '' });
  const [pdcDraft, setPdcDraft] = useState({ direction: 'Received' as 'Received' | 'Issued', checkNo: '', bankName: '', partyName: '', issueDate: today, maturityDate: today, amount: '', referenceInvoice: '', notes: '' });
  const [fxDraft, setFxDraft] = useState({ date: today, accountType: 'AR' as FxRevaluationEntry['accountType'], partyOrAccount: '', refNo: '', currency: 'USD', foreignAmount: '', bookingRate: '', closingRate: '', notes: '' });
  const [cardDraft, setCardDraft] = useState({ date: today, instrument: 'Corporate Credit Card', refNo: '', merchantOrParty: '', categoryAccount: 'Operating Expense', chargeOut: '', paymentIn: '' });
  const [poDraft, setPoDraft] = useState({ poNumber: '', rrNumber: '', date: today, supplierName: '', description: '', poAmount: '', receivedAmount: '', invoicedAmount: '' });
  const [consDraft, setConsDraft] = useState({ date: today, mode: 'Consignment In' as ConsignmentEntry['mode'], docNo: '', partnerName: '', itemName: '', qtyDelivered: '', qtySold: '0', qtyReturned: '0', unitPrice: '', commissionPct: '10' });
  const [budDraft, setBudDraft] = useState({ period: today.slice(0, 7), department: 'General', accountTitle: '', accountType: 'Expense' as 'Revenue' | 'Expense', budgetAmount: '', actualOverride: '' });
  const [icDraft, setIcDraft] = useState({ date: today, refNo: '', affiliateName: '', entryType: 'Due From Affiliate' as IntercompanyEntry['entryType'], description: '', amount: '' });
  const [impDraft, setImpDraft] = useState({ ieirdNo: '', assessmentDate: today, supplierName: '', countryOfOrigin: '', description: '', dutiableValue: '', customsDuty: '0', freightAndInsurance: '0', brokerageAndOther: '0', vatExemptPortion: '0' });
  const [leaseDraft, setLeaseDraft] = useState({ leaseNo: '', lessorName: '', leasedAsset: '', startDate: today, termMonths: '36', monthlyRent: '', annualIbrPct: '8', notes: '' });
  const [nolcoDraft, setNolcoDraft] = useState({ taxYear: String(new Date().getFullYear() - 1), type: 'NOLCO' as 'NOLCO' | 'Excess MCIT', originalAmount: '', appliedAmount: '0', expiredAmount: '0', notes: '' });

  const poGrniRows = useMemo(() => buildMergedPoGrniRows(client, store.poGrniEntries), [client, store.poGrniEntries]);
  const leaseSchedule = useMemo(() => (leaseScheduleTarget ? computePfrs16Schedule(leaseScheduleTarget) : null), [leaseScheduleTarget]);

  // Shared filtered views used by both tables and CSV exports
  const filteredPrepayments = useMemo(
    () => store.prepayments.filter((p) => isIsoDateInRange(p.startDate, periodFrom, periodTo) && (!q || [p.refNo, p.description, p.vendorName].join(' ').toLowerCase().includes(q))),
    [store.prepayments, periodFrom, periodTo, q],
  );
  const filteredDeferred = useMemo(
    () => store.deferredRevenues.filter((d) => isIsoDateInRange(d.startDate, periodFrom, periodTo) && (!q || [d.refNo, d.customerName, d.description].join(' ').toLowerCase().includes(q))),
    [store.deferredRevenues, periodFrom, periodTo, q],
  );
  const filteredAccruals = useMemo(
    () => store.accruals.filter((a) => isIsoDateInRange(a.accrualDate, periodFrom, periodTo) && (!q || [a.refNo, a.description, a.expenseAccount].join(' ').toLowerCase().includes(q))),
    [store.accruals, periodFrom, periodTo, q],
  );
  const filteredPdcs = useMemo(
    () => store.pdcEntries.filter((p) => isIsoDateInRange(p.maturityDate, periodFrom, periodTo) && (!q || [p.checkNo, p.bankName, p.partyName, p.referenceInvoice].join(' ').toLowerCase().includes(q))),
    [store.pdcEntries, periodFrom, periodTo, q],
  );
  const filteredFx = useMemo(
    () => store.fxEntries.filter((f) => isIsoDateInRange(f.date, periodFrom, periodTo) && (!q || [f.partyOrAccount, f.currency, f.refNo].join(' ').toLowerCase().includes(q))),
    [store.fxEntries, periodFrom, periodTo, q],
  );
  const filteredCardEwallet = useMemo(() => {
    // Compute chronological running balance PER INSTRUMENT before applying date/search display filters
    const balByInstrument = new Map<string, number>();
    const withRunning = [...store.cardEwalletEntries]
      .sort((a, b) => a.date.localeCompare(b.date) || a.refNo.localeCompare(b.refNo))
      .map((c) => {
        const key = (c.instrument || 'Default').trim().toLowerCase();
        const isWallet = /gcash|maya|paypal|wallet/i.test(c.instrument || '');
        const delta = isWallet ? (c.paymentIn - c.chargeOut) : (c.chargeOut - c.paymentIn);
        const nextBal = Math.round(((balByInstrument.get(key) || 0) + delta) * 100) / 100;
        balByInstrument.set(key, nextBal);
        return { ...c, running: nextBal };
      });
    return withRunning.filter((c) => isIsoDateInRange(c.date, periodFrom, periodTo) && (!q || [c.instrument, c.refNo, c.merchantOrParty, c.categoryAccount].join(' ').toLowerCase().includes(q)));
  }, [store.cardEwalletEntries, periodFrom, periodTo, q]);
  const filteredPoGrni = useMemo(
    () => poGrniRows.filter((r) => isIsoDateInRange(r.date, periodFrom, periodTo) && (!q || [r.poNumber, r.rrNumber, r.supplierName, r.description].join(' ').toLowerCase().includes(q))),
    [poGrniRows, periodFrom, periodTo, q],
  );
  const filteredConsignment = useMemo(
    () => store.consignmentEntries.filter((c) => isIsoDateInRange(c.date, periodFrom, periodTo) && (!q || [c.docNo, c.partnerName, c.itemName, c.mode].join(' ').toLowerCase().includes(q))),
    [store.consignmentEntries, periodFrom, periodTo, q],
  );
  const filteredBudget = useMemo(
    () => store.budgetEntries.filter((b) => !q || [b.period, b.department, b.accountTitle].join(' ').toLowerCase().includes(q)),
    [store.budgetEntries, q],
  );
  const filteredIntercompany = useMemo(
    () => store.intercompanyEntries.filter((i) => isIsoDateInRange(i.date, periodFrom, periodTo) && (!q || [i.refNo, i.affiliateName, i.entryType, i.description].join(' ').toLowerCase().includes(q))),
    [store.intercompanyEntries, periodFrom, periodTo, q],
  );
  const filteredImportation = useMemo(
    () => store.importationEntries.filter((im) => isIsoDateInRange(im.assessmentDate, periodFrom, periodTo) && (!q || [im.ieirdNo, im.supplierName, im.countryOfOrigin, im.description].join(' ').toLowerCase().includes(q))),
    [store.importationEntries, periodFrom, periodTo, q],
  );
  const filteredLeases = useMemo(
    () => store.pfrs16Leases.filter((l) => !q || [l.leaseNo, l.lessorName, l.leasedAsset].join(' ').toLowerCase().includes(q)),
    [store.pfrs16Leases, q],
  );
  const filteredNolco = useMemo(
    () => store.nolcoMcitEntries.filter((n) => !q || [String(n.taxYear), n.type, n.notes].join(' ').toLowerCase().includes(q)).sort((a, b) => a.taxYear - b.taxYear),
    [store.nolcoMcitEntries, q],
  );

  const exportActiveCommercialCsv = () => {
    if (!canExport) {
      toast.error('Export Data permission is required.');
      return;
    }
    const s = sanitizeCsvCell;
    switch (activeTab) {
      case 'prepayments':
        generateCSV(`prepayments-book-${lockPeriodKey}.csv`, [
          ['Ref No.', 'Description', 'Vendor', 'Start Date', 'Total Amount', 'Term (Mos)', 'Monthly Amort.', 'Amortized To Date', 'Remaining Prepaid'],
          ...filteredPrepayments.map((p) => {
            const mo = Math.round((p.totalAmount / Math.max(1, p.termMonths)) * 100) / 100;
            const done = p.monthsAmortized >= p.termMonths ? p.totalAmount : Math.min(p.totalAmount, Math.round(mo * p.monthsAmortized * 100) / 100);
            return [s(p.refNo), s(p.description), s(p.vendorName), s(p.startDate), p.totalAmount.toFixed(2), p.termMonths, mo.toFixed(2), done.toFixed(2), (Math.round((p.totalAmount - done) * 100) / 100).toFixed(2)];
          }),
        ]);
        break;
      case 'deferred-revenue':
        generateCSV(`deferred-revenue-${lockPeriodKey}.csv`, [
          ['Ref No.', 'Customer', 'Description', 'Start Date', 'Total Amount', 'Term (Mos)', 'Monthly Recog.', 'Earned To Date', 'Unearned Balance'],
          ...filteredDeferred.map((d) => {
            const mo = Math.round((d.totalAmount / Math.max(1, d.termMonths)) * 100) / 100;
            const done = d.monthsRecognized >= d.termMonths ? d.totalAmount : Math.min(d.totalAmount, Math.round(mo * d.monthsRecognized * 100) / 100);
            return [s(d.refNo), s(d.customerName), s(d.description), s(d.startDate), d.totalAmount.toFixed(2), d.termMonths, mo.toFixed(2), done.toFixed(2), (Math.round((d.totalAmount - done) * 100) / 100).toFixed(2)];
          }),
        ]);
        break;
      case 'accruals':
        generateCSV(`accrued-expenses-${lockPeriodKey}.csv`, [
          ['Ref No.', 'Accrual Date', 'Reversal Date', 'Description', 'Expense Account', 'Liability Account', 'Amount', 'Status'],
          ...filteredAccruals.map((a) => [s(a.refNo), s(a.accrualDate), s(a.reversalDate), s(a.description), s(a.expenseAccount), s(a.liabilityAccount), a.amount.toFixed(2), s(a.status)]),
        ]);
        break;
      case 'pdc-register':
        generateCSV(`pdc-register-${lockPeriodKey}.csv`, [
          ['Direction', 'Check No.', 'Bank', 'Party', 'Issue Date', 'Maturity Date', 'Ref Invoice', 'Amount', 'Status'],
          ...filteredPdcs.map((p) => [s(p.direction), s(p.checkNo), s(p.bankName), s(p.partyName), s(p.issueDate), s(p.maturityDate), s(p.referenceInvoice), p.amount.toFixed(2), s(p.status)]),
        ]);
        break;
      case 'fx-revaluation':
        generateCSV(`fx-revaluation-${lockPeriodKey}.csv`, [
          ['Date', 'Type', 'Party/Account', 'Currency', 'Foreign Amt', 'Booking Rate', 'Closing Rate', 'Booked PHP', 'Revalued PHP', 'Unrealized FX Gain/(Loss)'],
          ...filteredFx.map((f) => {
            const m = computeFxMetrics(f);
            return [s(f.date), s(f.accountType), s(f.partyOrAccount), s(f.currency), f.foreignAmount.toFixed(2), f.bookingRate.toFixed(4), f.closingRate.toFixed(4), m.bookedPhp.toFixed(2), m.revaluedPhp.toFixed(2), m.unrealizedGainLoss.toFixed(2)];
          }),
        ]);
        break;
      case 'card-ewallet':
        generateCSV(`card-ewallet-ledger-${lockPeriodKey}.csv`, [
          ['Date', 'Instrument', 'Ref No.', 'Merchant/Party', 'Account', 'Charges (Out)', 'Payments (In)', 'Running Balance', 'Reconciled'],
          ...filteredCardEwallet.map((c) => [s(c.date), s(c.instrument), s(c.refNo), s(c.merchantOrParty), s(c.categoryAccount), c.chargeOut.toFixed(2), c.paymentIn.toFixed(2), c.running.toFixed(2), c.reconciled ? 'Yes' : 'No']),
        ]);
        break;
      case 'po-grni':
        generateCSV(`po-grni-register-${lockPeriodKey}.csv`, [
          ['Date', 'PO No.', 'RR No.', 'Supplier', 'Description', 'PO Amount', 'Received', 'Invoiced', 'GRNI Liability', 'Status'],
          ...filteredPoGrni.map((r) => [s(r.date), s(r.poNumber), s(r.rrNumber), s(r.supplierName), s(r.description), r.poAmount.toFixed(2), r.receivedAmount.toFixed(2), r.invoicedAmount.toFixed(2), (Math.round((r.receivedAmount - r.invoicedAmount) * 100) / 100).toFixed(2), s(r.status)]),
        ]);
        break;
      case 'consignment':
        generateCSV(`consignment-ledger-${lockPeriodKey}.csv`, [
          ['Date', 'Mode', 'Doc No.', 'Partner', 'Item', 'Delivered', 'Sold', 'Returned', 'On Hand', 'Unit Price', 'Net Value'],
          ...filteredConsignment.map((c) => {
            const onHand = c.qtyDelivered - c.qtySold - c.qtyReturned;
            const grossSold = c.qtySold * c.unitPrice;
            const net = grossSold * (1 - c.commissionPct / 100);
            return [s(c.date), s(c.mode), s(c.docNo), s(c.partnerName), s(c.itemName), c.qtyDelivered, c.qtySold, c.qtyReturned, onHand, c.unitPrice.toFixed(2), net.toFixed(2)];
          }),
        ]);
        break;
      case 'budget-actual':
        generateCSV(`budget-vs-actual-${lockPeriodKey}.csv`, [
          ['Period', 'Department', 'Account', 'Type', 'Budget', 'Actual', 'Variance', 'Variance %'],
          ...filteredBudget.map((b) => {
            const actual = computeActualForBudgetLine(client, b);
            const variance = b.accountType === 'Revenue' ? actual - b.budgetAmount : b.budgetAmount - actual;
            const pct = b.budgetAmount > 0 ? (variance / b.budgetAmount) * 100 : 0;
            return [s(b.period), s(b.department), s(b.accountTitle), s(b.accountType), b.budgetAmount.toFixed(2), actual.toFixed(2), variance.toFixed(2), `${pct.toFixed(1)}%`];
          }),
        ]);
        break;
      case 'intercompany':
        generateCSV(`intercompany-elimination-${lockPeriodKey}.csv`, [
          ['Date', 'Ref No.', 'Affiliate', 'Type', 'Description', 'Amount', 'Status'],
          ...filteredIntercompany.map((i) => [s(i.date), s(i.refNo), s(i.affiliateName), s(i.entryType), s(i.description), i.amount.toFixed(2), i.eliminated ? 'Eliminated' : 'Open']),
        ]);
        break;
      case 'importation-sli':
        generateCSV(`importation-sli-book-${lockPeriodKey}.csv`, [
          ['Assessment Date', 'IEIRD No.', 'Supplier', 'Country', 'Dutiable Value (CIF)', 'Customs Duty', 'Freight/Ins. (Info)', 'Brokerage', 'Total Landed Cost', '12% Import VAT'],
          ...filteredImportation.map((im) => {
            const t = computeImportationTotals(im);
            return [s(im.assessmentDate), s(im.ieirdNo), s(im.supplierName), s(im.countryOfOrigin), im.dutiableValue.toFixed(2), im.customsDuty.toFixed(2), im.freightAndInsurance.toFixed(2), im.brokerageAndOther.toFixed(2), t.totalLandedCost.toFixed(2), t.importVat.toFixed(2)];
          }),
        ]);
        break;
      case 'pfrs16-lease':
        generateCSV(`pfrs16-leases-${lockPeriodKey}.csv`, [
          ['Lease No.', 'Lessor', 'Leased Asset', 'Start Date', 'Term (Mos)', 'Monthly Rent', 'IBR %', 'Initial PV (ROU / Liability)', 'Total Interest'],
          ...filteredLeases.map((l) => {
            const sc = computePfrs16Schedule(l);
            return [s(l.leaseNo), s(l.lessorName), s(l.leasedAsset), s(l.startDate), l.termMonths, l.monthlyRent.toFixed(2), l.annualIbrPct.toFixed(2), sc.initialPv.toFixed(2), sc.totalInterest.toFixed(2)];
          }),
        ]);
        break;
      case 'nolco-mcit':
        generateCSV(`nolco-mcit-register-${lockPeriodKey}.csv`, [
          ['Tax Year', 'Type', 'Expiry Year', 'Original Amount', 'Applied', 'Expired', 'Remaining Carry-Forward', 'Notes'],
          ...filteredNolco.map((n) => [n.taxYear, s(n.type), n.expiryYear, n.originalAmount.toFixed(2), n.appliedAmount.toFixed(2), n.expiredAmount.toFixed(2), (Math.round((n.originalAmount - n.appliedAmount - n.expiredAmount) * 100) / 100).toFixed(2), s(n.notes)]),
        ]);
        break;
    }
    toast.success('CSV exported.');
  };

  const postBalancedJv = async (refPrefix: string, desc: string, drAccount: string, crAccount: string, amount: number, postingDate?: string) => {
    const amt = Math.round(Math.abs(amount) * 100) / 100;
    if (amt <= 0) {
      toast.error('Amount must be greater than zero.');
      return null;
    }
    const effectiveDate = postingDate || today;
    const jvId = crypto.randomUUID();
    const refNo = `${refPrefix}-${effectiveDate.replace(/-/g, '')}-${jvId.slice(0, 4).toUpperCase()}`;
    await onPostJv(clientId, {
      id: jvId,
      reference: refNo,
      date: effectiveDate,
      memo: desc,
      lines: [
        { id: crypto.randomUUID(), accountId: '', accountName: drAccount, debit: amt, credit: 0 },
        { id: crypto.randomUUID(), accountId: '', accountName: crAccount, debit: 0, credit: amt },
      ],
    });
    return refNo;
  };

  // --- Action Bar shared by all 13 commercial books ---
  const renderActionBar = (title: string, subtitle: string, addLabel: string) => (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
      <div>
        <h2 className="text-sm font-black text-slate-900 dark:text-white">{title}</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
      </div>
      <div className="flex items-center gap-2 no-print">
        <button
          type="button"
          onClick={exportActiveCommercialCsv}
          disabled={!canExport}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          <FileDown className="w-3.5 h-3.5" /> CSV
        </button>
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
        >
          <Plus className="w-3.5 h-3.5" /> {addLabel}
        </button>
      </div>
    </div>
  );

  // --- Submit handler for active tab ---
  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeTab === 'prepayments') {
      const amt = Number(prepDraft.totalAmount);
      const mos = Math.max(1, parseInt(prepDraft.termMonths, 10) || 1);
      if (!prepDraft.description.trim() || !Number.isFinite(amt) || amt <= 0) return toast.error('Description and valid amount required.');
      const item: PrepaymentEntry = {
        id: crypto.randomUUID(),
        refNo: prepDraft.refNo.trim() || `PPD-${today.replace(/-/g, '')}`,
        description: prepDraft.description.trim(),
        vendorName: prepDraft.vendorName.trim() || '—',
        assetAccount: prepDraft.assetAccount.trim() || 'Prepaid Expenses',
        expenseAccount: prepDraft.expenseAccount.trim() || 'Prepaid Amortization Expense',
        startDate: prepDraft.startDate || today,
        totalAmount: amt,
        termMonths: mos,
        monthsAmortized: 0,
      };
      onUpdateStore({ ...store, prepayments: [...store.prepayments, item] });
      setPrepDraft({ refNo: '', description: '', vendorName: '', assetAccount: 'Prepaid Expenses', expenseAccount: 'Rent / Insurance Expense', startDate: today, totalAmount: '', termMonths: '12' });
    } else if (activeTab === 'deferred-revenue') {
      const amt = Number(defDraft.totalAmount);
      const mos = Math.max(1, parseInt(defDraft.termMonths, 10) || 1);
      if (!defDraft.customerName.trim() || !Number.isFinite(amt) || amt <= 0) return toast.error('Customer and valid amount required.');
      const item: DeferredRevenueEntry = {
        id: crypto.randomUUID(),
        refNo: defDraft.refNo.trim() || `DEF-${today.replace(/-/g, '')}`,
        customerName: defDraft.customerName.trim(),
        description: defDraft.description.trim() || 'Advance Retainer / Deposit',
        liabilityAccount: defDraft.liabilityAccount.trim() || 'Unearned Revenue',
        revenueAccount: defDraft.revenueAccount.trim() || 'Service Revenue',
        startDate: defDraft.startDate || today,
        totalAmount: amt,
        termMonths: mos,
        monthsRecognized: 0,
      };
      onUpdateStore({ ...store, deferredRevenues: [...store.deferredRevenues, item] });
      setDefDraft({ refNo: '', customerName: '', description: '', liabilityAccount: 'Unearned Revenue', revenueAccount: 'Service Revenue', startDate: today, totalAmount: '', termMonths: '12' });
    } else if (activeTab === 'accruals') {
      const amt = Number(accDraft.amount);
      if (!accDraft.description.trim() || !Number.isFinite(amt) || amt <= 0) return toast.error('Description and valid amount required.');
      const item: AccrualEntry = {
        id: crypto.randomUUID(),
        refNo: accDraft.refNo.trim() || `ACC-${today.replace(/-/g, '')}`,
        accrualDate: accDraft.accrualDate || today,
        reversalDate: computeNextMonthFirstDay(accDraft.accrualDate || today),
        description: accDraft.description.trim(),
        expenseAccount: accDraft.expenseAccount.trim() || 'Accrued Expense',
        liabilityAccount: accDraft.liabilityAccount.trim() || 'Accrued Expenses Payable',
        amount: amt,
        status: 'Accrued',
      };
      onUpdateStore({ ...store, accruals: [...store.accruals, item] });
      setAccDraft({ refNo: '', accrualDate: today, description: '', expenseAccount: 'Utilities / Accrued Expense', liabilityAccount: 'Accrued Expenses Payable', amount: '' });
    } else if (activeTab === 'pdc-register') {
      const amt = Number(pdcDraft.amount);
      if (!pdcDraft.checkNo.trim() || !pdcDraft.partyName.trim() || !Number.isFinite(amt) || amt <= 0) return toast.error('Check no., party, and amount required.');
      const item: PdcEntry = {
        id: crypto.randomUUID(),
        direction: pdcDraft.direction,
        checkNo: pdcDraft.checkNo.trim(),
        bankName: pdcDraft.bankName.trim() || '—',
        partyName: pdcDraft.partyName.trim(),
        issueDate: pdcDraft.issueDate || today,
        maturityDate: pdcDraft.maturityDate || today,
        amount: amt,
        referenceInvoice: pdcDraft.referenceInvoice.trim() || '—',
        status: 'Pending',
        notes: pdcDraft.notes.trim(),
      };
      onUpdateStore({ ...store, pdcEntries: [...store.pdcEntries, item] });
      setPdcDraft({ direction: 'Received', checkNo: '', bankName: '', partyName: '', issueDate: today, maturityDate: today, amount: '', referenceInvoice: '', notes: '' });
    } else if (activeTab === 'fx-revaluation') {
      const fAmt = Number(fxDraft.foreignAmount);
      const bRate = Number(fxDraft.bookingRate);
      const cRate = Number(fxDraft.closingRate);
      if (!fxDraft.partyOrAccount.trim() || !Number.isFinite(fAmt) || fAmt <= 0 || !Number.isFinite(bRate) || bRate <= 0 || !Number.isFinite(cRate) || cRate <= 0) return toast.error('Party/account, foreign amount, and rates (>0) required.');
      const item: FxRevaluationEntry = {
        id: crypto.randomUUID(),
        date: fxDraft.date || today,
        accountType: fxDraft.accountType,
        partyOrAccount: fxDraft.partyOrAccount.trim(),
        refNo: fxDraft.refNo.trim() || `FX-${today.replace(/-/g, '')}`,
        currency: fxDraft.currency.trim().toUpperCase() || 'USD',
        foreignAmount: fAmt,
        bookingRate: bRate,
        closingRate: cRate,
        notes: fxDraft.notes.trim(),
      };
      onUpdateStore({ ...store, fxEntries: [...store.fxEntries, item] });
      setFxDraft({ date: today, accountType: 'AR', partyOrAccount: '', refNo: '', currency: 'USD', foreignAmount: '', bookingRate: '', closingRate: '', notes: '' });
    } else if (activeTab === 'card-ewallet') {
      const cOut = Number(cardDraft.chargeOut) || 0;
      const pIn = Number(cardDraft.paymentIn) || 0;
      if (!cardDraft.merchantOrParty.trim() || (cOut <= 0 && pIn <= 0)) return toast.error('Merchant/party and charge or payment amount required.');
      const item: CardEwalletEntry = {
        id: crypto.randomUUID(),
        date: cardDraft.date || today,
        instrument: cardDraft.instrument.trim() || 'Corporate Credit Card',
        refNo: cardDraft.refNo.trim() || `CC-${today.replace(/-/g, '')}`,
        merchantOrParty: cardDraft.merchantOrParty.trim(),
        categoryAccount: cardDraft.categoryAccount.trim() || 'Operating Expense',
        chargeOut: cOut,
        paymentIn: pIn,
        reconciled: false,
      };
      onUpdateStore({ ...store, cardEwalletEntries: [...store.cardEwalletEntries, item] });
      setCardDraft({ date: today, instrument: cardDraft.instrument, refNo: '', merchantOrParty: '', categoryAccount: 'Operating Expense', chargeOut: '', paymentIn: '' });
    } else if (activeTab === 'po-grni') {
      const poAmt = Number(poDraft.poAmount) || 0;
      const rrAmt = Number(poDraft.receivedAmount) || 0;
      const invAmt = Number(poDraft.invoicedAmount) || 0;
      if (!poDraft.poNumber.trim() || !poDraft.supplierName.trim() || poAmt <= 0) return toast.error('PO No., supplier, and PO amount required.');
      const status: PoGrniEntry['status'] = invAmt >= poAmt ? 'Fully Invoiced' : rrAmt > invAmt ? 'GRNI Accrued' : 'Open PO';
      const item: PoGrniEntry = {
        id: crypto.randomUUID(),
        poNumber: poDraft.poNumber.trim(),
        rrNumber: poDraft.rrNumber.trim() || '—',
        date: poDraft.date || today,
        supplierName: poDraft.supplierName.trim(),
        description: poDraft.description.trim() || 'Purchase Order',
        poAmount: poAmt,
        receivedAmount: rrAmt,
        invoicedAmount: invAmt,
        status,
      };
      onUpdateStore({ ...store, poGrniEntries: [...store.poGrniEntries, item] });
      setPoDraft({ poNumber: '', rrNumber: '', date: today, supplierName: '', description: '', poAmount: '', receivedAmount: '', invoicedAmount: '' });
    } else if (activeTab === 'consignment') {
      const qtyD = Number(consDraft.qtyDelivered) || 0;
      const up = Number(consDraft.unitPrice) || 0;
      if (!consDraft.partnerName.trim() || !consDraft.itemName.trim() || qtyD <= 0 || up <= 0) return toast.error('Partner, item, qty delivered, and unit price required.');
      const item: ConsignmentEntry = {
        id: crypto.randomUUID(),
        date: consDraft.date || today,
        mode: consDraft.mode,
        docNo: consDraft.docNo.trim() || `CON-${today.replace(/-/g, '')}`,
        partnerName: consDraft.partnerName.trim(),
        itemName: consDraft.itemName.trim(),
        qtyDelivered: qtyD,
        qtySold: Math.max(0, Number(consDraft.qtySold) || 0),
        qtyReturned: Math.max(0, Number(consDraft.qtyReturned) || 0),
        unitPrice: up,
        commissionPct: Math.max(0, Number(consDraft.commissionPct) || 0),
      };
      onUpdateStore({ ...store, consignmentEntries: [...store.consignmentEntries, item] });
      setConsDraft({ date: today, mode: consDraft.mode, docNo: '', partnerName: '', itemName: '', qtyDelivered: '', qtySold: '0', qtyReturned: '0', unitPrice: '', commissionPct: '10' });
    } else if (activeTab === 'budget-actual') {
      const bAmt = Number(budDraft.budgetAmount);
      if (!budDraft.accountTitle.trim() || !Number.isFinite(bAmt) || bAmt <= 0) return toast.error('Account title and budget amount (>0) required.');
      const item: BudgetActualEntry = {
        id: crypto.randomUUID(),
        period: budDraft.period.trim() || today.slice(0, 7),
        department: budDraft.department.trim() || 'General',
        accountTitle: budDraft.accountTitle.trim(),
        accountType: budDraft.accountType,
        budgetAmount: bAmt,
        actualOverride: budDraft.actualOverride.trim() !== '' ? Number(budDraft.actualOverride) : undefined,
      };
      onUpdateStore({ ...store, budgetEntries: [...store.budgetEntries, item] });
      setBudDraft({ period: budDraft.period, department: budDraft.department, accountTitle: '', accountType: 'Expense', budgetAmount: '', actualOverride: '' });
    } else if (activeTab === 'intercompany') {
      const amt = Number(icDraft.amount);
      if (!icDraft.affiliateName.trim() || !Number.isFinite(amt) || amt <= 0) return toast.error('Affiliate name and amount (>0) required.');
      const item: IntercompanyEntry = {
        id: crypto.randomUUID(),
        date: icDraft.date || today,
        refNo: icDraft.refNo.trim() || `IC-${today.replace(/-/g, '')}`,
        affiliateName: icDraft.affiliateName.trim(),
        entryType: icDraft.entryType,
        description: icDraft.description.trim() || icDraft.entryType,
        amount: amt,
        eliminated: false,
      };
      onUpdateStore({ ...store, intercompanyEntries: [...store.intercompanyEntries, item] });
      setIcDraft({ date: today, refNo: '', affiliateName: '', entryType: 'Due From Affiliate', description: '', amount: '' });
    } else if (activeTab === 'importation-sli') {
      const dut = Number(impDraft.dutiableValue);
      if (!impDraft.ieirdNo.trim() || !impDraft.supplierName.trim() || !Number.isFinite(dut) || dut <= 0) return toast.error('IEIRD No., supplier, and dutiable value required.');
      const item: ImportationSliEntry = {
        id: crypto.randomUUID(),
        ieirdNo: impDraft.ieirdNo.trim(),
        assessmentDate: impDraft.assessmentDate || today,
        supplierName: impDraft.supplierName.trim(),
        countryOfOrigin: impDraft.countryOfOrigin.trim() || '—',
        description: impDraft.description.trim() || 'Imported Goods',
        dutiableValue: dut,
        customsDuty: Math.max(0, Number(impDraft.customsDuty) || 0),
        freightAndInsurance: Math.max(0, Number(impDraft.freightAndInsurance) || 0),
        brokerageAndOther: Math.max(0, Number(impDraft.brokerageAndOther) || 0),
        vatExemptPortion: Math.max(0, Number(impDraft.vatExemptPortion) || 0),
      };
      onUpdateStore({ ...store, importationEntries: [...store.importationEntries, item] });
      setImpDraft({ ieirdNo: '', assessmentDate: today, supplierName: '', countryOfOrigin: '', description: '', dutiableValue: '', customsDuty: '0', freightAndInsurance: '0', brokerageAndOther: '0', vatExemptPortion: '0' });
    } else if (activeTab === 'pfrs16-lease') {
      const rent = Number(leaseDraft.monthlyRent);
      const mos = Math.max(1, parseInt(leaseDraft.termMonths, 10) || 12);
      if (!leaseDraft.lessorName.trim() || !leaseDraft.leasedAsset.trim() || !Number.isFinite(rent) || rent <= 0) return toast.error('Lessor, leased asset, and monthly rent required.');
      const item: Pfrs16LeaseRecord = {
        id: crypto.randomUUID(),
        leaseNo: leaseDraft.leaseNo.trim() || `LSE-${today.replace(/-/g, '')}`,
        lessorName: leaseDraft.lessorName.trim(),
        leasedAsset: leaseDraft.leasedAsset.trim(),
        startDate: leaseDraft.startDate || today,
        termMonths: mos,
        monthlyRent: rent,
        annualIbrPct: Math.max(0, Number(leaseDraft.annualIbrPct) || 0),
        notes: leaseDraft.notes.trim(),
      };
      onUpdateStore({ ...store, pfrs16Leases: [...store.pfrs16Leases, item] });
      setLeaseDraft({ leaseNo: '', lessorName: '', leasedAsset: '', startDate: today, termMonths: '36', monthlyRent: '', annualIbrPct: '8', notes: '' });
    } else if (activeTab === 'nolco-mcit') {
      const yr = parseInt(nolcoDraft.taxYear, 10) || new Date().getFullYear() - 1;
      const orig = Number(nolcoDraft.originalAmount);
      if (!Number.isFinite(orig) || orig <= 0) return toast.error('Original amount (>0) required.');
      // BAYANIHAN II (RA 11494): NOLCO for 2020 & 2021 carries over for 5 years; standard NOLCO & MCIT = 3 years.
      const carryYears = nolcoDraft.type === 'NOLCO' && (yr === 2020 || yr === 2021) ? 5 : 3;
      const item: NolcoMcitEntry = {
        id: crypto.randomUUID(),
        taxYear: yr,
        type: nolcoDraft.type,
        expiryYear: yr + carryYears,
        originalAmount: orig,
        appliedAmount: Math.max(0, Number(nolcoDraft.appliedAmount) || 0),
        expiredAmount: Math.max(0, Number(nolcoDraft.expiredAmount) || 0),
        notes: nolcoDraft.notes.trim(),
      };
      onUpdateStore({ ...store, nolcoMcitEntries: [...store.nolcoMcitEntries, item] });
      setNolcoDraft({ taxYear: String(yr), type: nolcoDraft.type, originalAmount: '', appliedAmount: '0', expiredAmount: '0', notes: '' });
    }
    toast.success('Entry added.');
    setAddOpen(false);
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      {/* 1. PREPAYMENTS */}
      {activeTab === 'prepayments' && (() => {
        const rows = filteredPrepayments;
        return (
          <>
            {renderActionBar('Prepaid Expenses & Amortization Book', 'Tracks prepaid rent, insurance, and annual subscriptions with monthly amortization JVs.', 'Add Prepayment')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Ref</th><th className="px-3 py-2.5 text-left">Description / Vendor</th><th className="px-3 py-2.5 text-left">Start</th>
                    <th className="px-3 py-2.5 text-right">Total</th><th className="px-3 py-2.5 text-right">Monthly</th><th className="px-3 py-2.5 text-right">Progress</th>
                    <th className="px-3 py-2.5 text-right">Remaining</th><th className="px-3 py-2.5 text-right no-print">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No prepaid expenses recorded yet.</td></tr> : rows.map((p) => {
                    const monthly = Math.round((p.totalAmount / Math.max(1, p.termMonths)) * 100) / 100;
                    const amortized = p.monthsAmortized >= p.termMonths ? p.totalAmount : Math.min(p.totalAmount, Math.round(monthly * p.monthsAmortized * 100) / 100);
                    const remaining = Math.round((p.totalAmount - amortized) * 100) / 100;
                    return (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono font-bold">{p.refNo}</td>
                        <td className="px-3 py-2"><div className="font-semibold">{p.description}</div><div className="text-[11px] text-slate-500">{p.vendorName}</div></td>
                        <td className="px-3 py-2 font-mono">{p.startDate}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(p.totalAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(monthly)}</td>
                        <td className="px-3 py-2 text-right font-mono">{p.monthsAmortized}/{p.termMonths} mos</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(remaining)}</td>
                        <td className="px-3 py-2 text-right no-print whitespace-nowrap">
                          <button
                            type="button"
                            disabled={p.monthsAmortized >= p.termMonths}
                            onClick={async () => {
                              try {
                                const isFinalMonth = p.monthsAmortized + 1 >= p.termMonths;
                                const amt = isFinalMonth ? remaining : Math.min(monthly, remaining);
                                const ref = await postBalancedJv('JV-PPD', `Monthly Amortization: ${p.description} (${p.monthsAmortized + 1}/${p.termMonths})`, p.expenseAccount, p.assetAccount, amt);
                                if (ref) {
                                  onUpdateStore({ ...store, prepayments: store.prepayments.map((x) => x.id === p.id ? { ...x, monthsAmortized: x.monthsAmortized + 1 } : x) });
                                  toast.success(`Posted amortization JV ${ref}.`);
                                }
                              } catch (err: any) { toast.error(err?.message || 'JV posting failed.'); }
                            }}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                          >
                            <RefreshCw className="w-3 h-3" /> Post Mo. JV
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 2. DEFERRED REVENUE */}
      {activeTab === 'deferred-revenue' && (() => {
        const rows = filteredDeferred;
        return (
          <>
            {renderActionBar('Unearned / Deferred Revenue Ledger', 'Tracks customer retainers, deposits, and advance billings recognized incrementally into revenue.', 'Add Deferred Revenue')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Ref</th><th className="px-3 py-2.5 text-left">Customer / Description</th><th className="px-3 py-2.5 text-left">Start</th>
                    <th className="px-3 py-2.5 text-right">Total</th><th className="px-3 py-2.5 text-right">Monthly Recog.</th><th className="px-3 py-2.5 text-right">Progress</th>
                    <th className="px-3 py-2.5 text-right">Unearned Bal.</th><th className="px-3 py-2.5 text-right no-print">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No deferred revenue entries recorded yet.</td></tr> : rows.map((d) => {
                    const monthly = Math.round((d.totalAmount / Math.max(1, d.termMonths)) * 100) / 100;
                    const earned = d.monthsRecognized >= d.termMonths ? d.totalAmount : Math.min(d.totalAmount, Math.round(monthly * d.monthsRecognized * 100) / 100);
                    const unearned = Math.round((d.totalAmount - earned) * 100) / 100;
                    return (
                      <tr key={d.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono font-bold">{d.refNo}</td>
                        <td className="px-3 py-2"><div className="font-semibold">{d.customerName}</div><div className="text-[11px] text-slate-500">{d.description}</div></td>
                        <td className="px-3 py-2 font-mono">{d.startDate}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(d.totalAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(monthly)}</td>
                        <td className="px-3 py-2 text-right font-mono">{d.monthsRecognized}/{d.termMonths} mos</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(unearned)}</td>
                        <td className="px-3 py-2 text-right no-print">
                          <button
                            type="button"
                            disabled={d.monthsRecognized >= d.termMonths}
                            onClick={async () => {
                              try {
                                const isFinalMonth = d.monthsRecognized + 1 >= d.termMonths;
                                const amt = isFinalMonth ? unearned : Math.min(monthly, unearned);
                                const ref = await postBalancedJv('JV-DEF', `Revenue Recognition: ${d.customerName} (${d.monthsRecognized + 1}/${d.termMonths})`, d.liabilityAccount, d.revenueAccount, amt);
                                if (ref) {
                                  onUpdateStore({ ...store, deferredRevenues: store.deferredRevenues.map((x) => x.id === d.id ? { ...x, monthsRecognized: x.monthsRecognized + 1 } : x) });
                                  toast.success(`Posted recognition JV ${ref}.`);
                                }
                              } catch (err: any) { toast.error(err?.message || 'JV posting failed.'); }
                            }}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                          >
                            <RefreshCw className="w-3 h-3" /> Recognize JV
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 3. ACCRUED EXPENSES & AUTO-REVERSING */}
      {activeTab === 'accruals' && (() => {
        const rows = filteredAccruals;
        return (
          <>
            {renderActionBar('Accrued Expenses & Auto-Reversing Register', 'Tracks month-end expense accruals with one-click Accrual JV and next-month Reversing JV.', 'Add Accrual')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Ref</th><th className="px-3 py-2.5 text-left">Accrual Date</th><th className="px-3 py-2.5 text-left">Auto-Reverse</th>
                    <th className="px-3 py-2.5 text-left">Description</th><th className="px-3 py-2.5 text-left">Dr / Cr Accounts</th><th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5 text-left">Status</th><th className="px-3 py-2.5 text-right no-print">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No accrued expenses recorded yet.</td></tr> : rows.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono font-bold">{a.refNo}</td>
                      <td className="px-3 py-2 font-mono">{a.accrualDate}</td>
                      <td className="px-3 py-2 font-mono text-cyan-700 dark:text-cyan-400">{a.reversalDate}</td>
                      <td className="px-3 py-2 font-semibold">{a.description}</td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">Dr {a.expenseAccount} / Cr {a.liabilityAccount}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(a.amount)}</td>
                      <td className="px-3 py-2"><span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', a.status === 'Reversed' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300')}>{a.status}</span></td>
                      <td className="px-3 py-2 text-right no-print whitespace-nowrap space-x-1">
                        {!a.jvRef && (
                          <button type="button" onClick={async () => {
                            try {
                              const ref = await postBalancedJv('JV-ACC', `Accrual: ${a.description}`, a.expenseAccount, a.liabilityAccount, a.amount, a.accrualDate);
                              if (ref) { onUpdateStore({ ...store, accruals: store.accruals.map((x) => x.id === a.id ? { ...x, jvRef: ref } : x) }); toast.success(`Posted Accrual JV ${ref}.`); }
                            } catch (err: any) { toast.error(err?.message || 'Accrual JV posting failed.'); }
                          }} className="rounded bg-blue-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-blue-700">Post Accrual</button>
                        )}
                        {a.status !== 'Reversed' && (
                          <button type="button" disabled={!a.jvRef} title={!a.jvRef ? 'Post the Accrual JV first before reversing.' : 'Post Auto-Reversing JV'} onClick={async () => {
                            try {
                              const ref = await postBalancedJv('JV-REV', `Auto-Reversal: ${a.description}`, a.liabilityAccount, a.expenseAccount, a.amount, a.reversalDate);
                              if (ref) { onUpdateStore({ ...store, accruals: store.accruals.map((x) => x.id === a.id ? { ...x, status: 'Reversed', reversalJvRef: ref } : x) }); toast.success(`Posted Reversing JV ${ref}.`); }
                            } catch (err: any) { toast.error(err?.message || 'Reversing JV posting failed.'); }
                          }} className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40">Reverse JV</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 4. PDC REGISTER */}
      {activeTab === 'pdc-register' && (() => {
        const rows = filteredPdcs;
        const dueToday = rows.filter((r) => r.status === 'Pending' && r.maturityDate <= today);
        return (
          <>
            {renderActionBar('Post-Dated Checks (PDC) Register', 'Tracks Received (customer) and Issued (supplier) PDCs separately from Cash in Bank until maturity.', 'Add PDC')}
            {dueToday.length > 0 && (
              <div className="mx-4 mt-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span><strong>{dueToday.length}</strong> pending PDC(s) have reached or passed maturity date ({today}).</span>
              </div>
            )}
            <div className="overflow-x-auto mt-2">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Direction</th><th className="px-3 py-2.5 text-left">Check No.</th><th className="px-3 py-2.5 text-left">Bank</th>
                    <th className="px-3 py-2.5 text-left">Party</th><th className="px-3 py-2.5 text-left">Maturity</th><th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No post-dated checks recorded yet.</td></tr> : rows.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2"><span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', p.direction === 'Received' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300')}>{p.direction}</span></td>
                      <td className="px-3 py-2 font-mono font-bold">{p.checkNo}</td>
                      <td className="px-3 py-2">{p.bankName}</td>
                      <td className="px-3 py-2 font-semibold">{p.partyName}</td>
                      <td className={cn('px-3 py-2 font-mono', p.status === 'Pending' && p.maturityDate <= today && 'text-rose-600 font-black')}>{p.maturityDate}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(p.amount)}</td>
                      <td className="px-3 py-2">
                        <select
                          value={p.status}
                          onChange={(e) => onUpdateStore({ ...store, pdcEntries: store.pdcEntries.map((x) => x.id === p.id ? { ...x, status: e.target.value as PdcEntry['status'] } : x) })}
                          className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-0.5 text-[11px] font-bold"
                        >
                          <option value="Pending">Pending</option><option value="Deposited">Deposited</option><option value="Cleared">Cleared</option><option value="Bounced">Bounced</option><option value="Cancelled">Cancelled</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 5. MULTI-CURRENCY & FX REVALUATION */}
      {activeTab === 'fx-revaluation' && (() => {
        const rows = filteredFx;
        const netFx = rows.reduce((s, f) => s + computeFxMetrics(f).unrealizedGainLoss, 0);
        return (
          <>
            {renderActionBar('Multi-Currency & FX Revaluation Ledger (PAS 21)', 'Computes signed Unrealized FX Gain/(Loss) at period-end closing rates with one-click Revaluation JV.', 'Add FX Position')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th><th className="px-3 py-2.5 text-left">Type / Party</th><th className="px-3 py-2.5 text-right">Foreign Amt</th>
                    <th className="px-3 py-2.5 text-right">Book Rate</th><th className="px-3 py-2.5 text-right">Close Rate</th><th className="px-3 py-2.5 text-right">Booked ₱</th>
                    <th className="px-3 py-2.5 text-right">Revalued ₱</th><th className="px-3 py-2.5 text-right">FX Gain/(Loss)</th><th className="px-3 py-2.5 text-right no-print">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No foreign-currency positions recorded yet.</td></tr> : rows.map((f) => {
                    const m = computeFxMetrics(f);
                    return (
                      <tr key={f.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono">{f.date}</td>
                        <td className="px-3 py-2"><span className="font-bold">{f.accountType}</span> · {f.partyOrAccount}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{f.currency} {formatPeso(f.foreignAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{f.bookingRate.toFixed(4)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{f.closingRate.toFixed(4)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(m.bookedPhp)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(m.revaluedPhp)}</td>
                        <td className={cn('px-3 py-2 text-right font-mono tabular-nums font-bold', m.unrealizedGainLoss < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400')}>{formatPeso(m.unrealizedGainLoss)}</td>
                        <td className="px-3 py-2 text-right no-print">
                          {f.postedJvRef ? (
                            <span className="inline-flex items-center rounded-full bg-emerald-100 dark:bg-emerald-900/40 px-2 py-0.5 text-[10px] font-mono font-bold text-emerald-800 dark:text-emerald-300">
                              {f.postedJvRef}
                            </span>
                          ) : (
                            <button type="button" disabled={Math.abs(m.unrealizedGainLoss) < 0.01} onClick={async () => {
                              try {
                                const dr = m.unrealizedGainLoss > 0 ? `${f.accountType} — ${f.partyOrAccount}` : 'Unrealized Foreign Exchange Loss';
                                const cr = m.unrealizedGainLoss > 0 ? 'Unrealized Foreign Exchange Gain' : `${f.accountType} — ${f.partyOrAccount}`;
                                const ref = await postBalancedJv('JV-FX', `PAS 21 FX Revaluation: ${f.currency} ${f.partyOrAccount}`, dr, cr, m.unrealizedGainLoss, f.date);
                                if (ref) {
                                  onUpdateStore({ ...store, fxEntries: store.fxEntries.map((x) => x.id === f.id ? { ...x, postedJvRef: ref } : x) });
                                  toast.success(`Posted FX Revaluation JV ${ref}.`);
                                }
                              } catch (err: any) { toast.error(err?.message || 'FX Revaluation JV posting failed.'); }
                            }} className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40">Post FX JV</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {rows.length > 0 && (
                  <tfoot className="bg-slate-50 dark:bg-slate-800/70 font-black">
                    <tr><td colSpan={7} className="px-3 py-2 text-right uppercase text-[11px]">Net Unrealized FX Gain / (Loss)</td><td className={cn('px-3 py-2 text-right font-mono tabular-nums', netFx < 0 ? 'text-rose-600' : 'text-emerald-700')}>{formatPeso(netFx)}</td><td /></tr>
                  </tfoot>
                )}
              </table>
            </div>
          </>
        );
      })()}

      {/* 6. CORPORATE CREDIT CARD & E-WALLET LEDGER */}
      {activeTab === 'card-ewallet' && (() => {
        const rows = filteredCardEwallet;
        return (
          <>
            {renderActionBar('Corporate Credit Card & E-Wallet Ledger', 'Tracks corporate credit cards, GCash Business, Maya Business, and PayPal statement cycles.', 'Add Transaction')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th><th className="px-3 py-2.5 text-left">Instrument</th><th className="px-3 py-2.5 text-left">Ref</th>
                    <th className="px-3 py-2.5 text-left">Merchant / Party</th><th className="px-3 py-2.5 text-right">Charges (Out)</th><th className="px-3 py-2.5 text-right">Payments (In)</th>
                    <th className="px-3 py-2.5 text-right">Running Bal.</th><th className="px-3 py-2.5 text-center">Reconciled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No credit card or e-wallet transactions recorded yet.</td></tr> : rows.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono">{c.date}</td>
                      <td className="px-3 py-2 font-bold">{c.instrument}</td>
                      <td className="px-3 py-2 font-mono">{c.refNo}</td>
                      <td className="px-3 py-2">{c.merchantOrParty}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">{c.chargeOut > 0 ? formatPeso(c.chargeOut) : '—'}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{c.paymentIn > 0 ? formatPeso(c.paymentIn) : '—'}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(c.running)}</td>
                      <td className="px-3 py-2 text-center">
                        <button type="button" onClick={() => onUpdateStore({ ...store, cardEwalletEntries: store.cardEwalletEntries.map((x) => x.id === c.id ? { ...x, reconciled: !x.reconciled } : x) })} className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold', c.reconciled ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300')}>
                          <CheckCircle2 className="w-3 h-3" /> {c.reconciled ? 'Cleared' : 'Open'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 7. PO & GRNI REGISTER */}
      {activeTab === 'po-grni' && (() => {
        const rows = filteredPoGrni;
        return (
          <>
            {renderActionBar('PO & Goods Received Not Invoiced (GRNI) Register', 'Combines system Purchase Orders & Receiving Reports with manual POs to quantify open commitments and GRNI liabilities.', 'Add PO / GRNI')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th><th className="px-3 py-2.5 text-left">PO / RR No.</th><th className="px-3 py-2.5 text-left">Supplier</th>
                    <th className="px-3 py-2.5 text-right">PO Amount</th><th className="px-3 py-2.5 text-right">Received</th><th className="px-3 py-2.5 text-right">Invoiced</th>
                    <th className="px-3 py-2.5 text-right">GRNI Liability</th><th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No PO or GRNI entries found.</td></tr> : rows.map((r) => {
                    const grni = Math.round((r.receivedAmount - r.invoicedAmount) * 100) / 100;
                    return (
                      <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono">{r.date}</td>
                        <td className="px-3 py-2 font-mono"><div className="font-bold">{r.poNumber}</div><div className="text-[10px] text-slate-500">RR: {r.rrNumber}</div></td>
                        <td className="px-3 py-2 font-semibold">{r.supplierName}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(r.poAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(r.receivedAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(r.invoicedAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400">{formatPeso(grni)}</td>
                        <td className="px-3 py-2"><span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800">{r.status}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 8. CONSIGNMENT LEDGER */}
      {activeTab === 'consignment' && (() => {
        const rows = filteredConsignment;
        return (
          <>
            {renderActionBar('Consignment Inventory Ledger (In & Out)', 'Tracks supplier-owned Consignment In and reseller-held Consignment Out separately from owned stock.', 'Add Consignment')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date / Mode</th><th className="px-3 py-2.5 text-left">Partner / Item</th><th className="px-3 py-2.5 text-right">Delivered</th>
                    <th className="px-3 py-2.5 text-right">Sold</th><th className="px-3 py-2.5 text-right">Returned</th><th className="px-3 py-2.5 text-right">On Hand</th>
                    <th className="px-3 py-2.5 text-right">Unit Price</th><th className="px-3 py-2.5 text-right">Net Due (After Comm.)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No consignment records yet.</td></tr> : rows.map((c) => {
                    const onHand = c.qtyDelivered - c.qtySold - c.qtyReturned;
                    const netDue = Math.round(c.qtySold * c.unitPrice * (1 - c.commissionPct / 100) * 100) / 100;
                    return (
                      <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2"><div className="font-mono">{c.date}</div><span className="text-[10px] font-bold text-cyan-700 dark:text-cyan-400">{c.mode}</span></td>
                        <td className="px-3 py-2"><div className="font-semibold">{c.partnerName}</div><div className="text-[11px] text-slate-500">{c.itemName} ({c.docNo})</div></td>
                        <td className="px-3 py-2 text-right font-mono">{c.qtyDelivered}</td>
                        <td className="px-3 py-2 text-right font-mono">{c.qtySold}</td>
                        <td className="px-3 py-2 text-right font-mono">{c.qtyReturned}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">{onHand}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(c.unitPrice)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(netDue)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 9. BUDGET VS ACTUALS */}
      {activeTab === 'budget-actual' && (() => {
        const rows = filteredBudget;
        return (
          <>
            {renderActionBar('Budget vs. Actuals Book', 'Compares approved departmental/account budgets against live GL/Sales/Purchases actuals.', 'Add Budget Line')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Period</th><th className="px-3 py-2.5 text-left">Department</th><th className="px-3 py-2.5 text-left">Account</th>
                    <th className="px-3 py-2.5 text-left">Type</th><th className="px-3 py-2.5 text-right">Budget</th><th className="px-3 py-2.5 text-right">Actual</th>
                    <th className="px-3 py-2.5 text-right">Favorable/(Unfav.)</th><th className="px-3 py-2.5 text-right">Var %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No budget lines defined yet.</td></tr> : rows.map((b) => {
                    const actual = computeActualForBudgetLine(client, b);
                    const variance = Math.round((b.accountType === 'Revenue' ? actual - b.budgetAmount : b.budgetAmount - actual) * 100) / 100;
                    const pct = b.budgetAmount > 0 ? (variance / b.budgetAmount) * 100 : 0;
                    return (
                      <tr key={b.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono">{b.period}</td>
                        <td className="px-3 py-2">{b.department}</td>
                        <td className="px-3 py-2 font-semibold">{b.accountTitle}</td>
                        <td className="px-3 py-2">{b.accountType}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(b.budgetAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(actual)}</td>
                        <td className={cn('px-3 py-2 text-right font-mono tabular-nums font-bold', variance < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400')}>{formatPeso(variance)}</td>
                        <td className={cn('px-3 py-2 text-right font-mono tabular-nums', variance < 0 ? 'text-rose-600' : 'text-emerald-700')}>{pct.toFixed(1)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 10. INTERCOMPANY ELIMINATION LEDGER */}
      {activeTab === 'intercompany' && (() => {
        const rows = filteredIntercompany;
        return (
          <>
            {renderActionBar('Intercompany & Elimination Ledger', 'Tracks Due-To / Due-From affiliate balances and consolidation elimination status.', 'Add Intercompany')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th><th className="px-3 py-2.5 text-left">Ref No.</th><th className="px-3 py-2.5 text-left">Affiliate</th>
                    <th className="px-3 py-2.5 text-left">Type</th><th className="px-3 py-2.5 text-left">Description</th><th className="px-3 py-2.5 text-right">Amount</th><th className="px-3 py-2.5 text-center">Elimination</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No intercompany entries recorded yet.</td></tr> : rows.map((i) => (
                    <tr key={i.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono">{i.date}</td>
                      <td className="px-3 py-2 font-mono font-bold">{i.refNo}</td>
                      <td className="px-3 py-2 font-semibold">{i.affiliateName}</td>
                      <td className="px-3 py-2">{i.entryType}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{i.description}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(i.amount)}</td>
                      <td className="px-3 py-2 text-center">
                        <button type="button" onClick={() => onUpdateStore({ ...store, intercompanyEntries: store.intercompanyEntries.map((x) => x.id === i.id ? { ...x, eliminated: !x.eliminated } : x) })} className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', i.eliminated ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300')}>
                          {i.eliminated ? 'Eliminated' : 'Open'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 11. IMPORTATION & LANDED COST (BIR SLI) */}
      {activeTab === 'importation-sli' && (() => {
        const rows = filteredImportation;
        return (
          <>
            {renderActionBar('Importation & Landed Cost Book (BIR SLI)', 'Tracks BOC IEIRD entries, customs duties, freight/insurance, landed cost, and 12% Import VAT.', 'Add Importation')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Assessment Date</th><th className="px-3 py-2.5 text-left">IEIRD No.</th><th className="px-3 py-2.5 text-left">Exporter / Country</th>
                    <th className="px-3 py-2.5 text-right">Dutiable Val.</th><th className="px-3 py-2.5 text-right">Duties &amp; Charges</th><th className="px-3 py-2.5 text-right">Landed Cost</th>
                    <th className="px-3 py-2.5 text-right">12% Import VAT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No importation entries recorded yet.</td></tr> : rows.map((im) => {
                    const t = computeImportationTotals(im);
                    const charges = im.customsDuty + im.brokerageAndOther + (im.dutiableIsCif === false ? im.freightAndInsurance : 0);
                    return (
                      <tr key={im.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono">{im.assessmentDate}</td>
                        <td className="px-3 py-2 font-mono font-bold">{im.ieirdNo}</td>
                        <td className="px-3 py-2"><div className="font-semibold">{im.supplierName}</div><div className="text-[11px] text-slate-500">{im.countryOfOrigin}</div></td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(im.dutiableValue)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(charges)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(t.totalLandedCost)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400">{formatPeso(t.importVat)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 12. PFRS 16 LEASE LIABILITY & ROU ASSET */}
      {activeTab === 'pfrs16-lease' && (() => {
        const rows = filteredLeases;
        return (
          <>
            {renderActionBar('PFRS 16 Lease Liability & ROU Asset Register', 'Computes present value of lease liabilities, interest accretion, and Right-of-Use asset amortization.', 'Add Lease Contract')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Lease No.</th><th className="px-3 py-2.5 text-left">Lessor / Asset</th><th className="px-3 py-2.5 text-left">Start</th>
                    <th className="px-3 py-2.5 text-right">Term</th><th className="px-3 py-2.5 text-right">Monthly Rent</th><th className="px-3 py-2.5 text-right">IBR %</th>
                    <th className="px-3 py-2.5 text-right">Initial PV (ROU)</th><th className="px-3 py-2.5 text-right no-print">Schedule</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No PFRS 16 lease contracts recorded yet.</td></tr> : rows.map((l) => {
                    const sc = computePfrs16Schedule(l);
                    return (
                      <tr key={l.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono font-bold">{l.leaseNo}</td>
                        <td className="px-3 py-2"><div className="font-semibold">{l.lessorName}</div><div className="text-[11px] text-slate-500">{l.leasedAsset}</div></td>
                        <td className="px-3 py-2 font-mono">{l.startDate}</td>
                        <td className="px-3 py-2 text-right font-mono">{l.termMonths} mos</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(l.monthlyRent)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{l.annualIbrPct.toFixed(2)}%</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(sc.initialPv)}</td>
                        <td className="px-3 py-2 text-right no-print">
                          <button type="button" onClick={() => setLeaseScheduleTarget(l)} className="inline-flex items-center gap-1 rounded-lg bg-cyan-50 dark:bg-cyan-950/40 px-2.5 py-1 text-[11px] font-bold text-cyan-700 dark:text-cyan-300 hover:bg-cyan-100">
                            <Calculator className="w-3.5 h-3.5" /> PFRS 16 Schedule
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* 13. NOLCO & EXCESS MCIT REGISTER */}
      {activeTab === 'nolco-mcit' && (() => {
        const rows = filteredNolco;
        return (
          <>
            {renderActionBar('NOLCO & Excess MCIT Carry-Forward Register (BIR 1702-RT)', 'Tracks 3-year NOLCO (5-year for 2020–2021 Bayanihan II) and 3-year Excess MCIT credits.', 'Add Carry-Forward')}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 uppercase text-[10px] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Tax Year</th><th className="px-3 py-2.5 text-left">Type</th><th className="px-3 py-2.5 text-left">Expiry Year</th>
                    <th className="px-3 py-2.5 text-right">Original</th><th className="px-3 py-2.5 text-right">Applied</th><th className="px-3 py-2.5 text-right">Expired</th>
                    <th className="px-3 py-2.5 text-right">Remaining</th><th className="px-3 py-2.5 text-right no-print">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No NOLCO or Excess MCIT carry-forwards recorded yet.</td></tr> : rows.map((n) => {
                    const rem = Math.round((n.originalAmount - n.appliedAmount - n.expiredAmount) * 100) / 100;
                    return (
                      <tr key={n.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono font-bold">{n.taxYear}</td>
                        <td className="px-3 py-2"><span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', n.type === 'NOLCO' ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300')}>{n.type}</span></td>
                        <td className="px-3 py-2 font-mono">{n.expiryYear}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(n.originalAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(n.appliedAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-600">{formatPeso(n.expiredAmount)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-black">{formatPeso(rem)}</td>
                        <td className="px-3 py-2 text-right no-print">
                          <button type="button" onClick={() => onUpdateStore({ ...store, nolcoMcitEntries: store.nolcoMcitEntries.filter((x) => x.id !== n.id) })} className="text-rose-600 hover:underline inline-flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        );
      })()}

      {/* UNIFIED ADD ENTRY MODAL */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add Record" size="md">
        <form onSubmit={handleAddSubmit} className="space-y-3 text-xs">
          {activeTab === 'prepayments' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <input type="text" placeholder="Ref No. (auto if blank)" value={prepDraft.refNo} onChange={(e) => setPrepDraft({ ...prepDraft, refNo: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="date" value={prepDraft.startDate} onChange={(e) => setPrepDraft({ ...prepDraft, startDate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <input type="text" required placeholder="Description (e.g., Annual Fire Insurance) *" value={prepDraft.description} onChange={(e) => setPrepDraft({ ...prepDraft, description: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              <div className="grid grid-cols-3 gap-3">
                <input type="text" placeholder="Vendor" value={prepDraft.vendorName} onChange={(e) => setPrepDraft({ ...prepDraft, vendorName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="number" step="0.01" required placeholder="Total Amount *" value={prepDraft.totalAmount} onChange={(e) => setPrepDraft({ ...prepDraft, totalAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" min={1} placeholder="Months" value={prepDraft.termMonths} onChange={(e) => setPrepDraft({ ...prepDraft, termMonths: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'deferred-revenue' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <input type="text" required placeholder="Customer Name *" value={defDraft.customerName} onChange={(e) => setDefDraft({ ...defDraft, customerName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="date" value={defDraft.startDate} onChange={(e) => setDefDraft({ ...defDraft, startDate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <input type="text" placeholder="Description (e.g., Annual Retainer)" value={defDraft.description} onChange={(e) => setDefDraft({ ...defDraft, description: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              <div className="grid grid-cols-2 gap-3">
                <input type="number" step="0.01" required placeholder="Total Amount *" value={defDraft.totalAmount} onChange={(e) => setDefDraft({ ...defDraft, totalAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" min={1} placeholder="Term (Months)" value={defDraft.termMonths} onChange={(e) => setDefDraft({ ...defDraft, termMonths: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'accruals' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <input type="date" value={accDraft.accrualDate} onChange={(e) => setAccDraft({ ...accDraft, accrualDate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="number" step="0.01" required placeholder="Amount *" value={accDraft.amount} onChange={(e) => setAccDraft({ ...accDraft, amount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <input type="text" required placeholder="Description (e.g., Accrued Electricity) *" value={accDraft.description} onChange={(e) => setAccDraft({ ...accDraft, description: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              <div className="grid grid-cols-2 gap-3">
                <input type="text" placeholder="Expense Account" value={accDraft.expenseAccount} onChange={(e) => setAccDraft({ ...accDraft, expenseAccount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="text" placeholder="Liability Account" value={accDraft.liabilityAccount} onChange={(e) => setAccDraft({ ...accDraft, liabilityAccount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
            </>
          )}
          {activeTab === 'pdc-register' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <select value={pdcDraft.direction} onChange={(e) => setPdcDraft({ ...pdcDraft, direction: e.target.value as 'Received' | 'Issued' })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"><option value="Received">Received</option><option value="Issued">Issued</option></select>
                <input type="text" required placeholder="Check No. *" value={pdcDraft.checkNo} onChange={(e) => setPdcDraft({ ...pdcDraft, checkNo: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
                <input type="text" placeholder="Bank" value={pdcDraft.bankName} onChange={(e) => setPdcDraft({ ...pdcDraft, bankName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <input type="text" required placeholder="Party Name *" value={pdcDraft.partyName} onChange={(e) => setPdcDraft({ ...pdcDraft, partyName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="date" title="Maturity Date" value={pdcDraft.maturityDate} onChange={(e) => setPdcDraft({ ...pdcDraft, maturityDate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="number" step="0.01" required placeholder="Amount *" value={pdcDraft.amount} onChange={(e) => setPdcDraft({ ...pdcDraft, amount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'fx-revaluation' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <select value={fxDraft.accountType} onChange={(e) => setFxDraft({ ...fxDraft, accountType: e.target.value as FxRevaluationEntry['accountType'] })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"><option value="AR">AR</option><option value="AP">AP</option><option value="Bank">Bank</option><option value="Loan">Loan</option></select>
                <input type="text" required placeholder="Party / Account *" value={fxDraft.partyOrAccount} onChange={(e) => setFxDraft({ ...fxDraft, partyOrAccount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="text" placeholder="Currency (USD)" value={fxDraft.currency} onChange={(e) => setFxDraft({ ...fxDraft, currency: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <input type="number" step="0.01" required placeholder="Foreign Amt *" value={fxDraft.foreignAmount} onChange={(e) => setFxDraft({ ...fxDraft, foreignAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.0001" required placeholder="Booking Rate *" value={fxDraft.bookingRate} onChange={(e) => setFxDraft({ ...fxDraft, bookingRate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.0001" required placeholder="Closing Rate *" value={fxDraft.closingRate} onChange={(e) => setFxDraft({ ...fxDraft, closingRate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'card-ewallet' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <input type="date" value={cardDraft.date} onChange={(e) => setCardDraft({ ...cardDraft, date: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="text" placeholder="Instrument (GCash / Maya / Card)" value={cardDraft.instrument} onChange={(e) => setCardDraft({ ...cardDraft, instrument: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <input type="text" required placeholder="Merchant / Party *" value={cardDraft.merchantOrParty} onChange={(e) => setCardDraft({ ...cardDraft, merchantOrParty: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              <div className="grid grid-cols-2 gap-3">
                <input type="number" step="0.01" placeholder="Charge / Outflow" value={cardDraft.chargeOut} onChange={(e) => setCardDraft({ ...cardDraft, chargeOut: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Payment / Top-Up" value={cardDraft.paymentIn} onChange={(e) => setCardDraft({ ...cardDraft, paymentIn: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'po-grni' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <input type="text" required placeholder="PO No. *" value={poDraft.poNumber} onChange={(e) => setPoDraft({ ...poDraft, poNumber: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
                <input type="text" placeholder="RR No." value={poDraft.rrNumber} onChange={(e) => setPoDraft({ ...poDraft, rrNumber: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
                <input type="text" required placeholder="Supplier *" value={poDraft.supplierName} onChange={(e) => setPoDraft({ ...poDraft, supplierName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <input type="number" step="0.01" required placeholder="PO Amount *" value={poDraft.poAmount} onChange={(e) => setPoDraft({ ...poDraft, poAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Received Amt" value={poDraft.receivedAmount} onChange={(e) => setPoDraft({ ...poDraft, receivedAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Invoiced Amt" value={poDraft.invoicedAmount} onChange={(e) => setPoDraft({ ...poDraft, invoicedAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'consignment' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <select value={consDraft.mode} onChange={(e) => setConsDraft({ ...consDraft, mode: e.target.value as ConsignmentEntry['mode'] })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"><option value="Consignment In">Consignment In</option><option value="Consignment Out">Consignment Out</option></select>
                <input type="text" required placeholder="Partner *" value={consDraft.partnerName} onChange={(e) => setConsDraft({ ...consDraft, partnerName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="text" required placeholder="Item Name *" value={consDraft.itemName} onChange={(e) => setConsDraft({ ...consDraft, itemName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div className="grid grid-cols-4 gap-3">
                <input type="number" required placeholder="Qty Deliv. *" value={consDraft.qtyDelivered} onChange={(e) => setConsDraft({ ...consDraft, qtyDelivered: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" placeholder="Qty Sold" value={consDraft.qtySold} onChange={(e) => setConsDraft({ ...consDraft, qtySold: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" required placeholder="Unit Price *" value={consDraft.unitPrice} onChange={(e) => setConsDraft({ ...consDraft, unitPrice: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Comm %" value={consDraft.commissionPct} onChange={(e) => setConsDraft({ ...consDraft, commissionPct: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'budget-actual' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <input type="text" placeholder="Period (YYYY-MM)" value={budDraft.period} onChange={(e) => setBudDraft({ ...budDraft, period: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
                <input type="text" placeholder="Department" value={budDraft.department} onChange={(e) => setBudDraft({ ...budDraft, department: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <select value={budDraft.accountType} onChange={(e) => setBudDraft({ ...budDraft, accountType: e.target.value as 'Revenue' | 'Expense' })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"><option value="Expense">Expense</option><option value="Revenue">Revenue</option></select>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <input type="text" required placeholder="COA Account Title *" value={budDraft.accountTitle} onChange={(e) => setBudDraft({ ...budDraft, accountTitle: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="number" step="0.01" required placeholder="Budget Amt *" value={budDraft.budgetAmount} onChange={(e) => setBudDraft({ ...budDraft, budgetAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Actual Override (opt)" value={budDraft.actualOverride} onChange={(e) => setBudDraft({ ...budDraft, actualOverride: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'intercompany' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <input type="text" required placeholder="Affiliate / Branch Name *" value={icDraft.affiliateName} onChange={(e) => setIcDraft({ ...icDraft, affiliateName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <select value={icDraft.entryType} onChange={(e) => setIcDraft({ ...icDraft, entryType: e.target.value as IntercompanyEntry['entryType'] })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                  <option value="Due From Affiliate">Due From Affiliate</option><option value="Due To Affiliate">Due To Affiliate</option><option value="Intercompany Revenue">Intercompany Revenue</option><option value="Intercompany Expense">Intercompany Expense</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input type="text" placeholder="Description" value={icDraft.description} onChange={(e) => setIcDraft({ ...icDraft, description: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="number" step="0.01" required placeholder="Amount *" value={icDraft.amount} onChange={(e) => setIcDraft({ ...icDraft, amount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'importation-sli' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <input type="text" required placeholder="BOC IEIRD No. *" value={impDraft.ieirdNo} onChange={(e) => setImpDraft({ ...impDraft, ieirdNo: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
                <input type="date" value={impDraft.assessmentDate} onChange={(e) => setImpDraft({ ...impDraft, assessmentDate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="text" required placeholder="Exporter / Supplier *" value={impDraft.supplierName} onChange={(e) => setImpDraft({ ...impDraft, supplierName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div className="grid grid-cols-4 gap-3">
                <input type="number" step="0.01" required placeholder="Dutiable Val *" value={impDraft.dutiableValue} onChange={(e) => setImpDraft({ ...impDraft, dutiableValue: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Customs Duty" value={impDraft.customsDuty} onChange={(e) => setImpDraft({ ...impDraft, customsDuty: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Freight/Ins." value={impDraft.freightAndInsurance} onChange={(e) => setImpDraft({ ...impDraft, freightAndInsurance: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Brokerage" value={impDraft.brokerageAndOther} onChange={(e) => setImpDraft({ ...impDraft, brokerageAndOther: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'pfrs16-lease' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <input type="text" required placeholder="Lessor Name *" value={leaseDraft.lessorName} onChange={(e) => setLeaseDraft({ ...leaseDraft, lessorName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="text" required placeholder="Leased Asset (e.g., Main Office) *" value={leaseDraft.leasedAsset} onChange={(e) => setLeaseDraft({ ...leaseDraft, leasedAsset: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div className="grid grid-cols-4 gap-3">
                <input type="date" value={leaseDraft.startDate} onChange={(e) => setLeaseDraft({ ...leaseDraft, startDate: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
                <input type="number" required placeholder="Term (Mos)" value={leaseDraft.termMonths} onChange={(e) => setLeaseDraft({ ...leaseDraft, termMonths: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" required placeholder="Monthly Rent *" value={leaseDraft.monthlyRent} onChange={(e) => setLeaseDraft({ ...leaseDraft, monthlyRent: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="IBR % p.a." value={leaseDraft.annualIbrPct} onChange={(e) => setLeaseDraft({ ...leaseDraft, annualIbrPct: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          {activeTab === 'nolco-mcit' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <input type="number" required placeholder="Tax Year *" value={nolcoDraft.taxYear} onChange={(e) => setNolcoDraft({ ...nolcoDraft, taxYear: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
                <select value={nolcoDraft.type} onChange={(e) => setNolcoDraft({ ...nolcoDraft, type: e.target.value as 'NOLCO' | 'Excess MCIT' })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"><option value="NOLCO">NOLCO</option><option value="Excess MCIT">Excess MCIT</option></select>
                <input type="number" step="0.01" required placeholder="Original Amt *" value={nolcoDraft.originalAmount} onChange={(e) => setNolcoDraft({ ...nolcoDraft, originalAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input type="number" step="0.01" placeholder="Applied To Date" value={nolcoDraft.appliedAmount} onChange={(e) => setNolcoDraft({ ...nolcoDraft, appliedAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
                <input type="number" step="0.01" placeholder="Expired Amt" value={nolcoDraft.expiredAmount} onChange={(e) => setNolcoDraft({ ...nolcoDraft, expiredAmount: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700">Save Record</button>
          </div>
        </form>
      </Modal>

      {/* PFRS 16 SCHEDULE MODAL */}
      <Modal open={Boolean(leaseScheduleTarget)} onClose={() => setLeaseScheduleTarget(null)} title={leaseScheduleTarget ? `PFRS 16 Schedule — ${leaseScheduleTarget.leaseNo} (${leaseScheduleTarget.leasedAsset})` : 'PFRS 16 Schedule'} size="xl">
        {leaseSchedule && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-2.5"><div className="text-[10px] uppercase text-slate-500">Initial PV (ROU / Liability)</div><div className="font-mono font-black text-sm">₱{formatPeso(leaseSchedule.initialPv)}</div></div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-2.5"><div className="text-[10px] uppercase text-slate-500">Total Lease Payments</div><div className="font-mono font-black text-sm">₱{formatPeso(leaseSchedule.totalPayments)}</div></div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-2.5"><div className="text-[10px] uppercase text-slate-500">Total Interest Expense</div><div className="font-mono font-black text-sm">₱{formatPeso(leaseSchedule.totalInterest)}</div></div>
            </div>
            <div className="max-h-[55vh] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800 sticky top-0 text-[10px] uppercase">
                  <tr>
                    <th className="px-2 py-1.5 text-left">#</th><th className="px-2 py-1.5 text-left">Due</th><th className="px-2 py-1.5 text-right">Payment</th>
                    <th className="px-2 py-1.5 text-right">Interest</th><th className="px-2 py-1.5 text-right">Principal</th><th className="px-2 py-1.5 text-right">Ending Liab.</th>
                    <th className="px-2 py-1.5 text-right">ROU Amort.</th><th className="px-2 py-1.5 text-right">Ending ROU</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {leaseSchedule.rows.map((r) => (
                    <tr key={r.period}>
                      <td className="px-2 py-1 font-mono">{r.period}</td><td className="px-2 py-1 font-mono">{r.dueDate}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPeso(r.leasePayment)}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums text-amber-700">{formatPeso(r.interestExpense)}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums text-emerald-700">{formatPeso(r.principalReduction)}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums font-bold">{formatPeso(r.closingLiability)}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPeso(r.rouAmortization)}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums font-bold">{formatPeso(r.closingRouAsset)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
