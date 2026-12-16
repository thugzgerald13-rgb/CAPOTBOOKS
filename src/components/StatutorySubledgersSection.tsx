import React, { useMemo, useState } from 'react';
import { Plus, FileDown, RefreshCw, Trash2 } from 'lucide-react';
import type { Client } from '../types';
import { Modal } from './ui/Modal';
import { toast } from './ui/Toast';
import { cn, generateCSV, getLocalTodayIso } from '../lib/utils';
import { formatPeso, isIsoDateInRange, sanitizeCsvCell } from '../lib/specializedBooks';
import {
  buildBirSlpRows,
  buildBirSlsRows,
  buildFixedAssetsRegister,
  buildStockCardRows,
  computePayrollRowTotals,
  type ManualFixedAsset,
  type ManualStockMovement,
  type ManualWhtRegisterEntry,
  type PayrollRegisterEntry,
  type StatutorySubledgersStore,
  type StatutorySubledgerTab,
  type TaxFilingRemittanceEntry,
} from '../lib/statutorySubledgers';

interface StatutorySubledgersSectionProps {
  activeTab: StatutorySubledgerTab;
  client: Client;
  clientId: string;
  store: StatutorySubledgersStore;
  onUpdateStore: (next: StatutorySubledgersStore) => void;
  periodFrom: string;
  periodTo: string;
  searchTerm: string;
  lockPeriodKey: string;
  canExport: boolean;
  onPostJv: (clientId: string, voucher: any) => Promise<void>;
}

type TaxSubTab = 'sls' | 'slp' | 'wht' | 'filings';

export function StatutorySubledgersSection({
  activeTab,
  client,
  clientId,
  store,
  onUpdateStore,
  periodFrom,
  periodTo,
  searchTerm,
  lockPeriodKey,
  canExport,
  onPostJv,
}: StatutorySubledgersSectionProps) {
  const today = getLocalTodayIso();
  const q = searchTerm.trim().toLowerCase();

  const [selectedSku, setSelectedSku] = useState('ALL');
  const [taxSubTab, setTaxSubTab] = useState<TaxSubTab>('sls');
  const [addOpen, setAddOpen] = useState(false);

  // Draft forms
  const [stockDraft, setStockDraft] = useState({
    itemCode: '',
    itemName: '',
    unitOfMeasure: 'pcs',
    date: today,
    reference: '',
    particulars: '',
    direction: 'In' as 'In' | 'Out',
    qty: '',
    unitCost: '',
  });
  const [faDraft, setFaDraft] = useState({
    assetTag: '',
    description: '',
    category: 'Office Equipment',
    acquisitionDate: today,
    invoiceNo: '',
    supplierName: '',
    cost: '',
    salvageValue: '0',
    usefulLifeYears: '5',
    location: 'Main Office',
    custodian: '',
  });
  const [payDraft, setPayDraft] = useState({
    payPeriod: today.slice(0, 7),
    payDate: today,
    employeeName: '',
    employeeTin: '',
    department: 'General',
    basicPay: '',
    overtimeAndAllowances: '0',
    sssEe: '0',
    philHealthEe: '0',
    pagIbigEe: '0',
    withholdingTax: '0',
    otherDeductions: '0',
    employerShareTotal: '0',
  });
  const [whtDraft, setWhtDraft] = useState({
    date: today,
    refNo: '',
    payeeTin: '',
    payeeName: '',
    atcCode: 'WC158',
    category: 'Expanded' as ManualWhtRegisterEntry['category'],
    incomePayment: '',
    taxRatePct: '2',
    notes: '',
  });
  const [filingDraft, setFilingDraft] = useState({
    formType: '2550Q',
    taxPeriod: today.slice(0, 7),
    filingDate: today,
    confirmationNo: '',
    taxDue: '',
    amountRemitted: '',
    paymentChannel: 'eBIRForms / LandBank',
    status: 'Filed & Paid' as TaxFilingRemittanceEntry['status'],
    notes: '',
  });

  // Derived data
  const stockCardData = useMemo(
    () => buildStockCardRows(client, store.stockMovements, selectedSku, periodFrom, periodTo, searchTerm),
    [client, store.stockMovements, selectedSku, periodFrom, periodTo, searchTerm],
  );

  const fixedAssetsRows = useMemo(
    () => buildFixedAssetsRegister(client, store.fixedAssets, periodTo || today, searchTerm),
    [client, store.fixedAssets, periodTo, today, searchTerm],
  );

  const filteredPayroll = useMemo(
    () =>
      store.payrollEntries
        .filter((p) => isIsoDateInRange(p.payDate, periodFrom, periodTo))
        .filter((p) => !q || [p.payPeriod, p.employeeName, p.employeeTin, p.department].join(' ').toLowerCase().includes(q))
        .sort((a, b) => a.payDate.localeCompare(b.payDate) || a.employeeName.localeCompare(b.employeeName)),
    [store.payrollEntries, periodFrom, periodTo, q],
  );

  const slsRows = useMemo(() => buildBirSlsRows(client, periodFrom, periodTo, searchTerm), [client, periodFrom, periodTo, searchTerm]);
  const slpRows = useMemo(() => buildBirSlpRows(client, periodFrom, periodTo, searchTerm), [client, periodFrom, periodTo, searchTerm]);

  const filteredWht = useMemo(
    () =>
      store.whtEntries
        .filter((w) => isIsoDateInRange(w.date, periodFrom, periodTo))
        .filter((w) => !q || [w.refNo, w.payeeTin, w.payeeName, w.atcCode, w.category].join(' ').toLowerCase().includes(q))
        .sort((a, b) => a.date.localeCompare(b.date)),
    [store.whtEntries, periodFrom, periodTo, q],
  );

  const filteredFilings = useMemo(
    () =>
      store.taxFilings
        .filter((f) => isIsoDateInRange(f.filingDate, periodFrom, periodTo))
        .filter((f) => !q || [f.formType, f.taxPeriod, f.confirmationNo, f.paymentChannel, f.status].join(' ').toLowerCase().includes(q))
        .sort((a, b) => a.filingDate.localeCompare(b.filingDate)),
    [store.taxFilings, periodFrom, periodTo, q],
  );

  // CSV Export
  const handleExportCsv = () => {
    if (!canExport) {
      toast.error('Export Data permission is required.');
      return;
    }
    const s = sanitizeCsvCell;
    if (activeTab === 'stock-card') {
      generateCSV(`inventory-stock-card-${lockPeriodKey}.csv`, [
        ['Date', 'SKU / Code', 'Item Name', 'Ref No.', 'Particulars', 'In Qty', 'In Unit Cost', 'In Value', 'Out Qty', 'Out Unit Cost', 'Out Value', 'Bal Qty', 'Avg Unit Cost', 'Bal Value'],
        ...stockCardData.rows.map((r) => [
          s(r.date), s(r.itemCode), s(r.itemName), s(r.reference), s(r.particulars),
          r.inQty, r.inUnitCost.toFixed(2), r.inValue.toFixed(2),
          r.outQty, r.outUnitCost.toFixed(2), r.outValue.toFixed(2),
          r.balQty, r.balUnitCost.toFixed(2), r.balValue.toFixed(2),
        ]),
      ]);
      toast.success('Inventory Stock Card CSV exported.');
      return;
    }
    if (activeTab === 'fixed-assets-ledger') {
      generateCSV(`fixed-assets-register-${lockPeriodKey}.csv`, [
        ['Asset Tag', 'Description', 'Category', 'Acq. Date', 'Invoice No.', 'Cost', 'Salvage', 'Life (Yrs)', 'Monthly Depr.', 'Accum. Depr.', 'Net Book Value', 'Location', 'Custodian', 'Status'],
        ...fixedAssetsRows.map((r) => [
          s(r.assetTag), s(r.description), s(r.category), s(r.acquisitionDate), s(r.invoiceNo),
          r.cost.toFixed(2), r.salvageValue.toFixed(2), r.usefulLifeYears,
          r.monthlyDepr.toFixed(2), r.accumDepr.toFixed(2), r.netBookValue.toFixed(2),
          s(r.location), s(r.custodian), s(r.status),
        ]),
      ]);
      toast.success('Fixed Assets Register CSV exported.');
      return;
    }
    if (activeTab === 'payroll-register') {
      generateCSV(`payroll-journal-register-${lockPeriodKey}.csv`, [
        ['Pay Period', 'Pay Date', 'Employee', 'TIN', 'Department', 'Basic Pay', 'OT / Allow.', 'Gross Pay', 'SSS EE', 'PhilHealth EE', 'Pag-IBIG EE', 'WHT Comp.', 'Other Ded.', 'Net Pay', 'Employer Share', 'Total Cost', 'JV Ref'],
        ...filteredPayroll.map((p) => {
          const t = computePayrollRowTotals(p);
          return [
            s(p.payPeriod), s(p.payDate), s(p.employeeName), s(p.employeeTin), s(p.department),
            p.basicPay.toFixed(2), p.overtimeAndAllowances.toFixed(2), t.grossPay.toFixed(2),
            p.sssEe.toFixed(2), p.philHealthEe.toFixed(2), p.pagIbigEe.toFixed(2),
            p.withholdingTax.toFixed(2), p.otherDeductions.toFixed(2), t.netPay.toFixed(2),
            p.employerShareTotal.toFixed(2), t.totalEmployerCost.toFixed(2), s(p.postedJvRef || ''),
          ];
        }),
      ]);
      toast.success('Payroll Register CSV exported.');
      return;
    }
    // Tax & BIR Registers
    if (taxSubTab === 'sls') {
      generateCSV(`bir-sls-register-${lockPeriodKey}.csv`, [
        ['Date', 'Invoice / Ref', 'Buyer TIN', 'Buyer Name', 'VAT Type', 'Gross Sales', 'Exempt', 'Zero-Rated', 'Vatable Sales', '12% Output VAT'],
        ...slsRows.map((r) => [s(r.date), s(r.refNo), s(r.buyerTin), s(r.buyerName), s(r.vatType), r.grossSales.toFixed(2), r.exemptSales.toFixed(2), r.zeroRatedSales.toFixed(2), r.vatableSales.toFixed(2), r.outputVat.toFixed(2)]),
      ]);
    } else if (taxSubTab === 'slp') {
      generateCSV(`bir-slp-register-${lockPeriodKey}.csv`, [
        ['Date', 'Invoice No.', 'Supplier TIN', 'Supplier Name', 'VAT Type', 'Gross Purchases', 'Exempt', 'Zero-Rated', 'Vatable Purchases', '12% Input VAT'],
        ...slpRows.map((r) => [s(r.date), s(r.invoiceNo), s(r.supplierTin), s(r.supplierName), s(r.vatType), r.grossPurchases.toFixed(2), r.exemptPurchases.toFixed(2), r.zeroRatedPurchases.toFixed(2), r.vatablePurchases.toFixed(2), r.inputVat.toFixed(2)]),
      ]);
    } else if (taxSubTab === 'wht') {
      generateCSV(`bir-wht-ewt-register-${lockPeriodKey}.csv`, [
        ['Date', 'Ref No.', 'Payee TIN', 'Payee Name', 'Category', 'ATC Code', 'Income Payment', 'Rate %', 'Tax Withheld', 'Notes'],
        ...filteredWht.map((w) => [s(w.date), s(w.refNo), s(w.payeeTin), s(w.payeeName), s(w.category), s(w.atcCode), w.incomePayment.toFixed(2), w.taxRatePct.toFixed(2), w.taxWithheld.toFixed(2), s(w.notes)]),
      ]);
    } else {
      generateCSV(`bir-tax-filings-register-${lockPeriodKey}.csv`, [
        ['BIR Form', 'Tax Period', 'Filing Date', 'Confirmation No.', 'Tax Due', 'Amount Remitted', 'Payment Channel', 'Status', 'Notes'],
        ...filteredFilings.map((f) => [s(f.formType), s(f.taxPeriod), s(f.filingDate), s(f.confirmationNo), f.taxDue.toFixed(2), f.amountRemitted.toFixed(2), s(f.paymentChannel), s(f.status), s(f.notes)]),
      ]);
    }
    toast.success('BIR Tax Register CSV exported.');
  };

  // Post Monthly Depreciation JV
  const handlePostMonthlyDeprJv = async () => {
    const jvNo = `JV-DEPR-${lockPeriodKey.replace('-', '')}`;
    const alreadyPostedInJv = (client.journalVouchers || []).some(
      (jv) => !(jv as any).isVoided && !(jv as any).is_voided && String(jv.reference || '').trim() === jvNo,
    );
    const activeAssets = fixedAssetsRows.filter(
      (a) => a.status === 'Active' && a.monthlyDepr > 0 && a.lastDepreciatedMonth !== lockPeriodKey,
    );
    if (alreadyPostedInJv && activeAssets.every((a) => a.source === 'Live')) {
      toast.warning(`Depreciation JV ${jvNo} for ${lockPeriodKey} has already been posted.`);
      return;
    }
    const totalDepr = Math.round(activeAssets.reduce((s, a) => s + a.monthlyDepr, 0) * 100) / 100;
    if (totalDepr <= 0) {
      toast.warning(`No undepreciated active fixed assets remaining for ${lockPeriodKey}.`);
      return;
    }
    const jvId = crypto.randomUUID();
    try {
      await onPostJv(clientId, {
        id: jvId,
        reference: jvNo,
        date: today,
        memo: `Monthly Depreciation Expense (${activeAssets.length} active PPE items) — ${lockPeriodKey}`,
        lines: [
          { id: crypto.randomUUID(), accountId: '', accountName: 'Depreciation Expense', debit: totalDepr, credit: 0 },
          { id: crypto.randomUUID(), accountId: '', accountName: 'Accumulated Depreciation', debit: 0, credit: totalDepr },
        ],
      });
      const depreciatedManualIds = new Set(activeAssets.filter((a) => a.source === 'Manual').map((a) => a.id));
      if (depreciatedManualIds.size > 0) {
        onUpdateStore({
          ...store,
          fixedAssets: store.fixedAssets.map((fa) =>
            depreciatedManualIds.has(fa.id) ? { ...fa, lastDepreciatedMonth: lockPeriodKey } : fa,
          ),
        });
      }
      toast.success(`Posted balanced Depreciation JV ${jvNo} (${formatPeso(totalDepr)}).`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to post Depreciation JV.');
    }
  };

  // Post Balanced Payroll JV for unposted entries
  const handlePostPayrollJv = async () => {
    const unposted = filteredPayroll.filter((p) => !p.postedJvRef);
    if (unposted.length === 0) {
      toast.warning('No unposted payroll register rows in the current view.');
      return;
    }
    let totalGross = 0, totalStatEe = 0, totalWht = 0, totalOther = 0, totalNet = 0, totalEr = 0;
    for (const p of unposted) {
      const t = computePayrollRowTotals(p);
      totalGross += t.grossPay;
      totalStatEe += t.statutoryEe;
      totalWht += Number(p.withholdingTax) || 0;
      totalOther += Number(p.otherDeductions) || 0;
      totalNet += t.netPay;
      totalEr += Number(p.employerShareTotal) || 0;
    }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    totalGross = r2(totalGross);
    totalStatEe = r2(totalStatEe);
    totalWht = r2(totalWht);
    totalOther = r2(totalOther);
    totalNet = r2(totalNet);
    totalEr = r2(totalEr);
    const statPayable = r2(totalStatEe + totalEr);
    const lines: Array<{ id: string; accountId: string; accountName: string; debit: number; credit: number }> = [];
    if (totalGross > 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'Salaries & Wages Expense', debit: totalGross, credit: 0 });
    if (totalEr > 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'Employer Statutory Contributions Expense', debit: totalEr, credit: 0 });
    if (totalNet < 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'Advances to Employees / Payroll Receivable', debit: r2(Math.abs(totalNet)), credit: 0 });
    if (totalNet > 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'Cash / Salaries Payable', debit: 0, credit: totalNet });
    if (totalWht > 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'Withholding Tax Payable - Compensation', debit: 0, credit: totalWht });
    if (statPayable > 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'SSS / PhilHealth / Pag-IBIG Payable', debit: 0, credit: statPayable });
    if (totalOther > 0) lines.push({ id: crypto.randomUUID(), accountId: '', accountName: 'Other Employee Deductions Payable', debit: 0, credit: totalOther });

    const totalDebits = r2(lines.reduce((s, l) => s + l.debit, 0));
    const totalCredits = r2(lines.reduce((s, l) => s + l.credit, 0));
    if (lines.length < 2 || Math.abs(totalDebits - totalCredits) > 0.01) {
      toast.error(`Payroll JV is unbalanced (Dr ${formatPeso(totalDebits)} vs Cr ${formatPeso(totalCredits)}).`);
      return;
    }

    const jvId = crypto.randomUUID();
    const jvNo = `JV-PAY-${lockPeriodKey.replace('-', '')}-${jvId.slice(0, 4).toUpperCase()}`;
    try {
      await onPostJv(clientId, {
        id: jvId,
        reference: jvNo,
        date: today,
        memo: `Payroll Journal Accrual (${unposted.length} employees) — ${lockPeriodKey}`,
        lines,
      });
      const ids = new Set(unposted.map((u) => u.id));
      onUpdateStore({
        ...store,
        payrollEntries: store.payrollEntries.map((p) => (ids.has(p.id) ? { ...p, postedJvRef: jvNo } : p)),
      });
      toast.success(`Posted balanced Payroll JV ${jvNo} (${formatPeso(totalDebits)}).`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to post Payroll JV.');
    }
  };

  // Form submit handlers
  const submitStock = (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(stockDraft.qty);
    const unitCost = Number(stockDraft.unitCost);
    if (!stockDraft.itemCode.trim() || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
      toast.error('Enter a valid SKU, positive quantity, and non-negative unit cost.');
      return;
    }
    const item: ManualStockMovement = {
      id: `sc-${Date.now()}`,
      itemCode: stockDraft.itemCode.trim().toUpperCase(),
      itemName: stockDraft.itemName.trim() || stockDraft.itemCode.trim().toUpperCase(),
      unitOfMeasure: stockDraft.unitOfMeasure.trim() || 'pcs',
      date: stockDraft.date || today,
      reference: stockDraft.reference.trim() || `SC-${Date.now().toString().slice(-4)}`,
      particulars: stockDraft.particulars.trim() || (stockDraft.direction === 'In' ? 'Stock Receipt' : 'Stock Issuance'),
      direction: stockDraft.direction,
      qty,
      unitCost,
    };
    onUpdateStore({ ...store, stockMovements: [...store.stockMovements, item] });
    toast.success('Stock Card entry recorded.');
    setAddOpen(false);
    setStockDraft({ ...stockDraft, reference: '', particulars: '', qty: '', unitCost: '' });
  };

  const submitFa = (e: React.FormEvent) => {
    e.preventDefault();
    const cost = Number(faDraft.cost);
    const life = Number(faDraft.usefulLifeYears);
    if (!faDraft.description.trim() || !Number.isFinite(cost) || cost <= 0 || !Number.isFinite(life) || life <= 0) {
      toast.error('Description, positive cost, and useful life (years) are required.');
      return;
    }
    const item: ManualFixedAsset = {
      id: `fa-${Date.now()}`,
      assetTag: faDraft.assetTag.trim() || `FA-${String(store.fixedAssets.length + 1).padStart(4, '0')}`,
      description: faDraft.description.trim(),
      category: faDraft.category.trim() || 'Office Equipment',
      acquisitionDate: faDraft.acquisitionDate || today,
      invoiceNo: faDraft.invoiceNo.trim(),
      supplierName: faDraft.supplierName.trim(),
      cost,
      salvageValue: Math.max(0, Number(faDraft.salvageValue) || 0),
      usefulLifeYears: life,
      location: faDraft.location.trim() || 'Main Office',
      custodian: faDraft.custodian.trim() || '—',
      disposed: false,
    };
    onUpdateStore({ ...store, fixedAssets: [...store.fixedAssets, item] });
    toast.success('Fixed asset added to register.');
    setAddOpen(false);
    setFaDraft({ ...faDraft, assetTag: '', description: '', invoiceNo: '', supplierName: '', cost: '' });
  };

  const submitPayroll = (e: React.FormEvent) => {
    e.preventDefault();
    const basicPay = Number(payDraft.basicPay);
    if (!payDraft.employeeName.trim() || !Number.isFinite(basicPay) || basicPay < 0) {
      toast.error('Employee name and valid basic pay are required.');
      return;
    }
    const item: PayrollRegisterEntry = {
      id: `pay-${Date.now()}`,
      payPeriod: payDraft.payPeriod.trim() || today.slice(0, 7),
      payDate: payDraft.payDate || today,
      employeeName: payDraft.employeeName.trim(),
      employeeTin: payDraft.employeeTin.trim(),
      department: payDraft.department.trim() || 'General',
      basicPay,
      overtimeAndAllowances: Math.max(0, Number(payDraft.overtimeAndAllowances) || 0),
      sssEe: Math.max(0, Number(payDraft.sssEe) || 0),
      philHealthEe: Math.max(0, Number(payDraft.philHealthEe) || 0),
      pagIbigEe: Math.max(0, Number(payDraft.pagIbigEe) || 0),
      withholdingTax: Math.max(0, Number(payDraft.withholdingTax) || 0),
      otherDeductions: Math.max(0, Number(payDraft.otherDeductions) || 0),
      employerShareTotal: Math.max(0, Number(payDraft.employerShareTotal) || 0),
    };
    onUpdateStore({ ...store, payrollEntries: [...store.payrollEntries, item] });
    toast.success('Payroll register row added.');
    setAddOpen(false);
    setPayDraft({ ...payDraft, employeeName: '', employeeTin: '', basicPay: '', overtimeAndAllowances: '0', sssEe: '0', philHealthEe: '0', pagIbigEe: '0', withholdingTax: '0', otherDeductions: '0', employerShareTotal: '0' });
  };

  const submitWht = (e: React.FormEvent) => {
    e.preventDefault();
    const income = Number(whtDraft.incomePayment);
    const rate = Number(whtDraft.taxRatePct);
    if (!whtDraft.payeeName.trim() || !Number.isFinite(income) || income <= 0 || !Number.isFinite(rate) || rate < 0) {
      toast.error('Payee name, positive income payment, and tax rate are required.');
      return;
    }
    const item: ManualWhtRegisterEntry = {
      id: `wht-${Date.now()}`,
      date: whtDraft.date || today,
      refNo: whtDraft.refNo.trim() || `WHT-${Date.now().toString().slice(-4)}`,
      payeeTin: whtDraft.payeeTin.trim(),
      payeeName: whtDraft.payeeName.trim(),
      atcCode: whtDraft.atcCode.trim().toUpperCase() || 'WC158',
      category: whtDraft.category,
      incomePayment: income,
      taxRatePct: rate,
      taxWithheld: Math.round((income * (rate / 100)) * 100) / 100,
      notes: whtDraft.notes.trim(),
    };
    onUpdateStore({ ...store, whtEntries: [...store.whtEntries, item] });
    toast.success('Withholding tax register row recorded.');
    setAddOpen(false);
    setWhtDraft({ ...whtDraft, refNo: '', payeeTin: '', payeeName: '', incomePayment: '', notes: '' });
  };

  const submitFiling = (e: React.FormEvent) => {
    e.preventDefault();
    const due = Number(filingDraft.taxDue);
    const remitted = Number(filingDraft.amountRemitted || 0);
    if (!filingDraft.formType.trim() || !Number.isFinite(due) || due < 0 || !Number.isFinite(remitted) || remitted < 0) {
      toast.error('BIR form type, valid tax due, and valid remitted amount are required.');
      return;
    }
    const item: TaxFilingRemittanceEntry = {
      id: `fil-${Date.now()}`,
      formType: filingDraft.formType.trim().toUpperCase(),
      taxPeriod: filingDraft.taxPeriod.trim() || today.slice(0, 7),
      filingDate: filingDraft.filingDate || today,
      confirmationNo: filingDraft.confirmationNo.trim(),
      taxDue: due,
      amountRemitted: Math.max(0, remitted),
      paymentChannel: filingDraft.paymentChannel.trim(),
      status: filingDraft.status,
      notes: filingDraft.notes.trim(),
    };
    onUpdateStore({ ...store, taxFilings: [...store.taxFilings, item] });
    toast.success('BIR Tax Filing & Remittance entry recorded.');
    setAddOpen(false);
    setFilingDraft({ ...filingDraft, confirmationNo: '', taxDue: '', amountRemitted: '', notes: '' });
  };

  const canAddInCurrentView =
    activeTab !== 'tax-bir-registers' || taxSubTab === 'wht' || taxSubTab === 'filings';

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {activeTab === 'stock-card' && (
            <select
              value={selectedSku}
              onChange={(e) => setSelectedSku(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              <option value="ALL">All SKUs / Inventory Items ({stockCardData.items.length})</option>
              {stockCardData.items.map((it) => (
                <option key={it.code} value={it.code}>{it.code} — {it.name}</option>
              ))}
            </select>
          )}
          {activeTab === 'tax-bir-registers' && (
            <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
              {([
                ['sls', 'VAT Output (SLS)'],
                ['slp', 'VAT Input (SLP)'],
                ['wht', 'Withholding Tax (EWT/WHT)'],
                ['filings', 'Filing & Remittance Log'],
              ] as Array<[TaxSubTab, string]>).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTaxSubTab(id)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-bold transition-colors',
                    taxSubTab === id
                      ? 'bg-cyan-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-700',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeTab === 'fixed-assets-ledger' && (
            <button
              type="button"
              onClick={() => { void handlePostMonthlyDeprJv(); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Post Monthly Depr. JV
            </button>
          )}
          {activeTab === 'payroll-register' && (
            <button
              type="button"
              onClick={() => { void handlePostPayrollJv(); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Post Payroll JV
            </button>
          )}
          {canAddInCurrentView && (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-cyan-700"
            >
              <Plus className="w-3.5 h-3.5" /> Add Entry
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!canExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <FileDown className="w-3.5 h-3.5" /> CSV
          </button>
        </div>
      </div>

      {/* 1. INVENTORY SUBSIDIARY LEDGER (STOCK CARD) */}
      {activeTab === 'stock-card' && (() => {
        const totalInVal = stockCardData.rows.reduce((s, r) => s + r.inValue, 0);
        const totalOutVal = stockCardData.rows.reduce((s, r) => s + r.outValue, 0);
        const lastRow = stockCardData.rows[stockCardData.rows.length - 1];
        return (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Tracked Movements</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-white">{stockCardData.rows.length}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total Stock In Value</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatPeso(totalInVal)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total Stock Out (COGS)</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-rose-600 dark:text-rose-400">{formatPeso(totalOutVal)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">{selectedSku === 'ALL' ? 'Net Movement Value' : 'Ending Balance Value'}</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-cyan-700 dark:text-cyan-400">
                  {formatPeso(selectedSku === 'ALL' ? totalInVal - totalOutVal : (lastRow?.balValue ?? 0))}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">Date</th>
                    <th className="px-2.5 py-2 text-left">SKU / Item</th>
                    <th className="px-2.5 py-2 text-left">Ref No.</th>
                    <th className="px-2.5 py-2 text-left">Particulars</th>
                    <th className="px-2.5 py-2 text-right">In Qty</th>
                    <th className="px-2.5 py-2 text-right">In Value</th>
                    <th className="px-2.5 py-2 text-right">Out Qty</th>
                    <th className="px-2.5 py-2 text-right">Out Value</th>
                    <th className="px-2.5 py-2 text-right">Bal Qty</th>
                    <th className="px-2.5 py-2 text-right">Avg Cost</th>
                    <th className="px-2.5 py-2 text-right">Bal Value</th>
                    <th className="px-2.5 py-2 text-center no-print">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {stockCardData.rows.length === 0 ? (
                    <tr><td colSpan={12} className="px-4 py-8 text-center text-slate-400">No inventory stock card movements recorded yet. Live inventory movements appear automatically, or click Add Entry.</td></tr>
                  ) : stockCardData.rows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-2 font-mono whitespace-nowrap">{r.date}</td>
                      <td className="px-2.5 py-2"><span className="font-mono font-bold">{r.itemCode}</span> <span className="text-slate-500">{r.itemName}</span></td>
                      <td className="px-2.5 py-2 font-mono">{r.reference}</td>
                      <td className="px-2.5 py-2">{r.particulars}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{r.inQty ? r.inQty.toLocaleString() : '—'}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{r.inValue ? formatPeso(r.inValue) : '—'}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">{r.outQty ? r.outQty.toLocaleString() : '—'}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">{r.outValue ? formatPeso(r.outValue) : '—'}</td>
                      <td className={cn('px-2.5 py-2 text-right font-mono tabular-nums font-bold', r.balQty < 0 && 'text-rose-600')}>{r.balQty.toLocaleString()}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.balUnitCost)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-black">{formatPeso(r.balValue)}</td>
                      <td className="px-2.5 py-2 text-center no-print">
                        {r.source === 'Manual' ? (
                          <button type="button" onClick={() => onUpdateStore({ ...store, stockMovements: store.stockMovements.filter((x) => x.id !== r.id) })} className="text-rose-500 hover:text-rose-700" title="Remove">
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        ) : <span className="text-[10px] text-slate-400">Live</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* 2. FIXED ASSETS REGISTER / LEDGER */}
      {activeTab === 'fixed-assets-ledger' && (() => {
        const totalCost = fixedAssetsRows.reduce((s, r) => s + r.cost, 0);
        const totalAccum = fixedAssetsRows.reduce((s, r) => s + r.accumDepr, 0);
        const totalNbv = fixedAssetsRows.reduce((s, r) => s + r.netBookValue, 0);
        const monthlyRun = fixedAssetsRows.filter((r) => r.status === 'Active').reduce((s, r) => s + r.monthlyDepr, 0);
        return (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total Acquisition Cost</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-white">{formatPeso(totalCost)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Accumulated Depreciation</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatPeso(totalAccum)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Net Book Value (NBV)</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-cyan-700 dark:text-cyan-400">{formatPeso(totalNbv)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Monthly Depr. Run Rate</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatPeso(monthlyRun)}</div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">Tag</th>
                    <th className="px-2.5 py-2 text-left">Asset Description</th>
                    <th className="px-2.5 py-2 text-left">Category</th>
                    <th className="px-2.5 py-2 text-left">Acq. Date</th>
                    <th className="px-2.5 py-2 text-right">Life</th>
                    <th className="px-2.5 py-2 text-right">Cost</th>
                    <th className="px-2.5 py-2 text-right">Monthly Depr.</th>
                    <th className="px-2.5 py-2 text-right">Accum. Depr.</th>
                    <th className="px-2.5 py-2 text-right">Net Book Value</th>
                    <th className="px-2.5 py-2 text-left">Status</th>
                    <th className="px-2.5 py-2 text-center no-print">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {fixedAssetsRows.length === 0 ? (
                    <tr><td colSpan={11} className="px-4 py-8 text-center text-slate-400">No fixed assets recorded yet. Live Asset Lapsing items appear automatically, or click Add Entry.</td></tr>
                  ) : fixedAssetsRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-2 font-mono font-bold">{r.assetTag}</td>
                      <td className="px-2.5 py-2 font-semibold">{r.description}</td>
                      <td className="px-2.5 py-2 text-slate-500">{r.category}</td>
                      <td className="px-2.5 py-2 font-mono whitespace-nowrap">{r.acquisitionDate}</td>
                      <td className="px-2.5 py-2 text-right font-mono">{r.usefulLifeYears}y</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.cost)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.monthlyDepr)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatPeso(r.accumDepr)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-black">{formatPeso(r.netBookValue)}</td>
                      <td className="px-2.5 py-2">
                        <span className={cn(
                          'rounded-full px-2 py-0.5 text-[10px] font-bold',
                          r.status === 'Active' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                            : r.status === 'Disposed' ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300'
                              : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
                        )}>{r.status}</span>
                      </td>
                      <td className="px-2.5 py-2 text-center no-print">
                        {r.source === 'Manual' ? (
                          <button type="button" onClick={() => onUpdateStore({ ...store, fixedAssets: store.fixedAssets.filter((x) => x.id !== r.id) })} className="text-rose-500 hover:text-rose-700">
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        ) : <span className="text-[10px] text-slate-400">Live</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* 3. PAYROLL JOURNAL / REGISTER */}
      {activeTab === 'payroll-register' && (() => {
        const totals = filteredPayroll.reduce(
          (acc, p) => {
            const t = computePayrollRowTotals(p);
            acc.gross += t.grossPay;
            acc.ded += t.totalDeductions;
            acc.net += t.netPay;
            acc.erCost += t.totalEmployerCost;
            return acc;
          },
          { gross: 0, ded: 0, net: 0, erCost: 0 },
        );
        return (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total Gross Pay</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-white">{formatPeso(totals.gross)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Employee Deductions</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-rose-600 dark:text-rose-400">{formatPeso(totals.ded)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total Net Pay</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatPeso(totals.net)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total Employer Cost</div>
                <div className="mt-1 text-lg font-black font-mono tabular-nums text-cyan-700 dark:text-cyan-400">{formatPeso(totals.erCost)}</div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">Period / Date</th>
                    <th className="px-2.5 py-2 text-left">Employee &amp; TIN</th>
                    <th className="px-2.5 py-2 text-right">Basic</th>
                    <th className="px-2.5 py-2 text-right">OT/Allow.</th>
                    <th className="px-2.5 py-2 text-right">Gross Pay</th>
                    <th className="px-2.5 py-2 text-right">SSS/PH/HDMF</th>
                    <th className="px-2.5 py-2 text-right">WHT</th>
                    <th className="px-2.5 py-2 text-right">Net Pay</th>
                    <th className="px-2.5 py-2 text-right">ER Share</th>
                    <th className="px-2.5 py-2 text-left">JV Ref</th>
                    <th className="px-2.5 py-2 text-center no-print">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredPayroll.length === 0 ? (
                    <tr><td colSpan={11} className="px-4 py-8 text-center text-slate-400">No payroll register entries recorded yet. Click Add Entry to log employee payroll and post balanced Payroll JVs.</td></tr>
                  ) : filteredPayroll.map((p) => {
                    const t = computePayrollRowTotals(p);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-2.5 py-2 font-mono whitespace-nowrap">{p.payPeriod} <span className="text-slate-400">({p.payDate})</span></td>
                        <td className="px-2.5 py-2"><div className="font-semibold">{p.employeeName}</div><div className="text-[10px] font-mono text-slate-400">{p.employeeTin || p.department}</div></td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(p.basicPay)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(p.overtimeAndAllowances)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(t.grossPay)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">{formatPeso(t.statutoryEe)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">{formatPeso(p.withholdingTax)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400">{formatPeso(t.netPay)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(p.employerShareTotal)}</td>
                        <td className="px-2.5 py-2 font-mono text-[11px]">{p.postedJvRef || '—'}</td>
                        <td className="px-2.5 py-2 text-center no-print">
                          <button type="button" onClick={() => onUpdateStore({ ...store, payrollEntries: store.payrollEntries.filter((x) => x.id !== p.id) })} className="text-rose-500 hover:text-rose-700">
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* 4. TAX & BIR COMPLIANCE REGISTERS */}
      {activeTab === 'tax-bir-registers' && (
        <div className="space-y-3">
          {taxSubTab === 'sls' && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">Date</th>
                    <th className="px-2.5 py-2 text-left">Invoice / Ref</th>
                    <th className="px-2.5 py-2 text-left">Buyer TIN</th>
                    <th className="px-2.5 py-2 text-left">Buyer Name</th>
                    <th className="px-2.5 py-2 text-right">Gross Sales</th>
                    <th className="px-2.5 py-2 text-right">Exempt</th>
                    <th className="px-2.5 py-2 text-right">Zero-Rated</th>
                    <th className="px-2.5 py-2 text-right">Vatable Sales</th>
                    <th className="px-2.5 py-2 text-right">12% Output VAT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {slsRows.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No sales entries found in the selected period for the BIR Summary List of Sales (SLS).</td></tr>
                  ) : slsRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-2 font-mono whitespace-nowrap">{r.date}</td>
                      <td className="px-2.5 py-2 font-mono font-bold">{r.refNo}</td>
                      <td className="px-2.5 py-2 font-mono">{r.buyerTin || '—'}</td>
                      <td className="px-2.5 py-2 font-semibold">{r.buyerName}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.grossSales)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.exemptSales)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.zeroRatedSales)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.vatableSales)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-black text-cyan-700 dark:text-cyan-400">{formatPeso(r.outputVat)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {taxSubTab === 'slp' && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">Date</th>
                    <th className="px-2.5 py-2 text-left">Invoice No.</th>
                    <th className="px-2.5 py-2 text-left">Supplier TIN</th>
                    <th className="px-2.5 py-2 text-left">Supplier Name</th>
                    <th className="px-2.5 py-2 text-right">Gross Purchases</th>
                    <th className="px-2.5 py-2 text-right">Exempt</th>
                    <th className="px-2.5 py-2 text-right">Zero-Rated</th>
                    <th className="px-2.5 py-2 text-right">Vatable</th>
                    <th className="px-2.5 py-2 text-right">12% Input VAT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {slpRows.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No purchase entries found in the selected period for the BIR Summary List of Purchases (SLP).</td></tr>
                  ) : slpRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-2 font-mono whitespace-nowrap">{r.date}</td>
                      <td className="px-2.5 py-2 font-mono font-bold">{r.invoiceNo}</td>
                      <td className="px-2.5 py-2 font-mono">{r.supplierTin || '—'}</td>
                      <td className="px-2.5 py-2 font-semibold">{r.supplierName}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.grossPurchases)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.exemptPurchases)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.zeroRatedPurchases)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(r.vatablePurchases)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400">{formatPeso(r.inputVat)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {taxSubTab === 'wht' && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">Date</th>
                    <th className="px-2.5 py-2 text-left">Ref / 2307</th>
                    <th className="px-2.5 py-2 text-left">Payee TIN</th>
                    <th className="px-2.5 py-2 text-left">Payee Name</th>
                    <th className="px-2.5 py-2 text-left">Category</th>
                    <th className="px-2.5 py-2 text-left">ATC</th>
                    <th className="px-2.5 py-2 text-right">Income Payment</th>
                    <th className="px-2.5 py-2 text-right">Rate</th>
                    <th className="px-2.5 py-2 text-right">Tax Withheld</th>
                    <th className="px-2.5 py-2 text-center no-print">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredWht.length === 0 ? (
                    <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-400">No withholding tax (EWT / Final / Comp.) register entries yet. Click Add Entry to record 2307 / 1601-EQ items.</td></tr>
                  ) : filteredWht.map((w) => (
                    <tr key={w.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-2 font-mono whitespace-nowrap">{w.date}</td>
                      <td className="px-2.5 py-2 font-mono font-bold">{w.refNo}</td>
                      <td className="px-2.5 py-2 font-mono">{w.payeeTin || '—'}</td>
                      <td className="px-2.5 py-2 font-semibold">{w.payeeName}</td>
                      <td className="px-2.5 py-2">{w.category}</td>
                      <td className="px-2.5 py-2 font-mono font-bold">{w.atcCode}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(w.incomePayment)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{w.taxRatePct}%</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-black text-amber-700 dark:text-amber-400">{formatPeso(w.taxWithheld)}</td>
                      <td className="px-2.5 py-2 text-center no-print">
                        <button type="button" onClick={() => onUpdateStore({ ...store, whtEntries: store.whtEntries.filter((x) => x.id !== w.id) })} className="text-rose-500 hover:text-rose-700">
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {taxSubTab === 'filings' && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-2.5 py-2 text-left">BIR Form</th>
                    <th className="px-2.5 py-2 text-left">Period</th>
                    <th className="px-2.5 py-2 text-left">Filing Date</th>
                    <th className="px-2.5 py-2 text-left">eBIR / eFPS Ref</th>
                    <th className="px-2.5 py-2 text-right">Tax Due</th>
                    <th className="px-2.5 py-2 text-right">Remitted</th>
                    <th className="px-2.5 py-2 text-left">Channel</th>
                    <th className="px-2.5 py-2 text-left">Status</th>
                    <th className="px-2.5 py-2 text-center no-print">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredFilings.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No BIR tax filings logged yet. Click Add Entry to track 2550Q, 1601-EQ, 1601-C, 1702Q/RT filings and remittances.</td></tr>
                  ) : filteredFilings.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-2.5 py-2 font-mono font-bold">{f.formType}</td>
                      <td className="px-2.5 py-2 font-mono">{f.taxPeriod}</td>
                      <td className="px-2.5 py-2 font-mono whitespace-nowrap">{f.filingDate}</td>
                      <td className="px-2.5 py-2 font-mono">{f.confirmationNo || '—'}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPeso(f.taxDue)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">{formatPeso(f.amountRemitted)}</td>
                      <td className="px-2.5 py-2">{f.paymentChannel}</td>
                      <td className="px-2.5 py-2">
                        <span className={cn(
                          'rounded-full px-2 py-0.5 text-[10px] font-bold',
                          f.status === 'Filed & Paid' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                            : f.status === 'Pending' ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                              : 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-300',
                        )}>{f.status}</span>
                      </td>
                      <td className="px-2.5 py-2 text-center no-print">
                        <button type="button" onClick={() => onUpdateStore({ ...store, taxFilings: store.taxFilings.filter((x) => x.id !== f.id) })} className="text-rose-500 hover:text-rose-700">
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ADD ENTRY MODAL */}
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={
          activeTab === 'stock-card'
            ? 'Record Stock Card Movement'
            : activeTab === 'fixed-assets-ledger'
              ? 'Add Fixed Asset to Register'
              : activeTab === 'payroll-register'
                ? 'Add Payroll Register Entry'
                : taxSubTab === 'wht'
                  ? 'Add Withholding Tax (EWT/WHT) Entry'
                  : 'Log BIR Tax Filing & Remittance'
        }
        size="md"
      >
        {activeTab === 'stock-card' && (
          <form onSubmit={submitStock} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">SKU / Item Code *</label>
                <input required value={stockDraft.itemCode} onChange={(e) => setStockDraft({ ...stockDraft, itemCode: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Item Name *</label>
                <input required value={stockDraft.itemName} onChange={(e) => setStockDraft({ ...stockDraft, itemName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">Date *</label>
                <input type="date" required value={stockDraft.date} onChange={(e) => setStockDraft({ ...stockDraft, date: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-bold mb-1">Direction</label>
                <select value={stockDraft.direction} onChange={(e) => setStockDraft({ ...stockDraft, direction: e.target.value as 'In' | 'Out' })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                  <option value="In">Stock In (Receipt)</option>
                  <option value="Out">Stock Out (Issuance)</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Ref / Doc No.</label>
                <input value={stockDraft.reference} onChange={(e) => setStockDraft({ ...stockDraft, reference: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Quantity *</label>
                <input type="number" step="0.01" required value={stockDraft.qty} onChange={(e) => setStockDraft({ ...stockDraft, qty: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">Unit Cost (₱) *</label>
                <input type="number" step="0.01" required value={stockDraft.unitCost} onChange={(e) => setStockDraft({ ...stockDraft, unitCost: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </div>
            <div>
              <label className="block font-bold mb-1">Particulars</label>
              <input value={stockDraft.particulars} onChange={(e) => setStockDraft({ ...stockDraft, particulars: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-cyan-600 text-white font-bold hover:bg-cyan-700">Save Movement</button>
            </div>
          </form>
        )}

        {activeTab === 'fixed-assets-ledger' && (
          <form onSubmit={submitFa} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Asset Tag</label>
                <input placeholder="Auto if blank" value={faDraft.assetTag} onChange={(e) => setFaDraft({ ...faDraft, assetTag: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Category</label>
                <input value={faDraft.category} onChange={(e) => setFaDraft({ ...faDraft, category: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
            </div>
            <div>
              <label className="block font-bold mb-1">Asset Description *</label>
              <input required value={faDraft.description} onChange={(e) => setFaDraft({ ...faDraft, description: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">Acq. Date *</label>
                <input type="date" required value={faDraft.acquisitionDate} onChange={(e) => setFaDraft({ ...faDraft, acquisitionDate: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-bold mb-1">Cost (₱) *</label>
                <input type="number" step="0.01" required value={faDraft.cost} onChange={(e) => setFaDraft({ ...faDraft, cost: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">Useful Life (Yrs) *</label>
                <input type="number" step="0.5" required value={faDraft.usefulLifeYears} onChange={(e) => setFaDraft({ ...faDraft, usefulLifeYears: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">Salvage Value</label>
                <input type="number" step="0.01" value={faDraft.salvageValue} onChange={(e) => setFaDraft({ ...faDraft, salvageValue: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">Invoice No.</label>
                <input value={faDraft.invoiceNo} onChange={(e) => setFaDraft({ ...faDraft, invoiceNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Location / Custodian</label>
                <input value={faDraft.custodian} onChange={(e) => setFaDraft({ ...faDraft, custodian: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-cyan-600 text-white font-bold hover:bg-cyan-700">Save Asset</button>
            </div>
          </form>
        )}

        {activeTab === 'payroll-register' && (
          <form onSubmit={submitPayroll} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Pay Period *</label>
                <input required value={payDraft.payPeriod} onChange={(e) => setPayDraft({ ...payDraft, payPeriod: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Pay Date *</label>
                <input type="date" required value={payDraft.payDate} onChange={(e) => setPayDraft({ ...payDraft, payDate: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Employee Name *</label>
                <input required value={payDraft.employeeName} onChange={(e) => setPayDraft({ ...payDraft, employeeName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-bold mb-1">TIN</label>
                <input value={payDraft.employeeTin} onChange={(e) => setPayDraft({ ...payDraft, employeeTin: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">Basic Pay *</label>
                <input type="number" step="0.01" required value={payDraft.basicPay} onChange={(e) => setPayDraft({ ...payDraft, basicPay: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">OT / Allowances</label>
                <input type="number" step="0.01" value={payDraft.overtimeAndAllowances} onChange={(e) => setPayDraft({ ...payDraft, overtimeAndAllowances: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">WHT Comp.</label>
                <input type="number" step="0.01" value={payDraft.withholdingTax} onChange={(e) => setPayDraft({ ...payDraft, withholdingTax: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <div>
                <label className="block font-bold mb-1">SSS EE</label>
                <input type="number" step="0.01" value={payDraft.sssEe} onChange={(e) => setPayDraft({ ...payDraft, sssEe: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">PH EE</label>
                <input type="number" step="0.01" value={payDraft.philHealthEe} onChange={(e) => setPayDraft({ ...payDraft, philHealthEe: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">HDMF EE</label>
                <input type="number" step="0.01" value={payDraft.pagIbigEe} onChange={(e) => setPayDraft({ ...payDraft, pagIbigEe: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">ER Share</label>
                <input type="number" step="0.01" value={payDraft.employerShareTotal} onChange={(e) => setPayDraft({ ...payDraft, employerShareTotal: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-cyan-600 text-white font-bold hover:bg-cyan-700">Save Payroll Row</button>
            </div>
          </form>
        )}

        {activeTab === 'tax-bir-registers' && taxSubTab === 'wht' && (
          <form onSubmit={submitWht} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">Date *</label>
                <input type="date" required value={whtDraft.date} onChange={(e) => setWhtDraft({ ...whtDraft, date: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-bold mb-1">Category</label>
                <select value={whtDraft.category} onChange={(e) => setWhtDraft({ ...whtDraft, category: e.target.value as ManualWhtRegisterEntry['category'] })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                  <option value="Expanded">Expanded (EWT)</option>
                  <option value="Tax on Compensation">Compensation (1601-C)</option>
                  <option value="Final">Final Withholding</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">ATC Code *</label>
                <input required value={whtDraft.atcCode} onChange={(e) => setWhtDraft({ ...whtDraft, atcCode: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Payee Name *</label>
                <input required value={whtDraft.payeeName} onChange={(e) => setWhtDraft({ ...whtDraft, payeeName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-bold mb-1">Payee TIN</label>
                <input value={whtDraft.payeeTin} onChange={(e) => setWhtDraft({ ...whtDraft, payeeTin: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">Ref / 2307 No.</label>
                <input value={whtDraft.refNo} onChange={(e) => setWhtDraft({ ...whtDraft, refNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Income Payment *</label>
                <input type="number" step="0.01" required value={whtDraft.incomePayment} onChange={(e) => setWhtDraft({ ...whtDraft, incomePayment: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">Tax Rate (%) *</label>
                <input type="number" step="0.01" required value={whtDraft.taxRatePct} onChange={(e) => setWhtDraft({ ...whtDraft, taxRatePct: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-cyan-600 text-white font-bold hover:bg-cyan-700">Save WHT Row</button>
            </div>
          </form>
        )}

        {activeTab === 'tax-bir-registers' && taxSubTab === 'filings' && (
          <form onSubmit={submitFiling} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">BIR Form *</label>
                <select value={filingDraft.formType} onChange={(e) => setFilingDraft({ ...filingDraft, formType: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono">
                  <option value="2550Q">2550Q (Quarterly VAT)</option>
                  <option value="2551Q">2551Q (Percentage Tax)</option>
                  <option value="0619-E">0619-E (Monthly EWT)</option>
                  <option value="1601-EQ">1601-EQ (Quarterly EWT)</option>
                  <option value="1601-C">1601-C (WHT Comp.)</option>
                  <option value="1702Q">1702Q (Quarterly ITR)</option>
                  <option value="1702-RT">1702-RT (Annual ITR)</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Tax Period *</label>
                <input required value={filingDraft.taxPeriod} onChange={(e) => setFilingDraft({ ...filingDraft, taxPeriod: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Filing Date *</label>
                <input type="date" required value={filingDraft.filingDate} onChange={(e) => setFilingDraft({ ...filingDraft, filingDate: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">eBIR / eFPS Ref</label>
                <input value={filingDraft.confirmationNo} onChange={(e) => setFilingDraft({ ...filingDraft, confirmationNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Tax Due (₱) *</label>
                <input type="number" step="0.01" required value={filingDraft.taxDue} onChange={(e) => setFilingDraft({ ...filingDraft, taxDue: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
              <div>
                <label className="block font-bold mb-1">Amount Remitted (₱)</label>
                <input type="number" step="0.01" value={filingDraft.amountRemitted} onChange={(e) => setFilingDraft({ ...filingDraft, amountRemitted: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">Payment Channel</label>
                <input value={filingDraft.paymentChannel} onChange={(e) => setFilingDraft({ ...filingDraft, paymentChannel: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-bold mb-1">Status</label>
                <select value={filingDraft.status} onChange={(e) => setFilingDraft({ ...filingDraft, status: e.target.value as TaxFilingRemittanceEntry['status'] })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                  <option value="Filed & Paid">Filed &amp; Paid</option>
                  <option value="Filed Only">Filed Only</option>
                  <option value="Pending">Pending</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-cyan-600 text-white font-bold hover:bg-cyan-700">Save Filing</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
