import type { Client, DebitCreditMemo, JournalVoucher } from '../types';
import { getLocalTodayIso, parseDateToISO } from './utils';

export type SpecializedBookTab =
  | 'sales-returns'
  | 'purchase-returns'
  | 'cash-book'
  | 'petty-cash'
  | 'check-voucher-register'
  | 'project-ledger'
  | 'loan-equity';

export interface ReturnsJournalRow {
  id: string;
  date: string;
  memoNo: string;
  invoiceNumber: string;
  partyName: string;
  partyTin: string;
  partyAddress: string;
  vatType: string;
  grossAmount: number;
  netOfVat: number;
  vatAmount: number;
  reason: string;
  source: 'memo';
}

export interface CashBookRow {
  id: string;
  date: string;
  sourceBook: 'CRJ' | 'CDJ' | 'Sales' | 'Purchases' | 'JV';
  referenceNo: string;
  accountLabel: string;
  partyName: string;
  particulars: string;
  cashIn: number;
  cashOut: number;
  runningBalance: number;
}

export interface PettyCashConfig {
  fundName: string;
  custodian: string;
  imprestLimit: number;
  replenishThreshold: number;
}

export interface PettyCashEntry {
  id: string;
  pcvNo: string;
  date: string;
  type: 'disbursement' | 'replenishment';
  payee: string;
  particulars: string;
  expenseAccount: string;
  receiptNo: string;
  amount: number;
  replenished: boolean;
  replenishedJvRef?: string;
}

export interface PettyCashStore {
  config: PettyCashConfig;
  entries: PettyCashEntry[];
}

export interface CheckVoucherRegisterRow {
  id: string;
  date: string;
  docType: 'CV' | 'JV' | 'CHK' | 'CM' | 'DM';
  voucherNo: string;
  checkNo: string;
  bankName: string;
  payeeOrParty: string;
  particulars: string;
  amount: number;
  status: string;
  source: string;
}

export interface SequenceGapAlert {
  docType: string;
  prefix: string;
  missingNumbers: string[];
}

export interface ProjectDefinition {
  id: string;
  code: string;
  name: string;
  clientOrDept: string;
  budget: number;
  status: 'Active' | 'Completed' | 'On Hold';
  startDate: string;
}

export interface ProjectLedgerEntry {
  id: string;
  projectId: string;
  date: string;
  referenceNo: string;
  entryType: 'Revenue' | 'Direct Cost' | 'Overhead';
  accountTitle: string;
  particulars: string;
  amount: number;
}

export interface ProjectLedgerStore {
  projects: ProjectDefinition[];
  entries: ProjectLedgerEntry[];
}

export interface LoanRecord {
  id: string;
  loanNo: string;
  lenderName: string;
  startDate: string;
  principal: number;
  annualInterestRatePct: number;
  termMonths: number;
  status: 'Active' | 'Paid Off';
  notes: string;
}

export interface LoanAmortizationRow {
  period: number;
  dueDate: string;
  beginningBalance: number;
  monthlyPayment: number;
  interestPortion: number;
  principalPortion: number;
  endingBalance: number;
}

export interface EquityRegisterEntry {
  id: string;
  date: string;
  certificateOrRefNo: string;
  holderName: string;
  entryType: 'Capital Contribution' | 'Additional Paid-In Capital' | 'Drawings' | 'Cash Dividend' | 'Stock Dividend' | 'Capital Withdrawal';
  shares: number;
  parValue: number;
  amount: number;
  notes: string;
}

export interface LoanEquityStore {
  loans: LoanRecord[];
  equityEntries: EquityRegisterEntry[];
}

const STORAGE_PREFIX = 'capotbooks_dev_specialized_books_v1';

export function sanitizeCsvCell(value: unknown): string {
  const s = String(value ?? '');
  if (/^[\s\r\n]*[=+\-@]|^[\t\r\n]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function isRecordVoided(r: any): boolean {
  if (!r) return false;
  return Boolean(
    r.isVoided
    || r.is_voided
    || String(r.status || '').toLowerCase() === 'voided'
    || String(r.eisStatus || '').toLowerCase() === 'cancelled',
  );
}

export function formatPeso(amount: number): string {
  const num = Number(amount) || 0;
  const abs = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return num < -0.004 ? `(${abs})` : abs;
}

export function isIsoDateInRange(rawDate: string | undefined | null, from: string, to: string): boolean {
  const iso = parseDateToISO(rawDate) || String(rawDate || '').slice(0, 10);
  if (!iso) return !from && !to;
  if (from && iso < from) return false;
  if (to && iso > to) return false;
  return true;
}

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonStorage<T>(key: string, value: T): { ok: boolean; error?: string } {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return { ok: true };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'QuotaExceededError'
        ? 'Browser storage quota exceeded. Export and archive older entries before saving more.'
        : 'Unable to save to browser storage.',
    };
  }
}

export function loadPettyCashStore(clientId: string): PettyCashStore {
  return readJsonStorage<PettyCashStore>(`${STORAGE_PREFIX}:petty_cash:${clientId}`, {
    config: {
      fundName: 'Petty Cash Fund',
      custodian: '',
      imprestLimit: 0,
      replenishThreshold: 0,
    },
    entries: [],
  });
}

export function savePettyCashStore(clientId: string, store: PettyCashStore): { ok: boolean; error?: string } {
  return writeJsonStorage(`${STORAGE_PREFIX}:petty_cash:${clientId}`, store);
}

export function loadProjectLedgerStore(clientId: string): ProjectLedgerStore {
  return readJsonStorage<ProjectLedgerStore>(`${STORAGE_PREFIX}:projects:${clientId}`, {
    projects: [],
    entries: [],
  });
}

export function saveProjectLedgerStore(clientId: string, store: ProjectLedgerStore): { ok: boolean; error?: string } {
  return writeJsonStorage(`${STORAGE_PREFIX}:projects:${clientId}`, store);
}

export function loadLoanEquityStore(clientId: string): LoanEquityStore {
  return readJsonStorage<LoanEquityStore>(`${STORAGE_PREFIX}:loan_equity:${clientId}`, {
    loans: [],
    equityEntries: [],
  });
}

export function saveLoanEquityStore(clientId: string, store: LoanEquityStore): { ok: boolean; error?: string } {
  return writeJsonStorage(`${STORAGE_PREFIX}:loan_equity:${clientId}`, store);
}

function computeVatBreakdown(gross: number, vatType: string, explicitNet?: number, explicitVat?: number): { net: number; vat: number } {
  if (typeof explicitNet === 'number' && typeof explicitVat === 'number' && (explicitNet > 0 || explicitVat > 0)) {
    return { net: explicitNet, vat: explicitVat };
  }
  const vt = String(vatType || 'VATable').toLowerCase();
  if (vt.includes('exempt') || vt.includes('non-vat') || vt.includes('zero')) {
    return { net: gross, vat: 0 };
  }
  const net = Math.round((gross / 1.12) * 100) / 100;
  const vat = Math.round((gross - net) * 100) / 100;
  return { net, vat };
}

export function buildReturnsJournalRows(
  memos: DebitCreditMemo[] | undefined,
  kind: 'sales-returns' | 'purchase-returns',
  periodFrom: string,
  periodTo: string,
  search: string,
): ReturnsJournalRow[] {
  const list = memos || [];
  const q = search.trim().toLowerCase();

  return list
    .filter((m) => {
      if (isRecordVoided(m)) return false;
      const typeNorm = String(m.type || '').toLowerCase();
      const partyNorm = String(m.partyType || '').toLowerCase();
      const isSalesReturn = typeNorm === 'credit' && (!partyNorm || partyNorm === 'customer');
      const isPurchaseReturn = typeNorm === 'debit' && (!partyNorm || partyNorm === 'supplier');
      if (kind === 'sales-returns' && !isSalesReturn) return false;
      if (kind === 'purchase-returns' && !isPurchaseReturn) return false;
      if (!isIsoDateInRange(m.date, periodFrom, periodTo)) return false;
      if (!q) return true;
      const hay = [
        m.memoNo,
        m.invoiceNumber,
        m.customerName,
        m.supplierName,
        m.customerTin,
        m.reason,
      ].join(' ').toLowerCase();
      return hay.includes(q);
    })
    .map((m) => {
      const gross = Number(m.amount) || 0;
      const vatType = m.vatType || 'VATable';
      const { net, vat } = computeVatBreakdown(gross, vatType, m.netOfVat, m.vatAmount);
      return {
        id: m.id,
        date: parseDateToISO(m.date) || m.date || '',
        memoNo: m.memoNo || m.id.slice(0, 12),
        invoiceNumber: m.invoiceNumber || '—',
        partyName: kind === 'sales-returns'
          ? (m.customerName || m.supplierName || '—')
          : (m.supplierName || m.customerName || '—'),
        partyTin: m.customerTin || '—',
        partyAddress: m.customerAddress || '—',
        vatType,
        grossAmount: gross,
        netOfVat: net,
        vatAmount: vat,
        reason: m.reason || '—',
        source: 'memo' as const,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.memoNo.localeCompare(b.memoNo));
}

export function buildCashBookRows(
  client: Client,
  selectedAccount: string,
  openingBalance: number,
  periodFrom: string,
  periodTo: string,
  search: string,
): { rows: CashBookRow[]; accountOptions: string[]; totalIn: number; totalOut: number; endingBalance: number } {
  const accountSet = new Set<string>(['Cash on Hand']);
  (client.bankAccounts || []).forEach((b) => {
    const label = [b.bankName, b.accountNumber].filter(Boolean).join(' - ');
    if (label) accountSet.add(label);
  });

  const rawRows: Omit<CashBookRow, 'runningBalance'>[] = [];

  // Cash / Bank Sales inflows
  (client.sales || []).forEach((s) => {
    if (isRecordVoided(s)) return;
    const pm = String(s.paymentType || '').trim();
    if (!pm || pm === 'On Account' || pm === 'Credit Card') return;
    const label = pm === 'Cash' ? 'Cash on Hand' : pm;
    accountSet.add(label);
    rawRows.push({
      id: `sale_${s.id}`,
      date: parseDateToISO(s.date) || s.date || '',
      sourceBook: 'Sales',
      referenceNo: s.ref || `SI-${s.id}`,
      accountLabel: label,
      partyName: s.buyerName || 'Cash Customer',
      particulars: s.desc || s.incomeType || 'Cash/Bank Sale',
      cashIn: Number(s.amount) || 0,
      cashOut: 0,
    });
  });

  // Cash / Check / Bank Purchases outflows
  (client.purchases || []).forEach((p) => {
    if (isRecordVoided(p)) return;
    const pm = String(p.paymentMethod || '').trim();
    if (!pm || pm === 'On Account' || pm === 'Credit Card') return;
    const label = p.bankName ? String(p.bankName) : (pm === 'Cash' ? 'Cash on Hand' : pm);
    accountSet.add(label);
    const grossOut = (Number(p.amount) || 0)
      + (Number(p.inputTax) || 0)
      + (Number(p.exemptAmount) || 0)
      + (Number(p.zeroRatedAmount) || 0)
      - (p.withholdingOption === 'with' ? (Number(p.whtAmount) || 0) : 0);
    rawRows.push({
      id: `pur_${p.id}`,
      date: parseDateToISO(p.date) || p.date || '',
      sourceBook: 'Purchases',
      referenceNo: p.checkNumber ? `CHK ${p.checkNumber}` : (p.invoiceNo || `PUR-${p.id}`),
      accountLabel: label,
      partyName: p.supplierName || 'Supplier',
      particulars: p.transactionDetails || p.accountTitle || 'Cash/Bank Disbursement',
      cashIn: 0,
      cashOut: grossOut,
    });
  });

  // Journal Vouchers touching Cash or Bank accounts
  (client.journalVouchers || []).forEach((jv: JournalVoucher) => {
    if (isRecordVoided(jv)) return;
    (jv.lines || []).forEach((line, idx) => {
      const acct = String(line.accountName || '');
      if (!/\b(cash|bank|petty cash|gcash|maya)\b/i.test(acct)) return;
      accountSet.add(acct);
      rawRows.push({
        id: `jv_${jv.id}_${idx}`,
        date: parseDateToISO(jv.date) || jv.date || '',
        sourceBook: 'JV',
        referenceNo: jv.reference || jv.id,
        accountLabel: acct,
        partyName: '—',
        particulars: jv.memo || acct,
        cashIn: Number(line.debit) || 0,
        cashOut: Number(line.credit) || 0,
      });
    });
  });

  const q = search.trim().toLowerCase();
  const accountRows = rawRows
    .filter((r) => (selectedAccount === 'ALL' ? true : r.accountLabel === selectedAccount))
    .sort((a, b) => a.date.localeCompare(b.date) || a.referenceNo.localeCompare(b.referenceNo));

  let running = Number(openingBalance) || 0;
  let totalIn = 0;
  let totalOut = 0;
  const rows: CashBookRow[] = [];

  for (const r of accountRows) {
    if (periodFrom && r.date && r.date < periodFrom) {
      running = Math.round((running + r.cashIn - r.cashOut) * 100) / 100;
      continue;
    }
    if (!isIsoDateInRange(r.date, periodFrom, periodTo)) continue;
    running = Math.round((running + r.cashIn - r.cashOut) * 100) / 100;
    if (q && ![r.referenceNo, r.accountLabel, r.partyName, r.particulars, r.sourceBook].join(' ').toLowerCase().includes(q)) {
      continue;
    }
    totalIn += r.cashIn;
    totalOut += r.cashOut;
    rows.push({ ...r, runningBalance: running });
  }

  return {
    rows,
    accountOptions: Array.from(accountSet).sort(),
    totalIn,
    totalOut,
    endingBalance: running,
  };
}

export function buildCheckVoucherRegister(
  client: Client,
  docTypeFilter: string,
  statusFilter: string,
  periodFrom: string,
  periodTo: string,
  search: string,
): { rows: CheckVoucherRegisterRow[]; gapAlerts: SequenceGapAlert[] } {
  const all: CheckVoucherRegisterRow[] = [];

  const seenCvChecks = new Set<string>();
  (client.checkVouchers || []).forEach((cv) => {
    const chkNorm = String(cv.checkNumber || '').trim().toLowerCase();
    if (chkNorm) {
      seenCvChecks.add(`${chkNorm}::${String(cv.bankName || '').trim().toLowerCase()}`);
      seenCvChecks.add(chkNorm);
    }
    all.push({
      id: `cv_${cv.id}`,
      date: parseDateToISO(cv.date) || cv.date || '',
      docType: 'CV',
      voucherNo: cv.id,
      checkNo: cv.checkNumber || '—',
      bankName: cv.bankName || '—',
      payeeOrParty: cv.payeeName || '—',
      particulars: cv.miscDetails || cv.paymentType || 'Check Voucher',
      amount: Number(cv.amount) || 0,
      status: cv.status || 'Withdrawn',
      source: 'Check Vouchers',
    });
  });

  (client.purchases || []).forEach((p) => {
    if (isRecordVoided(p) || !p.checkNumber) return;
    const chkNorm = String(p.checkNumber).trim().toLowerCase();
    const bankNorm = String(p.bankName || '').trim().toLowerCase();
    if (seenCvChecks.has(`${chkNorm}::${bankNorm}`) || (!bankNorm && seenCvChecks.has(chkNorm))) return;
    const grossOut = (Number(p.amount) || 0)
      + (Number(p.inputTax) || 0)
      + (Number(p.exemptAmount) || 0)
      + (Number(p.zeroRatedAmount) || 0)
      - (p.withholdingOption === 'with' ? (Number(p.whtAmount) || 0) : 0);
    all.push({
      id: `pchk_${p.id}`,
      date: parseDateToISO(p.date) || p.date || '',
      docType: 'CHK',
      voucherNo: p.invoiceNo || `PUR-${p.id}`,
      checkNo: String(p.checkNumber),
      bankName: p.bankName || p.paymentMethod || '—',
      payeeOrParty: p.supplierName || '—',
      particulars: p.transactionDetails || p.accountTitle || 'Check Payment',
      amount: grossOut,
      status: 'Posted',
      source: 'Purchases / CDJ',
    });
  });

  (client.journalVouchers || []).forEach((jv) => {
    const totalDr = (jv.lines || []).reduce((acc, l) => acc + (Number(l.debit) || 0), 0);
    all.push({
      id: `jv_${jv.id}`,
      date: parseDateToISO(jv.date) || jv.date || '',
      docType: 'JV',
      voucherNo: jv.reference || jv.id,
      checkNo: '—',
      bankName: '—',
      payeeOrParty: '—',
      particulars: jv.memo || 'Journal Voucher',
      amount: totalDr,
      status: isRecordVoided(jv) ? 'Voided' : 'Posted',
      source: 'Journal Vouchers',
    });
  });

  (client.debitCreditMemos || []).forEach((m) => {
    const isDebit = String(m.type || '').toLowerCase() === 'debit';
    all.push({
      id: `memo_${m.id}`,
      date: parseDateToISO(m.date) || m.date || '',
      docType: isDebit ? 'DM' : 'CM',
      voucherNo: m.memoNo || m.id.slice(0, 12),
      checkNo: '—',
      bankName: '—',
      payeeOrParty: m.customerName || m.supplierName || '—',
      particulars: `${m.reason || 'Adjustment'} (Ref: ${m.invoiceNumber || '—'})`,
      amount: Number(m.amount) || 0,
      status: isRecordVoided(m) ? 'Voided' : 'Posted',
      source: 'Debit/Credit Memos',
    });
  });

  const q = search.trim().toLowerCase();
  const rows = all
    .filter((r) => (docTypeFilter === 'ALL' ? true : r.docType === docTypeFilter))
    .filter((r) => (statusFilter === 'ALL' ? true : r.status.toLowerCase() === statusFilter.toLowerCase()))
    .filter((r) => isIsoDateInRange(r.date, periodFrom, periodTo))
    .filter((r) => {
      if (!q) return true;
      return [r.voucherNo, r.checkNo, r.bankName, r.payeeOrParty, r.particulars, r.docType, r.status]
        .join(' ')
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.voucherNo.localeCompare(b.voucherNo));

  // BIR CAS sequence-gap audit across numbered vouchers/checks
  const grouped = new Map<string, { docType: string; prefix: string; nums: Set<number>; padLen: number }>();
  rows.forEach((r) => {
    const token = r.docType === 'CHK' ? r.checkNo : r.voucherNo;
    const match = String(token || '').trim().match(/^(.*?)(\d+)$/);
    if (!match) return;
    const prefix = match[1];
    const numStr = match[2];
    const num = parseInt(numStr, 10);
    if (!Number.isFinite(num)) return;
    const key = `${r.docType}::${prefix}`;
    const existing = grouped.get(key) || { docType: r.docType, prefix, nums: new Set<number>(), padLen: numStr.length };
    existing.nums.add(num);
    existing.padLen = Math.max(existing.padLen, numStr.length);
    grouped.set(key, existing);
  });

  const gapAlerts: SequenceGapAlert[] = [];
  grouped.forEach(({ docType, prefix, nums, padLen }) => {
    if (nums.size < 2) return;
    const sorted = Array.from(nums).sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    if (max - min > 250) return; // avoid spurious alerts on unrelated check series
    const missing: string[] = [];
    for (let n = min; n <= max; n++) {
      if (!nums.has(n)) {
        missing.push(`${prefix}${String(n).padStart(padLen, '0')}`);
        if (missing.length >= 10) break;
      }
    }
    if (missing.length > 0) {
      gapAlerts.push({ docType, prefix, missingNumbers: missing });
    }
  });

  return { rows, gapAlerts };
}

export function generateAmortizationSchedule(loan: LoanRecord): LoanAmortizationRow[] {
  const principal = Number(loan.principal) || 0;
  const term = Math.max(1, Math.min(360, Math.floor(Number(loan.termMonths) || 1)));
  const monthlyRate = (Number(loan.annualInterestRatePct) || 0) / 100 / 12;
  if (principal <= 0) return [];

  const baseIso = parseDateToISO(loan.startDate) || getLocalTodayIso();
  const [y0, m0, d0] = baseIso.split('-').map((n) => parseInt(n, 10) || 1);

  const payment = monthlyRate === 0
    ? principal / term
    : (principal * monthlyRate * Math.pow(1 + monthlyRate, term)) / (Math.pow(1 + monthlyRate, term) - 1);

  const rows: LoanAmortizationRow[] = [];
  let balance = principal;

  for (let i = 1; i <= term; i++) {
    const lastDay = new Date(Date.UTC(y0, m0 + i, 0)).getUTCDate();
    const due = new Date(Date.UTC(y0, m0 - 1 + i, Math.min(d0, lastDay)));
    const dueIso = `${due.getUTCFullYear()}-${String(due.getUTCMonth() + 1).padStart(2, '0')}-${String(due.getUTCDate()).padStart(2, '0')}`;
    const interest = Math.round(balance * monthlyRate * 100) / 100;
    let principalPart = Math.round((payment - interest) * 100) / 100;
    let actualPayment = Math.round(payment * 100) / 100;
    if (i === term || principalPart > balance) {
      principalPart = Math.round(balance * 100) / 100;
      actualPayment = Math.round((principalPart + interest) * 100) / 100;
    }
    const ending = Math.round((balance - principalPart) * 100) / 100;
    rows.push({
      period: i,
      dueDate: dueIso,
      beginningBalance: balance,
      monthlyPayment: actualPayment,
      interestPortion: interest,
      principalPortion: principalPart,
      endingBalance: Math.abs(ending) < 0.005 ? 0 : ending,
    });
    balance = ending;
  }

  return rows;
}

export function getNextPcvNumber(entries: PettyCashEntry[], dateIso?: string): string {
  const year = (dateIso || getLocalTodayIso()).slice(0, 4);
  const prefix = `PCV-${year}-`;
  let maxSeq = 0;
  entries.forEach((e) => {
    if (e.pcvNo.startsWith(prefix)) {
      const seq = parseInt(e.pcvNo.slice(prefix.length), 10);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  });
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}
