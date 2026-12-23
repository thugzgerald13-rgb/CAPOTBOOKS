import { Client, CoaAccount, GeneralLedgerAccount, GeneralLedgerEntry, JournalColumn, JournalEntry } from '../types';
import { DEFAULT_ACCOUNTS, DEFAULT_ACCOUNTS_ALPHA, inferNormalSide, getPostableCoaAccounts, isNominalAccountType, DEFAULT_CRJ_COLUMNS, DEFAULT_CDJ_COLUMNS, CDJ_CASH_ON_HAND_BANK_ID, CDJ_WHT_PAYABLE_ID, CDJ_SUNDRY_ACCOUNT_TITLE_ID, CDJ_SUNDRY_DEBIT_ID, CDJ_SUNDRY_CREDIT_ID, CDJ_SUNDRY_AMOUNT_ID, DEFAULT_PJ_COLUMNS, DEFAULT_SJ_COLUMNS, getDefaultAccountsForIndustry } from './journalDefaults';
import { normalizeIsoDate } from './accountingBalances';

export const SUSPENSE_ACCOUNT_ID = '__suspense_unmapped__';
const _warnedSuspenseKeys = new Set<string>();

/**
 * Automatic General Ledger posting.
 *
 * Every special journal in the app (Cash Receipts Journal, Cash Disbursements
 * Journal, Purchases Journal, Journal Vouchers) and the Purchases module
 * records transactions, but none of them used to flow through to the General
 * Ledger — the GL was a purely manual, disconnected worksheet. This module
 * derives GL entries for every account title straight from those sources, so
 * the General Ledger (and anything built on it, like the Chart of Accounts
 * running balances, Profit & Loss, and Balance Sheet) always reflects every
 * transaction/entry recorded anywhere in the books.
 *
 * Auto-posted entries are recomputed from scratch every time (idempotent —
 * keyed by a stable id derived from their source row/column) and merged with
 * whatever the user typed directly into the GL. Manual entries are always
 * preserved untouched.
 */

const two = (n: number) => n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d)\.)/g, ',');

const fmt = (n: number) => Number.isFinite(n) && Math.abs(n) > 0.004 ? two(Math.abs(n)) : '';

// An empty saved-columns array is truthy in JavaScript, so writing
// `useColumns(client.crjColumns, DEFAULT_CRJ_COLUMNS)` silently selects [] when a
// client has never persisted that journal's columns — and posting against
// zero number columns produces zero ledger entries. Always fall back to the
// default column set when nothing has been persisted for that journal.
const useColumns = (saved: JournalColumn[] | undefined, fallback: JournalColumn[]): JournalColumn[] =>
  saved && saved.length > 0 ? saved : fallback;

// ---------------------------------------------------------------------------
// Account name matching
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(['of', 'the', 'and', 'for', 'on', 'account', 'title', 'amount', 'dr', 'cr', 'goods', 'a']);
const SYNONYMS: Record<string, string> = {
  'ar': 'receivable',
  'a/r': 'receivable',
  'ap': 'payable',
  'a/p': 'payable',
  'vat': 'tax',
  'revenue': 'sales',
  'income': 'sales',
};

function normalize(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function tokenize(s: string): string[] {
  return normalize(s)
    .split(' ')
    .filter(Boolean)
    .map(t => SYNONYMS[t] || t)
    .filter(t => !STOPWORDS.has(t));
}

/**
 * Finds the Chart of Accounts entry that best matches a free-text label
 * (a journal column name, or an account title typed elsewhere). Tries an
 * exact match first, then falls back to shared-keyword matching so that
 * common bookkeeping labels (e.g. "Cash" / "Cash on Hand", "Input Tax" /
 * "VAT Input Receivable") still resolve. Returns undefined — rather than
 * guessing — whenever the best match is ambiguous or there's no overlap.
 */
export function findAccountByLabel(label: string, accounts: CoaAccount[]): CoaAccount | undefined {
  const target = normalize(label);
  if (!target) return undefined;

  // Prefer postable leaf accounts so auto-posting never lands on non-postable rollup headers.
  const postable = getPostableCoaAccounts(accounts);
  const pool = postable.length > 0 ? postable : accounts;

  const exact = pool.find(a => normalize(a.name) === target) || accounts.find(a => !a.isHeader && normalize(a.name) === target);
  if (exact) return exact;

  const labelTokens = new Set(tokenize(label));
  if (labelTokens.size === 0) return undefined;

  let best: CoaAccount | undefined;
  let bestScore = 0;
  let tie = false;

  for (const acct of pool) {
    const nameTokens = new Set(tokenize(acct.name));
    let score = 0;
    nameTokens.forEach(t => { if (labelTokens.has(t)) score++; });
    if (score > bestScore) {
      best = acct;
      bestScore = score;
      tie = false;
    } else if (score > 0 && score === bestScore) {
      tie = true;
    }
  }

  if (bestScore === 0 || tie) return undefined;
  return best;
}

export function getCoaAccounts(client: Partial<Client>, options?: { includeHidden?: boolean }): CoaAccount[] {
  const list = client?.accounts && client.accounts.length > 0
    ? client.accounts
    : getDefaultAccountsForIndustry(
        client?.industry,
        client?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
        {
          taxpayerClassification: client?.taxpayerClassification,
          vatRegistrationType: client?.vatRegistrationType,
        }
      );
  return options?.includeHidden ? list : list.filter(a => !a.hidden);
}

/**
 * Returns postable Revenue / Income accounts from the active client's Chart of Accounts
 * (excluding group headers and contra-revenue accounts like Sales Returns/Discounts).
 */
export function getRevenueCoaAccounts(client: Partial<Client> | null | undefined): CoaAccount[] {
  if (!client) return [];
  const postable = getPostableCoaAccounts(getCoaAccounts(client));
  const rev = postable.filter(a => {
    const t = String(a.type || '').trim().toLowerCase();
    if (t !== 'revenue' && t !== 'revenues' && t !== 'income' && t !== 'sales') return false;
    // Exclude debit-normal contra-revenue accounts (Sales Returns & Allowances, Sales Discounts)
    // so new sales never default to a contra-revenue line.
    const side = a.normalSide || inferNormalSide(a.type || '', a.name);
    if (side === 'debit') return false;
    return true;
  });
  return [...rev].sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true }));
}

/**
 * Resolves a hint (e.g., detected sheet income type or saved account title) to the
 * best matching Revenue/Income account from the client's Chart of Accounts.
 */
export function matchRevenueCoaAccount(
  hint: string | null | undefined,
  revenueAccounts: CoaAccount[],
): CoaAccount | undefined {
  if (!revenueAccounts || revenueAccounts.length === 0) return undefined;
  const raw = String(hint || '').trim();
  if (raw) {
    const normHint = normalize(raw);
    const exact = revenueAccounts.find(a => normalize(a.name) === normHint);
    if (exact) return exact;

    const isServiceHint = /service|clinic|consult|medical|professional|fee|lab/i.test(raw);
    const isGoodsHint = /goods|sales|retail|merchandise|pharmacy|drug|product|trading/i.test(raw);
    if (isServiceHint) {
      const m = revenueAccounts.find(a => /service|clinic|consult|medical|professional|fee|lab/i.test(a.name));
      if (m) return m;
    }
    if (isGoodsHint) {
      const m = revenueAccounts.find(a =>
        /sales|goods|retail|merchandise|pharmacy|drug|product/i.test(a.name) &&
        !/return|discount|allowance/i.test(a.name)
      );
      if (m) return m;
    }
  }
  const nonContra = revenueAccounts.find(a => !/return|discount|allowance/i.test(a.name));
  return nonContra || revenueAccounts[0];
}

export interface VatSeparatedRevenueAccounts {
  hasSplit: boolean;
  vatableAccounts: CoaAccount[];
  exemptAccounts: CoaAccount[];
  zeroRatedAccounts: CoaAccount[];
}

const EXEMPT_OR_NONVAT_ACCOUNT_RE = /\b(vat[\s\-_]*exempt|exempt|non[\s\-_]*vat|nonvat)\b/i;
const ZERO_RATED_ACCOUNT_RE = /\b(zero[\s\-_]*rated|0[\s\-_]*rated|zero[\s\-_]*rate)\b/i;
const VATABLE_ACCOUNT_RE = /\b(vatable|vat[\s\-_]*sales|sales[\s\-_]*vat|vat)\b/i;
const CONTRA_REVENUE_RE = /\b(return|returns|discount|discounts|allowance|allowances)\b/i;

/**
 * Detects whether the client's Chart of Accounts has separate Revenue/Income
 * account titles for VATable vs. VAT-Exempt / Non-VAT sales (and optionally Zero-Rated).
 */
export function findVatSeparatedRevenueAccounts(
  revenueAccounts: CoaAccount[],
): VatSeparatedRevenueAccounts {
  const nonContra = (revenueAccounts || []).filter((a) => !CONTRA_REVENUE_RE.test(a.name || ''));
  const exemptAccounts: CoaAccount[] = [];
  const zeroRatedAccounts: CoaAccount[] = [];
  const explicitVatableAccounts: CoaAccount[] = [];
  const generalAccounts: CoaAccount[] = [];

  for (const acct of nonContra) {
    const name = String(acct.name || '');
    if (ZERO_RATED_ACCOUNT_RE.test(name)) {
      zeroRatedAccounts.push(acct);
    } else if (EXEMPT_OR_NONVAT_ACCOUNT_RE.test(name)) {
      exemptAccounts.push(acct);
    } else if (VATABLE_ACCOUNT_RE.test(name)) {
      explicitVatableAccounts.push(acct);
    } else {
      generalAccounts.push(acct);
    }
  }

  // If the COA has an Exempt / Non-VAT revenue account (e.g. "Exempt Revenue")
  // alongside general revenue account(s) (e.g. "Sales" / "Service Income"),
  // treat those general accounts as the VATable bucket so the split still works.
  const vatableAccounts = explicitVatableAccounts.length > 0 ? explicitVatableAccounts : generalAccounts;

  return {
    hasSplit: vatableAccounts.length > 0 && exemptAccounts.length > 0,
    vatableAccounts,
    exemptAccounts,
    zeroRatedAccounts,
  };
}

function pickBestFromBucket(
  bucket: CoaAccount[],
  hint?: string | null,
  preferNonVat?: boolean,
): CoaAccount | undefined {
  if (!bucket || bucket.length === 0) return undefined;
  if (bucket.length === 1) return bucket[0];
  const raw = String(hint || '').trim();
  if (raw) {
    const normHint = normalize(raw);
    const exact = bucket.find((a) => normalize(a.name) === normHint);
    if (exact) return exact;
    const isServiceHint = /service|clinic|consult|medical|professional|fee|lab/i.test(raw);
    const isGoodsHint = /goods|sales|retail|merchandise|pharmacy|drug|product|trading/i.test(raw);
    if (isServiceHint) {
      const m = bucket.find((a) => /service|clinic|consult|medical|professional|fee|lab/i.test(a.name));
      if (m) return m;
    }
    if (isGoodsHint) {
      const m = bucket.find((a) => /sales|goods|retail|merchandise|pharmacy|drug|product/i.test(a.name));
      if (m) return m;
    }
  }
  if (preferNonVat !== undefined) {
    const nonVatMatch = bucket.find((a) => /\b(non[\s\-_]*vat|nonvat)\b/i.test(a.name));
    const exemptMatch = bucket.find((a) => /\b(vat[\s\-_]*exempt|exempt)\b/i.test(a.name));
    if (preferNonVat && nonVatMatch) return nonVatMatch;
    if (!preferNonVat && exemptMatch) return exemptMatch;
  }
  return bucket[0];
}

/**
 * When the Chart of Accounts separates VATable and VAT-Exempt / Non-VAT revenue
 * into distinct account titles, resolves the prevailing COA revenue account for
 * the given `vatType`. Returns `undefined` when no VAT-separated split exists.
 */
export function resolveVatAwareRevenueAccount(
  vatType: string | null | undefined,
  revenueAccounts: CoaAccount[],
  hint?: string | null,
): CoaAccount | undefined {
  const split = findVatSeparatedRevenueAccounts(revenueAccounts);
  const vt = normalize(String(vatType || ''));
  if (!vt || vt === 'advances') return undefined;

  const isZeroRated = vt === 'zero rated' || vt === '0 rated' || vt === 'zero-rated' || vt === 'zero_rated';
  if (isZeroRated && split.zeroRatedAccounts.length > 0) {
    return pickBestFromBucket(split.zeroRatedAccounts, hint);
  }

  const isNonVat = vt === 'non vat' || vt === 'non-vat' || vt === 'nonvat';
  const isExempt = vt === 'vat exempt' || vt === 'vat-exempt' || vt === 'vat_exempt' || vt === 'exempt';
  if ((isNonVat || isExempt) && split.exemptAccounts.length > 0) {
    return pickBestFromBucket(split.exemptAccounts, hint, isNonVat);
  }

  if (!split.hasSplit) return undefined;

  const isVatable = vt === 'vatable' || vt === 'vat' || vt === 'vatable sales';
  if (isVatable) {
    return pickBestFromBucket(split.vatableAccounts, hint);
  }

  return undefined;
}

/**
 * Checks whether a posted sale's `incomeType` already matches an active Revenue/Income
 * account title in the client's Chart of Accounts; if not, resolves the best matching
 * COA revenue account title so legacy/generic categories are auto-corrected.
 * When the COA has separate VATable and VAT-Exempt/Non-VAT revenue account titles,
 * the VAT-matching COA account title always prevails.
 */
export function resolveCoaIncomeCategory(
  sale: { incomeType?: string | null; income_type?: string | null; desc?: string | null; description?: string | null; vatType?: string | null; vat_type?: string | null },
  revenueAccounts: CoaAccount[],
): { changed: boolean; accountTitle: string; accountId: string | null } {
  const current = String(sale?.incomeType ?? sale?.income_type ?? '').trim();
  if (!revenueAccounts || revenueAccounts.length === 0) {
    return { changed: false, accountTitle: current, accountId: null };
  }

  const rawVatType = String(sale?.vatType ?? sale?.vat_type ?? '').trim();
  const vatPrevailing = resolveVatAwareRevenueAccount(
    rawVatType,
    revenueAccounts,
    current || String(sale?.desc ?? sale?.description ?? '').trim(),
  );
  if (vatPrevailing) {
    return {
      changed: vatPrevailing.name !== current,
      accountTitle: vatPrevailing.name,
      accountId: vatPrevailing.id,
    };
  }

  if (current) {
    const normCurrent = normalize(current);
    const exact = revenueAccounts.find(a => normalize(a.name) === normCurrent);
    if (exact) {
      return {
        changed: exact.name !== current,
        accountTitle: exact.name,
        accountId: exact.id,
      };
    }
  }

  const hintParts = [
    current,
    String(sale?.desc ?? sale?.description ?? '').trim(),
    rawVatType,
  ].filter(Boolean);
  const matched = matchRevenueCoaAccount(hintParts.join(' '), revenueAccounts);
  if (!matched) {
    return { changed: false, accountTitle: current, accountId: null };
  }
  return {
    changed: matched.name !== current,
    accountTitle: matched.name,
    accountId: matched.id,
  };
}

function findWithholdingTaxAccount(accounts: CoaAccount[]): CoaAccount | undefined {
  const exactLabels = [
    'Expanded Withholding Tax Payable',
    'Withholding Tax Payable - Expanded',
    'Withholding Tax Payable',
    'Creditable Withholding Tax Payable',
    'Withholding Tax',
    'Expanded Withholding Tax',
  ];
  for (const label of exactLabels) {
    const exact = accounts.find(a => normalize(a.name) === normalize(label));
    if (exact) return exact;
  }

  // Last resort: require all core WHT words so a generic Tax Payable or Output
  // Tax account cannot accidentally receive the withholding amount.
  const candidates = accounts.filter(a => {
    const n = normalize(a.name);
    return n.includes('withholding') && n.includes('tax') && (n.includes('payable') || n.includes('tax'));
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

// The cash journals (CRJ/CDJ) post to a cash account, but a client's Chart of
// Accounts may split cash into "Cash on Hand", "Cash in Bank", "Petty Cash
// Fund", etc. A fuzzy match on "Cash on Hand/Bank" ties between Cash on Hand
// and Cash in Bank (both score 2) and silently drops the whole column. Resolve
// deterministically: prefer the exact "Cash on Hand" account, then
// "Cash in Bank", then a bare "Cash", then any uniquely-named non-petty cash
// account; fall back to undefined only when there is no unambiguous cash
// account at all.
function resolveCashAccount(accounts: CoaAccount[]): CoaAccount | undefined {
  const exact = (label: string) => accounts.find(a => normalize(a.name) === normalize(label));
  const direct = exact('Cash on Hand') || exact('Cash in Bank') || exact('Cash');
  if (direct) return direct;
  const candidates = accounts.filter(a => {
    const n = normalize(a.name);
    return n.includes('cash') && !n.includes('petty');
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

function resolvePettyCashAccount(accounts: CoaAccount[]): CoaAccount | undefined {
  const exact = (label: string) => accounts.find(a => normalize(a.name) === normalize(label));
  const direct = exact('Petty Cash Fund') || exact('Petty Cash');
  if (direct) return direct;
  return accounts.find(a => {
    const n = normalize(a.name);
    return n.includes('petty cash') || n.includes('petty');
  });
}

// The CRJ "Sales" column credits the primary revenue account. Industry preset
// charts ship with several revenue accounts (Retail Sales, Service Revenue,
// …), so fuzzy-matching the bare word "Sales" ties and drops the column.
// Prefer an account literally named "Sales", otherwise a single Revenue-type
// account, otherwise a single revenue account whose name contains "sales".
function resolvePrimaryRevenueAccount(accounts: CoaAccount[]): CoaAccount | undefined {
  const exact = accounts.find(a => normalize(a.name) === 'sales');
  if (exact) return exact;
  const revenueAccounts = accounts.filter(a => {
    const t = (a.type || '').toLowerCase();
    return t === 'revenue' || t === 'income';
  });
  if (revenueAccounts.length === 1) return revenueAccounts[0];
  const salesNamed = revenueAccounts.filter(a => normalize(a.name).includes('sales'));
  return salesNamed.length === 1 ? salesNamed[0] : undefined;
}

// Column ids whose account is resolved specially (not by fuzzy label match).
const CASH_COLUMN_IDS = new Set(['cash', 'cash_on_hand_bank']);
const SALES_COLUMN_IDS = new Set(['sales', 'vat_exempt_sales', 'zero_rated_sales']);
const CDJ_SUNDRY_COL_IDS = new Set([CDJ_SUNDRY_DEBIT_ID, CDJ_SUNDRY_CREDIT_ID, CDJ_SUNDRY_AMOUNT_ID]);

// Per-journal, per-column overrides for labels that don't literally match an
// account title (e.g. the CDJ's generic Sundry columns, whose actual
// account is typed into the companion "Sundry Account Title" field).
const CRJ_LABEL_OVERRIDES: Record<string, string> = {
  output_vat: 'Output Tax',
  sundry: 'Advances to Clients',
  cwt: 'Creditable Withholding Tax',
};
const CDJ_LABEL_OVERRIDES: Record<string, string> = {
  cash: 'Cash',
  cash_on_hand_bank: 'Cash',
  input_tax: 'Input Tax',
  [CDJ_WHT_PAYABLE_ID]: 'Expanded Withholding Tax Payable',
};
// PJ columns whose fixed account is known. VATable, VAT-Exempt, and Zero-Rated
// purchase columns debit Purchases when posted through the generic columnar helper.
const PJ_LABEL_OVERRIDES: Record<string, string> = {
  net_purchase: 'Purchases',
  vat_exempt: 'Purchases',
  zero_rated: 'Purchases',
  exempt_zero_rated: 'Purchases',
  input_tax: 'Input Tax',
  accounts_payable: 'Accounts Payable',
  withholding_tax: 'Expanded Withholding Tax Payable',
};

interface Posting {
  accountId: string;
  entry: GeneralLedgerEntry;
}

function makeLeg(
  key: string,
  side: 'debit' | 'credit',
  amount: number,
  date: string,
  particulars: string,
  ref: string,
  sourceLabel: string,
  party?: { name: string; type: 'customer' | 'supplier' }
): GeneralLedgerEntry {
  const isoDate = normalizeIsoDate(date) || String(date || '');
  return {
    id: key,
    dateDr: side === 'debit' ? isoDate : '',
    particularsDr: side === 'debit' ? particulars : '',
    refDr: side === 'debit' ? ref : '',
    debit: side === 'debit' ? fmt(amount) : '',
    dateCr: side === 'credit' ? isoDate : '',
    particularsCr: side === 'credit' ? particulars : '',
    refCr: side === 'credit' ? ref : '',
    credit: side === 'credit' ? fmt(amount) : '',
    auto: true,
    autoSource: sourceLabel,
    ...(party?.name?.trim() ? { partyName: party.name.trim(), partyType: party.type } : {}),
  };
}

// ---------------------------------------------------------------------------
// Source: columnar special journals (CRJ / CDJ / PJ) — each numeric column
// represents an account by name; its Dr/Cr category says which side to post.
// ---------------------------------------------------------------------------

function postColumnarJournal(
  entries: JournalEntry[],
  columns: JournalColumn[],
  accounts: CoaAccount[],
  opts: {
    prefix: string;
    sourceLabel: string;
    dateCol: string;
    particularsCol: string;
    refCol?: string;
    overrides?: Record<string, string>;
  }
): Posting[] {
  const postings: Posting[] = [];

  entries.forEach(entry => {
    const values = entry.values || {};
    const date = String(values[opts.dateCol] || '');
    const particulars = String(values[opts.particularsCol] || '');
    const ref = opts.refCol ? String(values[opts.refCol] || '') : '';

    columns.filter(c => c.type === 'number' && c.category !== 'None').forEach(col => {
      // CDJ Sundry Dr/Cr columns are posted via postCdjSundry using Sundry Account Title
      if (opts.prefix === 'cdj' && CDJ_SUNDRY_COL_IDS.has(col.id)) return;

      const raw = String(values[col.id] ?? '').replace(/,/g, '');
      const amount = parseFloat(raw);
      if (!raw || isNaN(amount) || amount === 0) return;

      const label = opts.overrides?.[col.id] || col.name;

      let account: CoaAccount | undefined;
      if (CASH_COLUMN_IDS.has(col.id)) {
        account = resolveCashAccount(accounts);
      } else if (SALES_COLUMN_IDS.has(col.id)) {
        const descLabel = String(values.description || '').trim();
        const byDesc = descLabel ? findAccountByLabel(descLabel, accounts) : undefined;
        const isRevDesc = byDesc && ['revenue', 'income'].includes(String(byDesc.type || '').trim().toLowerCase());
        account = isRevDesc ? byDesc : resolvePrimaryRevenueAccount(accounts);
      } else if (
        col.id === CDJ_WHT_PAYABLE_ID ||
        (opts.prefix === 'pj' && /^(withholding_tax|wht)$/i.test(col.id))
      ) {
        account = findWithholdingTaxAccount(accounts);
      } else if (col.id === 'output_vat') {
        account = findAccountByLabel('Output Tax', accounts) || findAccountByLabel('Output VAT', accounts) || findAccountByLabel('Output VAT Payable', accounts);
      } else if (opts.prefix === 'crj' && col.id === 'sundry') {
        const descLabel = String(values.description || '').trim();
        account =
          (descLabel ? findAccountByLabel(descLabel, accounts) : undefined) ||
          findAccountByLabel('Advances to Clients', accounts) ||
          findAccountByLabel('Due from Clients', accounts) ||
          findAccountByLabel(label, accounts);
      } else {
        account = findAccountByLabel(label, accounts);
      }
      if (!account) return;

      const baseSide: 'debit' | 'credit' = col.category === 'Dr' ? 'debit' : 'credit';
      const side: 'debit' | 'credit' = amount < 0 ? (baseSide === 'debit' ? 'credit' : 'debit') : baseSide;
      const key = `${opts.prefix}:${entry.id}:${col.id}`;
      const accountLabel = String(account.name || '').toLowerCase();
      const partyName = [
        values.customer_name, values.customerName, values.buyer_name, values.buyerName,
        values.supplier_name, values.supplierName, values.payor, values.payee,
        values.payee_name, values.payeeName,
      ].map(value => String(value ?? '').trim()).find(Boolean) || '';
      const isTaxOrStatutory = /\b(vat|tax|withholding|output|input|sss|philhealth|pag-?ibig)\b/.test(accountLabel);
      const partyType = isTaxOrStatutory
        ? undefined
        : /accounts?\s*receivable|trade\s*receivable|trade\s*debtors?/.test(accountLabel)
          ? 'customer' as const
          : /accounts?\s*payable|trade\s*payable|trade\s*creditors?/.test(accountLabel)
            ? 'supplier' as const
            : undefined;
      const party = partyType && partyName ? { name: partyName, type: partyType } : undefined;
      postings.push({
        accountId: account.id,
        entry: makeLeg(key, side, Math.abs(amount), date, particulars, ref, opts.sourceLabel, party),
      });
    });
  });

  return postings;
}


// ---------------------------------------------------------------------------
// Source: Cash Disbursements Journal "Sundry" columns — a free-text
// Sundry Account Title plus Sundry Debit (Dr) and Sundry Credit (Cr) columns
// (with backward compatibility for legacy signed `sundry_amount`).
// ---------------------------------------------------------------------------

function postCdjSundry(entries: JournalEntry[], accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];

  entries.forEach(entry => {
    const values = entry.values || {};
    const date = String(values.date || '');
    const particulars = String(values.payee || '');
    const ref = String(values.check_no || values.folio_f || '');
    const title = String(values[CDJ_SUNDRY_ACCOUNT_TITLE_ID] ?? values.account_title ?? '').trim();
    if (!title) return;

    const drRaw = parseFloat(String(values[CDJ_SUNDRY_DEBIT_ID] ?? '').replace(/,/g, ''));
    const crRaw = parseFloat(String(values[CDJ_SUNDRY_CREDIT_ID] ?? '').replace(/,/g, ''));
    const hasSplit = (Number.isFinite(drRaw) && drRaw > 0) || (Number.isFinite(crRaw) && crRaw > 0);

    const account = findAccountByLabel(title, accounts);
    if (!account) return;
    const accountLabel = String(account.name || '').toLowerCase();
    const party = /payable|creditors?/.test(accountLabel) && particulars
      ? { name: particulars, type: 'supplier' as const }
      : undefined;

    if (hasSplit) {
      if (Number.isFinite(drRaw) && drRaw > 0) {
        postings.push({
          accountId: account.id,
          entry: makeLeg(`cdj:${entry.id}:sundry-dr`, 'debit', Math.abs(drRaw), date, particulars, ref, 'Cash Disbursements Journal', party),
        });
      }
      if (Number.isFinite(crRaw) && crRaw > 0) {
        postings.push({
          accountId: account.id,
          entry: makeLeg(`cdj:${entry.id}:sundry-cr`, 'credit', Math.abs(crRaw), date, particulars, ref, 'Cash Disbursements Journal', party),
        });
      }
      return;
    }

    const legacyRaw = String(values[CDJ_SUNDRY_AMOUNT_ID] ?? values.amount ?? '').replace(/,/g, '');
    const amount = parseFloat(legacyRaw);
    if (!legacyRaw || isNaN(amount) || amount === 0) return;

    const side: 'debit' | 'credit' = amount > 0 ? 'debit' : 'credit';
    postings.push({
      accountId: account.id,
      entry: makeLeg(`cdj:${entry.id}:sundry`, side, Math.abs(amount), date, particulars, ref, 'Cash Disbursements Journal', party),
    });
  });

  return postings;
}

function postCdjAutoInputTax(entries: JournalEntry[], accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];
  const inputTaxAccount = findAccountByLabel('Input Tax', accounts)
    || findAccountByLabel('VAT Input Receivable', accounts)
    || findAccountByLabel('Input VAT', accounts)
    || findAccountByLabel('VAT Input', accounts);

  if (!inputTaxAccount) return postings;

  entries.filter(e => e.auto).forEach(entry => {
    const raw = String(entry.values?.input_tax ?? entry.values?.inputTax ?? '').replace(/,/g, '');
    const amount = parseFloat(raw);
    if (!Number.isFinite(amount) || amount === 0) return;

    const date = String(entry.values?.date || '');
    const particulars = String(entry.values?.payee || '');
    postings.push({
      accountId: inputTaxAccount.id,
      entry: makeLeg(
        `cdj:${entry.id}:input-tax`,
        'debit',
        Math.abs(amount),
        date,
        particulars,
        '',
        'Cash Disbursements Journal'
      ),
    });
  });

  return postings;
}


// ---------------------------------------------------------------------------
// CDJ value normalization for posting (maps legacy keys onto standard BIR CDJ
// column ids without clobbering values already stored under standard ids).
// ---------------------------------------------------------------------------
const CDJ_ACCOUNT_COLUMN_PREFIX = 'cdj_coa_';
function normalizeCdjValuesForPosting(values: Record<string, any>, columns: JournalColumn[]): Record<string, any> {
  const v: Record<string, any> = { ...(values || {}) };
  const firstNonEmpty = (...keys: string[]): any => {
    for (const k of keys) {
      const val = v[k];
      if (val !== undefined && val !== null && String(val).trim() !== '') return val;
    }
    return undefined;
  };
  if (v[CDJ_CASH_ON_HAND_BANK_ID] === undefined || String(v[CDJ_CASH_ON_HAND_BANK_ID]).trim() === '') {
    const cash = firstNonEmpty('cash', 'cashAmount', 'cash_amount');
    if (cash !== undefined) v[CDJ_CASH_ON_HAND_BANK_ID] = cash;
  }
  if (v[CDJ_SUNDRY_ACCOUNT_TITLE_ID] === undefined || String(v[CDJ_SUNDRY_ACCOUNT_TITLE_ID]).trim() === '') {
    const title = firstNonEmpty('account_title', 'accountTitle');
    if (title !== undefined) v[CDJ_SUNDRY_ACCOUNT_TITLE_ID] = title;
  }
  const legacyAmt = firstNonEmpty(CDJ_SUNDRY_AMOUNT_ID, 'amount', 'debitAmount', 'debit_amount');
  if (
    legacyAmt !== undefined &&
    String(v[CDJ_SUNDRY_DEBIT_ID] ?? '').trim() === '' &&
    String(v[CDJ_SUNDRY_CREDIT_ID] ?? '').trim() === ''
  ) {
    const parsed = parseFloat(String(legacyAmt).replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed !== 0) {
      if (parsed > 0) v[CDJ_SUNDRY_DEBIT_ID] = String(parsed);
      else v[CDJ_SUNDRY_CREDIT_ID] = String(Math.abs(parsed));
    }
  }
  const inputTax = firstNonEmpty('input_tax', 'inputTax');
  if (inputTax !== undefined) {
    const inputTaxCol = columns.find(c => {
      if (c.type !== 'number') return false;
      if (c.id.startsWith(CDJ_ACCOUNT_COLUMN_PREFIX)) {
        return /input|vat/i.test(c.name);
      }
      return /input tax|input vat|vat input/i.test(c.name || '');
    });
    if (inputTaxCol && (v[inputTaxCol.id] === undefined || String(v[inputTaxCol.id]).trim() === '')) {
      v[inputTaxCol.id] = inputTax;
    }
  }
  // Withholding tax: map onto the dedicated Expanded WHT Payable credit column
  const wht = firstNonEmpty(CDJ_WHT_PAYABLE_ID, 'wht', 'whtAmount', 'withholding_tax');
  if (wht !== undefined && String(v[CDJ_WHT_PAYABLE_ID] ?? '').trim() === '') {
    const whtNum = parseFloat(String(wht).replace(/,/g, ''));
    if (Number.isFinite(whtNum) && whtNum > 0) {
      v[CDJ_WHT_PAYABLE_ID] = String(whtNum);
    }
  }
  return v;
}

// ---------------------------------------------------------------------------
// Source: Income History (`client.sales`) -> CRJ / Sales Journal.
// ---------------------------------------------------------------------------

function incomeSalesToCrjEntries(client: Client): JournalEntry[] {
  const revAccounts = getRevenueCoaAccounts(client);
  return (client.sales || [])
    .filter((sale: any) => {
      if (sale?.isVoided || sale?.is_voided) return false;
      const payment = String(sale.paymentType ?? sale.payment_type ?? '').trim().toLowerCase();
      return payment !== 'credit card' && payment !== 'on account';
    })
    .map((sale: any) => {
      const gross = Number(sale.amount) || 0;
      const net = Number(sale.netOfVat ?? sale.net_of_vat ?? gross) || 0;
      const vat = Number(sale.outputTax ?? sale.output_tax ?? 0) || 0;
      const wht = (sale.withholdingOption === 'with' || sale.withholding_option === 'with')
        ? (Number(sale.whtAmount ?? sale.wht_amount ?? 0) || 0)
        : 0;
      const netCash = round2(gross - wht);
      const vatType = String(sale.vatType ?? sale.vat_type ?? '');
      const vtLower = vatType.toLowerCase();
      const isAdvances = vtLower === 'advances' || vtLower.includes('advance');
      const isExempt = vatType === 'VAT Exempt' || vatType === 'Non-VAT';
      const isZeroRated = vatType === 'Zero-Rated';
      const isVatable = !isExempt && !isZeroRated && !isAdvances;

      return {
        id: `income_${sale.id}`,
        auto: true,
        autoSource: 'Income History',
        values: {
          date: sale.date || '',
          reference: sale.ref || '',
          payor: sale.buyerName || sale.buyer_name || '',
          post_ref: sale.buyerTin || sale.buyer_tin || '',
          description: isAdvances
            ? (sale.desc || sale.description || 'Advances to Clients')
            : (resolveCoaIncomeCategory(sale, revAccounts).accountTitle || sale.desc || sale.description || 'Sales'),
          cash: netCash !== 0 ? two(netCash) : '',
          cwt: wht !== 0 ? two(wht) : '',
          sales_disc: '',
          ar: '',
          sales: isVatable && net !== 0 ? two(net) : '',
          vat_exempt_sales: isExempt && gross !== 0 ? two(gross) : '',
          zero_rated_sales: isZeroRated && gross !== 0 ? two(gross) : '',
          output_vat: isVatable && vat !== 0 ? two(vat) : '',
          sundry: isAdvances && gross !== 0 ? two(gross) : '',
        },
      } as JournalEntry;
    });
}

function incomeSalesToSjEntries(client: Client): JournalEntry[] {
  const revAccounts = getRevenueCoaAccounts(client);
  const columns = useColumns(client.sjColumns, DEFAULT_SJ_COLUMNS);
  // Ensure new BIR VAT & CWT system columns are always populated even if a client
  // previously saved an older column list
  const colIds = new Set([...columns.map(c => c.id), ...DEFAULT_SJ_COLUMNS.map(c => c.id)]);

  return (client.sales || [])
    .filter((sale: any) => {
      if (sale?.isVoided || sale?.is_voided) return false;
      const payment = String(sale.paymentType ?? sale.payment_type ?? '').trim().toLowerCase();
      return payment === 'credit card' || payment === 'on account';
    })
    .map((sale: any) => {
      const gross = Number(sale.amount) || 0;
      const net = Number(sale.netOfVat ?? sale.net_of_vat ?? gross) || 0;
      const vat = Number(sale.outputTax ?? sale.output_tax ?? 0) || 0;
      const vatType = String(sale.vatType ?? sale.vat_type ?? '');
      const vtLower = vatType.toLowerCase();
      const isAdvances = vtLower === 'advances' || vtLower.includes('advance');
      const isExempt = vatType === 'VAT Exempt' || vatType === 'Non-VAT';
      const isZeroRated = vatType === 'Zero-Rated';
      const isVatable = !isExempt && !isZeroRated && !isAdvances;
      const wht = (sale.withholdingOption === 'with' || sale.withholding_option === 'with')
        ? (Number(sale.whtAmount ?? sale.wht_amount ?? 0) || 0)
        : 0;
      const netReceivable = round2(gross - wht);
      const payment = String(sale.paymentType ?? sale.payment_type ?? '').trim().toLowerCase();

      const values: Record<string, any> = {};
      colIds.forEach(colId => {
        switch (colId) {
          case 'date': values.date = sale.date || ''; break;
          case 'invoice_no': values.invoice_no = sale.ref || ''; break;
          case 'customer_tin': values.customer_tin = sale.buyerTin || sale.buyer_tin || ''; break;
          case 'customer_name': values.customer_name = sale.buyerName || sale.buyer_name || ''; break;
          case 'customer_address': values.customer_address = sale.buyerAddress || sale.buyer_address || ''; break;
          case 'account_title': values.account_title = isAdvances ? 'Advances to Clients' : (resolveCoaIncomeCategory(sale, revAccounts).accountTitle || 'Sales'); break;
          case 'accounts_receivable':
            values.accounts_receivable = payment === 'on account' && netReceivable !== 0 ? two(netReceivable) : '';
            break;
          case 'credit_card':
            values.credit_card = payment === 'credit card' && netReceivable !== 0 ? two(netReceivable) : '';
            break;
          case 'cwt':
            values.cwt = wht !== 0 ? two(wht) : '';
            break;
          case 'net_of_vat':
            values.net_of_vat = isVatable && net !== 0 ? two(net) : '';
            break;
          case 'vat_exempt':
            values.vat_exempt = isExempt && gross !== 0 ? two(gross) : '';
            break;
          case 'zero_rated':
            values.zero_rated = isZeroRated && gross !== 0 ? two(gross) : '';
            break;
          case 'output_vat':
            values.output_vat = isVatable && vat !== 0 ? two(vat) : '';
            break;
          default: break;
        }
      });
      if (isAdvances && gross !== 0) {
        values.advances = two(gross);
      }

      return {
        id: `sale_${sale.id}`,
        auto: true,
        autoSource: 'Income History',
        values,
      } as JournalEntry;
    });
}

function postIncomeHistory(client: Client, accounts: CoaAccount[]): Posting[] {
  const crjEntries = [
    ...incomeSalesToCrjEntries(client),
    ...(client.crjEntries || []).filter((entry: any) => !entry.auto),
  ];
  const crj = postColumnarJournal(
    crjEntries,
    useColumns(client.crjColumns, DEFAULT_CRJ_COLUMNS),
    accounts,
    {
      prefix: 'crj',
      sourceLabel: 'Cash Receipts Journal',
      dateCol: 'date',
      particularsCol: 'description',
      refCol: 'reference',
      overrides: CRJ_LABEL_OVERRIDES,
    }
  );

  // Post Creditable Withholding Tax (CWT / BIR Form 2307) debit leg for all
  // sales with withholding so Cash/AR (net) + CWT (asset) == Sales + Output VAT.
  const cwtAcct =
    findAccountByLabel('Creditable Withholding Tax', accounts) ||
    accounts.find(a => /creditable.*withholding/i.test(String(a.name || '')) && !/payable/i.test(String(a.name || '')));
  if (cwtAcct) {
    (client.sales || []).forEach((sale: any) => {
      if (sale?.isVoided || sale?.is_voided) return;
      const wht = (sale.withholdingOption === 'with' || sale.withholding_option === 'with')
        ? (Number(sale.whtAmount ?? sale.wht_amount ?? 0) || 0)
        : 0;
      if (wht <= 0) return;
      const date = String(sale.date || '');
      const ref = String(sale.ref || '');
      const particulars = String(sale.buyerName || sale.buyer_name || sale.incomeType || 'Sales CWT (2307)');
      crj.push({
        accountId: cwtAcct.id,
        entry: makeLeg(`sale:${sale.id}:cwt`, 'debit', wht, date, particulars, ref, 'Income History (CWT)'),
      });
    });
  }

  // Use the same account-title and payment split displayed by the Sales Journal.
  const sjEntries = [
    ...incomeSalesToSjEntries(client),
    ...(client.sjEntries || []).filter((entry: any) => !entry.auto),
  ];

  const sjPostings: Posting[] = [];
  const sjColumns = useColumns(client.sjColumns, DEFAULT_SJ_COLUMNS);
  sjEntries.forEach(entry => {
    const v = entry.values || {};
    const date = String(v.date || '');
    const ref = String(v.invoice_no || '');
    const particulars = String(v.customer_name || v.account_title || 'Sales');
    const revenueAccount = findAccountByLabel(String(v.account_title || 'Sales'), accounts);
    const num = (id: string) => {
      const n = parseFloat(String(v[id] ?? '').replace(/,/g, ''));
      return Number.isFinite(n) ? Math.abs(n) : 0;
    };

    const ar = num('accounts_receivable');
    if (ar > 0) {
      const acct = findAccountByLabel('Accounts Receivable', accounts);
      if (acct) sjPostings.push({ accountId: acct.id, entry: makeLeg(`sj:${entry.id}:ar`, 'debit', ar, date, particulars, ref, 'Sales Journal') });
    }

    const cc = num('credit_card');
    if (cc > 0) {
      const acct = findAccountByLabel('Credit Card', accounts) || findAccountByLabel('Credit Card Receivable', accounts);
      if (acct) sjPostings.push({ accountId: acct.id, entry: makeLeg(`sj:${entry.id}:cc`, 'debit', cc, date, particulars, ref, 'Sales Journal') });
    }

    const revenueAmount = num('net_of_vat') + num('exempt_zero_rated');
    if (revenueAccount && revenueAmount > 0) {
      sjPostings.push({ accountId: revenueAccount.id, entry: makeLeg(`sj:${entry.id}:revenue`, 'credit', revenueAmount, date, particulars, ref, 'Sales Journal') });
    }

    const outputVat = num('output_vat');
    if (outputVat > 0) {
      const acct = findAccountByLabel('Output Tax', accounts) || findAccountByLabel('Output VAT', accounts);
      if (acct) sjPostings.push({ accountId: acct.id, entry: makeLeg(`sj:${entry.id}:outputvat`, 'credit', outputVat, date, particulars, ref, 'Sales Journal') });
    }

    const systemIds = new Set(DEFAULT_SJ_COLUMNS.map(c => c.id));
    sjColumns.filter(c => !systemIds.has(c.id) && c.type === 'number' && c.category !== 'None').forEach(col => {
      const amount = num(col.id);
      if (amount === 0) return;
      const acct = findAccountByLabel(col.name, accounts);
      if (!acct) return;
      sjPostings.push({
        accountId: acct.id,
        entry: makeLeg(`sj:${entry.id}:${col.id}`, col.category === 'Dr' ? 'debit' : 'credit', amount, date, particulars, ref, 'Sales Journal'),
      });
    });
  });

  return [...crj, ...sjPostings];
}

// ---------------------------------------------------------------------------
// Source: Journal Vouchers — already structured with an accountId per line.
// ---------------------------------------------------------------------------

function postJournalVouchers(client: Client): Posting[] {
  const accounts = getCoaAccounts(client);
  const validIds = new Set(accounts.map(a => a.id));
  const resolveAccountId = (line: { accountId?: string; accountName?: string }) => {
    if (line.accountId && validIds.has(line.accountId)) return line.accountId;
    const byName = line.accountName ? findAccountByLabel(line.accountName, accounts) : undefined;
    return byName?.id || line.accountId || '';
  };

  const postings: Posting[] = [];
  (client.journalVouchers || []).forEach(v => {
    if ((v as any)?.isVoided || (v as any)?.is_voided) return;
    (v.lines || []).forEach(line => {
      const accountId = resolveAccountId(line);
      if (!accountId) return;
      if (Number(line.debit) > 0) {
        postings.push({
          accountId,
          entry: makeLeg(`jv:${v.id}:${line.id}:dr`, 'debit', Number(line.debit), v.date, v.memo || 'Journal Voucher', v.reference, 'Journal Voucher'),
        });
      }
      if (Number(line.credit) > 0) {
        postings.push({
          accountId,
          entry: makeLeg(`jv:${v.id}:${line.id}:cr`, 'credit', Number(line.credit), v.date, v.memo || 'Journal Voucher', v.reference, 'Journal Voucher'),
        });
      }
    });
  });
  return postings;
}

// ---------------------------------------------------------------------------
// Source: Purchases module — has an explicit accountTitle per transaction.
// ---------------------------------------------------------------------------

/** Account lines of a purchase: one per "Payment for" account when the purchase
 *  was split across several accounts, otherwise the single account title with the
 *  full net amount. */
function purchaseAccountLines(p: any, netAmount: number): Array<{ accountId?: string; accountTitle: string; amount: number }> {
  const split = Array.isArray(p.paymentEntries) && p.paymentEntries.length > 1
    ? p.paymentEntries
    : (Array.isArray(p.otherPaymentEntries) && p.otherPaymentEntries.length > 1 ? p.otherPaymentEntries : null);
  if (split) {
    const lines = split
      .map((e: any) => ({ accountId: e.accountId ? String(e.accountId) : undefined, accountTitle: String(e.accountTitle || ''), amount: Number(e.amount) || 0 }))
      .filter((e: { accountTitle: string; amount: number }) => e.accountTitle && e.amount > 0);
    if (lines.length > 0) return lines;
  }
  return [{ accountId: p.accountId ? String(p.accountId) : undefined, accountTitle: p.accountTitle, amount: netAmount }];
}

function postPurchases(client: Client, accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];
  (client.purchases || []).forEach(p => {
    if ((p as any)?.isVoided || (p as any)?.is_voided) return;
    const particulars = p.supplierName + (p.transactionDetails ? ` - ${p.transactionDetails}` : '');
    const ref = p.invoiceNo || '';
    // The full purchase cost includes the vatable net (amount) plus the
    // VAT-exempt and zero-rated portions. "Other Payments" (non-vat) store
    // their entire value in exemptAmount with amount = 0, so summing all
    // three is required — otherwise those cash disbursements post nothing at
    // all to the ledger while still appearing in the CDJ.
    const netAmount = (Number(p.amount) || 0) + (Number(p.exemptAmount) || 0) + (Number(p.zeroRatedAmount) || 0);
    const inputTax = Number(p.inputTax) || 0;

    purchaseAccountLines(p, netAmount).forEach((line, i) => {
      if (line.amount <= 0) return;
      const debitAcct =
        (line.accountId ? accounts.find(a => String(a.id) === String(line.accountId)) : undefined) ||
        findAccountByLabel(line.accountTitle, accounts);
      const targetId = debitAcct ? debitAcct.id : SUSPENSE_ACCOUNT_ID;
      const legParticulars = debitAcct
        ? particulars
        : `[Unmapped: ${line.accountTitle || 'Unknown'}] ${particulars}`;
      postings.push({
        accountId: targetId,
        entry: makeLeg(i === 0 ? `purchase:${p.id}:debit` : `purchase:${p.id}:debit:${i}`, 'debit', line.amount, p.date, legParticulars, ref, 'Purchases'),
      });
    });

    if (inputTax > 0) {
      const taxAcct = findAccountByLabel('Input Tax', accounts) || findAccountByLabel('Input VAT', accounts);
      postings.push({
        accountId: taxAcct ? taxAcct.id : SUSPENSE_ACCOUNT_ID,
        entry: makeLeg(`purchase:${p.id}:inputtax`, 'debit', inputTax, p.date, taxAcct ? particulars : `[Unmapped: Input VAT] ${particulars}`, ref, 'Purchases'),
      });
    }

    const total = netAmount + inputTax;
    const wht = p.withholdingOption === 'with' ? (Number(p.whtAmount) || 0) : 0;
    const cashDue = total - wht;

    if (cashDue > 0) {
      const isOnAccount = !p.paymentMethod || p.paymentMethod === 'On Account';
      const isPettyCash = String(p.paymentMethod || '').trim().toLowerCase() === 'petty cash';
      const creditAcct = isOnAccount
        ? findAccountByLabel('Accounts Payable', accounts)
        : isPettyCash
          ? (resolvePettyCashAccount(accounts) || resolveCashAccount(accounts))
          : resolveCashAccount(accounts);
      postings.push({
        accountId: creditAcct ? creditAcct.id : SUSPENSE_ACCOUNT_ID,
        entry: makeLeg(`purchase:${p.id}:credit`, 'credit', cashDue, p.date, creditAcct ? particulars : `[Unmapped: ${isOnAccount ? 'Accounts Payable' : isPettyCash ? 'Petty Cash Fund' : 'Cash'}] ${particulars}`, ref, 'Purchases',
          isOnAccount && p.supplierName ? { name: p.supplierName, type: 'supplier' } : undefined),
      });
    }

    if (wht > 0) {
      const whtAcct = findWithholdingTaxAccount(accounts);
      postings.push({
        accountId: whtAcct ? whtAcct.id : SUSPENSE_ACCOUNT_ID,
        entry: makeLeg(`purchase:${p.id}:wht`, 'credit', wht, p.date, whtAcct ? particulars : `[Unmapped: Withholding Tax Payable] ${particulars}`, ref, 'Purchases'),
      });
    }
  });
  return postings;
}

// ---------------------------------------------------------------------------
// Source: Check Vouchers — every non-reversed check voucher is a cash
// disbursement. Unlike cash-basis Purchases and cash Journal Vouchers (which
// post to the ledger directly via postPurchases / postJournalVouchers), check
// vouchers have no other posting path, so they are posted here directly.
// ---------------------------------------------------------------------------
function postCheckVouchers(client: Client, accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];
  const cashAccount = resolveCashAccount(accounts);
  (client.checkVouchers || [])
    .filter(v => v.status !== 'Reversed' && Number(v.amount) > 0)
    .forEach(v => {
      const amount = Number(v.amount) || 0;
      const particulars = v.payeeName || '';
      const ref = v.checkNumber || v.id || '';
      let debitLabel = 'Miscellaneous Expense';
      if (v.paymentType === 'Invoice Clearance') debitLabel = 'Accounts Payable';
      else if (v.paymentType === 'Advance') debitLabel = 'Advances to Suppliers';
      else if (v.paymentType === 'Miscellaneous' && v.miscDetails) debitLabel = v.miscDetails;
      // "Advance" vouchers debit a supplier-prepayment account; the COA may
      // name it "Advances to Suppliers" or "Supplier Advances". Try both.
      const debitAcct = v.paymentType === 'Advance'
        ? (findAccountByLabel('Advances to Suppliers', accounts) || findAccountByLabel('Supplier Advances', accounts))
        : findAccountByLabel(debitLabel, accounts);
      if (debitAcct) {
        postings.push({
          accountId: debitAcct.id,
          entry: makeLeg(`check-voucher:${v.id}:dr`, 'debit', amount, v.date, particulars, ref, 'Check Voucher',
            v.paymentType === 'Invoice Clearance' && particulars ? { name: particulars, type: 'supplier' } : undefined),
        });
      }
      if (cashAccount) {
        postings.push({
          accountId: cashAccount.id,
          entry: makeLeg(`check-voucher:${v.id}:cr`, 'credit', amount, v.date, particulars, ref, 'Check Voucher'),
        });
      }
    });
  return postings;
}

// ---------------------------------------------------------------------------
// Source: Miscellaneous Payments — same as check vouchers: a cash
// disbursement with no other posting path. A misc payment that is duplicated
// by a matching check voucher (same date/check number/amount) is excluded
// from the CDJ sync and likewise skipped here to avoid double-posting.
// ---------------------------------------------------------------------------
function postMiscellaneousPayments(client: Client, accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];
  const cashAccount = resolveCashAccount(accounts);
  const vouchers = client.checkVouchers || [];
  (client.miscellaneousPayments || [])
    .filter(m => Number(m.amount) > 0)
    .filter(m => !vouchers.some(v =>
      v.status !== 'Reversed'
      && v.date === m.date
      && v.checkNumber === m.checkNumber
      && Math.abs(Number(v.amount) - Number(m.amount)) < 0.01
    ))
    .forEach(m => {
      const amount = Number(m.amount) || 0;
      const particulars = m.payeeName || '';
      const ref = m.checkNumber || '';
      const debitAcct = findAccountByLabel(m.expenseCategory || 'Miscellaneous Expense', accounts);
      if (debitAcct) {
        postings.push({
          accountId: debitAcct.id,
          entry: makeLeg(`misc-payment:${m.id}:dr`, 'debit', amount, m.date, particulars, ref, 'Miscellaneous Payment'),
        });
      }
      if (cashAccount) {
        postings.push({
          accountId: cashAccount.id,
          entry: makeLeg(`misc-payment:${m.id}:cr`, 'credit', amount, m.date, particulars, ref, 'Miscellaneous Payment'),
        });
      }
    });
  return postings;
}

// ---------------------------------------------------------------------------
// Source: General Journal (manual entries). Auto GJ rows are derived from
// Journal Vouchers (auto_source = journal_voucher:*) and are already posted
// via postJournalVouchers, so only non-auto (manually-typed) GJ rows are
// posted here. Each GJ row carries the debited/credited account title in the
// particulars column; we match it against the Chart of Accounts and post the
// debit/credit side accordingly.
// ---------------------------------------------------------------------------
function postGeneralJournal(client: Client, accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];
  const manualGj = (client.gjEntries || []).filter((e: any) => !e.auto);
  manualGj.forEach(entry => {
    const v = entry.values || {};
    const date = String(v.date || '');
    const ref = String(v.ref_no || v.reference || '');
    const particularsRaw = String(v.particulars || '');
    // Match by explicit PR / Account Code first, then full account title (preserving
    // hyphenated titles like "Depreciation Expense - Office Equipment" or
    // "Accumulated Depreciation - Delivery Equipment"), and only fall back to
    // splitting on " - " for derived/legacy GJ rows.
    const prCode = String(v.pr || '').trim();
    const byPr = prCode ? accounts.find((a) => String(a.id) === prCode) : undefined;
    const byFullName = particularsRaw.trim() ? findAccountByLabel(particularsRaw.trim(), accounts) : undefined;
    const suffixName = particularsRaw.includes(' - ')
      ? particularsRaw.split(' - ').pop()!.trim()
      : '';
    const bySuffix = !byFullName && suffixName ? findAccountByLabel(suffixName, accounts) : undefined;
    const account = byPr || byFullName || bySuffix;
    if (!account) return;
    const debitRaw = String(v.debit || '').replace(/,/g, '');
    const creditRaw = String(v.credit || '').replace(/,/g, '');
    const debit = parseFloat(debitRaw);
    const credit = parseFloat(creditRaw);
    if (Number.isFinite(debit) && debit > 0) {
      postings.push({
        accountId: account.id,
        entry: makeLeg(`gj:${entry.id}:dr`, 'debit', debit, date, particularsRaw, ref, 'General Journal'),
      });
    }
    if (Number.isFinite(credit) && credit > 0) {
      postings.push({
        accountId: account.id,
        entry: makeLeg(`gj:${entry.id}:cr`, 'credit', credit, date, particularsRaw, ref, 'General Journal'),
      });
    }
  });
  return postings;
}

// ---------------------------------------------------------------------------
// Source: manually-typed Purchases Journal rows. Unlike auto PJ rows (on-
// account purchases, already posted via postPurchases), manual PJ rows have no
// other source. The debit side is determined by the "Account Title"
// (debit_account) text column — NOT forced to a generic "Purchases" account —
// because a purchases journal can debit expense/asset accounts too.
// ---------------------------------------------------------------------------
function postManualPurchasesJournal(entries: JournalEntry[], columns: JournalColumn[], accounts: CoaAccount[]): Posting[] {
  const postings: Posting[] = [];
  const num = (id: string, v: Record<string, any>) => {
    const n = parseFloat(String(v[id] ?? '').replace(/,/g, ''));
    return Number.isFinite(n) ? Math.abs(n) : 0;
  };
  entries.forEach(entry => {
    const v = entry.values || {};
    const date = String(v.date || '');
    const ref = String(v.invoice_no || '');
    const particulars = String(v.supplier_name || v.description || '');
    const debitLabel = String(v.debit_account || '').trim() || 'Purchases';
    const debitAcct = findAccountByLabel(debitLabel, accounts);
    const splitExemptZero = num('vat_exempt', v) + num('zero_rated', v);
    const debitAmount = num('net_purchase', v) + (splitExemptZero > 0 ? splitExemptZero : num('exempt_zero_rated', v));
    if (debitAcct && debitAmount > 0) {
      postings.push({
        accountId: debitAcct.id,
        entry: makeLeg(`pj:${entry.id}:debit`, 'debit', debitAmount, date, particulars, ref, 'Purchases Journal'),
      });
    }
    const inputTax = num('input_tax', v);
    if (inputTax > 0) {
      const taxAcct = findAccountByLabel('Input Tax', accounts)
        || findAccountByLabel('Input VAT', accounts)
        || findAccountByLabel('VAT Input Receivable', accounts);
      if (taxAcct) {
        postings.push({
          accountId: taxAcct.id,
          entry: makeLeg(`pj:${entry.id}:inputtax`, 'debit', inputTax, date, particulars, ref, 'Purchases Journal'),
        });
      }
    }
    const ap = num('accounts_payable', v);
    if (ap > 0) {
      const apAcct = findAccountByLabel('Accounts Payable', accounts);
      if (apAcct) {
        postings.push({
          accountId: apAcct.id,
          entry: makeLeg(`pj:${entry.id}:ap`, 'credit', ap, date, particulars, ref, 'Purchases Journal',
            v.supplier_name ? { name: String(v.supplier_name), type: 'supplier' } : undefined),
        });
      }
    }
    const wht = num('withholding_tax', v) + num('wht', v);
    if (wht > 0) {
      const whtAcct = findWithholdingTaxAccount(accounts);
      if (whtAcct) {
        postings.push({
          accountId: whtAcct.id,
          entry: makeLeg(`pj:${entry.id}:wht`, 'credit', wht, date, particulars, ref, 'Purchases Journal'),
        });
      }
    }
    // Any additional user-configured numeric PJ columns (not the system ones
    // handled above) post to their matching account by name.
    const systemIds = new Set([...DEFAULT_PJ_COLUMNS.map(c => c.id), 'exempt_zero_rated']);
    columns
      .filter(c => !systemIds.has(c.id) && c.type === 'number' && c.category !== 'None')
      .forEach(col => {
        const amount = num(col.id, v);
        if (amount === 0) return;
        const acct = findAccountByLabel(col.name, accounts);
        if (!acct) return;
        postings.push({
          accountId: acct.id,
          entry: makeLeg(`pj:${entry.id}:${col.id}`, col.category === 'Dr' ? 'debit' : 'credit', amount, date, particulars, ref, 'Purchases Journal'),
        });
      });
  });
  return postings;
}

// ---------------------------------------------------------------------------
// Source: Cash Disbursements Journal auto-entries
// ---------------------------------------------------------------------------

function cashPurchasesToCdjEntries(client: Client): JournalEntry[] {
  const suppliers = client.tinLibrary?.suppliers || [];
  const findSupplierTin = (name?: string, existingTin?: string) => {
    if (existingTin && String(existingTin).trim()) return String(existingTin).trim();
    if (!name) return '';
    const hit = suppliers.find(s => String(s.name || '').trim().toLowerCase() === String(name).trim().toLowerCase());
    return hit?.tin || '';
  };

  return (client.purchases || [])
    .filter(p => !(p as any)?.isVoided && !(p as any)?.is_voided && !!p.paymentMethod && p.paymentMethod !== 'On Account' && String(p.paymentMethod).trim().toLowerCase() !== 'petty cash')
    .map(p => {
      const net = (Number(p.amount) || 0) + (Number(p.exemptAmount) || 0) + (Number(p.zeroRatedAmount) || 0);
      const tax = Number(p.inputTax) || 0;
      const total = net + tax;
      const wht = p.withholdingOption === 'with' ? (Number(p.whtAmount) || 0) : 0;
      const cashDue = total - wht;
      if (cashDue <= 0) return null;

      const supplierTin = findSupplierTin(p.supplierName, p.supplierTin);
      const lines = purchaseAccountLines(p, net);
      return lines.map((line, i): JournalEntry => ({
        id: i === 0 ? `cdj-auto:purchase:${p.id}` : `cdj-auto:purchase:${p.id}:${i}`,
        auto: true,
        autoSource: 'Purchases',
        values: {
          date: p.date,
          check_no: p.checkNumber || p.paymentMethod || '',
          folio_f: p.invoiceNo || '',
          payee: p.supplierName,
          payee_tin: supplierTin,
          account_title: line.accountTitle || 'Expense',
          amount: line.amount > 0 ? two(line.amount) : '',
          cash: i === 0 ? two(cashDue) : '',
          [CDJ_CASH_ON_HAND_BANK_ID]: i === 0 ? two(cashDue) : '',
          input_tax: i === 0 && tax > 0 ? two(tax) : '',
          wht: i === 0 && wht > 0 ? two(wht) : '',
          [CDJ_WHT_PAYABLE_ID]: i === 0 && wht > 0 ? two(wht) : '',
        },
      }));
    })
    .flatMap(entries => entries ?? []);
}

function cashJournalVouchersToCdjEntries(client: Client, accounts: CoaAccount[]): JournalEntry[] {
  const cashAccount = resolveCashAccount(accounts);
  const cashAccountIds = new Set(
    accounts
      .filter(a => (cashAccount && a.id === cashAccount.id) || /\bcash\b/i.test(String(a.name || '')))
      .map(a => String(a.id))
  );

  const isCashLine = (l: { accountId?: string; accountName?: string }) =>
    (l.accountId != null && cashAccountIds.has(String(l.accountId))) ||
    /\bcash\b/i.test(String(l.accountName || ''));

  const entries: JournalEntry[] = [];
  (client.journalVouchers || []).forEach(v => {
    if ((v as any)?.isVoided || (v as any)?.is_voided) return;
    const lines = Array.isArray(v.lines) ? v.lines : [];
    const creditLines = lines.filter(l => Number(l.credit) > 0);
    if (creditLines.length === 0) return;

    const isCashOnlyCredit = creditLines.every(l => isCashLine(l));
    if (!isCashOnlyCredit) return;

    lines.filter(l => Number(l.debit) > 0).forEach(l => {
      const amt = Number(l.debit);
      entries.push({
        id: `cdj-auto:jv:${v.id}:${l.id}`,
        auto: true,
        autoSource: 'Journal Voucher',
        values: {
          date: v.date,
          check_no: v.reference || '',
          folio_f: v.reference || '',
          payee: v.memo || v.reference,
          payee_tin: '',
          cash: two(amt),
          cash_on_hand_bank: two(amt),
          account_title: l.accountName,
          amount: two(amt),
          sundry_account_title: l.accountName,
          sundry_debit: two(amt),
          sundry_amount: two(amt),
        },
      });
    });
  });
  return entries;
}

function cashCheckVouchersToCdjEntries(client: Client): JournalEntry[] {
  const suppliers = client.tinLibrary?.suppliers || [];
  return (client.checkVouchers || [])
    .filter(v => v.status !== 'Reversed' && Number(v.amount) > 0)
    .map(v => {
      const hit = suppliers.find(s => String(s.name || '').trim().toLowerCase() === String(v.payeeName || '').trim().toLowerCase());
      return {
        id: `cdj-auto:check-voucher:${v.id}`,
        auto: true,
        autoSource: 'Check Voucher',
        values: {
          date: v.date,
          check_no: v.checkNumber || '',
          folio_f: v.id || '',
          payee: v.payeeName,
          payee_tin: hit?.tin || '',
          account_title: v.paymentType === 'Miscellaneous'
            ? (v.miscDetails || 'Miscellaneous Expense')
            : v.paymentType === 'Advance'
              ? 'Supplier Advances'
              : 'Accounts Payable',
          amount: two(Number(v.amount) || 0),
          cash: two(Number(v.amount) || 0),
          [CDJ_CASH_ON_HAND_BANK_ID]: two(Number(v.amount) || 0),
        },
      };
    });
}

function cashMiscellaneousPaymentsToCdjEntries(client: Client): JournalEntry[] {
  const vouchers = client.checkVouchers || [];
  return (client.miscellaneousPayments || [])
    .filter(m => Number(m.amount) > 0)
    .filter(m => !vouchers.some(v =>
      v.status !== 'Reversed'
      && v.date === m.date
      && v.checkNumber === m.checkNumber
      && Math.abs(Number(v.amount) - Number(m.amount)) < 0.01
    ))
    .map(m => ({
      id: `cdj-auto:misc-payment:${m.id}`,
      auto: true,
      autoSource: 'Miscellaneous Payment',
      values: {
        date: m.date,
        check_no: m.checkNumber || '',
        folio_f: m.checkNumber || '',
        payee: m.payeeName,
        payee_tin: '',
        account_title: m.expenseCategory || 'Expense',
        amount: two(Number(m.amount) || 0),
        cash: two(Number(m.amount) || 0),
        [CDJ_CASH_ON_HAND_BANK_ID]: two(Number(m.amount) || 0),
      },
    }));
}

export function syncCashDisbursementsJournal(client: Client): Client {
  const accounts = getCoaAccounts(client);
  const autoEntries = [
    ...cashPurchasesToCdjEntries(client),
    ...cashJournalVouchersToCdjEntries(client, accounts),
    ...cashCheckVouchersToCdjEntries(client),
    ...cashMiscellaneousPaymentsToCdjEntries(client),
  ];
  const manualEntries = (client.cdjEntries || []).filter(e => !e.auto);

  if (autoEntries.length === 0 && manualEntries.length === (client.cdjEntries || []).length) {
    return client;
  }

  return { ...client, cdjEntries: [...autoEntries, ...manualEntries] };
}

export function syncSalesJournal(client: Client): Client {
  const autoEntries = incomeSalesToSjEntries(client);
  const manualEntries = (client.sjEntries || []).filter((e: any) => !e.auto);

  if (autoEntries.length === 0 && manualEntries.length === (client.sjEntries || []).length) {
    return client;
  }

  return { ...client, sjEntries: [...autoEntries, ...manualEntries] };
}

export function syncCashReceiptsJournal(client: Client): Client {
  const autoEntries = incomeSalesToCrjEntries(client);
  const manualEntries = (client.crjEntries || []).filter((e: any) => !e.auto);

  if (autoEntries.length === 0 && manualEntries.length === (client.crjEntries || []).length) {
    return client;
  }

  return { ...client, crjEntries: [...autoEntries, ...manualEntries] };
}

// ---------------------------------------------------------------------------
// Source: Purchases Journal auto-entries (RR 16-2005 Sec. 4.113-3 compliant)
// ---------------------------------------------------------------------------

function purchasesToPjEntries(client: Client): JournalEntry[] {
  const suppliers = client.tinLibrary?.suppliers || [];
  return (client.purchases || [])
    .filter(p => !(p as any)?.isVoided && !(p as any)?.is_voided && (!p.paymentMethod || p.paymentMethod === 'On Account'))
    .map(p => {
      const net = Number(p.amount) || 0;
      const exempt = Number(p.exemptAmount) || 0;
      const zeroRated = Number(p.zeroRatedAmount) || 0;
      const tax = Number(p.inputTax) || 0;
      const wht = p.withholdingOption === 'with' ? (Number(p.whtAmount) || 0) : 0;
      const totalOwed = net + exempt + zeroRated + tax;
      if (totalOwed <= 0) return null;
      const accountsPayable = totalOwed - wht;
      const supplierMatch = suppliers.find(
        s =>
          (p.supplierTin && String(s.tin || '').trim() === String(p.supplierTin).trim()) ||
          String(s.name || '').trim().toLowerCase() === String(p.supplierName || '').trim().toLowerCase()
      );
      const supplierAddress = p.supplierAddress || supplierMatch?.address || '';

      const entry: JournalEntry = {
        id: `pj-auto:purchase:${p.id}`,
        auto: true,
        autoSource: 'Purchases',
        values: {
          date: p.date,
          invoice_no: p.invoiceNo || '',
          supplier_name: p.supplierName || '',
          supplier_tin: p.supplierTin || supplierMatch?.tin || '',
          supplier_address: supplierAddress,
          description: p.transactionDetails || p.accountTitle || '',
          debit_account: p.accountTitle || 'Purchases',
          net_purchase: net > 0 ? two(net) : '',
          vat_exempt: exempt > 0 ? two(exempt) : '',
          zero_rated: zeroRated > 0 ? two(zeroRated) : '',
          input_tax: tax > 0 ? two(tax) : '',
          accounts_payable: accountsPayable > 0 ? two(accountsPayable) : '',
          withholding_tax: wht > 0 ? two(wht) : '',
        },
      };
      return entry;
    })
    .filter((e): e is JournalEntry => e !== null);
}

export function syncPurchasesJournal(client: Client): Client {
  const autoEntries = purchasesToPjEntries(client);
  const manualEntries = (client.pjEntries || []).filter((e: any) => !e.auto);

  if (autoEntries.length === 0 && manualEntries.length === (client.pjEntries || []).length) {
    return client;
  }

  return { ...client, pjEntries: [...autoEntries, ...manualEntries] };
}

function dateSortKey(entry: GeneralLedgerEntry): number {
  const raw = entry.dateDr || entry.dateCr;
  if (!raw) return Number.MAX_SAFE_INTEGER;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw);
  if (mdy) return Date.UTC(Number(mdy[3]), Number(mdy[1]) - 1, Number(mdy[2]));
  const parsed = Date.parse(raw);
  return isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

export function computeAutoPostings(client: Client): Posting[] {
  const accounts = getCoaAccounts(client);

  // Merge required BIR CRJ system columns so legacy saved crjColumns still post
  // vat_exempt_sales, zero_rated_sales, output_vat, and cwt accurately.
  const rawCrjCols = useColumns(client.crjColumns, DEFAULT_CRJ_COLUMNS);
  const existingCrjIds = new Set(rawCrjCols.map(c => c.id));
  const crjCols: JournalColumn[] = [
    ...rawCrjCols,
    ...DEFAULT_CRJ_COLUMNS.filter(c => !existingCrjIds.has(c.id)),
  ];

  const crj = postColumnarJournal(
    client.crjEntries || [],
    crjCols,
    accounts,
    {
      prefix: 'crj',
      sourceLabel: 'Cash Receipts Journal',
      dateCol: 'date',
      particularsCol: 'description',
      refCol: 'reference',
      overrides: CRJ_LABEL_OVERRIDES,
    }
  );

  // Guarantee CWT (BIR Form 2307) debit leg posts to 112500 Creditable Withholding Tax
  // for all sales with withholding (avoiding double-posting if CRJ already posted `cwt`).
  const cwtAcct =
    findAccountByLabel('Creditable Withholding Tax', accounts) ||
    accounts.find(a => a.id === '112500' || (/creditable.*withholding/i.test(String(a.name || '')) && !/payable/i.test(String(a.name || ''))));

  const sjPostings: Posting[] = [];
  const sjColumns = useColumns(client.sjColumns, DEFAULT_SJ_COLUMNS);

  (client.sjEntries || []).forEach(entry => {
    const v = entry.values || {};
    const date = String(v.date || '');
    const ref = String(v.invoice_no || v.reference || '');
    const particulars = String(v.customer_name || v.account_title || 'Sales');

    const num = (id: string) => {
      const n = parseFloat(String(v[id] ?? '').replace(/,/g, ''));
      return Number.isFinite(n) ? n : 0;
    };

    const pushSjLeg = (
      key: string,
      accountId: string,
      baseSide: 'debit' | 'credit',
      amount: number,
      party?: { name: string; type: 'customer' | 'supplier' }
    ) => {
      if (Math.abs(amount) <= 0.004) return;
      const side: 'debit' | 'credit' = amount < 0 ? (baseSide === 'debit' ? 'credit' : 'debit') : baseSide;
      sjPostings.push({
        accountId,
        entry: makeLeg(key, side, Math.abs(amount), date, particulars, ref, 'Sales Journal', party),
      });
    };

    const ar = num('accounts_receivable');
    if (Math.abs(ar) > 0.004) {
      const acct = findAccountByLabel('Accounts Receivable', accounts);
      if (acct) {
        pushSjLeg(
          `sj:${entry.id}:ar`,
          acct.id,
          'debit',
          ar,
          v.customer_name ? { name: String(v.customer_name), type: 'customer' } : undefined
        );
      }
    }

    const cc = num('credit_card');
    if (Math.abs(cc) > 0.004) {
      const acct = findAccountByLabel('Credit Card', accounts)
        || findAccountByLabel('Credit Card Receivable', accounts)
        || findAccountByLabel('Accounts Receivable', accounts);
      if (acct) {
        pushSjLeg(`sj:${entry.id}:cc`, acct.id, 'debit', cc);
      }
    }

    const sjCwt = num('cwt');
    if (Math.abs(sjCwt) > 0.004 && cwtAcct) {
      pushSjLeg(`sj:${entry.id}:cwt`, cwtAcct.id, 'debit', sjCwt);
    }

    // Revenue = VATable Net + VAT-Exempt + Zero-Rated (with fallback to legacy exempt_zero_rated)
    const splitExemptZero = num('vat_exempt') + num('zero_rated');
    const revenueAmount = num('net_of_vat') + (Math.abs(splitExemptZero) > 0.004 ? splitExemptZero : num('exempt_zero_rated'));
    const revenueAccount = findAccountByLabel(String(v.account_title || 'Sales'), accounts) || resolvePrimaryRevenueAccount(accounts);
    if (revenueAccount && Math.abs(revenueAmount) > 0.004) {
      pushSjLeg(`sj:${entry.id}:revenue`, revenueAccount.id, 'credit', revenueAmount);
    }

    const outputVat = num('output_vat');
    if (Math.abs(outputVat) > 0.004) {
      const acct = findAccountByLabel('Output Tax', accounts)
        || findAccountByLabel('Output VAT', accounts)
        || findAccountByLabel('Output VAT Payable', accounts);
      if (acct) {
        pushSjLeg(`sj:${entry.id}:outputvat`, acct.id, 'credit', outputVat);
      }
    }

    // On-account Client Advances credit leg (prevents one-sided AR debit)
    const explicitAdvances = num('advances');
    const inferredAdvances =
      Math.abs(explicitAdvances) > 0.004
        ? explicitAdvances
        : (Math.abs(revenueAmount) <= 0.004 && Math.abs(outputVat) <= 0.004 && /advance/i.test(String(v.account_title || ''))
            ? round2(ar + cc + sjCwt)
            : 0);
    if (Math.abs(inferredAdvances) > 0.004) {
      const advAcct =
        findAccountByLabel(String(v.account_title || 'Advances to Clients'), accounts) ||
        findAccountByLabel('Advances to Clients', accounts) ||
        findAccountByLabel('Due from Clients', accounts) ||
        findAccountByLabel('Accounts Receivable', accounts);
      if (advAcct) {
        pushSjLeg(
          `sj:${entry.id}:advances`,
          advAcct.id,
          'credit',
          inferredAdvances,
          v.customer_name ? { name: String(v.customer_name), type: 'customer' } : undefined
        );
      }
    }

    const systemIds = new Set([...DEFAULT_SJ_COLUMNS.map(c => c.id), 'exempt_zero_rated', 'advances']);
    sjColumns
      .filter(c => !systemIds.has(c.id) && c.type === 'number' && c.category !== 'None')
      .forEach(col => {
        const amount = num(col.id);
        if (Math.abs(amount) <= 0.004) return;
        const acct = findAccountByLabel(col.name, accounts);
        if (!acct) return;
        pushSjLeg(`sj:${entry.id}:${col.id}`, acct.id, col.category === 'Dr' ? 'debit' : 'credit', amount);
      });
  });

  if (cwtAcct) {
    const alreadyPostedCwtIds = new Set(
      [...crj, ...sjPostings]
        .filter(p => p.accountId === cwtAcct.id)
        .map(p => String(p.entry.id || ''))
    );
    (client.sales || []).forEach((sale: any) => {
      if (sale?.isVoided || sale?.is_voided) return;
      const wht = (sale.withholdingOption === 'with' || sale.withholding_option === 'with')
        ? (Number(sale.whtAmount ?? sale.wht_amount ?? 0) || 0)
        : 0;
      if (wht <= 0) return;
      const payment = String(sale.paymentType ?? sale.payment_type ?? '').trim().toLowerCase();
      const isCreditOrCard = payment === 'credit card' || payment === 'on account';
      const legId = isCreditOrCard ? `sj:sale_${sale.id}:cwt` : `crj:income_${sale.id}:cwt`;
      if (alreadyPostedCwtIds.has(legId)) return;
      const date = String(sale.date || '');
      const ref = String(sale.ref || '');
      const particulars = String(sale.buyerName || sale.buyer_name || sale.incomeType || 'Sales CWT (2307)');
      const target = isCreditOrCard ? sjPostings : crj;
      target.push({
        accountId: cwtAcct.id,
        entry: makeLeg(legId, 'debit', wht, date, particulars, ref, isCreditOrCard ? 'Sales Journal' : 'Cash Receipts Journal'),
      });
    });
  }

  // Only manually-typed CDJ rows post through the CDJ pass. Auto CDJ rows are
  // source-derived: cash-basis Purchases and cash Journal Vouchers already
  // reach the ledger via postPurchases / postJournalVouchers, and Check
  // Vouchers / Miscellaneous Payments post directly below. Including the auto
  // rows here would double-post the same cash-out (and their input tax).
  // Legacy manual rows may store amounts under old field names; normalize
  // their values onto the standard column ids before posting so nothing is
  // dropped for using a legacy key.
  const cdjColumns = useColumns(client.cdjColumns, DEFAULT_CDJ_COLUMNS);
  const manualCdj = (client.cdjEntries || [])
    .filter(e => !e.auto)
    .map(e => ({ ...e, values: normalizeCdjValuesForPosting(e.values || {}, cdjColumns) }));
  const cdj = postColumnarJournal(
    manualCdj,
    cdjColumns,
    accounts,
    {
      prefix: 'cdj',
      sourceLabel: 'Cash Disbursements Journal',
      dateCol: 'date',
      particularsCol: 'payee',
      overrides: CDJ_LABEL_OVERRIDES,
    }
  );
  // The Sundry Account Title / Amount Dr(Cr) pair has no fixed Dr/Cr column
  // category (its side depends on the amount's sign), so it's posted
  // separately rather than through postColumnarJournal's per-column loop.
  const cdjSundry = postCdjSundry(manualCdj, accounts);

  // Auto PJ rows are display-only (on-account purchases already reach the
  // ledger via postPurchases); only manually-typed PJ rows post here, with
  // their debit account read from the "Account Title" column rather than
  // forced to a generic Purchases account.
  const manualPj = (client.pjEntries || []).filter(e => !e.auto);
  const pj = postManualPurchasesJournal(manualPj, useColumns(client.pjColumns, DEFAULT_PJ_COLUMNS), accounts);

  const jv = postJournalVouchers(client);
  const purchases = postPurchases(client, accounts);
  const checkVouchers = postCheckVouchers(client, accounts);
  const miscPayments = postMiscellaneousPayments(client, accounts);
  const generalJournal = postGeneralJournal(client, accounts);

  return [...crj, ...sjPostings, ...cdj, ...cdjSundry, ...pj, ...jv, ...purchases, ...checkVouchers, ...miscPayments, ...generalJournal];
}

/**
 * Returns the client with its General Ledger (`glAccounts`) fully synced:
 * every account title keeps its manually-typed entries untouched, plus a
 * freshly regenerated set of auto-posted entries from every source journal.
 * Safe to call repeatedly — it's idempotent and cheap enough to run on
 * every save/read.
 */
export function syncGeneralLedger(client: Client): Client {
  // Include archived (hidden) accounts so historical postings never orphan into Suspense.
  const accounts = getCoaAccounts(client, { includeHidden: true });
  const accountIds = new Set(accounts.map(a => a.id));
  const postings = computeAutoPostings(client);

  // Transaction-level double-entry balance enforcer: verify SUM(Dr) == SUM(Cr)
  // per source transaction batch. If any source journal dropped a leg, emit an
  // explicit balancing plug to SUSPENSE_ACCOUNT_ID so the Trial Balance and
  // Balance Sheet never silently drift out of balance and the orphan is visible.
  const parseLegNum = (v: unknown) => {
    const n = parseFloat(String(v ?? '').replace(/,/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  const batchTotals = new Map<string, { dr: number; cr: number; date: string; ref: string; source: string }>();
  postings.forEach(p => {
    const parts = String(p.entry.id || '').split(':');
    const batchKey = parts.length >= 2 ? `${parts[0]}:${parts[1]}` : String(p.entry.id || '');
    const cur = batchTotals.get(batchKey) || {
      dr: 0,
      cr: 0,
      date: p.entry.dateDr || p.entry.dateCr || '',
      ref: p.entry.refDr || p.entry.refCr || '',
      source: p.entry.autoSource || 'Ledger',
    };
    cur.dr += parseLegNum(p.entry.debit);
    cur.cr += parseLegNum(p.entry.credit);
    batchTotals.set(batchKey, cur);
  });
  const balancedPostings: Posting[] = [...postings];
  batchTotals.forEach((tot, batchKey) => {
    const diff = Math.round((tot.dr - tot.cr) * 100) / 100;
    if (Math.abs(diff) >= 0.01) {
      const side: 'debit' | 'credit' = diff > 0 ? 'credit' : 'debit';
      balancedPostings.push({
        accountId: SUSPENSE_ACCOUNT_ID,
        entry: makeLeg(
          `${batchKey}:suspense_plug`,
          side,
          Math.abs(diff),
          tot.date,
          `[Auto-Suspense Balancing Plug] Missing offset for ${tot.source} (${batchKey})`,
          tot.ref,
          tot.source
        ),
      });
    }
  });

  const autoByAccount = new Map<string, GeneralLedgerEntry[]>();
  let suspenseCount = 0;
  const staleAccountIds = new Set<string>();
  balancedPostings.forEach(p => {
    // Double-entry invariant: NEVER silently drop one leg of a balanced posting
    // when an accountId is stale or deleted — route to Suspense so Debits == Credits.
    const targetAccountId = accountIds.has(p.accountId) ? p.accountId : SUSPENSE_ACCOUNT_ID;
    if (targetAccountId === SUSPENSE_ACCOUNT_ID) {
      suspenseCount += 1;
      if (p.accountId && p.accountId !== SUSPENSE_ACCOUNT_ID) {
        staleAccountIds.add(p.accountId);
      }
    }
    if (!autoByAccount.has(targetAccountId)) autoByAccount.set(targetAccountId, []);
    autoByAccount.get(targetAccountId)!.push(p.entry);
  });
  if (suspenseCount > 0) {
    const staleList = [...staleAccountIds].sort();
    const warnKey = `${client.id || 'client'}:${suspenseCount}:${staleList.join(',')}`;
    if (!_warnedSuspenseKeys.has(warnKey)) {
      _warnedSuspenseKeys.add(warnKey);
      const detail = staleList.length ? ` (stale/deleted IDs: ${staleList.join(', ')})` : '';
      console.warn(`[CAPOTBOOKS GL] ${suspenseCount} unmapped/unbalanced posting(s) routed to Suspense to preserve double-entry balance${detail}.`);
    }
  }

  const existing = client.glAccounts || [];
  const nextByAccount = new Map<string, GeneralLedgerAccount>();

  existing.forEach(g => {
    const resolvedId = g.accountId || findAccountByLabel(g.accountTitle || '', accounts)?.id || g.id;
    if (!resolvedId) return;
    nextByAccount.set(resolvedId, { ...g, accountId: resolvedId });
  });

  const touchedAccountIds = new Set<string>([...nextByAccount.keys(), ...autoByAccount.keys()]);

  const nextGlAccounts: GeneralLedgerAccount[] = [];
  touchedAccountIds.forEach(accountId => {
    const acct = accounts.find(a => a.id === accountId);
    const existingRecord = nextByAccount.get(accountId);
    const manualEntries = (existingRecord?.entries || []).filter(e => !e.auto);
    const autoEntries = (autoByAccount.get(accountId) || []).sort((a, b) => dateSortKey(a) - dateSortKey(b));
    nextGlAccounts.push({
      id: accountId,
      accountTitle: accountId === SUSPENSE_ACCOUNT_ID
        ? 'Unmapped / Suspense Account (Orphaned Postings)'
        : (acct?.name || existingRecord?.accountTitle || ''),
      accountId,
      accountType: accountId === SUSPENSE_ACCOUNT_ID
        ? 'Asset'
        : (acct?.type || existingRecord?.accountType),
      entries: [...autoEntries, ...manualEntries],
      // Sourced live from the matching Chart of Accounts entry so the
      // General Ledger's beginning balance always reflects the opening
      // balance set on the Chart of Accounts, not just $0.
      openingBalance: isNominalAccountType(acct?.type || existingRecord?.accountType) ? 0 : (acct?.openingBalance ?? existingRecord?.openingBalance ?? 0),
      normalSide: acct?.normalSide || existingRecord?.normalSide || inferNormalSide(acct?.type || existingRecord?.accountType || '', acct?.name || existingRecord?.accountTitle || ''),
    });
  });

  // Nothing changed and nothing to sync — avoid a needless object churn.
  if (nextGlAccounts.length === 0 && existing.length === 0) return client;

  return { ...client, glAccounts: nextGlAccounts };
}

// ---- Run 010 / T010: recurring JE + JV templates + attachments ----

export type RecurrenceFrequency = 'Monthly' | 'Quarterly' | 'Annually';

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function addIntervalISO(dateStr: string, frequency: RecurrenceFrequency): string {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) {
    const d = new Date(dateStr + 'T00:00:00Z');
    if (Number.isNaN(d.getTime())) return getLocalTodayIso();
    if (frequency === 'Monthly') d.setUTCMonth(d.getUTCMonth() + 1);
    else if (frequency === 'Quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
    else d.setUTCFullYear(d.getUTCFullYear() + 1);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  let year = Number(m[1]);
  let monthIndex = Number(m[2]) - 1;
  const day = Number(m[3]);
  const addMonths = frequency === 'Monthly' ? 1 : frequency === 'Quarterly' ? 3 : 12;
  const totalMonths = year * 12 + monthIndex + addMonths;
  year = Math.floor(totalMonths / 12);
  monthIndex = totalMonths % 12;
  const maxDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDay);
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export interface JVTemplateLine { accountId: string; accountName: string; debit: number; credit: number; }
export interface JVTemplate { id: string; name: string; memo: string; lines: JVTemplateLine[]; createdAt: string; }

const jvTemplateKey = (clientId: string) => `capot.jvTemplates.${clientId}`;

export function loadJVTemplates(clientId: string): JVTemplate[] {
  try { return JSON.parse(localStorage.getItem(jvTemplateKey(clientId)) || '[]'); } catch { return []; }
}

export function persistJVTemplates(clientId: string, templates: JVTemplate[]) {
  try { localStorage.setItem(jvTemplateKey(clientId), JSON.stringify(templates)); } catch { /* ignore quota */ }
}

export interface JVAttachment { name: string; size: number; type: string; dataUrl?: string; }

/** Read an uploaded file into an attachment record. Files under 500KB are stored as data URLs on the voucher; larger files keep metadata only. */
export async function readJVAttachment(file: File): Promise<JVAttachment> {
  const base: JVAttachment = { name: file.name, size: file.size, type: file.type };
  if (file.size <= 500 * 1024) {
    base.dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
  return base;
}

export interface LedgerIntegrityReport {
  balanced: boolean;
  totalDebit: number;
  totalCredit: number;
  difference: number;
  suspenseEntries: GeneralLedgerEntry[];
  unmappedCount: number;
}

/** Audits the client's synced General Ledger for double-entry balance and any
 *  unmapped/suspense postings routed to __suspense_unmapped__. */
export function auditLedgerIntegrity(client: Client): LedgerIntegrityReport {
  const gl = client.glAccounts || [];
  let totalDebit = 0;
  let totalCredit = 0;
  const suspenseEntries: GeneralLedgerEntry[] = [];
  for (const acct of gl) {
    const isSuspense = String(acct.accountId || acct.id) === SUSPENSE_ACCOUNT_ID;
    for (const e of acct.entries || []) {
      totalDebit += parseFloat(String(e.debit || '').replace(/,/g, '')) || 0;
      totalCredit += parseFloat(String(e.credit || '').replace(/,/g, '')) || 0;
      if (isSuspense) suspenseEntries.push(e);
    }
  }
  const difference = Math.round((totalDebit - totalCredit) * 100) / 100;
  return {
    balanced: Math.abs(difference) < 0.01,
    totalDebit: Math.round(totalDebit * 100) / 100,
    totalCredit: Math.round(totalCredit * 100) / 100,
    difference,
    suspenseEntries,
    unmappedCount: suspenseEntries.length,
  };
}

// ---------------------------------------------------------------------------
// Phase 2 BIR Annex B: PostgreSQL Double-Entry Engine (`post_balanced_gl_batch`)
// ---------------------------------------------------------------------------

export interface DbGlPostingLine {
  account_id: string;
  debit: number;
  credit: number;
  party_type?: 'customer' | 'supplier' | null;
  party_name?: string | null;
  particulars?: string | null;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Resolve a fallback COA account ID by label or account type so every DB GL line
 * carries a non-empty account_id.
 */
function resolveDbAccountId(
  preferredLabel: string | undefined,
  accounts: CoaAccount[],
  fallbackId: string,
  fallbackKeywords: string[] = []
): string {
  const postable = getPostableCoaAccounts(accounts);
  if (preferredLabel) {
    const exact = findAccountByLabel(preferredLabel, postable.length ? postable : accounts);
    if (exact?.id) return String(exact.id);
  }
  for (const kw of fallbackKeywords) {
    const found = findAccountByLabel(kw, postable.length ? postable : accounts);
    if (found?.id) return String(found.id);
  }
  const fallbackMatch = accounts.find(a => String(a.id) === String(fallbackId) && !a.isHeader);
  return fallbackMatch ? String(fallbackMatch.id) : SUSPENSE_ACCOUNT_ID;
}

/**
 * Build strictly balanced DB GL posting lines (ΣDebits = ΣCredits) for a Sale.
 * Excludes non-revenue Client Advances if amount <= 0.
 */
export function buildDbGlLinesForSale(sale: any, accounts: CoaAccount[]): DbGlPostingLine[] {
  if (sale?.isVoided || sale?.is_voided) return [];
  const rawGross = round2(Number(sale?.amount || 0));
  if (rawGross === 0) return [];

  const isCreditNote = rawGross < 0;
  const gross = Math.abs(rawGross);
  const vatType = String(sale?.vatType || '').toLowerCase();
  const isVatable = vatType === 'vatable' || vatType === 'vat' || vatType === 'vatable sales';
  const outputTax = isVatable ? Math.abs(round2(Number(sale?.outputTax || 0))) : 0;
  const whtAmount = String(sale?.withholdingOption || '').toLowerCase() === 'with'
    ? Math.abs(round2(Number(sale?.whtAmount || 0)))
    : 0;
  const netRevenue = round2(gross - outputTax);
  const netDebit = round2(gross - whtAmount);
  const paymentType = String(sale?.paymentType || '').toLowerCase();
  const isCreditSale = paymentType.includes('account') || paymentType.includes('credit') || paymentType.includes('receivable');
  const buyerName = String(sale?.buyerName || '').trim() || null;
  const particulars = String(sale?.desc || sale?.description || sale?.buyerName || 'Sales transaction').trim();

  const lines: DbGlPostingLine[] = [];

  // Cash / Bank / Accounts Receivable (DR on normal sale, CR on credit note)
  const debitAcctId = isCreditSale
    ? resolveDbAccountId('Accounts Receivable', accounts, '112100', ['Accounts Receivable', 'Receivable'])
    : resolveDbAccountId(sale?.paymentType, accounts, '111100', ['Cash on Hand', 'Cash in Bank', 'Cash']);

  if (netDebit > 0) {
    lines.push({
      account_id: debitAcctId,
      debit: isCreditNote ? 0 : netDebit,
      credit: isCreditNote ? netDebit : 0,
      party_type: buyerName ? 'customer' : null,
      party_name: buyerName,
      particulars,
    });
  }

  // Optional Creditable Withholding Tax (DR on normal sale, CR reversal on credit note)
  if (whtAmount > 0) {
    const cwtId = resolveDbAccountId('Creditable Withholding Tax', accounts, '112500', ['Creditable Withholding Tax', 'CWT']);
    lines.push({
      account_id: cwtId,
      debit: isCreditNote ? 0 : whtAmount,
      credit: isCreditNote ? whtAmount : 0,
      party_type: buyerName ? 'customer' : null,
      party_name: buyerName,
      particulars: `CWT — ${particulars}`,
    });
  }

  // Revenue / Sales Returns / Advances (CR on normal sale, DR on credit note)
  const revCoa = getRevenueCoaAccounts({ accounts });
  const vatPrevailingAcct = (vatType !== 'advances' && !isCreditNote)
    ? resolveVatAwareRevenueAccount(sale?.vatType, revCoa, sale?.incomeType)
    : undefined;
  const resolvedIncomeLabel = vatPrevailingAcct?.name || sale?.incomeType;

  const revenueAcctId = vatType === 'advances'
    ? resolveDbAccountId(sale?.incomeType, accounts, '112800', ['Advances to Clients', 'Due from Clients', 'Accounts Receivable'])
    : isCreditNote
      ? resolveDbAccountId('Sales Returns and Allowances', accounts, '410500', ['Sales Returns', 'Sales Discounts', 'Sales', 'Service Revenue', 'Revenue'])
      : (vatPrevailingAcct?.id || resolveDbAccountId(resolvedIncomeLabel, accounts, '410000', ['Sales', 'Service Revenue', 'Professional Fees', 'Revenue']));

  // If a VATable invoice also carries a VAT-Exempt portion and the COA has an Exempt Revenue
  // account, split the revenue credit between the VATable and Exempt revenue accounts.
  const exemptPortionRaw = isVatable && !isCreditNote ? Math.abs(round2(Number(sale?.exemptAmount || 0))) : 0;
  const exemptCoaAcct = exemptPortionRaw > 0
    ? resolveVatAwareRevenueAccount('VAT Exempt', revCoa, sale?.incomeType)
    : undefined;
  const exemptPortion = exemptCoaAcct && exemptCoaAcct.id !== revenueAcctId
    ? Math.min(exemptPortionRaw, netRevenue)
    : 0;
  const primaryNetRevenue = round2(netRevenue - exemptPortion);

  if (primaryNetRevenue > 0) {
    lines.push({
      account_id: revenueAcctId,
      debit: isCreditNote ? primaryNetRevenue : 0,
      credit: isCreditNote ? 0 : primaryNetRevenue,
      party_type: buyerName ? 'customer' : null,
      party_name: buyerName,
      particulars,
    });
  }

  if (exemptPortion > 0 && exemptCoaAcct) {
    lines.push({
      account_id: exemptCoaAcct.id,
      debit: 0,
      credit: exemptPortion,
      party_type: buyerName ? 'customer' : null,
      party_name: buyerName,
      particulars: `VAT-Exempt — ${particulars}`,
    });
  }

  // Optional Output VAT Payable (CR on normal sale, DR reversal on credit note)
  if (outputTax > 0) {
    const vatId = resolveDbAccountId('Output VAT', accounts, '211300', ['Output VAT Payable', 'Output VAT', 'Output Tax', 'VAT Payable']);
    lines.push({
      account_id: vatId,
      debit: isCreditNote ? outputTax : 0,
      credit: isCreditNote ? 0 : outputTax,
      party_type: buyerName ? 'customer' : null,
      party_name: buyerName,
      particulars: `Output VAT — ${particulars}`,
    });
  }

  return lines;
}

/**
 * Build strictly balanced DB GL posting lines (ΣDebits = ΣCredits) for a Purchase / AP Bill.
 */
export function buildDbGlLinesForPurchase(purchase: any, accounts: CoaAccount[]): DbGlPostingLine[] {
  if (purchase?.isVoided || purchase?.is_voided) return [];
  const baseAmt = round2(Number(purchase?.amount || 0));
  const inputTax = round2(Number(purchase?.inputTax || 0));
  const exemptAmt = round2(Number(purchase?.exemptAmount || 0));
  const zeroRatedAmt = round2(Number(purchase?.zeroRatedAmount || 0));
  const whtAmount = String(purchase?.withholdingOption || '').toLowerCase() === 'with'
    ? round2(Number(purchase?.whtAmount || 0))
    : 0;

  // Determine total debits (expense/asset base + input VAT)
  const expenseNet = round2(baseAmt + exemptAmt + zeroRatedAmt);
  const totalGross = round2(expenseNet + inputTax);
  if (totalGross <= 0) return [];

  const supplierName = String(purchase?.supplierName || '').trim() || null;
  const particulars = String(purchase?.transactionDetails || purchase?.accountTitle || supplierName || 'Purchase transaction').trim();
  const paymentMethod = String(purchase?.paymentMethod || '').trim().toLowerCase();
  const isAp = !paymentMethod || paymentMethod.includes('account');
  const isPettyCash = paymentMethod === 'petty cash';

  const lines: DbGlPostingLine[] = [];

  // Debit leg(s): Expense / Asset account(s)
  const splitEntries = Array.isArray(purchase?.paymentEntries) && purchase.paymentEntries.length > 1
    ? purchase.paymentEntries
    : (Array.isArray(purchase?.otherPaymentEntries) && purchase.otherPaymentEntries.length > 1
        ? purchase.otherPaymentEntries
        : null);

  if (splitEntries) {
    let remaining = expenseNet;
    for (const entry of splitEntries) {
      if (remaining <= 0.005) break;
      const rawAmt = round2(Number(entry?.amount || 0));
      if (rawAmt <= 0) continue;
      const amt = round2(Math.min(rawAmt, remaining));
      if (amt <= 0) continue;
      remaining = round2(remaining - amt);
      const entryAcctId = entry?.accountId && accounts.some(a => String(a.id) === String(entry.accountId) && !a.isHeader)
        ? String(entry.accountId)
        : resolveDbAccountId(entry?.accountTitle, accounts, '511100', ['Purchases', 'Operating Expenses']);
      lines.push({
        account_id: entryAcctId,
        debit: amt,
        credit: 0,
        party_type: supplierName ? 'supplier' : null,
        party_name: supplierName,
        particulars: `${entry?.accountTitle || 'Expense'} — ${particulars}`,
      });
    }
    if (remaining > 0.005) {
      const purchAcctId = purchase?.accountId && accounts.some(a => String(a.id) === String(purchase.accountId) && !a.isHeader)
        ? String(purchase.accountId)
        : resolveDbAccountId(purchase?.accountTitle, accounts, '511100', ['Purchases', 'Operating Expenses']);
      lines.push({
        account_id: purchAcctId,
        debit: remaining,
        credit: 0,
        party_type: supplierName ? 'supplier' : null,
        party_name: supplierName,
        particulars,
      });
    }
  } else if (expenseNet > 0) {
    const purchAcctId = purchase?.accountId && accounts.some(a => String(a.id) === String(purchase.accountId) && !a.isHeader)
      ? String(purchase.accountId)
      : resolveDbAccountId(purchase?.accountTitle, accounts, '511100', ['Purchases', 'Operating Expenses']);
    lines.push({
      account_id: purchAcctId,
      debit: expenseNet,
      credit: 0,
      party_type: supplierName ? 'supplier' : null,
      party_name: supplierName,
      particulars,
    });
  }

  // Optional Debit leg: Input VAT
  if (inputTax > 0) {
    const inputVatId = resolveDbAccountId('Input VAT', accounts, '112400', ['Input VAT', 'Input Tax']);
    lines.push({
      account_id: inputVatId,
      debit: inputTax,
      credit: 0,
      party_type: supplierName ? 'supplier' : null,
      party_name: supplierName,
      particulars: `Input VAT — ${particulars}`,
    });
  }

  // Credit leg: Cash / Bank / Accounts Payable (net of EWT)
  const netPayable = round2(totalGross - whtAmount);
  const creditAcctId = isAp
    ? resolveDbAccountId('Accounts Payable', accounts, '211100', ['Accounts Payable', 'Payable'])
    : isPettyCash
      ? resolveDbAccountId('Petty Cash Fund', accounts, '111200', ['Petty Cash Fund', 'Petty Cash', 'Cash on Hand', 'Cash'])
      : resolveDbAccountId(purchase?.bankName || purchase?.paymentMethod, accounts, '111100', ['Cash in Bank', 'Cash on Hand', 'Cash']);

  if (netPayable > 0) {
    lines.push({
      account_id: creditAcctId,
      debit: 0,
      credit: netPayable,
      party_type: supplierName ? 'supplier' : null,
      party_name: supplierName,
      particulars,
    });
  }

  // Optional Credit leg: Expanded Withholding Tax Payable
  if (whtAmount > 0) {
    const whtId = resolveDbAccountId('Withholding Tax Payable', accounts, '211400', ['Withholding Tax Payable', 'Expanded Withholding Tax Payable', 'EWT Payable']);
    lines.push({
      account_id: whtId,
      debit: 0,
      credit: whtAmount,
      party_type: supplierName ? 'supplier' : null,
      party_name: supplierName,
      particulars: `EWT (${purchase?.atcCode || 'WHT'}) — ${particulars}`,
    });
  }

  return lines;
}

/**
 * Build strictly balanced DB GL posting lines for a Journal Voucher.
 */
export function buildDbGlLinesForJournalVoucher(voucher: any, accounts: CoaAccount[]): DbGlPostingLine[] {
  if (voucher?.isVoided || voucher?.is_voided) return [];
  const validIds = new Set(accounts.map(a => String(a.id)));
  const rawLines = Array.isArray(voucher?.lines) ? voucher.lines : [];
  const lines: DbGlPostingLine[] = [];
  for (const l of rawLines) {
    const dr = round2(Number(l?.debit || 0));
    const cr = round2(Number(l?.credit || 0));
    if ((dr > 0 && cr === 0) || (cr > 0 && dr === 0)) {
      const rawId = String(l?.accountId || '').trim();
      const acctId = (rawId && validIds.has(rawId))
        ? rawId
        : resolveDbAccountId(l?.accountName, accounts, SUSPENSE_ACCOUNT_ID);
      lines.push({
        account_id: acctId,
        debit: dr,
        credit: cr,
        particulars: String(voucher?.memo || l?.accountName || 'Journal Voucher').trim(),
      });
    }
  }
  return lines;
}

/**
 * Build strictly balanced DB GL posting lines for a Customer Credit/Debit Memo.
 */
export function buildDbGlLinesForDebitCreditMemo(memo: any, accounts: CoaAccount[]): DbGlPostingLine[] {
  if (memo?.isVoided || memo?.is_voided) return [];
  const gross = round2(Number(memo?.amount || 0));
  if (gross <= 0) return [];
  const vatAmt = round2(Number(memo?.vatAmount || 0));
  const netAmt = round2(memo?.netOfVat != null ? Number(memo.netOfVat) : (gross - vatAmt));
  const isCredit = String(memo?.type || 'credit').trim().toLowerCase() === 'credit';
  const isSupplier = String(memo?.partyType || '').trim().toLowerCase() === 'supplier';
  const memoLabel = isCredit ? 'Credit' : 'Debit';
  const partyType: 'customer' | 'supplier' = isSupplier ? 'supplier' : 'customer';
  const partyName = isSupplier
    ? (String(memo?.supplierName || memo?.customerName || '').trim() || null)
    : (String(memo?.customerName || memo?.supplierName || '').trim() || null);
  const particulars = `${memoLabel} Memo ${memo?.memoNo || memo?.id} (Ref: ${memo?.invoiceNumber || 'N/A'}) — ${memo?.reason || ''}`.trim();

  const lines: DbGlPostingLine[] = [];
  if (isSupplier) {
    const apId = resolveDbAccountId('Accounts Payable', accounts, '211000', ['Accounts Payable', 'Payable']);
    const purchAdjId = !isCredit
      ? resolveDbAccountId('Purchase Returns and Allowances', accounts, '519000', ['Purchase Returns', 'Purchases', 'Operating Expenses'])
      : resolveDbAccountId('Purchases', accounts, '510000', ['Purchases', 'Operating Expenses']);
    const inputVatId = resolveDbAccountId('Input VAT', accounts, '114000', ['Input VAT', 'Input Tax']);

    if (!isCredit) {
      // Supplier Debit Memo reduces AP: Dr AP, Cr Purchase Returns/Purchases + Cr Input VAT
      lines.push({ account_id: apId, debit: gross, credit: 0, party_type: partyName ? partyType : null, party_name: partyName, particulars });
      if (netAmt > 0) lines.push({ account_id: purchAdjId, debit: 0, credit: netAmt, party_type: partyName ? partyType : null, party_name: partyName, particulars });
      if (vatAmt > 0) lines.push({ account_id: inputVatId, debit: 0, credit: vatAmt, party_type: partyName ? partyType : null, party_name: partyName, particulars: `Input VAT Adj — ${particulars}` });
    } else {
      // Supplier Credit Memo increases AP: Dr Purchases + Dr Input VAT, Cr AP
      if (netAmt > 0) lines.push({ account_id: purchAdjId, debit: netAmt, credit: 0, party_type: partyName ? partyType : null, party_name: partyName, particulars });
      if (vatAmt > 0) lines.push({ account_id: inputVatId, debit: vatAmt, credit: 0, party_type: partyName ? partyType : null, party_name: partyName, particulars: `Input VAT Adj — ${particulars}` });
      lines.push({ account_id: apId, debit: 0, credit: gross, party_type: partyName ? partyType : null, party_name: partyName, particulars });
    }
    return lines;
  }

  const arId = resolveDbAccountId('Accounts Receivable', accounts, '112000', ['Accounts Receivable']);
  const revAdjId = isCredit
    ? resolveDbAccountId('Sales Returns and Allowances', accounts, '419000', ['Sales Returns', 'Sales Discounts', 'Sales', 'Service Revenue'])
    : resolveDbAccountId('Sales', accounts, '410000', ['Sales', 'Service Revenue', 'Revenue']);
  const vatId = resolveDbAccountId('Output VAT', accounts, '212000', ['Output VAT', 'VAT Payable']);

  if (isCredit) {
    // Credit Memo reduces AR: Dr Sales Returns/Allowances + Dr Output VAT, Cr AR
    if (netAmt > 0) lines.push({ account_id: revAdjId, debit: netAmt, credit: 0, party_type: partyName ? partyType : null, party_name: partyName, particulars });
    if (vatAmt > 0) lines.push({ account_id: vatId, debit: vatAmt, credit: 0, party_type: partyName ? partyType : null, party_name: partyName, particulars: `Output VAT Adj — ${particulars}` });
    lines.push({ account_id: arId, debit: 0, credit: gross, party_type: partyName ? partyType : null, party_name: partyName, particulars });
  } else {
    // Debit Memo increases AR: Dr AR, Cr Revenue + Cr Output VAT
    lines.push({ account_id: arId, debit: gross, credit: 0, party_type: partyName ? partyType : null, party_name: partyName, particulars });
    if (netAmt > 0) lines.push({ account_id: revAdjId, debit: 0, credit: netAmt, party_type: partyName ? partyType : null, party_name: partyName, particulars });
    if (vatAmt > 0) lines.push({ account_id: vatId, debit: 0, credit: vatAmt, party_type: partyName ? partyType : null, party_name: partyName, particulars: `Output VAT Adj — ${particulars}` });
  }
  return lines;
}

/**
 * Invoke PostgreSQL `public.post_balanced_gl_batch(...)` so ΣDebits = ΣCredits and
 * accounting period locks are enforced atomically at the database layer.
 * Gracefully degrades ONLY when the SQL RPC has not been applied yet (42883).
 */
export async function postBalancedGlBatchToDb(
  supabaseClient: any,
  params: {
    clientId: string;
    sourceType: string;
    sourceId: string;
    postingDate: string;
    reference?: string | null;
    memo?: string | null;
    lines: DbGlPostingLine[];
  }
): Promise<{ batchId: string | null; skipped?: boolean }> {
  const cleanLines = (params.lines || []).filter(l => (l.debit > 0 && l.credit === 0) || (l.credit > 0 && l.debit === 0));
  if (cleanLines.length < 2) {
    return { batchId: null, skipped: true };
  }

  const totalDr = round2(cleanLines.reduce((s, l) => s + round2(l.debit), 0));
  const totalCr = round2(cleanLines.reduce((s, l) => s + round2(l.credit), 0));
  if (Math.abs(totalDr - totalCr) >= 0.01 || totalDr <= 0) {
    throw new Error(`Unbalanced GL batch blocked before DB post: Debits (₱${totalDr.toFixed(2)}) <> Credits (₱${totalCr.toFixed(2)})`);
  }

  const postingDate = normalizeIsoDate(params.postingDate) || getLocalTodayIso();
  const { data, error } = await supabaseClient.rpc('post_balanced_gl_batch', {
    p_client_id: params.clientId,
    p_source_type: params.sourceType,
    p_source_id: String(params.sourceId),
    p_posting_date: postingDate,
    p_reference: params.reference || null,
    p_memo: params.memo || null,
    p_lines: cleanLines,
  });

  if (error) {
    const msg = String(error?.message || '');
    const isMissingRpc = error?.code === '42883' || msg.includes('Could not find the function') || msg.includes('post_balanced_gl_batch');
    if (isMissingRpc && error?.code !== '23514' && error?.code !== '55000' && error?.code !== '42501') {
      console.warn('[GL Engine] post_balanced_gl_batch RPC not deployed yet; skipping DB GL batch write:', msg);
      return { batchId: null, skipped: true };
    }
    throw error;
  }

  return { batchId: data ? String(data) : null };
}
