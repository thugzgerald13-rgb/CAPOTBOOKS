// statementWriter.ts — Browser-native Financial Statement Writer engine
// (inspired by QuickBooks Statement Writer / QSW, tailored for PFRS & Philippine
// industries). Combines COA accounts into custom formal statement lines, computes
// subtotals & margins, flags unmapped active accounts, and saves reusable
// templates across clients.

import type { Client, CoaAccount } from '../types';
import {
  getAccountBalancesForRange,
  getCoaAccounts,
  type RangeAccountBalance,
} from './accountingBalances';
import { supabase, isSupabaseConfigured } from './supabase';

export type StatementType = 'income_statement' | 'balance_sheet';
export type StatementRowKind = 'section_header' | 'account_group' | 'subtotal' | 'ratio';

export interface StatementRowDef {
  id: string;
  kind: StatementRowKind;
  label: string;
  noteRef?: string;
  /** Normal display sign for account_group: 'credit' negates signed (Dr-Cr) balance. */
  sign?: 'debit' | 'credit';
  /** Explicit COA account IDs mapped to this line. */
  accountIds?: string[];
  /** Auto-matching rules so templates work out-of-the-box across any client's COA. */
  matchTypes?: string[];
  matchCodePrefixes?: string[];
  matchKeywords?: string[];
  excludeKeywords?: string[];
  /** For subtotal rows: references to preceding row IDs with optional sign (+1/-1). */
  formulaTerms?: Array<{ rowId: string; sign: 1 | -1 }>;
  /** For ratio rows: numeratorRowId / denominatorRowId * 100. */
  numeratorRowId?: string;
  denominatorRowId?: string;
  /** Special built-in dynamic line: Current Period Net Income (for Balance Sheet Equity). */
  isNetIncomeLine?: boolean;
  /** Visual styling: bold / double-underline grand total. */
  isGrandTotal?: boolean;
}

export interface StatementTemplate {
  id: string;
  name: string;
  description: string;
  statementType: StatementType;
  industry: 'all' | 'retail' | 'general-services' | 'manufacturing' | 'construction';
  reportTitle: string;
  footerNote?: string;
  rows: StatementRowDef[];
  isBuiltIn?: boolean;
  updatedAt?: string;
}

export interface EvaluatedStatementAccount {
  accountId: string;
  accountName: string;
  current: number;
  prior: number;
}

export interface EvaluatedStatementRow {
  def: StatementRowDef;
  current: number;
  prior: number;
  variance: number;
  variancePct: number | null;
  verticalPct: number | null;
  matchedAccounts: EvaluatedStatementAccount[];
}

export interface EvaluatedStatementResult {
  rows: EvaluatedStatementRow[];
  unmappedActiveAccounts: Array<{
    accountId: string;
    accountName: string;
    accountType: string;
    current: number;
  }>;
  baseTotalCurrent: number;
  periodLabel: string;
}

const TEMPLATES_STORAGE_KEY = 'capotbooks_statement_writer_templates_v1';

export function loadSavedStatementTemplates(): StatementTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveStatementTemplates(templates: StatementTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // ignore storage quota errors
  }

  if (!isSupabaseConfigured) return;
  void (async () => {
    try {
      const { data: authData } = await supabase.auth.getUser();
      const userId = authData?.user?.id;
      if (!userId) return;
      await supabase
        .from('firm_statement_templates')
        .upsert(
          {
            user_id: userId,
            templates_json: templates,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id' }
        );
    } catch {
      // silent fallback when table is not migrated or user is offline
    }
  })();
}

/**
 * Fetches memorized PFRS / custom statement templates from `public.firm_statement_templates`
 * for the signed-in user (or first accessible row under RLS), syncs `localStorage`,
 * and returns the cloud template list (`null` if unavailable).
 */
export async function syncStatementTemplatesFromCloud(): Promise<StatementTemplate[] | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data: authData } = await supabase.auth.getUser();
    const userId = authData?.user?.id;

    let row: any = null;
    if (userId) {
      const { data, error } = await supabase
        .from('firm_statement_templates')
        .select('user_id, templates_json, updated_at')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) return null;
      row = data;
    }

    if (!row) {
      const { data, error } = await supabase
        .from('firm_statement_templates')
        .select('user_id, templates_json, updated_at')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) return null;
      row = data;
    }

    if (!row || !Array.isArray(row.templates_json)) return null;

    const list = row.templates_json as StatementTemplate[];
    try {
      localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore storage quota errors
    }
    return list;
  } catch {
    return null;
  }
}

// ============================================================================
// 5 BUILT-IN PFRS & PHILIPPINE INDUSTRY FINANCIAL STATEMENT TEMPLATES
// ============================================================================
export const BUILT_IN_STATEMENT_TEMPLATES: StatementTemplate[] = [
  {
    id: 'stmt-pfrs-balance-sheet',
    name: 'PFRS Classified Balance Sheet',
    description: 'Formal Statement of Financial Position grouping Current/Non-Current Assets, Liabilities, and Equity with Note references.',
    statementType: 'balance_sheet',
    industry: 'all',
    reportTitle: 'STATEMENT OF FINANCIAL POSITION',
    footerNote: 'Prepared in accordance with Philippine Financial Reporting Standards (PFRS for SMEs).',
    isBuiltIn: true,
    rows: [
      { id: 'sec-ca', kind: 'section_header', label: 'CURRENT ASSETS' },
      {
        id: 'ca-cash',
        kind: 'account_group',
        label: 'Cash and Cash Equivalents',
        noteRef: 'Note 4',
        sign: 'debit',
        matchTypes: ['asset', 'assets'],
        matchCodePrefixes: ['111'],
        matchKeywords: ['cash', 'bank', 'petty', 'gcash', 'maya'],
      },
      {
        id: 'ca-ar',
        kind: 'account_group',
        label: 'Trade and Other Receivables',
        noteRef: 'Note 5',
        sign: 'debit',
        matchTypes: ['asset', 'assets'],
        matchCodePrefixes: ['112', '113'],
        matchKeywords: ['receivable', 'advances'],
      },
      {
        id: 'ca-inv',
        kind: 'account_group',
        label: 'Merchandise & Inventories',
        noteRef: 'Note 6',
        sign: 'debit',
        matchTypes: ['asset', 'assets'],
        matchCodePrefixes: ['114'],
        matchKeywords: ['inventory', 'merchandise', 'stock', 'raw material', 'finished goods'],
      },
      {
        id: 'ca-other',
        kind: 'account_group',
        label: 'Prepayments, Input VAT & Other Current Assets',
        noteRef: 'Note 7',
        sign: 'debit',
        matchTypes: ['asset', 'assets'],
        matchCodePrefixes: ['115', '116', '117', '118', '119'],
        matchKeywords: ['prepaid', 'input vat', 'input tax', 'creditable', 'supplies', 'deposit'],
      },
      {
        id: 'sub-ca',
        kind: 'subtotal',
        label: 'Total Current Assets',
        formulaTerms: [
          { rowId: 'ca-cash', sign: 1 },
          { rowId: 'ca-ar', sign: 1 },
          { rowId: 'ca-inv', sign: 1 },
          { rowId: 'ca-other', sign: 1 },
        ],
      },
      { id: 'sec-nca', kind: 'section_header', label: 'NON-CURRENT ASSETS' },
      {
        id: 'nca-ppe',
        kind: 'account_group',
        label: 'Property, Plant and Equipment (Net)',
        noteRef: 'Note 8',
        sign: 'debit',
        matchTypes: ['asset', 'assets'],
        matchCodePrefixes: ['12', '13', '15', '16'],
        matchKeywords: ['equipment', 'furniture', 'vehicle', 'building', 'land', 'leasehold', 'depreciation', 'machinery', 'computer'],
      },
      {
        id: 'tot-assets',
        kind: 'subtotal',
        label: 'TOTAL ASSETS',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-ca', sign: 1 },
          { rowId: 'nca-ppe', sign: 1 },
        ],
      },
      { id: 'sec-liab', kind: 'section_header', label: 'LIABILITIES' },
      {
        id: 'cl-ap',
        kind: 'account_group',
        label: 'Trade and Other Payables',
        noteRef: 'Note 9',
        sign: 'credit',
        matchTypes: ['liability', 'liabilities'],
        matchCodePrefixes: ['211', '212'],
        matchKeywords: ['accounts payable', 'accrued', 'payable'],
        excludeKeywords: ['vat', 'tax', 'withholding', 'sss', 'philhealth', 'pag-ibig', 'loan', 'mortgage'],
      },
      {
        id: 'cl-tax',
        kind: 'account_group',
        label: 'VAT, Withholding & Statutory Payables',
        noteRef: 'Note 10',
        sign: 'credit',
        matchTypes: ['liability', 'liabilities'],
        matchCodePrefixes: ['213', '214', '215'],
        matchKeywords: ['vat', 'tax', 'withholding', 'ewt', 'sss', 'philhealth', 'pag-ibig'],
      },
      {
        id: 'ncl-debt',
        kind: 'account_group',
        label: 'Loans & Long-Term Liabilities',
        noteRef: 'Note 11',
        sign: 'credit',
        matchTypes: ['liability', 'liabilities'],
        matchCodePrefixes: ['22', '23'],
        matchKeywords: ['loan', 'notes payable', 'mortgage', 'long-term'],
      },
      {
        id: 'tot-liab',
        kind: 'subtotal',
        label: 'TOTAL LIABILITIES',
        formulaTerms: [
          { rowId: 'cl-ap', sign: 1 },
          { rowId: 'cl-tax', sign: 1 },
          { rowId: 'ncl-debt', sign: 1 },
        ],
      },
      { id: 'sec-eq', kind: 'section_header', label: 'EQUITY' },
      {
        id: 'eq-cap',
        kind: 'account_group',
        label: "Owner's Capital / Share Capital & Retained Earnings",
        noteRef: 'Note 12',
        sign: 'credit',
        matchTypes: ['equity', 'equities', 'capital'],
        excludeKeywords: ['drawing', 'withdrawal'],
      },
      {
        id: 'eq-draw',
        kind: 'account_group',
        label: "Less: Owner's Drawings",
        sign: 'credit',
        matchTypes: ['equity', 'equities', 'capital'],
        matchKeywords: ['drawing', 'withdrawal'],
      },
      {
        id: 'eq-ni',
        kind: 'account_group',
        label: 'Current Period Net Income (Loss)',
        isNetIncomeLine: true,
        sign: 'credit',
      },
      {
        id: 'tot-eq',
        kind: 'subtotal',
        label: 'TOTAL EQUITY',
        formulaTerms: [
          { rowId: 'eq-cap', sign: 1 },
          { rowId: 'eq-draw', sign: 1 },
          { rowId: 'eq-ni', sign: 1 },
        ],
      },
      {
        id: 'tot-le',
        kind: 'subtotal',
        label: 'TOTAL LIABILITIES AND EQUITY',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'tot-liab', sign: 1 },
          { rowId: 'tot-eq', sign: 1 },
        ],
      },
    ],
  },

  {
    id: 'stmt-retail-pnl',
    name: 'Retail & Trading Multi-Step Income Statement',
    description: 'Separates Net Sales, Cost of Sales (Purchases, Freight-In, Packaging), Gross Profit, Selling vs G&A Expenses, and Other Income/Finance Costs.',
    statementType: 'income_statement',
    industry: 'retail',
    reportTitle: 'INCOME STATEMENT',
    footerNote: 'Multi-step presentation for Retail, Pharmacy, and Trading entities.',
    isBuiltIn: true,
    rows: [
      { id: 'sec-rev', kind: 'section_header', label: 'REVENUE' },
      {
        id: 'rev-sales',
        kind: 'account_group',
        label: 'Net Sales Revenue',
        noteRef: 'Note 13',
        sign: 'credit',
        matchTypes: ['revenue'],
      },
      { id: 'sec-cogs', kind: 'section_header', label: 'COST OF SALES' },
      {
        id: 'cogs-pur',
        kind: 'account_group',
        label: 'Purchases / Cost of Merchandise Sold',
        noteRef: 'Note 14',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
        matchKeywords: ['purchase', 'cost of goods', 'merchandise', 'inventor'],
        excludeKeywords: ['freight', 'packag'],
      },
      {
        id: 'cogs-freight',
        kind: 'account_group',
        label: 'Freight-In & Packaging Costs',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
      },
      {
        id: 'tot-cogs',
        kind: 'subtotal',
        label: 'Total Cost of Sales',
        formulaTerms: [
          { rowId: 'cogs-pur', sign: 1 },
          { rowId: 'cogs-freight', sign: 1 },
        ],
      },
      {
        id: 'sub-gp',
        kind: 'subtotal',
        label: 'GROSS PROFIT',
        formulaTerms: [
          { rowId: 'rev-sales', sign: 1 },
          { rowId: 'tot-cogs', sign: -1 },
        ],
      },
      {
        id: 'rat-gp',
        kind: 'ratio',
        label: 'Gross Profit Margin (%)',
        numeratorRowId: 'sub-gp',
        denominatorRowId: 'rev-sales',
      },
      { id: 'sec-opex', kind: 'section_header', label: 'OPERATING EXPENSES' },
      {
        id: 'opex-sell',
        kind: 'account_group',
        label: 'Selling, Store & Delivery Expenses',
        noteRef: 'Note 15',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchCodePrefixes: ['61', 'STAF', 'SHOP', 'DELW', 'ECOM', 'EXSEL'],
        matchKeywords: ['advertising', 'marketing', 'commission', 'delivery', 'freight-out', 'freight out', 'promo', 'selling', 'store', 'e-commerce'],
      },
      {
        id: 'opex-admin',
        kind: 'account_group',
        label: 'General & Administrative Expenses',
        noteRef: 'Note 16',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
      },
      {
        id: 'tot-opex',
        kind: 'subtotal',
        label: 'Total Operating Expenses',
        formulaTerms: [
          { rowId: 'opex-sell', sign: 1 },
          { rowId: 'opex-admin', sign: 1 },
        ],
      },
      {
        id: 'sub-opinc',
        kind: 'subtotal',
        label: 'OPERATING INCOME (LOSS)',
        formulaTerms: [
          { rowId: 'sub-gp', sign: 1 },
          { rowId: 'tot-opex', sign: -1 },
        ],
      },
      { id: 'sec-other', kind: 'section_header', label: 'OTHER INCOME (EXPENSES)' },
      { id: 'oth-inc', kind: 'account_group', label: 'Other Income', sign: 'credit', matchTypes: ['other income'] },
      { id: 'oth-exp', kind: 'account_group', label: 'Finance Costs & Other Expenses', sign: 'debit', matchTypes: ['other expense'] },
      {
        id: 'tot-ni',
        kind: 'subtotal',
        label: 'NET INCOME (LOSS)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-opinc', sign: 1 },
          { rowId: 'oth-inc', sign: 1 },
          { rowId: 'oth-exp', sign: -1 },
        ],
      },
      {
        id: 'rat-ni',
        kind: 'ratio',
        label: 'Net Profit Margin (%)',
        numeratorRowId: 'tot-ni',
        denominatorRowId: 'rev-sales',
      },
    ],
  },

  {
    id: 'stmt-services-pnl',
    name: 'General Services & Practice Income Statement',
    description: 'Tailored for consulting, accounting, clinics, and agencies—separating Direct Cost of Services, Personnel, Occupancy, G&A, and Other Income/Finance Costs.',
    statementType: 'income_statement',
    industry: 'general-services',
    reportTitle: 'STATEMENT OF INCOME',
    isBuiltIn: true,
    rows: [
      { id: 'sec-rev', kind: 'section_header', label: 'SERVICE REVENUE' },
      {
        id: 'rev-fees',
        kind: 'account_group',
        label: 'Professional Fees & Service Revenue',
        sign: 'credit',
        matchTypes: ['revenue'],
      },
      { id: 'sec-cost', kind: 'section_header', label: 'COST OF SERVICES' },
      {
        id: 'cost-direct',
        kind: 'account_group',
        label: 'Subcontracted, Supplies & Direct Service Costs',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
      },
      {
        id: 'sub-gp',
        kind: 'subtotal',
        label: 'GROSS INCOME',
        formulaTerms: [
          { rowId: 'rev-fees', sign: 1 },
          { rowId: 'cost-direct', sign: -1 },
        ],
      },
      { id: 'sec-opex', kind: 'section_header', label: 'OPERATING EXPENSES' },
      {
        id: 'opex-people',
        kind: 'account_group',
        label: 'Salaries, Wages & Employee Benefits',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchKeywords: ['salar', 'wage', 'payroll', 'benefit', '13th', 'sss', 'philhealth', 'pag-ibig', 'staff'],
      },
      {
        id: 'opex-occ',
        kind: 'account_group',
        label: 'Rent, Utilities & Communications',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchKeywords: ['rent', 'utilit', 'electric', 'water', 'internet', 'telecom', 'communication', 'phone'],
      },
      {
        id: 'opex-other',
        kind: 'account_group',
        label: 'Other General & Administrative Expenses',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
      },
      {
        id: 'tot-opex',
        kind: 'subtotal',
        label: 'Total Operating Expenses',
        formulaTerms: [
          { rowId: 'opex-people', sign: 1 },
          { rowId: 'opex-occ', sign: 1 },
          { rowId: 'opex-other', sign: 1 },
        ],
      },
      {
        id: 'sub-opinc',
        kind: 'subtotal',
        label: 'OPERATING INCOME (LOSS)',
        formulaTerms: [
          { rowId: 'sub-gp', sign: 1 },
          { rowId: 'tot-opex', sign: -1 },
        ],
      },
      { id: 'sec-other', kind: 'section_header', label: 'OTHER INCOME (EXPENSES)' },
      { id: 'oth-inc', kind: 'account_group', label: 'Other Income', sign: 'credit', matchTypes: ['other income'] },
      { id: 'oth-exp', kind: 'account_group', label: 'Finance Costs & Other Expenses', sign: 'debit', matchTypes: ['other expense'] },
      {
        id: 'tot-ni',
        kind: 'subtotal',
        label: 'NET INCOME (LOSS)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-opinc', sign: 1 },
          { rowId: 'oth-inc', sign: 1 },
          { rowId: 'oth-exp', sign: -1 },
        ],
      },
      {
        id: 'rat-ni',
        kind: 'ratio',
        label: 'Net Profit Margin (%)',
        numeratorRowId: 'tot-ni',
        denominatorRowId: 'rev-fees',
      },
    ],
  },

  {
    id: 'stmt-mfg-pnl',
    name: 'Manufacturing Income Statement (COGM Format)',
    description: 'Breaks down Cost of Goods Manufactured & Sold into Direct Materials, Direct Labor, and Factory Overhead, followed by Operating Expenses and Other Income/Expenses.',
    statementType: 'income_statement',
    industry: 'manufacturing',
    reportTitle: 'INCOME STATEMENT',
    isBuiltIn: true,
    rows: [
      { id: 'sec-rev', kind: 'section_header', label: 'SALES REVENUE' },
      { id: 'rev-all', kind: 'account_group', label: 'Net Sales', sign: 'credit', matchTypes: ['revenue'] },
      { id: 'sec-cogs', kind: 'section_header', label: 'COST OF GOODS MANUFACTURED & SOLD' },
      {
        id: 'cogs-rm',
        kind: 'account_group',
        label: 'Direct Materials Used & Freight-In',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
        matchKeywords: ['raw', 'material', 'purchase', 'freight'],
      },
      {
        id: 'cogs-dl',
        kind: 'account_group',
        label: 'Direct Labor',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
        matchKeywords: ['direct labor', 'labor', 'wage', 'payroll', 'salar'],
        excludeKeywords: ['indirect'],
      },
      {
        id: 'cogs-foh',
        kind: 'account_group',
        label: 'Factory Overhead',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
      },
      {
        id: 'tot-cogs',
        kind: 'subtotal',
        label: 'Total Cost of Goods Manufactured & Sold',
        formulaTerms: [
          { rowId: 'cogs-rm', sign: 1 },
          { rowId: 'cogs-dl', sign: 1 },
          { rowId: 'cogs-foh', sign: 1 },
        ],
      },
      {
        id: 'sub-gp',
        kind: 'subtotal',
        label: 'GROSS PROFIT',
        formulaTerms: [
          { rowId: 'rev-all', sign: 1 },
          { rowId: 'tot-cogs', sign: -1 },
        ],
      },
      { id: 'sec-opex', kind: 'section_header', label: 'OPERATING EXPENSES' },
      { id: 'opex-all', kind: 'account_group', label: 'Selling, General & Administrative Expenses', sign: 'debit', matchTypes: ['expense', 'expenses'] },
      {
        id: 'sub-opinc',
        kind: 'subtotal',
        label: 'OPERATING INCOME (LOSS)',
        formulaTerms: [
          { rowId: 'sub-gp', sign: 1 },
          { rowId: 'opex-all', sign: -1 },
        ],
      },
      { id: 'sec-other', kind: 'section_header', label: 'OTHER INCOME (EXPENSES)' },
      { id: 'oth-inc', kind: 'account_group', label: 'Other Income', sign: 'credit', matchTypes: ['other income'] },
      { id: 'oth-exp', kind: 'account_group', label: 'Finance Costs & Other Expenses', sign: 'debit', matchTypes: ['other expense'] },
      {
        id: 'tot-ni',
        kind: 'subtotal',
        label: 'NET INCOME (LOSS)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-opinc', sign: 1 },
          { rowId: 'oth-inc', sign: 1 },
          { rowId: 'oth-exp', sign: -1 },
        ],
      },
    ],
  },

  {
    id: 'stmt-construction-pnl',
    name: 'Construction & Contracting Income Statement',
    description: 'Highlights Contract Revenue, Direct Materials, Direct Labor, Subcontracted Works, Contract Overhead, Gross Contract Profit, and G&A.',
    statementType: 'income_statement',
    industry: 'construction',
    reportTitle: 'STATEMENT OF INCOME',
    isBuiltIn: true,
    rows: [
      { id: 'sec-rev', kind: 'section_header', label: 'CONTRACT REVENUE' },
      { id: 'rev-con', kind: 'account_group', label: 'Contract Billings, Variations & Claims', sign: 'credit', matchTypes: ['revenue'] },
      { id: 'sec-cost', kind: 'section_header', label: 'COST OF CONTRACTS' },
      {
        id: 'cost-mat',
        kind: 'account_group',
        label: 'Direct Construction Materials & Freight-In',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
        matchKeywords: ['material', 'purchase', 'freight'],
      },
      {
        id: 'cost-dl',
        kind: 'account_group',
        label: 'Direct Construction Labor',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
        matchKeywords: ['direct construction labor', 'direct labor', 'salar', 'wage'],
        excludeKeywords: ['indirect'],
      },
      {
        id: 'cost-sub',
        kind: 'account_group',
        label: 'Subcontracted Works',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
        matchKeywords: ['subcontract'],
      },
      {
        id: 'cost-ovh',
        kind: 'account_group',
        label: 'Contract & Site Overhead',
        sign: 'debit',
        matchTypes: ['cost', 'costs'],
      },
      {
        id: 'tot-cost',
        kind: 'subtotal',
        label: 'Total Cost of Contracts',
        formulaTerms: [
          { rowId: 'cost-mat', sign: 1 },
          { rowId: 'cost-dl', sign: 1 },
          { rowId: 'cost-sub', sign: 1 },
          { rowId: 'cost-ovh', sign: 1 },
        ],
      },
      {
        id: 'sub-gp',
        kind: 'subtotal',
        label: 'GROSS CONTRACT PROFIT',
        formulaTerms: [
          { rowId: 'rev-con', sign: 1 },
          { rowId: 'tot-cost', sign: -1 },
        ],
      },
      {
        id: 'rat-gp',
        kind: 'ratio',
        label: 'Gross Contract Margin (%)',
        numeratorRowId: 'sub-gp',
        denominatorRowId: 'rev-con',
      },
      { id: 'sec-opex', kind: 'section_header', label: 'OPERATING EXPENSES' },
      { id: 'opex-all', kind: 'account_group', label: 'General & Administrative Expenses', sign: 'debit', matchTypes: ['expense', 'expenses'] },
      {
        id: 'sub-opinc',
        kind: 'subtotal',
        label: 'OPERATING INCOME (LOSS)',
        formulaTerms: [
          { rowId: 'sub-gp', sign: 1 },
          { rowId: 'opex-all', sign: -1 },
        ],
      },
      { id: 'sec-other', kind: 'section_header', label: 'OTHER INCOME (EXPENSES)' },
      { id: 'oth-inc', kind: 'account_group', label: 'Other Income', sign: 'credit', matchTypes: ['other income'] },
      { id: 'oth-exp', kind: 'account_group', label: 'Finance Costs & Other Expenses', sign: 'debit', matchTypes: ['other expense'] },
      {
        id: 'tot-ni',
        kind: 'subtotal',
        label: 'NET INCOME (LOSS)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-opinc', sign: 1 },
          { rowId: 'oth-inc', sign: 1 },
          { rowId: 'oth-exp', sign: -1 },
        ],
      },
    ],
  },

  {
    id: 'stmt-nonprofit-activities',
    name: 'Nonprofit / NGO Statement of Activities',
    description: 'Separates Contributions & Grants, Program Services, Management & General, and Change in Net Assets.',
    statementType: 'income_statement',
    industry: 'all',
    reportTitle: 'STATEMENT OF ACTIVITIES (NONPROFIT / NGO)',
    footerNote: 'Prepared for Nonprofit, Foundation, and Association reporting.',
    isBuiltIn: true,
    rows: [
      { id: 'sec-sup', kind: 'section_header', label: 'SUPPORT, CONTRIBUTIONS & REVENUE' },
      { id: 'rev-all', kind: 'account_group', label: 'Contributions, Grants & Membership Dues', noteRef: 'Note 13', sign: 'credit', matchTypes: ['revenue', 'other income'] },
      { id: 'sec-prog', kind: 'section_header', label: 'PROGRAM & FUNCTIONAL EXPENSES' },
      { id: 'exp-prog', kind: 'account_group', label: 'Program Services & Direct Mission Costs', noteRef: 'Note 14', sign: 'debit', matchTypes: ['cost', 'costs'] },
      {
        id: 'exp-fund',
        kind: 'account_group',
        label: 'Fundraising & Outreach Expenses',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchKeywords: ['event', 'fundrais', 'advertising', 'marketing', 'outreach', 'promo'],
      },
      {
        id: 'exp-mgmt',
        kind: 'account_group',
        label: 'Management & General Administrative Expenses',
        noteRef: 'Note 15',
        sign: 'debit',
        matchTypes: ['expense', 'expenses', 'other expense'],
        excludeKeywords: ['event', 'fundrais', 'advertising', 'marketing', 'outreach', 'promo'],
      },
      {
        id: 'tot-exp',
        kind: 'subtotal',
        label: 'Total Functional Expenses',
        formulaTerms: [
          { rowId: 'exp-prog', sign: 1 },
          { rowId: 'exp-fund', sign: 1 },
          { rowId: 'exp-mgmt', sign: 1 },
        ],
      },
      {
        id: 'tot-chg',
        kind: 'subtotal',
        label: 'CHANGE IN NET ASSETS (SURPLUS / DEFICIT)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'rev-all', sign: 1 },
          { rowId: 'tot-exp', sign: -1 },
        ],
      },
    ],
  },

  {
    id: 'stmt-pharmacy-clinic-pnl',
    name: 'Pharmacy & Healthcare Clinic Income Statement',
    description: 'Highlights Dispensing/Clinical Revenue, Cost of Medicines & Supplies, Staff Payroll, and Facility Overhead.',
    statementType: 'income_statement',
    industry: 'retail',
    reportTitle: 'PHARMACY & HEALTHCARE INCOME STATEMENT',
    footerNote: 'Structured for Drugstores, Pharmacies, and Medical/Dental Clinics.',
    isBuiltIn: true,
    rows: [
      { id: 'sec-rev', kind: 'section_header', label: 'DISPENSING & CLINICAL REVENUE' },
      { id: 'rev-med', kind: 'account_group', label: 'Medicine Sales & Clinical Fees (Net of Senior/PWD Discounts)', sign: 'credit', matchTypes: ['revenue', 'other income'] },
      { id: 'sec-cogs', kind: 'section_header', label: 'COST OF MEDICINES & MEDICAL SUPPLIES' },
      { id: 'cogs-med', kind: 'account_group', label: 'Cost of Medicines, Vaccines & Medical Consumables', sign: 'debit', matchTypes: ['cost', 'costs'] },
      {
        id: 'sub-gp',
        kind: 'subtotal',
        label: 'GROSS PROFIT',
        formulaTerms: [
          { rowId: 'rev-med', sign: 1 },
          { rowId: 'cogs-med', sign: -1 },
        ],
      },
      { id: 'rat-gp', kind: 'ratio', label: 'Gross Margin (%)', numeratorRowId: 'sub-gp', denominatorRowId: 'rev-med' },
      { id: 'sec-opex', kind: 'section_header', label: 'CLINIC & STORE OPERATING EXPENSES' },
      {
        id: 'opex-staff',
        kind: 'account_group',
        label: 'Pharmacists, Nurses & Staff Compensation',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchKeywords: ['salar', 'wage', 'payroll', 'benefit', '13th', 'sss', 'philhealth', 'pag-ibig', 'professional'],
      },
      {
        id: 'opex-fac',
        kind: 'account_group',
        label: 'Store Rent, Cold-Chain Utilities & Maintenance',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchKeywords: ['rent', 'utilit', 'electric', 'water', 'repair', 'maintenance', 'internet'],
      },
      {
        id: 'opex-reg',
        kind: 'account_group',
        label: 'FDA / Regulatory Permits & General Admin',
        sign: 'debit',
        matchTypes: ['expense', 'expenses', 'other expense'],
        excludeKeywords: ['salar', 'wage', 'payroll', 'benefit', '13th', 'sss', 'philhealth', 'pag-ibig', 'professional', 'rent', 'utilit', 'electric', 'water', 'repair', 'maintenance', 'internet'],
      },
      {
        id: 'tot-opex',
        kind: 'subtotal',
        label: 'Total Operating Expenses',
        formulaTerms: [
          { rowId: 'opex-staff', sign: 1 },
          { rowId: 'opex-fac', sign: 1 },
          { rowId: 'opex-reg', sign: 1 },
        ],
      },
      {
        id: 'tot-ni',
        kind: 'subtotal',
        label: 'NET INCOME (LOSS)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-gp', sign: 1 },
          { rowId: 'tot-opex', sign: -1 },
        ],
      },
    ],
  },

  {
    id: 'stmt-wholesale-dist-pnl',
    name: 'Wholesale & Distribution Income Statement',
    description: 'Breaks out Trade Sales, Landed Merchandise Cost, Logistics & Delivery, and Admin Overhead.',
    statementType: 'income_statement',
    industry: 'retail',
    reportTitle: 'WHOLESALE & DISTRIBUTION INCOME STATEMENT',
    isBuiltIn: true,
    rows: [
      { id: 'sec-rev', kind: 'section_header', label: 'WHOLESALE & TRADE REVENUE' },
      { id: 'rev-wh', kind: 'account_group', label: 'Wholesale & Distribution Sales', sign: 'credit', matchTypes: ['revenue', 'other income'] },
      { id: 'sec-cogs', kind: 'section_header', label: 'COST OF MERCHANDISE SOLD' },
      { id: 'cogs-wh', kind: 'account_group', label: 'Merchandise Purchases & Inbound Freight', sign: 'debit', matchTypes: ['cost', 'costs'] },
      {
        id: 'sub-gp',
        kind: 'subtotal',
        label: 'GROSS PROFIT',
        formulaTerms: [
          { rowId: 'rev-wh', sign: 1 },
          { rowId: 'cogs-wh', sign: -1 },
        ],
      },
      { id: 'rat-gp', kind: 'ratio', label: 'Gross Margin (%)', numeratorRowId: 'sub-gp', denominatorRowId: 'rev-wh' },
      { id: 'sec-opex', kind: 'section_header', label: 'DISTRIBUTION & ADMINISTRATIVE EXPENSES' },
      {
        id: 'opex-log',
        kind: 'account_group',
        label: 'Logistics, Fuel, Delivery & Warehousing',
        sign: 'debit',
        matchTypes: ['expense', 'expenses'],
        matchKeywords: ['delivery', 'freight', 'fuel', 'gas', 'transport', 'warehouse', 'truck', 'shipping', 'toll'],
      },
      {
        id: 'opex-adm',
        kind: 'account_group',
        label: 'Sales Commissions & General Administration',
        sign: 'debit',
        matchTypes: ['expense', 'expenses', 'other expense'],
        excludeKeywords: ['delivery', 'freight', 'fuel', 'gas', 'transport', 'warehouse', 'truck', 'shipping', 'toll'],
      },
      {
        id: 'tot-opex',
        kind: 'subtotal',
        label: 'Total Distribution & Admin Expenses',
        formulaTerms: [
          { rowId: 'opex-log', sign: 1 },
          { rowId: 'opex-adm', sign: 1 },
        ],
      },
      {
        id: 'tot-ni',
        kind: 'subtotal',
        label: 'NET INCOME (LOSS)',
        isGrandTotal: true,
        formulaTerms: [
          { rowId: 'sub-gp', sign: 1 },
          { rowId: 'tot-opex', sign: -1 },
        ],
      },
    ],
  },
];

function accountMatchesRow(acct: CoaAccount, row: StatementRowDef): boolean {
  const idStr = String(acct.id);
  const nameLower = String(acct.name || '').toLowerCase();
  const typeLower = String(acct.type || '').toLowerCase();

  // Explicit manual assignment always wins
  if (row.accountIds && row.accountIds.length > 0) {
    return row.accountIds.includes(idStr);
  }

  if (row.matchTypes && row.matchTypes.length > 0) {
    if (!row.matchTypes.includes(typeLower)) return false;
  }
  if (row.excludeKeywords && row.excludeKeywords.some(k => nameLower.includes(k.toLowerCase()))) {
    return false;
  }

  const hasPrefixRule = Boolean(row.matchCodePrefixes && row.matchCodePrefixes.length > 0);
  const hasKeywordRule = Boolean(row.matchKeywords && row.matchKeywords.length > 0);

  if (!hasPrefixRule && !hasKeywordRule) {
    return Boolean(row.matchTypes && row.matchTypes.length > 0);
  }

  const prefixHit = hasPrefixRule && row.matchCodePrefixes!.some(p => idStr.startsWith(p));
  const keywordHit = hasKeywordRule && row.matchKeywords!.some(k => nameLower.includes(k.toLowerCase()));
  return prefixHit || keywordHit;
}

export function evaluateStatementTemplate(
  client: Client | null,
  template: StatementTemplate,
  startISO: string,
  endISO: string
): EvaluatedStatementResult {
  const periodLabel =
    template.statementType === 'balance_sheet'
      ? `As of ${endISO}`
      : `For the period ${startISO} to ${endISO}`;

  if (!client) {
    return { rows: [], unmappedActiveAccounts: [], baseTotalCurrent: 0, periodLabel };
  }

  const shiftBack = (iso: string) => `${Math.max(1900, Number(iso.slice(0, 4)) - 1)}${iso.slice(4)}`;
  const priorStart = shiftBack(startISO);
  const priorEnd = shiftBack(endISO);

  const curBalances = getAccountBalancesForRange(client, startISO, endISO);
  const priorBalances = getAccountBalancesForRange(client, priorStart, priorEnd);
  const priorById = new Map<string, RangeAccountBalance>(priorBalances.map(b => [String(b.account.id), b]));

  // Compute Net Income for Balance Sheet's dynamic Current Period Net Income row
  const calcNetIncome = (list: RangeAccountBalance[]) => {
    let rev = 0;
    let exp = 0;
    list.forEach(b => {
      const t = String(b.account.type || '').toLowerCase();
      if (['revenue', 'other income'].includes(t)) rev += -b.endingBalance;
      else if (['cost', 'costs', 'expense', 'expenses', 'other expense'].includes(t)) exp += b.endingBalance;
    });
    return rev - exp;
  };
  const netIncomeCur = calcNetIncome(curBalances);
  const netIncomePrior = calcNetIncome(priorBalances);

  // Track which COA accounts have already been claimed by an earlier row
  // (preventing accidental double-counting across overlapping keyword rules).
  const claimedIds = new Set<string>();
  const rowTotals = new Map<string, { cur: number; prior: number }>();

  const evaluated: EvaluatedStatementRow[] = template.rows.map(def => {
    if (def.kind === 'section_header') {
      return { def, current: 0, prior: 0, variance: 0, variancePct: null, verticalPct: null, matchedAccounts: [] };
    }

    if (def.kind === 'account_group') {
      if (def.isNetIncomeLine) {
        rowTotals.set(def.id, { cur: netIncomeCur, prior: netIncomePrior });
        const variance = netIncomeCur - netIncomePrior;
        const variancePct = Math.abs(netIncomePrior) > 0.004 ? (variance / Math.abs(netIncomePrior)) * 100 : null;
        return { def, current: netIncomeCur, prior: netIncomePrior, variance, variancePct, verticalPct: null, matchedAccounts: [] };
      }

      const matchedAccounts: EvaluatedStatementAccount[] = [];
      let sumCur = 0;
      let sumPrior = 0;

      curBalances.forEach(b => {
        const idStr = String(b.account.id);
        // Allow explicit accountIds even if another rule matched; otherwise skip already claimed
        const isExplicit = Boolean(def.accountIds && def.accountIds.includes(idStr));
        if (!isExplicit && claimedIds.has(idStr)) return;
        if (!accountMatchesRow(b.account, def)) return;

        claimedIds.add(idStr);
        const pb = priorById.get(idStr);
        const cSigned = b.endingBalance;
        const pSigned = pb ? pb.endingBalance : 0;
        const cVal = def.sign === 'credit' ? -cSigned : cSigned;
        const pVal = def.sign === 'credit' ? -pSigned : pSigned;

        sumCur += cVal;
        sumPrior += pVal;
        if (Math.abs(cVal) > 0.004 || Math.abs(pVal) > 0.004) {
          matchedAccounts.push({
            accountId: idStr,
            accountName: String(b.account.name || idStr),
            current: cVal,
            prior: pVal,
          });
        }
      });

      rowTotals.set(def.id, { cur: sumCur, prior: sumPrior });
      const variance = sumCur - sumPrior;
      const variancePct = Math.abs(sumPrior) > 0.004 ? (variance / Math.abs(sumPrior)) * 100 : null;
      return { def, current: sumCur, prior: sumPrior, variance, variancePct, verticalPct: null, matchedAccounts };
    }

    if (def.kind === 'subtotal') {
      let sumCur = 0;
      let sumPrior = 0;
      (def.formulaTerms || []).forEach(term => {
        const ref = rowTotals.get(term.rowId);
        if (!ref) return;
        sumCur += ref.cur * term.sign;
        sumPrior += ref.prior * term.sign;
      });
      rowTotals.set(def.id, { cur: sumCur, prior: sumPrior });
      const variance = sumCur - sumPrior;
      const variancePct = Math.abs(sumPrior) > 0.004 ? (variance / Math.abs(sumPrior)) * 100 : null;
      return { def, current: sumCur, prior: sumPrior, variance, variancePct, verticalPct: null, matchedAccounts: [] };
    }

    // ratio row
    const numRef = def.numeratorRowId ? rowTotals.get(def.numeratorRowId) : undefined;
    const denRef = def.denominatorRowId ? rowTotals.get(def.denominatorRowId) : undefined;
    const curRatio = numRef && denRef && Math.abs(denRef.cur) > 0.004 ? (numRef.cur / denRef.cur) * 100 : 0;
    const priorRatio = numRef && denRef && Math.abs(denRef.prior) > 0.004 ? (numRef.prior / denRef.prior) * 100 : 0;
    return {
      def,
      current: curRatio,
      prior: priorRatio,
      variance: curRatio - priorRatio,
      variancePct: null,
      verticalPct: null,
      matchedAccounts: [],
    };
  });

  // Compute vertical analysis % base (Total Assets for BS, first revenue row for P&L)
  let baseTotalCurrent = 0;
  if (template.statementType === 'balance_sheet') {
    baseTotalCurrent = rowTotals.get('tot-assets')?.cur || 0;
  } else {
    const firstRev = evaluated.find(r => r.def.kind === 'account_group' && r.def.sign === 'credit');
    baseTotalCurrent = firstRev?.current || 0;
  }

  evaluated.forEach(r => {
    if (r.def.kind === 'account_group' || r.def.kind === 'subtotal') {
      r.verticalPct = Math.abs(baseTotalCurrent) > 0.004 ? (r.current / baseTotalCurrent) * 100 : null;
    }
  });

  // Identify unmapped active accounts relevant to this statementType (QSW "Missing Accounts" toolbox)
  const relevantTypes =
    template.statementType === 'balance_sheet'
      ? ['asset', 'assets', 'liability', 'liabilities', 'equity', 'equities', 'capital']
      : ['revenue', 'other income', 'cost', 'costs', 'expense', 'expenses', 'other expense'];

  const coa = getCoaAccounts(client);
  const coaIds = new Set(coa.map(a => String(a.id)));
  const unmappedActiveAccounts = curBalances
    .filter(b => {
      const idStr = String(b.account.id);
      if (!coaIds.has(idStr) || claimedIds.has(idStr)) return false;
      if (!relevantTypes.includes(String(b.account.type || '').toLowerCase())) return false;
      return Math.abs(b.endingBalance) > 0.004;
    })
    .map(b => ({
      accountId: String(b.account.id),
      accountName: String(b.account.name || b.account.id),
      accountType: String(b.account.type || ''),
      current: b.endingBalance,
    }));

  return {
    rows: evaluated,
    unmappedActiveAccounts,
    baseTotalCurrent,
    periodLabel,
  };
}
