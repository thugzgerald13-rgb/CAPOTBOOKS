import { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Lock,
  Info,
} from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAuth } from '../context/AuthContext';
import { useAccounting } from '../context/AccountingContext';
import { useEntitlements, hasPaidOnlyFeature } from '../lib/subscription';
import { isFeatureExplicitlyEnabled, isFeatureVisible, useFeatureVisibility } from '../lib/featureVisibility';
import { supabase } from '../lib/supabase';
import { MONTHS, getMonthName } from '../lib/utils';
import {
  getRevenueCoaAccounts,
  resolveVatAwareRevenueAccount,
} from '../lib/glPosting';
import {
  getDefaultAccountsForIndustry,
  getPostableCoaAccounts,
} from '../lib/journalDefaults';

export type BulkImportMode = 'sales' | 'purchases';

interface PaidBulkTemplateImportModalProps {
  open: boolean;
  mode: BulkImportMode;
  onClose: () => void;
  onImported: () => void;
}

const SALES_HEADERS = [
  'Date (YYYY-MM-DD)',
  'Invoice No',
  'Customer Name',
  'Customer TIN',
  'Customer Address',
  'Payment Method',
  'VAT Type',
  'Gross Amount',
  'Revenue Account',
  'Description',
] as const;

const PURCHASES_HEADERS = [
  'Date (YYYY-MM-DD)',
  'Invoice No',
  'Supplier Name',
  'Supplier TIN',
  'Supplier Address',
  'Payment Method',
  'VAT Type',
  'Gross Amount',
  'Expense Account',
  'Description',
] as const;

const ALLOWED_PAYMENT_METHODS = [
  'On Account',
  'Cash',
  'Bank Transfer',
  'GCash',
  'Check',
  'Credit Card',
] as const;

interface ValidatedImportRow {
  rowNumber: number;
  date: string;
  datMonthYear: string;
  invoiceNo: string;
  partyName: string;
  partyTin: string;
  partyAddress: string;
  paymentMethod: string;
  vatLabel: 'VATable' | 'VAT Exempt' | 'Zero-Rated';
  purchaseVatType: 'vat' | 'non-vat' | 'zero-rated';
  grossAmount: number;
  netAmount: number;
  vatAmount: number;
  accountTitle: string;
  accountId?: string;
  description: string;
  status: 'ready' | 'duplicate' | 'error';
  issue?: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const peso = (n: number) =>
  `₱${Number(n || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const normHeader = (h: unknown) =>
  String(h ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function parseSafeIsoDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1000) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y >= 1990 && parsed.y <= 2100 && parsed.m >= 1 && parsed.m <= 12 && parsed.d >= 1 && parsed.d <= 31) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
    return null;
  }
  const s = String(raw).trim();
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdy) {
    const m = Number(mdy[1]);
    const d = Number(mdy[2]);
    const y = Number(mdy[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return null;
}

function parseMoneyCell(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? round2(raw) : NaN;
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[₱,\s]/g, '');
  if (!cleaned) return NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? round2(n) : NaN;
}

function normalizePaymentMethod(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return 'On Account';
  if (s === 'on account' || s === 'ar' || s === 'ap' || s === 'credit' || s === 'receivable' || s === 'payable') return 'On Account';
  if (s === 'cash') return 'Cash';
  if (s === 'bank' || s === 'bank transfer' || s === 'online transfer' || s === 'wire') return 'Bank Transfer';
  if (s === 'gcash' || s === 'e-wallet' || s === 'maya') return 'GCash';
  if (s === 'check' || s === 'cheque') return 'Check';
  if (s === 'credit card' || s === 'card') return 'Credit Card';
  return null;
}

function normalizeVatType(raw: unknown): { label: 'VATable' | 'VAT Exempt' | 'Zero-Rated'; purchaseType: 'vat' | 'non-vat' | 'zero-rated' } | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'vatable' || s === 'vat' || s === '12%' || s === 'vat 12%') {
    return { label: 'VATable', purchaseType: 'vat' };
  }
  if (s === 'vat exempt' || s === 'exempt' || s === 'non-vat' || s === 'non vat' || s === 'nonvat') {
    return { label: 'VAT Exempt', purchaseType: 'non-vat' };
  }
  if (s === 'zero-rated' || s === 'zero rated' || s === '0%') {
    return { label: 'Zero-Rated', purchaseType: 'zero-rated' };
  }
  return null;
}

export function PaidBulkTemplateImportModal({
  open,
  mode,
  onClose,
  onImported,
}: PaidBulkTemplateImportModalProps) {
  const { isAdmin } = useAuth();
  const entitlements = useEntitlements();
  useFeatureVisibility();
  const bulkUploadVisible = isAdmin || isFeatureVisible('bulk-upload');
  const canUsePaidImport = bulkUploadVisible && (hasPaidOnlyFeature(entitlements, isAdmin) || isFeatureExplicitlyEnabled('bulk-upload'));
  const { currentClient, currentClientId, saveSalesBatch, savePurchase, showToast } = useAccounting();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [rows, setRows] = useState<ValidatedImportRow[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [posting, setPosting] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');

  const isSales = mode === 'sales';
  const expectedHeaders = isSales ? SALES_HEADERS : PURCHASES_HEADERS;

  const coaRevenueAccounts = useMemo(() => getRevenueCoaAccounts(currentClient), [currentClient]);
  const coaExpenseAccounts = useMemo(() => {
    const base = currentClient?.chartOfAccounts?.length
      ? currentClient.chartOfAccounts
      : getDefaultAccountsForIndustry(currentClient?.industry || 'general-services', 'numeric', {
          taxpayerClassification: currentClient?.taxpayerClassification,
          vatRegistrationType: currentClient?.vatRegistrationType,
        });
    const postable = getPostableCoaAccounts(base);
    return postable.filter((a) => a.type === 'Expense' || a.type === 'Cost of Sales' || a.type === 'Asset');
  }, [currentClient]);

  const resetState = () => {
    setFileName('');
    setRows([]);
    setParseError(null);
    setProgressLabel('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    if (posting) return;
    resetState();
    onClose();
  };

  const downloadTemplate = (format: 'xlsx' | 'csv') => {
    const headers = [...expectedHeaders];
    if (format === 'csv') {
      const csv = `${headers.map((h) => `"${h}"`).join(',')}\r\n`;
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = isSales ? 'CAPOTBOOKS-Sales-Receivables-Template.csv' : 'CAPOTBOOKS-Purchases-Bills-Template.csv';
      a.click();
      URL.revokeObjectURL(url);
      showToast('CSV template downloaded');
      return;
    }

    const wb = XLSX.utils.book_new();
    const templateWs = XLSX.utils.aoa_to_sheet([headers]);
    templateWs['!cols'] = headers.map((h) => ({ wch: Math.max(18, h.length + 4) }));
    XLSX.utils.book_append_sheet(wb, templateWs, 'Template');

    const instructions = [
      ['Column', 'Required', 'Allowed Values / Format'],
      ['Date (YYYY-MM-DD)', 'Yes', 'YYYY-MM-DD (e.g., 2026-01-15) or standard Excel Date'],
      ['Invoice No', 'Yes', 'Issued Invoice / SI / Billing Number (used for duplicate detection)'],
      [isSales ? 'Customer Name' : 'Supplier Name', 'Yes', 'Registered business or individual name'],
      [isSales ? 'Customer TIN' : 'Supplier TIN', 'Optional', 'XXX-XXX-XXX or XXX-XXX-XXX-00000'],
      [isSales ? 'Customer Address' : 'Supplier Address', 'Optional', 'Registered address'],
      ['Payment Method', 'Optional (default: On Account)', ALLOWED_PAYMENT_METHODS.join(', ')],
      ['VAT Type', 'Optional (default: VATable)', 'VATable, VAT Exempt (or Non-VAT), Zero-Rated'],
      ['Gross Amount', 'Yes', 'Positive numeric total invoice amount (VAT-inclusive if VATable)'],
      [isSales ? 'Revenue Account' : 'Expense Account', 'Optional', 'Exact COA account name (auto-matched to your Chart of Accounts if left blank)'],
      ['Description', 'Optional', 'Line description / memo'],
    ];
    const infoWs = XLSX.utils.aoa_to_sheet(instructions);
    infoWs['!cols'] = [{ wch: 24 }, { wch: 26 }, { wch: 64 }];
    XLSX.utils.book_append_sheet(wb, infoWs, 'Instructions');

    XLSX.writeFile(
      wb,
      isSales ? 'CAPOTBOOKS-Sales-Receivables-Template.xlsx' : 'CAPOTBOOKS-Purchases-Bills-Template.xlsx',
    );
    showToast('Excel template downloaded');
  };

  const fetchExistingSalesRefs = async (): Promise<Set<string>> => {
    const refs = new Set<string>();
    for (const s of currentClient?.sales || []) {
      const r = String((s as any).ref || '').trim().toLowerCase();
      if (r) refs.add(r);
    }
    if (!currentClientId) return refs;
    try {
      const { data } = await supabase
        .from('sales')
        .select('ref')
        .eq('client_id', currentClientId)
        .limit(5000);
      for (const row of data || []) {
        const r = String((row as any).ref || '').trim().toLowerCase();
        if (r) refs.add(r);
      }
    } catch {
      /* fall back to in-memory refs */
    }
    return refs;
  };

  const handleFileSelected = async (file: File) => {
    setParseError(null);
    setRows([]);
    setFileName(file.name);

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!['xlsx', 'xls', 'csv'].includes(ext)) {
      setParseError('Only .xlsx, .xls, and .csv files are supported.');
      return;
    }

    setParsing(true);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: false });
      const firstSheetName = wb.SheetNames[0];
      if (!firstSheetName) {
        setParseError('The uploaded file has no worksheet.');
        return;
      }
      const ws = wb.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
      if (matrix.length === 0) {
        setParseError('The uploaded file is empty.');
        return;
      }

      const rawHeaders = (matrix[0] || []).map(normHeader);
      const colIndex = new Map<string, number>();
      rawHeaders.forEach((h, idx) => {
        if (h && !colIndex.has(h)) colIndex.set(h, idx);
      });

      const requiredHeaderKeys = expectedHeaders.map(normHeader);
      const coreIndices = [0, 1, 2, 7]; // Date, Invoice No, Party Name, Gross Amount
      const missingHeaders = coreIndices
        .filter((i) => !colIndex.has(requiredHeaderKeys[i]))
        .map((i) => expectedHeaders[i]);

      if (missingHeaders.length > 0) {
        setParseError(
          `This file does not match the CAPOTBOOKS Bulk Import Template (missing: ${missingHeaders.join(', ')}). Download the official template above, or contact support if you need custom legacy-file migration.`,
        );
        return;
      }

      const existingSalesRefs = isSales ? await fetchExistingSalesRefs() : new Set<string>();
      const existingPurchaseKeys = new Set<string>();
      if (!isSales) {
        for (const p of currentClient?.purchases || []) {
          const inv = String((p as any).invoiceNo || '').trim().toLowerCase();
          const tin = String((p as any).supplierTin || '').replace(/\D/g, '');
          if (inv) existingPurchaseKeys.add(`${inv}|${tin}`);
        }
      }

      const seenInFile = new Set<string>();
      const validated: ValidatedImportRow[] = [];
      const defaultExpenseAcc =
        coaExpenseAccounts.find((a) => /purchases|operating|office|supplies|professional|general/i.test(a.name)) ||
        coaExpenseAccounts[0];

      for (let rIdx = 1; rIdx < matrix.length; rIdx++) {
        const line = matrix[rIdx] || [];
        const hasAnyValue = line.some((c) => String(c ?? '').trim() !== '');
        if (!hasAnyValue) continue;

        const getCell = (headerIdx: number) => {
          const idx = colIndex.get(requiredHeaderKeys[headerIdx]);
          return idx !== undefined ? line[idx] : '';
        };

        const dateIso = parseSafeIsoDate(getCell(0));
        const invoiceNo = String(getCell(1) ?? '').trim();
        const partyName = String(getCell(2) ?? '').trim();
        const partyTin = String(getCell(3) ?? '').trim();
        const partyAddress = String(getCell(4) ?? '').trim();
        const paymentMethod = normalizePaymentMethod(getCell(5));
        const vatParsed = normalizeVatType(getCell(6));
        const grossAmount = parseMoneyCell(getCell(7));
        const rawAccount = String(getCell(8) ?? '').trim();
        const description = String(getCell(9) ?? '').trim();

        const issues: string[] = [];
        if (!dateIso) issues.push('Invalid Date (use YYYY-MM-DD)');
        if (!invoiceNo) issues.push('Missing Invoice No');
        if (!partyName) issues.push(isSales ? 'Missing Customer Name' : 'Missing Supplier Name');
        if (!paymentMethod) issues.push(`Invalid Payment Method ("${String(getCell(5)).trim()}")`);
        if (!vatParsed) issues.push(`Invalid VAT Type ("${String(getCell(6)).trim()}")`);
        if (!Number.isFinite(grossAmount) || grossAmount <= 0) issues.push('Gross Amount must be > 0');

        const safeVat = vatParsed || { label: 'VATable' as const, purchaseType: 'vat' as const };
        const safeGross = Number.isFinite(grossAmount) && grossAmount > 0 ? grossAmount : 0;
        const netAmount = safeVat.label === 'VATable' ? round2(safeGross / 1.12) : safeGross;
        const vatAmount = safeVat.label === 'VATable' ? round2(safeGross - netAmount) : 0;

        let resolvedAccountTitle = rawAccount;
        let resolvedAccountId: string | undefined;
        if (isSales) {
          const coaMatch = resolveVatAwareRevenueAccount(safeVat.label, coaRevenueAccounts, rawAccount || undefined);
          resolvedAccountTitle = coaMatch?.name || rawAccount || (safeVat.label === 'VAT Exempt' ? 'Exempt Revenue' : 'Service Income');
          resolvedAccountId = coaMatch?.id;
        } else {
          const exact = rawAccount
            ? coaExpenseAccounts.find((a) => a.name.trim().toLowerCase() === rawAccount.toLowerCase())
            : undefined;
          const partial = !exact && rawAccount
            ? coaExpenseAccounts.find((a) => a.name.toLowerCase().includes(rawAccount.toLowerCase()))
            : undefined;
          const chosen = exact || partial || defaultExpenseAcc;
          resolvedAccountTitle = chosen?.name || rawAccount || 'Operating Expenses';
          resolvedAccountId = chosen?.id;
        }

        let datMonthYear = '';
        if (dateIso) {
          const [yStr, mStr] = dateIso.split('-');
          const mNum = parseInt(mStr, 10);
          datMonthYear = isSales
            ? `${getMonthName(mNum - 1)} ${yStr}`
            : `${MONTHS[mNum - 1]} ${yStr}`;
        }

        let status: ValidatedImportRow['status'] = issues.length > 0 ? 'error' : 'ready';
        let issue = issues.join('; ');

        if (status === 'ready') {
          const dupKey = isSales
            ? invoiceNo.toLowerCase()
            : `${invoiceNo.toLowerCase()}|${partyTin.replace(/\D/g, '')}`;
          const existsInDb = isSales ? existingSalesRefs.has(dupKey) : existingPurchaseKeys.has(dupKey);
          if (existsInDb || seenInFile.has(dupKey)) {
            status = 'duplicate';
            issue = existsInDb ? 'Invoice No already exists in workspace' : 'Duplicate Invoice No in file';
          } else {
            seenInFile.add(dupKey);
          }
        }

        validated.push({
          rowNumber: rIdx + 1,
          date: dateIso || String(getCell(0) ?? ''),
          datMonthYear,
          invoiceNo,
          partyName,
          partyTin,
          partyAddress,
          paymentMethod: paymentMethod || 'On Account',
          vatLabel: safeVat.label,
          purchaseVatType: safeVat.purchaseType,
          grossAmount: safeGross,
          netAmount,
          vatAmount,
          accountTitle: resolvedAccountTitle,
          accountId: resolvedAccountId,
          description: description || `${isSales ? 'Imported Invoice' : 'Imported Bill'} ${invoiceNo}`,
          status,
          issue: issue || undefined,
        });
      }

      if (validated.length === 0) {
        setParseError('No data rows found below the header row.');
        return;
      }

      setRows(validated);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to read the uploaded file.');
    } finally {
      setParsing(false);
    }
  };

  const summary = useMemo(() => {
    const ready = rows.filter((r) => r.status === 'ready');
    const duplicates = rows.filter((r) => r.status === 'duplicate');
    const errors = rows.filter((r) => r.status === 'error');
    const postable = skipDuplicates ? ready : [...ready, ...duplicates];
    return {
      total: rows.length,
      readyCount: ready.length,
      dupCount: duplicates.length,
      errorCount: errors.length,
      postable,
      totalGross: round2(postable.reduce((s, r) => s + r.grossAmount, 0)),
      totalVat: round2(postable.reduce((s, r) => s + r.vatAmount, 0)),
    };
  }, [rows, skipDuplicates]);

  const handleConfirmPost = async () => {
    if (!canUsePaidImport || !currentClientId || summary.postable.length === 0) return;
    setPosting(true);
    try {
      const batchStamp = Date.now();
      if (isSales) {
        const payloads = summary.postable.map((r) => ({
          id: `tpl_s_${batchStamp}_r${r.rowNumber}`,
          datMonthYear: r.datMonthYear,
          date: r.date,
          ref: r.invoiceNo,
          paymentType: r.paymentMethod,
          buyerTin: r.partyTin,
          buyerName: r.partyName,
          buyerAddress: r.partyAddress,
          vatType: r.vatLabel,
          amount: r.grossAmount,
          netOfVat: r.netAmount,
          outputTax: r.vatAmount,
          incomeType: r.accountTitle,
          desc: r.description,
          exemptAmount: r.vatLabel === 'VAT Exempt' ? r.grossAmount : 0,
          zeroRatedAmount: r.vatLabel === 'Zero-Rated' ? r.grossAmount : 0,
          withholdingOption: 'w/o',
          atcCode: null,
          whtRate: null,
          whtAmount: 0,
          attachment: null,
        }));

        const res = await saveSalesBatch(payloads, {
          chunkSize: 200,
          postToGl: true,
          sheetLabel: `Template Import · ${fileName}`,
          onProgress: (done, total) => setProgressLabel(`Posting ${done} / ${total} sales invoices...`),
        });
        showToast(`Posted ${res.inserted} invoice${res.inserted === 1 ? '' : 's'} from template.`);
      } else {
        const existingSeq = (currentClient?.purchases || []).reduce(
          (max: number, p: any) => Math.max(max, Number(p.sequenceNumber || 0)),
          0,
        );
        for (let i = 0; i < summary.postable.length; i++) {
          const r = summary.postable[i];
          setProgressLabel(`Posting ${i + 1} / ${summary.postable.length} bills...`);
          const id = `tpl_p_${batchStamp}_r${r.rowNumber}`;
          await savePurchase(id, {
            id,
            sequenceNumber: existingSeq + i + 1,
            datMonthYear: r.datMonthYear,
            date: r.date,
            paymentMethod: r.paymentMethod,
            bankName: null,
            checkNumber: null,
            invoiceNo: r.invoiceNo,
            supplierTin: r.partyTin,
            supplierName: r.partyName,
            supplierAddress: r.partyAddress,
            amount: r.purchaseVatType === 'vat' ? r.netAmount : 0,
            vatType: r.purchaseVatType,
            exemptAmount: r.purchaseVatType === 'non-vat' ? r.grossAmount : 0,
            zeroRatedAmount: r.purchaseVatType === 'zero-rated' ? r.grossAmount : 0,
            withholdingOption: 'w/o',
            atcCode: null,
            whtRate: null,
            whtAmount: 0,
            accountId: r.accountId,
            accountTitle: r.accountTitle,
            transactionDetails: r.description,
            entrySource: r.paymentMethod === 'On Account' ? 'ap' : 'invoiced',
            inputTax: r.vatAmount,
            attachment: null,
          });
        }
        showToast(`Posted ${summary.postable.length} bill${summary.postable.length === 1 ? '' : 's'} from template.`);
      }
      onImported();
      resetState();
      onClose();
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Failed to post imported rows.');
    } finally {
      setPosting(false);
      setProgressLabel('');
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={isSales ? 'Bulk Import — Issued Invoices & Receivables (Template)' : 'Bulk Import — Supplier Bills & Payables (Template)'}
      maxWidth="max-w-5xl"
    >
      {!canUsePaidImport ? (
        <div className="p-6 text-center space-y-3">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center">
            <Lock className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">Paid Plan Required</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Template-based bulk import is available on active paid Business and Practice plans (disabled on Free Trial and Free Core).
          </p>
          <button
            type="button"
            onClick={() => {
              handleClose();
              window.location.hash = '#/plan-billing';
            }}
            className="px-5 py-2 text-xs font-bold rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white"
          >
            View Plans &amp; Upgrade
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Step 1: Download official template */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                Step 1 · Download Official CAPOTBOOKS Template
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Use the exact column headers so dates, VAT, COA accounts, and duplicate checks validate cleanly before posting.
                For custom legacy-file migrations, reach out to Customer Support.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadTemplate('xlsx')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white"
              >
                <Download className="w-3.5 h-3.5" /> Excel (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => downloadTemplate('csv')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                <Download className="w-3.5 h-3.5" /> CSV (.csv)
              </button>
            </div>
          </div>

          {/* Step 2: Upload filled template */}
          <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900/40 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Step 2 · Upload Filled Template (.xlsx, .xls, or .csv)
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {fileName ? `Selected: ${fileName}` : 'Leave Payment Method blank to default to "On Account" (A/R or A/P).'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileSelected(f);
                }}
              />
              <button
                type="button"
                disabled={parsing || posting}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50"
              >
                {parsing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                {parsing ? 'Validating...' : 'Choose File'}
              </button>
            </div>
          </div>

          {parseError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{parseError}</span>
            </div>
          )}

          {/* Step 3: Validation Preview */}
          {rows.length > 0 && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                <div className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Rows Read</div>
                  <div className="text-base font-black text-slate-800 dark:text-slate-100 font-mono tabular-nums">{summary.total}</div>
                </div>
                <div className="p-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20">
                  <div className="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400">Ready to Post</div>
                  <div className="text-base font-black text-emerald-700 dark:text-emerald-300 font-mono tabular-nums">{summary.readyCount}</div>
                </div>
                <div className="p-2.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20">
                  <div className="text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400">Duplicates</div>
                  <div className="text-base font-black text-amber-700 dark:text-amber-300 font-mono tabular-nums">{summary.dupCount}</div>
                </div>
                <div className="p-2.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/20">
                  <div className="text-[10px] font-bold uppercase text-rose-600 dark:text-rose-400">Errors Blocked</div>
                  <div className="text-base font-black text-rose-700 dark:text-rose-300 font-mono tabular-nums">{summary.errorCount}</div>
                </div>
                <div className="p-2.5 rounded-xl border border-cyan-200 dark:border-cyan-800 bg-cyan-50/60 dark:bg-cyan-950/20 col-span-2 md:col-span-1">
                  <div className="text-[10px] font-bold uppercase text-cyan-600 dark:text-cyan-400">Postable Gross</div>
                  <div className="text-sm font-black text-cyan-700 dark:text-cyan-300 font-mono tabular-nums">{peso(summary.totalGross)}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipDuplicates}
                    onChange={(e) => setSkipDuplicates(e.target.checked)}
                    className="w-4 h-4 rounded accent-cyan-600"
                  />
                  Skip duplicate Invoice Nos. already recorded in this workspace
                </label>
                <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                  <Info className="w-3.5 h-3.5" /> Showing up to first 100 rows · VAT Total: <span className="font-mono font-bold text-slate-600 dark:text-slate-300">{peso(summary.totalVat)}</span>
                </span>
              </div>

              <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-2.5 py-2">Row</th>
                      <th className="px-2.5 py-2">Status</th>
                      <th className="px-2.5 py-2">Date</th>
                      <th className="px-2.5 py-2">Invoice #</th>
                      <th className="px-2.5 py-2">{isSales ? 'Customer' : 'Supplier'}</th>
                      <th className="px-2.5 py-2">Payment</th>
                      <th className="px-2.5 py-2">COA Account</th>
                      <th className="px-2.5 py-2 text-right">Gross</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-700/70">
                    {rows.slice(0, 100).map((r) => (
                      <tr key={r.rowNumber} className="bg-white dark:bg-slate-900/60">
                        <td className="px-2.5 py-1.5 font-mono text-slate-400">{r.rowNumber}</td>
                        <td className="px-2.5 py-1.5">
                          {r.status === 'ready' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                              <CheckCircle2 className="w-3 h-3" /> Ready
                            </span>
                          ) : r.status === 'duplicate' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300" title={r.issue}>
                              Duplicate
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300" title={r.issue}>
                              {r.issue || 'Error'}
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">{r.date}</td>
                        <td className="px-2.5 py-1.5 font-mono">{r.invoiceNo || '—'}</td>
                        <td className="px-2.5 py-1.5 max-w-[160px] truncate" title={r.partyName}>{r.partyName || '—'}</td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">{r.paymentMethod}</td>
                        <td className="px-2.5 py-1.5 max-w-[160px] truncate text-slate-500 dark:text-slate-400" title={r.accountTitle}>{r.accountTitle}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold">{peso(r.grossAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-700">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {posting ? progressLabel || 'Posting entries...' : `${summary.postable.length} valid row${summary.postable.length === 1 ? '' : 's'} will be posted to your books and GL.`}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={posting}
                    onClick={handleClose}
                    className="px-4 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={posting || summary.postable.length === 0}
                    onClick={() => void handleConfirmPost()}
                    className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {posting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {posting ? 'Posting...' : `Confirm & Post ${summary.postable.length} Row${summary.postable.length === 1 ? '' : 's'}`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
