/**
 * trialBalanceDiagnostics.ts — Deterministic Trial Balance Builder &
 * User-Facing Root-Cause Diagnostic Engine.
 *
 * Fixes all Trial Balance discrepancies and opaque "Out of Balance" states:
 *   1. Single source of truth from Chart of Accounts + synchronized General
 *      Ledger (`glClient.glAccounts`), strictly deduplicated by account code
 *      so server RPC name-vs-id duplicates never double-count rows.
 *   2. Automatic roll-forward of prior-period (`d < startISO`) nominal Net
 *      Income / Loss into Retained Earnings / Equity so Full Year, Q1–Q4, and
 *      Custom Date Range Trial Balances never drop prior-period earnings.
 *   3. Explicit inclusion of `SUSPENSE_ACCOUNT_ID` (`__suspense_unmapped__`),
 *      hidden COA accounts carrying non-zero balances, and orphaned GL accounts
 *      so zero ledger entries are ever invisible.
 *   4. Itemized Root-Cause Finder (`diagnoseTrialBalance`) explaining in plain
 *      language *why* a Trial Balance is unbalanced or has stranded Suspense
 *      entries, with exact peso variances and 1-click navigation targets.
 */
import type { Client, CoaAccount, GeneralLedgerAccount, GeneralLedgerEntry } from '../types';
import { entryDateKey } from './accountingBalances';
import { SUSPENSE_ACCOUNT_ID } from './glPosting';
import { getDefaultAccountsForIndustry, getNormalSide, glOpeningBalance, isNominalAccountType } from './journalDefaults';
import { auditPurchaseHistoryRow, auditSaleHistoryRow } from './periodBalanceAudit';

export interface CleanTbRow {
  key: string;
  accountCode: string;
  /** Friendly code shown in UI (e.g. 'SUSPENSE' instead of '__suspense_unmapped__'). */
  displayCode: string;
  accountTitle: string;
  accountType: string;
  beginningBalance: number;
  debit: number;
  credit: number;
  endingBalance: number;
  unadjDr: number;
  unadjCr: number;
  adjDr: number;
  adjCr: number;
  finalDr: number;
  finalCr: number;
  isSuspense?: boolean;
  isHidden?: boolean;
  isOrphanGl?: boolean;
  isSyntheticRetainedEarnings?: boolean;
  priorNominalRollIn?: number;
}

export interface CleanTrialBalanceResult {
  rows: CleanTbRow[];
  coaAccounts: CoaAccount[];
  coaById: Map<string, CoaAccount>;
  priorNominalNet: number;
  retainedEarningsCode: string | null;
}

export type TbFixActionTarget = {
  label: string;
  page: string;
  historyTab?: 'expenses' | 'income';
  drilldownAccountId?: string;
  drilldownAccountName?: string;
};

export interface TbDiagnosticItem {
  id: string;
  date?: string;
  codeOrRef: string;
  title: string;
  subtitle?: string;
  debit: number;
  credit: number;
  netEffect: number;
  action?: TbFixActionTarget;
}

export type TbCauseSeverity = 'error' | 'warning';

export interface TbDiagnosticCause {
  id:
    | 'opening_balances_unbalanced'
    | 'unmapped_suspense_entries'
    | 'manual_gl_unbalanced'
    | 'journal_voucher_unbalanced'
    | 'manual_journal_unbalanced'
    | 'history_row_mismatches'
    | 'hidden_or_orphan_accounts'
    | 'residual_imbalance';
  severity: TbCauseSeverity;
  title: string;
  summary: string;
  howToFix: string;
  debitTotal: number;
  creditTotal: number;
  /** Signed variance (Debit - Credit) contributed or affected by this cause. */
  variance: number;
  items: TbDiagnosticItem[];
  primaryAction: TbFixActionTarget;
  secondaryAction?: TbFixActionTarget;
}

export interface TrialBalanceDiagnosticReport {
  /** True when the active Trial Balance's Debit and Credit columns match within ₱0.01 AND Suspense is zero. */
  isCleanlyBalanced: boolean;
  /** True when Ending Trial Balance Debits == Credits within ₱0.01 (even if Suspense absorbed unmapped items). */
  isMathBalanced: boolean;
  qbdTotalDr: number;
  qbdTotalCr: number;
  qbdDiff: number;
  periodDr: number;
  periodCr: number;
  periodDiff: number;
  beginningNet: number;
  endingNet: number;
  unadjDr: number;
  unadjCr: number;
  unadjDiff: number;
  adjDr: number;
  adjCr: number;
  adjDiff: number;
  suspenseNet: number;
  suspenseEntryCount: number;
  priorNominalRollForward: number;
  causes: TbDiagnosticCause[];
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const parseNum = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const raw = String(v ?? '').trim();
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, '').replace(/[₱P()\s]/g, '');
  const n = parseFloat(cleaned);
  if (!Number.isFinite(n)) return 0;
  return raw.includes('(') && raw.includes(')') ? -Math.abs(n) : n;
};

function extractYearFromDate(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})[-/]/);
  if (iso) {
    const y = Number(iso[1]);
    if (y >= 1990 && y <= 2100) return y;
  }
  const tail = s.match(/[-/](\d{4})$/);
  if (tail) {
    const y = Number(tail[1]);
    if (y >= 1990 && y <= 2100) return y;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    const y = d.getFullYear();
    if (y >= 1990 && y <= 2100) return y;
  }
  return null;
}

/**
 * Returns sorted list of fiscal/calendar years that have transactions for this
 * client, always including the current calendar year.
 */
export function getAvailableTrialBalanceYears(client: Client | null | undefined): number[] {
  const cur = new Date().getFullYear();
  const years = new Set<number>([cur]);
  if (!client) return [cur];

  for (const g of client.glAccounts || []) {
    for (const e of g.entries || []) {
      const y1 = extractYearFromDate(e.dateDr);
      const y2 = extractYearFromDate(e.dateCr);
      if (y1) years.add(y1);
      if (y2) years.add(y2);
    }
  }
  for (const p of client.purchases || []) {
    const y = extractYearFromDate(p.date);
    if (y) years.add(y);
  }
  for (const s of client.sales || []) {
    const y = extractYearFromDate(s.date);
    if (y) years.add(y);
  }
  for (const jv of client.journalVouchers || []) {
    const y = extractYearFromDate(jv.date);
    if (y) years.add(y);
  }

  return Array.from(years).sort((a, b) => b - a);
}

/**
 * Resolves a human-friendly source module and navigation target from a General
 * Ledger entry's `autoSource` / `id`.
 */
function resolveEntryOrigin(entry: GeneralLedgerEntry): {
  moduleName: string;
  action: TbFixActionTarget;
} {
  const src = String(entry.autoSource || '').trim();
  const lower = src.toLowerCase();
  const id = String(entry.id || '').toLowerCase();

  if (lower.includes('expense history') || lower.includes('purchases module') || id.startsWith('purchase:')) {
    return {
      moduleName: src || 'Expense History',
      action: { label: 'Fix in Expense History', page: 'history', historyTab: 'expenses' },
    };
  }
  if (lower.includes('income history') || id.startsWith('sale:')) {
    return {
      moduleName: src || 'Income History',
      action: { label: 'Fix in Income History', page: 'history', historyTab: 'income' },
    };
  }
  if (lower.includes('purchases journal') || id.startsWith('pj:')) {
    return {
      moduleName: src || 'Purchases Journal',
      action: { label: 'Open Purchases Journal', page: 'purchase-journal' },
    };
  }
  if (lower.includes('sales journal') || id.startsWith('sj:')) {
    return {
      moduleName: src || 'Sales Journal',
      action: { label: 'Open Sales Journal', page: 'sales-journal' },
    };
  }
  if (lower.includes('cash receipts') || id.startsWith('crj:')) {
    return {
      moduleName: src || 'Cash Receipts Journal',
      action: { label: 'Open Cash Receipts Journal', page: 'cash-receipt' },
    };
  }
  if (lower.includes('cash disbursements') || lower.includes('check voucher') || lower.includes('miscellaneous payment') || id.startsWith('cdj:')) {
    return {
      moduleName: src || 'Cash Disbursements Journal',
      action: { label: 'Open Cash Disbursements', page: 'cash-disbursement' },
    };
  }
  if (lower.includes('journal voucher') || id.startsWith('jv:')) {
    return {
      moduleName: src || 'Journal Voucher',
      action: { label: 'Open Journal Vouchers', page: 'journal-voucher' },
    };
  }
  if (lower.includes('general journal') || id.startsWith('gj:')) {
    return {
      moduleName: src || 'General Journal',
      action: { label: 'Open General Journal', page: 'journal' },
    };
  }
  if (!entry.auto) {
    return {
      moduleName: 'Manual General Ledger Entry',
      action: { label: 'Open General Ledger', page: 'ledger' },
    };
  }
  return {
    moduleName: src || 'General Ledger',
    action: { label: 'Open General Ledger', page: 'ledger' },
  };
}

/**
 * Builds a clean, deduplicated, double-entry-consistent Trial Balance directly
 * from the client's Chart of Accounts and synchronized General Ledger over an
 * inclusive `[startISO, endISO]` range.
 */
export function buildCleanTrialBalance(
  rawClient: Client,
  glClient: Client,
  startISO: string,
  endISO: string
): CleanTrialBalanceResult {
  const rawCoa =
    rawClient.accounts && rawClient.accounts.length > 0
      ? rawClient.accounts
      : getDefaultAccountsForIndustry(
          rawClient.industry,
          rawClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric'
        );

  // Deduplicate COA accounts strictly by ID
  const coaById = new Map<string, CoaAccount>();
  for (const acc of rawCoa) {
    const id = String(acc.id);
    if (!coaById.has(id)) {
      coaById.set(id, acc);
    }
  }
  const coaAccounts = Array.from(coaById.values());

  // Group General Ledger entries by accountId ?? id so duplicate GL buckets never drop entries
  const glEntriesByCode = new Map<string, { meta: GeneralLedgerAccount; entries: GeneralLedgerEntry[] }>();
  for (const g of glClient.glAccounts || []) {
    const code = String(g.accountId ?? g.id);
    const existing = glEntriesByCode.get(code);
    if (existing) {
      existing.entries.push(...(g.entries || []));
    } else {
      glEntriesByCode.set(code, { meta: g, entries: [...(g.entries || [])] });
    }
  }

  let priorNominalNet = 0;
  const rowsByCode = new Map<string, CleanTbRow>();

  // 1. Process all Chart of Accounts entries (including hidden accounts ONLY if they carry non-zero balance/entries)
  for (const acc of coaAccounts) {
    const code = String(acc.id);
    const glBucket = glEntriesByCode.get(code);
    const entries = glBucket?.entries || [];
    const nominal = isNominalAccountType(acc.type);
    const openingRaw = nominal ? 0 : glOpeningBalance(acc);
    const normal = acc.normalSide || getNormalSide(acc.type || '');
    let beginningBalance = normal === 'credit' ? -Math.abs(openingRaw) : Math.abs(openingRaw);

    let debit = 0;
    let credit = 0;
    let unadjDebit = 0;
    let unadjCredit = 0;
    let adjDebit = 0;
    let adjCredit = 0;
    let hasRelevantEntries = false;

    for (const e of entries) {
      const d = entryDateKey(e);
      const dr = parseNum(e.debit);
      const cr = parseNum(e.credit);
      if (dr === 0 && cr === 0) continue;

      if (d && d > endISO) continue;
      hasRelevantEntries = true;

      if (d && d < startISO) {
        if (nominal) {
          priorNominalNet += dr - cr;
        } else {
          beginningBalance += dr - cr;
        }
        continue;
      }

      debit += dr;
      credit += cr;
      const isAdjusting = !e.auto || /journal voucher/i.test(String(e.autoSource || ''));
      if (isAdjusting) {
        adjDebit += dr;
        adjCredit += cr;
      } else {
        unadjDebit += dr;
        unadjCredit += cr;
      }
    }

    // Skip hidden COA accounts that have zero opening balance and zero ledger activity
    if (acc.hidden && Math.abs(beginningBalance) < 0.005 && !hasRelevantEntries) {
      continue;
    }

    const endingBalance = beginningBalance + debit - credit;
    const unadjBal = beginningBalance + unadjDebit - unadjCredit;

    rowsByCode.set(code, {
      key: code,
      accountCode: code,
      displayCode: code,
      accountTitle: acc.name || code,
      accountType: acc.type || '',
      beginningBalance,
      debit,
      credit,
      endingBalance,
      unadjDr: unadjBal > 0 ? unadjBal : 0,
      unadjCr: unadjBal < 0 ? -unadjBal : 0,
      adjDr: adjDebit,
      adjCr: adjCredit,
      finalDr: endingBalance > 0 ? endingBalance : 0,
      finalCr: endingBalance < 0 ? -endingBalance : 0,
      isHidden: Boolean(acc.hidden),
    });
  }

  // 2. Process non-COA General Ledger accounts (including SUSPENSE_ACCOUNT_ID and any orphaned GL accounts)
  for (const [code, bucket] of glEntriesByCode.entries()) {
    if (coaById.has(code)) continue;

    const isSuspense = code === SUSPENSE_ACCOUNT_ID;
    const meta = bucket.meta;
    const nominal = !isSuspense && isNominalAccountType(meta.accountType);
    const openingRaw = nominal ? 0 : Math.abs(parseNum(meta.openingBalance));
    const normal = meta.normalSide || getNormalSide(meta.accountType || '');
    let beginningBalance = normal === 'credit' ? -openingRaw : openingRaw;

    let debit = 0;
    let credit = 0;
    let unadjDebit = 0;
    let unadjCredit = 0;
    let adjDebit = 0;
    let adjCredit = 0;

    for (const e of bucket.entries) {
      const d = entryDateKey(e);
      const dr = parseNum(e.debit);
      const cr = parseNum(e.credit);
      if (dr === 0 && cr === 0) continue;
      if (d && d > endISO) continue;

      if (d && d < startISO) {
        if (nominal) {
          priorNominalNet += dr - cr;
        } else {
          beginningBalance += dr - cr;
        }
        continue;
      }

      debit += dr;
      credit += cr;
      const isAdjusting = !e.auto || /journal voucher/i.test(String(e.autoSource || ''));
      if (isAdjusting) {
        adjDebit += dr;
        adjCredit += cr;
      } else {
        unadjDebit += dr;
        unadjCredit += cr;
      }
    }

    const endingBalance = beginningBalance + debit - credit;
    const hasActivity =
      Math.abs(beginningBalance) >= 0.005 ||
      Math.abs(debit) >= 0.005 ||
      Math.abs(credit) >= 0.005 ||
      Math.abs(endingBalance) >= 0.005;

    if (!hasActivity) continue;

    const unadjBal = beginningBalance + unadjDebit - unadjCredit;
    rowsByCode.set(code, {
      key: code,
      accountCode: code,
      displayCode: isSuspense ? 'SUSPENSE' : code,
      accountTitle: isSuspense
        ? 'Unmapped / Suspense Account (Needs Account Title)'
        : meta.accountTitle || `Unlinked Ledger Account (${code})`,
      accountType: isSuspense ? 'Suspense' : meta.accountType || 'Other',
      beginningBalance,
      debit,
      credit,
      endingBalance,
      unadjDr: unadjBal > 0 ? unadjBal : 0,
      unadjCr: unadjBal < 0 ? -unadjBal : 0,
      adjDr: adjDebit,
      adjCr: adjCredit,
      finalDr: endingBalance > 0 ? endingBalance : 0,
      finalCr: endingBalance < 0 ? -endingBalance : 0,
      isSuspense,
      isOrphanGl: !isSuspense,
    });
  }

  // 3. Roll cumulative prior-period nominal Net Income / Loss (`d < startISO`) into Retained Earnings / Equity
  let retainedEarningsCode: string | null = null;
  if (Math.abs(priorNominalNet) >= 0.005) {
    const activeEquityCandidates = coaAccounts.filter(
      (a) => !a.isHeader && !a.hidden && String(a.type || '').toLowerCase() === 'equity'
    );
    const allNonHeaderCandidates = coaAccounts.filter((a) => !a.isHeader);

    const targetAcc =
      activeEquityCandidates.find((a) =>
        /retained\s*earnings|undivided\s*profits|accumulated\s*profits/i.test(String(a.name || ''))
      ) ||
      allNonHeaderCandidates.find((a) =>
        /retained\s*earnings|undivided\s*profits|accumulated\s*profits/i.test(String(a.name || ''))
      ) ||
      activeEquityCandidates.find((a) =>
        /capital|owner.*equity|partner.*equity|shareholders.*equity/i.test(String(a.name || ''))
      ) ||
      activeEquityCandidates[0] ||
      allNonHeaderCandidates.find((a) => String(a.type || '').toLowerCase() === 'equity');

    if (targetAcc) {
      const targetCode = String(targetAcc.id);
      retainedEarningsCode = targetCode;
      const existingRow = rowsByCode.get(targetCode);
      if (existingRow) {
        const newBeg = existingRow.beginningBalance + priorNominalNet;
        const newEnd = newBeg + existingRow.debit - existingRow.credit;
        const prevUnadjNet = existingRow.unadjDr - existingRow.unadjCr + priorNominalNet;
        existingRow.beginningBalance = newBeg;
        existingRow.endingBalance = newEnd;
        existingRow.unadjDr = prevUnadjNet > 0 ? prevUnadjNet : 0;
        existingRow.unadjCr = prevUnadjNet < 0 ? -prevUnadjNet : 0;
        existingRow.finalDr = newEnd > 0 ? newEnd : 0;
        existingRow.finalCr = newEnd < 0 ? -newEnd : 0;
        existingRow.priorNominalRollIn = priorNominalNet;
      } else {
        // Target equity account was hidden with 0 own balance — surface it to hold prior earnings
        rowsByCode.set(targetCode, {
          key: targetCode,
          accountCode: targetCode,
          displayCode: targetCode,
          accountTitle: targetAcc.name || targetCode,
          accountType: targetAcc.type || 'Equity',
          beginningBalance: priorNominalNet,
          debit: 0,
          credit: 0,
          endingBalance: priorNominalNet,
          unadjDr: priorNominalNet > 0 ? priorNominalNet : 0,
          unadjCr: priorNominalNet < 0 ? -priorNominalNet : 0,
          adjDr: 0,
          adjCr: 0,
          finalDr: priorNominalNet > 0 ? priorNominalNet : 0,
          finalCr: priorNominalNet < 0 ? -priorNominalNet : 0,
          isHidden: Boolean(targetAcc.hidden),
          priorNominalRollIn: priorNominalNet,
        });
      }
    } else {
      const synthCode = '3999-RE';
      retainedEarningsCode = synthCode;
      rowsByCode.set(synthCode, {
        key: synthCode,
        accountCode: synthCode,
        displayCode: '3999',
        accountTitle: 'Retained Earnings (Prior-Period Net Income / Loss)',
        accountType: 'Equity',
        beginningBalance: priorNominalNet,
        debit: 0,
        credit: 0,
        endingBalance: priorNominalNet,
        unadjDr: priorNominalNet > 0 ? priorNominalNet : 0,
        unadjCr: priorNominalNet < 0 ? -priorNominalNet : 0,
        adjDr: 0,
        adjCr: 0,
        finalDr: priorNominalNet > 0 ? priorNominalNet : 0,
        finalCr: priorNominalNet < 0 ? -priorNominalNet : 0,
        isSyntheticRetainedEarnings: true,
        priorNominalRollIn: priorNominalNet,
      });
    }
  }

  // Sort rows: normal accounts in natural code order, Suspense pinned prominently at top when present
  const rows = Array.from(rowsByCode.values()).sort((a, b) => {
    if (a.isSuspense && !b.isSuspense) return -1;
    if (!a.isSuspense && b.isSuspense) return 1;
    return a.accountCode.localeCompare(b.accountCode, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    rows,
    coaAccounts,
    coaById,
    priorNominalNet,
    retainedEarningsCode,
  };
}

/**
 * Inspects the Trial Balance rows, Chart of Accounts Opening Balances, Suspense
 * postings, Manual GL entries, Journal Vouchers, Special/General Journals, and
 * Purchase/Sale splits to produce an actionable root-cause breakdown for users.
 */
export function diagnoseTrialBalance(
  rawClient: Client,
  glClient: Client,
  tbResult: CleanTrialBalanceResult,
  _startISO: string,
  endISO: string
): TrialBalanceDiagnosticReport {
  const { rows, coaAccounts } = tbResult;

  const qbdTotalDr = round2(rows.reduce((s, r) => s + (r.endingBalance > 0 ? r.endingBalance : 0), 0));
  const qbdTotalCr = round2(rows.reduce((s, r) => s + (r.endingBalance < 0 ? -r.endingBalance : 0), 0));
  const qbdDiff = round2(qbdTotalDr - qbdTotalCr);

  const periodDr = round2(rows.reduce((s, r) => s + r.debit, 0));
  const periodCr = round2(rows.reduce((s, r) => s + r.credit, 0));
  const periodDiff = round2(periodDr - periodCr);

  const beginningNet = round2(rows.reduce((s, r) => s + r.beginningBalance, 0));
  const endingNet = round2(rows.reduce((s, r) => s + r.endingBalance, 0));

  const unadjDr = round2(rows.reduce((s, r) => s + r.unadjDr, 0));
  const unadjCr = round2(rows.reduce((s, r) => s + r.unadjCr, 0));
  const unadjDiff = round2(unadjDr - unadjCr);

  const adjDr = round2(rows.reduce((s, r) => s + r.adjDr, 0));
  const adjCr = round2(rows.reduce((s, r) => s + r.adjCr, 0));
  const adjDiff = round2(adjDr - adjCr);

  const causes: TbDiagnosticCause[] = [];

  // ---------------------------------------------------------------------------
  // CAUSE 1: Unbalanced Chart of Accounts Opening Balances
  // ---------------------------------------------------------------------------
  let openingDrTotal = 0;
  let openingCrTotal = 0;
  const openingItems: TbDiagnosticItem[] = [];

  for (const acc of coaAccounts) {
    if (isNominalAccountType(acc.type)) continue;
    const rawOpen = glOpeningBalance(acc);
    if (Math.abs(rawOpen) < 0.005) continue;
    const normal = acc.normalSide || getNormalSide(acc.type || '');
    const dr = normal === 'debit' ? Math.abs(rawOpen) : 0;
    const cr = normal === 'credit' ? Math.abs(rawOpen) : 0;
    openingDrTotal += dr;
    openingCrTotal += cr;
    openingItems.push({
      id: `open:${acc.id}`,
      codeOrRef: String(acc.id),
      title: acc.name || String(acc.id),
      subtitle: `${acc.type || 'Account'} (${normal === 'credit' ? 'Credit' : 'Debit'} normal${acc.hidden ? ' · Hidden' : ''})`,
      debit: round2(dr),
      credit: round2(cr),
      netEffect: round2(dr - cr),
      action: { label: 'Edit in COA', page: 'coa' },
    });
  }

  openingDrTotal = round2(openingDrTotal);
  openingCrTotal = round2(openingCrTotal);
  const openingDiff = round2(openingDrTotal - openingCrTotal);

  if (Math.abs(openingDiff) >= 0.01) {
    const needSide = openingDiff > 0 ? 'Credit' : 'Debit';
    const excessSide = openingDiff > 0 ? 'Debit' : 'Credit';
    const absDiffFmt = Math.abs(openingDiff).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    causes.push({
      id: 'opening_balances_unbalanced',
      severity: 'error',
      title: 'Unbalanced Chart of Accounts Opening Balances',
      summary: `Total Opening ${excessSide}s exceed Opening ${needSide}s by ₱${absDiffFmt}. Opening balances entered on individual Asset, Liability, or Equity accounts must have an equal offsetting ${needSide} balance.`,
      howToFix: `Open Chart of Accounts and verify each account's Opening Balance. Enter the missing ₱${absDiffFmt} ${needSide} under Owner's Capital, Retained Earnings, or the corresponding ${needSide.toLowerCase()} account so Total Opening Debits equal Total Opening Credits.`,
      debitTotal: openingDrTotal,
      creditTotal: openingCrTotal,
      variance: openingDiff,
      items: openingItems,
      primaryAction: { label: 'Fix Opening Balances in Chart of Accounts', page: 'coa' },
    });
  }

  // ---------------------------------------------------------------------------
  // CAUSE 2: Unmapped Account Titles / Auto-Suspense Balancing Plugs
  // ---------------------------------------------------------------------------
  const suspenseGl = (glClient.glAccounts || []).find(
    (g) => String(g.accountId ?? g.id) === SUSPENSE_ACCOUNT_ID
  );
  const suspenseEntries = (suspenseGl?.entries || []).filter((e) => {
    const d = entryDateKey(e);
    return (!d || d <= endISO) && (Math.abs(parseNum(e.debit)) >= 0.005 || Math.abs(parseNum(e.credit)) >= 0.005);
  });

  let suspenseDr = 0;
  let suspenseCr = 0;
  const suspenseItems: TbDiagnosticItem[] = [];

  for (const e of suspenseEntries) {
    const dr = round2(parseNum(e.debit));
    const cr = round2(parseNum(e.credit));
    suspenseDr += dr;
    suspenseCr += cr;
    const rawDesc = String(e.particularsDr || e.particularsCr || '').trim();
    const ref = String(e.refDr || e.refCr || '').trim();
    const date = entryDateKey(e);
    const origin = resolveEntryOrigin(e);

    const unmappedMatch = rawDesc.match(/\[Unmapped:\s*([^\]]+)\]/i);
    const isPlug = /\[Auto-Suspense Balancing Plug\]/i.test(rawDesc);

    const cleanTitle = unmappedMatch
      ? `Missing/Unmatched Account: "${unmappedMatch[1].trim()}"`
      : isPlug
      ? `One-Sided Entry Plugged (${origin.moduleName})`
      : rawDesc || `Unmapped ${origin.moduleName} Posting`;

    suspenseItems.push({
      id: `susp:${e.id}`,
      date: date || undefined,
      codeOrRef: ref || origin.moduleName,
      title: cleanTitle,
      subtitle: `${origin.moduleName}${rawDesc ? ` — ${rawDesc}` : ''}`,
      debit: dr,
      credit: cr,
      netEffect: round2(dr - cr),
      action: origin.action,
    });
  }

  suspenseDr = round2(suspenseDr);
  suspenseCr = round2(suspenseCr);
  const suspenseNet = round2(suspenseDr - suspenseCr);

  if (suspenseItems.length > 0) {
    const firstAction = suspenseItems[0]?.action || {
      label: 'Open Expense History',
      page: 'history',
      historyTab: 'expenses',
    };
    causes.push({
      id: 'unmapped_suspense_entries',
      severity: Math.abs(suspenseNet) >= 0.01 ? 'error' : 'warning',
      title: `${suspenseItems.length} Transaction Leg${suspenseItems.length === 1 ? '' : 's'} Stranded in Unmapped / Suspense Account`,
      summary:
        'These transactions used a blank or unrecognized Account Title (or had unequal Debits and Credits in a journal batch) and were parked in the Suspense Account so double-entry totals would not silently drop them.',
      howToFix:
        'Click the Fix button next to each transaction below to assign a valid Chart of Accounts title in Expense/Income History or Journals, or add the missing account title in Chart of Accounts.',
      debitTotal: suspenseDr,
      creditTotal: suspenseCr,
      variance: suspenseNet,
      items: suspenseItems.slice(0, 50),
      primaryAction: firstAction,
      secondaryAction: {
        label: 'Inspect Suspense Ledger',
        page: 'ledger',
        drilldownAccountId: SUSPENSE_ACCOUNT_ID,
        drilldownAccountName: 'Unmapped / Suspense Account',
      },
    });
  }

  // ---------------------------------------------------------------------------
  // CAUSE 3: One-Sided Manual General Ledger Entries (`!entry.auto`)
  // ---------------------------------------------------------------------------
  let manualGlDr = 0;
  let manualGlCr = 0;
  const manualByDate = new Map<
    string,
    {
      date: string;
      dr: number;
      cr: number;
      entries: Array<{ accountCode: string; accountTitle: string; entry: GeneralLedgerEntry; dr: number; cr: number }>;
    }
  >();

  for (const g of glClient.glAccounts || []) {
    const accCode = String(g.accountId ?? g.id);
    for (const e of g.entries || []) {
      if (e.auto) continue;
      const d = entryDateKey(e);
      if (d && d > endISO) continue;
      const dr = round2(parseNum(e.debit));
      const cr = round2(parseNum(e.credit));
      if (dr === 0 && cr === 0) continue;
      manualGlDr += dr;
      manualGlCr += cr;
      const dateKey = d || 'Undated';
      const grp = manualByDate.get(dateKey) || { date: dateKey, dr: 0, cr: 0, entries: [] };
      grp.dr += dr;
      grp.cr += cr;
      grp.entries.push({
        accountCode: accCode,
        accountTitle: g.accountTitle || accCode,
        entry: e,
        dr,
        cr,
      });
      manualByDate.set(dateKey, grp);
    }
  }

  manualGlDr = round2(manualGlDr);
  manualGlCr = round2(manualGlCr);
  const manualGlDiff = round2(manualGlDr - manualGlCr);

  if (Math.abs(manualGlDiff) >= 0.01) {
    const manualItems: TbDiagnosticItem[] = [];
    for (const grp of manualByDate.values()) {
      if (Math.abs(grp.dr - grp.cr) < 0.01) continue;
      for (const item of grp.entries) {
        const desc = String(item.entry.particularsDr || item.entry.particularsCr || 'Manual GL entry').trim();
        const ref = String(item.entry.refDr || item.entry.refCr || '').trim();
        manualItems.push({
          id: `mgl:${item.accountCode}:${item.entry.id}`,
          date: grp.date === 'Undated' ? undefined : grp.date,
          codeOrRef: `${item.accountCode}${ref ? ` · ${ref}` : ''}`,
          title: item.accountTitle,
          subtitle: desc,
          debit: item.dr,
          credit: item.cr,
          netEffect: round2(item.dr - item.cr),
          action: {
            label: 'Inspect Account',
            page: 'ledger',
            drilldownAccountId: item.accountCode,
            drilldownAccountName: item.accountTitle,
          },
        });
      }
    }

    const absFmt = Math.abs(manualGlDiff).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    causes.push({
      id: 'manual_gl_unbalanced',
      severity: 'error',
      title: 'One-Sided Manual Entries Typed Directly in General Ledger',
      summary: `Manual entries typed directly into General Ledger T-accounts have ₱${absFmt} more ${manualGlDiff > 0 ? 'Debits than Credits' : 'Credits than Debits'}. Typing into a single General Ledger account does not automatically create an offsetting leg.`,
      howToFix:
        'Open General Ledger to post the matching offsetting entry (or remove the one-sided manual line), and prefer using Journal Vouchers for manual adjustments so Debits and Credits are always validated together.',
      debitTotal: manualGlDr,
      creditTotal: manualGlCr,
      variance: manualGlDiff,
      items: manualItems.slice(0, 40),
      primaryAction: { label: 'Fix Manual Entries in General Ledger', page: 'ledger' },
      secondaryAction: { label: 'Create Balanced Journal Voucher', page: 'journal-voucher' },
    });
  }

  // ---------------------------------------------------------------------------
  // CAUSE 4: Unbalanced Journal Vouchers
  // ---------------------------------------------------------------------------
  const jvItems: TbDiagnosticItem[] = [];
  let jvDrTotal = 0;
  let jvCrTotal = 0;

  for (const jv of rawClient.journalVouchers || []) {
    const d = String(jv.date || '').slice(0, 10);
    if (d && d > endISO) continue;
    let vDr = 0;
    let vCr = 0;
    for (const line of jv.lines || []) {
      vDr += parseNum(line.debit);
      vCr += parseNum(line.credit);
    }
    vDr = round2(vDr);
    vCr = round2(vCr);
    if (Math.abs(vDr - vCr) >= 0.01) {
      jvDrTotal += vDr;
      jvCrTotal += vCr;
      jvItems.push({
        id: `jv:${jv.id}`,
        date: d || undefined,
        codeOrRef: jv.reference || `JV-${String(jv.id).slice(0, 6)}`,
        title: jv.memo || 'Unbalanced Journal Voucher',
        subtitle: `${(jv.lines || []).length} voucher lines — Dr ≠ Cr`,
        debit: vDr,
        credit: vCr,
        netEffect: round2(vDr - vCr),
        action: { label: 'Edit Journal Voucher', page: 'journal-voucher' },
      });
    }
  }

  if (jvItems.length > 0) {
    const jvDiff = round2(jvDrTotal - jvCrTotal);
    causes.push({
      id: 'journal_voucher_unbalanced',
      severity: 'error',
      title: `${jvItems.length} Unbalanced Journal Voucher${jvItems.length === 1 ? '' : 's'}`,
      summary: 'One or more Journal Vouchers have unequal total Debits and Credits.',
      howToFix: 'Open Journal Vouchers and edit the voucher lines listed below so total Debits equal total Credits.',
      debitTotal: round2(jvDrTotal),
      creditTotal: round2(jvCrTotal),
      variance: jvDiff,
      items: jvItems,
      primaryAction: { label: 'Fix in Journal Vouchers', page: 'journal-voucher' },
    });
  }

  // ---------------------------------------------------------------------------
  // CAUSE 5: Purchase Split / Sale VAT Breakdown Discrepancies
  // ---------------------------------------------------------------------------
  const historyIssueItems: TbDiagnosticItem[] = [];
  for (const p of rawClient.purchases || []) {
    const d = String(p.date || '').slice(0, 10);
    if (d && d > endISO) continue;
    // Only flag non-Suspense structural math mismatches here if Suspense already caught missing titles,
    // or include split math errors so user sees exact supplier & invoice
    const issues = auditPurchaseHistoryRow(p, coaAccounts).filter(
      (msg) => !msg.includes('Suspense') || suspenseItems.length === 0
    );
    if (issues.length > 0) {
      const gross = round2(
        parseNum(p.amount) + parseNum(p.exemptAmount) + parseNum(p.zeroRatedAmount) + parseNum(p.inputTax)
      );
      historyIssueItems.push({
        id: `pur:${p.id}`,
        date: d || undefined,
        codeOrRef: p.invoiceNo || 'Expense',
        title: p.supplierName || 'Expense Record',
        subtitle: issues.join(' · '),
        debit: gross,
        credit: 0,
        netEffect: 0,
        action: { label: 'Fix in Expense History', page: 'history', historyTab: 'expenses' },
      });
    }
  }

  for (const s of rawClient.sales || []) {
    const d = String(s.date || '').slice(0, 10);
    if (d && d > endISO) continue;
    const issues = auditSaleHistoryRow(s, coaAccounts);
    if (issues.length > 0) {
      const gross = round2(parseNum(s.amount));
      historyIssueItems.push({
        id: `sal:${s.id}`,
        date: d || undefined,
        codeOrRef: s.ref || 'Sale',
        title: s.buyerName || 'Income Record',
        subtitle: issues.join(' · '),
        debit: 0,
        credit: gross,
        netEffect: 0,
        action: { label: 'Fix in Income History', page: 'history', historyTab: 'income' },
      });
    }
  }

  if (historyIssueItems.length > 0) {
    causes.push({
      id: 'history_row_mismatches',
      severity: 'warning',
      title: `${historyIssueItems.length} Expense / Income Breakdown Discrepanc${historyIssueItems.length === 1 ? 'y' : 'ies'}`,
      summary:
        'These Expense or Income History rows have split-account amounts or VAT breakdowns that do not match the transaction total, or reference an unmapped tax/revenue account.',
      howToFix:
        'Open Expense History or Income History for the dates listed below and re-save each highlighted transaction so its split lines and VAT amounts match.',
      debitTotal: round2(historyIssueItems.reduce((s, i) => s + i.debit, 0)),
      creditTotal: round2(historyIssueItems.reduce((s, i) => s + i.credit, 0)),
      variance: 0,
      items: historyIssueItems.slice(0, 30),
      primaryAction: historyIssueItems[0].action || {
        label: 'Open Transaction History',
        page: 'history',
        historyTab: 'expenses',
      },
    });
  }

  // ---------------------------------------------------------------------------
  // CAUSE 6: Hidden or Unlinked Accounts Holding Non-Zero Balances
  // ---------------------------------------------------------------------------
  const hiddenOrOrphanRows = rows.filter(
    (r) => !r.isSuspense && (r.isHidden || r.isOrphanGl) && Math.abs(r.endingBalance) >= 0.005
  );
  if (hiddenOrOrphanRows.length > 0) {
    const hDr = round2(hiddenOrOrphanRows.reduce((s, r) => s + (r.endingBalance > 0 ? r.endingBalance : 0), 0));
    const hCr = round2(hiddenOrOrphanRows.reduce((s, r) => s + (r.endingBalance < 0 ? -r.endingBalance : 0), 0));
    causes.push({
      id: 'hidden_or_orphan_accounts',
      severity: 'warning',
      title: `${hiddenOrOrphanRows.length} Hidden or Unlinked Account${hiddenOrOrphanRows.length === 1 ? '' : 's'} Carrying Active Balances`,
      summary:
        'Accounts hidden in Chart of Accounts (or unlinked ledger buckets) still hold non-zero balances. They are included in this Trial Balance so your totals do not become artificially out of balance.',
      howToFix:
        'Unhide these accounts in Chart of Accounts or reclassify their balances to an active account via a Journal Voucher.',
      debitTotal: hDr,
      creditTotal: hCr,
      variance: round2(hDr - hCr),
      items: hiddenOrOrphanRows.map((r) => ({
        id: `hid:${r.accountCode}`,
        codeOrRef: r.displayCode,
        title: r.accountTitle,
        subtitle: r.isHidden ? 'Hidden in Chart of Accounts' : 'Ledger entries without matching COA code',
        debit: r.endingBalance > 0 ? round2(r.endingBalance) : 0,
        credit: r.endingBalance < 0 ? round2(-r.endingBalance) : 0,
        netEffect: round2(r.endingBalance),
        action: {
          label: 'Inspect Entries',
          page: 'coa',
          drilldownAccountId: r.accountCode,
          drilldownAccountName: r.accountTitle,
        },
      })),
      primaryAction: { label: 'Review Hidden Accounts in COA', page: 'coa' },
    });
  }

  // ---------------------------------------------------------------------------
  // CAUSE 7 (Completeness Guarantee): Pinpoint Any Remaining Unbalanced Dates/Batches
  // ---------------------------------------------------------------------------
  const explainedVariance = round2(openingDiff + manualGlDiff);
  const unexplainedVariance = round2(endingNet - explainedVariance);

  if (Math.abs(endingNet) >= 0.01 && Math.abs(unexplainedVariance) >= 0.01) {
    const byDateAndSource = new Map<
      string,
      { date: string; moduleName: string; dr: number; cr: number; sampleRef: string; action: TbFixActionTarget }
    >();

    for (const g of glClient.glAccounts || []) {
      for (const e of g.entries || []) {
        if (!e.auto) continue; // manual entries already analyzed in Cause 3
        const d = entryDateKey(e);
        if (d && d > endISO) continue;
        const dr = parseNum(e.debit);
        const cr = parseNum(e.credit);
        if (dr === 0 && cr === 0) continue;
        const origin = resolveEntryOrigin(e);
        const key = `${d || 'Undated'}||${origin.moduleName}`;
        const cur = byDateAndSource.get(key) || {
          date: d || 'Undated',
          moduleName: origin.moduleName,
          dr: 0,
          cr: 0,
          sampleRef: String(e.refDr || e.refCr || '').trim(),
          action: origin.action,
        };
        cur.dr += dr;
        cur.cr += cr;
        if (!cur.sampleRef) cur.sampleRef = String(e.refDr || e.refCr || '').trim();
        byDateAndSource.set(key, cur);
      }
    }

    const residualItems: TbDiagnosticItem[] = [];
    let resDr = 0;
    let resCr = 0;
    for (const [k, grp] of byDateAndSource.entries()) {
      const diff = round2(grp.dr - grp.cr);
      if (Math.abs(diff) < 0.01) continue;
      resDr += grp.dr;
      resCr += grp.cr;
      residualItems.push({
        id: `res:${k}`,
        date: grp.date === 'Undated' ? undefined : grp.date,
        codeOrRef: grp.sampleRef || grp.moduleName,
        title: `${grp.moduleName} (${grp.date})`,
        subtitle: `Posted Debits and Credits differ by ₱${Math.abs(diff).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        debit: round2(grp.dr),
        credit: round2(grp.cr),
        netEffect: diff,
        action: grp.action,
      });
    }

    if (residualItems.length > 0) {
      causes.push({
        id: 'residual_imbalance',
        severity: 'error',
        title: 'Unbalanced Journal Posting Batch Detected',
        summary: `Specific automated posting dates below have unequal total Debits and Credits totaling ₱${Math.abs(unexplainedVariance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`,
        howToFix: 'Open the source module for each date listed below and re-save the transaction or post a rounding adjustment.',
        debitTotal: round2(resDr),
        creditTotal: round2(resCr),
        variance: round2(resDr - resCr),
        items: residualItems.slice(0, 30),
        primaryAction: residualItems[0].action,
      });
    }
  }

  const isMathBalanced = Math.abs(qbdDiff) < 0.01 && Math.abs(periodDiff) < 0.01;
  const isCleanlyBalanced = isMathBalanced && suspenseItems.length === 0 && causes.every((c) => c.severity !== 'error');

  return {
    isCleanlyBalanced,
    isMathBalanced,
    qbdTotalDr,
    qbdTotalCr,
    qbdDiff,
    periodDr,
    periodCr,
    periodDiff,
    beginningNet,
    endingNet,
    unadjDr,
    unadjCr,
    unadjDiff,
    adjDr,
    adjCr,
    adjDiff,
    suspenseNet,
    suspenseEntryCount: suspenseItems.length,
    priorNominalRollForward: round2(tbResult.priorNominalNet),
    causes,
  };
}
