import React, { useEffect, useMemo, useState } from 'react';
import { FileDown, Loader2, Printer } from 'lucide-react';
import { printReportPage } from '../lib/reportPrint';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { formatAccountAmount, getClientLegalDisplayName, getCurrentYear } from '../lib/accountingBalances';
import { generateCSV } from '../lib/utils';
import { supabase } from '../lib/supabase';

interface CashFlowRow {
  section: string;
  line_type: string;
  account_id: string | null;
  account_name: string;
  amount: number;
  sort_order: number;
}

const SECTION_ORDER = ['Operating Activities', 'Investing Activities', 'Financing Activities'];

export function CashFlow() {
  const canEdit = usePermission('edit_transactions');

  const { currentClient, currentClientId, saveFinancialReportSnapshot } = useAccounting();
  const glYear = getCurrentYear(currentClient || ({ glAccounts: [] } as any));
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const year = selectedYear ?? glYear;
  const [rows, setRows] = useState<CashFlowRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [showCodes, setShowCodes] = useState<boolean>(false);

  useEffect(() => { setSelectedYear(null); }, [currentClientId]);

  useEffect(() => {
    let cancelled = false;
    if (!currentClientId) { setRows([]); return; }
    setLoading(true);
    setReportError(null);

    Promise.resolve(supabase.rpc('get_server_cash_flow', {
      p_client_id: currentClientId,
      p_start_date: `${year}-01-01`,
      p_end_date: `${year + 1}-01-01`,
    }))
      .then(({ data, error }) => {
        if (error) throw error;
        if (!cancelled) setRows((data || []).map((r: any) => ({
          section: String(r.section || ''),
          line_type: String(r.line_type || ''),
          account_id: r.account_id == null ? null : String(r.account_id),
          account_name: String(r.account_name || ''),
          amount: Number(r.amount || 0),
          sort_order: Number(r.sort_order || 0),
        })));
      })
      .catch(err => { if (!cancelled) setReportError(err?.message || 'Unable to load Cash Flow from PostgreSQL.'); })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [currentClientId, currentClient, year]);

  const grouped = useMemo(() => Object.fromEntries(
    SECTION_ORDER.map(section => [section, rows.filter(r => r.section === section)])
  ) as Record<string, CashFlowRow[]>, [rows]);

  if (!currentClient || !currentClientId) return null;

  const rawCfData = currentClient.cfData || {
    companyName: getClientLegalDisplayName(currentClient),
    address: [currentClient.street, currentClient.barangay, currentClient.city, currentClient.zipCode].filter(Boolean).join(', ') || '',
    reportName: 'STATEMENT OF CASH FLOWS',
  };
  const legalDisplayName = getClientLegalDisplayName(currentClient);
  const savedCfName = String(rawCfData.companyName || '').trim();
  const data = {
    ...rawCfData,
    companyName:
      !savedCfName || /^new\s+client\s*\d*$/i.test(savedCfName)
        ? legalDisplayName
        : savedCfName,
  };

  const update = (field: 'companyName' | 'address' | 'reportName', value: string) =>
    saveFinancialReportSnapshot('Cash Flow', { ...data, [field]: value });

  const sectionTotal = (section: string) => (grouped[section] || []).reduce((n, r) => n + r.amount, 0);
  const operating = sectionTotal('Operating Activities');
  const investing = sectionTotal('Investing Activities');
  const financing = sectionTotal('Financing Activities');
  const netChange = operating + investing + financing;

  const handleExportCsv = () => {
    const csvRows: any[][] = [
      [data.companyName],
      [data.reportName],
      [`For the year ended December 31, ${year}`],
      [],
      ['Section', 'Account', 'Amount'],
    ];
    SECTION_ORDER.forEach(sec => {
      (grouped[sec] || []).forEach(r => {
        csvRows.push([sec, `${showCodes && r.account_id ? `${r.account_id} — ` : ''}${r.account_name}`, Number(r.amount.toFixed(2))]);
      });
      csvRows.push([sec, `NET CASH FROM ${sec.toUpperCase()}`, Number(sectionTotal(sec).toFixed(2))]);
    });
    csvRows.push(['Summary', 'NET CHANGE IN CASH', Number(netChange.toFixed(2))]);
    generateCSV(`cash-flow-${year}.csv`, csvRows);
  };

  const yearChoices = [glYear + 1, glYear, glYear - 1, glYear - 2, glYear - 3];

  return (
    <div className="w-full flex flex-col">
      <div className="no-print px-4 md:px-6 pt-4 flex flex-wrap items-center justify-end gap-2">
        <select
          value={year}
          onChange={e => setSelectedYear(Number(e.target.value))}
          className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
        >
          {yearChoices.map(y => <option key={y} value={y}>Year {y}</option>)}
        </select>
        <button
          type="button"
          onClick={() => setShowCodes(v => !v)}
          className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-colors ${showCodes ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}
        >
          Show Codes
        </button>
        <button type="button" onClick={handleExportCsv} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700">
          <FileDown className="h-3.5 w-3.5" />CSV
        </button>
        <button type="button" onClick={() => printReportPage('Statement of Cash Flows', { orientation: 'portrait', subtitle: `Year ${year}` })} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90">
          <Printer className="h-3.5 w-3.5" />Print
        </button>
      </div>
      <div className="p-4 md:p-6 flex-1">
        <div className="p-8 text-sm">
          <div className="text-center mb-8">
            <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.companyName} onChange={e => update('companyName', e.target.value)}
              className="text-xl font-bold text-center uppercase tracking-wide bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto" />
            <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.address} onChange={e => update('address', e.target.value)}
              className="text-center bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto mt-1" />
            <div className="mt-6">
              <input disabled={!canEdit} title={canEdit ? undefined : 'Edit Transactions permission not granted'} value={data.reportName} onChange={e => update('reportName', e.target.value)}
                className="text-lg font-medium text-center uppercase bg-transparent border-b border-transparent hover:border-slate-300 focus:border-cyan-500 focus:outline-none block w-full max-w-md mx-auto" />
              <div className="text-center font-medium mt-1">For the year ended December 31, {year}</div>
              <div className="text-center text-xs text-slate-500 mt-1">Indirect method · calculated in PostgreSQL</div>
            </div>
          </div>

          {loading && <div className="flex items-center justify-center gap-2 text-sm text-slate-500 py-8"><Loader2 className="w-4 h-4 animate-spin" /> Loading Cash Flow from PostgreSQL…</div>}
          {reportError && <div className="text-sm text-red-600 bg-red-50 dark:bg-red-950/30 rounded-lg p-3 mb-6">{reportError}</div>}

          <div className="max-w-3xl mx-auto space-y-6">
            {SECTION_ORDER.map(section => {
              const items = grouped[section] || [];
              const total = sectionTotal(section);
              return (
                <section key={section}>
                  <div className="uppercase mb-2 font-bold">{section}</div>
                  <table className="w-full"><tbody>
                    {items.length ? items.map((r, i) => (
                      <tr key={`${r.account_id || r.line_type}-${i}`}>
                        <td className="pl-6 py-1.5">{showCodes && r.account_id ? `${r.account_id} — ` : ''}{r.account_name}</td>
                        <td className="w-40 py-1.5 text-right font-mono pr-2">{formatAccountAmount(r.amount)}</td>
                      </tr>
                    )) : <tr><td colSpan={2} className="pl-6 py-2 text-slate-400">No activity.</td></tr>}
                    <tr className="font-bold border-t"><td className="pl-6 py-2">NET CASH FROM {section.toUpperCase()}</td><td className="text-right font-mono pr-2">{formatAccountAmount(total)}</td></tr>
                  </tbody></table>
                </section>
              );
            })}

            <div className="flex justify-between items-center py-3 border-t-2 border-slate-800 font-bold text-base">
              <div className="uppercase">NET CHANGE IN CASH</div>
              <div className="w-40 text-right font-mono pr-2">{formatAccountAmount(netChange)}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
