import type { Client } from '../types';
import { parseDateToISO } from './utils';

export type StatutorySubledgerTab =
  | 'stock-card'
  | 'fixed-assets-ledger'
  | 'payroll-register'
  | 'tax-bir-registers';

export interface ManualStockMovement {
  id: string;
  itemCode: string;
  itemName: string;
  unitOfMeasure: string;
  date: string;
  reference: string;
  particulars: string;
  direction: 'In' | 'Out';
  qty: number;
  unitCost: number;
}

export interface StockCardComputedRow {
  id: string;
  date: string;
  itemCode: string;
  itemName: string;
  reference: string;
  particulars: string;
  source: 'Live' | 'Manual';
  inQty: number;
  inUnitCost: number;
  inValue: number;
  outQty: number;
  outUnitCost: number;
  outValue: number;
  balQty: number;
  balUnitCost: number;
  balValue: number;
}

export interface ManualFixedAsset {
  id: string;
  assetTag: string;
  description: string;
  category: string;
  acquisitionDate: string;
  invoiceNo: string;
  supplierName: string;
  cost: number;
  salvageValue: number;
  usefulLifeYears: number;
  location: string;
  custodian: string;
  disposed: boolean;
  disposalDate?: string;
  disposalProceeds?: number;
  lastDepreciatedMonth?: string;
}

export interface ComputedFixedAssetRow {
  id: string;
  source: 'Live' | 'Manual';
  assetTag: string;
  description: string;
  category: string;
  acquisitionDate: string;
  invoiceNo: string;
  cost: number;
  salvageValue: number;
  usefulLifeYears: number;
  monthlyDepr: number;
  monthsElapsed: number;
  accumDepr: number;
  netBookValue: number;
  location: string;
  custodian: string;
  status: 'Active' | 'Fully Depreciated' | 'Disposed';
  disposalDate?: string;
  disposalProceeds?: number;
  lastDepreciatedMonth?: string;
}

export interface PayrollRegisterEntry {
  id: string;
  payPeriod: string;
  payDate: string;
  employeeName: string;
  employeeTin: string;
  department: string;
  basicPay: number;
  overtimeAndAllowances: number;
  sssEe: number;
  philHealthEe: number;
  pagIbigEe: number;
  withholdingTax: number;
  otherDeductions: number;
  employerShareTotal: number;
  postedJvRef?: string;
}

export interface ManualWhtRegisterEntry {
  id: string;
  date: string;
  refNo: string;
  payeeTin: string;
  payeeName: string;
  atcCode: string;
  category: 'Expanded' | 'Tax on Compensation' | 'Final';
  incomePayment: number;
  taxRatePct: number;
  taxWithheld: number;
  notes: string;
}

export interface TaxFilingRemittanceEntry {
  id: string;
  formType: string;
  taxPeriod: string;
  filingDate: string;
  confirmationNo: string;
  taxDue: number;
  amountRemitted: number;
  paymentChannel: string;
  status: 'Filed & Paid' | 'Filed Only' | 'Pending';
  notes: string;
}

export interface StatutorySubledgersStore {
  stockMovements: ManualStockMovement[];
  fixedAssets: ManualFixedAsset[];
  payrollEntries: PayrollRegisterEntry[];
  whtEntries: ManualWhtRegisterEntry[];
  taxFilings: TaxFilingRemittanceEntry[];
}

export const EMPTY_STATUTORY_STORE: StatutorySubledgersStore = {
  stockMovements: [],
  fixedAssets: [],
  payrollEntries: [],
  whtEntries: [],
  taxFilings: [],
};

const STORAGE_PREFIX = 'capotbooks_statutory_subledgers_v1_';

export function loadStatutorySubledgersStore(clientId: string): StatutorySubledgersStore {
  if (!clientId) return { ...EMPTY_STATUTORY_STORE };
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${clientId}`);
    if (!raw) return { ...EMPTY_STATUTORY_STORE };
    const parsed = JSON.parse(raw);
    return {
      stockMovements: Array.isArray(parsed.stockMovements) ? parsed.stockMovements : [],
      fixedAssets: Array.isArray(parsed.fixedAssets) ? parsed.fixedAssets : [],
      payrollEntries: Array.isArray(parsed.payrollEntries) ? parsed.payrollEntries : [],
      whtEntries: Array.isArray(parsed.whtEntries) ? parsed.whtEntries : [],
      taxFilings: Array.isArray(parsed.taxFilings) ? parsed.taxFilings : [],
    };
  } catch {
    return { ...EMPTY_STATUTORY_STORE };
  }
}

export function saveStatutorySubledgersStore(
  clientId: string,
  store: StatutorySubledgersStore,
): { ok: boolean; error?: string } {
  if (!clientId) return { ok: false, error: 'No active client selected.' };
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${clientId}`, JSON.stringify(store));
    return { ok: true };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.name === 'QuotaExceededError'
          ? 'Browser storage quota exceeded. Export CSV or clear old entries.'
          : 'Failed to save Statutory Sub-Ledgers data.',
    };
  }
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Builds perpetual Moving-Average Stock Card rows merging live client.inventoryMovements
 * and manual Stock Card entries for the selected SKU (or all SKUs).
 */
export function buildStockCardRows(
  client: Client,
  manualMovements: ManualStockMovement[],
  selectedItemCode: string,
  periodFrom: string,
  periodTo: string,
  searchTerm: string,
): { items: Array<{ code: string; name: string }>; rows: StockCardComputedRow[] } {
  const itemMap = new Map<string, string>();
  for (const it of client.inventoryItems || []) {
    const code = (it.code || it.sku || it.id).trim();
    if (code) itemMap.set(code, it.name || code);
  }
  for (const mv of client.inventoryMovements || []) {
    const code = (mv.itemCode || mv.itemId || '').trim();
    if (code && !itemMap.has(code)) itemMap.set(code, mv.itemName || code);
  }
  for (const mv of manualMovements) {
    const code = mv.itemCode.trim();
    if (code && !itemMap.has(code)) itemMap.set(code, mv.itemName || code);
  }

  type RawMv = {
    id: string;
    date: string;
    itemCode: string;
    itemName: string;
    reference: string;
    particulars: string;
    source: 'Live' | 'Manual';
    direction: 'In' | 'Out';
    qty: number;
    unitCost: number;
  };

  const combined: RawMv[] = [];
  for (const mv of client.inventoryMovements || []) {
    if ((mv as any).isVoided || (mv as any).is_voided) continue;
    const iso = parseDateToISO(mv.date) || mv.date || '';
    const code = (mv.itemCode || mv.itemId || 'ITEM').trim();
    const signedQty = Number(mv.qty ?? mv.quantity ?? 0) || 0;
    const qty = Math.abs(signedQty);
    const t = String(mv.type || '').toLowerCase();
    const isOut = t.includes('out') || t.includes('sale') || t.includes('issue') || signedQty < 0;
    const unitCost = Number(mv.unitCost) || (qty > 0 ? Math.abs(Number(mv.totalValue) || 0) / qty : 0);
    combined.push({
      id: `live-${mv.id}`,
      date: iso,
      itemCode: code,
      itemName: mv.itemName || itemMap.get(code) || code,
      reference: mv.reference || mv.batchLotNo || 'MV',
      particulars: mv.notes || mv.supplierName || mv.type || 'Stock Movement',
      source: 'Live',
      direction: isOut ? 'Out' : 'In',
      qty,
      unitCost: r2(unitCost),
    });
  }

  for (const mv of manualMovements) {
    combined.push({
      id: mv.id,
      date: mv.date,
      itemCode: mv.itemCode.trim(),
      itemName: mv.itemName.trim() || itemMap.get(mv.itemCode.trim()) || mv.itemCode,
      reference: mv.reference,
      particulars: mv.particulars,
      source: 'Manual',
      direction: mv.direction,
      qty: Math.abs(Number(mv.qty) || 0),
      unitCost: r2(mv.unitCost),
    });
  }

  combined.sort((a, b) => a.itemCode.localeCompare(b.itemCode) || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  // Track moving average per itemCode so balances stay mathematically exact
  const stateByCode = new Map<string, { qty: number; val: number }>();
  const q = searchTerm.trim().toLowerCase();
  const rows: StockCardComputedRow[] = [];

  for (const m of combined) {
    const st = stateByCode.get(m.itemCode) || { qty: 0, val: 0 };
    const currentAvg = st.qty > 0 ? st.val / st.qty : m.unitCost;

    let inQty = 0, inUnitCost = 0, inValue = 0;
    let outQty = 0, outUnitCost = 0, outValue = 0;

    if (m.direction === 'In') {
      inQty = m.qty;
      inUnitCost = m.unitCost;
      inValue = r2(inQty * inUnitCost);
      st.qty = r2(st.qty + inQty);
      st.val = r2(st.val + inValue);
    } else {
      outQty = m.qty;
      outUnitCost = r2(currentAvg > 0 ? currentAvg : m.unitCost);
      outValue = r2(outQty * outUnitCost);
      st.qty = r2(st.qty - outQty);
      st.val = r2(st.val - outValue);
      if (Math.abs(st.qty) < 0.0001) {
        outValue = r2(outValue + st.val);
        st.qty = 0;
        st.val = 0;
      }
    }
    stateByCode.set(m.itemCode, st);

    const balUnitCost = st.qty !== 0 ? r2(st.val / st.qty) : 0;

    if (selectedItemCode !== 'ALL' && m.itemCode !== selectedItemCode) continue;
    if (periodFrom && m.date && m.date < periodFrom) continue;
    if (periodTo && m.date && m.date > periodTo) continue;
    if (q && ![m.itemCode, m.itemName, m.reference, m.particulars].join(' ').toLowerCase().includes(q)) continue;

    rows.push({
      id: m.id,
      date: m.date,
      itemCode: m.itemCode,
      itemName: m.itemName,
      reference: m.reference,
      particulars: m.particulars,
      source: m.source,
      inQty,
      inUnitCost,
      inValue,
      outQty,
      outUnitCost,
      outValue,
      balQty: st.qty,
      balUnitCost,
      balValue: st.val,
    });
  }

  const items = Array.from(itemMap.entries())
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.code.localeCompare(b.code));

  return { items, rows };
}

function monthsBetweenIso(startIso: string, endIso: string): number {
  if (!startIso || !endIso || endIso < startIso) return 0;
  const [sy, sm] = startIso.split('-').map(Number);
  const [ey, em] = endIso.split('-').map(Number);
  if (!sy || !sm || !ey || !em) return 0;
  return Math.max(0, (ey - sy) * 12 + (em - sm) + 1);
}

/**
 * Merges live client.assetLapsingSchedule and manual Fixed Assets Register entries,
 * computing straight-line monthly depreciation, accumulated depreciation, and Net Book Value.
 */
export function buildFixedAssetsRegister(
  client: Client,
  manualAssets: ManualFixedAsset[],
  asOfIso: string,
  searchTerm: string,
): ComputedFixedAssetRow[] {
  const rows: ComputedFixedAssetRow[] = [];

  const computeRow = (a: {
    id: string;
    source: 'Live' | 'Manual';
    assetTag: string;
    description: string;
    category: string;
    acquisitionDate: string;
    invoiceNo: string;
    cost: number;
    salvageValue: number;
    usefulLifeYears: number;
    location: string;
    custodian: string;
    disposed: boolean;
    disposalDate?: string;
    disposalProceeds?: number;
    lastDepreciatedMonth?: string;
  }): ComputedFixedAssetRow => {
    const cost = Math.max(0, Number(a.cost) || 0);
    const salvage = Math.max(0, Math.min(cost, Number(a.salvageValue) || 0));
    const depreciable = Math.max(0, cost - salvage);
    const totalMonths = Math.max(1, Math.round((Number(a.usefulLifeYears) || 1) * 12));
    const monthlyDepr = r2(depreciable / totalMonths);
    const isDisposedAsOf = Boolean(a.disposed && (!a.disposalDate || !asOfIso || a.disposalDate <= asOfIso));
    const cutoff = isDisposedAsOf && a.disposalDate ? a.disposalDate : asOfIso;
    const elapsed = Math.min(totalMonths, monthsBetweenIso(a.acquisitionDate, cutoff));
    const accumDepr = elapsed >= totalMonths ? r2(depreciable) : r2(Math.min(depreciable, monthlyDepr * elapsed));
    const netBookValue = isDisposedAsOf ? 0 : r2(cost - accumDepr);
    const status: ComputedFixedAssetRow['status'] = isDisposedAsOf
      ? 'Disposed'
      : accumDepr >= depreciable && depreciable > 0
        ? 'Fully Depreciated'
        : 'Active';

    return {
      ...a,
      cost: r2(cost),
      salvageValue: r2(salvage),
      monthlyDepr,
      monthsElapsed: elapsed,
      accumDepr,
      netBookValue,
      status,
    };
  };

  (client.assetLapsingSchedule || []).forEach((item, idx) => {
    const acq = parseDateToISO(item.datePurchased) || item.datePurchased || '';
    rows.push(
      computeRow({
        id: `live-fa-${item.id}`,
        source: 'Live',
        assetTag: `FA-${String(idx + 1).padStart(4, '0')}`,
        description: item.description || 'Fixed Asset',
        category: 'PPE (Lapsing Schedule)',
        acquisitionDate: acq,
        invoiceNo: item.invoiceNo || '',
        cost: Number(item.cost) || 0,
        salvageValue: Number(item.salvageValue) || 0,
        usefulLifeYears: Number(item.usefulLifeYears) || 5,
        location: 'Main Office',
        custodian: '—',
        disposed: Boolean(item.disposed),
        disposalDate: item.disposalDate,
        disposalProceeds: item.disposalProceeds,
      }),
    );
  });

  manualAssets.forEach((item) => {
    rows.push(
      computeRow({
        id: item.id,
        source: 'Manual',
        assetTag: item.assetTag,
        description: item.description,
        category: item.category,
        acquisitionDate: item.acquisitionDate,
        invoiceNo: item.invoiceNo,
        cost: item.cost,
        salvageValue: item.salvageValue,
        usefulLifeYears: item.usefulLifeYears,
        location: item.location,
        custodian: item.custodian,
        disposed: item.disposed,
        disposalDate: item.disposalDate,
        disposalProceeds: item.disposalProceeds,
        lastDepreciatedMonth: item.lastDepreciatedMonth,
      }),
    );
  });

  const q = searchTerm.trim().toLowerCase();
  return rows
    .filter((r) => !q || [r.assetTag, r.description, r.category, r.invoiceNo, r.location, r.custodian, r.status].join(' ').toLowerCase().includes(q))
    .sort((a, b) => a.acquisitionDate.localeCompare(b.acquisitionDate) || a.assetTag.localeCompare(b.assetTag));
}

export function computePayrollRowTotals(p: PayrollRegisterEntry) {
  const grossPay = r2((Number(p.basicPay) || 0) + (Number(p.overtimeAndAllowances) || 0));
  const statutoryEe = r2((Number(p.sssEe) || 0) + (Number(p.philHealthEe) || 0) + (Number(p.pagIbigEe) || 0));
  const totalDeductions = r2(statutoryEe + (Number(p.withholdingTax) || 0) + (Number(p.otherDeductions) || 0));
  const netPay = r2(grossPay - totalDeductions);
  const totalEmployerCost = r2(grossPay + (Number(p.employerShareTotal) || 0));
  return { grossPay, statutoryEe, totalDeductions, netPay, totalEmployerCost };
}

export interface BirSlsRow {
  id: string;
  date: string;
  refNo: string;
  buyerTin: string;
  buyerName: string;
  vatType: string;
  grossSales: number;
  exemptSales: number;
  zeroRatedSales: number;
  vatableSales: number;
  outputVat: number;
}

export interface BirSlpRow {
  id: string;
  date: string;
  invoiceNo: string;
  supplierTin: string;
  supplierName: string;
  vatType: string;
  grossPurchases: number;
  exemptPurchases: number;
  zeroRatedPurchases: number;
  vatablePurchases: number;
  inputVat: number;
}

export function buildBirSlsRows(client: Client, periodFrom: string, periodTo: string, searchTerm: string): BirSlsRow[] {
  const q = searchTerm.trim().toLowerCase();
  return (client.sales || [])
    .filter((s) => !(s as any).isVoided && !(s as any).is_voided && String(s.eisStatus || '').toLowerCase() !== 'cancelled')
    .map((s) => {
      const iso = parseDateToISO(s.date) || s.date || '';
      const gross = r2(Number(s.amount) || 0);
      const vt = String(s.vatType || '').toLowerCase();
      const isExemptOrNonVat = vt.includes('exempt') || vt.includes('non');
      const isZeroRated = vt.includes('zero');
      const hasExplicitVat = s.outputTax != null && Number.isFinite(Number(s.outputTax));
      const outputVat = isExemptOrNonVat || isZeroRated
        ? 0
        : hasExplicitVat
          ? r2(Number(s.outputTax))
          : r2(gross - gross / 1.12);
      const exemptSales = isExemptOrNonVat ? gross : 0;
      const zeroRatedSales = isZeroRated ? gross : 0;
      const hasExplicitNet = s.netOfVat != null && Number.isFinite(Number(s.netOfVat));
      const vatableSales = !isExemptOrNonVat && !isZeroRated
        ? (hasExplicitNet ? r2(Number(s.netOfVat)) : r2(gross - outputVat))
        : 0;
      return {
        id: `sls-${s.id}`,
        date: iso,
        refNo: s.ref || `SI-${s.id}`,
        buyerTin: s.buyerTin || '',
        buyerName: s.buyerName || 'Walk-in Customer',
        vatType: s.vatType || 'VATable',
        grossSales: gross,
        exemptSales,
        zeroRatedSales,
        vatableSales,
        outputVat,
      };
    })
    .filter((r) => (!periodFrom || r.date >= periodFrom) && (!periodTo || r.date <= periodTo))
    .filter((r) => !q || [r.refNo, r.buyerTin, r.buyerName, r.vatType].join(' ').toLowerCase().includes(q))
    .sort((a, b) => a.date.localeCompare(b.date) || a.refNo.localeCompare(b.refNo));
}

export function buildBirSlpRows(client: Client, periodFrom: string, periodTo: string, searchTerm: string): BirSlpRow[] {
  const q = searchTerm.trim().toLowerCase();
  return (client.purchases || [])
    .filter((p) => !(p as any).isVoided && !(p as any).is_voided)
    .map((p) => {
      const iso = parseDateToISO(p.date) || p.date || '';
      const vt = String(p.vatType || '').toLowerCase();
      const isNonVat = vt === 'non-vat';
      const vatablePurchases = isNonVat ? 0 : r2(Number(p.amount) || 0);
      const exemptPurchases = r2(Number(p.exemptAmount) || (isNonVat ? (Number(p.amount) || 0) : 0));
      const zeroRatedPurchases = r2(Number(p.zeroRatedAmount) || 0);
      const inputVat = isNonVat ? 0 : r2(Number(p.inputTax) || 0);
      const grossPurchases = r2(vatablePurchases + exemptPurchases + zeroRatedPurchases + inputVat);
      return {
        id: `slp-${p.id}`,
        date: iso,
        invoiceNo: p.invoiceNo || `PUR-${p.id}`,
        supplierTin: p.supplierTin || '',
        supplierName: p.supplierName || 'Supplier',
        vatType: p.vatType || 'vat',
        grossPurchases,
        exemptPurchases,
        zeroRatedPurchases,
        vatablePurchases,
        inputVat,
      };
    })
    .filter((r) => (!periodFrom || r.date >= periodFrom) && (!periodTo || r.date <= periodTo))
    .filter((r) => !q || [r.invoiceNo, r.supplierTin, r.supplierName, r.vatType].join(' ').toLowerCase().includes(q))
    .sort((a, b) => a.date.localeCompare(b.date) || a.invoiceNo.localeCompare(b.invoiceNo));
}
