import { Fragment, useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Play,
  Square,
  Code2,
  Info,
} from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAuth } from '../context/AuthContext';
import { useAccounting } from '../context/AccountingContext';
import { supabase } from '../lib/supabase';
import { getRevenueCoaAccounts, matchRevenueCoaAccount, findVatSeparatedRevenueAccounts, resolveVatAwareRevenueAccount } from '../lib/glPosting';
import {
  parseSalesExcelWorkbook,
  buildSalePayloadsForSheet,
  type ParsedSalesWorkbook,
  type ParsedExcelSheet,
} from '../lib/salesExcelParser';

interface SalesExcelImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

type SheetPostStatus = 'idle' | 'posting' | 'done' | 'error';

interface SheetPostState {
  status: SheetPostStatus;
  posted: number;
  skippedExisting: number;
  total: number;
  error?: string;
}

const peso = (n: number): string =>
  `₱${Number(n || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const formatPostError = (err: unknown): string => {
  if (!err) return 'Posting failed';
  if (err instanceof Error) return err.message || 'Posting failed';
  if (typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const parts = [
      e.code ? `[${String(e.code)}]` : '',
      e.message ? String(e.message) : '',
      e.details ? String(e.details) : '',
      e.hint ? `Hint: ${String(e.hint)}` : '',
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  }
  return String(err);
};

export function SalesExcelImportModal({
  open,
  onClose,
  onImported,
}: SalesExcelImportModalProps) {
  const { isAdmin } = useAuth();
  const { currentClient, currentClientId, saveSalesBatch, showToast } = useAccounting();

  const [workbook, setWorkbook] = useState<ParsedSalesWorkbook | null>(null);
  const [parseBusy, setParseBusy] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  const [selectedSheets, setSelectedSheets] = useState<Record<string, boolean>>({});
  const [expandedSheet, setExpandedSheet] = useState<string | null>(null);
  const [sheetStates, setSheetStates] = useState<Record<string, SheetPostState>>({});

  // Posting options
  const [paymentType, setPaymentType] = useState<string>('Cash');
  const [incomeTypeOverride, setIncomeTypeOverride] = useState<string>('');
  const [sheetAccountOverrides, setSheetAccountOverrides] = useState<Record<string, string>>({});
  const [skipExistingRefs, setSkipExistingRefs] = useState<boolean>(true);
  const [postToGl, setPostToGl] = useState<boolean>(true);

  const [isPosting, setIsPosting] = useState(false);
  const [activeProgressLabel, setActiveProgressLabel] = useState('');
  const [lastPostError, setLastPostError] = useState<string | null>(null);
  const stopRequestedRef = useRef(false);

  const coaRevenueAccounts = useMemo(() => getRevenueCoaAccounts(currentClient), [currentClient]);
  const vatSplitAccounts = useMemo(
    () => findVatSeparatedRevenueAccounts(coaRevenueAccounts),
    [coaRevenueAccounts],
  );

  const resolveSheetAccountTitle = (sh: ParsedExcelSheet): string => {
    const perSheet = sheetAccountOverrides[sh.sheetName];
    if (perSheet) return perSheet;
    if (incomeTypeOverride) return incomeTypeOverride;
    if (vatSplitAccounts.hasSplit || vatSplitAccounts.exemptAccounts.length > 0) {
      const hasVatable = sh.totalVatable > 0 || sh.rows.some((r) => r.vatType === 'VATable');
      const hasExempt = sh.totalExempt > 0 || sh.rows.some((r) => r.vatType === 'VAT Exempt');
      if (hasVatable && hasExempt) {
        return 'VATable / Exempt (COA split)';
      }
      if (hasExempt) {
        return resolveVatAwareRevenueAccount('VAT Exempt', coaRevenueAccounts, sh.detectedIncomeType)?.name || sh.detectedIncomeType;
      }
      if (hasVatable) {
        return resolveVatAwareRevenueAccount('VATable', coaRevenueAccounts, sh.detectedIncomeType)?.name || sh.detectedIncomeType;
      }
    }
    const matched = matchRevenueCoaAccount(sh.detectedIncomeType, coaRevenueAccounts);
    return matched?.name || sh.detectedIncomeType;
  };

  const selectedSheetList = useMemo(() => {
    if (!workbook) return [];
    return workbook.sheets.filter(sh => selectedSheets[sh.sheetName] && sh.rows.length > 0);
  }, [workbook, selectedSheets]);

  const selectedTotals = useMemo(() => {
    return selectedSheetList.reduce(
      (acc, sh) => ({
        sheets: acc.sheets + 1,
        invoices: acc.invoices + sh.rows.length,
        cash: acc.cash + sh.totalCash,
        exempt: acc.exempt + sh.totalExempt,
        vatable: acc.vatable + sh.totalVatable,
        outputVat: acc.outputVat + sh.totalOutputVat,
      }),
      { sheets: 0, invoices: 0, cash: 0, exempt: 0, vatable: 0, outputVat: 0 }
    );
  }, [selectedSheetList]);

  const handleFileSelected = async (file: File | null) => {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext !== 'xlsx' && ext !== 'xls') {
      setParseError('Please upload a valid Excel workbook (.xlsx or .xls).');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setParseError('Excel workbook exceeds the 25 MB maximum file size.');
      return;
    }
    setParseBusy(true);
    setParseError(null);
    setLastPostError(null);
    setWorkbook(null);
    setSheetStates({});
    setSheetAccountOverrides({});
    setExpandedSheet(null);

    try {
      const buffer = await file.arrayBuffer();
      const parsed = parseSalesExcelWorkbook(buffer, file.name);
      setWorkbook(parsed);

      const initialSelected: Record<string, boolean> = {};
      const initialStates: Record<string, SheetPostState> = {};
      for (const sh of parsed.sheets) {
        initialSelected[sh.sheetName] = sh.rows.length > 0;
        initialStates[sh.sheetName] = { status: 'idle', posted: 0, skippedExisting: 0, total: sh.rows.length };
      }
      setSelectedSheets(initialSelected);
      setSheetStates(initialStates);

      if (parsed.totalInvoices === 0) {
        setParseError('No invoice rows were detected across the sheets in this workbook.');
      }
    } catch (err) {
      console.error('Failed to parse sales Excel workbook:', err);
      setParseError(err instanceof Error ? err.message : 'Unable to parse Excel workbook.');
    } finally {
      setParseBusy(false);
    }
  };

  const fetchExistingRefsLower = async (): Promise<Set<string>> => {
    const existing = new Set<string>();
    if (!currentClientId) return existing;

    // Seed with in-memory client sales first
    for (const s of currentClient?.sales || []) {
      if (s?.ref) existing.add(String(s.ref).trim().toLowerCase());
    }

    // Fetch all existing refs from Supabase in pages of 1000
    let from = 0;
    const pageSize = 1000;
    while (true) {
      const { data, error } = await supabase
        .from('sales')
        .select('ref')
        .eq('client_id', currentClientId)
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error || !data || data.length === 0) break;
      for (const row of data) {
        if (row?.ref) existing.add(String(row.ref).trim().toLowerCase());
      }
      if (data.length < pageSize) break;
      from += pageSize;
    }
    return existing;
  };

  const postSheetList = async (sheetsToPost: ParsedExcelSheet[]) => {
    if (!currentClientId || sheetsToPost.length === 0) return;

    stopRequestedRef.current = false;
    setLastPostError(null);
    setIsPosting(true);
    let totalPostedAll = 0;
    let totalSkippedAll = 0;

    try {
      let existingRefsLower: Set<string> | undefined;
      if (skipExistingRefs) {
        setActiveProgressLabel('Checking existing Invoice # in database...');
        existingRefsLower = await fetchExistingRefsLower();
      }

      for (const sh of sheetsToPost) {
        if (stopRequestedRef.current) break;

        const explicitOverride = sheetAccountOverrides[sh.sheetName] || incomeTypeOverride;
        const sheetHint = explicitOverride || sh.detectedIncomeType;
        const { payloads, skippedExisting } = buildSalePayloadsForSheet(sh, {
          clientId: currentClientId,
          paymentType,
          incomeTypeOverride: resolveSheetAccountTitle(sh),
          resolveRowIncomeType: explicitOverride
            ? undefined
            : (row) => resolveVatAwareRevenueAccount(row.vatType, coaRevenueAccounts, sheetHint)?.name,
          existingRefsLower,
          skipExistingRefs,
        });

        setSheetStates(prev => ({
          ...prev,
          [sh.sheetName]: {
            status: 'posting',
            posted: 0,
            skippedExisting,
            total: payloads.length,
          },
        }));

        if (payloads.length === 0) {
          totalSkippedAll += skippedExisting;
          setSheetStates(prev => ({
            ...prev,
            [sh.sheetName]: {
              status: 'done',
              posted: 0,
              skippedExisting,
              total: 0,
            },
          }));
          continue;
        }

        try {
          const result = await saveSalesBatch(payloads, {
            chunkSize: 200,
            postToGl,
            sheetLabel: `${workbook?.fileName || 'Excel'} · ${sh.sheetName}`,
            shouldStop: () => stopRequestedRef.current,
            onProgress: (done, total) => {
              setActiveProgressLabel(`Posting ${sh.sheetName}: ${done.toLocaleString()} / ${total.toLocaleString()} invoices...`);
              setSheetStates(prev => ({
                ...prev,
                [sh.sheetName]: {
                  status: 'posting',
                  posted: done,
                  skippedExisting,
                  total,
                },
              }));
            },
          });

          // Track newly posted refs so subsequent sheets respect skipExistingRefs if needed
          if (existingRefsLower) {
            for (const p of payloads.slice(0, result.inserted)) {
              if (p.ref) existingRefsLower.add(String(p.ref).trim().toLowerCase());
            }
          }

          totalPostedAll += result.inserted;
          totalSkippedAll += skippedExisting;

          setSheetStates(prev => ({
            ...prev,
            [sh.sheetName]: {
              status: stopRequestedRef.current && result.inserted < payloads.length ? 'idle' : 'done',
              posted: result.inserted,
              skippedExisting,
              total: payloads.length,
            },
          }));
        } catch (err) {
          const msg = formatPostError(err);
          console.error(`Posting sheet "${sh.sheetName}" failed:`, err);
          setLastPostError(prev => prev || `${sh.sheetName}: ${msg}`);
          setSheetStates(prev => ({
            ...prev,
            [sh.sheetName]: {
              status: 'error',
              posted: prev[sh.sheetName]?.posted || 0,
              skippedExisting,
              total: payloads.length,
              error: msg,
            },
          }));
        }
      }

      if (totalPostedAll > 0) {
        onImported();
        showToast(
          `Posted ${totalPostedAll.toLocaleString()} invoice(s) across ${sheetsToPost.length} sheet(s)` +
            (totalSkippedAll > 0 ? ` (${totalSkippedAll.toLocaleString()} existing skipped)` : '')
        );
      } else if (totalSkippedAll > 0) {
        showToast(`All ${totalSkippedAll.toLocaleString()} invoice(s) already exist in Income History (skipped).`);
      }
    } finally {
      setIsPosting(false);
      setActiveProgressLabel('');
    }
  };

  const toggleAllSheets = (checked: boolean) => {
    if (!workbook) return;
    const next: Record<string, boolean> = {};
    for (const sh of workbook.sheets) {
      next[sh.sheetName] = checked && sh.rows.length > 0;
    }
    setSelectedSheets(next);
  };

  // Defense-in-depth dev-only gate (placed after all hooks)
  if (!isAdmin) return null;

  return (
    <Modal
      open={open}
      onClose={() => { if (!isPosting) onClose(); }}
      size="xl"
      closeOnBackdrop={!isPosting}
      closeOnEscape={!isPosting}
      title={
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="w-5 h-5 text-emerald-500" />
          <span>Upload Sales / Receipts Excel Book</span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300/70 dark:border-amber-700">
            <Code2 className="w-3 h-3" /> Dev Only
          </span>
        </div>
      }
      description={
        currentClient
          ? `Active client: ${currentClient.name || currentClient.tradeName || currentClientId}. Posts each row per Invoice # per worksheet.`
          : 'Select a client workspace first.'
      }
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {isPosting ? (
              <span className="inline-flex items-center gap-2 font-semibold text-emerald-600 dark:text-emerald-400">
                <Loader2 className="w-4 h-4 animate-spin" />
                {activeProgressLabel || 'Posting invoices...'}
              </span>
            ) : workbook ? (
              <span>
                Selected: <strong className="text-slate-800 dark:text-slate-100">{selectedTotals.sheets}</strong> sheet(s) ·{' '}
                <strong className="text-slate-800 dark:text-slate-100">{selectedTotals.invoices.toLocaleString()}</strong> invoice(s) ·{' '}
                <strong className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">{peso(selectedTotals.cash)}</strong>
              </span>
            ) : (
              <span>Supports multi-sheet Subsidiary Sales Journal & Cash Receipts Journal (.xlsx / .xls)</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isPosting ? (
              <button
                type="button"
                onClick={() => { stopRequestedRef.current = true; }}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white inline-flex items-center gap-1.5 transition-colors"
              >
                <Square className="w-3.5 h-3.5" /> Stop After Current Batch
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 transition-colors"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={!workbook || selectedSheetList.length === 0 || !currentClientId}
                  onClick={() => void postSheetList(selectedSheetList)}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Play className="w-3.5 h-3.5" />
                  Post {selectedTotals.invoices.toLocaleString()} Invoices ({selectedTotals.sheets} Sheet{selectedTotals.sheets === 1 ? '' : 's'})
                </button>
              </>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* File Upload Dropzone */}
        <label className={`flex flex-col items-center justify-center gap-2 p-5 rounded-xl border-2 border-dashed transition-colors cursor-pointer ${
          isPosting
            ? 'opacity-50 pointer-events-none border-slate-200 dark:border-slate-700'
            : 'border-slate-300 dark:border-slate-600 hover:border-emerald-400 dark:hover:border-emerald-500 bg-slate-50/70 dark:bg-slate-800/40'
        }`}>
          {parseBusy ? (
            <Loader2 className="w-7 h-7 text-emerald-500 animate-spin" />
          ) : (
            <Upload className="w-7 h-7 text-emerald-500" />
          )}
          <div className="text-center">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {parseBusy ? 'Parsing workbook sheets...' : workbook ? `Loaded: ${workbook.fileName}` : 'Choose Sales Book or Cash Receipts Book (.xlsx / .xls)'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Auto-detects monthly sheets, fill-down dates, Invoice #, Customer Name, Cash, VAT-Exempt, VATable, and Output VAT.
            </p>
          </div>
          <input
            type="file"
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            className="hidden"
            disabled={isPosting || parseBusy}
            onChange={e => {
              const file = e.target.files?.[0] || null;
              e.currentTarget.value = '';
              void handleFileSelected(file);
            }}
          />
        </label>

        {parseError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{parseError}</span>
          </div>
        )}

        {workbook && (
          <>
            {/* Posting Configuration Bar */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Payment Type
                </label>
                <select
                  value={paymentType}
                  onChange={e => setPaymentType(e.target.value)}
                  disabled={isPosting}
                  className="form-input !py-1.5 text-xs"
                >
                  <option value="Cash">Cash (CRJ)</option>
                  <option value="Check">Check (CRJ)</option>
                  <option value="E-Payment">E-Payment (CRJ)</option>
                  <option value="Bank Transfer">Bank Transfer (CRJ)</option>
                  <option value="Credit Card">Credit Card (SJ)</option>
                  <option value="On Account">On Account (SJ)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Account Title (COA)
                </label>
                <select
                  value={incomeTypeOverride}
                  onChange={e => setIncomeTypeOverride(e.target.value)}
                  disabled={isPosting}
                  className="form-input !py-1.5 text-xs"
                >
                  <option value="">Auto-match from COA</option>
                  {coaRevenueAccounts.map(acct => (
                    <option key={acct.id} value={acct.name}>
                      {acct.id} — {acct.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipExistingRefs}
                    onChange={e => setSkipExistingRefs(e.target.checked)}
                    disabled={isPosting}
                    className="w-4 h-4 rounded accent-emerald-600"
                  />
                  <span>Skip existing Invoice # in DB</span>
                </label>
              </div>
              <div className="flex items-center">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={postToGl}
                    onChange={e => setPostToGl(e.target.checked)}
                    disabled={isPosting}
                    className="w-4 h-4 rounded accent-emerald-600"
                  />
                  <span>Post balanced GL entries</span>
                </label>
              </div>
            </div>

            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Parsed Invoices</div>
                <div className="text-base font-black font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                  {workbook.totalInvoices.toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-400">{workbook.totalSkippedCancelled.toLocaleString()} cancelled/blank skipped</div>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Cash / Gross</div>
                <div className="text-base font-black font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                  {peso(workbook.totalCash)}
                </div>
                <div className="text-[10px] text-slate-400">{workbook.sheets.filter(s => s.rows.length > 0).length} active sheets</div>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">VAT-Exempt Sales</div>
                <div className="text-base font-black font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-0.5">
                  {peso(workbook.totalExempt)}
                </div>
                <div className="text-[10px] text-slate-400">Posted as VAT Exempt</div>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">VATable Net / Output VAT</div>
                <div className="text-sm font-black font-mono tabular-nums text-blue-600 dark:text-blue-400 mt-0.5">
                  {peso(workbook.totalVatable)}
                </div>
                <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  VAT: {peso(workbook.totalOutputVat)}
                </div>
              </div>
            </div>

            {lastPostError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="min-w-0 break-words">
                  <div className="font-bold">Posting Error</div>
                  <div className="font-mono text-[11px] mt-0.5">{lastPostError}</div>
                </div>
              </div>
            )}

            {/* Per-Sheet Table */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Worksheets ({workbook.sheets.length})
                </span>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={isPosting}
                    onClick={() => toggleAllSheets(true)}
                    className="font-semibold text-emerald-600 dark:text-emerald-400 hover:underline disabled:opacity-50"
                  >
                    Select All Active
                  </button>
                  <span className="text-slate-300 dark:text-slate-600">|</span>
                  <button
                    type="button"
                    disabled={isPosting}
                    onClick={() => toggleAllSheets(false)}
                    className="font-semibold text-slate-500 hover:underline disabled:opacity-50"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-xs">
                  <thead>
                    <tr className="bg-slate-50/80 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                      <th className="px-3 py-2 text-left w-9"></th>
                      <th className="px-3 py-2 text-left">Sheet</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">Invoices</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">Gross / Cash</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">VAT-Exempt</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">VATable Net</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">Output VAT</th>
                      <th className="px-3 py-2 text-center whitespace-nowrap">Status / Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {workbook.sheets.map(sh => {
                      const st = sheetStates[sh.sheetName] || { status: 'idle', posted: 0, skippedExisting: 0, total: sh.rows.length };
                      const isExpanded = expandedSheet === sh.sheetName;
                      const isEmpty = sh.rows.length === 0;

                      return (
                        <Fragment key={sh.sheetName}>
                          <tr className={isEmpty ? 'opacity-50 bg-slate-50/40 dark:bg-slate-900/20' : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'}>
                            <td className="px-3 py-2 align-middle">
                              <input
                                type="checkbox"
                                disabled={isEmpty || isPosting}
                                checked={Boolean(selectedSheets[sh.sheetName])}
                                onChange={e => setSelectedSheets(prev => ({ ...prev, [sh.sheetName]: e.target.checked }))}
                                className="w-4 h-4 rounded accent-emerald-600"
                              />
                            </td>

                            <td className="px-3 py-2 align-middle max-w-[200px]">
                              <button
                                type="button"
                                disabled={isEmpty}
                                onClick={() => setExpandedSheet(isExpanded ? null : sh.sheetName)}
                                className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100 hover:text-emerald-600 dark:hover:text-emerald-400 text-left disabled:cursor-default"
                              >
                                {!isEmpty && (isExpanded ? <ChevronDown className="w-3.5 h-3.5 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0" />)}
                                <span className="truncate">{sh.sheetName}</span>
                              </button>
                              <div className="text-[10px] text-slate-400 truncate">
                                {!isEmpty && coaRevenueAccounts.length > 0 ? (
                                  <select
                                    value={sheetAccountOverrides[sh.sheetName] || ''}
                                    onChange={e => setSheetAccountOverrides(prev => ({ ...prev, [sh.sheetName]: e.target.value }))}
                                    disabled={isPosting}
                                    title="Chart of Accounts revenue account title for this sheet"
                                    className="mt-0.5 max-w-[185px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] font-medium text-slate-700 dark:text-slate-200 px-1.5 py-0.5"
                                  >
                                    <option value="">{resolveSheetAccountTitle(sh)} (auto)</option>
                                    {coaRevenueAccounts.map(acct => (
                                      <option key={acct.id} value={acct.name}>
                                        {acct.id} — {acct.name}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <span>{resolveSheetAccountTitle(sh)}</span>
                                )}
                                {sh.skippedCancelledCount > 0 ? ` · ${sh.skippedCancelledCount} skipped` : ''}
                                {sh.warnings.length > 0 && (
                                  <span className="text-amber-600 dark:text-amber-400 ml-1" title={sh.warnings.join(' ')}>
                                    · ⚠ Note
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                              {sh.rows.length.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                              {peso(sh.totalCash)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {peso(sh.totalExempt)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {peso(sh.totalVatable)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {peso(sh.totalOutputVat)}
                            </td>

                            <td className="px-3 py-2 text-center whitespace-nowrap">
                              {isEmpty ? (
                                <span className="text-[10px] font-semibold text-slate-400">Empty</span>
                              ) : st.status === 'posting' ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 dark:text-blue-400 font-mono tabular-nums">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  {st.posted}/{st.total}
                                </span>
                              ) : st.status === 'done' ? (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                                  title={st.skippedExisting > 0 ? `${st.skippedExisting} existing skipped` : undefined}
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  {st.posted > 0 ? `${st.posted} Posted` : 'All Skipped'}
                                </span>
                              ) : st.status === 'error' ? (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300"
                                  title={st.error}
                                >
                                  <AlertTriangle className="w-3 h-3" /> Error
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isPosting || !currentClientId}
                                  onClick={() => void postSheetList([sh])}
                                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 hover:bg-emerald-600 hover:text-white dark:bg-slate-800 dark:hover:bg-emerald-600 text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50"
                                >
                                  Post Sheet
                                </button>
                              )}
                            </td>
                          </tr>

                          {st.status === 'error' && st.error && (
                            <tr className="bg-rose-50/70 dark:bg-rose-950/20">
                              <td colSpan={8} className="px-4 py-1.5 text-[11px] font-mono text-rose-700 dark:text-rose-300 break-words">
                                {st.error}
                              </td>
                            </tr>
                          )}

                          {/* Expanded Invoice Preview */}
                          {isExpanded && !isEmpty && (
                            <tr>
                              <td colSpan={8} className="p-0">
                                <div className="px-4 pb-3 pt-2 bg-slate-50/90 dark:bg-slate-900/60 border-t border-slate-100 dark:border-slate-800 space-y-2">
                                {sh.warnings.length > 0 && (
                                  <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
                                    <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                    <div>{sh.warnings.join(' ')}</div>
                                  </div>
                                )}
                                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                  Showing first {Math.min(25, sh.rows.length)} of {sh.rows.length.toLocaleString()} parsed invoices in <strong>{sh.sheetName}</strong>:
                                </div>
                                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700 max-h-60 overflow-y-auto">
                                  <table className="w-full text-[11px]">
                                    <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                                      <tr>
                                        <th className="px-2.5 py-1.5 text-left">Row</th>
                                        <th className="px-2.5 py-1.5 text-left">Date</th>
                                        <th className="px-2.5 py-1.5 text-left">Invoice #</th>
                                        <th className="px-2.5 py-1.5 text-left">Customer</th>
                                        <th className="px-2.5 py-1.5 text-left">VAT Type</th>
                                        <th className="px-2.5 py-1.5 text-right">Gross</th>
                                        <th className="px-2.5 py-1.5 text-right">Net / Exempt</th>
                                        <th className="px-2.5 py-1.5 text-right">Output VAT</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                                      {sh.rows.slice(0, 25).map(row => (
                                        <tr key={`${sh.sheetName}-${row.rowNumber}`}>
                                          <td className="px-2.5 py-1 font-mono text-slate-400">{row.rowNumber}</td>
                                          <td className="px-2.5 py-1 font-mono whitespace-nowrap">{row.date}</td>
                                          <td className="px-2.5 py-1 font-mono font-semibold whitespace-nowrap">
                                            {row.ref}
                                            {row.isDuplicateRefInSheet && (
                                              <span className="ml-1 text-[9px] px-1 py-0.2 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
                                                dup
                                              </span>
                                            )}
                                          </td>
                                          <td className="px-2.5 py-1 truncate max-w-[180px]">{row.buyerName}</td>
                                          <td className="px-2.5 py-1 whitespace-nowrap">
                                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                              row.vatType === 'VATable'
                                                ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'
                                                : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                                            }`}>
                                              {row.vatType}
                                            </span>
                                          </td>
                                          <td className="px-2.5 py-1 text-right font-mono tabular-nums font-semibold">{peso(row.amount)}</td>
                                          <td className="px-2.5 py-1 text-right font-mono tabular-nums">{peso(row.netOfVat)}</td>
                                          <td className="px-2.5 py-1 text-right font-mono tabular-nums">{peso(row.outputTax)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
