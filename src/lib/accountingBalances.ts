import { Client, CoaAccount, GeneralLedgerAccount, GeneralLedgerEntry } from '../types';
import { inferNormalSide, getDefaultAccountsForIndustry, glOpeningBalance, isNominalAccountType } from './journalDefaults';

export interface AccountBalance {
  account: CoaAccount;
  debit: number;
  credit: number;
  balance: number;
  currentYearDebit: number;
  currentYearCredit: number;
  currentYearBalance: number;
}

const num = (v: any) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v ?? '').replace(/,/g, '').replace(/[₱P()]/g, '').trim());
  if (!Number.isFinite(n)) return 0;
  return String(v).includes('(') ? -Math.abs(n) : n;
};

/** Parse ISO (YYYY-MM-DD), MM/DD/YYYY, or YYYY/MM/DD calendar dates without local-timezone shifts. */
export function parseIsoDateParts(raw: unknown): { year: number; month: number; day: number } | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const year = Number(iso[1]), month = Number(iso[2]), day = Number(iso[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return { year, month, day };
  }
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) {
    const month = Number(mdy[1]), day = Number(mdy[2]), year = Number(mdy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return { year, month, day };
  }
  const ymdSlash = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (ymdSlash) {
    const year = Number(ymdSlash[1]), month = Number(ymdSlash[2]), day = Number(ymdSlash[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return { year, month, day };
  }
  return null;
}

/** UTC epoch milliseconds for a calendar date string (timezone-safe). */
export function parseIsoDayUtc(raw: unknown): number | null {
  const parts = parseIsoDateParts(raw);
  if (!parts) return null;
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/** Extract { year, month } (1..12) from a date string without timezone drift. */
export function extractYearMonth(raw: unknown): { year: number; month: number } | null {
  const parts = parseIsoDateParts(raw);
  if (parts) return { year: parts.year, month: parts.month };
  const s = String(raw ?? '').trim();
  const ym = s.match(/^(\d{4})-(\d{2})$/);
  if (ym) {
    const year = Number(ym[1]), month = Number(ym[2]);
    if (month >= 1 && month <= 12) return { year, month };
  }
  return null;
}

/** Last calendar day (28..31) of a given year and 1-based month using UTC math. */
export function lastDayOfMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Format numeric (year, month 1..12, day) as canonical YYYY-MM-DD. */
export function formatIsoDateUtc(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function entryYear(date: string): number | null {
  if (!date) return null;
  const parts = parseIsoDateParts(date);
  if (parts) return parts.year;
  const m = String(date).match(/(?:^|[-/])(\d{4})(?:[-/]|$)/);
  if (m) return Number(m[1]);
  return null;
}

export function getCurrentYear(client: Client): number {
  const years = (client.glAccounts || []).flatMap(g =>
    (g.entries || []).flatMap(e => [entryYear(e.dateDr), entryYear(e.dateCr)])
  ).filter((y): y is number => y !== null);
  return years.length ? Math.max(...years) : new Date().getFullYear();
}

export function getCoaAccounts(client: Client, options?: { includeHidden?: boolean }): CoaAccount[] {
  const list = client.accounts && client.accounts.length > 0
    ? client.accounts
    : getDefaultAccountsForIndustry(
        client.industry,
        client.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
        {
          taxpayerClassification: client.taxpayerClassification,
          vatRegistrationType: client.vatRegistrationType,
        }
      );
  return options?.includeHidden ? list : list.filter(a => !a.hidden);
}

export function getAccountBalances(client: Client, year = getCurrentYear(client)): AccountBalance[] {
  const gl = client.glAccounts || [];
  // Include archived (hidden) accounts that have balances/postings so Trial Balance & Financial Statements stay balanced.
  return getCoaAccounts(client, { includeHidden: true }).map(account => {
    const g = gl.find(x => x.accountId === account.id || x.id === account.id);
    const opening = glOpeningBalance(account);
    const normal = account.normalSide || inferNormalSide(account.type || '', account.name);
    const signedOpening = normal === 'debit' ? opening : -opening;
    let debit = signedOpening > 0 ? signedOpening : 0;
    let credit = signedOpening < 0 ? Math.abs(signedOpening) : 0;
    let currentYearDebit = 0;
    let currentYearCredit = 0;

    (g?.entries || []).forEach(e => {
      const d = num(e.debit);
      const c = num(e.credit);
      debit += d;
      credit += c;
      const drYear = entryYear(e.dateDr || e.dateCr || '');
      const crYear = entryYear(e.dateCr || e.dateDr || '');
      if (drYear === year) currentYearDebit += d;
      if (crYear === year) currentYearCredit += c;
    });

    const balance = debit - credit;
    const currentYearBalance = signedOpening + currentYearDebit - currentYearCredit;
    return { account, debit, credit, balance, currentYearDebit, currentYearCredit, currentYearBalance };
  });
}

/**
 * Returns the automatic, up-to-date ending balance for a single Chart of
 * Accounts entry, derived entirely from that account's opening balance plus
 * every General Ledger entry posted to it. Because it always recomputes from
 * the live General Ledger (rather than reading a stored value), the Chart of
 * Accounts' Running Balance column stays in sync automatically whenever
 * entries are added, edited, or removed in the General Ledger.
 */
export function balanceFor(client: Client, accountId: string): AccountBalance | undefined {
  const account = getCoaAccounts(client).find(a => a.id === accountId)
    || (client.accounts || []).find(a => a.id === accountId);
  if (!account) return undefined;

  const gl = client.glAccounts || [];
  const g = gl.find(x => x.accountId === account.id || x.id === account.id);
  const opening = glOpeningBalance(account);
  const normal = account.normalSide || inferNormalSide(account.type || '', account.name);
  const signedOpening = normal === 'debit' ? opening : -opening;
  let debit = signedOpening > 0 ? signedOpening : 0;
  let credit = signedOpening < 0 ? Math.abs(signedOpening) : 0;
  let currentYearDebit = 0;
  let currentYearCredit = 0;
  const year = getCurrentYear(client);

  (g?.entries || []).forEach(e => {
    const d = num(e.debit);
    const c = num(e.credit);
    debit += d;
    credit += c;
    const drYear = entryYear(e.dateDr || e.dateCr || '');
    const crYear = entryYear(e.dateCr || e.dateDr || '');
    if (drYear === year) currentYearDebit += d;
    if (crYear === year) currentYearCredit += c;
  });

  const balance = debit - credit;
  const currentYearBalance = signedOpening + currentYearDebit - currentYearCredit;
  return { account, debit, credit, balance, currentYearDebit, currentYearCredit, currentYearBalance };
}

export function getRunningBalances(client: Client, account: CoaAccount): { entryId: string; debit: number; credit: number; balance: number }[] {
  const gl = client.glAccounts || [];
  const g = gl.find(x => x.accountId === account.id || x.id === account.id);
  const normal = account.normalSide || inferNormalSide(account.type || '', account.name);
  let running = (normal === 'debit' ? 1 : -1) * glOpeningBalance(account);
  return (g?.entries || []).map(e => {
    const d = num(e.debit);
    const c = num(e.credit);
    running += d - c;
    return { entryId: e.id, debit: d, credit: c, balance: running };
  });
}

export function formatAccountAmount(n: number): string {
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `(${abs})` : abs;
}

// ---------------------------------------------------------------------------
// Profit & Loss — single source of truth
// ---------------------------------------------------------------------------
// The Profit & Loss report and anywhere else that needs revenue/expense/net
// income (e.g. the Dashboard) must show the exact same figures. Both call
// this function instead of computing their own totals, so the two pages can
// never drift apart.

export interface ProfitAndLossAccountLine {
  account_id: string;
  account_name: string;
  account_type: string;
  period_debit: number;
  period_credit: number;
  period_balance: number;
  balance: number;
}

export interface ProfitAndLossTotals {
  year: number;
  balances: ProfitAndLossAccountLine[];
  revenue: ProfitAndLossAccountLine[];
  costs: ProfitAndLossAccountLine[];
  expenses: ProfitAndLossAccountLine[];
  revenueTotal: number;
  costTotal: number;
  expenseTotal: number;
  grossIncome: number;
  netIncome: number;
}

/**
 * Computes the Profit & Loss report's account lines and totals for a given
 * fiscal year (defaults to the client's current year), straight from the
 * synchronized General Ledger. This is the exact calculation shown on the
 * Profit & Loss page — reuse it anywhere revenue, expenses, or net income
 * need to be displayed so the figures always agree with that report.
 */
export function getProfitAndLossTotals(client: Client, year = getCurrentYear(client)): ProfitAndLossTotals {
  // Financial statements must use the SAME year-end balances shown by the
  // Trial Balance.  getAccountBalances() includes each account's opening
  // balance plus the current-year General Ledger movements, so an account
  // with an opening balance is included even when it has no journal entries.
  const accountBalances = getAccountBalances(client, year);
  const balances: ProfitAndLossAccountLine[] = accountBalances
    .filter(({ account }) => isNominalAccountType(account.type))
    .map(({ account, currentYearDebit, currentYearCredit, currentYearBalance }) => ({
      account_id: String(account.id),
      account_name: String(account.name || ''),
      account_type: String(account.type || ''),
      period_debit: currentYearDebit,
      period_credit: currentYearCredit,
      period_balance: currentYearDebit - currentYearCredit,
      // This is the Trial Balance ending balance for the selected year.
      balance: currentYearBalance,
    }));

  const revenue = balances.filter(x =>
    ['revenue', 'revenues', 'income', 'sales', 'other income'].includes((x.account_type || '').toLowerCase().trim())
  );
  const costs = balances.filter(x => ['cost', 'costs', 'cost of sales'].includes((x.account_type || '').toLowerCase().trim()));
  const expenses = balances.filter(x =>
    ['expense', 'expenses', 'other expense', 'other expenses'].includes((x.account_type || '').toLowerCase().trim())
  );

  // Signed netting preserves contra-revenue (Sales Returns/Discounts),
  // contra-cost (Purchase Returns/Discounts), and expense reversals per PFRS.
  // Credit-normal P&L accounts have positive amounts when signed TB balance is negative.
  const revenueTotal = revenue.reduce((n, x) => n + (-x.balance), 0);
  const costTotal = costs.reduce((n, x) => n + x.balance, 0);
  const expenseTotal = expenses.reduce((n, x) => n + x.balance, 0);
  const grossIncome = revenueTotal - costTotal;
  const netIncome = grossIncome - expenseTotal;

  return { year, balances, revenue, costs, expenses, revenueTotal, costTotal, expenseTotal, grossIncome, netIncome };
}

// ---------------------------------------------------------------------------
// Period-filtered P&L (Run 004 / T004) — arbitrary date range + monthly series
// ---------------------------------------------------------------------------
// Same exact math as getProfitAndLossTotals but over any [start, endExclusive)
// ISO date window. Powers the Dashboard's period selector, period-over-period
// deltas, and monthly sparklines. Figures always agree with the P&L report.
export interface PeriodPnL {
  revenueTotal: number;
  costTotal: number;
  expenseTotal: number;
  netIncome: number;
}

export function getProfitAndLossForPeriod(client: Client, startISO: string, endExclusiveISO: string): PeriodPnL {
  const gl = client.glAccounts || [];
  const balances = getCoaAccounts(client, { includeHidden: true }).map((coaAccount) => {
    const g = gl.find(x => x.accountId === coaAccount.id || x.id === coaAccount.id);
    const entries = Array.isArray(g?.entries) ? g.entries : [];
    const periodEntries = entries.filter((entry: any) => {
      const d = normalizeDateISO(entry.date || entry.dateDr || entry.dateCr || '');
      return Boolean(d) && d >= startISO && d < endExclusiveISO;
    });
    const period_debit = periodEntries.reduce((n: number, e: any) => n + num(e.debit), 0);
    const period_credit = periodEntries.reduce((n: number, e: any) => n + num(e.credit), 0);
    return { account_type: String(coaAccount.type || g?.accountType || '').toLowerCase().trim(), period_debit, period_credit };
  });
  // Signed netting preserves contra-revenue, contra-cost, and credit-memo reversals
  const revenueTotal = balances.filter(x => ['revenue', 'revenues', 'income', 'sales', 'other income'].includes(x.account_type))
    .reduce((n, x) => n + (x.period_credit - x.period_debit), 0);
  const costTotal = balances.filter(x => ['cost', 'costs', 'cost of sales'].includes(x.account_type))
    .reduce((n, x) => n + (x.period_debit - x.period_credit), 0);
  const expenseTotal = balances.filter(x => ['expense', 'expenses', 'other expense', 'other expenses'].includes(x.account_type))
    .reduce((n, x) => n + (x.period_debit - x.period_credit), 0);
  return { revenueTotal, costTotal, expenseTotal, netIncome: revenueTotal - costTotal - expenseTotal };
}

/** Monthly revenue/expenses for the last `monthsBack` months (oldest first) —
 *  used for Dashboard sparklines. End month is the current (partial) month. */
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getMonthlyPnL(client: Client, monthsBack = 6): { label: string; revenue: number; expenses: number }[] {
  const now = new Date();
  const baseYear = now.getUTCFullYear();
  const baseMonthIdx = now.getUTCMonth(); // 0..11
  const out: { label: string; revenue: number; expenses: number }[] = [];
  for (let i = monthsBack - 1; i >= 0; i--) {
    const startDate = new Date(Date.UTC(baseYear, baseMonthIdx - i, 1));
    const endDate = new Date(Date.UTC(baseYear, baseMonthIdx - i + 1, 1));
    const startIso = formatIsoDateUtc(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, 1);
    const endIso = formatIsoDateUtc(endDate.getUTCFullYear(), endDate.getUTCMonth() + 1, 1);
    const p = getProfitAndLossForPeriod(client, startIso, endIso);
    out.push({ label: SHORT_MONTHS[startDate.getUTCMonth()], revenue: p.revenueTotal, expenses: p.costTotal + p.expenseTotal });
  }
  return out;
}

// ---------------------------------------------------------------------------
// General Ledger — single source of truth for account running balances
// ---------------------------------------------------------------------------
// The General Ledger page and anywhere else that needs a live account
// balance (e.g. the Dashboard's Accounts Receivable / Accounts Payable
// cards) must agree exactly, so they share this same balance formula.

/** Normalize YYYY-MM-DD, MM/DD/YYYY, or YYYY/MM/DD strings to canonical YYYY-MM-DD (UTC-safe). */
function normalizeDateISO(raw: unknown): string {
  const parts = parseIsoDateParts(raw);
  if (parts) return formatIsoDateUtc(parts.year, parts.month, parts.day);
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return '';
  return formatIsoDateUtc(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
}

export function normalizeIsoDate(raw: unknown): string {
  const parts = parseIsoDateParts(raw);
  if (parts) return formatIsoDateUtc(parts.year, parts.month, parts.day);
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return formatIsoDateUtc(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
  }
  return s.slice(0, 10);
}

export const entryDateKey = (entry: Pick<GeneralLedgerEntry, 'dateDr' | 'dateCr'>) =>
  normalizeDateISO(entry.dateDr || entry.dateCr || '');

const glAmount = (value: unknown) => {
  const n = parseFloat(String(value ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/**
 * Returns a General Ledger account's running balance from its opening
 * balance plus every entry dated strictly before `cutoffDateExclusive`
 * (format `YYYY-MM-DD`). This mirrors the General Ledger page's own
 * beginning/ending balance math exactly. The opening balance is placed on
 * its normal side (a credit-normal account's opening balance is entered as
 * a plain positive amount but represents a credit, so it is applied as
 * negative here) — matching the sign convention used by the General
 * Ledger's own balance formatting and the Chart of Accounts' Running
 * Balance column.
 */
export function glAccountBalanceBefore(account: GeneralLedgerAccount, cutoffDateExclusive: string): number {
  const openingRaw = isNominalAccountType(account.accountType) ? 0 : glAmount(account.openingBalance);
  const normal = account.normalSide || inferNormalSide(account.accountType || '', account.accountTitle || '');
  const opening = normal === 'credit' ? -openingRaw : openingRaw;
  return (account.entries || []).reduce((total, entry) => {
    const d = entryDateKey(entry);
    if (!(d && d < cutoffDateExclusive)) return total;
    return total + glAmount(entry.debit) - glAmount(entry.credit);
  }, opening);
}

/**
 * Returns a General Ledger account's balance as of today — i.e. the ending
 * balance the General Ledger page would show for the current period, with
 * any entries dated after today excluded.
 */
export function glAccountCurrentBalance(account: GeneralLedgerAccount): number {
  const now = new Date();
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const cutoff = formatIsoDateUtc(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate());
  return glAccountBalanceBefore(account, cutoff);
}

/** Single source of truth for displaying an entity's formal name on reports
 *  (Trial Balance, P&L, Balance Sheet, Invoices, Aging). */
const isPlaceholderClientName = (val: string): boolean => /^new\s+client\s*\d*$/i.test(val.trim());

export function getClientLegalDisplayName(client: Partial<Client> | null | undefined): string {
  if (!client) return '';
  const trade = String(client.tradeName || '').trim();
  const registered = String(client.registeredName || '').trim();
  const rawName = String(client.name || '').trim();
  const name = isPlaceholderClientName(rawName) ? '' : rawName;
  const person = [client.firstName, client.middleName, client.lastName]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(' ');
  if (client.taxpayerClassification === 'Individual') {
    return person || trade || registered || name || rawName;
  }
  return registered || trade || person || name || rawName;
}

export interface RangeAccountBalance {
  account: CoaAccount;
  beginningBalance: number;
  periodDebit: number;
  periodCredit: number;
  endingBalance: number;
  /** Operational/auto-posted debits & credits (Unadjusted TB). */
  unadjDebit: number;
  unadjCredit: number;
  /** Manual Journal Voucher / Manual GL adjusting debits & credits. */
  adjDebit: number;
  adjCredit: number;
}

/**
 * Computes account balances over an inclusive [startISO, endISO] date range
 * with Unadjusted vs. Adjusting (Manual JV / Manual GL) splits for 6-Column
 * Working Trial Balance, custom-range P&L, and custom As-Of Balance Sheet.
 */
export function getAccountBalancesForRange(
  client: Client,
  startISO: string,
  endISO: string
): RangeAccountBalance[] {
  const gl = client.glAccounts || [];
  return getCoaAccounts(client, { includeHidden: true }).map(account => {
    const g = gl.find(x => x.accountId === account.id || x.id === account.id);
    const openingRaw = isNominalAccountType(account.type) ? 0 : glOpeningBalance(account);
    const normal = account.normalSide || inferNormalSide(account.type || '', account.name);
    let beginningBalance = normal === 'credit' ? -openingRaw : openingRaw;
    let periodDebit = 0;
    let periodCredit = 0;
    let unadjDebit = 0;
    let unadjCredit = 0;
    let adjDebit = 0;
    let adjCredit = 0;

    (g?.entries || []).forEach(e => {
      const d = entryDateKey(e);
      if (!d) return;
      const dr = num(e.debit);
      const cr = num(e.credit);
      if (d < startISO) {
        if (!isNominalAccountType(account.type)) {
          beginningBalance += dr - cr;
        }
        return;
      }
      if (d > endISO) return;
      periodDebit += dr;
      periodCredit += cr;
      const isAdjusting = !e.auto || /journal voucher/i.test(String(e.autoSource || ''));
      if (isAdjusting) {
        adjDebit += dr;
        adjCredit += cr;
      } else {
        unadjDebit += dr;
        unadjCredit += cr;
      }
    });

    const endingBalance = beginningBalance + periodDebit - periodCredit;
    return {
      account,
      beginningBalance,
      periodDebit,
      periodCredit,
      endingBalance,
      unadjDebit,
      unadjCredit,
      adjDebit,
      adjCredit,
    };
  });
}

/**
 * Exact same structure as getProfitAndLossTotals, calculated over any inclusive
 * [startISO, endISO] date range.
 */
export function getProfitAndLossForRange(
  client: Client,
  startISO: string,
  endISO: string
): ProfitAndLossTotals {
  const yr = Number(startISO.slice(0, 4)) || getCurrentYear(client);
  const rangeBalances = getAccountBalancesForRange(client, startISO, endISO);
  const balances: ProfitAndLossAccountLine[] = rangeBalances
    .filter(({ account }) => isNominalAccountType(account.type))
    .map(({ account, periodDebit, periodCredit, endingBalance }) => ({
      account_id: String(account.id),
      account_name: String(account.name || ''),
      account_type: String(account.type || ''),
      period_debit: periodDebit,
      period_credit: periodCredit,
      period_balance: periodDebit - periodCredit,
      balance: endingBalance,
    }));

  const revenue = balances.filter(x =>
    ['revenue', 'revenues', 'income', 'sales', 'other income'].includes((x.account_type || '').toLowerCase().trim())
  );
  const costs = balances.filter(x => ['cost', 'costs', 'cost of sales'].includes((x.account_type || '').toLowerCase().trim()));
  const expenses = balances.filter(x =>
    ['expense', 'expenses', 'other expense', 'other expenses'].includes((x.account_type || '').toLowerCase().trim())
  );

  const revenueTotal = revenue.reduce((n, x) => n + (-x.balance), 0);
  const costTotal = costs.reduce((n, x) => n + x.balance, 0);
  const expenseTotal = expenses.reduce((n, x) => n + x.balance, 0);
  const grossIncome = revenueTotal - costTotal;
  const netIncome = grossIncome - expenseTotal;

  return { year: yr, balances, revenue, costs, expenses, revenueTotal, costTotal, expenseTotal, grossIncome, netIncome };
}

/**
 * Defensive guard to exclude voided records from tax, aging, and GL aggregators.
 */
export function isActiveRecord(r: any): boolean {
  if (!r) return false;
  return !r.isVoided && !r.is_voided && !r.voidedAt && !r.voided_at;
}

/**
 * Computes net unclosed nominal (P&L) earnings prior to `beforeISO` (credit - debit)
 * so multi-year Balance Sheets stay balanced even when prior-year closing JVs were not posted.
 */
export function getPriorUnclosedEarnings(client: Client, beforeISO: string): number {
  const gl = client.glAccounts || [];
  let net = 0;
  for (const account of getCoaAccounts(client, { includeHidden: true })) {
    if (!isNominalAccountType(account.type)) continue;
    const g = gl.find(x => x.accountId === account.id || x.id === account.id);
    if (!g?.entries?.length) continue;
    for (const e of g.entries) {
      const d = entryDateKey(e);
      if (d && d < beforeISO) {
        net += num(e.credit) - num(e.debit);
      }
    }
  }
  return Math.round(net * 100) / 100;
}
