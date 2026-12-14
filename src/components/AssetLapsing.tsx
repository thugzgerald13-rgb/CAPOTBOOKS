import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from './ui/PageHeader';
import { Modal } from './ui/Modal';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { getClientLegalDisplayName } from '../lib/accountingBalances';
import { generateCSV, parseDateToISO } from '../lib/utils';
import { categoryTitleKey } from '../lib/coaCategory';
import {
  Wrench,
  Plus,
  Trash2,
  Calculator,
  X,
  Check,
  Printer,
  FileDown,
  RotateCcw,
  Search,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Layers,
  List,
  Download,
} from 'lucide-react';
import type { AssetLapsingEntry, Purchase } from '../types';
import {
  DEPRECIATION_METHODS,
  buildDepreciationJE,
  computeAssetLapsingRow,
  disposalGainLoss,
  getLocalTodayISO,
  netBookValue,
  type DepreciableAsset,
  type DepreciationMethod,
} from '../lib/depreciation';

interface AssetLocalMeta {
  method?: DepreciationMethod;
  disposed?: boolean;
  disposalDate?: string;
  disposalProceeds?: number;
  itemDetail?: string;
  supplierName?: string;
}

interface DetectedAssetPurchase {
  key: string;
  datePurchased: string;
  invoiceNo: string;
  assetDescription: string;
  itemDetail: string;
  supplierName: string;
  cost: number;
}

const PPE_ROOT_KEYS = new Set([
  'propertyplantandequipment',
  'propertyplantequipment',
  'ppe',
]);

function isContraDepreciationAccount(name: string, normalSide?: string): boolean {
  if (normalSide === 'credit') return true;
  return /accumulated\s+depreciation|accum\.?\s+depr/i.test(name || '');
}

/**
 * Strictly resolves the set of postable/child account names that sit inside the
 * hierarchical "Property, Plant and Equipment(s)" (PPE) branch of the client's
 * Chart of Accounts via `parentId` traversal. Purchases posted to any account
 * outside this COA hierarchy (and contra-asset Accumulated Depreciation accounts)
 * are strictly excluded.
 */
function buildHierarchicalPpeAccountSet(
  accounts: Array<{ id: string; name?: string; title?: string; parentId?: string; normalSide?: string }> | undefined,
): Set<string> {
  const list = accounts || [];
  if (list.length === 0) return new Set<string>();

  const byId = new Map<string, { id: string; name: string; parentId?: string; normalSide?: string }>();
  const ppeRootIds = new Set<string>();

  for (const acc of list) {
    const name = String(acc.name || acc.title || '').trim();
    if (!acc.id || !name) continue;
    byId.set(acc.id, { id: acc.id, name, parentId: acc.parentId, normalSide: acc.normalSide });
    if (PPE_ROOT_KEYS.has(categoryTitleKey(name))) {
      ppeRootIds.add(acc.id);
    }
  }

  if (ppeRootIds.size === 0) return new Set<string>();

  const inPpeTree = (id: string): boolean => {
    const visited = new Set<string>();
    let curr: string | undefined = id;
    while (curr && !visited.has(curr)) {
      if (ppeRootIds.has(curr)) return true;
      visited.add(curr);
      curr = byId.get(curr)?.parentId;
    }
    return false;
  };

  const result = new Set<string>();
  for (const acc of byId.values()) {
    if (!inPpeTree(acc.id)) continue;
    if (isContraDepreciationAccount(acc.name, acc.normalSide)) continue;
    result.add(acc.name.toLowerCase());
  }
  return result;
}

function netCostFromPurchase(amount: number, vatType?: string): number {
  const gross = Math.max(0, Number(amount) || 0);
  const vt = String(vatType || '').toLowerCase();
  if (vt === 'vat' || vt === 'vatable') {
    return Math.round((gross / 1.12) * 100) / 100;
  }
  return Math.round(gross * 100) / 100;
}

const META_STORAGE_PREFIX = 'capot_asset_lapsing_meta_v1_';

function loadLocalMeta(clientId: string): Record<string, AssetLocalMeta> {
  try {
    const raw = window.localStorage.getItem(`${META_STORAGE_PREFIX}${clientId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalMeta(clientId: string, entries: AssetLapsingEntry[]) {
  try {
    const map: Record<string, AssetLocalMeta> = {};
    for (const e of entries as Array<AssetLapsingEntry & { itemDetail?: string; supplierName?: string }>) {
      if (e.method || e.disposed || e.disposalDate || e.disposalProceeds !== undefined || e.itemDetail || e.supplierName) {
        map[e.id] = {
          method: e.method,
          disposed: e.disposed,
          disposalDate: e.disposalDate,
          disposalProceeds: e.disposalProceeds,
          itemDetail: e.itemDetail,
          supplierName: e.supplierName,
        };
      }
    }
    window.localStorage.setItem(`${META_STORAGE_PREFIX}${clientId}`, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function mergeWithLocalMeta(clientId: string, entries: AssetLapsingEntry[]): AssetLapsingEntry[] {
  const meta = loadLocalMeta(clientId);
  return entries.map((e) => {
    const m = meta[e.id];
    if (!m) return e;
    return {
      ...e,
      method: e.method || m.method || 'straight-line',
      disposed: e.disposed ?? m.disposed,
      disposalDate: e.disposalDate ?? m.disposalDate,
      disposalProceeds: e.disposalProceeds ?? m.disposalProceeds,
      ...(m.itemDetail ? { itemDetail: m.itemDetail } : {}),
      ...(m.supplierName ? { supplierName: m.supplierName } : {}),
    } as AssetLapsingEntry;
  });
}

function formatDisplayDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

export function AssetLapsing() {
  const canEdit = usePermission('edit_transactions');
  const canDelete = usePermission('delete_transactions');

  const { currentClient, currentClientId, saveAssetLapsingSchedule, showToast } = useAccounting();
  const [asOfDate, setAsOfDate] = useState<string>(() => getLocalTodayISO());
  const [showJE, setShowJE] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disposed'>('all');
  const [groupByDescription, setGroupByDescription] = useState<boolean>(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  // Modals (replaces native prompt() and unconfirmed deletes)
  const [disposeTarget, setDisposeTarget] = useState<AssetLapsingEntry | null>(null);
  const [disposalDateInput, setDisposalDateInput] = useState<string>('');
  const [disposalProceedsInput, setDisposalProceedsInput] = useState<string>('0');
  const [deleteTarget, setDeleteTarget] = useState<AssetLapsingEntry | null>(null);

  const remoteSchedule: AssetLapsingEntry[] = currentClient?.assetLapsingSchedule || [];
  const [schedule, setSchedule] = useState<AssetLapsingEntry[]>(() =>
    currentClientId ? mergeWithLocalMeta(currentClientId, remoteSchedule) : remoteSchedule
  );
  const debounceRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const pendingRef = useRef<AssetLapsingEntry[] | null>(null);
  const saveFnRef = useRef(saveAssetLapsingSchedule);
  saveFnRef.current = saveAssetLapsingSchedule;

  const remoteFingerprint = useMemo(
    () => remoteSchedule.map((r) => `${r.id}:${r.datePurchased}:${r.invoiceNo}:${r.description}:${r.cost}:${r.usefulLifeYears}:${r.salvageValue}`).join('|'),
    [remoteSchedule]
  );

  // Sync from remote when not editing locally, and flush any pending save when switching clients
  useEffect(() => {
    if (!currentClientId) return;
    if (!dirtyRef.current) {
      setSchedule(mergeWithLocalMeta(currentClientId, remoteSchedule));
    }
  }, [currentClientId, remoteFingerprint]);

  // Flush pending debounced edits on unmount so edits are never silently lost
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      if (dirtyRef.current && pendingRef.current) {
        dirtyRef.current = false;
        const toFlush = pendingRef.current;
        pendingRef.current = null;
        void saveFnRef.current(toFlush);
      }
    };
  }, []);

  if (!currentClient || !currentClientId) return null;

  const commitSchedule = (updated: AssetLapsingEntry[], immediate = false) => {
    setSchedule(updated);
    saveLocalMeta(currentClientId, updated);
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (immediate) {
      dirtyRef.current = false;
      pendingRef.current = null;
      void saveAssetLapsingSchedule(updated);
      return;
    }
    dirtyRef.current = true;
    pendingRef.current = updated;
    debounceRef.current = window.setTimeout(() => {
      dirtyRef.current = false;
      const toSave = pendingRef.current;
      pendingRef.current = null;
      if (toSave) void saveAssetLapsingSchedule(toSave);
    }, 600);
  };

  const handleAddRow = (presetDescription = '') => {
    if (!canEdit) return;
    const newEntry: AssetLapsingEntry = {
      id: crypto.randomUUID(),
      datePurchased: asOfDate,
      invoiceNo: '',
      description: presetDescription,
      cost: 0,
      usefulLifeYears: 5,
      salvageValue: 0,
      method: 'straight-line',
    };
    commitSchedule([...schedule, newEntry], true);
  };

  const handleUpdateRow = <K extends keyof AssetLapsingEntry>(id: string, field: K, value: AssetLapsingEntry[K]) => {
    if (!canEdit) return;
    commitSchedule(
      schedule.map((row) => {
        if (row.id !== id) return row;
        let nextVal = value;
        if (field === 'cost' || field === 'usefulLifeYears' || field === 'salvageValue') {
          const num = Number(value);
          nextVal = (Number.isFinite(num) && num >= 0 ? num : 0) as AssetLapsingEntry[K];
        }
        return { ...row, [field]: nextVal };
      }),
      false
    );
  };

  const openDisposeModal = (row: AssetLapsingEntry) => {
    if (!canEdit) return;
    const defaultDate = row.disposalDate || asOfDate;
    const nbv = netBookValue(row as DepreciableAsset, defaultDate);
    setDisposeTarget(row);
    setDisposalDateInput(defaultDate);
    setDisposalProceedsInput(nbv.toFixed(2));
  };

  const confirmDispose = () => {
    if (!disposeTarget || !canEdit) return;
    const dispDate = disposalDateInput || asOfDate;
    const proceeds = Math.max(0, parseFloat(disposalProceedsInput) || 0);
    const gain = disposalGainLoss(disposeTarget as DepreciableAsset, dispDate, proceeds);
    commitSchedule(
      schedule.map((r) =>
        r.id === disposeTarget.id
          ? { ...r, disposed: true, disposalDate: dispDate, disposalProceeds: proceeds }
          : r
      ),
      true
    );
    showToast(`Asset disposed — ${gain >= 0 ? 'Gain' : 'Loss'} of ₱${formatCurrency(Math.abs(gain))}`);
    setDisposeTarget(null);
  };

  const handleRestoreAsset = (row: AssetLapsingEntry) => {
    if (!canEdit) return;
    commitSchedule(
      schedule.map((r) =>
        r.id === row.id
          ? { ...r, disposed: false, disposalDate: undefined, disposalProceeds: undefined }
          : r
      ),
      true
    );
    showToast(`Restored "${row.description || 'asset'}" to active schedule`);
  };

  const confirmDelete = () => {
    if (!deleteTarget || !canDelete) return;
    commitSchedule(
      schedule.filter((row) => row.id !== deleteTarget.id),
      true
    );
    setDeleteTarget(null);
  };

  const formatCurrency = (val: number) =>
    (Number.isFinite(val) ? val : 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  // Compute full PAS 16 / BIR lapsing figures for every row
  const computedRows = useMemo(() => {
    return schedule.map((row) => ({
      row,
      calc: computeAssetLapsingRow(row as DepreciableAsset, asOfDate),
      salvageExceedsCost: (Number(row.salvageValue) || 0) > (Number(row.cost) || 0) && (Number(row.cost) || 0) > 0,
    }));
  }, [schedule, asOfDate]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedRows.filter(({ row, calc }) => {
      if (statusFilter === 'active' && calc.isDisposedAsOf) return false;
      if (statusFilter === 'disposed' && !calc.isDisposedAsOf) return false;
      if (!q) return true;
      return `${row.description} ${row.invoiceNo} ${row.datePurchased} ${row.method || 'straight-line'}`
        .toLowerCase()
        .includes(q);
    });
  }, [computedRows, searchQuery, statusFilter]);

  // Strictly identify accounts inside the hierarchical PPE branch of the Chart of Accounts
  const ppeAccountSet = useMemo(
    () => buildHierarchicalPpeAccountSet(currentClient.accounts),
    [currentClient.accounts],
  );

  // Extract purchased fixed assets from client.purchases (including split paymentEntries)
  const allDetectedAssetPurchases = useMemo<DetectedAssetPurchase[]>(() => {
    const list: DetectedAssetPurchase[] = [];
    const purchases: Purchase[] = currentClient.purchases || [];
    for (const p of purchases) {
      const isoDate = parseDateToISO(p.date) || p.date || '';
      const inv = (p.invoiceNo || '').trim();
      const supplier = (p.supplierName || '').trim();
      const detail = (p.transactionDetails || '').trim();
      const splits = Array.isArray(p.paymentEntries) && p.paymentEntries.length > 0
        ? p.paymentEntries
        : [{ accountTitle: p.accountTitle || '', amount: Number(p.amount) || 0 }];

      splits.forEach((entry, idx) => {
        const acct = (entry.accountTitle || '').trim();
        if (!acct || !ppeAccountSet.has(acct.toLowerCase())) return;
        const cost = netCostFromPurchase(entry.amount, p.vatType);
        if (cost <= 0) return;
        list.push({
          key: `${p.id}-${idx}`,
          datePurchased: isoDate,
          invoiceNo: inv,
          assetDescription: acct,
          itemDetail: detail || `${acct}${supplier ? ` — ${supplier}` : ''}`,
          supplierName: supplier,
          cost,
        });
      });
    }
    return list;
  }, [currentClient.purchases, ppeAccountSet]);

  // Map invoiceNo -> detected purchase metadata so existing schedule rows also display purchased item/supplier details
  const purchaseMetaByInvoice = useMemo(() => {
    const map = new Map<string, DetectedAssetPurchase>();
    for (const p of allDetectedAssetPurchases) {
      if (p.invoiceNo) {
        map.set(`${p.invoiceNo.toLowerCase()}|${p.assetDescription.toLowerCase()}`, p);
        if (!map.has(p.invoiceNo.toLowerCase())) {
          map.set(p.invoiceNo.toLowerCase(), p);
        }
      }
    }
    return map;
  }, [allDetectedAssetPurchases]);

  // Purchased assets from Purchases not yet added to assetLapsingSchedule
  const unlinkedAssetPurchases = useMemo(() => {
    const existingKeys = new Set(
      schedule.map((r) => `${(r.invoiceNo || '').trim().toLowerCase()}|${(r.datePurchased || '').trim()}|${Math.round((Number(r.cost) || 0) * 100)}`),
    );
    const existingInvDesc = new Set(
      schedule
        .filter((r) => (r.invoiceNo || '').trim())
        .map((r) => `${(r.invoiceNo || '').trim().toLowerCase()}|${(r.description || '').trim().toLowerCase()}`),
    );
    return allDetectedAssetPurchases.filter((p) => {
      const k1 = `${p.invoiceNo.toLowerCase()}|${p.datePurchased}|${Math.round(p.cost * 100)}`;
      const k2 = `${p.invoiceNo.toLowerCase()}|${p.assetDescription.toLowerCase()}`;
      if (existingKeys.has(k1)) return false;
      if (p.invoiceNo && existingInvDesc.has(k2)) return false;
      return true;
    });
  }, [allDetectedAssetPurchases, schedule]);

  const handleImportPurchaseAsset = (p: DetectedAssetPurchase) => {
    if (!canEdit) return;
    const newEntry = {
      id: crypto.randomUUID(),
      datePurchased: p.datePurchased || asOfDate,
      invoiceNo: p.invoiceNo,
      description: p.assetDescription,
      cost: p.cost,
      usefulLifeYears: 5,
      salvageValue: 0,
      method: 'straight-line' as DepreciationMethod,
      itemDetail: p.itemDetail,
      supplierName: p.supplierName,
    } as AssetLapsingEntry;
    commitSchedule([...schedule, newEntry], true);
    showToast(`Added "${p.itemDetail}" under ${p.assetDescription}.`);
  };

  const handleSyncAllPurchases = () => {
    if (!canEdit || unlinkedAssetPurchases.length === 0) return;
    const added: AssetLapsingEntry[] = unlinkedAssetPurchases.map((p) => ({
      id: crypto.randomUUID(),
      datePurchased: p.datePurchased || asOfDate,
      invoiceNo: p.invoiceNo,
      description: p.assetDescription,
      cost: p.cost,
      usefulLifeYears: 5,
      salvageValue: 0,
      method: 'straight-line' as DepreciationMethod,
      itemDetail: p.itemDetail,
      supplierName: p.supplierName,
    } as AssetLapsingEntry));
    commitSchedule([...schedule, ...added], true);
    showToast(`Synced ${added.length} purchased asset${added.length === 1 ? '' : 's'} into the Lapsing Schedule.`);
  };

  // Group filtered schedule rows AND unlinked purchased assets under each Asset Description
  const groupedSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const groups = new Map<
      string,
      {
        key: string;
        label: string;
        rows: typeof filteredRows;
        unlinkedPurchases: DetectedAssetPurchase[];
        activeCost: number;
        priorAccumulated: number;
        currentYearDepreciation: number;
        endingAccumulated: number;
        netCarryingValue: number;
      }
    >();

    const ensureGroup = (rawDesc: string) => {
      const label = (rawDesc || '').trim() || 'Uncategorized Assets';
      const key = label.toLowerCase();
      let g = groups.get(key);
      if (!g) {
        g = {
          key,
          label,
          rows: [],
          unlinkedPurchases: [],
          activeCost: 0,
          priorAccumulated: 0,
          currentYearDepreciation: 0,
          endingAccumulated: 0,
          netCarryingValue: 0,
        };
        groups.set(key, g);
      }
      return g;
    };

    for (const item of filteredRows) {
      const g = ensureGroup(item.row.description);
      g.rows.push(item);
      if (!item.calc.isDisposedAsOf) {
        g.activeCost += Number(item.row.cost) || 0;
      }
      g.priorAccumulated += item.calc.priorAccumulated;
      g.currentYearDepreciation += item.calc.currentYearDepreciation;
      g.endingAccumulated += item.calc.endingAccumulated;
      g.netCarryingValue += item.calc.netCarryingValue;
    }

    if (statusFilter !== 'disposed') {
      for (const p of unlinkedAssetPurchases) {
        if (q && !`${p.assetDescription} ${p.itemDetail} ${p.supplierName} ${p.invoiceNo} ${p.datePurchased}`.toLowerCase().includes(q)) {
          continue;
        }
        const g = ensureGroup(p.assetDescription);
        g.unlinkedPurchases.push(p);
      }
    }

    return Array.from(groups.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [filteredRows, unlinkedAssetPurchases, searchQuery, statusFilter]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const totals = useMemo(() => {
    return computedRows.reduce(
      (acc, { row, calc }) => {
        const cost = Number(row.cost) || 0;
        if (!calc.isDisposedAsOf) {
          acc.activeCost += cost;
          acc.activeCount += 1;
          if (calc.isFullyDepreciated) acc.fullyDepreciatedCount += 1;
        } else {
          acc.disposedCount += 1;
        }
        acc.priorAccumulated += calc.priorAccumulated;
        acc.currentYearDepreciation += calc.currentYearDepreciation;
        acc.endingAccumulated += calc.endingAccumulated;
        acc.netCarryingValue += calc.netCarryingValue;
        return acc;
      },
      {
        activeCost: 0,
        priorAccumulated: 0,
        currentYearDepreciation: 0,
        endingAccumulated: 0,
        netCarryingValue: 0,
        activeCount: 0,
        disposedCount: 0,
        fullyDepreciatedCount: 0,
      }
    );
  }, [computedRows]);

  const jeLines = useMemo(
    () => buildDepreciationJE(schedule as DepreciableAsset[], asOfDate),
    [schedule, asOfDate]
  );
  const jeBalanced = jeLines.length === 2 && Math.abs(jeLines[0].debit - jeLines[1].credit) < 0.01;

  const legalName = getClientLegalDisplayName(currentClient);
  const clientAddress = [
    currentClient.substreet,
    currentClient.street,
    currentClient.barangay,
    currentClient.district,
    currentClient.city,
    currentClient.zipCode,
  ]
    .filter(Boolean)
    .join(', ');

  const handleExportCsv = () => {
    const headers = [
      'Date Purchased',
      'Invoice #',
      'Asset Description',
      'Method',
      'Status',
      'Cost',
      'Useful Life (Yrs)',
      'Salvage Value',
      'Prior Acc. Depreciation',
      'CY Depreciation',
      'Ending Acc. Depreciation',
      'Net Carrying Value',
      'Disposal Date',
      'Disposal Proceeds',
      'Disposal Gain / (Loss)',
    ];
    const rows: any[][] = [
      [legalName],
      ['FIXED ASSET LAPSING SCHEDULE'],
      [`As of ${formatDisplayDate(asOfDate)}`],
      [],
      headers,
      ...filteredRows.map(({ row, calc }) => [
        row.datePurchased || '',
        row.invoiceNo || '',
        row.description || '',
        DEPRECIATION_METHODS.find((m) => m.value === (row.method || 'straight-line'))?.label || 'Straight-Line',
        calc.isDisposedAsOf ? 'Disposed' : calc.isFullyDepreciated ? 'Fully Depreciated' : 'Active',
        Number((Number(row.cost) || 0).toFixed(2)),
        Number(row.usefulLifeYears) || 0,
        Number((Number(row.salvageValue) || 0).toFixed(2)),
        Number(calc.priorAccumulated.toFixed(2)),
        Number(calc.currentYearDepreciation.toFixed(2)),
        Number(calc.endingAccumulated.toFixed(2)),
        Number(calc.netCarryingValue.toFixed(2)),
        calc.isDisposedAsOf ? row.disposalDate || '' : '',
        calc.isDisposedAsOf ? Number((Number(row.disposalProceeds) || 0).toFixed(2)) : '',
        calc.isDisposedAsOf ? Number(calc.disposalGain.toFixed(2)) : '',
      ]),
      [
        'TOTAL (ACTIVE COST / ALL CY DEPR.)',
        '',
        '',
        '',
        '',
        Number(totals.activeCost.toFixed(2)),
        '',
        '',
        Number(totals.priorAccumulated.toFixed(2)),
        Number(totals.currentYearDepreciation.toFixed(2)),
        Number(totals.endingAccumulated.toFixed(2)),
        Number(totals.netCarryingValue.toFixed(2)),
        '',
        '',
        '',
      ],
    ];
    generateCSV(`asset-lapsing-schedule-${asOfDate}.csv`, rows);
  };

  // Live preview inside Dispose Modal
  const disposePreview = useMemo(() => {
    if (!disposeTarget) return null;
    const d = disposalDateInput || asOfDate;
    const nbv = netBookValue(disposeTarget as DepreciableAsset, d);
    const proceeds = Math.max(0, parseFloat(disposalProceedsInput) || 0);
    const gain = Math.round((proceeds - nbv) * 100) / 100;
    return { nbv, proceeds, gain };
  }, [disposeTarget, disposalDateInput, disposalProceedsInput, asOfDate]);

  return (
    <div className="w-full flex flex-col">
      <PageHeader
        title="Asset Lapsing Schedule"
        icon={<Wrench className="text-orange-500" />}
        centered
        actions={
          <div className="no-print flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <FileDown className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={() =>
                printReportPage('Fixed Asset Lapsing Schedule', {
                  orientation: 'landscape',
                  subtitle: `As of ${formatDisplayDate(asOfDate)}`,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-white px-3 py-2 text-xs font-bold text-white dark:text-slate-900 hover:opacity-90"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
          </div>
        }
      />

      <div className="p-4 md:p-6 flex-1">
        {/* Print-friendly formal report header */}
        <div className="text-center mb-5">
          <div className="text-lg font-bold uppercase tracking-wide text-slate-900 dark:text-white">
            {legalName}
          </div>
          {clientAddress && (
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{clientAddress}</div>
          )}
          {currentClient.tin && (
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              TIN: {currentClient.tin}
            </div>
          )}
          <div className="text-sm font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200 mt-2">
            Fixed Asset Lapsing Schedule
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            As of {formatDisplayDate(asOfDate)} · PAS 16 / PFRS for SMEs Sec. 17
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Active Asset Cost
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              ₱{formatCurrency(totals.activeCost)}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {totals.activeCount} active
              {totals.disposedCount > 0 ? ` · ${totals.disposedCount} disposed` : ''}
              {totals.fullyDepreciatedCount > 0 ? ` · ${totals.fullyDepreciatedCount} fully depr.` : ''}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Prior Acc. Depreciation
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-slate-700 dark:text-slate-200">
              ₱{formatCurrency(totals.priorAccumulated)}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Through Dec 31, {Number(asOfDate.slice(0, 4)) - 1}</div>
          </div>
          <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
              CY Depreciation (Auto-JE)
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-blue-700 dark:text-blue-300">
              ₱{formatCurrency(totals.currentYearDepreciation)}
            </div>
            <div className="text-[11px] text-blue-600/70 dark:text-blue-400/70 mt-0.5">
              Includes mid-year disposals
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
              Net Carrying Value
            </div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
              ₱{formatCurrency(totals.netCarryingValue)}
            </div>
            <div className="text-[11px] text-emerald-600/70 dark:text-emerald-400/70 mt-0.5">
              End Acc. Depr: ₱{formatCurrency(totals.endingAccumulated)}
            </div>
          </div>
        </div>

        {/* Interactive Toolbar (hidden on print) */}
        <div className="no-print flex flex-wrap justify-between items-center gap-3 mb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search asset or invoice #…"
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500 w-52"
              />
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-xs">
              {(['all', 'active', 'disposed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-md font-semibold capitalize transition-colors ${
                    statusFilter === st
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setGroupByDescription((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
                groupByDescription
                  ? 'bg-orange-500 text-white border-orange-500'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
              title="Group purchased assets under each Asset Description"
            >
              {groupByDescription ? <Layers className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
              {groupByDescription ? 'Grouped by Asset' : 'Flat List'}
            </button>
            {canEdit && unlinkedAssetPurchases.length > 0 && (
              <button
                type="button"
                onClick={handleSyncAllPurchases}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white transition-colors"
                title="Import detected Fixed Asset / PPE purchases into the Lapsing Schedule"
              >
                <Download className="w-3.5 h-3.5" />
                Sync Purchases ({unlinkedAssetPurchases.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowJE((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors ${
                showJE
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Calculator className="w-3.5 h-3.5" />
              Auto-JE
            </button>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">As of</label>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 rounded-lg outline-none"
            />
          </div>
        </div>

        {/* Auto-JE Preview Panel */}
        {showJE && (
          <div className="mb-4 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                Auto-Generated Depreciation Journal Entry (As of {asOfDate})
              </div>
              <button
                type="button"
                onClick={() => setShowJE(false)}
                className="no-print text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {jeLines.length === 0 ? (
              <div className="text-xs text-slate-500">No depreciation to record for the current year.</div>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-500 dark:text-slate-400 uppercase text-[10px]">
                    <th className="text-left py-1">Account</th>
                    <th className="text-right py-1">Debit</th>
                    <th className="text-right py-1">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {jeLines.map((l, i) => (
                    <tr key={i} className="border-t border-blue-100 dark:border-blue-900/40">
                      <td className={`py-1.5 ${l.debit > 0 ? 'pl-2 font-semibold' : 'pl-8 italic'}`}>
                        {l.accountName}
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {l.debit > 0 ? `₱${formatCurrency(l.debit)}` : '—'}
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {l.credit > 0 ? `₱${formatCurrency(l.credit)}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {jeBalanced && (
              <div className="mt-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                <Check className="w-3.5 h-3.5" />
                Balanced — Dr Depreciation Expense / Cr Accumulated Depreciation (matches Total CY Depreciation)
              </div>
            )}
          </div>
        )}

        {/* Main PAS 16 / BIR Lapsing Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <table className="w-full text-xs whitespace-nowrap min-w-[1240px]">
            <thead>
              <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase tracking-wider font-bold text-[10px]">
                <th className="px-3 py-3 text-left">Date Purchased</th>
                <th className="px-3 py-3 text-left">Invoice #</th>
                <th className="px-3 py-3 text-left">Asset Description / Purchased Asset</th>
                <th className="px-3 py-3 text-left">Method</th>
                <th className="px-3 py-3 text-right">Cost</th>
                <th className="px-3 py-3 text-right">Life (yr)</th>
                <th className="px-3 py-3 text-right">Salvage</th>
                <th className="px-3 py-3 text-right">Prior Acc. Depr.</th>
                <th className="px-3 py-3 text-right">CY Depreciation</th>
                <th className="px-3 py-3 text-right">End Acc. Depr.</th>
                <th className="px-3 py-3 text-right">Net Carrying Value</th>
                <th className="no-print px-2 py-3 w-20 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {((groupByDescription && groupedSections.length === 0) || (!groupByDescription && filteredRows.length === 0)) && (
                <tr>
                  <td colSpan={12} className="text-center py-14 text-slate-400">
                    {schedule.length === 0 && unlinkedAssetPurchases.length === 0
                      ? 'No assets yet. Click "Add Asset" below to start the lapsing schedule.'
                      : 'No assets match the current filter.'}
                  </td>
                </tr>
              )}
              {groupByDescription ? (
                groupedSections.map((group) => {
                  const isCollapsed = Boolean(collapsedGroups[group.key]);
                  const totalAssetCount = group.rows.length + group.unlinkedPurchases.length;
                  return (
                    <Fragment key={`grp-frag-${group.key}`}>
                      {/* Asset Description Group Header with Subtotals */}
                      <tr
                        key={`grp-${group.key}`}
                        className="bg-orange-50/70 dark:bg-orange-950/25 border-t-2 border-orange-200/70 dark:border-orange-900/50"
                      >
                        <td colSpan={4} className="px-3 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => toggleGroup(group.key)}
                              className="inline-flex items-center gap-1.5 text-left font-black text-slate-900 dark:text-white hover:text-orange-600 dark:hover:text-orange-400"
                            >
                              {isCollapsed ? (
                                <ChevronRight className="w-4 h-4 text-orange-500 shrink-0 no-print" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-orange-500 shrink-0 no-print" />
                              )}
                              <span>{group.label}</span>
                              <span className="ml-1 rounded-full bg-orange-100 dark:bg-orange-900/50 text-orange-800 dark:text-orange-300 px-2 py-0.5 text-[10px] font-bold">
                                {totalAssetCount} purchased {totalAssetCount === 1 ? 'asset' : 'assets'}
                              </span>
                            </button>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => handleAddRow(group.label === 'Uncategorized Assets' ? '' : group.label)}
                                className="no-print inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-bold text-orange-700 dark:text-orange-300 hover:bg-orange-100 dark:hover:bg-orange-900/40"
                                title={`Add purchased asset under ${group.label}`}
                              >
                                <Plus className="w-3 h-3" /> Add Asset
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                          {formatCurrency(group.activeCost)}
                        </td>
                        <td></td>
                        <td></td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                          {formatCurrency(group.priorAccumulated)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400">
                          {formatCurrency(group.currentYearDepreciation)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                          {formatCurrency(group.endingAccumulated)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400">
                          {formatCurrency(group.netCarryingValue)}
                        </td>
                        <td className="no-print"></td>
                      </tr>

                      {/* Purchased Assets nested under this Asset Description */}
                      {!isCollapsed &&
                        group.rows.map(({ row, calc, salvageExceedsCost }) => {
                          const locked = !canEdit || calc.isDisposedAsOf;
                          const matchedPurchase =
                            purchaseMetaByInvoice.get(`${(row.invoiceNo || '').trim().toLowerCase()}|${(row.description || '').trim().toLowerCase()}`) ||
                            ((row.invoiceNo || '').trim() ? purchaseMetaByInvoice.get((row.invoiceNo || '').trim().toLowerCase()) : undefined);
                          const extraDetail = (row as any).itemDetail || matchedPurchase?.itemDetail || '';
                          const extraSupplier = (row as any).supplierName || matchedPurchase?.supplierName || '';
                          return (
                            <tr
                              key={row.id}
                              className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors ${
                                calc.isDisposedAsOf ? 'bg-slate-50/60 dark:bg-slate-900/50 text-slate-500' : ''
                              }`}
                            >
                              <td className="pl-5 pr-1 py-1 border-l-2 border-orange-300/70 dark:border-orange-800/60">
                                <input
                                  type="date"
                                  disabled={locked}
                                  value={row.datePurchased}
                                  onChange={(e) => handleUpdateRow(row.id, 'datePurchased', e.target.value)}
                                  className="w-full bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                                />
                              </td>
                              <td className="px-1 py-1">
                                <input
                                  type="text"
                                  disabled={locked}
                                  value={row.invoiceNo}
                                  onChange={(e) => handleUpdateRow(row.id, 'invoiceNo', e.target.value)}
                                  placeholder="INV-001"
                                  className="w-24 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                                />
                              </td>
                              <td className="px-1 py-1">
                                <div className="flex flex-col">
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      disabled={locked}
                                      value={row.description}
                                      onChange={(e) => handleUpdateRow(row.id, 'description', e.target.value)}
                                      placeholder="Asset description"
                                      className="w-44 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1 outline-none disabled:opacity-70 font-medium"
                                    />
                                    {calc.isFullyDepreciated && (
                                      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-500">
                                        Fully Depr.
                                      </span>
                                    )}
                                  </div>
                                  {(extraDetail || extraSupplier) && (
                                    <div className="px-2 text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[240px]" title={`${extraDetail}${extraSupplier ? ` · ${extraSupplier}` : ''}`}>
                                      {extraDetail}
                                      {extraSupplier && !extraDetail.includes(extraSupplier) ? ` · ${extraSupplier}` : ''}
                                    </div>
                                  )}
                                </div>
                              </td>
                              <td className="px-1 py-1">
                                <select
                                  disabled={locked}
                                  value={row.method || 'straight-line'}
                                  onChange={(e) => handleUpdateRow(row.id, 'method', e.target.value as DepreciationMethod)}
                                  className="bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none text-xs disabled:opacity-70"
                                >
                                  {DEPRECIATION_METHODS.map((m) => (
                                    <option key={m.value} value={m.value}>
                                      {m.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="px-1 py-1">
                                <input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  disabled={locked}
                                  value={row.cost || ''}
                                  onChange={(e) => handleUpdateRow(row.id, 'cost', parseFloat(e.target.value) || 0)}
                                  placeholder="0.00"
                                  className="w-28 text-right font-mono tabular-nums bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                                />
                              </td>
                              <td className="px-1 py-1">
                                <input
                                  type="number"
                                  min={0}
                                  step="1"
                                  disabled={locked}
                                  value={row.usefulLifeYears || ''}
                                  onChange={(e) => handleUpdateRow(row.id, 'usefulLifeYears', parseFloat(e.target.value) || 0)}
                                  placeholder="5"
                                  className="w-14 text-right font-mono tabular-nums bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                                />
                              </td>
                              <td className="px-1 py-1">
                                <div className="flex items-center justify-end gap-1">
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    disabled={locked}
                                    value={row.salvageValue || ''}
                                    onChange={(e) => handleUpdateRow(row.id, 'salvageValue', parseFloat(e.target.value) || 0)}
                                    placeholder="0.00"
                                    className={`w-24 text-right font-mono tabular-nums bg-transparent border rounded-lg px-2 py-1.5 outline-none disabled:opacity-70 ${
                                      salvageExceedsCost
                                        ? 'border-amber-400 text-amber-700 dark:text-amber-300'
                                        : 'border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500'
                                    }`}
                                  />
                                  {salvageExceedsCost && (
                                    <span className="no-print text-amber-500" title="Salvage value exceeds cost; depreciation is clamped to 0.">
                                      <AlertTriangle className="w-3.5 h-3.5" />
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {formatCurrency(calc.priorAccumulated)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                                {formatCurrency(calc.currentYearDepreciation)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                {formatCurrency(calc.endingAccumulated)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
                                {formatCurrency(calc.netCarryingValue)}
                                {calc.isDisposedAsOf && (
                                  <div className={`text-[10px] font-semibold ${calc.disposalGain >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                    Disposed {row.disposalDate ? `(${row.disposalDate})` : ''} · {calc.disposalGain >= 0 ? 'Gain' : 'Loss'} ₱{formatCurrency(Math.abs(calc.disposalGain))}
                                  </div>
                                )}
                              </td>
                              <td className="no-print px-2 py-1.5 text-center whitespace-nowrap">
                                {!calc.isDisposedAsOf ? (
                                  <button type="button" onClick={() => openDisposeModal(row)} disabled={!canEdit} className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed" title={canEdit ? 'Dispose asset' : 'Edit Transactions permission required'}>
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                ) : (
                                  <button type="button" onClick={() => handleRestoreAsset(row)} disabled={!canEdit} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed" title={canEdit ? 'Undo disposal / restore asset' : 'Edit Transactions permission required'}>
                                    <RotateCcw className="w-4 h-4" />
                                  </button>
                                )}
                                <button type="button" onClick={() => setDeleteTarget(row)} disabled={!canDelete} title={canDelete ? 'Delete asset row' : 'Delete Transactions permission not granted'} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                                  <X className="w-4 h-4" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}

                      {/* Unlinked Purchased Assets detected from Purchases under this Asset Description */}
                      {!isCollapsed &&
                        group.unlinkedPurchases.map((p) => (
                          <tr
                            key={`purch-${p.key}`}
                            className="bg-cyan-50/40 dark:bg-cyan-950/20 hover:bg-cyan-50/80 dark:hover:bg-cyan-950/35 transition-colors"
                          >
                            <td className="pl-5 pr-3 py-2 font-mono text-slate-600 dark:text-slate-300 border-l-2 border-cyan-400">
                              {p.datePurchased || '—'}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-700 dark:text-slate-200">
                              {p.invoiceNo || '—'}
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-slate-800 dark:text-slate-100">{p.itemDetail}</span>
                                <span className="rounded-full bg-cyan-100 dark:bg-cyan-900/50 text-cyan-800 dark:text-cyan-300 px-1.5 py-0.5 text-[9px] font-bold uppercase">
                                  From Purchases
                                </span>
                              </div>
                              {p.supplierName && (
                                <div className="text-[10px] text-slate-500 dark:text-slate-400">Supplier: {p.supplierName}</div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-slate-400 italic">Not scheduled</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-cyan-800 dark:text-cyan-300">
                              {formatCurrency(p.cost)}
                            </td>
                            <td colSpan={6} className="px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                              Detected in Purchases under <span className="font-semibold">{p.assetDescription}</span> — add to schedule to compute depreciation.
                            </td>
                            <td className="no-print px-2 py-2 text-center">
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => handleImportPurchaseAsset(p)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white px-2 py-1 text-[10px] font-bold"
                                  title="Add this purchased asset to the lapsing schedule"
                                >
                                  <Plus className="w-3 h-3" /> Add
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                    </Fragment>
                  );
                })
              ) : filteredRows.map(({ row, calc, salvageExceedsCost }) => {
                const locked = !canEdit || calc.isDisposedAsOf;
                return (
                  <tr
                    key={row.id}
                    className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors ${
                      calc.isDisposedAsOf ? 'bg-slate-50/60 dark:bg-slate-900/50 text-slate-500' : ''
                    }`}
                  >
                    <td className="px-1 py-1">
                      <input
                        type="date"
                        disabled={locked}
                        value={row.datePurchased}
                        onChange={(e) => handleUpdateRow(row.id, 'datePurchased', e.target.value)}
                        className="w-full bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <input
                        type="text"
                        disabled={locked}
                        value={row.invoiceNo}
                        onChange={(e) => handleUpdateRow(row.id, 'invoiceNo', e.target.value)}
                        placeholder="INV-001"
                        className="w-24 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          disabled={locked}
                          value={row.description}
                          onChange={(e) => handleUpdateRow(row.id, 'description', e.target.value)}
                          placeholder="Asset description"
                          className="w-44 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                        />
                        {calc.isFullyDepreciated && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-500">
                            Fully Depr.
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-1 py-1">
                      <select
                        disabled={locked}
                        value={row.method || 'straight-line'}
                        onChange={(e) => handleUpdateRow(row.id, 'method', e.target.value as DepreciationMethod)}
                        className="bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none text-xs disabled:opacity-70"
                      >
                        {DEPRECIATION_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-1 py-1">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        disabled={locked}
                        value={row.cost || ''}
                        onChange={(e) => handleUpdateRow(row.id, 'cost', parseFloat(e.target.value) || 0)}
                        placeholder="0.00"
                        className="w-28 text-right font-mono tabular-nums bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <input
                        type="number"
                        min={0}
                        step="1"
                        disabled={locked}
                        value={row.usefulLifeYears || ''}
                        onChange={(e) => handleUpdateRow(row.id, 'usefulLifeYears', parseFloat(e.target.value) || 0)}
                        placeholder="5"
                        className="w-14 text-right font-mono tabular-nums bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 rounded-lg px-2 py-1.5 outline-none disabled:opacity-70"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <div className="flex items-center justify-end gap-1">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          disabled={locked}
                          value={row.salvageValue || ''}
                          onChange={(e) => handleUpdateRow(row.id, 'salvageValue', parseFloat(e.target.value) || 0)}
                          placeholder="0.00"
                          className={`w-24 text-right font-mono tabular-nums bg-transparent border rounded-lg px-2 py-1.5 outline-none disabled:opacity-70 ${
                            salvageExceedsCost
                              ? 'border-amber-400 text-amber-700 dark:text-amber-300'
                              : 'border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500'
                          }`}
                        />
                        {salvageExceedsCost && (
                          <span
                            className="no-print text-amber-500"
                            title="Salvage value exceeds cost; depreciation is clamped to 0."
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {formatCurrency(calc.priorAccumulated)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                      {formatCurrency(calc.currentYearDepreciation)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatCurrency(calc.endingAccumulated)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
                      {formatCurrency(calc.netCarryingValue)}
                      {calc.isDisposedAsOf && (
                        <div
                          className={`text-[10px] font-semibold ${
                            calc.disposalGain >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          Disposed {row.disposalDate ? `(${row.disposalDate})` : ''} ·{' '}
                          {calc.disposalGain >= 0 ? 'Gain' : 'Loss'} ₱{formatCurrency(Math.abs(calc.disposalGain))}
                        </div>
                      )}
                    </td>
                    <td className="no-print px-2 py-1.5 text-center whitespace-nowrap">
                      {!calc.isDisposedAsOf ? (
                        <button
                          type="button"
                          onClick={() => openDisposeModal(row)}
                          disabled={!canEdit}
                          className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                          title={canEdit ? 'Dispose asset' : 'Edit Transactions permission required'}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRestoreAsset(row)}
                          disabled={!canEdit}
                          className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                          title={canEdit ? 'Undo disposal / restore asset' : 'Edit Transactions permission required'}
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(row)}
                        disabled={!canDelete}
                        title={canDelete ? 'Delete asset row' : 'Delete Transactions permission not granted'}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {schedule.length > 0 && (
              <tfoot className="bg-slate-50 dark:bg-slate-800/60 font-bold text-slate-800 dark:text-slate-100 border-t-2 border-slate-300 dark:border-slate-700">
                <tr className="border-double">
                  <td colSpan={4} className="px-3 py-3 text-right uppercase text-[11px]">
                    Totals (Active Cost / Schedule Depr.):
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">{formatCurrency(totals.activeCost)}</td>
                  <td></td>
                  <td></td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatCurrency(totals.priorAccumulated)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400">
                    {formatCurrency(totals.currentYearDepreciation)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatCurrency(totals.endingAccumulated)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatCurrency(totals.netCarryingValue)}
                  </td>
                  <td className="no-print"></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={() => handleAddRow()}
            className="no-print mt-4 inline-flex items-center gap-1.5 px-4 py-2.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold rounded-xl transition shadow-sm shadow-orange-500/20"
          >
            <Plus className="w-4 h-4" />
            Add Asset
          </button>
        )}
      </div>

      {/* Dispose Asset Modal */}
      <Modal
        open={Boolean(disposeTarget)}
        onClose={() => setDisposeTarget(null)}
        title="Dispose Fixed Asset"
        description={
          disposeTarget
            ? `Record disposal of "${disposeTarget.description || 'Unnamed Asset'}" and calculate gain or loss under PAS 16.`
            : undefined
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDisposeTarget(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDispose}
              className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
            >
              Confirm Disposal
            </button>
          </div>
        }
      >
        {disposeTarget && disposePreview && (
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">Disposal Date</label>
              <input
                type="date"
                value={disposalDateInput}
                onChange={(e) => setDisposalDateInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Disposal Proceeds (₱)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={disposalProceedsInput}
                onChange={(e) => setDisposalProceedsInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-right font-mono tabular-nums text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-500">Net Book Value at Disposal:</span>
                <span className="font-mono tabular-nums font-semibold">₱{formatCurrency(disposePreview.nbv)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Disposal Proceeds:</span>
                <span className="font-mono tabular-nums font-semibold">₱{formatCurrency(disposePreview.proceeds)}</span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-slate-200 dark:border-slate-700 font-bold">
                <span>{disposePreview.gain >= 0 ? 'Gain on Disposal:' : 'Loss on Disposal:'}</span>
                <span
                  className={`font-mono tabular-nums ${
                    disposePreview.gain >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  ₱{formatCurrency(Math.abs(disposePreview.gain))}
                </span>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Fixed Asset"
        description={`Remove "${deleteTarget?.description || 'this asset'}" permanently from the lapsing schedule?`}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDelete}
              className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
            >
              Delete Asset
            </button>
          </div>
        }
      >
        <p className="text-xs text-slate-600 dark:text-slate-300">
          If the asset was sold or retired, use <b>Dispose</b> instead so prior and current-year depreciation history is preserved.
        </p>
      </Modal>
    </div>
  );
}
