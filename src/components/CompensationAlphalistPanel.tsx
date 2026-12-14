import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Users, Calendar, FileSpreadsheet, FileDown, Printer, Plus, Trash2, Save,
  Copy, CheckCircle2, AlertTriangle, FileText, ShieldCheck, RefreshCw, Edit3, X, Upload,
} from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { usePermission } from '../lib/teamPermissions';
import { useEntitlements, hasPaidOnlyFeature, assertPaidExportAllowed } from '../lib/subscription';
import { MONTHS } from '../lib/utils';
import { printHtml } from '../lib/reliefInquiry';
import {
  type ClientCompensationWorkbook,
  type CompensationEmployee,
  type CompensationSchedule,
  type EmploymentStatusCode,
  type MonthlyCompensationRecord,
  type SeparationReason,
  createEmptyWorkbook,
  emptyMonthlyRecord,
  normalizeMonthlyRecord,
  computeMonthlyRowTotals,
  summarizeClientCompensation,
  importMonthlyPayrollExcel,
  validate1604CWorkbook,
  generate1604CDat,
  export1604CExcel,
  buildBir2316Html,
  buildBulkBir2316Html,
  downloadBir2316Pdf,
  build1604CSummaryHtml,
  buildSwornDeclarationAnnexFHtml,
  buildBirTransmittalLetterHtml,
  build2316ReceivingLogHtml,
  buildCompleteBirSubmissionPacketHtml,
  loadClientCompensationWorkbook,
  saveClientCompensationWorkbook,
} from '../lib/compensationAlphalist';

type SubTab = 'employees' | 'monthly' | 'annual' | 'packet';

interface Props {
  year: number;
  onYearChange: (year: number) => void;
}

const fmtPeso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const emptyEmployeeForm = (year: number): Omit<CompensationEmployee, 'id'> => ({
  tin: '',
  branchCode: '0000',
  lastName: '',
  firstName: '',
  middleName: '',
  nationality: 'FILIPINO',
  employmentStatus: 'R',
  region: 'NCR',
  address: '',
  zipCode: '',
  dateOfBirth: '',
  contactNo: '',
  schedule: 'S1',
  employmentFrom: `${year}-01-01`,
  employmentTo: '',
  reasonOfSeparation: 'NA',
  substitutedFiling: true,
  dailyStatutoryMinWage: 645,
  factorUsedDays: 313,
  monthlyStatutoryMinWage: Math.round(((645 * 313) / 12) * 100) / 100,
  peraTaxCredit: 0,
  prevEmployer: {
    tin: '',
    name: '',
    address: '',
    zipCode: '',
    employmentStatus: 'R',
    employmentFrom: '',
    employmentTo: '',
    reasonOfSeparation: 'NA',
    nonTaxable13th: 0,
    deMinimis: 0,
    sssGsisPhicPagibig: 0,
    salariesOtherNonTax: 0,
    taxableBasic: 0,
    taxable13th: 0,
    taxableOther: 0,
    taxWithheld: 0,
  },
});

export function CompensationAlphalistPanel({ year, onYearChange }: Props) {
  const { currentClient, currentClientId, showToast } = useAccounting();
  const { user, isAdmin } = useAuth();
  const canExport = usePermission('export_data');
  const canPrint = usePermission('print_reports');
  const entitlements = useEntitlements();
  const canPaidExport = hasPaidOnlyFeature(entitlements, isAdmin);
  const requirePaidExport = (label: string) => {
    if (!canExport) {
      showToast('You do not have permission to export data.');
      return false;
    }
    if (canPaidExport) return true;
    return assertPaidExportAllowed(label);
  };
  const requirePaidPrint = (label: string) => {
    if (!canPrint) {
      showToast('You do not have permission to print reports.');
      return false;
    }
    if (canPaidExport) return true;
    return assertPaidExportAllowed(label);
  };
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [subTab, setSubTab] = useState<SubTab>('monthly');
  const [selectedMonth, setSelectedMonth] = useState<number>(new Date().getMonth() + 1);
  const [workbook, setWorkbook] = useState<ClientCompensationWorkbook>(() =>
    createEmptyWorkbook(currentClientId || 'default', year)
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [storageMode, setStorageMode] = useState<'supabase' | 'local'>('local');
  const [validationErrors, setValidationErrors] = useState<string[] | null>(null);

  // Employee modal / form state
  const [editingEmpId, setEditingEmpId] = useState<string | null>(null);
  const [showEmpForm, setShowEmpForm] = useState(false);
  const [empForm, setEmpForm] = useState<Omit<CompensationEmployee, 'id'>>(() => emptyEmployeeForm(year));
  const [showPrevEmployer, setShowPrevEmployer] = useState(false);

  // Load workbook whenever active client or tax year changes
  useEffect(() => {
    if (!currentClientId) return;
    let cancelled = false;
    setLoading(true);
    setValidationErrors(null);
    void loadClientCompensationWorkbook(currentClientId, year).then(({ workbook: wb, source }) => {
      if (cancelled) return;
      if (!wb.signatory.name && currentClient?.proprietor) {
        wb.signatory = { ...wb.signatory, name: currentClient.proprietor };
      }
      if (!wb.signatory.placeOfNotarization && currentClient?.city) {
        wb.signatory = { ...wb.signatory, placeOfNotarization: currentClient.city };
      }
      setWorkbook(wb);
      setStorageMode(source);
      setDirty(false);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [currentClientId, year]);

  const summaries = useMemo(() => summarizeClientCompensation(workbook), [workbook]);

  const totals = useMemo(() => {
    const gross = summaries.reduce((s, x) => s + x.grossCompensationTotal, 0);
    const nonTax = summaries.reduce((s, x) => s + x.totalNonTaxable, 0);
    const taxable = summaries.reduce((s, x) => s + x.totalTaxableCompensation, 0);
    const taxDue = summaries.reduce((s, x) => s + x.annualTaxDue, 0);
    const withheld = summaries.reduce((s, x) => s + x.totalTaxWithheld, 0);
    const remitted = workbook.remittances.reduce((s, r) => s + (Number(r.taxRemitted) || 0), 0);
    const substituted = summaries.filter((x) => x.employee.substitutedFiling).length;
    const alertCount = summaries.reduce((s, x) => s + x.auditFlags.length, 0);
    return { gross, nonTax, taxable, taxDue, withheld, remitted, variance: withheld - remitted, substituted, alertCount };
  }, [summaries, workbook.remittances]);

  const handleSave = async (nextWb?: ClientCompensationWorkbook) => {
    const target = nextWb || workbook;
    setSaving(true);
    const res = await saveClientCompensationWorkbook(target, user?.id);
    setSaving(false);
    setDirty(false);
    setStorageMode(res.savedTo);
    showToast(
      res.savedTo === 'supabase'
        ? `Saved ${year} 1604-C Compensation Alphalist to cloud.`
        : `Saved ${year} 1604-C Compensation Alphalist locally (run SQL migration to sync to Supabase).`
    );
  };

  // --- 1-Click Monthly Payroll Excel Import ---
  const handleImportPayrollExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const res = importMonthlyPayrollExcel(buf, workbook);
      if (res.importedRows === 0) {
        showToast('No monthly payroll rows detected. Ensure the sheet has "For the Month of <Month>" headers and TIN/Employee columns.');
      } else {
        setWorkbook(res.workbook);
        setDirty(true);
        if (res.monthsFound.length > 0) setSelectedMonth(res.monthsFound[0]);
        showToast(
          `Imported ${res.importedRows} payroll rows across ${res.monthsFound.length} month(s) (${res.importedEmployees} new employee(s)). Click Save Changes.`
        );
      }
    } catch (err: any) {
      showToast(`Failed to import Excel: ${err?.message || 'Invalid workbook'}`);
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  // --- Employee CRUD ---
  const openAddEmployee = () => {
    setEditingEmpId(null);
    setEmpForm(emptyEmployeeForm(year));
    setShowPrevEmployer(false);
    setShowEmpForm(true);
  };

  const openEditEmployee = (emp: CompensationEmployee) => {
    setEditingEmpId(emp.id);
    setEmpForm({
      ...emptyEmployeeForm(year),
      ...emp,
      prevEmployer: { ...emptyEmployeeForm(year).prevEmployer!, ...(emp.prevEmployer || {}) },
    });
    const hasPrev = Boolean(
      emp.prevEmployer && (
        emp.prevEmployer.name || emp.prevEmployer.taxableBasic || emp.prevEmployer.taxWithheld
      )
    );
    setShowPrevEmployer(hasPrev);
    setShowEmpForm(true);
  };

  const submitEmployeeForm = () => {
    const tinDigits = empForm.tin.replace(/\D/g, '');
    if (tinDigits.length !== 9) {
      showToast('Employee TIN must be 9 digits.');
      return;
    }
    if (!empForm.lastName.trim() || !empForm.firstName.trim()) {
      showToast('Employee Last Name and First Name are required.');
      return;
    }
    const factor = Number(empForm.factorUsedDays) || 313;
    const daily = Number(empForm.dailyStatutoryMinWage) || 0;
    const annualSmw = Math.round(daily * factor * 100) / 100;
    const monthlySmw = empForm.monthlyStatutoryMinWage || Math.round((annualSmw / 12) * 100) / 100;

    const cleaned: CompensationEmployee = {
      id: editingEmpId || `emp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ...empForm,
      tin: tinDigits,
      branchCode: (empForm.branchCode.replace(/\D/g, '') || '0000').slice(0, 4).padStart(4, '0'),
      lastName: empForm.lastName.trim().toUpperCase(),
      firstName: empForm.firstName.trim().toUpperCase(),
      middleName: empForm.middleName.trim().toUpperCase(),
      factorUsedDays: factor,
      monthlyStatutoryMinWage: monthlySmw,
      annualStatutoryMinWage: annualSmw,
      prevEmployer: showPrevEmployer ? empForm.prevEmployer : undefined,
    };

    const nextEmployees = editingEmpId
      ? workbook.employees.map((e) => (e.id === editingEmpId ? cleaned : e))
      : [...workbook.employees, cleaned];

    const nextWb = { ...workbook, employees: nextEmployees };
    setWorkbook(nextWb);
    setDirty(true);
    setShowEmpForm(false);
    void handleSave(nextWb);
  };

  const removeEmployee = (empId: string) => {
    const emp = workbook.employees.find((e) => e.id === empId);
    if (!window.confirm(`Remove ${emp?.lastName}, ${emp?.firstName} and all their ${year} monthly payroll entries?`)) return;
    const nextMonthly = { ...workbook.monthly };
    delete nextMonthly[empId];
    const nextWb = {
      ...workbook,
      employees: workbook.employees.filter((e) => e.id !== empId),
      monthly: nextMonthly,
    };
    setWorkbook(nextWb);
    setDirty(true);
    void handleSave(nextWb);
  };

  // --- Monthly Payroll Inline Encoder ---
  const updateMonthlyCell = (empId: string, field: keyof MonthlyCompensationRecord, rawVal: string) => {
    const num = parseFloat(rawVal);
    const val = Number.isFinite(num) && num >= 0 ? num : 0;
    setWorkbook((prev) => {
      const empMonths = prev.monthly[empId] || {};
      const cur = normalizeMonthlyRecord(empMonths[selectedMonth]);
      return {
        ...prev,
        monthly: {
          ...prev.monthly,
          [empId]: {
            ...empMonths,
            [selectedMonth]: { ...cur, [field]: val },
          },
        },
      };
    });
    setDirty(true);
  };

  const copyFromPreviousMonth = () => {
    if (selectedMonth <= 1) {
      showToast('Select February–December to copy from the previous month.');
      return;
    }
    const prevMonth = selectedMonth - 1;
    let copiedCount = 0;
    setWorkbook((prev) => {
      const nextMonthly = { ...prev.monthly };
      prev.employees.forEach((emp) => {
        const src = prev.monthly[emp.id]?.[prevMonth];
        if (src) {
          nextMonthly[emp.id] = {
            ...(nextMonthly[emp.id] || {}),
            [selectedMonth]: { ...normalizeMonthlyRecord(src) },
          };
          copiedCount += 1;
        }
      });
      return { ...prev, monthly: nextMonthly };
    });
    setDirty(true);
    showToast(
      copiedCount > 0
        ? `Copied ${MONTHS[prevMonth - 1]} payroll figures into ${MONTHS[selectedMonth - 1]} for ${copiedCount} employee(s).`
        : `No payroll figures found in ${MONTHS[prevMonth - 1]} to copy.`
    );
  };

  // --- 1601-C Remittances Sync ---
  const syncRemittancesFromPayroll = () => {
    setWorkbook((prev) => {
      const nextRem = prev.remittances.map((r) => {
        let monthTax = 0;
        prev.employees.forEach((emp) => {
          monthTax += Number(prev.monthly[emp.id]?.[r.month]?.taxWithheld || 0);
        });
        return { ...r, taxRemitted: Math.round(monthTax * 100) / 100 };
      });
      return { ...prev, remittances: nextRem };
    });
    setDirty(true);
    showToast('Synced Jan–Dec 1601-C remittance amounts from encoded monthly payroll tax withheld.');
  };

  // --- Exports ---
  const handleExportDat = () => {
    if (!requirePaidExport('BIR 1604-C .DAT exports')) return;
    const errs = validate1604CWorkbook(workbook, currentClient);
    setValidationErrors(errs);
    if (errs.length > 0) {
      showToast(`Fix ${errs.length} BIR validation issue(s) before exporting .DAT.`);
      return;
    }
    const { fileName, content, s1Count, s2Count } = generate1604CDat(workbook, currentClient);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${fileName} (S1: ${s1Count}, S2 MWE: ${s2Count}).`);
  };

  const handleExportExcel = () => {
    if (!requirePaidExport('BIR 1604-C Excel exports')) return;
    if (workbook.employees.length === 0) {
      showToast('Add at least one employee before exporting Excel.');
      return;
    }
    export1604CExcel(workbook, currentClient);
    showToast(`Exported Official BIR Schedule 1 (41-col) & Schedule 2 (53-col) Excel workbook for ${year}.`);
  };

  if (!currentClientId) {
    return (
      <div className="p-8 text-center text-sm text-slate-500 bg-slate-50 dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-700">
        Select a client workspace first to encode monthly payroll and generate 1604-C / 2316 files.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Hidden Excel Import Input */}
      <input
        ref={importInputRef}
        type="file"
        accept=".xlsx,.xls"
        onChange={(e) => void handleImportPayrollExcel(e)}
        className="hidden"
      />

      {/* Top Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200 dark:border-slate-700">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
              1604-C Compensation Alphalist &amp; BIR Form 2316 Workbench
            </div>
            <div className="text-[11px] text-slate-500">
              Client: <strong>{currentClient?.registeredName || currentClient?.name}</strong> · TIN: <span className="font-mono">{currentClient?.tin || 'Not set'}</span> · RDO: {currentClient?.rdoCode || '—'}
              {' · '}
              <span className={storageMode === 'supabase' ? 'text-emerald-600' : 'text-amber-600'}>
                {storageMode === 'supabase' ? 'Cloud Synced' : 'Local Storage'}
              </span>
            </div>
          </div>
          <select
            value={year}
            onChange={(e) => onYearChange(Number(e.target.value))}
            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
          >
            {Array.from({ length: 8 }, (_, i) => new Date().getFullYear() - 5 + i).map((y) => (
              <option key={y} value={y}>Tax Year {y}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import Monthly Payroll (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              dirty
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50'
            }`}
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : dirty ? 'Save Changes' : 'Saved'}
          </button>
          <button
            type="button"
            onClick={handleExportDat}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm cursor-pointer"
          >
            <FileDown className="w-3.5 h-3.5" />
            Export 1604-C .DAT
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Export BIR Excel (.xlsx)
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] font-bold uppercase text-slate-400">Employees</div>
          <div className="text-lg font-black text-slate-800 dark:text-slate-100">{workbook.employees.length}</div>
          <div className="text-[10px] text-slate-500">Substituted: {totals.substituted}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] font-bold uppercase text-slate-400">Gross Comp. (7a)</div>
          <div className="text-base font-black text-slate-800 dark:text-slate-100 font-mono">{fmtPeso(totals.gross)}</div>
          <div className="text-[10px] text-slate-500">Non-Tax (7f/7o): {fmtPeso(totals.nonTax)}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] font-bold uppercase text-slate-400">Taxable Comp. (13)</div>
          <div className="text-base font-black text-indigo-600 dark:text-indigo-400 font-mono">{fmtPeso(totals.taxable)}</div>
          <div className="text-[10px] text-slate-500">Annual Tax Due (14): {fmtPeso(totals.taxDue)}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] font-bold uppercase text-slate-400">Tax Withheld (Jan–Dec)</div>
          <div className="text-base font-black text-emerald-600 dark:text-emerald-400 font-mono">{fmtPeso(totals.withheld)}</div>
          <div className="text-[10px] text-slate-500">1601-C Remitted: {fmtPeso(totals.remitted)}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] font-bold uppercase text-slate-400">Audit Alerts</div>
          <div className={`text-base font-black font-mono ${totals.alertCount === 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
            {totals.alertCount === 0 ? 'All Clear' : `${totals.alertCount} Flag(s)`}
          </div>
          <div className="text-[10px] text-slate-500">1601-C Var: {fmtPeso(totals.variance)}</div>
        </div>
      </div>

      {/* Validation Banner */}
      {validationErrors && validationErrors.length > 0 && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200">
          <div className="font-bold flex items-center gap-2 mb-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            BIR 1604-C Validation Issues ({validationErrors.length})
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {validationErrors.map((err, i) => <li key={i}>{err}</li>)}
          </ul>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
        {[
          { id: 'employees' as SubTab, label: `1. Employee Master (${workbook.employees.length})`, icon: <Users className="w-3.5 h-3.5" /> },
          { id: 'monthly' as SubTab, label: '2. Monthly Payroll Encoder (Jan–Dec)', icon: <Calendar className="w-3.5 h-3.5" /> },
          { id: 'annual' as SubTab, label: `3. Annual 1604-C & 2316s${totals.alertCount > 0 ? ` (${totals.alertCount})` : ''}`, icon: <FileSpreadsheet className="w-3.5 h-3.5" /> },
          { id: 'packet' as SubTab, label: '4. BIR Submission Packet & 1601-C', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              subTab === t.id
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {loading && (
        <div className="p-8 text-center text-xs text-slate-500">Loading {year} compensation workbook...</div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: EMPLOYEE MASTER                                            */}
      {/* ================================================================= */}
      {!loading && subTab === 'employees' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              Encode employee TIN, BIR Schedule (Schedule 1 Non-MWE vs. Schedule 2 MWE), Employment Status, and optional Previous Employer totals — or click <strong>Import Monthly Payroll (.xlsx)</strong> above.
            </p>
            <button
              type="button"
              onClick={openAddEmployee}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Employee
            </button>
          </div>

          {showEmpForm && (
            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-indigo-200 dark:border-indigo-800 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                  {editingEmpId ? 'Edit Employee' : 'Add Employee to 1604-C Alphalist'}
                </h4>
                <button type="button" onClick={() => setShowEmpForm(false)} className="p-1 text-slate-400 hover:text-slate-600">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="form-label">Employee TIN (9 digits) *</label>
                  <input type="text" value={empForm.tin} onChange={(e) => setEmpForm({ ...empForm, tin: e.target.value })} placeholder="123456789" className="form-input font-mono" />
                </div>
                <div>
                  <label className="form-label">Branch Code</label>
                  <input type="text" value={empForm.branchCode} onChange={(e) => setEmpForm({ ...empForm, branchCode: e.target.value })} placeholder="0000" className="form-input font-mono" />
                </div>
                <div>
                  <label className="form-label">Alphalist Schedule</label>
                  <select value={empForm.schedule} onChange={(e) => setEmpForm({ ...empForm, schedule: e.target.value as CompensationSchedule })} className="form-input">
                    <option value="S1">Schedule 1 — Regular Taxable (Non-MWE)</option>
                    <option value="S2">Schedule 2 — Minimum Wage Earner (MWE)</option>
                  </select>
                </div>
                <div>
                  <label className="form-label">Employment Status (BIR Col 4)</label>
                  <select value={empForm.employmentStatus} onChange={(e) => setEmpForm({ ...empForm, employmentStatus: e.target.value as EmploymentStatusCode })} className="form-input">
                    <option value="R">R — Regular</option>
                    <option value="P">P — Probationary</option>
                    <option value="C">C — Contractual</option>
                    <option value="S">S — Seasonal</option>
                    <option value="E">E — Casual</option>
                  </select>
                </div>
                <div>
                  <label className="form-label">Last Name *</label>
                  <input type="text" value={empForm.lastName} onChange={(e) => setEmpForm({ ...empForm, lastName: e.target.value })} className="form-input" />
                </div>
                <div>
                  <label className="form-label">First Name *</label>
                  <input type="text" value={empForm.firstName} onChange={(e) => setEmpForm({ ...empForm, firstName: e.target.value })} className="form-input" />
                </div>
                <div>
                  <label className="form-label">Middle Name</label>
                  <input type="text" value={empForm.middleName} onChange={(e) => setEmpForm({ ...empForm, middleName: e.target.value })} className="form-input" />
                </div>
                <div>
                  <label className="form-label">Region / Nationality</label>
                  <div className="flex gap-1.5">
                    <input type="text" value={empForm.region} onChange={(e) => setEmpForm({ ...empForm, region: e.target.value })} placeholder="NCR" className="form-input w-1/2" />
                    <input type="text" value={empForm.nationality} onChange={(e) => setEmpForm({ ...empForm, nationality: e.target.value })} placeholder="FILIPINO" className="form-input w-1/2" />
                  </div>
                </div>
                <div className="md:col-span-2">
                  <label className="form-label">Registered Address</label>
                  <input type="text" value={empForm.address} onChange={(e) => setEmpForm({ ...empForm, address: e.target.value })} className="form-input" />
                </div>
                <div>
                  <label className="form-label">Employment From</label>
                  <input type="date" value={empForm.employmentFrom} onChange={(e) => setEmpForm({ ...empForm, employmentFrom: e.target.value })} className="form-input" />
                </div>
                <div>
                  <label className="form-label">Employment To (blank if active)</label>
                  <input type="date" value={empForm.employmentTo} onChange={(e) => setEmpForm({ ...empForm, employmentTo: e.target.value })} className="form-input" />
                </div>
                <div>
                  <label className="form-label">Reason of Separation (Col 6)</label>
                  <select value={empForm.reasonOfSeparation} onChange={(e) => setEmpForm({ ...empForm, reasonOfSeparation: e.target.value as SeparationReason })} className="form-input">
                    <option value="NA">NA — Active / Not Applicable</option>
                    <option value="T">T — Terminated / Resigned</option>
                    <option value="TR">TR — Transferred</option>
                    <option value="R">R — Retired</option>
                    <option value="D">D — Deceased</option>
                  </select>
                </div>
                <div>
                  <label className="form-label">5% PERA Tax Credit (Col 16)</label>
                  <input type="number" step="0.01" value={empForm.peraTaxCredit || 0} onChange={(e) => setEmpForm({ ...empForm, peraTaxCredit: Number(e.target.value) || 0 })} className="form-input font-mono" />
                </div>
                {empForm.schedule === 'S2' && (
                  <>
                    <div>
                      <label className="form-label">Daily SMW (7b)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={empForm.dailyStatutoryMinWage}
                        onChange={(e) => {
                          const d = Number(e.target.value) || 0;
                          const f = empForm.factorUsedDays || 313;
                          setEmpForm({ ...empForm, dailyStatutoryMinWage: d, monthlyStatutoryMinWage: Math.round(((d * f) / 12) * 100) / 100 });
                        }}
                        className="form-input font-mono"
                      />
                    </div>
                    <div>
                      <label className="form-label">Factor Days/Yr (7e) &amp; Mo. SMW</label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          value={empForm.factorUsedDays || 313}
                          onChange={(e) => {
                            const f = Number(e.target.value) || 313;
                            const d = empForm.dailyStatutoryMinWage || 0;
                            setEmpForm({ ...empForm, factorUsedDays: f, monthlyStatutoryMinWage: Math.round(((d * f) / 12) * 100) / 100 });
                          }}
                          className="form-input font-mono w-1/3"
                        />
                        <input
                          type="number"
                          step="0.01"
                          value={empForm.monthlyStatutoryMinWage}
                          onChange={(e) => setEmpForm({ ...empForm, monthlyStatutoryMinWage: Number(e.target.value) || 0 })}
                          className="form-input font-mono w-2/3"
                        />
                      </div>
                    </div>
                  </>
                )}
                <div className="flex items-center gap-2 pt-5 md:col-span-2">
                  <input
                    id="subFilingChk"
                    type="checkbox"
                    checked={empForm.substitutedFiling}
                    onChange={(e) => setEmpForm({ ...empForm, substitutedFiling: e.target.checked })}
                    className="w-4 h-4 rounded accent-indigo-600"
                  />
                  <label htmlFor="subFilingChk" className="font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                    Qualified for Substituted Filing (Col 19 / Annex F)
                  </label>
                </div>
              </div>

              {/* Optional Previous Employer */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={showPrevEmployer} onChange={(e) => setShowPrevEmployer(e.target.checked)} className="w-4 h-4 rounded accent-indigo-600" />
                  Include Previous Employer Compensation (Cols 8–12 &amp; 15a for mid-year hires with prior 2316)
                </label>
                {showPrevEmployer && empForm.prevEmployer && (
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3 mt-3 text-xs">
                    <div>
                      <label className="form-label">Prev Employer Name</label>
                      <input type="text" value={empForm.prevEmployer.name || ''} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, name: e.target.value } })} className="form-input" />
                    </div>
                    <div>
                      <label className="form-label">Prev Employer TIN (8)</label>
                      <input type="text" value={empForm.prevEmployer.tin || ''} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, tin: e.target.value } })} className="form-input font-mono" />
                    </div>
                    <div>
                      <label className="form-label">Prev Non-Tax 13th (12b)</label>
                      <input type="number" step="0.01" value={empForm.prevEmployer.nonTaxable13th} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, nonTaxable13th: Number(e.target.value) || 0 } })} className="form-input font-mono" />
                    </div>
                    <div>
                      <label className="form-label">Prev SSS/PHIC/HDMF (12d)</label>
                      <input type="number" step="0.01" value={empForm.prevEmployer.sssGsisPhicPagibig} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, sssGsisPhicPagibig: Number(e.target.value) || 0 } })} className="form-input font-mono" />
                    </div>
                    <div>
                      <label className="form-label">Prev Taxable Basic (12g)</label>
                      <input type="number" step="0.01" value={empForm.prevEmployer.taxableBasic} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, taxableBasic: Number(e.target.value) || 0 } })} className="form-input font-mono" />
                    </div>
                    <div>
                      <label className="form-label">Prev Taxable Other (12i)</label>
                      <input type="number" step="0.01" value={empForm.prevEmployer.taxableOther} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, taxableOther: Number(e.target.value) || 0 } })} className="form-input font-mono" />
                    </div>
                    <div>
                      <label className="form-label">Prev Tax Withheld (15a)</label>
                      <input type="number" step="0.01" value={empForm.prevEmployer.taxWithheld} onChange={(e) => setEmpForm({ ...empForm, prevEmployer: { ...empForm.prevEmployer!, taxWithheld: Number(e.target.value) || 0 } })} className="form-input font-mono" />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowEmpForm(false)} className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer">
                  Cancel
                </button>
                <button type="button" onClick={submitEmployeeForm} className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer">
                  {editingEmpId ? 'Update Employee' : 'Save Employee'}
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 text-left">TIN</th>
                  <th className="px-3 py-2.5 text-left">Employee Name</th>
                  <th className="px-3 py-2.5 text-left">Schedule / Status</th>
                  <th className="px-3 py-2.5 text-left">Employment Period</th>
                  <th className="px-3 py-2.5 text-center">Substituted Filing</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {workbook.employees.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                      No employees added yet. Click <strong>Add Employee</strong> or <strong>Import Monthly Payroll (.xlsx)</strong> to populate automatically.
                    </td>
                  </tr>
                ) : workbook.employees.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2.5 font-mono font-bold text-slate-700 dark:text-slate-200">{emp.tin}-{emp.branchCode}</td>
                    <td className="px-3 py-2.5 font-bold text-slate-800 dark:text-slate-100">{emp.lastName}, {emp.firstName} {emp.middleName}</td>
                    <td className="px-3 py-2.5">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${emp.schedule === 'S2' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300'}`}>
                        {emp.schedule === 'S2' ? 'S2 — MWE' : 'S1 — Taxable'} · {emp.employmentStatus || 'R'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-slate-500">{emp.employmentFrom || '—'} to {emp.employmentTo || 'Present'}</td>
                    <td className="px-3 py-2.5 text-center">
                      {emp.substitutedFiling ? <CheckCircle2 className="w-4 h-4 text-emerald-600 inline" /> : <span className="text-slate-400">No</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right space-x-1">
                      <button type="button" onClick={() => openEditEmployee(emp)} className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 cursor-pointer" title="Edit employee">
                        <Edit3 className="w-3.5 h-3.5 inline" />
                      </button>
                      <button type="button" onClick={() => removeEmployee(emp.id)} className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/30 cursor-pointer" title="Delete employee">
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: MONTHLY PAYROLL ENCODER (REAL PAYROLL -> BIR 1604-C)       */}
      {/* ================================================================= */}
      {!loading && subTab === 'monthly' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {MONTHS.map((mName, idx) => {
                const mNum = idx + 1;
                return (
                  <button
                    key={mName}
                    type="button"
                    onClick={() => setSelectedMonth(mNum)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                      selectedMonth === mNum
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {mName.slice(0, 3)}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={copyFromPreviousMonth}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> Copy Previous Month
              </button>
              <button
                type="button"
                onClick={() => { setSubTab('employees'); openAddEmployee(); }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Employee
              </button>
            </div>
          </div>

          <div className="text-[11px] text-slate-500">
            Encoding <strong>{MONTHS[selectedMonth - 1]} {year}</strong> directly from your monthly payroll sheet. CAPOTBOOKS automatically deducts <strong>SSS + PHIC + HDMF</strong> from Gross Basic to compute BIR Schedule 1 <strong>(7g) Net Basic</strong>, pools <strong>Other Benefits + 13th Month</strong> against the <strong>₱90,000</strong> ceiling, and routes <strong>OT / Holiday / Night Diff / Hazard</strong> to Taxable (S1) or Exempt (S2 MWE).
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-500">
                <tr>
                  <th className="px-2.5 py-2 text-left sticky left-0 bg-slate-50 dark:bg-slate-800 z-10 min-w-[155px]">Employee</th>
                  <th className="px-1.5 py-2 text-right">Basic Salary</th>
                  <th className="px-1.5 py-2 text-right">OT</th>
                  <th className="px-1.5 py-2 text-right">Holiday</th>
                  <th className="px-1.5 py-2 text-right">Night Diff</th>
                  <th className="px-1.5 py-2 text-right">Hazard</th>
                  <th className="px-1.5 py-2 text-right">De Minimis</th>
                  <th className="px-1.5 py-2 text-right" title="Pooled with 13th Month under ₱90,000 cap">Other Ben.</th>
                  <th className="px-1.5 py-2 text-right" title="Pooled with Other Benefits under ₱90,000 cap">13th Mo.</th>
                  <th className="px-1.5 py-2 text-right">SSS (EE)</th>
                  <th className="px-1.5 py-2 text-right">PHIC (EE)</th>
                  <th className="px-1.5 py-2 text-right">HDMF (EE)</th>
                  <th className="px-2 py-2 text-right bg-slate-100/70 dark:bg-slate-800">Gross</th>
                  <th className="px-2 py-2 text-right bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300">Taxable</th>
                  <th className="px-1.5 py-2 text-right text-emerald-700 dark:text-emerald-400">Tax W/H</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {workbook.employees.length === 0 ? (
                  <tr>
                    <td colSpan={15} className="px-4 py-10 text-center text-slate-400">
                      Add employees or click <strong>Import Monthly Payroll (.xlsx)</strong> to start encoding {MONTHS[selectedMonth - 1]} {year} payroll.
                    </td>
                  </tr>
                ) : workbook.employees.map((emp) => {
                  const rec = normalizeMonthlyRecord(workbook.monthly[emp.id]?.[selectedMonth]);
                  const { totalSalaries, taxableSalaries } = computeMonthlyRowTotals(rec, emp.schedule);
                  const numInput = (field: keyof MonthlyCompensationRecord) => (
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={rec[field] || ''}
                      placeholder="0.00"
                      onChange={(e) => updateMonthlyCell(emp.id, field, e.target.value)}
                      className="w-20 px-1.5 py-1 text-right font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  );
                  return (
                    <tr key={emp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-2.5 py-2 sticky left-0 bg-white dark:bg-slate-900 z-10 border-r border-slate-100 dark:border-slate-800">
                        <div className="font-bold text-slate-800 dark:text-slate-100 truncate max-w-[150px]">{emp.lastName}, {emp.firstName}</div>
                        <div className="text-[10px] text-slate-400 font-mono">{emp.tin} · {emp.schedule}</div>
                      </td>
                      <td className="px-1 py-1.5 text-right">{numInput('basicSalary')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('overtimePay')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('holidayPay')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('nightShiftDiff')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('hazardPay')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('deMinimis')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('otherBenefits')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('thirteenthMonth')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('sss')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('phic')}</td>
                      <td className="px-1 py-1.5 text-right">{numInput('hdmf')}</td>
                      <td className="px-2 py-1.5 text-right font-mono font-bold text-slate-700 dark:text-slate-200 bg-slate-50/70 dark:bg-slate-800/40 whitespace-nowrap">
                        {totalSalaries.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50/40 dark:bg-indigo-950/20 whitespace-nowrap">
                        {taxableSalaries.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="px-1 py-1.5 text-right">{numInput('taxWithheld')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: ANNUAL 1604-C SUMMARY, AUDIT ALERTS & BIR FORM 2316        */}
      {/* ================================================================= */}
      {!loading && subTab === 'annual' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              Official BIR 1604-C annual roll-up (Jan–Dec {year}): Basic Salary net of SSS/PHIC/HDMF <strong>(7g)</strong>, ₱90,000 13th Month + Other Benefits cap <strong>(7b / 7h)</strong>, and 2023+ TRAIN Law Tax Due <strong>(14)</strong>.
            </p>
            <button
              type="button"
              disabled={summaries.length === 0}
              onClick={() => { if (!requirePaidPrint('Bulk BIR Form 2316 printouts')) return; printHtml(buildBulkBir2316Html(workbook, currentClient)); }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Print All BIR Form 2316s ({summaries.length})
            </button>
          </div>

          {/* Automated BIR Compliance Audit Alerts */}
          {totals.alertCount > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
              <div className="font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                Automated BIR Compliance &amp; Payroll Audit Flags ({totals.alertCount})
              </div>
              <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
                {summaries.flatMap((s) =>
                  s.auditFlags.map((flag, i) => (
                    <li key={`${s.employee.id}-${i}`}>
                      <strong>{s.employee.lastName}, {s.employee.firstName}</strong>: {flag}
                    </li>
                  ))
                )}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 text-left">Employee / TIN</th>
                  <th className="px-2 py-2.5 text-center">Mos.</th>
                  <th className="px-2.5 py-2.5 text-right">Gross (7a)</th>
                  <th className="px-2.5 py-2.5 text-right">Non-Tax (7f/o)</th>
                  <th className="px-2.5 py-2.5 text-right">Net Basic (7g)</th>
                  <th className="px-2.5 py-2.5 text-right">&gt;90k Exc. (7h)</th>
                  <th className="px-2.5 py-2.5 text-right">Taxable (13)</th>
                  <th className="px-2.5 py-2.5 text-right">Tax Due (14)</th>
                  <th className="px-2.5 py-2.5 text-right">Withheld</th>
                  <th className="px-2.5 py-2.5 text-right">Due / (Ref)</th>
                  <th className="px-3 py-2.5 text-right">BIR Form 2316</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {summaries.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-10 text-center text-slate-400">
                      No employees encoded yet.
                    </td>
                  </tr>
                ) : summaries.map((s) => (
                  <tr key={s.employee.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-slate-800 dark:text-slate-100">{s.employee.lastName}, {s.employee.firstName}</div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {s.employee.tin} · {s.employee.schedule} · {s.employee.substitutedFiling ? 'Sub' : 'Non-Sub'}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-center font-mono text-slate-500">{s.monthsEncoded}/12</td>
                    <td className="px-2.5 py-2.5 text-right font-mono">{fmtPeso(s.grossCompensationTotal)}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-slate-500">{fmtPeso(s.totalNonTaxable)}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-slate-600 dark:text-slate-300">{fmtPeso(s.presentTaxableBasic)}</td>
                    <td className={`px-2.5 py-2.5 text-right font-mono ${s.present13thExcessToTaxable > 0 ? 'font-bold text-amber-600' : 'text-slate-400'}`}>
                      {fmtPeso(s.present13thExcessToTaxable)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono font-bold text-indigo-600 dark:text-indigo-400">{fmtPeso(s.totalTaxableCompensation)}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono font-bold">{fmtPeso(s.annualTaxDue)}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 font-bold">{fmtPeso(s.totalTaxWithheld)}</td>
                    <td className={`px-2.5 py-2.5 text-right font-mono font-bold ${s.taxPayableOrRefund > 0.01 ? 'text-rose-600' : s.taxPayableOrRefund < -0.01 ? 'text-amber-600' : 'text-emerald-600'}`}>
                      {fmtPeso(s.taxPayableOrRefund)}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => { if (!requirePaidExport('BIR Form 2316 PDF exports')) return; downloadBir2316Pdf(s, year, currentClient, workbook.signatory); }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 cursor-pointer"
                      >
                        <FileDown className="w-3 h-3" /> PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => { if (!requirePaidPrint('BIR Form 2316 printouts')) return; printHtml(buildBir2316Html(s, year, currentClient, workbook.signatory)); }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" /> Print
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: BIR SUBMISSION PACKET & MONTHLY 1601-C REMITTANCES         */}
      {/* ================================================================= */}
      {!loading && subTab === 'packet' && (
        <div className="flex flex-col gap-5">
          {/* Authorized Signatory & Filing Metadata */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="text-xs font-extrabold uppercase tracking-wide text-slate-600 dark:text-slate-300">
              Authorized Signatory &amp; BIR Submission Metadata
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="form-label">Signatory Full Name</label>
                <input
                  type="text"
                  value={workbook.signatory.name}
                  onChange={(e) => { setWorkbook({ ...workbook, signatory: { ...workbook.signatory, name: e.target.value } }); setDirty(true); }}
                  placeholder="e.g., JUAN DELA CRUZ"
                  className="form-input"
                />
              </div>
              <div>
                <label className="form-label">Title / Designation</label>
                <input
                  type="text"
                  value={workbook.signatory.title}
                  onChange={(e) => { setWorkbook({ ...workbook, signatory: { ...workbook.signatory, title: e.target.value } }); setDirty(true); }}
                  className="form-input"
                />
              </div>
              <div>
                <label className="form-label">Signatory TIN</label>
                <input
                  type="text"
                  value={workbook.signatory.tin}
                  onChange={(e) => { setWorkbook({ ...workbook, signatory: { ...workbook.signatory, tin: e.target.value } }); setDirty(true); }}
                  placeholder="123456789"
                  className="form-input font-mono"
                />
              </div>
              <div>
                <label className="form-label">City / Place of Notarization (Annex F)</label>
                <input
                  type="text"
                  value={workbook.signatory.placeOfNotarization}
                  onChange={(e) => { setWorkbook({ ...workbook, signatory: { ...workbook.signatory, placeOfNotarization: e.target.value } }); setDirty(true); }}
                  placeholder="e.g., Makati City"
                  className="form-input"
                />
              </div>
              <div>
                <label className="form-label">Submission Date</label>
                <input
                  type="date"
                  value={workbook.signatory.filingDate}
                  onChange={(e) => { setWorkbook({ ...workbook, signatory: { ...workbook.signatory, filingDate: e.target.value } }); setDirty(true); }}
                  className="form-input"
                />
              </div>
              <div>
                <label className="form-label">BIR Submission Channel</label>
                <select
                  value={workbook.signatory.submissionMode}
                  onChange={(e) => { setWorkbook({ ...workbook, signatory: { ...workbook.signatory, submissionMode: e.target.value as 'eAFS' | 'RDO Dropbox / USB' } }); setDirty(true); }}
                  className="form-input"
                >
                  <option value="eAFS">BIR eAFS (Online PDF Upload)</option>
                  <option value="RDO Dropbox / USB">RDO Dropbox / USB / DVD-R</option>
                </select>
              </div>
            </div>
          </div>

          {/* BIR Submission Documents Grid */}
          <div className="p-5 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-800/60 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                  Other Required BIR Submission Documents ({year})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Generate and print all supporting attachments required alongside your 1604-C .DAT file and signed BIR Form 2316 copies.
                </p>
              </div>
              <button
                type="button"
                onClick={() => { if (!requirePaidPrint('BIR 1604-C submission packet printouts')) return; printHtml(buildCompleteBirSubmissionPacketHtml(workbook, currentClient)); }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm cursor-pointer"
              >
                <Printer className="w-4 h-4" /> Print Complete BIR Packet (All 4 Docs)
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  title: 'BIR Form 1604-C Summary',
                  desc: 'Annual return totals + Part II Jan–Dec 1601-C remittance reconciliation.',
                  onClick: () => { if (!requirePaidPrint('BIR Form 1604-C Summary printouts')) return; printHtml(build1604CSummaryHtml(workbook, currentClient)); },
                },
                {
                  title: 'Sworn Declaration (Annex "F")',
                  desc: 'Certified List of Employees Qualified for Substituted Filing + Notarial Jurat.',
                  onClick: () => { if (!requirePaidPrint('BIR Annex F Sworn Declaration printouts')) return; printHtml(buildSwornDeclarationAnnexFHtml(workbook, currentClient)); },
                },
                {
                  title: 'BIR RDO Transmittal Letter',
                  desc: 'Formal cover letter to RDO with official submission enclosures checklist.',
                  onClick: () => { if (!requirePaidPrint('BIR Transmittal Letter printouts')) return; printHtml(buildBirTransmittalLetterHtml(workbook, currentClient)); },
                },
                {
                  title: '2316 Employee Receiving Log',
                  desc: 'Printable distribution sign-off sheet for Jan 31 statutory release proof.',
                  onClick: () => { if (!requirePaidPrint('BIR 2316 Receiving Log printouts')) return; printHtml(build2316ReceivingLogHtml(workbook, currentClient)); },
                },
              ].map((doc) => (
                <button
                  key={doc.title}
                  type="button"
                  onClick={doc.onClick}
                  className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 text-left transition-all cursor-pointer flex flex-col justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      {doc.title}
                    </div>
                    <p className="text-[10px] text-slate-500 mt-1">{doc.desc}</p>
                  </div>
                  <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">Open / Print →</span>
                </button>
              ))}
            </div>
          </div>

          {/* Part II: Monthly 1601-C Remittance Schedule */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                  1604-C Part II — Monthly 1601-C Remittance Schedule ({year})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Encode bank/eFPS remittance details per month to reconcile against total tax withheld on your 1604-C Alphalist.
                </p>
              </div>
              <button
                type="button"
                onClick={syncRemittancesFromPayroll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Auto-Fill from Monthly Payroll
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2 text-left">Month</th>
                    <th className="px-2 py-2 text-left">Date Remitted</th>
                    <th className="px-2 py-2 text-left">Drawee Bank / RCO</th>
                    <th className="px-2 py-2 text-left">TRA / eFPS / ROR No.</th>
                    <th className="px-2 py-2 text-right">Tax Remitted (₱)</th>
                    <th className="px-2 py-2 text-right">Penalties (₱)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {workbook.remittances.map((rem, idx) => (
                    <tr key={rem.month}>
                      <td className="px-3 py-1.5 font-bold text-slate-700 dark:text-slate-200">{MONTHS[rem.month - 1]}</td>
                      <td className="px-2 py-1.5">
                        <input
                          type="date"
                          value={rem.dateOfRemittance}
                          onChange={(e) => {
                            const next = workbook.remittances.map((r, i) => (i === idx ? { ...r, dateOfRemittance: e.target.value } : r));
                            setWorkbook({ ...workbook, remittances: next });
                            setDirty(true);
                          }}
                          className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={rem.draweeBankOrRco}
                          placeholder="e.g., BIR / eBIRForms"
                          onChange={(e) => {
                            const next = workbook.remittances.map((r, i) => (i === idx ? { ...r, draweeBankOrRco: e.target.value } : r));
                            setWorkbook({ ...workbook, remittances: next });
                            setDirty(true);
                          }}
                          className="w-36 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={rem.traOrRorNo}
                          placeholder="Ref / ROR #"
                          onChange={(e) => {
                            const next = workbook.remittances.map((r, i) => (i === idx ? { ...r, traOrRorNo: e.target.value } : r));
                            setWorkbook({ ...workbook, remittances: next });
                            setDirty(true);
                          }}
                          className="w-32 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="number"
                          step="0.01"
                          value={rem.taxRemitted || ''}
                          placeholder="0.00"
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 0;
                            const next = workbook.remittances.map((r, i) => (i === idx ? { ...r, taxRemitted: val } : r));
                            setWorkbook({ ...workbook, remittances: next });
                            setDirty(true);
                          }}
                          className="w-28 px-2 py-1 text-right font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="number"
                          step="0.01"
                          value={rem.surcharge || ''}
                          placeholder="0.00"
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 0;
                            const next = workbook.remittances.map((r, i) => (i === idx ? { ...r, surcharge: val } : r));
                            setWorkbook({ ...workbook, remittances: next });
                            setDirty(true);
                          }}
                          className="w-24 px-2 py-1 text-right font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
