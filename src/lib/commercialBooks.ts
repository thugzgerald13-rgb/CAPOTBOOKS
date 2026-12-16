import type { Client } from '../types';
import { getLocalTodayIso, parseDateToISO } from './utils';
import { writeJsonStorage } from './specializedBooks';

export type CommercialBookTab =
  | 'prepayments'
  | 'deferred-revenue'
  | 'accruals'
  | 'pdc-register'
  | 'fx-revaluation'
  | 'card-ewallet'
  | 'po-grni'
  | 'consignment'
  | 'budget-actual'
  | 'intercompany'
  | 'importation-sli'
  | 'pfrs16-lease'
  | 'nolco-mcit';

export interface PrepaymentEntry {
  id: string;
  refNo: string;
  description: string;
  vendorName: string;
  assetAccount: string;
  expenseAccount: string;
  startDate: string;
  totalAmount: number;
  termMonths: number;
  monthsAmortized: number;
}

export interface DeferredRevenueEntry {
  id: string;
  refNo: string;
  customerName: string;
  description: string;
  liabilityAccount: string;
  revenueAccount: string;
  startDate: string;
  totalAmount: number;
  termMonths: number;
  monthsRecognized: number;
}

export interface AccrualEntry {
  id: string;
  refNo: string;
  accrualDate: string;
  reversalDate: string;
  description: string;
  expenseAccount: string;
  liabilityAccount: string;
  amount: number;
  status: 'Accrued' | 'Reversed';
  jvRef?: string;
  reversalJvRef?: string;
}

export interface PdcEntry {
  id: string;
  direction: 'Received' | 'Issued';
  checkNo: string;
  bankName: string;
  partyName: string;
  issueDate: string;
  maturityDate: string;
  amount: number;
  referenceInvoice: string;
  status: 'Pending' | 'Deposited' | 'Cleared' | 'Bounced' | 'Cancelled';
  notes: string;
}

export interface FxRevaluationEntry {
  id: string;
  date: string;
  accountType: 'AR' | 'AP' | 'Bank' | 'Loan';
  partyOrAccount: string;
  refNo: string;
  currency: string;
  foreignAmount: number;
  bookingRate: number;
  closingRate: number;
  notes: string;
  postedJvRef?: string;
}

export interface CardEwalletEntry {
  id: string;
  date: string;
  instrument: string;
  refNo: string;
  merchantOrParty: string;
  categoryAccount: string;
  chargeOut: number;
  paymentIn: number;
  reconciled: boolean;
}

export interface PoGrniEntry {
  id: string;
  poNumber: string;
  rrNumber: string;
  date: string;
  supplierName: string;
  description: string;
  poAmount: number;
  receivedAmount: number;
  invoicedAmount: number;
  status: 'Open PO' | 'GRNI Accrued' | 'Fully Invoiced' | 'Cancelled';
}

export interface ConsignmentEntry {
  id: string;
  date: string;
  mode: 'Consignment In' | 'Consignment Out';
  docNo: string;
  partnerName: string;
  itemName: string;
  qtyDelivered: number;
  qtySold: number;
  qtyReturned: number;
  unitPrice: number;
  commissionPct: number;
}

export interface BudgetActualEntry {
  id: string;
  period: string; // YYYY or YYYY-MM
  department: string;
  accountTitle: string;
  accountType: 'Revenue' | 'Expense';
  budgetAmount: number;
  actualOverride?: number;
}

export interface IntercompanyEntry {
  id: string;
  date: string;
  refNo: string;
  affiliateName: string;
  entryType: 'Due From Affiliate' | 'Due To Affiliate' | 'Intercompany Revenue' | 'Intercompany Expense';
  description: string;
  amount: number;
  eliminated: boolean;
}

export interface ImportationSliEntry {
  id: string;
  ieirdNo: string;
  assessmentDate: string;
  supplierName: string;
  countryOfOrigin: string;
  description: string;
  dutiableValue: number;
  customsDuty: number;
  freightAndInsurance: number;
  brokerageAndOther: number;
  vatExemptPortion: number;
  /** Under BOC IEIRD / NIRC Sec. 107, Dutiable Value is already CIF (includes Freight & Insurance). Defaults to true. */
  dutiableIsCif?: boolean;
}

export interface Pfrs16LeaseRecord {
  id: string;
  leaseNo: string;
  lessorName: string;
  leasedAsset: string;
  startDate: string;
  termMonths: number;
  monthlyRent: number;
  annualIbrPct: number;
  notes: string;
}

export interface Pfrs16ScheduleRow {
  period: number;
  dueDate: string;
  openingLiability: number;
  leasePayment: number;
  interestExpense: number;
  principalReduction: number;
  closingLiability: number;
  rouAmortization: number;
  closingRouAsset: number;
}

export interface NolcoMcitEntry {
  id: string;
  taxYear: number;
  type: 'NOLCO' | 'Excess MCIT';
  expiryYear: number;
  originalAmount: number;
  appliedAmount: number;
  expiredAmount: number;
  notes: string;
}

export interface CommercialBooksStore {
  prepayments: PrepaymentEntry[];
  deferredRevenues: DeferredRevenueEntry[];
  accruals: AccrualEntry[];
  pdcEntries: PdcEntry[];
  fxEntries: FxRevaluationEntry[];
  cardEwalletEntries: CardEwalletEntry[];
  poGrniEntries: PoGrniEntry[];
  consignmentEntries: ConsignmentEntry[];
  budgetEntries: BudgetActualEntry[];
  intercompanyEntries: IntercompanyEntry[];
  importationEntries: ImportationSliEntry[];
  pfrs16Leases: Pfrs16LeaseRecord[];
  nolcoMcitEntries: NolcoMcitEntry[];
}

const COMMERCIAL_STORAGE_PREFIX = 'capotbooks_dev_commercial_books_v1';

export const EMPTY_COMMERCIAL_STORE: CommercialBooksStore = {
  prepayments: [],
  deferredRevenues: [],
  accruals: [],
  pdcEntries: [],
  fxEntries: [],
  cardEwalletEntries: [],
  poGrniEntries: [],
  consignmentEntries: [],
  budgetEntries: [],
  intercompanyEntries: [],
  importationEntries: [],
  pfrs16Leases: [],
  nolcoMcitEntries: [],
};

export function loadCommercialBooksStore(clientId: string): CommercialBooksStore {
  try {
    const raw = window.localStorage.getItem(`${COMMERCIAL_STORAGE_PREFIX}:${clientId}`);
    if (!raw) return { ...EMPTY_COMMERCIAL_STORE };
    const parsed = JSON.parse(raw) as Partial<CommercialBooksStore>;
    return {
      prepayments: Array.isArray(parsed.prepayments) ? parsed.prepayments : [],
      deferredRevenues: Array.isArray(parsed.deferredRevenues) ? parsed.deferredRevenues : [],
      accruals: Array.isArray(parsed.accruals) ? parsed.accruals : [],
      pdcEntries: Array.isArray(parsed.pdcEntries) ? parsed.pdcEntries : [],
      fxEntries: Array.isArray(parsed.fxEntries) ? parsed.fxEntries : [],
      cardEwalletEntries: Array.isArray(parsed.cardEwalletEntries) ? parsed.cardEwalletEntries : [],
      poGrniEntries: Array.isArray(parsed.poGrniEntries) ? parsed.poGrniEntries : [],
      consignmentEntries: Array.isArray(parsed.consignmentEntries) ? parsed.consignmentEntries : [],
      budgetEntries: Array.isArray(parsed.budgetEntries) ? parsed.budgetEntries : [],
      intercompanyEntries: Array.isArray(parsed.intercompanyEntries) ? parsed.intercompanyEntries : [],
      importationEntries: Array.isArray(parsed.importationEntries) ? parsed.importationEntries : [],
      pfrs16Leases: Array.isArray(parsed.pfrs16Leases) ? parsed.pfrs16Leases : [],
      nolcoMcitEntries: Array.isArray(parsed.nolcoMcitEntries) ? parsed.nolcoMcitEntries : [],
    };
  } catch {
    return { ...EMPTY_COMMERCIAL_STORE };
  }
}

export function saveCommercialBooksStore(clientId: string, store: CommercialBooksStore): { ok: boolean; error?: string } {
  return writeJsonStorage(`${COMMERCIAL_STORAGE_PREFIX}:${clientId}`, store);
}

export function computeNextMonthFirstDay(isoDate: string): string {
  const base = parseDateToISO(isoDate) || getLocalTodayIso();
  const [y, m] = base.split('-').map((n) => parseInt(n, 10) || 1);
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

export function computeFxMetrics(entry: FxRevaluationEntry): {
  bookedPhp: number;
  revaluedPhp: number;
  unrealizedGainLoss: number;
} {
  const f = Number(entry.foreignAmount) || 0;
  const bookedPhp = Math.round(f * (Number(entry.bookingRate) || 0) * 100) / 100;
  const revaluedPhp = Math.round(f * (Number(entry.closingRate) || 0) * 100) / 100;
  const isAsset = entry.accountType === 'AR' || entry.accountType === 'Bank';
  // For Assets (AR/Bank): higher closing rate = gain. For Liabilities (AP/Loan): higher closing rate = loss.
  const rawDiff = isAsset ? (revaluedPhp - bookedPhp) : (bookedPhp - revaluedPhp);
  return {
    bookedPhp,
    revaluedPhp,
    unrealizedGainLoss: Math.round(rawDiff * 100) / 100,
  };
}

export function computeImportationTotals(entry: ImportationSliEntry): {
  totalLandedCost: number;
  vatableLandedCost: number;
  importVat: number;
  totalCashOutlay: number;
} {
  const freightAddOn = entry.dutiableIsCif === false ? (Number(entry.freightAndInsurance) || 0) : 0;
  const totalLandedCost = Math.round((
    (Number(entry.dutiableValue) || 0)
    + (Number(entry.customsDuty) || 0)
    + freightAddOn
    + (Number(entry.brokerageAndOther) || 0)
  ) * 100) / 100;
  const exempt = Math.max(0, Math.min(totalLandedCost, Number(entry.vatExemptPortion) || 0));
  const vatableLandedCost = Math.round((totalLandedCost - exempt) * 100) / 100;
  const importVat = Math.round(vatableLandedCost * 0.12 * 100) / 100;
  return {
    totalLandedCost,
    vatableLandedCost,
    importVat,
    totalCashOutlay: Math.round((totalLandedCost + importVat) * 100) / 100,
  };
}

export function computePfrs16Schedule(lease: Pfrs16LeaseRecord): {
  initialPv: number;
  totalPayments: number;
  totalInterest: number;
  rows: Pfrs16ScheduleRow[];
} {
  const n = Math.max(1, Math.min(360, Math.floor(Number(lease.termMonths) || 1)));
  const pmt = Number(lease.monthlyRent) || 0;
  const r = (Number(lease.annualIbrPct) || 0) / 100 / 12;
  if (pmt <= 0) return { initialPv: 0, totalPayments: 0, totalInterest: 0, rows: [] };

  const initialPvRaw = r === 0 ? pmt * n : pmt * ((1 - Math.pow(1 + r, -n)) / r);
  const initialPv = Math.round(initialPvRaw * 100) / 100;
  const monthlyRouAmort = Math.round((initialPv / n) * 100) / 100;

  const baseIso = parseDateToISO(lease.startDate) || getLocalTodayIso();
  const [y0, m0, d0] = baseIso.split('-').map((x) => parseInt(x, 10) || 1);

  let liability = initialPv;
  let rou = initialPv;
  let totalInterest = 0;
  const rows: Pfrs16ScheduleRow[] = [];

  for (let i = 1; i <= n; i++) {
    const lastDay = new Date(Date.UTC(y0, m0 + i, 0)).getUTCDate();
    const due = new Date(Date.UTC(y0, m0 - 1 + i, Math.min(d0, lastDay)));
    const dueIso = `${due.getUTCFullYear()}-${String(due.getUTCMonth() + 1).padStart(2, '0')}-${String(due.getUTCDate()).padStart(2, '0')}`;
    const interest = Math.round(liability * r * 100) / 100;
    let principal = Math.round((pmt - interest) * 100) / 100;
    let payment = Math.round(pmt * 100) / 100;
    if (i === n || principal > liability) {
      principal = Math.round(liability * 100) / 100;
      payment = Math.round((principal + interest) * 100) / 100;
    }
    const closingLiability = Math.round((liability - principal) * 100) / 100;
    const rouAmort = i === n ? Math.round(rou * 100) / 100 : monthlyRouAmort;
    const closingRouAsset = Math.round((rou - rouAmort) * 100) / 100;
    totalInterest = Math.round((totalInterest + interest) * 100) / 100;

    rows.push({
      period: i,
      dueDate: dueIso,
      openingLiability: liability,
      leasePayment: payment,
      interestExpense: interest,
      principalReduction: principal,
      closingLiability: Math.abs(closingLiability) < 0.005 ? 0 : closingLiability,
      rouAmortization: rouAmort,
      closingRouAsset: Math.abs(closingRouAsset) < 0.005 ? 0 : closingRouAsset,
    });
    liability = closingLiability;
    rou = closingRouAsset;
  }

  return {
    initialPv,
    totalPayments: Math.round(rows.reduce((s, row) => s + row.leasePayment, 0) * 100) / 100,
    totalInterest,
    rows,
  };
}

export function buildMergedPoGrniRows(client: Client, manualRows: PoGrniEntry[]): PoGrniEntry[] {
  const autoRows: PoGrniEntry[] = (client.purchaseOrders || [])
    .filter((po) => po.status !== 'Cancelled')
    .map((po) => {
      const matchingRr = (client.receivingReports || []).filter((rr) => rr.poId === po.id);
      const rrNo = matchingRr.map((r) => r.id).join(', ') || '—';
      const receivedAmt = matchingRr.reduce(
        (s, rr) => s + (rr.items || []).reduce((ls, item) => ls + (Number(item.qtyReceived) || 0) * (Number(item.unitPrice) || 0), 0),
        0,
      );
      const matchingInv = (client.payableInvoices || []).filter((inv) => inv.poId === po.id && inv.status !== 'Cancelled');
      const invAmt = matchingInv.reduce((s, inv) => s + (Number(inv.totalAmount) || 0), 0);
      const poAmt = Number(po.totalAmount) || 0;
      const status: PoGrniEntry['status'] = invAmt >= poAmt && poAmt > 0
        ? 'Fully Invoiced'
        : receivedAmt > invAmt
          ? 'GRNI Accrued'
          : 'Open PO';
      const itemDesc = (po.items || []).map((i) => i.description).filter(Boolean).slice(0, 2).join(', ');
      return {
        id: `auto_po_${po.id}`,
        poNumber: po.id,
        rrNumber: rrNo,
        date: parseDateToISO(po.date) || po.date || '',
        supplierName: po.supplierName || '—',
        description: itemDesc || 'Purchase Order',
        poAmount: poAmt,
        receivedAmount: receivedAmt,
        invoicedAmount: invAmt,
        status,
      };
    });
  return [...autoRows, ...manualRows].sort((a, b) => a.date.localeCompare(b.date) || a.poNumber.localeCompare(b.poNumber));
}

export function computeActualForBudgetLine(client: Client, line: BudgetActualEntry): number {
  if (typeof line.actualOverride === 'number' && Number.isFinite(line.actualOverride)) {
    return line.actualOverride;
  }
  const acctNorm = line.accountTitle.trim().toLowerCase();
  const periodPrefix = line.period.trim();
  let total = 0;

  const isVoided = (r: any) => Boolean(r?.isVoided || r?.is_voided || String(r?.status || '').toLowerCase() === 'voided' || String(r?.eisStatus || '').toLowerCase() === 'cancelled');

  if (line.accountType === 'Revenue') {
    (client.sales || []).forEach((s) => {
      if (isVoided(s)) return;
      const iso = parseDateToISO(s.date) || s.date || '';
      if (periodPrefix && !iso.startsWith(periodPrefix)) return;
      if (String(s.incomeType || '').trim().toLowerCase() === acctNorm) {
        total += Number(s.netOfVat ?? s.amount) || 0;
      }
    });
  } else {
    (client.purchases || []).forEach((p) => {
      if (isVoided(p)) return;
      const iso = parseDateToISO(p.date) || p.date || '';
      if (periodPrefix && !iso.startsWith(periodPrefix)) return;
      const splits = [
        ...(Array.isArray(p.paymentEntries) ? p.paymentEntries : []),
        ...(Array.isArray(p.otherPaymentEntries) ? p.otherPaymentEntries : []),
      ];
      if (splits.length > 0) {
        splits.forEach((sp) => {
          if (String(sp.accountTitle || '').trim().toLowerCase() === acctNorm) {
            total += Number(sp.amount) || 0;
          }
        });
      } else if (String(p.accountTitle || '').trim().toLowerCase() === acctNorm) {
        total += (Number(p.amount) || 0) + (Number(p.exemptAmount) || 0) + (Number(p.zeroRatedAmount) || 0);
      }
    });
  }

  (client.journalVouchers || []).forEach((jv) => {
    if (isVoided(jv)) return;
    const iso = parseDateToISO(jv.date) || jv.date || '';
    if (periodPrefix && !iso.startsWith(periodPrefix)) return;
    (jv.lines || []).forEach((l) => {
      if (String(l.accountName || '').trim().toLowerCase() === acctNorm) {
        total += line.accountType === 'Revenue'
          ? (Number(l.credit) || 0) - (Number(l.debit) || 0)
          : (Number(l.debit) || 0) - (Number(l.credit) || 0);
      }
    });
  });

  return Math.round(total * 100) / 100;
}
