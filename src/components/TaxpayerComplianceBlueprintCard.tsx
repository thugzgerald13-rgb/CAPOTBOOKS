// TaxpayerComplianceBlueprintCard.tsx — Live 4-axis Philippine BIR, EOPT, PFRS & ERP
// compliance preview panel embedded in Client Profile and Business Profile editors.

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Boxes,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Copy,
  FileText,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import type { BusinessProfile, Client } from '../types';
import {
  resolveTaxpayerComplianceBlueprint,
  type BooksRegistrationMode,
} from '../lib/taxpayerComplianceMatrix';

interface TaxpayerComplianceBlueprintCardProps {
  entity?: Partial<Client & BusinessProfile> | null;
  userRole?: string | null;
  isAdmin?: boolean;
  defaultExpanded?: boolean;
}

const BOOKS_MODE_LABELS: Record<BooksRegistrationMode, string> = {
  manual: 'Manual Bound Books',
  loose_leaf: 'Loose-Leaf / CBA',
  cas_cba: 'Computerized (CAS / CBA)',
};

const TIER_BADGE_STYLES: Record<string, string> = {
  micro: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  small: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  medium: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  large: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200',
};

export function TaxpayerComplianceBlueprintCard({
  entity,
  userRole,
  isAdmin = false,
  defaultExpanded = false,
}: TaxpayerComplianceBlueprintCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);

  const blueprint = useMemo(
    () => resolveTaxpayerComplianceBlueprint(entity, { userRole, isAdmin }),
    [entity, userRole, isAdmin],
  );

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(blueprint, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const tierKey = blueprint.eoptPenalties.tier;
  const errorCount = blueprint.guardrails.filter((g) => g.severity === 'error').length;
  const warnCount = blueprint.guardrails.filter((g) => g.severity === 'warning').length;

  return (
    <div className="mb-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/50 overflow-hidden">
      {/* Summary Header Bar */}
      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex items-center gap-2.5 text-left flex-1 min-w-0"
        >
          <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                4-Axis Compliance Blueprint
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200">
                {blueprint.profileId}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                  TIER_BADGE_STYLES[tierKey] || TIER_BADGE_STYLES.micro
                }`}
              >
                EOPT {tierKey} · {(blueprint.eoptPenalties.surchargeRate * 100).toFixed(0)}% / {(blueprint.eoptPenalties.annualInterestRate * 100).toFixed(0)}%
              </span>
              {errorCount > 0 && (
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200">
                  {errorCount} Rule Conflict{errorCount > 1 ? 's' : ''}
                </span>
              )}
              {errorCount === 0 && warnCount > 0 && (
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                  {warnCount} Notice{warnCount > 1 ? 's' : ''}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {blueprint.profileLabel} — {blueprint.pfrs.label}
            </p>
          </div>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopyJson}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            title="Copy resolved 4-axis compliance blueprint as JSON"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied JSON' : 'Copy JSON'}</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors"
          >
            <span>{expanded ? 'Hide Matrix' : 'View Matrix'}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Guardrail Warnings (always visible if errors/warnings exist) */}
      {blueprint.guardrails.length > 0 && (
        <div className="px-4 py-2.5 space-y-1.5 border-b border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60">
          {blueprint.guardrails.map((g) => {
            const tone =
              g.severity === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-800/60 dark:text-rose-200'
                : g.severity === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200'
                  : 'bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-950/40 dark:border-blue-800/60 dark:text-blue-200';
            return (
              <div key={g.code} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${tone}`}>
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <div>
                  <span className="font-bold">{g.title}: </span>
                  <span>{g.detail}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Expanded 5-List Matrix */}
      {expanded && (
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          {/* 1. Books of Accounts */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 p-3">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                <BookOpen className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Books of Accounts</span>
              </div>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                {BOOKS_MODE_LABELS[blueprint.booksMode.recommended]}
              </span>
            </div>
            <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 list-disc pl-4">
              {blueprint.booksOfAccounts.map((book) => (
                <li key={book}>{book}</li>
              ))}
            </ul>
            <p className="mt-2 text-[10px] text-slate-500 dark:text-slate-400">
              {blueprint.booksMode.orusNote}
            </p>
          </div>

          {/* 2. BIR Forms & Attachments */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 p-3">
            <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100 mb-2">
              <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Required BIR Forms &amp; Attachments</span>
            </div>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {blueprint.birForms.allUniqueForms.map((form) => (
                <span
                  key={form}
                  className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 font-mono text-[10px] font-bold border border-emerald-200/70 dark:border-emerald-800/60"
                >
                  {form}
                </span>
              ))}
            </div>
            {blueprint.birForms.attachments.length > 0 && (
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Attachments: </span>
                {blueprint.birForms.attachments.join(' · ')}
              </div>
            )}
          </div>

          {/* 3. PFRS & Notes to FS */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 p-3">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                <Scale className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>PFRS &amp; Notes to Financial Statements</span>
              </div>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">
                {blueprint.pfrs.auditRequired === 'always'
                  ? 'AFS Required'
                  : blueprint.pfrs.auditRequired === 'above_3m'
                    ? 'AFS if > ₱3M'
                    : 'No Audit'}
              </span>
            </div>
            <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">
              {blueprint.pfrs.label}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 mb-2">
              {blueprint.pfrs.auditBasis}
            </p>
            <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 list-disc pl-4">
              {blueprint.pfrs.keyNotesToFs.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>

          {/* 4. Other PH Business / Tax Compliances */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 p-3">
            <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100 mb-2">
              <ClipboardCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Other Philippine Business / Tax Compliances</span>
            </div>
            <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 list-disc pl-4">
              {blueprint.otherCompliances.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>

          {/* 5. ERP Modules & Active Counterparty Overlays (Full Width) */}
          <div className="md:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                <Boxes className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>CAPOTBOOKS ERP Modules &amp; Active Counterparty Overlays</span>
              </div>
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                Recommended Bundle: <strong className="text-slate-700 dark:text-slate-200">{blueprint.erp.recommendedBundle}</strong>
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {blueprint.erp.requiredModules.map((mod) => (
                <span
                  key={mod.id}
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                    mod.availableForRole
                      ? 'bg-blue-50 dark:bg-blue-900/40 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800/60'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {mod.label}
                  {!mod.availableForRole ? ' (Accountant Plan)' : ''}
                </span>
              ))}
            </div>
            {blueprint.activeOverlays.length > 0 && (
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Active Overlays: </span>
                {blueprint.activeOverlays.map((o) => o.label).join(' · ')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
