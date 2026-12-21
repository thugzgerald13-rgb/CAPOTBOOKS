import { useState, useRef } from 'react';
import * as XLSX from 'xlsx';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import { formatTIN, cn } from '../lib/utils';
import { Building2, Search, Trash2, Plus, Users, Factory, Upload, Loader2, Pencil, Check, X } from 'lucide-react';
import type { TinEntry } from '../types';

interface ParsedTinRecord {
  id: string;
  clientId?: string;
  tin: string;
  name: string;
  tradeName?: string;
  address?: string;
}

const slugifyKey = (val: string) =>
  val.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const normalizeTextKey = (val?: string | null): string =>
  String(val || '').trim().replace(/\s+/g, ' ').toLowerCase();

const normalizeTinDigits = (val?: string | null): string => {
  const digits = String(val || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length >= 9 ? digits.substring(0, 9) : digits;
};

const normalizeTinValue = (raw: string): string => {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 9) {
    return `${digits.substring(0, 3)}-${digits.substring(3, 6)}-${digits.substring(6, 9)}`;
  }
  return '';
};

const buildStableTinId = (
  partyType: 'customer' | 'supplier',
  tin: string,
  name: string,
  clientId?: string
): string => {
  const cidSlug = clientId ? slugifyKey(clientId) : '';
  if (cidSlug) return `tin_${partyType}_cid_${cidSlug}`;
  const tinDigits = tin.replace(/\D/g, '');
  if (tinDigits.length >= 9) return `tin_${partyType}_${tinDigits}`;
  return `tin_${partyType}_${slugifyKey(name) || Date.now()}`;
};

const findDuplicateConflict = (
  candidate: { tin?: string; name?: string; tradeName?: string },
  records: TinEntry[],
  excludeId?: number | string | null
): { field: 'TIN' | 'Entity Name' | 'Business Trade Name'; value: string } | null => {
  const candTin = normalizeTinDigits(candidate.tin);
  const candName = normalizeTextKey(candidate.name);
  const candTrade = normalizeTextKey(candidate.tradeName);

  for (const r of records) {
    if (excludeId != null && String(r.id) === String(excludeId)) continue;
    if (candTin && normalizeTinDigits(r.tin) === candTin) {
      return { field: 'TIN', value: candidate.tin || r.tin };
    }
    if (candName && normalizeTextKey(r.name) === candName) {
      return { field: 'Entity Name', value: candidate.name || r.name };
    }
    if (candTrade && normalizeTextKey(r.tradeName) === candTrade) {
      return { field: 'Business Trade Name', value: candidate.tradeName || r.tradeName || '' };
    }
  }
  return null;
};

const detectHeaderColumns = (rows: string[][]) => {
  const maxScan = Math.min(rows.length, 15);
  for (let r = 0; r < maxScan; r++) {
    const row = rows[r].map((c) => String(c || '').trim().toLowerCase());
    let nameIdx = -1;
    let clientIdIdx = -1;
    let tradeNameIdx = -1;
    let tinIdx = -1;
    let addressIdx = -1;

    row.forEach((cell, idx) => {
      if (!cell) return;
      if (
        tradeNameIdx === -1 &&
        (cell.includes('trade name') || cell.includes('business trade') || cell === 'dba' || cell.includes('doing business as') || cell.includes('store name'))
      ) {
        tradeNameIdx = idx;
        return;
      }
      if (
        clientIdIdx === -1 &&
        (cell.includes('client id') || cell.includes('customer id') || cell.includes('supplier id') || cell.includes('client code') || cell.includes('customer code') || cell.includes('supplier code') || cell === 'code' || cell === 'id')
      ) {
        clientIdIdx = idx;
        return;
      }
      if (
        tinIdx === -1 &&
        (cell === 'tin' || cell.includes('tin number') || cell.includes('tin no') || cell.includes('tax identification') || cell.includes('reg #'))
      ) {
        tinIdx = idx;
        return;
      }
      if (
        addressIdx === -1 &&
        (cell.includes('address') || cell.includes('location'))
      ) {
        addressIdx = idx;
        return;
      }
      if (
        nameIdx === -1 &&
        !cell.includes('contact') &&
        !cell.includes('trade') &&
        (cell.includes('client name') || cell.includes('customer name') || cell.includes('supplier name') || cell.includes('entity name') || cell.includes('company name') || cell.includes('registered name') || cell.includes('taxpayer') || cell.includes('payee') || cell === 'name' || cell === 'company')
      ) {
        nameIdx = idx;
      }
    });

    const matchedCount = [nameIdx, clientIdIdx, tradeNameIdx, tinIdx, addressIdx].filter((i) => i !== -1).length;
    if (nameIdx !== -1 && matchedCount >= 2) {
      return { headerRowIdx: r, nameIdx, clientIdIdx, tradeNameIdx, tinIdx, addressIdx };
    }
  }
  return null;
};

const parseDelimitedLine = (line: string, sep: string): string[] => {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let j = 0; j < line.length; j++) {
    const char = line[j];
    if (char === '"') {
      if (inQuotes && line[j + 1] === '"') {
        cur += '"';
        j++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === sep && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += char;
    }
  }
  cols.push(cur.trim());
  return cols;
};

export function TinLibrary() {
  const { canAction: canTinAction } = useGranularPermissions('tinlibrary');
  const canDelete = usePermission('delete_transactions') && canTinAction('delete');
  const canAdd = canTinAction('add');
  const canEdit = canTinAction('edit');
  const canImport = canTinAction('import');

  const { currentClient, currentClientId, saveTinEntry, saveTinEntriesBatch, deleteTinEntry, showToast } = useAccounting();
  const [activeTab, setActiveTab] = useState<'customers' | 'suppliers'>('customers');

  // Add form state
  const [clientId, setClientId] = useState('');
  const [tin, setTin] = useState('');
  const [name, setName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [address, setAddress] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [isImporting, setIsImporting] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<number | string | null>(null);
  const [editClientId, setEditClientId] = useState('');
  const [editTin, setEditTin] = useState('');
  const [editName, setEditName] = useState('');
  const [editTradeName, setEditTradeName] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const lib = currentClient?.tinLibrary || { customers: [], suppliers: [] };
  const records: TinEntry[] = activeTab === 'customers' ? lib.customers : lib.suppliers;

  const q = searchTerm.trim().toLowerCase();
  const filtered = records.filter((r) => {
    if (!q) return true;
    return (
      String(r.name || '').toLowerCase().includes(q) ||
      String(r.tradeName || '').toLowerCase().includes(q) ||
      String(r.clientId || '').toLowerCase().includes(q) ||
      String(r.tin || '').toLowerCase().includes(q) ||
      String(r.address || '').toLowerCase().includes(q)
    );
  });

  const handleTabChange = (tab: 'customers' | 'suppliers') => {
    setActiveTab(tab);
    setEditingId(null);
  };

  const startEdit = (record: TinEntry) => {
    if (!canEdit) {
      showToast('You do not have permission to edit TIN records.');
      return;
    }
    setEditingId(record.id);
    setEditClientId(record.clientId || '');
    setEditTin(record.tin || '');
    setEditName(record.name || '');
    setEditTradeName(record.tradeName || '');
    setEditAddress(record.address || '');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditClientId('');
    setEditTin('');
    setEditName('');
    setEditTradeName('');
    setEditAddress('');
  };

  const handleSaveEdit = async () => {
    if (!canEdit) {
      showToast('You do not have permission to edit TIN records.');
      return;
    }
    if (!currentClient || !currentClientId || editingId == null) return;

    const trimmedName = editName.trim();
    const trimmedTin = editTin.trim();
    const trimmedClientId = editClientId.trim();
    const trimmedTradeName = editTradeName.trim();
    const trimmedAddress = editAddress.trim();

    if (!trimmedName) {
      showToast(`${activeTab === 'customers' ? 'Customer' : 'Supplier'} Name is required`, 'error');
      return;
    }
    if (trimmedTin && trimmedTin.length !== 11) {
      showToast('TIN must be 9 digits format (XXX-XXX-XXX) or leave blank', 'error');
      return;
    }

    const conflict = findDuplicateConflict(
      { tin: trimmedTin, name: trimmedName, tradeName: trimmedTradeName },
      records,
      editingId
    );
    if (conflict) {
      showToast(`Duplicate ${conflict.field}: "${conflict.value}" already exists in ${activeTab}.`, 'error');
      return;
    }

    const partyType: 'customer' | 'supplier' = activeTab === 'customers' ? 'customer' : 'supplier';
    const updatedRecord: TinEntry = {
      id: editingId,
      clientId: trimmedClientId || undefined,
      tin: trimmedTin,
      name: trimmedName,
      tradeName: trimmedTradeName || undefined,
      address: trimmedAddress || undefined,
    };

    setIsSavingEdit(true);
    try {
      await saveTinEntry(updatedRecord, partyType);
      showToast('Record updated');
      cancelEdit();
    } catch (error) {
      console.error('TIN library update failed:', error);
      showToast('Unable to update TIN record', 'error');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const parseRowsToRecords = (
    rows: string[][],
    partyType: 'customer' | 'supplier',
    isMarkdownTable: boolean
  ): ParsedTinRecord[] => {
    const parsed: ParsedTinRecord[] = [];
    const header = detectHeaderColumns(rows);

    if (header) {
      for (let i = header.headerRowIdx + 1; i < rows.length; i++) {
        const cols = rows[i];
        if (!cols || cols.every((c) => !String(c || '').trim())) continue;
        const pname = String(cols[header.nameIdx] || '').trim();
        if (!pname) continue;

        const pcid = header.clientIdIdx !== -1 ? String(cols[header.clientIdIdx] || '').trim() : '';
        const ptrade = header.tradeNameIdx !== -1 ? String(cols[header.tradeNameIdx] || '').trim() : '';
        const ptin = header.tinIdx !== -1 ? normalizeTinValue(String(cols[header.tinIdx] || '')) : '';
        const paddr = header.addressIdx !== -1 ? String(cols[header.addressIdx] || '').trim() : '';

        parsed.push({
          id: buildStableTinId(partyType, ptin, pname, pcid),
          ...(pcid ? { clientId: pcid } : {}),
          tin: ptin,
          name: pname,
          ...(ptrade ? { tradeName: ptrade } : {}),
          ...(paddr ? { address: paddr } : {}),
        });
      }
      return parsed;
    }

    // Fallback: RELIEF .dat or headerless CSV/TSV/Markdown heuristic
    for (let i = 0; i < rows.length; i++) {
      const cols = rows[i].map((c) => String(c || '').trim());
      if (cols.length < 2) continue;

      if (!isMarkdownTable && cols.length >= 10 && cols[0] === 'D' && (cols[1] === 'P' || cols[1] === 'S')) {
        const ptin = normalizeTinValue(cols[2]);
        let pname = cols[3];
        if (!pname) {
          pname = [cols[4], cols[5], cols[6]].filter(Boolean).join(' ');
        }
        const paddr = [cols[7], cols[8]].filter(Boolean).join(', ');
        if (ptin && pname) {
          parsed.push({
            id: buildStableTinId(partyType, ptin, pname),
            tin: ptin,
            name: pname,
            ...(paddr ? { address: paddr } : {}),
          });
        }
        continue;
      }

      let tinColIdx = -1;
      let maxDigits = 0;
      for (let j = 0; j < cols.length; j++) {
        const digits = (cols[j].replace(/\D/g, '') || '').length;
        if (digits >= 8 && digits <= 12 && digits > maxDigits) {
          maxDigits = digits;
          tinColIdx = j;
        }
      }
      if (tinColIdx === -1) continue;

      let nameColIdx = -1;
      for (let j = 0; j < cols.length; j++) {
        if (j !== tinColIdx && cols[j].length > 2 && !/^\d+$/.test(cols[j])) {
          nameColIdx = j;
          break;
        }
      }
      if (nameColIdx === -1) continue;

      const ptin = normalizeTinValue(cols[tinColIdx]);
      const pname = cols[nameColIdx];
      const addrCols = cols.filter((c, idx) => c && idx !== tinColIdx && idx !== nameColIdx && idx !== 0);
      const paddr = addrCols.join(', ').trim();

      if (ptin && pname) {
        parsed.push({
          id: buildStableTinId(partyType, ptin, pname),
          tin: ptin,
          name: pname,
          ...(paddr ? { address: paddr } : {}),
        });
      }
    }

    return parsed;
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canImport) {
      showToast('You do not have permission to import TIN records.');
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;

    const partyType: 'customer' | 'supplier' = activeTab === 'customers' ? 'customer' : 'supplier';
    setIsImporting(true);
    try {
      const lowerName = file.name.toLowerCase();
      let rows: string[][] = [];
      let isMarkdownTable = false;

      if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        const buf = await file.arrayBuffer();
        const workbook = XLSX.read(buf, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        if (!firstSheetName) {
          showToast('Excel workbook has no sheets.', 'error');
          return;
        }
        const sheet = workbook.Sheets[firstSheetName];
        const rawRows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, raw: false, defval: '' });
        rows = rawRows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []));
      } else {
        const text = await file.text();
        const allLines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
        if (allLines.length === 0) {
          showToast('Uploaded file is empty.', 'error');
          return;
        }
        isMarkdownTable = allLines.some((line) => line.includes('|') && (line.includes('---') || line.trim().startsWith('|')));
        for (const rawLine of allLines) {
          const line = rawLine.trim();
          if (!line) continue;
          if (isMarkdownTable && line.includes('---') && line.includes('|')) continue;
          if (isMarkdownTable) {
            const cols = line
              .split('|')
              .map((c) => c.trim())
              .filter((c, idx, arr) => !((idx === 0 || idx === arr.length - 1) && !c));
            rows.push(cols);
          } else {
            const sep = line.includes('\t') ? '\t' : ',';
            rows.push(parseDelimitedLine(line, sep));
          }
        }
      }

      const newRecords = parseRowsToRecords(rows, partyType, isMarkdownTable);

      // Strict duplicate check across TIN, Entity Name, and Business Trade Name
      const existingList = activeTab === 'customers' ? lib.customers : lib.suppliers;
      const seenTins = new Set<string>(existingList.map((r) => normalizeTinDigits(r.tin)).filter(Boolean));
      const seenNames = new Set<string>(existingList.map((r) => normalizeTextKey(r.name)).filter(Boolean));
      const seenTradeNames = new Set<string>(existingList.map((r) => normalizeTextKey(r.tradeName)).filter(Boolean));

      const uniqueRecords: ParsedTinRecord[] = [];
      let skippedDuplicates = 0;

      for (const rec of newRecords) {
        const tinKey = normalizeTinDigits(rec.tin);
        const nameKey = normalizeTextKey(rec.name);
        const tradeKey = normalizeTextKey(rec.tradeName);

        const isDuplicate =
          (tinKey && seenTins.has(tinKey)) ||
          (nameKey && seenNames.has(nameKey)) ||
          (tradeKey && seenTradeNames.has(tradeKey));

        if (isDuplicate) {
          skippedDuplicates++;
          continue;
        }

        if (tinKey) seenTins.add(tinKey);
        if (nameKey) seenNames.add(nameKey);
        if (tradeKey) seenTradeNames.add(tradeKey);
        uniqueRecords.push(rec);
      }

      if (uniqueRecords.length > 0 && currentClient && currentClientId) {
        if (typeof saveTinEntriesBatch === 'function') {
          await saveTinEntriesBatch(uniqueRecords, partyType);
        } else {
          for (const record of uniqueRecords) {
            await saveTinEntry(record, partyType);
          }
        }
        const skipNote = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate${skippedDuplicates === 1 ? '' : 's'} skipped)` : '';
        showToast(`Uploaded ${uniqueRecords.length} new ${activeTab} record${uniqueRecords.length === 1 ? '' : 's'}${skipNote}`);
      } else if (newRecords.length === 0) {
        showToast('No valid records found. Ensure Name (and TIN or Client ID) columns are present.', 'error');
      } else {
        showToast(`Skipped ${skippedDuplicates} record${skippedDuplicates === 1 ? '' : 's'}: duplicate TIN, Entity Name, or Business Trade Name.`);
      }
    } catch (error) {
      console.error('TIN library upload failed:', error);
      showToast('Unable to import uploaded TIN records', 'error');
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleAdd = async () => {
    if (!canAdd) {
      showToast('You do not have permission to add TIN records.');
      return;
    }
    if (!currentClient || !currentClientId) return;
    const trimmedName = name.trim();
    const trimmedTin = tin.trim();
    const trimmedClientId = clientId.trim();
    const trimmedTradeName = tradeName.trim();
    const trimmedAddress = address.trim();

    if (!trimmedName) {
      showToast(`${activeTab === 'customers' ? 'Customer' : 'Supplier'} Name is required`, 'error');
      return;
    }
    if (trimmedTin && trimmedTin.length !== 11) {
      showToast('TIN must be 9 digits format (XXX-XXX-XXX) or leave blank', 'error');
      return;
    }

    const conflict = findDuplicateConflict(
      { tin: trimmedTin, name: trimmedName, tradeName: trimmedTradeName },
      records
    );
    if (conflict) {
      showToast(`Duplicate ${conflict.field}: "${conflict.value}" already exists in ${activeTab}.`, 'error');
      return;
    }

    const partyType: 'customer' | 'supplier' = activeTab === 'customers' ? 'customer' : 'supplier';
    const newRecord: ParsedTinRecord = {
      id: buildStableTinId(partyType, trimmedTin, trimmedName, trimmedClientId),
      ...(trimmedClientId ? { clientId: trimmedClientId } : {}),
      tin: trimmedTin,
      name: trimmedName,
      ...(trimmedTradeName ? { tradeName: trimmedTradeName } : {}),
      ...(trimmedAddress ? { address: trimmedAddress } : {}),
    };

    try {
      await saveTinEntry(newRecord, partyType);
      showToast(`Added to ${activeTab} library`);
    } catch (error) {
      console.error('TIN library save failed:', error);
      showToast('Unable to save TIN record', 'error');
      return;
    }
    setClientId('');
    setTin('');
    setName('');
    setTradeName('');
    setAddress('');
  };

  const handleDelete = async (id: number | string) => {
    if (!canDelete) {
      showToast('You do not have permission to delete TIN records.');
      return;
    }
    if (!currentClientId) return;
    try {
      await deleteTinEntry(String(id), activeTab === 'customers' ? 'customer' : 'supplier');
      if (editingId != null && String(editingId) === String(id)) {
        cancelEdit();
      }
      showToast('Record deleted');
    } catch (error) {
      console.error('TIN library delete failed:', error);
      showToast('Unable to delete TIN record', 'error');
    }
  };

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleSaveEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    }
  };

  return (
    <div className="w-full flex flex-col">
      <PageHeader title="TIN Library" icon={<Building2 className="w-5 h-5 text-purple-500" />} />
      <div className="p-4 md:p-6 flex-1">
        <div className="flex gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl mb-6">
          <button
            onClick={() => handleTabChange('customers')}
            className={cn(
              'flex-1 py-2 px-4 rounded-lg font-bold text-sm flex items-center justify-center gap-2 transition-all',
              activeTab === 'customers'
                ? 'bg-white dark:bg-slate-700 shadow text-purple-600 dark:text-purple-400'
                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            )}
          >
            <Users className="w-4 h-4" /> Customers
          </button>
          <button
            onClick={() => handleTabChange('suppliers')}
            className={cn(
              'flex-1 py-2 px-4 rounded-lg font-bold text-sm flex items-center justify-center gap-2 transition-all',
              activeTab === 'suppliers'
                ? 'bg-white dark:bg-slate-700 shadow text-purple-600 dark:text-purple-400'
                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            )}
          >
            <Factory className="w-4 h-4" /> Suppliers
          </button>
        </div>

        <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-100 dark:border-slate-700 mb-6 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="form-label">Client ID</label>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="e.g. 001"
              className="form-input font-mono"
            />
          </div>
          <div className="md:col-span-2">
            <label className="form-label">TIN</label>
            <input
              type="text"
              value={tin}
              onChange={(e) => setTin(formatTIN(e.target.value))}
              placeholder="000-000-000"
              maxLength={11}
              className="form-input font-mono"
            />
          </div>
          <div className="md:col-span-3">
            <label className="form-label">{activeTab === 'customers' ? 'Customer' : 'Supplier'} Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Registered / Full Name"
              className="form-input"
            />
          </div>
          <div className="md:col-span-2">
            <label className="form-label">Business Trade Name</label>
            <input
              type="text"
              value={tradeName}
              onChange={(e) => setTradeName(e.target.value)}
              placeholder="Leave blank for Corp"
              className="form-input"
            />
          </div>
          <div className="md:col-span-2">
            <label className="form-label">Address</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Business Address"
              className="form-input"
            />
          </div>
          {canAdd && (
            <div className="md:col-span-1 flex">
              <button
                onClick={handleAdd}
                className="w-full bg-purple-600 hover:bg-purple-700 text-white font-bold px-4 py-2.5 rounded-xl transition-colors shadow-sm flex items-center justify-center gap-1.5 h-[42px]"
              >
                <Plus className="w-4 h-4" /> Add
              </button>
            </div>
          )}
        </div>

        <div className="mt-8">
          <div className="flex flex-col md:flex-row justify-between items-center mb-4 gap-4">
            <h4 className="text-lg font-bold text-slate-800 dark:text-slate-100 capitalize">
              {activeTab} Registry <span className="text-xs font-semibold text-slate-400 ml-1">({filtered.length})</span>
            </h4>
            <div className="flex items-center gap-3 w-full md:w-auto">
              {canImport && (
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.tsv,.dat,.txt"
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  className="hidden"
                />
              )}
              {canImport && (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isImporting}
                  className="px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors flex items-center gap-2 disabled:opacity-60"
                  title={`Upload ${activeTab} from Excel (.xlsx, .xls), CSV, TSV, or RELIEF .dat`}
                >
                  {isImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {isImporting ? 'Importing...' : 'Upload Excel / CSV'}
                </button>
              )}
              <div className="relative flex-1 md:w-72">
                <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search ID, TIN, name, or trade name..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 border border-slate-300 dark:border-slate-600 rounded-xl text-sm bg-white dark:bg-slate-800 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Client ID</th>
                  <th>TIN</th>
                  <th>Entity Name</th>
                  <th>Business Trade Name</th>
                  <th>Address</th>
                  <th className="w-24 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((record) => {
                  const isEditing = editingId != null && String(editingId) === String(record.id);
                  if (isEditing) {
                    return (
                      <tr key={record.id} className="bg-purple-50/50 dark:bg-purple-950/20">
                        <td className="p-2">
                          <input
                            type="text"
                            value={editClientId}
                            onChange={(e) => setEditClientId(e.target.value)}
                            onKeyDown={handleEditKeyDown}
                            placeholder="Client ID"
                            className="form-input font-mono text-xs py-1.5 px-2 w-24"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            value={editTin}
                            onChange={(e) => setEditTin(formatTIN(e.target.value))}
                            onKeyDown={handleEditKeyDown}
                            placeholder="000-000-000"
                            maxLength={11}
                            className="form-input font-mono text-xs py-1.5 px-2 w-32"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={handleEditKeyDown}
                            placeholder="Entity Name"
                            className="form-input text-xs py-1.5 px-2 min-w-[160px]"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            value={editTradeName}
                            onChange={(e) => setEditTradeName(e.target.value)}
                            onKeyDown={handleEditKeyDown}
                            placeholder="Trade Name"
                            className="form-input text-xs py-1.5 px-2 min-w-[140px]"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            value={editAddress}
                            onChange={(e) => setEditAddress(e.target.value)}
                            onKeyDown={handleEditKeyDown}
                            placeholder="Business Address"
                            className="form-input text-xs py-1.5 px-2 min-w-[180px]"
                          />
                        </td>
                        <td className="p-2 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={handleSaveEdit}
                              disabled={isSavingEdit}
                              title="Save changes"
                              className="p-1.5 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/20 rounded-lg transition-colors disabled:opacity-50"
                            >
                              {isSavingEdit ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                            </button>
                            <button
                              onClick={cancelEdit}
                              disabled={isSavingEdit}
                              title="Cancel edit"
                              className="p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={record.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors">
                      <td className="font-mono text-xs font-semibold text-slate-600 dark:text-slate-300">
                        {record.clientId || '—'}
                      </td>
                      <td className="font-mono text-sm font-semibold">{record.tin || '—'}</td>
                      <td className="font-medium">{record.name}</td>
                      <td className="text-sm text-slate-700 dark:text-slate-300">{record.tradeName || '—'}</td>
                      <td className="text-xs text-slate-500">{record.address || '—'}</td>
                      <td className="text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => startEdit(record)}
                            disabled={!canEdit}
                            title={canEdit ? 'Edit record' : 'Edit permission not granted'}
                            className="p-1.5 text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/20 rounded-lg transition-colors disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDelete(record.id)}
                            disabled={!canDelete}
                            title={canDelete ? 'Delete record' : 'Delete Transactions permission not granted'}
                            className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} className="text-center py-8 text-slate-500 dark:text-slate-400">
                      No registry entries found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
