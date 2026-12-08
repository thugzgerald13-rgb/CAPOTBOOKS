import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Briefcase,
  Building2,
  CheckCircle2,
  Disc,
  Download,
  FileCheck2,
  FileSpreadsheet,
  HardDrive,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import type { Client } from '../types';
import {
  type AnnexARow,
  type AnnexB1Row,
  type AnnexBRow,
  type AnnexCRow,
  type BirInventoryComplianceWorkbook,
  type BirInventoryIndustry,
  type ComplianceFilingStatus,
  type InventoryCostingMethod,
  type InventoryLocationCode,
  type SubmissionMediaType,
  applicableSchedulesLabel,
  buildMultiClientInventoryBatchPacketHtml,
  buildSingleClientInventoryPacketHtml,
  computeAnnexARowCost,
  computeAnnexB1Totals,
  computeAnnexBRow,
  computeAnnexCRow,
  createEmptyBirInventoryWorkbook,
  exportBirInventoryExcel,
  exportFirmMasterComplianceRegister,
  fetchCapotInventoryAsAnnexA,
  formatTinDashed,
  importAnnexAFromExcel,
  loadBirInventoryWorkbook,
  saveBirInventoryWorkbook,
  summarizeBirInventoryWorkbook,
} from '../lib/birInventoryCompliance';

type EditionMode = 'business' | 'firm';
type EditorTab = 'schedule' | 'annex_b1' | 'annex_d';

const fmtPeso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtNum = (n: number) =>
  (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STATUS_META: Record<ComplianceFilingStatus, { label: string; cls: string }> = {
  not_started: { label: 'Not Started', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  in_progress: { label: 'In Progress', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  ready: { label: 'Ready to File', cls: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300' },
  filed: { label: 'Filed with RDO', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
};

const INDUSTRY_OPTIONS: { value: BirInventoryIndustry; label: string; annex: string }[] = [
  { value: 'retail_manufacturing', label: 'Retail / Manufacturing', annex: 'Annex A' },
  { value: 'real_estate', label: 'Real Estate', annex: 'Annexes B & B-1' },
  { value: 'construction', label: 'Construction', annex: 'Annex C' },
  { value: 'exempt_service', label: 'Exempt / Pure Service', annex: 'N/A' },
];

const LOCATION_CODES: { value: InventoryLocationCode; label: string }[] = [
  { value: 'O', label: 'O — Owned Warehouse' },
  { value: 'CH', label: 'CH — Consignment Held' },
  { value: 'P', label: 'P — Parked / Related Party' },
  { value: 'CO', label: 'CO — Consignment Out' },
];

const COSTING_METHODS: InventoryCostingMethod[] = [
  'FIFO',
  'Weighted Average',
  'Standard Costing',
  'Specific Identification',
];

function openPrintWindow(html: string) {
  const win = window.open('', '_blank', 'width=1024,height=780');
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  setTimeout(() => {
    win.focus();
    win.print();
  }, 350);
  return true;
}

function clientAddressLine(client?: Partial<Client> | null): string {
  if (!client) return '';
  return [
    client.substreet,
    client.street,
    client.barangay,
    client.district,
    client.city,
    client.zipCode,
  ]
    .filter(Boolean)
    .join(', ');
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function BirInventoryCompliance() {
  const { user, isAdmin, userRole } = useAuth();
  const { clients, currentClient } = useAccounting();

  const clientList: Client[] = useMemo(() => {
    const arr = Object.values(clients || {}) as Client[];
    return arr.sort((a, b) =>
      String(a.registeredName || a.name || '').localeCompare(String(b.registeredName || b.name || '')),
    );
  }, [clients]);

  const currentYear = new Date().getFullYear();
  const [taxYear, setTaxYear] = useState<number>(currentYear - 1);

  // Two custom editions: Business (Single Company) vs Accounting Firm / Bookkeeper (Multi-Client Batch)
  const [edition, setEdition] = useState<EditionMode>(() => {
    const r = String(userRole || '').toLowerCase();
    if (r === 'accountant' || r === 'bookkeeper') return 'firm';
    return 'business';
  });

  // Active client being edited in Single-Client Workbench (either Business Edition or drilled-down from Firm Edition)
  const [editingClientId, setEditingClientId] = useState<string>(() => currentClient?.id || clientList[0]?.id || '');
  const [drilledFromFirm, setDrilledFromFirm] = useState<boolean>(false);

  // Loaded workbooks keyed by `${clientId}:${taxYear}`
  const [workbooks, setWorkbooks] = useState<Record<string, BirInventoryComplianceWorkbook>>({});
  const [loadingClient, setLoadingClient] = useState<boolean>(false);
  const [loadingPortfolio, setLoadingPortfolio] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [syncingInv, setSyncingInv] = useState<boolean>(false);
  const [editorTab, setEditorTab] = useState<EditorTab>('schedule');
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // Firm Edition filters & batch selection
  const [firmSearch, setFirmSearch] = useState<string>('');
  const [firmStatusFilter, setFirmStatusFilter] = useState<'all' | ComplianceFilingStatus>('all');
  const [selectedClientIds, setSelectedClientIds] = useState<Record<string, boolean>>({});

  const excelInputRef = useRef<HTMLInputElement | null>(null);

  // Keep editingClientId synced when currentClient changes in Business Edition
  useEffect(() => {
    if (edition === 'business' && !drilledFromFirm && currentClient?.id) {
      setEditingClientId(currentClient.id);
    } else if (!editingClientId && clientList[0]?.id) {
      setEditingClientId(clientList[0].id);
    }
  }, [edition, drilledFromFirm, currentClient?.id, clientList, editingClientId]);

  const activeClient: Client | undefined = useMemo(() => {
    return clientList.find((c) => c.id === editingClientId) || currentClient || clientList[0];
  }, [clientList, editingClientId, currentClient]);

  const wbKey = (cid: string, yr: number) => `${cid}:${yr}`;

  const activeWorkbook: BirInventoryComplianceWorkbook | null = useMemo(() => {
    if (!activeClient) return null;
    return workbooks[wbKey(activeClient.id, taxYear)] || createEmptyBirInventoryWorkbook(activeClient.id, taxYear, activeClient);
  }, [activeClient, workbooks, taxYear]);

  // Load active client's workbook
  useEffect(() => {
    if (!isAdmin || !activeClient) return;
    let cancelled = false;
    setLoadingClient(true);
    loadBirInventoryWorkbook(activeClient.id, taxYear, activeClient)
      .then(({ workbook }) => {
        if (!cancelled) {
          setWorkbooks((prev) => ({ ...prev, [wbKey(activeClient.id, taxYear)]: workbook }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingClient(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, activeClient?.id, taxYear]);

  // Load all clients' workbooks when in Firm Edition
  useEffect(() => {
    if (!isAdmin || edition !== 'firm' || clientList.length === 0) return;
    let cancelled = false;
    setLoadingPortfolio(true);
    Promise.all(
      clientList.map(async (c) => {
        const { workbook } = await loadBirInventoryWorkbook(c.id, taxYear, c);
        return { id: c.id, workbook };
      }),
    )
      .then((results) => {
        if (cancelled) return;
        setWorkbooks((prev) => {
          const next = { ...prev };
          for (const item of results) {
            next[wbKey(item.id, taxYear)] = item.workbook;
          }
          return next;
        });
      })
      .finally(() => {
        if (!cancelled) setLoadingPortfolio(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, edition, clientList, taxYear]);

  // Defense-in-depth dev-only gate
  if (!isAdmin) {
    return (
      <div className="mt-6 rounded-2xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900 p-8 text-center shadow-sm">
        <ShieldCheck className="w-10 h-10 mx-auto text-amber-600 mb-3" />
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">Developer-Only Preview</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          BIR Inventory Compliance (RMC No. 8-2023 / RMC No. 57-2015) is currently restricted to the developer account during testing.
        </p>
      </div>
    );
  }

  const flash = (kind: 'ok' | 'err' | 'info', text: string) => {
    setBanner({ kind, text });
    setTimeout(() => {
      setBanner((curr) => (curr?.text === text ? null : curr));
    }, 5500);
  };

  const updateActiveWorkbook = (updater: (wb: BirInventoryComplianceWorkbook) => BirInventoryComplianceWorkbook) => {
    if (!activeClient) return;
    const key = wbKey(activeClient.id, taxYear);
    setWorkbooks((prev) => {
      const current = prev[key] || createEmptyBirInventoryWorkbook(activeClient.id, taxYear, activeClient);
      return { ...prev, [key]: updater(current) };
    });
  };

  const handleSaveWorkbook = async (targetWb?: BirInventoryComplianceWorkbook) => {
    const wbToSave = targetWb || activeWorkbook;
    if (!wbToSave) return;
    setSaving(true);
    try {
      const res = await saveBirInventoryWorkbook(wbToSave, user?.id);
      if (res.savedTo === 'supabase') {
        flash('ok', `Saved BIR Inventory Compliance (${wbToSave.taxYear}) to Supabase cloud.`);
      } else {
        flash('info', `Saved locally (run bir_inventory_compliance.sql in Supabase to enable cloud sync).`);
      }
    } catch (e: any) {
      flash('err', `Save failed: ${e?.message || 'Unknown error'}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSyncCapotInventory = async () => {
    if (!activeClient || !activeWorkbook) return;
    setSyncingInv(true);
    try {
      const res = await fetchCapotInventoryAsAnnexA(activeClient.id, clientAddressLine(activeClient));
      if (res.error) {
        flash('err', `Inventory sync error: ${res.error}`);
        return;
      }
      if (res.rows.length === 0) {
        flash('info', 'No items found in CAPOTBOOKS Inventory for this client. Add items manually or import Excel.');
        return;
      }
      updateActiveWorkbook((wb) => ({
        ...wb,
        industry: 'retail_manufacturing',
        filingStatus: wb.filingStatus === 'not_started' ? 'in_progress' : wb.filingStatus,
        annexA: res.rows,
      }));
      flash('ok', `Synced ${res.rows.length} inventory item(s) from CAPOTBOOKS Inventory into Annex A.`);
    } finally {
      setSyncingInv(false);
    }
  };

  const handleImportAnnexAExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeClient) return;
    try {
      const buf = await file.arrayBuffer();
      const rows = importAnnexAFromExcel(buf, clientAddressLine(activeClient));
      if (rows.length === 0) {
        flash('err', 'No Annex A inventory rows detected in that spreadsheet.');
        return;
      }
      updateActiveWorkbook((wb) => ({
        ...wb,
        industry: 'retail_manufacturing',
        filingStatus: wb.filingStatus === 'not_started' ? 'in_progress' : wb.filingStatus,
        annexA: rows,
      }));
      flash('ok', `Imported ${rows.length} Annex A inventory row(s) from ${file.name}.`);
    } catch (err: any) {
      flash('err', `Excel import failed: ${err?.message || 'Invalid file'}`);
    }
  };

  const handleExportSingleExcel = (wb: BirInventoryComplianceWorkbook, client: Client) => {
    try {
      exportBirInventoryExcel(wb, client);
      flash('ok', `Downloaded official BIR Excel workbook for ${client.registeredName || client.name}.`);
    } catch (err: any) {
      flash('err', `Excel export failed: ${err?.message || 'Error'}`);
    }
  };

  const handlePrintSinglePacket = (wb: BirInventoryComplianceWorkbook, client: Client) => {
    const html = buildSingleClientInventoryPacketHtml(wb, client);
    if (!openPrintWindow(html)) {
      flash('err', 'Pop-up blocked. Please allow pop-ups to print the Annex D & Transmittal packet.');
    }
  };

  // Firm portfolio items
  const firmItems = useMemo(() => {
    const q = firmSearch.trim().toLowerCase();
    return clientList
      .map((client) => {
        const wb = workbooks[wbKey(client.id, taxYear)] || createEmptyBirInventoryWorkbook(client.id, taxYear, client);
        const summary = summarizeBirInventoryWorkbook(wb);
        return { client, workbook: wb, summary };
      })
      .filter(({ client, workbook }) => {
        if (firmStatusFilter !== 'all' && workbook.filingStatus !== firmStatusFilter) return false;
        if (!q) return true;
        const hay = `${client.registeredName || ''} ${client.name || ''} ${client.tin || ''} ${client.rdoCode || ''}`.toLowerCase();
        return hay.includes(q);
      });
  }, [clientList, workbooks, taxYear, firmSearch, firmStatusFilter]);

  const selectedFirmItems = useMemo(
    () => firmItems.filter((item) => selectedClientIds[item.client.id]),
    [firmItems, selectedClientIds],
  );

  const firmStats = useMemo(() => {
    let filed = 0;
    let ready = 0;
    let inProgress = 0;
    let notStarted = 0;
    for (const c of clientList) {
      const wb = workbooks[wbKey(c.id, taxYear)];
      const st = wb?.filingStatus || 'not_started';
      if (st === 'filed') filed++;
      else if (st === 'ready') ready++;
      else if (st === 'in_progress') inProgress++;
      else notStarted++;
    }
    return { total: clientList.length, filed, ready, inProgress, notStarted };
  }, [clientList, workbooks, taxYear]);

  const handleFirmInlineUpdate = async (
    client: Client,
    patch: Partial<BirInventoryComplianceWorkbook> & { mediaType?: SubmissionMediaType },
  ) => {
    const key = wbKey(client.id, taxYear);
    const current = workbooks[key] || createEmptyBirInventoryWorkbook(client.id, taxYear, client);
    const updated: BirInventoryComplianceWorkbook = {
      ...current,
      ...patch,
      signatory: patch.mediaType
        ? { ...current.signatory, mediaType: patch.mediaType }
        : current.signatory,
    };
    setWorkbooks((prev) => ({ ...prev, [key]: updated }));
    await saveBirInventoryWorkbook(updated, user?.id);
  };

  const handleBatchPrintPackets = () => {
    if (selectedFirmItems.length === 0) {
      flash('info', 'Select at least one client using the checkboxes first.');
      return;
    }
    const html = buildMultiClientInventoryBatchPacketHtml(
      selectedFirmItems.map(({ client, workbook }) => ({ client, workbook })),
      taxYear,
    );
    if (!openPrintWindow(html)) {
      flash('err', 'Pop-up blocked. Please allow pop-ups to print the multi-client compliance packet.');
    }
  };

  const handleBatchExportExcels = () => {
    if (selectedFirmItems.length === 0) {
      flash('info', 'Select at least one client using the checkboxes first.');
      return;
    }
    let exported = 0;
    for (const { client, workbook } of selectedFirmItems) {
      if (workbook.industry === 'exempt_service') continue;
      exportBirInventoryExcel(workbook, client);
      exported++;
    }
    flash('ok', `Exported ${exported} BIR Annex Excel workbook(s) ready for USB Flash Drive / DVD-R submission.`);
  };

  const handleExportMasterRegister = () => {
    const allItems = clientList.map((client) => ({
      client,
      workbook: workbooks[wbKey(client.id, taxYear)] || createEmptyBirInventoryWorkbook(client.id, taxYear, client),
    }));
    exportFirmMasterComplianceRegister(allItems, taxYear);
    flash('ok', `Exported Firm-Wide BIR Inventory Compliance Master Register (${taxYear}).`);
  };

  const showFirmHub = edition === 'firm' && !drilledFromFirm;
  const activeSummary = activeWorkbook ? summarizeBirInventoryWorkbook(activeWorkbook) : null;

  // Row mutators
  const addAnnexARow = () => {
    updateActiveWorkbook((wb) => ({
      ...wb,
      filingStatus: wb.filingStatus === 'not_started' ? 'in_progress' : wb.filingStatus,
      annexA: [
        ...wb.annexA,
        {
          id: makeId('a'),
          productCode: '',
          itemDescription: '',
          locationAddress: clientAddressLine(activeClient),
          locationCode: 'O',
          locationRemarks: '',
          valuationMethod: 'FIFO',
          unitPrice: 0,
          quantityInStock: 0,
          unitOfMeasurement: 'pcs',
          totalWeightOrVolume: '',
        },
      ],
    }));
  };

  const addAnnexBRow = () => {
    updateActiveWorkbook((wb) => ({
      ...wb,
      filingStatus: wb.filingStatus === 'not_started' ? 'in_progress' : wb.filingStatus,
      annexB: [
        ...wb.annexB,
        {
          id: makeId('b'),
          projectName: '',
          projectedRevenue: 0,
          actualCostPrior: 0,
          actualCostCurrent: 0,
          estCostToComplete: 0,
          realizedProfitPrior: 0,
          unitsAvailable: 0,
          unitsSoldPrior: 0,
          unitsSoldCurrent: 0,
          manualCollectionsT: 0,
        },
      ],
    }));
  };

  const addAnnexB1Row = () => {
    updateActiveWorkbook((wb) => ({
      ...wb,
      filingStatus: wb.filingStatus === 'not_started' ? 'in_progress' : wb.filingStatus,
      annexB1: [
        ...wb.annexB1,
        {
          id: makeId('b1'),
          projectName: '',
          arBegDeferred: 0,
          arBegInstPrincipal: 0,
          arBegInstInterest: 0,
          arBegVat: 0,
          arBegZeroRated: 0,
          arBegExempt: 0,
          salesCash: 0,
          salesDeferred: 0,
          salesInstPrincipal: 0,
          salesInstInterest: 0,
          salesZeroRated: 0,
          salesExempt: 0,
          collCash: 0,
          collDeferred: 0,
          collInstPrincipal: 0,
          collInstInterest: 0,
          collVat: 0,
          collZeroRated: 0,
          collExempt: 0,
          arEndDeferred: 0,
          arEndInstPrincipal: 0,
          arEndInstInterest: 0,
          arEndVat: 0,
          arEndZeroRated: 0,
          arEndExempt: 0,
        },
      ],
    }));
  };

  const addAnnexCRow = () => {
    updateActiveWorkbook((wb) => ({
      ...wb,
      filingStatus: wb.filingStatus === 'not_started' ? 'in_progress' : wb.filingStatus,
      annexC: [
        ...wb.annexC,
        {
          id: makeId('c'),
          projectName: '',
          clientName: '',
          contractPrice: 0,
          arBegNetVat: 0,
          arBegVat: 0,
          billingsCurrent: 0,
          collectionsCurrent: 0,
          arEndNetVat: 0,
          arEndVat: 0,
          totalEstProjectCost: 0,
          costIncurredToDate: 0,
          realizedProfitPrior: 0,
        },
      ],
    }));
  };

  return (
    <div className="space-y-5 pb-10">
      {/* Top Header + Dev-Only Badge + 2-Edition Switcher */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 dark:bg-amber-900/40 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                <ShieldCheck className="w-3.5 h-3.5" />
                DEV ONLY PREVIEW
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 dark:bg-indigo-900/40 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                RMC No. 8-2023 · Amending RMC No. 57-2015
              </span>
            </div>
            <h1 className="mt-2 text-xl md:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              BIR Inventory Compliance Center
            </h1>
            <p className="mt-1 text-xs md:text-sm text-slate-500 dark:text-slate-400">
              Annual Inventory Lists & Schedules (Annexes A, B, B-1, C), Notarized Annex D Sworn Declaration, RDO Transmittal &amp; USB/DVD-R Labels.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Tax Year Picker */}
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3 py-1.5">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Tax Year</span>
              <select
                value={taxYear}
                onChange={(e) => setTaxYear(Number(e.target.value))}
                className="bg-transparent text-sm font-bold text-slate-900 dark:text-white outline-none"
              >
                {[currentYear, currentYear - 1, currentYear - 2, currentYear - 3].map((yr) => (
                  <option key={yr} value={yr} className="dark:bg-slate-900">
                    {yr} (Due Jan 30, {yr + 1})
                  </option>
                ))}
              </select>
            </div>

            {/* 2 Custom Editions Switcher */}
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => {
                  setEdition('business');
                  setDrilledFromFirm(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  edition === 'business'
                    ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                Business Edition
              </button>
              <button
                type="button"
                onClick={() => {
                  setEdition('firm');
                  setDrilledFromFirm(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  edition === 'firm'
                    ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Briefcase className="w-3.5 h-3.5" />
                Accounting Firm / Bookkeeper Edition
              </button>
            </div>
          </div>
        </div>

        {banner && (
          <div
            className={`mt-4 flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold ${
              banner.kind === 'ok'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                : banner.kind === 'err'
                ? 'bg-rose-50 text-rose-800 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                : 'bg-sky-50 text-sky-800 border border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800'
            }`}
          >
            {banner.kind === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}
      </div>

      {/* ====================================================================
          EDITION 2: ACCOUNTING FIRM / BOOKKEEPER MULTI-CLIENT COMPLIANCE HUB
         ==================================================================== */}
      {showFirmHub ? (
        <div className="space-y-4">
          {/* Firm KPI Summary */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-semibold uppercase text-slate-500">Total Clients</div>
              <div className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">{firmStats.total}</div>
            </div>
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 p-4">
              <div className="text-[11px] font-semibold uppercase text-emerald-700 dark:text-emerald-400">Filed with RDO</div>
              <div className="mt-1 text-2xl font-extrabold text-emerald-700 dark:text-emerald-300">{firmStats.filed}</div>
            </div>
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/50 dark:bg-indigo-950/20 p-4">
              <div className="text-[11px] font-semibold uppercase text-indigo-700 dark:text-indigo-400">Ready to File</div>
              <div className="mt-1 text-2xl font-extrabold text-indigo-700 dark:text-indigo-300">{firmStats.ready}</div>
            </div>
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 p-4">
              <div className="text-[11px] font-semibold uppercase text-amber-700 dark:text-amber-400">In Progress</div>
              <div className="mt-1 text-2xl font-extrabold text-amber-700 dark:text-amber-300">{firmStats.inProgress}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-semibold uppercase text-slate-500">Not Started</div>
              <div className="mt-1 text-2xl font-extrabold text-slate-600 dark:text-slate-300">{firmStats.notStarted}</div>
            </div>
          </div>

          {/* Batch Action & Filter Toolbar */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={firmSearch}
                  onChange={(e) => setFirmSearch(e.target.value)}
                  placeholder="Search client, TIN, RDO..."
                  className="pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white outline-none focus:border-indigo-500 w-56"
                />
              </div>
              <select
                value={firmStatusFilter}
                onChange={(e) => setFirmStatusFilter(e.target.value as any)}
                className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none"
              >
                <option value="all">All Statuses</option>
                <option value="not_started">Not Started</option>
                <option value="in_progress">In Progress</option>
                <option value="ready">Ready to File</option>
                <option value="filed">Filed with RDO</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  for (const item of firmItems) {
                    if (item.workbook.filingStatus === 'ready' || item.workbook.filingStatus === 'in_progress') {
                      next[item.client.id] = true;
                    }
                  }
                  setSelectedClientIds(next);
                }}
                className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                Select Ready / Active
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportMasterRegister}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                Firm Master Register (.xlsx)
              </button>
              <button
                type="button"
                onClick={handleBatchExportExcels}
                disabled={selectedFirmItems.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 px-3.5 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 disabled:opacity-40"
              >
                <Download className="w-4 h-4" />
                Batch BIR Excels ({selectedFirmItems.length})
              </button>
              <button
                type="button"
                onClick={handleBatchPrintPackets}
                disabled={selectedFirmItems.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-40 shadow-sm"
              >
                <Printer className="w-4 h-4" />
                Batch Print Complete Packets ({selectedFirmItems.length})
              </button>
            </div>
          </div>

          {/* Multi-Client Portfolio Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
            {loadingPortfolio ? (
              <div className="p-8 text-center text-sm text-slate-500">Loading client compliance workbooks for {taxYear}...</div>
            ) : firmItems.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No clients match your filter. Add clients in Client Portfolio to manage their BIR Inventory Compliance here.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500 dark:text-slate-400">
                      <th className="p-3 w-9">
                        <input
                          type="checkbox"
                          checked={firmItems.length > 0 && firmItems.every((i) => selectedClientIds[i.client.id])}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            const next: Record<string, boolean> = {};
                            if (checked) {
                              for (const item of firmItems) next[item.client.id] = true;
                            }
                            setSelectedClientIds(next);
                          }}
                        />
                      </th>
                      <th className="p-3">Client / TIN / RDO</th>
                      <th className="p-3">Industry &amp; Prescribed Annex</th>
                      <th className="p-3">Media (RMC 8-2023)</th>
                      <th className="p-3 text-right">Lines / Total Value</th>
                      <th className="p-3">Filing Status</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {firmItems.map(({ client, workbook, summary }) => (
                      <tr key={client.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="p-3">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedClientIds[client.id])}
                            onChange={(e) =>
                              setSelectedClientIds((prev) => ({ ...prev, [client.id]: e.target.checked }))
                            }
                          />
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {client.registeredName || client.name}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            TIN: {formatTinDashed(client.tin, client.branchCode)} · RDO: {client.rdoCode || '—'}
                          </div>
                        </td>
                        <td className="p-3">
                          <select
                            value={workbook.industry}
                            onChange={(e) =>
                              void handleFirmInlineUpdate(client, {
                                industry: e.target.value as BirInventoryIndustry,
                              })
                            }
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-800 dark:text-slate-200"
                          >
                            {INDUSTRY_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label} ({opt.annex})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-3">
                          <select
                            value={workbook.signatory.mediaType}
                            onChange={(e) =>
                              void handleFirmInlineUpdate(client, {
                                mediaType: e.target.value as SubmissionMediaType,
                              })
                            }
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-medium text-slate-700 dark:text-slate-200"
                          >
                            <option value="USB Flash Drive">USB Flash Drive</option>
                            <option value="DVD-R">DVD-R</option>
                          </select>
                        </td>
                        <td className="p-3 text-right">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {workbook.industry === 'exempt_service' ? 'Exempt' : fmtPeso(summary.primaryValue)}
                          </div>
                          <div className="text-[11px] text-slate-500">{summary.rowCount} schedule line(s)</div>
                        </td>
                        <td className="p-3">
                          <select
                            value={workbook.filingStatus}
                            onChange={(e) =>
                              void handleFirmInlineUpdate(client, {
                                filingStatus: e.target.value as ComplianceFilingStatus,
                              })
                            }
                            className={`rounded-lg px-2 py-1 text-[11px] font-bold border border-transparent ${STATUS_META[workbook.filingStatus].cls}`}
                          >
                            <option value="not_started">Not Started</option>
                            <option value="in_progress">In Progress</option>
                            <option value="ready">Ready to File</option>
                            <option value="filed">Filed with RDO</option>
                          </select>
                        </td>
                        <td className="p-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingClientId(client.id);
                                setDrilledFromFirm(true);
                                setEditorTab('schedule');
                              }}
                              className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                            >
                              Open &amp; Encode
                            </button>
                            <button
                              type="button"
                              title="Download Official BIR Excel"
                              disabled={workbook.industry === 'exempt_service'}
                              onClick={() => handleExportSingleExcel(workbook, client)}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-40"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Print Annex D + Transmittal + Media Label"
                              onClick={() => handlePrintSinglePacket(workbook, client)}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Printer className="w-3.5 h-3.5" />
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
      ) : (
        /* ==================================================================
           EDITION 1: BUSINESS EDITION (OR FIRM CLIENT DRILL-DOWN WORKBENCH)
           ================================================================== */
        <div className="space-y-4">
          {drilledFromFirm && (
            <div className="flex items-center justify-between rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 px-4 py-2.5">
              <button
                type="button"
                onClick={() => setDrilledFromFirm(false)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:underline"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to Firm Multi-Client Portfolio
              </button>
              <span className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                Encoding Client: {activeClient?.registeredName || activeClient?.name}
              </span>
            </div>
          )}

          {!activeClient || !activeWorkbook || !activeSummary ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
              No business or client profile is selected. Set up a Business Profile first to generate BIR Inventory Compliance documents.
            </div>
          ) : (
            <>
              {/* Company Context + Working Capital >=50% Applicability + Action Bar */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Company & Industry Card */}
                <div className="lg:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                        Active Taxpayer · {edition === 'business' ? 'Business Edition' : 'Firm Client Workbench'}
                      </div>
                      <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                        {activeClient.registeredName || activeClient.name}
                      </h2>
                      <p className="text-xs text-slate-500">
                        TIN: {formatTinDashed(activeClient.tin, activeClient.branchCode)} · RDO: {activeClient.rdoCode || '—'} ·{' '}
                        {clientAddressLine(activeClient) || 'Address not set in profile'}
                      </p>
                    </div>
                    <select
                      value={activeWorkbook.filingStatus}
                      onChange={(e) =>
                        updateActiveWorkbook((wb) => ({
                          ...wb,
                          filingStatus: e.target.value as ComplianceFilingStatus,
                        }))
                      }
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold ${STATUS_META[activeWorkbook.filingStatus].cls}`}
                    >
                      <option value="not_started">Status: Not Started</option>
                      <option value="in_progress">Status: In Progress</option>
                      <option value="ready">Status: Ready to File</option>
                      <option value="filed">Status: Filed with RDO</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">
                        Industry / BIR Prescribed Annex
                      </label>
                      <select
                        value={activeWorkbook.industry}
                        onChange={(e) => {
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            industry: e.target.value as BirInventoryIndustry,
                          }));
                          setEditorTab('schedule');
                        }}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white"
                      >
                        {INDUSTRY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label} ({opt.annex})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">
                        Fiscal / Calendar Year-End
                      </label>
                      <input
                        type="text"
                        value={activeWorkbook.fiscalYearEnd}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({ ...wb, fiscalYearEnd: e.target.value }))
                        }
                        placeholder={`December 31, ${taxYear}`}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">
                        Submission Media (RMC 8-2023)
                      </label>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(['USB Flash Drive', 'DVD-R'] as SubmissionMediaType[]).map((media) => (
                          <button
                            key={media}
                            type="button"
                            onClick={() =>
                              updateActiveWorkbook((wb) => ({
                                ...wb,
                                signatory: { ...wb.signatory, mediaType: media },
                              }))
                            }
                            className={`flex items-center justify-center gap-1 rounded-xl border px-2 py-2 text-[11px] font-bold transition-all ${
                              activeWorkbook.signatory.mediaType === media
                                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {media === 'USB Flash Drive' ? (
                              <HardDrive className="w-3.5 h-3.5" />
                            ) : (
                              <Disc className="w-3.5 h-3.5" />
                            )}
                            {media === 'USB Flash Drive' ? 'USB' : 'DVD-R'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Primary Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveWorkbook()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 dark:bg-white px-4 py-2 text-xs font-bold text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {saving ? 'Saving...' : 'Save Compliance Data'}
                    </button>
                    <button
                      type="button"
                      disabled={activeWorkbook.industry === 'exempt_service'}
                      onClick={() => handleExportSingleExcel(activeWorkbook, activeClient)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      Export BIR Excel (.xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePrintSinglePacket(activeWorkbook, activeClient)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Annex D + Transmittal + Media Label
                    </button>
                  </div>
                </div>

                {/* RMC 8-2023 >=50% Working Capital Threshold Card */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col justify-between space-y-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      RMC 57-2015 / 8-2023 Threshold Check
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      Tangible asset-rich taxpayers (typically ≥50% of total assets in A/R &amp; Inventory) must submit annual schedules.
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">Total Assets (₱)</label>
                        <input
                          type="number"
                          value={activeWorkbook.totalAssets || ''}
                          onChange={(e) =>
                            updateActiveWorkbook((wb) => ({ ...wb, totalAssets: Number(e.target.value) || 0 }))
                          }
                          placeholder="0.00"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">A/R + Inventory (₱)</label>
                        <input
                          type="number"
                          value={activeWorkbook.workingCapitalAssets || ''}
                          onChange={(e) =>
                            updateActiveWorkbook((wb) => ({
                              ...wb,
                              workingCapitalAssets: Number(e.target.value) || 0,
                            }))
                          }
                          placeholder="0.00"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </div>

                  <div
                    className={`rounded-xl p-3 text-xs font-semibold ${
                      activeSummary.requiresSubmissionByRatio
                        ? 'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800'
                        : 'bg-slate-50 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span>Working Capital Ratio</span>
                      <span className="text-sm font-extrabold">{activeSummary.workingCapitalRatio.toFixed(2)}%</span>
                    </div>
                    <div className="mt-1 text-[11px] opacity-90">
                      {activeWorkbook.totalAssets <= 0
                        ? 'Enter Balance Sheet totals to test the 50% threshold.'
                        : activeSummary.requiresSubmissionByRatio
                        ? 'Mandatory submission required (≥ 50% threshold met).'
                        : 'Below 50% — confirm if still required due to inventory materiality.'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Sub-Navigation Tabs for Schedules & Annex D */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditorTab('schedule')}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                      editorTab === 'schedule'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    {activeWorkbook.industry === 'retail_manufacturing'
                      ? `Annex A — Inventory List (${activeWorkbook.annexA.length})`
                      : activeWorkbook.industry === 'real_estate'
                      ? `Annex B — Real Estate Units (${activeWorkbook.annexB.length})`
                      : activeWorkbook.industry === 'construction'
                      ? `Annex C — Construction Projects (${activeWorkbook.annexC.length})`
                      : 'Schedule Status (Exempt)'}
                  </button>

                  {activeWorkbook.industry === 'real_estate' && (
                    <button
                      type="button"
                      onClick={() => setEditorTab('annex_b1')}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                        editorTab === 'annex_b1'
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      Annex B-1 — Trade A/R Recon ({activeWorkbook.annexB1.length})
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setEditorTab('annex_d')}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                      editorTab === 'annex_d'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <FileCheck2 className="w-3.5 h-3.5" />
                    Annex D Sworn Declaration &amp; RDO Details
                  </button>
                </div>

                <div className="text-xs font-semibold text-slate-500">
                  {loadingClient ? 'Loading...' : applicableSchedulesLabel(activeWorkbook.industry)}
                </div>
              </div>

              {/* ============================================================
                  TAB 1: ANNEX A (RETAIL / MANUFACTURING)
                 ============================================================ */}
              {editorTab === 'schedule' && activeWorkbook.industry === 'retail_manufacturing' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Annex &quot;A&quot; — Merchandise, Raw Materials, Goods in Process &amp; Finished Goods
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Total Qty: <strong>{fmtNum(activeSummary.annexATotalQty)}</strong> · Total Ending Inventory Cost:{' '}
                        <strong className="text-indigo-600 dark:text-indigo-400">{fmtPeso(activeSummary.annexATotalCost)}</strong>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={syncingInv}
                        onClick={() => void handleSyncCapotInventory()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 px-3 py-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${syncingInv ? 'animate-spin' : ''}`} />
                        Sync from CAPOTBOOKS Inventory
                      </button>
                      <input
                        ref={excelInputRef}
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        onChange={(e) => void handleImportAnnexAExcel(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => excelInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Import Excel
                      </button>
                      <button
                        type="button"
                        onClick={addAnnexARow}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Item
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[10px] uppercase text-slate-500">
                          <th className="p-2">Product Code</th>
                          <th className="p-2">Item Description</th>
                          <th className="p-2">Warehouse / Location Address</th>
                          <th className="p-2">Loc. Code</th>
                          <th className="p-2">Remarks</th>
                          <th className="p-2">Costing Method</th>
                          <th className="p-2 text-right">Unit Price</th>
                          <th className="p-2 text-right">Qty</th>
                          <th className="p-2">UOM</th>
                          <th className="p-2">Wt / Vol</th>
                          <th className="p-2 text-right">Total Cost</th>
                          <th className="p-2 w-8"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activeWorkbook.annexA.length === 0 ? (
                          <tr>
                            <td colSpan={12} className="p-8 text-center text-slate-400">
                              No Annex A items yet. Click &quot;Sync from CAPOTBOOKS Inventory&quot;, &quot;Import Excel&quot;, or &quot;Add Item&quot;.
                            </td>
                          </tr>
                        ) : (
                          activeWorkbook.annexA.map((row, idx) => {
                            const patchRow = (patch: Partial<AnnexARow>) =>
                              updateActiveWorkbook((wb) => ({
                                ...wb,
                                annexA: wb.annexA.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
                              }));
                            return (
                              <tr key={row.id}>
                                <td className="p-1.5">
                                  <input
                                    value={row.productCode}
                                    onChange={(e) => patchRow({ productCode: e.target.value })}
                                    className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    value={row.itemDescription}
                                    onChange={(e) => patchRow({ itemDescription: e.target.value })}
                                    className="w-44 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    value={row.locationAddress}
                                    onChange={(e) => patchRow({ locationAddress: e.target.value })}
                                    className="w-44 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <select
                                    value={row.locationCode}
                                    onChange={(e) => patchRow({ locationCode: e.target.value as InventoryLocationCode })}
                                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                                  >
                                    {LOCATION_CODES.map((c) => (
                                      <option key={c.value} value={c.value}>
                                        {c.value}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="p-1.5">
                                  <input
                                    value={row.locationRemarks}
                                    onChange={(e) => patchRow({ locationRemarks: e.target.value })}
                                    placeholder="Consignor/Party"
                                    className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <select
                                    value={row.valuationMethod}
                                    onChange={(e) =>
                                      patchRow({ valuationMethod: e.target.value as InventoryCostingMethod })
                                    }
                                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                                  >
                                    {COSTING_METHODS.map((m) => (
                                      <option key={m} value={m}>
                                        {m}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.unitPrice || ''}
                                    onChange={(e) => patchRow({ unitPrice: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.quantityInStock || ''}
                                    onChange={(e) => patchRow({ quantityInStock: Number(e.target.value) || 0 })}
                                    className="w-20 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    value={row.unitOfMeasurement}
                                    onChange={(e) => patchRow({ unitOfMeasurement: e.target.value })}
                                    className="w-16 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    value={row.totalWeightOrVolume}
                                    onChange={(e) => patchRow({ totalWeightOrVolume: e.target.value })}
                                    className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">
                                  {fmtNum(computeAnnexARowCost(row))}
                                </td>
                                <td className="p-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateActiveWorkbook((wb) => ({
                                        ...wb,
                                        annexA: wb.annexA.filter((_, i) => i !== idx),
                                      }))
                                    }
                                    className="text-slate-400 hover:text-rose-600 p-1"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* ============================================================
                  TAB 1: ANNEX B (REAL ESTATE SALEABLE UNITS & COST)
                 ============================================================ */}
              {editorTab === 'schedule' && activeWorkbook.industry === 'real_estate' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Annex &quot;B&quot; — Inventory of Saleable Units &amp; Cost Per Project (Real Estate)
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        BIR Formulas: E = C + D · G = E + F · I = (T / B) × (B − G) · M = J − (K + L). Match Project Name with Annex B-1 to auto-link Collections (T).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addAnnexBRow}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Project
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[10px] uppercase text-slate-500">
                          <th className="p-2">Project Name (A)</th>
                          <th className="p-2 text-right">Proj. Revenue (B)</th>
                          <th className="p-2 text-right">Cost Prior (C)</th>
                          <th className="p-2 text-right">Cost Curr (D)</th>
                          <th className="p-2 text-right">Total Cost (E)</th>
                          <th className="p-2 text-right">Est. To Complete (F)</th>
                          <th className="p-2 text-right">Total Est. Cost (G)</th>
                          <th className="p-2 text-right">Prior Profit (H)</th>
                          <th className="p-2 text-right">Collections (T)</th>
                          <th className="p-2 text-right">Realized Profit (I)</th>
                          <th className="p-2 text-right">Units Avail (J)</th>
                          <th className="p-2 text-right">Sold Prior (K)</th>
                          <th className="p-2 text-right">Sold Curr (L)</th>
                          <th className="p-2 text-right">Unsold (M)</th>
                          <th className="p-2 w-8"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activeWorkbook.annexB.length === 0 ? (
                          <tr>
                            <td colSpan={15} className="p-8 text-center text-slate-400">
                              No Real Estate projects yet. Click &quot;Add Project&quot; to encode Annex B.
                            </td>
                          </tr>
                        ) : (
                          activeWorkbook.annexB.map((row, idx) => {
                            const calc = computeAnnexBRow(row, activeWorkbook.annexB1);
                            const patchRow = (patch: Partial<AnnexBRow>) =>
                              updateActiveWorkbook((wb) => ({
                                ...wb,
                                annexB: wb.annexB.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
                              }));
                            return (
                              <tr key={row.id}>
                                <td className="p-1.5">
                                  <input
                                    value={row.projectName}
                                    onChange={(e) => patchRow({ projectName: e.target.value })}
                                    className="w-36 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.projectedRevenue || ''}
                                    onChange={(e) => patchRow({ projectedRevenue: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.actualCostPrior || ''}
                                    onChange={(e) => patchRow({ actualCostPrior: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.actualCostCurrent || ''}
                                    onChange={(e) => patchRow({ actualCostCurrent: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-semibold">{fmtNum(calc.totalCostIncurredE)}</td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.estCostToComplete || ''}
                                    onChange={(e) => patchRow({ estCostToComplete: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-semibold">{fmtNum(calc.totalEstCostG)}</td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.realizedProfitPrior || ''}
                                    onChange={(e) => patchRow({ realizedProfitPrior: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right text-indigo-600 dark:text-indigo-400 font-semibold">
                                  {fmtNum(calc.collectionsT)}
                                </td>
                                <td className="p-1.5 text-right font-bold text-emerald-700 dark:text-emerald-400">
                                  {fmtNum(calc.realizedProfitCurrentI)}
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.unitsAvailable || ''}
                                    onChange={(e) => patchRow({ unitsAvailable: Number(e.target.value) || 0 })}
                                    className="w-16 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.unitsSoldPrior || ''}
                                    onChange={(e) => patchRow({ unitsSoldPrior: Number(e.target.value) || 0 })}
                                    className="w-16 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.unitsSoldCurrent || ''}
                                    onChange={(e) => patchRow({ unitsSoldCurrent: Number(e.target.value) || 0 })}
                                    className="w-16 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-bold">{fmtNum(calc.unsoldUnitsM)}</td>
                                <td className="p-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateActiveWorkbook((wb) => ({
                                        ...wb,
                                        annexB: wb.annexB.filter((_, i) => i !== idx),
                                      }))
                                    }
                                    className="text-slate-400 hover:text-rose-600 p-1"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* ============================================================
                  TAB 1B: ANNEX B-1 (REAL ESTATE TRADE A/R RECONCILIATION)
                 ============================================================ */}
              {editorTab === 'annex_b1' && activeWorkbook.industry === 'real_estate' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Annex &quot;B-1&quot; — Trade A/R Reconciliation Per Project (Real Estate)
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Total Collections (T) automatically feeds into Annex B Realized Gross Profit (I).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addAnnexB1Row}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Project A/R
                    </button>
                  </div>

                  {activeWorkbook.annexB1.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      No Annex B-1 projects yet. Click &quot;Add Project A/R&quot; to encode beginning A/R, sales, collections, and ending A/R.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {activeWorkbook.annexB1.map((row, idx) => {
                        const tot = computeAnnexB1Totals(row);
                        const patchRow = (patch: Partial<AnnexB1Row>) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            annexB1: wb.annexB1.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
                          }));
                        const numField = (label: string, key: keyof AnnexB1Row) => (
                          <div key={String(key)}>
                            <label className="block text-[10px] text-slate-500 mb-0.5">{label}</label>
                            <input
                              type="number"
                              value={(row[key] as number) || ''}
                              onChange={(e) => patchRow({ [key]: Number(e.target.value) || 0 } as Partial<AnnexB1Row>)}
                              className="w-full text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1 text-xs"
                            />
                          </div>
                        );
                        return (
                          <div
                            key={row.id}
                            className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <input
                                value={row.projectName}
                                onChange={(e) => patchRow({ projectName: e.target.value })}
                                placeholder="Project Name (must match Annex B)"
                                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold w-72"
                              />
                              <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold">
                                <span>A/R Beg (G): {fmtPeso(tot.arBegBal)}</span>
                                <span>Sales (M): {fmtPeso(tot.totalSales)}</span>
                                <span className="text-indigo-600 dark:text-indigo-400">
                                  Collections (T): {fmtPeso(tot.totalCollections)}
                                </span>
                                <span className="text-emerald-700 dark:text-emerald-400">
                                  A/R End (Z): {fmtPeso(tot.arEndBal)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateActiveWorkbook((wb) => ({
                                      ...wb,
                                      annexB1: wb.annexB1.filter((_, i) => i !== idx),
                                    }))
                                  }
                                  className="text-slate-400 hover:text-rose-600"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                                  A/R Beginning (B–F)
                                </div>
                                {numField('Deferred (B)', 'arBegDeferred')}
                                {numField('Installment Principal (C1)', 'arBegInstPrincipal')}
                                {numField('Installment Interest (C2)', 'arBegInstInterest')}
                                {numField('Output VAT (D)', 'arBegVat')}
                                {numField('Zero-Rated (E)', 'arBegZeroRated')}
                                {numField('Exempt (F)', 'arBegExempt')}
                              </div>
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                                  Sales During Year (H–L)
                                </div>
                                {numField('Cash Sales (H)', 'salesCash')}
                                {numField('Deferred Sales (I)', 'salesDeferred')}
                                {numField('Installment Principal (J1)', 'salesInstPrincipal')}
                                {numField('Installment Interest (J2)', 'salesInstInterest')}
                                {numField('Zero-Rated (K)', 'salesZeroRated')}
                                {numField('Exempt (L)', 'salesExempt')}
                              </div>
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                                  Collections During Year (N–S)
                                </div>
                                {numField('Cash (N)', 'collCash')}
                                {numField('Deferred (O)', 'collDeferred')}
                                {numField('Installment Principal (P1)', 'collInstPrincipal')}
                                {numField('Installment Interest (P2)', 'collInstInterest')}
                                {numField('Output VAT (Q)', 'collVat')}
                                {numField('Zero-Rated (R)', 'collZeroRated')}
                                {numField('Exempt (S)', 'collExempt')}
                              </div>
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                                  A/R Ending (U–Y)
                                </div>
                                {numField('Deferred (U)', 'arEndDeferred')}
                                {numField('Installment Principal (V1)', 'arEndInstPrincipal')}
                                {numField('Installment Interest (V2)', 'arEndInstInterest')}
                                {numField('Output VAT (W)', 'arEndVat')}
                                {numField('Zero-Rated (X)', 'arEndZeroRated')}
                                {numField('Exempt (Y)', 'arEndExempt')}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ============================================================
                  TAB 1: ANNEX C (CONSTRUCTION INDUSTRY)
                 ============================================================ */}
              {editorTab === 'schedule' && activeWorkbook.industry === 'construction' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Annex &quot;C&quot; — Outstanding Receivables &amp; Realized Gross Profit (Construction)
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        BIR Formulas: K = C − J · M = J − L · P = (L / J) × 100% · O = ((L / J) × K) − N.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addAnnexCRow}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Contract
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[10px] uppercase text-slate-500">
                          <th className="p-2">Project (A)</th>
                          <th className="p-2">Client (B)</th>
                          <th className="p-2 text-right">Contract Price (C)</th>
                          <th className="p-2 text-right">Billings (F)</th>
                          <th className="p-2 text-right">Collections (G)</th>
                          <th className="p-2 text-right">A/R End Net (H)</th>
                          <th className="p-2 text-right">Est. Cost (J)</th>
                          <th className="p-2 text-right">Est. Profit (K)</th>
                          <th className="p-2 text-right">Cost to Date (L)</th>
                          <th className="p-2 text-right">To Complete (M)</th>
                          <th className="p-2 text-right">Prior Profit (N)</th>
                          <th className="p-2 text-right">Curr Profit (O)</th>
                          <th className="p-2 text-right">% Comp (P)</th>
                          <th className="p-2 w-8"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activeWorkbook.annexC.length === 0 ? (
                          <tr>
                            <td colSpan={14} className="p-8 text-center text-slate-400">
                              No construction contracts yet. Click &quot;Add Contract&quot; to encode Annex C.
                            </td>
                          </tr>
                        ) : (
                          activeWorkbook.annexC.map((row, idx) => {
                            const calc = computeAnnexCRow(row);
                            const patchRow = (patch: Partial<AnnexCRow>) =>
                              updateActiveWorkbook((wb) => ({
                                ...wb,
                                annexC: wb.annexC.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
                              }));
                            return (
                              <tr key={row.id}>
                                <td className="p-1.5">
                                  <input
                                    value={row.projectName}
                                    onChange={(e) => patchRow({ projectName: e.target.value })}
                                    className="w-32 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    value={row.clientName}
                                    onChange={(e) => patchRow({ clientName: e.target.value })}
                                    className="w-32 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.contractPrice || ''}
                                    onChange={(e) => patchRow({ contractPrice: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.billingsCurrent || ''}
                                    onChange={(e) => patchRow({ billingsCurrent: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.collectionsCurrent || ''}
                                    onChange={(e) => patchRow({ collectionsCurrent: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.arEndNetVat || ''}
                                    onChange={(e) => patchRow({ arEndNetVat: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.totalEstProjectCost || ''}
                                    onChange={(e) => patchRow({ totalEstProjectCost: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-semibold">{fmtNum(calc.estProfitK)}</td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.costIncurredToDate || ''}
                                    onChange={(e) => patchRow({ costIncurredToDate: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-semibold">{fmtNum(calc.estCostToCompleteM)}</td>
                                <td className="p-1.5">
                                  <input
                                    type="number"
                                    value={row.realizedProfitPrior || ''}
                                    onChange={(e) => patchRow({ realizedProfitPrior: Number(e.target.value) || 0 })}
                                    className="w-24 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-1"
                                  />
                                </td>
                                <td className="p-1.5 text-right font-bold text-emerald-700 dark:text-emerald-400">
                                  {fmtNum(calc.realizedProfitCurrentO)}
                                </td>
                                <td className="p-1.5 text-right font-bold text-indigo-600 dark:text-indigo-400">
                                  {calc.pctCompletionP.toFixed(2)}%
                                </td>
                                <td className="p-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateActiveWorkbook((wb) => ({
                                        ...wb,
                                        annexC: wb.annexC.filter((_, i) => i !== idx),
                                      }))
                                    }
                                    className="text-slate-400 hover:text-rose-600 p-1"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Exempt / Service Notice */}
              {editorTab === 'schedule' && activeWorkbook.industry === 'exempt_service' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Marked as Exempt / Pure Service Taxpayer
                  </h3>
                  <p className="text-xs text-slate-500 max-w-lg mx-auto">
                    Service businesses without merchandise, real estate, or construction inventory generally do not submit Annex A, B, or C under RMC No. 57-2015 / RMC No. 8-2023. Change the Industry selector above if this taxpayer holds inventory.
                  </p>
                </div>
              )}

              {/* ============================================================
                  TAB 2: ANNEX D SWORN DECLARATION & RDO SUBMISSION DETAILS
                 ============================================================ */}
              {editorTab === 'annex_d' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Annex &quot;D&quot; — Notarized Sworn Declaration (RMC No. 8-2023 Verbatim Format)
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Signed by the President / Vice-President / Managing Partner / Authorized Representative, notarized, and submitted with the labelled {activeWorkbook.signatory.mediaType}.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handlePrintSinglePacket(activeWorkbook, activeClient)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Preview &amp; Print Packet
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Authorized Representative Name</label>
                      <input
                        value={activeWorkbook.signatory.authorizedRepName}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, authorizedRepName: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Position / Title</label>
                      <input
                        value={activeWorkbook.signatory.position}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, position: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Signatory TIN</label>
                      <input
                        value={activeWorkbook.signatory.tin}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, tin: e.target.value },
                          }))
                        }
                        placeholder="000-000-000-000"
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Nationality</label>
                      <input
                        value={activeWorkbook.signatory.nationality}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, nationality: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Notarization City / Municipality</label>
                      <input
                        value={activeWorkbook.signatory.cityMunicipality}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, cityMunicipality: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Province / Region</label>
                      <input
                        value={activeWorkbook.signatory.province}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, province: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">CTC / Gov&apos;t ID No.</label>
                      <input
                        value={activeWorkbook.signatory.residenceCertNo}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, residenceCertNo: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Place Issued</label>
                      <input
                        value={activeWorkbook.signatory.residenceCertPlace}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, residenceCertPlace: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Date Issued</label>
                      <input
                        type="date"
                        value={activeWorkbook.signatory.residenceCertDate}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, residenceCertDate: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Target Submission Date</label>
                      <input
                        type="date"
                        value={activeWorkbook.signatory.submissionDate}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({
                            ...wb,
                            signatory: { ...wb.signatory, submissionDate: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Date Actually Filed</label>
                      <input
                        type="date"
                        value={activeWorkbook.filedDate || ''}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({ ...wb, filedDate: e.target.value }))
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">BIR RDO Receiving Stamp / Ref No.</label>
                      <input
                        value={activeWorkbook.birReceiptRef || ''}
                        onChange={(e) =>
                          updateActiveWorkbook((wb) => ({ ...wb, birReceiptRef: e.target.value }))
                        }
                        placeholder="Optional receiving stamp ref"
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
