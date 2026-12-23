import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Plus, Minus, Trash2, RefreshCcw, Edit2, ClipboardList, Check, X, Columns, Lock, ArrowUp, ArrowDown, Upload, MoreVertical, Printer, AlertTriangle, ShieldCheck, Search, Download, Eye, EyeOff, ChevronsUpDown, ChevronsDownUp } from 'lucide-react';
import { flattenCoaHierarchy } from '../lib/coaImport';
import { PageHeader } from './ui/PageHeader';
import { Combobox } from './ui/Combobox';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import { supabase } from '../lib/supabase';
import { CoaAccount } from '../types';
import { cn } from '../lib/utils';
import { balanceFor, getClientLegalDisplayName } from '../lib/accountingBalances';
import { printReportPage } from '../lib/reportPrint';
import { allCoaCategoryTitles, categoryAcceptsType, categoryTitleKey, findCategoryAccountId, getCoaCategoryNodes, getCoaCategoryOptions, type CoaCategoryOption } from '../lib/coaCategory';

import { DEFAULT_ACCOUNTS, DEFAULT_ACCOUNTS_ALPHA, getNormalSide, inferNormalSide, isNominalAccountType, getDefaultAccountsForIndustry, sortAccountsChronologically } from '../lib/journalDefaults';
export { DEFAULT_ACCOUNTS, DEFAULT_ACCOUNTS_ALPHA, getNormalSide };

const ACCOUNT_TYPES = ['Asset', 'Liabilities', 'Equity', 'Capital', 'Revenue', 'Costs', 'Expense', 'Other Income', 'Other Expense'];

// BIR taxpayer classification drives which ownership/equity account type is
// valid for the client's Chart of Accounts. Existing CAPOT profiles use
// `Individual` vs `Non-Individual`; sole-proprietor wording is also accepted
// so the rule continues to work if the profile value is expanded later.
function isIndividualTaxpayer(classification?: string, subClassification?: string): boolean {
  const value = String(classification || '').trim().toLowerCase();
  if (value === 'individual' || value.includes('sole proprietor') || value.includes('sole proprietorship')) {
    return true;
  }
  if (!value || value === 'auto') {
    const sub = String(subClassification || '').trim().toLowerCase();
    return sub === 'sole_proprietor' || sub === 'professional' || sub === 'mixed_income';
  }
  return false;
}

function ownershipAccountType(classification?: string, subClassification?: string): 'Equity' | 'Capital' {
  return isIndividualTaxpayer(classification, subClassification) ? 'Capital' : 'Equity';
}

function defaultAccountsFor(
  classification: string | undefined,
  format: 'numeric' | 'alphanumeric',
  industry?: import('../types').ClientIndustry,
  vatRegistrationType?: string | null
): CoaAccount[] {
  return getDefaultAccountsForIndustry(industry, format, {
    taxpayerClassification: classification,
    vatRegistrationType,
  });
}

// Smart Chart of Accounts import helpers.
// The uploader intentionally does not require headers. When headers are present,
// they are used; otherwise CAPOT infers the account title, account type, code and
// opening balance from the contents of each row.
function normalizeHeaderToken(value: any): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

const IMPORT_TITLE_ALIASES = [
  'accounttitle', 'accountname', 'account', 'acctname', 'accttitle', 'ledgeraccount',
  'ledgername', 'particular', 'particulars', 'description', 'accountdescription',
  'ledger'
];
const IMPORT_TYPE_ALIASES = [
  'accounttype', 'type', 'category', 'classification', 'accountclassification',
  'class', 'group'
];
const IMPORT_CODE_ALIASES = [
  'accountcode', 'acctcode', 'code', 'accountno', 'accountnumber', 'acctno',
  'accountid', 'ledgercode', 'glcode', 'glaccount'
];
const IMPORT_OPENING_ALIASES = [
  'openingbalance', 'previousyearbalance', 'prevyearbalance', 'previousbalance', 'openbalance', 'beginningbalance', 'opening', 'balance',
  'openingamount'
];
const IMPORT_LEVEL_ALIASES = [
  'accountlevel', 'level', 'accountclass', 'hierarchylevel', 'subaccount'
];
const IMPORT_POSTABLE_ALIASES = ['postable', 'ispostable', 'postingaccount', 'posting', 'detailaccount'];
const IMPORT_PARENT_ALIASES = ['parentcode', 'parentaccount', 'parentaccountcode', 'subaccountof', 'parent'];
const IMPORT_DEBIT_ALIASES = ['openingdebit', 'debitbalance'];
const IMPORT_CREDIT_ALIASES = ['openingcredit', 'creditbalance'];

const ACCOUNT_TYPE_LABELS: Array<{ label: string; type: string }> = [
  { label: 'asset', type: 'Asset' }, { label: 'assets', type: 'Asset' },
  { label: 'currentasset', type: 'Asset' }, { label: 'noncurrentasset', type: 'Asset' },
  { label: 'liability', type: 'Liabilities' }, { label: 'liabilities', type: 'Liabilities' },
  { label: 'currentliability', type: 'Liabilities' }, { label: 'noncurrentliability', type: 'Liabilities' },
  { label: 'equity', type: 'Equity' }, { label: 'ownersequity', type: 'Equity' },
  { label: 'capital', type: 'Capital' }, { label: 'income', type: 'Revenue' },
  { label: 'revenue', type: 'Revenue' }, { label: 'sales', type: 'Revenue' },
  { label: 'cost', type: 'Costs' }, { label: 'costs', type: 'Costs' },
  { label: 'costofsales', type: 'Costs' }, { label: 'cogs', type: 'Costs' },
  { label: 'expense', type: 'Expense' }, { label: 'expenses', type: 'Expense' },
  { label: 'otherincome', type: 'Other Income' }, { label: 'interestincome', type: 'Other Income' },
  { label: 'otherexpense', type: 'Other Expense' }, { label: 'otherexpenses', type: 'Other Expense' },
  { label: 'interestexpense', type: 'Other Expense' }, { label: 'financeexpense', type: 'Other Expense' },
];

const TYPE_BASE_CODE: Record<string, number> = {
  Asset: 100000,
  Liabilities: 200000,
  Equity: 300000,
  Capital: 300000,
  Revenue: 400000,
  Costs: 500000,
  Expense: 600000,
  'Other Income': 800000,
  // Other Expense shares the OTHER INCOME (EXPENSES) section header and code
  // range (8xxxxx) per the latest COA format — it is never a separate section.
  'Other Expense': 800000,
};

const TYPE_ALPHA_PREFIX: Record<string, string> = {
  Asset: 'AS', Liabilities: 'LI', Equity: 'EQ', Capital: 'EQ', Revenue: 'RE', Costs: 'CO', Expense: 'EX',
  'Other Income': 'OI', 'Other Expense': 'OE',
};

function normalizeUploadedType(raw: string): { type: string; inferred: boolean } {
  const t = normalizeHeaderToken(raw);
  if (!t) return { type: 'Expense', inferred: true };
  const exact = ACCOUNT_TYPE_LABELS.find(item => item.label === t);
  if (exact) return { type: exact.type, inferred: false };
  // More specific non-operating lines must be checked before the generic
  // income/expense fallbacks, otherwise "Interest Income" and "Interest
  // Expense" would be misclassified as Revenue / Expense.
  if (t.includes('interestincome') || (t.includes('other') && t.includes('income'))) return { type: 'Other Income', inferred: false };
  if (t.includes('interestexpense') || t.includes('financeexpense') || (t.includes('other') && t.includes('expense'))) return { type: 'Other Expense', inferred: false };
  if (t.includes('liabil')) return { type: 'Liabilities', inferred: false };
  if (t.includes('equity')) return { type: 'Equity', inferred: false };
  if (t.includes('capital')) return { type: 'Capital', inferred: false };
  if (t.includes('asset')) return { type: 'Asset', inferred: false };
  if (t.includes('revenue') || t.includes('income') || t === 'sales') return { type: 'Revenue', inferred: false };
  if (t.includes('cogs') || t.includes('costofsales') || t === 'cost' || t === 'costs') return { type: 'Costs', inferred: false };
  if (t.includes('expense')) return { type: 'Expense', inferred: false };
  return { type: raw.trim() ? raw.trim() : 'Expense', inferred: true };
}

/** Keeps the imported figure in the right field when an account's type changes (Income/Costs/Expense -> previousYearBalance). */
function moveBalanceForType(account: CoaAccount): CoaAccount {
  const next: CoaAccount = { ...account };
  const value = next.openingBalance ?? next.previousYearBalance;
  delete next.openingBalance;
  delete next.previousYearBalance;
  if (value !== undefined) {
    if (isNominalAccountType(next.type)) next.previousYearBalance = value;
    else next.openingBalance = value;
  }
  return next;
}

function parseOpeningBalanceValue(value: any): number | undefined {
  if (value === null || value === undefined) return undefined;
  const original = String(value).trim();
  if (!original) return undefined;
  const cleaned = original.replace(/[₱$€£¥]/g, '').replace(/\s/g, '').replace(/,/g, '');
  const negative = /^\(.*\)$/.test(cleaned);
  const numeric = cleaned.replace(/[()]/g, '').replace(/^\+/, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(numeric)) return undefined;
  const parsed = Number(numeric);
  if (!Number.isFinite(parsed)) return undefined;
  return negative ? -Math.abs(parsed) : parsed;
}

function looksLikeDate(value: any): boolean {
  const s = String(value ?? '').trim();
  return !!s && (/^\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}$/.test(s) || /^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(s));
}

function looksLikeAccountCode(value: any): boolean {
  const s = String(value ?? '').trim().replace(/[\s-]/g, '');
  if (!s || looksLikeDate(s)) return false;
  return /^\d{4,8}$/.test(s) || /^[A-Za-z]{1,4}\d{2,8}$/.test(s);
}

function inferAccountTypeFromTitle(title: string): string {
  const t = title.toLowerCase();
  // Check Asset contra & tax credit lines before generic withholding/depreciation patterns.
  if (/(accumulated\s+(depreciation|amortization|depletion|impairment)|allowance\s+for\s+(doubtful|credit\s+loss|bad\s+debt|impairment)|creditable\s+withholding|input\s+vat|prepaid\s+tax|deferred\s+input\s+vat)/i.test(t)) return 'Asset';
  if (/(payable|accrued|loan|note payable|mortgage|lease liability|withholding|vat payable|tax payable|sss payable|philhealth payable|pag[- ]?ibig payable|customer deposit|contract liabil)/i.test(t)) return 'Liabilities';
  if (/(capital|owner'?s? equity|share capital|retained earnings|partner'?s? capital|drawings?|owner'?s? withdrawal|dividend)/i.test(t)) return 'Equity';
  if (/(cost of (goods|sales)|cogs|direct (materials?|labor)|factory overhead|manufacturing overhead|subcontractor|project cost|job cost|purchases)/i.test(t)) return 'Costs';
  // Non-operating lines are classified into the dedicated Other Income /
  // Other Expense sections (per the latest COA format) before the generic
  // operating Expense / Revenue patterns below would catch them.
  if (/(interest expense|finance expense|finance cost|loss on|foreign exchange loss)/i.test(t)) return 'Other Expense';
  if (/(interest income|gain on|other income|foreign exchange gain|miscellaneous income)/i.test(t)) return 'Other Income';
  if (/(expense|salary|wages?|rent|utilities|electricity|water|telephone|internet|insurance|depreciation|amortization|repairs?|maintenance|advertising|marketing|professional fee|bank charge|tax expense|office supplies)/i.test(t)) return 'Expense';
  if (/(revenue|sales|income|service fee|service income|professional fees|consulting fee|rental income)/i.test(t)) return 'Revenue';
  if (/(cash|bank|receivable|inventory|inventories|supplies|prepaid|deposit|advance|equipment|property|plant|building|land|vehicle|computer|furniture|fixture|asset)/i.test(t)) return 'Asset';
  return 'Expense';
}

function scoreAccountTitle(value: any): number {
  const s = String(value ?? '').trim();
  if (!s || s.length < 2 || s.length > 100 || looksLikeDate(s)) return -100;
  if (parseOpeningBalanceValue(s) !== undefined || looksLikeAccountCode(s)) return -80;
  const normalized = normalizeHeaderToken(s);
  if (ACCOUNT_TYPE_LABELS.some(x => x.label === normalized) || /^(debit|credit|dr|cr)$/i.test(s)) return -80;
  let score = 2 + (/[A-Za-z]/.test(s) ? 2 : 0) + (/\s/.test(s) ? 1 : 0);
  const hints = ['cash','bank','receivable','inventory','supplies','prepaid','equipment','property','building','land','vehicle','payable','loan','capital','equity','retained','sales','revenue','income','cost','cogs','salary','wage','rent','utilities','insurance','depreciation','repairs','maintenance','advertising','professional fee','tax'];
  if (hints.some(h => s.toLowerCase().includes(h))) score += 4;
  if (isSummaryAccountTitle(s)) score -= 20;
  return score;
}

function isSummaryAccountTitle(value: string): boolean {
  const token = normalizeHeaderToken(value);
  const hierarchyHeaders = new Set([
    'assets', 'currentassets', 'noncurrentassets', 'liabilities', 'currentliabilities', 'noncurrentliabilities',
    'equity', 'capital', 'revenue', 'operatingexpenses', 'sellingexpenses', 'generaladministrativeexpenses',
    'otherincomeexpenses', 'costofrevenueservicebusinesstype', 'costofsalesretailbusinesstype',
    'costofgoodsmanufacturedandsoldmanufacturingbusinesstype', 'costoftcontracts',
    'costofcontractsconstructionfabricationcontractingbusinesstype'
  ]);
  return hierarchyHeaders.has(token) || /^(total|subtotal|grandtotal|netincome|netloss|grossprofit|grossloss|totalassets|totalliabilities|totalequity|totalrevenue|totalexpenses)/.test(token);
}

function inferHeaderIndex(headers: any[], aliases: string[]): number {
  const normalized = headers.map(normalizeHeaderToken);
  return normalized.findIndex(h => aliases.includes(h));
}

function detectHeaderRow(rawRows: any[][]): {
  headerRowIndex: number;
  headers: string[];
  titleIndex?: number;
  typeIndex?: number;
  codeIndex?: number;
  openingIndex?: number;
  levelIndex?: number;
  debitIndex?: number;
  creditIndex?: number;
} {
  const scanCount = Math.min(rawRows.length, 8);
  let best = { headerRowIndex: -1, headers: [] as string[], score: -1 };
  for (let i = 0; i < scanCount; i++) {
    const headers = (rawRows[i] || []).map(v => String(v ?? '').trim());
    let score = 0;
    if (inferHeaderIndex(headers, IMPORT_TITLE_ALIASES) >= 0) score += 4;
    if (inferHeaderIndex(headers, IMPORT_TYPE_ALIASES) >= 0) score += 3;
    if (inferHeaderIndex(headers, IMPORT_CODE_ALIASES) >= 0) score += 2;
    if (inferHeaderIndex(headers, IMPORT_OPENING_ALIASES) >= 0) score += 2;
    if (inferHeaderIndex(headers, IMPORT_DEBIT_ALIASES) >= 0) score += 1;
    if (inferHeaderIndex(headers, IMPORT_CREDIT_ALIASES) >= 0) score += 1;
    if (inferHeaderIndex(headers, IMPORT_LEVEL_ALIASES) >= 0) score += 1;
    if (score > best.score) best = { headerRowIndex: i, headers, score };
  }
  if (best.score < 2) return { headerRowIndex: -1, headers: [] };
  return {
    headerRowIndex: best.headerRowIndex, headers: best.headers,
    titleIndex: inferHeaderIndex(best.headers, IMPORT_TITLE_ALIASES),
    typeIndex: inferHeaderIndex(best.headers, IMPORT_TYPE_ALIASES),
    codeIndex: inferHeaderIndex(best.headers, IMPORT_CODE_ALIASES),
    openingIndex: inferHeaderIndex(best.headers, IMPORT_OPENING_ALIASES),
    levelIndex: inferHeaderIndex(best.headers, IMPORT_LEVEL_ALIASES),
    debitIndex: inferHeaderIndex(best.headers, IMPORT_DEBIT_ALIASES),
    creditIndex: inferHeaderIndex(best.headers, IMPORT_CREDIT_ALIASES),
  };
}

function recodeImportedReviewAccounts(
  reviewAccounts: CoaAccount[],
  format: 'numeric' | 'alphanumeric',
  occupiedAccounts: CoaAccount[] = [],
  preserveAllCodes = false,
  preservedIds?: Set<string>
): CoaAccount[] {
  const typeOrder = ['Asset', 'Liabilities', 'Equity', 'Capital', 'Revenue', 'Costs', 'Expense', 'Other Income', 'Other Expense'];
  const rank = (type: string) => {
    const index = typeOrder.indexOf(type);
    return index >= 0 ? index : typeOrder.length;
  };

  // Normalize review types to the supported account classes before assigning
  // codes. This keeps imported/reviewed accounts compatible with the existing
  // COA while still allowing Equity/Capital to remain distinct labels.
  const normalized = reviewAccounts.map(account => {
    const typeInfo = normalizeUploadedType(account.type);
    return {
      ...account,
      type: typeInfo.type,
      normalSide: account.normalSide || inferNormalSide(typeInfo.type, account.name),
    };
  });

  // The review editor works in accounting order: Assets, Liabilities,
  // Equity/Capital, Revenue, Costs, then Expenses. Within each section, the
  // user's review order is preserved. Changing a type moves the account into
  // that section; the code is then regenerated automatically.
  const grouped = new Map<string, CoaAccount[]>();
  normalized.forEach(account => {
    const list = grouped.get(account.type) || [];
    list.push(account);
    grouped.set(account.type, list);
  });
  const ordered: CoaAccount[] = typeOrder
    .flatMap(type => grouped.get(type) || [])
    .concat(
      Array.from(grouped.entries())
        .filter(([type]) => !typeOrder.includes(type))
        .flatMap(([, list]) => list)
    );

  const usedIds = new Set<string>(occupiedAccounts.map(a => String(a.id).toUpperCase()));
  const nextByBase = new Map<number, number>();

  const takeNumericCode = (type: string): string => {
    const base = TYPE_BASE_CODE[type] ?? 900000;
    let next = nextByBase.get(base) ?? (base + 10);
    while (next <= base + 9990 && usedIds.has(String(next).padStart(6, '0'))) next += 10;
    const code = String(Math.min(next, 999999)).padStart(6, '0');
    nextByBase.set(base, next + 10);
    usedIds.add(code);
    return code;
  };

  // Numeric format: a postable account's code sits under its hierarchy parent in steps of 10,
  // e.g. 510010, 510020, 510030, ... (falling back to step 1 only if all ten-slots are taken
  // or when numbering sub-accounts under a 10-step parent).
  const takeCodeUnderParent = (parentId?: string): string | null => {
    if (!parentId || !/^\d{6}$/.test(parentId)) return null;
    const parentNumber = Number(parentId);
    let unit = 1;
    while (unit < 100000 && parentNumber % (unit * 10) === 0) unit *= 10;
    for (let step = Math.min(unit / 10, 10); step >= 1; step /= 10) {
      const maxSlot = Math.max(9, Math.min(999, Math.floor(unit / step) - 1));
      for (let i = 1; i <= maxSlot; i++) {
        const code = String(parentNumber + step * i).padStart(6, '0');
        if (!usedIds.has(code)) { usedIds.add(code); return code; }
      }
    }
    return null;
  };

  const nextAlphaByPrefix = new Map<string, number>();
  const takeAlphaCode = (type: string): string => {
    const prefix = TYPE_ALPHA_PREFIX[type] || 'GN';
    let next = nextAlphaByPrefix.get(prefix) ?? 1;
    let code = `${prefix}${String(next).padStart(4, '0')}`;
    while (usedIds.has(code)) {
      next += 1;
      code = `${prefix}${String(next).padStart(4, '0')}`;
    }
    nextAlphaByPrefix.set(prefix, next + 1);
    usedIds.add(code);
    return code;
  };

  // Pre-reserve any codes that must be retained verbatim (e.g. user-edited or
  // reviewed codes) so auto-generated codes for other rows never steal them.
  const reservedPreserved = new Set<string>();
  for (const account of ordered) {
    const existingId = String(account.id || '').trim();
    const key = existingId.toUpperCase();
    if (existingId && (preserveAllCodes || preservedIds?.has(existingId)) && !usedIds.has(key) && !reservedPreserved.has(key)) {
      reservedPreserved.add(key);
      usedIds.add(key);
    }
  }

  // Generate a source-id -> new-id map first so parentId references can be
  // updated in the same pass.
  const idMap = new Map<string, string>();
  const claimedPreserved = new Set<string>();
  const resultWithIds = ordered.map(account => {
    const existingId = String(account.id || '').trim();
    const key = existingId.toUpperCase();
    const resolvedParentForCode = account.parentId ? (idMap.get(String(account.parentId)) || account.parentId) : undefined;
    let newId: string;
    if (existingId && reservedPreserved.has(key) && !claimedPreserved.has(key)) {
      claimedPreserved.add(key);
      newId = existingId;
    } else {
      newId = format === 'numeric'
        ? (takeCodeUnderParent(resolvedParentForCode) ?? takeNumericCode(account.type))
        : takeAlphaCode(account.type);
    }
    idMap.set(String(account.id), newId);
    return { ...account, id: newId };
  });

  return resultWithIds.map(account => ({
    ...account,
    parentId: account.parentId ? (idMap.get(String(account.parentId)) || account.parentId) : undefined,
  }));
}

interface HierarchyRecodeResult {
  /** Postable accounts with regenerated codes, ordered by the default hierarchy sequence.
   *  `parentId` is intentionally left as the ORIGINAL fixed hierarchy id so review state
   *  stays consistent across edits; remap it through `hierarchyIdMap` before saving. */
  postable: CoaAccount[];
  /** Used hierarchy group accounts (1st / 2nd / 3rd), renumbered so unused groups leave no gaps. */
  hierarchy: CoaAccount[];
  /** original fixed hierarchy id -> renumbered id */
  hierarchyIdMap: Map<string, string>;
}

/**
 * Recode uploaded postable accounts after the user picks a 2nd / 3rd hierarchy level.
 * Two things happen automatically (numeric format):
 *  1. SEQUENCE REARRANGE — accounts are ordered by the default hierarchy path
 *     (1st > 2nd > 3rd in COA-CATEGORY.txt order), not merely by account type.
 *  2. CODE ADJUSTMENT — 2nd / 3rd hierarchy groups that are NOT APPLICABLE (no account
 *     uses them) are skipped; the remaining applicable groups are renumbered sequentially
 *     under their parent (steps of 10000 for 2nd level, 1000 for 3rd level), so no gaps
 *     remain; postable accounts are then coded under the renumbered parent.
 * Alphanumeric format keeps its mnemonic group codes; only the sequence is reordered.
 */
function recodeReviewWithHierarchy(
  reviewAccounts: CoaAccount[],
  fixedAccounts: CoaAccount[],
  format: 'numeric' | 'alphanumeric',
  categoryOptions: CoaCategoryOption[],
  preserveAllCodes = false,
  preservedIds?: Set<string>
): HierarchyRecodeResult {
  const normalized = reviewAccounts.map(account => {
    const typeInfo = normalizeUploadedType(account.type);
    return { ...account, type: typeInfo.type, normalSide: account.normalSide || inferNormalSide(typeInfo.type, account.name) };
  });

  const optionById = new Map(categoryOptions.map(o => [String(o.id), o]));
  const fixedById = new Map(fixedAccounts.map(a => [String(a.id), a]));
  const reviewById = new Map(normalized.map(a => [String(a.id), a]));

  // Resolve the hierarchy category option even when an account is a contra sub-account
  // of another postable review account (e.g. Accumulated Depreciation under Machinery).
  const resolveCategoryOption = (account: CoaAccount): CoaCategoryOption | undefined => {
    let pid = account.parentId ? String(account.parentId) : undefined;
    for (let guard = 0; pid && guard < 6; guard++) {
      const opt = optionById.get(pid);
      if (opt) return opt;
      const parentReview = reviewById.get(pid);
      pid = parentReview?.parentId ? String(parentReview.parentId) : undefined;
    }
    return undefined;
  };

  // Index of each option in the default-format ordered list = its sort key.
  const optionIndex = (opt: CoaCategoryOption | undefined, parentId?: string): number => {
    if (opt) return categoryOptions.indexOf(opt);
    // Parent not resolvable to a category node (rare fallback): sort to the end of its section.
    return parentId ? categoryOptions.length + 1 : categoryOptions.length;
  };

  const parentOptionOf = (opt: CoaCategoryOption): CoaCategoryOption | undefined => {
    const idx = categoryOptions.indexOf(opt);
    for (let i = idx - 1; i >= 0; i--) if (categoryOptions[i].depth < opt.depth) return categoryOptions[i];
    return undefined;
  };

  // Sort top-level review accounts by default hierarchy sequence, then keep any sub-account
  // (e.g. Accumulated Depreciation - <PPE>) immediately underneath its parent PPE account.
  const subAccountsByParent = new Map<string, CoaAccount[]>();
  const topReviewRows: Array<{ account: CoaAccount; opt: CoaCategoryOption | undefined; inputIndex: number }> = [];
  normalized.forEach((account, inputIndex) => {
    if (account.parentId && reviewById.has(String(account.parentId)) && String(account.parentId) !== String(account.id)) {
      const list = subAccountsByParent.get(String(account.parentId)) || [];
      list.push(account);
      subAccountsByParent.set(String(account.parentId), list);
    } else {
      topReviewRows.push({ account, opt: resolveCategoryOption(account), inputIndex });
    }
  });
  topReviewRows.sort((a, b) => {
    const ai = optionIndex(a.opt, a.account.parentId);
    const bi = optionIndex(b.opt, b.account.parentId);
    return ai !== bi ? ai - bi : a.inputIndex - b.inputIndex;
  });
  const sorted: Array<{ account: CoaAccount; opt: CoaCategoryOption | undefined; inputIndex: number }> = [];
  const visitedReview = new Set<string>();
  const appendWithSubs = (account: CoaAccount, opt: CoaCategoryOption | undefined, inputIndex: number) => {
    const id = String(account.id);
    if (visitedReview.has(id)) return;
    visitedReview.add(id);
    sorted.push({ account, opt, inputIndex });
    const subs = subAccountsByParent.get(id) || [];
    for (const sub of subs) {
      appendWithSubs(sub, opt, inputIndex);
    }
  };
  for (const row of topReviewRows) {
    appendWithSubs(row.account, row.opt, row.inputIndex);
  }
  // Keep any accounts trapped in a cycle from being silently dropped.
  normalized.forEach((acc, inputIndex) => {
    if (!visitedReview.has(String(acc.id))) {
      appendWithSubs(acc, resolveCategoryOption(acc), inputIndex);
    }
  });

  if (format !== 'numeric') {
    // Alphanumeric: keep used fixed hierarchy group nodes so Override never strips 1st/2nd/3rd headers.
    const usedAlphaIds = new Set<string>();
    for (const { opt } of sorted) {
      if (!opt) continue;
      usedAlphaIds.add(String(opt.id));
      let parent = parentOptionOf(opt);
      while (parent) { usedAlphaIds.add(String(parent.id)); parent = parentOptionOf(parent); }
    }
    const alphaHierarchy = categoryOptions
      .filter(o => usedAlphaIds.has(String(o.id)))
      .map(o => fixedById.get(String(o.id)))
      .filter((a): a is CoaAccount => Boolean(a));
    const alphaHierarchyIdMap = new Map<string, string>(alphaHierarchy.map(a => [String(a.id), String(a.id)]));
    const recoded = recodeImportedReviewAccounts(
      sorted.map(s => s.account),
      format,
      alphaHierarchy.length ? alphaHierarchy : fixedAccounts,
      preserveAllCodes,
      preservedIds
    );
    return { postable: recoded, hierarchy: alphaHierarchy, hierarchyIdMap: alphaHierarchyIdMap };
  }

  // --- Numeric: renumber used 2nd / 3rd hierarchy groups, closing gaps left by not-applicable groups. ---
  const usedOriginalIds = new Set<string>();
  for (const { opt } of sorted) {
    if (!opt) continue;
    usedOriginalIds.add(String(opt.id));
    let parent = parentOptionOf(opt);
    while (parent) { usedOriginalIds.add(String(parent.id)); parent = parentOptionOf(parent); }
  }
  const usedOptions = categoryOptions.filter(o => usedOriginalIds.has(String(o.id)));

  const hierarchyIdMap = new Map<string, string>();
  // 1st level (depth 0, statement section) keeps its fixed type-based code.
  for (const opt of usedOptions.filter(o => o.depth === 0)) {
    const fixed = fixedById.get(String(opt.id));
    const code = fixed && /^\d{6}$/.test(String(fixed.id)) ? String(fixed.id) : String(TYPE_BASE_CODE[opt.type] ?? 900000).padStart(6, '0');
    hierarchyIdMap.set(String(opt.id), code);
  }
  // 2nd level (depth 1): sequential under each 1st section, step 10000 (capped within section).
  for (const d0 of usedOptions.filter(o => o.depth === 0)) {
    const children = usedOptions.filter(o => o.depth === 1 && parentOptionOf(o) === d0);
    const base = Number(hierarchyIdMap.get(String(d0.id)));
    children.forEach((child, i) => {
      const codeNum = i < 9 ? base + 10000 * (i + 1) : base + 90000 + 1000 * (i - 8);
      hierarchyIdMap.set(String(child.id), String(Math.min(codeNum, base + 99000)).padStart(6, '0'));
    });
  }
  // 3rd level (depth 2): sequential under each 2nd level, step 1000 (capped within depth-1 block).
  for (const d1 of usedOptions.filter(o => o.depth === 1)) {
    const children = usedOptions.filter(o => o.depth === 2 && parentOptionOf(o) === d1);
    const baseCode = hierarchyIdMap.get(String(d1.id));
    if (!baseCode) continue;
    const base = Number(baseCode);
    children.forEach((child, i) => {
      const codeNum = i < 9 ? base + 1000 * (i + 1) : base + 9000 + 100 * (i - 8);
      hierarchyIdMap.set(String(child.id), String(Math.min(codeNum, base + 9900)).padStart(6, '0'));
    });
  }

  // Build the renumbered hierarchy accounts (copy fields from the fixed chart, remap id + parentId).
  const hierarchy: CoaAccount[] = [];
  for (const opt of usedOptions) {
    const fixed = fixedById.get(String(opt.id));
    if (!fixed) continue;
    const newId = hierarchyIdMap.get(String(opt.id)) || String(fixed.id);
    const parentOpt = parentOptionOf(opt);
    const newParentId = parentOpt ? (hierarchyIdMap.get(String(parentOpt.id)) || String(parentOpt.id)) : undefined;
    hierarchy.push({ ...fixed, id: newId, ...(newParentId ? { parentId: newParentId } : { parentId: undefined }) });
  }

  // Assign postable codes under the renumbered parent by tens (step 10, then 1).
  const usedIds = new Set<string>(hierarchy.map(a => String(a.id)));
  const takeCodeUnder = (parentCode: string, type: string): string => {
    if (/^\d{6}$/.test(parentCode)) {
      const parentNumber = Number(parentCode);
      let unit = 1;
      while (unit < 100000 && parentNumber % (unit * 10) === 0) unit *= 10;
      for (let step = Math.min(unit / 10, 10); step >= 1; step /= 10) {
        const maxSlot = Math.max(9, Math.min(999, Math.floor(unit / step) - 1));
        for (let i = 1; i <= maxSlot; i++) {
          const code = String(parentNumber + step * i).padStart(6, '0');
          if (!usedIds.has(code)) { usedIds.add(code); return code; }
        }
      }
    }
    // Fallback: type-based base code by tens.
    const base = TYPE_BASE_CODE[type] ?? 900000;
    let next = base + 10;
    while (usedIds.has(String(next).padStart(6, '0'))) next += 10;
    const code = String(Math.min(next, 999999)).padStart(6, '0');
    usedIds.add(code);
    return code;
  };

  // Pre-reserve codes that must be retained verbatim so auto-assigned codes never collide with them.
  const reservedPreserved = new Set<string>();
  for (const { account } of sorted) {
    const oldId = String(account.id || '').trim();
    if (oldId && (preserveAllCodes || preservedIds?.has(oldId)) && !usedIds.has(oldId) && !reservedPreserved.has(oldId)) {
      reservedPreserved.add(oldId);
      usedIds.add(oldId);
    }
  }

  const reviewIdMap = new Map<string, string>();
  const claimedPreserved = new Set<string>();
  const postable = sorted.map(({ account }) => {
    const oldId = String(account.id || '').trim();
    const isSubOfReview = Boolean(account.parentId && reviewIdMap.has(String(account.parentId)));
    const renumberedParent = account.parentId
      ? (reviewIdMap.get(String(account.parentId)) || hierarchyIdMap.get(String(account.parentId)))
      : undefined;
    const parentForCode = renumberedParent || (account.parentId ? String(account.parentId) : String(TYPE_BASE_CODE[account.type] ?? 900000).padStart(6, '0'));
    let newId: string;
    if (oldId && reservedPreserved.has(oldId) && !claimedPreserved.has(oldId)) {
      claimedPreserved.add(oldId);
      newId = oldId;
    } else {
      newId = takeCodeUnder(parentForCode, account.type);
    }
    reviewIdMap.set(oldId, newId);
    // Keep original fixed hierarchy parentId for review-state consistency (remap on save via hierarchyIdMap),
    // but remap sub-account parentId to its parent postable account's newly assigned code.
    return {
      ...account,
      id: newId,
      parentId: isSubOfReview ? renumberedParent : account.parentId,
    };
  });

  return { postable, hierarchy, hierarchyIdMap };
}

function normalizeImportedAccountCode(raw: any, type: string, usedIds: Set<string>, format: 'numeric' | 'alphanumeric'): { id: string; generated: boolean } {
  const source = String(raw ?? '').trim();
  const compact = source.replace(/[\s_-]/g, '');
  const isNumeric = /^\d+$/.test(compact);
  if (source) {
    if (format === 'numeric' && isNumeric && compact.length === 6) {
      const candidate = compact;
      if (!usedIds.has(candidate)) return { id: candidate, generated: false };
    }
    if (/^[A-Za-z0-9]{6}$/.test(compact)) {
      const candidate = compact.toUpperCase();
      if (!usedIds.has(candidate)) return { id: candidate, generated: false };
    }
  }
  const base = TYPE_BASE_CODE[type] ?? 900000;
  if (format === 'numeric') {
    for (let i = 1; i <= 9999; i++) {
      const candidate = String(base + i * 10).slice(-6).padStart(6, '0');
      if (!usedIds.has(candidate)) return { id: candidate, generated: true };
    }
  } else {
    const prefix = TYPE_ALPHA_PREFIX[type] || 'GN';
    for (let i = 1; i <= 9999; i++) {
      const candidate = `${prefix}${String(i).padStart(4, '0')}`;
      if (!usedIds.has(candidate)) return { id: candidate, generated: true };
    }
  }
  return { id: `GN${String(Date.now()).slice(-4)}`, generated: true };
}

type SmartCoaImportResult = {
  accounts: CoaAccount[];
  skipped: number;
  warnings: string[];
  detectedMode: 'headers' | 'headerless';
  detectedColumns: string[];
  generatedCodes: number;
  inferredTypes: number;
  detectedOpeningBalances: number;
};

function smartImportAccounts(
  rawRows: any[][],
  coaColumns: Array<{ id: string; name: string; isSystem: boolean }>,
  format: 'numeric' | 'alphanumeric',
  baseAccounts: CoaAccount[]
): SmartCoaImportResult {
  const headerInfo = detectHeaderRow(rawRows);
  const headered = headerInfo.headerRowIndex >= 0;
  const headers = headered ? headerInfo.headers : [];
  const rows = headered ? rawRows.slice(headerInfo.headerRowIndex + 1) : rawRows;
  const usedIds = new Set<string>(baseAccounts.map(a => String(a.id)));
  const newAccounts: CoaAccount[] = [];
  const rawCodeToId = new Map<string, string>();
  const warnings: string[] = [];
  let skipped = 0, generatedCodes = 0, inferredTypes = 0, detectedOpeningBalances = 0;
  let currentMainId: string | undefined;
  const hierarchyStack: Array<{ depth: number; id: string }> = [];
  const postableIndex = headered ? headers.findIndex(h => IMPORT_POSTABLE_ALIASES.includes(normalizeHeaderToken(h))) : -1;
  const parentIndex = headered ? headers.findIndex(h => IMPORT_PARENT_ALIASES.includes(normalizeHeaderToken(h))) : -1;

  const customColumnIndexes = new Map<string, number>();
  if (headered) {
    coaColumns.filter(col => !['id', 'name', 'type'].includes(col.id)).forEach(col => {
      const aliases = new Set([normalizeHeaderToken(col.name), normalizeHeaderToken(col.id)]);
      if (col.id === 'normalSide') { aliases.add('normalentry'); aliases.add('normalside'); aliases.add('entry'); }
      const idx = headers.findIndex(h => aliases.has(normalizeHeaderToken(h)));
      if (idx >= 0) customColumnIndexes.set(col.id, idx);
    });
  }

  const extractCell = (row: any[], index?: number) => index === undefined || index < 0 ? '' : String(row[index] ?? '').trim();

  rows.forEach((row, rowOffset) => {
    const cells = Array.isArray(row) ? row : Object.values(row || {});
    if (!cells.some(cell => String(cell ?? '').trim() !== '')) return;

    let title = '', rawType = '', rawCode = '', openingRaw: any = undefined, levelRaw = '';
    let titleIndex = -1;

    if (headered) {
      titleIndex = headerInfo.titleIndex ?? -1;
      title = extractCell(cells, titleIndex);
      rawType = extractCell(cells, headerInfo.typeIndex);
      rawCode = extractCell(cells, headerInfo.codeIndex);
      levelRaw = extractCell(cells, headerInfo.levelIndex);
      if (headerInfo.openingIndex !== undefined && headerInfo.openingIndex >= 0) openingRaw = cells[headerInfo.openingIndex];
      if ((openingRaw === undefined || String(openingRaw).trim() === '') && headered) {
        const prevYrIdx = headers.findIndex((h, idx) => idx !== headerInfo.openingIndex && ['previousyearbalance', 'prevyearbalance', 'previousbalance'].includes(normalizeHeaderToken(h)));
        if (prevYrIdx >= 0 && String(cells[prevYrIdx] ?? '').trim() !== '') {
          openingRaw = cells[prevYrIdx];
        }
      }
      if (titleIndex < 0) {
        let bestScore = -Infinity;
        cells.forEach((cell, idx) => {
          const score = scoreAccountTitle(cell);
          if (score > bestScore) { bestScore = score; titleIndex = idx; title = String(cell ?? '').trim(); }
        });
      }
    } else {
      let bestScore = -Infinity;
      cells.forEach((cell, idx) => {
        const score = scoreAccountTitle(cell);
        if (score > bestScore) { bestScore = score; titleIndex = idx; }
      });
      if (titleIndex >= 0) title = String(cells[titleIndex] ?? '').trim();
    }

    const decoratedRaw = String(title ?? '').replace(/\u00a0/g, ' ');
    const indentMatch = decoratedRaw.match(/^\s*/);
    const indentDepth = Math.floor((indentMatch?.[0].length || 0) / 2);
    const decoratedIndented = indentDepth > 0 || /^\s*(?:↳|->|=>|›|»|└|├|─|•|·)/.test(decoratedRaw);
    const postableRaw = postableIndex >= 0 ? normalizeHeaderToken(cells[postableIndex]) : '';
    // Only skip rows explicitly marked non-postable; blank cells default to postable.
    if (postableIndex >= 0 && postableRaw && !/^(yes|true|1|postable|detail)$/.test(postableRaw)) { skipped++; return; }
    title = decoratedRaw.trim().replace(/^(?:↳|->|=>|›|»|└|├|─|•|·)+\s*/, '').replace(/^\d+(?:\.\d+)*\s*[-.)]\s*/, '').trim();
    if (!title || isSummaryAccountTitle(title)) { skipped++; return; }

    if (!rawType) {
      for (let i = 0; i < cells.length; i++) {
        if (i === titleIndex) continue;
        const normalized = normalizeHeaderToken(cells[i]);
        const match = ACCOUNT_TYPE_LABELS.find(item => item.label === normalized);
        if (match) { rawType = String(cells[i]); break; }
      }
    }
    const typeInfo = rawType ? normalizeUploadedType(rawType) : { type: inferAccountTypeFromTitle(title), inferred: true };
    if (typeInfo.inferred) inferredTypes++;

    let rawCodeIdx = headered ? (headerInfo.codeIndex ?? -1) : -1;
    if (!rawCode) {
      for (let i = 0; i < cells.length; i++) {
        if (i === titleIndex) continue;
        const value = String(cells[i] ?? '').trim();
        // Treat 4–8 digit pure integer codes (no currency symbol, commas, or decimals) or alphanumeric codes as account codes.
        const looksPureCode = /^\d{4,8}$/.test(value) && i < titleIndex;
        if (value && looksLikeAccountCode(value) && (parseOpeningBalanceValue(value) === undefined || looksPureCode)) {
          rawCode = value;
          rawCodeIdx = i;
          break;
        }
      }
    }

    const inferredNormal = inferNormalSide(typeInfo.type, title);
    if ((openingRaw === undefined || String(openingRaw).trim() === '') && headered && ((headerInfo.debitIndex !== undefined && headerInfo.debitIndex >= 0) || (headerInfo.creditIndex !== undefined && headerInfo.creditIndex >= 0))) {
      const drCell = headerInfo.debitIndex !== undefined && headerInfo.debitIndex >= 0 ? cells[headerInfo.debitIndex] : '';
      const crCell = headerInfo.creditIndex !== undefined && headerInfo.creditIndex >= 0 ? cells[headerInfo.creditIndex] : '';
      const debit = parseOpeningBalanceValue(drCell) || 0;
      const credit = parseOpeningBalanceValue(crCell) || 0;
      if (debit !== 0 || credit !== 0 || String(drCell ?? '').trim() === '0' || String(crCell ?? '').trim() === '0') {
        const netDrCr = debit - credit;
        // Credit-normal accounts (Liabilities, Equity, Revenue, Contra-Assets) store a credit opening as a positive number.
        openingRaw = String(inferredNormal === 'credit' ? -netDrCr : netDrCr);
      }
    }

    if ((openingRaw === undefined || String(openingRaw).trim() === '') && !headered) {
      const numericCandidates: Array<{ idx: number; value: number }> = [];
      cells.forEach((cell, idx) => {
        if (idx === titleIndex || idx === rawCodeIdx) return;
        const value = String(cell ?? '').trim();
        if (!value || (rawCode && value === rawCode) || looksLikeDate(value)) return;
        const parsed = parseOpeningBalanceValue(value);
        if (parsed !== undefined) numericCandidates.push({ idx, value: parsed });
      });
      if (numericCandidates.length > 0) {
        const selected = numericCandidates[numericCandidates.length - 1];
        openingRaw = cells[selected.idx];
      }
    }

    const openingBalance = parseOpeningBalanceValue(openingRaw);
    if (openingBalance !== undefined) detectedOpeningBalances++;
    const codeResult = normalizeImportedAccountCode(rawCode, typeInfo.type, usedIds, format);
    const id = codeResult.id;
    if (codeResult.generated) generatedCodes++;
    usedIds.add(id);
    if (rawCode) rawCodeToId.set(normalizeHeaderToken(rawCode), id);

    const matchedValues: Record<string, any> = {};
    customColumnIndexes.forEach((idx, colId) => {
      const rawValue = String(cells[idx] ?? '').trim();
      if (!rawValue) return;
      if (colId === 'normalSide') {
        const normal = rawValue.toLowerCase();
        if (normal === 'debit' || normal === 'credit') matchedValues.normalSide = normal;
      } else matchedValues[colId] = rawValue;
    });

    const account: CoaAccount = {
      id, name: title, type: typeInfo.type, normalSide: inferredNormal,
      // Income / Costs / Expense accounts take a Previous Year Balance; it is never an opening balance.
      ...(openingBalance !== undefined
        ? (isNominalAccountType(typeInfo.type) ? { previousYearBalance: openingBalance } : { openingBalance })
        : {}),
      ...matchedValues,
    };

    const level = normalizeHeaderToken(levelRaw);
    const explicitSub = /subaccount|child|detail/.test(level);
    const explicitParent = parentIndex >= 0 ? extractCell(cells, parentIndex) : '';
    if (explicitParent) account.parentId = explicitParent;
    else if ((decoratedIndented || explicitSub) && currentMainId) {
      const depth = Math.max(1, indentDepth);
      while (hierarchyStack.length && hierarchyStack[hierarchyStack.length - 1].depth >= depth) hierarchyStack.pop();
      account.parentId = hierarchyStack[hierarchyStack.length - 1]?.id || currentMainId;
      hierarchyStack.push({ depth, id });
    } else {
      currentMainId = id;
      hierarchyStack.length = 0;
      hierarchyStack.push({ depth: 0, id });
    }

    newAccounts.push(account);
    if (typeInfo.inferred || codeResult.generated || openingBalance !== undefined) {
      warnings.push(`Row ${headered ? headerInfo.headerRowIndex + rowOffset + 2 : rowOffset + 1}: ${[
        typeInfo.inferred ? `type inferred as ${typeInfo.type}` : '',
        codeResult.generated ? 'code generated' : '',
        openingBalance !== undefined ? `${isNominalAccountType(typeInfo.type) ? 'previous year balance' : 'opening balance'} ${openingBalance.toLocaleString('en-PH')}` : '',
      ].filter(Boolean).join(', ')}`);
    }
  });

  // Resolve explicit parent references (codes or account titles) to actual account IDs.
  const parentLookup = new Map<string, string>();
  rawCodeToId.forEach((mappedId, rawKey) => parentLookup.set(rawKey, mappedId));
  [...baseAccounts, ...newAccounts].forEach(a => { parentLookup.set(normalizeHeaderToken(a.id), a.id); parentLookup.set(normalizeHeaderToken(a.name), a.id); });
  newAccounts.forEach(a => {
    if (!a.parentId) return;
    const resolved = parentLookup.get(normalizeHeaderToken(a.parentId));
    if (resolved) a.parentId = resolved;
    else delete a.parentId;
  });

  const detectedColumns: string[] = [];
  if (headered) {
    if (headerInfo.titleIndex !== undefined && headerInfo.titleIndex >= 0) detectedColumns.push(`Account Title: ${headers[headerInfo.titleIndex]}`);
    if (headerInfo.typeIndex !== undefined && headerInfo.typeIndex >= 0) detectedColumns.push(`Account Type: ${headers[headerInfo.typeIndex]}`);
    if (headerInfo.codeIndex !== undefined && headerInfo.codeIndex >= 0) detectedColumns.push(`Account Code: ${headers[headerInfo.codeIndex]}`);
    if (headerInfo.openingIndex !== undefined && headerInfo.openingIndex >= 0) detectedColumns.push(`Opening Balance: ${headers[headerInfo.openingIndex]}`);
    if ((headerInfo.openingIndex === undefined || headerInfo.openingIndex < 0) && headerInfo.debitIndex !== undefined && headerInfo.debitIndex >= 0) detectedColumns.push(`Opening Debit: ${headers[headerInfo.debitIndex]}`);
    if ((headerInfo.openingIndex === undefined || headerInfo.openingIndex < 0) && headerInfo.creditIndex !== undefined && headerInfo.creditIndex >= 0) detectedColumns.push(`Opening Credit: ${headers[headerInfo.creditIndex]}`);
  } else detectedColumns.push('No headings required — fields inferred from row contents');

  return {
    accounts: newAccounts, skipped, warnings: warnings.slice(0, 25),
    detectedMode: headered ? 'headers' : 'headerless', detectedColumns,
    generatedCodes, inferredTypes, detectedOpeningBalances,
  };
}

// Shifts an entire account-code sequence forward by one position when a new
// account is inserted at an already-used code. For example, inserting at 2001
// changes 2001 -> 2002, 2002 -> 2003, 2003 -> 2004, and so on. Parent references
// are updated using the same old-code -> new-code mapping so the hierarchy stays intact.
// Legacy helper retained for edit-account collision handling. New-account insertion
// uses shiftAccountsForInsertion above so the entire following sequence moves together.
export function nextAvailableCode(code: string, usedIds: string[]): string {
  const used = new Set(usedIds);
  const match = code.match(/^(.*?)(\d+)$/);
  if (match) {
    const prefix = match[1];
    const digits = match[2];
    const width = digits.length;
    let num = parseInt(digits, 10);
    let candidate: string;
    do {
      num += 1;
      candidate = `${prefix}${String(num).padStart(width, '0')}`;
    } while (used.has(candidate));
    return candidate;
  }
  let n = 1;
  let candidate = `${code}-${n}`;
  while (used.has(candidate)) {
    n += 1;
    candidate = `${code}-${n}`;
  }
  return candidate;
}

function forwardSubAccountCode(
  childCode: string,
  oldParentCode: string,
  newParentCode: string,
  childIndex: number
): string {
  // 1. Direct prefix sub-account code (any delimiter OR digit suffix:
  //    2001-01 -> 2002-01, 2001.1 -> 2002.1, 200101 -> 200201, A-1001-01 -> A-1002-01)
  if (childCode.length > oldParentCode.length && childCode.startsWith(oldParentCode)) {
    return `${newParentCode}${childCode.slice(oldParentCode.length)}`;
  }

  // 2. 6-digit numeric hierarchy block (e.g. parent 111100 -> 111200, child 111110 -> 111210 or 111101 -> 111201;
  //    parent 111110 -> 111120, child 111111 -> 111121)
  if (/^\d{6}$/.test(oldParentCode) && /^\d{6}$/.test(newParentCode) && /^\d{6}$/.test(childCode)) {
    const oldP = Number(oldParentCode);
    const newP = Number(newParentCode);
    const childN = Number(childCode);
    const blockSpan = oldP % 1000 === 0 ? 1000 : oldP % 100 === 0 ? 100 : oldP % 10 === 0 ? 10 : 0;
    const newBlockSpan = newP % 1000 === 0 ? 1000 : newP % 100 === 0 ? 100 : newP % 10 === 0 ? 10 : 0;
    if (blockSpan > 0 && newBlockSpan >= blockSpan && childN > oldP && childN < oldP + blockSpan) {
      const offset = childN - oldP;
      const candidate = newP + offset;
      if (candidate <= 999999) {
        return String(candidate).padStart(6, '0');
      }
    }
  }

  // 3. Fallback: attach explicitly as a sub-account of newParentCode (never chronological +1)
  return `${newParentCode}-${String(childIndex + 1).padStart(2, '0')}`;
}

export function shiftAccountsForInsertion(
  accountsList: CoaAccount[],
  insertCode: string,
  accountType?: string,
  parentId?: string
): { accounts: CoaAccount[]; shiftedCount: number; mapping: Map<string, string> } {
  const match = String(insertCode).match(/^(.*?)(\d+)$/);
  if (!match) return { accounts: accountsList, shiftedCount: 0, mapping: new Map() };

  const prefix = match[1];
  const insertDigits = match[2];
  const insertNumber = parseInt(insertDigits, 10);
  const codePattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`);

  // Limit primary sibling resequencing to non-header siblings in the same Account Type
  // (and same parentId when supplied) so fixed hierarchy headers are never shifted.
  const targetType = (accountType || '').trim().toLowerCase();
  const targetParent = parentId !== undefined ? String(parentId || '') : null;

  const siblingCandidates: Array<{ account: CoaAccount; code: string; num: number; width: number }> = [];
  for (const account of accountsList) {
    if (account.isHeader) continue;
    if (targetType && String(account.type || '').trim().toLowerCase() !== targetType) continue;
    if (targetParent !== null && String(account.parentId || '') !== targetParent) continue;

    const accountCode = String(account.id);
    const accountMatch = accountCode.match(codePattern);
    if (!accountMatch) continue;

    const number = parseInt(accountMatch[1], 10);
    if (number < insertNumber) continue;
    siblingCandidates.push({ account, code: accountCode, num: number, width: accountMatch[1].length });
  }

  if (siblingCandidates.length === 0) return { accounts: accountsList, shiftedCount: 0, mapping: new Map() };

  // Build parent -> direct children map (sorted stably by existing code)
  const childrenByParent = new Map<string, CoaAccount[]>();
  for (const acc of accountsList) {
    if (!acc.parentId) continue;
    const pid = String(acc.parentId);
    const list = childrenByParent.get(pid) || [];
    list.push(acc);
    childrenByParent.set(pid, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  }

  // Determine step size for 6-digit numeric parent codes so parents with sub-accounts
  // (e.g. 111100 with 111110/111120 or 111101/111102) step by 100 (or 10) instead of colliding at +1.
  let step = 1;
  if (!prefix && insertDigits.length === 6) {
    const parentHasNumericChild = siblingCandidates.some(s =>
      (childrenByParent.get(s.code) || []).some(c => /^\d{6}$/.test(String(c.id)))
    );
    if (insertNumber % 100 === 0 && (parentHasNumericChild || siblingCandidates.every(s => s.num % 100 === 0))) {
      step = 100;
    } else if (insertNumber % 10 === 0 && (parentHasNumericChild || siblingCandidates.every(s => s.num % 10 === 0))) {
      step = 10;
    }
  }

  const mapping = new Map<string, string>();
  let shiftedCount = 0;

  // Shift matching siblings forward by `step` (if step > 1, only shift siblings aligned to that step or >= insertNumber)
  for (const s of siblingCandidates) {
    const newNumber = s.num + step;
    if (!prefix && s.width === 6 && newNumber > 999999) {
      return { accounts: accountsList, shiftedCount: 0, mapping: new Map() };
    }
    const newCode = `${prefix}${String(newNumber).padStart(s.width, '0')}`;
    mapping.set(s.code, newCode);
    shiftedCount += 1;
  }

  // Recursively forward ALL descendant sub-accounts so every sub-account's code
  // follows its forwarded parent's code as a sub-account (never chronologically).
  const queue: Array<[string, string]> = Array.from(mapping.entries());
  while (queue.length > 0) {
    const [oldParentCode, newParentCode] = queue.shift()!;
    const children = childrenByParent.get(oldParentCode) || [];
    children.forEach((child, idx) => {
      const oldChildCode = String(child.id);
      if (mapping.has(oldChildCode)) return;
      const newChildCode = forwardSubAccountCode(oldChildCode, oldParentCode, newParentCode, idx);
      if (newChildCode && newChildCode !== oldChildCode) {
        mapping.set(oldChildCode, newChildCode);
        shiftedCount += 1;
        queue.push([oldChildCode, newChildCode]);
      }
    });
  }

  if (mapping.size === 0) return { accounts: accountsList, shiftedCount: 0, mapping };

  // Abort if any shifted code collides with an unshifted account (e.g. a header or another type).
  const beingShiftedAway = new Set(mapping.keys());
  const allIds = new Set(accountsList.map(a => String(a.id)));
  const seenTargets = new Set<string>();
  for (const newCode of mapping.values()) {
    if (seenTargets.has(newCode) || (allIds.has(newCode) && !beingShiftedAway.has(newCode))) {
      return { accounts: accountsList, shiftedCount: 0, mapping: new Map() };
    }
    seenTargets.add(newCode);
  }

  const shiftedAccounts = accountsList.map(account => ({
    ...account,
    id: mapping.get(account.id) || account.id,
    parentId: account.parentId ? (mapping.get(account.parentId) || account.parentId) : account.parentId,
  }));

  return { accounts: shiftedAccounts, shiftedCount, mapping };
}

export function resequenceAccounts(
  accountsList: CoaAccount[],
  coaFormat: 'numeric' | 'alphanumeric'
): CoaAccount[] {
  const baseSorted = [...accountsList].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  
  const arranged: CoaAccount[] = [];
  const visited = new Set<string>();
  
  const addAccountAndChildren = (account: CoaAccount) => {
    if (visited.has(account.id)) return;
    visited.add(account.id);
    arranged.push(account);
    
    // Find direct children
    const children = baseSorted.filter(a => a.parentId === account.id);
    children.forEach(addAccountAndChildren);
  };
  
  const parentIdsList = baseSorted.map(p => p.id);
  const mainAccounts = baseSorted.filter(a => !a.parentId || !parentIdsList.includes(a.parentId));
  mainAccounts.forEach(addAccountAndChildren);
  
  baseSorted.forEach(a => {
    if (!visited.has(a.id)) {
      arranged.push(a);
    }
  });
  
  return arranged;
}

// Closes gaps ("leaps") in numeric account codes after a deletion. Within each
// (account type, code-prefix) group — e.g. all pure-numeric Asset codes, or all
// "COH-..." codes — accounts are sorted by their numeric suffix and renumbered
// to anchor + i*step, where step is the smallest gap present in that group
// (preserves the user's chosen spacing: 1, 10, 100, ...). Accounts that are
// already contiguous are left untouched. Returns the remapped list plus an
// old->new code map (empty when there was nothing to close). Every rename here
// must also be cascaded to journal_voucher_lines.account_id by the caller.
export function closeCodeGaps(
  accountsList: CoaAccount[]
): { accounts: CoaAccount[]; renames: Map<string, string> } {
  const renames = new Map<string, string>();

  // Group by (account type, parentId, non-numeric code prefix) and skip headers
  // so we never renumber fixed hierarchy nodes or mix sibling branches.
  const groups = new Map<string, Array<{ account: CoaAccount; prefix: string; num: number; width: number }>>();
  for (const account of accountsList) {
    if (account.isHeader) continue;
    const match = String(account.id).match(/^(.*?)(\d+)$/);
    if (!match) continue; // purely non-numeric codes can't be gap-closed
    const key = `${String(account.type || '').trim().toLowerCase()}||${String(account.parentId || '')}||${match[1]}`;
    const entry = { account, prefix: match[1], num: parseInt(match[2], 10), width: match[2].length };
    const g = groups.get(key) || [];
    g.push(entry);
    groups.set(key, g);
  }

  for (const [, group] of groups) {
    if (group.length < 2) continue;
    group.sort((x, y) => x.num - y.num);

    // Natural spacing = smallest gap between any two consecutive codes.
    let step = Infinity;
    for (let i = 1; i < group.length; i++) {
      step = Math.min(step, group[i].num - group[i - 1].num);
    }
    if (!Number.isFinite(step) || step < 1) step = 1;

    const anchor = group[0].num;
    const prefix = group[0].prefix;
    const width = group[0].width;

    for (let i = 1; i < group.length; i++) {
      const expected = anchor + i * step;
      if (group[i].num !== expected) {
        const newCode = `${prefix}${String(expected).padStart(width, '0')}`;
        renames.set(group[i].account.id, newCode);
      }
    }
  }

  if (renames.size === 0) return { accounts: accountsList, renames };

  const beingRenamedAway = new Set(renames.keys());
  const allIds = new Set(accountsList.map(a => String(a.id)));
  const seenTargets = new Set<string>();
  for (const newCode of renames.values()) {
    if (seenTargets.has(newCode) || (allIds.has(newCode) && !beingRenamedAway.has(newCode))) {
      return { accounts: accountsList, renames: new Map() };
    }
    seenTargets.add(newCode);
  }

  const remapped = accountsList.map(account => ({
    ...account,
    id: renames.get(account.id) || account.id,
    parentId: account.parentId ? (renames.get(account.parentId) || account.parentId) : account.parentId,
  }));
  return { accounts: remapped, renames };
}


type CoaTemplateBusinessType = 'Service' | 'Retail' | 'Manufacturing' | 'Construction/Fabrication/Contracting';
const COA_TEMPLATE_GROUPS: Record<CoaTemplateBusinessType, string[]> = {
  Service: ['COST OF REVENUE - SERVICE BUSINESS TYPE'],
  Retail: ['COST OF SALES - RETAIL BUSINESS TYPE'],
  Manufacturing: ['COST OF GOODS MANUFACTURED AND SOLD - MANUFACTURING BUSINESS TYPE', 'DIRECT MATERIALS', 'DIRECT LABOR', 'OVERHEAD'],
  'Construction/Fabrication/Contracting': ['COST OF CONTRACTS - CONSTRACTION/FABRICATION/CONTRACTING BUSINESS TYPE', 'DIRECT MATERIALS', 'DIRECT LABOR', 'SUBCONTRACTED WORKS', 'OVERHEAD'],
};

function resolveCoaTemplateBusinessType(industry?: import('../types').ClientIndustry): CoaTemplateBusinessType {
  const value = String(industry || '').toLowerCase();
  if (/manufactur|factory|production/.test(value)) return 'Manufacturing';
  if (/retail|trading|store|wholesale/.test(value)) return 'Retail';
  if (/construct|fabricat|contract/.test(value)) return 'Construction/Fabrication/Contracting';
  return 'Service';
}

// Fixed-format headings. The list below is retained, and every title written in
// COA-CATEGORY.txt is added so editing that file keeps its headings out of the
// imported posting accounts.
const FIXED_COA_GROUP_TITLES = new Set([
  ...allCoaCategoryTitles(),
  'ASSETS', 'CURRENT ASSETS', 'CASH AND CASH EQUIVALENTS', 'TRADE AND OTHER RECEIVABLES', 'FINANCIAL ASSETS', 'INVENTORIES', 'BIOLOGICAL ASSETS', 'OTHER CURRENT ASSETS',
  'NONCURRENT ASSETS', 'FINANCIAL ASSETS LONG-TERM', 'INVESTMENT PROPERTY', 'PROPERTY, PLANT AND EQUIPMENTS', 'BIOLOGICAL ASSETS - LONG-TERM', 'INTANGIBLE ASSETS', 'OTHER NONCURRENT ASSETS',
  'LIABILTIES', 'LIABILITIES', 'CURRENT LIABILITIES', 'TRADE AND OTHER PAYABLES', 'ACCRUED EXPENSES', 'OTHER CURRENT LIABILITIES', 'NONCURRENT LIABLITIES', 'NONCURRENT LIABILITIES', 'LONG-TERM BORROWINGS', 'OTHER NONCURRENT LIABILITIES',
  'EQUITY', 'CAPITAL', 'REVENUE', 'COST OF REVENUE - SERVICE BUSINESS TYPE', 'COST OF SALES - RETAIL BUSINESS TYPE',
  'COST OF GOODS MANUFACTURED AND SOLD - MANUFACTURING BUSINESS TYPE', 'COST OF CONTRACTS - CONSTRACTION/FABRICATION/CONTRACTING BUSINESS TYPE',
  'DIRECT MATERIALS', 'DIRECT LABOR', 'SUBCONTRACTED WORKS', 'OVERHEAD', 'OPERATING EXPENSES', 'SELLING EXPENSES', 'GENERAL & ADMINISTRATIVE EXPENSES', 'OTHER INCOME/(EXPENSES)',
]);
const fixedTitleKey = (value: string) => normalizeHeaderToken(value).replace(/equipments/g, 'equipment').replace(/liabilties/g, 'liabilities');

// The four cost-section labels in COA-CATEGORY.txt are business-type-specific.
// categoryTitleKey intentionally tolerates older stored labels whose suffix differs.
const FIXED_COST_SECTION_KEYS = new Set(
  allCoaCategoryTitles()
    .filter(title => /^COST OF /i.test(title.trim()))
    .map(categoryTitleKey)
);
function isFixedCostSectionTitle(title: string): boolean {
  return FIXED_COST_SECTION_KEYS.has(categoryTitleKey(title));
}
function isCostHierarchyHeading(title: string): boolean {
  return isFixedCostSectionTitle(title)
    || fixedTitleKey(title) === fixedTitleKey('COST OF REVENUE / COST OF SALES');
}

/** Return the fixed COA's deepest category node for an uploaded posting account. */
function fixedHierarchyParent(account: CoaAccount, fixedAccounts: CoaAccount[], businessType: CoaTemplateBusinessType): string | undefined {
  const title = account.name.toLowerCase();
  const type = normalizeUploadedType(account.type).type;
  const targetNames: string[] = [];
  if (type === 'Asset') {
    const longTerm = /(long.?term|non.?current|property|plant|equipment|building|land|vehicle|machinery|furniture|fixture|computer|software|intangible|investment property|biological asset.*long)/i.test(title);
    if (longTerm) {
      if (/investment property/i.test(title)) targetNames.push('INVESTMENT PROPERTY');
      else if (/financial asset|investment|bond|long.?term receivable/i.test(title)) targetNames.push('FINANCIAL ASSETS LONG-TERM');
      else if (/intangible|patent|copyright|software|trademark|goodwill/i.test(title)) targetNames.push('INTANGIBLE ASSETS');
      else if (/property|plant|equipment|building|land|vehicle|machinery|furniture|fixture|computer/i.test(title)) targetNames.push('PROPERTY, PLANT AND EQUIPMENTS');
      else if (/biological/i.test(title)) targetNames.push('BIOLOGICAL ASSETS - LONG-TERM');
      targetNames.push('OTHER NONCURRENT ASSETS', 'NONCURRENT ASSETS');
    } else {
      if (/cash|bank|petty cash/i.test(title)) targetNames.push('CASH AND CASH EQUIVALENTS');
      else if (/receivable|accounts receivable|due from/i.test(title)) targetNames.push('TRADE AND OTHER RECEIVABLES');
      else if (/financial asset|investment|marketable security/i.test(title)) targetNames.push('FINANCIAL ASSETS');
      else if (/inventor|stock of goods|merchandise/i.test(title)) targetNames.push('INVENTORIES');
      else if (/biological|livestock|crop/i.test(title)) targetNames.push('BIOLOGICAL ASSETS');
      targetNames.push('OTHER CURRENT ASSETS', 'CURRENT ASSETS');
    }
    targetNames.push('ASSETS');
  } else if (type === 'Liabilities') {
    const longTerm = /(long.?term|non.?current|mortgage|term loan|long.?term borrowing|lease liability.*non)/i.test(title);
    if (longTerm) {
      if (/borrow|loan|note payable|mortgage/i.test(title)) targetNames.push('LONG-TERM BORROWINGS');
      targetNames.push('OTHER NONCURRENT LIABILITIES', 'NONCURRENT LIABLITIES', 'NONCURRENT LIABILITIES');
    } else {
      if (/accru|salary payable|wages payable|interest payable/i.test(title)) targetNames.push('ACCRUED EXPENSES');
      else if (/payable|trade creditor|accounts payable/i.test(title)) targetNames.push('TRADE AND OTHER PAYABLES');
      targetNames.push('OTHER CURRENT LIABILITIES', 'CURRENT LIABILITIES');
    }
    targetNames.push('LIABILTIES', 'LIABILITIES');
  } else if (type === 'Capital' || type === 'Equity') {
    targetNames.push(type === 'Capital' ? 'CAPITAL' : 'EQUITY', 'CAPITAL', 'EQUITY');
  } else if (type === 'Revenue') {
    targetNames.push('REVENUE');
  } else if (type === 'Costs') {
    if (businessType === 'Manufacturing' && /material|raw material|purchase/i.test(title)) targetNames.push('DIRECT MATERIALS');
    if (businessType === 'Manufacturing' && /labor|labour|wage|salary/i.test(title)) targetNames.push('DIRECT LABOR');
    if (businessType === 'Manufacturing' && /overhead|factory|utilities|depreciation/i.test(title)) targetNames.push('OVERHEAD');
    if (businessType === 'Construction/Fabrication/Contracting') {
      if (/material|purchase/i.test(title)) targetNames.push('DIRECT MATERIALS');
      if (/labor|labour|wage|salary/i.test(title)) targetNames.push('DIRECT LABOR');
      if (/subcontract/i.test(title)) targetNames.push('SUBCONTRACTED WORKS');
      if (/overhead|utilities|depreciation|insurance/i.test(title)) targetNames.push('OVERHEAD');
    }
    targetNames.push(COA_TEMPLATE_GROUPS[businessType][0]);
  } else if (type === 'Expense') {
    targetNames.push(/selling|advertis|marketing|commission|sales freight|delivery/i.test(title) ? 'SELLING EXPENSES' : 'GENERAL & ADMINISTRATIVE EXPENSES', 'OPERATING EXPENSES');
  } else {
    targetNames.push('OTHER INCOME/(EXPENSES)');
  }

  const byName = new Map(fixedAccounts.map(a => [fixedTitleKey(a.name), a]));
  for (const name of targetNames) {
    // Exact title first; then the spelling/suffix tolerant COA-CATEGORY.txt match
    // (e.g. the cost-section header, whose stored title differs from the txt).
    const found = byName.get(fixedTitleKey(name));
    if (found) return found.id;
    const tolerant = findCategoryAccountId(name, fixedAccounts);
    if (tolerant) return tolerant;
  }
  const matchingType = fixedAccounts.filter(a => normalizeUploadedType(a.type).type === type);
  const fallback = matchingType.find(a => a.isHeader) || matchingType[0];
  return fallback?.id;
}

// Statement-section (1st hierarchy) headings — never postable. 2nd/3rd hierarchy
// headings (e.g. DIRECT MATERIALS, a Manufacturing default) ARE still importable
// when uploaded by another business type; fixedHierarchyParent places them where
// they belong based on the client's own business type.
const STATEMENT_SECTION_KEYS = new Set(
  (['Individual', 'Non-Individual'] as const).flatMap(cls =>
    (Object.keys(COA_TEMPLATE_GROUPS) as CoaTemplateBusinessType[]).flatMap(bt =>
      getCoaCategoryNodes(cls, bt).filter(n => n.depth === 0).map(n => categoryTitleKey(n.title))
    )
  )
);
function onlyPostableUploadedAccounts(imported: CoaAccount[], fixedAccounts: CoaAccount[]): CoaAccount[] {
  const nonContraParentIds = new Set(
    imported.filter(a => a.parentId && !isContraAssetSubAccount(a)).map(a => a.parentId)
  );
  return imported.filter(account => {
    // Only statement-section (1st hierarchy) headings and cost-section headers are
    // non-postable. An account title that happens to be a default 2nd/3rd hierarchy
    // heading of another business type is NOT blocked — it is imported and placed
    // where it belongs under the client's business type.
    if (STATEMENT_SECTION_KEYS.has(categoryTitleKey(account.name)) || isCostHierarchyHeading(account.name)) return false;
    // When the file has no explicit Postable column, a row with non-contra children is a group, not a posting account.
    // A PPE asset whose only child is an Accumulated Depreciation contra sub-account remains postable.
    if (nonContraParentIds.has(account.id)) return false;
    return true;
  });
}

// --- PPE contra-account (Accumulated Depreciation) auto-creation + lapsing schedule auto-population ---
const PPE_GROUP_RE = /property.*plant.*equip/i;
const LAND_RE = /(^|\s)land(\s|$)/i;
const LAND_IMPROVEMENT_RE = /\bland\s+improv/i;
const CIP_RE = /\bconstruction\s+in\s+progress\b|\bcip\b/i;
const ACCUM_DEP_RE = /accumulated\s*dep/i;

/** Find the Property, Plant & Equipment group account id in the fixed chart. */
function findPpeGroupId(fixedAccounts: CoaAccount[]): string | undefined {
  return fixedAccounts.find(a => PPE_GROUP_RE.test(a.name))?.id;
}

/** Default useful life (years) by asset name. Non-depreciable Land & CIP return 0. */
function defaultUsefulLifeYears(name: string): number {
  const n = name.toLowerCase().trim();
  if (CIP_RE.test(n)) return 0;
  if (!LAND_IMPROVEMENT_RE.test(n) && (LAND_RE.test(n) || n === 'land')) return 0;
  if (LAND_IMPROVEMENT_RE.test(n)) return 15;
  if (/building|warehouse|bldg/.test(n)) return 25;
  if (/software|computer|laptop|it equipment/.test(n)) return 3;
  if (/vehicle|transport|car|motor|truck|van|service vehicle/.test(n)) return 5;
  if (/furniture|fixture/.test(n)) return 5;
  if (/machinery|machine|equipment|equip|factory/.test(n)) return 10;
  return 5;
}

/** True when `account` is a contra-asset sub-account (e.g. Accumulated Depreciation). */
function isContraAssetSubAccount(account: CoaAccount): boolean {
  return ACCUM_DEP_RE.test(account.name) || (account.type === 'Asset' && account.normalSide === 'credit');
}

/** True when `parentId` is inside a Property, Plant & Equipment hierarchy branch. */
function isUnderPpeGroup(parentId: string | undefined, allAccounts: CoaAccount[]): boolean {
  if (!parentId) return false;
  let pid: string | undefined = String(parentId);
  for (let guard = 0; pid && guard < 10; guard++) {
    const node = allAccounts.find(a => String(a.id) === String(pid));
    if (!node) return false;
    if (PPE_GROUP_RE.test(node.name)) return true;
    pid = node.parentId ? String(node.parentId) : undefined;
  }
  return false;
}

/** True when `account` is a depreciable PPE postable asset (not Land/CIP, not a group header, not already a contra). */
function isDepreciablePpeAccount(account: CoaAccount, allAccounts: CoaAccount[]): boolean {
  if (!account || account.isHeader) return false;
  if (normalizeUploadedType(account.type).type !== 'Asset') return false;
  if (PPE_GROUP_RE.test(account.name)) return false;
  if (ACCUM_DEP_RE.test(account.name)) return false;
  if (account.normalSide === 'credit') return false;
  if (defaultUsefulLifeYears(account.name) === 0) return false;
  return isUnderPpeGroup(account.parentId, allAccounts);
}

/** Match an existing Accumulated Depreciation contra-account linked to a specific PPE asset. */
function findMatchingPpeContra(ppeAccount: CoaAccount, list: CoaAccount[]): CoaAccount | undefined {
  const assetKey = ppeAccount.name.trim().toLowerCase();
  const byParent = list.find(
    a => String(a.id) !== String(ppeAccount.id) && String(a.parentId) === String(ppeAccount.id) && ACCUM_DEP_RE.test(a.name)
  );
  if (byParent) return byParent;
  return list.find(a => {
    if (String(a.id) === String(ppeAccount.id) || !ACCUM_DEP_RE.test(a.name)) return false;
    const stripped = a.name.trim().toLowerCase().replace(/^accumulated\s*dep(?:reciation|\.)?\s*[-–—:]\s*/i, '').trim();
    return stripped === assetKey;
  });
}

/** Generate a child sub-account code directly under a PPE asset (e.g. 123200 -> 123210, BLDG01 -> ADBL01). */
function generatePpeContraCode(ppeAccount: CoaAccount, allAccounts: CoaAccount[], format: 'numeric' | 'alphanumeric'): string {
  const taken = new Set(allAccounts.map(a => String(a.id).toUpperCase()));
  const pid = String(ppeAccount.id);
  if (format === 'numeric' && /^\d{6}$/.test(pid)) {
    const pnum = Number(pid);
    let unit = 1;
    while (unit < 1000 && pnum % (unit * 10) === 0) unit *= 10;
    const maxCode = Math.min(999999, pnum + Math.max(unit - 1, 9));
    const step = unit >= 1000 ? 100 : unit >= 100 ? 10 : 1;
    for (let i = 1; i <= 9; i++) {
      const val = pnum + step * i;
      if (val > maxCode) break;
      const candidate = String(val).padStart(6, '0');
      if (!taken.has(candidate)) return candidate;
    }
    for (let val = pnum + 1; val <= maxCode; val++) {
      const candidate = String(val).padStart(6, '0');
      if (!taken.has(candidate)) return candidate;
    }
  }
  const letters = ppeAccount.name.replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 2).padEnd(2, 'X');
  for (let i = 1; i <= 99; i++) {
    const candidate = `AD${letters}${String(i).padStart(2, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  let n = 1;
  while (taken.has(`AD${String(n).padStart(4, '0')}`)) n++;
  return `AD${String(n).padStart(4, '0')}`;
}

/** Build the contra-asset sub-account linked directly beneath a depreciable PPE asset. */
function buildPpeContraSubAccount(ppeAccount: CoaAccount, allAccounts: CoaAccount[], format: 'numeric' | 'alphanumeric'): CoaAccount {
  return {
    id: generatePpeContraCode(ppeAccount, allAccounts, format),
    name: `Accumulated Depreciation - ${ppeAccount.name.trim()}`,
    type: 'Asset',
    normalSide: 'credit',
    parentId: ppeAccount.id,
  };
}

/**
 * Auto-add an "Accumulated Depreciation - <Asset>" contra sub-account linked
 * directly under (`parentId: account.id`) every depreciable PPE postable account
 * (excluding non-depreciable Land & Construction in Progress). If a matching contra
 * account already exists in the upload, it is re-parented under its PPE asset
 * instead of creating a duplicate.
 */
function withPpeContraAccounts(accounts: CoaAccount[], fixedAccounts: CoaAccount[]): { accounts: CoaAccount[]; contraAdded: number } {
  const combined = [...accounts, ...fixedAccounts];
  if (!findPpeGroupId(combined)) return { accounts, contraAdded: 0 };

  // Re-parent any existing uploaded contra-accounts so they nest directly under their PPE asset
  const working = accounts.map(a => ({ ...a }));
  const result: CoaAccount[] = [];
  const emittedIds = new Set<string>();
  let contraAdded = 0;
  let counter = Date.now() % 100000;

  for (const account of working) {
    if (emittedIds.has(String(account.id))) continue;
    emittedIds.add(String(account.id));
    result.push(account);

    if (!isDepreciablePpeAccount(account, [...working, ...fixedAccounts])) continue;

    const existingInUpload = findMatchingPpeContra(account, working);
    if (existingInUpload) {
      // Ensure existing uploaded contra is credit-normal and nested as a sub-account of this PPE asset
      existingInUpload.parentId = account.id;
      existingInUpload.normalSide = 'credit';
      if (!emittedIds.has(String(existingInUpload.id))) {
        emittedIds.add(String(existingInUpload.id));
        result.push(existingInUpload);
      }
      continue;
    }

    const contraName = `Accumulated Depreciation - ${account.name.trim()}`;
    const contra: CoaAccount = {
      id: `__ppe_contra_${++counter}`,
      name: contraName,
      type: 'Asset',
      normalSide: 'credit',
      parentId: account.id,
    };
    emittedIds.add(String(contra.id));
    result.push(contra);
    contraAdded++;
  }
  return { accounts: result, contraAdded };
}

/** Solve a purchase date so straight-line accumulated depreciation at `asOfISO` equals adOpening. */
function solvePurchaseDate(cost: number, adOpening: number, lifeYears: number, salvage: number, asOfISO: string): string {
  const depreciable = Math.max(0, (cost || 0) - (salvage || 0));
  const life = Math.max(1, lifeYears || 5);
  const absAd = Math.abs(adOpening || 0);
  if (absAd <= 0 || depreciable <= 0) return asOfISO; // acquired this period
  const monthly = depreciable / (life * 12);
  let months = Math.round(absAd / monthly);
  months = Math.max(0, Math.min(months, life * 12));
  const m = asOfISO.match(/^(\d{4})-(\d{2})/);
  const baseYear = m ? Number(m[1]) : new Date().getFullYear();
  const baseMonth = m ? Number(m[2]) - 1 : 0; // 0-indexed
  const totalMonths = baseYear * 12 + baseMonth - months;
  const pYear = Math.floor(totalMonths / 12);
  const pMonth = ((totalMonths % 12) + 12) % 12 + 1;
  return `${pYear}-${String(pMonth).padStart(2, '0')}-01`;
}

/**
 * Build AssetLapsingEntry rows from the saved PPE postable accounts + their
 * Accumulated Depreciation contra-accounts. cost = PPE opening balance; the
 * purchase date is solved so computed accumulated depreciation matches the
 * contra-account's opening balance. Merged with existing entries (no dupes).
 */
function buildLapsingEntriesFromPpe(
  postableAccounts: CoaAccount[],
  hierarchyAccounts: CoaAccount[],
  existingEntries: Array<{ id: string; description: string }> = []
): Array<{ id: string; datePurchased: string; invoiceNo: string; description: string; cost: number; usefulLifeYears: number; salvageValue: number }> {
  const combined = [...hierarchyAccounts, ...postableAccounts];
  const ppeAccounts = postableAccounts.filter(a => isDepreciablePpeAccount(a, combined));
  if (!ppeAccounts.length) return [];
  const startOfYear = `${new Date().getFullYear()}-01-01`;
  const existingDescs = new Set(existingEntries.map(e => e.description.trim().toLowerCase()));
  const entries: ReturnType<typeof buildLapsingEntriesFromPpe> = [];
  for (const ppe of ppeAccounts) {
    if (existingDescs.has(ppe.name.trim().toLowerCase())) continue;
    const contra = findMatchingPpeContra(ppe, postableAccounts);
    const cost = Number(ppe.openingBalance ?? 0);
    const adOpening = Math.abs(Number(contra?.openingBalance ?? 0));
    const life = defaultUsefulLifeYears(ppe.name);
    entries.push({
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `ppe-${Date.now()}-${ppe.id}`,
      datePurchased: solvePurchaseDate(cost, adOpening, life, 0, startOfYear),
      invoiceNo: '',
      description: ppe.name,
      cost,
      usefulLifeYears: life,
      salvageValue: 0,
    });
  }
  return entries;
}

/** Remove business-type annotations from the four cost-section account titles.
 * The suffix remains in COA-CATEGORY.txt for selecting the correct business type.
 */
function displayCoaAccountName(title: string): string {
  const match = title.trim().match(/^(COST OF REVENUE|COST OF SALES|COST OF GOODS MANUFACTURED AND SOLD|COST OF CONTRACTS)\s*-\s*(?:SERVICE BUSINESS TYPE|RETAIL BUSINESS TYPE|MANUFACTURING(?: BUSINESS TYPE)?|CONSTRACTION\s*\/\s*FABRICATION\s*\/\s*CONTRACTING BUSINESS TYPE|CONSTRUCTION\s*\/\s*CONTRACTING(?: BUSINESS TYPE)?)$/i);
  return match ? match[1] : title;
}

function downloadFixedCoaTemplate(classification: 'Individual' | 'Non-Individual', businessType: CoaTemplateBusinessType): void {
  // This hierarchy is read from COA-CATEGORY.txt. Section/category rows are non-postable;
  // taxpayers add their own detail accounts under the appropriate category.
  const rows: Array<Array<string>> = [
    ['Account Code', 'Account Title', 'Account Type', 'Hierarchy Level', 'Parent Account Code', 'Postable', 'Opening Balance', 'Previous Year Balance'],
  ];
  // Rows come straight from COA-CATEGORY.txt (spelling retained). Every hierarchy
  // row is non-postable; Hierarchy Level is the txt indentation depth + 1.
  getCoaCategoryNodes(classification, businessType).forEach(node =>
    rows.push(['', displayCoaAccountName(node.title), node.type, String(node.depth + 1), '', 'NO', '', ''])
  );

  const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `COA-Template-${classification}-${businessType.replace(/[^a-z0-9]+/gi, '-')}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ChartOfAccounts() {
  const canDelete = usePermission('delete_transactions');
  const { canAction: canCoaAction, canDropdownOption: canCoaDropdown } = useGranularPermissions('coa');
  const coaTypeOptions = [
    { value: 'Asset', permission: 'asset' },
    { value: 'Liabilities', permission: 'liability' },
    { value: 'Equity', permission: 'equity' },
    { value: 'Capital', permission: 'equity' },
    { value: 'Revenue', permission: 'income' },
    { value: 'Costs', permission: 'expense' },
    { value: 'Expense', permission: 'expense' },
    { value: 'Other Income', permission: 'income' },
    { value: 'Other Expense', permission: 'expense' },
  ].filter((option) => canCoaDropdown('account_type', option.permission));

  const isTypeAllowed = (type: string) => {
    const t = String(type || '').trim().toLowerCase();
    const matched = coaTypeOptions.find((opt) => {
      const ov = opt.value.toLowerCase();
      if (ov === t) return true;
      if (ov === 'liabilities' && t === 'liability') return true;
      if (ov === 'costs' && (t === 'cost' || t === 'cost of sales')) return true;
      return false;
    });
    return Boolean(matched);
  };

  const { currentClient, currentClientId, saveCoaAccounts, saveCoaColumns, saveAssetLapsingSchedule, showToast } = useAccounting();
  const [isAdding, setIsAdding] = useState(false);
  const [typeFilter, setTypeFilter] = useState('All');
  const [hierarchyMode, setHierarchyMode] = useState(false);
  const [collapsedAccountIds, setCollapsedAccountIds] = useState<Set<string>>(() => new Set());
  
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState('Asset');
  const [newNormalSide, setNewNormalSide] = useState<'debit' | 'credit'>('debit');
  const [newParentId, setNewParentId] = useState('');
  const [newAccountKind, setNewAccountKind] = useState<'postable' | 'group'>('postable');
  const [newOpeningBalance, setNewOpeningBalance] = useState('');
  const [savingAdd, setSavingAdd] = useState(false);

  // Custom Columns / Category States
  const [showColumnManager, setShowColumnManager] = useState(false);
  const [newColumnName, setNewColumnName] = useState('');
  const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
  const [editingColumnName, setEditingColumnName] = useState('');
  const [newCustomValues, setNewCustomValues] = useState<Record<string, string>>({});
  const [editCustomValues, setEditCustomValues] = useState<Record<string, string>>({});

  const [showPresets, setShowPresets] = useState(false);
  const presetsRef = useRef<HTMLDivElement>(null);
  const presetsMenuRef = useRef<HTMLDivElement>(null);

  const [isUploading, setIsUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // Holds a smart-import source file while the user reviews the detected accounts.
  const [showUploadChoice, setShowUploadChoice] = useState(false);
  const [pendingUploadRows, setPendingUploadRows] = useState<any[][] | null>(null);
  const [pendingUploadFileName, setPendingUploadFileName] = useState('');
  const [pendingUploadAnalysis, setPendingUploadAnalysis] = useState<SmartCoaImportResult | null>(null);
  const [pendingReviewAccounts, setPendingReviewAccounts] = useState<CoaAccount[]>([]);
  const [reviewCodeDrafts, setReviewCodeDrafts] = useState<Record<number, string>>({});
  const editedReviewCodesRef = useRef<Set<string>>(new Set());
  const [savingUpload, setSavingUpload] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [reviewSearch, setReviewSearch] = useState('');
  const [reviewTypeFilter, setReviewTypeFilter] = useState('All');
  const [coaSearch, setCoaSearch] = useState('');
  const [showHiddenAccounts, setShowHiddenAccounts] = useState(false);
  const [templateClassification, setTemplateClassification] = useState<'Individual' | 'Non-Individual'>(isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Individual' : 'Non-Individual');
  const [templateBusinessType, setTemplateBusinessType] = useState<keyof typeof COA_TEMPLATE_GROUPS>(() => {
    const industry = String(currentClient?.industry || '').toLowerCase();
    if (industry === 'retail') return 'Retail';
    if (industry === 'manufacturing') return 'Manufacturing';
    if (industry === 'construction') return 'Construction/Fabrication/Contracting';
    return 'Service';
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCode, setEditCode] = useState('');
  const [editName, setEditName] = useState('');

  useEffect(() => {
    if (!showUploadChoice && !isAdding && editingId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showUploadChoice && !savingUpload) {
        clearPendingUploadReview();
        setReviewSearch('');
        setReviewTypeFilter('All');
      } else if (isAdding && !savingAdd) {
        setIsAdding(false);
        resetAddForm();
      } else if (editingId !== null && !savingEdit) {
        setEditingId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showUploadChoice, savingUpload, isAdding, savingAdd, editingId, savingEdit]);
  const [editType, setEditType] = useState('Asset');
  const [editNormalSide, setEditNormalSide] = useState<'debit' | 'credit'>('debit');
  const [editParentId, setEditParentId] = useState('');
  const [editOpeningBalance, setEditOpeningBalance] = useState('');
  const [editModalTab, setEditModalTab] = useState<'details' | 'openingBalance'>('details');
  // Which row's actions dropdown (Edit/Delete/Move) is currently open.
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);

  // Close the actions dropdown when clicking anywhere outside of it.
  useEffect(() => {
    if (!openActionMenuId) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (actionMenuRef.current && !actionMenuRef.current.contains(e.target as Node)) {
        setOpenActionMenuId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [openActionMenuId]);


  const coaColumns = useMemo(() => {
    const defaultColumns = [
      { id: 'id', name: 'Code', isSystem: true },
      { id: 'name', name: 'Account Title', isSystem: true },
      { id: 'normalSide', name: 'Normal Entry', isSystem: true }
    ];
    // Account Type column is hidden per updated COA layout — the type is
    // implied by the account's position in the hierarchy and is no longer
    // a user-facing column. Filter it out of any saved column config too.
    const saved = (currentClient?.coaColumns && currentClient.coaColumns.length > 0)
      ? currentClient.coaColumns.filter(c => c.id !== 'type')
      : null;
    return saved || defaultColumns;
  }, [currentClient?.coaColumns]);

  // The Normal Entry column is hidden on the COA page; it is still available in the
  // Add Account / Edit Account modals.
  const visibleCoaColumns = coaColumns.filter(c => c.id !== 'normalSide');

  const handleAddColumn = () => {
    if (!canCoaAction('manage')) { showToast('Your profile does not have permission to manage Chart of Accounts columns.'); return; }
    if (!newColumnName.trim()) {
      alert("Please provide a name for the new column.");
      return;
    }
    const slug = 'col_' + Date.now();
    const updated = [
      ...coaColumns,
      { id: slug, name: newColumnName.trim(), isSystem: false }
    ];
    saveCoaColumns(updated);
    setNewColumnName('');
    showToast(`Added column "${newColumnName.trim()}"`);
  };

  const handleDeleteColumn = (id: string) => {
    if (!canCoaAction('manage')) { showToast('Your profile does not have permission to manage Chart of Accounts columns.'); return; }
    const colToDelete = coaColumns.find(c => c.id === id);
    if (!colToDelete) return;
    if (colToDelete.isSystem) {
      showToast(`System column "${colToDelete.name}" cannot be deleted.`);
      return;
    }

    if (visibleCoaColumns.length <= 1) {
      alert("You can't delete the last remaining column. Add another column first.");
      return;
    }

    if (confirm(`Are you sure you want to delete the column "${colToDelete.name}"? This column will be hidden and removed from all accounts.`)) {
      const updated = coaColumns.filter(c => c.id !== id);
      saveCoaColumns(updated);
      showToast(`Deleted column "${colToDelete.name}"`);
    }
  };

  const handleSaveColumnRename = (id: string) => {
    if (!canCoaAction('manage')) { showToast('Your profile does not have permission to manage Chart of Accounts columns.'); return; }
    if (!editingColumnName.trim()) {
      alert("Name cannot be empty.");
      return;
    }
    const updated = coaColumns.map(c => 
      c.id === id ? { ...c, name: editingColumnName.trim() } : c
    );
    saveCoaColumns(updated);
    setEditingColumnId(null);
    setEditingColumnName('');
    showToast("Column renamed successfully");
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (presetsRef.current && !presetsRef.current.contains(target) && !presetsMenuRef.current?.contains(target)) {
        setShowPresets(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [presetsRef]);

  // Normal side & parent updates are handled directly inside the Type/Parent
  // onChange handlers so opening Add Sub-Account or Edit never clobbers contra normalSide.

  // NOTE: accounts/derived useMemo hooks below must run on every render (never
  // after an early `return`) or React throws "Rendered more/fewer hooks than
  // during the previous render" the moment currentClient toggles between
  // null/defined.
  const ownershipType = ownershipAccountType(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification);
  const allowedAccountTypes = useMemo(
    () => ACCOUNT_TYPES.filter(type => type !== (ownershipType === 'Capital' ? 'Equity' : 'Capital')),
    [ownershipType]
  );

  let accounts = currentClient?.accounts || [];
  if (accounts.length === 0) {
    accounts = defaultAccountsFor(
      currentClient?.taxpayerClassification,
      currentClient?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
      currentClient?.industry,
      currentClient?.vatRegistrationType
    );
  } else {
    // Database row order is not guaranteed after insert/refresh. Keep the
    // account table in stable chronological order without mutating stored data.
    accounts = sortAccountsChronologically(accounts);
  }

  // Parent/children map for rollup totals and hierarchy collapse controls.
  const childrenByParent = useMemo(() => {
    const map = new Map<string, CoaAccount[]>();
    accounts.forEach(a => {
      if (a.parentId) {
        const list = map.get(a.parentId) || [];
        list.push(a);
        map.set(a.parentId, list);
      }
    });
    return map;
  }, [accounts]);

  // When taxpayer classification changes in Business Profile / Client Profile,
  // automatically convert existing Equity <-> Capital account types so the COA
  // follows the profile instead of relying on the user to repair it manually.
  const classificationMigrationRef = useRef('');
  useEffect(() => {
    if (!currentClientId || !currentClient?.accounts?.length || !canCoaAction('edit')) return;

    const rawAccounts = currentClient.accounts;
    const targetHeaderName = ownershipType === 'Capital' ? 'CAPITAL' : 'EQUITY';
    const needsHeaderRename = (account: CoaAccount) => {
      if (!account.isHeader) return false;
      const upper = String(account.name || '').trim().toUpperCase();
      if (ownershipType === 'Capital') {
        return upper === 'EQUITY' || upper === "OWNER'S EQUITY" || upper === "OWNERS' EQUITY" || upper === "STOCKHOLDERS' EQUITY" || upper === "SHAREHOLDERS' EQUITY";
      }
      return upper === 'CAPITAL';
    };
    const mismatched = rawAccounts.some(account =>
      ((account.type === 'Equity' || account.type === 'Capital') && account.type !== ownershipType) ||
      needsHeaderRename(account)
    );
    if (!mismatched) {
      classificationMigrationRef.current = '';
      return;
    }

    const migrationKey = `${currentClientId}:${ownershipType}:${rawAccounts.map(a => `${a.id}:${a.type}:${a.name}`).join('|')}`;
    if (classificationMigrationRef.current === migrationKey) return;
    classificationMigrationRef.current = migrationKey;

    const converted = rawAccounts.map(account => {
      const isOwnership = account.type === 'Equity' || account.type === 'Capital';
      const renameHeader = needsHeaderRename(account);
      if (!isOwnership && !renameHeader) return account;
      return {
        ...account,
        ...(isOwnership ? { type: ownershipType } : {}),
        ...(renameHeader ? { name: targetHeaderName } : {}),
      };
    });

    void saveCoaAccounts(converted).catch(error => {
      classificationMigrationRef.current = '';
      console.error('Failed to synchronize Chart of Accounts with taxpayer classification:', error);
    });
  }, [currentClientId, currentClient?.accounts, ownershipType]);

  useEffect(() => {
    setNewType(prev => allowedAccountTypes.includes(prev) ? prev : ownershipType);
  }, [allowedAccountTypes, ownershipType]);

  useEffect(() => {
    setEditType(prev => allowedAccountTypes.includes(prev) ? prev : ownershipType);
  }, [allowedAccountTypes, ownershipType]);

  const parentCandidates = useMemo(() => {
    // Include ALL accounts — from postable (leaf) up through groups to header
    // accounts — so any account can be selected as a parent. The account type
    // is inherited automatically from the chosen parent.
    return accounts;
  }, [accounts]);

  const editParentCandidates = useMemo(() => {
    if (!editingId) return [];
    
    // Find all descendants of current edited account to prevent circular links (cycle-safe)
    const getDescendants = (id: string, visited = new Set<string>()): string[] => {
      if (visited.has(id)) return [];
      visited.add(id);
      const children = accounts.filter(a => a.parentId === id && !visited.has(a.id));
      return [...children.map(c => c.id), ...children.flatMap(c => getDescendants(c.id, visited))];
    };
    
    const excludedIds = [editingId, ...getDescendants(editingId)];
    
    return accounts.filter(a => 
      !excludedIds.includes(a.id)
    );
  }, [accounts, editingId]);

  // Account Type filter options — derived from the actual Account Type values
  // present in the Chart of Accounts data, so the filter always reflects what's
  // really in the table (including any custom/free-text types from an upload)
  // rather than a fixed, hardcoded list.
  const availableFilterTypes = useMemo(() => {
    const types: string[] = accounts.map(a => a.type).filter((t): t is string => !!t && t.trim() !== '');
    return Array.from(new Set<string>(types)).sort((a, b) => a.localeCompare(b));
  }, [accounts]);

  if (!currentClient || !currentClientId) return null;

  const hiddenAccountCount = accounts.filter(a => a.hidden).length;
  const searchTerm = coaSearch.trim().toLowerCase();
  const filteredAccounts = accounts.filter(a => {
    if (!showHiddenAccounts && a.hidden) return false;
    if (typeFilter !== 'All' && a.type.toLowerCase() !== typeFilter.toLowerCase()) return false;
    if (searchTerm && !`${a.id} ${a.name} ${a.type}`.toLowerCase().includes(searchTerm)) return false;
    return true;
  });

  // Derive indentation and ancestor visibility from actual parent links.
  const accountById = new Map<string, CoaAccount>();
  accounts.forEach(account => accountById.set(account.id, account));
  const allDisplayRows = hierarchyMode ? flattenCoaHierarchy(filteredAccounts) : filteredAccounts;
  const isHiddenByCollapsedAncestor = (account: CoaAccount): boolean => {
    if (searchTerm) return false; // Always expand matches while searching
    let parentId = account.parentId;
    const visited = new Set<string>([account.id]);
    while (parentId) {
      if (visited.has(parentId)) break;
      if (collapsedAccountIds.has(parentId)) return true;
      visited.add(parentId);
      parentId = accountById.get(parentId)?.parentId;
    }
    return false;
  };
  const displayRows = allDisplayRows.filter(account => !isHiddenByCollapsedAncestor(account));
  const toggleAccountCollapse = (accountId: string) => {
    setCollapsedAccountIds(previous => {
      const next = new Set(previous);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      return next;
    });
  };
  const allCollapsibleIds = Array.from(childrenByParent.keys());
  const allParentsCollapsed = allCollapsibleIds.length > 0 && allCollapsibleIds.every(id => collapsedAccountIds.has(id));
  const toggleCollapseAll = () => {
    if (allParentsCollapsed) setCollapsedAccountIds(new Set());
    else setCollapsedAccountIds(new Set(allCollapsibleIds));
  };

  const getAccountDepth = (account: CoaAccount): number => {
    let depth = 0;
    let parentId = account.parentId;
    const visited = new Set<string>([account.id]);
    while (parentId) {
      if (visited.has(parentId)) break;
      const parent = accountById.get(parentId);
      if (!parent) break;
      visited.add(parentId);
      depth += 1;
      parentId = parent.parentId;
    }
    return depth;
  };

  // The 1st, 2nd and 3rd hierarchy levels written in COA-CATEGORY.txt (e.g. ASSETS >
  // CURRENT ASSETS > CASH AND CASH EQUIVALENTS) are fixed: they cannot be edited or
  // moved, so the hierarchy always stays in its fixed order. The 1st and 2nd levels
  // also cannot be deleted; a 3rd-level group can be deleted because some groups do
  // not apply to every business type.
  const hierarchyCategoryOptions = getCoaCategoryOptions(
    isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Individual' : 'Non-Individual',
    resolveCoaTemplateBusinessType(currentClient?.industry),
    accounts
  );
  // Only the 1st hierarchy level (statement section: ASSETS, LIABILITIES, ...) is
  // fixed. Users can add, edit, rename and delete 2nd & 3rd hierarchy groups and any
  // postable account — only the default FORMAT is inherited, not the account titles.
  const hierarchyNodeIds = new Set(hierarchyCategoryOptions.map(option => option.id));
  const lockedHierarchyIds = new Set(hierarchyCategoryOptions.filter(option => option.depth <= 0).map(option => option.id));
  const undeletableHierarchyIds = new Set(hierarchyCategoryOptions.filter(option => option.depth <= 0).map(option => option.id));
  const FIXED_HIERARCHY_MESSAGE = 'Only the 1st hierarchy level (statement section) is fixed. 2nd & 3rd hierarchy groups and postable accounts can be edited, moved, added and deleted.';
  const FIXED_HIERARCHY_NO_DELETE_MESSAGE = 'The 1st hierarchy level (statement section) is fixed and cannot be deleted. 2nd & 3rd hierarchy groups can be deleted.';

  // Category choices for the upload review: the COA-CATEGORY.txt hierarchy for this
  // taxpayer classification and business type, resolved to the fixed COA's accounts.
  const reviewCategoryOptions = showUploadChoice
    ? getCoaCategoryOptions(
        isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Individual' : 'Non-Individual',
        resolveCoaTemplateBusinessType(currentClient?.industry),
        defaultAccountsFor(
          currentClient?.taxpayerClassification,
          currentClient?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
          currentClient?.industry,
          currentClient?.vatRegistrationType
        )
      )
    : [];

  // PSA 230 / BIR CAS audit guard: collect every account ID referenced by
  // posted GL entries, sales, purchases, or journal vouchers so accounts with
  // historical postings are archived/hidden rather than hard-deleted.
  const postedAccountIds = useMemo(() => {
    const used = new Set<string>();
    (currentClient?.glAccounts || []).forEach((g: any) => {
      if ((g.entries || []).length > 0 && g.accountId) used.add(String(g.accountId));
    });
    (currentClient?.sales || []).forEach((s: any) => {
      if (s.accountId) used.add(String(s.accountId));
    });
    (currentClient?.purchases || []).forEach((p: any) => {
      if (p.accountId) used.add(String(p.accountId));
    });
    (currentClient?.journalVouchers || []).forEach((jv: any) => {
      (jv.lines || []).forEach((line: any) => {
        if (line.accountId) used.add(String(line.accountId));
      });
    });
    return used;
  }, [currentClient?.glAccounts, currentClient?.sales, currentClient?.purchases, currentClient?.journalVouchers]);

  const computeOpeningEquilibrium = (list: CoaAccount[]) => {
    let debit = 0;
    let credit = 0;
    let count = 0;
    for (const a of list) {
      if (a.isHeader || isNominalAccountType(a.type)) continue;
      const val = Number(a.openingBalance) || 0;
      if (Math.abs(val) < 0.005) continue;
      count++;
      const side = a.normalSide || inferNormalSide(a.type, a.name);
      if (side === 'debit') {
        if (val >= 0) debit += val; else credit += -val;
      } else {
        if (val >= 0) credit += val; else debit += -val;
      }
    }
    debit = Math.round(debit * 100) / 100;
    credit = Math.round(credit * 100) / 100;
    const diff = Math.round((debit - credit) * 100) / 100;
    return { debit, credit, diff, count, balanced: Math.abs(diff) < 0.01 };
  };

  const openingEquilibrium = useMemo(() => computeOpeningEquilibrium(accounts), [accounts]);
  const reviewOpeningEquilibrium = useMemo(
    () => computeOpeningEquilibrium(pendingReviewAccounts),
    [pendingReviewAccounts]
  );
  const typeBadgeClass = (type: string) => {
    const t = (type || '').toLowerCase();
    if (t.startsWith('asset')) return 'bg-blue-50 text-blue-700 ring-blue-600/15 dark:bg-blue-500/10 dark:text-blue-300 dark:ring-blue-400/20';
    if (t.startsWith('liab')) return 'bg-orange-50 text-orange-700 ring-orange-600/15 dark:bg-orange-500/10 dark:text-orange-300 dark:ring-orange-400/20';
    if (t.startsWith('equity') || t.startsWith('capital')) return 'bg-violet-50 text-violet-700 ring-violet-600/15 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20';
    if (t.startsWith('other income')) return 'bg-teal-50 text-teal-700 ring-teal-600/15 dark:bg-teal-500/10 dark:text-teal-300 dark:ring-teal-400/20';
    if (t.startsWith('other expense')) return 'bg-pink-50 text-pink-700 ring-pink-600/15 dark:bg-pink-500/10 dark:text-pink-300 dark:ring-pink-400/20';
    if (t.startsWith('rev') || t.startsWith('income')) return 'bg-emerald-50 text-emerald-700 ring-emerald-600/15 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20';
    if (t.startsWith('cost')) return 'bg-amber-50 text-amber-700 ring-amber-600/15 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20';
    if (t.startsWith('exp')) return 'bg-rose-50 text-rose-700 ring-rose-600/15 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20';
    return 'bg-slate-100 text-slate-700 ring-slate-500/15 dark:bg-slate-700/40 dark:text-slate-300 dark:ring-slate-400/20';
  };

  const handleSaveAccounts = async (updatedAccounts: CoaAccount[], coaFormat?: 'numeric' | 'alphanumeric'): Promise<boolean> => {
    const format = coaFormat || currentClient.coaFormat || 'numeric';
    const resequenced = resequenceAccounts(updatedAccounts, format);
    try {
      await saveCoaAccounts(resequenced, format);
      return true;
    } catch (err: any) {
      console.error('Failed to save Chart of Accounts', err);
      alert(`Couldn't save the Chart of Accounts: ${err?.message || 'Please check your connection and try again.'}`);
      return false;
    }
  };

  // An account's code (id) is stored as `account_id` on every journal-voucher
  // line, and General Ledger posting is keyed by it. Renaming/swapping a code
  // without updating those references orphans the postings (they are silently
  // dropped by syncGeneralLedger). These helpers cascade the rename into the
  // voucher lines so running balances survive a code change. (CRJ/CDJ/SJ/PJ
  // journals match accounts by *name*, so they need no cascade; GL is derived
  // and recomputed on every sync.)
  const renameVoucherLinesAccountId = async (oldId: string, newId: string) => {
    if (oldId === newId || !currentClientId) return;
    const { error } = await supabase
      .from('journal_voucher_lines')
      .update({ account_id: newId })
      .eq('client_id', currentClientId)
      .eq('account_id', oldId);
    if (error) console.warn('Failed to cascade account-code rename to voucher lines:', error);
  };

  const swapManyVoucherLinesAccountIds = async (pairs: Array<[string, string]>) => {
    const changed = pairs.filter(([from, to]) => from && to && from !== to);
    if (!changed.length || !currentClientId) return;
    const nonce = Date.now().toString(36);
    // Phase 1: move every source ID to a unique temporary placeholder so no two targets collide.
    const staged: Array<{ tmp: string; to: string }> = [];
    for (let i = 0; i < changed.length; i++) {
      const [from, to] = changed[i];
      const tmp = `__swap_${nonce}_${i}`;
      const { error } = await supabase
        .from('journal_voucher_lines')
        .update({ account_id: tmp })
        .eq('client_id', currentClientId)
        .eq('account_id', from);
      if (error) { console.warn('Swap cascade phase 1 failed:', from, '->', tmp, error); continue; }
      staged.push({ tmp, to });
    }
    // Phase 2: move each staged placeholder to its final account_id.
    for (const { tmp, to } of staged) {
      const { error } = await supabase
        .from('journal_voucher_lines')
        .update({ account_id: to })
        .eq('client_id', currentClientId)
        .eq('account_id', tmp);
      if (error) console.warn('Swap cascade phase 2 failed:', tmp, '->', to, error);
    }
  };

  // True if `ancestorId` is anywhere above `descendantId` in the parent chain.
  // Used to refuse a Move Up/Down swap between an account and its own ancestor —
  // swapping overlapping families corrupts the ID mapping.
  const isAncestorOf = (ancestorId: string, descendantId: string): boolean => {
    let cur = accounts.find(a => a.id === descendantId);
    let guard = 0;
    while (cur && cur.parentId && guard++ <= accounts.length) {
      if (cur.parentId === ancestorId) return true;
      cur = accounts.find(a => a.id === cur.parentId);
    }
    return false;
  };

  // When an account is deleted, auto-close the gap in its code sequence: if the
  // deleted account sat exactly between two evenly-spaced neighbors, shift every
  // later account in the same code group down by one step. Only adjusts when it
  // is unambiguous (even spacing, same account type + code prefix); uneven
  // sequences or first/last deletions are left untouched. Returns the shifted
  // account list and a map of oldCode -> newCode (each rename must be cascaded
  // to journal_voucher_lines so GL postings stay linked).
  const shiftDownAfterDeletion = (
    accountsList: CoaAccount[],
    deletedId: string
  ): { accounts: CoaAccount[]; renames: Map<string, string> } => {
    const deleted = accountsList.find(a => a.id === deletedId);
    if (!deleted) return { accounts: accountsList, renames: new Map() };
    const match = String(deleted.id).match(/^(.*?)(\d+)$/);
    if (!match) return { accounts: accountsList, renames: new Map() };
    const prefix = match[1];
    const width = match[2].length;
    const deletedNum = parseInt(match[2], 10);

    // Same group = same account type + same code prefix, so a deletion in Assets
    // never renumbers Liabilities, and alphanumeric codes (COH-1000) stay within
    // their own prefix family.
    const deletedType = String(deleted.type || '').toLowerCase();
    const deletedParent = String(deleted.parentId || '');
    const prefixRe = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`);
    const group = accountsList
      .filter(a =>
        !a.isHeader &&
        String(a.type || '').toLowerCase() === deletedType &&
        String(a.parentId || '') === deletedParent &&
        prefixRe.test(String(a.id))
      )
      .map(a => ({ a, num: parseInt(String(a.id).match(prefixRe)![1], 10) }))
      .sort((x, y) => x.num - y.num);

    const idx = group.findIndex(g => g.a.id === deletedId);
    // Nothing to shift if the deleted account is first or last in its group
    // (no interior gap to close below it).
    if (idx <= 0 || idx >= group.length - 1) return { accounts: accountsList, renames: new Map() };
    const step = deletedNum - group[idx - 1].num;
    if (step <= 0) return { accounts: accountsList, renames: new Map() };
    // NOTE: we deliberately do NOT require group[idx+1].num - deletedNum === step.
    // Previously that uneven-spacing check aborted the shift whenever the
    // following codes used a different spacing (a "leap"), leaving the gap
    // wide open. Shifting every following code down by `step` (the spacing
    // before the deleted account) closes the gap and preserves any larger
    // intentional gaps further down the sequence.

    const renames = new Map<string, string>();
    for (let i = idx + 1; i < group.length; i++) {
      const nextNum = group[i].num - step;
      if (nextNum < 0) return { accounts: accountsList, renames: new Map() };
      const oldCode = group[i].a.id;
      const newCode = `${prefix}${String(nextNum).padStart(width, '0')}`;
      if (newCode !== oldCode) renames.set(oldCode, newCode);
    }
    if (renames.size === 0) return { accounts: accountsList, renames: new Map() };

    // Safety: never create a duplicate code. Numeric codes share one space
    // across account types, so shifting an Asset code down could collide with a
    // Liabilities code (e.g. 2200 -> 2100). If any new code is occupied by an
    // account that is NOT itself being renamed away, abort the renumber.
    const beingRenamedAway = new Set(renames.keys());
    for (const newCode of renames.values()) {
      const occupant = accountsList.find(a => String(a.id) !== deletedId && String(a.id) === newCode);
      if (occupant && !beingRenamedAway.has(String(occupant.id))) {
        return { accounts: accountsList, renames: new Map() };
      }
    }

    const shifted = accountsList
      .filter(a => a.id !== deletedId)
      .map(a => {
        const newId = renames.get(a.id) || a.id;
        let parentId = a.parentId;
        if (parentId && renames.has(parentId)) parentId = renames.get(parentId);
        // Children of the deleted account become top-level.
        if (parentId === deletedId) parentId = undefined;
        return { ...a, id: newId, parentId };
      });
    return { accounts: shifted, renames };
  };

  const applyPreset = async (format: 'numeric' | 'alphanumeric') => {
    if (!canCoaAction('manage')) { showToast('Your profile does not have permission to reset or reformat the Chart of Accounts.'); return; }
    if (postedAccountIds.size > 0) {
      if (!confirm(
        `Warning: This client already has posted transactions in ${postedAccountIds.size} account(s).\n\n` +
        `Replacing the Chart of Accounts with the ${format} preset may orphan existing GL postings.\n\n` +
        `Proceed anyway?`
      )) {
        return;
      }
    } else if (accounts.length > 0) {
      if (!confirm(`Are you sure you want to replace all your accounts with the ${format} preset? This will delete all custom accounts.`)) {
        return;
      }
    }
    const newDefaults = defaultAccountsFor(currentClient?.taxpayerClassification, format, currentClient?.industry, currentClient?.vatRegistrationType);
    const saved = await handleSaveAccounts(newDefaults, format);
    if (saved) setShowPresets(false);
  };

  const suggestChildCode = (parentId: string, kind: 'postable' | 'group'): string => {
    if (!parentId) return '';
    const taken = new Set(accounts.map(a => String(a.id)));
    if (/^\d{6}$/.test(parentId)) {
      const pnum = Number(parentId);
      const step = kind === 'group'
        ? (pnum % 100000 === 0 ? 10000 : pnum % 10000 === 0 ? 1000 : 100)
        : (pnum % 1000 === 0 ? 100 : pnum % 100 === 0 ? 10 : 1);
      let next = pnum + step;
      while (next <= 999999 && taken.has(String(next).padStart(6, '0'))) next += step;
      if (next <= 999999) return String(next).padStart(6, '0');
    }
    return nextAvailableCode(parentId, accounts.map(a => String(a.id)));
  };

  const resetAddForm = () => {
    setNewCode('');
    setNewName('');
    setNewType('Asset');
    setNewNormalSide('debit');
    setNewParentId('');
    setNewAccountKind('postable');
    setNewOpeningBalance('');
    setNewCustomValues({});
  };

  const openAddSubAccount = (parent: CoaAccount) => {
    resetAddForm();
    setNewParentId(parent.id);
    setNewType(parent.type);
    setNewNormalSide(parent.normalSide || inferNormalSide(parent.type, parent.name));
    setNewAccountKind('postable');
    setNewCode(suggestChildCode(parent.id, 'postable'));
    setIsAdding(true);
  };

  const handleAddAccount = async () => {
    if (savingAdd) return;
    if (!canCoaAction('add')) { showToast('Your profile does not have permission to add accounts.'); return; }
    if (!isTypeAllowed(newType)) { showToast('This account type is not permitted for your profile.'); return; }
    const cleanCode = newCode.trim();
    const cleanName = newName.trim();
    if (!cleanCode || !cleanName || !newType) {
      showToast('Please fill out Account Code, Account Title, and Account Type.');
      return;
    }

    let workingAccounts = accounts;
    let resolvedParentId = newParentId || undefined;
    let insertRenames: Array<[string, string]> = [];
    const conflicting = accounts.find(a => String(a.id).toUpperCase() === cleanCode.toUpperCase());
    if (conflicting) {
      if (lockedHierarchyIds.has(conflicting.id)) {
        showToast(FIXED_HIERARCHY_MESSAGE);
        return;
      }
      const preview = shiftAccountsForInsertion(accounts, cleanCode, newType, conflicting.parentId);
      if (preview.shiftedCount === 0) {
        showToast(`Account code "${cleanCode}" is already used by "${conflicting.name}" and cannot be shifted automatically. Please choose another code.`);
        return;
      }
      const proceed = confirm(
        `Account code "${cleanCode}" is already used by "${conflicting.name}".\n\n` +
        `Insert the new account at "${cleanCode}" and move ${preview.shiftedCount} existing account${preview.shiftedCount === 1 ? '' : 's'} forward by one code?`
      );
      if (!proceed) return;

      workingAccounts = preview.accounts;
      // Cascade JV renames in descending code order so 2002->2003 runs before 2001->2002.
      insertRenames = Array.from(preview.mapping.entries()).sort((a, b) =>
        b[0].localeCompare(a[0], undefined, { numeric: true })
      );
      if (resolvedParentId) resolvedParentId = preview.mapping.get(resolvedParentId) || resolvedParentId;
    }

    if (newAccountKind === 'group' && !resolvedParentId) {
      showToast('A hierarchy group must have a parent: pick a 1st-level section or 2nd-level group.');
      return;
    }
    const isGroupHeader = newAccountKind === 'group';

    const customFields: Record<string, any> = {};
    Object.keys(newCustomValues).forEach(key => {
      customFields[key] = newCustomValues[key];
    });

    const trimmedOpening = newOpeningBalance.trim();
    const parsedOpening = parseOpeningBalanceValue(trimmedOpening);
    if (newAccountKind === 'postable' && trimmedOpening !== '' && parsedOpening === undefined) {
      showToast('Opening Balance must be a valid number.');
      return;
    }
    const openingBal = newAccountKind === 'postable' && trimmedOpening !== '' ? parsedOpening : undefined;

    const newAccount: CoaAccount = {
      id: cleanCode,
      name: cleanName,
      type: newType,
      normalSide: newNormalSide,
      parentId: resolvedParentId,
      ...(isGroupHeader ? { isHeader: true } : {}),
      ...(openingBal !== undefined
        ? (isNominalAccountType(newType)
            ? { previousYearBalance: openingBal }
            : { openingBalance: openingBal })
        : {}),
      ...customFields
    };
    const updatedAccounts: CoaAccount[] = [...workingAccounts, newAccount];
    let autoCreatedContra: CoaAccount | null = null;
    if (newAccountKind === 'postable' && isDepreciablePpeAccount(newAccount, updatedAccounts) && !findMatchingPpeContra(newAccount, updatedAccounts)) {
      const coaFormat = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
      autoCreatedContra = buildPpeContraSubAccount(newAccount, updatedAccounts, coaFormat);
      updatedAccounts.push(autoCreatedContra);
    }

    setSavingAdd(true);
    try {
      const saved = await handleSaveAccounts(updatedAccounts);
      if (!saved) return;
      for (const [from, to] of insertRenames) {
        await renameVoucherLinesAccountId(from, to);
      }
      if (autoCreatedContra) {
        showToast(`Added "${cleanName}" with contra sub-account "${autoCreatedContra.name}" (${autoCreatedContra.id}).`);
      }
      setIsAdding(false);
      resetAddForm();
    } finally {
      setSavingAdd(false);
    }
  };

  const clearPendingUploadReview = () => {
    setShowUploadChoice(false);
    setPendingUploadRows(null);
    setPendingUploadFileName('');
    setPendingUploadAnalysis(null);
    setPendingReviewAccounts([]);
    setReviewCodeDrafts({});
    editedReviewCodesRef.current = new Set();
  };

  const updatePendingReviewType = (rowIndex: number, type: string) => {
    const reviewFormat = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
    const reviewFixedAccounts = defaultAccountsFor(currentClient?.taxpayerClassification, reviewFormat, currentClient?.industry, currentClient?.vatRegistrationType);
    const reviewBusinessType = resolveCoaTemplateBusinessType(currentClient?.industry);
    const targetBefore = pendingReviewAccounts[rowIndex];
    if (!targetBefore) return;
    editedReviewCodesRef.current.delete(String(targetBefore.id));
    setReviewCodeDrafts({});
    setPendingReviewAccounts(prev => {
      const target = prev[rowIndex];
      if (!target) return prev;
      const targetId = String(target.id);
      const hasDuplicateId = prev.some((a, i) => i !== rowIndex && String(a.id) === targetId);
      const edited = prev.map((account, idx) => {
        if (idx !== rowIndex) return account;
        const retyped = moveBalanceForType({ ...account, type, normalSide: inferNormalSide(type, account.name) });
        return { ...retyped, parentId: fixedHierarchyParent(retyped, reviewFixedAccounts, reviewBusinessType) };
      });
      const changed = edited[rowIndex];
      const cleaned = changed && !hasDuplicateId && !isDepreciablePpeAccount(changed, [...edited, ...reviewFixedAccounts])
        ? edited.filter((a, idx) => idx === rowIndex || !(String(a.parentId) === targetId && ACCUM_DEP_RE.test(a.name) && Math.abs(Number(a.openingBalance) || 0) < 0.005))
        : edited;
      const regrouped = changed
        ? [...cleaned.filter(a => a !== changed), changed]
        : cleaned;
      const withContra = withPpeContraAccounts(regrouped, reviewFixedAccounts);
      return recodeReviewWithHierarchy(
        withContra.accounts,
        reviewFixedAccounts,
        reviewFormat,
        reviewCategoryOptions,
        false,
        editedReviewCodesRef.current
      ).postable;
    });
  };

  // Lets the user choose which COA-CATEGORY.txt category an uploaded postable
  // account belongs to. The sequence rearranges by default format and codes are
  // regenerated under the new parent; when a 2nd/3rd hierarchy group becomes
  // not applicable, the remaining groups' codes auto-adjust (no gaps).
  const updatePendingReviewCategory = (rowIndex: number, parentId: string) => {
    const reviewFormat = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
    const reviewFixedAccounts = defaultAccountsFor(currentClient?.taxpayerClassification, reviewFormat, currentClient?.industry, currentClient?.vatRegistrationType);
    const chosenOpt = reviewCategoryOptions.find(o => String(o.id) === String(parentId));
    const currentRow = pendingReviewAccounts[rowIndex];
    if (!currentRow) return;
    editedReviewCodesRef.current.delete(String(currentRow.id));
    setReviewCodeDrafts({});
    const willBecomeDepreciablePpe = Boolean(
      isDepreciablePpeAccount(
        {
          ...currentRow,
          parentId: parentId || undefined,
          type: chosenOpt ? chosenOpt.type : currentRow.type,
          normalSide: chosenOpt ? inferNormalSide(chosenOpt.type, currentRow.name) : currentRow.normalSide,
        },
        [...pendingReviewAccounts, ...reviewFixedAccounts]
      ) &&
      !findMatchingPpeContra(currentRow, pendingReviewAccounts)
    );
    setPendingReviewAccounts(prev => {
      const orig = prev[rowIndex];
      if (!orig) return prev;
      const origId = String(orig.id);
      const hasDuplicateId = prev.some((a, i) => i !== rowIndex && String(a.id) === origId);
      const updated = prev.map((account, idx) => {
        if (idx !== rowIndex) return account;
        const nextType = chosenOpt ? chosenOpt.type : account.type;
        const typeChanged = chosenOpt && nextType !== account.type;
        const base: CoaAccount = {
          ...account,
          parentId: parentId || undefined,
          ...(typeChanged ? { type: nextType, normalSide: inferNormalSide(nextType, account.name) } : {}),
        };
        return typeChanged ? moveBalanceForType(base) : base;
      });
      const target = updated[rowIndex];
      const cleaned = target && !hasDuplicateId && !isDepreciablePpeAccount(target, [...updated, ...reviewFixedAccounts])
        ? updated.filter((a, idx) => idx === rowIndex || !(String(a.parentId) === origId && ACCUM_DEP_RE.test(a.name) && Math.abs(Number(a.openingBalance) || 0) < 0.005))
        : updated;
      const withContra = withPpeContraAccounts(cleaned, reviewFixedAccounts);
      return recodeReviewWithHierarchy(
        withContra.accounts,
        reviewFixedAccounts,
        reviewFormat,
        reviewCategoryOptions,
        false,
        editedReviewCodesRef.current
      ).postable;
    });
    if (willBecomeDepreciablePpe) {
      showToast(`Auto-created sub-account "Accumulated Depreciation - ${currentRow.name.trim()}".`);
    }
  };

  const movePendingReviewAccount = (rowIndex: number, direction: -1 | 1) => {
    setReviewCodeDrafts({});
    setPendingReviewAccounts(prev => {
      const current = prev[rowIndex];
      if (!current || isContraAssetSubAccount(current)) return prev;
      // Swap only with the nearest sibling sharing the same parentId (skipping contra sub-accounts).
      const siblingIndexes = prev
        .map((a, idx) => (!isContraAssetSubAccount(a) && String(a.parentId || '') === String(current.parentId || '') ? idx : -1))
        .filter(idx => idx >= 0);
      const pos = siblingIndexes.indexOf(rowIndex);
      const targetPos = pos + direction;
      if (pos < 0 || targetPos < 0 || targetPos >= siblingIndexes.length) return prev;
      const targetIdx = siblingIndexes[targetPos];

      const next = [...prev];
      [next[rowIndex], next[targetIdx]] = [next[targetIdx], next[rowIndex]];
      const moveFormat = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
      return recodeReviewWithHierarchy(
        next,
        defaultAccountsFor(currentClient?.taxpayerClassification, moveFormat, currentClient?.industry, currentClient?.vatRegistrationType),
        moveFormat,
        reviewCategoryOptions,
        false,
        editedReviewCodesRef.current
      ).postable;
    });
  };

  // Smart upload accepts CSV/XLS/XLSX files with or without headings. It identifies
  // an account title from row contents, infers its type when no type is supplied,
  // generates a six-character code when no usable code exists, and captures an
  // opening balance when a numeric balance appears on the same row.
  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canCoaAction('import')) { showToast('Your profile does not have permission to import a Chart of Accounts.'); e.target.value = ''; return; }
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      const XLSX = await import('xlsx');
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json(firstSheet, {
        header: 1,
        defval: '',
        raw: true,
        blankrows: false,
      }) as any[][];

      if (!rawRows.length) {
        alert('The uploaded file appears to be empty.');
        return;
      }

      const format = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
      // The taxpayer/business-type COA is the fixed chart. Uploaded files contribute
      // posting accounts only; headings and parent/group rows never replace the template.
      const fixedAccounts = defaultAccountsFor(
        currentClient?.taxpayerClassification,
        format,
        currentClient?.industry,
        currentClient?.vatRegistrationType
      );
      const analysis = smartImportAccounts(rawRows, coaColumns, format, fixedAccounts);
      const postableAccounts = onlyPostableUploadedAccounts(analysis.accounts, fixedAccounts);
      analysis.skipped += analysis.accounts.length - postableAccounts.length;
      analysis.accounts = postableAccounts.map(account => {
        const normalizedType = normalizeUploadedType(account.type).type;
        const taxpayerType = isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification)
          ? (normalizedType === 'Equity' ? 'Capital' : normalizedType)
          : (normalizedType === 'Capital' ? 'Equity' : normalizedType);
        const normalizedAccount = { ...account, type: taxpayerType, normalSide: account.normalSide || inferNormalSide(taxpayerType, account.name) };
        return {
          ...normalizedAccount,
          parentId: fixedHierarchyParent(normalizedAccount, fixedAccounts, resolveCoaTemplateBusinessType(currentClient?.industry)),
        };
      });
      // Auto-add an Accumulated Depreciation contra-account for every uploaded
      // PPE postable account (except Land, which is nondepreciable).
      const contraResult = withPpeContraAccounts(analysis.accounts, fixedAccounts);
      analysis.accounts = contraResult.accounts;
      if (contraResult.contraAdded > 0) analysis.generatedCodes = (analysis.generatedCodes || 0) + contraResult.contraAdded;

      if (analysis.accounts.length === 0) {
        alert('No postable account titles were detected. Upload a file with detail/posting accounts; the fixed COA hierarchy is supplied automatically.');
        return;
      }

      setPendingUploadRows(rawRows);
      setPendingUploadFileName(file.name);
      setPendingUploadAnalysis(analysis);
      const uploadOptions = getCoaCategoryOptions(
        isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Individual' : 'Non-Individual',
        resolveCoaTemplateBusinessType(currentClient?.industry),
        fixedAccounts
      );
      editedReviewCodesRef.current = new Set();
      setReviewCodeDrafts({});
      setPendingReviewAccounts(recodeReviewWithHierarchy(analysis.accounts, fixedAccounts, format, uploadOptions).postable);
      setShowUploadChoice(true);
    } catch (err: any) {
      console.error('Failed to read Chart of Accounts upload:', err);
      alert("Couldn't read that file. Please upload a CSV, XLS, or XLSX file.");
    } finally {
      setIsUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  };

  const updatePendingReviewCodeSuffix = (rowIndex: number, rawSuffix: string, padOnBlur = false) => {
    const isAlpha = currentClient.coaFormat === 'alphanumeric';
    const cleaned = isAlpha
      ? rawSuffix.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3)
      : rawSuffix.replace(/[^0-9]/g, '').slice(0, 3);

    if (!padOnBlur && cleaned.length < 3) {
      setReviewCodeDrafts(prev => ({ ...prev, [rowIndex]: cleaned }));
      return;
    }

    const targetSnap = pendingReviewAccounts[rowIndex];
    if (targetSnap) {
      const oldIdSnap = String(targetSnap.id || '');
      const prefixSnap = oldIdSnap.length > 3 ? oldIdSnap.slice(0, -3) : '';
      const fallbackSnap = oldIdSnap.slice(-3);
      const finalSnap = cleaned.length === 0 ? fallbackSnap : cleaned.padStart(3, '0');
      const newIdSnap = `${prefixSnap}${finalSnap}`;
      if (newIdSnap !== oldIdSnap) {
        const anotherSharesOld = pendingReviewAccounts.some((a, i) => i !== rowIndex && String(a.id) === oldIdSnap);
        if (!anotherSharesOld) editedReviewCodesRef.current.delete(oldIdSnap);
        editedReviewCodesRef.current.add(newIdSnap);
      }
    }

    setPendingReviewAccounts(prev => {
      const target = prev[rowIndex];
      if (!target) return prev;
      const oldId = String(target.id || '');
      const prefix = oldId.length > 3 ? oldId.slice(0, -3) : '';
      const fallbackSuffix = oldId.slice(-3);
      const finalSuffix = cleaned.length === 0
        ? fallbackSuffix
        : cleaned.padStart(3, '0');
      const newId = `${prefix}${finalSuffix}`;
      if (newId === oldId) return prev;
      const anotherSharesOld = prev.some((a, i) => i !== rowIndex && String(a.id) === oldId);

      return prev.map((item, idx) => {
        if (idx === rowIndex) return { ...item, id: newId };
        // Only re-parent linked sub-accounts when oldId uniquely belonged to this row and never create a self-cycle.
        if (!anotherSharesOld && String(item.parentId) === oldId && String(item.id) !== newId) {
          return { ...item, parentId: newId };
        }
        return item;
      });
    });

    setReviewCodeDrafts(prev => {
      if (!(rowIndex in prev)) return prev;
      const next = { ...prev };
      delete next[rowIndex];
      return next;
    });
  };

  const updatePendingReviewField = (rowIndex: number, patch: Partial<CoaAccount>) => {
    setPendingReviewAccounts(prev => {
      const target = prev[rowIndex];
      if (!target) return prev;
      const targetId = String(target.id);
      const anotherSharesId = prev.some((a, i) => i !== rowIndex && String(a.id) === targetId);
      const oldName = target.name?.trim() || '';
      const newName = patch.name !== undefined ? String(patch.name).trim() : oldName;
      return prev.map((item, idx) => {
        if (idx === rowIndex) return { ...item, ...patch };
        // Keep auto-linked Accumulated Depreciation sub-account title synced when parent PPE is renamed
        if (
          !anotherSharesId &&
          patch.name !== undefined &&
          oldName &&
          newName &&
          String(item.parentId) === targetId &&
          item.name.trim().toLowerCase() === `accumulated depreciation - ${oldName.toLowerCase()}`
        ) {
          return { ...item, name: `Accumulated Depreciation - ${newName}` };
        }
        return item;
      });
    });
  };

  const removePendingReviewAccount = (rowIndex: number) => {
    const removedSnap = pendingReviewAccounts[rowIndex];
    if (removedSnap) editedReviewCodesRef.current.delete(String(removedSnap.id));
    setReviewCodeDrafts({});
    setPendingReviewAccounts(prev => {
      const removed = prev[rowIndex];
      if (!removed) return prev;
      const removedId = String(removed.id);
      const anotherSharesId = prev.some((a, i) => i !== rowIndex && String(a.id) === removedId);
      return prev
        .filter((item, idx) => {
          if (idx === rowIndex) return false;
          if (!anotherSharesId && String(item.parentId) === removedId && ACCUM_DEP_RE.test(item.name) && Math.abs(Number(item.openingBalance) || 0) < 0.005) {
            return false;
          }
          return true;
        })
        .map(item => (
          !anotherSharesId && String(item.parentId) === removedId
            ? { ...item, parentId: removed.parentId }
            : item
        ));
    });
  };

  // Applies the reviewed smart import once the user chooses Override or Merge.
  // The review edits (account type, title, normalSide, balance, and ordering) are
  // the source of truth; codes are regenerated one final time for Merge mode.
  const applyPendingUpload = async (overwrite: boolean) => {
    if (savingUpload) return;
    const reviewAccounts = pendingReviewAccounts;
    if (!reviewAccounts.length) {
      showToast('No accounts to apply.');
      return;
    }

    // Validate that all account codes in the Review table are non-empty and unique before saving.
    const seenReviewCodes = new Set<string>();
    for (const acc of reviewAccounts) {
      const code = String(acc.id || '').trim().toUpperCase();
      if (!code) {
        showToast(`Account "${acc.name || 'Untitled'}" is missing an account code.`);
        return;
      }
      if (seenReviewCodes.has(code)) {
        showToast(`Duplicate account code "${acc.id}" in Review list — please make each code unique before saving.`);
        return;
      }
      seenReviewCodes.add(code);
    }

    if (overwrite && postedAccountIds.size > 0) {
      const ok = window.confirm(
        `Warning: This client already has posted transactions in ${postedAccountIds.size} account(s).\n\n` +
        `Replacing the Chart of Accounts may orphan existing GL postings. Consider using "Merge" instead.\n\n` +
        `Proceed with Override anyway?`
      );
      if (!ok) return;
    }

    setSavingUpload(true);
    try {
      const format = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
      const fixedAccounts = defaultAccountsFor(
        currentClient?.taxpayerClassification,
        format,
        currentClient?.industry,
        currentClient?.vatRegistrationType
      );
      const droppedGroupIds = new Set<string>();
      if (!overwrite && currentClient?.accounts?.length) {
        getCoaCategoryOptions(
          isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Individual' : 'Non-Individual',
          resolveCoaTemplateBusinessType(currentClient?.industry),
          fixedAccounts
        ).filter(option => option.depth === 2 && !accounts.some(existing => String(existing.id) === String(option.id)))
          .forEach(option => droppedGroupIds.add(String(option.id)));
      }
      const underDroppedGroup = (account: CoaAccount): boolean => {
        let current: CoaAccount | undefined = account;
        for (let guard = 0; current && guard < 20; guard++) {
          if (droppedGroupIds.has(String(current.id))) return true;
          const parentId: string | undefined = current.parentId;
          current = parentId ? fixedAccounts.find(a => String(a.id) === String(parentId)) : undefined;
        }
        return false;
      };
      const businessType = resolveCoaTemplateBusinessType(currentClient?.industry);
      const existingById = new Map(accounts.map(a => [String(a.id), a]));
      const baseAccounts = overwrite
        ? fixedAccounts
        : [
            ...fixedAccounts.filter(def => !underDroppedGroup(def)).map(def => existingById.get(String(def.id)) || def),
            ...accounts.filter(existing => !fixedAccounts.some(def => String(def.id) === String(existing.id))),
          ];

      const reviewAccountIds = new Set(reviewAccounts.map(a => String(a.id)));
      const categorisedRaw = reviewAccounts
        .filter(account => String(account.name || '').trim().length > 0)
        .map(account => {
          const cleanName = String(account.name || '').trim();
          const normalizedType = normalizeUploadedType(account.type).type;
          const taxpayerType = isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification)
            ? (normalizedType === 'Equity' ? 'Capital' : normalizedType)
            : (normalizedType === 'Capital' ? 'Equity' : normalizedType);
          // Preserve explicit contra-account normalSide (e.g. Accumulated Depreciation, Drawings, Sales Returns)
          const resolvedNormalSide = account.normalSide || inferNormalSide(taxpayerType, cleanName);
          const normalizedAccount = { ...account, name: cleanName, type: taxpayerType, normalSide: resolvedNormalSide };
          const chosenParentId = account.parentId && (
            baseAccounts.some(base => String(base.id) === String(account.parentId)) ||
            reviewAccountIds.has(String(account.parentId))
          )
            ? account.parentId
            : undefined;
          return { ...normalizedAccount, parentId: chosenParentId ?? fixedHierarchyParent(normalizedAccount, baseAccounts, businessType) };
        });
      const categorised = withPpeContraAccounts(categorisedRaw, baseAccounts).accounts;

      let keptBase = baseAccounts;
      let finalAccounts: CoaAccount[];
      if (overwrite) {
        const applyOptions = getCoaCategoryOptions(
          isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Individual' : 'Non-Individual',
          businessType,
          fixedAccounts
        );
        // Retain all codes shown/edited in Review Uploaded Chart of Accounts.
        const recoded = recodeReviewWithHierarchy(categorised, fixedAccounts, format, applyOptions, true);
        keptBase = recoded.hierarchy;
        finalAccounts = recoded.postable.map(account => ({
          ...account,
          parentId: account.parentId ? (recoded.hierarchyIdMap.get(String(account.parentId)) || account.parentId) : undefined,
        }));
      } else {
        // In Merge mode, re-align unedited codes under the client's existing hierarchy while preserving manually edited codes.
        finalAccounts = recodeImportedReviewAccounts(categorised, format, keptBase, false, editedReviewCodesRef.current);
      }

      if (!finalAccounts.length) {
        showToast('No valid postable account titles were found in the uploaded file.');
        return;
      }

      const existingKeys = new Set(keptBase.map(a => `${fixedTitleKey(a.name)}::${a.parentId || ''}`));
      const keptIds = new Set(keptBase.map(a => String(a.id)));
      const uniqueFinalAccounts: CoaAccount[] = [];
      for (const a of finalAccounts) {
        const key = `${fixedTitleKey(a.name)}::${a.parentId || ''}`;
        if (existingKeys.has(key)) continue;
        // Skip orphaned contra sub-account if its parent PPE row was dropped as a duplicate.
        if (a.parentId && isContraAssetSubAccount(a) && !keptIds.has(String(a.parentId))) continue;
        existingKeys.add(key);
        keptIds.add(String(a.id));
        uniqueFinalAccounts.push(a);
      }

      const analysis = pendingUploadAnalysis;
      // Persist BEFORE closing the modal so a failed save never discards the user's review edits.
      const saved = await handleSaveAccounts([...keptBase, ...uniqueFinalAccounts]);
      if (!saved) return;

      clearPendingUploadReview();
      setReviewSearch('');

      // Auto-populate the asset lapsing schedule from uploaded PPE accounts +
      // their Accumulated Depreciation contra-account opening balances.
      let lapsingAdded = 0;
      try {
        const lapsingEntries = buildLapsingEntriesFromPpe(uniqueFinalAccounts, keptBase, currentClient?.assetLapsingSchedule || []);
        lapsingAdded = lapsingEntries.length;
        if (lapsingAdded > 0 && saveAssetLapsingSchedule) {
          await saveAssetLapsingSchedule([...(currentClient?.assetLapsingSchedule || []), ...lapsingEntries]);
        }
      } catch (err) {
        console.warn('Lapsing schedule auto-populate failed:', err);
      }

      const notes = [
        analysis?.generatedCodes ? `${analysis.generatedCodes} detected/generated code${analysis.generatedCodes === 1 ? '' : 's'}` : '',
        analysis?.inferredTypes ? `${analysis.inferredTypes} type${analysis.inferredTypes === 1 ? '' : 's'} inferred` : '',
        analysis?.detectedOpeningBalances ? `${analysis.detectedOpeningBalances} opening balance${analysis.detectedOpeningBalances === 1 ? '' : 's'} detected` : '',
        analysis?.skipped ? `${analysis.skipped} row${analysis.skipped === 1 ? '' : 's'} skipped` : '',
        lapsingAdded ? `${lapsingAdded} PPE asset${lapsingAdded === 1 ? '' : 's'} added to lapsing schedule` : '',
      ].filter(Boolean).join(' • ');

      showToast(`${overwrite ? 'Chart of Accounts replaced with' : 'Uploaded'} ${uniqueFinalAccounts.length} postable account${uniqueFinalAccounts.length === 1 ? '' : 's'}${notes ? ` • ${notes}` : ''}.`);
    } finally {
      setSavingUpload(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!canCoaAction('delete')) { showToast('Your profile does not have permission to delete accounts.'); return; }
    if (undeletableHierarchyIds.has(id)) { showToast(FIXED_HIERARCHY_NO_DELETE_MESSAGE); return; }

    // PSA 230 / BIR CAS audit trail protection: never hard-delete an account
    // that already has posted GL, Sales, Purchases, or Journal Voucher activity.
    if (postedAccountIds.has(String(id))) {
      const target = accounts.find(a => String(a.id) === String(id));
      const archive = window.confirm(
        `Account "${target?.id || id} — ${target?.name || ''}" has posted transactions and cannot be permanently deleted (PSA 230 / BIR CAS audit trail).\n\n` +
        `Would you like to hide (deactivate) it instead so historical postings remain intact?`
      );
      if (archive) {
        const hiddenAccounts = accounts.map(a => (String(a.id) === String(id) ? { ...a, hidden: true } : a));
        const saved = await handleSaveAccounts(hiddenAccounts);
        if (saved) showToast(`Account "${target?.name || id}" hidden (archived).`);
      }
      return;
    }

    const childAccounts = accounts.filter(a => a.parentId === id);
    const hasChildren = childAccounts.length > 0;
    const autoRemoveContraIds = new Set(
      childAccounts
        .filter(c =>
          isContraAssetSubAccount(c) &&
          !postedAccountIds.has(String(c.id)) &&
          Math.abs(Number(c.openingBalance) || 0) < 0.005
        )
        .map(c => c.id)
    );
    const remainingChildren = childAccounts.filter(c => !autoRemoveContraIds.has(c.id));
    const closeGap = hierarchyNodeIds.has(id)
      ? { accounts, renames: new Map<string, string>() }
      : shiftDownAfterDeletion(accounts.filter(a => !autoRemoveContraIds.has(a.id)), id);
    const renames = closeGap.renames;
    const shiftedAccounts = renames.size > 0
      ? closeGap.accounts
      : accounts
          .filter(a => a.id !== id && !autoRemoveContraIds.has(a.id))
          .map(a => a.parentId === id ? { ...a, parentId: undefined } : a);

    let question = "Are you sure you want to delete this account?";
    if (remainingChildren.length > 0) {
      question = "Warning: This account has sub-accounts! Deleting this main account will make its sub-accounts top-level main accounts. Are you sure you want to proceed?";
    } else if (hasChildren && autoRemoveContraIds.size > 0) {
      question = "Are you sure you want to delete this PPE account along with its zero-balance Accumulated Depreciation contra sub-account?";
    }
    if (renames.size > 0) {
      question += `\n\nDeleting it will also renumber ${renames.size} following account code(s) to close the gap — linked journal voucher lines will be updated automatically.`;
    }
    if (!confirm(question)) return;

    const saved = await handleSaveAccounts(shiftedAccounts);
    if (!saved) return;

    for (const [from, to] of renames) {
      await renameVoucherLinesAccountId(from, to);
    }
    if (renames.size > 0) {
      showToast(`Deleted account and renumbered ${renames.size} code(s) to close the gap.`);
    }
  };

  const handleSaveEdit = async (oldId: string) => {
    if (savingEdit) return;
    if (!canCoaAction('edit')) { showToast('Your profile does not have permission to edit accounts.'); return; }
    if (lockedHierarchyIds.has(oldId)) { showToast(FIXED_HIERARCHY_MESSAGE); return; }
    if (!isTypeAllowed(editType)) { showToast('This account type is not permitted for your profile.'); return; }
    const cleanCode = editCode.trim();
    const cleanName = editName.trim();
    if (!cleanCode || !cleanName) {
      showToast('Please fill out Account Code and Account Title.');
      return;
    }

    let workingAccounts = accounts;
    let resolvedParentId = editParentId || undefined;
    // IMPORTANT: When moving oldId into an occupied code (conflicting.id === cleanCode),
    // we MUST cascade `conflicting.id -> shiftedCode` BEFORE `oldId -> cleanCode`,
    // otherwise the second rename would move BOTH accounts' JV lines to shiftedCode!
    const renames: Array<[string, string]> = [];
    if (cleanCode !== oldId) {
      const codeChangeOk = confirm(
        `Changing the account code from "${oldId}" to "${cleanCode}" will also update every journal voucher line that references "${oldId}".\n\nProceed?`
      );
      if (!codeChangeOk) return;

      const conflicting = accounts.find(a => String(a.id).toUpperCase() === cleanCode.toUpperCase() && a.id !== oldId);
      if (conflicting) {
        if (lockedHierarchyIds.has(conflicting.id)) {
          showToast(FIXED_HIERARCHY_MESSAGE);
          return;
        }
        const shiftedCode = nextAvailableCode(cleanCode, accounts.map(a => a.id));
        const proceed = confirm(
          `Account code "${cleanCode}" is already used by "${conflicting.name}".\n\n` +
          `Move this account to "${cleanCode}" and shift "${conflicting.name}" to "${shiftedCode}"?`
        );
        if (!proceed) return;
        renames.push([conflicting.id, shiftedCode]);
        workingAccounts = accounts.map(a => {
          if (a.id === conflicting.id) return { ...a, id: shiftedCode };
          if (a.parentId === conflicting.id) return { ...a, parentId: shiftedCode };
          return a;
        });
        if (resolvedParentId === conflicting.id) resolvedParentId = shiftedCode;
      }
      renames.push([oldId, cleanCode]);
    }

    if (resolvedParentId && (resolvedParentId === oldId || resolvedParentId === cleanCode || !editParentCandidates.some(c => c.id === editParentId))) {
      showToast('Invalid parent account selection (would create a circular hierarchy).');
      return;
    }

    const trimmedOpening = editOpeningBalance.trim();
    const parsedOpening = parseOpeningBalanceValue(trimmedOpening);
    if (trimmedOpening !== '' && parsedOpening === undefined) {
      showToast('Opening Balance must be a valid number.');
      return;
    }
    const openingBalance = trimmedOpening !== '' ? parsedOpening : undefined;

    const prevAccount = accounts.find(a => a.id === oldId);
    const prevContraTitle = prevAccount ? `Accumulated Depreciation - ${prevAccount.name.trim()}`.toLowerCase() : '';

    const updatedAccounts = workingAccounts.map(a => {
      if (a.id === oldId) {
        const customFields: Record<string, any> = {};
        Object.keys(editCustomValues).forEach(key => {
          customFields[key] = editCustomValues[key];
        });

        return {
          ...a,
          id: cleanCode,
          name: cleanName,
          type: editType,
          normalSide: editNormalSide,
          parentId: resolvedParentId,
          // Income / Costs / Expense keep a Previous Year Balance only (clearing the input clears it cleanly).
          ...(isNominalAccountType(editType)
            ? { openingBalance: undefined, previousYearBalance: openingBalance }
            : { openingBalance, previousYearBalance: undefined }),
          ...customFields
        };
      } else if (a.parentId === oldId) {
        return {
          ...a,
          parentId: cleanCode
        };
      }
      return a;
    });

    const editedAccount = updatedAccounts.find(a => a.id === cleanCode);
    let autoCreatedContra: CoaAccount | null = null;
    let finalUpdatedAccounts = updatedAccounts.map(a => {
      // Sync linked contra sub-account name if the parent PPE asset was renamed.
      if (
        editedAccount &&
        prevAccount &&
        prevAccount.name.trim() !== cleanName &&
        String(a.parentId) === String(cleanCode) &&
        a.name.trim().toLowerCase() === prevContraTitle
      ) {
        return { ...a, name: `Accumulated Depreciation - ${cleanName}` };
      }
      return a;
    });
    if (editedAccount && isDepreciablePpeAccount(editedAccount, finalUpdatedAccounts)) {
      if (!findMatchingPpeContra(editedAccount, finalUpdatedAccounts)) {
        const coaFormat = currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
        autoCreatedContra = buildPpeContraSubAccount(editedAccount, finalUpdatedAccounts, coaFormat);
        finalUpdatedAccounts.push(autoCreatedContra);
      }
    } else if (editedAccount) {
      // If moved out of PPE, drop any zero-balance unposted auto-linked contra sub-account beneath it.
      finalUpdatedAccounts = finalUpdatedAccounts.filter(a => !(
        String(a.parentId) === String(cleanCode) &&
        ACCUM_DEP_RE.test(a.name) &&
        !postedAccountIds.has(String(a.id)) &&
        Math.abs(Number(a.openingBalance) || 0) < 0.005
      ));
    }

    setSavingEdit(true);
    try {
      const saved = await handleSaveAccounts(finalUpdatedAccounts);
      if (!saved) return;
      if (autoCreatedContra) {
        showToast(`Created contra sub-account "${autoCreatedContra.name}" (${autoCreatedContra.id}) under "${cleanName}".`);
      }

      for (const [from, to] of renames) {
        await renameVoucherLinesAccountId(from, to);
      }

      setEditingId(null);
      setEditParentId('');
      setEditCustomValues({});
      setEditOpeningBalance('');
      setEditModalTab('details');
    } finally {
      setSavingEdit(false);
    }
  };

  // Swaps two accounts' codes (and their sub-account branches) so they trade positions in the CoA order.
  // Returns the swapped account names on success, or null if the swap couldn't be performed.
  const performAccountSwap = async (idA: string, idB: string): Promise<{ nameA: string; nameB: string; renamedPairs: Array<[string, string]> } | null> => {
    if (idA === idB) return null;

    // Swapping an account with its own ancestor makes the two families overlap
    // and corrupts the ID mapping (duplicate / lost codes). Refuse it.
    if (isAncestorOf(idA, idB) || isAncestorOf(idB, idA)) {
      showToast("Cannot move: one account is an ancestor of the other.");
      return null;
    }

    const accountA = accounts.find(a => a.id === idA);
    const accountB = accounts.find(a => a.id === idB);
    if (!accountA || !accountB) return null;

    // Helper to find common prefix and construct a swapped code
    const getSwappedCode = (oldId: string, oldParentId: string, newParentId: string): string => {
      let commonPrefixLen = 0;
      while (
        commonPrefixLen < oldId.length && 
        commonPrefixLen < oldParentId.length && 
        oldId[commonPrefixLen] === oldParentId[commonPrefixLen]
      ) {
        commonPrefixLen++;
      }
      
      if (commonPrefixLen > 0) {
        const newPrefix = newParentId.slice(0, commonPrefixLen);
        const suffix = oldId.slice(commonPrefixLen);
        return newPrefix + suffix;
      }
      
      return `${newParentId}-${oldId}`;
    };

    // Helper to ensure generated codes are unique
    const makeUniqueCode = (candidate: string, existingIds: Set<string>): string => {
      if (!existingIds.has(candidate)) return candidate;
      const numMatch = candidate.match(/^(.*?)(\d+)$/);
      if (numMatch) {
        const prefix = numMatch[1];
        let num = parseInt(numMatch[2], 10);
        let attempts = 0;
        while (attempts < 100) {
          num++;
          const test = `${prefix}${String(num).padStart(numMatch[2].length, '0')}`;
          if (!existingIds.has(test)) return test;
          attempts++;
        }
      }
      let suffix = 1;
      while (existingIds.has(`${candidate}_${suffix}`)) {
        suffix++;
      }
      return `${candidate}_${suffix}`;
    };

    // Recursive helper to get all descendants in stable sorted order (cycle-safe)
    const getDescendantsRecursive = (id: string, visited = new Set<string>()): CoaAccount[] => {
      if (visited.has(id)) return [];
      visited.add(id);
      const children = accounts.filter(a => a.parentId === id && !visited.has(a.id));
      const sortedChildren = [...children].sort((x, y) => x.id.localeCompare(y.id, undefined, { numeric: true }));
      const list: CoaAccount[] = [];
      sortedChildren.forEach(c => {
        list.push(c);
        list.push(...getDescendantsRecursive(c.id, visited));
      });
      return list;
    };

    const descA = getDescendantsRecursive(idA);
    const descB = getDescendantsRecursive(idB);

    const familyA = [accountA, ...descA];
    const familyB = [accountB, ...descB];

    // IDs outside of both families
    const outerIds = new Set<string>(
      accounts
        .filter(a => !familyA.some(x => x.id === a.id) && !familyB.some(x => x.id === a.id))
        .map(a => a.id)
    );

    const newIdsMapA: Record<string, string> = {};
    const newIdsMapB: Record<string, string> = {};
    const occupiedInThisSwap = new Set<string>(outerIds);

    // Roots mapped
    newIdsMapA[idA] = idB;
    occupiedInThisSwap.add(idB);

    newIdsMapB[idB] = idA;
    occupiedInThisSwap.add(idA);

    // Map descendants of A
    descA.forEach((a, index) => {
      if (index < descB.length) {
        newIdsMapA[a.id] = descB[index].id;
      } else {
        const oldParentId = a.parentId || idA;
        const newParentId = newIdsMapA[oldParentId] || idB;
        let candidate = getSwappedCode(a.id, oldParentId, newParentId);
        candidate = makeUniqueCode(candidate, occupiedInThisSwap);
        newIdsMapA[a.id] = candidate;
      }
      occupiedInThisSwap.add(newIdsMapA[a.id]);
    });

    // Map descendants of B
    descB.forEach((b, index) => {
      if (index < descA.length) {
        newIdsMapB[b.id] = descA[index].id;
      } else {
        const oldParentId = b.parentId || idB;
        const newParentId = newIdsMapB[oldParentId] || idA;
        let candidate = getSwappedCode(b.id, oldParentId, newParentId);
        candidate = makeUniqueCode(candidate, occupiedInThisSwap);
        newIdsMapB[b.id] = candidate;
      }
      occupiedInThisSwap.add(newIdsMapB[b.id]);
    });

    // Build the updated accounts list
    const swappedAccounts: CoaAccount[] = [];

    // All outer accounts
    accounts.forEach(a => {
      if (!familyA.some(x => x.id === a.id) && !familyB.some(x => x.id === a.id)) {
        let pId = a.parentId;
        if (pId) {
          if (newIdsMapA[pId]) pId = newIdsMapA[pId];
          else if (newIdsMapB[pId]) pId = newIdsMapB[pId];
        }
        swappedAccounts.push({
          ...a,
          parentId: pId
        });
      }
    });

    // Add updated family A elements (placed in tree B's slot/IDs)
    familyA.forEach(a => {
      const newId = newIdsMapA[a.id];
      let pId = a.parentId;
      if (pId) {
        pId = newIdsMapA[pId] || pId;
      }
      
      swappedAccounts.push({
        ...a,
        id: newId,
        parentId: pId
      });
    });

    // Add updated family B elements (placed in tree A's slot/IDs)
    familyB.forEach(b => {
      const newId = newIdsMapB[b.id];
      let pId = b.parentId;
      if (pId) {
        pId = newIdsMapB[pId] || pId;
      }
      
      swappedAccounts.push({
        ...b,
        id: newId,
        parentId: pId
      });
    });

    const saved = await handleSaveAccounts(swappedAccounts);
    if (!saved) return null;
    const allRenamedPairs: Array<[string, string]> = [
      ...Object.entries(newIdsMapA),
      ...Object.entries(newIdsMapB),
    ].filter(([from, to]) => from !== to);
    return { nameA: accountA.name, nameB: accountB.name, renamedPairs: allRenamedPairs };
  };

  // Moves an account up one position by swapping codes with the previous visible sibling
  // sharing the same parentId.
  const handleMoveUp = async (id: string) => {
    if (!canCoaAction('edit')) { showToast('Your profile does not have permission to reorder accounts.'); return; }
    const target = displayRows.find(a => a.id === id);
    if (!target) return;
    const siblings = displayRows.filter(a => String(a.parentId || '') === String(target.parentId || ''));
    const idx = siblings.findIndex(a => a.id === id);
    if (idx <= 0) return;
    const neighbor = siblings[idx - 1];
    if (lockedHierarchyIds.has(id) || lockedHierarchyIds.has(neighbor.id)) { showToast(FIXED_HIERARCHY_MESSAGE); return; }
    const result = await performAccountSwap(id, neighbor.id);
    if (result) {
      await swapManyVoucherLinesAccountIds(result.renamedPairs);
      showToast(`Moved "${result.nameA}" up.`);
    }
  };

  // Moves an account down one position by swapping codes with the next visible sibling
  // sharing the same parentId.
  const handleMoveDown = async (id: string) => {
    if (!canCoaAction('edit')) { showToast('Your profile does not have permission to reorder accounts.'); return; }
    const target = displayRows.find(a => a.id === id);
    if (!target) return;
    const siblings = displayRows.filter(a => String(a.parentId || '') === String(target.parentId || ''));
    const idx = siblings.findIndex(a => a.id === id);
    if (idx === -1 || idx >= siblings.length - 1) return;
    const neighbor = siblings[idx + 1];
    if (lockedHierarchyIds.has(id) || lockedHierarchyIds.has(neighbor.id)) { showToast(FIXED_HIERARCHY_MESSAGE); return; }
    const result = await performAccountSwap(id, neighbor.id);
    if (result) {
      await swapManyVoucherLinesAccountIds(result.renamedPairs);
      showToast(`Moved "${result.nameA}" down.`);
    }
  };

  // Single source of truth: opening balance + all General Ledger activity.
  // The same balance calculation is consumed by the financial statements and Trial Balance.
  const getAccountBalance = (account: CoaAccount) => balanceFor(currentClient, account.id)?.balance || 0;

  // The children map above powers both rollup totals and collapsible rows.

  const hasOnlyContraChildren = (accountId: string): boolean => {
    const kids = childrenByParent.get(accountId);
    return Boolean(kids && kids.length > 0 && kids.every(isContraAssetSubAccount));
  };

  const sumPostableDescendants = (accountId: string): number => {
    let total = 0;
    const visited = new Set<string>();
    const walk = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const kids = childrenByParent.get(id);
      if (!kids || kids.length === 0) {
        // Leaf = postable account — its stored balance rolls up into the group.
        total += balanceFor(currentClient, id)?.balance || 0;
      } else {
        const selfAcc = accountById.get(id);
        if (selfAcc && !selfAcc.isHeader) {
          total += balanceFor(currentClient, id)?.balance || 0;
        }
        kids.forEach(k => walk(k.id));
      }
    };
    walk(accountId);
    return total;
  };

  // null = header account (no balance displayed). A non-header account with
  // non-contra children is an account group and shows a rollup total; a postable
  // account (including PPE with contra sub-account) shows its own stored balance.
  const displayedBalance = (account: CoaAccount): number | null => {
    if (account.isHeader) return null;
    const hasChildren = (childrenByParent.get(account.id)?.length || 0) > 0;
    if (hasChildren && !hasOnlyContraChildren(account.id)) {
      return sumPostableDescendants(account.id);
    }
    return getAccountBalance(account);
  };

  return (
    <div className="w-full flex flex-col">
      <PageHeader title="Chart of Accounts" icon={<BookOpen />} className="!px-0 !py-2" actions={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <input
            ref={uploadInputRef}
            type="file"
            accept=".csv,.xlsx,.xls"
            className="hidden"
            onChange={handleUploadFile}
          />
          {canCoaAction('manage') && <div ref={presetsRef}>
            <button
              type="button"
              onClick={() => setShowPresets(!showPresets)}
              aria-haspopup="menu"
              aria-label="Reset / Choose Format"
              title="Reset / Choose Format"
              aria-expanded={showPresets}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border bg-surface text-xs font-semibold text-text-secondary hover:bg-surface-subtle transition-colors"
            >
              <RefreshCcw className="w-3.5 h-3.5" /> <span className="hidden md:inline">Reset / Choose Format</span>
            </button>
            {showPresets && presetsRef.current && createPortal(
              <div
                ref={presetsMenuRef}
                role="menu"
                style={{ position: 'fixed', top: presetsRef.current.getBoundingClientRect().bottom + 8, left: Math.max(8, presetsRef.current.getBoundingClientRect().right - 208) }}
                className="w-52 bg-surface border border-border rounded-xl shadow-pop overflow-hidden z-[60] py-1"
              >
                <button role="menuitem" onClick={() => applyPreset('numeric')} className="w-full text-left px-4 py-2.5 hover:bg-surface-subtle text-xs font-medium text-text-primary">
                  Numeric Code Format
                </button>
                <button role="menuitem" onClick={() => applyPreset('alphanumeric')} className="w-full text-left px-4 py-2.5 hover:bg-surface-subtle text-xs font-medium text-text-primary">
                  Alphanumeric Format
                </button>
              </div>,
              document.body
            )}
          </div>}
          {canCoaAction('manage') && <button
            type="button"
            onClick={() => setShowColumnManager(!showColumnManager)}
            aria-pressed={showColumnManager}
            aria-label="Configure Columns"
            title="Configure Columns"
            className={cn('inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-semibold transition-colors',
              showColumnManager
                ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'
                : 'border-border bg-surface text-text-secondary hover:bg-surface-subtle')}
          >
            <Columns className="w-3.5 h-3.5" /> <span className="hidden md:inline">Configure Columns</span>
          </button>}
          {canCoaAction('import') && <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            disabled={isUploading}
            aria-label="Upload Chart of Accounts"
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold rounded-lg border border-border bg-surface text-text-secondary hover:bg-surface-subtle disabled:opacity-50 transition-colors"
            title="Upload a Chart of Accounts. Headings are optional; CAPOT can infer account titles, types, codes and balances (Opening Balance for balance sheet accounts, Previous Year Balance for Income, Costs and Expenses)."
          >
            <Upload className="w-3.5 h-3.5" /> <span className="hidden md:inline">{isUploading ? 'Reading…' : 'Upload Chart of Accounts'}</span>
          </button>}
          <button
            type="button"
            onClick={() =>
              printReportPage('Chart of Accounts', {
                orientation: 'landscape',
                subtitle: `${getClientLegalDisplayName(currentClient)}${currentClient.tin ? ` · TIN: ${currentClient.tin}` : ''}`,
              })
            }
            aria-label="Print Chart of Accounts"
            title="Print Chart of Accounts (BIR CAS / SEC PBC format)"
            className="no-print inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold rounded-lg border border-border bg-surface text-text-secondary hover:bg-surface-subtle transition-colors"
          >
            <Printer className="w-3.5 h-3.5" /> <span className="hidden md:inline">Print COA</span>
          </button>
          {canCoaAction('add') && <button
            id="add-account-btn"
            type="button"
            onClick={() => setIsAdding(true)}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold shadow-sm transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> <span className="whitespace-nowrap">Add Account</span>
          </button>}
        </div>
      } />
      <div className="px-0 pt-0 pb-4 flex-1">
      <div>
        {/* Opening Balance Equilibrium & PAS/PFRS/BIR/SEC Status Strip */}
        {openingEquilibrium.count > 0 && (
          <div
            className={`no-print mb-4 rounded-xl border px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs ${
              openingEquilibrium.balanced
                ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-900 dark:text-emerald-200'
                : 'border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {openingEquilibrium.balanced ? (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              )}
              <span>
                {openingEquilibrium.balanced
                  ? `Opening Balances Balanced (${openingEquilibrium.count} real accounts)`
                  : `Opening Balances Out of Balance by ₱${Math.abs(openingEquilibrium.diff).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${openingEquilibrium.diff > 0 ? 'Debits exceed Credits' : 'Credits exceed Debits'})`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-[11px]">
              <span>
                Dr: <b>₱{openingEquilibrium.debit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
              </span>
              <span>
                Cr: <b>₱{openingEquilibrium.credit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
              </span>
            </div>
          </div>
        )}

        {/* Dynamic Column/Category Manager Section */}
        {showColumnManager && (
          <div className="mb-6 p-4 sm:p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800/80 rounded-2xl shadow-sm">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wider flex items-center gap-2">
                <Columns className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                Configure Table Columns (Categories)
              </h3>
              <button 
                onClick={() => setShowColumnManager(false)}
                className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4 leading-relaxed">
              Add, edit, or remove custom account categories. Code, Account Title, and Account Type columns are system-locked and cannot be modified or deleted. Added categories will automatically show as fillable input fields when adding and editing accounts.
            </p>

            {/* List of current columns */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 mb-5">
              {coaColumns.map((col) => {
                const isEditingThis = editingColumnId === col.id;
                return (
                  <div 
                    key={col.id} 
                    className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm transition-all"
                  >
                    {isEditingThis ? (
                      <div className="flex items-center gap-1.5 w-full">
                        <input 
                          type="text" 
                          value={editingColumnName} 
                          onChange={e => setEditingColumnName(e.target.value)} 
                          className="form-input text-xs py-1 px-2 flex-1"
                        />
                        <button 
                          onClick={() => handleSaveColumnRename(col.id)}
                          className="p-1 bg-emerald-500 hover:bg-emerald-600 text-white rounded transition-colors"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button 
                          onClick={() => {
                            setEditingColumnId(null);
                            setEditingColumnName('');
                          }}
                          className="p-1 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 rounded"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-col">
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                            {col.name}
                          </span>
                          <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mt-0.5">
                            {col.isSystem ? 'Locked Column' : 'Custom Category'}
                          </span>
                        </div>

                        <div className="flex items-center gap-1">
                          {(!col.isSystem && col.id !== 'id' && col.id !== 'name' && col.id !== 'type') ? (
                            <>
                              <button 
                                onClick={() => {
                                  setEditingColumnId(col.id);
                                  setEditingColumnName(col.name);
                                }}
                                className="p-1 hover:bg-blue-50 dark:hover:bg-slate-800 text-blue-500 rounded transition-colors"
                                title="Rename column"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button 
                                onClick={() => handleDeleteColumn(col.id)}
                                disabled={!canDelete}
                                title={canDelete ? 'Delete column' : 'Delete Transactions permission not granted'}
                                className="p-1 hover:bg-red-50 dark:hover:bg-slate-800 text-red-500 rounded transition-colors disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : (
                            <span className="text-[9px] bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-bold px-2 py-0.5 rounded select-none uppercase tracking-wide">
                              Locked
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Add new Column Form */}
            <div className="flex items-end gap-3 max-w-sm pt-4 border-t border-slate-100 dark:border-slate-800">
              <div className="flex-1">
                <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide mb-1.5">New Category Name</label>
                <input 
                  type="text" 
                  value={newColumnName} 
                  onChange={e => setNewColumnName(e.target.value)} 
                  placeholder="e.g. Department, Location, Tax Key" 
                  className="w-full form-input text-xs py-1.5 px-3"
                />
              </div>
              <button 
                onClick={handleAddColumn}
                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] px-4 py-2 rounded-lg transition-colors flex items-center gap-1.5 uppercase tracking-wide shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> Add Column
              </button>
            </div>
          </div>
        )}

        {showUploadChoice && pendingUploadAnalysis && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-3 sm:p-4">
            <div className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-7xl shadow-2xl border border-slate-200 dark:border-slate-700 max-h-[92vh] flex flex-col overflow-hidden">
              {/* Sticky Modal Header */}
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-700 flex justify-between items-center gap-4 shrink-0 bg-white dark:bg-slate-800">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base sm:text-lg font-bold text-slate-800 dark:text-slate-100">Review Uploaded Chart of Accounts</h3>
                    <span className="inline-flex items-center rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                      {pendingReviewAccounts.length} postable row{pendingReviewAccounts.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">{pendingUploadFileName || 'Uploaded file'} · Press Esc to close</p>
                </div>
                <button
                  type="button"
                  disabled={savingUpload}
                  onClick={() => { clearPendingUploadReview(); setReviewSearch(''); setReviewTypeFilter('All'); }}
                  className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg text-slate-400 disabled:opacity-40"
                  aria-label="Close upload review"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Scrollable Modal Body */}
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
                {/* Compact 4-Metric Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 bg-slate-50 dark:bg-slate-900/50 flex items-baseline justify-between">
                    <span className="text-[10px] uppercase font-bold text-slate-400">Accounts</span>
                    <span className="text-base font-bold font-mono tabular-nums text-slate-800 dark:text-slate-100">{pendingReviewAccounts.length}</span>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 bg-slate-50 dark:bg-slate-900/50 flex items-baseline justify-between">
                    <span className="text-[10px] uppercase font-bold text-slate-400">Types inferred</span>
                    <span className="text-base font-bold font-mono tabular-nums text-amber-600">{pendingUploadAnalysis.inferredTypes}</span>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 bg-slate-50 dark:bg-slate-900/50 flex items-baseline justify-between">
                    <span className="text-[10px] uppercase font-bold text-slate-400">Codes generated</span>
                    <span className="text-base font-bold font-mono tabular-nums text-indigo-600">{pendingUploadAnalysis.generatedCodes}</span>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 bg-slate-50 dark:bg-slate-900/50 flex items-baseline justify-between">
                    <span className="text-[10px] uppercase font-bold text-slate-400">Opening bals.</span>
                    <span className="text-base font-bold font-mono tabular-nums text-emerald-600">{pendingUploadAnalysis.detectedOpeningBalances}</span>
                  </div>
                </div>

                {/* Opening Balance Equilibrium Check */}
                {reviewOpeningEquilibrium.count > 0 && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                      reviewOpeningEquilibrium.balanced
                        ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-900 dark:text-emerald-200'
                        : 'border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      {reviewOpeningEquilibrium.balanced ? (
                        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      )}
                      <span>
                        {reviewOpeningEquilibrium.balanced
                          ? `Uploaded Opening Balances Balanced (${reviewOpeningEquilibrium.count} real accounts)`
                          : `Uploaded Opening Balances Differ by ₱${Math.abs(reviewOpeningEquilibrium.diff).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} — check Dr/Cr sides or balances below`}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                      <span>Dr: <b>₱{reviewOpeningEquilibrium.debit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></span>
                      <span>Cr: <b>₱{reviewOpeningEquilibrium.credit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></span>
                    </div>
                  </div>
                )}

                {/* Collapsible Smart Import Notes & Template Downloader (keeps review table above the fold) */}
                <details className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 px-3.5 py-2 text-xs">
                  <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-between gap-2">
                    <span>Smart Import Details &amp; Download Blank COA Template ({pendingUploadAnalysis.detectedColumns.length} detected column{pendingUploadAnalysis.detectedColumns.length === 1 ? '' : 's'})</span>
                  </summary>
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700 space-y-3">
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      <div className="font-semibold text-blue-700 dark:text-blue-300 mb-1">{pendingUploadAnalysis.detectedColumns.join(' • ')}</div>
                      Only postable/detail accounts are added into the default hierarchy for your taxpayer classification and industry. Depreciable PPE accounts automatically receive a linked <b>Accumulated Depreciation</b> contra sub-account directly under each PPE asset (excluding Land &amp; Construction in Progress) — including when re-classified as PPE below — and populate the Asset Lapsing schedule.
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_1.5fr_auto] gap-2 items-end">
                      <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Taxpayer classification
                        <select value={templateClassification} onChange={e => setTemplateClassification(e.target.value as 'Individual' | 'Non-Individual')} className="mt-1 w-full form-input text-xs py-1.5">
                          <option value="Individual">Individual</option>
                          <option value="Non-Individual">Non-Individual</option>
                        </select>
                      </label>
                      <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Business type
                        <select value={templateBusinessType} onChange={e => setTemplateBusinessType(e.target.value as keyof typeof COA_TEMPLATE_GROUPS)} className="mt-1 w-full form-input text-xs py-1.5">
                          {Object.keys(COA_TEMPLATE_GROUPS).map(type => <option key={type} value={type}>{type}</option>)}
                        </select>
                      </label>
                      <button type="button" onClick={() => downloadFixedCoaTemplate(templateClassification, templateBusinessType)} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-2 text-xs font-bold">
                        <Download className="w-3.5 h-3.5" /> Download template
                      </button>
                    </div>
                  </div>
                </details>

                {/* Editable Review Table */}
                {pendingReviewAccounts.length > 0 && (
                  <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                    <div className="px-3 py-2.5 bg-slate-100 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(['All', ...Array.from(new Set(pendingReviewAccounts.map(a => a.type)))]).map(t => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setReviewTypeFilter(t)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                              reviewTypeFilter === t
                                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                            }`}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={reviewSearch}
                          onChange={e => setReviewSearch(e.target.value)}
                          placeholder="Search code or title…"
                          className="pl-8 pr-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-indigo-500 w-52"
                        />
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <div className="min-w-[1060px]">
                        <div className="grid grid-cols-[28px_104px_minmax(150px,1.1fr)_105px_58px_minmax(85px,0.5fr)_minmax(145px,0.8fr)_minmax(160px,0.9fr)_120px_92px] gap-2 px-3 py-2 bg-slate-50 dark:bg-slate-900/60 text-[10px] uppercase font-bold tracking-wide text-slate-500 border-b border-slate-200 dark:border-slate-800">
                          <div>#</div><div>Code</div><div>Account Title</div><div>Type</div><div className="text-center">Side</div><div>1st Hierarchy</div><div>2nd Hierarchy</div><div>3rd Hierarchy</div><div className="text-right">Opening / Prev. Bal.</div><div className="text-center">Actions</div>
                        </div>
                        <div className="max-h-[42vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                          {pendingReviewAccounts.map((account, index) => {
                            if (reviewTypeFilter !== 'All' && account.type !== reviewTypeFilter) return null;
                            const q = reviewSearch.trim().toLowerCase();
                            if (q && !`${account.id} ${account.name} ${account.type}`.toLowerCase().includes(q)) return null;
                            const isReviewContra = isContraAssetSubAccount(account);
                            const siblingIndexes = isReviewContra
                              ? []
                              : pendingReviewAccounts
                                  .map((item, itemIndex) => (!isContraAssetSubAccount(item) && String(item.parentId || '') === String(account.parentId || '') ? itemIndex : -1))
                                  .filter(itemIndex => itemIndex >= 0);
                            const positionInGroup = siblingIndexes.indexOf(index);
                            const canMoveUp = !isReviewContra && positionInGroup > 0;
                            const canMoveDown = !isReviewContra && positionInGroup >= 0 && positionInGroup < siblingIndexes.length - 1;
                            const effectiveSide = account.normalSide || inferNormalSide(account.type, account.name);
                            const nominal = isNominalAccountType(account.type);
                            const balVal = nominal ? account.previousYearBalance : account.openingBalance;
                            const codeStr = String(account.id || '');
                            const codePrefix = codeStr.length > 3 ? codeStr.slice(0, -3) : '';
                            const codeSuffixValue = index in reviewCodeDrafts ? reviewCodeDrafts[index] : codeStr.slice(-3);
                            const upperCode = codeStr.trim().toUpperCase();
                            const isDuplicateCode =
                              pendingReviewAccounts.some(
                                (other, otherIdx) => otherIdx !== index && String(other.id || '').trim().toUpperCase() === upperCode
                              ) ||
                              reviewCategoryOptions.some(opt => String(opt.id || '').trim().toUpperCase() === upperCode);
                            const isAlphaFormat = currentClient.coaFormat === 'alphanumeric';
                            return (
                              <div key={index} className="grid grid-cols-[28px_104px_minmax(150px,1.1fr)_105px_58px_minmax(85px,0.5fr)_minmax(145px,0.8fr)_minmax(160px,0.9fr)_120px_92px] gap-2 px-3 py-1.5 items-center text-xs hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                                <div className="text-[10px] text-slate-400 font-mono">{index + 1}</div>
                                <div
                                  className={`flex items-center rounded-md border overflow-hidden font-mono text-xs ${
                                    isDuplicateCode
                                      ? 'border-red-500 ring-1 ring-red-400 bg-red-50 dark:bg-red-950/30'
                                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus-within:ring-1 focus-within:ring-indigo-500 focus-within:border-indigo-500'
                                  }`}
                                  title={
                                    isDuplicateCode
                                      ? `Duplicate code "${codeStr}" — edit the last 3 ${isAlphaFormat ? 'characters' : 'digits'} to make it unique`
                                      : `Prefix "${codePrefix}" is locked to its hierarchy; edit the last 3 ${isAlphaFormat ? 'alphanumeric characters' : 'digits'}`
                                  }
                                >
                                  {codePrefix && (
                                    <span className="px-1.5 py-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-900 select-none border-r border-slate-200 dark:border-slate-700">
                                      {codePrefix}
                                    </span>
                                  )}
                                  <input
                                    type="text"
                                    inputMode={isAlphaFormat ? 'text' : 'numeric'}
                                    maxLength={3}
                                    value={codeSuffixValue}
                                    onChange={e => updatePendingReviewCodeSuffix(index, e.target.value, false)}
                                    onBlur={e => updatePendingReviewCodeSuffix(index, e.target.value, true)}
                                    className="w-10 px-1 py-1 text-[11px] font-mono font-bold text-center text-indigo-700 dark:text-indigo-300 bg-transparent outline-none"
                                    aria-label={`Account code last 3 characters row ${index + 1}`}
                                  />
                                </div>
                                <div>
                                  <input
                                    type="text"
                                    value={account.name}
                                    onChange={e => updatePendingReviewField(index, { name: e.target.value })}
                                    className="w-full form-input text-xs py-1 px-2 bg-white dark:bg-slate-800 font-semibold"
                                    aria-label={`Account title row ${index + 1}`}
                                  />
                                </div>
                                <div>
                                  <select
                                    value={account.type}
                                    onChange={e => updatePendingReviewType(index, e.target.value)}
                                    className="w-full form-input text-xs py-1 px-1.5 bg-white dark:bg-slate-800"
                                  >
                                    {ACCOUNT_TYPES.filter(type => type !== (isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Equity' : 'Capital')).map(type => (
                                      <option key={type} value={type}>{type}</option>
                                    ))}
                                  </select>
                                </div>
                                <div className="text-center">
                                  <button
                                    type="button"
                                    onClick={() => updatePendingReviewField(index, { normalSide: effectiveSide === 'debit' ? 'credit' : 'debit' })}
                                    title="Click to toggle Debit / Credit normal side (useful for contra accounts)"
                                    className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase border transition-colors ${
                                      effectiveSide === 'debit'
                                        ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800'
                                        : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                    }`}
                                  >
                                    {effectiveSide === 'debit' ? 'Dr' : 'Cr'}
                                  </button>
                                </div>
                                {(() => {
                                  const parentReviewAccount = account.parentId
                                    ? pendingReviewAccounts.find(a => String(a.id) === String(account.parentId) && String(a.id) !== String(account.id))
                                    : undefined;
                                  if (parentReviewAccount) {
                                    return (
                                      <div className="col-span-3 flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 rounded-lg px-2.5 py-1 truncate" title={`Contra sub-account of ${parentReviewAccount.name} (${parentReviewAccount.id})`}>
                                        <span className="shrink-0">↳ Contra sub-account of</span>
                                        <span className="truncate font-bold">{parentReviewAccount.name}</span>
                                        <span className="font-mono text-[10px] opacity-75 shrink-0">({parentReviewAccount.id})</span>
                                      </div>
                                    );
                                  }
                                  const section = reviewCategoryOptions.filter(option => categoryAcceptsType(option.type, account.type));
                                  const first = section.find(option => option.depth === 0);
                                  const selectedIndex = section.findIndex(option => option.id === account.parentId);
                                  const selected = selectedIndex >= 0 ? section[selectedIndex] : undefined;
                                  const secondOptions = section.filter(option => option.depth === 1);
                                  let second = selected && selected.depth === 1 ? selected : undefined;
                                  if (selected && selected.depth >= 2) {
                                    for (let i = selectedIndex - 1; i >= 0; i--) { if (section[i].depth === 1) { second = section[i]; break; } }
                                  }
                                  const thirdOptions: typeof section = [];
                                  if (second) {
                                    for (let i = section.indexOf(second) + 1; i < section.length && section[i].depth >= 2; i++) thirdOptions.push(section[i]);
                                  }
                                  const third = selected && selected.depth >= 2 ? selected : undefined;
                                  const selectClass = 'w-full form-input text-xs py-1 px-1.5 bg-white dark:bg-slate-800 disabled:opacity-50';
                                  return (
                                    <>
                                      <div className="text-[10px] leading-4 font-semibold text-slate-600 dark:text-slate-300" title="Fixed — follows the account type">{first ? displayCoaAccountName(first.title) : '—'}</div>
                                      <div>
                                        <select
                                          value={second?.id || ''}
                                          disabled={secondOptions.length === 0}
                                          onChange={e => updatePendingReviewCategory(index, e.target.value || first?.id || '')}
                                          className={selectClass}
                                          title="Choose the 2nd hierarchy level"
                                        >
                                          <option value="">{secondOptions.length === 0 ? '—' : '(none)'}</option>
                                          {secondOptions.map(option => <option key={option.id} value={option.id}>{displayCoaAccountName(option.title)}</option>)}
                                        </select>
                                      </div>
                                      <div>
                                        <select
                                          value={third?.id || ''}
                                          disabled={thirdOptions.length === 0}
                                          onChange={e => updatePendingReviewCategory(index, e.target.value || second?.id || first?.id || '')}
                                          className={selectClass}
                                          title="Choose the 3rd hierarchy level"
                                        >
                                          <option value="">{thirdOptions.length === 0 ? '—' : '(none)'}</option>
                                          {thirdOptions.map(option => <option key={option.id} value={option.id}>{displayCoaAccountName(option.title)}</option>)}
                                        </select>
                                      </div>
                                    </>
                                  );
                                })()}
                                <div>
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={balVal !== undefined ? balVal : ''}
                                    placeholder="0.00"
                                    onChange={e => {
                                      const raw = e.target.value.trim();
                                      const parsed = raw === '' ? undefined : (Number.isFinite(parseFloat(raw)) ? parseFloat(raw) : 0);
                                      updatePendingReviewField(
                                        index,
                                        nominal
                                          ? { previousYearBalance: parsed, openingBalance: undefined }
                                          : { openingBalance: parsed, previousYearBalance: undefined }
                                      );
                                    }}
                                    className="w-full form-input text-xs py-1 px-2 text-right font-mono tabular-nums bg-white dark:bg-slate-800"
                                    title={nominal ? 'Previous Year Balance (Nominal)' : 'Opening Balance (Real)'}
                                  />
                                </div>
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => movePendingReviewAccount(index, -1)}
                                    disabled={!canMoveUp}
                                    className="p-1 rounded-md border border-slate-200 dark:border-slate-700 text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 disabled:opacity-30 disabled:cursor-not-allowed"
                                    title={canMoveUp ? 'Move up within account type' : 'Already first in this section'}
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => movePendingReviewAccount(index, 1)}
                                    disabled={!canMoveDown}
                                    className="p-1 rounded-md border border-slate-200 dark:border-slate-700 text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 disabled:opacity-30 disabled:cursor-not-allowed"
                                    title={canMoveDown ? 'Move down within account type' : 'Already last in this section'}
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removePendingReviewAccount(index)}
                                    className="p-1 rounded-md border border-slate-200 dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"
                                    title="Exclude this row from upload"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {pendingUploadAnalysis.warnings.length > 0 && (
                  <details className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/20 p-3">
                    <summary className="cursor-pointer text-xs font-bold text-amber-800 dark:text-amber-200">Show detection notes ({pendingUploadAnalysis.warnings.length})</summary>
                    <div className="mt-2 space-y-1 text-[11px] text-amber-700 dark:text-amber-300">{pendingUploadAnalysis.warnings.map((warning, idx) => <div key={idx}>• {warning}</div>)}</div>
                  </details>
                )}
              </div>

              {/* Sticky Modal Footer */}
              <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/60 shrink-0 flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  disabled={savingUpload || pendingReviewAccounts.length === 0}
                  onClick={() => applyPendingUpload(true)}
                  className="sm:flex-1 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold text-xs sm:text-sm px-4 py-2.5 rounded-lg transition-colors"
                >
                  {savingUpload ? 'Saving Chart of Accounts…' : 'Override — Replace Current COA'}
                </button>
                <button
                  type="button"
                  disabled={savingUpload || pendingReviewAccounts.length === 0}
                  onClick={() => applyPendingUpload(false)}
                  className="sm:flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold text-xs sm:text-sm px-4 py-2.5 rounded-lg transition-colors"
                >
                  {savingUpload ? 'Saving Chart of Accounts…' : 'Merge — Keep Existing + Add'}
                </button>
                <button
                  type="button"
                  disabled={savingUpload}
                  onClick={() => { clearPendingUploadReview(); setReviewSearch(''); setReviewTypeFilter('All'); }}
                  className="bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 disabled:opacity-50 text-slate-700 dark:text-slate-200 font-bold text-xs sm:text-sm px-4 py-2.5 rounded-lg transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {isAdding && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
            <div className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-lg shadow-2xl border border-slate-200 dark:border-slate-700 max-h-[90vh] flex flex-col overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-700 flex justify-between items-center shrink-0">
                <div>
                  <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">Add New Account</h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Create a postable ledger account or hierarchy group</p>
                </div>
                <button
                  type="button"
                  disabled={savingAdd}
                  onClick={() => { setIsAdding(false); resetAddForm(); }}
                  className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg text-slate-400 disabled:opacity-40"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                      Account Kind
                    </label>
                    <select
                      value={newAccountKind}
                      onChange={e => {
                        const kind = e.target.value as 'postable' | 'group';
                        setNewAccountKind(kind);
                        if (newParentId) setNewCode(suggestChildCode(newParentId, kind));
                      }}
                      className="w-full form-input text-xs"
                    >
                      <option value="postable">Postable (detail) account</option>
                      <option value="group">Hierarchy group (2nd / 3rd level)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                      Account Type <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={newType}
                      onChange={e => {
                        const nextType = e.target.value;
                        setNewType(nextType);
                        setNewNormalSide(inferNormalSide(nextType, newName));
                        if (newParentId) {
                          const p = accounts.find(a => a.id === newParentId);
                          if (p && p.type !== nextType) setNewParentId('');
                        }
                      }}
                      className="w-full form-input text-xs"
                    >
                      {coaTypeOptions
                        .filter(opt => opt.value !== (isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Equity' : 'Capital'))
                        .map(opt => (
                          <option key={opt.value} value={opt.value}>{opt.value}</option>
                        ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                    Parent Account {newAccountKind === 'group' ? <span className="text-rose-500">*</span> : '(Recommended)'}
                  </label>
                  <select
                    value={newParentId}
                    onChange={e => {
                      const pid = e.target.value;
                      setNewParentId(pid);
                      const parent = accounts.find(a => a.id === pid);
                      if (parent) {
                        setNewType(parent.type);
                        setNewNormalSide(inferNormalSide(parent.type, newName || parent.name));
                      }
                      if (pid) {
                        setNewCode(suggestChildCode(pid, newAccountKind));
                      }
                    }}
                    className="w-full form-input text-xs"
                  >
                    <option value="">{newAccountKind === 'group' ? '— Select a parent section/group —' : 'None (Top-Level Account)'}</option>
                    {(newAccountKind === 'group'
                      ? parentCandidates.filter(p => getAccountDepth(p) <= 1 && (p.isHeader || hierarchyNodeIds.has(p.id)))
                      : parentCandidates
                    ).map(p => (
                      <option key={p.id} value={p.id}>{displayCoaAccountName(p.name)} ({p.id})</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                      Account Code <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={newCode}
                      onChange={e => setNewCode(e.target.value.replace(/[^0-9A-Za-z_-]/g, ''))}
                      className="w-full form-input font-mono text-xs"
                      placeholder="e.g. 111400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                      Account Title <span className="text-rose-500">*</span>
                    </label>
                    <Combobox
                      value={newName}
                      onChange={(v: string) => {
                        setNewName(v);
                        const match = accounts.find(a => a.name === v);
                        if (match) {
                          setNewType(match.type);
                          setNewNormalSide(match.normalSide || inferNormalSide(match.type, v));
                        } else {
                          setNewNormalSide(inferNormalSide(newType, v));
                        }
                      }}
                      options={accounts.map(a => ({ id: a.id, label: displayCoaAccountName(a.name) }))}
                      placeholder="e.g. Cash in Bank - BDO"
                      inputClassName="w-full form-input text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                      Normal Entry
                    </label>
                    <select
                      value={newNormalSide}
                      onChange={e => setNewNormalSide(e.target.value as 'debit' | 'credit')}
                      className="w-full form-input text-xs capitalize"
                    >
                      <option value="debit">Debit</option>
                      <option value="credit">Credit</option>
                    </select>
                  </div>
                  {newAccountKind === 'postable' && (
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                        {isNominalAccountType(newType) ? 'Prev. Year Balance (₱)' : 'Opening Balance (₱)'}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={newOpeningBalance}
                        onChange={e => setNewOpeningBalance(e.target.value)}
                        className="w-full form-input font-mono tabular-nums text-right text-xs"
                        placeholder="0.00 (optional)"
                      />
                    </div>
                  )}
                </div>

                {/* Dynamically Render Custom Columns / Categories */}
                {coaColumns.filter(col => !col.isSystem && col.id !== 'normalSide').map(col => (
                  <div key={col.id}>
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">{col.name}</label>
                    <input
                      type="text"
                      value={newCustomValues[col.id] || ''}
                      onChange={e => setNewCustomValues({
                        ...newCustomValues,
                        [col.id]: e.target.value
                      })}
                      placeholder={`Enter ${col.name}`}
                      className="w-full form-input text-xs"
                    />
                  </div>
                ))}
              </div>

              <div className="px-6 py-3.5 bg-slate-50/80 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-700 flex gap-2.5 justify-end shrink-0">
                <button
                  type="button"
                  disabled={savingAdd}
                  onClick={() => { setIsAdding(false); resetAddForm(); }}
                  className="px-4 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold rounded-xl text-xs transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingAdd}
                  onClick={handleAddAccount}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs transition-colors shadow-sm"
                >
                  {savingAdd ? 'Saving…' : 'Save Account'}
                </button>
              </div>
            </div>
          </div>
        )}

        {editingId !== null && (() => {
          const editingAccount = accounts.find(a => a.id === editingId);
          const isEditingRollupOrHeader = Boolean(editingAccount?.isHeader || ((childrenByParent.get(editingId)?.length || 0) > 0 && !hasOnlyContraChildren(editingId)));
          return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
            <div className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-lg shadow-2xl border border-slate-200 dark:border-slate-700 max-h-[90vh] flex flex-col overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-700 flex justify-between items-center shrink-0">
                <div>
                  <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">Edit Account Details</h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">{editingId}</p>
                </div>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingId(null)}
                  className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg text-slate-400 disabled:opacity-40"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Tabs */}
              <div className="px-6 flex items-center gap-1 border-b border-slate-200 dark:border-slate-700 shrink-0">
                <button
                  type="button"
                  onClick={() => setEditModalTab('details')}
                  className={cn(
                    "px-3 py-2.5 text-xs font-bold uppercase tracking-wide border-b-2 -mb-px transition-colors",
                    editModalTab === 'details'
                      ? "border-blue-500 text-blue-600 dark:text-blue-400"
                      : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  )}
                >
                  Details
                </button>
                {!isEditingRollupOrHeader && (
                  <button
                    type="button"
                    onClick={() => setEditModalTab('openingBalance')}
                    className={cn(
                      "px-3 py-2.5 text-xs font-bold uppercase tracking-wide border-b-2 -mb-px transition-colors",
                      editModalTab === 'openingBalance'
                        ? "border-blue-500 text-blue-600 dark:text-blue-400"
                        : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    )}
                  >
                    {isNominalAccountType(editType) ? 'Previous Year Balance' : 'Opening Balance'}
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto px-6 py-4">
                {editModalTab === 'details' ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                          Account Code <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={editCode}
                          onChange={e => setEditCode(e.target.value.replace(/[^0-9A-Za-z_-]/g, ''))}
                          className="w-full form-input font-mono text-xs"
                          placeholder="e.g. 111200"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                          Account Title <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={editName}
                          onChange={e => setEditName(e.target.value)}
                          className="w-full form-input text-xs"
                          placeholder="e.g. Cash in Bank"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                          Account Type <span className="text-rose-500">*</span>
                        </label>
                        <select
                          value={editType}
                          onChange={e => {
                            const nextType = e.target.value;
                            setEditType(nextType);
                            setEditNormalSide(inferNormalSide(nextType, editName));
                            if (editParentId) {
                              const p = accounts.find(a => a.id === editParentId);
                              if (p && p.type !== nextType) setEditParentId('');
                            }
                          }}
                          className="w-full form-input text-xs"
                        >
                          {coaTypeOptions
                            .filter(opt => opt.value === editType || opt.value !== (isIndividualTaxpayer(currentClient?.taxpayerClassification, currentClient?.taxpayerSubClassification) ? 'Equity' : 'Capital'))
                            .map(opt => (
                              <option key={opt.value} value={opt.value}>{opt.value}</option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                          Normal Entry
                        </label>
                        <select
                          value={editNormalSide}
                          onChange={e => setEditNormalSide(e.target.value as 'debit' | 'credit')}
                          className="w-full form-input text-xs capitalize"
                        >
                          <option value="debit">Debit</option>
                          <option value="credit">Credit</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                        Parent Account (Optional)
                      </label>
                      <select
                        value={editParentId}
                        onChange={e => {
                          const pid = e.target.value;
                          setEditParentId(pid);
                          const parent = accounts.find(a => a.id === pid);
                          if (parent && parent.type !== editType) {
                            setEditType(parent.type);
                            setEditNormalSide(inferNormalSide(parent.type, editName));
                          }
                        }}
                        className="w-full form-input text-xs"
                      >
                        <option value="">None (Top-Level Account)</option>
                        {editParentCandidates.map(p => (
                          <option key={p.id} value={p.id}>{displayCoaAccountName(p.name)} ({p.id})</option>
                        ))}
                      </select>
                    </div>

                    {/* Dynamically Render Custom Columns / Categories */}
                    {coaColumns.filter(col => !col.isSystem && col.id !== 'normalSide').map(col => (
                      <div key={col.id}>
                        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">{col.name}</label>
                        <input
                          type="text"
                          value={editCustomValues[col.id] || ''}
                          onChange={e => setEditCustomValues({
                            ...editCustomValues,
                            [col.id]: e.target.value
                          })}
                          placeholder={`Enter ${col.name}`}
                          className="w-full form-input text-xs"
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide mb-1.5">
                        {isNominalAccountType(editType) ? 'Previous Year Balance (₱)' : 'Opening Balance (₱)'}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={editOpeningBalance}
                        onChange={e => setEditOpeningBalance(e.target.value)}
                        className="w-full form-input font-mono tabular-nums text-right text-sm"
                        placeholder="0.00"
                      />
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                        {isNominalAccountType(editType)
                          ? 'Income, Costs, and Expense accounts reset each fiscal year. This figure is stored as the comparative Prior Year Balance on the Income Statement.'
                          : 'Starting balance as of the beginning of the accounting period. Flows into the General Ledger, Trial Balance, and Balance Sheet (total Opening Debits must equal Opening Credits).'}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="px-6 py-3.5 bg-slate-50/80 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-700 flex gap-2.5 justify-end shrink-0">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingId(null)}
                  className="px-4 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold rounded-xl text-xs transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => handleSaveEdit(editingId)}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs transition-colors shadow-sm"
                >
                  {savingEdit ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </div>
          </div>
          );
        })()}

        <div>
          {/* Main COA Filter, Search & Hierarchy Controls */}
          <div className="no-print mb-3 flex flex-wrap items-center justify-between gap-2.5 px-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTypeFilter('All')}
                className={cn(
                  'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors border',
                  typeFilter === 'All'
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                    : 'bg-surface text-text-secondary border-border hover:bg-surface-subtle'
                )}
              >
                All ({accounts.filter(a => showHiddenAccounts || !a.hidden).length})
              </button>
              {availableFilterTypes.map(type => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setTypeFilter(type)}
                  className={cn(
                    'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors border',
                    typeFilter === type
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                      : 'bg-surface text-text-secondary border-border hover:bg-surface-subtle'
                  )}
                >
                  {type}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={coaSearch}
                  onChange={e => setCoaSearch(e.target.value)}
                  placeholder="Search code or title…"
                  className="pl-8 pr-7 py-1.5 text-xs rounded-lg border border-border bg-surface text-text-primary outline-none focus:ring-1 focus:ring-brand-500 w-52"
                />
                {coaSearch && (
                  <button
                    type="button"
                    onClick={() => setCoaSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {allCollapsibleIds.length > 0 && (
                <button
                  type="button"
                  onClick={toggleCollapseAll}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border bg-surface text-text-secondary hover:bg-surface-subtle text-xs font-semibold transition-colors"
                  title={allParentsCollapsed ? 'Expand all hierarchy groups' : 'Collapse all hierarchy groups'}
                >
                  {allParentsCollapsed ? <ChevronsUpDown className="w-3.5 h-3.5" /> : <ChevronsDownUp className="w-3.5 h-3.5" />}
                  <span>{allParentsCollapsed ? 'Expand All' : 'Collapse All'}</span>
                </button>
              )}
              {hiddenAccountCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHiddenAccounts(v => !v)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors',
                    showHiddenAccounts
                      ? 'border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-700'
                      : 'border-border bg-surface text-text-secondary hover:bg-surface-subtle'
                  )}
                >
                  {showHiddenAccounts ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span>Hidden ({hiddenAccountCount})</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full min-w-[860px] text-left border-collapse">
              <thead>
                <tr className="bg-surface-muted border-b border-border text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                  {visibleCoaColumns.map(col => {
                    let widthClass = "";
                    if (col.id === 'id') widthClass = "w-[110px]";
                    if (col.id === 'type') widthClass = "w-[140px]";
                    if (col.id === 'normalSide') widthClass = "w-[130px]";
                    return (
                      <th key={col.id} className={cn("px-4 py-3 leading-5 whitespace-nowrap", widthClass)}>
                        {col.name}
                      </th>
                    );
                  })}
                  <th className="px-4 py-3 text-right w-[200px]">Running Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {displayRows.length === 0 ? (
                  <tr>
                    <td colSpan={visibleCoaColumns.length + 1} className="px-4 py-16 text-center">
                      <ClipboardList className="w-8 h-8 mx-auto text-text-muted mb-2" />
                      <p className="text-sm font-semibold text-text-secondary">
                        {coaSearch ? `No accounts matching "${coaSearch}"` : 'No accounts found'}
                      </p>
                      <p className="text-xs text-text-muted mt-1">
                        {coaSearch ? 'Try a different code, title, or clear the filter.' : 'Add an account to get started.'}
                      </p>
                    </td>
                  </tr>
                ) : (
                  displayRows.map((account, index) => {
                    const balanceValue = displayedBalance(account);
                    const hierarchyDepth = getAccountDepth(account);
                    const hierarchyIndent = 16 + hierarchyDepth * 20;
                    const hasChildren = (childrenByParent.get(account.id)?.length || 0) > 0;
                    const isSectionHeader = hierarchyDepth === 0 && (account.isHeader || hasChildren);
                    const isSubHeader = hierarchyDepth === 1 && (account.isHeader || hasChildren);
                    const effectiveNormalSide = account.normalSide || inferNormalSide(account.type, account.name);
                    const isContra = !account.isHeader && !hasChildren && effectiveNormalSide !== getNormalSide(account.type);

                    return (
                      <tr
                        key={account.id}
                        className={cn(
                          "group hover:bg-surface-muted transition-colors",
                          isSectionHeader && "bg-slate-100/80 dark:bg-slate-800/70 border-t-2 border-slate-200 dark:border-slate-700",
                          isSubHeader && "bg-slate-50/70 dark:bg-slate-900/50",
                          account.hidden && "opacity-60"
                        )}
                      >
                        {visibleCoaColumns.map(col => {
                          if (col.id === 'id') {
                            return (
                              <td key={col.id} className="px-4 py-2.5 font-mono text-text-secondary text-[13px] font-medium tabular-nums whitespace-nowrap">
                                {account.id}
                              </td>
                            );
                          }
                          if (col.id === 'name') {
                            return (
                              <td
                                key={col.id}
                                className={cn(
                                  "px-4 py-2.5 font-sans leading-6",
                                  isSectionHeader
                                    ? "font-extrabold text-text-primary text-xs uppercase tracking-wider"
                                    : isSubHeader
                                    ? "font-bold text-text-primary text-xs uppercase tracking-wide"
                                    : hasChildren
                                    ? "font-semibold text-text-primary text-sm"
                                    : "font-medium text-text-primary text-sm"
                                )}
                                style={{ paddingLeft: `${hierarchyIndent}px` }}
                              >
                                <span className="inline-flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                                    {hasChildren ? (
                                      <button
                                        type="button"
                                        onClick={() => toggleAccountCollapse(account.id)}
                                        aria-expanded={!collapsedAccountIds.has(account.id)}
                                        aria-label={`${collapsedAccountIds.has(account.id) ? 'Expand' : 'Collapse'} ${displayCoaAccountName(account.name)}`}
                                        title={`${collapsedAccountIds.has(account.id) ? 'Expand' : 'Collapse'} this hierarchy`}
                                        className="no-print inline-flex h-4 w-4 items-center justify-center rounded text-text-muted hover:bg-surface-subtle hover:text-text-primary focus:outline-none focus:ring-1 focus:ring-brand-500"
                                      >
                                        {collapsedAccountIds.has(account.id) ? <Plus className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
                                      </button>
                                    ) : null}
                                  </span>
                                  <span>{displayCoaAccountName(account.name)}</span>
                                  {lockedHierarchyIds.has(account.id) && <Lock className="no-print w-3 h-3 text-slate-400" aria-label="Fixed hierarchy" />}
                                  {isContra && (
                                    <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800">
                                      Contra
                                    </span>
                                  )}
                                  {account.hidden && (
                                    canCoaAction('edit') ? (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const restored = accounts.map(a => (a.id === account.id ? { ...a, hidden: false } : a));
                                          const ok = await handleSaveAccounts(restored);
                                          if (ok) showToast(`Restored "${account.name}"`);
                                        }}
                                        className="no-print inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-blue-100 dark:hover:bg-blue-900/40"
                                        title="Click to unhide / restore account"
                                      >
                                        Hidden · Restore
                                      </button>
                                    ) : (
                                      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                                        Hidden
                                      </span>
                                    )
                                  )}
                                </span>
                              </td>
                            );
                          }
                          if (col.id === 'type') {
                            return (
                              <td key={col.id} className="px-4 py-2.5">
                                <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset', typeBadgeClass(account.type))}>{account.type}</span>
                              </td>
                            );
                          }
                          if (col.id === 'normalSide') {
                            return (
                              <td key={col.id} className="px-4 py-2.5 text-xs text-text-secondary font-semibold capitalize">
                                {effectiveNormalSide}
                              </td>
                            );
                          }
                          return (
                            <td key={col.id} className="px-4 py-2.5 text-sm text-text-primary">
                              {account[col.id] != null && account[col.id] !== ''
                                ? account[col.id]
                                : <span className="text-slate-400 dark:text-slate-600">—</span>}
                            </td>
                          );
                        })}
                        <td className="px-4 py-3 text-right font-mono text-text-primary text-sm font-semibold tabular-nums">
                          <div className="flex items-center justify-end gap-2.5">
                            {balanceValue === null ? (
                              <span className="text-text-muted/40">—</span>
                            ) : (
                              <span className={cn(balanceValue < 0 && 'text-danger-600 dark:text-rose-400')}>
                                {balanceValue < 0 ? '−' : ''}₱{Math.abs(balanceValue).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            )}
                            
                            <div
                              className="no-print relative ml-2 shrink-0"
                              ref={openActionMenuId === account.id ? actionMenuRef : undefined}
                            >
                              <button
                                type="button"
                                onClick={() => setOpenActionMenuId(openActionMenuId === account.id ? null : account.id)}
                                aria-label={`Actions for ${displayCoaAccountName(account.name)}`}
                                aria-expanded={openActionMenuId === account.id}
                                className={cn(
                                  "p-1.5 rounded-md transition-colors",
                                  openActionMenuId === account.id
                                    ? "bg-surface-subtle text-text-primary ring-1 ring-border"
                                    : "text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 hover:bg-surface-subtle"
                                )}
                                title="Account actions"
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>

                              {openActionMenuId === account.id && (
                                <div className={cn("absolute right-0 w-48 bg-surface border border-border rounded-lg shadow-pop py-1 z-30 text-left font-sans", index >= displayRows.length - 2 && displayRows.length > 3 ? "bottom-full mb-1" : "top-full mt-1")}>
                                  {lockedHierarchyIds.has(account.id) ? (
                                    <>
                                    <div className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-500 dark:text-slate-400 cursor-default" title={FIXED_HIERARCHY_MESSAGE}>
                                      <Lock className="w-3.5 h-3.5 shrink-0" />
                                      Fixed hierarchy
                                    </div>
                                    {canCoaAction('add') && (
                                      <button
                                        type="button"
                                        onClick={() => openAddSubAccount(account)}
                                        className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/30 transition-colors"
                                      >
                                        <Plus className="w-3.5 h-3.5 shrink-0" />
                                        Add Sub-Account
                                      </button>
                                    )}
                                    {!undeletableHierarchyIds.has(account.id) && canCoaAction('delete') && (
                                      <>
                                        <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            handleDelete(account.id);
                                            setOpenActionMenuId(null);
                                          }}
                                          disabled={!canDelete}
                                          title={
                                            !canDelete
                                              ? 'Delete Transactions permission not granted'
                                              : postedAccountIds.has(String(account.id))
                                              ? 'Account has posted transactions — clicking will archive/hide it to preserve audit trail'
                                              : 'Delete Account'
                                          }
                                          className={cn(
                                            "w-full flex items-center gap-2 px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed",
                                            postedAccountIds.has(String(account.id))
                                              ? "text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-900/30"
                                              : "text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30"
                                          )}
                                        >
                                          {postedAccountIds.has(String(account.id)) ? (
                                            <>
                                              <EyeOff className="w-3.5 h-3.5 shrink-0" />
                                              Archive (Has Postings)
                                            </>
                                          ) : (
                                            <>
                                              <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                              Delete Account
                                            </>
                                          )}
                                        </button>
                                      </>
                                    )}
                                    </>
                                  ) : (
                                    <>
                                    {canCoaAction('add') && (account.isHeader || hasChildren) && (
                                      <button
                                        type="button"
                                        onClick={() => openAddSubAccount(account)}
                                        className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/30 transition-colors"
                                      >
                                        <Plus className="w-3.5 h-3.5 shrink-0" />
                                        Add Sub-Account
                                      </button>
                                    )}
                                    {canCoaAction('edit') && <button
                                      type="button"
                                      onClick={() => {
                                        setEditingId(account.id);
                                        setEditCode(account.id);
                                        setEditName(displayCoaAccountName(account.name));
                                        setEditType(account.type);
                                        setEditNormalSide(account.normalSide || inferNormalSide(account.type, account.name));
                                        setEditParentId(account.parentId || '');
                                        {
                                          const v = isNominalAccountType(account.type) ? (account.previousYearBalance ?? account.openingBalance) : account.openingBalance;
                                          setEditOpeningBalance(v !== undefined ? String(v) : '');
                                        }
                                        setEditModalTab('details');

                                        // Collect custom fields
                                        const editingMap: Record<string, string> = {};
                                        coaColumns.forEach(c => {
                                          if (!c.isSystem && c.id !== 'normalSide') {
                                            editingMap[c.id] = account[c.id] || '';
                                          }
                                        });
                                        setEditCustomValues(editingMap);
                                        setOpenActionMenuId(null);
                                      }}
                                      className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors"
                                    >
                                      <Edit2 className="w-3.5 h-3.5 shrink-0" />
                                      Edit Account
                                    </button>}
                                    {canCoaAction('edit') && (
                                      <>
                                      {(() => {
                                        const rowSiblings = displayRows.filter(r => String(r.parentId || '') === String(account.parentId || ''));
                                        const sibIdx = rowSiblings.findIndex(r => r.id === account.id);
                                        const disableUp = sibIdx <= 0;
                                        const disableDown = sibIdx === -1 || sibIdx >= rowSiblings.length - 1;
                                        return (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            void handleMoveUp(account.id);
                                            setOpenActionMenuId(null);
                                          }}
                                          disabled={disableUp}
                                          className={cn(
                                            "w-full flex items-center gap-2 px-3 py-2 text-xs font-medium transition-colors",
                                            disableUp
                                              ? "text-slate-300 dark:text-slate-700 cursor-not-allowed"
                                              : "text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/30"
                                          )}
                                        >
                                          <ArrowUp className="w-3.5 h-3.5 shrink-0" />
                                          Move Up
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            void handleMoveDown(account.id);
                                            setOpenActionMenuId(null);
                                          }}
                                          disabled={disableDown}
                                          className={cn(
                                            "w-full flex items-center gap-2 px-3 py-2 text-xs font-medium transition-colors",
                                            disableDown
                                              ? "text-slate-300 dark:text-slate-700 cursor-not-allowed"
                                              : "text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/30"
                                          )}
                                        >
                                          <ArrowDown className="w-3.5 h-3.5 shrink-0" />
                                          Move Down
                                        </button>
                                      </>
                                        );
                                      })()}
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            const nextHidden = !account.hidden;
                                            const updated = accounts.map(a => (a.id === account.id ? { ...a, hidden: nextHidden } : a));
                                            setOpenActionMenuId(null);
                                            const ok = await handleSaveAccounts(updated);
                                            if (ok) showToast(nextHidden ? `Hidden "${displayCoaAccountName(account.name)}"` : `Restored "${displayCoaAccountName(account.name)}"`);
                                          }}
                                          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                                        >
                                          {account.hidden ? (
                                            <>
                                              <Eye className="w-3.5 h-3.5 shrink-0" />
                                              Restore Account
                                            </>
                                          ) : (
                                            <>
                                              <EyeOff className="w-3.5 h-3.5 shrink-0" />
                                              Hide Account
                                            </>
                                          )}
                                        </button>
                                      </>
                                    )}
                                    {canCoaAction('delete') && (
                                      <>
                                        <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            handleDelete(account.id);
                                            setOpenActionMenuId(null);
                                          }}
                                          disabled={!canDelete}
                                          title={
                                            !canDelete
                                              ? 'Delete Transactions permission not granted'
                                              : postedAccountIds.has(String(account.id))
                                              ? 'Account has posted transactions — clicking will archive/hide it to preserve audit trail'
                                              : 'Delete Account'
                                          }
                                          className={cn(
                                            "w-full flex items-center gap-2 px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed",
                                            postedAccountIds.has(String(account.id))
                                              ? "text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-900/30"
                                              : "text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30"
                                          )}
                                        >
                                          {postedAccountIds.has(String(account.id)) ? (
                                            <>
                                              <EyeOff className="w-3.5 h-3.5 shrink-0" />
                                              Archive (Has Postings)
                                            </>
                                          ) : (
                                            <>
                                              <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                              Delete Account
                                            </>
                                          )}
                                        </button>
                                      </>
                                    )}
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
          </div>
    </div>
  );
}
