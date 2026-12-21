import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { Upload, FileSpreadsheet, CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAccounting } from '../context/AccountingContext';
import { getLocalTodayIso } from '../lib/utils';
import type { BillingInvoice, BillingInvoiceLineItem, TinEntry } from '../types';

export interface SoaExcelImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported?: (count: number) => void;
}

type SoaLegendCode = 'RF' | 'SF' | 'OS' | 'OI' | 'AR' | 'MS' | 'PD' | string;
type PdTreatment = 'payment_only' | 'income' | 'advance';

interface ParsedSoaSheetMeta {
  sheetName: string;
  customerName: string;
  customerTin: string;
  customerAddress: string;
  clientCode: string;
  matchedLibraryEntry: boolean;
  statementDate: string;
  balanceDue: number;
}

interface ParsedSoaInvoice {
  key: string;
  sheetName: string;
  customerName: string;
  customerTin: string;
  customerAddress: string;
  clientCode: string;
  invoiceNo: string;
  date: string;
  types: SoaLegendCode[];
  lineItems: BillingInvoiceLineItem[];
  netOfVat: number;
  outputTax: number;
  advancesAmount: number;
  miscAmount: number;
  grossAmount: number;
  paymentAmount: number;
  payments: Array<{ id: string; date: string; amount: number; paymentType: string; reference?: string }>;
  vatType: string;
  status: 'Outstanding' | 'Partial' | 'Paid';
  description: string;
  hasPdCharge: boolean;
  pdBaseAmount: number;
  pdVatAmount: number;
  pdTreatment: PdTreatment;
  pdAutoReason?: string;
  pdRawDescriptions: string[];
  isDuplicate: boolean;
  selected: boolean;
}

const DEFAULT_LEGEND_LABELS: Record<string, string> = {
  RF: "Retainer's Fee",
  SF: 'Service - AITR',
  OS: 'Other Service Fees',
  OI: 'Other Income',
  AR: 'Client Advances (BIR/SSS/PHIC/HDMF/SEC/DTI/Permit)',
  MS: 'Miscellaneous',
  PD: 'Payment',
};

const round2 = (n: number) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const peso = (n: number) => `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function toSafeIsoDate(y: number, m: number, d: number): string {
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return '';
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const safeDay = Math.min(d, maxDay);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

function parseExcelDate(val: unknown): string {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return toSafeIsoDate(val.getFullYear(), val.getMonth() + 1, val.getDate());
  }
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    epoch.setUTCDate(epoch.getUTCDate() + Math.floor(val));
    return toSafeIsoDate(epoch.getUTCFullYear(), epoch.getUTCMonth() + 1, epoch.getUTCDate());
  }
  const s = String(val ?? '').trim();
  if (!s) return '';
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) return toSafeIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return toSafeIsoDate(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return '';
}

function formatImportError(err: unknown): string {
  if (!err) return 'Unknown error';
  if (err instanceof Error) return err.message;
  if (typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const parts = [e.message, e.details, e.hint, e.code ? `(${e.code})` : ''].filter(Boolean).map(String);
    if (parts.length > 0) return parts.join(' — ');
    try { return JSON.stringify(err); } catch { /* ignore */ }
  }
  return String(err);
}

function parseAmount(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const s = String(val ?? '').replace(/[₱$,\s]/g, '').trim();
  if (!s || s === '-' || s === '.') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function isVatLine(desc: string): boolean {
  const d = desc.trim().toLowerCase();
  return d === 'vat' || d === 'output vat' || d === '12% vat' || d === 'vat (12%)' || /^vat\b/.test(d);
}

const normalizeMatchKey = (val?: string | null): string =>
  String(val || '').trim().replace(/\s+/g, ' ').toLowerCase();

function findMatchingTinCustomer(
  customers: TinEntry[],
  clientCode: string,
  customerName: string,
): TinEntry | undefined {
  const codeKey = normalizeMatchKey(clientCode);
  const nameKey = normalizeMatchKey(customerName);
  if (codeKey) {
    const byId = customers.find((c) => normalizeMatchKey(c.clientId) === codeKey);
    if (byId) return byId;
  }
  if (nameKey) {
    const byName = customers.find((c) => normalizeMatchKey(c.name) === nameKey);
    if (byName) return byName;
    const byTrade = customers.find((c) => normalizeMatchKey(c.tradeName) === nameKey);
    if (byTrade) return byTrade;
  }
  return undefined;
}


function applyPdTreatment(inv: ParsedSoaInvoice, treatment: PdTreatment): ParsedSoaInvoice {
  if (!inv.hasPdCharge) return inv;
  const base = round2(inv.pdBaseAmount);
  const vat = round2(inv.pdVatAmount);
  const totalPd = round2(base + vat);
  const labelText = inv.pdRawDescriptions.length > 0 ? inv.pdRawDescriptions.join('; ') : 'Settled Payment';

  if (treatment === 'income') {
    const lineItems: BillingInvoiceLineItem[] = (inv.pdRawDescriptions.length > 0 ? inv.pdRawDescriptions : ['Settled Fee']).map((d, idx) => ({
      id: `li_pd_inc_${inv.invoiceNo}_${idx}`,
      description: `[PD-Income] ${d}`,
      qty: 1,
      unitPrice: idx === 0 ? base : 0,
      amount: idx === 0 ? base : 0,
      natureBilling: 'Income',
      lineKind: 'fee',
    }));
    const status: ParsedSoaInvoice['status'] =
      inv.paymentAmount >= totalPd - 0.004 && totalPd > 0 ? 'Paid' : inv.paymentAmount > 0 ? 'Partial' : 'Outstanding';
    return {
      ...inv,
      pdTreatment: 'income',
      netOfVat: base,
      outputTax: vat,
      advancesAmount: 0,
      grossAmount: totalPd,
      vatType: vat > 0 ? 'VAT' : 'Non-VAT',
      status,
      lineItems,
      description: `[PD-Income] ${labelText}`.slice(0, 220),
    };
  }

  if (treatment === 'advance') {
    const lineItems: BillingInvoiceLineItem[] = [
      {
        id: `li_pd_adv_${inv.invoiceNo}`,
        description: `[PD-Advance] ${labelText}`,
        qty: 1,
        unitPrice: totalPd,
        amount: totalPd,
        natureBilling: 'Advances',
        lineKind: 'client_advance',
      },
    ];
    const status: ParsedSoaInvoice['status'] =
      inv.paymentAmount >= totalPd - 0.004 && totalPd > 0 ? 'Paid' : inv.paymentAmount > 0 ? 'Partial' : 'Outstanding';
    return {
      ...inv,
      pdTreatment: 'advance',
      netOfVat: 0,
      outputTax: 0,
      advancesAmount: totalPd,
      grossAmount: totalPd,
      vatType: 'Exempt',
      status,
      lineItems,
      description: `[PD-Advance] ${labelText}`.slice(0, 220),
    };
  }

  // Default: payment_only — NEVER automatically booked as income or Output VAT
  const settleAmt = round2(inv.paymentAmount > 0 ? inv.paymentAmount : totalPd);
  const lineItems: BillingInvoiceLineItem[] = [
    {
      id: `li_pd_pay_${inv.invoiceNo}`,
      description: `[PD-Payment Only] ${labelText}`,
      qty: 1,
      unitPrice: settleAmt,
      amount: settleAmt,
      natureBilling: 'Advances',
      lineKind: 'client_advance',
    },
  ];
  return {
    ...inv,
    pdTreatment: 'payment_only',
    netOfVat: 0,
    outputTax: 0,
    advancesAmount: 0,
    grossAmount: settleAmt,
    vatType: 'Exempt',
    status: 'Paid',
    lineItems,
    description: `[PD-Payment Only] ${labelText}`.slice(0, 220),
  };
}


const MONTH_YEAR_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[-/]?\s*\d{2,4}\b/gi;
const ADVANCE_DESC_RE = /\b(bir|sss|phic|philhealth|hdmf|pag[\s-]?ibig|sec|dti|permit|mayor|barangay|penalty|penalties|surcharge|compromise|advance|reimburs|tax payment|withholding)\b/i;

const normalizeDescPattern = (s: string): string =>
  String(s || '')
    .replace(/^\[[A-Z0-9-]+\]\s*/i, '')
    .replace(MONTH_YEAR_RE, '<period>')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

function inferPdTreatmentFromHistory(
  pdInv: ParsedSoaInvoice,
  sheetNonPdInvoices: ParsedSoaInvoice[],
  existingClientInvoices: BillingInvoice[],
): { treatment: PdTreatment; reason: string } {
  const descJoined = pdInv.pdRawDescriptions.join(' ').trim();
  const pdPattern = normalizeDescPattern(descJoined);
  const pdBase = round2(pdInv.pdBaseAmount);
  const custKey = normalizeMatchKey(pdInv.customerName);

  // Build unified history of prior invoices for this customer (sheet + saved Billing history)
  type HistEntry = { kind: 'income' | 'advance'; pattern: string; baseAmount: number; hasVat: boolean };
  const history: HistEntry[] = [];

  for (const prev of sheetNonPdInvoices) {
    if (normalizeMatchKey(prev.customerName) !== custKey) continue;
    const isAdv = prev.advancesAmount > 0 && prev.netOfVat <= 0;
    history.push({
      kind: isAdv ? 'advance' : 'income',
      pattern: normalizeDescPattern(prev.description),
      baseAmount: round2(isAdv ? prev.advancesAmount : prev.netOfVat),
      hasVat: prev.outputTax > 0,
    });
  }

  for (const saved of existingClientInvoices) {
    if (normalizeMatchKey(saved.customerName) !== custKey) continue;
    const savedLines = Array.isArray(saved.lineItems) ? saved.lineItems : [];
    const hasAdvLine = savedLines.some((li) => li.natureBilling === 'Advances' || li.lineKind === 'client_advance');
    const isAdv = hasAdvLine && Number(saved.netOfVat || 0) <= 0;
    history.push({
      kind: isAdv ? 'advance' : 'income',
      pattern: normalizeDescPattern(saved.description || savedLines.map((l) => l.description).join(' ')),
      baseAmount: round2(isAdv ? Number(saved.amount || 0) : Number(saved.netOfVat || saved.amount || 0)),
      hasVat: Number(saved.outputTax || 0) > 0,
    });
  }

  // 1. Explicit advance keywords (BIR/SSS/PHIC/HDMF/SEC/DTI/Permit/Penalties) -> Client Advance
  if (ADVANCE_DESC_RE.test(descJoined) && pdInv.pdVatAmount <= 0) {
    return { treatment: 'advance', reason: 'Auto: advance/gov keyword' };
  }

  // 2. Match previous invoices by normalized description pattern (e.g. "<period>" retainer) or exact base amount
  if (history.length > 0) {
    const patternMatches = pdPattern
      ? history.filter((h) => h.pattern && (h.pattern === pdPattern || h.pattern.includes(pdPattern) || pdPattern.includes(h.pattern)))
      : [];
    if (patternMatches.length > 0) {
      const incCount = patternMatches.filter((h) => h.kind === 'income').length;
      const advCount = patternMatches.length - incCount;
      const winner: PdTreatment = incCount >= advCount ? 'income' : 'advance';
      return { treatment: winner, reason: `Auto: matched prev. ${winner === 'income' ? 'Income' : 'Advance'} (${Math.max(incCount, advCount)}x)` };
    }

    const amtMatches = pdBase > 0 ? history.filter((h) => Math.abs(h.baseAmount - pdBase) < 0.01) : [];
    if (amtMatches.length > 0) {
      const incCount = amtMatches.filter((h) => h.kind === 'income').length;
      const advCount = amtMatches.length - incCount;
      const winner: PdTreatment = incCount >= advCount ? 'income' : 'advance';
      return { treatment: winner, reason: `Auto: matched prev. amount (${winner === 'income' ? 'Income' : 'Advance'})` };
    }
  }

  // 3. Explicit paired VAT line on PD invoice -> Income
  if (pdInv.pdVatAmount > 0) {
    return { treatment: 'income', reason: 'Auto: paired VAT line' };
  }

  // 4. Fallback to what this customer's invoices are mostly recorded as
  if (history.length > 0) {
    const incTotal = history.filter((h) => h.kind === 'income').length;
    const advTotal = history.length - incTotal;
    const winner: PdTreatment = incTotal >= advTotal ? 'income' : 'advance';
    return { treatment: winner, reason: `Auto: mostly ${winner === 'income' ? 'Income' : 'Advance'} (${Math.max(incTotal, advTotal)}/${history.length})` };
  }

  return { treatment: 'payment_only', reason: 'Auto: no prior history' };
}

function parseSoaWorkbook(
  workbook: XLSX.WorkBook,
  existingInvoiceNos: Set<string>,
  customerLibrary: TinEntry[],
  existingBillingInvoices: BillingInvoice[],
): { sheets: ParsedSoaSheetMeta[]; invoices: ParsedSoaInvoice[]; legend: Record<string, string> } {
  const sheets: ParsedSoaSheetMeta[] = [];
  const invoices: ParsedSoaInvoice[] = [];
  const seenWorkbookInvoiceNos = new Set<string>();
  const legend: Record<string, string> = { ...DEFAULT_LEGEND_LABELS };
  const today = getLocalTodayIso();

  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: null, raw: true });
    if (!rows.length) continue;

    // 1. Extract metadata (Bill To, Address, Client ID, Statement Date, Balance Due, Legend)
    let customerName = '';
    let customerAddress = '';
    let clientCode = '';
    let statementDate = today;
    let balanceDue = 0;

    let headerRowIdx = -1;
    let colDate = 0;
    let colType = 1;
    let colInv = 2;
    let colReceipt = 3;
    let colDesc = 4;
    let colPay = 5;
    let colAmt = 6;

    for (let r = 0; r < Math.min(rows.length, 40); r++) {
      const row = rows[r] || [];
      const rowText = row.map((c) => String(c ?? '').trim());
      const lowerText = rowText.map((s) => s.toLowerCase());

      // Detect "Bill To:" label and capture customer name + next row address (bounded to left columns)
      const billToIdx = lowerText.findIndex((s) => s === 'bill to:' || s === 'bill to');
      if (billToIdx >= 0) {
        const maxBillCol = Math.min(row.length, billToIdx + 5);
        for (let c = billToIdx + 1; c < maxBillCol; c++) {
          const rawCell = row[c];
          if (rawCell instanceof Date) continue;
          const s = rowText[c];
          if (s && !/statement|client id|gmt[+-]|^(RF|SF|OS|OI|AR|MS|PD)$/i.test(s)) {
            if (!customerName) customerName = s;
            break;
          }
        }
        const nextRowRaw = rows[r + 1] || [];
        const nextRow = nextRowRaw.map((c) => String(c ?? '').trim());
        const maxAddrCol = Math.min(nextRow.length, billToIdx + 5);
        for (let c = billToIdx + 1; c < maxAddrCol; c++) {
          if (nextRowRaw[c] instanceof Date) continue;
          const s = nextRow[c];
          if (s && s.length > 3 && !/statement|client id|gmt[+-]|^\d{1,5}$|^(RF|SF|OS|OI|AR|MS|PD)$/i.test(s)) {
            if (!customerAddress) customerAddress = s;
            break;
          }
        }
      }

      // Detect Statement Date / Client ID / Balance Due
      for (let c = 0; c < row.length; c++) {
        const lbl = lowerText[c];
        if (!lbl) continue;
        if (lbl === 'client id' || lbl === 'client code') {
          const val = rowText[c + 1];
          if (val) clientCode = val;
        } else if (lbl === 'statement date') {
          const dt = parseExcelDate(row[c + 1]);
          if (dt) statementDate = dt;
        } else if (lbl === 'balance due') {
          balanceDue = parseAmount(row[c + 1]);
        } else if (/^(RF|SF|OS|OI|AR|MS|PD)$/.test(rowText[c].toUpperCase()) && c >= 7) {
          const code = rowText[c].toUpperCase();
          const meaning = rowText.slice(c + 1).find((s) => s.length > 0);
          if (meaning) legend[code] = meaning;
        }
      }

      // Detect Account Activity header row
      const hasDate = lowerText.some((s) => s === 'date');
      const hasInv = lowerText.some((s) => s.includes('invoice'));
      const hasAmt = lowerText.some((s) => s === 'amount');
      if (hasDate && (hasInv || hasAmt)) {
        headerRowIdx = r;
        lowerText.forEach((s, idx) => {
          if (s === 'date') colDate = idx;
          else if (s === 'type') colType = idx;
          else if (s.includes('invoice')) colInv = idx;
          else if (s.includes('receipt') || s === 'or' || s === 'cr') colReceipt = idx;
          else if (s.includes('description') || s === 'particulars') colDesc = idx;
          else if (s.includes('payment')) colPay = idx;
          else if (s === 'amount') colAmt = idx;
        });
        break;
      }
    }

    if (headerRowIdx < 0) continue;
    const resolvedCustomer = customerName || sheetName;
    const matchedCustomer = findMatchingTinCustomer(customerLibrary, clientCode, resolvedCustomer);
    const resolvedTin = matchedCustomer?.tin || '';
    const resolvedAddress = customerAddress || matchedCustomer?.address || '';
    const sheetMeta: ParsedSoaSheetMeta = {
      sheetName,
      customerName: resolvedCustomer,
      customerTin: resolvedTin,
      customerAddress: resolvedAddress,
      clientCode,
      matchedLibraryEntry: !!matchedCustomer,
      statementDate,
      balanceDue,
    };
    const beforeSheetInvoiceCount = invoices.length;

    // 2. Group activity rows by Invoice No. (or synthetic standalone payment/unnumbered key)
    const grouped = new Map<string, ParsedSoaInvoice>();
    let lastInvoiceKey = '';

    for (let r = headerRowIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const dt = parseExcelDate(row[colDate]);
      const rawType = String(row[colType] ?? '').trim().toUpperCase();
      const rawInv = String(row[colInv] ?? '').trim();
      const rawReceipt = String(row[colReceipt] ?? '').trim();
      const desc = String(row[colDesc] ?? '').trim();
      const payAmt = parseAmount(row[colPay]);
      const amt = parseAmount(row[colAmt]);

      if (!dt && !rawType && !rawInv && !desc && payAmt === 0 && amt === 0) continue;
      if (/^balance\s+forwarded$/i.test(desc) || /^total$/i.test(desc)) continue;

      // A row with TYPE='PD' AND AMOUNT > 0 (e.g. a paid retainer/VAT row in an SOA)
      // represents BOTH a billed charge (must be recorded as income/VAT so revenue is not
      // underdeclared) AND a settled payment. Only treat a row as payment-only when amt === 0.
      const isPaymentOnly = (rawType === 'PD' && amt === 0) || (payAmt > 0 && amt === 0);
      const hasInlinePayment = payAmt > 0 || (rawType === 'PD' && amt > 0);
      let invKey = '';
      let invoiceNo = rawInv;

      if (rawInv) {
        invKey = `${sheetName}::${rawInv}`;
        lastInvoiceKey = invKey;
      } else if (isVatLine(desc) && lastInvoiceKey) {
        invKey = lastInvoiceKey;
        invoiceNo = grouped.get(lastInvoiceKey)?.invoiceNo || '';
      } else if (isPaymentOnly && lastInvoiceKey) {
        invKey = lastInvoiceKey;
        invoiceNo = grouped.get(lastInvoiceKey)?.invoiceNo || '';
      } else {
        invoiceNo = rawReceipt || `SOA-${sheetName.slice(0, 6).replace(/[^A-Za-z0-9]/g, '').toUpperCase()}-${r}`;
        invKey = `${sheetName}::${invoiceNo}`;
        lastInvoiceKey = invKey;
      }

      if (!grouped.has(invKey)) {
        const normInv = invoiceNo.trim().toLowerCase();
        const isDuplicate = Boolean(normInv) && (existingInvoiceNos.has(normInv) || seenWorkbookInvoiceNos.has(normInv));
        if (normInv) seenWorkbookInvoiceNos.add(normInv);
        grouped.set(invKey, {
          key: invKey,
          sheetName,
          customerName: resolvedCustomer,
          customerTin: resolvedTin,
          customerAddress: resolvedAddress,
          clientCode,
          invoiceNo,
          date: dt || statementDate || today,
          types: [],
          lineItems: [],
          netOfVat: 0,
          outputTax: 0,
          advancesAmount: 0,
          miscAmount: 0,
          grossAmount: 0,
          paymentAmount: 0,
          payments: [],
          vatType: 'Non-VAT',
          status: 'Outstanding',
          description: '',
          hasPdCharge: false,
          pdBaseAmount: 0,
          pdVatAmount: 0,
          pdTreatment: 'payment_only',
          pdRawDescriptions: [],
          isDuplicate,
          selected: !isDuplicate,
        });
      }

      const grp = grouped.get(invKey)!;
      if (dt && dt < grp.date) grp.date = dt;
      if (rawType && !grp.types.includes(rawType)) grp.types.push(rawType);

      if (hasInlinePayment) {
        const pVal = payAmt > 0 ? payAmt : amt;
        if (pVal > 0) {
          grp.paymentAmount = round2(grp.paymentAmount + pVal);
          grp.payments.push({
            id: `pay_${Date.now().toString(36)}_${r}`,
            date: dt || grp.date,
            amount: round2(pVal),
            paymentType: 'Cash / Bank',
            reference: rawReceipt || desc || undefined,
          });
        }
        if (isPaymentOnly) continue;
        // PD row with AMOUNT > 0: capture charge details for explicit user classification
        // (defaults to 'payment_only' so PD rows are NEVER automatically booked as income).
        if (rawType === 'PD' && amt > 0) {
          grp.hasPdCharge = true;
          if (isVatLine(desc)) {
            grp.pdVatAmount = round2(grp.pdVatAmount + amt);
          } else {
            grp.pdBaseAmount = round2(grp.pdBaseAmount + amt);
            if (desc) grp.pdRawDescriptions.push(desc);
          }
          continue;
        }
      }

      if (isVatLine(desc)) {
        grp.outputTax = round2(grp.outputTax + amt);
        grp.grossAmount = round2(grp.grossAmount + amt);
        grp.vatType = 'VAT';
        continue;
      }

      const labelPrefix = rawType ? `[${rawType}] ` : '';
      const lineDesc = `${labelPrefix}${desc || legend[rawType] || 'Service'}`.trim();

      if (rawType === 'AR') {
        grp.advancesAmount = round2(grp.advancesAmount + amt);
        grp.grossAmount = round2(grp.grossAmount + amt);
        grp.lineItems.push({
          id: `li_${r}`,
          description: lineDesc,
          qty: 1,
          unitPrice: round2(amt),
          amount: round2(amt),
          lineKind: 'client_advance',
        });
      } else if (rawType === 'MS') {
        grp.miscAmount = round2(grp.miscAmount + amt);
        grp.netOfVat = round2(grp.netOfVat + amt);
        grp.grossAmount = round2(grp.grossAmount + amt);
        grp.lineItems.push({
          id: `li_${r}`,
          description: lineDesc,
          qty: 1,
          unitPrice: round2(amt),
          amount: round2(amt),
          lineKind: 'fee',
        });
      } else {
        grp.netOfVat = round2(grp.netOfVat + amt);
        grp.grossAmount = round2(grp.grossAmount + amt);
        grp.lineItems.push({
          id: `li_${r}`,
          description: lineDesc,
          qty: 1,
          unitPrice: round2(amt),
          amount: round2(amt),
          lineKind: 'fee',
        });
      }
    }

    const allGrouped = Array.from(grouped.values());
    const sheetNonPdInvoices = allGrouped.filter(
      (g) => !g.hasPdCharge || g.netOfVat > 0 || g.advancesAmount > 0 || g.outputTax > 0
    );

    for (const rawInvObj of allGrouped) {
      const hasNonPdCharges = rawInvObj.netOfVat > 0 || rawInvObj.advancesAmount > 0 || rawInvObj.outputTax > 0;
      let inv = rawInvObj;
      if (rawInvObj.hasPdCharge && !hasNonPdCharges) {
        const inferred = inferPdTreatmentFromHistory(rawInvObj, sheetNonPdInvoices, existingBillingInvoices);
        inv = {
          ...applyPdTreatment(rawInvObj, inferred.treatment),
          pdAutoReason: inferred.reason,
        };
      }
      if (inv.grossAmount <= 0 && inv.paymentAmount <= 0) continue;
      if (inv.outputTax > 0) inv.vatType = 'VAT';
      else if (inv.types.includes('AR') && inv.netOfVat <= 0) inv.vatType = 'Exempt';
      else inv.vatType = 'Non-VAT';

      if (inv.paymentAmount >= inv.grossAmount && inv.grossAmount > 0) inv.status = 'Paid';
      else if (inv.paymentAmount > 0) inv.status = 'Partial';
      else inv.status = 'Outstanding';

      inv.description = inv.lineItems.map((li) => li.description).join('; ').slice(0, 220);
      invoices.push(inv);
    }
    if (invoices.length > beforeSheetInvoiceCount) {
      sheets.push(sheetMeta);
    }
  }

  return { sheets, invoices, legend };
}

export function SoaExcelImportModal({ open, onClose, onImported }: SoaExcelImportModalProps) {
  const { currentClient, saveBillingInvoice, saveTinEntry, showToast } = useAccounting();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<ParsedSoaSheetMeta[]>([]);
  const [rows, setRows] = useState<ParsedSoaInvoice[]>([]);
  const [legend, setLegend] = useState<Record<string, string>>(DEFAULT_LEGEND_LABELS);
  const [saveCustomerToLibrary, setSaveCustomerToLibrary] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');

  const existingInvoiceNos = useMemo(() => {
    const list = currentClient?.billingInvoices || [];
    return new Set(list.map((inv) => String(inv.invoiceNo || '').trim().toLowerCase()).filter(Boolean));
  }, [currentClient?.billingInvoices]);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setFileName(file.name);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: true });
      const parsed = parseSoaWorkbook(wb, existingInvoiceNos, currentClient?.tinLibrary?.customers || [], currentClient?.billingInvoices || []);
      if (parsed.invoices.length === 0) {
        setError('No invoice or account activity rows found. Check that the sheet contains DATE, TYPE, INVOICE, DESCRIPTION, and AMOUNT columns.');
        setSheets([]);
        setRows([]);
        return;
      }
      setSheets(parsed.sheets);
      setRows(parsed.invoices);
      setLegend(parsed.legend);
    } catch (err) {
      setError(`Could not parse Excel file: ${formatImportError(err)}`);
      setSheets([]);
      setRows([]);
    }
  };

  const selectedRows = rows.filter((r) => r.selected && !r.isDuplicate);
  const totalGross = round2(selectedRows.reduce((s, r) => s + r.grossAmount, 0));
  const totalVat = round2(selectedRows.reduce((s, r) => s + r.outputTax, 0));
  const totalPaid = round2(selectedRows.reduce((s, r) => s + r.paymentAmount, 0));

  const toggleAll = (checked: boolean) => {
    setRows((prev) => prev.map((r) => ({ ...r, selected: r.isDuplicate ? false : checked })));
  };

  const handleImport = async () => {
    if (selectedRows.length === 0 || importing) return;
    setImporting(true);
    setError('');
    try {
      // 1. Save unique unmatched Bill To customers & addresses (with Client ID) to TIN Library when enabled
      if (saveCustomerToLibrary && typeof saveTinEntry === 'function') {
        const seen = new Set<string>();
        for (const meta of sheets) {
          if (meta.matchedLibraryEntry) continue;
          const key = normalizeMatchKey(meta.customerName);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          try {
            const cidSlug = meta.clientCode ? meta.clientCode.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') : '';
            const nameSlug = meta.customerName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
            await saveTinEntry(
              {
                id: cidSlug ? `tin_customer_cid_${cidSlug}` : `tin_customer_${nameSlug || Date.now()}`,
                ...(meta.clientCode ? { clientId: meta.clientCode.trim() } : {}),
                tin: meta.customerTin || '',
                name: meta.customerName,
                address: meta.customerAddress,
              },
              'customer',
            );
          } catch {
            // Non-blocking if customer already exists or TIN is required
          }
        }
      }

      // 2. Record each grouped invoice via saveBillingInvoice
      let savedCount = 0;
      const savedInBatch = new Set<string>();
      for (const item of selectedRows) {
        const normNo = item.invoiceNo.trim().toLowerCase();
        if (item.isDuplicate || (normNo && (existingInvoiceNos.has(normNo) || savedInBatch.has(normNo)))) {
          continue;
        }
        if (normNo) savedInBatch.add(normNo);
        const invId = `soa_imp_${Date.now().toString(36)}_${savedCount}_${Math.random().toString(36).slice(2, 6)}`;
        const invoice: BillingInvoice = {
          id: invId,
          date: item.date,
          dueDate: item.date,
          invoiceNo: item.invoiceNo,
          customerTin: item.customerTin || '',
          customerName: item.customerName,
          customerAddress: item.customerAddress,
          vatType: item.vatType,
          amount: item.grossAmount,
          netOfVat: item.netOfVat,
          outputTax: item.outputTax,
          description: item.description,
          lineItems: item.lineItems,
          status: item.status,
          amountPaid: item.paymentAmount > 0 ? item.paymentAmount : undefined,
          payments: item.payments.length > 0 ? item.payments : undefined,
          isRecurring: false,
        };
        await saveBillingInvoice(invId, invoice);
        savedCount++;
      }

      showToast(`Imported ${savedCount} grouped invoice(s) from ${fileName}.`);
      onImported?.(savedCount);
      setRows([]);
      setSheets([]);
      setFileName('');
      onClose();
    } catch (err) {
      setError(`Import failed: ${formatImportError(err)}`);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Import SOA Excel (Grouped per Invoice)" maxWidth="max-w-5xl">
      <div className="space-y-4">
        <div className="rounded-xl border border-cyan-200 dark:border-cyan-800/70 bg-cyan-50/50 dark:bg-cyan-950/20 p-3 text-xs text-cyan-900 dark:text-cyan-200 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">
              Parses multi-sheet Statement of Account Excel workbooks with <span className="font-mono">Bill To:</span>, Address, Legend codes (<span className="font-mono">RF, SF, OS, OI, AR, MS, PD</span>), and automatically groups multi-row invoices (combining base fees + VAT lines + payments).
            </p>
            <div className="flex flex-wrap gap-1.5 text-[10px]">
              {Object.entries(legend).map(([k, v]) => (
                <span key={k} className="rounded bg-white/80 dark:bg-slate-900/70 border border-cyan-200 dark:border-cyan-800 px-1.5 py-0.5">
                  <strong className="font-mono">{k}</strong>: {v}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              {fileName ? 'Choose Different Excel' : 'Select SOA Excel (.xlsx / .xls / .csv)'}
            </button>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleFile} />
            {fileName && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                {fileName}
              </span>
            )}
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={saveCustomerToLibrary}
              onChange={(e) => setSaveCustomerToLibrary(e.target.checked)}
              className="w-3.5 h-3.5 accent-indigo-600"
            />
            Save Bill To &amp; Address to Customer Library
          </label>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {sheets.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {sheets.map((s) => (
              <div key={s.sheetName} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-3 text-xs">
                <div className="font-bold text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2">
                  <span>{s.customerName}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {s.clientCode && <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800">ID: {s.clientCode}</span>}
                    {s.customerTin ? (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">TIN: {s.customerTin}</span>
                    ) : s.matchedLibraryEntry ? (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300">In Library</span>
                    ) : null}
                  </div>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{s.customerAddress || 'No address detected'}</div>
                <div className="text-[10px] text-slate-400 mt-1">
                  Sheet: {s.sheetName} · Statement Date: {s.statementDate} {s.balanceDue > 0 ? `· Balance Due: ${peso(s.balanceDue)}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}

        {rows.length > 0 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => toggleAll(true)} className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline">Select non-duplicates</button>
                <span className="text-slate-300">|</span>
                <button type="button" onClick={() => toggleAll(false)} className="text-slate-500 font-bold hover:underline">Clear</button>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                <span>Selected: <strong>{selectedRows.length}</strong> / {rows.length}</span>
                <span>VAT: <strong>{peso(totalVat)}</strong></span>
                <span>Paid: <strong>{peso(totalPaid)}</strong></span>
                <span className="text-emerald-700 dark:text-emerald-400">Gross: <strong>{peso(totalGross)}</strong></span>
              </div>
            </div>

            <div className="max-h-80 overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 sticky top-0 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2 w-8"></th>
                    <th className="px-2 py-2">Date</th>
                    <th className="px-2 py-2">Invoice #</th>
                    <th className="px-2 py-2">Bill To</th>
                    <th className="px-2 py-2">Types</th>
                    <th className="px-2 py-2 text-right">Net / Base</th>
                    <th className="px-2 py-2 text-right">VAT</th>
                    <th className="px-2 py-2 text-right">Advances</th>
                    <th className="px-2 py-2 text-right">Gross Due</th>
                    <th className="px-2 py-2 text-right">Paid</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map((r, idx) => (
                    <tr key={r.key} className={r.isDuplicate ? 'bg-amber-50/50 dark:bg-amber-950/20 opacity-75' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={!r.isDuplicate && r.selected}
                          disabled={r.isDuplicate}
                          title={r.isDuplicate ? 'Duplicate Invoice No. — blocked from re-import' : undefined}
                          onChange={(e) => setRows((prev) => prev.map((x, i) => (i === idx && !x.isDuplicate ? { ...x, selected: e.target.checked } : x)))}
                          className="accent-indigo-600 disabled:opacity-40 disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="px-2 py-2 font-mono text-[11px] whitespace-nowrap">{r.date}</td>
                      <td className="px-2 py-2 font-mono font-bold whitespace-nowrap">
                        {r.invoiceNo}
                        {r.isDuplicate && (
                          <span className="ml-1 text-[9px] font-sans font-bold uppercase px-1 py-0.5 rounded bg-amber-200 text-amber-800">Duplicate · Blocked</span>
                        )}
                      </td>
                      <td className="px-2 py-2 max-w-[180px] truncate" title={`${r.customerName} — ${r.customerAddress}`}>{r.customerName}</td>
                      <td className="px-2 py-2 font-mono text-[10px]">
                        <div>{r.types.join(', ')}</div>
                        {r.hasPdCharge && !r.isDuplicate && (
                          <select
                            value={r.pdTreatment}
                            onChange={(e) => {
                              const nextMode = e.target.value as PdTreatment;
                              setRows((prev) => prev.map((x, i) => (i === idx ? { ...applyPdTreatment(x, nextMode), pdAutoReason: 'Manual override' } : x)));
                            }}
                            className="mt-1 font-sans text-[10px] font-semibold rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 px-1.5 py-0.5"
                            title="Auto-classified from previous invoices; click to override"
                          >
                            <option value="payment_only">Payment Only (Not Income)</option>
                            <option value="income">Record as Income</option>
                            <option value="advance">Client Advance</option>
                          </select>
                        )}
                        {r.hasPdCharge && r.pdAutoReason && !r.isDuplicate && (
                          <div className="font-sans text-[9px] text-slate-500 dark:text-slate-400 mt-0.5">{r.pdAutoReason}</div>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{peso(r.netOfVat)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{peso(r.outputTax)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{peso(r.advancesAmount)}</td>
                      <td className="px-2 py-2 text-right font-mono font-bold tabular-nums">{peso(r.grossAmount)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-emerald-600">{r.paymentAmount > 0 ? peso(r.paymentAmount) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" /> Close
          </button>
          <button
            type="button"
            disabled={selectedRows.length === 0 || importing}
            onClick={() => void handleImport()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {importing ? 'Importing…' : `Import ${selectedRows.length} Invoice(s)`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
