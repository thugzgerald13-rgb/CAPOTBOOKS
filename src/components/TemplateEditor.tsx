// TemplateEditor.tsx — QBO/Zoho-grade split-screen modal to create & customize
// Billing, E-Invoice, and SOA templates with LIVE real-time visual preview,
// 5 structural layouts, E-Signature, Payment QR (GCash/Maya/QRPh), and BIR EOPT
// supplementary stamp support.
import React, { useEffect, useState } from 'react';
import { Modal, Field, Input, Select, Textarea, Button } from './ui';
import { toast } from './ui/Toast';
import { Trash2, Upload, Eye, QrCode, PenTool, Download, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react';
import type { InvoiceTemplate, TemplateDocType } from '../types';
import { useAuth } from '../context/AuthContext';
import {
  blankTemplate,
  exportTemplatePackJson,
  importTemplatePackJson,
  upgradeCustomTemplates,
  restoreTemplateBackup,
  hasTemplateBackup,
} from '../lib/invoiceTemplates';

interface Props {
  open: boolean;
  onClose: () => void;
  clientId: string;
  docType: TemplateDocType;
  editing?: InvoiceTemplate | null;
  onSave: (tpl: InvoiceTemplate) => void;
  onDelete?: (id: string) => void;
}

const FONT_CSS: Record<string, string> = {
  helvetica: 'Arial, Helvetica, sans-serif',
  times: 'Georgia, "Times New Roman", serif',
  courier: '"Courier New", monospace',
};

export function TemplateEditor({ open, onClose, clientId, docType, editing, onSave, onDelete }: Props) {
  const { isAdmin } = useAuth();
  const [tpl, setTpl] = useState<InvoiceTemplate>(() => editing || blankTemplate(docType, 'My Template'));
  const [hasBackup, setHasBackup] = useState(false);

  useEffect(() => {
    if (open && isAdmin && clientId) setHasBackup(hasTemplateBackup(clientId));
  }, [open, isAdmin, clientId]);

  useEffect(() => {
    if (open) setTpl(editing || blankTemplate(docType, 'My Template'));
  }, [open, editing, docType]);

  if (!open) return null;
  const set = (patch: Partial<InvoiceTemplate>) => setTpl(t => ({ ...t, ...patch }));
  const isBuiltin = !!tpl.builtin;
  const layout = tpl.layoutStyle || 'modern';

  const readImageFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
    onLoaded: (dataUrl: string) => void
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowed = new Set(['image/png', 'image/jpeg', 'image/webp']);
    if (!allowed.has(file.type)) {
      toast.error('Please upload a PNG, JPG, or WEBP image.');
      e.target.value = '';
      return;
    }
    let processed: File | Blob = file;
    try {
      if (file.size > 150 * 1024) {
        const imageCompression = (await import('browser-image-compression')).default;
        processed = await imageCompression(file, {
          maxSizeMB: 0.15,
          maxWidthOrHeight: 1200,
          useWebWorker: true,
        });
      }
    } catch {
      // fall back to size check on original
    }
    if (processed.size > 250 * 1024) {
      toast.error('Image is still larger than 250 KB after compression. Please use a smaller image.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => onLoaded(String(reader.result));
    reader.readAsDataURL(processed);
  };

  const fontStack = FONT_CSS[tpl.fontFamily || 'helvetica'] || FONT_CSS.helvetica;
  const isAccountingFirmLayout = layout === 'accounting-firm';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isBuiltin ? `Duplicate & customize: ${tpl.name}` : (editing ? 'Edit Template' : 'New Template')}
      size="xl"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 max-h-[74vh] overflow-y-auto pr-1">
        {/* ============================================================= */}
        {/* LEFT COLUMN: EDITOR CONTROLS (7 cols)                         */}
        {/* ============================================================= */}
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Template name">
              <Input value={tpl.name} onChange={e => set({ name: e.target.value })} disabled={isBuiltin} />
            </Field>
            <Field label="Document type">
              <Select value={tpl.docType} onChange={e => set({ docType: e.target.value as TemplateDocType })} disabled={isBuiltin}>
                <option value="billing">Billing / Service Invoice</option>
                <option value="e-invoice">E-Invoice (BIR EIS)</option>
                <option value="soa">Statement of Account (SOA)</option>
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Structural Layout">
              <Select
                value={layout}
                onChange={e => set({ layoutStyle: e.target.value as InvoiceTemplate['layoutStyle'] })}
              >
                <option value="modern">Modern Band (Full Color Header)</option>
                <option value="classic">Classic Boxed (Double-Rule Header)</option>
                <option value="minimal">Minimalist Executive (Clean Top Accent)</option>
                <option value="left-accent">Left-Accent (Vertical Margin Bar)</option>
                <option value="accounting-firm">Accounting Firm (Grouped Fees + Advances)</option>
              </Select>
            </Field>
            <Field label="Document title (printed on header)">
              <Input value={tpl.documentTitle} onChange={e => set({ documentTitle: e.target.value.toUpperCase() })} />
            </Field>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Field label="Primary color">
              <Input type="color" value={tpl.primaryColor} onChange={e => set({ primaryColor: e.target.value })} className="h-10 p-1" />
            </Field>
            <Field label="Secondary color">
              <Input type="color" value={tpl.secondaryColor} onChange={e => set({ secondaryColor: e.target.value })} className="h-10 p-1" />
            </Field>
            <Field label="Font">
              <Select value={tpl.fontFamily} onChange={e => set({ fontFamily: e.target.value as any })}>
                <option value="helvetica">Helvetica (sans)</option>
                <option value="times">Times (serif)</option>
                <option value="courier">Courier (mono)</option>
              </Select>
            </Field>
          </div>

          {/* Media Uploads: Logo, Payment QR, E-Signature */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Company Logo">
              <div className="flex items-center gap-2">
                <label className="cursor-pointer text-[11px] font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" /> Logo
                  <input type="file" accept="image/*" className="hidden" onChange={e => readImageFile(e, url => set({ logoDataUrl: url, showLogo: true }))} />
                </label>
                {tpl.logoDataUrl && (
                  <button type="button" onClick={() => set({ logoDataUrl: undefined, showLogo: false })} className="text-rose-500 p-1" title="Remove logo">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </Field>

            <Field label="Payment QR (GCash/Maya)">
              <div className="flex items-center gap-2">
                <label className="cursor-pointer text-[11px] font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5">
                  <QrCode className="w-3.5 h-3.5" /> Upload QR
                  <input type="file" accept="image/*" className="hidden" onChange={e => readImageFile(e, url => set({ paymentQrDataUrl: url }))} />
                </label>
                {tpl.paymentQrDataUrl && (
                  <button type="button" onClick={() => set({ paymentQrDataUrl: undefined })} className="text-rose-500 p-1" title="Remove payment QR">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </Field>

            <Field label="E-Signature Image">
              <div className="flex items-center gap-2">
                <label className="cursor-pointer text-[11px] font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5" /> Signature
                  <input type="file" accept="image/*" className="hidden" onChange={e => readImageFile(e, url => set({ signatureDataUrl: url }))} />
                </label>
                {tpl.signatureDataUrl && (
                  <button type="button" onClick={() => set({ signatureDataUrl: undefined })} className="text-rose-500 p-1" title="Remove signature">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Authorized Signatory Name">
              <Input value={tpl.signatoryName || ''} onChange={e => set({ signatoryName: e.target.value })} placeholder="e.g., Juan Dela Cruz, CPA" />
            </Field>
            <Field label="Signatory Title / Role">
              <Input value={tpl.signatoryTitle || ''} onChange={e => set({ signatoryTitle: e.target.value })} placeholder="e.g., Managing Partner" />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Company name override">
              <Input value={tpl.companyNameOverride || ''} onChange={e => set({ companyNameOverride: e.target.value })} placeholder="Defaults to Business Profile" />
            </Field>
            <Field label="Tagline (under company name)">
              <Input value={tpl.tagline || ''} onChange={e => set({ tagline: e.target.value })} placeholder="e.g., Certified Public Accountants" />
            </Field>
          </div>

          <Field label="Payment instructions (GCash / Maya / Bank details)">
            <Textarea rows={2} value={tpl.paymentInstructions || ''} onChange={e => set({ paymentInstructions: e.target.value })} placeholder="Leave blank to use Business Profile" />
          </Field>

          <Field label="Terms & conditions">
            <Textarea rows={2} value={tpl.termsAndConditions} onChange={e => set({ termsAndConditions: e.target.value })} />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="BIR ATP / PTU / Serial Footer (optional)">
              <Input value={tpl.birFooterNote || ''} onChange={e => set({ birFooterNote: e.target.value })} placeholder="e.g., ATP No. 000-0000 · Series 0001–1000" />
            </Field>
            <Field label="General Footer Note">
              <Input value={tpl.footerNote || ''} onChange={e => set({ footerNote: e.target.value })} />
            </Field>
          </div>

          {/* Dev-Only Variant: Template Upgrader & Migration Pack (visible strictly to Developer) */}
          {isAdmin && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>Template Upgrader &amp; Pack (Dev Only)</span>
                </div>
                <span className="text-[10px] font-mono text-emerald-700/80 dark:text-emerald-400/80">schema v2</span>
              </div>
              <p className="text-[10px] text-slate-600 dark:text-slate-400">
                Web equivalent of Forms backup/upgrade: export or import custom Invoice &amp; SOA template packs across workspaces, auto-upgrade legacy templates (saving a backup first), or restore from backup.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    try {
                      const json = exportTemplatePackJson(clientId);
                      const blob = new Blob([json], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `capotbooks-templates-${clientId || 'workspace'}.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      toast.success('Custom template pack exported.');
                    } catch (err) {
                      toast.error(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
                    }
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-emerald-900/30"
                >
                  <Download className="w-3.5 h-3.5" /> Export Pack
                </button>
                <label className="cursor-pointer inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-emerald-900/30">
                  <Upload className="w-3.5 h-3.5" /> Import Pack
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      const reader = new FileReader();
                      reader.onload = () => {
                        try {
                          const res = importTemplatePackJson(clientId, String(reader.result || ''), docType);
                          setHasBackup(true);
                          toast.success(`Imported & upgraded ${res.imported} template(s) (backed up ${res.backedUp} existing).`);
                        } catch (err) {
                          toast.error(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
                        }
                      };
                      reader.readAsText(file);
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const res = upgradeCustomTemplates(clientId);
                    setHasBackup(true);
                    toast.success(`Backed up ${res.backedUp} and upgraded ${res.upgraded} custom template(s) to schema v2.`);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Backup &amp; Upgrade
                </button>
                {hasBackup && (
                  <button
                    type="button"
                    onClick={() => {
                      const res = restoreTemplateBackup(clientId);
                      toast.success(`Restored ${res.restored} template(s) from backup.`);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Restore Backup
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Custom Letterhead / Pre-Printed BIR Form Overlay */}
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/40 dark:bg-indigo-950/20 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-black uppercase tracking-wider text-indigo-800 dark:text-indigo-200">
                  Own Letterhead / Pre-Printed BIR Form Overlay
                </div>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  Upload a blank PNG/JPG/WEBP letterhead or scan of your pre-printed invoice/SOA, then nudge offsets to align.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="cursor-pointer text-[11px] font-bold border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 rounded-lg px-2.5 py-1.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" /> {tpl.backgroundDataUrl ? 'Replace' : 'Upload Letterhead'}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={e => readImageFile(e, url => set({ backgroundDataUrl: url, backgroundOpacity: tpl.backgroundOpacity ?? 1 }))} />
                </label>
                {tpl.backgroundDataUrl && (
                  <button type="button" onClick={() => set({ backgroundDataUrl: undefined, dataOnlyPrint: false })} className="text-rose-500 p-1" title="Remove letterhead background">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px]">
              <Field label="Top Offset (mm)">
                <Input
                  type="number"
                  step="1"
                  value={tpl.printOffsetTopMm ?? 0}
                  onChange={e => set({ printOffsetTopMm: Number(e.target.value) || 0 })}
                />
              </Field>
              <Field label="Left Offset (mm)">
                <Input
                  type="number"
                  step="1"
                  value={tpl.printOffsetLeftMm ?? 0}
                  onChange={e => set({ printOffsetLeftMm: Number(e.target.value) || 0 })}
                />
              </Field>
              <Field label={`Bg Opacity (${Math.round((tpl.backgroundOpacity ?? 1) * 100)}%)`}>
                <input
                  type="range"
                  min="0.1"
                  max="1"
                  step="0.05"
                  value={tpl.backgroundOpacity ?? 1}
                  disabled={!tpl.backgroundDataUrl}
                  onChange={e => set({ backgroundOpacity: Number(e.target.value) })}
                  className="w-full mt-2 accent-indigo-600 disabled:opacity-40"
                />
              </Field>
              <label className="flex items-center gap-2 cursor-pointer p-2 mt-4 rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900">
                <input
                  type="checkbox"
                  checked={!!tpl.dataOnlyPrint}
                  onChange={e => set({ dataOnlyPrint: e.target.checked })}
                  className="w-3.5 h-3.5 shrink-0 accent-indigo-600"
                />
                <span className="font-semibold text-[10px] text-slate-700 dark:text-slate-200 leading-tight">Data-only print</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            {([
              ['showSellerTin', 'Seller TIN'],
              ['showSellerAddress', 'Seller address'],
              ['showBuyerTin', 'Buyer TIN'],
              ['showBuyerAddress', 'Buyer address'],
              ['showVatBreakdown', 'VAT breakdown'],
              ['showPaymentInstructions', 'Payment details'],
              ['showLogo', 'Show logo'],
              ['showQrPlaceholder', 'BIR EIS QR box'],
              ['showNotValidInputTaxStamp', 'EOPT "Not Valid for Input Tax" Stamp'],
            ] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 cursor-pointer p-2 rounded border border-slate-200 dark:border-slate-700">
                <input
                  type="checkbox"
                  checked={!!(tpl as any)[key]}
                  onChange={e => set({ [key]: e.target.checked } as any)}
                  className="w-3.5 h-3.5 shrink-0"
                />
                <span className="font-semibold text-[11px] text-slate-600 dark:text-slate-300 leading-tight">{label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* ============================================================= */}
        {/* RIGHT COLUMN: LIVE REAL-TIME VISUAL PREVIEW (5 cols)          */}
        {/* ============================================================= */}
        <div className="lg:col-span-5 flex flex-col">
          <div className="flex items-center justify-between mb-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-slate-500">
              <Eye className="w-3.5 h-3.5 text-blue-500" /> Live Preview
            </span>
            <span className="text-[10px] font-semibold text-slate-400 uppercase">{layout} layout</span>
          </div>

          <div
            style={{
              fontFamily: fontStack,
              ...(layout === 'left-accent' ? { borderLeftWidth: '6px', borderLeftColor: tpl.primaryColor } : {}),
            }}
            className="relative bg-white text-slate-900 rounded-xl border border-slate-300 shadow-md overflow-hidden text-[10px] leading-snug flex-1 flex flex-col justify-between"
          >
            {tpl.backgroundDataUrl && (
              <img
                src={tpl.backgroundDataUrl}
                alt="Letterhead background"
                style={{ opacity: tpl.backgroundOpacity ?? 1 }}
                className="pointer-events-none absolute inset-0 w-full h-full object-fill z-0"
              />
            )}
            <div
              className="relative z-10 flex-1 flex flex-col justify-between"
              style={{
                paddingTop: tpl.printOffsetTopMm ? `${Math.max(0, tpl.printOffsetTopMm) * 1.2}px` : undefined,
                paddingLeft: tpl.printOffsetLeftMm ? `${Math.max(0, tpl.printOffsetLeftMm) * 1.2}px` : undefined,
              }}
            >
            <div>
              {/* Preview Header adapts to layoutStyle */}
              {layout === 'modern' && (
                <div style={{ backgroundColor: tpl.primaryColor }} className="p-4 text-white flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    {tpl.showLogo && tpl.logoDataUrl && (
                      <img src={tpl.logoDataUrl} alt="Logo" className="h-8 w-8 object-contain bg-white rounded p-0.5" />
                    )}
                    <div>
                      <div className="font-bold text-xs">{tpl.companyNameOverride || 'YOUR ACCOUNTING FIRM'}</div>
                      {tpl.tagline && <div className="text-[9px] opacity-85">{tpl.tagline}</div>}
                      {tpl.showSellerTin !== false && <div className="text-[8px] opacity-80">TIN: 123-456-789-000 (VAT)</div>}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-black text-xs tracking-wide">{tpl.documentTitle || 'INVOICE'}</div>
                    <div className="text-[9px] opacity-85">#SI-0001</div>
                  </div>
                </div>
              )}

              {layout === 'classic' && (
                <div style={{ borderBottomColor: tpl.primaryColor }} className="p-4 border-b-4 border-double flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {tpl.showLogo && tpl.logoDataUrl && <img src={tpl.logoDataUrl} alt="Logo" className="h-8 object-contain" />}
                    <div>
                      <div style={{ color: tpl.primaryColor }} className="font-black text-xs uppercase">{tpl.companyNameOverride || 'YOUR ACCOUNTING FIRM'}</div>
                      {tpl.tagline && <div className="text-[9px] text-slate-500">{tpl.tagline}</div>}
                      {tpl.showSellerTin !== false && <div className="text-[8px] text-slate-500">TIN: 123-456-789-000</div>}
                    </div>
                  </div>
                  <div className="text-right">
                    <div style={{ color: tpl.primaryColor }} className="font-black text-xs">{tpl.documentTitle || 'INVOICE'}</div>
                    <div className="text-[9px] text-slate-500">#SI-0001</div>
                  </div>
                </div>
              )}

              {layout === 'left-accent' && (
                <div className="p-4 border-b border-slate-200 flex items-start justify-between gap-2 bg-slate-50/60">
                  <div className="flex items-center gap-2.5">
                    {tpl.showLogo && tpl.logoDataUrl && <img src={tpl.logoDataUrl} alt="Logo" className="h-8 object-contain" />}
                    <div>
                      <div style={{ color: tpl.primaryColor }} className="font-black text-xs tracking-tight">{tpl.companyNameOverride || 'YOUR ACCOUNTING FIRM'}</div>
                      {tpl.tagline && <div className="text-[9px] text-slate-500">{tpl.tagline}</div>}
                      {tpl.showSellerTin !== false && <div className="text-[8px] text-slate-500">TIN: 123-456-789-000</div>}
                    </div>
                  </div>
                  <div className="text-right">
                    <div style={{ color: tpl.primaryColor }} className="font-black text-xs uppercase tracking-wider">{tpl.documentTitle || 'INVOICE'}</div>
                    <div className="text-[9px] text-slate-500">#SI-0001 · Due Dec 15</div>
                  </div>
                </div>
              )}

              {(layout === 'minimal' || layout === 'accounting-firm') && (
                <div style={{ borderTopColor: tpl.primaryColor }} className="p-4 border-t-4 flex items-start justify-between gap-2 border-b border-slate-200">
                  <div className="flex items-center gap-2">
                    {tpl.showLogo && tpl.logoDataUrl && <img src={tpl.logoDataUrl} alt="Logo" className="h-8 object-contain" />}
                    <div>
                      <div className="font-black text-xs text-slate-900">{tpl.companyNameOverride || 'YOUR ACCOUNTING FIRM'}</div>
                      {tpl.tagline && <div className="text-[9px] text-slate-500">{tpl.tagline}</div>}
                      {tpl.showSellerTin !== false && <div className="text-[8px] text-slate-500">TIN: 123-456-789-000</div>}
                    </div>
                  </div>
                  <div className="text-right">
                    <div style={{ color: tpl.primaryColor }} className="font-black text-xs tracking-wider">{tpl.documentTitle || 'BILLING INVOICE'}</div>
                    <div className="text-[9px] text-slate-500">#SI-0001 · Due Dec 15</div>
                  </div>
                </div>
              )}

              {/* Body */}
              <div className="p-4 space-y-3">
                <div className="flex justify-between gap-2 text-[9px]">
                  <div>
                    <div className="font-bold uppercase text-slate-400">Bill To</div>
                    <div className="font-bold text-slate-800">Sample Client Corp.</div>
                    {tpl.showBuyerTin && <div className="text-slate-500">TIN: 234-567-890-000</div>}
                    {tpl.showBuyerAddress && <div className="text-slate-500">Makati City, Metro Manila</div>}
                  </div>
                  <div className="text-right text-slate-500">
                    <div>Date: 2026-11-29</div>
                    <div>Terms: Net 15</div>
                  </div>
                </div>

                {/* Sample Line Items */}
                <table className="w-full border-collapse text-[9px]">
                  <thead>
                    <tr style={{ backgroundColor: tpl.secondaryColor }} className="border-y border-slate-200 font-bold text-slate-700">
                      <th className="py-1 px-1.5 text-left">Description</th>
                      <th className="py-1 px-1.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isAccountingFirmLayout ? (
                      <>
                        <tr className="bg-slate-50 font-bold text-[8px] uppercase text-slate-500">
                          <td colSpan={2} className="py-1 px-1.5">Professional Fees (VATable)</td>
                        </tr>
                        <tr className="border-b border-slate-100">
                          <td className="py-1 px-1.5">Monthly Retainer &amp; Tax Compliance</td>
                          <td className="py-1 px-1.5 text-right font-mono">11,200.00</td>
                        </tr>
                        <tr className="bg-slate-50 font-bold text-[8px] uppercase text-slate-500">
                          <td colSpan={2} className="py-1 px-1.5">Client Advances / Reimbursements (Non-VAT)</td>
                        </tr>
                        <tr className="border-b border-slate-100">
                          <td className="py-1 px-1.5">SSS / HDMF / PhilHealth &amp; BIR Remittance</td>
                          <td className="py-1 px-1.5 text-right font-mono">15,000.00</td>
                        </tr>
                      </>
                    ) : (
                      <>
                        <tr className="border-b border-slate-100">
                          <td className="py-1.5 px-1.5">Professional Services / Retainer</td>
                          <td className="py-1.5 px-1.5 text-right font-mono">11,200.00</td>
                        </tr>
                        <tr className="border-b border-slate-100">
                          <td className="py-1.5 px-1.5">Reimbursable Client Advances</td>
                          <td className="py-1.5 px-1.5 text-right font-mono">15,000.00</td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>

                {/* Totals */}
                <div style={{ backgroundColor: tpl.secondaryColor }} className="ml-auto w-3/5 rounded-lg p-2 space-y-0.5 text-[9px]">
                  {tpl.showVatBreakdown && (
                    <>
                      <div className="flex justify-between text-slate-600"><span>Net of VAT (Fees)</span><span className="font-mono">10,000.00</span></div>
                      <div className="flex justify-between text-slate-600"><span>12% Output VAT</span><span className="font-mono">1,200.00</span></div>
                      <div className="flex justify-between text-slate-600"><span>Client Advances</span><span className="font-mono">15,000.00</span></div>
                    </>
                  )}
                  <div style={{ color: tpl.primaryColor }} className="flex justify-between font-black text-[10px] border-t border-slate-300 pt-1">
                    <span>TOTAL DUE</span>
                    <span className="font-mono">₱26,200.00</span>
                  </div>
                </div>

                {/* Payment Instructions + QR + Signatory */}
                <div className="flex items-end justify-between gap-2 pt-2 border-t border-slate-100">
                  <div className="flex items-center gap-2 min-w-0">
                    {tpl.paymentQrDataUrl && (
                      <img src={tpl.paymentQrDataUrl} alt="Payment QR" className="w-11 h-11 object-contain border border-slate-200 rounded p-0.5 shrink-0" />
                    )}
                    {tpl.showPaymentInstructions && (
                      <div className="text-[8px] text-slate-500 whitespace-pre-line truncate">
                        {tpl.paymentInstructions || 'GCash / Bank Transfer details from Business Profile'}
                      </div>
                    )}
                  </div>
                  {(tpl.signatoryName || tpl.signatureDataUrl) && (
                    <div className="text-center shrink-0">
                      {tpl.signatureDataUrl && (
                        <img src={tpl.signatureDataUrl} alt="Signature" className="h-7 mx-auto object-contain mb-0.5" />
                      )}
                      <div className="border-t border-slate-400 pt-0.5 font-bold text-[8.5px] text-slate-800 px-2">
                        {tpl.signatoryName || 'Authorized Signatory'}
                      </div>
                      {tpl.signatoryTitle && <div className="text-[7.5px] text-slate-500">{tpl.signatoryTitle}</div>}
                    </div>
                  )}
                </div>

                {/* EOPT Supplementary Stamp */}
                {tpl.showNotValidInputTaxStamp && (
                  <div className="text-center border-2 border-rose-600 text-rose-700 font-black text-[8.5px] uppercase tracking-wider py-1 px-2 rounded">
                    THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX
                  </div>
                )}
              </div>
            </div>

            {/* Preview Footer */}
            <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 text-[8px] text-slate-400 space-y-0.5">
              {tpl.birFooterNote && <div className="font-semibold text-slate-500">{tpl.birFooterNote}</div>}
              {tpl.footerNote && <div>{tpl.footerNote}</div>}
            </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex justify-between items-center mt-5 pt-4 border-t border-slate-200 dark:border-slate-700">
        <div>
          {editing && !isBuiltin && onDelete && (
            <Button variant="danger" onClick={() => { onDelete(editing.id); onClose(); }}><Trash2 className="w-4 h-4" /> Delete</Button>
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => { onSave({ ...tpl, builtin: false }); onClose(); }}>
            {isBuiltin ? 'Save as custom template' : 'Save template'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
