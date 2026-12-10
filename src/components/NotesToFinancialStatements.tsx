// NotesToFinancialStatements.tsx — SEC AFS Draft: Notes to Financial Statements.
// Dynamically selects the governing PFRS / PAS / PFRS for SMEs / PFRS for Small Entities /
// PFRF for Cooperatives / Income Tax Basis standard for EACH note based on the active
// client's 4-axis compliance matrix.

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookText,
  Check,
  Copy,
  FileDown,
  Pencil,
  Printer,
  RotateCcw,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { printReportPage } from '../lib/reportPrint';
import { assertPaidExportAllowed } from '../lib/subscription';
import {
  formatPfrsNotesAsText,
  generateMatrixPfrsNotes,
} from '../lib/pfrsNotesEngine';

export function NotesToFinancialStatements() {
  const { currentClient, businessProfile, showToast } = useAccounting();
  const { userRole, isAdmin } = useAuth();

  const activeEntity = currentClient || businessProfile;
  const currentYear = new Date().getFullYear();
  const [reportingYear, setReportingYear] = useState<number>(currentYear);
  const [noteOverrides, setNoteOverrides] = useState<Record<string, string>>({});
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setNoteOverrides({});
    setEditingNoteId(null);
  }, [currentClient?.id, reportingYear]);

  const generated = useMemo(
    () =>
      generateMatrixPfrsNotes(activeEntity, {
        reportingYear,
        userRole,
        isAdmin,
      }),
    [activeEntity, reportingYear, userRole, isAdmin],
  );

  const { blueprint } = generated;

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(formatPfrsNotesAsText(generated, noteOverrides));
      setCopied(true);
      showToast?.('Notes to Financial Statements copied to clipboard.', 'success');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast?.('Unable to copy to clipboard.', 'error');
    }
  };

  const handleDownloadDraft = () => {
    if (!assertPaidExportAllowed('Notes to Financial Statements draft export', { annualModule: 'reports', isAdmin })) return;
    const text = formatPfrsNotesAsText(generated, noteOverrides);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = generated.entityLegalName.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'Entity';
    a.href = url;
    a.download = `Notes_to_FS_${safeName}_${reportingYear}_${blueprint.profileId}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleResetOverrides = () => {
    setNoteOverrides({});
    setEditingNoteId(null);
    showToast?.('Notes regenerated from the active 4-axis compliance matrix.', 'success');
  };

  const handlePrint = () => {
    printReportPage(`Notes to Financial Statements — ${generated.entityLegalName}`, { sourceSelector: '#afs-notes-print-area', subtitle: `For the Year Ended December 31, ${reportingYear}` });
  };

  const years = [currentYear + 1, currentYear, currentYear - 1, currentYear - 2, currentYear - 3];

  return (
    <div className="space-y-5 pb-10">
      <PageHeader
        title="Notes to Financial Statements"
        subtitle="SEC AFS Draft — Each note's governing PFRS/PAS/PFRF standard is resolved automatically from the 4-axis taxpayer compliance matrix."
        icon={<BookText className="w-5 h-5 text-indigo-500" />}
      />

      {/* Top Controls & Matrix Identity Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">
              <ShieldCheck className="w-3.5 h-3.5" />
              {blueprint.profileId}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
              <Scale className="w-3.5 h-3.5" />
              {generated.frameworkLabel}
            </span>
            <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              EOPT {blueprint.eoptPenalties.tier.toUpperCase()} · {blueprint.workflow.vatLabel}
            </span>
            <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
              {blueprint.pfrs.auditRequired === 'always'
                ? 'Mandatory AFS'
                : blueprint.pfrs.auditRequired === 'above_3m'
                  ? 'AFS if > ₱3M (SEC MC 4-2026)'
                  : 'Unaudited / SMR'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={reportingYear}
              onChange={(e) => setReportingYear(Number(e.target.value))}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 font-mono"
              aria-label="Reporting Year"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  FY {y}
                </option>
              ))}
            </select>

            {Object.keys(noteOverrides).length > 0 && (
              <button
                type="button"
                onClick={handleResetOverrides}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset to Matrix
              </button>
            )}

            <button
              type="button"
              onClick={handleCopyAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy Notes'}
            </button>

            <button
              type="button"
              onClick={handleDownloadDraft}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <FileDown className="w-3.5 h-3.5" />
              Export Draft (.txt)
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / PDF
            </button>
          </div>
        </div>

        {/* Active Overlays & Guardrails */}
        {blueprint.activeOverlays.length > 0 && (
          <div className="text-xs text-slate-600 dark:text-slate-300 pt-2 border-t border-slate-200 dark:border-slate-700">
            <span className="font-bold text-slate-700 dark:text-slate-200">Active Matrix Overlays: </span>
            {blueprint.activeOverlays.map((o) => o.label).join(' · ')}
          </div>
        )}

        {blueprint.guardrails.length > 0 && (
          <div className="space-y-1.5">
            {blueprint.guardrails.map((g) => (
              <div
                key={g.code}
                className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                  g.severity === 'error'
                    ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-800/60 dark:text-rose-200'
                    : g.severity === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200'
                      : 'bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-950/40 dark:border-blue-800/60 dark:text-blue-200'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <div>
                  <span className="font-bold">{g.title}: </span>
                  <span>{g.detail}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Printable Notes Document */}
      <div
        id="afs-notes-print-area"
        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-sm space-y-6"
      >
        {/* Formal SEC AFS Header */}
        <div className="text-center border-b border-slate-200 dark:border-slate-700 pb-4 space-y-1">
          <h2 className="text-base font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
            {generated.entityLegalName}
          </h2>
          <p className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
            Notes to Financial Statements
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            As of and for the Year Ended December 31, {reportingYear} · TIN: <span className="font-mono">{generated.tinDisplay}</span> · RDO: <span className="font-mono">{generated.rdoDisplay}</span>
          </p>
          <p className="text-[11px] italic text-slate-500 dark:text-slate-400">
            (Amounts in Philippine Pesos · Reporting Framework: {generated.frameworkLabel})
          </p>
        </div>

        {/* Quick PFRS Matrix Mapping Index */}
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="px-3 py-2 font-bold w-16">Note</th>
                <th className="px-3 py-2 font-bold">Disclosure Title</th>
                <th className="px-3 py-2 font-bold">Governing PFRS / Standard (Matrix-Resolved)</th>
                <th className="px-3 py-2 font-bold">4-Axis Trigger</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {generated.notes.map((n) => (
                <tr key={n.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-3 py-2 font-mono font-bold text-slate-700 dark:text-slate-200">
                    Note {n.noteNumber}
                  </td>
                  <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-100">
                    {n.title}
                  </td>
                  <td className="px-3 py-2 text-blue-700 dark:text-blue-300 font-medium">
                    {n.pfrsStandard}
                  </td>
                  <td className="px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                    {n.matrixTrigger}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Individual Numbered Notes */}
        <div className="space-y-4">
          {generated.notes.map((note) => {
            const currentBody = noteOverrides[note.id] ?? note.body;
            const isEditing = editingNoteId === note.id;
            const isCustomized = noteOverrides[note.id] !== undefined;

            return (
              <section
                key={note.id}
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Note {note.noteNumber} — {note.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200">
                        {note.pfrsStandard}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-200/80 text-slate-700 dark:bg-slate-700 dark:text-slate-300">
                        {note.matrixTrigger}
                      </span>
                      {isCustomized && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                          Edited
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setEditingNoteId(isEditing ? null : note.id)}
                    className="print:hidden inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-600 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors"
                  >
                    <Pencil className="w-3 h-3" />
                    {isEditing ? 'Done' : 'Edit Note'}
                  </button>
                </div>

                {isEditing ? (
                  <textarea
                    value={currentBody}
                    onChange={(e) =>
                      setNoteOverrides((prev) => ({ ...prev, [note.id]: e.target.value }))
                    }
                    rows={6}
                    className="w-full rounded-lg border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-900 p-3 text-xs leading-relaxed text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                ) : (
                  <div className="text-xs leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-line">
                    {currentBody}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
