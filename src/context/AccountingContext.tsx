import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getLocalTodayIso } from '../lib/utils';
import { useLocation, useNavigate } from 'react-router-dom';
import { Client, BusinessProfile, DatSelection } from '../types';
import { supabase } from '../lib/supabase';
import { toast } from '../components/ui/Toast';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { registerTenantCacheCleaner, useAuth } from './AuthContext';
import {
  FREE_TIER_MAX_WORKSPACES,
  canCreateWorkspace,
  countMonthlyRecordedTransactions,
  getEntitlements,
  getWorkspaceLimit,
  isFreeTierOnly,
  isWorkspaceWritable,
} from '../lib/subscription';
import { FREE_TIER_MONTHLY_TX_LIMIT } from '../lib/modules';
import { isStrictSwitchedClientMode, resetShowAllPages } from '../lib/workspaceVisibility';
import { handleSupabaseError, OperationType } from '../lib/supabaseUtils';
import {
  syncGeneralLedger,
  syncCashDisbursementsJournal,
  syncSalesJournal,
  syncCashReceiptsJournal,
  syncPurchasesJournal,
  buildDbGlLinesForSale,
  buildDbGlLinesForPurchase,
  buildDbGlLinesForJournalVoucher,
  buildDbGlLinesForDebitCreditMemo,
  postBalancedGlBatchToDb,
  getRevenueCoaAccounts,
  resolveCoaIncomeCategory,
} from '../lib/glPosting';
import { getCoaAccounts } from '../lib/accountingBalances';
import { DEFAULT_INDUSTRY, getDefaultAccountsForIndustry, isNominalAccountType, sortAccountsChronologically } from '../lib/journalDefaults';
import { buildSeededPlData, normalizeIndustry } from '../lib/incomeStatementTemplates';
import { buildSeededBsData } from '../lib/balanceSheetTemplates';
import {
  getCachedCursor, setCachedCursor, clearCachedCursor, putCachedRows, getCachedRows,
  applyCachedRowDelta, clearCachedRows, clearAllLocalDb, queueDirtyWrite, flushDirtyQueue,
  pendingDirtyCount, recordCacheHit, invalidateQueries, validateCacheSchema,
} from '../db/localDb';
import { getCache, setCache, clearAllCache, broadcastInvalidate, setupCacheInvalidationListener } from '../lib/cacheDB';
import { loadPreselectedOnboardingCategory } from '../components/LandingPage';
import { logAudit } from '../lib/accessControl';

interface AccountingContextType {
  clients: Record<string, Client>;
  currentClientId: string | null;
  currentClient: Client | null;
  businessProfile: BusinessProfile | null;
  // The id of the "own business" pseudo-client, scoped to the current user.
  // Use this instead of the old hardcoded 'client_owner' literal.
  ownerClientId: string | null;
  isDarkMode: boolean;
  isSidebarCollapsed: boolean;
  activePage: string | null;
  currentDat: DatSelection | null;
  historyTab: string;
  birFormTab: string;
  reliefTab: string;
  toastMsg: string | null;
  isSyncing: boolean;
  syncError: string | null;
  syncData: () => Promise<void>;

  setDarkMode: (value: boolean) => void;
  setSidebarCollapsed: (value: boolean) => void;
  navigateToPage: (page: string | null) => void;
  setHistoryTab: (tab: string) => void;
  setBirFormTab: (tab: string) => void;
  setReliefTab: (tab: string) => void;
  setCurrentClientId: (id: string) => void;
  setCurrentDat: (dat: DatSelection | null) => void;

  saveClient: (id: string, clientData: Client) => Promise<void>;
  saveClientProfile: (id: string, clientData: Client) => Promise<void>;
  savePurchase: (id: string, purchase: any) => Promise<void>;
  deletePurchase: (id: string, reason?: string) => Promise<void>;
  saveSale: (id: string, sale: any) => Promise<void>;
  saveSalesBatch: (
    sales: any[],
    options?: {
      chunkSize?: number;
      postToGl?: boolean;
      sheetLabel?: string;
      shouldStop?: () => boolean;
      onProgress?: (done: number, total: number) => void;
    }
  ) => Promise<{ inserted: number; glPosted: number; glSkipped: number }>;
  autoCorrectSalesIncomeCategories: (options?: {
    clientId?: string;
    silent?: boolean;
  }) => Promise<{ scanned: number; updated: number; glUpdated: number }>;
  deleteSale: (id: string, reason?: string) => Promise<void>;
  saveCoaColumns: (columns: any[]) => Promise<void>;
  saveCoaAccounts: (accounts: any[], format?: 'numeric' | 'alphanumeric') => Promise<void>;
  saveJournalColumn: (...args: any[]) => Promise<void>;
  saveJournalColumns: (...args: any[]) => Promise<void>;
  saveJournalEntry: (...args: any[]) => Promise<void>;
  saveJournalEntries: (...args: any[]) => Promise<void>;
  deleteJournalColumn: (...args: any[]) => Promise<void>;
  deleteJournalEntry: (...args: any[]) => Promise<void>;
  saveJournalVoucher: (clientId: string, voucher: any, gjEntries?: any[]) => Promise<void>;
  deleteJournalVoucher: (clientId: string, voucherId: string, reason?: string) => Promise<void>;
  saveInventoryColumn: (column: any) => Promise<void>;
  deleteInventoryColumn: (columnId: string) => Promise<void>;
  saveInventoryItem: (item: any) => Promise<void>;
  deleteInventoryItem: (itemId: string) => Promise<void>;
  saveInventoryMovement: (movement: any) => Promise<void>;
  saveTinEntry: (entry: any, partyType: 'customer' | 'supplier') => Promise<void>;
  saveTinEntriesBatch: (entries: any[], partyType: 'customer' | 'supplier') => Promise<void>;
  deleteTinEntry: (id: string, partyType: 'customer' | 'supplier') => Promise<void>;
  saveBillingInvoice: (id: string, invoice: any) => Promise<void>;
  deleteBillingInvoice: (id: string, reason?: string) => Promise<void>;
  saveDebitCreditMemo: (id: string, memo: any) => Promise<void>;
  deleteDebitCreditMemo: (id: string, reason?: string) => Promise<void>;
  addClient: (name: string) => Promise<string | null>;
  deleteClient: (id: string) => Promise<void>;
  saveBusinessProfile: (profile: BusinessProfile) => Promise<void>;
  /** Optional targetClientId writes to a specific client (e.g. a just-created client) instead of the active one. */
  saveFolder: (folder: any, targetClientId?: string) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;
  saveFile: (file: any, targetClientId?: string) => Promise<void>;
  deleteFile: (fileId: string) => Promise<void>;
  // Editable report snapshots (P&L / Balance Sheet / Cash Flow), the Asset
  // Lapsing schedule, and Tax Compliance deadlines are each persisted to
  // their own normalized table. These save helpers were referenced by the
  // report/compliance pages but were never implemented on the context, so
  // calling them threw "saveX is not a function" and crashed the page.
  saveFinancialReportSnapshot: (reportType: string, data: any) => Promise<void>;
  saveAssetLapsingSchedule: (entries: any[], targetClientId?: string) => Promise<void>;
  saveTaxDeadlines: (deadlines: any[]) => Promise<void>;
  showToast: (msg: string) => void;

  // Device adaptations support
  activeDevice: 'mobile' | 'tablet' | 'desktop';
}

const AccountingContext = createContext<AccountingContextType | undefined>(undefined);

// clients.id is a single global primary key (not scoped by user_id), so a
// shared literal like 'client_owner' would only ever be usable by one user
// in the whole database - RLS blocks everyone else from claiming it. Scope
// the "owner" client's id to the user themselves instead.
const ownerClientId = (userId: string) => `client_owner_${userId}`;

const defaultBusinessProfile = (name: string): BusinessProfile => {
  const preselected = loadPreselectedOnboardingCategory();
  return {
    id: name, // placeholder, immediately overwritten with user.id by the caller
    name,
    // Onboarding fields are intentionally left empty. The previous dummy
    // values ('000-000-000-000', 'General Trade/Services', 'Main Street',
    // '043B', ...) passed the AppLayout onboarding gate's non-empty checks,
    // so a brand-new user was never navigated to the Business Profile form
    // after choosing a role. Empty values keep the gate open until the user
    // genuinely fills them in. Category / workflow fields inherit the user's
    // pre-signup Landing Page tile selection when present.
    tin: '',
    taxpayerClassification: preselected?.taxpayerClassification || 'Individual',
    taxpayerSubClassification: preselected?.taxpayerSubClassification || 'sole_proprietor',
    taxpayerTier: preselected?.taxpayerTier || 'micro',
    vatRegistrationType: preselected?.vatRegistrationType || 'vat',
    booksMode: preselected?.booksMode || 'loose-leaf',
    incomeTaxRegime: preselected?.incomeTaxRegime || 'graduated_itemized',
    percentageTaxRate: preselected?.percentageTaxRate ?? 0.03,
    industry: preselected?.industry || 'general-services',
    category: preselected?.category || 'private',
    hasEmployees: preselected?.hasEmployees ?? true,
    registeredName: name,
    lastName: '',
    firstName: '',
    middleName: '',
    tradeName: '',
    substreet: '',
    street: '',
    barangay: '',
    district: '',
    city: '',
    zipCode: '',
    rdoCode: '',
    accountingType: 'Calendar',
    fiscalMonthEnd: 12,
  };
};

const resolveProfileDisplayName = (profileData: BusinessProfile): string => {
  const trade = String(profileData.tradeName || '').trim();
  const registered = String(profileData.registeredName || '').trim();
  const person = [profileData.firstName, profileData.middleName, profileData.lastName]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(' ');
  if (profileData.taxpayerClassification === 'Individual') {
    return trade || person || registered || profileData.name;
  }
  return registered || trade || profileData.name;
};

const buildMatchingClient = (profileData: BusinessProfile, existing: Client | undefined, ownerId: string): Client => {
  const industry = normalizeIndustry(profileData.industry || existing?.industry || DEFAULT_INDUSTRY);
  const coaFormat = existing?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric';
  const name = resolveProfileDisplayName(profileData);
  const base = {
    ...(existing || {}),
    id: ownerId,
    name,
    tin: profileData.tin || '',
    branchCode: profileData.branchCode || existing?.branchCode || '00000',
    taxpayerClassification: profileData.taxpayerClassification || '',
    taxpayerSubClassification: profileData.taxpayerSubClassification || existing?.taxpayerSubClassification || 'sole_proprietor',
    taxpayerTier: profileData.taxpayerTier || existing?.taxpayerTier || 'micro',
    incomeTaxRegime: profileData.incomeTaxRegime || existing?.incomeTaxRegime,
    deductionMethod: profileData.deductionMethod || existing?.deductionMethod,
    percentageTaxRate: profileData.percentageTaxRate ?? existing?.percentageTaxRate ?? 0.03,
    hasEmployees: profileData.hasEmployees ?? existing?.hasEmployees ?? true,
    isTopWithholdingAgent: profileData.isTopWithholdingAgent ?? existing?.isTopWithholdingAgent,
    additionalBirForms: profileData.additionalBirForms ?? existing?.additionalBirForms ?? [],
    registeredName: profileData.registeredName || profileData.name,
    lastName: profileData.lastName || '',
    firstName: profileData.firstName || '',
    middleName: profileData.middleName || '',
    tradeName: profileData.tradeName || '',
    substreet: profileData.substreet || '',
    street: profileData.street || '',
    barangay: profileData.barangay || '',
    district: profileData.district || '',
    city: profileData.city || '',
    zipCode: profileData.zipCode || '',
    rdoCode: profileData.rdoCode || '',
    phone: profileData.phone || existing?.phone || '',
    email: profileData.email || existing?.email || '',
    category: profileData.category || existing?.category || 'private',
    hasMultipleBusinessLines: profileData.hasMultipleBusinessLines ?? existing?.hasMultipleBusinessLines ?? false,
    accountingType: profileData.accountingType || 'Calendar',
    fiscalMonthEnd: profileData.fiscalMonthEnd || 12,
    vatRegistrationType: profileData.vatRegistrationType || existing?.vatRegistrationType || 'vat',
    booksMode: profileData.booksMode || existing?.booksMode || 'loose-leaf',
    industry,
    coaFormat,
    defaultAdvanceAccountId: existing?.defaultAdvanceAccountId,
    defaultAdvanceAccountTitle: existing?.defaultAdvanceAccountTitle,
    accounts: existing?.accounts?.length
      ? existing.accounts
      : getDefaultAccountsForIndustry(industry, coaFormat, {
          taxpayerClassification: profileData.taxpayerClassification || existing?.taxpayerClassification,
          vatRegistrationType: profileData.vatRegistrationType || existing?.vatRegistrationType,
        }),
    tinLibrary: existing?.tinLibrary || { customers: [], suppliers: [] },
    sales: existing?.sales || [],
    purchases: existing?.purchases || [],
    expenses: existing?.expenses || [],
    // app_folders.id is a global primary key, so default folder ids are
    // scoped to the client to avoid colliding with other clients' rows.
    folders: existing?.folders || [
      { id: `${ownerId}_folder_revenue`, name: 'Revenue', isDefault: true, type: 'revenue' },
      { id: `${ownerId}_folder_expense`, name: 'Expense', isDefault: true, type: 'expense' },
    ],
    files: existing?.files || [],
    taxDeadlines: existing?.taxDeadlines || [],
  } as Partial<Client>;
  return {
    ...base,
    plData: buildSeededPlData(base, { existing: existing?.plData }),
    bsData: buildSeededBsData(base, { existing: existing?.bsData }),
  } as unknown as Client;
};


/**
 * Normalized persistence bridge.
 *
 * The UI still works with the existing Client aggregate so components do not
 * all need to be rewritten at once. Supabase stores transactional entities in
 * their own tables, while this bridge hydrates the existing Client aggregate
 * expected by the UI. No runtime persistence depends on `clients.data`.
 */
const normalizedClientKeys = new Set([
  'sales', 'purchases', 'accounts', 'coaColumns',
  'crjColumns', 'crjEntries', 'cdjColumns', 'cdjEntries', 'pjColumns', 'pjEntries',
  'sjColumns', 'sjEntries', 'gjColumns', 'gjEntries', 'journalVouchers',
  'inventoryItems', 'inventoryMovements', 'inventoryColumns',
  'folders', 'files', 'taxDeadlines', 'bankAccounts',     'assetLapsingSchedule', 'billingInvoices', 'tinLibrary', 'plData', 'bsData', 'cfData'
]);


const rowDate = (value: any) => value ? String(value).slice(0, 10) : '';
const strId = (value: any) => String(value);

// Supabase/PostgREST errors are not guaranteed to pass `instanceof Error` in
// every browser/bundler combination.  String(error) therefore sometimes
// becomes the useless "[object Object]" message shown by the sync screen.
// Keep the actual API details so connection/schema/RLS problems are visible.
const formatSupabaseError = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;

  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    const parts = [
      typeof e.message === 'string' ? e.message : '',
      typeof e.code === 'string' ? `code ${e.code}` : '',
      typeof e.details === 'string' ? e.details : '',
      typeof e.hint === 'string' ? `Hint: ${e.hint}` : '',
    ].filter(Boolean);
    if (parts.length) return parts.join(' — ');

    try {
      return JSON.stringify(error);
    } catch {
      return 'Unknown Supabase error';
    }
  }

  return String(error);
};

const base64ToUint8Array = (value: string) => { const binary = atob(value); const bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); return bytes; };
const chunk = <T,>(items: T[], size = 200): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const purchasesToExpenses = (purchases: any[] = []) => purchases.map((p:any) => ({
  id: Number(p.id) || p.id,
  date: rowDate(p.date),
  amount: Number(p.amount || 0),
  category: p.accountTitle || '',
  description: p.transactionDetails || p.invoiceNo || p.supplierName || ''
}));

// Explicit column projections for every normalized table. Selecting '*' was
// pulling every column (including ones the mapping below never reads) across
// 19 tables on every single client load, which is pure wasted PostgREST
// egress. Each list below is exactly the set of columns actually consumed
// further down in this function.
const PURCHASES_BASE_COLUMNS = 'id,dat_month_year,date,payment_method,check_number,bank_name,invoice_no,supplier_name,supplier_address,supplier_tin,amount,vat_type,account_title,transaction_details,input_tax,exempt_amount,zero_rated_amount,attachment_name,attachment_type,attachment_original_type,attachment_size,attachment_original_size,attachment_compression,attachment_storage_path,withholding_option,atc_code,wht_rate,wht_amount,entry_source,payment_entries,created_at,is_voided';
const PURCHASES_COLUMNS = `${PURCHASES_BASE_COLUMNS},is_recurring,recurrence_frequency,next_date,parent_purchase_id,tax_regime_bucket`;
const SALES_COLUMNS = 'id,dat_month_year,date,ref,payment_type,buyer_tin,buyer_name,buyer_address,vat_type,amount,net_of_vat,output_tax,income_type,description,exempt_amount,zero_rated_amount,attachment_name,attachment_type,attachment_original_type,attachment_size,attachment_original_size,attachment_compression,attachment_storage_path,withholding_option,atc_code,wht_rate,wht_amount,is_voided,tax_regime_bucket';
const COA_COLUMNS_COLUMNS = 'id,name,is_system';
const COA_ACCOUNTS_COLUMNS = 'id,name,type,normal_side,parent_id,hidden,opening_balance,custom_values';
const JOURNAL_COLUMNS_COLUMNS = 'id,journal_type,name,type,category,is_system';
const JOURNAL_ENTRIES_COLUMNS = 'id,journal_type,values,auto,auto_source';
const JOURNAL_VOUCHERS_BASE_COLUMNS = 'id,date,reference,memo,is_voided';
const JOURNAL_VOUCHERS_COLUMNS = `${JOURNAL_VOUCHERS_BASE_COLUMNS},is_recurring,recurrence_frequency,next_date,parent_voucher_id`;

type RecurringMeta = {
  isRecurring: boolean;
  recurrenceFrequency?: 'Monthly' | 'Quarterly' | 'Annually';
  nextDate?: string;
  parentId?: string;
};

const unsupportedRecurringTables = new Set<string>();

const isMissingRecurringColError = (error: any): boolean => {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = `${String(error.message || '')} ${String(error.details || '')} ${String(error.hint || '')}`.toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('is_recurring') ||
    msg.includes('recurrence_frequency') ||
    msg.includes('next_date') ||
    msg.includes('parent_voucher_id') ||
    msg.includes('parent_purchase_id')
  );
};

const readRecurringMetaMap = (kind: 'jv' | 'purchase', clientId?: string | null): Record<string, RecurringMeta> => {
  if (!clientId) return {};
  try {
    const raw = localStorage.getItem(`capot.recurringMeta.${kind}.${clientId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, RecurringMeta>) : {};
  } catch {
    return {};
  }
};

const writeRecurringMeta = (kind: 'jv' | 'purchase', clientId: string, id: string, meta: RecurringMeta | null): void => {
  if (!clientId || !id) return;
  try {
    const key = `capot.recurringMeta.${kind}.${clientId}`;
    const prev = readRecurringMetaMap(kind, clientId);
    if (!meta || (!meta.isRecurring && !meta.parentId)) {
      delete prev[String(id)];
    } else {
      prev[String(id)] = meta;
    }
    localStorage.setItem(key, JSON.stringify(prev));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
};
const JOURNAL_VOUCHER_LINES_COLUMNS = 'id,journal_voucher_id,account_id,account_name,debit,credit';
const INVENTORY_COLUMNS_COLUMNS = 'id,label';
const INVENTORY_ITEMS_COLUMNS = 'id,code,name,sku,description,category,unit_of_measure,cost_price,selling_price,stock_level,reorder_point,location,custom_fields';
const INVENTORY_MOVEMENTS_COLUMNS = 'id,item_id,item_name,item_code,date,type,qty,unit_cost,total_value,reference,notes';
const APP_FOLDERS_COLUMNS = 'id,name,is_default,type';
const APP_FILES_COLUMNS = 'id,name,type,size,uploaded_at,folder_id,storage_path,description';
const TIN_ENTRIES_BASE_COLUMNS = 'id,party_type,tin,name,address';
const TIN_ENTRIES_COLUMNS = TIN_ENTRIES_BASE_COLUMNS + ',client_code,trade_name';
const TAX_DEADLINES_COLUMNS = 'id,form_type,title,period,due_date,status,tax_status,amount_due,date_filed,date_paid,reference_no,confirmation_no,notes';
const BANK_ACCOUNTS_COLUMNS = 'id,bank_name,account_number,balance';
const ASSET_LAPSING_COLUMNS = 'id,date_purchased,invoice_no,description,cost,useful_life_years,salvage_value';
const BILLING_INVOICES_BASE_COLUMNS = 'id,date,due_date,invoice_no,customer_tin,customer_name,customer_address,customer_email,vat_type,line_items,discount_percent,template_id,amount,net_of_vat,output_tax,description,status,payment_type,date_paid,is_recurring,recurrence_frequency,next_billing_date,parent_invoice_id,is_voided';
const BILLING_INVOICES_COLUMNS = BILLING_INVOICES_BASE_COLUMNS + ',amount_paid,payments,customer_classification,sc_pwd_id_no,sc_pwd_name,sc_pwd_discount';
const DEBIT_CREDIT_MEMOS_BASE_COLUMNS = 'id,type,invoice_id,invoice_number,supplier_name,date,amount,reason,created_at';
const DEBIT_CREDIT_MEMOS_COLUMNS = DEBIT_CREDIT_MEMOS_BASE_COLUMNS + ',memo_no,party_type,customer_name,customer_tin,customer_address,vat_type,net_of_vat,vat_amount,is_voided,voided_at,void_reason,status';
const BILLING_PARTIAL_CACHE_KEY = 'capot.billingPartialCache.v1';
const isMissingBillingPartialColumn = (error: any) => /amount_paid|payments|customer_classification|sc_pwd_id_no|sc_pwd_name|sc_pwd_discount/i.test(String(error?.message || error?.details || '')) || error?.code === '42703' || error?.code === 'PGRST204';
const isMissingOptionalTableOrColumn = (error: any) => error?.code === '42703' || error?.code === '42P01' || error?.code === 'PGRST204' || error?.code === 'PGRST205';
const readBillingPartialCache = (): Record<string, { amountPaid?: number; payments?: any[] }> => {
  try { return JSON.parse(localStorage.getItem(BILLING_PARTIAL_CACHE_KEY) || '{}') || {}; } catch { return {}; }
};
const writeBillingPartialCache = (id: string, invoice: any) => {
  try {
    const cache = readBillingPartialCache();
    cache[`${id}`] = { amountPaid: Number(invoice.amountPaid || 0), payments: Array.isArray(invoice.payments) ? invoice.payments : [] };
    localStorage.setItem(BILLING_PARTIAL_CACHE_KEY, JSON.stringify(cache));
  } catch { /* ignore quota/availability */ }
};
const SNAPSHOTS_COLUMNS = 'report_type,data';

// The `clients` table also carries a legacy `data` jsonb blob plus `address`,
// `tax_id`, `created_at`, and `updated_at` columns that nothing here reads.
// select('*') was shipping all of that on every client-list load and on
// every single realtime row refresh. Project only what's mapped below.
const CLIENTS_LIST_COLUMNS = 'id,name,tin,taxpayer_classification,registered_name,last_name,first_name,middle_name,trade_name,substreet,street,barangay,district,city,zip_code,rdo_code,phone,email,category,has_multiple_business_lines,accounting_type,fiscal_month_end,coa_format,industry,default_advance_account_id,default_advance_account_title,vat_registration_type,taxpayer_sub_classification,taxpayer_tier,income_tax_regime,deduction_method,percentage_tax_rate,additional_bir_forms';
const CLIENTS_LIST_COLUMNS_EXTENDED = `${CLIENTS_LIST_COLUMNS},has_employees,is_top_withholding_agent,books_mode`;
const unsupportedClientCols = new Set<string>();

const isMissingExtendedClientColError = (error: any): boolean => {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = `${String(error.message || '')} ${String(error.details || '')} ${String(error.hint || '')}`.toLowerCase();
  return code === '42703' || code === 'PGRST204' || msg.includes('has_employees') || msg.includes('is_top_withholding_agent') || msg.includes('books_mode') || msg.includes('does not exist') || msg.includes('could not find the');
};

const extractMissingClientColName = (error: any): string | null => {
  const msg = `${String(error?.message || '')} ${String(error?.details || '')} ${String(error?.hint || '')}`;
  const m1 = msg.match(/Could not find the '([a-zA-Z0-9_]+)' column/i);
  if (m1) return m1[1];
  const m2 = msg.match(/column (?:[a-zA-Z0-9_]+\.)?["']?([a-zA-Z0-9_]+)["']? (?:of relation ["']?clients["']? )?does not exist/i);
  if (m2) return m2[1];
  return null;
};

const getActiveClientSelectColumns = (): string =>
  CLIENTS_LIST_COLUMNS_EXTENDED
    .split(',')
    .filter((col) => !unsupportedClientCols.has(col.trim()))
    .join(',');

type CachedClientProfileFlags = {
  taxpayerClassification?: Client['taxpayerClassification'];
  taxpayerSubClassification?: Client['taxpayerSubClassification'];
  regularIncomeBusinessTax?: Client['regularIncomeBusinessTax'];
  vatRegistrationType?: Client['vatRegistrationType'];
  incomeTaxRegime?: Client['incomeTaxRegime'];
  deductionMethod?: Client['deductionMethod'];
  percentageTaxRate?: number;
  taxpayerTier?: Client['taxpayerTier'];
  industry?: Client['industry'];
  category?: Client['category'];
  additionalBirForms?: string[];
  hasEmployees?: boolean;
  isTopWithholdingAgent?: boolean;
  booksMode?: Client['booksMode'];
};

const readClientProfileFlags = (clientId: string): CachedClientProfileFlags | null => {
  try {
    const raw = localStorage.getItem(`capot.clientProfileFlags.${clientId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CachedClientProfileFlags) : null;
  } catch {
    return null;
  }
};

const writeClientProfileFlags = (clientId: string, flags: CachedClientProfileFlags): void => {
  try {
    const prev = readClientProfileFlags(clientId) || {};
    const next: CachedClientProfileFlags = {
      ...prev,
      taxpayerClassification: flags.taxpayerClassification ?? prev.taxpayerClassification,
      taxpayerSubClassification: flags.taxpayerSubClassification !== undefined ? flags.taxpayerSubClassification : prev.taxpayerSubClassification,
      regularIncomeBusinessTax: flags.regularIncomeBusinessTax !== undefined ? flags.regularIncomeBusinessTax : prev.regularIncomeBusinessTax,
      vatRegistrationType: flags.vatRegistrationType ?? prev.vatRegistrationType,
      booksMode: flags.booksMode ?? prev.booksMode,
      incomeTaxRegime: flags.incomeTaxRegime !== undefined ? flags.incomeTaxRegime : prev.incomeTaxRegime,
      deductionMethod: flags.deductionMethod !== undefined ? flags.deductionMethod : prev.deductionMethod,
      percentageTaxRate: flags.percentageTaxRate !== undefined ? flags.percentageTaxRate : prev.percentageTaxRate,
      taxpayerTier: flags.taxpayerTier !== undefined ? flags.taxpayerTier : prev.taxpayerTier,
      industry: flags.industry ?? prev.industry,
      category: flags.category ?? prev.category,
      additionalBirForms: flags.additionalBirForms !== undefined ? flags.additionalBirForms : prev.additionalBirForms,
      hasEmployees: flags.hasEmployees ?? prev.hasEmployees ?? true,
      isTopWithholdingAgent: flags.isTopWithholdingAgent !== undefined ? flags.isTopWithholdingAgent : prev.isTopWithholdingAgent,
    };
    localStorage.setItem(`capot.clientProfileFlags.${clientId}`, JSON.stringify(next));
  } catch { /* ignore storage errors */ }
};

const cacheClientMatrixFromRow = (clientId: string, row: Record<string, any>): void => {
  writeClientProfileFlags(clientId, {
    taxpayerClassification: row.taxpayer_classification || undefined,
    taxpayerSubClassification: row.taxpayer_sub_classification || undefined,
    vatRegistrationType: row.vat_registration_type || undefined,
    incomeTaxRegime: row.income_tax_regime || undefined,
    deductionMethod: row.deduction_method || undefined,
    percentageTaxRate: row.percentage_tax_rate ?? undefined,
    taxpayerTier: row.taxpayer_tier || undefined,
    industry: row.industry || undefined,
    category: row.category || undefined,
    additionalBirForms: Array.isArray(row.additional_bir_forms) ? row.additional_bir_forms : undefined,
    hasEmployees: row.has_employees,
    isTopWithholdingAgent: row.is_top_withholding_agent ?? undefined,
    booksMode: (row.books_mode as Client['booksMode']) || undefined,
  });
};

const selectClientsRowsForOwner = async (ownerId: string) => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await supabase.from('clients').select(getActiveClientSelectColumns()).eq('user_id', ownerId);
    if (!res.error || !isMissingExtendedClientColError(res.error)) return res;
    const missingCol = extractMissingClientColName(res.error);
    if (missingCol && !unsupportedClientCols.has(missingCol)) {
      unsupportedClientCols.add(missingCol);
      continue;
    }
    if (!unsupportedClientCols.has('has_employees') || !unsupportedClientCols.has('is_top_withholding_agent') || !unsupportedClientCols.has('books_mode')) {
      unsupportedClientCols.add('has_employees');
      unsupportedClientCols.add('is_top_withholding_agent');
      unsupportedClientCols.add('books_mode');
      continue;
    }
    return res;
  }
  return supabase.from('clients').select(getActiveClientSelectColumns()).eq('user_id', ownerId);
};

const selectSingleClientRow = async (clientId: string, ownerId: string) => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await supabase.from('clients').select(getActiveClientSelectColumns()).eq('id', clientId).eq('user_id', ownerId).maybeSingle();
    if (!res.error || !isMissingExtendedClientColError(res.error)) return res;
    const missingCol = extractMissingClientColName(res.error);
    if (missingCol && !unsupportedClientCols.has(missingCol)) {
      unsupportedClientCols.add(missingCol);
      continue;
    }
    if (!unsupportedClientCols.has('has_employees') || !unsupportedClientCols.has('is_top_withholding_agent') || !unsupportedClientCols.has('books_mode')) {
      unsupportedClientCols.add('has_employees');
      unsupportedClientCols.add('is_top_withholding_agent');
      unsupportedClientCols.add('books_mode');
      continue;
    }
    return res;
  }
  return supabase.from('clients').select(getActiveClientSelectColumns()).eq('id', clientId).eq('user_id', ownerId).maybeSingle();
};

const upsertClientParentRow = async (rowWithExtendedCols: Record<string, any>) => {
  cacheClientMatrixFromRow(String(rowWithExtendedCols.id), rowWithExtendedCols);
  const payload: Record<string, any> = { ...rowWithExtendedCols };
  unsupportedClientCols.forEach((col) => { delete payload[col]; });
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await supabase.from('clients').upsert(payload, { onConflict: 'id' });
    if (!res.error) return res;
    if (!isMissingExtendedClientColError(res.error)) return res;
    const missingCol = extractMissingClientColName(res.error);
    if (missingCol && missingCol in payload) {
      unsupportedClientCols.add(missingCol);
      delete payload[missingCol];
      continue;
    }
    if ('has_employees' in payload || 'is_top_withholding_agent' in payload || 'books_mode' in payload) {
      unsupportedClientCols.add('has_employees');
      unsupportedClientCols.add('is_top_withholding_agent');
      unsupportedClientCols.add('books_mode');
      delete payload.has_employees;
      delete payload.is_top_withholding_agent;
      delete payload.books_mode;
      continue;
    }
    return res;
  }
  return supabase.from('clients').upsert(payload, { onConflict: 'id' });
};

/**
 * Updates an existing client row in-place using `.update().eq('id', id)` rather than
 * `.upsert()`, avoiding BEFORE INSERT seat-limit triggers and INSERT-only RLS policies
 * when an accountant/bookkeeper updates an existing or shared client profile.
 */
const updateClientParentRow = async (id: string, rowWithExtendedCols: Record<string, any>) => {
  cacheClientMatrixFromRow(String(id), rowWithExtendedCols);
  const { id: _id, user_id: _uid, ...updateCols } = rowWithExtendedCols;
  const payload: Record<string, any> = { ...updateCols };
  unsupportedClientCols.forEach((col) => { delete payload[col]; });
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await supabase.from('clients').update(payload).eq('id', id);
    if (!res.error) return res;
    if (!isMissingExtendedClientColError(res.error)) return res;
    const missingCol = extractMissingClientColName(res.error);
    if (missingCol && missingCol in payload) {
      unsupportedClientCols.add(missingCol);
      delete payload[missingCol];
      continue;
    }
    if ('has_employees' in payload || 'is_top_withholding_agent' in payload || 'books_mode' in payload) {
      unsupportedClientCols.add('has_employees');
      unsupportedClientCols.add('is_top_withholding_agent');
      unsupportedClientCols.add('books_mode');
      delete payload.has_employees;
      delete payload.is_top_withholding_agent;
      delete payload.books_mode;
      continue;
    }
    return res;
  }
  return supabase.from('clients').update(payload).eq('id', id);
};

// ---------------------------------------------------------------------------
// Incremental ("delta") sync for the highest-volume, most-frequently-edited
// tables.
//
// loadNormalizedClient() used to re-download every row of every normalized
// table on every call (initial login AND every manual "sync"). For an
// established client with years of transactions, a re-sync could cost as
// much egress as the very first load. These 8 tables are exactly the ones
// already covered live by the Realtime subscription below, so they're the
// ones where we can safely track "have I already loaded this row" and only
// ask PostgREST for rows that changed since the last time we asked.
//
// How it works: each of these tables has a DB-maintained `updated_at`
// (bumped by a trigger on every insert/update - see schema.sql). We keep an
// in-memory cache of every row we've already fetched for a client, plus a
// cursor timestamp. On the next call we fetch only `updated_at >= cursor`
// and upsert those rows into the cache by id, then rebuild the mapped
// result from the merged cache instead of a fresh full table.
//
// Caveat (documented, not silently swept under the rug): a delta fetch
// cannot see rows that were deleted, since a deleted row simply isn't
// returned by any filter. That's why updateRealtimeClient() below also
// evicts a row from this cache the moment a DELETE event arrives - as long
// as the Realtime channel stays connected (it's opened right after the
// first load and kept open for the session), the cache stays correct. A
// delete that happens while the tab is closed/disconnected is caught the
// next time this client gets its one-time full load in a fresh session.
const DELTA_SYNC_TABLES = [
  { table: 'purchases', columns: PURCHASES_COLUMNS },
  { table: 'sales', columns: SALES_COLUMNS },
  { table: 'coa_columns', columns: COA_COLUMNS_COLUMNS },
  { table: 'coa_accounts', columns: COA_ACCOUNTS_COLUMNS },
  { table: 'journal_columns', columns: JOURNAL_COLUMNS_COLUMNS },
  { table: 'journal_entries', columns: JOURNAL_ENTRIES_COLUMNS },
  { table: 'journal_vouchers', columns: JOURNAL_VOUCHERS_COLUMNS },
  { table: 'journal_voucher_lines', columns: JOURNAL_VOUCHER_LINES_COLUMNS },
] as const;

interface DeltaCacheEntry {
  cursor: string;
  // table name -> (row id -> raw row)
  rows: Map<string, Map<string, any>>;
}

// Module-level so it survives across renders/effects for the lifetime of the
// tab, but resets on a hard page reload (which is fine - the very next load
// just falls back to a full fetch per table, same as before this change).
const deltaSyncCache = new Map<string, DeltaCacheEntry>();

const getDeltaRows = (entry: DeltaCacheEntry, table: string): any[] =>
  Array.from(entry.rows.get(table)?.values() ?? []);

const upsertDeltaRows = (entry: DeltaCacheEntry, table: string, freshRows: any[]) => {
  let rowMap = entry.rows.get(table);
  if (!rowMap) { rowMap = new Map(); entry.rows.set(table, rowMap); }
  for (const row of freshRows) rowMap.set(String(row.id), row);
};

// Exposed so a client that's deleted/removed doesn't keep its cache around
// forever, and so a hard "resync from scratch" can be forced if ever needed.
export const clearNormalizedClientCache = (clientId?: string) => {
  if (clientId) deltaSyncCache.delete(clientId);
  else deltaSyncCache.clear();
  clearCachedRows(clientId).catch(() => {}); // best-effort
  // Clear 5-min TTL capot_cache as well so manual sync never serves stale cachedFullFetch tables.
  clearAllCache().catch(() => {});
  // History and other period-scoped screens have their own read-through
  // query cache. Never let an authoritative re-sync leave those views stale.
  invalidateQueries('purchases', clientId).catch(() => {});
  invalidateQueries('sales', clientId).catch(() => {});
};

/**
 * Wipe all tenant-scoped in-memory, IndexedDB, and localStorage caches on
 * sign-out or user switch so zero financial records or offline writes leak
 * across accounts on shared devices.
 */
export const clearAllLocalTenantCaches = () => {
  deltaSyncCache.clear();
  resetShowAllPages();
  clearAllLocalDb().catch(() => {});
  clearAllCache().catch(() => {});
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k === 'capot.lastClientId' ||
        k === 'capot.lastAuthUserId' ||
        k === 'billingPartialCache' ||
        k === 'capot.billingPartialCache.v1' ||
        k === 'clientProfileFlags' ||
        k === 'capot.apiKeys' ||
        k === 'capot.webhooks' ||
        k === 'capot.paymentGateways' ||
        k.startsWith('capot.branding.') ||
        k.startsWith('capot.taxSetup.') ||
        k.startsWith('capot.billingPartial.') ||
        k.startsWith('capot.clientFlags.') ||
        k.startsWith('capot.clientProfileFlags.') ||
        k.startsWith('capot.apiKeys.') ||
        k.startsWith('capot.webhooks.') ||
        k.startsWith('capot.paymentGateways.') ||
        k.startsWith('capot.recurringMeta.') ||
        k.startsWith('capot.jvTemplates.') ||
        k.startsWith('capot_asset_lapsing_')
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch { /* ignore storage errors */ }
};
registerTenantCacheCleaner(clearAllLocalTenantCaches);

const mapPurchaseRow = (r: any, fallbackCreatedAt?: string, clientId?: string) => {
  const cachedRec = clientId ? readRecurringMetaMap('purchase', clientId)[String(r.id)] : undefined;
  const hasDbRec = r.is_recurring !== undefined && r.is_recurring !== null;
  const isRecurring = hasDbRec ? !!r.is_recurring : !!cachedRec?.isRecurring;
  const recurrenceFrequency = (r.recurrence_frequency || (isRecurring ? cachedRec?.recurrenceFrequency : undefined)) || undefined;
  const nextDate = (r.next_date ? rowDate(r.next_date) : (isRecurring ? cachedRec?.nextDate : undefined)) || undefined;
  const parentPurchaseId = r.parent_purchase_id || cachedRec?.parentId || undefined;
  return {
  id: Number(r.id) || r.id,
  createdAt: r.created_at || fallbackCreatedAt || undefined,
  datMonthYear: r.dat_month_year || '',
  date: rowDate(r.date),
  paymentMethod: r.payment_method || '',
  checkNumber: r.check_number,
  bankName: r.bank_name,
  invoiceNo: r.invoice_no || '',
  supplierName: r.supplier_name || '',
  supplierAddress: r.supplier_address || '',
  supplierTin: r.supplier_tin || '',
  amount: Number(r.amount || 0),
  vatType: r.vat_type || '',
  accountTitle: r.account_title || '',
  transactionDetails: r.transaction_details,
  inputTax: Number(r.input_tax || 0),
  exemptAmount: Number(r.exempt_amount || 0),
  zeroRatedAmount: Number(r.zero_rated_amount || 0),
  entrySource: r.entry_source || undefined,
  taxRegimeBucket: r.tax_regime_bucket || undefined,
  attachment: r.attachment_name ? {
    name: r.attachment_name,
    type: r.attachment_type || '',
    originalType: r.attachment_original_type || r.attachment_type || '',
    size: Number(r.attachment_size || 0),
    originalSize: Number(r.attachment_original_size || r.attachment_size || 0),
    compression: r.attachment_compression as any,
    content: '',
    storagePath: r.attachment_storage_path,
  } : undefined,
  withholdingOption: r.withholding_option as any,
  atcCode: r.atc_code,
  whtRate: r.wht_rate == null ? null : Number(r.wht_rate),
  whtAmount: r.wht_amount == null ? undefined : Number(r.wht_amount),
  ...(Array.isArray(r.payment_entries) && r.payment_entries.length > 1
    ? { paymentEntries: r.payment_entries, otherPaymentEntries: r.payment_entries }
    : {}),
  ...(isRecurring ? { isRecurring: true, recurrenceFrequency, nextDate } : { isRecurring: false }),
  ...(parentPurchaseId ? { parentPurchaseId } : {}),
  };
};

const mapSaleRow = (r: any) => ({
  id: Number(r.id) || r.id,
  datMonthYear: r.dat_month_year || '',
  date: rowDate(r.date),
  ref: r.ref || '',
  paymentType: r.payment_type || '',
  buyerTin: r.buyer_tin || '',
  buyerName: r.buyer_name || '',
  buyerAddress: r.buyer_address || '',
  vatType: r.vat_type || '',
  amount: Number(r.amount || 0),
  netOfVat: Number(r.net_of_vat || 0),
  outputTax: Number(r.output_tax || 0),
  exemptAmount: Number(r.exempt_amount || 0),
  zeroRatedAmount: Number(r.zero_rated_amount || 0),
  incomeType: r.income_type || '',
  desc: r.description || '',
  taxRegimeBucket: r.tax_regime_bucket || undefined,
  attachment: r.attachment_name ? {
    name: r.attachment_name,
    type: r.attachment_type || '',
    originalType: r.attachment_original_type || r.attachment_type || '',
    size: Number(r.attachment_size || 0),
    originalSize: Number(r.attachment_original_size || r.attachment_size || 0),
    compression: r.attachment_compression || null,
    content: '',
    storagePath: r.attachment_storage_path,
  } : undefined,
  withholdingOption: r.withholding_option as any,
  atcCode: r.atc_code || undefined,
  whtRate: r.wht_rate == null ? undefined : Number(r.wht_rate),
  whtAmount: r.wht_amount == null ? undefined : Number(r.wht_amount),
});

/** Keep the browser-side cache aligned with a confirmed Supabase mutation.
 * The UI state is updated by the caller, but IndexedDB/in-memory cache must
 * change too or a refresh can resurrect deleted rows or hide newly-saved rows.
 */
const recordNormalizedMutation = async (
  table: string,
  clientId: string,
  op: 'put' | 'delete',
  row: Record<string, any>,
) => {
  if (!clientId || !row?.id) return;
  const entry = deltaSyncCache.get(clientId);
  if (entry) {
    let map = entry.rows.get(table);
    if (!map) { map = new Map(); entry.rows.set(table, map); }
    if (op === 'delete') map.delete(String(row.id));
    else map.set(String(row.id), row);
  }
  try {
    await applyCachedRowDelta(table, clientId, op, row);
    // Do NOT clear the delta-sync cursor here. applyCachedRowDelta already
    // keeps the row cache honest, and Realtime evicts deleted rows. Clearing
    // the watermark on every save forces the next page (re)load to re-download
    // every row of every delta table — a full ~20-table fetch instead of an
    // incremental pull — which is the single biggest source of Supabase API
    // log volume. A manual Sync still does a full authoritative refresh via
    // clearNormalizedClientCache().
  } catch (e) {
    console.warn(`[localDb] mutation cache update failed for ${table}`, e);
  }
  // Drop every cached page/full-fetch for this table and notify other open
  // tabs (BroadcastChannel) so they never serve stale data. Fire-and-forget —
  // it must not block the save. Tables not in the cache are a no-op.
  void broadcastInvalidate(clientId, [table]);
};


// Offline write queue: mutations that fail while offline are persisted to
// IndexedDB and flushed (in order) when the browser fires `online`.
const isLikelyNetworkError = (e: unknown): boolean => {
  if (!navigator.onLine) return true;
  if (e instanceof TypeError) return true;
  const msg = String((e as any)?.message || '').toLowerCase();
  return msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('load failed');
};

const withOfflineQueue = async (
  table: string,
  clientId: string,
  op: 'put' | 'delete',
  row: unknown,
  doWrite: () => Promise<void>
): Promise<void> => {
  try {
    await doWrite();
  } catch (e) {
    if (isLikelyNetworkError(e)) {
      await queueDirtyWrite(table, clientId, op, row);
      console.info('[localDb] queued offline write to', table);
      return;
    }
    throw e;
  }
};

const loadNormalizedClient = async (clientId: string): Promise<Partial<Client>> => {
  // Timestamp captured *before* any query fires, so the next delta sync's
  // `>=` filter can't miss a row that changes mid-request.
  const requestStartedAt = new Date().toISOString();
  let cacheEntry = deltaSyncCache.get(clientId);

  // Cold start / hard refresh: Supabase is authoritative. Do not hydrate the
  // in-memory delta cache from IndexedDB first. A cached row cannot tell us
  // that the corresponding Supabase row was deleted while the tab was closed,
  // and a persisted watermark can hide rows created/changed outside this tab.
  // A fresh tab therefore performs a full fetch for the delta tables. Realtime
  // plus in-memory deltas are used only after that authoritative load.

  const stripVoidCols = (cols: string) =>
    cols
      .split(',')
      .map(c => c.trim())
      .filter(c => c && c !== 'is_voided' && c !== 'voided_at' && c !== 'void_reason')
      .join(',');
  const isMissingVoidColError = (err: any) =>
    /is_voided|voided_at|void_reason/i.test(String(err?.message || err?.details || '')) &&
    (err?.code === '42703' || err?.code === 'PGRST204' || /does not exist|could not find/i.test(String(err?.message || '')));

  const PAGE_SIZE = 1000;
  const fetchAllRows = async (
    table: string,
    columns: string,
    sinceCursor?: string,
  ): Promise<{ data: any[]; error: any }> => {
    let activeColumns = columns;
    if (unsupportedRecurringTables.has(table)) {
      if (table === 'purchases') activeColumns = `${PURCHASES_BASE_COLUMNS},updated_at`;
      else if (table === 'journal_vouchers') activeColumns = `${JOURNAL_VOUCHERS_BASE_COLUMNS},updated_at`;
    }
    const all: any[] = [];
    let offset = 0;
    while (true) {
      let query = supabase
        .from(table)
        .select(activeColumns)
        .eq('client_id', clientId)
        .order('id', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);
      if (sinceCursor) query = query.gte('updated_at', sinceCursor);
      const { data, error } = await query;
      if (error) {
        if (offset === 0 && activeColumns.includes('tax_regime_bucket') && isMissingOptionalTableOrColumn(error)) {
          activeColumns = activeColumns.split(',').filter(c => c.trim() !== 'tax_regime_bucket').join(',');
          continue;
        }
        if (offset === 0 && activeColumns.includes('is_voided') && isMissingVoidColError(error)) {
          activeColumns = stripVoidCols(activeColumns);
          continue;
        }
        if (
          offset === 0 &&
          (table === 'purchases' || table === 'journal_vouchers') &&
          activeColumns.includes('is_recurring') &&
          isMissingRecurringColError(error)
        ) {
          unsupportedRecurringTables.add(table);
          const base = table === 'purchases' ? PURCHASES_BASE_COLUMNS : JOURNAL_VOUCHERS_BASE_COLUMNS;
          activeColumns = activeColumns.includes('updated_at') ? `${base},updated_at` : base;
          continue;
        }
        return { data: all, error };
      }
      const batch = data || [];
      all.push(...batch);
      if (batch.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }
    return { data: all, error: null };
  };

  const deltaQueryPromises = DELTA_SYNC_TABLES.map(({ table, columns }) =>
    fetchAllRows(table, `${columns},updated_at`, cacheEntry?.cursor)
  );

  // Lower-churn tables cached in IndexedDB (5-min TTL); paginated so active
  // clients never silently truncate at PostgREST's 1,000-row default limit.
  const cachedFullFetch = async (table: string, columns: string) => {
    const key = `client:${clientId}:${table}:full`;
    const hit = await getCache<any[]>(key).catch(() => null);
    if (hit) return { data: hit, error: null };
    const res = await fetchAllRows(table, columns);
    if (!res.error && res.data) void setCache(key, res.data);
    return res;
  };
  const fullQueryPromises = [
    cachedFullFetch('inventory_columns', INVENTORY_COLUMNS_COLUMNS),
    cachedFullFetch('inventory_items', INVENTORY_ITEMS_COLUMNS),
    cachedFullFetch('inventory_movements', INVENTORY_MOVEMENTS_COLUMNS),
    cachedFullFetch('app_folders', APP_FOLDERS_COLUMNS),
    cachedFullFetch('app_files', APP_FILES_COLUMNS),
    (async () => {
      const res: any = await cachedFullFetch('tin_entries', TIN_ENTRIES_COLUMNS);
      if (res.error && isMissingOptionalTableOrColumn(res.error)) return fetchAllRows('tin_entries', TIN_ENTRIES_BASE_COLUMNS);
      return res;
    })(),
    cachedFullFetch('tax_deadlines', TAX_DEADLINES_COLUMNS),
    cachedFullFetch('bank_accounts', BANK_ACCOUNTS_COLUMNS),
    cachedFullFetch('asset_lapsing_schedule', ASSET_LAPSING_COLUMNS),
    (async () => {
      const res: any = await cachedFullFetch('billing_invoices', BILLING_INVOICES_COLUMNS);
      if (res.error && isMissingBillingPartialColumn(res.error)) return supabase.from('billing_invoices').select(BILLING_INVOICES_BASE_COLUMNS).eq('client_id', clientId);
      return res;
    })(),
    cachedFullFetch('financial_report_snapshots', SNAPSHOTS_COLUMNS),
    (async () => {
      const res: any = await cachedFullFetch('debit_credit_memos', DEBIT_CREDIT_MEMOS_COLUMNS);
      if (res.error && isMissingOptionalTableOrColumn(res.error)) {
        const fallback: any = await supabase.from('debit_credit_memos').select(DEBIT_CREDIT_MEMOS_BASE_COLUMNS).eq('client_id', clientId);
        if (fallback.error && isMissingOptionalTableOrColumn(fallback.error)) return { data: [], error: null };
        return fallback;
      }
      return res;
    })(),
  ];

  const [deltaResults, inventoryColumns, inventoryItems, inventoryMovements, folders, files,
    tinEntries, taxDeadlines, bankAccounts, assetLapsingSchedule, billingInvoices, snapshots, debitCreditMemos] =
    await Promise.all([Promise.all(deltaQueryPromises), ...fullQueryPromises]);

  const responses = [...deltaResults, inventoryColumns, inventoryItems, inventoryMovements,
    folders, files, tinEntries, taxDeadlines, bankAccounts, assetLapsingSchedule, billingInvoices, snapshots, debitCreditMemos];
  const responseNames = [
    ...DELTA_SYNC_TABLES.map(t => t.table),
    'inventory_columns', 'inventory_items', 'inventory_movements', 'app_folders', 'app_files',
    'tin_entries', 'tax_deadlines', 'bank_accounts', 'asset_lapsing_schedule', 'billing_invoices',
    'financial_report_snapshots', 'debit_credit_memos',
  ];
  const failedResponseIndex = responses.findIndex((r: any) => r.error);
  if (failedResponseIndex >= 0) {
    const failed = responses[failedResponseIndex] as any;
    const table = responseNames[failedResponseIndex] || 'normalized data';
    const error = failed.error;
    const formatted = formatSupabaseError(error);
    const wrapped = new Error(`Failed to load ${table}: ${formatted}`);
    Object.assign(wrapped, { cause: error, table });
    throw wrapped;
  }

  // Merge this batch's delta rows into the cache, then read the *merged*
  // (not just freshly-fetched) rows back out for mapping below.
  const activeEntry: DeltaCacheEntry = cacheEntry ?? { cursor: requestStartedAt, rows: new Map() };
  DELTA_SYNC_TABLES.forEach(({ table }, i) => {
    upsertDeltaRows(activeEntry, table, (deltaResults[i] as any).data || []);
  });
  activeEntry.cursor = requestStartedAt;
  deltaSyncCache.set(clientId, activeEntry);

  // Persist fetched rows + watermark to IndexedDB so the next cold start is
  // a delta pull. Fire-and-forget — never block the UI on IndexedDB writes.
  (async () => {
    try {
      for (const { table } of DELTA_SYNC_TABLES) {
        await putCachedRows(table, clientId, getDeltaRows(activeEntry, table));
      }
      await setCachedCursor(clientId, requestStartedAt);
    } catch (e) { console.warn('[localDb] persist failed (non-fatal)', e); }
  })();

  const pRows = getDeltaRows(activeEntry, 'purchases').filter((r: any) => !r.is_voided);
  const sRows = getDeltaRows(activeEntry, 'sales').filter((r: any) => !r.is_voided);
  const ccRows = getDeltaRows(activeEntry, 'coa_columns');
  const caRows = getDeltaRows(activeEntry, 'coa_accounts');
  const jcRows = getDeltaRows(activeEntry, 'journal_columns');
  const jeRows = getDeltaRows(activeEntry, 'journal_entries');
  const jvRows = getDeltaRows(activeEntry, 'journal_vouchers').filter((r: any) => !r.is_voided);
  const jvlRows = getDeltaRows(activeEntry, 'journal_voucher_lines');
  const icRows = (inventoryColumns as any).data || [];
  const iiRows = (inventoryItems as any).data || [];
  const imRows = (inventoryMovements as any).data || [];
  const fRows = (folders as any).data || [];
  const fileRows = (files as any).data || [];
  const tinRows = (tinEntries as any).data || [];
  const tdRows = (taxDeadlines as any).data || [];
  const baRows = (bankAccounts as any).data || [];
  const alsRows = (assetLapsingSchedule as any).data || [];
  const biRows = ((billingInvoices as any).data || []).filter((r: any) => !r.is_voided);
  const snapshotRows = (snapshots as any).data || [];
  const dcmRows = ((debitCreditMemos as any).data || []).filter((r: any) => !r.is_voided);

  const linesByVoucher = new Map<string, any[]>();
  jvlRows.forEach((r:any) => { const a=linesByVoucher.get(r.journal_voucher_id)||[]; a.push({ id:strId(r.id), accountId:r.account_id||'', accountName:r.account_name||'', debit:Number(r.debit||0), credit:Number(r.credit||0) }); linesByVoucher.set(r.journal_voucher_id,a); });

  const result: Partial<Client> = {
    purchases: pRows.map((r: any) => mapPurchaseRow(r, undefined, clientId)),
    sales: sRows.map((r: any) => mapSaleRow(r)),
     expenses: purchasesToExpenses(pRows),
    coaColumns: ccRows.map((r:any) => ({ id:strId(r.id), name:r.name, isSystem:!!r.is_system })),
    accounts: sortAccountsChronologically(caRows.map((r:any) => ({ ...(r.custom_values||{}), id:strId(r.id), name:r.name, type:r.type, normalSide:r.normal_side, parentId:r.parent_id, hidden:!!r.hidden, openingBalance: isNominalAccountType(r.type) ? undefined : Number(r.opening_balance||0) }))),
    crjColumns: jcRows.filter((r:any)=>r.journal_type==='CRJ').map((r:any)=>({id:strId(r.id),name:r.name,type:r.type,category:r.category,isSystem:!!r.is_system})),
    cdjColumns: jcRows.filter((r:any)=>r.journal_type==='CDJ').map((r:any)=>({id:strId(r.id),name:r.name,type:r.type,category:r.category,isSystem:!!r.is_system})),
    pjColumns: jcRows.filter((r:any)=>r.journal_type==='PJ').map((r:any)=>({id:strId(r.id),name:r.name,type:r.type,category:r.category,isSystem:!!r.is_system})),
    gjColumns: jcRows.filter((r:any)=>r.journal_type==='GJ').map((r:any)=>({id:strId(r.id),name:r.name,type:r.type,category:r.category,isSystem:!!r.is_system})),
    crjEntries: jeRows.filter((r:any)=>r.journal_type==='CRJ').map((r:any)=>({id:strId(r.id),values:r.values||{},auto:!!r.auto,autoSource:r.auto_source})),
    cdjEntries: jeRows.filter((r:any)=>r.journal_type==='CDJ').map((r:any)=>({id:strId(r.id),values:r.values||{},auto:!!r.auto,autoSource:r.auto_source})),
    pjEntries: jeRows.filter((r:any)=>r.journal_type==='PJ').map((r:any)=>({id:strId(r.id),values:r.values||{},auto:!!r.auto,autoSource:r.auto_source})),
    sjColumns: jcRows.filter((r:any)=>r.journal_type==='SJ').map((r:any)=>({id:strId(r.id),name:r.name,type:r.type,category:r.category,isSystem:!!r.is_system})),
    sjEntries: jeRows.filter((r:any)=>r.journal_type==='SJ').map((r:any)=>({id:strId(r.id),values:r.values||{},auto:!!r.auto,autoSource:r.auto_source})),
    gjEntries: jeRows.filter((r:any)=>r.journal_type==='GJ').map((r:any)=>({id:strId(r.id),values:r.values||{},auto:!!r.auto,autoSource:r.auto_source})),
    journalVouchers: jvRows.map((r: any) => {
      const cachedRec = readRecurringMetaMap('jv', clientId)[strId(r.id)];
      const hasDbRec = r.is_recurring !== undefined && r.is_recurring !== null;
      const isRecurring = hasDbRec ? !!r.is_recurring : !!cachedRec?.isRecurring;
      const recurrenceFrequency = (r.recurrence_frequency || (isRecurring ? cachedRec?.recurrenceFrequency : undefined)) || undefined;
      const nextDate = (r.next_date ? rowDate(r.next_date) : (isRecurring ? cachedRec?.nextDate : undefined)) || undefined;
      const parentVoucherId = r.parent_voucher_id || cachedRec?.parentId || undefined;
      return {
        id: strId(r.id),
        date: rowDate(r.date),
        reference: r.reference || '',
        memo: r.memo || '',
        lines: linesByVoucher.get(r.id) || [],
        ...(isRecurring ? { isRecurring: true, recurrenceFrequency, nextDate } : { isRecurring: false }),
        ...(parentVoucherId ? { parentVoucherId } : {}),
      };
    }),
    inventoryColumns: icRows.map((r:any)=>({id:strId(r.id),label:r.label})),
    inventoryItems: iiRows.map((r:any)=>({id:strId(r.id),code:r.code,name:r.name,sku:r.sku||'',description:r.description,category:r.category,unitOfMeasure:r.unit_of_measure,costPrice:Number(r.cost_price||0),sellingPrice:Number(r.selling_price||0),stockLevel:Number(r.stock_level||0),reorderPoint:Number(r.reorder_point||0),location:r.location,customFields:r.custom_fields||{}})),
    inventoryMovements: imRows.map((r:any)=>({id:strId(r.id),itemId:r.item_id||'',itemName:r.item_name||'',itemCode:r.item_code||'',date:rowDate(r.date),type:r.type,qty:Number(r.qty||0),unitCost:Number(r.unit_cost||0),totalValue:Number(r.total_value||0),reference:r.reference||'',notes:r.notes})),
    folders: fRows.map((r:any)=>({id:strId(r.id),name:r.name,isDefault:!!r.is_default,type:r.type||undefined})),
    files: fileRows.map((r:any)=>({id:strId(r.id),name:r.name,type:r.type,size:Number(r.size||0),uploadedAt:r.uploaded_at,folderId:r.folder_id||'',storagePath:r.storage_path,description:r.description||undefined})),
    tinLibrary: { customers:tinRows.filter((r:any)=>r.party_type==='customer').map((r:any)=>({id:Number(r.id)||r.id,tin:r.tin||'',name:r.name||'',tradeName:r.trade_name||undefined,clientId:r.client_code||undefined,address:r.address||undefined})), suppliers:tinRows.filter((r:any)=>r.party_type==='supplier').map((r:any)=>({id:Number(r.id)||r.id,tin:r.tin||'',name:r.name||'',tradeName:r.trade_name||undefined,clientId:r.client_code||undefined,address:r.address||undefined})) },
    taxDeadlines: tdRows.map((r:any)=>({id:strId(r.id),formType:r.form_type,title:r.title,period:r.period,dueDate:rowDate(r.due_date),status:r.status,taxStatus:r.tax_status||undefined,amountDue:r.amount_due==null?undefined:Number(r.amount_due),dateFiled:rowDate(r.date_filed)||undefined,datePaid:rowDate(r.date_paid)||undefined,referenceNo:r.reference_no||undefined,confirmationNo:r.confirmation_no||undefined,notes:r.notes||undefined})),
    bankAccounts: baRows.map((r:any)=>({id:strId(r.id),bankName:r.bank_name,accountNumber:r.account_number,balance:Number(r.balance||0)})),
    assetLapsingSchedule: alsRows.map((r:any)=>({id:strId(r.id),datePurchased:rowDate(r.date_purchased),invoiceNo:r.invoice_no||'',description:r.description,cost:Number(r.cost||0),usefulLifeYears:Number(r.useful_life_years||0),salvageValue:Number(r.salvage_value||0)})),
    billingInvoices: biRows.map((r:any)=>({id:strId(r.id),date:rowDate(r.date),dueDate:rowDate(r.due_date),invoiceNo:r.invoice_no,customerTin:r.customer_tin||'',customerName:r.customer_name||'',customerAddress:r.customer_address||'',customerEmail:r.customer_email||undefined,vatType:r.vat_type||'',lineItems:Array.isArray(r.line_items)?r.line_items:[],discountPercent:Number(r.discount_percent||0),templateId:r.template_id||undefined,amount:Number(r.amount||0),netOfVat:Number(r.net_of_vat||0),outputTax:Number(r.output_tax||0),description:r.description||undefined,status:r.status,paymentType:r.payment_type||undefined,datePaid:rowDate(r.date_paid)||undefined,isRecurring:!!r.is_recurring,recurrenceFrequency:r.recurrence_frequency||undefined,nextBillingDate:rowDate(r.next_billing_date)||undefined,parentInvoiceId:r.parent_invoice_id||undefined,amountPaid:r.amount_paid!=null?Number(r.amount_paid):(readBillingPartialCache()[strId(r.id)]?.amountPaid),payments:Array.isArray(r.payments)?r.payments:(readBillingPartialCache()[strId(r.id)]?.payments),customerClassification:r.customer_classification||'regular',scPwdIdNo:r.sc_pwd_id_no||undefined,scPwdName:r.sc_pwd_name||undefined,scPwdDiscount:r.sc_pwd_discount!=null?Number(r.sc_pwd_discount):undefined})),
    debitCreditMemos: dcmRows.map((r:any)=>({id:strId(r.id),type:String(r.type||'').trim().toLowerCase()==='debit'?'debit':'credit',memoNo:r.memo_no||undefined,partyType:r.party_type==='supplier'?'supplier':'customer',invoiceId:r.invoice_id||'',invoiceNumber:r.invoice_number||'',supplierName:r.supplier_name||'',customerName:r.customer_name||r.supplier_name||'',customerTin:r.customer_tin||'',customerAddress:r.customer_address||'',vatType:r.vat_type||'VATable',netOfVat:r.net_of_vat!=null?Number(r.net_of_vat):undefined,vatAmount:r.vat_amount!=null?Number(r.vat_amount):undefined,date:rowDate(r.date),amount:Number(r.amount||0),reason:r.reason||'',createdAt:r.created_at||undefined,isVoided:!!r.is_voided,is_voided:!!r.is_voided,voidedAt:r.voided_at||undefined,voidReason:r.void_reason||undefined,status:r.is_voided?'Voided':(r.status||undefined)})),
  };

  snapshotRows.forEach((r:any)=>{
    if (r.report_type==='P&L') (result as any).plData = r.data;
    if (r.report_type==='Balance Sheet') (result as any).bsData = r.data;
    if (r.report_type==='Cash Flow') (result as any).cfData = r.data;
  });
  return result;
};

const persistNormalizedClient = async (client: Client, userId: string, options: { initialCreate?: boolean } = {}) => {
  const initialCreate = options.initialCreate === true;
  const clientId = client.id;
  const parent = {
    id: clientId, user_id: userId, name: client.name,
    tin:client.tin||null, taxpayer_classification:client.taxpayerClassification||null,
    registered_name:client.registeredName||null,last_name:client.lastName||null,first_name:client.firstName||null,
    middle_name:client.middleName||null,trade_name:client.tradeName||null,substreet:client.substreet||null,
    street:client.street||null,barangay:client.barangay||null,district:client.district||null,city:client.city||null,
    zip_code:client.zipCode||null,rdo_code:client.rdoCode||null,phone:client.phone||null,email:client.email||null,
    category:client.category||'private',has_multiple_business_lines:!!client.hasMultipleBusinessLines,
    accounting_type:client.accountingType||'Calendar',fiscal_month_end:client.fiscalMonthEnd||12,
    coa_format:client.coaFormat||'numeric',industry:client.industry||'general-services',default_advance_account_id:client.defaultAdvanceAccountId||null,default_advance_account_title:client.defaultAdvanceAccountTitle||null,vat_registration_type:client.vatRegistrationType||null,taxpayer_sub_classification:client.taxpayerSubClassification||null,taxpayer_tier:client.taxpayerTier||null,income_tax_regime:client.incomeTaxRegime||null,deduction_method:client.deductionMethod||null,percentage_tax_rate:client.percentageTaxRate??null,additional_bir_forms:client.additionalBirForms||[],has_employees:client.hasEmployees ?? true,is_top_withholding_agent:client.isTopWithholdingAgent ?? null,books_mode:client.booksMode||'loose-leaf',updated_at:new Date().toISOString()
  };
  const { error: parentError } = await upsertClientParentRow(parent);
  if (parentError) throw parentError;

  // Normalized persistence is intentionally non-destructive.  The old implementation
  // deleted every row for the client and recreated the entire dataset on every save.
  // That caused unnecessary writes, changed child-row identities, and made concurrent
  // edits unsafe.  We now upsert the current rows and remove only rows that no longer
  // exist in the client aggregate.
  const syncMany = async (table:string, rows:any[]) => {
    const normalizedRows = rows.map(r => ({ ...r, client_id: clientId }));

    // A brand-new client cannot have stale child rows to reconcile. Skipping
    // the existence SELECT and ignoring empty tables removes the large number
    // of unnecessary round trips that previously made New Client > Save slow.
    // Existing-client saves continue to use the full non-destructive sync path.
    if (initialCreate) {
      if (!normalizedRows.length) return;
      const conflictTarget = (table === 'coa_accounts' || table === 'coa_columns') ? 'client_id,id' : 'id';
      if (table === 'coa_accounts') {
        const keepIds = new Set(normalizedRows.map(r => String(r.id)));
        const sanitized = normalizedRows.map(r => {
          const pid = r.parent_id ? String(r.parent_id) : null;
          return { ...r, parent_id: pid && pid !== String(r.id) && keepIds.has(pid) ? pid : null };
        });
        for (const part of chunk(sanitized.map(r => ({ ...r, parent_id: null })))) {
          if (!part.length) continue;
          const { error } = await supabase.from(table).upsert(part, { onConflict: conflictTarget });
          if (error) throw error;
        }
        const withParent = sanitized.filter(r => r.parent_id);
        for (const part of chunk(withParent)) {
          if (!part.length) continue;
          const { error } = await supabase.from(table).upsert(part, { onConflict: conflictTarget });
          if (error) throw error;
        }
        return;
      }
      for (const part of chunk(normalizedRows)) {
        if (!part.length) continue;
        const { error } = await supabase.from(table).upsert(part, { onConflict: conflictTarget });
        if (error) throw error;
      }
      return;
    }

    const { data: existingRows, error: existingError } = await supabase
      .from(table)
      .select('id')
      .eq('client_id', clientId);
    if (existingError) throw existingError;

    const currentIds = new Set(normalizedRows.map(r => String(r.id)));
    const staleIds = (existingRows || [])
      .map((r:any) => String(r.id))
      .filter((id:string) => !currentIds.has(id));

    if (table === 'coa_accounts') {
      const sanitized = normalizedRows.map(r => {
        const pid = r.parent_id ? String(r.parent_id) : null;
        return { ...r, parent_id: pid && pid !== String(r.id) && currentIds.has(pid) ? pid : null };
      });
      // Pass 1: upsert all kept rows with parent_id = null so all parent rows exist
      // and no kept row references a stale parent before deletion.
      for (const part of chunk(sanitized.map(r => ({ ...r, parent_id: null })), 100)) {
        if (!part.length) continue;
        const { error } = await supabase.from(table).upsert(part, { onConflict: 'client_id,id' });
        if (error) throw error;
      }
      // Pass 2: restore valid parent_id links on kept rows.
      const withParent = sanitized.filter(r => r.parent_id);
      for (const part of chunk(withParent, 100)) {
        if (!part.length) continue;
        const { error } = await supabase.from(table).upsert(part, { onConflict: 'client_id,id' });
        if (error) throw error;
      }
      // Pass 3: detach parent_id on stale rows before deleting so coa_accounts_parent_fk cannot fail.
      for (const part of chunk(staleIds, 100)) {
        if (!part.length) continue;
        const { error } = await supabase
          .from(table)
          .update({ parent_id: null })
          .eq('client_id', clientId)
          .in('id', part);
        if (error) throw error;
      }
      for (const part of chunk(staleIds, 100)) {
        if (!part.length) continue;
        const { error } = await supabase
          .from(table)
          .delete()
          .eq('client_id', clientId)
          .in('id', part);
        if (error) throw error;
      }
    } else {
      for (const part of chunk(normalizedRows)) {
        if (!part.length) continue;
        const conflictTarget = table === 'coa_columns' ? 'client_id,id' : 'id';
        const { error } = await supabase.from(table).upsert(part, { onConflict: conflictTarget });
        if (error) throw error;
      }

      // Delete only rows removed from the current aggregate.  Never perform a
      // blanket client-wide delete.
      for (const part of chunk(staleIds, 100)) {
        if (!part.length) continue;
        const { error } = await supabase
          .from(table)
          .delete()
          .eq('client_id', clientId)
          .in('id', part);
        if (error) throw error;
      }
    }

    // Keep the delta-sync cache consistent with this write. A DELETE is
    // invisible to the `updated_at >= cursor` delta query (the row is simply
    // gone), so any stale id left in IndexedDB would resurrect on the next
    // refresh. Evict them here; best-effort, never fail the save on cache
    // trouble.
    const memEntry = deltaSyncCache.get(clientId);
    if (memEntry) {
      let tblMap = memEntry.rows.get(table);
      if (!tblMap) { tblMap = new Map(); memEntry.rows.set(table, tblMap); }
      for (const id of staleIds) tblMap.delete(id);
      for (const row of normalizedRows) tblMap.set(String(row.id), row);
    }
    if (staleIds.length) {
      for (const id of staleIds) {
        applyCachedRowDelta(table, clientId, 'delete', { id }).catch(() => {});
      }
    }
  };
  await syncMany('purchases',(client.purchases||[]).map((p:any)=>({id:strId(p.id),dat_month_year:p.datMonthYear||null,date:p.date,payment_method:p.paymentMethod||'',check_number:p.checkNumber||null,bank_name:p.bankName||null,invoice_no:p.invoiceNo||null,supplier_name:p.supplierName||'',supplier_address:p.supplierAddress||null,supplier_tin:p.supplierTin||null,amount:Number(p.amount||0),vat_type:p.vatType||null,account_title:p.accountTitle||null,transaction_details:p.transactionDetails||null,input_tax:Number(p.inputTax||0),attachment_name:p.attachment?.name||null,attachment_type:p.attachment?.type||null,attachment_original_type:p.attachment?.originalType||null,attachment_size:p.attachment?.size||null,attachment_original_size:p.attachment?.originalSize||null,attachment_compression:p.attachment?.compression||null,attachment_storage_path:p.attachment?.storagePath||null,withholding_option:p.withholdingOption||null,atc_code:p.atcCode||null,wht_rate:p.whtRate??null,wht_amount:p.whtAmount??null})));
  await syncMany('sales',(client.sales||[]).map((s:any)=>({id:strId(s.id),dat_month_year:s.datMonthYear||null,date:s.date,ref:s.ref||null,payment_type:s.paymentType||null,buyer_tin:s.buyerTin||null,buyer_name:s.buyerName||null,buyer_address:s.buyerAddress||null,vat_type:s.vatType||null,amount:Number(s.amount||0),net_of_vat:Number(s.netOfVat||0),output_tax:Number(s.outputTax||0),income_type:s.incomeType||null,description:s.desc||null,attachment_name:s.attachment?.name||null,attachment_type:s.attachment?.type||null,attachment_original_type:s.attachment?.originalType||s.attachment?.type||null,attachment_size:s.attachment?.size||null,attachment_original_size:s.attachment?.originalSize||s.attachment?.size||null,attachment_compression:s.attachment?.encoding === 'gzip' ? 'gzip' : (s.attachment?.compression||null),attachment_storage_path:s.attachment?.storagePath||null})));
  await syncMany('coa_columns',(client.coaColumns||[]).map((c:any)=>({id:strId(c.id),name:c.name,is_system:!!c.isSystem})));
  await syncMany('coa_accounts',(client.accounts||[]).map((a:any)=>{const {id,name,type,normalSide,parentId,hidden,openingBalance,...custom}=a;return {id:strId(id),name:name||'',type:type||'',normal_side:normalSide||null,parent_id:parentId||null,hidden:!!hidden,opening_balance:Number(openingBalance||0),custom_values:custom};}));
  const journalTypes:[string,string,string][]=[['CRJ','crjColumns','crjEntries'],['CDJ','cdjColumns','cdjEntries'],['PJ','pjColumns','pjEntries'],['SJ','sjColumns','sjEntries'],['GJ','gjColumns','gjEntries']];
  const allJournalColumns = journalTypes.flatMap(([type,colKey]) =>
    ((client as any)[colKey]||[]).map((c:any)=>({id:strId(c.id),journal_type:type,name:c.name,type:c.type,category:c.category,is_system:!!c.isSystem}))
  );
  const allJournalEntries = journalTypes.flatMap(([type,_colKey,entryKey]) =>
    ((client as any)[entryKey]||[]).map((e:any)=>({id:strId(e.id),journal_type:type,values:e.values||{},auto:!!e.auto,auto_source:e.autoSource||null}))
  );
  await syncMany('journal_columns', allJournalColumns);
  await syncMany('journal_entries', allJournalEntries);
  await syncMany('journal_vouchers',(client.journalVouchers||[]).map((v:any)=>({id:strId(v.id),date:v.date,reference:v.reference||null,memo:v.memo||null})));
  const jvl:any[]=[];(client.journalVouchers||[]).forEach((v:any)=>(v.lines||[]).forEach((l:any)=>jvl.push({id:strId(l.id),journal_voucher_id:strId(v.id),account_id:l.accountId||null,account_name:l.accountName||null,debit:Number(l.debit||0),credit:Number(l.credit||0)}))); await syncMany('journal_voucher_lines',jvl);
  await syncMany('inventory_columns',(client.inventoryColumns||[]).map((c:any)=>({id:strId(c.id),label:c.label})));
  await syncMany('inventory_items',(client.inventoryItems||[]).map((i:any)=>({id:strId(i.id),code:i.code,name:i.name,sku:i.sku||null,description:i.description||null,category:i.category,unit_of_measure:i.unitOfMeasure,cost_price:Number(i.costPrice||0),selling_price:Number(i.sellingPrice||0),stock_level:Number(i.stockLevel||0),reorder_point:Number(i.reorderPoint||0),location:i.location||null,custom_fields:i.customFields||{}})));
  await syncMany('inventory_movements',(client.inventoryMovements||[]).map((m:any)=>({id:strId(m.id),item_id:m.itemId||null,item_name:m.itemName||null,item_code:m.itemCode||null,date:m.date,type:m.type,qty:Number(m.qty||0),unit_cost:Number(m.unitCost||0),total_value:Number(m.totalValue||0),reference:m.reference||null,notes:m.notes||null})));
  await syncMany('app_folders',(client.folders||[]).map((f:any)=>({id:strId(f.id),name:f.name,is_default:!!f.isDefault,type:f.type||'custom'})));
  await syncMany('app_files',(client.files||[]).filter((f:any)=>f.storagePath).map((f:any)=>({id:strId(f.id),name:f.name,type:f.type||'application/octet-stream',size:Number(f.size||0),uploaded_at:f.uploadedAt||new Date().toISOString(),folder_id:f.folderId||null,storage_path:f.storagePath,description:f.description||null})));
  // Persist TIN Library entries with a stable ID. Older UI-created entries may
  // not have an id, so never send "undefined" as a primary key. A deterministic
  // ID based on party type + TIN also prevents the same supplier/customer from
  // being inserted repeatedly during client synchronization.
  const tins=[
    ...(client.tinLibrary?.customers||[]).map((x:any)=>({...x,partyType:'customer'})),
    ...(client.tinLibrary?.suppliers||[]).map((x:any)=>({...x,partyType:'supplier'}))
  ];
  const tinBaseRows = tins.map((x:any)=>{
    const normalizedTin=String(x.tin||'').replace(/\D/g,'');
    const normalizedCid=String(x.clientId||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'_');
    const stableId=normalizedCid
      ? `tin_${x.partyType}_cid_${normalizedCid}`
      : `tin_${x.partyType}_${normalizedTin || String(x.name||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'_')}`;
    return {
      // Prefer Client ID when present (supports branches sharing a TIN or blank TINs),
      // otherwise TIN + party type is the logical identity of a library entry.
      id: strId(x.id || stableId),
      tin:String(x.tin||''),
      name:String(x.name||'').trim(),
      address:x.address||null,
      party_type:x.partyType
    };
  });
  const tinFullRows = tins.map((x:any, idx:number)=>({
    ...tinBaseRows[idx],
    client_code: x.clientId ? String(x.clientId).trim() : null,
    trade_name: x.tradeName ? String(x.tradeName).trim() : null,
  }));
  try {
    await syncMany('tin_entries', tinFullRows);
  } catch (tinErr: any) {
    if (isMissingOptionalTableOrColumn(tinErr)) {
      await syncMany('tin_entries', tinBaseRows);
    } else {
      throw tinErr;
    }
  }
  await syncMany('tax_deadlines',(client.taxDeadlines||[]).map((t:any)=>({id:strId(t.id),form_type:t.formType,title:t.title,period:t.period,due_date:t.dueDate,status:t.status,tax_status:t.taxStatus||null,amount_due:t.amountDue??null,date_filed:t.dateFiled||null,date_paid:t.datePaid||null,reference_no:t.referenceNo||null,confirmation_no:t.confirmationNo||null,notes:t.notes||null})));
  await syncMany('bank_accounts',(client.bankAccounts||[]).map((b:any)=>({id:strId(b.id),bank_name:b.bankName,account_number:b.accountNumber,balance:Number(b.balance||0)})));
  await syncMany('asset_lapsing_schedule',(client.assetLapsingSchedule||[]).map((a:any)=>({id:strId(a.id),date_purchased:a.datePurchased,invoice_no:a.invoiceNo||null,description:a.description,cost:Number(a.cost||0),useful_life_years:Number(a.usefulLifeYears||0),salvage_value:Number(a.salvageValue||0)})));
  await syncMany('billing_invoices',(client.billingInvoices||[]).map((b:any)=>({id:strId(b.id),date:b.date,due_date:b.dueDate,invoice_no:b.invoiceNo,customer_tin:b.customerTin||null,customer_name:b.customerName||null,customer_address:b.customerAddress||null,customer_email:b.customerEmail||null,vat_type:b.vatType||null,line_items:Array.isArray(b.lineItems)?b.lineItems:[],discount_percent:Number(b.discountPercent||0),template_id:b.templateId||null,amount:Number(b.amount||0),net_of_vat:Number(b.netOfVat||0),output_tax:Number(b.outputTax||0),description:b.description||null,status:b.status,payment_type:b.paymentType||null,date_paid:b.datePaid||null,is_recurring:!!b.isRecurring,recurrence_frequency:b.recurrenceFrequency||null,next_billing_date:b.nextBillingDate||null,parent_invoice_id:b.parentInvoiceId||null})));
  const snaps:any[]=[]; if(client.plData) snaps.push({id:`${clientId}:pl`,report_type:'P&L',period_key:client.plData.period||'current',data:client.plData}); if(client.bsData) snaps.push({id:`${clientId}:bs`,report_type:'Balance Sheet',period_key:client.bsData.asOfDate||'current',data:client.bsData}); if(client.cfData) snaps.push({id:`${clientId}:cf`,report_type:'Cash Flow',period_key:client.cfData.period||'current',data:client.cfData}); await syncMany('financial_report_snapshots',snaps);
};

type AccountingProviderProps = {
    children: React.ReactNode;
};

export function AccountingProvider({
    children,
}: AccountingProviderProps) {
  const { user, accountReady, userRole, membership, isAdmin, setActivePermissionClientId } = useAuth();
  const dataOwnerId: string =
    membership?.isSubuser && membership?.ownerId ? membership.ownerId : user?.id ?? '';

  // Team members (including managed staff) should only load Client Profiles
  // for which the server reports at least one effective permission. Failing
  // closed here prevents ungranted profiles from flashing into the workspace
  // while the permission context is still initializing.
  const filterPermittedClientRows = async (rows: any[]) => {
    if (!membership?.isSubuser) return rows;
    const checks = await Promise.all(rows.map(async (row) => {
      try {
        const { data, error } = await supabase.rpc('get_my_client_permissions', { p_client_id: row.id });
        if (error || !data) return null;
        return Object.values(data as Record<string, unknown>).some((value) => value === true) ? row : null;
      } catch {
        return null;
      }
    }));
    return checks.filter((row): row is any => Boolean(row));
  };
  const [clients, setClients] = useState<Record<string, Client>>({});
  const [currentClientId, setCurrentClientId] = useState<string | null>(null);
  const [businessProfile, setBusinessProfile] = useState<BusinessProfile | null>(null);
  const [isDarkMode, setDarkMode] = useState(false);
  // Guards against writing the default isDarkMode/isSidebarCollapsed state
  // back to Supabase before the saved values have actually been loaded
  // from the 'profiles' table (see effects below).
  const [cloudPrefsLoaded, setCloudPrefsLoaded] = useState(false);
  // The active client id loaded from the 'profiles' table for this user,
  // used once (as a one-time restore) once both it and the client list
  // have finished loading - see the restore effect below.
  const [savedActiveClientId, setSavedActiveClientId] = useState<string | null>(null);
  const [isSidebarCollapsed, setSidebarCollapsed] = useState(false);
  // activePage is derived from the URL route, so every page has its own
  // real URL: browser back/forward and refresh-to-stay-there both work.
  // '/' (or no path) means no page is active (Dashboard shows).
  const location = useLocation();
  const navigate = useNavigate();
  const activePage = (() => {
    const path = location.pathname.replace(/^\/+/, '');
    return path === '' ? null : decodeURIComponent(path);
  })();
  const [currentDat, setCurrentDat] = useState<DatSelection | null>(null);
  const [historyTab, setHistoryTab] = useState('expenses');
  const [birFormTab, setBirFormTab] = useState('tracker');
  const [reliefTab, setReliefTab] = useState('sales');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Device Adaptations state
  const [activeDevice, setActiveDevice] = useState<'mobile' | 'tablet' | 'desktop'>('desktop');

  useEffect(() => {
    const handleResize = () => {
      const width = window.innerWidth;
      if (width < 768) {
        setActiveDevice('mobile');
      } else if (width < 1024) {
        setActiveDevice('tablet');
      } else {
        setActiveDevice('desktop');
      }
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  const [isReady, setIsReady] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  // Fail-safe: if the cloud data load (clients, cloud prefs, active client
  // restore) hangs and never settles, force the data gate open after 15s so
  // the user is never stuck on "Syncing your data...". Local data renders
  // immediately and the cloud sync continues in the background.
  const [forceReady, setForceReady] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setForceReady(true), 15000);
    return () => clearTimeout(t);
  }, []);

  const syncData = async () => {
    if (!user || !isReady) return;
    setIsSyncing(true);

    try {
      const { data, error } = await selectClientsRowsForOwner(dataOwnerId);
      if (error) throw error;
      // A manual sync means "give me exactly what Supabase has now".
      clearNormalizedClientCache();
      const permittedRows = await filterPermittedClientRows(data || []);
      const activeSyncId =
        (currentClientId && permittedRows.some((r: any) => r.id === currentClientId) ? currentClientId : null) ||
        permittedRows[0]?.id ||
        null;
      const activeNormalized = activeSyncId ? await loadNormalizedClient(activeSyncId) : null;
      const cloudEntries = permittedRows.map((row: any) => {
        const isHydrated = row.id === activeSyncId && activeNormalized !== null;
        const normalized = isHydrated ? activeNormalized : ({} as any);
        const cachedFlags = readClientProfileFlags(row.id);
        const isOwnerRow = row.id === ownerClientId(dataOwnerId);
        const client = {
          id: row.id, name: row.name || 'Client',
          tin: row.tin, taxpayerClassification: row.taxpayer_classification, registeredName: row.registered_name,
          lastName: row.last_name, firstName: row.first_name, middleName: row.middle_name, tradeName: row.trade_name,
          substreet: row.substreet, street: row.street, barangay: row.barangay, district: row.district, city: row.city,
          zipCode: row.zip_code, rdoCode: row.rdo_code, phone: row.phone, email: row.email, category: row.category,
          hasMultipleBusinessLines: row.has_multiple_business_lines, accountingType: row.accounting_type,
          fiscalMonthEnd: row.fiscal_month_end, coaFormat: row.coa_format, industry: row.industry || 'general-services',
          defaultAdvanceAccountId: row.default_advance_account_id || undefined, defaultAdvanceAccountTitle: row.default_advance_account_title || undefined,
          vatRegistrationType: row.vat_registration_type || cachedFlags?.vatRegistrationType || 'vat',
          taxpayerSubClassification: row.taxpayer_sub_classification || cachedFlags?.taxpayerSubClassification || undefined,
          regularIncomeBusinessTax: cachedFlags?.regularIncomeBusinessTax || undefined,
          taxpayerTier: row.taxpayer_tier || cachedFlags?.taxpayerTier || undefined,
          incomeTaxRegime: row.income_tax_regime || cachedFlags?.incomeTaxRegime || undefined,
          deductionMethod: row.deduction_method || cachedFlags?.deductionMethod || undefined,
          percentageTaxRate: row.percentage_tax_rate ?? cachedFlags?.percentageTaxRate ?? undefined,
          additionalBirForms: Array.isArray(row.additional_bir_forms) ? row.additional_bir_forms : (cachedFlags?.additionalBirForms || []),
          hasEmployees: row.has_employees ?? cachedFlags?.hasEmployees ?? (isOwnerRow ? businessProfile?.hasEmployees : undefined) ?? true,
          isTopWithholdingAgent: row.is_top_withholding_agent ?? cachedFlags?.isTopWithholdingAgent ?? (isOwnerRow ? businessProfile?.isTopWithholdingAgent : undefined),
          booksMode: (row.books_mode || cachedFlags?.booksMode || (isOwnerRow ? businessProfile?.booksMode : undefined) || 'loose-leaf') as Client['booksMode'],
          tinLibrary: normalized.tinLibrary ?? {customers:[], suppliers:[]},
          sales: normalized.sales ?? [], purchases: normalized.purchases ?? [], expenses: purchasesToExpenses(normalized.purchases ?? []),
          ...(normalized as any)
        } as Client;
        return [row.id, { ...client, __hydrated: isHydrated } as Client] as const;
      });
      const cloudClients: Record<string, Client> = Object.fromEntries(cloudEntries);
      setClients(cloudClients);
      showToast('Cloud sync complete');
    } catch (e) {
      console.error('Manual sync failed', e);
      showToast('Sync failed. Check console for details.');
    } finally {
      setIsSyncing(false);
    }
  };

  // Reset the "loaded" guard whenever the logged-in user changes (login,
  // logout, or switching accounts), so we re-load that user's prefs before
  // allowing any writes back to Supabase.
  useEffect(() => {
    setCloudPrefsLoaded(false);
  }, [user?.id]);

  // Load dark mode + sidebar-collapsed prefs from cloud.
  // This must finish (and set cloudPrefsLoaded) BEFORE the sync effects
  // below are allowed to write anything, otherwise the default state
  // (isDarkMode=false) gets written to Supabase first and clobbers the
  // saved value — which is what was causing dark mode to revert on refresh.
  useEffect(() => {
    let cancelled = false;

    const loadCloudPrefs = async () => {
      if (user && isReady) {
        try {
          const { data, error } = await supabase
            .from('profiles')
            .select('is_dark_mode, sidebar_collapsed, active_client_id')
            .eq('id', user.id)
            .maybeSingle();
          if (error) throw error;
          if (!cancelled) {
            if (data && typeof data.is_dark_mode === 'boolean') {
              setDarkMode(data.is_dark_mode);
            }
            if (data && typeof data.sidebar_collapsed === 'boolean') {
              setSidebarCollapsed(data.sidebar_collapsed);
            }
            if (data && typeof data.active_client_id === 'string') {
              setSavedActiveClientId(data.active_client_id);
            }
          }
        } catch (e) {
          console.error('Failed to load theme/sidebar prefs', e);
        } finally {
          if (!cancelled) setCloudPrefsLoaded(true);
        }
      }
    };
    loadCloudPrefs();

    return () => {
      cancelled = true;
    };
  }, [user, isReady]);

  // Restore the last-active client/profile once we know both what was saved
  // (from the 'profiles' table, once cloudPrefsLoaded) and what clients
  // actually exist. Gating on both - rather than picking as soon as clients
  // arrive - avoids the previous bug where an arbitrary client got picked
  // (because the saved preference hadn't loaded yet), which looked like the
  // active client and the owner's own business profile randomly swapping
  // places on every refresh.
  useEffect(() => {
    if (!currentClientId && cloudPrefsLoaded && Object.keys(clients).length > 0) {
      const ownerId = user ? ownerClientId(dataOwnerId) : null;
      const availableClientIds = Object.keys(clients);
      const nonOwnerClientId = availableClientIds.find((id) => id !== ownerId);
      const restoredId =
        savedActiveClientId && clients[savedActiveClientId]
          ? savedActiveClientId
          : (nonOwnerClientId || availableClientIds[0]);
      setCurrentClientId(restoredId);
    }
  }, [clients, cloudPrefsLoaded, savedActiveClientId, currentClientId]);

  // Keep AuthContext's client-specific permission target synchronized with the
  // active client. Invited users therefore receive the permission set for the
  // client currently shown in the accounting workspace.
  useEffect(() => {
    setActivePermissionClientId(currentClientId);
  }, [currentClientId]);

  // Always clear Accountant View / Full View override whenever switching into a
  // client workspace (covers Header, Clients page, Add/Delete Client, and initial restore).
  useEffect(() => {
    const ownerId = user ? ownerClientId(dataOwnerId) : null;
    if (isStrictSwitchedClientMode(currentClientId, ownerId)) {
      resetShowAllPages();
    }
  }, [currentClientId, user, dataOwnerId]);

  // If a team member's grant is revoked while the app is open, the next cloud
  // sync can remove that client from the visible set. Move to another visible
  // client instead of leaving a stale, unauthorized client selected.
  useEffect(() => {
    if (!user || !isReady || !cloudPrefsLoaded || !currentClientId) return;
    if (clients[currentClientId]) return;
    const nextClientId = Object.keys(clients)[0] || null;
    setCurrentClientId(nextClientId);
  }, [clients, currentClientId, user, isReady, cloudPrefsLoaded]);

  // Sync the active client/profile selection to the cloud so it follows the
  // user across devices, same as the dark mode / sidebar prefs below.
  useEffect(() => {
    if (user && isReady && cloudPrefsLoaded && currentClientId) {
      const syncPref = async () => {
        try {
          const { error } = await supabase
            .from('profiles')
            .upsert(
              { id: user.id, active_client_id: currentClientId, updated_at: new Date().toISOString() },
              { onConflict: 'id' }
            );
          if (error) throw error;
        } catch (e) {
          console.error('Failed to sync active client pref', e);
        }
      };
      syncPref();
    }
  }, [currentClientId, user, isReady, cloudPrefsLoaded]);

  // Sync dark mode class and cloud pref
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      document.body.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.body.classList.remove('dark');
    }

    // Only write to Supabase once we've loaded the saved value for this
    // user - otherwise we'd overwrite it with the default before it's read.
    if (user && isReady && cloudPrefsLoaded) {
      const syncPref = async () => {
        try {
          const { error } = await supabase
            .from('profiles')
            .upsert({ id: user.id, is_dark_mode: isDarkMode, updated_at: new Date().toISOString() }, { onConflict: 'id' });
          if (error) throw error;
        } catch (e) {
          console.error('Failed to sync theme pref', e);
        }
      };
      syncPref();
    }
  }, [isDarkMode, user, isReady, cloudPrefsLoaded]);

  // Sync sidebar-collapsed pref to cloud
  useEffect(() => {
    if (user && isReady && cloudPrefsLoaded) {
      const syncPref = async () => {
        try {
          const { error } = await supabase
            .from('profiles')
            .upsert(
              { id: user.id, sidebar_collapsed: isSidebarCollapsed, updated_at: new Date().toISOString() },
              { onConflict: 'id' }
            );
          if (error) throw error;
        } catch (e) {
          console.error('Failed to sync sidebar pref', e);
        }
      };
      syncPref();
    }
  }, [isSidebarCollapsed, user, isReady, cloudPrefsLoaded]);

  // Clear all tenant-scoped caches when signing out or switching authenticated users
  // (also detects cross-reload user switches via persisted capot.lastAuthUserId).
  const lastAuthUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const nextUid = user?.id ?? null;
    let persistedUid: string | null = null;
    try {
      persistedUid = localStorage.getItem('capot.lastAuthUserId');
    } catch { /* ignore */ }
    const prevUid = lastAuthUserIdRef.current || persistedUid;
    if (prevUid && prevUid !== nextUid) {
      clearAllLocalTenantCaches();
      setClients({});
      setCurrentClientId(null);
      setBusinessProfile(null);
    }
    if (nextUid) {
      try { localStorage.setItem('capot.lastAuthUserId', nextUid); } catch { /* ignore */ }
    }
    lastAuthUserIdRef.current = nextUid;
  }, [user?.id]);

  // Drop in-memory delta cache when another open tab broadcasts a table invalidation
  useEffect(() => {
    return setupCacheInvalidationListener((clientId) => {
      if (clientId) deltaSyncCache.delete(clientId);
      else deltaSyncCache.clear();
    });
  }, []);

  // Real-time Supabase Sync (Supabase is the single source of truth — no local database)
  useEffect(() => {
    if (!user) {
      setIsReady(true);
      return;
    }

    // Wait until AuthContext has resolved whether this login is an owner,
    // independent professional, or managed staff member. Otherwise a staff
    // login can briefly load its own account before the owner's client list
    // and client-specific grants are known.
    if (!accountReady) return;

    setIsSyncing(true);
    setSyncError(null);

    let isTimedOut = false;
    // React StrictMode and account/owner changes can clean up this effect while
    // its async initial load is still running. Never create a channel from a
    // stale initialization after that cleanup has happened.
    let isCancelled = false;
    let clientsChannel: RealtimeChannel | null = null;
    let bizChannel: RealtimeChannel | null = null;

    const timeout = setTimeout(() => {
      if (!isReady) {
        isTimedOut = true;
        setSyncError(
          'Connection timeout. Supabase is taking too long to respond. This usually happens if your project is paused or your internet is slow.'
        );
        setIsSyncing(false);
        // Open the data gate even on timeout — local/cached data renders
        // immediately and the cloud sync continues in the background.
        // Without this, the "Syncing your data..." spinner would stay up
        // until the separate 15s forceReady watchdog fires.
        setIsReady(true);
      }
    }, 12000);

    const mergeCloudClients = (cloudClients: Record<string, Client>) => {
      setClients(cloudClients);
      // Which client becomes active is decided by the dedicated restore
      // effect above, once the saved preference has also loaded - see there
      // for why that's not decided here.
    };

    const initClients = async () => {
      try {
        const { data, error } = await selectClientsRowsForOwner(dataOwnerId);
        if (isTimedOut) return;
        if (error) throw error;

        clearTimeout(timeout);
        const permittedRows = await filterPermittedClientRows(data || []);
        if (isCancelled || isTimedOut) return;
        // Multi-client scalability: hydrate ONLY the active client's ~22 child
        // tables on initial load; all other clients load as lightweight profile
        // shells and hydrate on demand when selected in the Client Switcher.
        const lastSavedId = (() => { try { return localStorage.getItem('capot.lastClientId'); } catch { return null; } })();
        const initialHydrateId =
          (savedActiveClientId && permittedRows.some((r: any) => r.id === savedActiveClientId) ? savedActiveClientId : null) ||
          (lastSavedId && permittedRows.some((r: any) => r.id === lastSavedId) ? lastSavedId : null) ||
          permittedRows[0]?.id ||
          null;

        const initialNormalized = initialHydrateId ? await loadNormalizedClient(initialHydrateId) : null;
        if (isCancelled || isTimedOut) return;

        const cloudEntries = permittedRows.map((row: any) => {
          const isHydrated = row.id === initialHydrateId && initialNormalized !== null;
          const normalized = isHydrated ? initialNormalized : ({} as any);
          const cachedFlags = readClientProfileFlags(row.id);
          const isOwnerRow = row.id === ownerClientId(dataOwnerId);
          const client = { id: row.id, name: row.name || 'Client',
            tin: row.tin, taxpayerClassification: row.taxpayer_classification, registeredName: row.registered_name,
            lastName: row.last_name, firstName: row.first_name, middleName: row.middle_name, tradeName: row.trade_name,
            substreet: row.substreet, street: row.street, barangay: row.barangay, district: row.district, city: row.city,
            zipCode: row.zip_code, rdoCode: row.rdo_code, phone: row.phone, email: row.email, category: row.category,
            hasMultipleBusinessLines: row.has_multiple_business_lines, accountingType: row.accounting_type,
            fiscalMonthEnd: row.fiscal_month_end, coaFormat: row.coa_format, industry: row.industry || 'general-services',
            defaultAdvanceAccountId: row.default_advance_account_id || undefined, defaultAdvanceAccountTitle: row.default_advance_account_title || undefined,
            vatRegistrationType: row.vat_registration_type || cachedFlags?.vatRegistrationType || 'vat',
            taxpayerSubClassification: row.taxpayer_sub_classification || cachedFlags?.taxpayerSubClassification || undefined,
            regularIncomeBusinessTax: cachedFlags?.regularIncomeBusinessTax || undefined,
            taxpayerTier: row.taxpayer_tier || cachedFlags?.taxpayerTier || undefined,
            incomeTaxRegime: row.income_tax_regime || cachedFlags?.incomeTaxRegime || undefined,
            deductionMethod: row.deduction_method || cachedFlags?.deductionMethod || undefined,
            percentageTaxRate: row.percentage_tax_rate ?? cachedFlags?.percentageTaxRate ?? undefined,
            additionalBirForms: Array.isArray(row.additional_bir_forms) ? row.additional_bir_forms : (cachedFlags?.additionalBirForms || []),
            hasEmployees: row.has_employees ?? cachedFlags?.hasEmployees ?? (isOwnerRow ? businessProfile?.hasEmployees : undefined) ?? true,
            isTopWithholdingAgent: row.is_top_withholding_agent ?? cachedFlags?.isTopWithholdingAgent ?? (isOwnerRow ? businessProfile?.isTopWithholdingAgent : undefined),
            booksMode: (row.books_mode || cachedFlags?.booksMode || (isOwnerRow ? businessProfile?.booksMode : undefined) || 'loose-leaf') as Client['booksMode'],
            tinLibrary: normalized.tinLibrary ?? {customers:[], suppliers:[]}, sales: normalized.sales ?? [], purchases: normalized.purchases ?? [], expenses: purchasesToExpenses(normalized.purchases ?? []), ...(normalized as any), __hydrated: isHydrated } as Client;
          return [row.id, client] as const;
        });
        if (isCancelled || isTimedOut) return;
        const cloudClients: Record<string, Client> = Object.fromEntries(cloudEntries);
        mergeCloudClients(cloudClients);
        setIsSyncing(false);
        setIsReady(true);
        setSyncError(null);

        // Keep Realtime lightweight. A child-row change used to trigger a full
        // reload of every normalized table for the client. That meant one saved
        // transaction could download the entire client again. Apply the changed
        // row directly to the in-memory client instead.
        // Sourced from DELTA_SYNC_TABLES so this list and the delta-sync cache
        // in loadNormalizedClient() can never drift apart - both need to agree
        // on exactly which tables are "live" for correctness (see the DELETE
        // eviction below).
        const normalizedRealtimeTables: string[] = DELTA_SYNC_TABLES.map(t => t.table);

        const updateRealtimeClient = (table: string, payload: any) => {
          const eventType = payload.eventType;
          const row = eventType === 'DELETE' ? (payload.old || {}) : (payload.new || {});
          const rowId = row.id == null ? '' : String(row.id);

          setClients(prev => {
            let clientId = row.client_id ? String(row.client_id) : '';

            // DELETE payloads may contain only the primary key unless the table
            // has REPLICA IDENTITY FULL. Find the owning client locally instead
            // of issuing another Supabase query just to process the event.
            // Composite-key tables (coa_accounts, coa_columns) share identical IDs across clients;
            // never guess the owning client from rowId alone when client_id is missing.
            if (!clientId && rowId && table !== 'coa_accounts' && table !== 'coa_columns') {
              for (const [candidateId, candidate] of Object.entries(prev)) {
                const c: any = candidate;
                const candidateLists: any[][] = [];
                if (table === 'journal_entries') {
                  const journalKeys = row.journal_type
                    ? [`${String(row.journal_type).toLowerCase()}Entries`]
                    : ['crjEntries', 'cdjEntries', 'pjEntries', 'sjEntries', 'gjEntries'];
                  journalKeys.forEach(key => candidateLists.push(c[key] || []));
                } else if (table === 'journal_columns') {
                  ['crjColumns', 'cdjColumns', 'pjColumns', 'sjColumns', 'gjColumns'].forEach(key => candidateLists.push(c[key] || []));
                } else {
                  const key = table === 'coa_accounts' ? 'accounts'
                    : table === 'coa_columns' ? 'coaColumns'
                    : table === 'purchases' ? 'purchases'
                    : table === 'sales' ? 'sales'
                    : table === 'journal_vouchers' ? 'journalVouchers' : '';
                  if (key) candidateLists.push(c[key] || []);
                }
                if (candidateLists.some(list => list.some((item: any) => String(item.id) === rowId))) {
                  clientId = candidateId;
                  break;
                }
                if (table === 'journal_voucher_lines') {
                  const vouchers = c.journalVouchers || [];
                  if (vouchers.some((v: any) => (v.lines || []).some((l: any) => String(l.id) === rowId))) {
                    clientId = candidateId;
                    break;
                  }
                }
              }
            }
            if (!clientId || !prev[clientId]) return prev;

            // Keep the delta-sync raw cache (used by loadNormalizedClient
            // above) honest: a DELETE can never be discovered by a
            // `updated_at >= cursor` query, since the row is simply gone.
            // Evict it here, while we still have the channel open and know
            // which client it belonged to, so the next resync doesn't
            // resurrect it from the cache.
            if (eventType === 'DELETE' && rowId) {
              const deltaEntry = deltaSyncCache.get(clientId);
              deltaEntry?.rows.get(table)?.delete(rowId);
            }

            // Keep the persisted IndexedDB cache consistent with the
            // in-memory delta cache so a later cold-start hydrate doesn't
            // re-download this row or resurrect a deleted one.
            if (normalizedRealtimeTables.includes(table) && clientId) {
              applyCachedRowDelta(
                table, clientId,
                eventType === 'DELETE' ? 'delete' : 'put',
                row
              ).catch(() => {});
            }

            const current: any = prev[clientId];
            const next: any = { ...current };

            const replaceRow = (key: string, mapped: any) => {
              const list = Array.isArray(current[key]) ? current[key] : [];
              if (eventType === 'DELETE') {
                next[key] = list.filter((item: any) => String(item.id) !== rowId);
              } else {
                const index = list.findIndex((item: any) => String(item.id) === rowId);
                next[key] = index >= 0
                  ? list.map((item: any, i: number) => i === index ? mapped : item)
                  : [...list, mapped];
              }
            };

            if (table === 'purchases') {
              if (eventType === 'DELETE' || row.is_voided === true) {
                const list = Array.isArray(current.purchases) ? current.purchases : [];
                next.purchases = list.filter((item: any) => String(item.id) !== rowId);
                next.expenses = purchasesToExpenses(next.purchases || []);
              } else {
                const prevCreatedAt = current.purchases?.find((p: any) => String(p.id) === rowId)?.createdAt;
                replaceRow('purchases', mapPurchaseRow(row, prevCreatedAt, clientId));
                next.expenses = purchasesToExpenses(next.purchases || []);
              }
            } else if (table === 'sales') {
              if (eventType === 'DELETE' || row.is_voided === true) {
                const list = Array.isArray(current.sales) ? current.sales : [];
                next.sales = list.filter((item: any) => String(item.id) !== rowId);
              } else {
                replaceRow('sales', mapSaleRow(row));
              }
            } else if (table === 'coa_accounts') {
              replaceRow('accounts', eventType === 'DELETE' ? null : {
                ...(row.custom_values || {}),
                id: String(row.id), name: row.name, type: row.type, normalSide: row.normal_side, parentId: row.parent_id,
                hidden: !!row.hidden, openingBalance: isNominalAccountType(row.type) ? undefined : Number(row.opening_balance || 0)
              });
              if (Array.isArray(next.accounts)) {
                next.accounts = sortAccountsChronologically(next.accounts);
              }
            } else if (table === 'coa_columns') {
              replaceRow('coaColumns', eventType === 'DELETE' ? null : { id: String(row.id), name: row.name, isSystem: !!row.is_system });
            } else if (table === 'journal_columns') {
              const key = `${String(row.journal_type || '').toLowerCase()}Columns`;
              if (!row.journal_type) return prev;
              replaceRow(key, eventType === 'DELETE' ? null : {
                id: String(row.id), name: row.name, type: row.type, category: row.category, isSystem: !!row.is_system
              });
            } else if (table === 'journal_entries') {
              const key = `${String(row.journal_type || '').toLowerCase()}Entries`;
              if (!row.journal_type) return prev;
              replaceRow(key, eventType === 'DELETE' ? null : {
                id: String(row.id), values: row.values || {}, auto: !!row.auto, autoSource: row.auto_source
              });
            } else if (table === 'journal_vouchers') {
              if (eventType === 'DELETE' || row.is_voided === true) {
                replaceRow('journalVouchers', null);
              } else {
                const existingJv = (current.journalVouchers || []).find((v: any) => String(v.id) === rowId) as any;
                const existingLines = existingJv?.lines || [];
                const cachedRec = readRecurringMetaMap('jv', clientId)[rowId];
                const hasDbRec = row.is_recurring !== undefined && row.is_recurring !== null;
                const isRecurring = hasDbRec ? !!row.is_recurring : (existingJv?.isRecurring ?? !!cachedRec?.isRecurring);
                const recurrenceFrequency = row.recurrence_frequency || (isRecurring ? (existingJv?.recurrenceFrequency || cachedRec?.recurrenceFrequency) : undefined);
                const nextDate = (row.next_date ? rowDate(row.next_date) : undefined) || (isRecurring ? (existingJv?.nextDate || cachedRec?.nextDate) : undefined);
                const parentVoucherId = row.parent_voucher_id || existingJv?.parentVoucherId || cachedRec?.parentId || undefined;
                replaceRow('journalVouchers', {
                  id: String(row.id),
                  date: rowDate(row.date),
                  reference: row.reference || '',
                  memo: row.memo || '',
                  lines: existingLines,
                  ...(isRecurring ? { isRecurring: true, recurrenceFrequency, nextDate } : { isRecurring: false }),
                  ...(parentVoucherId ? { parentVoucherId } : {}),
                });
              }
            } else if (table === 'journal_voucher_lines') {
              if (!row.journal_voucher_id) return prev;
              const voucherId = String(row.journal_voucher_id);
              const vouchers = Array.isArray(current.journalVouchers) ? current.journalVouchers : [];
              next.journalVouchers = vouchers.map((voucher: any) => {
                if (String(voucher.id) !== voucherId) return voucher;
                const lines = Array.isArray(voucher.lines) ? voucher.lines : [];
                if (eventType === 'DELETE') {
                  return { ...voucher, lines: lines.filter((line: any) => String(line.id) !== rowId) };
                }
                const mapped = {
                  id: String(row.id), accountId: row.account_id || '', accountName: row.account_name || '',
                  debit: Number(row.debit || 0), credit: Number(row.credit || 0)
                };
                const index = lines.findIndex((line: any) => String(line.id) === rowId);
                return { ...voucher, lines: index >= 0 ? lines.map((line: any, i: number) => i === index ? mapped : line) : [...lines, mapped] };
              });
            }

            return { ...prev, [clientId]: next };
          });
        };

        clientsChannel = supabase.channel(`normalized-${dataOwnerId}`)
          .on('postgres_changes', {
            event: '*', schema: 'public', table: 'clients', filter: `user_id=eq.${dataOwnerId}`
          }, (payload) => {
            const clientId = String((payload.eventType === 'DELETE' ? payload.old : payload.new)?.id || '');
            if (!clientId) return;
            if (payload.eventType === 'DELETE') {
              setClients(prev => { const next = { ...prev }; delete next[clientId]; return next; });
            } else {
              // Client profile changes are tiny; refresh only the root row.
              void selectSingleClientRow(clientId, dataOwnerId)
                .then(({ data: row, error }) => {
                  if (error || !row) return;
                  const cachedFlags = readClientProfileFlags(clientId);
                  setClients(prev => {
                    const existing = prev[clientId];
                    if (!existing) return prev;
                    return { ...prev, [clientId]: {
                      ...existing, id: row.id, name: row.name || 'Client', tin: row.tin,
                      taxpayerClassification: row.taxpayer_classification, registeredName: row.registered_name,
                      lastName: row.last_name, firstName: row.first_name, middleName: row.middle_name, tradeName: row.trade_name,
                      substreet: row.substreet, street: row.street, barangay: row.barangay, district: row.district, city: row.city,
                      zipCode: row.zip_code, rdoCode: row.rdo_code, phone: row.phone, email: row.email, category: row.category,
                      hasMultipleBusinessLines: row.has_multiple_business_lines, accountingType: row.accounting_type,
                      fiscalMonthEnd: row.fiscal_month_end, coaFormat: row.coa_format,
                      industry: row.industry || cachedFlags?.industry || existing.industry || 'general-services',
                      defaultAdvanceAccountId: row.default_advance_account_id || undefined,
                      defaultAdvanceAccountTitle: row.default_advance_account_title || undefined,
                      vatRegistrationType: row.vat_registration_type || cachedFlags?.vatRegistrationType || existing.vatRegistrationType || 'vat',
                      taxpayerSubClassification: row.taxpayer_sub_classification || cachedFlags?.taxpayerSubClassification || existing.taxpayerSubClassification || undefined,
                      taxpayerTier: row.taxpayer_tier || cachedFlags?.taxpayerTier || existing.taxpayerTier || undefined,
                      incomeTaxRegime: row.income_tax_regime || cachedFlags?.incomeTaxRegime || existing.incomeTaxRegime || undefined,
                      deductionMethod: row.deduction_method || cachedFlags?.deductionMethod || existing.deductionMethod || undefined,
                      percentageTaxRate: row.percentage_tax_rate ?? cachedFlags?.percentageTaxRate ?? existing.percentageTaxRate ?? undefined,
                      additionalBirForms: Array.isArray(row.additional_bir_forms) ? row.additional_bir_forms : (cachedFlags?.additionalBirForms || existing.additionalBirForms || []),
                      hasEmployees: (row as Record<string, any>).has_employees ?? cachedFlags?.hasEmployees ?? existing.hasEmployees ?? true,
                      isTopWithholdingAgent: (row as Record<string, any>).is_top_withholding_agent ?? cachedFlags?.isTopWithholdingAgent ?? existing.isTopWithholdingAgent,
                      booksMode: ((row as Record<string, any>).books_mode || cachedFlags?.booksMode || existing.booksMode || 'loose-leaf') as Client['booksMode']
                    } as Client };
                  });
                });
            }
          });

        // Filter each child subscription to the clients this user currently has.
        // This prevents Realtime traffic from unrelated tenants while preserving
        // multi-client support. Previously this registered one subscription per
        // (client x table) pair, so a user with several clients was opening
        // dozens of filters on a single channel. Postgres Changes filters
        // support `in`, so register one subscription per table with all of the
        // user's client ids batched into a single filter instead.
        const ownedClientIds = Object.keys(cloudClients);
        if (ownedClientIds.length > 0) {
          const clientIdList = ownedClientIds.map(id => `"${id}"`).join(',');
          for (const table of normalizedRealtimeTables) {
            clientsChannel = clientsChannel.on('postgres_changes', {
              event: '*', schema: 'public', table, filter: `client_id=in.(${clientIdList})`
            }, (payload) => updateRealtimeClient(table, payload));
          }
        }
        clientsChannel.subscribe();
      } catch (error) {
        clearTimeout(timeout);
        if (isCancelled || isTimedOut) return;

        console.error('Sync error:', error);
        let msg = formatSupabaseError(error);

        if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('rls') || msg.includes('42501')) {
          msg = 'Permission denied. Please ensure your Supabase Row Level Security policies are deployed and you are authorized.';
        } else if (msg.toLowerCase().includes('fetch')) {
          msg = 'Service unavailable. Check your internet connection.';
        }

        setSyncError(msg);
        setIsSyncing(false);
        setIsReady(true); // Allow skipping to local mode
      }
    };

    const syncOwnerFlagsFromBiz = (biz: BusinessProfile) => {
      const oid = ownerClientId(dataOwnerId);
      setClients(prev => {
        const existing = prev[oid];
        if (!existing) return prev;
        return {
          ...prev,
          [oid]: {
            ...existing,
            hasEmployees: biz.hasEmployees ?? existing.hasEmployees ?? true,
            isTopWithholdingAgent: biz.isTopWithholdingAgent !== undefined ? biz.isTopWithholdingAgent : existing.isTopWithholdingAgent,
            additionalBirForms: Array.isArray(biz.additionalBirForms) ? biz.additionalBirForms : (existing.additionalBirForms || []),
          },
        };
      });
    };

    const initBizProfile = async () => {
      const { data, error } = await supabase
        .from('business_profiles')
        .select('data')
        .eq('user_id', dataOwnerId)
        .maybeSingle();

      if (isCancelled) return;
      if (error) {
        console.error('Failed to load business_profiles (keeping existing server row intact):', error);
        return;
      }
      if (data) {
        const biz = data.data as BusinessProfile;
        setBusinessProfile(biz);
        syncOwnerFlagsFromBiz(biz);
      } else {
        const defaultBiz = defaultBusinessProfile(
          (user.user_metadata?.full_name as string) || user.email?.split('@')[0] || 'My Business Organization'
        );
        defaultBiz.id = dataOwnerId;
        setBusinessProfile(defaultBiz);
        await supabase
          .from('business_profiles')
          .upsert({ user_id: dataOwnerId, data: defaultBiz, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
          .then(({ error: upsertErr }) => {
            if (upsertErr) console.error('Auto-syncing default business_profile doc failed:', upsertErr);
          });
      }

      if (isCancelled) return;
      bizChannel = supabase
        .channel(`biz-profile-${dataOwnerId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'business_profiles', filter: `user_id=eq.${dataOwnerId}` },
          (payload) => {
            if (payload.eventType !== 'DELETE') {
              const biz = (payload.new as any).data as BusinessProfile;
              setBusinessProfile(biz);
              syncOwnerFlagsFromBiz(biz);
            }
          }
        )
        .subscribe();
    };

    // One-time cache schema check. Deleted rows (e.g. a duplicate account
    // title) can never be discovered by the `updated_at >= cursor` delta
    // query, so a stale IndexedDB copy resurrects them on every refresh.
    // validateCacheSchema() wipes the local delta cache once on version bump,
    // forcing one clean full re-sync from the authoritative tables. It runs
    // in milliseconds, so awaiting it before initClients is safe.
    (async () => {
      try { await validateCacheSchema(); } catch { /* ignore cache validation errors */ }
      // initClients / initBizProfile are fire-and-forget; ensure a Supabase
      // rejection never leaves the data gate closed (would spin forever).
      Promise.resolve(initClients()).catch(() => { setIsReady(true); });
      Promise.resolve(initBizProfile()).catch(() => {});
    })();

    return () => {
      isCancelled = true;
      clearTimeout(timeout);
      if (clientsChannel) supabase.removeChannel(clientsChannel);
      if (bizChannel) supabase.removeChannel(bizChannel);
    };
    // dataOwnerId is included on purpose: for managed staff / team subusers the
    // owner id is resolved asynchronously by AuthContext (after userRole is
    // already set). Without it, this effect ran once under the staff's own
    // user id (empty clients + a default, incomplete business profile), which
    // both starved the workspace of the owner's data and fed the onboarding
    // redirect loop. Re-running when the owner id resolves loads the real data.
  }, [user?.id, dataOwnerId, accountReady]);

  // Sync Business Profile to the current user's owner client
  useEffect(() => {
    if (businessProfile && user && accountReady) {
      const ownerId = ownerClientId(dataOwnerId);
      const existing = clients[ownerId];

      // Staff may switch only among profiles explicitly granted to them. The
      // owner's business profile must already have passed the same server-side
      // client permission filter as every other profile; do not synthesize it
      // into the staff list or persist it when no grant exists.
      if (membership?.isSubuser && !existing) return;
      const expectedName = resolveProfileDisplayName(businessProfile);
      const expectedTin = businessProfile.tin || '';
      const expectedRegisteredName = businessProfile.registeredName || businessProfile.name;
      const needsSync =
        !existing ||
        existing.name !== expectedName ||
        existing.tin !== expectedTin ||
        existing.registeredName !== expectedRegisteredName;

      if (needsSync) {
        const matchingClient = buildMatchingClient(businessProfile, existing, ownerId);

        setClients((prev) => ({
          ...prev,
          [ownerId]: matchingClient,
        }));

        // NOTE: deliberately not defaulting currentClientId to ownerId here.
        // Picking the initial active client/profile is solely the job of the
        // dedicated restore effect above (which waits for the saved cloud
        // preference to load first). This effect also runs whenever
        // `clients` changes - including right after the app loads - so if it
        // *also* defaulted to ownerId whenever currentClientId was still
        // null, it would race the restore effect (both see the same stale
        // null value in the same commit) and unpredictably win, which is
        // what was causing the active client to keep getting reset back to
        // the business profile on every refresh.

        if (isReady) {
          const persist = existing
            ? persistClientProfileOnly(ownerId, matchingClient)
            : persistNormalizedClient(matchingClient, dataOwnerId, { initialCreate: true });
          persist.catch((error) => console.error('Auto-syncing owner client failed:', error));
        }
      }

      // Do not automatically delete a client merely because its name matches
      // the user's business profile. A real client can legitimately have the
      // same registered/trade name as the accountant's own business profile.
      // The owner profile is represented separately by ownerClientId(dataOwnerId);
      // deleting same-name client rows here previously caused legitimate
      // normalized client data (including purchases, COA, and journals) to be
      // removed from the tenancy root.
    }
  }, [businessProfile, clients, currentClientId, user, accountReady, membership?.isSubuser, dataOwnerId, isReady]);

  const updateClientState = (
    clientId: string,
    patchOrUpdater: Partial<Client> | ((prevClient: Client) => Partial<Client>)
  ) => {
    setClients(prev => {
      const curr = prev[clientId];
      if (!curr) return prev;
      const patch = typeof patchOrUpdater === 'function' ? patchOrUpdater(curr) : patchOrUpdater;
      return {
        ...prev,
        [clientId]: { ...curr, ...patch } as Client,
      };
    });
  };

  const resolveJournalArgs = (args: any[]) => {
    if (typeof args[0] === 'string' && ['CRJ', 'CDJ', 'PJ', 'SJ', 'GJ'].includes(args[0])) {
      return { clientId: currentClientId, journalType: args[0], payload: args[1] };
    }
    return { clientId: args[0] as string, journalType: args[1] as string, payload: args[2] };
  };

  const journalEntryRow = (clientId: string, journalType: string, entry: any) => {
    const values = entry?.values || {};
    const numberValues = Object.values(values).map(v => Number(String(v ?? '').replace(/,/g, ''))).filter(v => Number.isFinite(v));
    const debit = Number.isFinite(Number(values.debit)) ? Number(values.debit) : undefined;
    const credit = Number.isFinite(Number(values.credit)) ? Number(values.credit) : undefined;
    const totalDebit = debit ?? numberValues.reduce((sum, value) => sum + value, 0);
    const dateValue = values.date || values.entry_date || values.transaction_date || null;
    const description = values.particulars || values.description || values.memo || '';
    return {
      id: String(entry.id),
      client_id: clientId,
      journal_type: journalType,
      values,
      auto: !!entry.auto,
      auto_source: entry.autoSource || null,
      entry_date: dateValue || null,
      description: String(description || ''),
      total_debit: debit ?? null,
      total_credit: credit ?? null,
    };
  };

  const uploadSaleAttachment = async (clientId: string, saleId: string, attachment: any) => {
    if (!attachment?.data) return attachment?.storagePath || null;
    const safeName = String(attachment.name || 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${clientId}/sales/${saleId}/${safeName}`;
    const data = String(attachment.data);
    let blob: Blob;
    if (attachment.encoding === 'gzip') {
      blob = new Blob([base64ToUint8Array(data)], { type: 'application/gzip' });
    } else {
      const comma = data.indexOf(',');
      const encoded = comma >= 0 ? data.slice(comma + 1) : data;
      blob = new Blob([base64ToUint8Array(encoded)], { type: attachment.type || 'application/octet-stream' });
    }
    const { error } = await supabase.storage.from('client-files').upload(storagePath, blob, {
      contentType: attachment.encoding === 'gzip' ? 'application/gzip' : (attachment.type || 'application/octet-stream'),
      upsert: true,
    });
    if (error) throw error;
    return storagePath;
  };

  const assertWorkspaceTransactionWriteAllowed = (targetClientId: string, isNewRecord: boolean) => {
    const ent = getEntitlements();
    if (!isWorkspaceWritable(ent, clients, targetClientId, dataOwnerId, userRole, isAdmin)) {
      const limit = getWorkspaceLimit(ent, userRole, isAdmin) ?? 1;
      const msg = `This client workspace is read-only under your current plan (${limit} active workspace${limit === 1 ? '' : 's'} included). Upgrade to a Practice plan in Plan & Billing to edit additional client workspaces.`;
      toast.error(msg);
      navigate('/plan-billing');
      throw new Error(msg);
    }
    if (isNewRecord && isFreeTierOnly(ent, isAdmin)) {
      const usedThisMonth = countMonthlyRecordedTransactions(clients, dataOwnerId);
      if (usedThisMonth >= FREE_TIER_MONTHLY_TX_LIMIT) {
        const msg = `Free Core limit reached (${FREE_TIER_MONTHLY_TX_LIMIT} transactions/month across Income & Purchases). Upgrade in Plan & Billing for unlimited recording.`;
        toast.error(msg);
        navigate('/plan-billing');
        throw new Error(msg);
      }
    }
  };

  const saveSale = async (id: string, sale: any) => {
    if (!user || !currentClientId) return;
    const existingSale = (clients[currentClientId]?.sales || []).find((s: any) => String(s.id) === String(id));
    assertWorkspaceTransactionWriteAllowed(currentClientId, !existingSale);
    const previousStoragePath = existingSale?.attachment?.storagePath || sale?._previousAttachmentStoragePath || null;
    let storagePath = sale?.attachment?.storagePath || null;
    if (sale?.attachment?.data) {
      storagePath = await uploadSaleAttachment(currentClientId, id, sale.attachment);
    }
    if (previousStoragePath && previousStoragePath !== storagePath) {
      const { error: cleanupError } = await supabase.storage.from('client-files').remove([previousStoragePath]);
      if (cleanupError) console.warn('Previous income attachment cleanup failed', cleanupError);
    }

    const row = {
      id: String(id), client_id: currentClientId, dat_month_year: sale.datMonthYear || null,
      date: sale.date || null, ref: sale.ref || null, payment_type: sale.paymentType || null,
      buyer_tin: sale.buyerTin || null, buyer_name: sale.buyerName || null,
      buyer_address: sale.buyerAddress || null, vat_type: sale.vatType || null,
      amount: Number(sale.amount || 0), net_of_vat: Number(sale.netOfVat || 0),
      output_tax: Number(sale.outputTax || 0), income_type: sale.incomeType || null,
      description: sale.desc || null,
      exempt_amount: Number(sale.exemptAmount || 0), zero_rated_amount: Number(sale.zeroRatedAmount || 0),
      withholding_option: sale.withholdingOption || null, atc_code: sale.atcCode || null,
      wht_rate: sale.whtRate ?? null, wht_amount: Number(sale.whtAmount || 0),
      attachment_name: sale.attachment?.name || null,
      attachment_type: sale.attachment?.type || null,
      attachment_original_type: sale.attachment?.originalType || sale.attachment?.type || null,
      attachment_size: sale.attachment?.size || null,
      attachment_original_size: sale.attachment?.originalSize || sale.attachment?.size || null,
      attachment_compression: sale.attachment?.encoding === 'gzip' ? 'gzip' : (sale.attachment?.compression || null),
      attachment_storage_path: storagePath,
      ...(sale.taxRegimeBucket ? { tax_regime_bucket: sale.taxRegimeBucket } : {}),
    } as Record<string, any>;
    await withOfflineQueue('sales', currentClientId, 'put', row, async () => {
      let { error } = await supabase.from('sales').upsert(row, { onConflict: 'id' });
      if (error && row.tax_regime_bucket !== undefined && isMissingOptionalTableOrColumn(error)) {
        const { tax_regime_bucket: _omit, ...fallbackRow } = row;
        ({ error } = await supabase.from('sales').upsert(fallbackRow, { onConflict: 'id' }));
      }
      if (error) throw error;
    });
    invalidateQueries('sales', currentClientId).catch(() => {});
    await recordNormalizedMutation('sales', currentClientId, 'put', row);

    // Phase 2 BIR Annex B: verify & post balanced double-entry GL batch at the PostgreSQL layer
    const saleCoaAccounts = getCoaAccounts(clients[currentClientId]);
    const saleGlLines = buildDbGlLinesForSale(sale, saleCoaAccounts);
    if (saleGlLines.length >= 2) {
      await postBalancedGlBatchToDb(supabase, {
        clientId: currentClientId,
        sourceType: 'sale',
        sourceId: String(id),
        postingDate: String(row.date || getLocalTodayIso()),
        reference: String(sale.ref || id),
        memo: String(sale.desc || sale.buyerName || 'Sale'),
        lines: saleGlLines,
      });
    }

    // AUTO-ADD CUSTOMER TO TIN LIBRARY (mirrors supplier auto-add in savePurchase).
    try {
      const tinRaw = String(sale.buyerTin || sale.buyer_tin || '').trim();
      const name = String(sale.buyerName || sale.buyer_name || '').trim();
      if (tinRaw && name) {
        const normalizedTin = tinRaw.replace(/\D/g, '');
        const customerEntry = { id: `tin_customer_${normalizedTin}`, tin: tinRaw, name, address: sale.buyerAddress || sale.buyer_address || '' };
        await saveTinEntry(customerEntry, 'customer');
      }
    } catch (e) {
      console.warn('Customer TIN library auto-add skipped:', e);
    }

    const hydrated = {
      ...sale,
      createdAt: existingSale?.createdAt || sale?.createdAt || new Date().toISOString(),
      attachment: sale.attachment ? { ...sale.attachment, storagePath, data: undefined } : undefined,
    };
    logAudit({
      clientId: currentClientId,
      userEmail: user.email || 'user',
      action: existingSale ? 'UPDATE_SALE' : 'CREATE_SALE',
      entity: 'sales',
      entityId: String(id),
      beforeData: existingSale ? { date: existingSale.date, ref: existingSale.ref, amount: existingSale.amount, vatType: existingSale.vatType } : null,
      afterData: { date: sale.date, ref: sale.ref, amount: sale.amount, vatType: sale.vatType, buyerName: sale.buyerName },
      details: `${existingSale ? 'Updated' : 'Recorded'} sale ${sale.ref || id} (₱${Number(sale.amount || 0).toFixed(2)})`,
    });
    updateClientState(currentClientId, (prevClient) => ({
      sales: [...(prevClient.sales || []).filter((x: any) => String(x.id) !== String(id)), hydrated],
    }));
  };

  const saveSalesBatch = async (
    sales: any[],
    options?: {
      chunkSize?: number;
      postToGl?: boolean;
      sheetLabel?: string;
      shouldStop?: () => boolean;
      onProgress?: (done: number, total: number) => void;
    }
  ): Promise<{ inserted: number; glPosted: number; glSkipped: number }> => {
    if (!user || !currentClientId || !Array.isArray(sales) || sales.length === 0) {
      return { inserted: 0, glPosted: 0, glSkipped: 0 };
    }
    assertWorkspaceTransactionWriteAllowed(currentClientId, true);

    const chunkSize = Math.max(25, Math.min(500, options?.chunkSize ?? 200));
    const postToGl = options?.postToGl !== false;
    const saleCoaAccounts = postToGl ? getCoaAccounts(clients[currentClientId]) : [];
    const createdAtIso = new Date().toISOString();

    let inserted = 0;
    let glPosted = 0;
    let glSkipped = 0;
    let glRpcUnavailable = false;
    const insertedHydrated: any[] = [];
    // Columns auto-stripped if a target Supabase instance hasn't applied optional sales migrations yet
    const droppedOptionalCols = new Set<string>();
    const optionalSalesCols = new Set<string>([
      'exempt_amount',
      'zero_rated_amount',
      'withholding_option',
      'atc_code',
      'wht_rate',
      'wht_amount',
    ]);

    const extractMissingColumn = (err: any): string | null => {
      const msg = String(err?.message || err?.details || err?.hint || '');
      // PostgREST PGRST204: "Could not find the 'exempt_amount' column of 'sales' in the schema cache"
      const m1 = msg.match(/Could not find the ['"]([^'"]+)['"] column/i);
      if (m1?.[1]) return m1[1];
      // PostgreSQL 42703: column "exempt_amount" of relation "sales" does not exist
      const m2 = msg.match(/column ["']?([a-zA-Z0-9_]+)["']?(?: of relation ["']?sales["']?)? does not exist/i);
      if (m2?.[1]) return m2[1];
      return null;
    };

    for (let i = 0; i < sales.length; i += chunkSize) {
      if (options?.shouldStop?.()) break;
      const chunk = sales.slice(i, i + chunkSize);

      // Deduplicate by id within the chunk to prevent Postgres 21000 ON CONFLICT errors
      const seenChunkIds = new Set<string>();
      const uniqueChunk = chunk.filter((sale: any) => {
        const sid = String(sale.id);
        if (seenChunkIds.has(sid)) return false;
        seenChunkIds.add(sid);
        return true;
      });

      const buildDbRows = () =>
        uniqueChunk.map((sale: any) => {
          const row: Record<string, any> = {
            id: String(sale.id),
            client_id: currentClientId,
            dat_month_year: sale.datMonthYear || null,
            date: sale.date || null,
            ref: sale.ref || null,
            payment_type: sale.paymentType || null,
            buyer_tin: sale.buyerTin || null,
            buyer_name: sale.buyerName || null,
            buyer_address: sale.buyerAddress || null,
            vat_type: sale.vatType || null,
            amount: Number(sale.amount || 0),
            net_of_vat: Number(sale.netOfVat || 0),
            output_tax: Number(sale.outputTax || 0),
            income_type: sale.incomeType || null,
            description: sale.desc || null,
            exempt_amount: Number(sale.exemptAmount || 0),
            zero_rated_amount: Number(sale.zeroRatedAmount || 0),
            withholding_option: sale.withholdingOption || null,
            atc_code: sale.atcCode || null,
            wht_rate: sale.whtRate ?? null,
            wht_amount: Number(sale.whtAmount || 0),
          };
          for (const col of droppedOptionalCols) {
            delete row[col];
          }
          return row;
        });

      let upsertError: any = null;
      for (let attempt = 0; attempt <= optionalSalesCols.size + 1; attempt++) {
        const dbRows = buildDbRows();
        const { error } = await supabase
          .from('sales')
          .upsert(dbRows, { onConflict: 'id', ignoreDuplicates: true });
        if (!error) {
          upsertError = null;
          break;
        }
        const missingCol = extractMissingColumn(error);
        if (missingCol && optionalSalesCols.has(missingCol) && !droppedOptionalCols.has(missingCol)) {
          console.warn(`[saveSalesBatch] Column "${missingCol}" not found in public.sales — omitting and retrying chunk.`);
          droppedOptionalCols.add(missingCol);
          upsertError = error;
          continue;
        }
        upsertError = error;
        break;
      }
      if (upsertError) throw upsertError;

      // Phase 2 BIR Annex B: post balanced GL entries in controlled parallel batches
      if (postToGl && !glRpcUnavailable) {
        const glConcurrency = 15;
        for (let g = 0; g < uniqueChunk.length; g += glConcurrency) {
          if (glRpcUnavailable) break;
          const sub = uniqueChunk.slice(g, g + glConcurrency);
          const results = await Promise.allSettled(
            sub.map(async (sale: any) => {
              const saleGlLines = buildDbGlLinesForSale(sale, saleCoaAccounts);
              if (saleGlLines.length < 2) return { batchId: null, skipped: true, emptyLines: true };
              return postBalancedGlBatchToDb(supabase, {
                clientId: currentClientId,
                sourceType: 'sale',
                sourceId: String(sale.id),
                postingDate: String(sale.date || getLocalTodayIso()),
                reference: String(sale.ref || sale.id),
                memo: String(sale.desc || sale.buyerName || 'Sale'),
                lines: saleGlLines,
              });
            })
          );
          for (const res of results) {
            if (res.status === 'fulfilled') {
              if (res.value?.skipped) {
                glSkipped++;
                if (res.value.batchId === null && !(res.value as any).emptyLines) glRpcUnavailable = true;
              } else {
                glPosted++;
              }
            } else {
              glSkipped++;
            }
          }
        }
      }

      for (const sale of uniqueChunk) {
        insertedHydrated.push({
          ...sale,
          createdAt: sale?.createdAt || createdAtIso,
        });
      }
      inserted += uniqueChunk.length;
      options?.onProgress?.(inserted, sales.length);
    }

    if (insertedHydrated.length > 0) {
      invalidateQueries('sales', currentClientId).catch(() => {});
      const insertedIds = new Set(insertedHydrated.map((x: any) => String(x.id)));
      const existingSales = (clients[currentClientId]?.sales || []).filter(
        (x: any) => !insertedIds.has(String(x.id))
      );
      updateClientState(currentClientId, { sales: [...existingSales, ...insertedHydrated] });

      const batchTotal = insertedHydrated.reduce((s: number, x: any) => s + Number(x.amount || 0), 0);
      logAudit({
        clientId: currentClientId,
        userEmail: user.email || 'user',
        action: 'CREATE_SALE',
        entity: 'sales',
        entityId: `batch_${Date.now()}`,
        beforeData: null,
        afterData: {
          count: insertedHydrated.length,
          totalAmount: Math.round(batchTotal * 100) / 100,
          source: options?.sheetLabel || 'Excel Bulk Import',
        },
        details: `Bulk imported ${insertedHydrated.length} sales (${options?.sheetLabel || 'Excel'}) totaling ₱${batchTotal.toFixed(2)}`,
      });
    }

    return { inserted, glPosted, glSkipped };
  };

  const isMissingVoidRpc = (err: any) =>
    err?.code === '42883' || String(err?.message || '').includes('Could not find the function');

  const autoCorrectedSalesClientsRef = useRef<Set<string>>(new Set());

  const autoCorrectSalesIncomeCategories = async (options?: {
    clientId?: string;
    silent?: boolean;
  }): Promise<{ scanned: number; updated: number; glUpdated: number }> => {
    const cid = options?.clientId || currentClientId;
    if (!user || !cid) return { scanned: 0, updated: 0, glUpdated: 0 };
    const clientObj = clients[cid];
    if (!clientObj) return { scanned: 0, updated: 0, glUpdated: 0 };

    const revenueAccounts = getRevenueCoaAccounts(clientObj);
    if (revenueAccounts.length === 0) {
      if (!options?.silent) {
        toast.warning('No active Revenue / Income accounts found in Chart of Accounts.');
      }
      return { scanned: 0, updated: 0, glUpdated: 0 };
    }

    // Fetch all sales rows for this client in pages of 1000 so large books are fully covered
    const allDbRows: Array<{ id: string; income_type: string | null; description: string | null; vat_type: string | null }> = [];
    let from = 0;
    const pageSize = 1000;
    while (true) {
      const { data, error } = await supabase
        .from('sales')
        .select('id, income_type, description, vat_type')
        .eq('client_id', cid)
        .range(from, from + pageSize - 1);
      if (error) {
        if (!options?.silent) toast.error(`Could not scan posted sales: ${error.message}`);
        return { scanned: allDbRows.length, updated: 0, glUpdated: 0 };
      }
      if (!data || data.length === 0) break;
      for (const r of data as any[]) {
        allDbRows.push({
          id: String(r.id),
          income_type: r.income_type ?? null,
          description: r.description ?? null,
          vat_type: r.vat_type ?? null,
        });
      }
      if (data.length < pageSize) break;
      from += pageSize;
    }

    // Group rows whose income_type does not match an active COA revenue account title
    const groupsMap = new Map<string, { income_type: string; account_id: string | null; ids: string[] }>();
    const idToNewTitle = new Map<string, string>();

    for (const row of allDbRows) {
      const resolved = resolveCoaIncomeCategory(row, revenueAccounts);
      if (!resolved.changed || !resolved.accountTitle) continue;
      const key = `${resolved.accountId || ''}::${resolved.accountTitle}`;
      let grp = groupsMap.get(key);
      if (!grp) {
        grp = { income_type: resolved.accountTitle, account_id: resolved.accountId, ids: [] };
        groupsMap.set(key, grp);
      }
      grp.ids.push(row.id);
      idToNewTitle.set(row.id, resolved.accountTitle);
    }

    if (idToNewTitle.size === 0) {
      if (!options?.silent) {
        showToast(`All ${allDbRows.length.toLocaleString()} posted income record(s) already match your Chart of Accounts.`);
      }
      return { scanned: allDbRows.length, updated: 0, glUpdated: 0 };
    }

    let updatedSales = 0;
    let updatedGl = 0;
    let useDirectFallback = false;

    // 1. Try BIR-safe SECURITY DEFINER RPC in chunks of 500 IDs
    for (const grp of groupsMap.values()) {
      for (let i = 0; i < grp.ids.length; i += 500) {
        const idChunk = grp.ids.slice(i, i + 500);
        if (!useDirectFallback) {
          const { data: rpcRes, error: rpcErr } = await supabase.rpc('auto_correct_sales_coa_categories', {
            p_client_id: cid,
            p_groups: [{ income_type: grp.income_type, account_id: grp.account_id, ids: idChunk }],
          });
          if (!rpcErr) {
            updatedSales += Number((rpcRes as any)?.updated_sales ?? idChunk.length);
            updatedGl += Number((rpcRes as any)?.updated_gl_lines ?? 0);
            continue;
          }
          const errCode = String((rpcErr as any)?.code || '');
          const errMsg = String((rpcErr as any)?.message || '');
          if (errCode === '42883' || errCode === 'PGRST202' || /could not find the function/i.test(errMsg)) {
            useDirectFallback = true;
          } else {
            if (!options?.silent) toast.error(`Auto-correct failed: ${errMsg || 'RPC error'}`);
            throw rpcErr;
          }
        }

        // 2. Direct chunked fallback if RPC migration hasn't been run yet
        const { error: updErr } = await supabase
          .from('sales')
          .update({ income_type: grp.income_type })
          .eq('client_id', cid)
          .in('id', idChunk);
        if (updErr) {
          const msg = String((updErr as any)?.message || '');
          if (!options?.silent) {
            if (/immutable|cannot be modified/i.test(msg)) {
              toast.error('Run scripts/sales_coa_category_autocorrect.sql in Supabase SQL Editor to auto-correct posted sales categories.');
            } else {
              toast.error(`Auto-correct failed: ${msg}`);
            }
          }
          throw updErr;
        }
        updatedSales += idChunk.length;
      }
    }

    // Update in-memory client sales & invalidate cached queries
    if (updatedSales > 0) {
      invalidateQueries('sales', cid).catch(() => {});
      const nextSales = (clients[cid]?.sales || []).map((sale: any) => {
        const mapped = idToNewTitle.get(String(sale.id));
        return mapped ? { ...sale, incomeType: mapped } : sale;
      });
      updateClientState(cid, { sales: nextSales });
      if (!options?.silent) {
        showToast(
          `Auto-corrected ${updatedSales.toLocaleString()} posted income record(s) to match Chart of Accounts` +
            (updatedGl > 0 ? ` (${updatedGl.toLocaleString()} GL line(s) synced)` : '') + '.'
        );
      }
    }

    return { scanned: allDbRows.length, updated: updatedSales, glUpdated: updatedGl };
  };

  // Automatically normalize any legacy/non-COA posted income categories once per client session
  useEffect(() => {
    if (!user || !isReady || !currentClientId) return;
    if (autoCorrectedSalesClientsRef.current.has(currentClientId)) return;
    const clientObj = clients[currentClientId];
    if (!clientObj) return;
    const revAccounts = getRevenueCoaAccounts(clientObj);
    if (revAccounts.length === 0) return;

    autoCorrectedSalesClientsRef.current.add(currentClientId);
    autoCorrectSalesIncomeCategories({ clientId: currentClientId, silent: true }).catch((err) => {
      console.warn('[COA Auto-Correct] Skipped background income category sync:', err);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, isReady, currentClientId]);

  const deleteSale = async (id: string, reason?: string) => {
    if (!user || !currentClientId) return;
    const existing = (clients[currentClientId]?.sales || []).find((s: any) => String(s.id) === String(id));
    const voidReason = String(reason || '').trim() || 'Voided from workspace';
    // BIR Annex B: prefer database-enforced soft-void + immutable audit trail; fall back only if migration not yet applied.
    const { error: voidError } = await supabase.rpc('void_posted_record', {
      p_table: 'sales',
      p_client_id: currentClientId,
      p_record_id: String(id),
      p_reason: voidReason,
    });
    if (voidError) {
      if (!isMissingVoidRpc(voidError)) throw voidError;
      let storagePath = existing?.attachment?.storagePath || null;
      if (!storagePath) {
        const { data: existingRow } = await supabase.from('sales').select('attachment_storage_path').eq('client_id', currentClientId).eq('id', String(id)).maybeSingle();
        storagePath = existingRow?.attachment_storage_path || null;
      }
      const { error } = await supabase.from('sales').delete().eq('client_id', currentClientId).eq('id', String(id));
      if (error) throw error;
      if (storagePath) {
        const { error: storageError } = await supabase.storage.from('client-files').remove([storagePath]);
        if (storageError) console.warn('Income attachment cleanup failed', storageError);
      }
      logAudit({
        clientId: currentClientId,
        userEmail: user.email || 'user',
        action: 'VOID_SALE',
        entity: 'sales',
        entityId: String(id),
        beforeData: existing ? { date: existing.date, ref: existing.ref, amount: existing.amount } : null,
        details: `Removed sale ${existing?.ref || id}`,
      });
    }
    await recordNormalizedMutation('sales', currentClientId, 'delete', { id: String(id) });
    invalidateQueries('sales', currentClientId).catch(() => {});
    updateClientState(currentClientId, {
      sales: (clients[currentClientId]?.sales || []).filter((s: any) => String(s.id) !== String(id)),
    });
  };

  const saveCoaColumns = async (columns: any[]) => {
    if (!user || !currentClientId) return;
    const rows = columns.map(c => ({ id: String(c.id), client_id: currentClientId, name: c.name || '', is_system: !!c.isSystem }));
    const { data: existing, error: readError } = await supabase.from('coa_columns').select('id').eq('client_id', currentClientId);
    if (readError) throw readError;
    const keep = new Set(rows.map(r => r.id));
    const stale = (existing || []).map((r: any) => String(r.id)).filter(id => !keep.has(id));
    for (const part of chunk(rows, 100)) {
      const { error } = await supabase.from('coa_columns').upsert(part, { onConflict: 'client_id,id' });
      if (error) throw error;
    }
    for (const part of chunk(stale, 100)) {
      const { error } = await supabase.from('coa_columns').delete().eq('client_id', currentClientId).in('id', part);
      if (error) throw error;
    }
    try {
      const cacheEntry = deltaSyncCache.get(currentClientId);
      if (cacheEntry) {
        cacheEntry.rows.set('coa_columns', new Map(rows.map((row: any) => [String(row.id), row])));
      }
      await Promise.all([
        ...stale.map((id: string) => applyCachedRowDelta('coa_columns', currentClientId, 'delete', { id })),
        ...rows.map((row: any) => applyCachedRowDelta('coa_columns', currentClientId, 'put', row)),
      ]);
      if (stale.length) await clearCachedCursor(currentClientId);
    } catch (cacheError) {
      console.warn('Failed to update cached COA columns', cacheError);
    }
    updateClientState(currentClientId, { coaColumns: columns });
    void broadcastInvalidate(currentClientId, ['coa_columns']);
  };

  const saveCoaAccounts = async (accounts: any[], format?: 'numeric' | 'alphanumeric') => {
    if (!user || !currentClientId) {
      throw new Error('Not signed in or no client selected — please sign in and try again.');
    }
    const rawRows = accounts.map(a => {
      const { id, name, type, normalSide, parentId, hidden, openingBalance, ...custom } = a;
      return { id: String(id), client_id: currentClientId, name: name || '', type: type || '', normal_side: normalSide || null, parent_id: parentId ? String(parentId) : null, hidden: !!hidden, opening_balance: Number(openingBalance || 0), custom_values: custom };
    });
    const keep = new Set(rawRows.map(r => r.id));
    const rows = rawRows.map(r => ({
      ...r,
      parent_id: r.parent_id && r.parent_id !== r.id && keep.has(r.parent_id) ? r.parent_id : null,
    }));
    const { data: existing, error: readError } = await supabase.from('coa_accounts').select('id').eq('client_id', currentClientId);
    if (readError) throw readError;
    const stale = (existing || []).map((r: any) => String(r.id)).filter(id => !keep.has(id));
    // Pass 1: upsert all rows with parent_id = null so every parent exists and no kept row points to a stale parent.
    for (const part of chunk(rows.map(r => ({ ...r, parent_id: null })), 100)) {
      const { error } = await supabase.from('coa_accounts').upsert(part, { onConflict: 'client_id,id' });
      if (error) throw error;
    }
    // Pass 2: restore valid parent_id links now that all parent rows exist.
    const rowsWithParent = rows.filter(r => r.parent_id);
    for (const part of chunk(rowsWithParent, 100)) {
      const { error } = await supabase.from('coa_accounts').upsert(part, { onConflict: 'client_id,id' });
      if (error) throw error;
    }
    // Pass 3: clear parent_id on stale rows before deleting so coa_accounts_parent_fk cannot be violated.
    for (const part of chunk(stale, 100)) {
      const { error } = await supabase
        .from('coa_accounts')
        .update({ parent_id: null })
        .eq('client_id', currentClientId)
        .in('id', part);
      if (error) throw error;
    }
    for (const part of chunk(stale, 100)) {
      const { error } = await supabase
        .from('coa_accounts')
        .delete()
        .eq('client_id', currentClientId)
        .in('id', part);
      if (error) throw error;
    }

    // COA saves replace the client's complete account set. The normalized
    // loader uses a delta cache, and a DELETE is not discoverable by an
    // updated_at query. If Realtime is delayed/disabled, a deleted account
    // can therefore survive in the cache and come back after refresh.
    // Keep both cache layers in sync with the authoritative replacement.
    try {
      const cacheEntry = deltaSyncCache.get(currentClientId);
      if (cacheEntry) {
        cacheEntry.rows.set(
          'coa_accounts',
          new Map(rows.map((row: any) => [String(row.id), row]))
        );
      }

      // IndexedDB is hydrated on a cold refresh. Explicitly remove stale
      // account rows and write the replacement set so deleted COA entries
      // cannot be resurrected from the browser cache.
      await Promise.all([
        ...stale.map((id: string) =>
          applyCachedRowDelta('coa_accounts', currentClientId, 'delete', { id })
        ),
        ...rows.map((row: any) =>
          applyCachedRowDelta('coa_accounts', currentClientId, 'put', row)
        ),
      ]);

      // If any account was actually removed, drop this client's watermark so
      // the next refresh performs a full re-sync instead of trusting the delta
      // cache. A DELETE has no `updated_at`, so a `gte(cursor)` query can never
      // confirm the removal — resetting the cursor is the only bulletproof way
      // to keep a deleted title from resurrecting from IndexedDB.
      if (stale.length) {
        await clearCachedCursor(currentClientId);
      }
    } catch (cacheError) {
      // Cache maintenance is best-effort; the Supabase write above already
      // succeeded and the in-memory UI state can still be updated safely.
      console.warn('Failed to update cached Chart of Accounts', cacheError);
    }

    if (format) {
      const { error } = await supabase.from('clients').update({ coa_format: format }).eq('id', currentClientId).eq('user_id', dataOwnerId);
      if (error) throw error;
    }
    updateClientState(currentClientId, { accounts: sortAccountsChronologically(accounts), ...(format ? { coaFormat: format } : {}) });
    void broadcastInvalidate(currentClientId, ['coa_accounts']);
  };

  const saveJournalColumn = async (...args: any[]) => {
    if (!user) return;
    const { clientId, journalType, payload } = resolveJournalArgs(args);
    if (!clientId || !journalType || !payload) return;
    const row = { id: String(payload.id), client_id: clientId, journal_type: journalType, name: payload.name || '', type: payload.type || 'text', category: payload.category || 'None', is_system: !!payload.isSystem };
    const { error } = await supabase.from('journal_columns').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    await recordNormalizedMutation('journal_columns', clientId, 'put', row);
    const key = `${String(journalType).toLowerCase()}Columns`;
    const existing = ((clients[clientId] as any)?.[key] || []).filter((c: any) => String(c.id) !== String(payload.id));
    updateClientState(clientId, { [key]: [...existing, payload] } as any);
  };

  const saveJournalColumns = async (...args: any[]) => {
    if (!user) return;
    let clientId: string | null;
    let journalType: string;
    let columns: any[];
    if (typeof args[0] === 'string' && ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0])) {
      clientId = currentClientId;
      journalType = args[0];
      columns = args[1] || [];
    } else {
      clientId = args[0];
      journalType = args[1];
      columns = args[2] || [];
    }
    if (!clientId) return;
    const rows = columns.map(c => ({ id: String(c.id), client_id: clientId, journal_type: journalType, name: c.name || '', type: c.type || 'text', category: c.category || 'None', is_system: !!c.isSystem }));
    const { data: existing, error: readError } = await supabase.from('journal_columns').select('id').eq('client_id', clientId).eq('journal_type', journalType);
    if (readError) throw readError;
    const keep = new Set(rows.map(r => r.id));
    const stale = (existing || []).map((r: any) => String(r.id)).filter(id => !keep.has(id));
    if (rows.length) { const { error } = await supabase.from('journal_columns').upsert(rows, { onConflict: 'id' }); if (error) throw error; }
    if (stale.length) { const { error } = await supabase.from('journal_columns').delete().eq('client_id', clientId).eq('journal_type', journalType).in('id', stale); if (error) throw error; }
    updateClientState(clientId, { [`${String(journalType).toLowerCase()}Columns`]: columns } as any);
  };

  const saveJournalEntry = async (...args: any[]) => {
    if (!user) return;
    const { clientId, journalType, payload } = resolveJournalArgs(args);
    if (!clientId || !journalType || !payload) return;
    const row = journalEntryRow(clientId, journalType, payload);
    const { error } = await supabase.from('journal_entries').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    await recordNormalizedMutation('journal_entries', clientId, 'put', row);
    const key = `${String(journalType).toLowerCase()}Entries`;
    const existing = ((clients[clientId] as any)?.[key] || []).filter((e: any) => String(e.id) !== String(payload.id));
    updateClientState(clientId, { [key]: [...existing, payload] } as any);
  };

  const saveJournalEntries = async (...args: any[]) => {
    if (!user) return;
    let clientId: string | null;
    let journalType: string;
    let entries: any[];
    if (typeof args[0] === 'string' && ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0])) {
      clientId = currentClientId;
      journalType = args[0];
      entries = args[1] || [];
    } else {
      clientId = args[0];
      journalType = args[1];
      entries = args[2] || [];
    }
    if (!clientId) return;
    const rows = entries.map(e => journalEntryRow(clientId!, journalType, e));
    if (rows.length) { const { error } = await supabase.from('journal_entries').upsert(rows, { onConflict: 'id' }); if (error) throw error; }
    const existingEntries = ((clients[clientId] as any)?.[`${String(journalType).toLowerCase()}Entries`] || []);
    const keep = new Set(entries.map(e => String(e.id)));
    const stale = existingEntries.filter((e: any) => !keep.has(String(e.id)) && !e.auto).map((e: any) => String(e.id));
    if (stale.length) { const { error } = await supabase.from('journal_entries').delete().eq('client_id', clientId).eq('journal_type', journalType).in('id', stale); if (error) throw error; }
    updateClientState(clientId, { [`${String(journalType).toLowerCase()}Entries`]: entries } as any);
  };

  const deleteJournalColumn = async (...args: any[]) => {
    if (!user) return;
    const clientId = ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0]) ? currentClientId : args[0];
    const journalType = ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0]) ? args[0] : args[1];
    const id = ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0]) ? args[1] : args[2];
    if (!clientId || !journalType || !id) return;
    const { error } = await supabase.from('journal_columns').delete().eq('client_id', clientId).eq('journal_type', journalType).eq('id', String(id));
    if (error) throw error;
    await recordNormalizedMutation('journal_columns', clientId, 'delete', { id: String(id) });
    const key = `${String(journalType).toLowerCase()}Columns`;
    updateClientState(clientId, { [key]: (((clients[clientId] as any)?.[key] || []).filter((c: any) => String(c.id) !== String(id))) } as any);
  };

  const deleteJournalEntry = async (...args: any[]) => {
    if (!user) return;
    const clientId = ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0]) ? currentClientId : args[0];
    const journalType = ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0]) ? args[0] : args[1];
    const id = ['CRJ', 'CDJ', 'PJ', 'GJ', 'SJ'].includes(args[0]) ? args[1] : args[2];
    if (!clientId || !journalType || !id) return;
    const { error } = await supabase.from('journal_entries').delete().eq('client_id', clientId).eq('journal_type', journalType).eq('id', String(id));
    if (error) throw error;
    await recordNormalizedMutation('journal_entries', clientId, 'delete', { id: String(id) });
    const key = `${String(journalType).toLowerCase()}Entries`;
    updateClientState(clientId, { [key]: (((clients[clientId] as any)?.[key] || []).filter((e: any) => String(e.id) !== String(id))) } as any);
  };

  /**
   * Checks whether a journal voucher represents a cash payment.
   * A cash payment voucher is one where any line credits a Cash account
   * (account name contains "Cash", e.g. "Cash on Hand", "Cash in Bank").
   * Cash payments belong in the Cash Disbursements Journal, not the General Journal.
   */
  const isCashPaymentVoucher = (voucher: any): boolean => {
    const lines = voucher.lines || [];
    return lines.some((line: any) => {
      const accountName = (line.accountName || line.account_name || '').toLowerCase();
      const isCashAccount = accountName.includes('cash');
      const isCredit = Number(line.credit || 0) > 0;
      return isCashAccount && isCredit;
    });
  };

  const saveJournalVoucher = async (clientId: string, voucher: any, gjEntries: any[] = []) => {
    if (!user || !clientId) return;

    // CASH PAYMENT vouchers should NOT be recorded in the General Journal.
    // Always clear any previously persisted GJ entries for this voucher before
    // upserting updated GJ rows so Loose-Leaf edits never leave duplicate/stale lines.
    const isCashPayment = isCashPaymentVoucher(voucher);
    const effectiveGjEntries = isCashPayment ? [] : gjEntries;
    const { error: clearGjError } = await supabase
      .from('journal_entries')
      .delete()
      .eq('client_id', clientId)
      .eq('journal_type', 'GJ')
      .eq('auto_source', `journal_voucher:${voucher.id}`);
    if (clearGjError) throw clearGjError;

    const isRecurring = Boolean(voucher.isRecurring);
    const recurrenceFrequency = isRecurring ? (voucher.recurrenceFrequency || 'Monthly') : null;
    const nextDate = isRecurring ? (voucher.nextDate || null) : null;
    const parentVoucherId = voucher.parentVoucherId ? String(voucher.parentVoucherId) : null;
    writeRecurringMeta('jv', clientId, String(voucher.id), isRecurring || parentVoucherId ? {
      isRecurring,
      recurrenceFrequency: (recurrenceFrequency || undefined) as any,
      nextDate: nextDate || undefined,
      parentId: parentVoucherId || undefined,
    } : null);

    const baseVoucherRow = { id: String(voucher.id), client_id: clientId, date: voucher.date || null, reference: voucher.reference || null, memo: voucher.memo || null };
    const fullVoucherRow = unsupportedRecurringTables.has('journal_vouchers')
      ? baseVoucherRow
      : { ...baseVoucherRow, is_recurring: isRecurring, recurrence_frequency: recurrenceFrequency, next_date: nextDate, parent_voucher_id: parentVoucherId };
    let { error: voucherError } = await supabase.from('journal_vouchers').upsert(fullVoucherRow, { onConflict: 'id' });
    if (voucherError && !unsupportedRecurringTables.has('journal_vouchers') && isMissingRecurringColError(voucherError)) {
      unsupportedRecurringTables.add('journal_vouchers');
      const retry = await supabase.from('journal_vouchers').upsert(baseVoucherRow, { onConflict: 'id' });
      voucherError = retry.error;
    }
    if (voucherError) throw voucherError;
    const lineRows = (voucher.lines || []).map((l: any) => ({ id: String(l.id), client_id: clientId, journal_voucher_id: String(voucher.id), account_id: l.accountId || null, account_name: l.accountName || null, debit: Number(l.debit || 0), credit: Number(l.credit || 0) }));
    const { data: oldLines, error: oldLinesError } = await supabase.from('journal_voucher_lines').select('id').eq('client_id', clientId).eq('journal_voucher_id', String(voucher.id));
    if (oldLinesError) throw oldLinesError;
    if (lineRows.length) { const { error } = await supabase.from('journal_voucher_lines').upsert(lineRows, { onConflict: 'id' }); if (error) throw error; }
    const keep = new Set(lineRows.map((l: any) => l.id));
    const stale = (oldLines || []).map((l: any) => String(l.id)).filter((id: string) => !keep.has(id));
    if (stale.length) { const { error } = await supabase.from('journal_voucher_lines').delete().eq('client_id', clientId).in('id', stale); if (error) throw error; }
    // Phase 2 BIR Annex B: enforce balanced double-entry GL batch at the PostgreSQL layer
    const jvGlLines = buildDbGlLinesForJournalVoucher(voucher, getCoaAccounts(clients[clientId]));
    if (jvGlLines.length >= 2) {
      await postBalancedGlBatchToDb(supabase, {
        clientId,
        sourceType: 'journal_voucher',
        sourceId: String(voucher.id),
        postingDate: String(voucher.date || getLocalTodayIso()),
        reference: String(voucher.reference || voucher.id),
        memo: String(voucher.memo || 'Journal Voucher'),
        lines: jvGlLines,
      });
    }
    if (effectiveGjEntries.length) {
      const gjRows = effectiveGjEntries.map(e => ({ ...journalEntryRow(clientId, 'GJ', e), auto: true, auto_source: `journal_voucher:${voucher.id}` }));
      const { error } = await supabase.from('journal_entries').upsert(gjRows, { onConflict: 'id' });
      if (error) throw error;
    }
    await recordNormalizedMutation('journal_vouchers', clientId, 'put', fullVoucherRow);
    void broadcastInvalidate(clientId, ['journal_vouchers', 'journal_voucher_lines', 'journal_entries']);
    invalidateQueries('journal_vouchers', clientId).catch(() => {});
    updateClientState(clientId, (prevClient) => {
      const vouchers = [...((prevClient.journalVouchers || []) as any[]).filter(v => String(v.id) !== String(voucher.id)), voucher];
      const gjExisting = (prevClient.gjEntries || []) as any[];
      // Replace all GJ entries linked to this voucher in client state cleanly on every save/edit
      const withoutThisVoucherGj = gjExisting.filter(e => e.autoSource !== `journal_voucher:${voucher.id}`);
      const nextGj = isCashPayment
        ? withoutThisVoucherGj
        : [...withoutThisVoucherGj, ...effectiveGjEntries.map(e => ({ ...e, auto: true, autoSource: `journal_voucher:${voucher.id}` }))];
      return { journalVouchers: vouchers, gjEntries: nextGj };
    });
  };

  const deleteJournalVoucher = async (clientId: string, voucherId: string, reason?: string) => {
    if (!user || !clientId) return;
    const voidReason = String(reason || '').trim() || 'Voided journal voucher';
    const { error: voidError } = await supabase.rpc('void_posted_record', {
      p_table: 'journal_vouchers',
      p_client_id: clientId,
      p_record_id: String(voucherId),
      p_reason: voidReason,
    });
    if (voidError) {
      if (!isMissingVoidRpc(voidError)) throw voidError;
      const { error } = await supabase.from('journal_vouchers').delete().eq('client_id', clientId).eq('id', String(voucherId));
      if (error) throw error;
    }
    const { error: gjError } = await supabase.from('journal_entries').delete().eq('client_id', clientId).eq('journal_type', 'GJ').eq('auto_source', `journal_voucher:${voucherId}`);
    if (gjError) throw gjError;
    await recordNormalizedMutation('journal_vouchers', clientId, 'delete', { id: String(voucherId) });
    void broadcastInvalidate(clientId, ['journal_vouchers', 'journal_voucher_lines', 'journal_entries']);
    invalidateQueries('journal_vouchers', clientId).catch(() => {});
    updateClientState(clientId, (prevClient) => ({
      journalVouchers: ((prevClient.journalVouchers || []) as any[]).filter(v => String(v.id) !== String(voucherId)),
      gjEntries: ((prevClient.gjEntries || []) as any[]).filter(e => e.autoSource !== `journal_voucher:${voucherId}`),
    }));
  };

  const saveInventoryColumn = async (column: any) => {
    if (!user || !currentClientId) return;
    const row = { id: String(column.id), client_id: currentClientId, label: column.label || '' };
    const { error } = await supabase.from('inventory_columns').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    void broadcastInvalidate(currentClientId, ['inventory_columns']);
    updateClientState(currentClientId, (prevClient) => ({
      inventoryColumns: [...((prevClient.inventoryColumns || []) as any[]).filter(c => String(c.id) !== String(column.id)), column],
    }));
  };

  const deleteInventoryColumn = async (columnId: string) => {
    if (!user || !currentClientId) return;
    const { error } = await supabase.from('inventory_columns').delete().eq('client_id', currentClientId).eq('id', String(columnId));
    if (error) throw error;
    void broadcastInvalidate(currentClientId, ['inventory_columns']);
    updateClientState(currentClientId, (prevClient) => ({
      inventoryColumns: ((prevClient.inventoryColumns || []) as any[]).filter(c => String(c.id) !== String(columnId)),
    }));
  };

  const saveInventoryItem = async (item: any) => {
    if (!user || !currentClientId) return;
    const row = { id: String(item.id), client_id: currentClientId, code: item.code || '', name: item.name || '', sku: item.sku || null, description: item.description || null, category: item.category || '', unit_of_measure: item.unitOfMeasure || '', cost_price: Number(item.costPrice || 0), selling_price: Number(item.sellingPrice || 0), stock_level: Number(item.stockLevel || 0), reorder_point: Number(item.reorderPoint || 0), location: item.location || null, custom_fields: item.customFields || {} };
    const { error } = await supabase.from('inventory_items').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    void broadcastInvalidate(currentClientId, ['inventory_items']);
    updateClientState(currentClientId, (prevClient) => ({
      inventoryItems: [...((prevClient.inventoryItems || []) as any[]).filter(i => String(i.id) !== String(item.id)), item],
    }));
  };

  const deleteInventoryItem = async (itemId: string) => {
    if (!user || !currentClientId) return;
    const { error } = await supabase.from('inventory_items').delete().eq('client_id', currentClientId).eq('id', String(itemId));
    if (error) throw error;
    updateClientState(currentClientId, { inventoryItems: ((clients[currentClientId]?.inventoryItems || []) as any[]).filter(i => String(i.id) !== String(itemId)), inventoryMovements: ((clients[currentClientId]?.inventoryMovements || []) as any[]).filter(m => String(m.itemId) !== String(itemId)) });
  };

  const saveInventoryMovement = async (movement: any) => {
    if (!user || !currentClientId) return;
    const row = { id: String(movement.id), client_id: currentClientId, item_id: movement.itemId || null, item_name: movement.itemName || null, item_code: movement.itemCode || null, date: movement.date || null, type: movement.type || null, qty: Number(movement.qty || 0), unit_cost: Number(movement.unitCost || 0), total_value: Number(movement.totalValue || 0), reference: movement.reference || null, notes: movement.notes || null };
    const { error } = await supabase.from('inventory_movements').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    const next = [...((clients[currentClientId]?.inventoryMovements || []) as any[]).filter(m => String(m.id) !== String(movement.id)), movement];
    updateClientState(currentClientId, { inventoryMovements: next });
  };

  const saveTinEntry = async (entry: any, partyType: 'customer' | 'supplier') => {
    if (!user || !currentClientId) return;
    const baseRow = {
      id: String(entry.id),
      client_id: currentClientId,
      tin: String(entry.tin || ''),
      name: String(entry.name || '').trim(),
      address: entry.address || null,
      party_type: partyType,
    };
    const fullRow = {
      ...baseRow,
      client_code: entry.clientId ? String(entry.clientId).trim() : null,
      trade_name: entry.tradeName ? String(entry.tradeName).trim() : null,
    };
    let { error } = await supabase.from('tin_entries').upsert(fullRow, { onConflict: 'id' });
    if (error && isMissingOptionalTableOrColumn(error)) {
      ({ error } = await supabase.from('tin_entries').upsert(baseRow, { onConflict: 'id' }));
    }
    if (error) throw error;
    const key = partyType === 'customer' ? 'customers' : 'suppliers';
    const lib = clients[currentClientId]?.tinLibrary || { customers: [], suppliers: [] };
    const next = { ...lib, [key]: [...((lib as any)[key] || []).filter((x: any) => String(x.id) !== String(entry.id)), entry] };
    updateClientState(currentClientId, { tinLibrary: next as any });
  };

  const saveTinEntriesBatch = async (entries: any[], partyType: 'customer' | 'supplier') => {
    if (!user || !currentClientId || !entries.length) return;
    const baseRows = entries.map((entry) => ({
      id: String(entry.id),
      client_id: currentClientId,
      tin: String(entry.tin || ''),
      name: String(entry.name || '').trim(),
      address: entry.address || null,
      party_type: partyType,
    }));
    const fullRows = entries.map((entry, idx) => ({
      ...baseRows[idx],
      client_code: entry.clientId ? String(entry.clientId).trim() : null,
      trade_name: entry.tradeName ? String(entry.tradeName).trim() : null,
    }));
    let useBaseOnly = false;
    const BATCH_SIZE = 100;
    for (let i = 0; i < fullRows.length; i += BATCH_SIZE) {
      const slice = useBaseOnly ? baseRows.slice(i, i + BATCH_SIZE) : fullRows.slice(i, i + BATCH_SIZE);
      let { error } = await supabase.from('tin_entries').upsert(slice, { onConflict: 'id' });
      if (!useBaseOnly && error && isMissingOptionalTableOrColumn(error)) {
        useBaseOnly = true;
        ({ error } = await supabase.from('tin_entries').upsert(baseRows.slice(i, i + BATCH_SIZE), { onConflict: 'id' }));
      }
      if (error) throw error;
    }
    const key = partyType === 'customer' ? 'customers' : 'suppliers';
    const lib = clients[currentClientId]?.tinLibrary || { customers: [], suppliers: [] };
    const incomingIds = new Set(entries.map((e) => String(e.id)));
    const existingKept = ((lib as any)[key] || []).filter((x: any) => !incomingIds.has(String(x.id)));
    updateClientState(currentClientId, { tinLibrary: { ...lib, [key]: [...existingKept, ...entries] } as any });
  };

  const deleteTinEntry = async (id: string, partyType: 'customer' | 'supplier') => {
    if (!user || !currentClientId) return;
    const { error } = await supabase.from('tin_entries').delete().eq('client_id', currentClientId).eq('id', String(id)).eq('party_type', partyType);
    if (error) throw error;
    const key = partyType === 'customer' ? 'customers' : 'suppliers';
    const lib = clients[currentClientId]?.tinLibrary || { customers: [], suppliers: [] };
    updateClientState(currentClientId, { tinLibrary: { ...lib, [key]: ((lib as any)[key] || []).filter((x: any) => String(x.id) !== String(id)) } as any });
  };

  const saveBillingInvoice = async (id: string, invoice: any) => {
    if (!user || !currentClientId) return;
    const safeDate = (val: any): string | null => {
      const s = String(val || '').trim().slice(0, 10);
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return null;
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      const maxD = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      return `${m[1]}-${m[2]}-${String(Math.min(d, maxD)).padStart(2, '0')}`;
    };
    const coreRow = {
      id: String(id),
      client_id: currentClientId,
      date: safeDate(invoice.date),
      due_date: safeDate(invoice.dueDate),
      invoice_no: String(invoice.invoiceNo || ''),
      customer_tin: invoice.customerTin || null,
      customer_name: invoice.customerName || null,
      customer_address: invoice.customerAddress || null,
      vat_type: invoice.vatType || null,
      amount: Number(invoice.amount || 0),
      net_of_vat: Number(invoice.netOfVat || 0),
      output_tax: Number(invoice.outputTax || 0),
      description: invoice.description || null,
      status: invoice.status || 'Outstanding',
      payment_type: invoice.paymentType || null,
      date_paid: safeDate(invoice.datePaid),
      is_recurring: !!invoice.isRecurring,
      recurrence_frequency: invoice.recurrenceFrequency || null,
      next_billing_date: safeDate(invoice.nextBillingDate),
      parent_invoice_id: invoice.parentInvoiceId || null,
    };
    const row = {
      ...coreRow,
      customer_email: invoice.customerEmail || null,
      line_items: Array.isArray(invoice.lineItems) ? invoice.lineItems : [],
      discount_percent: Number(invoice.discountPercent || 0),
      template_id: invoice.templateId || null,
    };
    const fullRow = {
      ...row,
      amount_paid: Number(invoice.amountPaid || 0),
      payments: Array.isArray(invoice.payments) ? invoice.payments : [],
      customer_classification: invoice.customerClassification || 'regular',
      sc_pwd_id_no: invoice.scPwdIdNo || null,
      sc_pwd_name: invoice.scPwdName || null,
      sc_pwd_discount: Number(invoice.scPwdDiscount || 0),
    };
    const isStatusCheckError = (err: any) =>
      err?.code === '23514' || /billing_invoices_status_check/i.test(String(err?.message || err?.details || ''));
    const upsertWithStatusFallback = async (payload: Record<string, any>) => {
      let res = await supabase.from('billing_invoices').upsert(payload, { onConflict: 'id' });
      if (res.error && isStatusCheckError(res.error) && payload.status === 'Partial') {
        writeBillingPartialCache(String(id), invoice);
        res = await supabase.from('billing_invoices').upsert({ ...payload, status: 'Outstanding' }, { onConflict: 'id' });
      }
      return res;
    };
    let { error } = await upsertWithStatusFallback(fullRow);
    if (error && (isMissingBillingPartialColumn(error) || isMissingOptionalTableOrColumn(error))) {
      writeBillingPartialCache(String(id), invoice);
      ({ error } = await upsertWithStatusFallback(row));
      if (error && isMissingOptionalTableOrColumn(error)) {
        ({ error } = await upsertWithStatusFallback(coreRow));
      }
    }
    if (error) throw error;
    const prevInv = ((clients[currentClientId]?.billingInvoices || []) as any[]).find(i => String(i.id) === String(id));
    logAudit({
      clientId: currentClientId,
      userEmail: user.email || 'user',
      action: prevInv ? 'UPDATE_BILLING_INVOICE' : 'CREATE_BILLING_INVOICE',
      entity: 'billing_invoices',
      entityId: String(id),
      beforeData: prevInv ? { invoiceNo: prevInv.invoiceNo, amount: prevInv.amount, status: prevInv.status } : null,
      afterData: { invoiceNo: invoice.invoiceNo, amount: invoice.amount, status: invoice.status, customerName: invoice.customerName },
      details: `${prevInv ? 'Updated' : 'Issued'} invoice ${invoice.invoiceNo || id} (₱${Number(invoice.amount || 0).toFixed(2)})`,
    });
    const next = [...((clients[currentClientId]?.billingInvoices || []) as any[]).filter(i => String(i.id) !== String(id)), invoice];
    updateClientState(currentClientId, { billingInvoices: next });
  };

  const deleteBillingInvoice = async (id: string, reason?: string) => {
    if (!user || !currentClientId) return;
    const prevInv = ((clients[currentClientId]?.billingInvoices || []) as any[]).find(i => String(i.id) === String(id));
    const voidReason = String(reason || '').trim() || 'Voided billing invoice';
    const { error: voidError } = await supabase.rpc('void_posted_record', {
      p_table: 'billing_invoices',
      p_client_id: currentClientId,
      p_record_id: String(id),
      p_reason: voidReason,
    });
    if (voidError) {
      if (!isMissingVoidRpc(voidError)) throw voidError;
      const { error } = await supabase.from('billing_invoices').delete().eq('client_id', currentClientId).eq('id', String(id));
      if (error) throw error;
      logAudit({
        clientId: currentClientId,
        userEmail: user.email || 'user',
        action: 'VOID_BILLING_INVOICE',
        entity: 'billing_invoices',
        entityId: String(id),
        beforeData: prevInv ? { invoiceNo: prevInv.invoiceNo, amount: prevInv.amount, status: prevInv.status } : null,
        details: `Removed billing invoice ${prevInv?.invoiceNo || id}`,
      });
    }
    void broadcastInvalidate(currentClientId, ['billing_invoices']);
    invalidateQueries('billing_invoices', currentClientId).catch(() => {});
    updateClientState(currentClientId, { billingInvoices: ((clients[currentClientId]?.billingInvoices || []) as any[]).filter(i => String(i.id) !== String(id)) });
  };

  const saveDebitCreditMemo = async (id: string, memo: any) => {
    if (!user || !currentClientId) return;
    const isDebit = String(memo.type || '').trim().toLowerCase() === 'debit';
    const normalizedType = isDebit ? 'debit' : 'credit';
    const baseRow = {
      id: String(id),
      client_id: currentClientId,
      type: normalizedType,
      invoice_id: memo.invoiceId || '',
      invoice_number: memo.invoiceNumber || '',
      supplier_name: memo.supplierName || memo.customerName || '',
      date: memo.date || getLocalTodayIso(),
      amount: Number(memo.amount || 0),
      reason: memo.reason || '',
    };
    const fullRow = {
      ...baseRow,
      memo_no: memo.memoNo || null,
      party_type: memo.partyType === 'supplier' ? 'supplier' : 'customer',
      customer_name: memo.customerName || memo.supplierName || null,
      customer_tin: memo.customerTin || null,
      customer_address: memo.customerAddress || null,
      vat_type: memo.vatType || 'VATable',
      net_of_vat: Number(memo.netOfVat || 0),
      vat_amount: Number(memo.vatAmount || 0),
    };
    let { error } = await supabase.from('debit_credit_memos').upsert(fullRow, { onConflict: 'id' });
    if (error && isMissingOptionalTableOrColumn(error)) {
      ({ error } = await supabase.from('debit_credit_memos').upsert(baseRow, { onConflict: 'id' }));
    }
    if (error) throw error;

    // Phase 2 BIR Annex B: post balanced double-entry GL batch for Credit/Debit Memo
    const normalizedMemo = { ...memo, id: String(id), type: normalizedType };
    const memoCoaAccounts = getCoaAccounts(clients[currentClientId]);
    const memoGlLines = buildDbGlLinesForDebitCreditMemo(normalizedMemo, memoCoaAccounts);
    if (memoGlLines.length >= 2) {
      await postBalancedGlBatchToDb(supabase, {
        clientId: currentClientId,
        sourceType: isDebit ? 'debit_memo' : 'credit_memo',
        sourceId: String(id),
        postingDate: String(baseRow.date),
        reference: String(memo.memoNo || memo.invoiceNumber || id),
        memo: String(memo.reason || `${isDebit ? 'Debit' : 'Credit'} Memo`),
        lines: memoGlLines,
      });
    }

    logAudit({
      clientId: currentClientId,
      userEmail: user.email || 'user',
      action: isDebit ? 'SAVE_DEBIT_MEMO' : 'SAVE_CREDIT_MEMO',
      entity: 'debit_credit_memos',
      entityId: String(id),
      afterData: { memoNo: memo.memoNo, invoiceNumber: memo.invoiceNumber, amount: memo.amount, type: normalizedType },
      details: `Issued ${isDebit ? 'Debit' : 'Credit'} Memo ${memo.memoNo || id} for ${memo.invoiceNumber || 'N/A'} (₱${Number(memo.amount || 0).toFixed(2)})`,
    });
    void broadcastInvalidate(currentClientId, ['debit_credit_memos']);
    invalidateQueries('debit_credit_memos', currentClientId).catch(() => {});
    updateClientState(currentClientId, (prevClient) => ({
      debitCreditMemos: [...((prevClient.debitCreditMemos || []) as any[]).filter(m => String(m.id) !== String(id)), normalizedMemo],
    }));
  };

  const deleteDebitCreditMemo = async (id: string, reason?: string) => {
    if (!user || !currentClientId) return;
    const voidReason = String(reason || '').trim() || 'Voided by user';
    const voidedAt = new Date().toISOString();

    // BIR Annex B compliance: soft-void posted Credit/Debit Memos instead of hard DELETE.
    const { error: rpcErr } = await supabase.rpc('void_posted_record', {
      p_table: 'debit_credit_memos',
      p_client_id: currentClientId,
      p_record_id: String(id),
      p_reason: voidReason,
    });

    if (rpcErr) {
      if (isMissingVoidRpc(rpcErr) || String(rpcErr.message || '').includes('Unsupported table')) {
        const { error: updErr } = await supabase
          .from('debit_credit_memos')
          .update({
            is_voided: true,
            voided_at: voidedAt,
            voided_by: user.id,
            void_reason: voidReason,
            status: 'Voided',
          })
          .eq('client_id', currentClientId)
          .eq('id', String(id));
        if (updErr) throw updErr;
      } else {
        throw rpcErr;
      }
    }

    logAudit({
      userEmail: user.email || 'unknown',
      action: 'void_debit_credit_memo',
      entity: 'debit_credit_memos',
      entityId: String(id),
      clientId: currentClientId,
      afterData: { is_voided: true, void_reason: voidReason, status: 'Voided' },
      details: `Voided Credit/Debit Memo #${id}: ${voidReason}`,
    });

    void broadcastInvalidate(currentClientId, ['debit_credit_memos']);
    invalidateQueries('debit_credit_memos', currentClientId).catch(() => {});
    updateClientState(currentClientId, (prevClient) => ({
      debitCreditMemos: ((prevClient.debitCreditMemos || []) as any[]).map(m =>
        String(m.id) === String(id)
          ? { ...m, isVoided: true, is_voided: true, voidedAt, voidReason, status: 'Voided' }
          : m
      ),
    }));
  };

  const persistClientProfileOnly = async (id: string, clientData: Client) => {
    const row = {
      id, user_id: dataOwnerId, name: clientData.name || 'Client',
      tin: clientData.tin || null, taxpayer_classification: clientData.taxpayerClassification || null,
      registered_name: clientData.registeredName || null, last_name: clientData.lastName || null,
      first_name: clientData.firstName || null, middle_name: clientData.middleName || null, trade_name: clientData.tradeName || null,
      substreet: clientData.substreet || null, street: clientData.street || null, barangay: clientData.barangay || null,
      district: clientData.district || null, city: clientData.city || null, zip_code: clientData.zipCode || null,
      rdo_code: clientData.rdoCode || null, phone: clientData.phone || null, email: clientData.email || null,
      category: clientData.category || 'private', has_multiple_business_lines: !!clientData.hasMultipleBusinessLines,
      accounting_type: clientData.accountingType || 'Calendar', fiscal_month_end: clientData.fiscalMonthEnd || 12,
      coa_format: clientData.coaFormat || 'numeric', industry: clientData.industry || 'general-services',
      default_advance_account_id: clientData.defaultAdvanceAccountId || null,
      default_advance_account_title: clientData.defaultAdvanceAccountTitle || null,
      vat_registration_type: clientData.vatRegistrationType || null,
      taxpayer_sub_classification: clientData.taxpayerSubClassification || null,
      taxpayer_tier: clientData.taxpayerTier || null,
      income_tax_regime: clientData.incomeTaxRegime || null,
      deduction_method: clientData.deductionMethod || null,
      percentage_tax_rate: clientData.percentageTaxRate ?? null,
      additional_bir_forms: clientData.additionalBirForms || [],
      has_employees: clientData.hasEmployees ?? true,
      is_top_withholding_agent: clientData.isTopWithholdingAgent ?? null,
      books_mode: clientData.booksMode || 'loose-leaf',
      updated_at: new Date().toISOString(),
    };
    const { error } = await updateClientParentRow(id, row);
    if (error) throw error;
    clearNormalizedClientCache(id);
  };

  const saveClient = async (id: string, clientData: Client) => {
    if (!user) return;

    const previousClient = clients[id];
    const resolvedIndustry = normalizeIndustry(clientData.industry || previousClient?.industry || DEFAULT_INDUSTRY);
    const resolvedCoaFormat = (clientData.coaFormat || previousClient?.coaFormat) === 'alphanumeric' ? 'alphanumeric' : 'numeric';
    const rawAccounts = clientData.accounts?.length
      ? clientData.accounts
      : (!previousClient
          ? getDefaultAccountsForIndustry(resolvedIndustry, resolvedCoaFormat, {
              taxpayerClassification: clientData.taxpayerClassification,
              vatRegistrationType: clientData.vatRegistrationType,
            })
          : previousClient.accounts);

    const baseClient = {
      ...clientData,
      id,
      userId: dataOwnerId,
      industry: resolvedIndustry,
      coaFormat: resolvedCoaFormat,
      accounts: rawAccounts?.length ? sortAccountsChronologically(rawAccounts) : rawAccounts,
    } as Client;

    const updatedClient: Client = {
      ...baseClient,
      plData: buildSeededPlData(baseClient, { existing: clientData.plData ?? previousClient?.plData }),
      bsData: buildSeededBsData(baseClient, { existing: clientData.bsData ?? previousClient?.bsData }),
    };

    try {
      // Persist first. Do not advertise a successful save or leave a local-only
      // client visible when Supabase rejected the write (for example because
      // the account's RLS policy is not yet deployed).
      if (previousClient) {
        // Profile edits should never reconcile child tables from the browser's
        // aggregate. Only the new-client path writes the initial child set.
        await persistClientProfileOnly(id, updatedClient);
        if (
          updatedClient.plData &&
          JSON.stringify(updatedClient.plData.layout) !== JSON.stringify(previousClient.plData?.layout)
        ) {
          const { error: snapError } = await supabase.from('financial_report_snapshots').upsert(
            {
              id: `${id}:pl`,
              client_id: id,
              report_type: 'P&L',
              period_key: updatedClient.plData.period || 'current',
              data: updatedClient.plData,
            },
            { onConflict: 'id' }
          );
          if (snapError) throw snapError;
        }
        if (
          updatedClient.bsData &&
          JSON.stringify(updatedClient.bsData.layout) !== JSON.stringify(previousClient.bsData?.layout)
        ) {
          const { error: bsSnapError } = await supabase.from('financial_report_snapshots').upsert(
            {
              id: `${id}:bs`,
              client_id: id,
              report_type: 'Balance Sheet',
              period_key: updatedClient.bsData.asOfDate || 'current',
              data: updatedClient.bsData,
            },
            { onConflict: 'id' }
          );
          if (bsSnapError) throw bsSnapError;
        }
      } else {
        await persistNormalizedClient(updatedClient, dataOwnerId, { initialCreate: true });
      }
      setClients((prev) => ({ ...prev, [id]: updatedClient }));
      showToast('Client saved');
    } catch (error) {
      console.error('Normalized client save failed:', error);
      if (previousClient) {
        setClients((prev) => ({ ...prev, [id]: previousClient }));
      } else {
        setClients((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        // Keep the existing selection untouched; a failed new client is removed
        // from the client map and will no longer be shown as a valid client.
      }
      await handleSupabaseError(error, OperationType.UPDATE, `normalized-client/${id}`);
      throw error;
    }
  };

  // Client Profiles uses this explicit name. Keep saveClient as the public
  // compatibility API while exposing the profile-specific alias so the UI and
  // provider contract cannot drift apart.
  const saveClientProfile = async (id: string, clientData: Client) => {
    await saveClient(id, clientData);
  };

  const uploadPurchaseAttachment = async (clientId: string, purchaseId: string, attachment: any) => {
    if (!attachment?.data) return attachment?.storagePath || null;
    const safeName = String(attachment.name || 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${clientId}/purchases/${purchaseId}/${safeName}`;
    let blob: Blob;
    const data = String(attachment.data);
    if (attachment.encoding === 'gzip') {
      blob = new Blob([base64ToUint8Array(data)], { type: 'application/gzip' });
    } else {
      const comma = data.indexOf(',');
      const encoded = comma >= 0 ? data.slice(comma + 1) : data;
      blob = new Blob([base64ToUint8Array(encoded)], { type: attachment.type || 'application/octet-stream' });
    }
    const { error } = await supabase.storage.from('client-files').upload(storagePath, blob, {
      contentType: attachment.encoding === 'gzip' ? 'application/gzip' : (attachment.type || 'application/octet-stream'),
      upsert: true,
    });
    if (error) throw error;
    return storagePath;
  };

  const savePurchase = async (id: string, purchase: any) => {
    if (!user || !currentClientId) return;
    const existingPurchase = (clients[currentClientId]?.purchases || []).find((p:any) => String(p.id) === String(id));
    assertWorkspaceTransactionWriteAllowed(currentClientId, !existingPurchase);
    const previousStoragePath = existingPurchase?.attachment?.storagePath || null;
    let storagePath = purchase?.attachment?.storagePath || null;
    if (purchase?.attachment?.data) {
      storagePath = await uploadPurchaseAttachment(currentClientId, id, purchase.attachment);
    }
    if (previousStoragePath && previousStoragePath !== storagePath) {
      const { error: cleanupError } = await supabase.storage.from('client-files').remove([previousStoragePath]);
      if (cleanupError) console.warn('Previous purchase attachment cleanup failed', cleanupError);
    }
    const row = {
      id: String(id), client_id: currentClientId,
      dat_month_year: purchase.datMonthYear || existingPurchase?.datMonthYear || null,
      date: (() => { const raw = String(purchase.date || ''); const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? `${m[3]}-${m[1].padStart(2,'0')}-${m[2].padStart(2,'0')}` : (raw || null); })(),
      payment_method: purchase.paymentMethod || '', check_number: purchase.checkNumber || null,
      bank_name: purchase.bankName || null, invoice_no: purchase.invoiceNo || null,
      supplier_name: purchase.supplierName || '', supplier_address: purchase.supplierAddress || null,
      supplier_tin: purchase.supplierTin || null, amount: Number(purchase.amount || 0),
      vat_type: purchase.vatType || null,
      account_title: purchase.accountTitle || null, transaction_details: purchase.transactionDetails || null,
      input_tax: Number(purchase.inputTax || 0), exempt_amount: Number(purchase.exemptAmount || 0), zero_rated_amount: Number(purchase.zeroRatedAmount || 0), attachment_name: purchase.attachment?.name || null,
      attachment_type: purchase.attachment?.type || null, attachment_original_type: purchase.attachment?.originalType || purchase.attachment?.type || null,
      attachment_size: purchase.attachment?.size ?? existingPurchase?.attachment?.size ?? null,
      attachment_original_size: purchase.attachment?.originalSize ?? purchase.attachment?.size ?? existingPurchase?.attachment?.originalSize ?? null,
      attachment_compression: purchase.attachment?.encoding === 'gzip' ? 'gzip' : (purchase.attachment?.compression || null),
      attachment_storage_path: storagePath, withholding_option: purchase.withholdingOption || null,
      atc_code: purchase.atcCode || null, wht_rate: purchase.whtRate ?? null, wht_amount: purchase.whtAmount ?? null,
    } as Record<string, any>;
    const resolvedTaxBucket = purchase.taxRegimeBucket ?? existingPurchase?.taxRegimeBucket;
    if (resolvedTaxBucket) {
      row.tax_regime_bucket = resolvedTaxBucket;
    }
    const resolvedEntrySource = purchase.entrySource ?? existingPurchase?.entrySource;
    if (resolvedEntrySource !== undefined) {
      row.entry_source = resolvedEntrySource || null;
    }
    // Per-account breakdown (Payment for + additional accounts). Only written when
    // the purchase is split across accounts, or to clear a previously saved split,
    // so ordinary single-account saves never touch the payment_entries column.
    const splitEntries = purchase._clearSplit ? null : (purchase.paymentEntries ?? purchase.otherPaymentEntries);
    if (Array.isArray(splitEntries) && splitEntries.length > 1) {
      row.payment_entries = splitEntries.map((e: any) => ({ accountTitle: String(e.accountTitle || ''), amount: Number(e.amount) || 0 }));
    } else if (purchase._clearSplit || (Array.isArray(existingPurchase?.paymentEntries) && existingPurchase.paymentEntries.length > 1)) {
      row.payment_entries = null;
    }
    const pIsRecurring = Boolean(purchase.isRecurring);
    const pRecurrenceFrequency = pIsRecurring ? (purchase.recurrenceFrequency || 'Monthly') : null;
    const pNextDate = pIsRecurring ? (purchase.nextDate || null) : null;
    const pParentId = purchase.parentPurchaseId ? String(purchase.parentPurchaseId) : null;
    writeRecurringMeta('purchase', currentClientId, String(id), pIsRecurring || pParentId ? {
      isRecurring: pIsRecurring,
      recurrenceFrequency: (pRecurrenceFrequency || undefined) as any,
      nextDate: pNextDate || undefined,
      parentId: pParentId || undefined,
    } : null);
    if (!unsupportedRecurringTables.has('purchases')) {
      row.is_recurring = pIsRecurring;
      row.recurrence_frequency = pRecurrenceFrequency;
      row.next_date = pNextDate;
      row.parent_purchase_id = pParentId;
    }
    let { error } = await supabase.from('purchases').upsert(row, { onConflict: 'id' });
    if (error && !unsupportedRecurringTables.has('purchases') && isMissingRecurringColError(error)) {
      unsupportedRecurringTables.add('purchases');
      delete row.is_recurring;
      delete row.recurrence_frequency;
      delete row.next_date;
      delete row.parent_purchase_id;
      const retry = await supabase.from('purchases').upsert(row, { onConflict: 'id' });
      error = retry.error;
    }
    if (error) throw error;
    invalidateQueries('purchases', currentClientId).catch(() => {});
    await recordNormalizedMutation('purchases', currentClientId, 'put', row);

    // Phase 2 BIR Annex B: verify & post balanced double-entry GL batch at the PostgreSQL layer
    const purchaseCoaAccounts = getCoaAccounts(clients[currentClientId]);
    const purchaseGlLines = buildDbGlLinesForPurchase(purchase, purchaseCoaAccounts);
    if (purchaseGlLines.length >= 2) {
      await postBalancedGlBatchToDb(supabase, {
        clientId: currentClientId,
        sourceType: 'purchase',
        sourceId: String(id),
        postingDate: String(row.date || getLocalTodayIso()),
        reference: String(purchase.invoiceNo || id),
        memo: String(purchase.transactionDetails || purchase.supplierName || 'Purchase'),
        lines: purchaseGlLines,
      });
    }

    // ======================================================================
    // AUTO-ADD SUPPLIER TO TIN LIBRARY
    // ======================================================================
    if (purchase.supplierTin && purchase.supplierName) {
        const tin = String(purchase.supplierTin).trim();
        const name = String(purchase.supplierName).trim();
        const suppliers = clients[currentClientId]?.tinLibrary?.suppliers || [];
        const existing = suppliers.find((s: any) => String(s.tin).trim() === tin);
        if (!existing) {
            const normalizedTin = tin.replace(/\D/g, '');
            const supplierId = `tin_supplier_${normalizedTin}`;
            const supplierEntry = { id: supplierId, tin, name, address: purchase.supplierAddress || '' };
            await saveTinEntry(supplierEntry, 'supplier');
        }
    }
    // ======================================================================

    const cleanedPurchase = { ...purchase };
    delete cleanedPurchase._clearSplit;
    if (purchase._clearSplit) {
      delete cleanedPurchase.paymentEntries;
      delete cleanedPurchase.otherPaymentEntries;
    }
    logAudit({
      clientId: currentClientId,
      userEmail: user.email || 'user',
      action: existingPurchase ? 'UPDATE_PURCHASE' : 'CREATE_PURCHASE',
      entity: 'purchases',
      entityId: String(id),
      beforeData: existingPurchase ? { date: existingPurchase.date, invoiceNo: existingPurchase.invoiceNo, amount: existingPurchase.amount, supplierName: existingPurchase.supplierName } : null,
      afterData: { date: purchase.date, invoiceNo: purchase.invoiceNo, amount: purchase.amount, supplierName: purchase.supplierName, vatType: purchase.vatType },
      details: `${existingPurchase ? 'Updated' : 'Recorded'} purchase ${purchase.invoiceNo || id} (₱${Number(purchase.amount || 0).toFixed(2)})`,
    });
    const hydrated = {
      ...cleanedPurchase,
      date: row.date || cleanedPurchase.date,
      createdAt: existingPurchase?.createdAt || purchase?.createdAt || new Date().toISOString(),
      attachment: purchase.attachment ? { ...purchase.attachment, storagePath, data: undefined } : undefined,
    };
    setClients(prev => {
      const curr = prev[currentClientId];
      if (!curr) return prev;
      const nextPurchases = [...(curr.purchases || []).filter((p: any) => String(p.id) !== String(id)), hydrated];
      return {
        ...prev,
        [currentClientId]: {
          ...curr,
          purchases: nextPurchases,
          expenses: purchasesToExpenses(nextPurchases),
        } as Client,
      };
    });
  };

  const deletePurchase = async (id: string, reason?: string) => {
    if (!user || !currentClientId) return;
    const existing = (clients[currentClientId]?.purchases || []).find((p:any) => String(p.id) === String(id));
    const voidReason = String(reason || '').trim() || 'Voided from workspace';
    const { error: voidError } = await supabase.rpc('void_posted_record', {
      p_table: 'purchases',
      p_client_id: currentClientId,
      p_record_id: String(id),
      p_reason: voidReason,
    });
    if (voidError) {
      if (!isMissingVoidRpc(voidError)) throw voidError;
      let path = existing?.attachment?.storagePath || null;
      if (!path) {
        const { data: existingRow } = await supabase.from('purchases').select('attachment_storage_path').eq('client_id', currentClientId).eq('id', String(id)).maybeSingle();
        path = existingRow?.attachment_storage_path || null;
      }
      const { error } = await supabase.from('purchases').delete().eq('client_id', currentClientId).eq('id', String(id));
      if (error) throw error;
      if (path) {
        const { error: storageError } = await supabase.storage.from('client-files').remove([path]);
        if (storageError) console.warn('Purchase attachment cleanup failed', storageError);
      }
      logAudit({
        clientId: currentClientId,
        userEmail: user.email || 'user',
        action: 'VOID_PURCHASE',
        entity: 'purchases',
        entityId: String(id),
        beforeData: existing ? { date: existing.date, invoiceNo: existing.invoiceNo, amount: existing.amount } : null,
        details: `Removed purchase ${existing?.invoiceNo || id}`,
      });
    }
    invalidateQueries('purchases', currentClientId).catch(() => {});
    await recordNormalizedMutation('purchases', currentClientId, 'delete', { id: String(id) });
    setClients(prev => {
      const curr = prev[currentClientId];
      if (!curr) return prev;
      const nextPurchases = (curr.purchases || []).filter((p: any) => String(p.id) !== String(id));
      return {
        ...prev,
        [currentClientId]: {
          ...curr,
          purchases: nextPurchases,
          expenses: purchasesToExpenses(nextPurchases),
        } as Client,
      };
    });
  };

  const saveFolder = async (folder: any, targetClientId?: string) => {
    const clientId = targetClientId || currentClientId;
    if (!user || !clientId) return;
    const row = {
      id: String(folder.id), client_id: clientId, name: folder.name || '',
      is_default: !!folder.isDefault, type: folder.type || 'custom'
    };
    const { error } = await supabase.from('app_folders').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    // Drop the cached full-fetch so a reload doesn't serve a stale folder list.
    await recordNormalizedMutation('app_folders', clientId, 'put', row);
    setClients(prev => prev[clientId] ? ({ ...prev, [clientId]: { ...prev[clientId], folders: [...(prev[clientId]?.folders || []).filter((f:any)=>String(f.id)!==String(folder.id)), folder] } as Client }) : prev);
  };

  const deleteFolder = async (folderId: string) => {
    if (!user || !currentClientId) return;
    const { error } = await supabase.from('app_folders').delete().eq('client_id', currentClientId).eq('id', String(folderId));
    if (error) throw error;
    // Without this the 5-min IndexedDB cache would resurrect the deleted folder on reload.
    await recordNormalizedMutation('app_folders', currentClientId, 'delete', { id: String(folderId) });
    setClients(prev => ({ ...prev, [currentClientId]: { ...prev[currentClientId], folders: (prev[currentClientId]?.folders || []).filter((f:any)=>String(f.id)!==String(folderId)), files: (prev[currentClientId]?.files || []).filter((f:any)=>String(f.folderId)!==String(folderId)) } as Client }));
  };

  const saveFile = async (file: any, targetClientId?: string) => {
    const clientId = targetClientId || currentClientId;
    if (!user || !clientId) return;
    const ent = getEntitlements();
    if (isFreeTierOnly(ent, isAdmin)) {
      const msg = 'Cloud file & receipt storage requires an active trial or paid plan. Upgrade in Plan & Billing.';
      toast.error(msg);
      navigate('/plan-billing');
      throw new Error(msg);
    }
    if (!isWorkspaceWritable(ent, clients, clientId, dataOwnerId, userRole, isAdmin)) {
      const limit = getWorkspaceLimit(ent, userRole, isAdmin) ?? 1;
      const msg = `This client workspace is read-only under your current plan (${limit} active workspace${limit === 1 ? '' : 's'} included). Upgrade to a Practice plan in Plan & Billing.`;
      toast.error(msg);
      navigate('/plan-billing');
      throw new Error(msg);
    }
    const row = {
      id: String(file.id), client_id: clientId, name: file.name || '',
      type: file.type || 'application/octet-stream', size: Number(file.size || 0),
      uploaded_at: file.uploadedAt || new Date().toISOString(), folder_id: file.folderId || null,
      storage_path: file.storagePath || null, description: file.description || null
    };
    const { error } = await supabase.from('app_files').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    await recordNormalizedMutation('app_files', clientId, 'put', row);
    setClients(prev => prev[clientId] ? ({ ...prev, [clientId]: { ...prev[clientId], files: [...(prev[clientId]?.files || []).filter((f:any)=>String(f.id)!==String(file.id)), file] } as Client }) : prev);
  };

  const deleteFile = async (fileId: string) => {
    if (!user || !currentClientId) return;
    const { error } = await supabase.from('app_files').delete().eq('client_id', currentClientId).eq('id', String(fileId));
    if (error) throw error;
    await recordNormalizedMutation('app_files', currentClientId, 'delete', { id: String(fileId) });
    setClients(prev => ({ ...prev, [currentClientId]: { ...prev[currentClientId], files: (prev[currentClientId]?.files || []).filter((f:any)=>String(f.id)!==String(fileId)) } as Client }));
  };

  const addClient = async (name: string): Promise<string | null> => {
    if (!user || !name.trim()) return null;

    const ent = getEntitlements();
    const ownedCount = Object.values(clients).filter(
      (c: any) => !dataOwnerId || !c?.userId || String(c.userId) === String(dataOwnerId),
    ).length;
    if (!canCreateWorkspace(ent, ownedCount, userRole, isAdmin)) {
      const limit = getWorkspaceLimit(ent, userRole, isAdmin) ?? FREE_TIER_MAX_WORKSPACES;
      toast.error(
        `Your current plan allows up to ${limit} workspace${limit === 1 ? '' : 's'}. Upgrade in Plan & Billing to add more client workspaces.`,
      );
      navigate('/plan-billing');
      return null;
    }

    const newId = 'client_' + Date.now();
    const baseNew: Partial<Client> = {
      id: newId,
      name: name.trim(),
      userId: dataOwnerId,
      industry: DEFAULT_INDUSTRY,
      coaFormat: 'numeric',
      accounts: getDefaultAccountsForIndustry(DEFAULT_INDUSTRY, 'numeric'),
      tinLibrary: { customers: [], suppliers: [] },
      sales: [],
      purchases: [],
      expenses: [],
      folders: [
        { id: `${newId}_folder_revenue`, name: 'Revenue', isDefault: true, type: 'revenue' },
        { id: `${newId}_folder_expense`, name: 'Expense', isDefault: true, type: 'expense' },
      ],
      files: [],
    };
    const newClient: Client = {
      ...baseNew,
      plData: buildSeededPlData(baseNew),
      bsData: buildSeededBsData(baseNew),
    } as Client;

    try {
      // The authenticated accountant owns the newly-created client row. This
      // matches clients_insert_own RLS without granting cross-user access.
      await persistNormalizedClient(newClient, dataOwnerId, { initialCreate: true });
      setClients((prev) => ({ ...prev, [newId]: newClient }));
      setCurrentClientId(newId);
      showToast('Client added');
      return newId;
    } catch (error) {
      console.error('Client creation failed:', error);
      await handleSupabaseError(error, OperationType.CREATE, `clients/${newId}`);
      return null;
    }
  };

  const deleteClient = async (id: string) => {
    if (user) {
      try {
        const { error } = await supabase.from('clients').delete().eq('id', id).eq('user_id', dataOwnerId);
        if (error) throw error;
      } catch (error) {
        console.error('Client deletion failed:', error);
        await handleSupabaseError(error, OperationType.DELETE, `clients/${id}`);
        throw error;
      }
    }

    clearNormalizedClientCache(id);
    setClients((prev) => {
      const updated = { ...prev };
      delete updated[id];
      return updated;
    });

    if (currentClientId === id) {
      setCurrentClientId((currentId) => {
        if (currentId !== id) return currentId;
        const remainingIds = Object.keys(clients).filter((cid) => cid !== id);
        return remainingIds.length > 0 ? remainingIds[0] : null;
      });
    }

    showToast('Client profile deleted');
  };

  const saveBusinessProfile = async (profileData: BusinessProfile) => {
    const previousProfile = businessProfile;
    setBusinessProfile(profileData);
    if (user) {
      try {
        const { error } = await supabase
          .from('business_profiles')
          .upsert(
            { user_id: dataOwnerId, data: { ...profileData, id: dataOwnerId }, updated_at: new Date().toISOString() },
            { onConflict: 'user_id' }
          );
        if (error) throw error;

        // Also update the matching owner client immediately to unlock hasClients and currentClient
        const ownerId = ownerClientId(dataOwnerId);
        const existing = clients[ownerId];
        let matchingClient = buildMatchingClient(profileData, existing, ownerId);

        // During first-time onboarding (existing shell had empty TIN and zero GL postings),
        // if the user selected a different industry than the placeholder, re-seed starter COA too.
        const hasPostedActivity = Boolean(
          existing?.sales?.length ||
          existing?.purchases?.length ||
          existing?.journalVouchers?.length ||
          existing?.crjEntries?.length ||
          existing?.cdjEntries?.length ||
          existing?.pjEntries?.length ||
          existing?.sjEntries?.length ||
          existing?.gjEntries?.length
        );
        const isUnpostedOnboardingShell =
          Boolean(existing) &&
          !existing?.tin &&
          !hasPostedActivity;
        if (
          isUnpostedOnboardingShell &&
          (existing?.industry !== matchingClient.industry ||
            existing?.taxpayerClassification !== matchingClient.taxpayerClassification ||
            existing?.vatRegistrationType !== matchingClient.vatRegistrationType)
        ) {
          matchingClient = {
            ...matchingClient,
            accounts: getDefaultAccountsForIndustry(
              matchingClient.industry,
              matchingClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
              {
                taxpayerClassification: matchingClient.taxpayerClassification,
                vatRegistrationType: matchingClient.vatRegistrationType,
              }
            ),
          };
        }

        if (existing && !isUnpostedOnboardingShell) {
          await persistClientProfileOnly(ownerId, matchingClient);
          if (
            matchingClient.plData &&
            JSON.stringify(matchingClient.plData.layout) !== JSON.stringify(existing.plData?.layout)
          ) {
            const { error: snapError } = await supabase.from('financial_report_snapshots').upsert(
              {
                id: `${ownerId}:pl`,
                client_id: ownerId,
                report_type: 'P&L',
                period_key: matchingClient.plData.period || 'current',
                data: matchingClient.plData,
              },
              { onConflict: 'id' }
            );
            if (snapError) throw snapError;
          }
          if (
            matchingClient.bsData &&
            JSON.stringify(matchingClient.bsData.layout) !== JSON.stringify(existing.bsData?.layout)
          ) {
            const { error: bsSnapError } = await supabase.from('financial_report_snapshots').upsert(
              {
                id: `${ownerId}:bs`,
                client_id: ownerId,
                report_type: 'Balance Sheet',
                period_key: matchingClient.bsData.asOfDate || 'current',
                data: matchingClient.bsData,
              },
              { onConflict: 'id' }
            );
            if (bsSnapError) throw bsSnapError;
          }
        } else {
          await persistNormalizedClient(matchingClient, dataOwnerId, { initialCreate: !existing });
        }

        setClients((prev) => ({
          ...prev,
          [ownerId]: matchingClient,
        }));

        if (!currentClientId) {
          setCurrentClientId(ownerId);
        }

        showToast('Business Profile updated');
      } catch (error) {
        setBusinessProfile(previousProfile);
        await handleSupabaseError(error, OperationType.UPDATE, `business_profiles/${user.id}`);
      }
    }
  };

  // -------------------------------------------------------------------------
  // Editable report snapshots (P&L / Balance Sheet / Cash Flow). Each report
  // type is one row in `financial_report_snapshots`, keyed by client + report
  // type, so editing a field on the report page upserts that single row
  // instead of re-persisting the whole client aggregate.
  // -------------------------------------------------------------------------
  const saveFinancialReportSnapshot = async (reportType: string, data: any) => {
    if (!user || !currentClientId) return;
    const slug = reportType === 'P&L' ? 'pl' : reportType === 'Balance Sheet' ? 'bs' : 'cf';
    const dataKey = reportType === 'P&L' ? 'plData' : reportType === 'Balance Sheet' ? 'bsData' : 'cfData';
    const row = {
      id: `${currentClientId}:${slug}`,
      client_id: currentClientId,
      report_type: reportType,
      period_key: data?.period || data?.asOfDate || 'current',
      data,
    };
    const { error } = await supabase.from('financial_report_snapshots').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    void broadcastInvalidate(currentClientId, ['financial_report_snapshots']);
    updateClientState(currentClientId, { [dataKey]: data } as any);
    showToast('Report saved');
  };

  // -------------------------------------------------------------------------
  // Asset Lapsing / PPE schedule — full replace of the client's rows in
  // `asset_lapsing_schedule` (same delete-stale-then-upsert pattern as
  // saveCoaAccounts so removed rows actually disappear).
  // -------------------------------------------------------------------------
  const saveAssetLapsingSchedule = async (entries: any[] = [], targetClientId?: string) => {
    const clientId = targetClientId || currentClientId;
    if (!user || !clientId) return;
    const rows = entries.map((e: any) => ({
      id: strId(e.id),
      client_id: clientId,
      date_purchased: e.datePurchased || null,
      invoice_no: e.invoiceNo || null,
      description: e.description || '',
      cost: Number(e.cost || 0),
      useful_life_years: Number(e.usefulLifeYears || 0),
      salvage_value: Number(e.salvageValue || 0),
    }));
    const { data: existing, error: readError } = await supabase
      .from('asset_lapsing_schedule').select('id').eq('client_id', clientId);
    if (readError) throw readError;
    const keep = new Set(rows.map(r => r.id));
    const stale = (existing || []).map((r: any) => String(r.id)).filter(id => !keep.has(id));
    if (rows.length) {
      const { error } = await supabase.from('asset_lapsing_schedule').upsert(rows, { onConflict: 'id' });
      if (error) throw error;
    }
    if (stale.length) {
      const { error } = await supabase
        .from('asset_lapsing_schedule').delete().eq('client_id', clientId).in('id', stale);
      if (error) throw error;
    }
    void broadcastInvalidate(clientId, ['asset_lapsing_schedule']);
    invalidateQueries('asset_lapsing_schedule', clientId).catch(() => {});
    updateClientState(clientId, { assetLapsingSchedule: entries });
    showToast('Asset lapsing schedule saved');
  };

  // -------------------------------------------------------------------------
  // Tax Compliance deadlines — full replace of the client's rows in
  // `tax_deadlines` (filed/paid status, amount due, etc. are edited on the
  // Compliance Tracker and must persist).
  // -------------------------------------------------------------------------
  const saveTaxDeadlines = async (deadlines: any[] = []) => {
    if (!user || !currentClientId) return;
    const rows = deadlines.map((t: any) => ({
      id: strId(t.id),
      client_id: currentClientId,
      form_type: t.formType || null,
      title: t.title || '',
      period: t.period || null,
      due_date: t.dueDate || null,
      status: t.status || null,
      tax_status: t.taxStatus ?? null,
      amount_due: t.amountDue ?? null,
      date_filed: t.dateFiled || null,
      date_paid: t.datePaid || null,
      reference_no: t.referenceNo || null,
      confirmation_no: t.confirmationNo || null,
      notes: t.notes || null,
    }));
    const { data: existing, error: readError } = await supabase
      .from('tax_deadlines').select('id').eq('client_id', currentClientId);
    if (readError) throw readError;
    const keep = new Set(rows.map(r => r.id));
    const stale = (existing || []).map((r: any) => String(r.id)).filter(id => !keep.has(id));
    if (rows.length) {
      const { error } = await supabase.from('tax_deadlines').upsert(rows, { onConflict: 'id' });
      if (error) throw error;
    }
    if (stale.length) {
      const { error } = await supabase
        .from('tax_deadlines').delete().eq('client_id', currentClientId).in('id', stale);
      if (error) throw error;
    }
    updateClientState(currentClientId, { taxDeadlines: deadlines });
    showToast('Compliance deadlines saved');
  };

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
    // Bridge to the stacked toast system (Run 003 / T003) — all existing
    // showToast call sites now render as stacking success toasts.
    toast.success(msg);
  };

  // Flush queued offline writes when connectivity returns.
  useEffect(() => {
    const onOnline = async () => {
      if ((await pendingDirtyCount()) === 0) return;
      try {
        const flushed = await flushDirtyQueue(
          async ({ table, client_id, op, row }) => {
            if (op === 'delete') {
              const { error } = await supabase
                .from(table)
                .delete()
                .eq('client_id', client_id)
                .eq('id', (row as any).id);
              if (error) throw error;
            } else {
              const conflictTarget = (table === 'coa_accounts' || table === 'coa_columns') ? 'client_id,id' : 'id';
              const { error } = await supabase.from(table).upsert(row as any, { onConflict: conflictTarget });
              if (error) throw error;
            }
          },
          (entry) => {
            toast.error(`An offline ${entry.table} change could not be synced and was quarantined.`);
          },
        );
        if (flushed > 0) showToast(`Flushed ${flushed} offline change(s)`);
      } catch (e) { console.warn('[localDb] offline flush failed', e); }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  const hydratingClientIds = useRef<Set<string>>(new Set());
  const activeHydrationTokenRef = useRef<number>(0);
  const isTargetUnhydrated = Boolean(
    currentClientId && (clients[currentClientId] as (Client & { __hydrated?: boolean }) | undefined)?.__hydrated === false
  );

  // Persist last active client ID and lazily hydrate unhydrated clients on switch.
  useEffect(() => {
    if (!currentClientId || !user?.id) return;
    try { localStorage.setItem('capot.lastClientId', currentClientId); } catch { /* ignore */ }
    if (!isTargetUnhydrated) {
      setIsSyncing(false);
      return;
    }
    const targetClientId = currentClientId;
    if (hydratingClientIds.current.has(targetClientId)) return;

    hydratingClientIds.current.add(targetClientId);
    const token = ++activeHydrationTokenRef.current;
    setIsSyncing(true);
    void loadNormalizedClient(targetClientId)
      .then((normalized) => {
        // Always merge hydrated data into its target client slot even if another client updated.
        setClients(prev => {
          const cur = prev[targetClientId];
          if (!cur) return prev;
          return {
            ...prev,
            [targetClientId]: {
              ...cur,
              tinLibrary: normalized.tinLibrary ?? { customers: [], suppliers: [] },
              sales: normalized.sales ?? [],
              purchases: normalized.purchases ?? [],
              expenses: purchasesToExpenses(normalized.purchases ?? []),
              ...(normalized as any),
              __hydrated: true,
            } as Client,
          };
        });
      })
      .catch((err) => {
        console.error(`On-demand hydration failed for client ${targetClientId}:`, err);
        toast.error('Failed to load client workspace data. Tap Sync to retry.');
      })
      .finally(() => {
        hydratingClientIds.current.delete(targetClientId);
        if (activeHydrationTokenRef.current === token) {
          setIsSyncing(false);
        }
      });
  }, [currentClientId, user?.id, isTargetUnhydrated]);

  // Background-hydrate the firm's own (owner) books when another client is active,
  // so firm-level views (practice hub, billing) have the owner data available.
  useEffect(() => {
    if (!user || !isReady || !currentClientId) return;
    const ownerId = ownerClientId(dataOwnerId);
    if (ownerId === currentClientId) return;
    const owner = clients[ownerId] as (Client & { __hydrated?: boolean }) | undefined;
    if (!owner || owner.__hydrated !== false) return;
    if (hydratingClientIds.current.has(ownerId)) return;
    hydratingClientIds.current.add(ownerId);
    void loadNormalizedClient(ownerId)
      .then((normalized) => {
        setClients(prev => {
          const cur = prev[ownerId];
          if (!cur) return prev;
          return { ...prev, [ownerId]: { ...cur, tinLibrary: normalized.tinLibrary ?? { customers: [], suppliers: [] }, sales: normalized.sales ?? [], purchases: normalized.purchases ?? [], expenses: purchasesToExpenses(normalized.purchases ?? []), ...(normalized as any), __hydrated: true } as Client };
        });
      })
      .catch((err) => console.warn('Background owner hydration failed:', err))
      .finally(() => { hydratingClientIds.current.delete(ownerId); });
  }, [currentClientId, clients, user, isReady, dataOwnerId]);

  const navigateToPage = useCallback((page: string | null) => {
    navigate(page ? `/${page}` : '/');
  }, [navigate]);

  // Every account title's General Ledger entries are derived here so that
  // ANY change anywhere in the books (a sale, a purchase, a CRJ/CDJ/PJ row,
  // a journal voucher) is immediately reflected per-account in the General
  // Ledger — and everything built on it (Chart of Accounts balances, P&L,
  // Balance Sheet). See src/lib/glPosting.ts.
  //
  // The Cash Disbursements Journal is synced first so that every cash
  // payment recorded elsewhere (a cash-basis Purchase, a Journal Voucher
  // that credits Cash) is auto-recorded there too — then the General Ledger
  // sync runs on top of that so the ledger reflects those rows as well.
  //
  // NOTE: this useMemo (and every other hook in this component) must run on
  // every render, so it's declared BEFORE the `syncError` / `!isReady` early
  // returns below. Putting a hook after a conditional `return` means the
  // hook simply isn't called on renders that hit the early return — as soon
  // as `syncError` or `isReady` flips (or any other early-return condition
  // changes), React sees a different number of hooks between renders and
  // throws "Rendered more/fewer hooks than during the previous render"
  // (React error #310), which crashes the entire app since this provider
  // wraps everything.
  const rawCurrentClient = currentClientId ? clients[currentClientId] : null;
  const currentClient = useMemo(
    () => (rawCurrentClient
      ? syncGeneralLedger(syncSalesJournal(syncCashReceiptsJournal(syncCashDisbursementsJournal(syncPurchasesJournal(rawCurrentClient)))))
      : null),
    [rawCurrentClient]
  );

  // Persist every source-derived CDJ transaction into the normalized
  // journal_entries table. syncCashDisbursementsJournal() intentionally stays
  // pure, so the generated CDJ rows exist in currentClient but are not written
  // to Supabase unless we explicitly reconcile them here. This is important
  // for migrated clients: journal_entries may contain only a subset of the
  // transactions that are currently derivable from Purchases/JVs/GJ.
  useEffect(() => {
    if (!user || !rawCurrentClient || !currentClient) return;

    const persistedEntries = rawCurrentClient.cdjEntries || [];
    const generatedEntries = (currentClient.cdjEntries || []).filter(
      (entry: any) => entry.auto
    );

    const persistedIds = new Set(
      persistedEntries.map((entry: any) => String(entry.id))
    );

    const missingGenerated = generatedEntries.filter(
      (entry: any) => !persistedIds.has(String(entry.id))
    );

    // Auto CDJ rows are source-derived. If an auto row exists in Supabase but
    // is no longer present in the freshly generated CDJ, its source transaction
    // was deleted (or is no longer eligible for CDJ) and the journal_entries
    // row must be deleted too. Manual CDJ rows are never touched here.
    const currentGeneratedIds = new Set(
      generatedEntries.map((entry: any) => String(entry.id))
    );
    const staleGeneratedIds = persistedEntries
      .filter((entry: any) => entry.auto && !currentGeneratedIds.has(String(entry.id)))
      .map((entry: any) => String(entry.id));

    if (!missingGenerated.length && !staleGeneratedIds.length) return;

    let cancelled = false;
    const rows = missingGenerated.map((entry: any) =>
      journalEntryRow(rawCurrentClient.id, 'CDJ', entry)
    );

    void (async () => {
      try {
        if (rows.length) {
          const { error } = await supabase
            .from('journal_entries')
            .upsert(rows, { onConflict: 'id' });
          if (error) throw error;
        }

        if (staleGeneratedIds.length) {
          // Delete in small batches; IDs containing ':' (e.g. cdj-auto:...) can trigger
          // PostgREST 400 parse errors or URL-length limits inside .in('id', ...).
          const safeInIds = staleGeneratedIds.filter((id) => !/[:,"()\s]/.test(id));
          const specialIds = staleGeneratedIds.filter((id) => /[:,"()\s]/.test(id));
          for (let i = 0; i < safeInIds.length; i += 25) {
            const batch = safeInIds.slice(i, i + 25);
            const { error } = await supabase
              .from('journal_entries')
              .delete()
              .eq('client_id', rawCurrentClient.id)
              .eq('journal_type', 'CDJ')
              .in('id', batch);
            if (error) throw error;
          }
          for (let i = 0; i < specialIds.length; i += 10) {
            const batch = specialIds.slice(i, i + 10);
            const results = await Promise.all(
              batch.map((id) =>
                supabase
                  .from('journal_entries')
                  .delete()
                  .eq('client_id', rawCurrentClient.id)
                  .eq('journal_type', 'CDJ')
                  .eq('id', id)
              )
            );
            const failed = results.find((r) => r.error);
            if (failed?.error) throw failed.error;
          }
        }

        if (!cancelled) {
          console.info(
            `CDJ persistence sync: added ${missingGenerated.length} generated transaction(s) and removed ${staleGeneratedIds.length} stale transaction(s).`
          );
        }
      } catch (error) {
        console.error('CDJ persistence sync failed:', error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, rawCurrentClient, currentClient]);

  // Stale auto CDJ rows (including any legacy cdj-auto:gj: entries) are
  // reconciled solely by the CDJ Persistence Sync effect above so active
  // Purchases / Check Voucher / Miscellaneous Payment auto rows do not churn.

  if (syncError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900 px-6">
        <div className="bg-white dark:bg-slate-800 p-8 rounded-3xl shadow-xl border border-slate-200 dark:border-slate-700 max-w-md w-full text-center">
          <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h2 className="text-2xl font-bold text-slate-800 dark:text-slate-100 mb-2">Sync Connection Failed</h2>
          <p className="text-slate-500 dark:text-slate-400 mb-8 leading-relaxed text-sm">{syncError}</p>
          <div className="flex flex-col gap-3">
            <button
              onClick={() => window.location.reload()}
              className="w-full py-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-bold shadow-lg shadow-blue-500/30 transition-all flex items-center justify-center gap-2"
            >
              <span>Retry Connection</span>
            </button>
            <button
              onClick={async () => {
                await supabase.auth.signOut();
                window.location.reload();
              }}
              className="w-full py-4 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-300 rounded-2xl font-bold transition-all"
            >
              Reset and Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // `isReady` only means "clients have loaded from Supabase". Which client
  // is actually active still depends on a *second* round-trip
  // (cloudPrefsLoaded -> the restore effect above picking currentClientId).
  // Rendering as soon as `isReady` flips true - before that second step
  // finishes - is what let AppLayout/Header mount with currentClient still
  // null, briefly showing the "CAPO Accounting Setup" fallback title before
  // swapping to the real client name. So the gate below also waits for
  // cloudPrefsLoaded, and - if there are clients to restore - for
  // currentClientId to actually be picked.
  const dataFullyReady =
    forceReady || (isReady && (!user || cloudPrefsLoaded) && (Object.keys(clients).length === 0 || !!currentClientId));

  if (!dataFullyReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900 px-6">
        <div className="flex flex-col items-center gap-6 max-w-sm w-full text-center">
          <div className="relative">
            <div className="animate-spin rounded-full h-16 w-16 border-4 border-slate-200 dark:border-slate-800 border-t-blue-600"></div>
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="w-1.5 h-1.5 bg-blue-600 rounded-full animate-ping"></div>
            </div>
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">Syncing your data...</h2>
            <p className="text-slate-500 dark:text-slate-400 text-sm leading-relaxed">
              We're connecting to the cloud to ensure your records are up to date.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <AccountingContext.Provider
      value={{
        clients,
        currentClientId,
        currentClient,
        businessProfile,
        ownerClientId: user ? ownerClientId(dataOwnerId) : null,
        isDarkMode,
        isSidebarCollapsed,
        activePage,
        currentDat,
        historyTab,
        birFormTab,
        reliefTab,
        toastMsg,
        isSyncing,
        syncError,
        syncData,
        setDarkMode,
        setSidebarCollapsed,
        navigateToPage,
        setHistoryTab,
        setBirFormTab,
        setReliefTab,
        setCurrentClientId,
        setCurrentDat,
        saveClient,
        saveClientProfile,
        savePurchase,
        deletePurchase,
        saveSale,
        saveSalesBatch,
        autoCorrectSalesIncomeCategories,
        deleteSale,
        saveCoaColumns,
        saveCoaAccounts,
        saveJournalColumn,
        saveJournalColumns,
        saveJournalEntry,
        saveJournalEntries,
        deleteJournalColumn,
        deleteJournalEntry,
        saveJournalVoucher,
        deleteJournalVoucher,
        saveInventoryColumn,
        deleteInventoryColumn,
        saveInventoryItem,
        deleteInventoryItem,
        saveInventoryMovement,
        saveTinEntry,
        saveTinEntriesBatch,
        deleteTinEntry,
        saveBillingInvoice,
        deleteBillingInvoice,
        saveDebitCreditMemo,
        deleteDebitCreditMemo,
        addClient,
        deleteClient,
        saveBusinessProfile,
        saveFolder,
        deleteFolder,
        saveFile,
        deleteFile,
        saveFinancialReportSnapshot,
        saveAssetLapsingSchedule,
        saveTaxDeadlines,
        showToast,
        activeDevice,
      }}
    >
      {children}
    </AccountingContext.Provider>
  );
};

export const useAccounting = () => {
  const ctx = useContext(AccountingContext);
  if (!ctx) throw new Error('useAccounting must be used within AccountingProvider');
  return ctx;
};
