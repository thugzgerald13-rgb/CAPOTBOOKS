import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from './ui/PageHeader';
import { Modal } from './ui/Modal';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { entryDateKey, getClientLegalDisplayName, glAccountBalanceBefore } from '../lib/accountingBalances';
import { generateCSV, parseDateToISO } from '../lib/utils';
import { categoryTitleKey } from '../lib/coaCategory';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts, glOpeningBalance } from '../lib/journalDefaults';
import {
  Wrench,
  Plus,
  Trash2,
  Calculator,
  X,
  Check,
  Printer,
  FileDown,
  RotateCcw,
  Search,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Layers,
  List,
  BookOpen,
  Eye,
  ExternalLink,
  Send,
} from 'lucide-react';
import type { AssetLapsingEntry, CoaAccount, GeneralLedgerAccount, JournalVoucher, JournalVoucherLine } from '../types';
import {
  DEPRECIATION_METHODS,
  computeAssetLapsingRow,
  getLocalTodayISO,
  type DepreciableAsset,
  type DepreciationMethod,
} from '../lib/depreciation';

interface AssetLocalMeta {
  method?: DepreciationMethod;
  disposed?: boolean;
  disposalDate?: string;
  disposalProceeds?: number;
  usefulLifeYears?: number;
  salvageValue?: number;
}

interface GlSourcedAssetEntry extends AssetLapsingEntry {
  fromGl?: boolean;
  isOpeningBalance?: boolean;
  glAccountId?: string;
  glBeginningAccumDepr?: number;
  nonDepreciable?: boolean;
  nonDepreciableReason?: 'CIP' | 'Land' | null;
  isOpeningComposition?: boolean;
  parentOpeningId?: string;
  hasCompositions?: boolean;
  allocatedCost?: number;
  allocatedBegAccum?: number;
  glParticulars?: string;
  glSource?: string;
  glPartyName?: string;
}

interface SubledgerTxRow {
  id: string;
  date: string;
  refNo: string;
  particulars: string;
  source: string;
  debit: number;
  credit: number;
  runningBalance: number;
}

function sanitizeCsvCell(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.replace(/^[\t\r]+/, '');
  if (/^[=+\-@\t\r]/.test(value) || /^[=+\-@]/.test(trimmed)) {
    return `'${value}`;
  }
  return value;
}

function computeEffectiveAssetRow(row: GlSourcedAssetEntry, targetAsOfDate: string) {
  const baseCalc = computeAssetLapsingRow(row as DepreciableAsset, targetAsOfDate);
  if (row.nonDepreciable) {
    const cost = Math.max(0, Number(row.cost) || 0);
    return {
      ...baseCalc,
      priorAccumulated: 0,
      currentYearDepreciation: 0,
      endingAccumulated: 0,
      netCarryingValue: baseCalc.isDisposedAsOf ? 0 : Math.round(cost * 100) / 100,
      isFullyDepreciated: false,
      disposalGain: baseCalc.isDisposedAsOf
        ? Math.round(((Number(row.disposalProceeds) || 0) - cost) * 100) / 100
        : 0,
    };
  }
  if ((row.isOpeningBalance || row.isOpeningComposition) && (row.glBeginningAccumDepr || 0) > 0) {
    const cost = Math.max(0, Number(row.cost) || 0);
    const salvage = Math.max(0, Math.min(cost, Number(row.salvageValue) || 0));
    const depreciable = Math.max(0, cost - salvage);
    const begAccum = Math.round(Math.min(depreciable, Number(row.glBeginningAccumDepr) || 0) * 100) / 100;
    const remainingDepreciable = Math.max(0, Math.round((depreciable - begAccum) * 100) / 100);
    const cyDepr = Math.round(Math.min(remainingDepreciable, baseCalc.currentYearDepreciation) * 100) / 100;
    const endAccum = Math.round((begAccum + cyDepr) * 100) / 100;
    const nbv = baseCalc.isDisposedAsOf ? 0 : Math.round(Math.max(0, cost - endAccum) * 100) / 100;
    const isFullyDepreciated = !baseCalc.isDisposedAsOf && endAccum >= depreciable - 0.005 && depreciable > 0;
    const disposalGain = baseCalc.isDisposedAsOf
      ? Math.round(((Number(row.disposalProceeds) || 0) - Math.max(0, cost - endAccum)) * 100) / 100
      : 0;
    return {
      ...baseCalc,
      priorAccumulated: begAccum,
      currentYearDepreciation: cyDepr,
      endingAccumulated: endAccum,
      netCarryingValue: nbv,
      isFullyDepreciated,
      disposalGain,
    };
  }
  return baseCalc;
}

function buildGlRunningTransactions(
  glAcc: GeneralLedgerAccount | undefined,
  openingBalance: number,
  normalSide: 'debit' | 'credit',
  asOfDate?: string,
): SubledgerTxRow[] {
  const rows: SubledgerTxRow[] = [];
  let running = Math.round((Number(openingBalance) || 0) * 100) / 100;
  if (Math.abs(running) >= 0.005) {
    rows.push({
      id: 'opening',
      date: 'Opening',
      refNo: 'BEG BAL',
      particulars: 'Beginning Balance (Chart of Accounts)',
      source: 'Opening Balance',
      debit: normalSide === 'debit' && running > 0 ? running : 0,
      credit: normalSide === 'credit' && running > 0 ? running : 0,
      runningBalance: running,
    });
  }
  const sorted = [...(glAcc?.entries || [])]
    .filter((e) => {
      if (!asOfDate) return true;
      const d = entryDateKey(e);
      return !d || d <= asOfDate;
    })
    .sort((a, b) => entryDateKey(a).localeCompare(entryDateKey(b)));
  for (const e of sorted) {
    const dr = parseGlNum(e.debit);
    const cr = parseGlNum(e.credit);
    if (dr < 0.005 && cr < 0.005) continue;
    running = Math.round((running + (normalSide === 'debit' ? dr - cr : cr - dr)) * 100) / 100;
    const isDr = dr >= cr;
    rows.push({
      id: e.id || `${entryDateKey(e)}-${rows.length}`,
      date: entryDateKey(e) || (isDr ? e.dateDr : e.dateCr) || '—',
      refNo: (isDr ? e.refDr : e.refCr) || e.refDr || e.refCr || '—',
      particulars: (isDr ? e.particularsDr : e.particularsCr) || e.particularsDr || e.particularsCr || e.partyName || 'GL Entry',
      source: e.autoSource || 'General Ledger',
      debit: Math.round(dr * 100) / 100,
      credit: Math.round(cr * 100) / 100,
      runningBalance: running,
    });
  }
  return rows;
}

function buildAssetYearByYearRollforward(asset: GlSourcedAssetEntry, asOfDate: string) {
  const startYear = Number((asset.datePurchased || asOfDate).slice(0, 4)) || Number(asOfDate.slice(0, 4));
  const lifeYears = Math.max(1, Math.ceil(Number(asset.usefulLifeYears) || 5));
  const asOfYear = Number(asOfDate.slice(0, 4)) || startYear;
  const endYear = Math.max(asOfYear, startYear + lifeYears);
  const rows: Array<{
    year: number;
    asOf: string;
    priorAccum: number;
    yearDepr: number;
    endingAccum: number;
    nbv: number;
    isCurrent: boolean;
  }> = [];
  for (let y = startYear; y <= endYear; y++) {
    const yDate = y === asOfYear ? asOfDate : `${y}-12-31`;
    const c = computeEffectiveAssetRow(asset, yDate);
    rows.push({
      year: y,
      asOf: yDate,
      priorAccum: c.priorAccumulated,
      yearDepr: c.currentYearDepreciation,
      endingAccum: c.endingAccumulated,
      nbv: c.netCarryingValue,
      isCurrent: y === asOfYear,
    });
    if (c.isDisposedAsOf && y >= Number((asset.disposalDate || '').slice(0, 4) || y)) break;
  }
  return rows;
}

const PPE_ROOT_KEYS = new Set([
  'propertyplantandequipment',
  'propertyplantequipment',
  'ppe',
]);

const parseGlNum = (v: unknown) => parseFloat(String(v ?? '').replace(/,/g, '')) || 0;

function isContraDepreciationAccount(name: string, normalSide?: string): boolean {
  if (normalSide === 'credit') return true;
  return /accumulated\s+depreciation|accum\.?\s+depr/i.test(name || '');
}

/**
 * PAS 16: Construction in Progress (CIP) / Assets Under Construction are not
 * available for use yet and therefore must NOT be depreciated.
 */
function isConstructionInProgress(name: string): boolean {
  return /\b(construction\s+in\s+progress|assets?\s+under\s+construction|cip)\b/i.test(name || '');
}

/**
 * PAS 16: Land has an indefinite useful life and is NOT depreciable.
 * Land Improvements / Leasehold Improvements and composite Building/Structure
 * accounts remain depreciable and are NOT excluded.
 */
function isLandAccount(name: string): boolean {
  const clean = (name || '').trim();
  if (!clean) return false;
  if (/\b(improvements?|imp\.?|building|buildings|bldg|structure|structures|machinery|equipment|parking)\b/i.test(clean)) {
    return false;
  }
  if (/^(freehold\s+|raw\s+)?(land|lands|lot|lots)(\s*[-–:(]|$)/i.test(clean)) return true;
  return /\b(land|lands|lot|lots|freehold\s+land|raw\s+land|real\s+estate\s+land)\b/i.test(clean);
}

function getNonDepreciableReason(name: string): 'CIP' | 'Land' | null {
  if (isConstructionInProgress(name)) return 'CIP';
  if (isLandAccount(name)) return 'Land';
  return null;
}

type DeprExpenseCategory = 'cost' | 'admin' | 'selling';

interface CoaDeprExpenseAccount {
  id: string;
  name: string;
  category: DeprExpenseCategory;
  categoryLabel: string;
  shortLabel: string;
  parentPath: string;
}

const DEPR_CATEGORY_ORDER: DeprExpenseCategory[] = ['cost', 'admin', 'selling'];

const DEPR_CATEGORY_META: Record<
  DeprExpenseCategory,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  cost: {
    label: 'Cost (Direct / COGS / COS)',
    shortLabel: 'Cost',
    badgeClass:
      'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  },
  admin: {
    label: 'Admin / General / Operating',
    shortLabel: 'Admin / Operating',
    badgeClass:
      'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800',
  },
  selling: {
    label: 'Selling & Distribution',
    shortLabel: 'Selling & Dist.',
    badgeClass:
      'bg-purple-100 dark:bg-purple-900/50 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800',
  },
};

const PPE_DEPR_MAP_STORAGE_PREFIX = 'capot_asset_lapsing_depr_map_v1_';
const PPE_ACCUM_MAP_STORAGE_PREFIX = 'capot_asset_lapsing_accum_map_v1_';

function loadPpeDeprAccountMap(clientId: string): Record<string, string> {
  if (!clientId) return {};
  try {
    const raw = window.localStorage.getItem(`${PPE_DEPR_MAP_STORAGE_PREFIX}${clientId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePpeDeprAccountMap(clientId: string, map: Record<string, string>): boolean {
  if (!clientId) return true;
  try {
    window.localStorage.setItem(`${PPE_DEPR_MAP_STORAGE_PREFIX}${clientId}`, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function loadPpeAccumAccountMap(clientId: string): Record<string, string> {
  if (!clientId) return {};
  try {
    const raw = window.localStorage.getItem(`${PPE_ACCUM_MAP_STORAGE_PREFIX}${clientId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePpeAccumAccountMap(clientId: string, map: Record<string, string>): boolean {
  if (!clientId) return true;
  try {
    window.localStorage.setItem(`${PPE_ACCUM_MAP_STORAGE_PREFIX}${clientId}`, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function inferDeprCategoryFromPpeTitle(ppeTitle: string): DeprExpenseCategory {
  const s = (ppeTitle || '').trim();
  if (/\b(factory|machinery|machine|plant|production|manufacturing|workshop|fabrication|construction\s+equip|heavy\s+equip|kiln|foundry)\b/i.test(s)) {
    return 'cost';
  }
  if (/\b(delivery|store|showroom|sales|marketing|signage|display|retail|distribution|truck|van)\b/i.test(s)) {
    return 'selling';
  }
  return 'admin';
}

/**
 * Discovers all postable Depreciation Expense accounts from the user's COA
 * and classifies each as Cost, Admin / General / Operating, or Selling & Distribution
 * based on its COA hierarchy (`parentId` ancestry), `type`, and title.
 */
function classifyCoaDeprExpenseAccounts(allAccounts: CoaAccount[]): {
  accounts: CoaDeprExpenseAccount[];
  byCategory: Record<DeprExpenseCategory, CoaDeprExpenseAccount[]>;
  availableCategories: DeprExpenseCategory[];
} {
  const byCategory: Record<DeprExpenseCategory, CoaDeprExpenseAccount[]> = {
    cost: [],
    admin: [],
    selling: [],
  };
  if (!allAccounts || allAccounts.length === 0) {
    return { accounts: [], byCategory, availableCategories: [] };
  }

  const byId = new Map<string, CoaAccount>();
  for (const a of allAccounts) {
    if (a.id) byId.set(a.id, a);
  }

  const getAncestors = (acc: CoaAccount): string[] => {
    const chain: string[] = [];
    const seen = new Set<string>();
    let curr = acc.parentId;
    while (curr && !seen.has(curr)) {
      seen.add(curr);
      const p = byId.get(curr);
      if (!p) break;
      if (p.name) chain.unshift(p.name);
      curr = p.parentId;
    }
    return chain;
  };

  const excludedTypes = new Set(['Asset', 'Liabilities', 'Equity', 'Capital', 'Revenue']);
  const postable = getPostableCoaAccounts(allAccounts);
  const accounts: CoaDeprExpenseAccount[] = [];

  for (const a of postable) {
    if (!a.name) continue;
    if (excludedTypes.has(a.type || '')) continue;
    if (isContraDepreciationAccount(a.name, a.normalSide)) continue;
    if (!/\b(depreciation|depr\.?)\b/i.test(a.name)) continue;

    const ancestors = getAncestors(a);
    const parentPath = ancestors.join(' › ');
    const fullContext = `${parentPath} ${a.name}`;

    let category: DeprExpenseCategory = 'admin';
    if (
      a.type === 'Costs' ||
      /\b(cost\s+of|cogs|cos\b|direct\s+cost|manufacturing|factory|production|overhead|contract\s+cost)\b/i.test(fullContext)
    ) {
      category = 'cost';
    } else if (
      /\b(selling|distribution|marketing|sales\s+exp|store\s+exp|delivery\s+exp)\b/i.test(fullContext)
    ) {
      category = 'selling';
    } else {
      category = 'admin';
    }

    const meta = DEPR_CATEGORY_META[category];
    const entry: CoaDeprExpenseAccount = {
      id: a.id,
      name: a.name,
      category,
      categoryLabel: meta.label,
      shortLabel: meta.shortLabel,
      parentPath,
    };
    accounts.push(entry);
    byCategory[category].push(entry);
  }

  const availableCategories = DEPR_CATEGORY_ORDER.filter((cat) => byCategory[cat].length > 0);
  return { accounts, byCategory, availableCategories };
}

interface OpeningCompositionEntry {
  id: string;
  parentOpeningId: string;
  accountId: string;
  description: string;
  itemName: string;
  datePurchased: string;
  invoiceNo: string;
  cost: number;
  beginningAccumDepr: number;
  usefulLifeYears: number;
  salvageValue: number;
  method: DepreciationMethod;
  disposed?: boolean;
  disposalDate?: string;
  disposalProceeds?: number;
}

const OPEN_COMP_STORAGE_PREFIX = 'capot_asset_lapsing_open_comps_v1_';

function loadOpeningCompositions(clientId: string): OpeningCompositionEntry[] {
  if (!clientId) return [];
  try {
    const raw = window.localStorage.getItem(`${OPEN_COMP_STORAGE_PREFIX}${clientId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOpeningCompositions(clientId: string, items: OpeningCompositionEntry[]): boolean {
  if (!clientId) return true;
  try {
    window.localStorage.setItem(`${OPEN_COMP_STORAGE_PREFIX}${clientId}`, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

/**
 * Strictly resolves postable accounts that sit inside the hierarchical
 * "Property, Plant and Equipment(s)" (PPE) branch of the Chart of Accounts
 * via `parentId` traversal, excluding contra-asset Accumulated Depreciation.
 */
function getHierarchicalPpeAccounts(allAccounts: CoaAccount[]): CoaAccount[] {
  if (!allAccounts || allAccounts.length === 0) return [];
  const byId = new Map<string, CoaAccount>();
  const ppeRootIds = new Set<string>();

  for (const acc of allAccounts) {
    if (!acc.id || !acc.name) continue;
    byId.set(acc.id, acc);
    if (PPE_ROOT_KEYS.has(categoryTitleKey(acc.name))) {
      ppeRootIds.add(acc.id);
    }
  }
  if (ppeRootIds.size === 0) return [];

  const inPpeTree = (id: string): boolean => {
    const visited = new Set<string>();
    let curr: string | undefined = id;
    while (curr && !visited.has(curr)) {
      if (ppeRootIds.has(curr)) return true;
      visited.add(curr);
      curr = byId.get(curr)?.parentId;
    }
    return false;
  };

  const postable = getPostableCoaAccounts(allAccounts);
  return postable.filter((acc) => inPpeTree(acc.id) && !isContraDepreciationAccount(acc.name, acc.normalSide));
}

interface GlAccumDeprSummary {
  accountId: string;
  accountName: string;
  priorAccumulated: number;
  currentYearPosted: number;
  endingAccumulated: number;
}

function normalizeAssetMatchKey(name: string): string {
  return categoryTitleKey(name || '')
    .replace(/^accumulateddepreciation/, '')
    .replace(/^accumdepr/, '')
    .replace(/^less/, '')
    .replace(/^for|^of|^on/, '');
}

/**
 * Extracts all contra-asset Accumulated Depreciation accounts from the PPE hierarchy
 * (or any explicit Accumulated Depreciation account in COA), computes their GL Prior,
 * Current-Year, and Ending credit balances as of `asOfDate`, and matches each to its
 * related PPE Asset Description.
 */
function buildGlAccumDeprByDescription(
  allAccounts: CoaAccount[],
  ppeAccounts: CoaAccount[],
  glAccounts: GeneralLedgerAccount[] | undefined,
  asOfDate: string,
): { byDescKey: Map<string, GlAccumDeprSummary[]>; unallocated: GlAccumDeprSummary[] } {
  const byDescKey = new Map<string, GlAccumDeprSummary[]>();
  const unallocated: GlAccumDeprSummary[] = [];
  if (!allAccounts || allAccounts.length === 0) return { byDescKey, unallocated };

  const glByAccountId = new Map<string, GeneralLedgerAccount>();
  const glByTitle = new Map<string, GeneralLedgerAccount>();
  for (const g of glAccounts || []) {
    if (g.accountId) glByAccountId.set(String(g.accountId), g);
    if (g.accountTitle) glByTitle.set(g.accountTitle.trim().toLowerCase(), g);
  }

  const postable = getPostableCoaAccounts(allAccounts);
  const contraAccounts = postable.filter((acc) => /accumulated\s+depreciation|accum\.?\s+depr/i.test(acc.name || ''));

  const yearStart = `${asOfDate.slice(0, 4)}-01-01`;
  // Exclusive upper bound = day after asOfDate (lexicographically safe with ISO YYYY-MM-DD)
  const isOnOrBeforeAsOf = (d: string) => Boolean(d) && d <= asOfDate;

  // Build lookup of depreciable PPE accounts by normalized key (exclude Land & CIP)
  const ppeKeys = ppeAccounts
    .filter((a) => !getNonDepreciableReason(a.name))
    .map((a) => ({
      descKey: a.name.trim().toLowerCase(),
      normKey: categoryTitleKey(a.name),
    }));

  for (const acc of contraAccounts) {
    const glRec = glByAccountId.get(acc.id) || glByTitle.get(acc.name.trim().toLowerCase());
    // Always overlay live COA openingBalance & credit normalSide so stale GL records cannot invert contra sign.
    const synthetic: GeneralLedgerAccount = {
      ...(glRec || {
        id: acc.id,
        accountId: acc.id,
        accountTitle: acc.name,
        accountType: acc.type,
        entries: [],
      }),
      openingBalance: glOpeningBalance(acc),
      normalSide: 'credit',
    };

    // glAccountBalanceBefore returns debit-positive balance; for credit-normal contra-asset,
    // negate so credit Accumulated Depreciation is positive.
    const rawPriorDrPos = glAccountBalanceBefore(synthetic, yearStart);
    const priorAccumulated = Math.round(-rawPriorDrPos * 100) / 100;

    let cyCredit = 0;
    let cyDebit = 0;
    for (const e of synthetic.entries || []) {
      const d = entryDateKey(e);
      if (d >= yearStart && isOnOrBeforeAsOf(d)) {
        cyCredit += parseGlNum(e.credit);
        cyDebit += parseGlNum(e.debit);
      }
    }
    const currentYearPosted = Math.round((cyCredit - cyDebit) * 100) / 100;
    const endingAccumulated = Math.round((priorAccumulated + currentYearPosted) * 100) / 100;

    // Skip zero-balance contra accounts with no entries unless matched
    const hasActivity = Math.abs(priorAccumulated) >= 0.005 || Math.abs(currentYearPosted) >= 0.005 || (synthetic.entries || []).length > 0;
    const summary: GlAccumDeprSummary = {
      accountId: acc.id,
      accountName: acc.name,
      priorAccumulated,
      currentYearPosted,
      endingAccumulated,
    };

    // Match by explicit COA parentId first (Accumulated Depreciation is a sub-account of its PPE asset),
    // then fall back to normalized name matching.
    let matchedDescKey: string | null = null;
    if (acc.parentId) {
      const parentPpe = ppeAccounts.find((p) => String(p.id) === String(acc.parentId) && !getNonDepreciableReason(p.name));
      if (parentPpe) matchedDescKey = parentPpe.name.trim().toLowerCase();
    }
    if (!matchedDescKey) {
      const suffixKey = normalizeAssetMatchKey(acc.name);
      if (suffixKey) {
        const exact = ppeKeys.find((p) => p.normKey === suffixKey);
        if (exact) {
          matchedDescKey = exact.descKey;
        } else {
          const partials = ppeKeys.filter(
            (p) => p.normKey && (p.normKey.includes(suffixKey) || suffixKey.includes(p.normKey)),
          );
          if (partials.length === 1) matchedDescKey = partials[0].descKey;
        }
      }
    }

    if (matchedDescKey) {
      const arr = byDescKey.get(matchedDescKey) || [];
      arr.push(summary);
      byDescKey.set(matchedDescKey, arr);
    } else if (hasActivity) {
      unallocated.push(summary);
    }
  }

  return { byDescKey, unallocated };
}

const META_STORAGE_PREFIX = 'capot_asset_lapsing_meta_v1_';

function loadLocalMeta(clientId: string): Record<string, AssetLocalMeta> {
  try {
    const raw = window.localStorage.getItem(`${META_STORAGE_PREFIX}${clientId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalMeta(clientId: string, entries: AssetLapsingEntry[]): boolean {
  try {
    const map: Record<string, AssetLocalMeta> = {};
    for (const e of entries) {
      if (
        e.method ||
        e.disposed ||
        e.disposalDate ||
        e.disposalProceeds !== undefined ||
        e.id.startsWith('gl:') ||
        e.id.startsWith('gl-open:')
      ) {
        map[e.id] = {
          method: e.method,
          disposed: e.disposed,
          disposalDate: e.disposalDate,
          disposalProceeds: e.disposalProceeds,
          usefulLifeYears: e.usefulLifeYears,
          salvageValue: e.salvageValue,
        };
      }
    }
    window.localStorage.setItem(`${META_STORAGE_PREFIX}${clientId}`, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function mergeWithLocalMeta(clientId: string, entries: AssetLapsingEntry[]): AssetLapsingEntry[] {
  const meta = loadLocalMeta(clientId);
  return entries.map((e) => {
    const m = meta[e.id];
    if (!m) return e;
    return {
      ...e,
      method: e.method || m.method || 'straight-line',
      disposed: e.disposed ?? m.disposed,
      disposalDate: e.disposalDate ?? m.disposalDate,
      disposalProceeds: e.disposalProceeds ?? m.disposalProceeds,
      usefulLifeYears: e.usefulLifeYears ?? m.usefulLifeYears ?? 5,
      salvageValue: e.salvageValue ?? m.salvageValue ?? 0,
    };
  });
}

function formatDisplayDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

export function AssetLapsing() {
  const navigate = useNavigate();
  const canEdit = usePermission('edit_transactions');

  const { currentClient, currentClientId, saveAssetLapsingSchedule, saveJournalVoucher, showToast } = useAccounting();
  const [asOfDate, setAsOfDate] = useState<string>(() => getLocalTodayISO());
  const [showJE, setShowJE] = useState(false);
  const [postingJv, setPostingJv] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disposed'>('all');
  const [groupByDescription, setGroupByDescription] = useState<boolean>(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  // Modals (replaces native prompt() and unconfirmed deletes)
  const [disposeTarget, setDisposeTarget] = useState<AssetLapsingEntry | null>(null);
  const [subledgerAsset, setSubledgerAsset] = useState<GlSourcedAssetEntry | null>(null);
  const [subledgerGroupKey, setSubledgerGroupKey] = useState<string | null>(null);
  const [subledgerTab, setSubledgerTab] = useState<'cost' | 'accum' | 'assets'>('cost');
  const [openingComps, setOpeningComps] = useState<OpeningCompositionEntry[]>(() =>
    currentClientId ? loadOpeningCompositions(currentClientId) : [],
  );
  const [ppeDeprAccountMap, setPpeDeprAccountMap] = useState<Record<string, string>>(() =>
    currentClientId ? loadPpeDeprAccountMap(currentClientId) : {},
  );
  const [ppeAccumAccountMap, setPpeAccumAccountMap] = useState<Record<string, string>>(() =>
    currentClientId ? loadPpeAccumAccountMap(currentClientId) : {},
  );
  const [disposalDateInput, setDisposalDateInput] = useState<string>('');
  const [disposalProceedsInput, setDisposalProceedsInput] = useState<string>('0');

  const remoteSchedule: AssetLapsingEntry[] = currentClient?.assetLapsingSchedule || [];
  const [schedule, setSchedule] = useState<AssetLapsingEntry[]>(() =>
    currentClientId ? mergeWithLocalMeta(currentClientId, remoteSchedule) : remoteSchedule
  );
  const debounceRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const pendingRef = useRef<AssetLapsingEntry[] | null>(null);
  const pendingClientIdRef = useRef<string | null>(null);
  const saveFnRef = useRef(saveAssetLapsingSchedule);
  saveFnRef.current = saveAssetLapsingSchedule;

  const remoteFingerprint = useMemo(
    () => remoteSchedule.map((r) => `${r.id}:${r.datePurchased}:${r.invoiceNo}:${r.description}:${r.cost}:${r.usefulLifeYears}:${r.salvageValue}`).join('|'),
    [remoteSchedule]
  );

  // Sync from remote when not editing locally, and flush any pending save to its original client when switching clients
  useEffect(() => {
    if (dirtyRef.current && pendingRef.current && pendingClientIdRef.current && pendingClientIdRef.current !== currentClientId) {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      const toFlush = pendingRef.current;
      const targetId = pendingClientIdRef.current;
      dirtyRef.current = false;
      pendingRef.current = null;
      pendingClientIdRef.current = null;
      void saveFnRef.current(toFlush, targetId);
    }
    if (!currentClientId) return;
    setOpeningComps(loadOpeningCompositions(currentClientId));
    setPpeDeprAccountMap(loadPpeDeprAccountMap(currentClientId));
    setPpeAccumAccountMap(loadPpeAccumAccountMap(currentClientId));
    if (!dirtyRef.current) {
      setSchedule(mergeWithLocalMeta(currentClientId, remoteSchedule));
    }
  }, [currentClientId, remoteFingerprint]);

  // Flush pending debounced edits on unmount so edits are never silently lost
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      if (dirtyRef.current && pendingRef.current) {
        dirtyRef.current = false;
        const toFlush = pendingRef.current;
        const targetId = pendingClientIdRef.current || undefined;
        pendingRef.current = null;
        pendingClientIdRef.current = null;
        void saveFnRef.current(toFlush, targetId);
      }
    };
  }, []);

  const commitSchedule = (updated: AssetLapsingEntry[], immediate = false) => {
    if (!currentClientId) return;
    const targetClientId = currentClientId;
    setSchedule(updated);
    if (!saveLocalMeta(targetClientId, updated)) {
      showToast('Browser storage is full; local depreciation metadata could not be cached.');
    }
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (immediate) {
      dirtyRef.current = false;
      pendingRef.current = null;
      pendingClientIdRef.current = null;
      void saveAssetLapsingSchedule(updated, targetClientId);
      return;
    }
    dirtyRef.current = true;
    pendingRef.current = updated;
    pendingClientIdRef.current = targetClientId;
    debounceRef.current = window.setTimeout(() => {
      dirtyRef.current = false;
      const toSave = pendingRef.current;
      const toSaveClientId = pendingClientIdRef.current || targetClientId;
      pendingRef.current = null;
      pendingClientIdRef.current = null;
      if (toSave) void saveFnRef.current(toSave, toSaveClientId);
    }, 600);
  };

  // 1. Resolve all postable accounts strictly inside the hierarchical PPE COA branch
  const allCoaAccounts = useMemo(() => {
    if (!currentClient) return [];
    return currentClient.accounts && currentClient.accounts.length > 0
      ? currentClient.accounts
      : getDefaultAccountsForIndustry(
          currentClient.industry,
          currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
          {
            taxpayerClassification: currentClient.taxpayerClassification,
            vatRegistrationType: currentClient.vatRegistrationType,
          },
        );
  }, [currentClient?.accounts, currentClient?.industry, currentClient?.coaFormat, currentClient?.taxpayerClassification, currentClient?.vatRegistrationType]);

  const ppeCoaAccounts = useMemo(
    () => getHierarchicalPpeAccounts(allCoaAccounts),
    [allCoaAccounts],
  );

  // 1b. Automatically pull & match GL Accumulated Depreciation accounts per PPE Description
  const glAccumDepr = useMemo(
    () => buildGlAccumDeprByDescription(allCoaAccounts, ppeCoaAccounts, currentClient?.glAccounts, asOfDate),
    [allCoaAccounts, ppeCoaAccounts, currentClient?.glAccounts, asOfDate],
  );

  const commitOpeningComps = (next: OpeningCompositionEntry[]) => {
    if (!currentClientId) return;
    setOpeningComps(next);
    if (!saveOpeningCompositions(currentClientId, next)) {
      showToast('Browser storage is full; opening composition edits could not be saved locally.');
    }
  };

  const handleAddOpeningComposition = (openingRow: GlSourcedAssetEntry) => {
    if (!canEdit) return;
    const existing = openingComps.filter((c) => c.parentOpeningId === openingRow.id);
    const allocCost = existing.reduce((s, c) => s + (Number(c.cost) || 0), 0);
    const allocAccum = existing.reduce((s, c) => s + (Number(c.beginningAccumDepr) || 0), 0);
    const remCost = Math.max(0, Math.round(((Number(openingRow.cost) || 0) - allocCost) * 100) / 100);
    const remAccum = Math.max(0, Math.round(((Number(openingRow.glBeginningAccumDepr) || 0) - allocAccum) * 100) / 100);
    const newComp: OpeningCompositionEntry = {
      id: `gl-open-comp:${openingRow.glAccountId || openingRow.id}:${crypto.randomUUID()}`,
      parentOpeningId: openingRow.id,
      accountId: openingRow.glAccountId || '',
      description: openingRow.description,
      itemName: `${openingRow.description} — Item ${existing.length + 1}`,
      datePurchased: openingRow.datePurchased || `${asOfDate.slice(0, 4)}-01-01`,
      invoiceNo: '',
      cost: remCost,
      beginningAccumDepr: remAccum,
      usefulLifeYears: openingRow.usefulLifeYears || 5,
      salvageValue: 0,
      method: (openingRow.method as DepreciationMethod) || 'straight-line',
    };
    commitOpeningComps([...openingComps, newComp]);
    showToast(`Added composition line under ${openingRow.description} beginning balance.`);
  };

  const handleUpdateOpeningComp = <K extends keyof OpeningCompositionEntry>(
    compId: string,
    field: K,
    value: OpeningCompositionEntry[K],
  ) => {
    if (!canEdit) return;
    commitOpeningComps(
      openingComps.map((c) => {
        if (c.id !== compId) return c;
        let nextVal = value;
        if (field === 'cost' || field === 'beginningAccumDepr' || field === 'usefulLifeYears' || field === 'salvageValue') {
          const num = Number(value);
          nextVal = (Number.isFinite(num) && num >= 0 ? num : 0) as OpeningCompositionEntry[K];
        }
        return { ...c, [field]: nextVal };
      }),
    );
  };

  const handleRemoveOpeningComp = (compId: string) => {
    if (!canEdit) return;
    commitOpeningComps(openingComps.filter((c) => c.id !== compId));
  };

  // 2. Automatically derive PPE assets from the General Ledger (debit postings + opening balances)
  //    and overlay the user's selected depreciation method, useful life, salvage value, and disposal state.
  const effectiveSchedule = useMemo<GlSourcedAssetEntry[]>(() => {
    const savedById = new Map<string, AssetLapsingEntry>();
    for (const s of schedule) {
      savedById.set(s.id, s);
    }
    const localMeta = currentClientId ? loadLocalMeta(currentClientId) : {};

    const glByAccountId = new Map<string, GeneralLedgerAccount>();
    const glByTitle = new Map<string, GeneralLedgerAccount>();
    for (const g of currentClient?.glAccounts || []) {
      if (g.accountId) glByAccountId.set(String(g.accountId), g);
      if (g.accountTitle) glByTitle.set(g.accountTitle.trim().toLowerCase(), g);
    }

    const glRows: GlSourcedAssetEntry[] = [];
    const seenIds = new Set<string>();

    for (const acc of ppeCoaAccounts) {
      const glAcc = glByAccountId.get(acc.id) || glByTitle.get(acc.name.trim().toLowerCase());

      const nonDeprReason = getNonDepreciableReason(acc.name);
      const isNonDeprAcc = Boolean(nonDeprReason);

      // Beginning balance from COA (if any) + user-defined composition breakdown lines under it
      const openingBal = glOpeningBalance(acc);
      const openId = `gl-open:${acc.id}`;
      const childComps = openingComps.filter((c) => c.parentOpeningId === openId);
      if (openingBal > 0.005 || childComps.length > 0) {
        const saved = savedById.get(openId);
        const meta = localMeta[openId];
        seenIds.add(openId);
        const matchedContra = glAccumDepr.byDescKey.get(acc.name.trim().toLowerCase()) || [];
        const begAccumDepr = isNonDeprAcc
          ? 0
          : Math.round(matchedContra.reduce((s, a) => s + a.priorAccumulated, 0) * 100) / 100;
        const allocatedCost = Math.round(childComps.reduce((s, c) => s + (Number(c.cost) || 0), 0) * 100) / 100;
        const allocatedBegAccum = Math.round(childComps.reduce((s, c) => s + (Number(c.beginningAccumDepr) || 0), 0) * 100) / 100;
        glRows.push({
          id: openId,
          datePurchased: saved?.datePurchased || `${asOfDate.slice(0, 4)}-01-01`,
          invoiceNo: saved?.invoiceNo || 'OPENING',
          description: acc.name,
          cost: Math.round(openingBal * 100) / 100,
          usefulLifeYears: saved?.usefulLifeYears ?? meta?.usefulLifeYears ?? 5,
          salvageValue: saved?.salvageValue ?? meta?.salvageValue ?? 0,
          method: saved?.method || meta?.method || 'straight-line',
          disposed: saved?.disposed ?? meta?.disposed ?? false,
          disposalDate: saved?.disposalDate ?? meta?.disposalDate,
          disposalProceeds: saved?.disposalProceeds ?? meta?.disposalProceeds,
          fromGl: true,
          isOpeningBalance: true,
          nonDepreciable: isNonDeprAcc,
          nonDepreciableReason: nonDeprReason,
          hasCompositions: childComps.length > 0,
          allocatedCost,
          allocatedBegAccum,
          glAccountId: acc.id,
          glBeginningAccumDepr: begAccumDepr,
          glParticulars: 'Beginning Balance (General Ledger)',
          glSource: 'Opening Balance',
        });

        for (const comp of childComps) {
          seenIds.add(comp.id);
          glRows.push({
            id: comp.id,
            datePurchased: comp.datePurchased || `${asOfDate.slice(0, 4)}-01-01`,
            invoiceNo: comp.invoiceNo || '',
            description: acc.name,
            cost: Math.round((Number(comp.cost) || 0) * 100) / 100,
            usefulLifeYears: comp.usefulLifeYears || 5,
            salvageValue: Number(comp.salvageValue) || 0,
            method: comp.method || 'straight-line',
            disposed: Boolean(comp.disposed),
            disposalDate: comp.disposalDate,
            disposalProceeds: comp.disposalProceeds,
            fromGl: true,
            isOpeningComposition: true,
            parentOpeningId: openId,
            nonDepreciable: isNonDeprAcc,
            nonDepreciableReason: nonDeprReason,
            glAccountId: acc.id,
            glBeginningAccumDepr: isNonDeprAcc ? 0 : Math.round((Number(comp.beginningAccumDepr) || 0) * 100) / 100,
            glParticulars: comp.itemName || `${acc.name} Composition`,
            glSource: 'Beginning Balance Composition',
          });
        }
      }

      // Debit postings in General Ledger for this PPE account
      for (const entry of glAcc?.entries || []) {
        const dr = parseGlNum(entry.debit);
        if (dr <= 0.005) continue;
        const isoDate = parseDateToISO(entry.dateDr) || entry.dateDr || asOfDate;
        const glId = `gl:${acc.id}:${entry.id || `${isoDate}:${entry.refDr || ''}:${dr.toFixed(2)}`}`;
        if (seenIds.has(glId)) continue;
        seenIds.add(glId);
        const saved = savedById.get(glId);
        const meta = localMeta[glId];
        glRows.push({
          id: glId,
          datePurchased: isoDate,
          invoiceNo: (entry.refDr || '').trim(),
          description: acc.name,
          cost: Math.round(dr * 100) / 100,
          usefulLifeYears: saved?.usefulLifeYears ?? meta?.usefulLifeYears ?? 5,
          salvageValue: saved?.salvageValue ?? meta?.salvageValue ?? 0,
          method: saved?.method || meta?.method || 'straight-line',
          disposed: saved?.disposed ?? meta?.disposed ?? false,
          disposalDate: saved?.disposalDate ?? meta?.disposalDate,
          disposalProceeds: saved?.disposalProceeds ?? meta?.disposalProceeds,
          fromGl: true,
          nonDepreciable: isNonDeprAcc,
          nonDepreciableReason: nonDeprReason,
          glAccountId: acc.id,
          glParticulars: (entry.particularsDr || '').trim(),
          glSource: entry.autoSource || 'General Ledger',
          glPartyName: (entry.partyName || '').trim(),
        });
      }
    }

    // Asset Lapsing Schedule data is strictly sourced from the General Ledger (PPE hierarchy) only
    return glRows;
  }, [ppeCoaAccounts, currentClient?.glAccounts, glAccumDepr, openingComps, schedule, currentClientId, asOfDate]);

  // Helper to upsert a row into persisted `schedule` (handles both existing manual rows and GL-sourced rows)
  const upsertScheduleRow = (
    targetRow: GlSourcedAssetEntry,
    patch: Partial<AssetLapsingEntry>,
    immediate = false,
  ) => {
    const exists = schedule.some((r) => r.id === targetRow.id);
    const merged: AssetLapsingEntry = {
      id: targetRow.id,
      datePurchased: patch.datePurchased ?? targetRow.datePurchased,
      invoiceNo: patch.invoiceNo ?? targetRow.invoiceNo,
      description: patch.description ?? targetRow.description,
      cost: patch.cost ?? targetRow.cost,
      usefulLifeYears: patch.usefulLifeYears ?? targetRow.usefulLifeYears,
      salvageValue: patch.salvageValue ?? targetRow.salvageValue,
      method: patch.method ?? targetRow.method ?? 'straight-line',
      disposed: patch.disposed !== undefined ? patch.disposed : targetRow.disposed,
      disposalDate: 'disposalDate' in patch ? patch.disposalDate : targetRow.disposalDate,
      disposalProceeds: 'disposalProceeds' in patch ? patch.disposalProceeds : targetRow.disposalProceeds,
    };
    const next = exists
      ? schedule.map((r) => (r.id === targetRow.id ? merged : r))
      : [...schedule, merged];
    commitSchedule(next, immediate);
  };

  const handleUpdateRow = <K extends keyof AssetLapsingEntry>(id: string, field: K, value: AssetLapsingEntry[K]) => {
    if (!canEdit) return;
    const target = effectiveSchedule.find((r) => r.id === id);
    if (!target) return;
    if (target.isOpeningComposition) {
      if (
        field === 'datePurchased' ||
        field === 'invoiceNo' ||
        field === 'cost' ||
        field === 'usefulLifeYears' ||
        field === 'salvageValue' ||
        field === 'method'
      ) {
        handleUpdateOpeningComp(target.id, field as keyof OpeningCompositionEntry, value as any);
      }
      return;
    }
    let nextVal = value;
    if (field === 'cost' || field === 'usefulLifeYears' || field === 'salvageValue') {
      const num = Number(value);
      nextVal = (Number.isFinite(num) && num >= 0 ? num : 0) as AssetLapsingEntry[K];
    }
    upsertScheduleRow(target, { [field]: nextVal } as Partial<AssetLapsingEntry>, false);
  };

  const openDisposeModal = (row: AssetLapsingEntry) => {
    if (!canEdit) return;
    const target = effectiveSchedule.find((r) => r.id === row.id) || (row as GlSourcedAssetEntry);
    const defaultDate = target.disposalDate || asOfDate;
    const nbv = computeEffectiveAssetRow({ ...target, disposed: false }, defaultDate).netCarryingValue;
    setDisposeTarget(target);
    setDisposalDateInput(defaultDate);
    setDisposalProceedsInput(nbv.toFixed(2));
  };

  const confirmDispose = () => {
    if (!disposeTarget || !canEdit) return;
    const dispDate = disposalDateInput || asOfDate;
    const proceeds = Math.max(0, parseFloat(disposalProceedsInput) || 0);
    const target = effectiveSchedule.find((r) => r.id === disposeTarget.id) || (disposeTarget as GlSourcedAssetEntry);
    const nbvAtDisposal = computeEffectiveAssetRow({ ...target, disposed: false }, dispDate).netCarryingValue;
    const gain = Math.round((proceeds - nbvAtDisposal) * 100) / 100;
    if (target.isOpeningComposition) {
      commitOpeningComps(
        openingComps.map((c) => (c.id === target.id ? { ...c, disposed: true, disposalDate: dispDate, disposalProceeds: proceeds } : c)),
      );
    } else {
      upsertScheduleRow(target, { disposed: true, disposalDate: dispDate, disposalProceeds: proceeds }, true);
    }
    showToast(`Asset disposed — ${gain >= 0 ? 'Gain' : 'Loss'} of ₱${formatCurrency(Math.abs(gain))}`);
    setDisposeTarget(null);
  };

  const handleRestoreAsset = (row: AssetLapsingEntry) => {
    if (!canEdit) return;
    const target = effectiveSchedule.find((r) => r.id === row.id) || (row as GlSourcedAssetEntry);
    if (target.isOpeningComposition) {
      commitOpeningComps(
        openingComps.map((c) => (c.id === target.id ? { ...c, disposed: false, disposalDate: undefined, disposalProceeds: undefined } : c)),
      );
    } else {
      upsertScheduleRow(target, { disposed: false, disposalDate: undefined, disposalProceeds: undefined }, true);
    }
    showToast(`Restored "${row.description || 'asset'}" to active schedule`);
  };

  const formatCurrency = (val: number) =>
    (Number.isFinite(val) ? val : 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  // Compute full PAS 16 / BIR lapsing figures for every row
  const computedRows = useMemo(() => {
    return effectiveSchedule.map((row) => {
      const calc = computeEffectiveAssetRow(row, asOfDate);
      return {
        row,
        calc,
        salvageExceedsCost: (Number(row.salvageValue) || 0) > (Number(row.cost) || 0) && (Number(row.cost) || 0) > 0,
      };
    });
  }, [effectiveSchedule, asOfDate]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedRows.filter(({ row, calc }) => {
      if (statusFilter === 'active' && calc.isDisposedAsOf) return false;
      if (statusFilter === 'disposed' && !calc.isDisposedAsOf) return false;
      if (!q) return true;
      return `${row.description} ${row.glParticulars || ''} ${row.glPartyName || ''} ${row.invoiceNo} ${row.datePurchased} ${row.method || 'straight-line'}`
        .toLowerCase()
        .includes(q);
    });
  }, [computedRows, searchQuery, statusFilter]);

  // Group all GL-sourced and manual assets under their PPE Account / Asset Description
  // and attach their automatically matched GL Accumulated Depreciation account(s)
  const groupedSections = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        label: string;
        rows: typeof filteredRows;
        glAccumAccounts: GlAccumDeprSummary[];
        glPriorAccum: number;
        glCyDepr: number;
        glEndingAccum: number;
        activeCost: number;
        priorAccumulated: number;
        currentYearDepreciation: number;
        endingAccumulated: number;
        netCarryingValue: number;
      }
    >();

    const ensureGroup = (label: string) => {
      const key = label.toLowerCase();
      let g = map.get(key);
      if (!g) {
        const matched = glAccumDepr.byDescKey.get(key) || [];
        const glPriorAccum = Math.round(matched.reduce((s, a) => s + a.priorAccumulated, 0) * 100) / 100;
        const glCyDepr = Math.round(matched.reduce((s, a) => s + a.currentYearPosted, 0) * 100) / 100;
        const glEndingAccum = Math.round(matched.reduce((s, a) => s + a.endingAccumulated, 0) * 100) / 100;
        g = {
          key,
          label,
          rows: [],
          glAccumAccounts: matched,
          glPriorAccum,
          glCyDepr,
          glEndingAccum,
          activeCost: 0,
          priorAccumulated: 0,
          currentYearDepreciation: 0,
          endingAccumulated: 0,
          netCarryingValue: 0,
        };
        map.set(key, g);
      }
      return g;
    };

    for (const item of filteredRows) {
      const label = (item.row.description || '').trim() || 'Uncategorized Assets';
      const g = ensureGroup(label);
      g.rows.push(item);
      if (!item.row.hasCompositions) {
        if (!item.calc.isDisposedAsOf) g.activeCost += Number(item.row.cost) || 0;
        g.priorAccumulated += item.calc.priorAccumulated;
        g.currentYearDepreciation += item.calc.currentYearDepreciation;
        g.endingAccumulated += item.calc.endingAccumulated;
        g.netCarryingValue += item.calc.netCarryingValue;
      }
    }

    // Ensure PPE accounts that already have GL Accumulated Depreciation balances appear even if no debit rows match filter
    if (!searchQuery.trim() && statusFilter !== 'disposed') {
      for (const acc of ppeCoaAccounts) {
        const key = acc.name.trim().toLowerCase();
        const matched = glAccumDepr.byDescKey.get(key) || [];
        const hasGlAccum = matched.some((m) => Math.abs(m.endingAccumulated) >= 0.005);
        if (hasGlAccum && !map.has(key)) {
          ensureGroup(acc.name.trim());
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [filteredRows, glAccumDepr, ppeCoaAccounts, searchQuery, statusFilter]);

  const totalGlAccumDepr = useMemo(() => {
    let prior = 0;
    let cy = 0;
    let ending = 0;
    for (const list of glAccumDepr.byDescKey.values()) {
      for (const a of list) {
        prior += a.priorAccumulated;
        cy += a.currentYearPosted;
        ending += a.endingAccumulated;
      }
    }
    for (const a of glAccumDepr.unallocated) {
      prior += a.priorAccumulated;
      cy += a.currentYearPosted;
      ending += a.endingAccumulated;
    }
    return {
      prior: Math.round(prior * 100) / 100,
      cy: Math.round(cy * 100) / 100,
      ending: Math.round(ending * 100) / 100,
    };
  }, [glAccumDepr]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const glCount = useMemo(() => effectiveSchedule.filter((r) => r.fromGl).length, [effectiveSchedule]);

  const totals = useMemo(() => {
    return computedRows.reduce(
      (acc, { row, calc }) => {
        if (row.hasCompositions) return acc;
        const cost = Number(row.cost) || 0;
        if (!calc.isDisposedAsOf) {
          acc.activeCost += cost;
          acc.activeCount += 1;
          if (calc.isFullyDepreciated) acc.fullyDepreciatedCount += 1;
        } else {
          acc.disposedCount += 1;
        }
        acc.priorAccumulated += calc.priorAccumulated;
        acc.currentYearDepreciation += calc.currentYearDepreciation;
        acc.endingAccumulated += calc.endingAccumulated;
        acc.netCarryingValue += calc.netCarryingValue;
        return acc;
      },
      {
        activeCost: 0,
        priorAccumulated: 0,
        currentYearDepreciation: 0,
        endingAccumulated: 0,
        netCarryingValue: 0,
        activeCount: 0,
        disposedCount: 0,
        fullyDepreciatedCount: 0,
      }
    );
  }, [computedRows]);

  // Discover & classify available Depreciation Expense accounts from the user's COA
  const coaDeprAccounts = useMemo(() => classifyCoaDeprExpenseAccounts(allCoaAccounts), [allCoaAccounts]);

  const handleSetPpeDeprAccount = (ppeKey: string, expenseAccountId: string) => {
    const next = { ...ppeDeprAccountMap };
    if (expenseAccountId) {
      next[ppeKey] = expenseAccountId;
    } else {
      delete next[ppeKey];
    }
    setPpeDeprAccountMap(next);
    if (currentClientId && !savePpeDeprAccountMap(currentClientId, next)) {
      showToast('Browser storage is full; depreciation expense mapping could not be saved locally.');
    }
  };

  // Discover all postable Accumulated Depreciation (contra-asset) accounts from the user's COA
  const coaAccumDeprAccounts = useMemo(() => {
    const postable = getPostableCoaAccounts(allCoaAccounts);
    return postable.filter((a) => /accumulated\s+depreciation|accum\.?\s+depr/i.test(a.name || ''));
  }, [allCoaAccounts]);

  const handleSetPpeAccumAccount = (ppeKey: string, accumAccountId: string) => {
    const next = { ...ppeAccumAccountMap };
    if (accumAccountId) {
      next[ppeKey] = accumAccountId;
    } else {
      delete next[ppeKey];
    }
    setPpeAccumAccountMap(next);
    if (currentClientId && !savePpeAccumAccountMap(currentClientId, next)) {
      showToast('Browser storage is full; accumulated depreciation mapping could not be saved locally.');
    }
  };

  const resolvePpeAccumAccount = (ppeTitle: string): { accountId: string; accountName: string } => {
    const ppeKey = (ppeTitle || '').trim().toLowerCase();
    const mappedId = ppeAccumAccountMap[ppeKey];
    if (mappedId) {
      const found = coaAccumDeprAccounts.find((a) => a.id === mappedId);
      if (found) return { accountId: found.id, accountName: found.name };
    }
    const matchedContra = (glAccumDepr.byDescKey.get(ppeKey) || [])[0];
    if (matchedContra?.accountId) {
      return { accountId: matchedContra.accountId, accountName: matchedContra.accountName };
    }
    const generalAccum =
      coaAccumDeprAccounts.find((a) => categoryTitleKey(a.name) === 'accumulateddepreciation') ||
      coaAccumDeprAccounts[0];
    if (generalAccum) {
      return { accountId: generalAccum.id, accountName: generalAccum.name };
    }
    return { accountId: '', accountName: `Accumulated Depreciation - ${ppeTitle}` };
  };

  const resolvePpeDeprExpense = (ppeTitle: string): {
    accountId: string;
    accountName: string;
    category: DeprExpenseCategory;
    categoryLabel: string;
    shortLabel: string;
    unmappedInCoa: boolean;
  } => {
    const ppeKey = (ppeTitle || '').trim().toLowerCase();
    const ppeNorm = categoryTitleKey(ppeTitle);
    const allDepr = coaDeprAccounts.accounts;

    // 1. Explicit user mapping for this PPE account title
    const mappedId = ppeDeprAccountMap[ppeKey];
    if (mappedId) {
      const found = allDepr.find((a) => a.id === mappedId);
      if (found) {
        return {
          accountId: found.id,
          accountName: found.name,
          category: found.category,
          categoryLabel: found.categoryLabel,
          shortLabel: found.shortLabel,
          unmappedInCoa: false,
        };
      }
    }

    // 2. Direct PPE-title match among COA depreciation expense accounts
    const directMatch = allDepr.find((a) => {
      const k = categoryTitleKey(a.name)
        .replace(/^depreciationexpense/, '')
        .replace(/^deprexpense/, '')
        .replace(/^depreciation/, '')
        .replace(/^depr/, '');
      return k && (k === ppeNorm || k.includes(ppeNorm) || ppeNorm.includes(k));
    });
    if (directMatch) {
      return {
        accountId: directMatch.id,
        accountName: directMatch.name,
        category: directMatch.category,
        categoryLabel: directMatch.categoryLabel,
        shortLabel: directMatch.shortLabel,
        unmappedInCoa: false,
      };
    }

    // 3. Functional inference (Cost / Selling & Distribution / Admin-General-Operating) using available COA buckets
    const preferredCat = inferDeprCategoryFromPpeTitle(ppeTitle);
    const bucket =
      coaDeprAccounts.byCategory[preferredCat].length > 0
        ? coaDeprAccounts.byCategory[preferredCat]
        : coaDeprAccounts.byCategory.admin.length > 0
          ? coaDeprAccounts.byCategory.admin
          : allDepr;

    const picked =
      bucket.find((a) => categoryTitleKey(a.name) === 'depreciationexpense' || categoryTitleKey(a.name) === 'depreciation') ||
      bucket[0];

    if (picked) {
      return {
        accountId: picked.id,
        accountName: picked.name,
        category: picked.category,
        categoryLabel: picked.categoryLabel,
        shortLabel: picked.shortLabel,
        unmappedInCoa: false,
      };
    }

    const fallbackMeta = DEPR_CATEGORY_META[preferredCat];
    return {
      accountId: '',
      accountName: `Depreciation Expense - ${ppeTitle}`,
      category: preferredCat,
      categoryLabel: fallbackMeta.label,
      shortLabel: fallbackMeta.shortLabel,
      unmappedInCoa: true,
    };
  };

  // Compute exact Monthly Depreciation for the asOfDate month, grouped per postable PPE account title
  const monthlyDeprPerPpe = useMemo(() => {
    const [yStr, mStr] = (asOfDate || getLocalTodayISO()).split('-');
    const yr = Number(yStr) || new Date().getFullYear();
    const mo = Number(mStr) || 1;
    const monthKey = `${yr}-${String(mo).padStart(2, '0')}`;
    const lastDayNum = new Date(yr, mo, 0).getDate();
    const monthEndIso = `${yr}-${String(mo).padStart(2, '0')}-${String(lastDayNum).padStart(2, '0')}`;
    const prevDate = new Date(yr, mo - 1, 0);
    const prevMonthEndIso = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}-${String(prevDate.getDate()).padStart(2, '0')}`;
    const isJan = mo === 1;

    const byPpe = new Map<string, { ppeTitle: string; monthlyAmount: number; assetCount: number }>();

    for (const { row } of computedRows) {
      if (row.hasCompositions || row.nonDepreciable) continue;
      const cost = Math.max(0, Number(row.cost) || 0);
      const salvage = Math.max(0, Math.min(cost, Number(row.salvageValue) || 0));
      const depreciable = Math.max(0, cost - salvage);
      if (depreciable <= 0) continue;

      const endCalc = computeAssetLapsingRow(row as DepreciableAsset, monthEndIso);
      const prevCalc = computeAssetLapsingRow(row as DepreciableAsset, prevMonthEndIso);

      let monthly = 0;
      if ((row.isOpeningBalance || row.isOpeningComposition) && (row.glBeginningAccumDepr || 0) > 0) {
        const begAccum = Math.min(depreciable, Number(row.glBeginningAccumDepr) || 0);
        const remDep = Math.max(0, depreciable - begAccum);
        const cumEnd = Math.min(remDep, endCalc.currentYearDepreciation);
        const cumPrev = isJan ? 0 : Math.min(remDep, prevCalc.currentYearDepreciation);
        monthly = Math.max(0, Math.round((cumEnd - cumPrev) * 100) / 100);
      } else {
        monthly = Math.max(0, Math.round((endCalc.endingAccumulated - prevCalc.endingAccumulated) * 100) / 100);
      }

      if (monthly < 0.005) continue;
      const ppeTitle = (row.description || '').trim() || 'Property, Plant & Equipment';
      const key = ppeTitle.toLowerCase();
      const existing = byPpe.get(key) || { ppeTitle, monthlyAmount: 0, assetCount: 0 };
      existing.monthlyAmount = Math.round((existing.monthlyAmount + monthly) * 100) / 100;
      existing.assetCount += 1;
      byPpe.set(key, existing);
    }

    // Resolve COA Depreciation Expense (with Cost / Admin / Selling classification) & Accumulated Depreciation per postable PPE title
    const categoryTotals: Record<DeprExpenseCategory, number> = { cost: 0, admin: 0, selling: 0 };

    const groups = Array.from(byPpe.values())
      .sort((a, b) => a.ppeTitle.localeCompare(b.ppeTitle))
      .map((item) => {
        const ppeKey = item.ppeTitle.toLowerCase();
        const resolvedExp = resolvePpeDeprExpense(item.ppeTitle);
        const resolvedAccum = resolvePpeAccumAccount(item.ppeTitle);
        categoryTotals[resolvedExp.category] =
          Math.round((categoryTotals[resolvedExp.category] + item.monthlyAmount) * 100) / 100;
        return {
          ...item,
          ppeKey,
          expenseAccountId: resolvedExp.accountId,
          expenseAccountName: resolvedExp.accountName,
          expenseCategory: resolvedExp.category,
          expenseCategoryLabel: resolvedExp.categoryLabel,
          expenseShortLabel: resolvedExp.shortLabel,
          unmappedInCoa: resolvedExp.unmappedInCoa,
          accumAccountId: resolvedAccum.accountId,
          accumAccountName: resolvedAccum.accountName,
        };
      });

    const totalMonthly = Math.round(groups.reduce((s, g) => s + g.monthlyAmount, 0) * 100) / 100;
    const jvReference = `JV-DEPR-${monthKey.replace('-', '')}`;
    return { monthKey, monthEndIso, jvReference, groups, totalMonthly, categoryTotals };
  }, [computedRows, asOfDate, coaDeprAccounts, coaAccumDeprAccounts, ppeDeprAccountMap, ppeAccumAccountMap, glAccumDepr]);

  const alreadyPostedMonthlyJv = useMemo(
    () => (currentClient?.journalVouchers || []).some((v: any) => !v?.isVoided && !v?.is_voided && v.reference === monthlyDeprPerPpe.jvReference),
    [currentClient?.journalVouchers, monthlyDeprPerPpe.jvReference],
  );

  // Build balanced multi-line Monthly Depreciation JV preview (1 Dr + 1 Cr per postable PPE account title)
  const jeLines = useMemo(() => {
    const lines: Array<{
      accountId: string;
      accountName: string;
      ppeTitle: string;
      ppeKey: string;
      expenseCategory?: DeprExpenseCategory;
      expenseShortLabel?: string;
      debit: number;
      credit: number;
    }> = [];
    for (const g of monthlyDeprPerPpe.groups) {
      lines.push({
        accountId: g.expenseAccountId,
        accountName: g.expenseAccountName,
        ppeTitle: g.ppeTitle,
        ppeKey: g.ppeKey,
        expenseCategory: g.expenseCategory,
        expenseShortLabel: g.expenseShortLabel,
        debit: g.monthlyAmount,
        credit: 0,
      });
      lines.push({
        accountId: g.accumAccountId,
        accountName: g.accumAccountName,
        ppeTitle: g.ppeTitle,
        ppeKey: g.ppeKey,
        debit: 0,
        credit: g.monthlyAmount,
      });
    }
    return lines;
  }, [monthlyDeprPerPpe]);

  const jeTotals = useMemo(() => {
    const dr = Math.round(jeLines.reduce((s, l) => s + l.debit, 0) * 100) / 100;
    const cr = Math.round(jeLines.reduce((s, l) => s + l.credit, 0) * 100) / 100;
    return { dr, cr, balanced: jeLines.length >= 2 && Math.abs(dr - cr) < 0.01 };
  }, [jeLines]);
  const jeBalanced = jeTotals.balanced;

  const handleAutoPostMonthlyJv = async () => {
    if (!canEdit || postingJv) return;
    if (monthlyDeprPerPpe.groups.length === 0 || monthlyDeprPerPpe.totalMonthly <= 0) {
      showToast('No monthly depreciation to post for the selected period.');
      return;
    }
    if (alreadyPostedMonthlyJv) {
      showToast(`Monthly depreciation JV (${monthlyDeprPerPpe.jvReference}) is already posted to GJ & GL.`);
      return;
    }

    // Ensure every Debit (Cost / Admin / Selling) and Credit (Accumulated Depreciation) line
    // resolves to a valid postable COA accountId so the entry posts cleanly to both GJ and GL.
    const unmappedLines = jeLines.filter((l) => !l.accountId);
    if (unmappedLines.length > 0) {
      const sample = unmappedLines[0];
      setShowJE(true);
      showToast(
        `Missing COA account for "${sample.accountName}". Select a valid COA account in the Monthly JE panel (or add it in Chart of Accounts) before posting to GJ & GL.`,
      );
      return;
    }

    setPostingJv(true);
    try {
      const voucherId = crypto.randomUUID();
      const memoText = `Monthly Depreciation (${monthlyDeprPerPpe.monthKey}) — ${DEPR_CATEGORY_ORDER.filter((c) => monthlyDeprPerPpe.categoryTotals[c] > 0)
        .map((c) => `${DEPR_CATEGORY_META[c].shortLabel}: ₱${formatCurrency(monthlyDeprPerPpe.categoryTotals[c])}`)
        .join(' | ')}`;

      const voucherLines: JournalVoucherLine[] = jeLines.map((l, idx) => ({
        id: `depr-line-${idx + 1}-${crypto.randomUUID().slice(0, 8)}`,
        accountId: l.accountId,
        accountName: l.accountName,
        debit: l.debit,
        credit: l.credit,
      }));

      const voucher: JournalVoucher = {
        id: voucherId,
        date: monthlyDeprPerPpe.monthEndIso,
        reference: monthlyDeprPerPpe.jvReference,
        memo: memoText,
        lines: voucherLines,
      };

      // Build matching General Journal rows (auto-linked to this JV; saveJournalVoucher
      // atomically persists JV + GJ rows and posts balanced double-entry lines directly to GL).
      const gjEntries = voucherLines.map((vl, idx) => {
        const isCredit = vl.credit > 0 && vl.debit === 0;
        const isLast = idx === voucherLines.length - 1;
        return {
          id: `${voucherId}__${vl.id}`,
          values: {
            date: monthlyDeprPerPpe.monthEndIso,
            ref_no: monthlyDeprPerPpe.jvReference,
            particulars: `${isCredit ? '    ' : ''}${vl.accountName}${isLast ? `  —  (${memoText})` : ''}`,
            pr: vl.accountId,
            debit: vl.debit > 0 ? vl.debit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '',
            credit: vl.credit > 0 ? vl.credit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '',
          },
        };
      });

      await saveJournalVoucher(currentClientId, voucher, gjEntries);
      showToast(
        `Posted ${monthlyDeprPerPpe.jvReference} to General Journal & General Ledger (${monthlyDeprPerPpe.groups.length} PPE ${monthlyDeprPerPpe.groups.length === 1 ? 'account' : 'accounts'} · ₱${formatCurrency(monthlyDeprPerPpe.totalMonthly)}).`,
      );
      setShowJE(true);
    } catch (err: any) {
      showToast(err?.message || 'Failed to post Monthly Depreciation JV.');
    } finally {
      setPostingJv(false);
    }
  };

  const legalName = currentClient ? getClientLegalDisplayName(currentClient) : '';
  const clientAddress = [
    currentClient?.substreet,
    currentClient?.street,
    currentClient?.barangay,
    currentClient?.district,
    currentClient?.city,
    currentClient?.zipCode,
  ]
    .filter(Boolean)
    .join(', ');

  const handleExportCsv = () => {
    const headers = [
      'Date Purchased',
      'Invoice #',
      'Asset Description',
      'Method',
      'Status',
      'Cost',
      'Useful Life (Yrs)',
      'Salvage Value',
      'Prior Acc. Depreciation',
      'CY Depreciation',
      'Ending Acc. Depreciation',
      'Net Carrying Value',
      'Disposal Date',
      'Disposal Proceeds',
      'Disposal Gain / (Loss)',
    ];
    const rows: any[][] = [
      [sanitizeCsvCell(legalName)],
      ['FIXED ASSET LAPSING SCHEDULE'],
      [`As of ${formatDisplayDate(asOfDate)}`],
      [],
      headers,
      ...filteredRows
        .filter(({ row }) => !row.hasCompositions)
        .map(({ row, calc }) => [
          sanitizeCsvCell(row.datePurchased || ''),
          sanitizeCsvCell(row.invoiceNo || ''),
          sanitizeCsvCell(row.description || ''),
          sanitizeCsvCell(DEPRECIATION_METHODS.find((m) => m.value === (row.method || 'straight-line'))?.label || 'Straight-Line'),
          calc.isDisposedAsOf ? 'Disposed' : calc.isFullyDepreciated ? 'Fully Depreciated' : 'Active',
          Number((Number(row.cost) || 0).toFixed(2)),
          Number(row.usefulLifeYears) || 0,
          Number((Number(row.salvageValue) || 0).toFixed(2)),
          Number(calc.priorAccumulated.toFixed(2)),
          Number(calc.currentYearDepreciation.toFixed(2)),
          Number(calc.endingAccumulated.toFixed(2)),
          Number(calc.netCarryingValue.toFixed(2)),
          sanitizeCsvCell(calc.isDisposedAsOf ? row.disposalDate || '' : ''),
          calc.isDisposedAsOf ? Number((Number(row.disposalProceeds) || 0).toFixed(2)) : '',
          calc.isDisposedAsOf ? Number(calc.disposalGain.toFixed(2)) : '',
        ]),
      [
        'TOTAL (ACTIVE COST / ALL CY DEPR.)',
        '',
        '',
        '',
        '',
        Number(totals.activeCost.toFixed(2)),
        '',
        '',
        Number(totals.priorAccumulated.toFixed(2)),
        Number(totals.currentYearDepreciation.toFixed(2)),
        Number(totals.endingAccumulated.toFixed(2)),
        Number(totals.netCarryingValue.toFixed(2)),
        '',
        '',
        '',
      ],
    ];
    generateCSV(`asset-lapsing-schedule-${asOfDate}.csv`, rows);
  };

  // Live preview inside Dispose Modal
  const disposePreview = useMemo(() => {
    if (!disposeTarget) return null;
    const d = disposalDateInput || asOfDate;
    const target = effectiveSchedule.find((r) => r.id === disposeTarget.id) || (disposeTarget as GlSourcedAssetEntry);
    const nbv = computeEffectiveAssetRow({ ...target, disposed: false }, d).netCarryingValue;
    const proceeds = Math.max(0, parseFloat(disposalProceedsInput) || 0);
    const gain = Math.round((proceeds - nbv) * 100) / 100;
    return { nbv, proceeds, gain };
  }, [disposeTarget, effectiveSchedule, disposalDateInput, disposalProceedsInput, asOfDate]);

  // Subledger data for selected PPE Group modal
  const activeSubledgerGroup = useMemo(() => {
    if (!subledgerGroupKey) return null;
    const grp = groupedSections.find((g) => g.key === subledgerGroupKey);
    if (!grp) return null;
    const coaAcc = ppeCoaAccounts.find((a) => a.name.trim().toLowerCase() === grp.key);
    const glAcc = (currentClient?.glAccounts || []).find(
      (g) => (coaAcc && g.accountId === coaAcc.id) || (g.accountTitle || '').trim().toLowerCase() === grp.key,
    );
    const costTx = buildGlRunningTransactions(glAcc, coaAcc ? glOpeningBalance(coaAcc) : 0, 'debit', asOfDate);

    const accumTxByAccount = grp.glAccumAccounts.map((a) => {
      const contraCoa = allCoaAccounts.find((c) => c.id === a.accountId);
      const contraGl = (currentClient?.glAccounts || []).find(
        (g) => g.accountId === a.accountId || (g.accountTitle || '').trim().toLowerCase() === a.accountName.trim().toLowerCase(),
      );
      return {
        ...a,
        transactions: buildGlRunningTransactions(contraGl, contraCoa ? glOpeningBalance(contraCoa) : 0, 'credit', asOfDate),
      };
    });

    return {
      group: grp,
      accountId: coaAcc?.id || glAcc?.accountId || '',
      costTx,
      accumTxByAccount,
    };
  }, [subledgerGroupKey, groupedSections, ppeCoaAccounts, allCoaAccounts, currentClient?.glAccounts, asOfDate]);

  // Subledger data for selected individual Asset modal
  const activeAssetSubledger = useMemo(() => {
    if (!subledgerAsset) return null;
    const calc = computeEffectiveAssetRow(subledgerAsset, asOfDate);
    const rollforward = buildAssetYearByYearRollforward(subledgerAsset, asOfDate);
    const glAcc = (currentClient?.glAccounts || []).find(
      (g) => (subledgerAsset.glAccountId && g.accountId === subledgerAsset.glAccountId) ||
        (g.accountTitle || '').trim().toLowerCase() === (subledgerAsset.description || '').trim().toLowerCase(),
    );
    const coaAcc = ppeCoaAccounts.find(
      (a) => a.id === subledgerAsset.glAccountId || a.name.trim().toLowerCase() === (subledgerAsset.description || '').trim().toLowerCase(),
    );
    const allTx = buildGlRunningTransactions(glAcc, coaAcc ? glOpeningBalance(coaAcc) : 0, 'debit', asOfDate);
    const refLower = (subledgerAsset.invoiceNo || '').trim().toLowerCase();
    const matchedTx = refLower
      ? allTx.filter((t) => t.refNo.toLowerCase() === refLower || t.date === subledgerAsset.datePurchased)
      : allTx.filter((t) => t.date === subledgerAsset.datePurchased || t.id === 'opening');
    return {
      asset: subledgerAsset,
      calc,
      rollforward,
      matchedTx: matchedTx.length > 0 ? matchedTx : allTx,
      accountId: coaAcc?.id || glAcc?.accountId || '',
    };
  }, [subledgerAsset, asOfDate, currentClient?.glAccounts, ppeCoaAccounts]);

  const handleExportGroupSubledgerCsv = () => {
    if (!activeSubledgerGroup) return;
    const { group, costTx, accumTxByAccount } = activeSubledgerGroup;
    const rows: any[][] = [
      [sanitizeCsvCell(legalName)],
      [sanitizeCsvCell(`FIXED ASSET SUBSIDIARY LEDGER — ${group.label.toUpperCase()}`)],
      [`As of ${formatDisplayDate(asOfDate)}`],
      [],
      ['SECTION', 'DATE', 'REF #', 'PARTICULARS', 'SOURCE', 'DEBIT', 'CREDIT', 'RUNNING BALANCE'],
      ...costTx.map((t) => ['ASSET COST', sanitizeCsvCell(t.date), sanitizeCsvCell(t.refNo), sanitizeCsvCell(t.particulars), sanitizeCsvCell(t.source), t.debit.toFixed(2), t.credit.toFixed(2), t.runningBalance.toFixed(2)]),
      ...accumTxByAccount.flatMap((acc) =>
        acc.transactions.map((t) => [sanitizeCsvCell(acc.accountName), sanitizeCsvCell(t.date), sanitizeCsvCell(t.refNo), sanitizeCsvCell(t.particulars), sanitizeCsvCell(t.source), t.debit.toFixed(2), t.credit.toFixed(2), t.runningBalance.toFixed(2)]),
      ),
    ];
    generateCSV(`ppe-subledger-${group.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${asOfDate}.csv`, rows);
  };

  const handleExportAssetSubledgerCsv = () => {
    if (!activeAssetSubledger) return;
    const { asset, rollforward } = activeAssetSubledger;
    const rows: any[][] = [
      [sanitizeCsvCell(legalName)],
      [sanitizeCsvCell(`FIXED ASSET SUBLEDGER CARD — ${asset.description}`)],
      [sanitizeCsvCell(`Particulars: ${asset.glParticulars || asset.description} · Ref: ${asset.invoiceNo || 'N/A'} · Cost: ${formatCurrency(asset.cost)}`)],
      [],
      ['YEAR', 'AS OF', 'PRIOR ACC. DEPR.', 'ANNUAL DEPRECIATION', 'ENDING ACC. DEPR.', 'NET CARRYING VALUE'],
      ...rollforward.map((r) => [r.year, r.asOf, r.priorAccum.toFixed(2), r.yearDepr.toFixed(2), r.endingAccum.toFixed(2), r.nbv.toFixed(2)]),
    ];
    generateCSV(`asset-subledger-${(asset.invoiceNo || asset.description).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${asOfDate}.csv`, rows);
  };

  if (!currentClient || !currentClientId) return null;

  return (
    <div className="w-full flex flex-col">
      <PageHeader
        title="Asset Lapsing Schedule"
        icon={<Wrench className="text-orange-500" />}
        centered
        actions={
          <div className="no-print flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <FileDown className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={() =>
                printReportPage('Fixed Asset Lapsing Schedule', {
                  orientation: 'landscape',
                  subtitle: `As of ${formatDisplayDate(asOfDate)}`,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-white px-3 py-2 text-xs font-bold text-white dark:text-slate-900 hover:opacity-90"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
          </div>
        }
      />

      <div className="p-4 md:p-6 flex-1">
        {/* Print-friendly formal report header */}
        <div className="text-center mb-5">
          <div className="text-lg font-bold uppercase tracking-wide text-slate-900 dark:text-white">
            {legalName}
          </div>
          {clientAddress && (
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{clientAddress}</div>
          )}
          {currentClient.tin && (
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              TIN: {currentClient.tin}
            </div>
          )}
          <div className="text-sm font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200 mt-2">
            Fixed Asset Lapsing Schedule
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            As of {formatDisplayDate(asOfDate)} · PAS 16 / PFRS for SMEs Sec. 17 · Sourced from General Ledger (PPE Hierarchy)
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Active Asset Cost
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              ₱{formatCurrency(totals.activeCost)}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {totals.activeCount} active
              {totals.disposedCount > 0 ? ` · ${totals.disposedCount} disposed` : ''}
              {totals.fullyDepreciatedCount > 0 ? ` · ${totals.fullyDepreciatedCount} fully depr.` : ''}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Prior Acc. Depreciation
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-slate-700 dark:text-slate-200">
              ₱{formatCurrency(totals.priorAccumulated)}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Through Dec 31, {Number(asOfDate.slice(0, 4)) - 1}</div>
          </div>
          <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
              CY Depreciation (Auto-JE)
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-blue-700 dark:text-blue-300">
              ₱{formatCurrency(totals.currentYearDepreciation)}
            </div>
            <div className="text-[11px] text-blue-600/70 dark:text-blue-400/70 mt-0.5">
              Includes mid-year disposals
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
              Net Carrying Value
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
              ₱{formatCurrency(totals.netCarryingValue)}
            </div>
            <div className="text-[11px] text-emerald-600/70 dark:text-emerald-400/70 mt-0.5">
              Sched. Acc. Depr: ₱{formatCurrency(totals.endingAccumulated)} · GL Acc. Depr: ₱{formatCurrency(totalGlAccumDepr.ending)}
            </div>
          </div>
        </div>

        {/* Interactive Toolbar (hidden on print) */}
        <div className="no-print flex flex-wrap justify-between items-center gap-3 mb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search asset or invoice #…"
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500 w-52"
              />
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-xs">
              {(['all', 'active', 'disposed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-md font-semibold capitalize transition-colors ${
                    statusFilter === st
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold rounded-lg bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-900/60">
              <BookOpen className="w-3.5 h-3.5" />
              GL PPE Auto-Synced ({glCount})
            </span>
            <button
              type="button"
              onClick={() => setGroupByDescription((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
                groupByDescription
                  ? 'bg-orange-500 text-white border-orange-500'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
              title="Group purchased PPE assets under each Asset Description"
            >
              {groupByDescription ? <Layers className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
              {groupByDescription ? 'Grouped by PPE' : 'Flat List'}
            </button>
            <button
              type="button"
              onClick={() => setShowJE((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
                showJE
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Calculator className="w-3.5 h-3.5" />
              Monthly JE ({monthlyDeprPerPpe.groups.length})
            </button>
            {canEdit && (
              <button
                type="button"
                onClick={() => { void handleAutoPostMonthlyJv(); }}
                disabled={postingJv || monthlyDeprPerPpe.totalMonthly <= 0 || alreadyPostedMonthlyJv}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-colors disabled:opacity-50 ${
                  alreadyPostedMonthlyJv
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                }`}
                title={
                  alreadyPostedMonthlyJv
                    ? `Already posted as ${monthlyDeprPerPpe.jvReference}`
                    : `Auto-post monthly depreciation JV per postable PPE account (${monthlyDeprPerPpe.monthKey})`
                }
              >
                {alreadyPostedMonthlyJv ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                {alreadyPostedMonthlyJv
                  ? `Posted (${monthlyDeprPerPpe.jvReference})`
                  : postingJv
                    ? 'Posting...'
                    : 'Auto-Post Monthly JV'}
              </button>
            )}
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">As of</label>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 rounded-lg outline-none"
            />
          </div>
        </div>

        {/* Auto-JE Preview Panel */}
        {showJE && (
          <div className="mb-4 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                Monthly Depreciation Journal Entry per Postable PPE Account ({monthlyDeprPerPpe.monthKey} · Ref: {monthlyDeprPerPpe.jvReference})
              </div>
              <button
                type="button"
                onClick={() => setShowJE(false)}
                className="no-print text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {jeLines.length === 0 ? (
              <div className="text-xs text-slate-500">No depreciable monthly depreciation to record for this period (Land and CIP are excluded).</div>
            ) : (
              <>
                <div className="mb-2.5 flex flex-wrap items-center gap-2 text-[11px]">
                  {DEPR_CATEGORY_ORDER.filter((cat) => monthlyDeprPerPpe.categoryTotals[cat] > 0).map((cat) => (
                    <span
                      key={cat}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-bold ${DEPR_CATEGORY_META[cat].badgeClass}`}
                    >
                      <span>{DEPR_CATEGORY_META[cat].shortLabel}:</span>
                      <span className="font-mono tabular-nums">₱{formatCurrency(monthlyDeprPerPpe.categoryTotals[cat])}</span>
                    </span>
                  ))}
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-500 dark:text-slate-400 uppercase text-[10px]">
                      <th className="text-left py-1">Account (PPE)</th>
                      <th className="text-left py-1">Classification</th>
                      <th className="text-right py-1">Debit</th>
                      <th className="text-right py-1">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jeLines.map((l, i) => (
                      <tr key={i} className="border-t border-blue-100 dark:border-blue-900/40">
                        <td className={`py-1.5 ${l.debit > 0 ? 'pl-2 font-semibold' : 'pl-8 italic'}`}>
                          {l.debit > 0 && canEdit && !alreadyPostedMonthlyJv && coaDeprAccounts.accounts.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <select
                                value={l.accountId}
                                onChange={(e) => handleSetPpeDeprAccount(l.ppeKey, e.target.value)}
                                className="no-print max-w-[260px] rounded-md border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
                                title={`Select COA Depreciation Expense account for ${l.ppeTitle}`}
                              >
                                {coaDeprAccounts.availableCategories.map((cat) => (
                                  <optgroup key={cat} label={DEPR_CATEGORY_META[cat].label}>
                                    {coaDeprAccounts.byCategory[cat].map((accOpt) => (
                                      <option key={accOpt.id} value={accOpt.id}>
                                        {accOpt.name}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))}
                              </select>
                              <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                                ({l.ppeTitle})
                              </span>
                            </div>
                          ) : l.credit > 0 && canEdit && !alreadyPostedMonthlyJv && coaAccumDeprAccounts.length > 0 ? (
                            <select
                              value={l.accountId}
                              onChange={(e) => handleSetPpeAccumAccount(l.ppeKey, e.target.value)}
                              className="no-print max-w-[280px] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] italic text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500"
                              title={`Select COA Accumulated Depreciation account for ${l.ppeTitle}`}
                            >
                              {!l.accountId && <option value="">— Select Accumulated Depreciation COA —</option>}
                              {coaAccumDeprAccounts.map((accOpt) => (
                                <option key={accOpt.id} value={accOpt.id}>
                                  {accOpt.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span>
                              {l.accountName}
                              {l.debit > 0 && (
                                <span className="ml-1.5 text-[10px] font-normal text-slate-500 dark:text-slate-400">
                                  ({l.ppeTitle})
                                </span>
                              )}
                            </span>
                          )}
                        </td>
                        <td className="py-1.5">
                          {l.debit > 0 && l.expenseCategory ? (
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${DEPR_CATEGORY_META[l.expenseCategory].badgeClass}`}
                            >
                              {l.expenseShortLabel}
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-400">Contra-Asset</span>
                          )}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums">
                          {l.debit > 0 ? `₱${formatCurrency(l.debit)}` : '—'}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums">
                          {l.credit > 0 ? `₱${formatCurrency(l.credit)}` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {jeBalanced && (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-blue-200 dark:border-blue-900/60 pt-2">
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  Balanced — Total Dr ₱{formatCurrency(jeTotals.dr)} / Cr ₱{formatCurrency(jeTotals.cr)} across {monthlyDeprPerPpe.groups.length} postable PPE {monthlyDeprPerPpe.groups.length === 1 ? 'account' : 'accounts'}
                </div>
                <div className="no-print flex items-center gap-2">
                  {canEdit && !alreadyPostedMonthlyJv && (
                    <button
                      type="button"
                      onClick={() => { void handleAutoPostMonthlyJv(); }}
                      disabled={postingJv}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-bold disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {postingJv ? 'Posting...' : `Post ${monthlyDeprPerPpe.jvReference} to GJ & GL`}
                    </button>
                  )}
                  {alreadyPostedMonthlyJv && (
                    <button
                      type="button"
                      onClick={() => navigate('/ledger')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Posted to GJ & GL · View GL
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Main PAS 16 / BIR Lapsing Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <table className="w-full text-xs whitespace-nowrap min-w-[1240px]">
            <thead>
              <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase tracking-wider font-bold text-[10px]">
                <th className="px-3 py-3 text-left">Date Purchased</th>
                <th className="px-3 py-3 text-left">Invoice #</th>
                <th className="px-3 py-3 text-left">PPE Description / GL Particulars</th>
                <th className="px-3 py-3 text-left">Method</th>
                <th className="px-3 py-3 text-right">Cost</th>
                <th className="px-3 py-3 text-right">Life (yr)</th>
                <th className="px-3 py-3 text-right">Salvage</th>
                <th className="px-3 py-3 text-right">Prior Acc. Depr.</th>
                <th className="px-3 py-3 text-right">CY Depreciation</th>
                <th className="px-3 py-3 text-right">End Acc. Depr.</th>
                <th className="px-3 py-3 text-right">Net Carrying Value</th>
                <th className="no-print px-2 py-3 w-20 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {((groupByDescription && groupedSections.length === 0) || (!groupByDescription && filteredRows.length === 0)) && (
                <tr>
                  <td colSpan={12} className="text-center py-14 text-slate-400">
                    {effectiveSchedule.length === 0
                      ? 'No PPE postings found in the General Ledger yet. Post an asset acquisition under Property, Plant & Equipment in your journals/General Ledger.'
                      : 'No assets match the current filter.'}
                  </td>
                </tr>
              )}
              {groupByDescription ? (
                groupedSections.map((group) => {
                  const isCollapsed = Boolean(collapsedGroups[group.key]);
                  const groupNonDeprReason =
                    group.rows.length > 0 && group.rows.every((r) => r.row.nonDepreciable)
                      ? group.rows[0].row.nonDepreciableReason || getNonDepreciableReason(group.label) || 'CIP'
                      : null;
                  const groupDeprExp = groupNonDeprReason ? null : resolvePpeDeprExpense(group.label);
                  return (
                    <Fragment key={`grp-${group.key}`}>
                      <tr className="bg-orange-50/70 dark:bg-orange-950/25 border-t-2 border-orange-200/70 dark:border-orange-900/50">
                        <td colSpan={4} className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => toggleGroup(group.key)}
                                className="inline-flex items-center gap-1.5 text-left font-black text-slate-900 dark:text-white hover:text-orange-600 dark:hover:text-orange-400"
                              >
                                {isCollapsed ? (
                                  <ChevronRight className="w-4 h-4 text-orange-500 shrink-0 no-print" />
                                ) : (
                                  <ChevronDown className="w-4 h-4 text-orange-500 shrink-0 no-print" />
                                )}
                                <span>{group.label}</span>
                                <span className="ml-1 rounded-full bg-orange-100 dark:bg-orange-900/50 text-orange-800 dark:text-orange-300 px-2 py-0.5 text-[10px] font-bold">
                                  {group.rows.length} {group.rows.length === 1 ? 'asset' : 'assets'}
                                </span>
                              </button>
                              {groupNonDeprReason ? (
                                <span className="rounded-full bg-amber-100 dark:bg-amber-900/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-2 py-0.5 text-[10px] font-bold uppercase">
                                  Non-Depreciable ({groupNonDeprReason})
                                </span>
                              ) : groupDeprExp ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${DEPR_CATEGORY_META[groupDeprExp.category].badgeClass}`}
                                    title={`Depreciation Expense Classification: ${groupDeprExp.categoryLabel}`}
                                  >
                                    {groupDeprExp.shortLabel}
                                  </span>
                                  {coaDeprAccounts.accounts.length > 0 && canEdit ? (
                                    <select
                                      value={groupDeprExp.accountId}
                                      onChange={(e) => handleSetPpeDeprAccount(group.key, e.target.value)}
                                      className="no-print max-w-[210px] rounded-md border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500"
                                      title="Identify Depreciation Expense account from your COA (Cost / Admin / Selling)"
                                    >
                                      {coaDeprAccounts.availableCategories.map((cat) => (
                                        <optgroup key={cat} label={DEPR_CATEGORY_META[cat].label}>
                                          {coaDeprAccounts.byCategory[cat].map((accOpt) => (
                                            <option key={accOpt.id} value={accOpt.id}>
                                              {accOpt.name}
                                            </option>
                                          ))}
                                        </optgroup>
                                      ))}
                                    </select>
                                  ) : (
                                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                      {groupDeprExp.accountName}
                                    </span>
                                  )}
                                </div>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSubledgerTab('cost');
                                setSubledgerGroupKey(group.key);
                              }}
                              className="no-print inline-flex items-center gap-1 rounded-md border border-orange-200 dark:border-orange-800 bg-white/80 dark:bg-slate-900/80 px-2 py-1 text-[10px] font-bold text-orange-700 dark:text-orange-300 hover:bg-orange-100 dark:hover:bg-orange-900/40"
                              title={`View Subsidiary Ledger for ${group.label}`}
                            >
                              <Eye className="w-3 h-3" /> Subledger
                            </button>

                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                          {formatCurrency(group.activeCost)}
                        </td>
                        <td></td>
                        <td></td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                          {formatCurrency(group.priorAccumulated)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400">
                          {formatCurrency(group.currentYearDepreciation)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                          {formatCurrency(group.endingAccumulated)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400">
                          {formatCurrency(group.netCarryingValue)}
                        </td>
                        <td className="no-print"></td>
                      </tr>
                      {!isCollapsed &&
                        group.rows.map(({ row, calc, salvageExceedsCost }) => {
                          const isComp = Boolean(row.isOpeningComposition);
                          const isParentWithComps = Boolean(row.isOpeningBalance && row.hasCompositions);
                          const isNonDepr = Boolean(row.nonDepreciable);
                          const deprLocked = !canEdit || calc.isDisposedAsOf || isNonDepr || isParentWithComps;
                          const unallocCost = isParentWithComps
                            ? Math.round(((Number(row.cost) || 0) - (Number(row.allocatedCost) || 0)) * 100) / 100
                            : 0;
                          const unallocAccum = isParentWithComps
                            ? Math.round(((Number(row.glBeginningAccumDepr) || 0) - (Number(row.allocatedBegAccum) || 0)) * 100) / 100
                            : 0;
                          return (
                            <tr
                              key={row.id}
                              className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors ${
                                calc.isDisposedAsOf
                                  ? 'bg-slate-50/60 dark:bg-slate-900/50 text-slate-500'
                                  : isParentWithComps
                                    ? 'bg-slate-50/80 dark:bg-slate-800/30'
                                    : isComp
                                      ? 'bg-cyan-50/25 dark:bg-cyan-950/10'
                                      : ''
                              }`}
                            >
                              <td className={`py-1 border-l-2 ${isComp ? 'pl-9 pr-1 border-cyan-400/70' : 'pl-5 pr-1 border-orange-300/70 dark:border-orange-800/60'}`}>
                                {isComp ? (
                                  <input
                                    type="date"
                                    disabled={!canEdit || calc.isDisposedAsOf}
                                    value={row.datePurchased}
                                    onChange={(e) => handleUpdateOpeningComp(row.id, 'datePurchased', e.target.value)}
                                    className="w-full bg-transparent border border-slate-200/70 dark:border-slate-700/70 focus:border-blue-500 rounded-lg px-2 py-1 outline-none disabled:opacity-70"
                                  />
                                ) : row.isOpeningBalance && !isParentWithComps ? (
                                  <input
                                    type="date"
                                    disabled={!canEdit || calc.isDisposedAsOf}
                                    value={row.datePurchased}
                                    onChange={(e) => handleUpdateRow(row.id, 'datePurchased', e.target.value)}
                                    className="w-full bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                                  />
                                ) : (
                                  <div className="px-2 py-1.5 font-mono text-slate-700 dark:text-slate-200">{row.datePurchased || '—'}</div>
                                )}
                              </td>
                              <td className="px-1 py-1">
                                {isComp ? (
                                  <input
                                    type="text"
                                    disabled={!canEdit || calc.isDisposedAsOf}
                                    value={row.invoiceNo}
                                    onChange={(e) => handleUpdateOpeningComp(row.id, 'invoiceNo', e.target.value)}
                                    placeholder="Ref / INV"
                                    className="w-24 bg-transparent border border-slate-200/70 dark:border-slate-700/70 focus:border-blue-500 rounded-lg px-2 py-1 outline-none font-mono disabled:opacity-70"
                                  />
                                ) : (
                                  <div className="px-2 py-1.5 font-mono text-slate-700 dark:text-slate-200">{row.invoiceNo || '—'}</div>
                                )}
                              </td>
                              <td className="px-1 py-1">
                                {isComp ? (
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      disabled={!canEdit || calc.isDisposedAsOf}
                                      value={row.glParticulars || ''}
                                      onChange={(e) => handleUpdateOpeningComp(row.id, 'itemName', e.target.value)}
                                      placeholder="Composition item name"
                                      className="w-48 bg-transparent border border-slate-200/70 dark:border-slate-700/70 focus:border-blue-500 rounded-lg px-2 py-1 outline-none font-medium disabled:opacity-70"
                                    />
                                    <span className="rounded bg-cyan-100 dark:bg-cyan-900/50 text-cyan-800 dark:text-cyan-300 px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0">
                                      Comp.
                                    </span>
                                  </div>
                                ) : (
                                  <div className="px-2 py-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[200px]" title={row.glParticulars || row.description}>
                                        {row.glParticulars || row.description}
                                      </span>
                                      <span className="rounded bg-cyan-100 dark:bg-cyan-900/50 text-cyan-800 dark:text-cyan-300 px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0">
                                        GL
                                      </span>
                                      {isNonDepr && (
                                        <span className="rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0">
                                          Non-Depreciable ({row.nonDepreciableReason || 'CIP'})
                                        </span>
                                      )}
                                      {calc.isFullyDepreciated && (
                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-500 shrink-0">
                                          Fully Depr.
                                        </span>
                                      )}
                                      {row.isOpeningBalance && canEdit && (
                                        <button
                                          type="button"
                                          onClick={() => handleAddOpeningComposition(row)}
                                          className="no-print inline-flex items-center gap-0.5 rounded-md bg-cyan-600 hover:bg-cyan-700 text-white px-2 py-0.5 text-[10px] font-bold"
                                          title="Add a composition line under this Beginning Balance"
                                        >
                                          <Plus className="w-3 h-3" /> Add Composition
                                        </button>
                                      )}
                                    </div>
                                    <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[280px]">
                                      {isParentWithComps ? (
                                        Math.abs(unallocCost) < 0.01 && Math.abs(unallocAccum) < 0.01 ? (
                                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                            Compositions reconciled with GL Beginning Balance
                                          </span>
                                        ) : (
                                          <span className="text-amber-600 dark:text-amber-400 font-semibold">
                                            Unallocated — Cost: ₱{formatCurrency(unallocCost)}
                                            {!isNonDepr ? ` · Beg. Depr: ₱${formatCurrency(unallocAccum)}` : ''}
                                          </span>
                                        )
                                      ) : (
                                        <>{row.glPartyName ? `${row.glPartyName} · ` : ''}{row.glSource || 'General Ledger'}</>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </td>
                              <td className="px-1 py-1">
                                {isNonDepr ? (
                                  <span className="px-2 text-[11px] italic text-slate-400">Not Depreciated</span>
                                ) : isParentWithComps ? (
                                  <span className="px-2 text-[11px] italic text-slate-400">See compositions</span>
                                ) : (
                                  <select
                                    disabled={deprLocked}
                                    value={row.method || 'straight-line'}
                                    onChange={(e) =>
                                      isComp
                                        ? handleUpdateOpeningComp(row.id, 'method', e.target.value as DepreciationMethod)
                                        : handleUpdateRow(row.id, 'method', e.target.value as DepreciationMethod)
                                    }
                                    className="bg-transparent border border-slate-200/70 dark:border-slate-700/70 hover:border-blue-400 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none text-xs disabled:opacity-70"
                                  >
                                    {DEPRECIATION_METHODS.map((m) => (
                                      <option key={m.value} value={m.value}>
                                        {m.label}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </td>
                              <td className="px-1 py-1">
                                {isComp ? (
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    disabled={!canEdit || calc.isDisposedAsOf}
                                    value={row.cost || ''}
                                    onChange={(e) => handleUpdateOpeningComp(row.id, 'cost', parseFloat(e.target.value) || 0)}
                                    placeholder="0.00"
                                    className="w-28 text-right font-mono tabular-nums bg-transparent border border-slate-200/70 dark:border-slate-700/70 focus:border-blue-500 rounded-lg px-2 py-1 outline-none disabled:opacity-70"
                                  />
                                ) : (
                                  <div className={`px-2 py-1.5 text-right font-mono tabular-nums font-semibold ${isParentWithComps ? 'text-slate-400' : 'text-slate-800 dark:text-slate-100'}`}>
                                    {formatCurrency(row.cost)}
                                  </div>
                                )}
                              </td>
                              <td className="px-1 py-1">
                                {isNonDepr || isParentWithComps ? (
                                  <div className="px-2 py-1.5 text-right font-mono text-slate-400">—</div>
                                ) : (
                                  <input
                                    type="number"
                                    min={0}
                                    step="1"
                                    disabled={deprLocked}
                                    value={row.usefulLifeYears || ''}
                                    onChange={(e) =>
                                      isComp
                                        ? handleUpdateOpeningComp(row.id, 'usefulLifeYears', parseFloat(e.target.value) || 0)
                                        : handleUpdateRow(row.id, 'usefulLifeYears', parseFloat(e.target.value) || 0)
                                    }
                                    placeholder="5"
                                    className="w-16 text-right font-mono tabular-nums bg-transparent border border-slate-200/70 dark:border-slate-700/70 hover:border-blue-400 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                                  />
                                )}
                              </td>
                              <td className="px-1 py-1">
                                {isNonDepr || isParentWithComps ? (
                                  <div className="px-2 py-1.5 text-right font-mono text-slate-400">—</div>
                                ) : (
                                  <div className="flex items-center justify-end gap-1">
                                    <input
                                      type="number"
                                      min={0}
                                      step="0.01"
                                      disabled={deprLocked}
                                      value={row.salvageValue || ''}
                                      onChange={(e) =>
                                        isComp
                                          ? handleUpdateOpeningComp(row.id, 'salvageValue', parseFloat(e.target.value) || 0)
                                          : handleUpdateRow(row.id, 'salvageValue', parseFloat(e.target.value) || 0)
                                      }
                                      placeholder="0.00"
                                      className={`w-24 text-right font-mono tabular-nums bg-transparent border rounded-lg px-2 py-1.5 outline-none disabled:opacity-70 ${
                                        salvageExceedsCost
                                          ? 'border-amber-400 text-amber-700 dark:text-amber-300'
                                          : 'border-slate-200/70 dark:border-slate-700/70 hover:border-blue-400 focus:border-blue-500'
                                      }`}
                                    />
                                    {salvageExceedsCost && (
                                      <span className="no-print text-amber-500" title="Salvage value exceeds cost; depreciation is clamped to 0.">
                                        <AlertTriangle className="w-3.5 h-3.5" />
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="px-1 py-1 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {isComp && !isNonDepr ? (
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    disabled={!canEdit || calc.isDisposedAsOf}
                                    value={row.glBeginningAccumDepr || ''}
                                    onChange={(e) => handleUpdateOpeningComp(row.id, 'beginningAccumDepr', parseFloat(e.target.value) || 0)}
                                    placeholder="0.00"
                                    className="w-24 text-right font-mono tabular-nums bg-transparent border border-slate-200/70 dark:border-slate-700/70 focus:border-blue-500 rounded-lg px-2 py-1 outline-none disabled:opacity-70"
                                    title="Beginning Accumulated Depreciation allocated to this composition line"
                                  />
                                ) : (
                                  <div className={`px-2 py-1.5 ${isParentWithComps ? 'text-slate-400' : ''}`}>
                                    {formatCurrency(isParentWithComps ? (row.glBeginningAccumDepr || 0) : calc.priorAccumulated)}
                                  </div>
                                )}
                              </td>
                              <td className={`px-3 py-1.5 text-right font-mono tabular-nums font-semibold ${isParentWithComps ? 'text-slate-400' : 'text-blue-600 dark:text-blue-400'}`}>
                                {isParentWithComps ? '—' : formatCurrency(calc.currentYearDepreciation)}
                              </td>
                              <td className={`px-3 py-1.5 text-right font-mono tabular-nums ${isParentWithComps ? 'text-slate-400' : 'text-slate-700 dark:text-slate-300'}`}>
                                {isParentWithComps ? '—' : formatCurrency(calc.endingAccumulated)}
                              </td>
                              <td className={`px-3 py-1.5 text-right font-mono tabular-nums font-bold ${isParentWithComps ? 'text-slate-400' : 'text-slate-800 dark:text-slate-100'}`}>
                                {isParentWithComps ? '—' : formatCurrency(calc.netCarryingValue)}
                                {!isParentWithComps && calc.isDisposedAsOf && (
                                  <div className={`text-[10px] font-semibold ${calc.disposalGain >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                    Disposed {row.disposalDate ? `(${row.disposalDate})` : ''} · {calc.disposalGain >= 0 ? 'Gain' : 'Loss'} ₱{formatCurrency(Math.abs(calc.disposalGain))}
                                  </div>
                                )}
                              </td>
                              <td className="no-print px-2 py-1.5 text-center whitespace-nowrap">
                                {!isParentWithComps && (
                                  <button
                                    type="button"
                                    onClick={() => setSubledgerAsset(row)}
                                    className="p-1.5 text-slate-400 hover:text-cyan-600 hover:bg-cyan-50 dark:hover:bg-cyan-900/20 rounded-lg transition-all"
                                    title="View Asset Subledger Card & Depreciation Roll-forward"
                                  >
                                    <Eye className="w-4 h-4" />
                                  </button>
                                )}
                                {!isParentWithComps && (!calc.isDisposedAsOf ? (
                                  <button type="button" onClick={() => openDisposeModal(row)} disabled={!canEdit} className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed" title={canEdit ? 'Dispose asset' : 'Edit Transactions permission required'}>
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                ) : (
                                  <button type="button" onClick={() => handleRestoreAsset(row)} disabled={!canEdit} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed" title={canEdit ? 'Undo disposal / restore asset' : 'Edit Transactions permission required'}>
                                    <RotateCcw className="w-4 h-4" />
                                  </button>
                                ))}
                                {isComp && canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveOpeningComp(row.id)}
                                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg transition-all"
                                    title="Remove composition line"
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}

                    </Fragment>
                  );
                })
              ) : filteredRows.map(({ row, calc, salvageExceedsCost }) => {
                const isNonDepr = Boolean(row.nonDepreciable);
                const locked = !canEdit || calc.isDisposedAsOf || isNonDepr;
                const glLocked = true;
                return (
                  <tr
                    key={row.id}
                    className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors ${
                      calc.isDisposedAsOf ? 'bg-slate-50/60 dark:bg-slate-900/50 text-slate-500' : ''
                    }`}
                  >
                    <td className="px-1 py-1">
                      <input
                        type="date"
                        disabled={locked || !row.isOpeningBalance}
                        value={row.datePurchased}
                        onChange={(e) => handleUpdateRow(row.id, 'datePurchased', e.target.value)}
                        className="w-full bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <input
                        type="text"
                        disabled={glLocked}
                        value={row.invoiceNo}
                        onChange={(e) => handleUpdateRow(row.id, 'invoiceNo', e.target.value)}
                        placeholder="INV-001"
                        className="w-24 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          disabled={glLocked}
                          value={row.description}
                          onChange={(e) => handleUpdateRow(row.id, 'description', e.target.value)}
                          placeholder="Asset description"
                          className="w-44 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                        />
                        {isNonDepr && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 shrink-0">
                            Non-Depreciable ({row.nonDepreciableReason || 'CIP'})
                          </span>
                        )}
                        {calc.isFullyDepreciated && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-500">
                            Fully Depr.
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-1 py-1">
                      <select
                        disabled={locked}
                        value={row.method || 'straight-line'}
                        onChange={(e) => handleUpdateRow(row.id, 'method', e.target.value as DepreciationMethod)}
                        className="bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none text-xs disabled:opacity-70"
                      >
                        {DEPRECIATION_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-1 py-1">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        disabled={glLocked}
                        value={row.cost || ''}
                        onChange={(e) => handleUpdateRow(row.id, 'cost', parseFloat(e.target.value) || 0)}
                        placeholder="0.00"
                        className="w-28 text-right font-mono tabular-nums bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <input
                        type="number"
                        min={0}
                        step="1"
                        disabled={locked}
                        value={row.usefulLifeYears || ''}
                        onChange={(e) => handleUpdateRow(row.id, 'usefulLifeYears', parseFloat(e.target.value) || 0)}
                        placeholder="5"
                        className="w-14 text-right font-mono tabular-nums bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <div className="flex items-center justify-end gap-1">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          disabled={locked}
                          value={row.salvageValue || ''}
                          onChange={(e) => handleUpdateRow(row.id, 'salvageValue', parseFloat(e.target.value) || 0)}
                          placeholder="0.00"
                          className={`w-24 text-right font-mono tabular-nums bg-transparent border rounded-lg px-2 py-1.5 outline-none disabled:opacity-70 ${
                            salvageExceedsCost
                              ? 'border-amber-400 text-amber-700 dark:text-amber-300'
                              : 'border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500'
                          }`}
                        />
                        {salvageExceedsCost && (
                          <span
                            className="no-print text-amber-500"
                            title="Salvage value exceeds cost; depreciation is clamped to 0."
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {formatCurrency(calc.priorAccumulated)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                      {formatCurrency(calc.currentYearDepreciation)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatCurrency(calc.endingAccumulated)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
                      {formatCurrency(calc.netCarryingValue)}
                      {calc.isDisposedAsOf && (
                        <div
                          className={`text-[10px] font-semibold ${
                            calc.disposalGain >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          Disposed {row.disposalDate ? `(${row.disposalDate})` : ''} ·{' '}
                          {calc.disposalGain >= 0 ? 'Gain' : 'Loss'} ₱{formatCurrency(Math.abs(calc.disposalGain))}
                        </div>
                      )}
                    </td>
                    <td className="no-print px-2 py-1.5 text-center whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSubledgerAsset(row)}
                        className="p-1.5 text-slate-400 hover:text-cyan-600 hover:bg-cyan-50 dark:hover:bg-cyan-900/20 rounded-lg transition-all"
                        title="View Asset Subledger Card & Depreciation Roll-forward"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      {!calc.isDisposedAsOf ? (
                        <button
                          type="button"
                          onClick={() => openDisposeModal(row)}
                          disabled={!canEdit}
                          className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                          title={canEdit ? 'Dispose asset' : 'Edit Transactions permission required'}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRestoreAsset(row)}
                          disabled={!canEdit}
                          className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                          title={canEdit ? 'Undo disposal / restore asset' : 'Edit Transactions permission required'}
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                      )}

                    </td>
                  </tr>
                );
              })}
            </tbody>
            {effectiveSchedule.length > 0 && (
              <tfoot className="bg-slate-50 dark:bg-slate-800/60 font-bold text-slate-800 dark:text-slate-100 border-t-2 border-slate-300 dark:border-slate-700">
                <tr className="border-double">
                  <td colSpan={4} className="px-3 py-3 text-right uppercase text-[11px]">
                    Totals (Active Cost / Schedule Depr.):
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">{formatCurrency(totals.activeCost)}</td>
                  <td></td>
                  <td></td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatCurrency(totals.priorAccumulated)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400">
                    {formatCurrency(totals.currentYearDepreciation)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatCurrency(totals.endingAccumulated)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatCurrency(totals.netCarryingValue)}
                  </td>
                  <td className="no-print"></td>
                </tr>
                {(Math.abs(totalGlAccumDepr.ending) >= 0.005 || Math.abs(totalGlAccumDepr.prior) >= 0.005 || Math.abs(totalGlAccumDepr.cy) >= 0.005) && (
                  <tr className="bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 border-t border-amber-200 dark:border-amber-900/60">
                    <td colSpan={4} className="px-3 py-2.5 text-right uppercase text-[11px]">
                      General Ledger Accumulated Depreciation (Per GL):
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatCurrency(totals.activeCost)}</td>
                    <td></td>
                    <td></td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      ({formatCurrency(totalGlAccumDepr.prior)})
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      ({formatCurrency(totalGlAccumDepr.cy)})
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      ({formatCurrency(totalGlAccumDepr.ending)})
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(Math.round((totals.activeCost - totalGlAccumDepr.ending) * 100) / 100)}
                    </td>
                    <td className="no-print"></td>
                  </tr>
                )}
              </tfoot>
            )}
          </table>
        </div>


      </div>

      {/* Dispose Asset Modal */}
      <Modal
        open={Boolean(disposeTarget)}
        onClose={() => setDisposeTarget(null)}
        title="Dispose Fixed Asset"
        description={
          disposeTarget
            ? `Record disposal of "${disposeTarget.description || 'Unnamed Asset'}" and calculate gain or loss under PAS 16.`
            : undefined
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDisposeTarget(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDispose}
              className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
            >
              Confirm Disposal
            </button>
          </div>
        }
      >
        {disposeTarget && disposePreview && (
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">Disposal Date</label>
              <input
                type="date"
                value={disposalDateInput}
                onChange={(e) => setDisposalDateInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Disposal Proceeds (₱)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={disposalProceedsInput}
                onChange={(e) => setDisposalProceedsInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-right font-mono tabular-nums text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-500">Net Book Value at Disposal:</span>
                <span className="font-mono tabular-nums font-semibold">₱{formatCurrency(disposePreview.nbv)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Disposal Proceeds:</span>
                <span className="font-mono tabular-nums font-semibold">₱{formatCurrency(disposePreview.proceeds)}</span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-slate-200 dark:border-slate-700 font-bold">
                <span>{disposePreview.gain >= 0 ? 'Gain on Disposal:' : 'Loss on Disposal:'}</span>
                <span
                  className={`font-mono tabular-nums ${
                    disposePreview.gain >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  ₱{formatCurrency(Math.abs(disposePreview.gain))}
                </span>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* PPE Account Group Subsidiary Ledger Modal */}
      <Modal
        open={Boolean(activeSubledgerGroup)}
        onClose={() => setSubledgerGroupKey(null)}
        title={activeSubledgerGroup ? `PPE Subledger — ${activeSubledgerGroup.group.label}` : 'PPE Subledger'}
        description={
          activeSubledgerGroup
            ? `General Ledger transaction history & contra-asset Accumulated Depreciation as of ${formatDisplayDate(asOfDate)}`
            : undefined
        }
        size="lg"
        footer={
          activeSubledgerGroup ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {activeSubledgerGroup.accountId && (
                  <button
                    type="button"
                    onClick={() => {
                      const acctId = activeSubledgerGroup.accountId;
                      setSubledgerGroupKey(null);
                      navigate(`/ledger?account=${encodeURIComponent(acctId)}`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-cyan-300 dark:border-cyan-800 text-xs font-bold text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/30"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Open in General Ledger
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportGroupSubledgerCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  <FileDown className="w-3.5 h-3.5" /> Export Subledger CSV
                </button>
              </div>
              <button
                type="button"
                onClick={() => setSubledgerGroupKey(null)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold"
              >
                Close
              </button>
            </div>
          ) : undefined
        }
      >
        {activeSubledgerGroup && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">Active Asset Cost</div>
                <div className="mt-0.5 font-mono tabular-nums font-black text-slate-900 dark:text-white">
                  ₱{formatCurrency(activeSubledgerGroup.group.activeCost)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">Sched. Acc. Depr.</div>
                <div className="mt-0.5 font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400">
                  ₱{formatCurrency(activeSubledgerGroup.group.endingAccumulated)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">GL Acc. Depr.</div>
                <div className="mt-0.5 font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400">
                  ₱{formatCurrency(activeSubledgerGroup.group.glEndingAccum)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">GL Carrying Value</div>
                <div className="mt-0.5 font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400">
                  ₱{formatCurrency(Math.round((activeSubledgerGroup.group.activeCost - activeSubledgerGroup.group.glEndingAccum) * 100) / 100)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
              <button
                type="button"
                onClick={() => setSubledgerTab('cost')}
                className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                  subledgerTab === 'cost' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Asset Cost GL Ledger ({activeSubledgerGroup.costTx.length})
              </button>
              <button
                type="button"
                onClick={() => setSubledgerTab('accum')}
                className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                  subledgerTab === 'accum' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Accum. Depr. GL Ledger ({activeSubledgerGroup.accumTxByAccount.reduce((s, a) => s + a.transactions.length, 0)})
              </button>
              <button
                type="button"
                onClick={() => setSubledgerTab('assets')}
                className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                  subledgerTab === 'assets' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Lapsing Breakdown ({activeSubledgerGroup.group.rows.length})
              </button>
            </div>

            {subledgerTab === 'cost' && (
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 max-h-80">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-[10px] uppercase text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-2.5 py-2 text-left">Date</th>
                      <th className="px-2.5 py-2 text-left">Ref #</th>
                      <th className="px-2.5 py-2 text-left">Particulars</th>
                      <th className="px-2.5 py-2 text-left">Source</th>
                      <th className="px-2.5 py-2 text-right">Debit</th>
                      <th className="px-2.5 py-2 text-right">Credit</th>
                      <th className="px-2.5 py-2 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeSubledgerGroup.costTx.length === 0 ? (
                      <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">No General Ledger postings found for this PPE account.</td></tr>
                    ) : activeSubledgerGroup.costTx.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">{t.date}</td>
                        <td className="px-2.5 py-1.5 font-mono">{t.refNo}</td>
                        <td className="px-2.5 py-1.5">{t.particulars}</td>
                        <td className="px-2.5 py-1.5 text-slate-500">{t.source}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{t.debit > 0 ? formatCurrency(t.debit) : '—'}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{t.credit > 0 ? formatCurrency(t.credit) : '—'}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{formatCurrency(t.runningBalance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {subledgerTab === 'accum' && (
              <div className="space-y-3 max-h-80 overflow-y-auto">
                {activeSubledgerGroup.accumTxByAccount.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-6 text-center text-slate-400">
                    No matching Accumulated Depreciation account found in the General Ledger for {activeSubledgerGroup.group.label}.
                  </div>
                ) : activeSubledgerGroup.accumTxByAccount.map((acc) => (
                  <div key={acc.accountId} className="rounded-lg border border-amber-200 dark:border-amber-900/60 overflow-hidden">
                    <div className="bg-amber-50 dark:bg-amber-950/30 px-3 py-2 font-bold text-amber-900 dark:text-amber-200 flex justify-between">
                      <span>{acc.accountName}</span>
                      <span className="font-mono tabular-nums">Ending: ({formatCurrency(acc.endingAccumulated)})</span>
                    </div>
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/80 text-[10px] uppercase text-slate-500">
                        <tr>
                          <th className="px-2.5 py-1.5 text-left">Date</th>
                          <th className="px-2.5 py-1.5 text-left">Ref #</th>
                          <th className="px-2.5 py-1.5 text-left">Particulars</th>
                          <th className="px-2.5 py-1.5 text-right">Debit</th>
                          <th className="px-2.5 py-1.5 text-right">Credit</th>
                          <th className="px-2.5 py-1.5 text-right">Credit Bal.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {acc.transactions.length === 0 ? (
                          <tr><td colSpan={6} className="px-3 py-4 text-center text-slate-400">No postings yet.</td></tr>
                        ) : acc.transactions.map((t) => (
                          <tr key={t.id}>
                            <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">{t.date}</td>
                            <td className="px-2.5 py-1.5 font-mono">{t.refNo}</td>
                            <td className="px-2.5 py-1.5">{t.particulars}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{t.debit > 0 ? formatCurrency(t.debit) : '—'}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{t.credit > 0 ? formatCurrency(t.credit) : '—'}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{formatCurrency(t.runningBalance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}

            {subledgerTab === 'assets' && (
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 max-h-80">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-[10px] uppercase text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-2.5 py-2 text-left">Date</th>
                      <th className="px-2.5 py-2 text-left">Ref #</th>
                      <th className="px-2.5 py-2 text-left">Particulars</th>
                      <th className="px-2.5 py-2 text-right">Cost</th>
                      <th className="px-2.5 py-2 text-right">End Acc. Depr.</th>
                      <th className="px-2.5 py-2 text-right">NCV</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeSubledgerGroup.group.rows.map(({ row, calc }) => (
                      <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-2.5 py-1.5 font-mono">{row.datePurchased}</td>
                        <td className="px-2.5 py-1.5 font-mono">{row.invoiceNo || '—'}</td>
                        <td className="px-2.5 py-1.5 font-medium">{row.glParticulars || row.description}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{formatCurrency(row.cost)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{formatCurrency(calc.endingAccumulated)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{formatCurrency(calc.netCarryingValue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Individual Fixed Asset Subledger Card Modal */}
      <Modal
        open={Boolean(activeAssetSubledger)}
        onClose={() => setSubledgerAsset(null)}
        title={activeAssetSubledger ? `Asset Subledger Card — ${activeAssetSubledger.asset.description}` : 'Asset Subledger Card'}
        description={
          activeAssetSubledger
            ? `${activeAssetSubledger.asset.glParticulars || activeAssetSubledger.asset.description} · Ref: ${activeAssetSubledger.asset.invoiceNo || 'N/A'} · Acquired ${activeAssetSubledger.asset.datePurchased}`
            : undefined
        }
        size="lg"
        footer={
          activeAssetSubledger ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {activeAssetSubledger.accountId && (
                  <button
                    type="button"
                    onClick={() => {
                      const acctId = activeAssetSubledger.accountId;
                      setSubledgerAsset(null);
                      navigate(`/ledger?account=${encodeURIComponent(acctId)}`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-cyan-300 dark:border-cyan-800 text-xs font-bold text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/30"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Open in General Ledger
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportAssetSubledgerCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  <FileDown className="w-3.5 h-3.5" /> Export Card CSV
                </button>
              </div>
              <button
                type="button"
                onClick={() => setSubledgerAsset(null)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold"
              >
                Close
              </button>
            </div>
          ) : undefined
        }
      >
        {activeAssetSubledger && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">Acquisition Cost</div>
                <div className="mt-0.5 font-mono tabular-nums font-black text-slate-900 dark:text-white">
                  ₱{formatCurrency(activeAssetSubledger.asset.cost)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">Method / Life</div>
                <div className="mt-0.5 font-bold text-slate-800 dark:text-slate-100">
                  {DEPRECIATION_METHODS.find((m) => m.value === (activeAssetSubledger.asset.method || 'straight-line'))?.label || 'Straight-Line'} · {activeAssetSubledger.asset.usefulLifeYears}y
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">End Acc. Depr. ({asOfDate.slice(0, 4)})</div>
                <div className="mt-0.5 font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400">
                  ₱{formatCurrency(activeAssetSubledger.calc.endingAccumulated)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">Net Carrying Value</div>
                <div className="mt-0.5 font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400">
                  ₱{formatCurrency(activeAssetSubledger.calc.netCarryingValue)}
                </div>
              </div>
            </div>

            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Year-by-Year Depreciation Subledger Roll-Forward
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 max-h-60">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-[10px] uppercase text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-2.5 py-2 text-left">Year</th>
                      <th className="px-2.5 py-2 text-left">Cutoff Date</th>
                      <th className="px-2.5 py-2 text-right">Prior Acc. Depr.</th>
                      <th className="px-2.5 py-2 text-right">Annual Depr.</th>
                      <th className="px-2.5 py-2 text-right">Ending Acc. Depr.</th>
                      <th className="px-2.5 py-2 text-right">Net Carrying Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeAssetSubledger.rollforward.map((r) => (
                      <tr
                        key={r.year}
                        className={r.isCurrent ? 'bg-blue-50/70 dark:bg-blue-950/30 font-semibold' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}
                      >
                        <td className="px-2.5 py-1.5 font-mono font-bold">
                          {r.year} {r.isCurrent && <span className="ml-1 text-[9px] uppercase text-blue-600 dark:text-blue-400">(As Of)</span>}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">{r.asOf}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{formatCurrency(r.priorAccum)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400">{formatCurrency(r.yearDepr)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{formatCurrency(r.endingAccum)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{formatCurrency(r.nbv)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Source General Ledger Entry
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 max-h-40">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-[10px] uppercase text-slate-500">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left">Date</th>
                      <th className="px-2.5 py-1.5 text-left">Ref #</th>
                      <th className="px-2.5 py-1.5 text-left">Particulars</th>
                      <th className="px-2.5 py-1.5 text-left">Source</th>
                      <th className="px-2.5 py-1.5 text-right">Debit</th>
                      <th className="px-2.5 py-1.5 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeAssetSubledger.matchedTx.map((t) => (
                      <tr key={t.id}>
                        <td className="px-2.5 py-1.5 font-mono">{t.date}</td>
                        <td className="px-2.5 py-1.5 font-mono">{t.refNo}</td>
                        <td className="px-2.5 py-1.5">{t.particulars}</td>
                        <td className="px-2.5 py-1.5 text-slate-500">{t.source}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{t.debit > 0 ? formatCurrency(t.debit) : '—'}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{t.credit > 0 ? formatCurrency(t.credit) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
