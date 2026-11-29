// reportEngine.ts — Universal query, filter, grouping, and aggregation engine
// powering CAPOTBOOKS Report Center (built-in industry presets) and Custom
// Report Builder ("Advanced Reporting").

import type { Client, GeneralLedgerAccount, GeneralLedgerEntry } from '../types';
import { entryDateKey, normalizeIsoDate } from './accountingBalances';

export type ReportSourceId =
  | 'gl_entries'
  | 'gl_accounts'
  | 'sales'
  | 'purchases'
  | 'billing_invoices'
  | 'inventory_items'
  | 'inventory_movements'
  | 'journal_vouchers';

export type ReportCategory =
  | 'financial'
  | 'sales'
  | 'billing'
  | 'purchases'
  | 'tax'
  | 'inventory'
  | 'custom';

export type FieldType = 'string' | 'number' | 'currency' | 'percent' | 'date';
export type AggType = 'sum' | 'avg' | 'count' | 'min' | 'max' | 'none';
export type FilterOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'starts_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'is_empty'
  | 'is_not_empty';

export type DatePreset =
  | 'this_year'
  | 'last_year'
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'last_quarter'
  | 'all_time'
  | 'custom';

export interface ReportFieldDef {
  key: string;
  label: string;
  type: FieldType;
  groupable?: boolean;
  defaultAgg?: AggType;
  align?: 'left' | 'right';
}

export interface ReportSourceDef {
  id: ReportSourceId;
  label: string;
  shortLabel: string;
  description: string;
  dateField?: string;
  fields: ReportFieldDef[];
  defaultColumns: string[];
}

export interface ReportFilter {
  id: string;
  field: string;
  operator: FilterOperator;
  value: string;
}

export interface ReportDefinition {
  id: string;
  name: string;
  description: string;
  category: ReportCategory;
  industries: Array<'all' | 'retail' | 'general-services' | 'manufacturing' | 'construction'>;
  sourceId: ReportSourceId;
  columns: string[];
  datePreset: DatePreset;
  customStartDate?: string;
  customEndDate?: string;
  filters: ReportFilter[];
  groupBy?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  isBuiltIn?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ReportResultRow {
  _rowKey: string;
  _drilldownAccountId?: string;
  _drilldownAccountName?: string;
  _groupCount?: number;
  [key: string]: unknown;
}

export interface ReportExecutionResult {
  columns: ReportFieldDef[];
  rows: ReportResultRow[];
  totals: Record<string, number>;
  rawRowCount: number;
  filteredRowCount: number;
  dateRangeLabel: string;
  isGrouped: boolean;
}

const toNum = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

const monthKeyOf = (isoDate: string): string => (isoDate && isoDate.length >= 7 ? isoDate.slice(0, 7) : '');
const yearKeyOf = (isoDate: string): string => (isoDate && isoDate.length >= 4 ? isoDate.slice(0, 4) : '');

export const REPORT_SOURCES: Record<ReportSourceId, ReportSourceDef> = {
  gl_entries: {
    id: 'gl_entries',
    label: 'General Ledger Transactions',
    shortLabel: 'GL Entries',
    description: 'Every debit and credit line posted across all General Ledger accounts.',
    dateField: 'date',
    defaultColumns: ['date', 'accountId', 'accountTitle', 'autoSource', 'ref', 'particulars', 'debit', 'credit'],
    fields: [
      { key: 'date', label: 'Date', type: 'date', groupable: true },
      { key: 'month', label: 'Month', type: 'string', groupable: true },
      { key: 'year', label: 'Year', type: 'string', groupable: true },
      { key: 'accountId', label: 'Account Code', type: 'string', groupable: true },
      { key: 'accountTitle', label: 'Account Title', type: 'string', groupable: true },
      { key: 'accountType', label: 'Account Type', type: 'string', groupable: true },
      { key: 'autoSource', label: 'Source', type: 'string', groupable: true },
      { key: 'postingMode', label: 'Posting Mode', type: 'string', groupable: true },
      { key: 'ref', label: 'Reference', type: 'string', groupable: true },
      { key: 'particulars', label: 'Particulars', type: 'string' },
      { key: 'debit', label: 'Debit', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'credit', label: 'Credit', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'netAmount', label: 'Net (Dr - Cr)', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'absAmount', label: 'Transaction Amt', type: 'currency', defaultAgg: 'sum', align: 'right' },
    ],
  },
  gl_accounts: {
    id: 'gl_accounts',
    label: 'Chart of Accounts & Balances',
    shortLabel: 'GL Accounts',
    description: 'Account-level summary with opening balance, period debits/credits, and ending balance.',
    defaultColumns: ['accountId', 'accountTitle', 'accountType', 'openingBalance', 'totalDebit', 'totalCredit', 'endingBalance', 'entryCount'],
    fields: [
      { key: 'accountId', label: 'Account Code', type: 'string', groupable: true },
      { key: 'accountTitle', label: 'Account Title', type: 'string', groupable: true },
      { key: 'accountType', label: 'Account Type', type: 'string', groupable: true },
      { key: 'normalSide', label: 'Normal Side', type: 'string', groupable: true },
      { key: 'openingBalance', label: 'Opening Balance', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'totalDebit', label: 'Period Debits', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'totalCredit', label: 'Period Credits', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'endingBalance', label: 'Ending Balance', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'entryCount', label: 'Entries', type: 'number', defaultAgg: 'sum', align: 'right' },
    ],
  },
  sales: {
    id: 'sales',
    label: 'Sales & Revenue',
    shortLabel: 'Sales',
    description: 'All recorded sales, cash receipts, output VAT, and BIR EIS statuses.',
    dateField: 'date',
    defaultColumns: ['date', 'ref', 'buyerName', 'paymentType', 'vatType', 'netOfVat', 'outputTax', 'amount'],
    fields: [
      { key: 'date', label: 'Date', type: 'date', groupable: true },
      { key: 'month', label: 'Month', type: 'string', groupable: true },
      { key: 'year', label: 'Year', type: 'string', groupable: true },
      { key: 'ref', label: 'Ref / SI #', type: 'string', groupable: true },
      { key: 'buyerName', label: 'Customer', type: 'string', groupable: true },
      { key: 'buyerTin', label: 'Customer TIN', type: 'string', groupable: true },
      { key: 'paymentType', label: 'Payment Type', type: 'string', groupable: true },
      { key: 'vatType', label: 'VAT Type', type: 'string', groupable: true },
      { key: 'incomeType', label: 'Income Category', type: 'string', groupable: true },
      { key: 'netOfVat', label: 'Net Sales', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'outputTax', label: 'Output VAT', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'amount', label: 'Gross Amount', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'eisStatus', label: 'EIS Status', type: 'string', groupable: true },
      { key: 'desc', label: 'Description', type: 'string' },
    ],
  },
  purchases: {
    id: 'purchases',
    label: 'Purchases & Expenses',
    shortLabel: 'Purchases',
    description: 'Supplier bills, cash disbursements, input VAT, exempt/zero-rated amounts, and EWT/ATC.',
    dateField: 'date',
    defaultColumns: ['date', 'invoiceNo', 'supplierName', 'accountTitle', 'paymentMethod', 'vatType', 'inputTax', 'whtAmount', 'amount'],
    fields: [
      { key: 'date', label: 'Date', type: 'date', groupable: true },
      { key: 'month', label: 'Month', type: 'string', groupable: true },
      { key: 'year', label: 'Year', type: 'string', groupable: true },
      { key: 'invoiceNo', label: 'Invoice / Ref #', type: 'string', groupable: true },
      { key: 'supplierName', label: 'Supplier', type: 'string', groupable: true },
      { key: 'supplierTin', label: 'Supplier TIN', type: 'string', groupable: true },
      { key: 'accountTitle', label: 'Expense / Account', type: 'string', groupable: true },
      { key: 'paymentMethod', label: 'Payment Method', type: 'string', groupable: true },
      { key: 'bankName', label: 'Bank', type: 'string', groupable: true },
      { key: 'entrySource', label: 'Entry Type', type: 'string', groupable: true },
      { key: 'vatType', label: 'VAT Type', type: 'string', groupable: true },
      { key: 'netOfVat', label: 'Net of VAT', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'inputTax', label: 'Input VAT', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'exemptAmount', label: 'Exempt Amt', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'zeroRatedAmount', label: 'Zero-Rated Amt', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'withholdingOption', label: 'Withholding', type: 'string', groupable: true },
      { key: 'atcCode', label: 'ATC Code', type: 'string', groupable: true },
      { key: 'whtRate', label: 'WHT Rate %', type: 'percent', defaultAgg: 'avg', align: 'right' },
      { key: 'whtAmount', label: 'EWT Withheld', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'amount', label: 'Gross Amount', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'transactionDetails', label: 'Details', type: 'string' },
    ],
  },
  billing_invoices: {
    id: 'billing_invoices',
    label: 'Billing Invoices & Receivables',
    shortLabel: 'Billing',
    description: 'Customer invoices, payment status, due dates, overdue days, and recurring schedules.',
    dateField: 'date',
    defaultColumns: ['date', 'dueDate', 'invoiceNo', 'customerName', 'status', 'daysOverdue', 'amount'],
    fields: [
      { key: 'date', label: 'Invoice Date', type: 'date', groupable: true },
      { key: 'month', label: 'Month', type: 'string', groupable: true },
      { key: 'dueDate', label: 'Due Date', type: 'date', groupable: true },
      { key: 'invoiceNo', label: 'Invoice #', type: 'string', groupable: true },
      { key: 'customerName', label: 'Customer', type: 'string', groupable: true },
      { key: 'customerTin', label: 'Customer TIN', type: 'string', groupable: true },
      { key: 'status', label: 'Status', type: 'string', groupable: true },
      { key: 'daysOverdue', label: 'Days Overdue', type: 'number', defaultAgg: 'max', align: 'right' },
      { key: 'vatType', label: 'VAT Type', type: 'string', groupable: true },
      { key: 'netOfVat', label: 'Net Amount', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'outputTax', label: 'Output VAT', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'amount', label: 'Total Billed', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'paymentType', label: 'Payment Method', type: 'string', groupable: true },
      { key: 'datePaid', label: 'Date Paid', type: 'date', groupable: true },
      { key: 'isRecurring', label: 'Recurring', type: 'string', groupable: true },
      { key: 'recurrenceFrequency', label: 'Frequency', type: 'string', groupable: true },
      { key: 'eisStatus', label: 'EIS Status', type: 'string', groupable: true },
      { key: 'description', label: 'Description', type: 'string' },
    ],
  },
  inventory_items: {
    id: 'inventory_items',
    label: 'Inventory Items & Valuation',
    shortLabel: 'Inventory',
    description: 'Current stock on hand, cost & retail valuation, gross margins, and reorder alerts.',
    defaultColumns: ['code', 'name', 'category', 'stockLevel', 'reorderPoint', 'reorderStatus', 'costPrice', 'sellingPrice', 'inventoryValue'],
    fields: [
      { key: 'code', label: 'Item Code', type: 'string', groupable: true },
      { key: 'sku', label: 'SKU', type: 'string', groupable: true },
      { key: 'name', label: 'Item Name', type: 'string', groupable: true },
      { key: 'category', label: 'Category', type: 'string', groupable: true },
      { key: 'unitOfMeasure', label: 'Unit', type: 'string', groupable: true },
      { key: 'location', label: 'Location', type: 'string', groupable: true },
      { key: 'stockLevel', label: 'Qty on Hand', type: 'number', defaultAgg: 'sum', align: 'right' },
      { key: 'reorderPoint', label: 'Reorder Point', type: 'number', defaultAgg: 'sum', align: 'right' },
      { key: 'reorderStatus', label: 'Stock Status', type: 'string', groupable: true },
      { key: 'costPrice', label: 'Unit Cost', type: 'currency', defaultAgg: 'avg', align: 'right' },
      { key: 'sellingPrice', label: 'Selling Price', type: 'currency', defaultAgg: 'avg', align: 'right' },
      { key: 'unitMargin', label: 'Unit Margin', type: 'currency', defaultAgg: 'avg', align: 'right' },
      { key: 'marginPct', label: 'Margin %', type: 'percent', defaultAgg: 'avg', align: 'right' },
      { key: 'inventoryValue', label: 'Inventory Value (Cost)', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'retailValue', label: 'Retail Value', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'genericName', label: 'Generic Name', type: 'string', groupable: true },
    ],
  },
  inventory_movements: {
    id: 'inventory_movements',
    label: 'Inventory Movements & Batches',
    shortLabel: 'Stock Movements',
    description: 'Inbound/outbound stock cards, receiving logs, batch/lot numbers, and expiry dates.',
    dateField: 'date',
    defaultColumns: ['date', 'itemCode', 'itemName', 'type', 'qty', 'unitCost', 'totalValue', 'batchLotNo', 'expiryDate', 'reference'],
    fields: [
      { key: 'date', label: 'Date', type: 'date', groupable: true },
      { key: 'month', label: 'Month', type: 'string', groupable: true },
      { key: 'itemCode', label: 'Item Code', type: 'string', groupable: true },
      { key: 'itemName', label: 'Item Name', type: 'string', groupable: true },
      { key: 'type', label: 'Movement Type', type: 'string', groupable: true },
      { key: 'qty', label: 'Quantity', type: 'number', defaultAgg: 'sum', align: 'right' },
      { key: 'unitCost', label: 'Unit Cost', type: 'currency', defaultAgg: 'avg', align: 'right' },
      { key: 'totalValue', label: 'Total Value', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'reference', label: 'Reference', type: 'string', groupable: true },
      { key: 'supplierName', label: 'Supplier', type: 'string', groupable: true },
      { key: 'batchLotNo', label: 'Batch / Lot #', type: 'string', groupable: true },
      { key: 'expiryDate', label: 'Expiry Date', type: 'date', groupable: true },
      { key: 'notes', label: 'Notes', type: 'string' },
    ],
  },
  journal_vouchers: {
    id: 'journal_vouchers',
    label: 'Journal Vouchers (Manual JVs)',
    shortLabel: 'Journal Vouchers',
    description: 'Manual adjusting, closing, and reclassification journal voucher lines.',
    dateField: 'date',
    defaultColumns: ['date', 'reference', 'memo', 'accountId', 'accountName', 'debit', 'credit'],
    fields: [
      { key: 'date', label: 'Date', type: 'date', groupable: true },
      { key: 'month', label: 'Month', type: 'string', groupable: true },
      { key: 'year', label: 'Year', type: 'string', groupable: true },
      { key: 'reference', label: 'JV Ref #', type: 'string', groupable: true },
      { key: 'memo', label: 'Memo / Narration', type: 'string' },
      { key: 'accountId', label: 'Account Code', type: 'string', groupable: true },
      { key: 'accountName', label: 'Account Name', type: 'string', groupable: true },
      { key: 'debit', label: 'Debit', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'credit', label: 'Credit', type: 'currency', defaultAgg: 'sum', align: 'right' },
      { key: 'netAmount', label: 'Net (Dr - Cr)', type: 'currency', defaultAgg: 'sum', align: 'right' },
    ],
  },
};

export const REPORT_SOURCE_LIST: ReportSourceDef[] = Object.values(REPORT_SOURCES);

export function resolveDatePreset(
  preset: DatePreset,
  customStart?: string,
  customEnd?: string,
  now = new Date()
): { start: string | null; end: string | null; label: string } {
  const y = now.getFullYear();
  const m = now.getMonth(); // 0-indexed
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = (yr: number, mo0: number) => new Date(yr, mo0 + 1, 0).getDate();

  switch (preset) {
    case 'this_year':
      return { start: `${y}-01-01`, end: `${y}-12-31`, label: `Full Year ${y}` };
    case 'last_year':
      return { start: `${y - 1}-01-01`, end: `${y - 1}-12-31`, label: `Full Year ${y - 1}` };
    case 'this_month':
      return {
        start: `${y}-${pad(m + 1)}-01`,
        end: `${y}-${pad(m + 1)}-${pad(lastDay(y, m))}`,
        label: now.toLocaleString(undefined, { month: 'long', year: 'numeric' }),
      };
    case 'last_month': {
      const lm = new Date(y, m - 1, 1);
      const ly = lm.getFullYear();
      const lmo = lm.getMonth();
      return {
        start: `${ly}-${pad(lmo + 1)}-01`,
        end: `${ly}-${pad(lmo + 1)}-${pad(lastDay(ly, lmo))}`,
        label: lm.toLocaleString(undefined, { month: 'long', year: 'numeric' }),
      };
    }
    case 'this_quarter': {
      const q = Math.floor(m / 3);
      const sm = q * 3;
      const em = sm + 2;
      return {
        start: `${y}-${pad(sm + 1)}-01`,
        end: `${y}-${pad(em + 1)}-${pad(lastDay(y, em))}`,
        label: `Q${q + 1} ${y}`,
      };
    }
    case 'last_quarter': {
      const q = Math.floor(m / 3) - 1;
      const qy = q < 0 ? y - 1 : y;
      const qq = q < 0 ? 3 : q;
      const sm = qq * 3;
      const em = sm + 2;
      return {
        start: `${qy}-${pad(sm + 1)}-01`,
        end: `${qy}-${pad(em + 1)}-${pad(lastDay(qy, em))}`,
        label: `Q${qq + 1} ${qy}`,
      };
    }
    case 'custom': {
      const s = customStart ? normalizeIsoDate(customStart) : null;
      const e = customEnd ? normalizeIsoDate(customEnd) : null;
      const label = s && e ? `${s} to ${e}` : s ? `From ${s}` : e ? `Through ${e}` : 'Custom Range';
      return { start: s, end: e, label };
    }
    case 'all_time':
    default:
      return { start: null, end: null, label: 'All Dates' };
  }
}

export function extractSourceRows(
  client: Client,
  sourceId: ReportSourceId,
  dateRange?: { start: string | null; end: string | null }
): ReportResultRow[] {
  const todayIso = new Date().toISOString().slice(0, 10);

  switch (sourceId) {
    case 'gl_entries': {
      const rows: ReportResultRow[] = [];
      (client.glAccounts || []).forEach((acct: GeneralLedgerAccount) => {
        const accountId = String(acct.accountId || acct.id || '');
        const accountTitle = acct.accountTitle || accountId;
        const accountType = acct.accountType || 'Uncategorized';
        (acct.entries || []).forEach((e: GeneralLedgerEntry, idx: number) => {
          const date = entryDateKey(e);
          const debit = toNum(e.debit);
          const credit = toNum(e.credit);
          rows.push({
            _rowKey: `${accountId}-${e.id || idx}`,
            _drilldownAccountId: accountId,
            _drilldownAccountName: accountTitle,
            date,
            month: monthKeyOf(date),
            year: yearKeyOf(date),
            accountId,
            accountTitle,
            accountType,
            autoSource: e.autoSource || 'Manual GL',
            postingMode: e.auto ? 'Auto-Posted' : 'Manual',
            ref: e.refDr || e.refCr || '',
            particulars: e.particularsDr || e.particularsCr || '',
            debit,
            credit,
            netAmount: debit - credit,
            absAmount: Math.max(debit, credit),
          });
        });
      });
      return rows;
    }

    case 'gl_accounts': {
      return (client.glAccounts || []).map((acct: GeneralLedgerAccount) => {
        const accountId = String(acct.accountId || acct.id || '');
        const accountTitle = acct.accountTitle || accountId;
        const entries = (acct.entries || []).filter((e: GeneralLedgerEntry) => {
          if (!dateRange?.start && !dateRange?.end) return true;
          const d = entryDateKey(e);
          if (!d) return true;
          if (dateRange.start && d < dateRange.start) return false;
          if (dateRange.end && d > dateRange.end) return false;
          return true;
        });
        const totalDebit = entries.reduce((s, e) => s + toNum(e.debit), 0);
        const totalCredit = entries.reduce((s, e) => s + toNum(e.credit), 0);
        const opening = toNum(acct.openingBalance);
        const signedOpening = acct.normalSide === 'credit' ? -Math.abs(opening) : opening;
        const endingBalance = signedOpening + totalDebit - totalCredit;
        return {
          _rowKey: accountId,
          _drilldownAccountId: accountId,
          _drilldownAccountName: accountTitle,
          accountId,
          accountTitle,
          accountType: acct.accountType || 'Uncategorized',
          normalSide: acct.normalSide || 'debit',
          openingBalance: signedOpening,
          totalDebit,
          totalCredit,
          endingBalance,
          entryCount: entries.length,
        };
      });
    }

    case 'sales': {
      return (client.sales || []).map((s, idx) => {
        const date = normalizeIsoDate(s.date);
        return {
          _rowKey: String(s.id ?? idx),
          date,
          month: monthKeyOf(date),
          year: yearKeyOf(date),
          ref: s.ref || '',
          buyerName: s.buyerName || 'Walk-in / Unspecified',
          buyerTin: s.buyerTin || '',
          paymentType: s.paymentType || 'Cash',
          vatType: s.vatType || 'non-vat',
          incomeType: s.incomeType || 'Sales',
          netOfVat: toNum(s.netOfVat || s.amount),
          outputTax: toNum(s.outputTax),
          amount: toNum(s.amount),
          eisStatus: s.eisStatus || 'Not Transmitted',
          desc: s.desc || '',
        };
      });
    }

    case 'purchases': {
      return (client.purchases || []).map((p, idx) => {
        const date = normalizeIsoDate(p.date);
        const amount = toNum(p.amount);
        const inputTax = toNum(p.inputTax);
        return {
          _rowKey: String(p.id ?? idx),
          date,
          month: monthKeyOf(date),
          year: yearKeyOf(date),
          invoiceNo: p.invoiceNo || '',
          supplierName: p.supplierName || 'Unspecified Supplier',
          supplierTin: p.supplierTin || '',
          accountTitle: p.accountTitle || 'Uncategorized Expense',
          paymentMethod: p.paymentMethod || 'Cash',
          bankName: p.bankName || '',
          entrySource: p.entrySource || 'invoiced',
          vatType: p.vatType || 'non-vat',
          netOfVat: Math.max(0, amount - inputTax),
          inputTax,
          exemptAmount: toNum(p.exemptAmount),
          zeroRatedAmount: toNum(p.zeroRatedAmount),
          withholdingOption: p.withholdingOption || 'w/o',
          atcCode: p.atcCode || '',
          whtRate: toNum(p.whtRate),
          whtAmount: toNum(p.whtAmount),
          amount,
          transactionDetails: p.transactionDetails || '',
        };
      });
    }

    case 'billing_invoices': {
      const todayMs = new Date(todayIso).getTime();
      return (client.billingInvoices || []).map((inv, idx) => {
        const date = normalizeIsoDate(inv.date);
        const dueDate = normalizeIsoDate(inv.dueDate);
        let daysOverdue = 0;
        if (inv.status !== 'Paid' && dueDate) {
          const diff = Math.floor((todayMs - new Date(dueDate).getTime()) / 86400000);
          daysOverdue = diff > 0 ? diff : 0;
        }
        return {
          _rowKey: String(inv.id || idx),
          date,
          month: monthKeyOf(date),
          dueDate,
          invoiceNo: inv.invoiceNo || '',
          customerName: inv.customerName || 'Unspecified Customer',
          customerTin: inv.customerTin || '',
          status: inv.status || 'Outstanding',
          daysOverdue,
          vatType: inv.vatType || 'non-vat',
          netOfVat: toNum(inv.netOfVat || inv.amount),
          outputTax: toNum(inv.outputTax),
          amount: toNum(inv.amount),
          paymentType: inv.paymentType || '',
          datePaid: inv.datePaid ? normalizeIsoDate(inv.datePaid) : '',
          isRecurring: inv.isRecurring ? 'Yes' : 'No',
          recurrenceFrequency: inv.recurrenceFrequency || '',
          eisStatus: inv.eisStatus || 'Not Transmitted',
          description: inv.description || '',
        };
      });
    }

    case 'inventory_items': {
      return (client.inventoryItems || []).map((item, idx) => {
        const qty = toNum(item.stockLevel ?? item.quantityOnHand);
        const cost = toNum(item.costPrice ?? item.unitCost);
        const sell = toNum(item.sellingPrice);
        const reorder = toNum(item.reorderPoint);
        const unitMargin = sell - cost;
        const marginPct = sell > 0 ? (unitMargin / sell) * 100 : 0;
        const reorderStatus = qty <= 0 ? 'Out of Stock' : qty <= reorder ? 'Low Stock' : 'In Stock';
        const genericName = String(item.customFields?.genericName || '');
        return {
          _rowKey: String(item.id || idx),
          code: item.code || '',
          sku: item.sku || '',
          name: item.name || '',
          category: item.category || 'Merchandise',
          unitOfMeasure: item.unitOfMeasure || 'pcs',
          location: item.location || '',
          stockLevel: qty,
          reorderPoint: reorder,
          reorderStatus,
          costPrice: cost,
          sellingPrice: sell,
          unitMargin,
          marginPct,
          inventoryValue: qty * cost,
          retailValue: qty * sell,
          genericName,
        };
      });
    }

    case 'inventory_movements': {
      return (client.inventoryMovements || []).map((m, idx) => {
        const date = normalizeIsoDate(m.date);
        const qty = toNum(m.qty ?? m.quantity);
        const unitCost = toNum(m.unitCost);
        return {
          _rowKey: String(m.id || idx),
          date,
          month: monthKeyOf(date),
          itemCode: m.itemCode || '',
          itemName: m.itemName || '',
          type: m.type || 'Inbound',
          qty,
          unitCost,
          totalValue: toNum(m.totalValue || qty * unitCost),
          reference: m.reference || '',
          supplierName: m.supplierName || '',
          batchLotNo: m.batchLotNo || '',
          expiryDate: m.expiryDate ? normalizeIsoDate(m.expiryDate) : '',
          notes: m.notes || '',
        };
      });
    }

    case 'journal_vouchers': {
      const rows: ReportResultRow[] = [];
      (client.journalVouchers || []).forEach((jv, jIdx) => {
        const date = normalizeIsoDate(jv.date);
        (jv.lines || []).forEach((line, lIdx) => {
          const debit = toNum(line.debit);
          const credit = toNum(line.credit);
          rows.push({
            _rowKey: `${jv.id || jIdx}-${line.id || lIdx}`,
            _drilldownAccountId: line.accountId,
            _drilldownAccountName: line.accountName,
            date,
            month: monthKeyOf(date),
            year: yearKeyOf(date),
            reference: jv.reference || '',
            memo: jv.memo || '',
            accountId: line.accountId || '',
            accountName: line.accountName || '',
            debit,
            credit,
            netAmount: debit - credit,
          });
        });
      });
      return rows;
    }
  }
}

function matchesFilter(row: ReportResultRow, filter: ReportFilter, fieldDef?: ReportFieldDef): boolean {
  const raw = row[filter.field];
  const str = String(raw ?? '').trim();
  const target = String(filter.value ?? '').trim();

  switch (filter.operator) {
    case 'is_empty':
      return str === '' || str === '0' && (fieldDef?.type === 'currency' || fieldDef?.type === 'number');
    case 'is_not_empty':
      return str !== '' && !(str === '0' && (fieldDef?.type === 'currency' || fieldDef?.type === 'number'));
    case 'equals':
      if (fieldDef?.type === 'number' || fieldDef?.type === 'currency' || fieldDef?.type === 'percent') {
        return Math.abs(toNum(raw) - toNum(target)) < 0.005;
      }
      return str.toLowerCase() === target.toLowerCase();
    case 'not_equals':
      if (fieldDef?.type === 'number' || fieldDef?.type === 'currency' || fieldDef?.type === 'percent') {
        return Math.abs(toNum(raw) - toNum(target)) >= 0.005;
      }
      return str.toLowerCase() !== target.toLowerCase();
    case 'contains':
      return str.toLowerCase().includes(target.toLowerCase());
    case 'starts_with':
      return str.toLowerCase().startsWith(target.toLowerCase());
    case 'gt':
      return fieldDef?.type === 'date' ? str > target : toNum(raw) > toNum(target);
    case 'gte':
      return fieldDef?.type === 'date' ? str >= target : toNum(raw) >= toNum(target);
    case 'lt':
      return fieldDef?.type === 'date' ? str < target : toNum(raw) < toNum(target);
    case 'lte':
      return fieldDef?.type === 'date' ? str <= target : toNum(raw) <= toNum(target);
    default:
      return true;
  }
}

export function executeReport(
  client: Client | null,
  def: ReportDefinition,
  quickSearch = ''
): ReportExecutionResult {
  const source = REPORT_SOURCES[def.sourceId];
  const dateRange = resolveDatePreset(def.datePreset, def.customStartDate, def.customEndDate);

  if (!client || !source) {
    return {
      columns: [],
      rows: [],
      totals: {},
      rawRowCount: 0,
      filteredRowCount: 0,
      dateRangeLabel: dateRange.label,
      isGrouped: false,
    };
  }

  const fieldMap = new Map<string, ReportFieldDef>(source.fields.map(f => [f.key, f]));
  const rawRows = extractSourceRows(client, def.sourceId, dateRange);

  // 1. Date range filter (for sources with a dateField)
  let filtered = rawRows;
  if (source.dateField && (dateRange.start || dateRange.end)) {
    const df = source.dateField;
    filtered = filtered.filter(r => {
      const d = String(r[df] ?? '');
      if (!d) return false;
      if (dateRange.start && d < dateRange.start) return false;
      if (dateRange.end && d > dateRange.end) return false;
      return true;
    });
  }

  // 2. Dynamic field filters
  if (def.filters && def.filters.length > 0) {
    filtered = filtered.filter(r =>
      def.filters.every(f => matchesFilter(r, f, fieldMap.get(f.field)))
    );
  }

  // 3. Determine visible columns
  const selectedKeys = (def.columns && def.columns.length > 0 ? def.columns : source.defaultColumns)
    .filter(k => fieldMap.has(k));

  let columns: ReportFieldDef[] = selectedKeys.map(k => fieldMap.get(k)!);
  let outputRows: ReportResultRow[] = filtered;
  const isGrouped = Boolean(def.groupBy && fieldMap.has(def.groupBy));

  // 4. Grouping & aggregation
  if (isGrouped && def.groupBy) {
    const groupField = fieldMap.get(def.groupBy)!;
    const numericCols = columns.filter(
      c => c.key !== groupField.key && (c.type === 'currency' || c.type === 'number' || c.type === 'percent')
    );
    const groupedMap = new Map<string, ReportResultRow[]>();

    filtered.forEach(r => {
      const gVal = String(r[groupField.key] ?? '').trim() || '(Blank)';
      const bucket = groupedMap.get(gVal);
      if (bucket) bucket.push(r);
      else groupedMap.set(gVal, [r]);
    });

    const countCol: ReportFieldDef = {
      key: '_groupCount',
      label: 'Records',
      type: 'number',
      defaultAgg: 'sum',
      align: 'right',
    };
    columns = [groupField, countCol, ...numericCols];

    outputRows = Array.from(groupedMap.entries()).map(([gVal, items]) => {
      const row: ReportResultRow = {
        _rowKey: `grp-${gVal}`,
        _groupCount: items.length,
        [groupField.key]: gVal,
      };
      if (groupField.key === 'accountId' || groupField.key === 'accountTitle') {
        row._drilldownAccountId = items[0]?._drilldownAccountId;
        row._drilldownAccountName = items[0]?._drilldownAccountName;
      }
      numericCols.forEach(col => {
        const vals = items.map(it => toNum(it[col.key]));
        const agg = col.defaultAgg || 'sum';
        if (agg === 'avg') {
          row[col.key] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
        } else if (agg === 'max') {
          row[col.key] = vals.length > 0 ? Math.max(...vals) : 0;
        } else if (agg === 'min') {
          row[col.key] = vals.length > 0 ? Math.min(...vals) : 0;
        } else {
          row[col.key] = vals.reduce((a, b) => a + b, 0);
        }
      });
      return row;
    });
  }

  // 5. Quick search across visible columns
  const q = quickSearch.trim().toLowerCase();
  if (q) {
    outputRows = outputRows.filter(r =>
      columns.some(c => String(r[c.key] ?? '').toLowerCase().includes(q))
    );
  }

  // 6. Sorting
  if (def.sortBy && columns.some(c => c.key === def.sortBy)) {
    const sortCol = columns.find(c => c.key === def.sortBy)!;
    const dir = def.sortDir === 'asc' ? 1 : -1;
    outputRows = outputRows.slice().sort((a, b) => {
      if (sortCol.type === 'currency' || sortCol.type === 'number' || sortCol.type === 'percent') {
        return (toNum(a[sortCol.key]) - toNum(b[sortCol.key])) * dir;
      }
      return String(a[sortCol.key] ?? '').localeCompare(String(b[sortCol.key] ?? '')) * dir;
    });
  }

  // 7. Grand totals
  const totals: Record<string, number> = {};
  columns.forEach(col => {
    if (col.type === 'currency' || col.type === 'number') {
      totals[col.key] = outputRows.reduce((s, r) => s + toNum(r[col.key]), 0);
    } else if (col.type === 'percent' && outputRows.length > 0) {
      totals[col.key] = outputRows.reduce((s, r) => s + toNum(r[col.key]), 0) / outputRows.length;
    }
  });

  return {
    columns,
    rows: outputRows,
    totals,
    rawRowCount: rawRows.length,
    filteredRowCount: filtered.length,
    dateRangeLabel: dateRange.label,
    isGrouped,
  };
}

export function formatReportCell(value: unknown, type: FieldType): string {
  if (value === null || value === undefined || value === '') return '—';
  if (type === 'currency') {
    const n = toNum(value);
    const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return n < -0.004 ? `-${abs}` : abs;
  }
  if (type === 'percent') {
    return `${toNum(value).toFixed(1)}%`;
  }
  if (type === 'number') {
    const n = toNum(value);
    return Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return String(value);
}
