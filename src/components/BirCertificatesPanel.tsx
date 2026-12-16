import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { useEntitlements, hasPaidOnlyFeature } from '../lib/subscription';
import { parseIsoDateParts, lastDayOfMonthUtc } from '../lib/accountingBalances';
import {
  isExpandedWithholdingApplicable,
  isFeatureVisibleForClient,
  isGovernmentCounterpartyApplicable,
  isPayrollAndCompensationApplicable,
  isStrictSwitchedClientMode,
  resolveActiveMatrixClient,
  useShowAllPages,
} from '../lib/workspaceVisibility';
import {
  downloadBir2307Pdf,
  printBir2307Html,
  downloadBir2316Pdf,
  printBir2316Html,
  buildProfileAddress,
} from '../lib/birCertificatePdf';

/**
 * BIR Form 2307 (Creditable Tax Withheld) & Form 2316 (Compensation Tax Certificate)
 * generators — hosted on the Alphalist page where the withholding data lives.
 */
export function BirCertificatesPanel() {
  const { currentClient, currentClientId, ownerClientId, businessProfile, showToast } = useAccounting();
  const { isAdmin, isSubuser } = useAuth();
  const entitlements = useEntitlements();
  const [showAllPages] = useShowAllPages();
  const isSwitchedClient = isStrictSwitchedClientMode(currentClientId, ownerClientId);
  const activeProfile = resolveActiveMatrixClient(currentClient, businessProfile, currentClientId, ownerClientId);
  const show2316 = isFeatureVisibleForClient(isPayrollAndCompensationApplicable(activeProfile), { isAdmin, showAllPages, isSwitchedClient, isSubuser });
  const show2307 = isFeatureVisibleForClient(
    isExpandedWithholdingApplicable(activeProfile) || isGovernmentCounterpartyApplicable(activeProfile),
    { isAdmin, showAllPages, isSwitchedClient, isSubuser },
  );
  const navigate = useNavigate();
  const canPaidExport = hasPaidOnlyFeature(entitlements, isAdmin);
  const requirePaidForExport = () => {
    if (canPaidExport) return true;
    showToast?.('BIR XML & PDF exports require an active paid plan (not available on Free Trial or Free Core). Upgrade in Plan & Billing.');
    navigate('/plan-billing');
    return false;
  };

  const [ebirYear, setEbirYear] = useState(new Date().getFullYear());
  const [ebirQuarter, setEbirQuarter] = useState(Math.ceil((new Date().getMonth() + 1) / 3));
  const [cert2316Form, setCert2316Form] = useState({
    employeeName: '',
    employeeTin: '',
    employeeAddress: '',
    grossCompensation: '',
    nonTaxable13thMonth: '',
    nonTaxableMandatoryContrib: '',
    taxWithheld: '',
  });

  useEffect(() => {
    setCert2316Form({
      employeeName: '',
      employeeTin: '',
      employeeAddress: '',
      grossCompensation: '',
      nonTaxable13thMonth: '',
      nonTaxableMandatoryContrib: '',
      taxWithheld: '',
    });
  }, [currentClientId]);

  const safePrint = (fn: () => void) => {
    try {
      fn();
    } catch (err: any) {
      showToast?.(err?.message || 'Pop-up blocked — allow pop-ups to print BIR certificates.');
    }
  };

  return (
    <div className="no-print flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-black text-slate-700 dark:text-slate-200">BIR Certificates</span>
        <select value={ebirYear} onChange={e => setEbirYear(Number(e.target.value))} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold">
          {[ebirYear - 2, ebirYear - 1, ebirYear, ebirYear + 1].map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <select value={ebirQuarter} onChange={e => setEbirQuarter(Number(e.target.value))} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold">
          <option value={1}>Q1</option><option value={2}>Q2</option><option value={3}>Q3</option><option value={4}>Q4</option>
        </select>
      </div>
      {(() => {
        const activeProf = (activeProfile || {}) as any;
        const payorName = activeProf.registeredName || activeProf.tradeName || activeProf.name || 'Taxpayer';
        const payorTin = activeProf.tin || '';
        const payorBranchCode = activeProf.branchCode || '00000';
        const payorAddress = buildProfileAddress(activeProf);
        const payorVatStatus = String(activeProf.vatRegistrationType || '').toLowerCase().includes('non') ? 'non-vat' : 'vat';
        const qStart = (ebirQuarter - 1) * 3 + 1;
        const qEnd = qStart + 2;
        const periodFrom = `${String(qStart).padStart(2, '0')}/01/${ebirYear}`;
        const periodTo = `${String(qEnd).padStart(2, '0')}/${String(lastDayOfMonthUtc(ebirYear, qEnd)).padStart(2, '0')}/${ebirYear}`;

        const payeeMap = new Map<string, { tin: string; name: string; address: string; rows: Map<string, { atc: string; desc: string; m1: number; m2: number; m3: number; tax: number }> }>();
        for (const p of ((currentClient?.purchases || []) as any[])) {
          const wht = Number(p.whtAmount || 0);
          if (wht <= 0) continue;
          const parts = parseIsoDateParts(p.date);
          if (!parts || parts.year !== ebirYear || parts.month < qStart || parts.month > qEnd) continue;
          const pKey = `${String(p.supplierTin || '').trim()}|${String(p.supplierName || '').trim()}`;
          const entry = payeeMap.get(pKey) || { tin: p.supplierTin || '', name: p.supplierName || 'Unnamed Payee', address: p.supplierAddress || '', rows: new Map() };
          const atc = String(p.atcCode || 'WC160').trim();
          const row = entry.rows.get(atc) || { atc, desc: p.accountTitle || p.transactionDetails || 'Income Payment Subject to EWT', m1: 0, m2: 0, m3: 0, tax: 0 };
          const base = Number(p.amount || 0) - Number(p.inputTax || 0);
          const idx = parts.month - qStart;
          if (idx === 0) row.m1 += base;
          else if (idx === 1) row.m2 += base;
          else row.m3 += base;
          row.tax += wht;
          entry.rows.set(atc, row);
          payeeMap.set(pKey, entry);
        }
        const cert2307Payees = Array.from(payeeMap.values());

        const build2316Payload = () => {
          const gross = Number(cert2316Form.grossCompensation || 0);
          const nonTax13 = Number(cert2316Form.nonTaxable13thMonth || 0);
          const nonTaxMand = Number(cert2316Form.nonTaxableMandatoryContrib || 0);
          const totalNonTax = nonTax13 + nonTaxMand;
          const taxable = Math.max(0, gross - totalNonTax);
          const withheld = Number(cert2316Form.taxWithheld || 0);
          return {
            taxYear: ebirYear,
            periodFrom: '01/01',
            periodTo: '12/31',
            employeeTin: cert2316Form.employeeTin,
            employeeName: cert2316Form.employeeName || 'Employee',
            employeeAddress: cert2316Form.employeeAddress,
            employerTin: payorTin,
            employerBranchCode: payorBranchCode,
            employerName: payorName,
            employerAddress: payorAddress,
            grossCompensation: gross,
            nonTaxable13thMonth: nonTax13,
            nonTaxableDeMinimis: 0,
            nonTaxableMandatoryContrib: nonTaxMand,
            nonTaxableOther: 0,
            totalNonTaxable: totalNonTax,
            taxableCompensation: taxable,
            taxDue: withheld,
            taxWithheldPresentEmployer: withheld,
            totalTaxWithheld: withheld,
          };
        };

        return (
          <div className={`mb-6 grid grid-cols-1 ${show2307 && show2316 ? 'xl:grid-cols-2' : ''} gap-4 print:hidden`}>
            {/* BIR Form 2307 Card */}
            {show2307 && (
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-slate-800 dark:text-slate-100">BIR Form 2307 — Creditable Tax Withheld</h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Auto-compiled for Q{ebirQuarter} {ebirYear} ({periodFrom} – {periodTo}) from purchases with EWT.</p>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">{cert2307Payees.length} payee{cert2307Payees.length === 1 ? '' : 's'}</span>
              </div>
              {cert2307Payees.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No EWT purchases recorded for Q{ebirQuarter} {ebirYear}. Record purchases with Withholding Tax or open Alphalist to issue Form 2307.</p>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-xl">
                  {cert2307Payees.map((payee, idx) => {
                    const rows = Array.from(payee.rows.values()).map(r => ({
                      incomePayment: r.desc,
                      atc: r.atc,
                      month1: r.m1,
                      month2: r.m2,
                      month3: r.m3,
                      total: r.m1 + r.m2 + r.m3,
                      taxWithheld: r.tax,
                    }));
                    const totalWht = rows.reduce((s, r) => s + r.taxWithheld, 0);
                    const payload = {
                      periodFrom,
                      periodTo,
                      payeeTin: payee.tin,
                      payeeName: payee.name,
                      payeeAddress: payee.address,
                      payorTin,
                      payorBranchCode,
                      payorName,
                      payorAddress,
                      payorVatStatus: payorVatStatus as 'vat' | 'non-vat',
                      rows,
                    };
                    return (
                      <div key={idx} className="p-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-800 dark:text-slate-100 truncate">{payee.name}</div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{payee.tin || 'No TIN'} · WHT ₱{totalWht.toLocaleString('en-US', { minimumFractionDigits: 2 })}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button type="button" onClick={() => { if (!requirePaidForExport()) return; downloadBir2307Pdf(payload); }} className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold">2307 PDF</button>
                          <button type="button" onClick={() => { if (!requirePaidForExport()) return; safePrint(() => printBir2307Html(payload)); }} className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-bold">Print</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            )}
            {/* BIR Form 2316 Quick Generator Card */}
            {show2316 && (
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3">
              <div>
                <h3 className="text-sm font-black text-slate-800 dark:text-slate-100">BIR Form 2316 — Compensation Tax Certificate</h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">Generate annual Form 2316 for year {ebirYear} (for payroll-linked batch generation, see Payroll Hub → Reports).</p>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <input type="text" placeholder="Employee Full Name" value={cert2316Form.employeeName} onChange={e => setCert2316Form(prev => ({ ...prev, employeeName: e.target.value }))} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100" />
                <input type="text" placeholder="Employee TIN (XXX-XXX-XXX)" value={cert2316Form.employeeTin} onChange={e => setCert2316Form(prev => ({ ...prev, employeeTin: e.target.value }))} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-mono" />
                <input type="number" step="0.01" placeholder="Gross Compensation (₱)" value={cert2316Form.grossCompensation} onChange={e => setCert2316Form(prev => ({ ...prev, grossCompensation: e.target.value }))} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-mono" />
                <input type="number" step="0.01" placeholder="13th Month / Exempt (₱)" value={cert2316Form.nonTaxable13thMonth} onChange={e => setCert2316Form(prev => ({ ...prev, nonTaxable13thMonth: e.target.value }))} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-mono" />
                <input type="number" step="0.01" placeholder="SSS / PHIC / HDMF EE (₱)" value={cert2316Form.nonTaxableMandatoryContrib} onChange={e => setCert2316Form(prev => ({ ...prev, nonTaxableMandatoryContrib: e.target.value }))} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-mono" />
                <input type="number" step="0.01" placeholder="Total Tax Withheld (₱)" value={cert2316Form.taxWithheld} onChange={e => setCert2316Form(prev => ({ ...prev, taxWithheld: e.target.value }))} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-mono" />
              </div>
              <div className="flex items-center gap-2">
                <button type="button" disabled={!cert2316Form.employeeName.trim()} onClick={() => { if (!requirePaidForExport()) return; downloadBir2316Pdf(build2316Payload()); }} className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-40">Download 2316 PDF</button>
                <button type="button" disabled={!cert2316Form.employeeName.trim()} onClick={() => { if (!requirePaidForExport()) return; safePrint(() => printBir2316Html(build2316Payload())); }} className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold disabled:opacity-40">Print 2316</button>
              </div>
            </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
