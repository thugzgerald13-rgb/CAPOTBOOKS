import { useState, useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { PageHeader } from './ui/PageHeader';
import { Modal } from './ui/Modal';
import { Purchases } from './Purchases';
import { Sales } from './Sales';
import { AttachmentViewer } from './AttachmentViewer';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import {
  isFeatureVisibleForClient,
  isReliefAndSlspApplicable,
  isStrictSwitchedClientMode,
  resolveActiveMatrixClient,
  useShowAllPages,
} from '../lib/workspaceVisibility';
import { Search, Trash2, Receipt, ShoppingCart, FolderClock, History as HistoryIcon, FileDown, FileSpreadsheet, Download, Pencil, Columns3, ChevronDown, ChevronUp, X, Eye, Bookmark, CheckCircle2, AlertTriangle, ShieldCheck, Scale, RefreshCw, Lock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useEntitlements, hasPaidOnlyFeature } from '../lib/subscription';
import { cn, MONTHS, generateCSV, formatTIN } from '../lib/utils';
import { getAttachmentViewUrl } from '../lib/supabaseUtils';
import { supabase } from '../lib/supabase';
import { HISTORY_PURCHASE_COLS, HISTORY_SALE_COLS, mapPurchaseHistoryRow, mapSaleHistoryRow, fetchHistoryMonthRecords } from '../lib/historySource';
import { getDefaultAccountsForIndustry } from '../lib/journalDefaults';
import { getCoaAccounts } from '../lib/accountingBalances';
import {
  auditClientMonthsAndYears,
  auditPurchaseHistoryRow,
  auditSaleHistoryRow,
  extractYearMonth,
  getAvailableHistoryYears,
} from '../lib/periodBalanceAudit';
import * as XLSX from 'xlsx';

// Default pixel widths for the Expense History columns. The user can widen or
// narrow each column by dragging the right edge of its header; the resulting
// widths are stored per client in localStorage and merged over these defaults.
const DEFAULT_EXPENSE_COLUMN_WIDTHS: Record<string, number> = {
  transactionNo: 80,
  date: 120,
  paymentMethod: 130,
  bankName: 140,
  checkNumber: 120,
  invoiceNo: 110,
  supplierTin: 130,
  supplierName: 180,
  supplierAddress: 200,
  vatType: 100,
  exemptAmount: 105,
  zeroRatedAmount: 105,
  amount: 115,
  netAmount: 120,
  inputTax: 105,
  withholdingOption: 140,
  atcCode: 100,
  whtRate: 90,
  whtAmount: 110,
  accountTitle: 185,
  transactionDetails: 200,
  attachment: 100,
};
const MIN_EXPENSE_COLUMN_WIDTH = 60;

const PURCHASE_SELECT_COLS = HISTORY_PURCHASE_COLS;
const SALE_SELECT_COLS = HISTORY_SALE_COLS;
const mapPurchaseRow = mapPurchaseHistoryRow;

/** Per-account lines of a purchase split across several "Payment for" accounts. */
const getAccountSplit = (p: any): Array<{ accountTitle: string; amount: number }> | null => {
  const entries = Array.isArray(p?.paymentEntries) && p.paymentEntries.length > 1
    ? p.paymentEntries
    : (Array.isArray(p?.otherPaymentEntries) && p.otherPaymentEntries.length > 1 ? p.otherPaymentEntries : null);
  return entries ? entries.map((e: any) => ({ accountTitle: String(e.accountTitle || ''), amount: Number(e.amount) || 0 })) : null;
};
const formatSplitAmount = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mapSaleRow = mapSaleHistoryRow;

type HistoryTab = 'expenses' | 'income' | 'slp' | 'sls';

export function History() {
  const { currentClient, businessProfile, currentClientId, ownerClientId, savePurchase, deletePurchase, deleteSale, saveTinEntry, showToast, navigateToPage, historyTab, setHistoryTab, activeDevice } = useAccounting();
  const { isAdmin, isSubuser } = useAuth();
  const [showAllPages] = useShowAllPages();
  const navigate = useNavigate();
  const entitlements = useEntitlements();
  // Trial-farming protection (Fix #6): CSV & Excel exports require an active paid plan
  // (blocked on both Free Trial and Free Core so burner trials cannot extract clean ledgers).
  const freeTierOnly = !hasPaidOnlyFeature(entitlements, isAdmin);
  const requirePaidForExport = () => {
    if (!freeTierOnly) return true;
    showToast('CSV & Excel exports require an active paid plan (not available on Free Trial or Free Core). Upgrade in Plan & Billing.');
    navigate('/plan-billing');
    return false;
  };
  const { canView: canHistoryView, canAction: canHistoryAction, canDropdownOption: canHistoryDropdown } = useGranularPermissions('history');
  const { canAction: canPurchaseAction } = useGranularPermissions('purchases');
  const { canAction: canSalesAction } = useGranularPermissions('sales');
  const { canAction: canPurchaseJournalAction } = useGranularPermissions('purchase_journal');
  const { canAction: canSalesJournalAction } = useGranularPermissions('sales_journal');
  const [searchTerm, setSearchTerm] = useState('');
  const [slpSlsSearch, setSlpSlsSearch] = useState('');
  const [localHistoryPurchases, setLocalHistoryPurchases] = useState<any[]>([]);
  const [localHistorySales, setLocalHistorySales] = useState<any[]>([]);
  const [selectedMonth, setSelectedMonth] = useState<number>(new Date().getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState<number>(new Date().getFullYear());
  const [globalSearchPurchases, setGlobalSearchPurchases] = useState<any[] | null>(null);
  const [globalSearchSales, setGlobalSearchSales] = useState<any[] | null>(null);
  const [searchingAll, setSearchingAll] = useState(false);
  const autoJumpTermRef = useRef<string>('');
  const preserveSearchOnTabSwitchRef = useRef(false);
  const [editingPurchase, setEditingPurchase] = useState<any | null>(null);
  const [editingSale, setEditingSale] = useState<any | null>(null);
  const [editPurchaseMode, setEditPurchaseMode] = useState<'invoiced' | 'other-payments'>('invoiced');
  const [searchRefreshKey, setSearchRefreshKey] = useState(0);
  const [showDevBalanceDetails, setShowDevBalanceDetails] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{
    type: 'expense' | 'income';
    id: string | number;
    label: string;
    amount: number;
  } | null>(null);
  const [deletingRecord, setDeletingRecord] = useState(false);
  const prevSaleCountRef = useRef<number | undefined>(undefined);

  const trimmedSearch = searchTerm.trim();
  const isSearchTab = !['slp', 'sls'].includes(historyTab as string);
  const globalSearchActive = isSearchTab && trimmedSearch.length > 0 && globalSearchPurchases !== null;
  const effectivePurchases = globalSearchActive ? globalSearchPurchases! : localHistoryPurchases;
  const effectiveSales = globalSearchActive ? globalSearchSales! : localHistorySales;
  // ---- T011: saved filters (persisted per client) ----
  type SavedFilter = { id: string; name: string; month: number; year: number; search: string };
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [showSavedFilters, setShowSavedFilters] = useState(false);
  const [filterNameDraft, setFilterNameDraft] = useState('');
  const savedFiltersRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!currentClientId) return;
    try { setSavedFilters(JSON.parse(localStorage.getItem(`capot-history-filters-${currentClientId}`) || '[]')); } catch { /* ignore */ }
  }, [currentClientId]);
  const persistFilters = (list: SavedFilter[]) => {
    setSavedFilters(list);
    if (currentClientId) try { localStorage.setItem(`capot-history-filters-${currentClientId}`, JSON.stringify(list)); } catch { /* ignore */ }
  };
  const handleSaveFilter = () => {
    const trimmed = filterNameDraft.trim();
    if (!trimmed) {
      showToast('Enter a filter name first.');
      return;
    }
    persistFilters([...savedFilters, { id: crypto.randomUUID(), name: trimmed, month: selectedMonth, year: selectedYear, search: searchTerm }]);
    setFilterNameDraft('');
    showToast(`Filter "${trimmed}" saved`);
  };
  const handleApplyFilter = (f: SavedFilter) => { setSelectedMonth(f.month); setSelectedYear(f.year); setSearchTerm(f.search); setShowSavedFilters(false); };
  const handleDeleteFilter = (id: string, e: { stopPropagation: () => void }) => { e.stopPropagation(); persistFilters(savedFilters.filter(f => f.id !== id)); };
  const expenseColumnDefinitions = useMemo(() => [
    { key: 'transactionNo', label: 'Transaction #' },
    { key: 'date', label: 'Transaction Date' },
    { key: 'paymentMethod', label: 'Payment Method' },
    { key: 'bankName', label: 'Bank Name' },
    { key: 'checkNumber', label: 'Check Number' },
    { key: 'invoiceNo', label: 'Invoice #' },
    { key: 'supplierTin', label: 'Supplier TIN' },
    { key: 'supplierName', label: 'Supplier Name' },
    { key: 'supplierAddress', label: 'Supplier Address' },
    { key: 'vatType', label: 'VAT Type' },
    { key: 'exemptAmount', label: 'Exempt' },
    { key: 'zeroRatedAmount', label: '0-Rated' },
    { key: 'amount', label: 'GROSS' },
    { key: 'netAmount', label: 'Net / Base' },
    { key: 'inputTax', label: 'Input Tax' },
    { key: 'withholdingOption', label: 'Withholding Tax' },
    { key: 'atcCode', label: 'ATC Code' },
    { key: 'whtRate', label: 'WHT Rate' },
    { key: 'whtAmount', label: 'WHT Amount' },
    { key: 'accountTitle', label: 'Account Title' },
    { key: 'transactionDetails', label: 'Transaction Details' },
    { key: 'attachment', label: 'Attachment' },
  ], []);

  const defaultExpenseColumns = ['transactionNo', 'date', 'invoiceNo', 'supplierName', 'supplierTin', 'paymentMethod', 'vatType', 'amount', 'netAmount', 'inputTax', 'accountTitle'];
  const [showExpenseColumns, setShowExpenseColumns] = useState(false);
  const [showExpenseExport, setShowExpenseExport] = useState(false);
  const [showIncomeExport, setShowIncomeExport] = useState(false);
  const [visibleExpenseColumns, setVisibleExpenseColumns] = useState<string[]>(defaultExpenseColumns);
  const expenseColumnsRef = useRef<HTMLDivElement>(null);
  const expenseExportRef = useRef<HTMLDivElement>(null);
  const incomeExportRef = useRef<HTMLDivElement>(null);

  // ---- Expense History: column resize + drag-to-reorder ------------------
  // Column widths are persisted per client in localStorage. Reordering is
  // achieved by reordering `visibleExpenseColumns`, which the existing
  // effects already persist, so CSV/XLSX export order matches the screen.
  const [expenseColumnWidths, setExpenseColumnWidths] = useState<Record<string, number>>({});
  const [dragColKey, setDragColKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; before: boolean } | null>(null);
  const [resizingColKey, setResizingColKey] = useState<string | null>(null);
  const columnDragRef = useRef<{
    mode: 'reorder' | 'resize';
    key: string;
    startX: number;
    startWidth: number;
    active: boolean;
  } | null>(null);
  const dropTargetRef = useRef<{ key: string; before: boolean } | null>(null);

  useEffect(() => {
    if (!currentClientId) return;
    try {
      const saved = localStorage.getItem(`capot-expense-history-colwidths-${currentClientId}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') setExpenseColumnWidths(parsed);
      }
    } catch { /* ignore corrupt storage */ }
  }, [currentClientId]);

  useEffect(() => {
    if (!currentClientId) return;
    try {
      localStorage.setItem(`capot-expense-history-colwidths-${currentClientId}`, JSON.stringify(expenseColumnWidths));
    } catch { /* ignore */ }
  }, [currentClientId, expenseColumnWidths]);

  const getExpenseColWidth = (key: string) =>
    expenseColumnWidths[key] ?? DEFAULT_EXPENSE_COLUMN_WIDTHS[key] ?? 120;

  // Click-hold on a header cell, then drag horizontally to reorder. A 5px
  // threshold keeps a plain click from starting a drag. Drop position is
  // determined from the cell currently under the pointer (header or body).
  const beginColumnDrag = (e: ReactPointerEvent<HTMLTableCellElement>, key: string) => {
    if (e.button !== 0) return;
    const drag = { mode: 'reorder' as const, key, startX: e.clientX, startWidth: 0, active: false };
    columnDragRef.current = drag;

    const onMove = (ev: PointerEvent) => {
      const d = columnDragRef.current;
      if (!d || d.mode !== 'reorder') return;
      if (!d.active) {
        if (Math.abs(ev.clientX - d.startX) < 5) return;
        d.active = true;
        setDragColKey(d.key);
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const cell = el?.closest('[data-col-key]') as HTMLElement | null;
      const overKey = cell?.dataset.colKey ?? null;
      if (!overKey || overKey === d.key) {
        dropTargetRef.current = null;
        setDropTarget(null);
        return;
      }
      const rect = cell.getBoundingClientRect();
      const target = { key: overKey, before: ev.clientX < rect.left + rect.width / 2 };
      dropTargetRef.current = target;
      setDropTarget(target);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      const d = columnDragRef.current;
      const target = dropTargetRef.current;
      columnDragRef.current = null;
      dropTargetRef.current = null;
      setDragColKey(null);
      setDropTarget(null);
      if (d?.mode === 'reorder' && d.active && target) {
        setVisibleExpenseColumns(prev => {
          const from = prev.indexOf(d.key);
          if (from === -1) return prev;
          const next = [...prev];
          next.splice(from, 1);
          let to = next.indexOf(target.key);
          if (to === -1) return prev;
          if (!target.before) to += 1;
          next.splice(to, 0, d.key);
          return next;
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  // Drag the thin handle on a header's right edge to resize that column.
  const beginColumnResize = (e: ReactPointerEvent<HTMLSpanElement>, key: string) => {
    e.stopPropagation();
    e.preventDefault();
    const cell = (e.currentTarget as HTMLElement).closest('[data-col-key]') as HTMLElement | null;
    const startWidth = cell?.getBoundingClientRect().width ?? getExpenseColWidth(key);
    columnDragRef.current = { mode: 'resize', key, startX: e.clientX, startWidth, active: true };
    setResizingColKey(key);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      const d = columnDragRef.current;
      if (!d || d.mode !== 'resize') return;
      const next = Math.max(MIN_EXPENSE_COLUMN_WIDTH, Math.round(d.startWidth + (ev.clientX - d.startX)));
      setExpenseColumnWidths(prev => ({ ...prev, [d.key]: next }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      columnDragRef.current = null;
      setResizingColKey(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };
  // ------------------------------------------------------------------------

  // Inline editing of the Account Title column in Expense History.
  // `editingAccountId` holds the purchase.id currently being edited (null
  // means no cell is in edit mode); `accountDraft` is the live text value.
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [accountDraft, setAccountDraft] = useState('');
  const [savingAccountId, setSavingAccountId] = useState<string | null>(null);
  // Guard so Escape (cancel) does not also trigger a save via the input's
  // onBlur that fires when the input is unmounted.
  const cancelEditRef = useRef(false);
  // Bulk selection: mark multiple expense rows and reassign them to one
  // Account Title in a single action.
  const [selectedPurchaseIds, setSelectedPurchaseIds] = useState<Set<string>>(new Set());
  const [bulkAccountTitle, setBulkAccountTitle] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);
  const [viewingAttachment, setViewingAttachment] = useState<any>(null);

  // Download resolves the stored file (Supabase signed URL, or restored
  // gzip/re-encoded bytes) and saves it locally. downloadAttachment() only
  // works on legacy `content` URLs, so storage-path attachments use this.
  const handleDownloadAttachment = async (file: any) => {
    if (!file) return;
    try {
      const resolved = await getAttachmentViewUrl(file);
      const response = await fetch(resolved.url);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name || 'attachment';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      if (resolved.isObjectUrl) URL.revokeObjectURL(resolved.url);
    } catch {
      showToast('Unable to download the attachment.');
    }
  };
  // Account-title suggestions: the same Asset/Costs/Expense list the
  // Purchases screen uses for "Payment for", derived from the client's
  // Chart of Accounts (with the built-in defaults as a fallback).
  const paymentAccountOptions = useMemo(() => {
    let accs = (currentClient?.accounts || []).filter((a: any) => !a.hidden);
    if (accs.length === 0) accs = getDefaultAccountsForIndustry(currentClient?.industry, currentClient?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric');
    return accs
      .filter((a: any) => {
        const at = String(a.type || '').toLowerCase();
        return at === 'asset' || at === 'assets' || at === 'costs' || at === 'cost' || at === 'expense' || at === 'expenses';
      })
      .map((a: any) => a.name)
      .filter(Boolean) as string[];
  }, [currentClient?.accounts]);
  // Stable 1-based Transaction # per record within the loaded period
  // (ordered by date). Stays consistent even when the search filter hides
  // some rows, so it never renumbers on filter.
  const transactionNoById = useMemo(() => {
    const map = new Map<string, number>();
    effectivePurchases.forEach((p, i) => map.set(String(p.id), i + 1));
    return map;
  }, [effectivePurchases]);

  // NEW: refreshKey to force re-fetch when "Load" is clicked or purchases change
  const [refreshKey, setRefreshKey] = useState(0);
  const prevPurchaseCountRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!currentClientId) return;
    try {
      const saved = localStorage.getItem(`capot-expense-history-columns-${currentClientId}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length) setVisibleExpenseColumns(parsed);
      }
    } catch {}
  }, [currentClientId]);

  useEffect(() => {
    if (!currentClientId) return;
    try {
      localStorage.setItem(`capot-expense-history-columns-${currentClientId}`, JSON.stringify(visibleExpenseColumns));
    } catch {}
  }, [currentClientId, visibleExpenseColumns]);

  // Close any open History popover whenever the user clicks outside.
  useEffect(() => {
    if (!showExpenseColumns && !showExpenseExport && !showIncomeExport && !showSavedFilters) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        expenseColumnsRef.current?.contains(target) ||
        expenseExportRef.current?.contains(target) ||
        incomeExportRef.current?.contains(target) ||
        savedFiltersRef.current?.contains(target)
      ) {
        return;
      }
      setShowExpenseColumns(false);
      setShowExpenseExport(false);
      setShowIncomeExport(false);
      setShowSavedFilters(false);
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [showExpenseColumns, showExpenseExport, showIncomeExport, showSavedFilters]);

  const toggleExpenseColumn = (key: string) => {
    setVisibleExpenseColumns(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  };
  // Drop the bulk selection whenever the loaded period changes or a refresh
  // is triggered, so a stale id can never be acted upon.
  useEffect(() => { setSelectedPurchaseIds(new Set()); setBulkAccountTitle(''); }, [selectedMonth, selectedYear, refreshKey]);

  const computeSlpBreakdown = (p: any) => {
    const vt = String(p?.vatType || '').toLowerCase().trim();
    const isVat = vt === 'vat' || vt === 'vat-nonvat' || vt === 'vatable';
    const isPureNonVat = vt === 'non-vat' || vt === 'exempt' || vt === 'vat-exempt';
    const isZeroRated = vt === 'zero-rated' || vt === 'zero rated';
    const rawAmount = Number(p?.amount || 0);
    const inputTaxVal = Number(p?.inputTax || 0);
    const explicitExempt = Number(p?.exemptAmount || 0);
    const explicitZero = Number(p?.zeroRatedAmount || 0);
    const exemptVal =
      explicitExempt !== 0
        ? explicitExempt
        : isPureNonVat && inputTaxVal === 0
        ? rawAmount
        : 0;
    const zeroRatedVal =
      explicitZero !== 0
        ? explicitZero
        : isZeroRated && inputTaxVal === 0
        ? rawAmount
        : 0;
    const taxableVal = isVat
      ? Number(p?.netAmount ?? rawAmount)
      : !isPureNonVat && !isZeroRated
      ? Number(p?.netAmount ?? rawAmount)
      : 0;
    const netBase = taxableVal + exemptVal + zeroRatedVal;
    const grossTotal = netBase + inputTaxVal;
    const grossTaxable = taxableVal > 0 || inputTaxVal > 0 ? taxableVal + inputTaxVal : 0;
    return { exemptVal, zeroRatedVal, taxableVal, inputTaxVal, netBase, grossTotal, grossTaxable };
  };

  const getExpenseExportValue = (p: any, key: string) => {
    const b = computeSlpBreakdown(p);
    switch (key) {
      case 'transactionNo': return transactionNoById.get(String(p.id)) ?? '';
      case 'date': return p.date || '';
      case 'paymentMethod': return p.paymentMethod || '';
      case 'bankName': return p.bankName || '';
      case 'checkNumber': return p.checkNumber || '';
      case 'invoiceNo': return p.invoiceNo || p.referenceNo || '';
      case 'supplierTin': return p.supplierTin ? formatTIN(p.supplierTin) : '';
      case 'supplierName': return p.supplierName || '';
      case 'supplierAddress': return p.supplierAddress || '';
      case 'vatType': return p.vatType || '';
      case 'exemptAmount': return b.exemptVal;
      case 'zeroRatedAmount': return b.zeroRatedVal;
      case 'amount': return b.grossTotal;
      case 'netAmount': return b.netBase;
      case 'inputTax': return b.inputTaxVal;
      case 'withholdingOption': return p.withholdingOption || '';
      case 'atcCode': return p.atcCode || '';
      case 'whtRate': return p.whtRate == null ? '' : Number(p.whtRate) * 100;
      case 'whtAmount': return Number(p.whtAmount || 0);
      case 'accountTitle': {
        const split = getAccountSplit(p);
        return split ? split.map(e => `${e.accountTitle}: ${formatSplitAmount(e.amount)}`).join('; ') : (p.accountTitle || '');
      }
      case 'transactionDetails': return p.transactionDetails || '';
      case 'attachment': return p.attachment ? 'Attached' : '';
      default: return p[key] == null ? '' : p[key];
    }
  };

  const handleExportExpenses = (format: 'xlsx' | 'csv') => {
    if (!requirePaidForExport()) return;
    if (!canHistoryAction('export')) { showToast('You do not have permission to export history.'); return; }
    if (!filteredPurchases.length) {
      showToast(`No expense records to export for ${targetFormatted}.`);
      setShowExpenseExport(false);
      return;
    }

    const columns = visibleExpenseColumns
      .map(key => expenseColumnDefinitions.find(col => col.key === key))
      .filter(Boolean) as typeof expenseColumnDefinitions;
    const rows = [
      columns.map(col => col.label),
      ...filteredPurchases.map(p => columns.map(col => getExpenseExportValue(p, col.key)))
    ];
    const filenameBase = `Expense_History_${targetFormatted.replace(/\s+/g, '_')}`;

    if (format === 'csv') {
      generateCSV(`${filenameBase}.csv`, rows);
    } else {
      const workbook = XLSX.utils.book_new();
      const worksheet = XLSX.utils.aoa_to_sheet(rows);
      worksheet['!cols'] = columns.map(col => ({ wch: Math.max(col.label.length + 2, 15) }));
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Expense History');
      XLSX.writeFile(workbook, `${filenameBase}.xlsx`);
    }

    setShowExpenseExport(false);
    showToast(`Expense History exported to ${format.toUpperCase()}.`);
  };

  const formatExpenseColumnValue = (p: any, key: string) => {
    const money = (value: any) => `₱${(Number(value) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const b = computeSlpBreakdown(p);
    switch (key) {
      case 'transactionNo': return String(transactionNoById.get(String(p.id)) ?? '—');
      case 'date': return p.date || '—';
      case 'paymentMethod': return p.paymentMethod || '—';
      case 'bankName': return p.bankName || '—';
      case 'checkNumber': return p.checkNumber || '—';
      case 'invoiceNo': return p.invoiceNo || p.referenceNo || '—';
      case 'supplierTin': return p.supplierTin ? formatTIN(p.supplierTin) : '—';
      case 'supplierName': return p.supplierName || '—';
      case 'supplierAddress': return p.supplierAddress || '—';
      case 'vatType': return p.vatType || '—';
      case 'exemptAmount': return money(b.exemptVal);
      case 'zeroRatedAmount': return money(b.zeroRatedVal);
      case 'amount': return money(b.grossTotal);
      case 'netAmount': return money(b.netBase);
      case 'inputTax': return money(b.inputTaxVal);
      case 'withholdingOption': return p.withholdingOption || '—';
      case 'atcCode': return p.atcCode || '—';
      case 'whtRate': return p.whtRate == null ? '—' : `${(Number(p.whtRate) * 100).toFixed(2)}%`;
      case 'whtAmount': return money(p.whtAmount);
      case 'accountTitle': {
        const split = getAccountSplit(p);
        return split ? split.map(e => `${e.accountTitle}: ${formatSplitAmount(e.amount)}`).join('; ') : (p.accountTitle || '—');
      }
      case 'transactionDetails': return p.transactionDetails || '—';
      case 'attachment': return p.attachment ? 'Attached' : '—';
      default: return p[key] == null || p[key] === '' ? '—' : String(p[key]);
    }
  };


  const currentYear = new Date().getFullYear();
  const years = useMemo(
    () => getAvailableHistoryYears(currentClient, currentYear),
    [currentClient, currentYear]
  );

  // Expense History is also allowed to contribute suppliers to the registry.
  // Merge by normalized TIN and preserve every unique supplier.
  useEffect(() => {
    if (!currentClient || !currentClientId) return;

    const purchases = currentClient.purchases || [];
    const existingSuppliers = currentClient.tinLibrary?.suppliers || [];
    const merged = [...existingSuppliers];
    const indexByTin = new Map<string, number>();

    merged.forEach((supplier: any, index: number) => {
      const tin = String(supplier.tin || '').replace(/\D/g, '');
      if (tin) indexByTin.set(tin, index);
    });

    let changed = false;
    for (const purchase of purchases as any[]) {
      if (!purchase.supplierTin || !purchase.supplierName) continue;
      const tin = String(purchase.supplierTin).replace(/\D/g, '');
      if (!tin) continue;

      const existingIndex = indexByTin.get(tin);
      if (existingIndex !== undefined) {
        const existing = merged[existingIndex];
        if (!existing.name && purchase.supplierName) {
          merged[existingIndex] = { ...existing, name: purchase.supplierName };
          changed = true;
        }
        if (!existing.address && purchase.supplierAddress) {
          merged[existingIndex] = { ...merged[existingIndex], address: purchase.supplierAddress };
          changed = true;
        }
      } else {
        let hash = 0;
        for (let i = 0; i < tin.length; i++) {
          hash = ((hash << 5) - hash + tin.charCodeAt(i)) | 0;
        }
        const id = Math.abs(hash) || Date.now();
        indexByTin.set(tin, merged.length);
        merged.push({
          id,
          tin: purchase.supplierTin,
          name: purchase.supplierName,
          address: purchase.supplierAddress || ''
        });
        changed = true;
      }
    }

    if (!changed) return;

    void Promise.all(merged.map((entry:any) => saveTinEntry(entry, 'supplier')));
  }, [currentClient, currentClientId, saveTinEntry]);

  // UPDATED: handleLoadPeriod now actually triggers a re-fetch
  const handleLoadPeriod = () => {
    setRefreshKey(k => k + 1);
    showToast(`Refreshed data for ${MONTHS[selectedMonth - 1]} ${selectedYear}`);
  };

  const activeTab: HistoryTab = historyTab === 'income' ? 'income' : 'expenses';
  const isSwitchedClient = isStrictSwitchedClientMode(currentClientId, ownerClientId);
  const profileTarget = resolveActiveMatrixClient(currentClient, businessProfile, currentClientId, ownerClientId);
  const slspApplicable = isFeatureVisibleForClient(isReliefAndSlspApplicable(profileTarget), {
    isAdmin,
    showAllPages,
    isSwitchedClient,
    isSubuser,
  });
  void slspApplicable;
  const canViewHistoryTab = (tab: HistoryTab) => {
    if (tab === 'expenses' || tab === 'income') return canHistoryDropdown('history_type', tab);
    return false;
  };
  const setActiveTab = (tab: HistoryTab, preserveSearch = false) => {
    if (!canViewHistoryTab(tab)) { showToast('You do not have permission to open this history section.'); return; }
    preserveSearchOnTabSwitchRef.current = preserveSearch;
    if (!preserveSearch) setSearchTerm('');
    setSlpSlsSearch('');
    setShowSavedFilters(false);
    setShowExpenseColumns(false);
    setShowExpenseExport(false);
    setShowIncomeExport(false);
    setHistoryTab(tab);
  };
  useEffect(() => {
    if (preserveSearchOnTabSwitchRef.current) {
      preserveSearchOnTabSwitchRef.current = false;
    } else {
      setSearchTerm('');
    }
    setSlpSlsSearch('');
    setShowSavedFilters(false);
    setShowExpenseColumns(false);
    setShowExpenseExport(false);
    setShowIncomeExport(false);
  }, [activeTab]);
  useEffect(() => {
    if ((historyTab as string) === 'slp' || (historyTab as string) === 'sls') {
      const fallback: HistoryTab[] = ['expenses', 'income'];
      const next = fallback.find(canViewHistoryTab) || 'expenses';
      setHistoryTab(next);
      return;
    }
    if (canViewHistoryTab(activeTab)) return;
    const fallback: HistoryTab[] = ['expenses', 'income'];
    const next = fallback.find(canViewHistoryTab);
    if (next) setHistoryTab(next);
  }, [
    activeTab,
    canHistoryView,
    canHistoryDropdown,
    canPurchaseJournalAction,
    canSalesJournalAction,
    setHistoryTab,
    slspApplicable,
    showAllPages,
    currentClient?.vatRegistrationType,
    currentClient?.incomeTaxRegime,
    businessProfile?.vatRegistrationType,
    businessProfile?.incomeTaxRegime,
  ]);
  const targetFormatted = `${MONTHS[selectedMonth - 1]} ${selectedYear}`;

  const lastFetchedRefreshKeyRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    const forceRefresh = refreshKey !== lastFetchedRefreshKeyRef.current;
    lastFetchedRefreshKeyRef.current = refreshKey;

    const loadHistoryPeriod = async () => {
      if (!currentClientId) {
        setLocalHistoryPurchases([]);
        setLocalHistorySales([]);
        return;
      }

      const { purchases, sales } = await fetchHistoryMonthRecords(
        currentClientId,
        selectedYear,
        selectedMonth,
        forceRefresh
      );
      if (cancelled) return;
      setLocalHistoryPurchases(purchases);
      setLocalHistorySales(sales);
    };

    loadHistoryPeriod();
    return () => { cancelled = true; };
  }, [currentClientId, selectedMonth, selectedYear, refreshKey]);

  // Global search across ALL periods (timezone-safe date bucketing + full column coverage)
  useEffect(() => {
    const term = searchTerm.trim();
    if (!currentClientId || !term || !isSearchTab) {
      setGlobalSearchPurchases(null);
      setGlobalSearchSales(null);
      setSearchingAll(false);
      autoJumpTermRef.current = '';
      return;
    }
    let cancelled = false;
    setSearchingAll(true);
    const timer = setTimeout(async () => {
      const safe = term.replace(/['(),]/g, '_');
      const like = `%${safe}%`;
      try {
        const [purchaseResult, salesResult] = await Promise.all([
          supabase
            .from('purchases')
            .select(PURCHASE_SELECT_COLS)
            .eq('client_id', currentClientId)
            .or(`supplier_name.ilike.${like},supplier_tin.ilike.${like},invoice_no.ilike.${like},account_title.ilike.${like},transaction_details.ilike.${like},check_number.ilike.${like},bank_name.ilike.${like}`)
            .order('date', { ascending: true })
            .limit(2000),
          supabase
            .from('sales')
            .select(SALE_SELECT_COLS)
            .eq('client_id', currentClientId)
            .or(`buyer_name.ilike.${like},buyer_tin.ilike.${like},ref.ilike.${like},income_type.ilike.${like},description.ilike.${like}`)
            .order('date', { ascending: true })
            .limit(2000),
        ]);
        if (cancelled) return;
        const mappedPurchases = (purchaseResult.data || []).map(mapPurchaseRow);
        const mappedSales = (salesResult.data || []).map(mapSaleRow);
        setGlobalSearchPurchases(mappedPurchases);
        setGlobalSearchSales(mappedSales);
        setSearchingAll(false);
        if (purchaseResult.error) console.error('Global purchases search failed:', purchaseResult.error);
        if (salesResult.error) console.error('Global sales search failed:', salesResult.error);

        if (autoJumpTermRef.current !== term) {
          autoJumpTermRef.current = term;
          const relevant = historyTab === 'income' ? mappedSales : mappedPurchases;
          const counts = new Map<string, { y: number; m: number; n: number }>();
          for (const r of relevant) {
            const ym = extractYearMonth(r.date);
            if (!ym) continue;
            const key = `${ym.year}-${ym.month}`;
            const entry = counts.get(key);
            if (entry) entry.n += 1; else counts.set(key, { y: ym.year, m: ym.month, n: 1 });
          }
          let best: { y: number; m: number; n: number } | null = null;
          counts.forEach((e) => {
            if (!best || e.n > best.n || (e.n === best.n && (e.y > best.y || (e.y === best.y && e.m > best.m)))) best = e;
          });
          if (best) {
            setSelectedMonth(best.m);
            setSelectedYear(best.y);
          }
        }
      } catch (err) {
        if (cancelled) return;
        console.error('Global search failed:', err);
        setSearchingAll(false);
        setGlobalSearchPurchases(null);
        setGlobalSearchSales(null);
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [searchTerm, currentClientId, historyTab, isSearchTab, searchRefreshKey]);

  // Auto-refresh when purchases or sales change in AccountingContext
  useEffect(() => {
    const count = currentClient?.purchases?.length || 0;
    if (prevPurchaseCountRef.current !== undefined && prevPurchaseCountRef.current !== count) {
      setRefreshKey(k => k + 1);
    }
    prevPurchaseCountRef.current = count;
  }, [currentClient?.purchases?.length, selectedMonth, selectedYear]);

  useEffect(() => {
    const count = currentClient?.sales?.length || 0;
    if (prevSaleCountRef.current !== undefined && prevSaleCountRef.current !== count) {
      setRefreshKey(k => k + 1);
    }
    prevSaleCountRef.current = count;
  }, [currentClient?.sales?.length, selectedMonth, selectedYear]);

  // Developer-only (isAdmin) Month & Year Balance Audit + Row-Level Diagnostics
  const devBalanceAudit = useMemo(() => {
    if (!isAdmin || !currentClient) return null;
    return auditClientMonthsAndYears(currentClient, selectedYear, {
      year: selectedYear,
      month: selectedMonth,
      purchases: localHistoryPurchases,
      sales: localHistorySales,
    });
  }, [isAdmin, currentClient, selectedYear, selectedMonth, localHistoryPurchases, localHistorySales]);

  const devPurchaseIssuesById = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!isAdmin || !currentClient) return map;
    const coa = getCoaAccounts(currentClient);
    for (const p of effectivePurchases) {
      const issues = auditPurchaseHistoryRow(p, coa);
      if (issues.length > 0) map.set(String(p.id), issues);
    }
    return map;
  }, [isAdmin, currentClient, effectivePurchases]);

  const devSaleIssuesById = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!isAdmin || !currentClient) return map;
    const coa = getCoaAccounts(currentClient);
    for (const s of effectiveSales) {
      const issues = auditSaleHistoryRow(s, coa);
      if (issues.length > 0) map.set(String(s.id), issues);
    }
    return map;
  }, [isAdmin, currentClient, effectiveSales]);

  if (!currentClient) return null;

  const TabConfig: Record<HistoryTab, { label: string; shortLabel: string; icon: typeof ShoppingCart; color: string; bg: string }> = {
    expenses: { label: 'Expense History', shortLabel: 'Expense History', icon: ShoppingCart, color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/30' },
    income: { label: 'Income History', shortLabel: 'Income History', icon: Receipt, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-950/30' },
    slp: { label: 'Summary List of Purchases (SLP)', shortLabel: 'BIR SLP (Purchases)', icon: FolderClock, color: 'text-cyan-600 dark:text-cyan-400', bg: 'bg-cyan-50 dark:bg-cyan-950/30' },
    sls: { label: 'Summary List of Sales (SLS)', shortLabel: 'BIR SLS (Sales)', icon: FolderClock, color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-50 dark:bg-blue-950/30' }
  };

  const activeConfig = TabConfig[activeTab] || TabConfig.expenses;

  const resolveCoaAccountId = (title?: string): string | undefined => {
    const target = String(title || '').trim().toLowerCase();
    if (!target) return undefined;
    const coa = getCoaAccounts(currentClient);
    return coa.find(a => String(a.name || '').trim().toLowerCase() === target)?.id;
  };

  const requestDeleteExpense = (p: any) => {
    if (!canPurchaseAction('delete')) { showToast('You do not have permission to delete purchases.'); return; }
    setConfirmDelete({
      type: 'expense',
      id: p.id,
      label: `${p.supplierName || 'Unnamed Supplier'}${p.invoiceNo ? ` · Inv #${p.invoiceNo}` : ''}${p.date ? ` (${p.date})` : ''}`,
      amount: computeSlpBreakdown(p).grossTotal,
    });
  };

  const requestDeleteIncome = (s: any) => {
    if (!canSalesAction('delete')) { showToast('You do not have permission to delete sales.'); return; }
    setConfirmDelete({
      type: 'income',
      id: s.id,
      label: `${s.buyerName || s.customerName || 'Unnamed Customer'}${s.ref ? ` · Inv #${s.ref}` : ''}${s.date ? ` (${s.date})` : ''}`,
      amount: Number(s.amount || 0),
    });
  };

  const executeConfirmedDelete = async () => {
    if (!confirmDelete || !currentClientId || deletingRecord) return;
    setDeletingRecord(true);
    try {
      if (confirmDelete.type === 'expense') {
        await deletePurchase(String(confirmDelete.id));
        setLocalHistoryPurchases(prev => prev.filter(p => String(p.id) !== String(confirmDelete.id)));
        setGlobalSearchPurchases(prev => prev ? prev.filter(p => String(p.id) !== String(confirmDelete.id)) : prev);
        setSelectedPurchaseIds(prev => {
          const next = new Set(prev);
          next.delete(String(confirmDelete.id));
          return next;
        });
        showToast('Expense deleted');
      } else {
        await deleteSale(String(confirmDelete.id));
        setLocalHistorySales(prev => prev.filter(s => String(s.id) !== String(confirmDelete.id)));
        setGlobalSearchSales(prev => prev ? prev.filter(s => String(s.id) !== String(confirmDelete.id)) : prev);
        showToast('Income deleted');
      }
      setConfirmDelete(null);
    } catch (error) {
      console.error(error);
      showToast(confirmDelete.type === 'expense' ? 'Unable to delete expense' : 'Unable to delete income');
    } finally {
      setDeletingRecord(false);
    }
  };

  const handleEditExpense = (purchase: typeof purchases[number]) => {
    if (!canPurchaseAction('edit')) { showToast('You do not have permission to edit purchases.'); return; }
    // Prefer explicit `entrySource` saved by Purchases.tsx; fall back to heuristic only for legacy rows.
    const explicitSource = String(purchase.entrySource || '').toLowerCase();
    const isOther =
      explicitSource === 'other-payments' ||
      (!explicitSource && !purchase.invoiceNo && !purchase.supplierTin && Number(purchase.inputTax || 0) === 0);
    setEditPurchaseMode(isOther ? 'other-payments' : 'invoiced');
    setEditingPurchase(purchase);
  };

  const handlePurchaseUpdated = () => {
    setEditingPurchase(null);
    setRefreshKey(k => k + 1);
    setSearchRefreshKey(k => k + 1);
  };

  const handleSaleUpdated = () => {
    setEditingSale(null);
    setRefreshKey(k => k + 1);
    setSearchRefreshKey(k => k + 1);
  };
  const handleEditSale = (s: any) => setEditingSale(s);

  const handleSaveAccountTitle = async (id: string | number, rawValue: string) => {
    if (!canPurchaseAction('edit')) { showToast('You do not have permission to edit purchases.'); return; }
    if (cancelEditRef.current) { cancelEditRef.current = false; return; }
    const trimmed = rawValue.trim();
    const idKey = String(id);
    setEditingAccountId(null);
    const purchase = effectivePurchases.find(p => String(p.id) === idKey);
    if (!purchase) return;
    if (trimmed === (purchase.accountTitle || '')) return;
    const matchedAccountId = resolveCoaAccountId(trimmed);
    setSavingAccountId(idKey);
    try {
      await savePurchase(idKey, {
        ...purchase,
        accountTitle: trimmed || undefined,
        accountId: matchedAccountId,
        _clearSplit: true,
      });
    } catch (error) {
      setSavingAccountId(null);
      console.error('Account title update failed:', error);
      showToast('Unable to update account title');
      return;
    }
    setSavingAccountId(null);
    const patchRow = (p: any) => {
      if (String(p.id) !== idKey) return p;
      const next = { ...p, accountTitle: trimmed || undefined, accountId: matchedAccountId };
      delete next.paymentEntries;
      delete next.otherPaymentEntries;
      return next;
    };
    setLocalHistoryPurchases(prev => prev.map(patchRow));
    setGlobalSearchPurchases(prev => prev ? prev.map(patchRow) : prev);
    showToast(trimmed ? `Account title updated to “${trimmed}”` : 'Account title cleared');
  };

  const startEditingAccountTitle = (purchase: any) => {
    setEditingAccountId(String(purchase.id));
    setAccountDraft(purchase.accountTitle || '');
  };

  const purchases = effectivePurchases;
  const sales = effectiveSales;

  const isAdvanceSaleRow = (s: any) => {
    const vt = String(s?.vatType || '').toLowerCase();
    const inc = String(s?.incomeType || '');
    return vt.includes('advance') || (Number(s?.outputTax || 0) === 0 && /advance|reimburs|due from client/i.test(inc));
  };

  // Exclude client Advance reimbursement lines (SSS, HDMF, PhilHealth, BIR) from BIR SLS.
  const slsSales = sales.filter(s => !isAdvanceSaleRow(s));

  const filteredPurchases = purchases.filter(p => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    const split = getAccountSplit(p);
    return (
      String(p.supplierName || '').toLowerCase().includes(q) ||
      String(p.supplierTin || '').toLowerCase().includes(q) ||
      String(p.invoiceNo || p.referenceNo || '').toLowerCase().includes(q) ||
      String(p.accountTitle || '').toLowerCase().includes(q) ||
      String(p.transactionDetails || '').toLowerCase().includes(q) ||
      String(p.checkNumber || '').toLowerCase().includes(q) ||
      String(p.bankName || '').toLowerCase().includes(q) ||
      String(p.paymentMethod || '').toLowerCase().includes(q) ||
      Boolean(split && split.some(s => s.accountTitle.toLowerCase().includes(q)))
    );
  });

  const filteredSales = sales.filter(s => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    const customer = String(s.buyerName || s.customerName || '').toLowerCase();
    const tin = String(s.buyerTin || '').toLowerCase();
    const ref = String(s.ref || '').toLowerCase();
    const inv = String(s.invoiceNo || '').toLowerCase();
    const inc = String(s.incomeType || '').toLowerCase();
    const note = String(s.desc || s.description || '').toLowerCase();
    return (
      customer.includes(q) ||
      tin.includes(q) ||
      ref.includes(q) ||
      inv.includes(q) ||
      inc.includes(q) ||
      note.includes(q)
    );
  });

  const filteredSlpPurchases = purchases.filter(p => {
    const q = slpSlsSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      String(p.supplierName || '').toLowerCase().includes(q) ||
      String(p.supplierTin || '').toLowerCase().includes(q) ||
      String(p.supplierAddress || '').toLowerCase().includes(q) ||
      String(p.invoiceNo || '').toLowerCase().includes(q)
    );
  });

  const filteredSlsSales = slsSales.filter(s => {
    const q = slpSlsSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      String(s.buyerName || s.customerName || '').toLowerCase().includes(q) ||
      String(s.buyerTin || '').toLowerCase().includes(q) ||
      String(s.buyerAddress || s.customerAddress || '').toLowerCase().includes(q) ||
      String(s.ref || '').toLowerCase().includes(q)
    );
  });

  // ---- Bulk Account Title reassignment helpers ----
  const toggleSelectPurchase = (id: string | number) => {
    const key = String(id);
    setSelectedPurchaseIds(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const allFilteredSelected = filteredPurchases.length > 0 && filteredPurchases.every(p => selectedPurchaseIds.has(String(p.id)));
  const toggleSelectAllFiltered = () => {
    setSelectedPurchaseIds(prev => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredPurchases.forEach(p => next.delete(String(p.id)));
      } else {
        filteredPurchases.forEach(p => next.add(String(p.id)));
      }
      return next;
    });
  };
  const clearBulkSelection = () => { setSelectedPurchaseIds(new Set()); setBulkAccountTitle(''); };
  const handleBulkSetAccountTitle = async () => {
    if (selectedPurchaseIds.size === 0 || bulkSaving) return;
    const trimmed = bulkAccountTitle.trim();
    const matchedAccountId = resolveCoaAccountId(trimmed);
    const targetIds = new Set([...selectedPurchaseIds]);
    const idValues = effectivePurchases.filter(p => targetIds.has(String(p.id))).map(p => p.id);
    if (idValues.length === 0) { clearBulkSelection(); return; }
    setBulkSaving(true);
    try {
      const selectedPurchases = effectivePurchases.filter(p => targetIds.has(String(p.id)));
      await Promise.all(
        selectedPurchases.map(p =>
          savePurchase(String(p.id), {
            ...p,
            accountTitle: trimmed || undefined,
            accountId: matchedAccountId,
            _clearSplit: true,
          })
        )
      );
    } catch (error) {
      setBulkSaving(false);
      console.error('Bulk account title update failed:', error);
      showToast('Unable to update selected expenses');
      return;
    }
    setBulkSaving(false);
    const patchBulk = (p: any) => {
      if (!targetIds.has(String(p.id))) return p;
      const next = { ...p, accountTitle: trimmed || undefined, accountId: matchedAccountId };
      delete next.paymentEntries;
      delete next.otherPaymentEntries;
      return next;
    };
    setLocalHistoryPurchases(prev => prev.map(patchBulk));
    setGlobalSearchPurchases(prev => prev ? prev.map(patchBulk) : prev);
    showToast(`Updated ${idValues.length} expense${idValues.length === 1 ? '' : 's'} to “${trimmed || '(no account title)'}”`);
    clearBulkSelection();
  };

  // Canonical VAT / Exempt / Zero-Rated / Advance breakdown for Income History & SLS.
  // Prevents VAT Exempt, Zero-Rated, and Client Advance rows from appearing under
  // taxable `Net of VAT` or double-counting when `exemptAmount`/`zeroRatedAmount` is also saved.
  const getSaleVatBreakdown = (s: typeof sales[number]) => {
    const vt = String(s?.vatType || '').toLowerCase().trim();
    const isAdvance = isAdvanceSaleRow(s);
    const isExempt = !isAdvance && (vt.includes('exempt') || vt === 'non-vat' || vt === 'nonvat');
    const isZeroRated = !isAdvance && !isExempt && (vt.includes('zero') || vt === '0-rated');
    const hasVatBreakdown = s?.outputTax !== undefined && s?.netOfVat !== undefined;
    const rawAmount = Number(s?.amount || 0);
    const rawOutputTax = hasVatBreakdown ? Number(s.outputTax || 0) : (isExempt || isZeroRated || isAdvance ? 0 : rawAmount * 0.12);
    const grossTotal = hasVatBreakdown ? rawAmount : rawAmount + rawOutputTax;
    const explicitExempt = Number(s?.exemptAmount || 0);
    const explicitZero = Number(s?.zeroRatedAmount || 0);

    const exemptVal = isExempt ? (explicitExempt !== 0 ? explicitExempt : grossTotal) : explicitExempt;
    const zeroRatedVal = isZeroRated ? (explicitZero !== 0 ? explicitZero : grossTotal) : explicitZero;
    const advanceVal = isAdvance ? grossTotal : 0;
    const outputTax = isExempt || isZeroRated || isAdvance ? 0 : rawOutputTax;
    const vatableNet =
      isExempt || isZeroRated || isAdvance
        ? 0
        : hasVatBreakdown
        ? Number(s.netOfVat || 0)
        : rawAmount;
    const netRevenue = isAdvance ? 0 : vatableNet + exemptVal + zeroRatedVal;
    const grossTaxable = isExempt || isZeroRated || isAdvance ? 0 : vatableNet + outputTax;

    return {
      grossTotal,
      netOfVat: vatableNet,
      vatableNet,
      outputTax,
      exemptVal,
      zeroRatedVal,
      advanceVal,
      netRevenue,
      grossTaxable,
      isExempt,
      isZeroRated,
      isAdvance,
    };
  };

  const detectCorporateRegisteredName = (partyName?: string): string => {
    const n = String(partyName || '').trim();
    if (!n) return '';
    return /\b(inc\.?|corp\.?|corporation|company|co\.|ltd\.?|opc|llc|assoc|bank|telecom|meralco|pldt|globe|converge|water)\b/i.test(n) ? n : '';
  };

  const formatBirTaxMonthDate = (rawDate?: string): string => {
    const ym = extractYearMonth(rawDate);
    const y = ym?.year ?? selectedYear;
    const m = ym?.month ?? selectedMonth;
    const lastDay = new Date(y, m, 0).getDate();
    return `${String(m).padStart(2, '0')}/${String(lastDay).padStart(2, '0')}/${y}`;
  };

  const handleExportIncome = (format: 'xlsx' | 'csv') => {
    if (!requirePaidForExport()) return;
    if (!canHistoryAction('export')) { showToast('You do not have permission to export history.'); return; }
    if (!filteredSales.length) {
      showToast(`No income records to export for ${targetFormatted}.`);
      setShowIncomeExport(false);
      return;
    }

    const headers = [
      'Date',
      'Invoice / Ref #',
      'Customer Name',
      'Customer TIN',
      'Customer Address',
      'Payment Type',
      'VAT Type',
      'Income Type',
      'Gross Amount',
      'Taxable Net of VAT',
      'Output Tax (12%)',
      'Exempt Sales',
      'Zero-Rated Sales',
      'Client Advances',
      'Creditable WHT',
      'ATC Code',
      'Description',
    ];
    const rows = [
      headers,
      ...filteredSales.map(s => {
        const b = getSaleVatBreakdown(s);
        return [
          s.date || '',
          s.ref || s.invoiceNo || '',
          s.buyerName || s.customerName || '',
          s.buyerTin ? formatTIN(s.buyerTin) : '',
          s.buyerAddress || s.customerAddress || '',
          s.paymentType || '',
          s.vatType || '',
          s.incomeType || '',
          b.grossTotal,
          b.vatableNet,
          b.outputTax,
          b.exemptVal,
          b.zeroRatedVal,
          b.advanceVal,
          Number(s.whtAmount || 0),
          s.atcCode || '',
          s.desc || s.description || '',
        ];
      }),
    ];
    const filenameBase = `Income_History_${targetFormatted.replace(/\s+/g, '_')}`;
    if (format === 'csv') {
      generateCSV(`${filenameBase}.csv`, rows);
    } else {
      const workbook = XLSX.utils.book_new();
      const worksheet = XLSX.utils.aoa_to_sheet(rows);
      worksheet['!cols'] = headers.map(h => ({ wch: Math.max(h.length + 3, 15) }));
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Income History');
      XLSX.writeFile(workbook, `${filenameBase}.xlsx`);
    }
    setShowIncomeExport(false);
    showToast(`Income History exported to ${format.toUpperCase()}.`);
  };

  const handleExportSLP = (format: 'xlsx' | 'csv' = 'xlsx') => {
    if (!requirePaidForExport()) return;
    if (!canPurchaseJournalAction('export')) { showToast('You do not have permission to export the Purchase Journal.'); return; }
    if (!filteredSlpPurchases.length || !currentClient) return;

    const headerRows = [
      ['PURCHASE TRANSACTION'],
      ['RECONCILIATION OF LISTING FOR ENFORCEMENT'],
      [''],
      [`TIN : ${currentClient.tin ? formatTIN(currentClient.tin) : ''}`],
      [`OWNER'S NAME : ${currentClient.registeredName || currentClient.proprietor || currentClient.name}`],
      [`OWNER'S TRADE NAME : ${currentClient.tradeName || currentClient.name}`],
      [`OWNER'S ADDRESS : ${currentClient.address || ''}`],
      [''],
      [
        '(1) TAXABLE MONTH',
        '(2) TAXPAYER IDENTIFICATION NUMBER',
        '(3) REGISTERED NAME',
        '(4) NAME OF SUPPLIER (Last Name, First Name, Middle Name)',
        "(5) SUPPLIER'S ADDRESS",
        '(6) AMOUNT OF GROSS PURCHASE',
        '(7) AMOUNT OF EXEMPT PURCHASE',
        '(8) AMOUNT OF ZERO-RATED PURCHASE',
        '(9) AMOUNT OF TAXABLE PURCHASE',
        '(10) AMOUNT OF INPUT TAX',
        '(11) AMOUNT OF GROSS TAXABLE PURCHASE'
      ]
    ];

    const dataRows = filteredSlpPurchases.map(p => {
      const { exemptVal, zeroRatedVal, taxableVal, inputTaxVal, grossTotal, grossTaxable } = computeSlpBreakdown(p);
      const regName = detectCorporateRegisteredName(p.supplierName);
      return [
        formatBirTaxMonthDate(p.date),
        p.supplierTin ? formatTIN(p.supplierTin) : '',
        regName,
        regName ? '' : (p.supplierName || ''),
        p.supplierAddress || '',
        grossTotal,
        exemptVal,
        zeroRatedVal,
        taxableVal,
        inputTaxVal,
        grossTaxable
      ];
    });

    const totalRow = [
      'Grand Total :', '', '', '', '',
      filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).grossTotal, 0),
      filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).exemptVal, 0),
      filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).zeroRatedVal, 0),
      filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).taxableVal, 0),
      filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).inputTaxVal, 0),
      filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).grossTaxable, 0)
    ];

    const finalData = [...headerRows, ...dataRows, totalRow, [''], ['END OF REPORT']];
    const filenameBase = `SLP_${targetFormatted.replace(/\s+/g, '_')}`;
    if (format === 'csv') {
      generateCSV(`${filenameBase}.csv`, finalData);
      showToast('SLP exported to CSV.');
      return;
    }

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet(finalData);
    worksheet['!cols'] = [
      { wch: 15 }, { wch: 20 }, { wch: 32 }, { wch: 36 }, { wch: 40 },
      { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 },
      { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(workbook, worksheet, 'SLP');
    XLSX.writeFile(workbook, `${filenameBase}.xlsx`);
    showToast('SLP exported to XLSX.');
  };

  const handleExportSLS = (format: 'xlsx' | 'csv' = 'xlsx') => {
    if (!requirePaidForExport()) return;
    if (!canSalesJournalAction('export')) { showToast('You do not have permission to export the Sales Journal.'); return; }
    if (!filteredSlsSales.length || !currentClient) return;

    const headerRows = [
      ['SALES TRANSACTION'],
      ['RECONCILIATION OF LISTING FOR ENFORCEMENT'],
      [''],
      [`TIN : ${currentClient.tin ? formatTIN(currentClient.tin) : ''}`],
      [`OWNER'S NAME : ${currentClient.registeredName || currentClient.proprietor || currentClient.name}`],
      [`OWNER'S TRADE NAME : ${currentClient.tradeName || currentClient.name}`],
      [`OWNER'S ADDRESS : ${currentClient.address || ''}`],
      [''],
      [
        '(1) TAXABLE MONTH',
        '(2) TAXPAYER IDENTIFICATION NUMBER',
        '(3) REGISTERED NAME',
        '(4) NAME OF CUSTOMER',
        '(5) CUSTOMER ADDRESS',
        '(6) AMOUNT OF GROSS SALES',
        '(7) AMOUNT OF EXEMPT SALES',
        '(8) AMOUNT OF ZERO-RATED SALES',
        '(9) AMOUNT OF TAXABLE SALES',
        '(10) AMOUNT OF OUTPUT TAX',
        '(11) AMOUNT OF GROSS TAXABLE SALES'
      ]
    ];

    const dataRows = filteredSlsSales.map(s => {
      const b = getSaleVatBreakdown(s);
      const custName = s.buyerName || s.customerName || '';
      const regName = detectCorporateRegisteredName(custName);
      return [
        formatBirTaxMonthDate(s.date),
        s.buyerTin ? formatTIN(s.buyerTin) : '',
        regName,
        regName ? '' : custName,
        s.buyerAddress || s.customerAddress || '',
        b.grossTotal,
        b.exemptVal,
        b.zeroRatedVal,
        b.vatableNet,
        b.outputTax,
        b.grossTaxable
      ];
    });

    const totalRow = [
      'Grand Total :', '', '', '', '',
      filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).grossTotal, 0),
      filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).exemptVal, 0),
      filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).zeroRatedVal, 0),
      filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).vatableNet, 0),
      filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).outputTax, 0),
      filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).grossTaxable, 0)
    ];

    const finalData = [...headerRows, ...dataRows, totalRow, [''], ['END OF REPORT']];
    const filenameBase = `SLS_${targetFormatted.replace(/\s+/g, '_')}`;
    if (format === 'csv') {
      generateCSV(`${filenameBase}.csv`, finalData);
      showToast('SLS exported to CSV.');
      return;
    }

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet(finalData);
    worksheet['!cols'] = [
      { wch: 15 }, { wch: 20 }, { wch: 32 }, { wch: 36 }, { wch: 40 },
      { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(workbook, worksheet, 'SLS');
    XLSX.writeFile(workbook, `${filenameBase}.xlsx`);
    showToast('SLS exported to XLSX.');
  };

  if (!canHistoryView && !canPurchaseJournalAction('view') && !canSalesJournalAction('view')) {
    return <div className="p-8 text-center text-sm text-slate-500">You do not have permission to view history.</div>;
  }

  const fmtPesoAbs = (n: number) =>
    `₱${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtPesoSigned = (n: number) => (n < -0.004 ? `-${fmtPesoAbs(n)}` : fmtPesoAbs(n));

  const devSelectedMonthAudit = devBalanceAudit?.monthsForSelectedYear[selectedMonth - 1] ?? null;
  const devSelectedYearAudit = devBalanceAudit?.selectedYearSummary ?? null;
  const devStatusMark = (st: string | undefined) =>
    st === 'balanced' ? '✓ ' : st === 'unbalanced' || st === 'suspense' ? '⚠ ' : '';

  const visibleTabs = (['expenses', 'income'] as HistoryTab[]).filter(canViewHistoryTab);
  const periodExpenseNetTotal = purchases.reduce((sum, p) => sum + computeSlpBreakdown(p).netBase, 0);
  const periodIncomeGrossReceipts = slsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).grossTotal, 0);
  const periodClientAdvances = sales.reduce((sum, s) => sum + getSaleVatBreakdown(s).advanceVal, 0);
  const periodSlpInputVat = filteredSlpPurchases.reduce((sum, p) => sum + computeSlpBreakdown(p).inputTaxVal, 0);
  const periodSlsOutputVat = filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).outputTax, 0);

  return (
    <div className={cn('w-full flex flex-col', activeTab === 'expenses' && selectedPurchaseIds.size > 0 && 'pb-24')}>
      <PageHeader
        title={activeConfig.label}
        icon={<activeConfig.icon className={cn('w-5 h-5', activeConfig.color)} />}
        actions={activeTab === 'expenses' ? (
          <div className="flex items-center gap-3 bg-amber-50 dark:bg-amber-900/20 px-4 py-2 rounded-xl border border-amber-100 dark:border-amber-800/50 whitespace-nowrap">
            <span className="text-[10px] uppercase font-bold text-amber-600 dark:text-amber-400">Period Net Expenses</span>
            <span className="text-lg font-black font-mono tabular-nums text-amber-700 dark:text-amber-300">
              ₱{periodExpenseNetTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        ) : activeTab === 'income' ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-3 bg-emerald-50 dark:bg-emerald-900/20 px-4 py-2 rounded-xl border border-emerald-100 dark:border-emerald-800/50 whitespace-nowrap">
              <span className="text-[10px] uppercase font-bold text-emerald-600 dark:text-emerald-400">Gross Fee/Sales Receipts</span>
              <span className="text-lg font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                ₱{periodIncomeGrossReceipts.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
            {periodClientAdvances > 0 && (
              <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                <span className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">Client Advances</span>
                <span className="text-sm font-bold font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  ₱{periodClientAdvances.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            )}
          </div>
        ) : activeTab === 'slp' ? (
          <div className="flex items-center gap-3 bg-cyan-50 dark:bg-cyan-950/30 px-4 py-2 rounded-xl border border-cyan-200 dark:border-cyan-800/60 whitespace-nowrap">
            <span className="text-[10px] uppercase font-bold text-cyan-700 dark:text-cyan-300">Period Input VAT</span>
            <span className="text-lg font-black font-mono tabular-nums text-cyan-800 dark:text-cyan-200">
              ₱{periodSlpInputVat.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-3 bg-blue-50 dark:bg-blue-950/30 px-4 py-2 rounded-xl border border-blue-200 dark:border-blue-800/60 whitespace-nowrap">
            <span className="text-[10px] uppercase font-bold text-blue-700 dark:text-blue-300">Period Output VAT</span>
            <span className="text-lg font-black font-mono tabular-nums text-blue-800 dark:text-blue-200">
              ₱{periodSlsOutputVat.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        )}
      />

      {/* In-Page Section Switcher (Expense History / Income History) */}
      {visibleTabs.length > 1 && (
        <div className="px-4 pt-2.5 pb-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 flex flex-wrap items-center gap-1.5">
          {visibleTabs.map((tabKey) => {
            const cfg = TabConfig[tabKey];
            const Icon = cfg.icon;
            const isSelected = activeTab === tabKey;
            const countBadge =
              tabKey === 'expenses'
                ? purchases.length
                : tabKey === 'income'
                ? sales.length
                : tabKey === 'slp'
                ? purchases.length
                : slsSales.length;
            return (
              <button
                key={tabKey}
                type="button"
                onClick={() => setActiveTab(tabKey)}
                className={cn(
                  'inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer',
                  isSelected
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 shadow-xs'
                    : 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                <Icon className={cn('w-3.5 h-3.5', isSelected ? 'text-current' : cfg.color)} />
                <span>{cfg.shortLabel}</span>
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums',
                    isSelected
                      ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900'
                      : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                  )}
                >
                  {countBadge}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* DEVELOPER-ONLY (isAdmin) Month & Year Double-Entry Balance Inspector */}
      {isAdmin && devBalanceAudit && devSelectedMonthAudit && devSelectedYearAudit && (
        <section className="mx-0 mb-2 border-b border-slate-200 dark:border-slate-800 bg-slate-900/[0.02] dark:bg-slate-950/60 px-4 py-3 space-y-2.5">
          {/* Top summary bar: Dev badge + Active Month Balance + Active Year Balance + Expand toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-slate-900 text-amber-300 dark:bg-slate-800 dark:text-amber-300 border border-slate-700">
                <ShieldCheck className="w-3 h-3" /> Dev Balance Check
              </span>

              {/* Selected Month Status Pill */}
              <button
                type="button"
                onClick={() => setShowDevBalanceDetails(v => !v)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer',
                  devSelectedMonthAudit.status === 'balanced'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : devSelectedMonthAudit.status === 'unbalanced'
                    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                    : devSelectedMonthAudit.status === 'suspense'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                )}
              >
                {devSelectedMonthAudit.status === 'balanced' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : devSelectedMonthAudit.status === 'empty' ? (
                  <Scale className="w-3.5 h-3.5 shrink-0 opacity-60" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {MONTHS[selectedMonth - 1]} {selectedYear}:{' '}
                  {devSelectedMonthAudit.status === 'balanced'
                    ? `Balanced (${fmtPesoAbs(devSelectedMonthAudit.coaDebit)})`
                    : devSelectedMonthAudit.status === 'unbalanced'
                    ? `Unbalanced (Diff ${fmtPesoSigned(devSelectedMonthAudit.coaDiff)})`
                    : devSelectedMonthAudit.status === 'suspense'
                    ? `Needs Mapping (${devSelectedMonthAudit.suspenseEntries.length} suspense · ${devSelectedMonthAudit.rowIssueCount} row issue${devSelectedMonthAudit.rowIssueCount === 1 ? '' : 's'})`
                    : 'No Entries'}
                </span>
              </button>

              {/* Selected Year Status Pill */}
              <button
                type="button"
                onClick={() => setShowDevBalanceDetails(v => !v)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer',
                  devSelectedYearAudit.status === 'balanced'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : devSelectedYearAudit.status === 'unbalanced'
                    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                    : devSelectedYearAudit.status === 'suspense'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                )}
              >
                {devSelectedYearAudit.status === 'balanced' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : devSelectedYearAudit.status === 'empty' ? (
                  <Scale className="w-3.5 h-3.5 shrink-0 opacity-60" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  FY {selectedYear}:{' '}
                  {devSelectedYearAudit.status === 'balanced'
                    ? `Balanced (${devSelectedYearAudit.activeMonths.length}/12 active mos)`
                    : devSelectedYearAudit.status === 'unbalanced'
                    ? `Out of Balance (Diff ${fmtPesoSigned(Math.abs(devSelectedYearAudit.coaDiff) >= 0.01 ? devSelectedYearAudit.coaDiff : devSelectedYearAudit.endingTrialBalanceNet)})`
                    : devSelectedYearAudit.status === 'suspense'
                    ? `${devSelectedYearAudit.unbalancedMonths.length} mo(s) w/ Suspense or Row Issues`
                    : 'No Activity'}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {/* Quick Year Switcher Chips */}
              <div className="hidden md:flex items-center gap-1">
                {devBalanceAudit.availableYears
                  .filter(y => y === selectedYear || (devBalanceAudit.yearsByNumber[y]?.status && devBalanceAudit.yearsByNumber[y].status !== 'empty'))
                  .map(y => {
                    const ys = devBalanceAudit.yearsByNumber[y];
                    const isSel = y === selectedYear;
                    return (
                      <button
                        key={y}
                        type="button"
                        onClick={() => setSelectedYear(y)}
                        title={`Switch to ${y} (${ys?.status || 'empty'})`}
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[11px] font-mono font-bold border transition-colors cursor-pointer',
                          isSel
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                            : ys?.status === 'balanced'
                            ? 'bg-emerald-50/70 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800'
                            : ys?.status === 'unbalanced' || ys?.status === 'suspense'
                            ? 'bg-rose-50/70 text-rose-700 border-rose-200 dark:bg-rose-950/30 dark:text-rose-300 dark:border-rose-800'
                            : 'bg-white text-slate-500 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-700'
                        )}
                      >
                        {devStatusMark(ys?.status)}{y}
                      </button>
                    );
                  })}
              </div>

              <button
                type="button"
                onClick={() => setShowDevBalanceDetails(v => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {showDevBalanceDetails ? 'Hide Diagnostics' : 'Inspect Tie-Out'}
                {showDevBalanceDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* 12-Month Interactive Balance Strip (Jan - Dec of selectedYear) */}
          <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-1.5">
            {devBalanceAudit.monthsForSelectedYear.map((mb) => {
              const isSelected = mb.month === selectedMonth;
              const shortMonth = MONTHS[mb.month - 1].slice(0, 3);
              return (
                <button
                  key={mb.periodKey}
                  type="button"
                  onClick={() => setSelectedMonth(mb.month)}
                  title={`${MONTHS[mb.month - 1]} ${selectedYear} — Dr ${fmtPesoAbs(mb.coaDebit)} | Cr ${fmtPesoAbs(mb.coaCredit)}${mb.suspenseEntries.length ? ` | ${mb.suspenseEntries.length} Suspense` : ''}`}
                  className={cn(
                    'px-2 py-1.5 rounded-lg border text-left transition-all cursor-pointer',
                    isSelected && 'ring-2 ring-blue-500/60',
                    mb.status === 'balanced'
                      ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/80'
                      : mb.status === 'unbalanced'
                      ? 'bg-rose-50/90 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800'
                      : mb.status === 'suspense'
                      ? 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800'
                      : 'bg-white/80 dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-800 opacity-70 hover:opacity-100'
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={cn('text-[11px] font-extrabold', isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-slate-800 dark:text-slate-200')}>
                      {shortMonth}
                    </span>
                    <span
                      className={cn(
                        'text-[9px] font-black uppercase px-1 rounded',
                        mb.status === 'balanced'
                          ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-900/50'
                          : mb.status === 'unbalanced'
                          ? 'text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-900/50'
                          : mb.status === 'suspense'
                          ? 'text-amber-800 dark:text-amber-300 bg-amber-100 dark:bg-amber-900/50'
                          : 'text-slate-400 dark:text-slate-500'
                      )}
                    >
                      {mb.status === 'balanced'
                        ? 'OK'
                        : mb.status === 'unbalanced'
                        ? 'DIFF'
                        : mb.status === 'suspense'
                        ? 'SUSP'
                        : '—'}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono tabular-nums truncate text-slate-500 dark:text-slate-400 mt-0.5">
                    {mb.status === 'empty'
                      ? '₱0.00'
                      : mb.status === 'unbalanced'
                      ? fmtPesoSigned(mb.coaDiff)
                      : fmtPesoAbs(mb.coaDebit)}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Expandable Detailed Diagnostic Tie-Out */}
          {showDevBalanceDetails && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
              {/* Month Tie-Out Card */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                  <span className="font-extrabold text-slate-800 dark:text-slate-100">
                    Month Tie-Out — {MONTHS[selectedMonth - 1]} {selectedYear}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => navigateToPage('trialbalance')}
                      className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Trial Balance →
                    </button>
                    <span className="text-slate-300 dark:text-slate-700">|</span>
                    <button
                      type="button"
                      onClick={() => navigateToPage('ledger')}
                      className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      General Ledger →
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">COA Debits</div>
                    <div className="font-bold text-slate-800 dark:text-slate-100">{fmtPesoAbs(devSelectedMonthAudit.coaDebit)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">COA Credits</div>
                    <div className="font-bold text-slate-800 dark:text-slate-100">{fmtPesoAbs(devSelectedMonthAudit.coaCredit)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">Dr − Cr Diff</div>
                    <div className={cn('font-black', Math.abs(devSelectedMonthAudit.coaDiff) < 0.01 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                      {fmtPesoSigned(devSelectedMonthAudit.coaDiff)}
                    </div>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px]">
                  {(
                    [
                      { key: 'expenses', label: 'Expense / Purchase Postings' },
                      { key: 'income', label: 'Income / Sales Postings' },
                      { key: 'journals', label: 'Journal Vouchers & Manual GL' },
                    ] as const
                  ).map((row) => {
                    const src = devSelectedMonthAudit.bySource[row.key];
                    return (
                      <div key={row.key} className="py-1 flex items-center justify-between gap-2">
                        <span className="text-slate-600 dark:text-slate-300">{row.label} ({src.count})</span>
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                          Dr {fmtPesoAbs(src.debit)} · Cr {fmtPesoAbs(src.credit)}
                          {Math.abs(src.diff) >= 0.01 && (
                            <span className="ml-1.5 font-bold text-rose-600 dark:text-rose-400">
                              (Δ {fmtPesoSigned(src.diff)})
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {devSelectedMonthAudit.suspenseEntries.length > 0 && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-2 space-y-1">
                    <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                      Unmapped / Suspense Legs in {MONTHS[selectedMonth - 1]} ({devSelectedMonthAudit.suspenseEntries.length}):
                    </div>
                    <div className="max-h-28 overflow-y-auto space-y-1 text-[10px] font-mono">
                      {devSelectedMonthAudit.suspenseEntries.map((se) => (
                        <div key={se.id} className="flex items-center justify-between gap-2 text-amber-900 dark:text-amber-200">
                          <span className="truncate">{se.date} · {se.source} · {se.particulars || se.ref}</span>
                          <span className="shrink-0 font-bold">
                            {se.debit > 0 ? `Dr ${fmtPesoAbs(se.debit)}` : `Cr ${fmtPesoAbs(se.credit)}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Full Year Tie-Out Card */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                  <span className="font-extrabold text-slate-800 dark:text-slate-100">
                    Full-Year Tie-Out — FY {selectedYear}
                  </span>
                  <button
                    type="button"
                    onClick={() => navigateToPage('coa')}
                    className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Chart of Accounts →
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums">
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">Year COA Dr</div>
                    <div className="font-bold text-slate-800 dark:text-slate-100">{fmtPesoAbs(devSelectedYearAudit.coaDebit)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">Year COA Cr</div>
                    <div className="font-bold text-slate-800 dark:text-slate-100">{fmtPesoAbs(devSelectedYearAudit.coaCredit)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">Opening Net</div>
                    <div className={cn('font-bold', Math.abs(devSelectedYearAudit.openingSignedNet) < 0.01 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')}>
                      {fmtPesoSigned(devSelectedYearAudit.openingSignedNet)}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[10px] font-sans font-bold uppercase text-slate-400">Ending TB Net</div>
                    <div className={cn('font-black', Math.abs(devSelectedYearAudit.endingTrialBalanceNet) < 0.01 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                      {fmtPesoSigned(devSelectedYearAudit.endingTrialBalanceNet)}
                    </div>
                  </div>
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300 space-y-1 pt-0.5">
                  <div>
                    <strong>Active Months:</strong>{' '}
                    {devSelectedYearAudit.activeMonths.length > 0
                      ? devSelectedYearAudit.activeMonths.map((m) => MONTHS[m - 1].slice(0, 3)).join(', ')
                      : 'None'}
                  </div>
                  <div>
                    <strong>Months Needing Attention:</strong>{' '}
                    {devSelectedYearAudit.unbalancedMonths.length > 0 ? (
                      <span className="font-bold text-rose-600 dark:text-rose-400">
                        {devSelectedYearAudit.unbalancedMonths.map((m) => MONTHS[m - 1]).join(', ')}
                      </span>
                    ) : (
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">None — all 12 months clean</span>
                    )}
                  </div>
                  <div>
                    <strong>Year Suspense / Row Anomalies:</strong>{' '}
                    <span className="font-mono">
                      {devSelectedYearAudit.suspenseCount} suspense leg(s) · {devSelectedYearAudit.rowIssueCount} history row warning(s)
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      <div className="flex-1 w-full">
      <div className="flex flex-col">
        {/* Content Area - intentionally borderless; this is the page workspace, not a card/modal. */}
        <div className="overflow-visible">
          {!['slp', 'sls'].includes(activeTab) ? (
            <>
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 bg-slate-50/50 dark:bg-slate-800/30">
                {/* Left group: Section heading + Month/Year selectors + Refresh */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2 whitespace-nowrap text-sm">
                    {activeTab === 'expenses' ? 'Expense Records' : 'Income Records'}
                    <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-200/80 dark:bg-slate-700 px-2 py-0.5 rounded-full">
                      {targetFormatted}
                    </span>
                  </h3>

                  <div className="flex items-center gap-1.5">
                    <select
                      value={selectedMonth}
                      onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
                      className="text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/30 min-w-[105px] text-slate-700 dark:text-slate-200"
                    >
                      {MONTHS.map((m, idx) => {
                        const mb = isAdmin ? devBalanceAudit?.monthsForSelectedYear[idx] : undefined;
                        const prefix = mb ? devStatusMark(mb.status) : '';
                        return (
                          <option key={m} value={idx + 1}>{prefix}{m}</option>
                        );
                      })}
                    </select>
                    <select
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                      className="text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/30 text-slate-700 dark:text-slate-200"
                    >
                      {years.map(y => {
                        const ys = isAdmin ? devBalanceAudit?.yearsByNumber[y] : undefined;
                        const prefix = ys ? devStatusMark(ys.status) : '';
                        return (
                          <option key={y} value={y}>{prefix}{y}</option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      onClick={handleLoadPeriod}
                      title="Force refresh period from database"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold bg-white hover:bg-slate-100 text-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Refresh
                    </button>
                  </div>
                </div>

                {/* Right group: Cross-period Search + Saved Filters + Columns + Export */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 sm:flex-initial sm:w-72 min-w-[200px]">
                    <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      placeholder={activeTab === 'expenses' ? 'Search supplier, TIN, inv #, check #, account…' : 'Search customer, TIN, inv #, or details…'}
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="w-full pl-9 pr-8 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                    />
                    {searchingAll ? (
                      <span className="absolute right-2.5 top-2 inline-block w-4 h-4 border-2 border-blue-300 border-t-blue-600 rounded-full animate-spin" />
                    ) : searchTerm ? (
                      <button type="button" onClick={() => setSearchTerm('')} aria-label="Clear search" className="absolute right-2 top-1.5 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>

                  {/* Saved Filters Popover (with inline save input, no window.prompt) */}
                  <div ref={savedFiltersRef} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setShowSavedFilters(v => !v);
                        setShowExpenseColumns(false);
                        setShowExpenseExport(false);
                        setShowIncomeExport(false);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Bookmark className="w-3.5 h-3.5 text-slate-500" /> Filters
                      {savedFilters.length > 0 && (
                        <span className="px-1.5 rounded-full text-[10px] bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300">
                          {savedFilters.length}
                        </span>
                      )}
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                    {showSavedFilters && (
                      <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 z-[60] w-72 max-w-[calc(100vw-2rem)] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl p-2.5 space-y-2">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={filterNameDraft}
                            onChange={(e) => setFilterNameDraft(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleSaveFilter(); } }}
                            placeholder={`Save "${MONTHS[selectedMonth - 1].slice(0, 3)} ${selectedYear}" preset…`}
                            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                          />
                          <button
                            type="button"
                            onClick={handleSaveFilter}
                            className="px-2.5 py-1.5 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shrink-0 cursor-pointer"
                          >
                            Save
                          </button>
                        </div>
                        <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                          {savedFilters.length === 0 && (
                            <div className="px-2 py-2 text-[11px] text-slate-400">No saved filter presets yet.</div>
                          )}
                          {savedFilters.map(f => (
                            <div
                              key={f.id}
                              onClick={() => handleApplyFilter(f)}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{f.name}</div>
                                {f.search && <div className="text-[10px] text-slate-400 truncate">“{f.search}”</div>}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">{MONTHS[f.month - 1]?.slice(0, 3)} {f.year}</span>
                                <button type="button" onClick={(e) => handleDeleteFilter(f.id, e)} className="p-0.5 text-slate-400 hover:text-rose-500 rounded"><X className="w-3.5 h-3.5" /></button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {activeTab === 'expenses' && (
                    <div ref={expenseColumnsRef} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setShowExpenseColumns(v => !v);
                          setShowExpenseExport(false);
                          setShowSavedFilters(false);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Columns3 className="w-3.5 h-3.5 text-slate-500" /> Columns <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      {showExpenseColumns && (
                        <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 z-[60] w-72 max-w-[calc(100vw-2rem)] max-h-[calc(100vh-180px)] overflow-y-auto overscroll-contain bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl p-3">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Expense History Columns</span>
                            <button type="button" onClick={() => setVisibleExpenseColumns(defaultExpenseColumns)} className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">Reset</button>
                          </div>
                          <div className="grid grid-cols-1 gap-1">
                            {expenseColumnDefinitions.map(col => (
                              <label key={col.key} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer text-xs text-slate-700 dark:text-slate-300">
                                <input type="checkbox" checked={visibleExpenseColumns.includes(col.key)} onChange={() => toggleExpenseColumn(col.key)} className="rounded accent-blue-600" />
                                {col.label}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === 'expenses' && canHistoryAction('export') && (
                    freeTierOnly ? (
                      <button
                        type="button"
                        onClick={() => requirePaidForExport()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
                        title="Upgrade to a paid plan to export CSV/Excel"
                      >
                        <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" /> Export (Paid)
                      </button>
                    ) : (
                    <div ref={expenseExportRef} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setShowExpenseExport(v => !v);
                          setShowExpenseColumns(false);
                          setShowSavedFilters(false);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <FileDown className="w-3.5 h-3.5 text-slate-500" /> Export <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      {showExpenseExport && (
                        <div className="absolute right-0 top-full mt-2 w-48 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-[60] overflow-hidden">
                          <button type="button" onClick={() => handleExportExpenses('xlsx')} className="w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-left cursor-pointer">
                            <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Export to Excel (.xlsx)
                          </button>
                          <button type="button" onClick={() => handleExportExpenses('csv')} className="w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-left cursor-pointer">
                            <FileDown className="w-4 h-4 text-blue-600" /> Export to CSV (.csv)
                          </button>
                        </div>
                      )}
                    </div>
                    )
                  )}

                  {activeTab === 'income' && canHistoryAction('export') && (
                    freeTierOnly ? (
                      <button
                        type="button"
                        onClick={() => requirePaidForExport()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
                        title="Upgrade to a paid plan to export CSV/Excel"
                      >
                        <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" /> Export (Paid)
                      </button>
                    ) : (
                    <div ref={incomeExportRef} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setShowIncomeExport(v => !v);
                          setShowSavedFilters(false);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <FileDown className="w-3.5 h-3.5 text-slate-500" /> Export <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      {showIncomeExport && (
                        <div className="absolute right-0 top-full mt-2 w-48 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-[60] overflow-hidden">
                          <button type="button" onClick={() => handleExportIncome('xlsx')} className="w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-left cursor-pointer">
                            <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Export to Excel (.xlsx)
                          </button>
                          <button type="button" onClick={() => handleExportIncome('csv')} className="w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-left cursor-pointer">
                            <FileDown className="w-4 h-4 text-blue-600" /> Export to CSV (.csv)
                          </button>
                        </div>
                      )}
                    </div>
                    )
                  )}
                </div>
              </div>

              {/* Global-search status bar (timezone-safe period chips + search-preserving cross-tab jump) */}
              {isSearchTab && trimmedSearch && (
                <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 bg-blue-50/70 dark:bg-blue-950/25 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
                  {searchingAll ? (
                    <span className="flex items-center gap-2 font-semibold text-blue-700 dark:text-blue-300">
                      <span className="inline-block w-3 h-3 border-2 border-blue-300 border-t-blue-600 rounded-full animate-spin" />
                      Searching all months and years…
                    </span>
                  ) : globalSearchActive ? (
                    (() => {
                      const matches = activeTab === 'income' ? effectiveSales : effectivePurchases;
                      const otherMatches = activeTab === 'income' ? globalSearchPurchases : globalSearchSales;
                      const otherLabel = activeTab === 'income' ? 'Expense' : 'Income';
                      const byPeriod = new Map<string, { y: number; m: number; n: number }>();
                      for (const r of matches) {
                        const ym = extractYearMonth(r.date);
                        if (!ym) continue;
                        const k = `${ym.year}-${ym.month}`;
                        const e = byPeriod.get(k);
                        if (e) e.n += 1; else byPeriod.set(k, { y: ym.year, m: ym.month, n: 1 });
                      }
                      const periods = [...byPeriod.values()].sort((a, b) => b.n - a.n || b.y - a.y || b.m - a.m);
                      return (
                        <>
                          {matches.length === 0 ? (
                            <span className="font-semibold text-amber-700 dark:text-amber-300">
                              No {activeTab === 'income' ? 'income' : 'expense'} matches found in any period for “{trimmedSearch}”.
                            </span>
                          ) : (
                            <span className="font-semibold text-blue-700 dark:text-blue-300">
                              {matches.length} match{matches.length === 1 ? '' : 'es'} across {periods.length} period{periods.length === 1 ? '' : 's'} — showing all. Period set to {MONTHS[selectedMonth - 1]} {selectedYear}.
                            </span>
                          )}
                          {periods.length > 1 && (
                            <span className="flex flex-wrap items-center gap-1">
                              {periods.map(p => (
                                <button
                                  key={`${p.y}-${p.m}`}
                                  type="button"
                                  onClick={() => { setSelectedMonth(p.m); setSelectedYear(p.y); }}
                                  className={`px-2 py-0.5 rounded-full font-bold border transition-colors cursor-pointer ${selectedMonth === p.m && selectedYear === p.y ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/40'}`}
                                >
                                  {MONTHS[p.m - 1].slice(0, 3)} {p.y} ({p.n})
                                </button>
                              ))}
                            </span>
                          )}
                          {otherMatches && otherMatches.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab(activeTab === 'income' ? 'expenses' : 'income', true)}
                              className="ml-auto px-2.5 py-1 rounded-lg font-bold bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-900/30 cursor-pointer"
                            >
                              {otherMatches.length} in {otherLabel} History →
                            </button>
                          )}
                        </>
                      );
                    })()
                  ) : null}
                </div>
              )}

              {/* Shared suggestion list for inline Account Title editing (referenced by input[list]) */}
              <datalist id="expense-account-title-suggestions">
                {paymentAccountOptions.map(name => <option key={name} value={name} />)}
              </datalist>

              {/* In-app preview of an uploaded attachment (image / PDF) */}
              {viewingAttachment && <AttachmentViewer file={viewingAttachment} onClose={() => setViewingAttachment(null)} />}

              {/* Delete Confirmation Modal */}
              <Modal
                open={!!confirmDelete}
                onClose={() => { if (!deletingRecord) setConfirmDelete(null); }}
                size="sm"
                title={confirmDelete?.type === 'expense' ? 'Delete Expense Record?' : 'Delete Income Record?'}
                description="This action permanently deletes the transaction and any attached file."
              >
                {confirmDelete && (
                  <div className="space-y-4">
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 text-xs space-y-1">
                      <div className="font-bold text-slate-800 dark:text-slate-100">{confirmDelete.label}</div>
                      <div className="font-mono font-bold text-rose-700 dark:text-rose-300">
                        Amount: ₱{confirmDelete.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(null)}
                        disabled={deletingRecord}
                        className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void executeConfirmedDelete()}
                        disabled={deletingRecord}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {deletingRecord ? 'Deleting…' : 'Delete Permanently'}
                      </button>
                    </div>
                  </div>
                )}
              </Modal>

              {/* Edit Expense modal */}
              <Modal
                open={!!editingPurchase}
                onClose={() => setEditingPurchase(null)}
                size="xl"
                title={editingPurchase ? `Edit Expense — ${editPurchaseMode === 'invoiced' ? 'Invoiced' : 'Other Payments'}` : 'Edit Expense'}
                description={editingPurchase ? `${editingPurchase.supplierName || ''}${editingPurchase.invoiceNo ? ` · Invoice #${editingPurchase.invoiceNo}` : ''}${editingPurchase.date ? ` · ${editingPurchase.date}` : ''}` : undefined}
              >
                {editingPurchase && (
                  <Purchases
                    embedded
                    mode={editPurchaseMode}
                    editPurchase={editingPurchase}
                    onSaved={handlePurchaseUpdated}
                    onClose={() => setEditingPurchase(null)}
                  />
                )}
              </Modal>

              {/* Edit Income modal */}
              <Modal
                open={!!editingSale}
                onClose={() => setEditingSale(null)}
                size="xl"
                title={editingSale ? `Edit Income — ${editingSale.buyerName || ''}` : 'Edit Income'}
                description={editingSale ? `${editingSale.ref ? 'Invoice #' + editingSale.ref : ''}${editingSale.date ? ' · ' + editingSale.date : ''}` : undefined}
              >
                {editingSale && (
                  <Sales
                    embedded
                    editSale={editingSale}
                    onSaved={handleSaleUpdated}
                    onClose={() => setEditingSale(null)}
                  />
                )}
              </Modal>

              {/* Bulk action bar: appears when one or more expense rows are selected */}
              {activeTab === 'expenses' && selectedPurchaseIds.size > 0 && (
                <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex flex-wrap items-center gap-3 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 shadow-2xl rounded-2xl px-4 py-3 max-w-[92vw]">
                  <span className="text-xs font-bold text-blue-700 dark:text-blue-300 whitespace-nowrap">
                    {selectedPurchaseIds.size} selected
                  </span>
                  <input
                    type="text"
                    value={bulkAccountTitle}
                    onChange={e => setBulkAccountTitle(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleBulkSetAccountTitle(); } }}
                    list="expense-account-title-suggestions"
                    placeholder="Choose or type account title…"
                    className="w-56 max-w-full px-3 py-2 text-xs font-bold text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-900/20 border border-blue-300 dark:border-blue-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
                  />
                  <button
                    type="button"
                    onClick={() => void handleBulkSetAccountTitle()}
                    disabled={bulkSaving}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-xl transition-colors"
                  >
                    {bulkSaving ? (
                      <span className="inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <Pencil className="w-3.5 h-3.5" />
                    )}
                    Set Account Title
                  </button>
                  <button
                    type="button"
                    onClick={clearBulkSelection}
                    disabled={bulkSaving}
                    title="Clear selection"
                    className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors disabled:opacity-50"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {activeDevice === 'mobile' ? (
                <div className="p-4 flex flex-col gap-4">
                  {activeTab === 'expenses' ? (
                    filteredPurchases.map((p) => (
                      <div key={p.id} className={`rounded-2xl p-4 flex flex-col gap-3 relative shadow-sm border ${selectedPurchaseIds.has(String(p.id)) ? 'bg-blue-50/60 dark:bg-blue-900/15 border-blue-300 dark:border-blue-700' : 'bg-slate-50 dark:bg-slate-800/50 border-slate-100 dark:border-slate-800'}`}>
                        <div className="flex justify-between items-start border-b border-slate-200/60 dark:border-slate-700 pb-2">
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={selectedPurchaseIds.has(String(p.id))}
                              onChange={() => toggleSelectPurchase(p.id)}
                              title="Select for bulk account-title edit"
                              className="w-4 h-4 accent-blue-600 cursor-pointer mt-0.5 shrink-0"
                            />
                            <div>
                              <span className="text-[10px] font-mono text-slate-500 block">Date</span>
                              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">{p.date}</span>
                            </div>
                          </div>
                          <div>
                            <span className="text-[10px] font-mono text-slate-500 block text-right">Invoice No.</span>
                            <span className="text-xs font-bold text-slate-800 dark:text-slate-200 text-right block">{p.invoiceNo || p.referenceNo || '—'}</span>
                          </div>
                        </div>

                        <div>
                          <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1">Supplier Info</span>
                          <div className="bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-slate-200/50 dark:border-slate-800 flex flex-col gap-1 text-[11px]">
                            <div className="font-bold text-slate-800 dark:text-slate-200">{p.supplierName}</div>
                            <div className="text-slate-500 font-mono">TIN: {p.supplierTin ? formatTIN(p.supplierTin) : '—'}</div>
                            <div className="text-slate-400 truncate" title={p.supplierAddress}>{p.supplierAddress || '—'}</div>
                            {p.transactionDetails && (
                              <div className="text-slate-500 dark:text-slate-400 italic mt-1 font-sans">Note: {p.transactionDetails}</div>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-[10px] text-slate-400 block">Payment Method</span>
                            <span className="font-semibold bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-slate-700 dark:text-slate-300 block w-max mt-0.5">
                              {p.paymentMethod || '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-400 block">Classification</span>
                            {getAccountSplit(p) ? (
                              <div className="mt-0.5 flex flex-col gap-0.5">
                                {getAccountSplit(p)!.map((e, i) => (
                                  <div key={i} className="flex items-center justify-between gap-3 text-xs">
                                    <span className="font-semibold text-blue-700 dark:text-blue-300 truncate">{e.accountTitle}</span>
                                    <span className="tabular-nums text-slate-600 dark:text-slate-300">{formatSplitAmount(e.amount)}</span>
                                  </div>
                                ))}
                              </div>
                            ) : editingAccountId === String(p.id) ? (
                              <input
                                autoFocus
                                type="text"
                                value={accountDraft}
                                onChange={e => setAccountDraft(e.target.value)}
                                onBlur={e => handleSaveAccountTitle(p.id, e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
                                  if (e.key === 'Escape') { cancelEditRef.current = true; setEditingAccountId(null); }
                                }}
                                onFocus={e => e.target.select()}
                                list="expense-account-title-suggestions"
                                placeholder="Choose or type account…"
                                className="mt-0.5 w-full px-2 py-1 text-xs font-bold text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-900/20 border border-blue-300 dark:border-blue-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
                              />
                            ) : (
                              canPurchaseAction('edit') ? <button
                                type="button"
                                onClick={() => startEditingAccountTitle(p)}
                                disabled={savingAccountId === String(p.id)}
                                title="Tap to edit account title"
                                className="font-semibold bg-blue-50 dark:bg-blue-900/30 px-2 py-0.5 rounded text-blue-700 dark:text-blue-300 block w-max mt-0.5 max-w-full truncate disabled:opacity-60"
                              >
                                {p.accountTitle || 'General Expense'}
                              </button> : <span className="font-semibold px-2 py-0.5 block mt-0.5">{p.accountTitle || 'General Expense'}</span>
                            )}
                          </div>
                        </div>

                        {(() => {
                          const b = computeSlpBreakdown(p);
                          return (
                            <div className="bg-amber-500/5 dark:bg-amber-500/10 p-3 rounded-xl border border-amber-500/20 flex flex-col gap-1.5 mt-1">
                              <div className="flex justify-between items-center text-xs">
                                <span className="text-slate-500">Net / Base Amount:</span>
                                <span className="font-bold font-mono tabular-nums text-slate-800 dark:text-slate-100">
                                  ₱{b.netBase.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </span>
                              </div>
                              <div className="flex justify-between items-center text-xs">
                                <span className="text-slate-500">Input Tax (12%):</span>
                                <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">₱{b.inputTaxVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                              </div>
                              {Number(p.whtAmount || 0) > 0 && (
                                <div className="flex justify-between items-center text-xs">
                                  <span className="text-slate-500">Less WHT{p.atcCode ? ` (${p.atcCode})` : ''}:</span>
                                  <span className="font-mono tabular-nums text-orange-600 dark:text-orange-400">-₱{Number(p.whtAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                </div>
                              )}
                              <div className="flex justify-between items-center text-xs pt-1.5 border-t border-dashed border-amber-500/30">
                                <span className="font-bold text-slate-700 dark:text-slate-300">Gross Total:</span>
                                <span className="font-extrabold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                                  ₱{b.grossTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </span>
                              </div>
                            </div>
                          );
                        })()}

                        {isAdmin && devPurchaseIssuesById.has(String(p.id)) && (
                          <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                            DEV: {devPurchaseIssuesById.get(String(p.id))!.join(' · ')}
                          </div>
                        )}

                        <div className="flex flex-wrap justify-end gap-2 pt-1">
                          {p.attachment && (
                            <button
                              type="button"
                              onClick={() => setViewingAttachment(p.attachment)}
                              className="px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                              title="View attachment"
                            >
                              <Eye className="w-3.5 h-3.5" /> View
                            </button>
                          )}
                          {p.attachment && (
                            <button
                              type="button"
                              onClick={() => handleDownloadAttachment(p.attachment)}
                              className="px-3 py-1.5 bg-blue-50 dark:bg-blue-950/20 text-blue-600 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                              title="Download attachment"
                            >
                              <Download className="w-3.5 h-3.5" /> Download
                            </button>
                          )}
                          {canPurchaseAction('edit') && <button
                            type="button"
                            onClick={() => handleEditExpense(p)}
                            className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                            title="Edit Entry"
                          >
                            <Pencil className="w-3.5 h-3.5" /> Edit
                          </button>}
                          {canPurchaseAction('delete') && <button
                            type="button"
                            onClick={() => requestDeleteExpense(p)}
                            className="px-3 py-1.5 bg-rose-50 dark:bg-rose-950/20 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Delete
                          </button>}
                        </div>
                      </div>
                    ))
                  ) : (
                    filteredSales.map((s) => {
                      const sb = getSaleVatBreakdown(s);
                      return (
                      <div key={s.id} className="bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 rounded-2xl p-4 flex flex-col gap-2 relative shadow-sm">
                        <div className="flex justify-between items-center">
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200">{s.date}</span>
                          <span className="text-xs font-mono text-slate-500">Inv #: {s.ref || s.invoiceNo || '—'}</span>
                        </div>

                        <div>
                          <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1">Customer Info</span>
                          <div className="bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-slate-200/50 dark:border-slate-800 flex flex-col gap-1 text-[11px]">
                            <div className="font-bold text-slate-800 dark:text-slate-200">{s.buyerName || s.customerName}</div>
                            <div className="text-slate-500 font-mono">TIN: {s.buyerTin ? formatTIN(s.buyerTin) : '—'}</div>
                            <div className="text-slate-400 truncate" title={s.buyerAddress}>{s.buyerAddress || '—'}</div>
                            {(s.desc || s.description) && <div className="text-slate-500 italic mt-1">"{s.desc || s.description}"</div>}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-[10px] text-slate-400 block">Payment Type</span>
                            <span className="font-semibold bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-slate-700 dark:text-slate-300 block w-max mt-0.5">
                              {s.paymentType || '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-400 block">Classification</span>
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              <span className="px-1.5 py-0.5 rounded text-[9px] bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 font-semibold uppercase">{s.vatType || '—'}</span>
                              <span className="px-1.5 py-0.5 rounded text-[9px] bg-cyan-50 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300 font-semibold uppercase">{s.incomeType || '—'}</span>
                            </div>
                          </div>
                        </div>

                        <div className="bg-emerald-50/50 dark:bg-emerald-900/10 p-2.5 rounded-lg mt-1 flex flex-col gap-1 border border-emerald-100 dark:border-emerald-900/30">
                          {sb.vatableNet !== 0 && (
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-500">Taxable Net of VAT:</span>
                              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">₱{sb.vatableNet.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          )}
                          {sb.outputTax !== 0 && (
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-500">Output Tax (12%):</span>
                              <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">₱{sb.outputTax.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          )}
                          {sb.exemptVal !== 0 && (
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-500">Exempt Sales:</span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">₱{sb.exemptVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          )}
                          {sb.zeroRatedVal !== 0 && (
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-500">Zero-Rated Sales:</span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">₱{sb.zeroRatedVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          )}
                          {sb.advanceVal !== 0 && (
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-500">Client Advance Reimb.:</span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">₱{sb.advanceVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          )}
                          {Number(s.whtAmount || 0) > 0 && (
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-500">Creditable WHT{s.atcCode ? ` (${s.atcCode})` : ''}:</span>
                              <span className="font-mono tabular-nums text-orange-600 dark:text-orange-400">₱{Number(s.whtAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          )}
                          <div className="flex justify-between items-center text-xs pt-1.5 border-t border-dashed border-emerald-500/30">
                            <span className="font-bold text-slate-700 dark:text-slate-300">Gross Amount:</span>
                            <span className="font-extrabold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">₱{sb.grossTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                        </div>

                        {isAdmin && devSaleIssuesById.has(String(s.id)) && (
                          <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                            DEV: {devSaleIssuesById.get(String(s.id))!.join(' · ')}
                          </div>
                        )}

                        <div className="flex flex-wrap justify-end pt-2 border-t border-slate-200/60 dark:border-slate-800 mt-1 gap-2">
                          {s.attachment && (
                            <button
                              type="button"
                              onClick={() => setViewingAttachment(s.attachment)}
                              className="px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                              title="View income attachment"
                            >
                              <Eye className="w-3.5 h-3.5" /> View
                            </button>
                          )}
                          {s.attachment && (
                            <button
                              type="button"
                              onClick={() => handleDownloadAttachment(s.attachment)}
                              className="px-3 py-1.5 bg-blue-50 dark:bg-blue-950/20 text-blue-600 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                              title="Download income attachment"
                            >
                              <Download className="w-3.5 h-3.5" /> Download
                            </button>
                          )}
                          {canSalesAction('edit') && <button
                            type="button"
                            onClick={() => handleEditSale(s)}
                            className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                          >
                            <Pencil className="w-3.5 h-3.5" /> Edit
                          </button>}
                          {canSalesAction('delete') && <button
                            type="button"
                            onClick={() => requestDeleteIncome(s)}
                            className="px-3 py-1.5 bg-rose-50 dark:bg-rose-950/20 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Delete
                          </button>}
                        </div>
                      </div>
                      );
                    })
                  )}

                  {((activeTab === 'expenses' && filteredPurchases.length === 0) || (activeTab === 'income' && filteredSales.length === 0)) && (
                    <div className="text-center py-12 text-slate-500 dark:text-slate-400">
                      <HistoryIcon className="w-8 h-8 mx-auto mb-3 opacity-20" />
                      <p className="font-medium">{globalSearchActive ? `No ${activeTab} matches found in any period.` : `No ${activeTab} found for this period.`}</p>
                      <p className="text-xs">Adjust your search or change the month/year filter.</p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-max">
                    <thead className="sticky top-0 z-20">
                      <tr className="bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-xs uppercase font-bold tracking-wider shadow-sm">
                        {activeTab === 'expenses' ? (
                          <>
                            <th className="px-2 py-3 border-b border-slate-200 dark:border-slate-700 w-10 text-center sticky left-0 bg-slate-50 dark:bg-slate-800 z-30">
                              <input
                                type="checkbox"
                                checked={allFilteredSelected}
                                onChange={toggleSelectAllFiltered}
                                title="Select all visible expenses"
                                className="w-4 h-4 accent-blue-600 cursor-pointer align-middle"
                              />
                            </th>
                            {visibleExpenseColumns.map(key => {
                              const def = expenseColumnDefinitions.find(c => c.key === key);
                              if (!def) return null;
                              const w = getExpenseColWidth(key);
                              const align = key === 'transactionNo'
                                ? 'text-center'
                                : ['amount','netAmount','inputTax','exemptAmount','zeroRatedAmount','whtAmount'].includes(key)
                                  ? 'text-right'
                                  : 'text-left';
                              const isDragging = dragColKey === key;
                              const dropBefore = dropTarget?.key === key && dropTarget.before;
                              const dropAfter = dropTarget?.key === key && !dropTarget.before;
                              return (
                                <th
                                  key={key}
                                  data-col-key={key}
                                  onPointerDown={(e) => beginColumnDrag(e, key)}
                                  style={{ width: w, minWidth: w, position: 'relative' }}
                                  title="Drag to reorder column · drag the right edge to resize"
                                  className={cn(
                                    'px-3 py-3 border-b border-slate-200 dark:border-slate-700 whitespace-nowrap select-none cursor-grab',
                                    align,
                                    isDragging && 'opacity-40 cursor-grabbing',
                                    dropBefore && 'shadow-[inset_3px_0_0_#2563eb]',
                                    dropAfter && 'shadow-[inset_-3px_0_0_#2563eb]',
                                    resizingColKey === key && 'shadow-[inset_-2px_0_0_#2563eb]'
                                  )}
                                >
                                  {def.label}
                                  <span
                                    onPointerDown={(e) => beginColumnResize(e, key)}
                                    className="absolute right-0 top-0 bottom-0 w-[6px] -mr-1 cursor-col-resize hover:bg-blue-400/50 active:bg-blue-500/70 z-10 touch-none"
                                    title="Drag to resize column"
                                  />
                                </th>
                              );
                            })}
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 w-28 text-center sticky right-0 bg-slate-50 dark:bg-slate-800 z-30">Actions</th>
                          </>
                        ) : (
                          <>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 whitespace-nowrap">Date</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 whitespace-nowrap">Invoice No.</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-left">Customer Info</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-left">Payment</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-left">Classification</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-right whitespace-nowrap">Gross Amount</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-right whitespace-nowrap">Taxable Net</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-right whitespace-nowrap">Output Tax</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-right whitespace-nowrap">Exempt</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-right whitespace-nowrap">0-Rated</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 text-right whitespace-nowrap">CWT</th>
                            <th className="px-3 py-3 border-b border-slate-200 dark:border-slate-700 w-28 text-center sticky right-0 bg-slate-50 dark:bg-slate-800 z-30">Actions</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {activeTab === 'expenses' ? (
                        filteredPurchases.map((p) => {
                          const devIssues = isAdmin ? devPurchaseIssuesById.get(String(p.id)) : undefined;
                          const isRowSelected = selectedPurchaseIds.has(String(p.id));
                          const stickyCellBg = isRowSelected
                            ? 'bg-blue-50 dark:bg-slate-800 group-hover:bg-blue-100/80 dark:group-hover:bg-slate-800'
                            : devIssues
                            ? 'bg-rose-50 dark:bg-slate-900 group-hover:bg-rose-100/70 dark:group-hover:bg-slate-800'
                            : 'bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800';
                          return (
                          <tr key={p.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors group ${isRowSelected ? 'bg-blue-50/70 dark:bg-blue-900/15' : devIssues ? 'bg-rose-50/50 dark:bg-rose-950/15' : ''}`}>
                            <td className={cn('px-2 py-3 text-center align-top sticky left-0 z-10 border-r border-slate-100 dark:border-slate-800 transition-colors', stickyCellBg)}>
                              <input
                                type="checkbox"
                                checked={isRowSelected}
                                onChange={() => toggleSelectPurchase(p.id)}
                                title="Select for bulk account-title edit"
                                className="w-4 h-4 accent-blue-600 cursor-pointer align-middle"
                              />
                            </td>
                            {visibleExpenseColumns.map((key, colIdx) => (
                              <td key={key} data-col-key={key} style={{ minWidth: getExpenseColWidth(key) }} className={`px-3 py-3 text-xs align-top whitespace-nowrap ${key === 'transactionNo' ? 'text-center' : ['amount','netAmount','inputTax','exemptAmount','zeroRatedAmount','whtAmount'].includes(key) ? 'text-right font-mono tabular-nums font-semibold' : ''}`}>
                                {key === 'attachment' && p.attachment ? (
                                  <span className="inline-flex items-center gap-0.5">
                                    <button type="button" onClick={() => setViewingAttachment(p.attachment)} className="p-1.5 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg" title="View attachment"><Eye className="w-4 h-4" /></button>
                                    <button type="button" onClick={() => handleDownloadAttachment(p.attachment)} className="p-1.5 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg" title="Download attachment"><Download className="w-4 h-4" /></button>
                                  </span>
                                ) : key === 'accountTitle' && getAccountSplit(p) ? (
                                  <div className="flex flex-col gap-0.5 min-w-[180px]" title="Edit this entry from the Edit button to change split accounts">
                                    {getAccountSplit(p)!.map((e, i) => (
                                      <div key={i} className="flex items-center justify-between gap-3 text-xs">
                                        <span className="font-bold text-blue-700 dark:text-blue-300 truncate max-w-[180px]">{e.accountTitle}</span>
                                        <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">{formatSplitAmount(e.amount)}</span>
                                      </div>
                                    ))}
                                    {devIssues && (
                                      <span className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 whitespace-normal max-w-[220px]">
                                        DEV: {devIssues.join(' · ')}
                                      </span>
                                    )}
                                  </div>
                                ) : key === 'accountTitle' ? (
                                  <div className="flex flex-col items-start gap-0.5">
                                    {editingAccountId === String(p.id) ? (
                                      <input
                                        autoFocus
                                        type="text"
                                        value={accountDraft}
                                        onChange={e => setAccountDraft(e.target.value)}
                                        onBlur={e => handleSaveAccountTitle(p.id, e.target.value)}
                                        onKeyDown={e => {
                                          if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
                                          if (e.key === 'Escape') { cancelEditRef.current = true; setEditingAccountId(null); }
                                        }}
                                        onFocus={e => e.target.select()}
                                        list="expense-account-title-suggestions"
                                        placeholder="Choose or type account…"
                                        className="w-full min-w-[140px] px-2 py-1 text-xs font-bold text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-900/20 border border-blue-300 dark:border-blue-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400 dark:focus:ring-blue-500"
                                      />
                                    ) : (
                                      canPurchaseAction('edit') ? <button
                                        type="button"
                                        onClick={() => startEditingAccountTitle(p)}
                                        disabled={savingAccountId === String(p.id)}
                                        title="Click to edit account title"
                                        className="group/acc inline-flex items-center gap-1.5 font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-900/20 px-2 py-1 rounded-lg transition-colors max-w-full disabled:opacity-60"
                                      >
                                        <span className="truncate max-w-[180px]">{p.accountTitle || '—'}</span>
                                        {savingAccountId === String(p.id) ? (
                                          <span className="inline-block w-3 h-3 border-2 border-blue-400 border-t-transparent rounded-full animate-spin shrink-0" />
                                        ) : (
                                          <Pencil className="w-3 h-3 opacity-0 group-hover/acc:opacity-60 shrink-0" />
                                        )}
                                      </button> : <span className="font-bold text-blue-700 dark:text-blue-300 px-2 py-1">{p.accountTitle || '—'}</span>
                                    )}
                                    {devIssues && (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 whitespace-normal max-w-[220px]">
                                        DEV: {devIssues.join(' · ')}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <div className="inline-flex flex-col">
                                    <span className={key === 'transactionNo' ? 'font-mono text-slate-400 dark:text-slate-500' : key === 'supplierTin' ? 'font-mono text-slate-600 dark:text-slate-300' : 'text-slate-700 dark:text-slate-300'}>{formatExpenseColumnValue(p, key)}</span>
                                    {devIssues && !visibleExpenseColumns.includes('accountTitle') && colIdx === 0 && (
                                      <span className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300">
                                        DEV: {devIssues[0]}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                            ))}
                            <td className={cn('px-3 py-3 text-center align-top sticky right-0 z-10 border-l border-slate-100 dark:border-slate-800 transition-colors', stickyCellBg)}>
                              <div className="flex items-center justify-center gap-1">
                                {p.attachment && (
                                  <button type="button" onClick={() => setViewingAttachment(p.attachment)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors" title="View attachment"><Eye className="w-4 h-4" /></button>
                                )}
                                {p.attachment && !visibleExpenseColumns.includes('attachment') && (
                                  <button type="button" onClick={() => handleDownloadAttachment(p.attachment)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors" title="Download attachment"><Download className="w-4 h-4" /></button>
                                )}
                                {canPurchaseAction('edit') && <button type="button" onClick={() => handleEditExpense(p)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors" title="Edit Entry"><Pencil className="w-4 h-4" /></button>}
                                {canPurchaseAction('delete') && <button type="button" onClick={() => requestDeleteExpense(p)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg transition-colors" title="Delete Entry"><Trash2 className="w-4 h-4" /></button>}
                              </div>
                            </td>
                          </tr>
                          );
                        })
                      ) : (
                        filteredSales.map((s) => {
                          const devIssues = isAdmin ? devSaleIssuesById.get(String(s.id)) : undefined;
                          const saleNote = s.desc || s.description;
                          const sb = getSaleVatBreakdown(s);
                          const stickySaleBg = devIssues
                            ? 'bg-rose-50 dark:bg-slate-900 group-hover:bg-rose-100/70 dark:group-hover:bg-slate-800'
                            : 'bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800';
                          return (
                          <tr key={s.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors group ${devIssues ? 'bg-rose-50/50 dark:bg-rose-950/15' : ''}`}>
                            <td className="px-3 py-3 text-xs font-mono text-slate-600 dark:text-slate-400 align-top whitespace-nowrap">{s.date}</td>
                            <td className="px-3 py-3 text-xs font-semibold text-slate-800 dark:text-slate-200 align-top whitespace-nowrap">{s.ref || s.invoiceNo || '—'}</td>
                            <td className="px-3 py-3 text-xs align-top">
                              <div className="flex flex-col gap-0.5">
                                <span className="font-bold text-slate-800 dark:text-slate-200">{s.buyerName || s.customerName}</span>
                                <span className="text-slate-500 font-mono text-[10px]">TIN: {s.buyerTin ? formatTIN(s.buyerTin) : '—'}</span>
                                <span className="text-slate-400 text-[10px] truncate max-w-[200px]" title={s.buyerAddress}>{s.buyerAddress || '—'}</span>
                              </div>
                            </td>
                            <td className="px-3 py-3 text-xs align-top"><span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap">{s.paymentType || '—'}</span></td>
                            <td className="px-3 py-3 text-xs align-top">
                              <div className="flex flex-wrap items-center gap-1">
                                <span className={cn(
                                  'px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase',
                                  sb.isAdvance
                                    ? 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                                    : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                                )}>
                                  {s.vatType || '—'}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[9px] bg-cyan-50 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300 font-semibold uppercase">{s.incomeType || '—'}</span>
                              </div>
                              {saleNote && <div className="text-[10px] text-slate-400 italic mt-1 truncate max-w-[180px]" title={saleNote}>"{saleNote}"</div>}
                              {devIssues && (
                                <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 max-w-[220px]">
                                  DEV: {devIssues.join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3 text-xs font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 text-right align-top whitespace-nowrap bg-emerald-50/30 dark:bg-emerald-900/10">₱{sb.grossTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                            <td className="px-3 py-3 text-xs font-mono tabular-nums text-slate-900 dark:text-white text-right align-top whitespace-nowrap">{sb.vatableNet ? `₱${sb.vatableNet.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                            <td className="px-3 py-3 text-xs font-mono tabular-nums text-blue-600 dark:text-blue-400 text-right align-top whitespace-nowrap">{sb.outputTax ? `₱${sb.outputTax.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                            <td className="px-3 py-3 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 text-right align-top whitespace-nowrap">{sb.exemptVal ? `₱${sb.exemptVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                            <td className="px-3 py-3 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 text-right align-top whitespace-nowrap">{sb.zeroRatedVal ? `₱${sb.zeroRatedVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                            <td className="px-3 py-3 text-xs font-mono tabular-nums text-orange-600 dark:text-orange-400 text-right align-top whitespace-nowrap" title={s.atcCode ? `ATC: ${s.atcCode}` : undefined}>{Number(s.whtAmount || 0) ? `₱${Number(s.whtAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                            <td className={cn('px-3 py-3 text-center align-top sticky right-0 z-10 border-l border-slate-100 dark:border-slate-800 transition-colors', stickySaleBg)}>
                              <div className="flex items-center justify-center gap-1">
                                {s.attachment && <button type="button" onClick={() => setViewingAttachment(s.attachment)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors" title="View income attachment"><Eye className="w-4 h-4" /></button>}
                                {s.attachment && <button type="button" onClick={() => handleDownloadAttachment(s.attachment)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors" title="Download income attachment"><Download className="w-4 h-4" /></button>}
                                {canSalesAction('edit') && <button type="button" onClick={() => handleEditSale(s)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors" title="Edit Entry"><Pencil className="w-4 h-4" /></button>}
                                {canSalesAction('delete') && <button type="button" onClick={() => requestDeleteIncome(s)} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg transition-colors" title="Delete Entry"><Trash2 className="w-4 h-4" /></button>}
                              </div>
                            </td>
                          </tr>
                          );
                        })
                      )}
                      {((activeTab === 'expenses' && filteredPurchases.length === 0) || (activeTab === 'income' && filteredSales.length === 0)) && (
                        <tr><td colSpan={(activeTab === 'expenses' ? visibleExpenseColumns.length + 2 : 12)} className="px-4 py-12 text-center text-slate-500 dark:text-slate-400"><HistoryIcon className="w-8 h-8 mx-auto mb-3 opacity-20" /><p className="font-medium">{globalSearchActive ? `No ${activeTab} matches found in any period.` : `No ${activeTab} found for this period.`}</p><p className="text-xs">Adjust your search or change the month/year filter.</p></td></tr>
                      )}
                    </tbody>
                    {activeTab === 'expenses' && filteredPurchases.length > 0 && (
                      <tfoot className="bg-slate-50 dark:bg-slate-800/70 border-t-2 border-slate-200 dark:border-slate-700 text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        <tr>
                          <td className="px-2 py-3 sticky left-0 bg-slate-50 dark:bg-slate-800 z-10" />
                          {visibleExpenseColumns.map((key, idx) => {
                            const sumCol = (fn: (p: any) => number) =>
                              `₱${filteredPurchases.reduce((acc, p) => acc + fn(p), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                            let cell = '';
                            if (idx === 0) cell = `TOTAL (${filteredPurchases.length})`;
                            if (key === 'amount') cell = sumCol(p => computeSlpBreakdown(p).grossTotal);
                            else if (key === 'netAmount') cell = sumCol(p => computeSlpBreakdown(p).netBase);
                            else if (key === 'inputTax') cell = sumCol(p => computeSlpBreakdown(p).inputTaxVal);
                            else if (key === 'exemptAmount') cell = sumCol(p => computeSlpBreakdown(p).exemptVal);
                            else if (key === 'zeroRatedAmount') cell = sumCol(p => computeSlpBreakdown(p).zeroRatedVal);
                            else if (key === 'whtAmount') cell = sumCol(p => Number(p.whtAmount || 0));
                            const isMoney = ['amount', 'netAmount', 'inputTax', 'exemptAmount', 'zeroRatedAmount', 'whtAmount'].includes(key);
                            return (
                              <td key={key} className={cn('px-3 py-3 whitespace-nowrap', isMoney ? 'text-right font-mono tabular-nums' : '')}>
                                {cell}
                              </td>
                            );
                          })}
                          <td className="px-3 py-3 sticky right-0 bg-slate-50 dark:bg-slate-800 z-10" />
                        </tr>
                      </tfoot>
                    )}
                    {activeTab === 'income' && filteredSales.length > 0 && (
                      <tfoot className="bg-slate-50 dark:bg-slate-800/70 border-t-2 border-slate-200 dark:border-slate-700 text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        <tr>
                          <td colSpan={5} className="px-3 py-3 text-right uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Period Totals ({filteredSales.length}):
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                            ₱{filteredSales.reduce((s, r) => s + getSaleVatBreakdown(r).grossTotal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">
                            ₱{filteredSales.reduce((s, r) => s + getSaleVatBreakdown(r).vatableNet, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400">
                            ₱{filteredSales.reduce((s, r) => s + getSaleVatBreakdown(r).outputTax, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">
                            ₱{filteredSales.reduce((s, r) => s + getSaleVatBreakdown(r).exemptVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">
                            ₱{filteredSales.reduce((s, r) => s + getSaleVatBreakdown(r).zeroRatedVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-orange-600 dark:text-orange-400">
                            ₱{filteredSales.reduce((s, r) => s + Number(r.whtAmount || 0), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-3 sticky right-0 bg-slate-50 dark:bg-slate-800 z-10" />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              )}
            </>
          ) : activeTab === 'slp' ? (
            <div className="flex flex-col">
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 bg-slate-50/50 dark:bg-slate-800/30">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-200/80 dark:bg-slate-700 px-2.5 py-1 rounded-full">
                    {targetFormatted} · {filteredSlpPurchases.length} record{filteredSlpPurchases.length === 1 ? '' : 's'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={selectedMonth}
                      onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
                      className="text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-cyan-500/30 min-w-[105px] text-slate-700 dark:text-slate-200"
                    >
                      {MONTHS.map((m, idx) => {
                        const mb = isAdmin ? devBalanceAudit?.monthsForSelectedYear[idx] : undefined;
                        const prefix = mb ? devStatusMark(mb.status) : '';
                        return (
                          <option key={m} value={idx + 1}>{prefix}{m}</option>
                        );
                      })}
                    </select>
                    <select
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                      className="text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-cyan-500/30 text-slate-700 dark:text-slate-200"
                    >
                      {years.map(y => {
                        const ys = isAdmin ? devBalanceAudit?.yearsByNumber[y] : undefined;
                        const prefix = ys ? devStatusMark(ys.status) : '';
                        return (
                          <option key={y} value={y}>{prefix}{y}</option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      onClick={handleLoadPeriod}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold bg-white hover:bg-slate-100 text-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Refresh
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 sm:flex-initial sm:w-64 min-w-[180px]">
                    <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={slpSlsSearch}
                      onChange={(e) => setSlpSlsSearch(e.target.value)}
                      placeholder="Filter supplier, TIN, address…"
                      className="w-full pl-9 pr-8 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/30"
                    />
                    {slpSlsSearch && (
                      <button type="button" onClick={() => setSlpSlsSearch('')} className="absolute right-2 top-1.5 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {filteredSlpPurchases.length > 0 && canPurchaseJournalAction('export') && (
                    freeTierOnly ? (
                      <button
                        type="button"
                        onClick={() => requirePaidForExport()}
                        className="px-3 py-1.5 text-xs font-bold bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 rounded-xl hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors flex items-center gap-1.5 cursor-pointer"
                        title="Upgrade to a paid plan to export SLP"
                      >
                        <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" /> Export (Paid)
                      </button>
                    ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleExportSLP('xlsx')}
                        className="px-3 py-1.5 text-xs font-bold bg-cyan-600 text-white rounded-xl hover:bg-cyan-700 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" /> Excel (.xlsx)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportSLP('csv')}
                        className="px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileDown className="w-3.5 h-3.5 text-cyan-600" /> CSV
                      </button>
                    </>
                    )
                  )}
                </div>
              </div>

              {filteredSlpPurchases.length === 0 ? (
                <div className="p-12 text-center text-slate-500 dark:text-slate-400">
                  <HistoryIcon className="w-12 h-12 mx-auto mb-4 opacity-15" />
                  <p className="font-bold">{purchases.length === 0 ? `No Purchase Records in ${targetFormatted}` : 'No SLP rows match your filter'}</p>
                  <p className="text-xs mt-1">{purchases.length === 0 ? 'Add expense entries to generate the Summary List of Purchases.' : 'Clear or adjust the filter box above.'}</p>
                </div>
              ) : (
                <div className="overflow-x-auto custom-scrollbar">
                  <table className="w-full text-xs text-left border-collapse min-w-[1380px]">
                    <thead className="sticky top-0 z-20">
                      <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold uppercase tracking-tight border-b border-slate-200 dark:border-slate-700">
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-center sticky left-0 bg-slate-100 dark:bg-slate-800 z-30 leading-tight">TAXABLE<br/>MONTH</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-center leading-tight">TAXPAYER<br/>TIN</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 leading-tight">REGISTERED NAME</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 leading-tight">NAME OF SUPPLIER<br/>(Individual)</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 leading-tight">SUPPLIER'S ADDRESS</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">GROSS<br/>PURCHASE</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">EXEMPT<br/>PURCHASE</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">ZERO-RATED<br/>PURCHASE</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">TAXABLE<br/>PURCHASE</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">INPUT<br/>TAX (12%)</th>
                        <th className="px-2.5 py-3 text-right leading-tight">GROSS TAXABLE<br/>PURCHASE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredSlpPurchases.map((p) => {
                        const { exemptVal, zeroRatedVal, taxableVal, inputTaxVal, grossTotal, grossTaxable } = computeSlpBreakdown(p);
                        const regName = detectCorporateRegisteredName(p.supplierName);
                        return (
                          <tr key={p.id} className="group hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-center font-mono font-semibold text-[11px] sticky left-0 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800 z-10 whitespace-nowrap">
                              {formatBirTaxMonthDate(p.date)}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-center font-mono whitespace-nowrap">
                              {p.supplierTin ? formatTIN(p.supplierTin) : '—'}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 font-medium text-slate-800 dark:text-slate-200 max-w-[220px] truncate" title={regName || undefined}>
                              {regName || <span className="text-slate-400 italic">—</span>}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 font-medium text-slate-800 dark:text-slate-200 max-w-[220px] truncate" title={!regName ? p.supplierName : undefined}>
                              {!regName ? (p.supplierName || '—') : <span className="text-slate-400 italic">—</span>}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 max-w-[240px] truncate" title={p.supplierAddress}>
                              {p.supplierAddress || '—'}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-bold font-mono tabular-nums text-slate-800 dark:text-slate-100">
                              {grossTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                              {exemptVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                              {zeroRatedVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {taxableVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-cyan-700 dark:text-cyan-300 font-bold">
                              {inputTaxVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 text-right bg-slate-50/70 dark:bg-slate-800/30 font-black font-mono tabular-nums text-slate-900 dark:text-white">
                              {grossTaxable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-50 dark:bg-slate-800/70 font-black text-xs text-slate-800 dark:text-slate-100 border-t-2 border-slate-200 dark:border-slate-700">
                      <tr>
                        <td colSpan={5} className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right">TOTAL PERIOD SUMMARY ({filteredSlpPurchases.length}):</td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums">
                          ₱{filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).grossTotal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-semibold font-mono tabular-nums">
                          ₱{filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).exemptVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-semibold font-mono tabular-nums">
                          ₱{filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).zeroRatedVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-semibold font-mono tabular-nums">
                          ₱{filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).taxableVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right text-cyan-700 dark:text-cyan-300 font-mono tabular-nums">
                          ₱{filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).inputTaxVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 text-right text-slate-900 dark:text-white font-mono tabular-nums">
                          ₱{filteredSlpPurchases.reduce((s, p) => s + computeSlpBreakdown(p).grossTaxable, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col">
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 bg-slate-50/50 dark:bg-slate-800/30">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-200/80 dark:bg-slate-700 px-2.5 py-1 rounded-full">
                    {targetFormatted} · {filteredSlsSales.length} record{filteredSlsSales.length === 1 ? '' : 's'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={selectedMonth}
                      onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
                      className="text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/30 min-w-[105px] text-slate-700 dark:text-slate-200"
                    >
                      {MONTHS.map((m, idx) => {
                        const mb = isAdmin ? devBalanceAudit?.monthsForSelectedYear[idx] : undefined;
                        const prefix = mb ? devStatusMark(mb.status) : '';
                        return (
                          <option key={m} value={idx + 1}>{prefix}{m}</option>
                        );
                      })}
                    </select>
                    <select
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                      className="text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/30 text-slate-700 dark:text-slate-200"
                    >
                      {years.map(y => {
                        const ys = isAdmin ? devBalanceAudit?.yearsByNumber[y] : undefined;
                        const prefix = ys ? devStatusMark(ys.status) : '';
                        return (
                          <option key={y} value={y}>{prefix}{y}</option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      onClick={handleLoadPeriod}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold bg-white hover:bg-slate-100 text-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Refresh
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 sm:flex-initial sm:w-64 min-w-[180px]">
                    <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={slpSlsSearch}
                      onChange={(e) => setSlpSlsSearch(e.target.value)}
                      placeholder="Filter customer, TIN, address…"
                      className="w-full pl-9 pr-8 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                    {slpSlsSearch && (
                      <button type="button" onClick={() => setSlpSlsSearch('')} className="absolute right-2 top-1.5 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {filteredSlsSales.length > 0 && canSalesJournalAction('export') && (
                    freeTierOnly ? (
                      <button
                        type="button"
                        onClick={() => requirePaidForExport()}
                        className="px-3 py-1.5 text-xs font-bold bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 rounded-xl hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors flex items-center gap-1.5 cursor-pointer"
                        title="Upgrade to a paid plan to export SLS"
                      >
                        <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" /> Export (Paid)
                      </button>
                    ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleExportSLS('xlsx')}
                        className="px-3 py-1.5 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" /> Excel (.xlsx)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportSLS('csv')}
                        className="px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileDown className="w-3.5 h-3.5 text-blue-600" /> CSV
                      </button>
                    </>
                    )
                  )}
                </div>
              </div>

              {filteredSlsSales.length === 0 ? (
                <div className="p-12 text-center text-slate-500 dark:text-slate-400">
                  <HistoryIcon className="w-12 h-12 mx-auto mb-4 opacity-15" />
                  <p className="font-bold">{slsSales.length === 0 ? `No Sales Records in ${targetFormatted}` : 'No SLS rows match your filter'}</p>
                  <p className="text-xs mt-1">{slsSales.length === 0 ? 'Add income entries to generate the Summary List of Sales.' : 'Clear or adjust the filter box above.'}</p>
                </div>
              ) : (
                <div className="overflow-x-auto custom-scrollbar">
                  <table className="w-full text-xs text-left border-collapse min-w-[1320px]">
                    <thead className="sticky top-0 z-20">
                      <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold uppercase tracking-tight border-b border-slate-200 dark:border-slate-700">
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-center sticky left-0 bg-slate-100 dark:bg-slate-800 z-30 leading-tight">TAXABLE<br/>MONTH</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-center leading-tight">TAXPAYER<br/>TIN</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 leading-tight">REGISTERED NAME</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 leading-tight">NAME OF CUSTOMER<br/>(Individual)</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 leading-tight">CUSTOMER ADDRESS</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">GROSS<br/>SALES</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">EXEMPT<br/>SALES</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">ZERO-RATED<br/>SALES</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">TAXABLE<br/>SALES</th>
                        <th className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right leading-tight">OUTPUT<br/>TAX (12%)</th>
                        <th className="px-2.5 py-3 text-right leading-tight">GROSS TAXABLE<br/>SALES</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredSlsSales.map((s) => {
                        const sb = getSaleVatBreakdown(s);
                        const custName = s.buyerName || s.customerName || '';
                        const regName = detectCorporateRegisteredName(custName);
                        return (
                          <tr key={s.id} className="group hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-center font-mono font-semibold text-[11px] sticky left-0 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800 z-10 whitespace-nowrap">
                              {formatBirTaxMonthDate(s.date)}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-center font-mono whitespace-nowrap">
                              {s.buyerTin ? formatTIN(s.buyerTin) : '—'}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 font-medium text-slate-800 dark:text-slate-200 max-w-[220px] truncate" title={regName || undefined}>
                              {regName || <span className="text-slate-400 italic">—</span>}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 font-medium text-slate-800 dark:text-slate-200 max-w-[220px] truncate" title={!regName ? custName : undefined}>
                              {!regName ? (custName || '—') : <span className="text-slate-400 italic">—</span>}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 max-w-[240px] truncate" title={s.buyerAddress || s.customerAddress}>
                              {s.buyerAddress || s.customerAddress || '—'}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-bold font-mono tabular-nums text-slate-800 dark:text-slate-100">
                              {sb.grossTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                              {sb.exemptVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                              {sb.zeroRatedVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {sb.vatableNet.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 border-r border-slate-100 dark:border-slate-800 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400 font-bold">
                              {sb.outputTax.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="px-2.5 py-2.5 text-right bg-slate-50/70 dark:bg-slate-800/30 font-black font-mono tabular-nums text-slate-900 dark:text-white">
                              {sb.grossTaxable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-50 dark:bg-slate-800/70 font-black text-xs text-slate-800 dark:text-slate-100 border-t-2 border-slate-200 dark:border-slate-700">
                      <tr>
                        <td colSpan={5} className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right">TOTAL PERIOD SUMMARY ({filteredSlsSales.length}):</td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums">
                          ₱{filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).grossTotal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-semibold font-mono tabular-nums">
                          ₱{filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).exemptVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-semibold font-mono tabular-nums">
                          ₱{filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).zeroRatedVal, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right font-semibold font-mono tabular-nums">
                          ₱{filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).vatableNet, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 border-r border-slate-200 dark:border-slate-700 text-right text-blue-600 dark:text-blue-400 font-mono tabular-nums">
                          ₱{filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).outputTax, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-3 text-right text-slate-900 dark:text-white font-mono tabular-nums">
                          ₱{filteredSlsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).grossTaxable, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Summary */}
        {!['slp', 'sls'].includes(activeTab) && activeTab === 'income' && (
          <div className={cn('p-4 grid gap-4 grid-cols-1', periodClientAdvances > 0 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
            <div className="bg-emerald-50 dark:bg-emerald-900/20 p-4 rounded-xl border border-emerald-100 dark:border-emerald-800/50">
              <span className="block text-xs uppercase font-bold text-emerald-600 dark:text-emerald-400 mb-1">Period Net Revenue (Excl. VAT &amp; Advances)</span>
              <span className="text-xl font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                ₱{slsSales.reduce((sum, s) => sum + getSaleVatBreakdown(s).netRevenue, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
            <div className="bg-slate-50 dark:bg-slate-800/60 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
              <span className="block text-xs uppercase font-bold text-slate-500 dark:text-slate-400 mb-1">Gross Fee / Sales Receipts (VAT-Incl.)</span>
              <span className="text-xl font-black font-mono tabular-nums text-slate-800 dark:text-slate-200">
                ₱{periodIncomeGrossReceipts.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
            {periodClientAdvances > 0 && (
              <div className="bg-slate-50 dark:bg-slate-800/60 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
                <span className="block text-xs uppercase font-bold text-slate-500 dark:text-slate-400 mb-1">Client Advance Reimbursements (Non-SLS)</span>
                <span className="text-xl font-black font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  ₱{periodClientAdvances.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
