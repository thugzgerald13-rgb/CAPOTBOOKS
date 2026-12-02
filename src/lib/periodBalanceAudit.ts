/**
 * periodBalanceAudit.ts — Developer-only Month & Year Double-Entry Balance
 * Auditor for Expense History, Income History, SLP, and SLS.
 *
 * Inspects the client's live synchronized General Ledger (`glAccounts`),
 * Chart of Accounts (`getCoaAccounts`), Suspense bucket (`SUSPENSE_ACCOUNT_ID`),
 * and individual Purchase / Sale history rows so developers can immediately
 * verify whether every month (Jan–Dec) and every fiscal year is balanced
 * (COA Debits == COA Credits with zero Suspense / unmapped legs and zero
 * row-level split/VAT discrepancies) — and pinpoint the exact source or row
 * whenever a period is out of balance.
 */
import type { Client, CoaAccount, GeneralLedgerEntry } from '../types';
import { entryDateKey, getCoaAccounts } from './accountingBalances';
import { findAccountByLabel, SUSPENSE_ACCOUNT_ID } from './glPosting';
import { getNormalSide, glOpeningBalance, isNominalAccountType } from './journalDefaults';

export type PeriodBalanceStatus = 'balanced' | 'unbalanced' | 'suspense' | 'empty';

export interface SourceBalanceBreakdown {
  debit: number;
  credit: number;
  diff: number;
  count: number;
}

export interface SuspenseItemSummary {
  id: string;
  date: string;
  source: string;
  ref: string;
  particulars: string;
  debit: number;
  credit: number;
}

export interface MonthBalanceSummary {
  year: number;
  month: number; // 1..12
  periodKey: string; // YYYY-MM
  status: PeriodBalanceStatus;
  coaDebit: number;
  coaCredit: number;
  coaDiff: number;
  suspenseDebit: number;
  suspenseCredit: number;
  suspenseEntries: SuspenseItemSummary[];
  entryCount: number;
  rowIssueCount: number;
  bySource: {
    expenses: SourceBalanceBreakdown;
    income: SourceBalanceBreakdown;
    journals: SourceBalanceBreakdown;
  };
}

export interface YearBalanceSummary {
  year: number;
  status: PeriodBalanceStatus;
  coaDebit: number;
  coaCredit: number;
  coaDiff: number;
  openingSignedNet: number;
  endingTrialBalanceNet: number;
  suspenseDebit: number;
  suspenseCredit: number;
  suspenseCount: number;
  entryCount: number;
  rowIssueCount: number;
  unbalancedMonths: number[]; // 1..12
  activeMonths: number[]; // 1..12
}

export interface ClientBalanceAuditResult {
  availableYears: number[];
  yearsByNumber: Record<number, YearBalanceSummary>;
  monthsForSelectedYear: MonthBalanceSummary[];
  selectedYearSummary: YearBalanceSummary;
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const parseMoney = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

export function extractYearMonth(rawDate: unknown): { year: number; month: number } | null {
  const s = String(rawDate ?? '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{1,2})/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12) return { year: y, month: m };
  }
  const slashMdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slashMdy) {
    const m = Number(slashMdy[1]);
    const y = Number(slashMdy[3]);
    if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12) return { year: y, month: m };
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  }
  return null;
}

function classifySourceBucket(entry: GeneralLedgerEntry): 'expenses' | 'income' | 'journals' {
  const src = String(entry.autoSource || '').toLowerCase();
  const id = String(entry.id || '').toLowerCase();
  if (
    src.includes('purchase') ||
    src.includes('disbursement') ||
    src.includes('check voucher') ||
    src.includes('miscellaneous payment') ||
    id.startsWith('purchase:') ||
    id.startsWith('pj:') ||
    id.startsWith('cdj:')
  ) {
    return 'expenses';
  }
  if (
    src.includes('sales') ||
    src.includes('cash receipts') ||
    src.includes('income history') ||
    id.startsWith('sale:') ||
    id.startsWith('sj:') ||
    id.startsWith('crj:')
  ) {
    return 'income';
  }
  return 'journals';
}

function hasPrimaryRevenueFallback(accounts: CoaAccount[]): boolean {
  const exact = accounts.some((a) => String(a.name || '').trim().toLowerCase() === 'sales');
  if (exact) return true;
  const rev = accounts.filter((a) => ['revenue', 'income'].includes(String(a.type || '').toLowerCase()));
  if (rev.length === 1) return true;
  return rev.filter((a) => String(a.name || '').toLowerCase().includes('sales')).length === 1;
}

/**
 * Row-level double-entry & COA mapping check for a single Purchase / Expense row.
 * Returns an array of developer diagnostic strings (empty when completely clean).
 */
export function auditPurchaseHistoryRow(p: any, coaAccounts: CoaAccount[]): string[] {
  const issues: string[] = [];
  if (!p) return issues;

  const accountIds = new Set(coaAccounts.map((a) => String(a.id)));
  const netVatable = Number(p.amount || 0);
  const exempt = Number(p.exemptAmount || 0);
  const zeroRated = Number(p.zeroRatedAmount || 0);
  const inputTax = Number(p.inputTax || 0);
  const netTotal = round2(netVatable + exempt + zeroRated);
  const grossTotal = round2(netTotal + inputTax);
  const wht = p.withholdingOption === 'with' ? Number(p.whtAmount || 0) : 0;

  const rawSplit =
    Array.isArray(p.paymentEntries) && p.paymentEntries.length > 1
      ? p.paymentEntries
      : Array.isArray(p.otherPaymentEntries) && p.otherPaymentEntries.length > 1
      ? p.otherPaymentEntries
      : null;

  if (rawSplit) {
    const splitSum = round2(rawSplit.reduce((s: number, e: any) => s + (Number(e.amount) || 0), 0));
    if (Math.abs(splitSum - netTotal) >= 0.01) {
      issues.push(
        `Split sum ₱${splitSum.toLocaleString(undefined, { minimumFractionDigits: 2 })} ≠ Net ₱${netTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
      );
    }
    for (const line of rawSplit) {
      const title = String(line?.accountTitle || '').trim();
      const idMatch = line?.accountId && accountIds.has(String(line.accountId));
      if (!title && !idMatch) {
        issues.push('Split line missing Account Title → Suspense');
      } else if (!idMatch && !findAccountByLabel(title, coaAccounts)) {
        issues.push(`Unmapped split account "${title}" → Suspense`);
      }
    }
  } else if (netTotal > 0) {
    const title = String(p.accountTitle || '').trim();
    const idMatch = p.accountId && accountIds.has(String(p.accountId));
    if (!title && !idMatch) {
      issues.push('Missing Account Title → routed to Suspense');
    } else if (!idMatch && !findAccountByLabel(title, coaAccounts)) {
      issues.push(`Account "${title}" not matched in COA → Suspense`);
    }
  }

  if (wht > grossTotal + 0.01) {
    issues.push(
      `WHT ₱${wht.toLocaleString(undefined, { minimumFractionDigits: 2 })} exceeds Gross ₱${grossTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
    );
  }

  return issues;
}

/**
 * Row-level double-entry & COA mapping check for a single Sale / Income row.
 * Returns an array of developer diagnostic strings (empty when completely clean).
 */
export function auditSaleHistoryRow(s: any, coaAccounts: CoaAccount[]): string[] {
  const issues: string[] = [];
  if (!s) return issues;

  const gross = Number(s.amount || 0);
  const hasBreakdown = s.outputTax !== undefined && s.netOfVat !== undefined;
  const netOfVat = Number(s.netOfVat || 0);
  const outputTax = Number(s.outputTax || 0);
  const exempt = Number(s.exemptAmount || 0);
  const zeroRated = Number(s.zeroRatedAmount || 0);
  const vtLower = String(s.vatType || '').toLowerCase();
  const incLower = String(s.incomeType || '').toLowerCase();
  const isAdvance =
    vtLower.includes('advance') ||
    (outputTax === 0 && /advance|reimburs|due from client/i.test(incLower));
  const isExemptOrZero =
    isAdvance || vtLower.includes('exempt') || vtLower.includes('zero') || vtLower.includes('non-vat');

  if (hasBreakdown && Math.abs(gross) > 0) {
    const partsSum = round2(netOfVat + outputTax + exempt + zeroRated);
    if (!isExemptOrZero && partsSum !== 0 && Math.abs(gross - partsSum) >= 0.02) {
      issues.push(
        `Gross ₱${gross.toLocaleString(undefined, { minimumFractionDigits: 2 })} ≠ Net + Output VAT ₱${partsSum.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
      );
    }
  }

  const incomeLabel = String(s.incomeType || '').trim();
  if (Math.abs(gross) > 0) {
    if (isAdvance) {
      const hasAdvTarget =
        (incomeLabel && Boolean(findAccountByLabel(incomeLabel, coaAccounts))) ||
        Boolean(findAccountByLabel('Advances to Client', coaAccounts)) ||
        Boolean(findAccountByLabel('Accounts Receivable', coaAccounts)) ||
        coaAccounts.some((a) => /advance|receivable/i.test(String(a.name || '')));
      if (!hasAdvTarget) {
        issues.push(`Advance account "${incomeLabel || 'Advances to Client'}" not matched in COA`);
      }
    } else if (incomeLabel) {
      if (!findAccountByLabel(incomeLabel, coaAccounts) && !hasPrimaryRevenueFallback(coaAccounts)) {
        issues.push(`Income Type "${incomeLabel}" not matched in COA`);
      }
    } else if (!hasPrimaryRevenueFallback(coaAccounts)) {
      issues.push('No unambiguous Sales / Revenue account in COA');
    }
  }

  const hasCwt =
    (s.withholdingOption === 'with' || s.withholding_option === 'with') && Number(s.whtAmount || 0) > 0;
  if (hasCwt) {
    const cwtAcct =
      findAccountByLabel('Creditable Withholding Tax', coaAccounts) ||
      coaAccounts.find(
        (a) =>
          /creditable.*withholding/i.test(String(a.name || '')) &&
          !/payable/i.test(String(a.name || ''))
      );
    if (!cwtAcct) {
      issues.push('Missing "Creditable Withholding Tax" asset account in COA');
    }
  }

  return issues;
}

export function getAvailableHistoryYears(
  client: Client | null | undefined,
  currentYear = new Date().getFullYear()
): number[] {
  const yearSet = new Set<number>();
  for (let y = 2020; y <= currentYear; y++) yearSet.add(y);
  if (!client) return Array.from(yearSet).sort((a, b) => a - b);

  for (const p of client.purchases || []) {
    const ym = extractYearMonth(p.date);
    if (ym) yearSet.add(ym.year);
  }
  for (const s of client.sales || []) {
    const ym = extractYearMonth(s.date);
    if (ym) yearSet.add(ym.year);
  }
  for (const jv of client.journalVouchers || []) {
    const ym = extractYearMonth(jv.date);
    if (ym) yearSet.add(ym.year);
  }
  for (const acct of client.glAccounts || []) {
    for (const e of acct.entries || []) {
      const ym = extractYearMonth(entryDateKey(e));
      if (ym) yearSet.add(ym.year);
    }
  }
  return Array.from(yearSet).sort((a, b) => a - b);
}

/**
 * Full Month (1..12) & Multi-Year balance audit for the active client.
 */
export function auditClientMonthsAndYears(
  client: Client,
  selectedYear: number,
  overridePeriodRecords?: { year: number; month: number; purchases: any[]; sales: any[] }
): ClientBalanceAuditResult {
  const coaAccounts = getCoaAccounts(client);
  const currentCalendarYear = new Date().getFullYear();
  const availableYears = getAvailableHistoryYears(client, currentCalendarYear);
  if (!availableYears.includes(selectedYear)) {
    availableYears.push(selectedYear);
    availableYears.sort((a, b) => a - b);
  }

  // Opening balance signed equilibrium across non-nominal COA accounts
  const openingSignedNet = round2(
    coaAccounts.reduce((sum, acct) => {
      if (isNominalAccountType(acct.type)) return sum;
      const op = glOpeningBalance(acct);
      const normal = acct.normalSide || getNormalSide(acct.type || '');
      return sum + (normal === 'credit' ? -Math.abs(op) : Math.abs(op));
    }, 0)
  );

  // Pre-bucket row-level issues by YYYY-MM
  const overrideKey = overridePeriodRecords
    ? `${overridePeriodRecords.year}-${String(overridePeriodRecords.month).padStart(2, '0')}`
    : null;
  const rowIssuesByPeriod = new Map<string, number>();
  for (const p of client.purchases || []) {
    const ym = extractYearMonth(p.date);
    if (!ym) continue;
    const k = `${ym.year}-${String(ym.month).padStart(2, '0')}`;
    if (k === overrideKey) continue;
    const errs = auditPurchaseHistoryRow(p, coaAccounts);
    if (errs.length > 0) {
      rowIssuesByPeriod.set(k, (rowIssuesByPeriod.get(k) || 0) + 1);
    }
  }
  for (const s of client.sales || []) {
    const ym = extractYearMonth(s.date);
    if (!ym) continue;
    const k = `${ym.year}-${String(ym.month).padStart(2, '0')}`;
    if (k === overrideKey) continue;
    const errs = auditSaleHistoryRow(s, coaAccounts);
    if (errs.length > 0) {
      rowIssuesByPeriod.set(k, (rowIssuesByPeriod.get(k) || 0) + 1);
    }
  }
  if (overridePeriodRecords && overrideKey) {
    let overrideIssues = 0;
    for (const p of overridePeriodRecords.purchases) {
      if (auditPurchaseHistoryRow(p, coaAccounts).length > 0) overrideIssues += 1;
    }
    for (const s of overridePeriodRecords.sales) {
      if (auditSaleHistoryRow(s, coaAccounts).length > 0) overrideIssues += 1;
    }
    if (overrideIssues > 0) rowIssuesByPeriod.set(overrideKey, overrideIssues);
  }

  // Initialize month buckets for every available year
  const makeEmptyMonth = (year: number, month: number): MonthBalanceSummary => ({
    year,
    month,
    periodKey: `${year}-${String(month).padStart(2, '0')}`,
    status: 'empty',
    coaDebit: 0,
    coaCredit: 0,
    coaDiff: 0,
    suspenseDebit: 0,
    suspenseCredit: 0,
    suspenseEntries: [],
    entryCount: 0,
    rowIssueCount: rowIssuesByPeriod.get(`${year}-${String(month).padStart(2, '0')}`) || 0,
    bySource: {
      expenses: { debit: 0, credit: 0, diff: 0, count: 0 },
      income: { debit: 0, credit: 0, diff: 0, count: 0 },
      journals: { debit: 0, credit: 0, diff: 0, count: 0 },
    },
  });

  const monthMap = new Map<string, MonthBalanceSummary>();
  for (const y of availableYears) {
    for (let m = 1; m <= 12; m++) {
      const key = `${y}-${String(m).padStart(2, '0')}`;
      monthMap.set(key, makeEmptyMonth(y, m));
    }
  }

  const validCoaIds = new Set(coaAccounts.map((a) => String(a.id)));

  for (const glAcct of client.glAccounts || []) {
    const acctId = String(glAcct.accountId || glAcct.id || '');
    const isSuspense = acctId === SUSPENSE_ACCOUNT_ID || !validCoaIds.has(acctId);

    for (const entry of glAcct.entries || []) {
      const iso = entryDateKey(entry);
      const ym = extractYearMonth(iso || entry.dateDr || entry.dateCr);
      if (!ym) continue;
      const key = `${ym.year}-${String(ym.month).padStart(2, '0')}`;
      let bucket = monthMap.get(key);
      if (!bucket) {
        bucket = makeEmptyMonth(ym.year, ym.month);
        monthMap.set(key, bucket);
      }

      const dr = parseMoney(entry.debit);
      const cr = parseMoney(entry.credit);
      if (dr === 0 && cr === 0) continue;

      bucket.entryCount += 1;
      if (isSuspense) {
        bucket.suspenseDebit += dr;
        bucket.suspenseCredit += cr;
        bucket.suspenseEntries.push({
          id: String(entry.id || ''),
          date: iso || String(entry.dateDr || entry.dateCr || ''),
          source: String(entry.autoSource || 'Manual GL'),
          ref: String(entry.refDr || entry.refCr || ''),
          particulars: String(entry.particularsDr || entry.particularsCr || ''),
          debit: round2(dr),
          credit: round2(cr),
        });
      } else {
        bucket.coaDebit += dr;
        bucket.coaCredit += cr;
      }

      const srcBucket = bucket.bySource[classifySourceBucket(entry)];
      srcBucket.debit += dr;
      srcBucket.credit += cr;
      srcBucket.count += 1;
    }
  }

  // Finalize month rounding & status
  let earliestYearWithActivity: number | null = null;
  for (const bucket of monthMap.values()) {
    bucket.coaDebit = round2(bucket.coaDebit);
    bucket.coaCredit = round2(bucket.coaCredit);
    bucket.coaDiff = round2(bucket.coaDebit - bucket.coaCredit);
    bucket.suspenseDebit = round2(bucket.suspenseDebit);
    bucket.suspenseCredit = round2(bucket.suspenseCredit);

    for (const k of ['expenses', 'income', 'journals'] as const) {
      bucket.bySource[k].debit = round2(bucket.bySource[k].debit);
      bucket.bySource[k].credit = round2(bucket.bySource[k].credit);
      bucket.bySource[k].diff = round2(bucket.bySource[k].debit - bucket.bySource[k].credit);
    }

    if (bucket.entryCount === 0 && bucket.rowIssueCount === 0) {
      bucket.status = 'empty';
    } else {
      if (earliestYearWithActivity === null || bucket.year < earliestYearWithActivity) {
        earliestYearWithActivity = bucket.year;
      }
      if (Math.abs(bucket.coaDiff) >= 0.01) {
        bucket.status = 'unbalanced';
      } else if (bucket.suspenseEntries.length > 0 || bucket.rowIssueCount > 0) {
        bucket.status = 'suspense';
      } else {
        bucket.status = 'balanced';
      }
    }
  }

  const openingAppliesFromYear = earliestYearWithActivity ?? currentCalendarYear;

  // Aggregate per-year summaries
  const yearsByNumber: Record<number, YearBalanceSummary> = {};
  for (const y of availableYears) {
    let coaDebit = 0;
    let coaCredit = 0;
    let suspenseDebit = 0;
    let suspenseCredit = 0;
    let suspenseCount = 0;
    let entryCount = 0;
    let rowIssueCount = 0;
    const unbalancedMonths: number[] = [];
    const activeMonths: number[] = [];

    for (let m = 1; m <= 12; m++) {
      const mb = monthMap.get(`${y}-${String(m).padStart(2, '0')}`)!;
      coaDebit += mb.coaDebit;
      coaCredit += mb.coaCredit;
      suspenseDebit += mb.suspenseDebit;
      suspenseCredit += mb.suspenseCredit;
      suspenseCount += mb.suspenseEntries.length;
      entryCount += mb.entryCount;
      rowIssueCount += mb.rowIssueCount;
      if (mb.status !== 'empty') activeMonths.push(m);
      if (mb.status === 'unbalanced' || mb.status === 'suspense') unbalancedMonths.push(m);
    }

    const rDr = round2(coaDebit);
    const rCr = round2(coaCredit);
    const rDiff = round2(rDr - rCr);
    const yearOpeningNet = y >= openingAppliesFromYear ? openingSignedNet : 0;
    const endingNet = round2(yearOpeningNet + rDiff);

    let status: PeriodBalanceStatus = 'empty';
    if (entryCount === 0 && rowIssueCount === 0 && (y < openingAppliesFromYear || (y !== currentCalendarYear && Math.abs(yearOpeningNet) < 0.01) || (earliestYearWithActivity !== null && y !== earliestYearWithActivity && entryCount === 0))) {
      status = 'empty';
    } else if (entryCount === 0 && rowIssueCount === 0 && Math.abs(yearOpeningNet) < 0.01) {
      status = 'empty';
    } else if (Math.abs(rDiff) >= 0.01 || Math.abs(endingNet) >= 0.01) {
      status = 'unbalanced';
    } else if (suspenseCount > 0 || rowIssueCount > 0 || unbalancedMonths.length > 0) {
      status = 'suspense';
    } else {
      status = 'balanced';
    }

    yearsByNumber[y] = {
      year: y,
      status,
      coaDebit: rDr,
      coaCredit: rCr,
      coaDiff: rDiff,
      openingSignedNet: yearOpeningNet,
      endingTrialBalanceNet: endingNet,
      suspenseDebit: round2(suspenseDebit),
      suspenseCredit: round2(suspenseCredit),
      suspenseCount,
      entryCount,
      rowIssueCount,
      unbalancedMonths,
      activeMonths,
    };
  }

  const monthsForSelectedYear: MonthBalanceSummary[] = [];
  for (let m = 1; m <= 12; m++) {
    monthsForSelectedYear.push(
      monthMap.get(`${selectedYear}-${String(m).padStart(2, '0')}`) || makeEmptyMonth(selectedYear, m)
    );
  }

  return {
    availableYears,
    yearsByNumber,
    monthsForSelectedYear,
    selectedYearSummary: yearsByNumber[selectedYear],
  };
}
