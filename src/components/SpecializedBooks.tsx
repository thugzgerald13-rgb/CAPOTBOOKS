import React, { useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  RotateCcw,
  ArrowDownLeft,
  Landmark,
  Coins,
  FileCheck2,
  FolderKanban,
  Scale,
  Plus,
  Printer,
  FileDown,
  Search,
  AlertTriangle,
  Trash2,
  RefreshCw,
  ShieldAlert,
  Calculator,
  CalendarClock,
  Clock,
  Receipt,
  FileClock,
  Globe,
  CreditCard,
  PackageCheck,
  Boxes,
  BarChart3,
  Network,
  Ship,
  Building2,
  Percent,
  ClipboardList,
  HardDrive,
  Users,
  FileSpreadsheet,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { BirBookHeader } from './ui/BirBookHeader';
import { Modal } from './ui/Modal';
import { toast } from './ui/Toast';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { usePermission } from '../lib/teamPermissions';
import { cn, generateCSV, getLocalTodayIso, periodPreset } from '../lib/utils';
import { printReportPage } from '../lib/reportPrint';
import {
  buildCashBookRows,
  buildCheckVoucherRegister,
  buildReturnsJournalRows,
  formatPeso,
  generateAmortizationSchedule,
  getNextPcvNumber,
  isIsoDateInRange,
  loadLoanEquityStore,
  loadPettyCashStore,
  loadProjectLedgerStore,
  sanitizeCsvCell,
  saveLoanEquityStore,
  savePettyCashStore,
  saveProjectLedgerStore,
  type EquityRegisterEntry,
  type LoanEquityStore,
  type LoanRecord,
  type PettyCashConfig,
  type PettyCashEntry,
  type PettyCashStore,
  type ProjectDefinition,
  type ProjectLedgerEntry,
  type ProjectLedgerStore,
  type SpecializedBookTab,
} from '../lib/specializedBooks';
import { CommercialBooksSection } from './CommercialBooksSection';
import {
  EMPTY_COMMERCIAL_STORE,
  loadCommercialBooksStore,
  saveCommercialBooksStore,
  type CommercialBooksStore,
  type CommercialBookTab,
} from '../lib/commercialBooks';
import { StatutorySubledgersSection } from './StatutorySubledgersSection';
import {
  EMPTY_STATUTORY_STORE,
  loadStatutorySubledgersStore,
  saveStatutorySubledgersStore,
  type StatutorySubledgersStore,
  type StatutorySubledgerTab,
} from '../lib/statutorySubledgers';

type AnyBookTab = SpecializedBookTab | CommercialBookTab | StatutorySubledgerTab;
type BookCategoryId = 'core' | 'statutory' | 'accruals' | 'treasury' | 'erp' | 'tax-pfrs';

const STATUTORY_TAB_IDS = new Set<string>([
  'stock-card',
  'fixed-assets-ledger',
  'payroll-register',
  'tax-bir-registers',
]);

const COMMERCIAL_TAB_IDS = new Set<string>([
  'prepayments',
  'deferred-revenue',
  'accruals',
  'pdc-register',
  'fx-revaluation',
  'card-ewallet',
  'po-grni',
  'consignment',
  'budget-actual',
  'intercompany',
  'importation-sli',
  'pfrs16-lease',
  'nolco-mcit',
]);

const BOOK_CATEGORIES: Array<{ id: BookCategoryId; label: string }> = [
  { id: 'core', label: 'Core Auxiliary (7)' },
  { id: 'statutory', label: 'Sub-Ledgers & BIR Tax (4)' },
  { id: 'accruals', label: 'Accruals & Deferrals (3)' },
  { id: 'treasury', label: 'Treasury & FX (3)' },
  { id: 'erp', label: 'Operational & ERP (4)' },
  { id: 'tax-pfrs', label: 'PH Tax & PFRS (3)' },
];

const BOOK_TABS: Array<{ id: AnyBookTab; category: BookCategoryId; label: string; shortTitle: string; birTitle: string; icon: React.ComponentType<{ className?: string }> }> = [
  // Wave 1: Core Auxiliary (7)
  { id: 'sales-returns', category: 'core', label: 'Sales Returns (CM)', shortTitle: 'Sales Returns & Allowances Journal', birTitle: 'SALES RETURNS & ALLOWANCES JOURNAL (CREDIT MEMO REGISTER)', icon: RotateCcw },
  { id: 'purchase-returns', category: 'core', label: 'Purchase Returns (DM)', shortTitle: 'Purchase Returns & Allowances Journal', birTitle: 'PURCHASE RETURNS & ALLOWANCES JOURNAL (DEBIT MEMO REGISTER)', icon: ArrowDownLeft },
  { id: 'cash-book', category: 'core', label: 'Cash Book / Bank Ledger', shortTitle: 'Cash Book & Bank Ledger', birTitle: 'CASH BOOK & BANK SUBSIDIARY LEDGER', icon: Landmark },
  { id: 'petty-cash', category: 'core', label: 'Petty Cash Book', shortTitle: 'Petty Cash Book (Imprest)', birTitle: 'PETTY CASH BOOK (IMPREST FUND REGISTER)', icon: Coins },
  { id: 'check-voucher-register', category: 'core', label: 'Check & Voucher Register', shortTitle: 'Check & Voucher Register', birTitle: 'SEQUENTIAL CHECK & VOUCHER REGISTER (BIR CAS AUDIT)', icon: FileCheck2 },
  { id: 'project-ledger', category: 'core', label: 'Project / Cost Center', shortTitle: 'Project & Cost Center Ledger', birTitle: 'PROJECT & COST CENTER SUBSIDIARY LEDGER', icon: FolderKanban },
  { id: 'loan-equity', category: 'core', label: 'Loan & Equity Register', shortTitle: 'Loan & Equity Register', birTitle: 'LOAN AMORTIZATION & EQUITY / DIVIDEND REGISTER', icon: Scale },
  // Wave 3: Statutory Sub-Ledgers & BIR Tax Registers (4)
  { id: 'stock-card', category: 'statutory', label: 'Inventory Stock Card', shortTitle: 'Inventory Subsidiary Ledger (Stock Card)', birTitle: 'INVENTORY SUBSIDIARY LEDGER (PERPETUAL STOCK CARD)', icon: ClipboardList },
  { id: 'fixed-assets-ledger', category: 'statutory', label: 'Fixed Assets Register', shortTitle: 'Fixed Assets Register / PPE Ledger', birTitle: 'FIXED ASSETS REGISTER & PPE SUBSIDIARY LEDGER', icon: HardDrive },
  { id: 'payroll-register', category: 'statutory', label: 'Payroll Journal / Register', shortTitle: 'Payroll Journal & Register', birTitle: 'PAYROLL JOURNAL & EMPLOYEE COMPENSATION REGISTER', icon: Users },
  { id: 'tax-bir-registers', category: 'statutory', label: 'Tax & BIR Registers', shortTitle: 'Tax & BIR Compliance Registers', birTitle: 'TAX & BIR COMPLIANCE REGISTERS (SLS, SLP, WHT & FILINGS)', icon: FileSpreadsheet },
  // Wave 2: Accruals & Deferrals (3)
  { id: 'prepayments', category: 'accruals', label: 'Prepaid Expenses', shortTitle: 'Prepaid Expenses & Amortization Book', birTitle: 'PREPAID EXPENSES & AMORTIZATION SCHEDULE LEDGER', icon: CalendarClock },
  { id: 'deferred-revenue', category: 'accruals', label: 'Deferred Revenue', shortTitle: 'Unearned / Deferred Revenue Ledger', birTitle: 'UNEARNED & DEFERRED REVENUE RECOGNITION LEDGER', icon: Clock },
  { id: 'accruals', category: 'accruals', label: 'Accrued Expenses', shortTitle: 'Accrued Expenses & Auto-Reversing Register', birTitle: 'ACCRUED EXPENSES & AUTO-REVERSING JOURNAL REGISTER', icon: Receipt },
  // Wave 2: Treasury & FX (3)
  { id: 'pdc-register', category: 'treasury', label: 'PDC Register', shortTitle: 'Post-Dated Checks (PDC) Register', birTitle: 'POST-DATED CHECKS (PDC) RECEIVED & ISSUED REGISTER', icon: FileClock },
  { id: 'fx-revaluation', category: 'treasury', label: 'FX Revaluation (PAS 21)', shortTitle: 'Multi-Currency & FX Revaluation Ledger', birTitle: 'MULTI-CURRENCY & FOREIGN EXCHANGE REVALUATION LEDGER (PAS 21)', icon: Globe },
  { id: 'card-ewallet', category: 'treasury', label: 'Credit Card & E-Wallet', shortTitle: 'Corporate Credit Card & E-Wallet Ledger', birTitle: 'CORPORATE CREDIT CARD & E-WALLET SUBSIDIARY LEDGER', icon: CreditCard },
  // Wave 2: Operational & ERP (4)
  { id: 'po-grni', category: 'erp', label: 'PO & GRNI Register', shortTitle: 'PO & Goods Received Not Invoiced (GRNI)', birTitle: 'PURCHASE ORDER & GOODS RECEIVED NOT INVOICED (GRNI) REGISTER', icon: PackageCheck },
  { id: 'consignment', category: 'erp', label: 'Consignment Ledger', shortTitle: 'Consignment Inventory Ledger', birTitle: 'CONSIGNMENT INVENTORY LEDGER (CONSIGNMENT IN & OUT)', icon: Boxes },
  { id: 'budget-actual', category: 'erp', label: 'Budget vs. Actuals', shortTitle: 'Budget vs. Actuals Book', birTitle: 'BUDGET VS. ACTUALS VARIANCE & CONTROL BOOK', icon: BarChart3 },
  { id: 'intercompany', category: 'erp', label: 'Intercompany Ledger', shortTitle: 'Intercompany Elimination Ledger', birTitle: 'INTERCOMPANY DUE-TO / DUE-FROM & ELIMINATION LEDGER', icon: Network },
  // Wave 2: PH Tax & PFRS (3)
  { id: 'importation-sli', category: 'tax-pfrs', label: 'Importation & Landed Cost (SLI)', shortTitle: 'Importation & Landed Cost Book (BIR SLI)', birTitle: 'SUMMARY LIST OF IMPORTATIONS (SLI) & LANDED COST BOOK', icon: Ship },
  { id: 'pfrs16-lease', category: 'tax-pfrs', label: 'PFRS 16 Lease Register', shortTitle: 'PFRS 16 Lease Liability & ROU Register', birTitle: 'PFRS 16 LEASE LIABILITY & RIGHT-OF-USE (ROU) ASSET REGISTER', icon: Building2 },
  { id: 'nolco-mcit', category: 'tax-pfrs', label: 'NOLCO & MCIT Register', shortTitle: 'NOLCO & Excess MCIT Carry-Forward Register', birTitle: 'NOLCO & EXCESS MCIT CARRY-FORWARD REGISTER (BIR FORM 1702-RT)', icon: Percent },
];

export function SpecializedBooks() {
  const { isAdmin } = useAuth();
  const canExport = usePermission('export_data');
  const { currentClient, currentClientId, saveDebitCreditMemo, deleteDebitCreditMemo, saveJournalVoucher } = useAccounting();

  const [activeCategory, setActiveCategory] = useState<BookCategoryId>('core');
  const [activeTab, setActiveTab] = useState<AnyBookTab>('sales-returns');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  // Cash Book state
  const [selectedCashAccount, setSelectedCashAccount] = useState('ALL');
  const [cashOpeningBalance, setCashOpeningBalance] = useState('0');

  // Check & Voucher Register filters
  const [cvDocType, setCvDocType] = useState('ALL');
  const [cvStatus, setCvStatus] = useState('ALL');

  // Per-client auxiliary stores (Petty Cash, Projects, Loans & Equity)
  const [pettyCash, setPettyCash] = useState<PettyCashStore>(() =>
    currentClientId ? loadPettyCashStore(currentClientId) : { config: { fundName: 'Petty Cash Fund', custodian: '', imprestLimit: 0, replenishThreshold: 0 }, entries: [] },
  );
  const [projectStore, setProjectStore] = useState<ProjectLedgerStore>(() =>
    currentClientId ? loadProjectLedgerStore(currentClientId) : { projects: [], entries: [] },
  );
  const [loanEquity, setLoanEquity] = useState<LoanEquityStore>(() =>
    currentClientId ? loadLoanEquityStore(currentClientId) : { loans: [], equityEntries: [] },
  );
  const [commercialStore, setCommercialStore] = useState<CommercialBooksStore>(() =>
    currentClientId ? loadCommercialBooksStore(currentClientId) : EMPTY_COMMERCIAL_STORE,
  );
  const [statutoryStore, setStatutoryStore] = useState<StatutorySubledgersStore>(() =>
    currentClientId ? loadStatutorySubledgersStore(currentClientId) : EMPTY_STATUTORY_STORE,
  );

  // Selected Project filter
  const [selectedProjectId, setSelectedProjectId] = useState('ALL');

  // Modals
  const [memoModalKind, setMemoModalKind] = useState<'sales-returns' | 'purchase-returns' | null>(null);
  const [memoForm, setMemoForm] = useState({
    date: getLocalTodayIso(),
    memoNo: '',
    invoiceNumber: '',
    partyName: '',
    partyTin: '',
    partyAddress: '',
    vatType: 'VATable',
    amount: '',
    reason: '',
  });
  const [savingMemo, setSavingMemo] = useState(false);

  const [voidMemoTarget, setVoidMemoTarget] = useState<{ id: string; label: string } | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const [pettyConfigOpen, setPettyConfigOpen] = useState(false);
  const [pettyConfigDraft, setPettyConfigDraft] = useState<PettyCashConfig>(pettyCash.config);

  const [pettyEntryOpen, setPettyEntryOpen] = useState(false);
  const [pettyEntryDraft, setPettyEntryDraft] = useState({
    date: getLocalTodayIso(),
    type: 'disbursement' as 'disbursement' | 'replenishment',
    payee: '',
    particulars: '',
    expenseAccount: 'Office Supplies Expense',
    receiptNo: '',
    amount: '',
  });

  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [projectDraft, setProjectDraft] = useState({
    code: '',
    name: '',
    clientOrDept: '',
    budget: '',
    status: 'Active' as ProjectDefinition['status'],
    startDate: getLocalTodayIso(),
  });

  const [projectEntryModalOpen, setProjectEntryModalOpen] = useState(false);
  const [projectEntryDraft, setProjectEntryDraft] = useState({
    projectId: '',
    date: getLocalTodayIso(),
    referenceNo: '',
    entryType: 'Direct Cost' as ProjectLedgerEntry['entryType'],
    accountTitle: '',
    particulars: '',
    amount: '',
  });

  const [loanModalOpen, setLoanModalOpen] = useState(false);
  const [loanDraft, setLoanDraft] = useState({
    loanNo: '',
    lenderName: '',
    startDate: getLocalTodayIso(),
    principal: '',
    annualInterestRatePct: '',
    termMonths: '12',
    notes: '',
  });
  const [scheduleLoan, setScheduleLoan] = useState<LoanRecord | null>(null);

  const [equityModalOpen, setEquityModalOpen] = useState(false);
  const [equityDraft, setEquityDraft] = useState({
    date: getLocalTodayIso(),
    certificateOrRefNo: '',
    holderName: '',
    entryType: 'Capital Contribution' as EquityRegisterEntry['entryType'],
    shares: '0',
    parValue: '0',
    amount: '',
    notes: '',
  });

  useEffect(() => {
    // Reset transient filters/modals on client switch to prevent cross-client state bleed
    setSelectedCashAccount('ALL');
    setCashOpeningBalance('0');
    setSelectedProjectId('ALL');
    setScheduleLoan(null);
    setVoidMemoTarget(null);
    setVoidReason('');
    setMemoModalKind(null);
    setPettyConfigOpen(false);
    setPettyEntryOpen(false);
    setProjectModalOpen(false);
    setProjectEntryModalOpen(false);
    setLoanModalOpen(false);
    setEquityModalOpen(false);

    if (!currentClientId) {
      const emptyPc: PettyCashStore = { config: { fundName: 'Petty Cash Fund', custodian: '', imprestLimit: 0, replenishThreshold: 0 }, entries: [] };
      setPettyCash(emptyPc);
      setPettyConfigDraft(emptyPc.config);
      setProjectStore({ projects: [], entries: [] });
      setLoanEquity({ loans: [], equityEntries: [] });
      setCommercialStore(EMPTY_COMMERCIAL_STORE);
      setStatutoryStore(EMPTY_STATUTORY_STORE);
      return;
    }
    const pc = loadPettyCashStore(currentClientId);
    setPettyCash(pc);
    setPettyConfigDraft(pc.config);
    setProjectStore(loadProjectLedgerStore(currentClientId));
    setLoanEquity(loadLoanEquityStore(currentClientId));
    setCommercialStore(loadCommercialBooksStore(currentClientId));
    setStatutoryStore(loadStatutorySubledgersStore(currentClientId));
  }, [currentClientId]);

  // Derived data per book (all hooks MUST run unconditionally before early returns)
  const salesReturnRows = useMemo(
    () => (currentClient ? buildReturnsJournalRows(currentClient.debitCreditMemos, 'sales-returns', periodFrom, periodTo, searchTerm) : []),
    [currentClient, periodFrom, periodTo, searchTerm],
  );

  const purchaseReturnRows = useMemo(
    () => (currentClient ? buildReturnsJournalRows(currentClient.debitCreditMemos, 'purchase-returns', periodFrom, periodTo, searchTerm) : []),
    [currentClient, periodFrom, periodTo, searchTerm],
  );

  const cashBookData = useMemo(
    () => (currentClient
      ? buildCashBookRows(currentClient, selectedCashAccount, Number(cashOpeningBalance) || 0, periodFrom, periodTo, searchTerm)
      : { rows: [], accountOptions: [], totalIn: 0, totalOut: 0, endingBalance: 0 }),
    [currentClient, selectedCashAccount, cashOpeningBalance, periodFrom, periodTo, searchTerm],
  );

  const checkVoucherData = useMemo(
    () => (currentClient
      ? buildCheckVoucherRegister(currentClient, cvDocType, cvStatus, periodFrom, periodTo, searchTerm)
      : { rows: [], gapAlerts: [] }),
    [currentClient, cvDocType, cvStatus, periodFrom, periodTo, searchTerm],
  );

  const filteredPettyEntries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return pettyCash.entries
      .filter((e) => isIsoDateInRange(e.date, periodFrom, periodTo))
      .filter((e) => !q || [e.pcvNo, e.payee, e.particulars, e.expenseAccount, e.receiptNo].join(' ').toLowerCase().includes(q))
      .sort((a, b) => a.date.localeCompare(b.date) || a.pcvNo.localeCompare(b.pcvNo));
  }, [pettyCash.entries, periodFrom, periodTo, searchTerm]);

  const unreplenishedTotal = useMemo(
    () => Math.round(pettyCash.entries.filter((e) => e.type === 'disbursement' && !e.replenished).reduce((s, e) => s + (Number(e.amount) || 0), 0) * 100) / 100,
    [pettyCash.entries],
  );
  const pettyCashOnHand = Math.round(((Number(pettyCash.config.imprestLimit) || 0) - unreplenishedTotal) * 100) / 100;

  const filteredProjectEntries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return projectStore.entries
      .filter((e) => (selectedProjectId === 'ALL' ? true : e.projectId === selectedProjectId))
      .filter((e) => isIsoDateInRange(e.date, periodFrom, periodTo))
      .filter((e) => !q || [e.referenceNo, e.accountTitle, e.particulars, e.entryType].join(' ').toLowerCase().includes(q))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [projectStore.entries, selectedProjectId, periodFrom, periodTo, searchTerm]);

  const filteredEquityEntries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    let running = 0;
    // Compute chronological running equity across all entries BEFORE filtering; Stock Dividend is a PFRS equity reclassification (net 0)
    const withRunning = [...loanEquity.equityEntries]
      .sort((a, b) => a.date.localeCompare(b.date) || a.certificateOrRefNo.localeCompare(b.certificateOrRefNo))
      .map((e) => {
        const isOutflow = e.entryType === 'Drawings' || e.entryType === 'Cash Dividend' || e.entryType === 'Capital Withdrawal';
        const signed = e.entryType === 'Stock Dividend'
          ? 0
          : isOutflow
            ? -(Number(e.amount) || 0)
            : (Number(e.amount) || 0);
        running = Math.round((running + signed) * 100) / 100;
        return { ...e, signedAmount: signed, runningBalance: running };
      });
    return withRunning
      .filter((e) => isIsoDateInRange(e.date, periodFrom, periodTo))
      .filter((e) => !q || [e.certificateOrRefNo, e.holderName, e.entryType, e.notes].join(' ').toLowerCase().includes(q));
  }, [loanEquity.equityEntries, periodFrom, periodTo, searchTerm]);

  const scheduleRows = useMemo(() => (scheduleLoan ? generateAmortizationSchedule(scheduleLoan) : []), [scheduleLoan]);

  // Strict developer-only guard inside the component in addition to ADMIN_ONLY_ROUTES
  if (!isAdmin) {
    return (
      <div className="mt-6 rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-6 text-sm text-rose-700 dark:text-rose-300 flex items-center gap-3">
        <ShieldAlert className="w-5 h-5 shrink-0" />
        <span>Specialized &amp; Auxiliary Accounting Books is currently restricted to Developer (DEV) accounts only.</span>
      </div>
    );
  }

  if (!currentClient || !currentClientId) return null;

  const activeTabMeta = BOOK_TABS.find((t) => t.id === activeTab) || BOOK_TABS[0];
  const periodLabel = periodFrom || periodTo ? `${periodFrom || 'Start'} to ${periodTo || 'Present'}` : 'All Dates';
  const lockPeriodKey = (periodTo || periodFrom || getLocalTodayIso()).slice(0, 7);

  const persistPettyCash = (next: PettyCashStore) => {
    setPettyCash(next);
    const res = savePettyCashStore(currentClientId, next);
    if (!res.ok) toast.warning(res.error || 'Could not persist Petty Cash Book.');
  };

  const persistProjects = (next: ProjectLedgerStore) => {
    setProjectStore(next);
    const res = saveProjectLedgerStore(currentClientId, next);
    if (!res.ok) toast.warning(res.error || 'Could not persist Project Ledger.');
  };

  const persistLoanEquity = (next: LoanEquityStore) => {
    setLoanEquity(next);
    const res = saveLoanEquityStore(currentClientId, next);
    if (!res.ok) toast.warning(res.error || 'Could not persist Loan & Equity Register.');
  };

  const persistCommercialStore = (next: CommercialBooksStore) => {
    setCommercialStore(next);
    const res = saveCommercialBooksStore(currentClientId, next);
    if (!res.ok) toast.warning(res.error || 'Could not persist Commercial Books data.');
  };

  const persistStatutoryStore = (next: StatutorySubledgersStore) => {
    setStatutoryStore(next);
    const res = saveStatutorySubledgersStore(currentClientId, next);
    if (!res.ok) toast.warning(res.error || 'Could not persist Statutory Sub-Ledgers data.');
  };

  const isCommercialTab = COMMERCIAL_TAB_IDS.has(activeTab);
  const isStatutoryTab = STATUTORY_TAB_IDS.has(activeTab);
  const visibleTabs = BOOK_TABS.filter((t) => t.category === activeCategory);

  const applyPreset = (range: 'this-month' | 'last-month' | 'this-quarter' | 'this-year') => {
    const [from, to] = periodPreset(range);
    setPeriodFrom(from);
    setPeriodTo(to);
  };

  // Save Sales Return (Credit Memo) or Purchase Return (Debit Memo)
  const handleSaveMemo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memoModalKind) return;
    const gross = Number(memoForm.amount);
    if (!Number.isFinite(gross) || gross <= 0) {
      toast.error('Enter a valid amount greater than zero.');
      return;
    }
    if (!memoForm.partyName.trim() || !memoForm.reason.trim()) {
      toast.error('Party name and reason are required.');
      return;
    }
    const isVat = memoForm.vatType === 'VATable';
    const netOfVat = isVat ? Math.round((gross / 1.12) * 100) / 100 : gross;
    const vatAmount = isVat ? Math.round((gross - netOfVat) * 100) / 100 : 0;
    const isSalesReturn = memoModalKind === 'sales-returns';
    const id = crypto.randomUUID();
    setSavingMemo(true);
    try {
      await saveDebitCreditMemo(id, {
        id,
        memoNo: memoForm.memoNo.trim() || `${isSalesReturn ? 'CM' : 'DM'}-${memoForm.date.replace(/-/g, '')}-${id.slice(0, 4).toUpperCase()}`,
        type: isSalesReturn ? 'credit' : 'debit',
        partyType: isSalesReturn ? 'customer' : 'supplier',
        invoiceId: '',
        invoiceNumber: memoForm.invoiceNumber.trim(),
        customerName: isSalesReturn ? memoForm.partyName.trim() : '',
        supplierName: isSalesReturn ? '' : memoForm.partyName.trim(),
        customerTin: memoForm.partyTin.trim(),
        customerAddress: memoForm.partyAddress.trim(),
        vatType: memoForm.vatType,
        netOfVat,
        vatAmount,
        date: memoForm.date || getLocalTodayIso(),
        amount: gross,
        reason: memoForm.reason.trim(),
      });
      toast.success(isSalesReturn ? 'Sales Return / Credit Memo recorded.' : 'Purchase Return / Debit Memo recorded.');
      setMemoModalKind(null);
      setMemoForm({
        date: getLocalTodayIso(),
        memoNo: '',
        invoiceNumber: '',
        partyName: '',
        partyTin: '',
        partyAddress: '',
        vatType: 'VATable',
        amount: '',
        reason: '',
      });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save memo.');
    } finally {
      setSavingMemo(false);
    }
  };

  const handleConfirmVoidMemo = async () => {
    if (!voidMemoTarget) return;
    try {
      await deleteDebitCreditMemo(voidMemoTarget.id, voidReason.trim() || 'Voided from Specialized Books (Dev)');
      toast.success(`Voided ${voidMemoTarget.label}.`);
      setVoidMemoTarget(null);
      setVoidReason('');
    } catch (err: any) {
      toast.error(err?.message || 'Unable to void memo.');
    }
  };

  // Petty Cash handlers
  const handleSavePettyConfig = (e: React.FormEvent) => {
    e.preventDefault();
    persistPettyCash({
      ...pettyCash,
      config: {
        fundName: pettyConfigDraft.fundName.trim() || 'Petty Cash Fund',
        custodian: pettyConfigDraft.custodian.trim(),
        imprestLimit: Math.max(0, Number(pettyConfigDraft.imprestLimit) || 0),
        replenishThreshold: Math.max(0, Number(pettyConfigDraft.replenishThreshold) || 0),
      },
    });
    toast.success('Petty Cash Imprest settings saved.');
    setPettyConfigOpen(false);
  };

  const handleAddPettyEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(pettyEntryDraft.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error('Enter a valid amount greater than zero.');
      return;
    }
    if (!pettyEntryDraft.payee.trim() || !pettyEntryDraft.particulars.trim()) {
      toast.error('Payee and particulars are required.');
      return;
    }
    const entry: PettyCashEntry = {
      id: crypto.randomUUID(),
      pcvNo: getNextPcvNumber(pettyCash.entries, pettyEntryDraft.date),
      date: pettyEntryDraft.date || getLocalTodayIso(),
      type: pettyEntryDraft.type,
      payee: pettyEntryDraft.payee.trim(),
      particulars: pettyEntryDraft.particulars.trim(),
      expenseAccount: pettyEntryDraft.expenseAccount.trim() || 'Miscellaneous Expense',
      receiptNo: pettyEntryDraft.receiptNo.trim(),
      amount,
      replenished: pettyEntryDraft.type === 'replenishment',
    };
    let nextEntries = pettyCash.entries;
    if (pettyEntryDraft.type === 'replenishment') {
      // Mark oldest unreplenished disbursements up to the replenished amount so imprest Cash on Hand reconciles
      let remainingBudget = Math.round(amount * 100) / 100;
      const repRef = entry.receiptNo || entry.pcvNo;
      const unreplIds = new Set<string>();
      [...pettyCash.entries]
        .filter((x) => x.type === 'disbursement' && !x.replenished)
        .sort((a, b) => a.date.localeCompare(b.date) || a.pcvNo.localeCompare(b.pcvNo))
        .forEach((x) => {
          const amt = Math.round((Number(x.amount) || 0) * 100) / 100;
          if (amt <= remainingBudget + 0.005) {
            unreplIds.add(x.id);
            remainingBudget = Math.round((remainingBudget - amt) * 100) / 100;
          }
        });
      nextEntries = pettyCash.entries.map((x) =>
        unreplIds.has(x.id) ? { ...x, replenished: true, replenishedJvRef: repRef } : x,
      );
    }
    persistPettyCash({ ...pettyCash, entries: [...nextEntries, entry] });
    toast.success(`Recorded ${entry.pcvNo}.`);
    setPettyEntryOpen(false);
    setPettyEntryDraft({
      date: getLocalTodayIso(),
      type: 'disbursement',
      payee: '',
      particulars: '',
      expenseAccount: 'Office Supplies Expense',
      receiptNo: '',
      amount: '',
    });
  };

  const handlePostPettyReplenishmentJv = async () => {
    const unreplenished = pettyCash.entries.filter((e) => e.type === 'disbursement' && !e.replenished);
    if (unreplenished.length === 0) {
      toast.info('No unreplenished petty cash vouchers to post.');
      return;
    }
    const grouped = new Map<string, number>();
    unreplenished.forEach((e) => {
      const acct = e.expenseAccount || 'Miscellaneous Expense';
      grouped.set(acct, Math.round(((grouped.get(acct) || 0) + e.amount) * 100) / 100);
    });
    const total = Math.round(Array.from(grouped.values()).reduce((s, v) => s + v, 0) * 100) / 100;
    const today = getLocalTodayIso();
    const jvId = crypto.randomUUID();
    const refNo = `JV-PCF-${today.replace(/-/g, '')}-${jvId.slice(0, 4).toUpperCase()}`;
    const custodianLabel = pettyCash.config.custodian || 'Petty Cash Custodian';
    const lines = [
      ...Array.from(grouped.entries()).map(([acct, amt]) => ({
        id: crypto.randomUUID(),
        accountId: '',
        accountName: acct,
        debit: amt,
        credit: 0,
      })),
      {
        id: crypto.randomUUID(),
        accountId: '',
        accountName: 'Cash in Bank',
        debit: 0,
        credit: total,
      },
    ];
    try {
      await saveJournalVoucher(currentClientId, {
        id: jvId,
        reference: refNo,
        date: today,
        memo: `Petty Cash Replenishment (${unreplenished.length} PCV${unreplenished.length > 1 ? 's' : ''}) — ${custodianLabel}`,
        lines,
      });
      const replenishmentEntry: PettyCashEntry = {
        id: crypto.randomUUID(),
        pcvNo: getNextPcvNumber(pettyCash.entries, today),
        date: today,
        type: 'replenishment',
        payee: pettyCash.config.custodian || 'Petty Cash Custodian',
        particulars: `Imprest Replenishment (${refNo})`,
        expenseAccount: 'Cash in Bank',
        receiptNo: refNo,
        amount: total,
        replenished: true,
        replenishedJvRef: refNo,
      };
      const updatedEntries = pettyCash.entries.map((e) =>
        e.type === 'disbursement' && !e.replenished ? { ...e, replenished: true, replenishedJvRef: refNo } : e,
      );
      persistPettyCash({ ...pettyCash, entries: [...updatedEntries, replenishmentEntry] });
      toast.success(`Posted balanced replenishment JV (${refNo}) for ₱${formatPeso(total)}.`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to post replenishment JV.');
    }
  };

  // Project handlers
  const handleAddProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectDraft.code.trim() || !projectDraft.name.trim()) {
      toast.error('Project code and name are required.');
      return;
    }
    const proj: ProjectDefinition = {
      id: crypto.randomUUID(),
      code: projectDraft.code.trim().toUpperCase(),
      name: projectDraft.name.trim(),
      clientOrDept: projectDraft.clientOrDept.trim(),
      budget: Math.max(0, Number(projectDraft.budget) || 0),
      status: projectDraft.status,
      startDate: projectDraft.startDate || getLocalTodayIso(),
    };
    persistProjects({ ...projectStore, projects: [...projectStore.projects, proj] });
    toast.success(`Added project ${proj.code}.`);
    setProjectModalOpen(false);
    setProjectDraft({ code: '', name: '', clientOrDept: '', budget: '', status: 'Active', startDate: getLocalTodayIso() });
  };

  const handleAddProjectEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(projectEntryDraft.amount);
    if (!projectEntryDraft.projectId) {
      toast.error('Select a project or cost center.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error('Enter a valid amount greater than zero.');
      return;
    }
    const entry: ProjectLedgerEntry = {
      id: crypto.randomUUID(),
      projectId: projectEntryDraft.projectId,
      date: projectEntryDraft.date || getLocalTodayIso(),
      referenceNo: projectEntryDraft.referenceNo.trim() || `PRJ-${getLocalTodayIso().replace(/-/g, '')}`,
      entryType: projectEntryDraft.entryType,
      accountTitle: projectEntryDraft.accountTitle.trim() || projectEntryDraft.entryType,
      particulars: projectEntryDraft.particulars.trim() || 'Project Allocation',
      amount,
    };
    persistProjects({ ...projectStore, entries: [...projectStore.entries, entry] });
    toast.success('Project ledger entry added.');
    setProjectEntryModalOpen(false);
    setProjectEntryDraft({ projectId: projectEntryDraft.projectId, date: getLocalTodayIso(), referenceNo: '', entryType: 'Direct Cost', accountTitle: '', particulars: '', amount: '' });
  };

  // Loan & Equity handlers
  const handleAddLoan = (e: React.FormEvent) => {
    e.preventDefault();
    const principal = Number(loanDraft.principal);
    const termMonths = parseInt(loanDraft.termMonths, 10);
    if (!loanDraft.lenderName.trim() || !Number.isFinite(principal) || principal <= 0 || !Number.isFinite(termMonths) || termMonths < 1) {
      toast.error('Lender name, principal (>0), and term in months are required.');
      return;
    }
    const rec: LoanRecord = {
      id: crypto.randomUUID(),
      loanNo: loanDraft.loanNo.trim() || `LN-${getLocalTodayIso().replace(/-/g, '')}`,
      lenderName: loanDraft.lenderName.trim(),
      startDate: loanDraft.startDate || getLocalTodayIso(),
      principal,
      annualInterestRatePct: Math.max(0, Number(loanDraft.annualInterestRatePct) || 0),
      termMonths,
      status: 'Active',
      notes: loanDraft.notes.trim(),
    };
    persistLoanEquity({ ...loanEquity, loans: [...loanEquity.loans, rec] });
    toast.success(`Added loan ${rec.loanNo}.`);
    setLoanModalOpen(false);
    setLoanDraft({ loanNo: '', lenderName: '', startDate: getLocalTodayIso(), principal: '', annualInterestRatePct: '', termMonths: '12', notes: '' });
  };

  const handleAddEquity = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(equityDraft.amount);
    if (!equityDraft.holderName.trim() || !Number.isFinite(amount) || amount <= 0) {
      toast.error('Shareholder/Owner name and amount (>0) are required.');
      return;
    }
    const entry: EquityRegisterEntry = {
      id: crypto.randomUUID(),
      date: equityDraft.date || getLocalTodayIso(),
      certificateOrRefNo: equityDraft.certificateOrRefNo.trim() || `EQ-${getLocalTodayIso().replace(/-/g, '')}`,
      holderName: equityDraft.holderName.trim(),
      entryType: equityDraft.entryType,
      shares: Math.max(0, Number(equityDraft.shares) || 0),
      parValue: Math.max(0, Number(equityDraft.parValue) || 0),
      amount,
      notes: equityDraft.notes.trim(),
    };
    persistLoanEquity({ ...loanEquity, equityEntries: [...loanEquity.equityEntries, entry] });
    toast.success('Equity register entry recorded.');
    setEquityModalOpen(false);
    setEquityDraft({ date: getLocalTodayIso(), certificateOrRefNo: '', holderName: '', entryType: 'Capital Contribution', shares: '0', parValue: '0', amount: '', notes: '' });
  };

  // CSV Export per active tab
  const handleExportCsv = () => {
    if (!canExport) {
      toast.error('Export Data permission is required.');
      return;
    }
    const safe = (v: unknown) => sanitizeCsvCell(v);
    if (activeTab === 'sales-returns' || activeTab === 'purchase-returns') {
      const rows = activeTab === 'sales-returns' ? salesReturnRows : purchaseReturnRows;
      const partyHeader = activeTab === 'sales-returns' ? 'Customer Name' : 'Supplier Name';
      generateCSV(`${activeTab}-${lockPeriodKey}.csv`, [
        ['Date', 'Memo No.', 'Ref Invoice No.', partyHeader, 'TIN', 'VAT Type', 'Net of VAT', 'VAT Adjustment', 'Gross Amount', 'Reason'],
        ...rows.map((r) => [safe(r.date), safe(r.memoNo), safe(r.invoiceNumber), safe(r.partyName), safe(r.partyTin), safe(r.vatType), r.netOfVat.toFixed(2), r.vatAmount.toFixed(2), r.grossAmount.toFixed(2), safe(r.reason)]),
      ]);
      toast.success('CSV exported.');
      return;
    }
    if (activeTab === 'cash-book') {
      generateCSV(`cash-book-${lockPeriodKey}.csv`, [
        ['Date', 'Source', 'Ref No.', 'Cash/Bank Account', 'Payor/Payee', 'Particulars', 'Cash In (Dr)', 'Cash Out (Cr)', 'Running Balance'],
        ...cashBookData.rows.map((r) => [safe(r.date), safe(r.sourceBook), safe(r.referenceNo), safe(r.accountLabel), safe(r.partyName), safe(r.particulars), r.cashIn.toFixed(2), r.cashOut.toFixed(2), r.runningBalance.toFixed(2)]),
      ]);
      toast.success('Cash Book CSV exported.');
      return;
    }
    if (activeTab === 'petty-cash') {
      generateCSV(`petty-cash-book-${lockPeriodKey}.csv`, [
        ['Date', 'PCV No.', 'Type', 'Payee', 'Particulars', 'Account', 'Receipt No.', 'Amount', 'Status', 'JV Ref'],
        ...filteredPettyEntries.map((e) => [safe(e.date), safe(e.pcvNo), safe(e.type), safe(e.payee), safe(e.particulars), safe(e.expenseAccount), safe(e.receiptNo), e.amount.toFixed(2), e.replenished ? 'Replenished' : 'Unreplenished', safe(e.replenishedJvRef || '')]),
      ]);
      toast.success('Petty Cash Book CSV exported.');
      return;
    }
    if (activeTab === 'check-voucher-register') {
      generateCSV(`check-voucher-register-${lockPeriodKey}.csv`, [
        ['Date', 'Doc Type', 'Voucher No.', 'Check No.', 'Bank', 'Payee/Party', 'Particulars', 'Amount', 'Status', 'Source'],
        ...checkVoucherData.rows.map((r) => [safe(r.date), safe(r.docType), safe(r.voucherNo), safe(r.checkNo), safe(r.bankName), safe(r.payeeOrParty), safe(r.particulars), r.amount.toFixed(2), safe(r.status), safe(r.source)]),
      ]);
      toast.success('Check & Voucher Register CSV exported.');
      return;
    }
    if (activeTab === 'project-ledger') {
      const projMap = new Map(projectStore.projects.map((p) => [p.id, `${p.code} - ${p.name}`]));
      generateCSV(`project-cost-center-ledger-${lockPeriodKey}.csv`, [
        ['Date', 'Project / Cost Center', 'Ref No.', 'Type', 'Account Title', 'Particulars', 'Amount'],
        ...filteredProjectEntries.map((e) => [safe(e.date), safe(projMap.get(e.projectId) || e.projectId), safe(e.referenceNo), safe(e.entryType), safe(e.accountTitle), safe(e.particulars), e.amount.toFixed(2)]),
      ]);
      toast.success('Project Ledger CSV exported.');
      return;
    }
    generateCSV(`loan-equity-register-${lockPeriodKey}.csv`, [
      ['Section', 'Date', 'Ref / Loan No.', 'Party / Holder', 'Type / Terms', 'Amount / Principal', 'Notes'],
      ...loanEquity.loans.map((l) => ['LOAN', safe(l.startDate), safe(l.loanNo), safe(l.lenderName), `${l.annualInterestRatePct}% / ${l.termMonths} mos (${l.status})`, l.principal.toFixed(2), safe(l.notes)]),
      ...filteredEquityEntries.map((e) => ['EQUITY', safe(e.date), safe(e.certificateOrRefNo), safe(e.holderName), safe(e.entryType), e.signedAmount.toFixed(2), safe(e.notes)]),
    ]);
    toast.success('Loan & Equity Register CSV exported.');
  };

  return (
    <div className="w-full flex flex-col print-area">
      <PageHeader
        title="Specialized & Auxiliary Books (Dev)"
        icon={<BookMarked />}
        actions={
          <div className="flex flex-wrap items-center gap-2 no-print">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 px-2.5 py-1 text-[11px] font-black uppercase tracking-wider">
              DEV ONLY · 24 BOOKS
            </span>
            {!isCommercialTab && !isStatutoryTab && (
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!canExport}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
              >
                <FileDown className="w-4 h-4" /> CSV
              </button>
            )}
            <button
              type="button"
              onClick={() => printReportPage(activeTabMeta.shortTitle, { orientation: 'landscape', subtitle: periodLabel })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition-opacity"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        }
      />

      {/* Category & Book Tab Bar (20 Books Grouped into 5 Categories) */}
      <div className="no-print mb-4 space-y-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 shadow-sm">
        <div className="flex flex-wrap gap-1.5 border-b border-slate-100 dark:border-slate-800 pb-2">
          {BOOK_CATEGORIES.map((cat) => {
            const catActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setActiveCategory(cat.id);
                  const firstInCat = BOOK_TABS.find((t) => t.category === cat.id);
                  if (firstInCat && activeTabMeta.category !== cat.id) {
                    setActiveTab(firstInCat.id);
                  }
                }}
                className={cn(
                  'rounded-full px-3 py-1 text-[11px] font-extrabold tracking-wide transition-all',
                  catActive
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700',
                )}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-all',
                  active
                    ? 'bg-cyan-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800',
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Period & Search Filter Bar */}
      <div className="no-print mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 shadow-sm">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search reference, party, particulars..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-cyan-500"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <input
            type="date"
            value={periodFrom}
            onChange={(e) => setPeriodFrom(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200"
            title="From Date"
          />
          <span className="text-slate-400">to</span>
          <input
            type="date"
            value={periodTo}
            onChange={(e) => setPeriodTo(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200"
            title="To Date"
          />
          <button type="button" onClick={() => applyPreset('this-month')} className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-slate-600 dark:text-slate-300">This Month</button>
          <button type="button" onClick={() => applyPreset('this-quarter')} className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-slate-600 dark:text-slate-300">Quarter</button>
          <button type="button" onClick={() => applyPreset('this-year')} className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-slate-600 dark:text-slate-300">YTD</button>
          {(periodFrom || periodTo || searchTerm) && (
            <button
              type="button"
              onClick={() => { setPeriodFrom(''); setPeriodTo(''); setSearchTerm(''); }}
              className="px-2 py-1.5 rounded-lg text-rose-600 dark:text-rose-400 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/30"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* BIR Book Header */}
      <BirBookHeader
        client={currentClient}
        bookTitle={activeTabMeta.birTitle}
        periodLabel={periodLabel}
        lockPeriodKey={lockPeriodKey}
      />

      {/* TAB 1 & 2: SALES RETURNS (CM) & PURCHASE RETURNS (DM) */}
      {(activeTab === 'sales-returns' || activeTab === 'purchase-returns') && (() => {
        const isSales = activeTab === 'sales-returns';
        const rows = isSales ? salesReturnRows : purchaseReturnRows;
        const sumNet = rows.reduce((s, r) => s + r.netOfVat, 0);
        const sumVat = rows.reduce((s, r) => s + r.vatAmount, 0);
        const sumGross = rows.reduce((s, r) => s + r.grossAmount, 0);
        return (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white">{activeTabMeta.shortTitle}</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {isSales ? 'Tracks customer returns, allowances, and Credit Memos linked to Sales Invoices.' : 'Tracks supplier returns, allowances, and Debit Memos linked to Purchase Invoices.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMemoModalKind(activeTab)}
                className="no-print inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700"
              >
                <Plus className="w-4 h-4" /> Record {isSales ? 'Credit Memo' : 'Debit Memo'}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Memo No.</th>
                    <th className="px-3 py-2.5 text-left">Ref Invoice</th>
                    <th className="px-3 py-2.5 text-left">{isSales ? 'Customer' : 'Supplier'}</th>
                    <th className="px-3 py-2.5 text-left">TIN</th>
                    <th className="px-3 py-2.5 text-left">VAT Type</th>
                    <th className="px-3 py-2.5 text-right">Net of VAT</th>
                    <th className="px-3 py-2.5 text-right">{isSales ? 'Output VAT Adj.' : 'Input VAT Adj.'}</th>
                    <th className="px-3 py-2.5 text-right">Gross Amount</th>
                    <th className="px-3 py-2.5 text-left">Reason</th>
                    <th className="px-3 py-2.5 text-right no-print">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                        No {isSales ? 'Sales Return / Credit Memo' : 'Purchase Return / Debit Memo'} entries found for this period.
                      </td>
                    </tr>
                  ) : rows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono whitespace-nowrap">{r.date}</td>
                      <td className="px-3 py-2 font-mono font-bold text-slate-800 dark:text-slate-100">{r.memoNo}</td>
                      <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">{r.invoiceNumber}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100">{r.partyName}</td>
                      <td className="px-3 py-2 font-mono text-slate-500">{r.partyTin}</td>
                      <td className="px-3 py-2">{r.vatType}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(r.netOfVat)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatPeso(r.vatAmount)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-white">{formatPeso(r.grossAmount)}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300 max-w-[220px] truncate" title={r.reason}>{r.reason}</td>
                      <td className="px-3 py-2 text-right no-print">
                        <button
                          type="button"
                          onClick={() => setVoidMemoTarget({ id: r.id, label: r.memoNo })}
                          className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                          title="Soft-void memo (BIR Annex B)"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Void
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {rows.length > 0 && (
                  <tfoot className="bg-slate-50 dark:bg-slate-800/70 font-black text-slate-900 dark:text-white border-t border-slate-200 dark:border-slate-700">
                    <tr>
                      <td colSpan={6} className="px-3 py-2.5 text-right uppercase text-[11px]">Total ({rows.length} entries)</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatPeso(sumNet)}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatPeso(sumVat)}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatPeso(sumGross)}</td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        );
      })()}

      {/* TAB 3: CASH BOOK / BANK LEDGER */}
      {activeTab === 'cash-book' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-slate-500">Opening Balance</div>
              <input
                type="number"
                step="0.01"
                value={cashOpeningBalance}
                onChange={(e) => setCashOpeningBalance(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-sm font-mono tabular-nums font-bold text-slate-900 dark:text-white"
              />
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-emerald-600 dark:text-emerald-400">Total Cash In (Dr)</div>
              <div className="mt-1 text-lg font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-300">₱{formatPeso(cashBookData.totalIn)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-rose-600 dark:text-rose-400">Total Cash Out (Cr)</div>
              <div className="mt-1 text-lg font-black font-mono tabular-nums text-rose-700 dark:text-rose-300">₱{formatPeso(cashBookData.totalOut)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-cyan-600 dark:text-cyan-400">Ending Running Balance</div>
              <div className="mt-1 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-white">₱{formatPeso(cashBookData.endingBalance)}</div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="no-print flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Filter by Cash / Bank Account</span>
              <select
                value={selectedCashAccount}
                onChange={(e) => setSelectedCashAccount(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100"
              >
                <option value="ALL">All Cash &amp; Bank Accounts</option>
                {cashBookData.accountOptions.map((acc) => (
                  <option key={acc} value={acc}>{acc}</option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Source</th>
                    <th className="px-3 py-2.5 text-left">Reference</th>
                    <th className="px-3 py-2.5 text-left">Account</th>
                    <th className="px-3 py-2.5 text-left">Payor / Payee</th>
                    <th className="px-3 py-2.5 text-left">Particulars</th>
                    <th className="px-3 py-2.5 text-right">Cash In (Dr)</th>
                    <th className="px-3 py-2.5 text-right">Cash Out (Cr)</th>
                    <th className="px-3 py-2.5 text-right">Running Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {cashBookData.rows.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No cash or bank transactions found for this filter.</td></tr>
                  ) : cashBookData.rows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono whitespace-nowrap">{r.date}</td>
                      <td className="px-3 py-2"><span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-bold text-[10px]">{r.sourceBook}</span></td>
                      <td className="px-3 py-2 font-mono font-semibold">{r.referenceNo}</td>
                      <td className="px-3 py-2 font-semibold text-slate-700 dark:text-slate-200">{r.accountLabel}</td>
                      <td className="px-3 py-2">{r.partyName}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300 max-w-[220px] truncate">{r.particulars}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{r.cashIn > 0 ? formatPeso(r.cashIn) : '—'}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">{r.cashOut > 0 ? formatPeso(r.cashOut) : '—'}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-white">{formatPeso(r.runningBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: PETTY CASH BOOK (IMPREST SYSTEM) */}
      {activeTab === 'petty-cash' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-slate-500">Imprest Fund Limit</div>
              <div className="mt-1 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-white">₱{formatPeso(pettyCash.config.imprestLimit)}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Custodian: {pettyCash.config.custodian || 'Not set'}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-amber-600 dark:text-amber-400">Unreplenished Vouchers</div>
              <div className="mt-1 text-lg font-black font-mono tabular-nums text-amber-700 dark:text-amber-300">₱{formatPeso(unreplenishedTotal)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-bold uppercase text-emerald-600 dark:text-emerald-400">Cash on Hand (Imprest Proof)</div>
              <div className={cn('mt-1 text-lg font-black font-mono tabular-nums', pettyCashOnHand < 0 ? 'text-rose-600' : 'text-emerald-700 dark:text-emerald-300')}>
                ₱{formatPeso(pettyCashOnHand)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-col justify-center gap-1.5 no-print">
              <button type="button" onClick={() => setPettyEntryOpen(true)} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700">
                <Plus className="w-3.5 h-3.5" /> New Petty Cash Voucher
              </button>
              <div className="flex gap-1.5">
                <button type="button" onClick={() => setPettyConfigOpen(true)} className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">
                  Fund Setup
                </button>
                <button type="button" onClick={() => void handlePostPettyReplenishmentJv()} className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700">
                  <RefreshCw className="w-3 h-3" /> Replenish JV
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">PCV No.</th>
                    <th className="px-3 py-2.5 text-left">Type</th>
                    <th className="px-3 py-2.5 text-left">Payee</th>
                    <th className="px-3 py-2.5 text-left">Particulars</th>
                    <th className="px-3 py-2.5 text-left">Expense Account</th>
                    <th className="px-3 py-2.5 text-left">OR / SI Ref</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredPettyEntries.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No petty cash vouchers recorded yet. Use Fund Setup to configure your imprest limit, then record PCVs.</td></tr>
                  ) : filteredPettyEntries.map((e) => (
                    <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono whitespace-nowrap">{e.date}</td>
                      <td className="px-3 py-2 font-mono font-bold">{e.pcvNo}</td>
                      <td className="px-3 py-2 capitalize">{e.type}</td>
                      <td className="px-3 py-2 font-semibold">{e.payee}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{e.particulars}</td>
                      <td className="px-3 py-2">{e.expenseAccount}</td>
                      <td className="px-3 py-2 font-mono">{e.receiptNo || '—'}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(e.amount)}</td>
                      <td className="px-3 py-2">
                        <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', e.replenished ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300')}>
                          {e.replenished ? (e.replenishedJvRef ? `Replenished (${e.replenishedJvRef})` : 'Replenished') : 'Unreplenished'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: CHECK & VOUCHER REGISTER */}
      {activeTab === 'check-voucher-register' && (
        <div className="space-y-4">
          {checkVoucherData.gapAlerts.length > 0 && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1">
              <div className="font-black flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                BIR CAS Sequential Numbering Gap Alert
              </div>
              {checkVoucherData.gapAlerts.map((g, i) => (
                <div key={i} className="font-mono text-[11px]">
                  [{g.docType}] Series "{g.prefix || '(numeric)'}" missing: {g.missingNumbers.join(', ')}
                </div>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="no-print flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">Unified Sequential Audit Log ({checkVoucherData.rows.length} documents)</div>
              <div className="flex flex-wrap gap-2">
                <select value={cvDocType} onChange={(e) => setCvDocType(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold">
                  <option value="ALL">All Doc Types</option>
                  <option value="CV">Check Vouchers (CV)</option>
                  <option value="CHK">Checks (Purchases/CDJ)</option>
                  <option value="JV">Journal Vouchers (JV)</option>
                  <option value="CM">Credit Memos (CM)</option>
                  <option value="DM">Debit Memos (DM)</option>
                </select>
                <select value={cvStatus} onChange={(e) => setCvStatus(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold">
                  <option value="ALL">All Statuses</option>
                  <option value="Posted">Posted</option>
                  <option value="Cleared">Cleared</option>
                  <option value="Withdrawn">Withdrawn</option>
                  <option value="Reversed">Reversed</option>
                  <option value="Voided">Voided</option>
                </select>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Type</th>
                    <th className="px-3 py-2.5 text-left">Voucher / Doc No.</th>
                    <th className="px-3 py-2.5 text-left">Check No.</th>
                    <th className="px-3 py-2.5 text-left">Bank</th>
                    <th className="px-3 py-2.5 text-left">Payee / Party</th>
                    <th className="px-3 py-2.5 text-left">Particulars</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {checkVoucherData.rows.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No vouchers or checks found for the selected filter.</td></tr>
                  ) : checkVoucherData.rows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono whitespace-nowrap">{r.date}</td>
                      <td className="px-3 py-2"><span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-black text-[10px]">{r.docType}</span></td>
                      <td className="px-3 py-2 font-mono font-bold">{r.voucherNo}</td>
                      <td className="px-3 py-2 font-mono">{r.checkNo}</td>
                      <td className="px-3 py-2">{r.bankName}</td>
                      <td className="px-3 py-2 font-semibold">{r.payeeOrParty}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300 max-w-[220px] truncate">{r.particulars}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(r.amount)}</td>
                      <td className="px-3 py-2">
                        <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold', (r.status === 'Reversed' || r.status === 'Voided') ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300')}>
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: PROJECT / COST CENTER LEDGER */}
      {activeTab === 'project-ledger' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 no-print">
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold"
            >
              <option value="ALL">All Projects &amp; Cost Centers ({projectStore.projects.length})</option>
              {projectStore.projects.map((p) => (
                <option key={p.id} value={p.id}>{p.code} — {p.name}</option>
              ))}
            </select>
            <div className="flex gap-2">
              <button type="button" onClick={() => setProjectModalOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800">
                <Plus className="w-4 h-4" /> New Project
              </button>
              <button
                type="button"
                onClick={() => {
                  setProjectEntryDraft((d) => ({ ...d, projectId: selectedProjectId !== 'ALL' ? selectedProjectId : (projectStore.projects[0]?.id || '') }));
                  setProjectEntryModalOpen(true);
                }}
                disabled={projectStore.projects.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-40"
              >
                <Plus className="w-4 h-4" /> Record Allocation
              </button>
            </div>
          </div>

          {projectStore.projects.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {projectStore.projects.map((proj) => {
                const pEntries = projectStore.entries.filter((e) => e.projectId === proj.id);
                const rev = pEntries.filter((e) => e.entryType === 'Revenue').reduce((s, e) => s + e.amount, 0);
                const cost = pEntries.filter((e) => e.entryType !== 'Revenue').reduce((s, e) => s + e.amount, 0);
                const net = rev - cost;
                const budgetVar = proj.budget - cost;
                return (
                  <div key={proj.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-mono font-bold uppercase text-cyan-600 dark:text-cyan-400">{proj.code}</span>
                        <h3 className="text-sm font-black text-slate-900 dark:text-white">{proj.name}</h3>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">{proj.status}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800">
                      <div><span className="text-slate-500">Revenue:</span> <strong className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">₱{formatPeso(rev)}</strong></div>
                      <div><span className="text-slate-500">Costs:</span> <strong className="font-mono tabular-nums text-rose-700 dark:text-rose-400">₱{formatPeso(cost)}</strong></div>
                      <div><span className="text-slate-500">Net Margin:</span> <strong className={cn('font-mono tabular-nums', net < 0 ? 'text-rose-600' : 'text-slate-900 dark:text-white')}>₱{formatPeso(net)}</strong></div>
                      <div><span className="text-slate-500">Budget Var:</span> <strong className={cn('font-mono tabular-nums', budgetVar < 0 ? 'text-rose-600' : 'text-emerald-700 dark:text-emerald-400')}>₱{formatPeso(budgetVar)}</strong></div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Project</th>
                    <th className="px-3 py-2.5 text-left">Ref No.</th>
                    <th className="px-3 py-2.5 text-left">Type</th>
                    <th className="px-3 py-2.5 text-left">Account</th>
                    <th className="px-3 py-2.5 text-left">Particulars</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredProjectEntries.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No project or cost center allocations recorded yet.</td></tr>
                  ) : filteredProjectEntries.map((e) => {
                    const p = projectStore.projects.find((x) => x.id === e.projectId);
                    return (
                      <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono">{e.date}</td>
                        <td className="px-3 py-2 font-bold">{p ? `${p.code} — ${p.name}` : e.projectId}</td>
                        <td className="px-3 py-2 font-mono">{e.referenceNo}</td>
                        <td className="px-3 py-2">{e.entryType}</td>
                        <td className="px-3 py-2">{e.accountTitle}</td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{e.particulars}</td>
                        <td className={cn('px-3 py-2 text-right font-mono tabular-nums font-bold', e.entryType === 'Revenue' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400')}>
                          {formatPeso(e.amount)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: LOAN & EQUITY REGISTER */}
      {activeTab === 'loan-equity' && (
        <div className="space-y-6">
          {/* Loans Payable Section */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white">Loans Payable &amp; Amortization Register</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Track bank loans, promissory notes, and monthly principal/interest schedules.</p>
              </div>
              <button type="button" onClick={() => setLoanModalOpen(true)} className="no-print inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700">
                <Plus className="w-4 h-4" /> Add Loan
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Loan No.</th>
                    <th className="px-3 py-2.5 text-left">Lender</th>
                    <th className="px-3 py-2.5 text-left">Start Date</th>
                    <th className="px-3 py-2.5 text-right">Principal</th>
                    <th className="px-3 py-2.5 text-right">Rate (p.a.)</th>
                    <th className="px-3 py-2.5 text-right">Term (Mos)</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                    <th className="px-3 py-2.5 text-right no-print">Schedule</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loanEquity.loans.length === 0 ? (
                    <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-400">No loans recorded yet.</td></tr>
                  ) : loanEquity.loans.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono font-bold">{l.loanNo}</td>
                      <td className="px-3 py-2 font-semibold">{l.lenderName}</td>
                      <td className="px-3 py-2 font-mono">{l.startDate}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{formatPeso(l.principal)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{l.annualInterestRatePct.toFixed(2)}%</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{l.termMonths}</td>
                      <td className="px-3 py-2">{l.status}</td>
                      <td className="px-3 py-2 text-right no-print">
                        <button type="button" onClick={() => setScheduleLoan(l)} className="inline-flex items-center gap-1 rounded-lg bg-cyan-50 dark:bg-cyan-950/40 px-2.5 py-1 text-[11px] font-bold text-cyan-700 dark:text-cyan-300 hover:bg-cyan-100">
                          <Calculator className="w-3.5 h-3.5" /> Amortization
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Equity & Dividend Register */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white">Capital, Drawings &amp; Dividend Register</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Tracks shareholder/owner capital contributions, stock certificates, drawings, and dividend declarations.</p>
              </div>
              <button type="button" onClick={() => setEquityModalOpen(true)} className="no-print inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700">
                <Plus className="w-4 h-4" /> Record Equity Entry
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Cert / Ref No.</th>
                    <th className="px-3 py-2.5 text-left">Shareholder / Owner</th>
                    <th className="px-3 py-2.5 text-left">Transaction Type</th>
                    <th className="px-3 py-2.5 text-right">Shares</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5 text-right">Running Equity</th>
                    <th className="px-3 py-2.5 text-left">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredEquityEntries.length === 0 ? (
                    <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-400">No equity or dividend entries recorded yet.</td></tr>
                  ) : filteredEquityEntries.map((e) => (
                    <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono">{e.date}</td>
                      <td className="px-3 py-2 font-mono font-bold">{e.certificateOrRefNo}</td>
                      <td className="px-3 py-2 font-semibold">{e.holderName}</td>
                      <td className="px-3 py-2">{e.entryType}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{e.shares ? e.shares.toLocaleString() : '—'}</td>
                      <td className={cn('px-3 py-2 text-right font-mono tabular-nums font-bold', e.signedAmount < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400')}>
                        {formatPeso(e.signedAmount)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-black">{formatPeso(e.runningBalance)}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{e.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* WAVE 2: 13 COMMERCIAL ERP / PH TAX / PFRS BOOKS */}
      {isCommercialTab && (
        <CommercialBooksSection
          key={currentClientId}
          activeTab={activeTab as CommercialBookTab}
          client={currentClient}
          clientId={currentClientId}
          store={commercialStore}
          onUpdateStore={persistCommercialStore}
          periodFrom={periodFrom}
          periodTo={periodTo}
          searchTerm={searchTerm}
          lockPeriodKey={lockPeriodKey}
          canExport={canExport}
          onPostJv={async (cid, voucher) => {
            await saveJournalVoucher(cid, voucher);
          }}
        />
      )}

      {/* WAVE 3: 4 STATUTORY SUB-LEDGERS & BIR TAX COMPLIANCE REGISTERS */}
      {isStatutoryTab && (
        <StatutorySubledgersSection
          key={currentClientId}
          activeTab={activeTab as StatutorySubledgerTab}
          client={currentClient}
          clientId={currentClientId}
          store={statutoryStore}
          onUpdateStore={persistStatutoryStore}
          periodFrom={periodFrom}
          periodTo={periodTo}
          searchTerm={searchTerm}
          lockPeriodKey={lockPeriodKey}
          canExport={canExport}
          onPostJv={async (cid, voucher) => {
            await saveJournalVoucher(cid, voucher);
          }}
        />
      )}

      {/* MODAL: Record Credit/Debit Memo */}
      <Modal
        open={Boolean(memoModalKind)}
        onClose={() => setMemoModalKind(null)}
        title={memoModalKind === 'sales-returns' ? 'Record Sales Return / Credit Memo' : 'Record Purchase Return / Debit Memo'}
        size="md"
      >
        <form onSubmit={(e) => { void handleSaveMemo(e); }} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Date <span className="text-rose-500">*</span></label>
              <input type="date" required value={memoForm.date} onChange={(e) => setMemoForm({ ...memoForm, date: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Memo No.</label>
              <input type="text" placeholder="Auto if blank" value={memoForm.memoNo} onChange={(e) => setMemoForm({ ...memoForm, memoNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">{memoModalKind === 'sales-returns' ? 'Customer Name' : 'Supplier Name'} <span className="text-rose-500">*</span></label>
              <input type="text" required value={memoForm.partyName} onChange={(e) => setMemoForm({ ...memoForm, partyName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Reference Invoice No.</label>
              <input type="text" value={memoForm.invoiceNumber} onChange={(e) => setMemoForm({ ...memoForm, invoiceNumber: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">TIN</label>
              <input type="text" placeholder="000-000-000-000" value={memoForm.partyTin} onChange={(e) => setMemoForm({ ...memoForm, partyTin: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">VAT Type</label>
              <select value={memoForm.vatType} onChange={(e) => setMemoForm({ ...memoForm, vatType: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                <option value="VATable">VATable (12%)</option>
                <option value="VAT Exempt">VAT Exempt</option>
                <option value="Zero-Rated">Zero-Rated</option>
                <option value="Non-VAT">Non-VAT</option>
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Gross Amount <span className="text-rose-500">*</span></label>
              <input type="number" step="0.01" required value={memoForm.amount} onChange={(e) => setMemoForm({ ...memoForm, amount: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Reason / Particulars <span className="text-rose-500">*</span></label>
            <input type="text" required value={memoForm.reason} onChange={(e) => setMemoForm({ ...memoForm, reason: e.target.value })} placeholder="e.g., Damaged goods returned, price allowance" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setMemoModalKind(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" disabled={savingMemo} className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700 disabled:opacity-50">
              {savingMemo ? 'Saving…' : 'Save Entry'}
            </button>
          </div>
        </form>
      </Modal>

      {/* MODAL: Soft-Void Memo */}
      <Modal open={Boolean(voidMemoTarget)} onClose={() => setVoidMemoTarget(null)} title={`Void ${voidMemoTarget?.label || 'Memo'}`} size="sm">
        <div className="space-y-3 text-xs">
          <p className="text-slate-600 dark:text-slate-300">Under BIR Annex B immutability rules, posted memos are soft-voided with an audit reason instead of hard-deleted.</p>
          <input type="text" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="Reason for voiding" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setVoidMemoTarget(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="button" onClick={() => { void handleConfirmVoidMemo(); }} className="px-4 py-1.5 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700">Confirm Void</button>
          </div>
        </div>
      </Modal>

      {/* MODAL: Petty Cash Fund Setup */}
      <Modal open={pettyConfigOpen} onClose={() => setPettyConfigOpen(false)} title="Petty Cash Imprest Fund Setup" size="sm">
        <form onSubmit={handleSavePettyConfig} className="space-y-3 text-xs">
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Fund Name</label>
            <input type="text" value={pettyConfigDraft.fundName} onChange={(e) => setPettyConfigDraft({ ...pettyConfigDraft, fundName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Custodian Name</label>
            <input type="text" value={pettyConfigDraft.custodian} onChange={(e) => setPettyConfigDraft({ ...pettyConfigDraft, custodian: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Imprest Limit (₱)</label>
              <input type="number" step="0.01" value={pettyConfigDraft.imprestLimit} onChange={(e) => setPettyConfigDraft({ ...pettyConfigDraft, imprestLimit: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Replenish Alert (₱)</label>
              <input type="number" step="0.01" value={pettyConfigDraft.replenishThreshold} onChange={(e) => setPettyConfigDraft({ ...pettyConfigDraft, replenishThreshold: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPettyConfigOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700">Save</button>
          </div>
        </form>
      </Modal>

      {/* MODAL: New Petty Cash Entry */}
      <Modal open={pettyEntryOpen} onClose={() => setPettyEntryOpen(false)} title="Record Petty Cash Voucher (PCV)" size="md">
        <form onSubmit={handleAddPettyEntry} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Date <span className="text-rose-500">*</span></label>
              <input type="date" required value={pettyEntryDraft.date} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, date: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Entry Type</label>
              <select value={pettyEntryDraft.type} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, type: e.target.value as 'disbursement' | 'replenishment' })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                <option value="disbursement">Disbursement (PCV)</option>
                <option value="replenishment">Manual Replenishment</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Payee <span className="text-rose-500">*</span></label>
              <input type="text" required value={pettyEntryDraft.payee} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, payee: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Amount (₱) <span className="text-rose-500">*</span></label>
              <input type="number" step="0.01" required value={pettyEntryDraft.amount} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, amount: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Expense Account</label>
              <input type="text" value={pettyEntryDraft.expenseAccount} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, expenseAccount: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">OR / SI Receipt No.</label>
              <input type="text" value={pettyEntryDraft.receiptNo} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, receiptNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Particulars <span className="text-rose-500">*</span></label>
            <input type="text" required value={pettyEntryDraft.particulars} onChange={(e) => setPettyEntryDraft({ ...pettyEntryDraft, particulars: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPettyEntryOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700">Save PCV</button>
          </div>
        </form>
      </Modal>

      {/* MODAL: New Project */}
      <Modal open={projectModalOpen} onClose={() => setProjectModalOpen(false)} title="Create Project / Cost Center" size="sm">
        <form onSubmit={handleAddProject} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Code <span className="text-rose-500">*</span></label>
              <input type="text" required placeholder="PRJ-01" value={projectDraft.code} onChange={(e) => setProjectDraft({ ...projectDraft, code: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Budget (₱)</label>
              <input type="number" step="0.01" value={projectDraft.budget} onChange={(e) => setProjectDraft({ ...projectDraft, budget: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Project / Cost Center Name <span className="text-rose-500">*</span></label>
            <input type="text" required value={projectDraft.name} onChange={(e) => setProjectDraft({ ...projectDraft, name: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setProjectModalOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700">Create</button>
          </div>
        </form>
      </Modal>

      {/* MODAL: New Project Entry */}
      <Modal open={projectEntryModalOpen} onClose={() => setProjectEntryModalOpen(false)} title="Record Project Allocation" size="md">
        <form onSubmit={handleAddProjectEntry} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Project <span className="text-rose-500">*</span></label>
              <select required value={projectEntryDraft.projectId} onChange={(e) => setProjectEntryDraft({ ...projectEntryDraft, projectId: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                <option value="">Select project…</option>
                {projectStore.projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Type</label>
              <select value={projectEntryDraft.entryType} onChange={(e) => setProjectEntryDraft({ ...projectEntryDraft, entryType: e.target.value as ProjectLedgerEntry['entryType'] })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                <option value="Revenue">Revenue</option>
                <option value="Direct Cost">Direct Cost</option>
                <option value="Overhead">Overhead</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Date</label>
              <input type="date" value={projectEntryDraft.date} onChange={(e) => setProjectEntryDraft({ ...projectEntryDraft, date: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Ref No.</label>
              <input type="text" value={projectEntryDraft.referenceNo} onChange={(e) => setProjectEntryDraft({ ...projectEntryDraft, referenceNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Amount (₱) <span className="text-rose-500">*</span></label>
              <input type="number" step="0.01" required value={projectEntryDraft.amount} onChange={(e) => setProjectEntryDraft({ ...projectEntryDraft, amount: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Particulars</label>
            <input type="text" value={projectEntryDraft.particulars} onChange={(e) => setProjectEntryDraft({ ...projectEntryDraft, particulars: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setProjectEntryModalOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700">Save</button>
          </div>
        </form>
      </Modal>

      {/* MODAL: Add Loan */}
      <Modal open={loanModalOpen} onClose={() => setLoanModalOpen(false)} title="Add Loan Payable" size="md">
        <form onSubmit={handleAddLoan} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Loan / PN No.</label>
              <input type="text" value={loanDraft.loanNo} onChange={(e) => setLoanDraft({ ...loanDraft, loanNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Lender Name <span className="text-rose-500">*</span></label>
              <input type="text" required value={loanDraft.lenderName} onChange={(e) => setLoanDraft({ ...loanDraft, lenderName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
          </div>
          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Start Date</label>
              <input type="date" value={loanDraft.startDate} onChange={(e) => setLoanDraft({ ...loanDraft, startDate: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Principal <span className="text-rose-500">*</span></label>
              <input type="number" step="0.01" required value={loanDraft.principal} onChange={(e) => setLoanDraft({ ...loanDraft, principal: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Rate % p.a.</label>
              <input type="number" step="0.01" value={loanDraft.annualInterestRatePct} onChange={(e) => setLoanDraft({ ...loanDraft, annualInterestRatePct: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Term (Mos)</label>
              <input type="number" min={1} max={360} value={loanDraft.termMonths} onChange={(e) => setLoanDraft({ ...loanDraft, termMonths: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setLoanModalOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700">Save Loan</button>
          </div>
        </form>
      </Modal>

      {/* MODAL: Amortization Schedule */}
      <Modal open={Boolean(scheduleLoan)} onClose={() => setScheduleLoan(null)} title={scheduleLoan ? `Amortization Schedule — ${scheduleLoan.loanNo} (${scheduleLoan.lenderName})` : 'Amortization Schedule'} size="xl">
        <div className="max-h-[60vh] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800 sticky top-0 text-[10px] uppercase">
              <tr>
                <th className="px-2.5 py-2 text-left">#</th>
                <th className="px-2.5 py-2 text-left">Due Date</th>
                <th className="px-2.5 py-2 text-right">Beginning Bal.</th>
                <th className="px-2.5 py-2 text-right">Monthly Payment</th>
                <th className="px-2.5 py-2 text-right">Interest</th>
                <th className="px-2.5 py-2 text-right">Principal</th>
                <th className="px-2.5 py-2 text-right">Ending Bal.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {scheduleRows.map((r) => (
                <tr key={r.period}>
                  <td className="px-2.5 py-1.5 font-mono">{r.period}</td>
                  <td className="px-2.5 py-1.5 font-mono">{r.dueDate}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">{formatPeso(r.beginningBalance)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{formatPeso(r.monthlyPayment)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatPeso(r.interestPortion)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatPeso(r.principalPortion)}</td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{formatPeso(r.endingBalance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>

      {/* MODAL: Add Equity Entry */}
      <Modal open={equityModalOpen} onClose={() => setEquityModalOpen(false)} title="Record Equity / Dividend Entry" size="md">
        <form onSubmit={handleAddEquity} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Date</label>
              <input type="date" value={equityDraft.date} onChange={(e) => setEquityDraft({ ...equityDraft, date: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Cert / Ref No.</label>
              <input type="text" value={equityDraft.certificateOrRefNo} onChange={(e) => setEquityDraft({ ...equityDraft, certificateOrRefNo: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Shareholder / Owner <span className="text-rose-500">*</span></label>
              <input type="text" required value={equityDraft.holderName} onChange={(e) => setEquityDraft({ ...equityDraft, holderName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Transaction Type</label>
              <select value={equityDraft.entryType} onChange={(e) => setEquityDraft({ ...equityDraft, entryType: e.target.value as EquityRegisterEntry['entryType'] })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
                <option value="Capital Contribution">Capital Contribution</option>
                <option value="Additional Paid-In Capital">Additional Paid-In Capital</option>
                <option value="Drawings">Owner&apos;s Drawings</option>
                <option value="Cash Dividend">Cash Dividend</option>
                <option value="Stock Dividend">Stock Dividend</option>
                <option value="Capital Withdrawal">Capital Withdrawal</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Shares (if Corp)</label>
              <input type="number" value={equityDraft.shares} onChange={(e) => setEquityDraft({ ...equityDraft, shares: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Amount (₱) <span className="text-rose-500">*</span></label>
              <input type="number" step="0.01" required value={equityDraft.amount} onChange={(e) => setEquityDraft({ ...equityDraft, amount: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-right" />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Notes</label>
            <input type="text" value={equityDraft.notes} onChange={(e) => setEquityDraft({ ...equityDraft, notes: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEquityModalOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700">Save Entry</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
