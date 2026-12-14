import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  Users,
  Play,
  Settings,
  Plus,
  Edit2,
  Trash2,
  FileDown,
  Printer,
  CheckCircle2,
  BookOpen,
  X,
  Save,
  Receipt,
} from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { cn, generateCSV } from '../lib/utils';
import { getClientLegalDisplayName, getCoaAccounts } from '../lib/accountingBalances';
import { printReportPage } from '../lib/reportPrint';
import {
  DEFAULT_PAYROLL_SETTINGS,
  buildPayrollJournalVoucher,
  computePayRunLine,
  loadUniversalPayroll,
  saveUniversalPayroll,
  summarizePayRunLines,
  type PayBasis,
  type PayFrequency,
  type PayRunLineInput,
  type PayoutMethod,
  type UniversalEmployee,
  type UniversalPayRun,
  type UniversalPayrollSettings,
  type UniversalPayrollStore,
} from '../lib/universalPayroll';

type PayrollTab = 'overview' | 'employees' | 'run' | 'settings';

export interface UniversalPayrollProps {
  company?: { name?: string; tin?: string; address?: string; email?: string };
  initialPage?: 'dashboard' | 'settings' | string;
}

const PAY_BASIS_LABELS: Record<PayBasis, string> = {
  monthly: 'Monthly Salaried',
  semi_monthly: 'Semi-Monthly Rate',
  daily: 'Daily-Rated',
  hourly: 'Hourly-Rated',
  project: 'Project / Commission',
};

const FREQ_LABELS: Record<PayFrequency, string> = {
  semi_monthly: 'Semi-Monthly (2× / month)',
  monthly: 'Monthly (1× / month)',
  weekly: 'Weekly (4× / month)',
};

const fmtPeso = (n: number) => {
  const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < -0.004 ? `-₱${abs}` : `₱${abs}`;
};

const makeBlankEmployee = (count: number): UniversalEmployee => ({
  id: `emp-${Date.now()}`,
  employeeCode: `EMP-${String(count + 1).padStart(3, '0')}`,
  fullName: '',
  role: '',
  department: 'General',
  payBasis: 'monthly',
  baseRate: 0,
  defaultAllowance: 0,
  payoutMethod: 'Bank Transfer',
  payoutAccount: '',
  tin: '',
  sssNo: '',
  philHealthNo: '',
  pagIbigNo: '',
  applySss: true,
  applyPhilHealth: true,
  applyPagIbig: true,
  applyWithholdingTax: true,
  status: 'active',
});

export function UniversalPayroll({ company, initialPage }: UniversalPayrollProps) {
  const { currentClient, currentClientId, saveJournalVoucher, showToast } = useAccounting();
  const clientId = currentClientId ? String(currentClientId) : 'default';

  const [tab, setTab] = useState<PayrollTab>(initialPage === 'settings' ? 'settings' : 'overview');
  const [store, setStore] = useState<UniversalPayrollStore>(() => ({
    employees: [],
    runs: [],
    settings: { ...DEFAULT_PAYROLL_SETTINGS },
  }));

  // Employee modal state
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<UniversalEmployee>(() => makeBlankEmployee(0));

  // Active Pay Run builder state
  const todayIso = new Date().toISOString().slice(0, 10);
  const [runFrequency, setRunFrequency] = useState<PayFrequency>('semi_monthly');
  const [runPeriodStart, setRunPeriodStart] = useState<string>(`${todayIso.slice(0, 8)}01`);
  const [runPeriodEnd, setRunPeriodEnd] = useState<string>(`${todayIso.slice(0, 8)}15`);
  const [runPayDate, setRunPayDate] = useState<string>(todayIso);
  const [runInputs, setRunInputs] = useState<Record<string, PayRunLineInput>>({});
  const [editingRunId, setEditingRunId] = useState<string | null>(null);

  // Payslips preview modal
  const [viewingRun, setViewingRun] = useState<UniversalPayRun | null>(null);
  const [postingRunId, setPostingRunId] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialPage === 'settings' ? 'settings' : 'overview');
  }, [initialPage]);

  useEffect(() => {
    const loaded = loadUniversalPayroll(clientId);
    setStore(loaded);
    setRunFrequency(loaded.settings.defaultFrequency || 'semi_monthly');
  }, [clientId]);

  const persistStore = (next: UniversalPayrollStore) => {
    setStore(next);
    saveUniversalPayroll(clientId, next);
  };

  const activeEmployees = useMemo(
    () => store.employees.filter(e => e.status === 'active'),
    [store.employees]
  );

  const coaAccounts = useMemo(
    () => (currentClient ? getCoaAccounts(currentClient) : []),
    [currentClient]
  );

  // Seed default worksheet rows when switching to Run Payroll tab
  const startNewPayRun = () => {
    const initial: Record<string, PayRunLineInput> = {};
    const defaultDays = store.settings.defaultFrequency === 'semi_monthly'
      ? Math.round((store.settings.workingDaysPerMonth || 22) / 2)
      : store.settings.defaultFrequency === 'weekly'
      ? 5
      : store.settings.workingDaysPerMonth || 22;

    activeEmployees.forEach(emp => {
      const defaultUnits =
        emp.payBasis === 'daily'
          ? defaultDays
          : emp.payBasis === 'hourly'
          ? defaultDays * (store.settings.workingHoursPerDay || 8)
          : 1;
      initial[emp.id] = {
        employeeId: emp.id,
        unitsWorked: defaultUnits,
        overtimeHours: 0,
        allowance: emp.defaultAllowance || 0,
        bonusOrCommission: 0,
        otherDeductions: 0,
      };
    });
    setRunInputs(initial);
    setEditingRunId(null);
    setRunFrequency(store.settings.defaultFrequency || 'semi_monthly');
    setTab('run');
  };

  const loadRunForEdit = (run: UniversalPayRun) => {
    const nextInputs: Record<string, PayRunLineInput> = {};
    run.lines.forEach(l => {
      nextInputs[l.employeeId] = {
        employeeId: l.employeeId,
        unitsWorked: l.unitsWorked,
        overtimeHours: l.overtimeHours,
        allowance: l.allowance,
        bonusOrCommission: l.bonusOrCommission,
        otherDeductions: l.otherDeductions,
        notes: l.notes,
      };
    });
    setRunInputs(nextInputs);
    setRunFrequency(run.frequency);
    setRunPeriodStart(run.periodStart);
    setRunPeriodEnd(run.periodEnd);
    setRunPayDate(run.payDate);
    setEditingRunId(run.id);
    setTab('run');
  };

  const computedRunLines = useMemo(() => {
    return activeEmployees.map(emp => {
      const inp = runInputs[emp.id] || {
        employeeId: emp.id,
        unitsWorked: emp.payBasis === 'daily' ? 11 : emp.payBasis === 'hourly' ? 88 : 1,
        overtimeHours: 0,
        allowance: emp.defaultAllowance || 0,
        bonusOrCommission: 0,
        otherDeductions: 0,
      };
      return computePayRunLine(emp, inp, runFrequency, store.settings);
    });
  }, [activeEmployees, runFrequency, runInputs, store.settings]);

  const computedRunTotals = useMemo(
    () => summarizePayRunLines(computedRunLines),
    [computedRunLines]
  );

  // CRUD: Employees
  const handleSaveEmployee = () => {
    if (!editingEmp.fullName.trim()) {
      showToast('Please enter the employee name.');
      return;
    }
    const clean: UniversalEmployee = {
      ...editingEmp,
      fullName: editingEmp.fullName.trim(),
      role: editingEmp.role.trim() || 'Staff',
      department: editingEmp.department.trim() || 'General',
      baseRate: Number(editingEmp.baseRate) || 0,
      defaultAllowance: Number(editingEmp.defaultAllowance) || 0,
    };
    const exists = store.employees.some(e => e.id === clean.id);
    const nextEmployees = exists
      ? store.employees.map(e => (e.id === clean.id ? clean : e))
      : [...store.employees, clean];
    persistStore({ ...store, employees: nextEmployees });
    setEmpModalOpen(false);
    showToast(exists ? 'Employee updated.' : 'Employee added.');
  };

  const handleDeleteEmployee = (id: string) => {
    persistStore({
      ...store,
      employees: store.employees.filter(e => e.id !== id),
    });
    showToast('Employee removed.');
  };

  // CRUD: Pay Runs
  const handleSavePayRun = (status: 'draft' | 'finalized') => {
    if (computedRunLines.length === 0) {
      showToast('Add at least one active employee first.');
      return;
    }
    const nowIso = new Date().toISOString();
    const existing = editingRunId ? store.runs.find(r => r.id === editingRunId) : null;
    const runId = existing ? existing.id : `pr-${Date.now()}`;
    const refNo = existing
      ? existing.reference
      : `PR-${runPayDate.slice(0, 7).replace('-', '')}-${String(store.runs.length + 1).padStart(3, '0')}`;

    const newRun: UniversalPayRun = {
      id: runId,
      reference: refNo,
      frequency: runFrequency,
      periodStart: runPeriodStart,
      periodEnd: runPeriodEnd,
      payDate: runPayDate,
      status,
      postedJvId: existing?.postedJvId,
      lines: computedRunLines,
      totals: computedRunTotals,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const nextRuns = existing
      ? store.runs.map(r => (r.id === runId ? newRun : r))
      : [newRun, ...store.runs];

    persistStore({ ...store, runs: nextRuns });
    setEditingRunId(null);
    setTab('overview');
    showToast(status === 'finalized' ? `Payroll ${refNo} finalized.` : `Draft ${refNo} saved.`);
  };

  const handleDeleteRun = (runId: string) => {
    persistStore({ ...store, runs: store.runs.filter(r => r.id !== runId) });
    if (viewingRun?.id === runId) setViewingRun(null);
    showToast('Payroll run deleted.');
  };

  const handlePostRunToJv = async (run: UniversalPayRun) => {
    if (!currentClient || !currentClientId) return;
    setPostingRunId(run.id);
    try {
      const jv = buildPayrollJournalVoucher(currentClient, run, store.settings);
      await saveJournalVoucher(currentClientId, jv);
      const nextRuns = store.runs.map(r =>
        r.id === run.id ? { ...r, status: 'finalized' as const, postedJvId: jv.id } : r
      );
      persistStore({ ...store, runs: nextRuns });
      showToast(`Posted ${run.reference} to Journal Vouchers & General Ledger.`);
    } catch (err: any) {
      showToast(err?.message || 'Unable to post payroll Journal Voucher.');
    } finally {
      setPostingRunId(null);
    }
  };

  const handleExportRegisterCsv = (run: UniversalPayRun) => {
    const companyName = getClientLegalDisplayName(currentClient) || company?.name || 'Business';
    const rows: any[][] = [
      [companyName],
      [`Payroll Register — ${run.reference}`],
      [`Period: ${run.periodStart} to ${run.periodEnd} | Pay Date: ${run.payDate}`],
      [],
      [
        'Code', 'Employee', 'Role', 'Pay Basis', 'Basic Pay', 'Overtime',
        'Allowance', 'Bonus/Comm', 'Gross Pay', 'SSS (EE)', 'PhilHealth (EE)',
        'Pag-IBIG (EE)', 'Withholding Tax', 'Other Ded.', 'Total Deductions',
        'Net Pay', 'Payout Method', 'Account #',
      ],
      ...run.lines.map(l => [
        l.employeeCode, l.employeeName, l.role, PAY_BASIS_LABELS[l.payBasis],
        l.basicPay.toFixed(2), l.overtimePay.toFixed(2), l.allowance.toFixed(2),
        l.bonusOrCommission.toFixed(2), l.grossPay.toFixed(2), l.sssEmployee.toFixed(2),
        l.philHealthEmployee.toFixed(2), l.pagIbigEmployee.toFixed(2),
        l.withholdingTax.toFixed(2), l.otherDeductions.toFixed(2),
        l.totalDeductions.toFixed(2), l.netPay.toFixed(2), l.payoutMethod, l.payoutAccount,
      ]),
      [
        '', 'TOTAL', '', '', '', '', '', '',
        run.totals.grossPay.toFixed(2), run.totals.sssEmployee.toFixed(2),
        run.totals.philHealthEmployee.toFixed(2), run.totals.pagIbigEmployee.toFixed(2),
        run.totals.withholdingTax.toFixed(2), run.totals.otherDeductions.toFixed(2),
        run.totals.totalDeductions.toFixed(2), run.totals.netPay.toFixed(2), '', '',
      ],
    ];
    generateCSV(`payroll-register-${run.reference}.csv`, rows);
  };

  const updateSettings = (patch: Partial<UniversalPayrollSettings>) => {
    persistStore({ ...store, settings: { ...store.settings, ...patch } });
  };

  const companyName = getClientLegalDisplayName(currentClient) || company?.name || 'Your Business';
  const latestRun = store.runs[0] || null;
  const latestEmployerShare = latestRun
    ? latestRun.totals.sssEmployer + latestRun.totals.philHealthEmployer + latestRun.totals.pagIbigEmployer
    : 0;

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-5 pb-12">
      {/* Header */}
      <div className="no-print flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
            <Banknote className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
              Payroll
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {companyName} · Universal Payroll for Monthly, Daily, Hourly &amp; Project Staff
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'overview', label: 'Overview & Runs', icon: Receipt },
              { id: 'employees', label: `Employees (${activeEmployees.length})`, icon: Users },
              { id: 'settings', label: 'Settings', icon: Settings },
            ] as const
          ).map(item => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all',
                  tab === item.id
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={startNewPayRun}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
          >
            <Play className="w-3.5 h-3.5" />
            Run Payroll
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* TAB 1: OVERVIEW & PAY RUN HISTORY                                 */}
      {/* ================================================================= */}
      {tab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
              <div className="text-[11px] font-bold uppercase text-slate-400">Active Employees</div>
              <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">{activeEmployees.length}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{store.employees.length} total in directory</div>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
              <div className="text-[11px] font-bold uppercase text-slate-400">Last Run Gross</div>
              <div className="text-2xl font-black font-mono text-slate-900 dark:text-white mt-1">
                {fmtPeso(latestRun?.totals.grossPay || 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">{latestRun ? latestRun.reference : 'No runs yet'}</div>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
              <div className="text-[11px] font-bold uppercase text-slate-400">Last Run Net Payout</div>
              <div className="text-2xl font-black font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                {fmtPeso(latestRun?.totals.netPay || 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {latestRun ? `Pay date: ${latestRun.payDate}` : 'Ready when you are'}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
              <div className="text-[11px] font-bold uppercase text-slate-400">Employer Share (Last)</div>
              <div className="text-2xl font-black font-mono text-blue-600 dark:text-blue-400 mt-1">
                {fmtPeso(latestEmployerShare)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">SSS + PhilHealth + Pag-IBIG</div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-black text-slate-900 dark:text-white">Payroll Run History</h2>
              {activeEmployees.length === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingEmp(makeBlankEmployee(store.employees.length));
                    setEmpModalOpen(true);
                    setTab('employees');
                  }}
                  className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" /> Add First Employee
                </button>
              )}
            </div>

            {store.runs.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                  No payroll runs recorded yet.
                </p>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Add your employees (monthly, daily, hourly, or project-based), then click <strong>Run Payroll</strong> to compute pay, print payslips, export CSV, and post to your General Ledger in one click.
                </p>
                <div className="flex justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingEmp(makeBlankEmployee(store.employees.length));
                      setEmpModalOpen(true);
                      setTab('employees');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Employee
                  </button>
                  {activeEmployees.length > 0 && (
                    <button
                      type="button"
                      onClick={startNewPayRun}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                    >
                      <Play className="w-3.5 h-3.5" /> Start First Pay Run
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-500 font-bold">
                      <th className="px-4 py-2.5 text-left">Ref #</th>
                      <th className="px-4 py-2.5 text-left">Period</th>
                      <th className="px-4 py-2.5 text-left">Pay Date</th>
                      <th className="px-4 py-2.5 text-right">Staff</th>
                      <th className="px-4 py-2.5 text-right">Gross Pay</th>
                      <th className="px-4 py-2.5 text-right">Deductions</th>
                      <th className="px-4 py-2.5 text-right">Net Pay</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {store.runs.map(run => (
                      <tr key={run.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900 dark:text-white">{run.reference}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{run.periodStart} to {run.periodEnd}</td>
                        <td className="px-4 py-2.5 font-mono whitespace-nowrap">{run.payDate}</td>
                        <td className="px-4 py-2.5 text-right font-mono">{run.lines.length}</td>
                        <td className="px-4 py-2.5 text-right font-mono">{fmtPeso(run.totals.grossPay)}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-rose-600">{fmtPeso(run.totals.totalDeductions)}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">{fmtPeso(run.totals.netPay)}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={cn(
                            'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                            run.postedJvId
                              ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                              : run.status === 'finalized'
                              ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300'
                          )}>
                            {run.postedJvId ? 'Posted to GL' : run.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => setViewingRun(run)} className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 font-bold">
                              Payslips
                            </button>
                            <button type="button" onClick={() => handleExportRegisterCsv(run)} className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 font-bold" title="Export CSV Register">
                              CSV
                            </button>
                            {!run.postedJvId && (
                              <button
                                type="button"
                                disabled={postingRunId === run.id}
                                onClick={() => handlePostRunToJv(run)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50"
                                title="Create balanced Journal Voucher in General Ledger"
                              >
                                <BookOpen className="w-3 h-3" />
                                Post to GL
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={run.status === 'posted'}
                              onClick={() => { if (run.status === 'posted') return; loadRunForEdit(run); }}
                              className="p-1 text-slate-400 hover:text-blue-600 disabled:opacity-40 disabled:cursor-not-allowed"
                              title={run.status === 'posted' ? 'Posted runs are locked (reverse JV first)' : 'Edit run'}
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button type="button" onClick={() => handleDeleteRun(run.id)} className="p-1 text-slate-400 hover:text-rose-600" title="Delete run">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: EMPLOYEES DIRECTORY                                        */}
      {/* ================================================================= */}
      {tab === 'employees' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-white">Employee &amp; Contractor Directory</h2>
              <p className="text-xs text-slate-500">Supports salaried staff, daily/hourly workers, and project contractors.</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingEmp(makeBlankEmployee(store.employees.length));
                setEmpModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5" /> Add Employee
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-500 font-bold">
                  <th className="px-4 py-2.5 text-left">Code</th>
                  <th className="px-4 py-2.5 text-left">Name &amp; Role</th>
                  <th className="px-4 py-2.5 text-left">Pay Basis</th>
                  <th className="px-4 py-2.5 text-right">Base Rate</th>
                  <th className="px-4 py-2.5 text-left">Payout</th>
                  <th className="px-4 py-2.5 text-left">Statutory</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {store.employees.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                      No employees yet. Click <strong>Add Employee</strong> to get started.
                    </td>
                  </tr>
                ) : (
                  store.employees.map(emp => (
                    <tr key={emp.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-mono text-slate-500">{emp.employeeCode}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-bold text-slate-900 dark:text-white">{emp.fullName}</div>
                        <div className="text-[11px] text-slate-400">{emp.role} · {emp.department}</div>
                      </td>
                      <td className="px-4 py-2.5">{PAY_BASIS_LABELS[emp.payBasis]}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">{fmtPeso(emp.baseRate)}</td>
                      <td className="px-4 py-2.5">
                        <div>{emp.payoutMethod}</div>
                        {emp.payoutAccount && <div className="text-[11px] font-mono text-slate-400">{emp.payoutAccount}</div>}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {emp.applySss && <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-[10px] font-bold">SSS</span>}
                          {emp.applyPhilHealth && <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">PHIC</span>}
                          {emp.applyPagIbig && <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 text-[10px] font-bold">HDMF</span>}
                          {emp.applyWithholdingTax && <span className="px-1.5 py-0.5 rounded bg-purple-50 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 text-[10px] font-bold">TAX</span>}
                          {!emp.applySss && !emp.applyPhilHealth && !emp.applyPagIbig && !emp.applyWithholdingTax && (
                            <span className="text-slate-400">Exempt / Contractor</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEmp({ ...emp });
                            setEmpModalOpen(true);
                          }}
                          className="p-1.5 text-slate-400 hover:text-blue-600"
                          title="Edit"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteEmployee(emp.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: RUN PAYROLL WORKSHEET                                      */}
      {/* ================================================================= */}
      {tab === 'run' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-end justify-between gap-3 shadow-sm">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Pay Frequency</label>
                <select
                  value={runFrequency}
                  onChange={e => setRunFrequency(e.target.value as PayFrequency)}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {(Object.keys(FREQ_LABELS) as PayFrequency[]).map(f => (
                    <option key={f} value={f}>{FREQ_LABELS[f]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Period Start</label>
                <input type="date" value={runPeriodStart} onChange={e => setRunPeriodStart(e.target.value)} className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Period End</label>
                <input type="date" value={runPeriodEnd} onChange={e => setRunPeriodEnd(e.target.value)} className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Pay Date</label>
                <input type="date" value={runPayDate} onChange={e => setRunPayDate(e.target.value)} className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button type="button" onClick={() => handleSavePayRun('draft')} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-bold">
                <Save className="w-3.5 h-3.5" /> Save Draft
              </button>
              <button type="button" onClick={() => handleSavePayRun('finalized')} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" /> Finalize Payroll
              </button>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-500 font-bold">
                    <th className="px-3 py-2.5 text-left">Employee</th>
                    <th className="px-2 py-2.5 text-right w-20">Units</th>
                    <th className="px-2 py-2.5 text-right w-20">OT Hrs</th>
                    <th className="px-2 py-2.5 text-right w-24">Allowance</th>
                    <th className="px-2 py-2.5 text-right w-24">Bonus</th>
                    <th className="px-2 py-2.5 text-right w-24">Other Ded.</th>
                    <th className="px-3 py-2.5 text-right">Gross Pay</th>
                    <th className="px-3 py-2.5 text-right">SSS/PH/PI</th>
                    <th className="px-3 py-2.5 text-right">WHT</th>
                    <th className="px-3 py-2.5 text-right">Net Pay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {computedRunLines.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-6 py-10 text-center text-slate-400">
                        Add employees in the <strong>Employees</strong> tab to run payroll.
                      </td>
                    </tr>
                  ) : (
                    computedRunLines.map(line => {
                      const setField = (field: keyof PayRunLineInput, val: string) => {
                        const num = Math.max(0, parseFloat(val) || 0);
                        setRunInputs(prev => ({
                          ...prev,
                          [line.employeeId]: {
                            ...(prev[line.employeeId] || {
                              employeeId: line.employeeId,
                              unitsWorked: line.unitsWorked,
                              overtimeHours: line.overtimeHours,
                              allowance: line.allowance,
                              bonusOrCommission: line.bonusOrCommission,
                              otherDeductions: line.otherDeductions,
                            }),
                            [field]: num,
                          },
                        }));
                      };
                      const statutoryEe = line.sssEmployee + line.philHealthEmployee + line.pagIbigEmployee;
                      return (
                        <tr key={line.employeeId} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30">
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900 dark:text-white">{line.employeeName}</div>
                            <div className="text-[10px] text-slate-400">{PAY_BASIS_LABELS[line.payBasis]} · {fmtPeso(line.baseRate)}</div>
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              min="0"
                              step="0.5"
                              value={line.unitsWorked}
                              disabled={line.payBasis === 'monthly' || line.payBasis === 'semi_monthly'}
                              onChange={e => setField('unitsWorked', e.target.value)}
                              className="w-16 text-right font-mono px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 disabled:opacity-40"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input type="number" min="0" step="0.5" value={line.overtimeHours} onChange={e => setField('overtimeHours', e.target.value)} className="w-16 text-right font-mono px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input type="number" min="0" step="50" value={line.allowance} onChange={e => setField('allowance', e.target.value)} className="w-20 text-right font-mono px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input type="number" min="0" step="100" value={line.bonusOrCommission} onChange={e => setField('bonusOrCommission', e.target.value)} className="w-20 text-right font-mono px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input type="number" min="0" step="50" value={line.otherDeductions} onChange={e => setField('otherDeductions', e.target.value)} className="w-20 text-right font-mono px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold">{fmtPeso(line.grossPay)}</td>
                          <td className="px-3 py-2 text-right font-mono text-slate-600 dark:text-slate-300">{fmtPeso(statutoryEe)}</td>
                          <td className="px-3 py-2 text-right font-mono text-slate-600 dark:text-slate-300">{fmtPeso(line.withholdingTax)}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">{fmtPeso(line.netPay)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {computedRunLines.length > 0 && (
                  <tfoot>
                    <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2 border-slate-300 dark:border-slate-700">
                      <td colSpan={6} className="px-3 py-2.5 uppercase">TOTAL ({computedRunLines.length} employees)</td>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtPeso(computedRunTotals.grossPay)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {fmtPeso(computedRunTotals.sssEmployee + computedRunTotals.philHealthEmployee + computedRunTotals.pagIbigEmployee)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtPeso(computedRunTotals.withholdingTax)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400">{fmtPeso(computedRunTotals.netPay)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: UNIVERSAL PAYROLL SETTINGS                                 */}
      {/* ================================================================= */}
      {tab === 'settings' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-5 shadow-sm">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-white">Universal Payroll Settings</h2>
            <p className="text-xs text-slate-500">Configure pay schedule defaults, overtime rate, and General Ledger posting accounts.</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Default Pay Frequency</label>
              <select
                value={store.settings.defaultFrequency}
                onChange={e => updateSettings({ defaultFrequency: e.target.value as PayFrequency })}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                {(Object.keys(FREQ_LABELS) as PayFrequency[]).map(f => (
                  <option key={f} value={f}>{FREQ_LABELS[f]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Working Days / Month</label>
              <input
                type="number"
                min="1"
                max="31"
                value={store.settings.workingDaysPerMonth}
                onChange={e => updateSettings({ workingDaysPerMonth: Number(e.target.value) || 22 })}
                className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Working Hours / Day</label>
              <input
                type="number"
                min="1"
                max="24"
                value={store.settings.workingHoursPerDay}
                onChange={e => updateSettings({ workingHoursPerDay: Number(e.target.value) || 8 })}
                className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Overtime Multiplier</label>
              <input
                type="number"
                step="0.05"
                min="1"
                value={store.settings.overtimeMultiplier}
                onChange={e => updateSettings({ overtimeMultiplier: Number(e.target.value) || 1.25 })}
                className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={store.settings.splitStatutorySemiMonthly}
              onChange={e => updateSettings({ splitStatutorySemiMonthly: e.target.checked })}
              className="rounded border-slate-300 text-blue-600"
            />
            Split monthly SSS, PhilHealth &amp; Pag-IBIG contributions in half on Semi-Monthly pay runs
          </label>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-500">
              General Ledger Posting Accounts (Optional Overrides)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(
                [
                  { key: 'glSalariesExpenseId', label: 'Salaries & Wages Expense' },
                  { key: 'glEmployerContribExpenseId', label: 'Employer Statutory Expense' },
                  { key: 'glCashBankId', label: 'Cash / Bank Payout Account' },
                  { key: 'glStatutoryPayableId', label: 'SSS / PhilHealth / Pag-IBIG Payable' },
                  { key: 'glWithholdingTaxPayableId', label: 'Withholding Tax Payable' },
                ] as const
              ).map(field => (
                <div key={field.key}>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">{field.label}</label>
                  <select
                    value={store.settings[field.key]}
                    onChange={e => updateSettings({ [field.key]: e.target.value })}
                    className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  >
                    <option value="">Auto-detect from Chart of Accounts</option>
                    {coaAccounts.map(a => (
                      <option key={a.id} value={String(a.id)}>
                        {a.id} — {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* EMPLOYEE ADD / EDIT MODAL                                         */}
      {/* ================================================================= */}
      {empModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-black text-slate-900 dark:text-white">
                {store.employees.some(e => e.id === editingEmp.id) ? 'Edit Employee' : 'Add Employee / Worker'}
              </h3>
              <button type="button" onClick={() => setEmpModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold mb-1">Full Name *</label>
                <input type="text" value={editingEmp.fullName} onChange={e => setEditingEmp(p => ({ ...p, fullName: e.target.value }))} placeholder="e.g., Juan Dela Cruz" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">Employee Code</label>
                <input type="text" value={editingEmp.employeeCode} onChange={e => setEditingEmp(p => ({ ...p, employeeCode: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Role / Position</label>
                <input type="text" value={editingEmp.role} onChange={e => setEditingEmp(p => ({ ...p, role: e.target.value }))} placeholder="e.g., Cashier, Nurse, Driver" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">Department / Branch</label>
                <input type="text" value={editingEmp.department} onChange={e => setEditingEmp(p => ({ ...p, department: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">Pay Basis</label>
                <select value={editingEmp.payBasis} onChange={e => setEditingEmp(p => ({ ...p, payBasis: e.target.value as PayBasis }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950">
                  {(Object.keys(PAY_BASIS_LABELS) as PayBasis[]).map(k => (
                    <option key={k} value={k}>{PAY_BASIS_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Base Rate (₱)</label>
                <input type="number" min="0" step="100" value={editingEmp.baseRate} onChange={e => setEditingEmp(p => ({ ...p, baseRate: Number(e.target.value) || 0 }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Default Non-Taxable Allowance (₱)</label>
                <input type="number" min="0" step="50" value={editingEmp.defaultAllowance} onChange={e => setEditingEmp(p => ({ ...p, defaultAllowance: Number(e.target.value) || 0 }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono" />
              </div>
              <div>
                <label className="block font-bold mb-1">Payout Method</label>
                <select value={editingEmp.payoutMethod} onChange={e => setEditingEmp(p => ({ ...p, payoutMethod: e.target.value as PayoutMethod }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950">
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="GCash / Maya">GCash / Maya</option>
                  <option value="Cash">Cash</option>
                  <option value="Check">Check</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold mb-1">Bank / E-Wallet Account #</label>
                <input type="text" value={editingEmp.payoutAccount} onChange={e => setEditingEmp(p => ({ ...p, payoutAccount: e.target.value }))} placeholder="e.g., BDO 0012-3456-7890 or GCash 0917-..." className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono" />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="text-xs font-bold text-slate-600 dark:text-slate-300">Philippine Statutory Deductions</div>
              <div className="flex flex-wrap gap-4 text-xs">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editingEmp.applySss} onChange={e => setEditingEmp(p => ({ ...p, applySss: e.target.checked }))} /> SSS
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editingEmp.applyPhilHealth} onChange={e => setEditingEmp(p => ({ ...p, applyPhilHealth: e.target.checked }))} /> PhilHealth
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editingEmp.applyPagIbig} onChange={e => setEditingEmp(p => ({ ...p, applyPagIbig: e.target.checked }))} /> Pag-IBIG
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editingEmp.applyWithholdingTax} onChange={e => setEditingEmp(p => ({ ...p, applyWithholdingTax: e.target.checked }))} /> TRAIN Withholding Tax
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEmpModalOpen(false)} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
              <button type="button" onClick={handleSaveEmployee} className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Save Employee</button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* PAYSLIPS VIEW & PRINT MODAL                                       */}
      {/* ================================================================= */}
      {viewingRun && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="no-print px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Payslips — {viewingRun.reference}
                </h3>
                <p className="text-xs text-slate-500">
                  {viewingRun.periodStart} to {viewingRun.periodEnd} · Pay Date {viewingRun.payDate}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => handleExportRegisterCsv(viewingRun)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">
                  <FileDown className="w-3.5 h-3.5" /> CSV Register
                </button>
                <button type="button" onClick={() => printReportPage(`Payslips ${viewingRun.reference}`, { orientation: 'portrait' })} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold">
                  <Printer className="w-3.5 h-3.5" /> Print
                </button>
                <button type="button" onClick={() => setViewingRun(null)} className="p-1.5 text-slate-400 hover:text-slate-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
              {viewingRun.lines.map(l => (
                <div key={l.employeeId} className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-400">{companyName}</div>
                      <div className="text-sm font-black text-slate-900 dark:text-white">{l.employeeName}</div>
                      <div className="text-[11px] text-slate-500">{l.employeeCode} · {l.role}</div>
                    </div>
                    <div className="text-right text-[11px] text-slate-500">
                      <div className="font-bold">{viewingRun.reference}</div>
                      <div>{viewingRun.payDate}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Earnings</div>
                      <div className="flex justify-between"><span>Basic Pay</span><span className="font-mono">{fmtPeso(l.basicPay)}</span></div>
                      {l.overtimePay > 0 && <div className="flex justify-between"><span>Overtime</span><span className="font-mono">{fmtPeso(l.overtimePay)}</span></div>}
                      {l.allowance > 0 && <div className="flex justify-between"><span>Allowance</span><span className="font-mono">{fmtPeso(l.allowance)}</span></div>}
                      {l.bonusOrCommission > 0 && <div className="flex justify-between"><span>Bonus</span><span className="font-mono">{fmtPeso(l.bonusOrCommission)}</span></div>}
                      <div className="flex justify-between font-bold border-t pt-1"><span>Gross</span><span className="font-mono">{fmtPeso(l.grossPay)}</span></div>
                    </div>
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Deductions</div>
                      {l.sssEmployee > 0 && <div className="flex justify-between"><span>SSS</span><span className="font-mono">{fmtPeso(l.sssEmployee)}</span></div>}
                      {l.philHealthEmployee > 0 && <div className="flex justify-between"><span>PhilHealth</span><span className="font-mono">{fmtPeso(l.philHealthEmployee)}</span></div>}
                      {l.pagIbigEmployee > 0 && <div className="flex justify-between"><span>Pag-IBIG</span><span className="font-mono">{fmtPeso(l.pagIbigEmployee)}</span></div>}
                      {l.withholdingTax > 0 && <div className="flex justify-between"><span>Withholding Tax</span><span className="font-mono">{fmtPeso(l.withholdingTax)}</span></div>}
                      {l.otherDeductions > 0 && <div className="flex justify-between"><span>Other</span><span className="font-mono">{fmtPeso(l.otherDeductions)}</span></div>}
                      <div className="flex justify-between font-bold border-t pt-1"><span>Total Ded.</span><span className="font-mono">{fmtPeso(l.totalDeductions)}</span></div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t-2 border-slate-800 dark:border-slate-200 font-black text-sm">
                    <span>NET PAY ({l.payoutMethod})</span>
                    <span className="font-mono text-emerald-600 dark:text-emerald-400">{fmtPeso(l.netPay)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
