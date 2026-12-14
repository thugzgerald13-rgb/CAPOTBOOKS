import React, { useState, useMemo, useEffect, useRef } from 'react';
import { CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import type { Client, BusinessProfile } from '../types';
import {
  PT_ATC_TABLE_2551Q,
  GMP_1600VT_ATCS,
  FWT_1601FQ_ATCS,
  PAYMENT_0605_ATCS,
  SPECIAL_LAW_TREATY_OPTIONS,
  MONTH_OPTIONS,
  EBIR_RDO_OPTIONS,
  EW_ATC_CODES,
  getOfficialBirFormMeta,
  buildInitialRecreatedFormState,
  computeRecreatedFormTotals,
  validateRecreatedBirForm,
  formatEBirAmount,
  printRecreatedBirFormPages,
  round2,
  type PeriodLedgerInput,
  type RecreatedFormDraftState,
  type ComputedRecreatedTotals,
} from '../lib/offlineEBirFormCatalog';
import { resolveOfficialPdf417Uri, type FormRendererContext } from './bir-forms/birFormPrimitives';
import { renderOfficial2550QPages } from './bir-forms/Vat2550QApril2024';
import {
  renderOfficial0619FPages,
  renderOfficial1601FQPages,
  renderOfficial1604CPages,
  renderOfficial1604EPages,
  renderOfficial1604FPages,
} from './bir-forms/WithholdingRemittanceForms';
import {
  render1700Pages,
  render1701QPages,
  render1701APages,
  render1701MSPages,
  render1701Pages,
} from './bir-forms/IndividualItrForms';
import {
  render1702QPages,
  render1702RTPages,
  render1702EXPages,
  render1702MXPages,
} from './bir-forms/CorporateItrForms';

export interface OfflineEBirFormViewerProps {
  formId: string;
  year: number;
  month: number;
  quarter: number;
  onChangeYear?: (year: number) => void;
  onChangeMonth?: (month: number) => void;
  onChangeQuarter?: (quarter: number) => void;
  profile: Partial<Client & BusinessProfile> | null | undefined;
  ledger: PeriodLedgerInput;
  canEdit?: boolean;
  canPrint?: boolean;
  canExport?: boolean;
  canPaidExport?: boolean;
  onSaveXml: (draft: RecreatedFormDraftState, totals: ComputedRecreatedTotals) => void;
  onDownloadProfileXml?: () => void;
  onNotify?: (message: string) => void;
  actionsRef?: React.MutableRefObject<{ printForm: () => void; saveXml: () => void } | null>;
}

const SILVER_ROW_BG = 'linear-gradient(180deg, #f5f5f5 0%, #dcdcdc 100%)';
const SILVER_HEADER_BG = 'linear-gradient(180deg, #eeeeee 0%, #cfcfcf 100%)';
const CELL_BORDER = '1px solid #9a9a9a';

const INSET_BASE: React.CSSProperties = {
  borderTop: '2px solid #848484',
  borderLeft: '2px solid #848484',
  borderRight: '1px solid #e4e4e4',
  borderBottom: '1px solid #e4e4e4',
  fontFamily: 'Arial, Helvetica, sans-serif',
  fontSize: '12px',
  lineHeight: '1.2',
  padding: '2px 5px',
  outline: 'none',
};


/** Official Bureau of Internal Revenue (BIR) Seal logo (embedded PNG for offline/print fidelity). */
const OFFICIAL_BIR_LOGO_DATA_URI = 'data:image/png;base64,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';

function BirSealSvg() {
  return (
    <img
      src={OFFICIAL_BIR_LOGO_DATA_URI}
      alt="Bureau of Internal Revenue Seal"
      width={46}
      height={46}
      style={{ width: '46px', height: '46px', objectFit: 'contain', flexShrink: 0, display: 'block' }}
    />
  );
}

/**
 * ISO/IEC 15417 Code 128B bar/space width patterns (indices 0..106).
 * Generates a real, scanner-readable 1D barcode encoding the exact BIR form code
 * (e.g., "2551Q 01/18ENCS P1") with Start B, Mod-103 checksum, Stop pattern, and 10X quiet zones.
 */
const CODE128_PATTERNS: readonly string[] = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

function Pdf417BarcodeSvg({ code, formId, pageNumber }: { code: string; formId?: string; pageNumber?: number }) {
  const { bars, totalModules } = useMemo(() => {
    const clean = Array.from(String(code || '')).map(ch => {
      const cp = ch.charCodeAt(0);
      return cp >= 32 && cp <= 126 ? ch : ' ';
    }).join('');

    const codes: number[] = [104]; // Start Code B
    let checksum = 104;
    for (let i = 0; i < clean.length; i++) {
      const val = clean.charCodeAt(i) - 32;
      codes.push(val);
      checksum += val * (i + 1);
    }
    codes.push(checksum % 103);
    codes.push(106); // Stop pattern (2331112)

    const out: Array<{ x: number; w: number }> = [];
    let x = 10; // 10-module left quiet zone
    for (const c of codes) {
      const pat = CODE128_PATTERNS[c] || '';
      for (let i = 0; i < pat.length; i++) {
        const w = pat.charCodeAt(i) - 48;
        if (i % 2 === 0) out.push({ x, w });
        x += w;
      }
    }
    return { bars: out, totalModules: x + 10 }; // 10-module right quiet zone
  }, [code]);

  const officialPdf417 = resolveOfficialPdf417Uri(formId, pageNumber, code);
  if (officialPdf417) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <img
          src={officialPdf417}
          alt={code}
          style={{
            width: '214px',
            height: '52px',
            objectFit: 'contain',
            imageRendering: 'pixelated',
            display: 'block',
            background: '#ffffff',
          }}
        />
        <div style={{ fontSize: '10px', fontFamily: 'Arial, Helvetica, sans-serif', color: '#000', letterSpacing: '0.2px', marginTop: '2px' }}>
          {code}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <svg
        width="216"
        height="46"
        viewBox={`0 0 ${totalModules} 46`}
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
        aria-label={code}
        style={{ display: 'block', background: '#ffffff' }}
      >
        <rect x="0" y="0" width={totalModules} height="46" fill="#ffffff" />
        {bars.map((bar, idx) => (
          <rect key={idx} x={bar.x} y="3" width={bar.w} height="40" fill="#000000" />
        ))}
      </svg>
      <div style={{ fontSize: '10px', fontFamily: 'Arial, Helvetica, sans-serif', color: '#000', letterSpacing: '0.2px', marginTop: '2px' }}>
        {code}
      </div>
    </div>
  );
}

/** Classic Offline eBIRForms inset money input (right-aligned 0.00, comma formatted on blur). */
function EBirMoneyInput({
  value,
  onChange,
  disabled = false,
  width = '100%',
  bold = false,
  ariaLabel,
}: {
  value: number;
  onChange?: (next: number) => void;
  disabled?: boolean;
  width?: string | number;
  bold?: boolean;
  ariaLabel?: string;
}) {
  const [focused, setFocused] = useState(false);
  const [raw, setRaw] = useState('');

  const displayValue = focused ? raw : formatEBirAmount(value);

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      disabled={disabled || !onChange}
      value={displayValue}
      onFocus={() => {
        setFocused(true);
        setRaw(value === 0 ? '' : String(round2(value)));
      }}
      onChange={e => {
        const cleaned = e.target.value.replace(/[^0-9.-]/g, '');
        setRaw(cleaned);
        const parsed = parseFloat(cleaned);
        onChange?.(Number.isFinite(parsed) ? round2(parsed) : 0);
      }}
      onBlur={() => setFocused(false)}
      style={{
        ...INSET_BASE,
        width,
        height: '22px',
        textAlign: 'right',
        fontVariantNumeric: 'tabular-nums',
        fontWeight: bold ? 700 : 400,
        backgroundColor: disabled || !onChange ? '#efefef' : '#ffffff',
        color: disabled || !onChange ? '#848484' : '#000000',
      }}
    />
  );
}

/** Classic Offline eBIRForms inset uppercase text input. */
function EBirTextInput({
  value,
  onChange,
  disabled = false,
  width = '100%',
  maxLength,
  center = false,
  placeholder,
}: {
  value: string;
  onChange?: (next: string) => void;
  disabled?: boolean;
  width?: string | number;
  maxLength?: number;
  center?: boolean;
  placeholder?: string;
}) {
  return (
    <input
      type="text"
      disabled={disabled || !onChange}
      maxLength={maxLength}
      placeholder={placeholder}
      value={value}
      onChange={e => onChange?.(e.target.value.toUpperCase())}
      style={{
        ...INSET_BASE,
        width,
        height: '22px',
        textAlign: center ? 'center' : 'left',
        textTransform: 'uppercase',
        backgroundColor: disabled || !onChange ? '#efefef' : '#ffffff',
        color: disabled || !onChange ? '#848484' : '#000000',
      }}
    />
  );
}

export function OfflineEBirFormViewer({
  formId,
  year,
  month,
  quarter,
  onChangeYear,
  onChangeMonth,
  onChangeQuarter,
  profile,
  ledger,
  canEdit = true,
  canPrint = true,
  onSaveXml,
  onNotify,
  actionsRef,
}: OfflineEBirFormViewerProps) {
  const meta = useMemo(() => getOfficialBirFormMeta(formId), [formId]);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [isValidated, setIsValidated] = useState<boolean>(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [validationNotice, setValidationNotice] = useState<string>('');

  const pageRefs = useRef<Array<HTMLDivElement | null>>([]);

  const [draft, setDraft] = useState<RecreatedFormDraftState>(() =>
    buildInitialRecreatedFormState(formId, profile, ledger, { year, month, quarter })
  );

  // Re-initialize draft when form, period, client identity, or ledger figures update
  const ledgerSignature = useMemo(
    () =>
      [
        formId,
        year,
        month,
        quarter,
        (profile as any)?.id || (profile as any)?.tin || '',
        ledger.salesTotal,
        ledger.vatableSales,
        ledger.outputTax,
        ledger.purchasesTotal,
        ledger.inputTaxTotal,
        ledger.expensesTotal,
        ledger.ewtPeriodTotal,
        ledger.ewtMonth1,
        ledger.ewtMonth2,
        ledger.compensationWithholding,
        ledger.totalCompensation,
        ledger.ewtByAtc.map(a => `${a.atcCode}:${a.taxWithheld}`).join(','),
      ].join('|'),
    [formId, year, month, quarter, profile, ledger]
  );

  useEffect(() => {
    setDraft(buildInitialRecreatedFormState(formId, profile, ledger, { year, month, quarter }));
    setCurrentPage(1);
    setIsValidated(false);
    setValidationErrors([]);
    setValidationNotice('');
  }, [ledgerSignature]);

  const totals = useMemo(() => computeRecreatedFormTotals(formId, draft, profile), [formId, draft, profile]);

  const fieldsLocked = isValidated || !canEdit;
  // Identity fields come from the taxpayer profile (locked gray in Offline eBIRForms unless missing)
  const profileTinLocked = Boolean(String((profile as any)?.tin || '').replace(/\D/g, '').length >= 9) || fieldsLocked;
  const profileNameLocked = Boolean(String(profile?.registeredName || profile?.name || '').trim()) || fieldsLocked;
  const profileAddrLocked = Boolean(String(profile?.address || (profile as any)?.city || '').trim()) || fieldsLocked;

  const updateDraft = <K extends keyof RecreatedFormDraftState>(key: K, value: RecreatedFormDraftState[K]) => {
    if (fieldsLocked) return;
    setDraft(prev => ({ ...prev, [key]: value }));
  };

  const getExtraNum = (key: string, fallback = 0): number => {
    const raw = draft.extra?.[key];
    if (raw === undefined || raw === null || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };

  const getExtraStr = (key: string, fallback = ''): string => {
    const raw = draft.extra?.[key];
    if (raw === undefined || raw === null) return fallback;
    return String(raw);
  };

  const setExtra = (key: string, value: string | number) => {
    if (fieldsLocked) return;
    setDraft(prev => ({
      ...prev,
      extra: { ...(prev.extra || {}), [key]: value },
    }));
  };

  const updateAtcRow = (index: number, patch: Partial<{ atcCode: string; taxableBase: number; rate: number }>) => {
    if (fieldsLocked) return;
    setDraft(prev => {
      const next = prev.atcRows.map((r, i) => (i === index ? { ...r, ...patch } : r));
      return { ...prev, atcRows: next };
    });
  };

  const updatePaymentRow = (index: number, patch: Partial<RecreatedFormDraftState['payments'][number]>) => {
    if (fieldsLocked) return;
    setDraft(prev => ({
      ...prev,
      payments: prev.payments.map((p, i) => (i === index ? { ...p, ...patch } : p)),
    }));
  };

  const handleValidate = () => {
    const errs = validateRecreatedBirForm(formId, draft, totals);
    setValidationErrors(errs);
    if (errs.length > 0) {
      setIsValidated(false);
      setValidationNotice('');
      onNotify?.(`Validation found ${errs.length} issue(s). Review the highlighted items at the top of the form.`);
      return;
    }
    setIsValidated(true);
    setValidationNotice('Validation Successful! Form fields are locked for filing. Click Save, Print, or Edit to modify.');
    onNotify?.(`${meta.windowTitle} validated with 0 errors.`);
  };

  const handleEditUnlock = () => {
    if (!canEdit) return;
    setIsValidated(false);
    setValidationNotice('');
  };

  const handleResetToLedger = () => {
    setDraft(buildInitialRecreatedFormState(formId, profile, ledger, { year, month, quarter }));
    setIsValidated(false);
    setValidationErrors([]);
    setValidationNotice('Form values reset to compiled CAPOTBOOKS ledger figures.');
  };

  const periodLabel = useMemo(() => {
    if (meta.periodKind === 'monthly') return `${String(month).padStart(2, '0')}/${year}`;
    if (meta.periodKind === 'quarterly') return `Q${quarter} ${year}`;
    return String(year);
  }, [meta.periodKind, year, month, quarter]);

  const handlePrintOfficialForm = () => {
    if (!canPrint) return;
    const serializedPages: string[] = [];
    for (let idx = 0; idx < meta.pages; idx++) {
      const node = pageRefs.current[idx];
      if (!node) continue;
      const clone = node.cloneNode(true) as HTMLElement;
      clone.style.display = 'block';
      // Sync live React DOM input/select values onto HTML attributes for window.open document.write
      const origInputs = node.querySelectorAll('input');
      const cloneInputs = clone.querySelectorAll('input');
      origInputs.forEach((orig, i) => {
        const target = cloneInputs[i];
        if (!target) return;
        if (orig.type === 'radio' || orig.type === 'checkbox') {
          if (orig.checked) target.setAttribute('checked', 'checked');
          else target.removeAttribute('checked');
        } else {
          target.setAttribute('value', orig.value);
        }
      });
      const origSelects = node.querySelectorAll('select');
      const cloneSelects = clone.querySelectorAll('select');
      origSelects.forEach((orig, i) => {
        const target = cloneSelects[i];
        if (!target) return;
        Array.from(target.options).forEach((opt, optIdx) => {
          if (optIdx === orig.selectedIndex) opt.setAttribute('selected', 'selected');
          else opt.removeAttribute('selected');
        });
      });
      // Strip the screen-only bottom navigation bar inside printed sheet
      clone.querySelectorAll('.ebir-screen-controls').forEach(el => el.remove());
      serializedPages.push(clone.innerHTML);
    }
    if (serializedPages.length > 0) {
      printRecreatedBirFormPages(meta, serializedPages, periodLabel);
    }
  };

  if (actionsRef) {
    actionsRef.current = {
      printForm: handlePrintOfficialForm,
      saveXml: () => onSaveXml(draft, totals),
    };
  }

  // ---- Reusable Official BIR Sub-Blocks ----

  const renderOfficialPageHeader = (pageNumber: number) => (
    <div style={{ backgroundColor: '#ffffff', color: '#000000' }}>
      {pageNumber === 1 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '170px 1fr 170px',
            alignItems: 'center',
            padding: '5px 10px 4px 10px',
          }}
        >
          <div style={{ display: 'flex', gap: '16px', fontSize: '10px', lineHeight: 1.15, color: '#000' }}>
            <div>
              <div>For BIR</div>
              <div>Use Only</div>
            </div>
            <div>
              <div>BCS/</div>
              <div>Item:</div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
            <BirSealSvg />
            <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '11.5px', lineHeight: 1.18 }}>
              <div>Republic of the Philippines</div>
              <div>Department of Finance</div>
              <div>Bureau of Internal Revenue</div>
            </div>
          </div>
          <div />
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '148px 1fr 224px',
          borderTop: '2px solid #555555',
          borderBottom: '2px solid #555555',
          backgroundColor: '#ffffff',
        }}
      >
        {/* Left Form No. Box */}
        <div
          style={{
            borderRight: CELL_BORDER,
            padding: '5px 6px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
          }}
        >
          <div style={{ fontSize: '10px' }}>BIR Form No.</div>
          <div style={{ fontSize: meta.displayFormNo.length > 5 ? '23px' : '28px', fontWeight: 900, lineHeight: 1.05, letterSpacing: '-0.5px' }}>
            {meta.displayFormNo}
          </div>
          <div style={{ fontSize: '9.5px', marginTop: '2px' }}>{meta.edition}</div>
          <div style={{ fontSize: '10px', fontWeight: 700 }}>Page {pageNumber}</div>
        </div>

        {/* Center Title Box */}
        <div
          style={{
            padding: '6px 10px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
          }}
        >
          <div style={{ fontSize: '20px', fontWeight: 800, lineHeight: 1.12 }}>{meta.title}</div>
          {meta.subtitle && (
            <div style={{ fontSize: meta.subtitle.length > 90 ? '9.5px' : '12px', fontWeight: 700, lineHeight: 1.2, marginTop: '2px' }}>
              {meta.subtitle}
            </div>
          )}
          {pageNumber === 1 && (
            <div style={{ fontSize: '9.5px', fontStyle: 'italic', lineHeight: 1.22, marginTop: '4px' }}>
              {meta.instruction}
            </div>
          )}
        </div>

        {/* Right 2D PDF417 Barcode Box */}
        <div
          style={{
            padding: '5px 8px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
          }}
        >
          <Pdf417BarcodeSvg code={`${meta.barcodeCode || meta.id} P${pageNumber}`} formId={meta.id} pageNumber={pageNumber} />
        </div>
      </div>
    </div>
  );

  const renderPage2TaxpayerRepeatStrip = () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '325px 1fr',
        background: SILVER_ROW_BG,
        borderBottom: '2px solid #666666',
      }}
    >
      <div style={{ borderRight: CELL_BORDER, padding: '4px 8px' }}>
        <div style={{ fontSize: '10px', fontWeight: 700, marginBottom: '2px' }}>TIN</div>
        <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
          <EBirTextInput value={draft.tin1} disabled width={52} center />
          <EBirTextInput value={draft.tin2} disabled width={52} center />
          <EBirTextInput value={draft.tin3} disabled width={52} center />
          <EBirTextInput value={draft.branchCode} disabled width={64} center />
        </div>
      </div>
      <div style={{ padding: '4px 8px' }}>
        <div style={{ fontSize: '10px', fontWeight: 700, marginBottom: '2px' }}>
          Taxpayer&apos;s Last Name (if Individual) / Registered Name (if Non-Individual)
        </div>
        <EBirTextInput value={draft.taxpayerName} disabled width="96%" />
      </div>
    </div>
  );

  const renderPartBanner = (label: string, spaced = false) => (
    <div
      style={{
        background: SILVER_HEADER_BG,
        borderTop: '1px solid #666666',
        borderBottom: '1px solid #777777',
        textAlign: 'center',
        fontWeight: 700,
        fontSize: '12px',
        padding: '3px 8px',
        letterSpacing: spaced ? '2.2px' : '0.3px',
      }}
    >
      {label}
    </div>
  );

  const renderBackgroundInfoBlock = (opts: {
    tinNo: string;
    rdoNo: string;
    nameNo: string;
    nameLabel?: string;
    addrNo: string;
    zipNo: string;
    contactNo: string;
    emailNo: string;
    showWithholdingCategory?: { itemNo: string };
    reliefNo?: string;
    reliefSpecifyNo?: string;
    extraRow?: React.ReactNode;
  }) => (
    <div>
      {renderPartBanner('Part I - Background Information', true)}
      {/* TIN + RDO */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 235px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
        <div style={{ borderRight: CELL_BORDER, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: '12px' }}>{opts.tinNo}</span>
          <span style={{ fontSize: '10.5px' }}>Taxpayer Identification Number (TIN)</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <EBirTextInput value={draft.tin1} onChange={v => updateDraft('tin1', v.replace(/\D/g, '').slice(0, 3))} disabled={profileTinLocked} width={54} maxLength={3} center />
            <EBirTextInput value={draft.tin2} onChange={v => updateDraft('tin2', v.replace(/\D/g, '').slice(0, 3))} disabled={profileTinLocked} width={54} maxLength={3} center />
            <EBirTextInput value={draft.tin3} onChange={v => updateDraft('tin3', v.replace(/\D/g, '').slice(0, 3))} disabled={profileTinLocked} width={54} maxLength={3} center />
            <EBirTextInput value={draft.branchCode} onChange={v => updateDraft('branchCode', v.replace(/\D/g, '').slice(0, 5))} disabled={profileTinLocked} width={66} maxLength={5} center />
          </div>
        </div>
        <div style={{ padding: '5px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
          <div>
            <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '5px' }}>{opts.rdoNo}</span>
            <span style={{ fontSize: '10.5px' }}>RDO Code</span>
          </div>
          <select
            disabled={fieldsLocked}
            value={draft.rdoCode}
            onChange={e => updateDraft('rdoCode', e.target.value)}
            style={{
              ...INSET_BASE,
              width: '82px',
              height: '23px',
              backgroundColor: fieldsLocked ? '#efefef' : '#ffffff',
              color: fieldsLocked ? '#666666' : '#000000',
            }}
          >
            <option value="">-</option>
            {draft.rdoCode && !EBIR_RDO_OPTIONS.some(r => r.code === draft.rdoCode) && (
              <option value={draft.rdoCode}>{draft.rdoCode}</option>
            )}
            {EBIR_RDO_OPTIONS.map(r => (
              <option key={r.code} value={r.code} title={r.label}>
                {r.code}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Taxpayer's Name */}
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '5px 8px' }}>
        <div style={{ marginBottom: '3px' }}>
          <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '6px' }}>{opts.nameNo}</span>
          <span style={{ fontSize: '10.5px' }}>
            {opts.nameLabel || "Taxpayer's Name (Last Name, First Name, Middle Name for Individual OR Registered Name for Non-Individual)"}
          </span>
        </div>
        <EBirTextInput value={draft.taxpayerName} onChange={v => updateDraft('taxpayerName', v)} disabled={profileNameLocked} width="93%" />
      </div>

      {/* Registered Address + Zip Code */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 126px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
        <div style={{ borderRight: CELL_BORDER, padding: '5px 8px' }}>
          <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start', marginBottom: '3px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px' }}>{opts.addrNo}</span>
            <span style={{ fontSize: '9.8px', lineHeight: 1.2 }}>
              Registered Address (Indicate complete address. If branch, indicate the branch address. If the registered address is different from the current address, go to the RDO to update registered address using BIR Form No. 1905)
            </span>
          </div>
          <EBirTextInput value={draft.registeredAddress} onChange={v => updateDraft('registeredAddress', v)} disabled={profileAddrLocked} width="98%" />
        </div>
        <div style={{ padding: '5px 8px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <span style={{ fontWeight: 700, fontSize: '11.5px', marginRight: '4px' }}>{opts.zipNo}</span>
            <span style={{ fontSize: '10px' }}>Zip Code</span>
          </div>
          <EBirTextInput value={draft.zipCode} onChange={v => updateDraft('zipCode', v.replace(/\D/g, '').slice(0, 6))} disabled={fieldsLocked} width="100%" maxLength={6} />
        </div>
      </div>

      {/* Contact Number + Category / Email */}
      {opts.showWithholdingCategory ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
            <div style={{ borderRight: CELL_BORDER, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px' }}>{opts.contactNo}</span>
              <span style={{ fontSize: '10.5px', whiteSpace: 'nowrap' }}>Contact Number</span>
              <EBirTextInput value={draft.contactNumber} onChange={v => updateDraft('contactNumber', v)} disabled={fieldsLocked} width="190px" />
            </div>
            <div style={{ padding: '5px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '5px' }}>{opts.showWithholdingCategory.itemNo}</span>
                <span style={{ fontSize: '10.5px' }}>Category of Withholding Agent</span>
              </div>
              <div style={{ display: 'flex', gap: '14px', fontSize: '11px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                  <input type="radio" checked={draft.withholdingAgentCategory === 'private'} disabled={fieldsLocked} onChange={() => updateDraft('withholdingAgentCategory', 'private')} />
                  Private
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                  <input type="radio" checked={draft.withholdingAgentCategory === 'government'} disabled={fieldsLocked} onChange={() => updateDraft('withholdingAgentCategory', 'government')} />
                  Government
                </label>
              </div>
            </div>
          </div>
          <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px' }}>{opts.emailNo}</span>
            <span style={{ fontSize: '10.5px', whiteSpace: 'nowrap' }}>Email Address</span>
            <EBirTextInput value={draft.emailAddress} onChange={v => updateDraft('emailAddress', v)} disabled={fieldsLocked} width="380px" />
          </div>
        </>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '380px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
          <div style={{ borderRight: CELL_BORDER, padding: '5px 8px' }}>
            <div style={{ marginBottom: '2px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '5px' }}>{opts.contactNo}</span>
              <span style={{ fontSize: '10.5px' }}>Contact Number (Landline/Cellphone No.)</span>
            </div>
            <EBirTextInput value={draft.contactNumber} onChange={v => updateDraft('contactNumber', v)} disabled={fieldsLocked} width="265px" />
          </div>
          <div style={{ padding: '5px 8px' }}>
            <div style={{ marginBottom: '2px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '5px' }}>{opts.emailNo}</span>
              <span style={{ fontSize: '10.5px' }}>Email Address</span>
            </div>
            <EBirTextInput value={draft.emailAddress} onChange={v => updateDraft('emailAddress', v)} disabled={fieldsLocked} width="98%" />
          </div>
        </div>
      )}

      {/* Optional Special Law / International Tax Treaty Row */}
      {opts.reliefNo && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 310px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
          <div style={{ borderRight: CELL_BORDER, padding: '5px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px' }}>{opts.reliefNo}</span>
              <span style={{ fontSize: '10px', lineHeight: 1.2 }}>
                Are you availing of tax relief under<br />Special Law / International Tax Treaty?
              </span>
            </div>
            <div style={{ display: 'flex', gap: '36px', paddingRight: '22px', fontSize: '11.5px' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input type="radio" checked={draft.taxRelief} disabled={fieldsLocked} onChange={() => updateDraft('taxRelief', true)} />
                Yes
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input type="radio" checked={!draft.taxRelief} disabled={fieldsLocked} onChange={() => { updateDraft('taxRelief', false); updateDraft('taxReliefSpecify', ''); }} />
                No
              </label>
            </div>
          </div>
          <div style={{ padding: '5px 8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px' }}>{opts.reliefSpecifyNo}</span>
            <span style={{ fontSize: '10px', whiteSpace: 'nowrap' }}>If yes, specify</span>
            <select
              disabled={fieldsLocked || !draft.taxRelief}
              value={draft.taxReliefSpecify}
              onChange={e => updateDraft('taxReliefSpecify', e.target.value)}
              style={{
                ...INSET_BASE,
                flex: 1,
                height: '22px',
                backgroundColor: fieldsLocked || !draft.taxRelief ? '#efefef' : '#ffffff',
                color: fieldsLocked || !draft.taxRelief ? '#848484' : '#000000',
              }}
            >
              <option value="" />
              {SPECIAL_LAW_TREATY_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {opts.extraRow}
    </div>
  );

  const renderPartRow = (opts: {
    itemNo?: string;
    label: React.ReactNode;
    value: number;
    onChange?: (next: number) => void;
    disabled?: boolean;
    bold?: boolean;
    indent?: boolean;
    inlineInput?: React.ReactNode;
  }) => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 228px',
        background: SILVER_ROW_BG,
        borderBottom: CELL_BORDER,
        alignItems: 'center',
      }}
    >
      <div
        style={{
          padding: opts.indent ? '3px 8px 3px 32px' : '3px 8px',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          flexWrap: 'wrap',
          fontSize: opts.bold ? '11.5px' : '11px',
          fontWeight: opts.bold ? 700 : 400,
        }}
      >
        {opts.itemNo && <span style={{ fontWeight: 700, minWidth: '18px' }}>{opts.itemNo}</span>}
        <span>{opts.label}</span>
        {opts.inlineInput}
      </div>
      <div style={{ padding: '2px 6px', borderLeft: CELL_BORDER }}>
        <EBirMoneyInput
          value={opts.value}
          onChange={opts.onChange}
          disabled={opts.disabled || fieldsLocked}
          bold={opts.bold}
          ariaLabel={typeof opts.label === 'string' ? opts.label : opts.itemNo}
        />
      </div>
    </div>
  );

  const renderJuratSignatoryAndPaymentFooter = (opts?: { includeCarryOverOption?: boolean; showOverpaymentRow?: boolean }) => (
    <div>
      {opts?.showOverpaymentRow && (
        <div
          style={{
            background: SILVER_ROW_BG,
            borderBottom: CELL_BORDER,
            padding: '4px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: '26px',
            flexWrap: 'wrap',
            fontSize: '10.5px',
          }}
        >
          <span>If overpayment, mark one box only:</span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
            <input
              type="radio"
              checked={draft.overpaymentOption === 'refund'}
              disabled={fieldsLocked}
              onChange={() => updateDraft('overpaymentOption', 'refund')}
            />
            To be refunded
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
            <input
              type="radio"
              checked={draft.overpaymentOption === 'tcc'}
              disabled={fieldsLocked}
              onChange={() => updateDraft('overpaymentOption', 'tcc')}
            />
            To be issued a Tax Credit Certificate
          </label>
          {opts.includeCarryOverOption && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
              <input
                type="radio"
                checked={draft.overpaymentOption === 'carry_over'}
                disabled={fieldsLocked}
                onChange={() => updateDraft('overpaymentOption', 'carry_over')}
              />
              To be carried over to the next period
            </label>
          )}
        </div>
      )}

      {/* Perjury & Data Privacy Declaration */}
      <div
        style={{
          backgroundColor: '#ffffff',
          borderBottom: CELL_BORDER,
          padding: '5px 8px',
          fontSize: '9.6px',
          lineHeight: 1.28,
          textAlign: 'justify',
        }}
      >
        &nbsp;&nbsp;&nbsp;&nbsp;I/We declare under the penalties of perjury that this return, and all its attachments, have been made in good faith, verified by me/us, and to the best of my/our knowledge and belief, is true and correct pursuant to the provisions of the National Internal Revenue Code, as amended, and the regulations issued under authority thereof. Further, I give my consent to the processing of my information as contemplated under the *Data Privacy Act of 2012 (R.A. No. 10173) for legitimate and lawful purposes. (If Authorized Representative, attach authorization letter)
      </div>

      {/* For Individual / For Non-Individual Dual Signatories */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', backgroundColor: '#ffffff', borderBottom: CELL_BORDER }}>
        <div style={{ borderRight: CELL_BORDER }}>
          <div style={{ height: '38px', padding: '3px 6px', fontSize: '10px' }}>For Individual:</div>
          <div style={{ borderTop: CELL_BORDER, textAlign: 'center', padding: '3px 6px', fontSize: '9.5px', lineHeight: 1.2 }}>
            Signature over Printed Name of Taxpayer/Authorized Representative/Tax Agent
            <div style={{ fontStyle: 'italic' }}>(Indicate Title/Designation and TIN)</div>
          </div>
        </div>
        <div>
          <div style={{ height: '38px', padding: '3px 6px', fontSize: '10px' }}>For Non-Individual:</div>
          <div style={{ borderTop: CELL_BORDER, textAlign: 'center', padding: '3px 6px', fontSize: '9.5px', lineHeight: 1.2 }}>
            Signature over Printed Name of President/Vice President/
            <div>
              Authorized Officer or Representative/Tax Agent <span style={{ fontStyle: 'italic' }}>(Indicate Title/Designation and TIN)</span>
            </div>
          </div>
        </div>
      </div>

      {/* Tax Agent Accreditation Row */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 195px 195px', backgroundColor: '#ffffff', borderBottom: CELL_BORDER }}>
        <div style={{ borderRight: CELL_BORDER, padding: '4px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ fontSize: '9.5px', lineHeight: 1.18, textAlign: 'center' }}>
            Tax Agent Accreditation No./<br />
            Attorney&apos;s Roll No. <span style={{ fontStyle: 'italic' }}>(if applicable)</span>
          </div>
          <EBirTextInput value={draft.taxAgentAccNo} onChange={v => updateDraft('taxAgentAccNo', v)} disabled={fieldsLocked} width={185} />
        </div>
        <div style={{ borderRight: CELL_BORDER, padding: '4px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
          <div style={{ fontSize: '9.5px', lineHeight: 1.18, textAlign: 'center' }}>
            Date of Issue<br />
            <span style={{ fontStyle: 'italic' }}>(MM/DD/YYYY)</span>
          </div>
          <EBirTextInput value={draft.taxAgentIssueDate} onChange={v => updateDraft('taxAgentIssueDate', v)} disabled={fieldsLocked} width={96} placeholder="MM/DD/YYYY" />
        </div>
        <div style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
          <div style={{ fontSize: '9.5px', lineHeight: 1.18, textAlign: 'center' }}>
            Date of Expiry<br />
            <span style={{ fontStyle: 'italic' }}>(MM/DD/YYYY)</span>
          </div>
          <EBirTextInput value={draft.taxAgentExpiryDate} onChange={v => updateDraft('taxAgentExpiryDate', v)} disabled={fieldsLocked} width={96} placeholder="MM/DD/YYYY" />
        </div>
      </div>

      {/* Part III - Details of Payment */}
      {renderPartBanner('Part III - Details of Payment')}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '160px 158px 158px 164px 1fr',
          background: SILVER_HEADER_BG,
          borderBottom: CELL_BORDER,
          fontWeight: 700,
          fontSize: '10px',
          textAlign: 'center',
        }}
      >
        <div style={{ borderRight: CELL_BORDER, padding: '3px 4px' }}>Particulars</div>
        <div style={{ borderRight: CELL_BORDER, padding: '3px 4px' }}>Drawee Bank/Agency</div>
        <div style={{ borderRight: CELL_BORDER, padding: '3px 4px' }}>Number</div>
        <div style={{ borderRight: CELL_BORDER, padding: '3px 4px' }}>Date (MM/DD/YYYY)</div>
        <div style={{ padding: '3px 4px' }}>Amount</div>
      </div>

      {draft.payments.map((pmt, idx) => (
        <React.Fragment key={pmt.itemNo}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '160px 158px 158px 164px 1fr',
              background: SILVER_ROW_BG,
              borderBottom: CELL_BORDER,
              alignItems: 'center',
            }}
          >
            <div style={{ borderRight: CELL_BORDER, padding: '3px 6px', fontSize: '10px' }}>
              <span style={{ fontWeight: 700, fontSize: '11.5px', marginRight: '6px' }}>{pmt.itemNo}</span>
              {idx === 3 ? (
                <span>
                  Others <span style={{ fontStyle: 'italic' }}>(specify below)</span>
                </span>
              ) : (
                pmt.particulars
              )}
            </div>
            <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}>
              <EBirTextInput value={pmt.draweeBank} onChange={v => updatePaymentRow(idx, { draweeBank: v })} disabled={fieldsLocked} />
            </div>
            <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}>
              <EBirTextInput value={pmt.number} onChange={v => updatePaymentRow(idx, { number: v })} disabled={fieldsLocked} />
            </div>
            <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}>
              <EBirTextInput value={pmt.date} onChange={v => updatePaymentRow(idx, { date: v })} disabled={fieldsLocked} placeholder="MM/DD/YYYY" />
            </div>
            <div style={{ padding: '2px 4px' }}>
              <EBirMoneyInput value={pmt.amount} onChange={v => updatePaymentRow(idx, { amount: v })} disabled={fieldsLocked} />
            </div>
          </div>
          {idx === 3 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '160px 1fr',
                background: SILVER_ROW_BG,
                borderBottom: CELL_BORDER,
                alignItems: 'center',
              }}
            >
              <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}>
                <EBirTextInput value={pmt.specifyText || ''} onChange={v => updatePaymentRow(idx, { specifyText: v })} disabled={fieldsLocked} />
              </div>
              <div style={{ padding: '2px 6px' }} />
            </div>
          )}
        </React.Fragment>
      ))}

      {/* Machine Validation / Receiving Office Stamp */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.28fr 1fr', backgroundColor: '#ffffff', borderBottom: CELL_BORDER }}>
        <div style={{ borderRight: CELL_BORDER, height: '74px', padding: '5px 8px', textAlign: 'center', fontSize: '9.5px' }}>
          <div>Machine Validation/Revenue Official Receipt (ROR) Details</div>
          <div style={{ fontStyle: 'italic' }}>(If not filed with an Authorized Agent Bank)</div>
        </div>
        <div style={{ height: '74px', padding: '5px 8px', textAlign: 'center', fontSize: '9.5px', fontStyle: 'italic' }}>
          <div>Stamp of Receiving Office/AAB and Date of Receipt</div>
          <div>(RO&apos;s Signature/Bank Teller&apos;s Initial)</div>
        </div>
      </div>

      <div style={{ backgroundColor: '#ffffff', padding: '4px 6px', fontSize: '10px', borderBottom: CELL_BORDER }}>
        <strong>*NOTE:</strong> Please read the BIR Data Privacy Policy found in the BIR website (www.bir.gov.ph)
      </div>
    </div>
  );

  const renderBottomEBirControls = () => (
    <div className="ebir-screen-controls no-print flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-50 border-t border-slate-300 text-xs">
      <div className="flex items-center gap-2">
        {meta.pages > 1 ? (
          <>
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              className="px-3 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700 disabled:opacity-40"
            >
              Prev Page
            </button>
            <span className="font-bold text-slate-700 px-1">
              Page {currentPage} of {meta.pages}
            </span>
            <button
              type="button"
              disabled={currentPage >= meta.pages}
              onClick={() => setCurrentPage(p => Math.min(meta.pages, p + 1))}
              className="px-3 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700 disabled:opacity-40"
            >
              Next Page
            </button>
          </>
        ) : (
          <span className="font-semibold text-slate-500">Page 1 of 1</span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleResetToLedger}
          disabled={!canEdit}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700 disabled:opacity-40"
        >
          <RotateCcw className="w-3.5 h-3.5" /> Reset to Ledger
        </button>
        {isValidated && canEdit ? (
          <button
            type="button"
            onClick={handleEditUnlock}
            className="px-3 py-1 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 font-bold text-indigo-700"
          >
            Edit Form
          </button>
        ) : (
          <button
            type="button"
            onClick={handleValidate}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 font-bold text-white"
          >
            <CheckCircle2 className="w-3.5 h-3.5" /> Validate Form
          </button>
        )}
      </div>
    </div>
  );

  // ---- Form-Specific Period Header Strips ----

  const renderQuarterlyPeriodStrip = (opts?: { includeReturnPeriodDates?: boolean; includeShortPeriod?: boolean }) => {
    const qStartMonth = (quarter - 1) * 3 + 1;
    const qEndMonth = qStartMonth + 2;
    const qEndDay = new Date(Date.UTC(year, qEndMonth, 0)).getUTCDate();
    const fromStr = `${String(qStartMonth).padStart(2, '0')}/01/${String(year).slice(-2)}`;
    const toStr = `${String(qEndMonth).padStart(2, '0')}/${String(qEndDay).padStart(2, '0')}/${String(year).slice(-2)}`;

    return (
      <div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: opts?.includeReturnPeriodDates ? '225px 150px 175px 155px 1fr' : '270px 265px 170px 1fr',
            background: SILVER_ROW_BG,
            borderBottom: CELL_BORDER,
          }}
        >
          {/* 1 For the Calendar / Fiscal + 2 Year Ended */}
          <div style={{ borderRight: CELL_BORDER, padding: '4px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px', fontSize: '11px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px' }}>1</span>
              <span style={{ fontSize: '10px' }}>For the</span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input type="radio" checked={draft.accountingPeriod === 'calendar'} disabled={fieldsLocked} onChange={() => { updateDraft('accountingPeriod', 'calendar'); updateDraft('yearEndMonth', 12); }} />
                Calendar
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input type="radio" checked={draft.accountingPeriod === 'fiscal'} disabled={fieldsLocked} onChange={() => updateDraft('accountingPeriod', 'fiscal')} />
                Fiscal
              </label>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px' }}>2</span>
              <span style={{ fontSize: '9.5px', lineHeight: 1.1 }}>
                Year Ended<br />(MM/YYYY)
              </span>
              <select
                disabled={fieldsLocked || draft.accountingPeriod === 'calendar'}
                value={draft.accountingPeriod === 'calendar' ? 12 : draft.yearEndMonth}
                onChange={e => updateDraft('yearEndMonth', Number(e.target.value))}
                style={{
                  ...INSET_BASE,
                  width: '96px',
                  height: '22px',
                  backgroundColor: fieldsLocked || draft.accountingPeriod === 'calendar' ? '#efefef' : '#ffffff',
                }}
              >
                {MONTH_OPTIONS.map(m => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <input
                type="text"
                disabled={fieldsLocked}
                value={String(year)}
                onChange={e => {
                  const y = parseInt(e.target.value.replace(/\D/g, '').slice(0, 4), 10);
                  if (y >= 2000 && y <= 2100) onChangeYear?.(y);
                }}
                style={{ ...INSET_BASE, width: '52px', height: '22px', textAlign: 'center', backgroundColor: fieldsLocked ? '#efefef' : '#ffffff' }}
              />
            </div>
          </div>

          {/* 3 Quarter */}
          <div style={{ borderRight: CELL_BORDER, padding: '4px 8px' }}>
            <div style={{ marginBottom: '6px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '6px' }}>3</span>
              <span style={{ fontSize: '10px' }}>Quarter</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '11.5px' }}>
              {([
                [1, '1st'],
                [2, '2nd'],
                [3, '3rd'],
                [4, '4th'],
              ] as const).map(([qNum, qLbl]) => (
                <label key={qNum} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                  <input type="radio" checked={quarter === qNum} disabled={fieldsLocked} onChange={() => onChangeQuarter?.(qNum)} />
                  {qLbl}
                </label>
              ))}
            </div>
          </div>

          {/* Optional 4 Return Period From/To (2550Q) */}
          {opts?.includeReturnPeriodDates && (
            <div style={{ borderRight: CELL_BORDER, padding: '4px 6px', fontSize: '9.5px' }}>
              <div style={{ marginBottom: '2px' }}>
                <span style={{ fontWeight: 700, fontSize: '11.5px', marginRight: '4px' }}>4</span>
                Return Period (MM/DD/YY)
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '2px' }}>
                <span>From</span>
                <EBirTextInput value={fromStr} disabled width={74} center />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>To</span>
                <EBirTextInput value={toStr} disabled width={74} center />
              </div>
            </div>
          )}

          {/* Amended Return */}
          <div style={{ borderRight: CELL_BORDER, padding: '4px 8px' }}>
            <div style={{ marginBottom: '6px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '5px' }}>{opts?.includeReturnPeriodDates ? '5' : '4'}</span>
              <span style={{ fontSize: '10px' }}>Amended Return?</span>
            </div>
            <div style={{ display: 'flex', gap: '16px', justifyContent: 'center', fontSize: '11.5px' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} />
                Yes
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} />
                No
              </label>
            </div>
          </div>

          {/* Sheets Attached */}
          <div style={{ padding: '4px 8px' }}>
            <div style={{ marginBottom: '4px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>{opts?.includeReturnPeriodDates ? '7' : '5'}</span>
              <span style={{ fontSize: '10px' }}>No. of Sheet/s</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
              <span style={{ fontSize: '10px' }}>Attached</span>
              <input
                type="text"
                disabled={fieldsLocked}
                value={String(draft.sheetsAttached)}
                onChange={e => updateDraft('sheetsAttached', parseInt(e.target.value.replace(/\D/g, '') || '0', 10))}
                style={{ ...INSET_BASE, width: '50px', height: '22px', textAlign: 'right', backgroundColor: fieldsLocked ? '#efefef' : '#ffffff' }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderMonthlyPeriodStrip = (atcDefault: string, taxTypeDefault?: string) => {
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const dueDay = formId === '1601-C' && month === 12 ? '15' : '10';
    const dueDateStr = `${String(nextMonth).padStart(2, '0')}/${dueDay}/${nextYear}`;

    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: taxTypeDefault ? '210px 130px 135px 145px 100px 1fr' : '240px 160px 175px 140px 1fr',
          background: SILVER_ROW_BG,
          borderBottom: CELL_BORDER,
        }}
      >
        <div style={{ borderRight: CELL_BORDER, padding: '4px 8px' }}>
          <div style={{ fontSize: '10px', marginBottom: '3px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '5px' }}>1</span>
            For the Month (MM/YYYY)
          </div>
          <div style={{ display: 'flex', gap: '4px' }}>
            <select
              disabled={fieldsLocked}
              value={month}
              onChange={e => onChangeMonth?.(Number(e.target.value))}
              style={{ ...INSET_BASE, width: '116px', height: '22px', backgroundColor: fieldsLocked ? '#efefef' : '#ffffff' }}
            >
              {MONTH_OPTIONS.map(m => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
            <EBirTextInput
              value={String(year)}
              onChange={v => {
                const y = parseInt(v.replace(/\D/g, '').slice(0, 4), 10);
                if (y >= 2000 && y <= 2100) onChangeYear?.(y);
              }}
              disabled={fieldsLocked}
              width={56}
              center
            />
          </div>
        </div>

        {taxTypeDefault && (
          <div style={{ borderRight: CELL_BORDER, padding: '4px 6px' }}>
            <div style={{ fontSize: '10px', marginBottom: '3px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>2</span>
              Due Date
            </div>
            <EBirTextInput value={dueDateStr} disabled center />
          </div>
        )}

        <div style={{ borderRight: CELL_BORDER, padding: '4px 6px' }}>
          <div style={{ fontSize: '10px', marginBottom: '4px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>{taxTypeDefault ? '3' : '2'}</span>
            Amended Return?
          </div>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', fontSize: '11px' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
              <input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
              <input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No
            </label>
          </div>
        </div>

        <div style={{ borderRight: CELL_BORDER, padding: '4px 6px' }}>
          <div style={{ fontSize: '10px', marginBottom: '4px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>{taxTypeDefault ? '4' : '3'}</span>
            Any Taxes Withheld?
          </div>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', fontSize: '11px' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
              <input type="radio" checked={draft.anyTaxesWithheld} disabled={fieldsLocked} onChange={() => updateDraft('anyTaxesWithheld', true)} /> Yes
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
              <input type="radio" checked={!draft.anyTaxesWithheld} disabled={fieldsLocked} onChange={() => updateDraft('anyTaxesWithheld', false)} /> No
            </label>
          </div>
        </div>

        {!taxTypeDefault && (
          <div style={{ borderRight: CELL_BORDER, padding: '4px 6px' }}>
            <div style={{ fontSize: '10px', marginBottom: '3px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>4</span>
              No. of Sheet/s
            </div>
            <EBirTextInput
              value={String(draft.sheetsAttached)}
              onChange={v => updateDraft('sheetsAttached', parseInt(v.replace(/\D/g, '') || '0', 10))}
              disabled={fieldsLocked}
              center
            />
          </div>
        )}

        <div style={{ borderRight: taxTypeDefault ? CELL_BORDER : undefined, padding: '4px 6px' }}>
          <div style={{ fontSize: '10px', marginBottom: '3px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>5</span>
            ATC
          </div>
          <EBirTextInput value={atcDefault} disabled center />
        </div>

        {taxTypeDefault && (
          <div style={{ padding: '4px 6px' }}>
            <div style={{ fontSize: '10px', marginBottom: '3px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px', marginRight: '4px' }}>6</span>
              Tax Type
            </div>
            <EBirTextInput value={taxTypeDefault} disabled center />
          </div>
        )}
      </div>
    );
  };

  // =========================================================================
  // 1) BIR FORM 2551Q — EXACT MATCH TO USER ORIGINAL PDF & 4 SCREENSHOTS
  // =========================================================================
  const render2551QPages = () => [
    // ---- PAGE 1 ----
    <div key="2551Q-p1">
      {renderOfficialPageHeader(1)}
      {renderQuarterlyPeriodStrip()}
      {renderBackgroundInfoBlock({
        tinNo: '6',
        rdoNo: '7',
        nameNo: '8',
        addrNo: '9',
        zipNo: '9A',
        contactNo: '10',
        emailNo: '11',
        reliefNo: '12',
        reliefSpecifyNo: '12A',
        extraRow: (
          <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '6px 8px' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', marginBottom: '4px' }}>
              <span style={{ fontWeight: 700, fontSize: '12px' }}>13</span>
              <div style={{ fontSize: '10px', lineHeight: 1.35 }}>
                <div>Only for individual taxpayers whose sales/receipts are subject to Percentage Tax under section 116 of the Tax Code, as amended:</div>
                <div>What income tax rates are you availing? (choose one)</div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '235px 1fr 1fr', alignItems: 'center', paddingLeft: '18px', fontSize: '10.5px' }}>
              <div style={{ fontSize: '9.8px', lineHeight: 1.25 }}>
                (To be filled out only on the initial<br />quarter of the taxable year)
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input
                  type="radio"
                  checked={draft.individualRateOption === 'graduated'}
                  disabled={fieldsLocked}
                  onChange={() => updateDraft('individualRateOption', 'graduated')}
                />
                <span>Graduated income tax rate on net taxable<br />income</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: fieldsLocked ? 'default' : 'pointer' }}>
                <input
                  type="radio"
                  checked={draft.individualRateOption === '8_percent'}
                  disabled={fieldsLocked}
                  onChange={() => updateDraft('individualRateOption', '8_percent')}
                />
                <span>8% income tax rate on gross sales/receipts/others</span>
              </label>
            </div>
          </div>
        ),
      })}

      {/* Part II - Total Tax Payable */}
      {renderPartBanner('Part II - Total Tax Payable')}
      {renderPartRow({
        itemNo: '14',
        label: (
          <span>
            Total Tax Due{' '}
            <button
              type="button"
              onClick={() => setCurrentPage(2)}
              style={{ color: '#0055cc', textDecoration: 'underline', fontSize: '10px', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
            >
              (From Schedule 1 Item 7)
            </button>
          </span>
        ),
        value: totals.taxDueFromSchedule,
        disabled: true,
      })}
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 22px', fontSize: '11px' }}>
        Less: Tax Credit/Payment <span style={{ fontSize: '9.5px' }}>(attach proof)</span>
      </div>
      {renderPartRow({
        itemNo: '15',
        label: 'Creditable Percentage Tax Withheld per BIR Form No. 2307',
        value: draft.creditableTaxWithheld2307,
        onChange: v => updateDraft('creditableTaxWithheld2307', v),
        indent: true,
      })}
      {renderPartRow({
        itemNo: '16',
        label: 'Tax Paid in Return Previously Filed, if this is an Amended Return',
        value: draft.taxPaidInPrevReturn,
        onChange: v => updateDraft('taxPaidInPrevReturn', v),
        disabled: !draft.amendedReturn,
        indent: true,
      })}
      {renderPartRow({
        itemNo: '17',
        label: (
          <span>
            Other Tax Credit/Payment <span style={{ fontSize: '10px' }}>(specify)</span>
          </span>
        ),
        inlineInput: (
          <EBirTextInput
            value={draft.otherTaxCreditsSpecify}
            onChange={v => updateDraft('otherTaxCreditsSpecify', v)}
            disabled={fieldsLocked}
            width={235}
          />
        ),
        value: draft.otherTaxCredits,
        onChange: v => updateDraft('otherTaxCredits', v),
        indent: true,
      })}
      {renderPartRow({
        itemNo: '18',
        label: (
          <span>
            Total Tax Credits/Payments <span style={{ fontSize: '10px' }}>(Sum of Items 15 to 17)</span>
          </span>
        ),
        value: totals.totalTaxCredits,
        disabled: true,
      })}
      {renderPartRow({
        itemNo: '19',
        label: (
          <span>
            Tax Still Payable/(Overpayment) <span style={{ fontSize: '10px' }}>(Item 14 less Item 18)</span>
          </span>
        ),
        value: totals.taxStillPayable,
        disabled: true,
      })}
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 38px', fontSize: '11px' }}>
        Add: Penalties
      </div>
      {renderPartRow({
        itemNo: '20',
        label: 'Surcharge',
        value: draft.surcharge,
        onChange: v => updateDraft('surcharge', v),
        indent: true,
      })}
      {renderPartRow({
        itemNo: '21',
        label: 'Interest',
        value: draft.interest,
        onChange: v => updateDraft('interest', v),
        indent: true,
      })}
      {renderPartRow({
        itemNo: '22',
        label: 'Compromise',
        value: draft.compromise,
        onChange: v => updateDraft('compromise', v),
        indent: true,
      })}
      {renderPartRow({
        itemNo: '23',
        label: (
          <span>
            Total Penalties <span style={{ fontSize: '10px' }}>(Sum of Items 20 to 22)</span>
          </span>
        ),
        value: totals.totalPenalties,
        disabled: true,
      })}
      {renderPartRow({
        itemNo: '24',
        label: (
          <span>
            TOTAL AMOUNT PAYABLE/(Overpayment) <span style={{ fontSize: '10px', fontWeight: 400 }}>(Sum of Items 19 and 23)</span>
          </span>
        ),
        value: totals.totalAmountPayable,
        disabled: true,
        bold: true,
      })}

      {renderJuratSignatoryAndPaymentFooter({ showOverpaymentRow: true })}
      {renderBottomEBirControls()}
    </div>,

    // ---- PAGE 2 ----
    <div key="2551Q-p2">
      {renderOfficialPageHeader(2)}
      {renderPage2TaxpayerRepeatStrip()}

      {/* Schedule 1 - Computation of Tax */}
      <div
        style={{
          background: SILVER_HEADER_BG,
          borderBottom: CELL_BORDER,
          padding: '4px 8px',
          fontSize: '10.5px',
        }}
      >
        <strong>Schedule 1 - Computation of Tax</strong> (Attach additional sheet/s, if necessary)
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '150px 1fr 86px 260px',
          background: SILVER_HEADER_BG,
          borderBottom: CELL_BORDER,
          fontSize: '10.5px',
          textAlign: 'center',
          fontWeight: 600,
        }}
      >
        <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>Alphanumeric Tax Code (ATC)</div>
        <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>Taxable Amount</div>
        <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>Tax Rate</div>
        <div style={{ padding: '4px' }}>Tax Due</div>
      </div>

      {draft.atcRows.map((row, idx) => (
        <div
          key={idx}
          style={{
            display: 'grid',
            gridTemplateColumns: '150px 1fr 86px 260px',
            background: SILVER_ROW_BG,
            borderBottom: CELL_BORDER,
            alignItems: 'center',
          }}
        >
          <div style={{ borderRight: CELL_BORDER, padding: '3px 6px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontWeight: 700, fontSize: '12px', width: '14px', textAlign: 'right' }}>{idx + 1}</span>
            <select
              disabled={fieldsLocked}
              value={row.atcCode}
              onChange={e => {
                const code = e.target.value;
                const found = PT_ATC_TABLE_2551Q.find(a => a.code === code);
                updateAtcRow(idx, {
                  atcCode: code,
                  rate: found ? found.rate : 0,
                  taxableBase: code ? row.taxableBase : 0,
                });
              }}
              style={{
                ...INSET_BASE,
                width: '96px',
                height: '23px',
                backgroundColor: fieldsLocked ? '#efefef' : '#ffffff',
                color: fieldsLocked ? '#666666' : '#000000',
              }}
            >
              <option value="">-</option>
              {PT_ATC_TABLE_2551Q.map(atc => (
                <option key={atc.code} value={atc.code} title={atc.description}>
                  {atc.code}
                </option>
              ))}
            </select>
          </div>
          <div style={{ borderRight: CELL_BORDER, padding: '3px 6px' }}>
            <EBirMoneyInput
              value={row.taxableBase}
              onChange={v => updateAtcRow(idx, { taxableBase: v })}
              disabled={fieldsLocked || !row.atcCode}
            />
          </div>
          <div style={{ borderRight: CELL_BORDER, padding: '3px 6px', display: 'flex', alignItems: 'center', gap: '3px' }}>
            <EBirMoneyInput value={row.rate} disabled width="60px" />
            <span style={{ fontWeight: 700, fontSize: '12px' }}>%</span>
          </div>
          <div style={{ padding: '3px 6px' }}>
            <EBirMoneyInput value={totals.scheduleRowTaxDues[idx] || 0} disabled />
          </div>
        </div>
      ))}

      {/* Schedule 1 Row 7 — Total Tax Due */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 260px',
          background: SILVER_ROW_BG,
          borderBottom: '2px solid #666666',
          alignItems: 'center',
        }}
      >
        <div style={{ borderRight: CELL_BORDER, padding: '5px 8px', fontSize: '10.5px' }}>
          <strong style={{ fontSize: '12px', marginRight: '4px' }}>7</strong>
          <strong>Total Tax Due</strong> (Sum of Items 1 to 6){' '}
          <button
            type="button"
            onClick={() => setCurrentPage(1)}
            style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10.5px' }}
          >
            (To Part II Item 14)
          </button>
        </div>
        <div style={{ padding: '4px 6px' }}>
          <EBirMoneyInput value={totals.taxDueFromSchedule} disabled bold />
        </div>
      </div>

      {/* Table 1 - Alphanumeric Tax Code (ATC) — Full Statutory Table */}
      <div style={{ background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontWeight: 700, fontSize: '11px' }}>
        Table 1 - Alphanumeric Tax Code (ATC)
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10px', background: '#e5e5e5' }}>
        <thead>
          <tr style={{ background: SILVER_HEADER_BG, fontWeight: 700 }}>
            <td style={{ border: CELL_BORDER, width: '58px', textAlign: 'center', padding: '4px' }}>ATC</td>
            <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '4px' }}>Percentage Tax On</td>
            <td style={{ border: CELL_BORDER, width: '54px', textAlign: 'center', padding: '4px' }}>Tax<br />Rate</td>
          </tr>
        </thead>
        <tbody>
          {PT_ATC_TABLE_2551Q.filter(a => a.sectionGroup === 'general').map(a => (
            <tr key={a.code} style={{ background: SILVER_ROW_BG }}>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.displayCode}</td>
              <td style={{ border: CELL_BORDER, padding: '2.5px 6px' }}>{a.description}</td>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.rate}%</td>
            </tr>
          ))}
          <tr style={{ background: SILVER_HEADER_BG }}>
            <td colSpan={3} style={{ border: CELL_BORDER, padding: '3px 6px' }}>
              <strong>Tax on Banks and Non-Bank Financial Intermediaries Performing Quasi-Banking Functions</strong> (Sec. 121)
            </td>
          </tr>
          <tr style={{ background: SILVER_ROW_BG }}>
            <td style={{ border: CELL_BORDER }} />
            <td colSpan={2} style={{ border: CELL_BORDER, padding: '2.5px 6px' }}>
              1) On interest, commissions and discounts from lending activities as well as income from financial leasing, on the basis of remaining maturities of instruments from which such receipts are derived
            </td>
          </tr>
          {PT_ATC_TABLE_2551Q.filter(a => a.sectionGroup === 'sec121').map(a => (
            <tr key={a.code} style={{ background: SILVER_ROW_BG }}>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.displayCode}</td>
              <td style={{ border: CELL_BORDER, padding: a.indent ? '2.5px 6px 2.5px 18px' : '2.5px 6px' }}>{a.description}</td>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.rate}%</td>
            </tr>
          ))}
          <tr style={{ background: SILVER_HEADER_BG }}>
            <td colSpan={3} style={{ border: CELL_BORDER, padding: '3px 6px' }}>
              <strong>Tax on Other Non-Bank Financial Intermediaries not Performing Quasi-Banking Functions</strong> (Sec. 122)
            </td>
          </tr>
          <tr style={{ background: SILVER_ROW_BG }}>
            <td style={{ border: CELL_BORDER }} />
            <td colSpan={2} style={{ border: CELL_BORDER, padding: '2.5px 6px' }}>
              1) On interest, commissions and discounts from lending activities as well as income from financial leasing, on the basis of remaining maturities of instruments from which such receipts are derived
            </td>
          </tr>
          {PT_ATC_TABLE_2551Q.filter(a => a.sectionGroup === 'sec122' || a.sectionGroup === 'sec123').map(a => (
            <tr key={a.code} style={{ background: SILVER_ROW_BG }}>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.displayCode}</td>
              <td style={{ border: CELL_BORDER, padding: a.indent ? '2.5px 6px 2.5px 18px' : '2.5px 6px' }}>{a.description}</td>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.rate}%</td>
            </tr>
          ))}
          <tr style={{ background: SILVER_HEADER_BG }}>
            <td colSpan={3} style={{ border: CELL_BORDER, padding: '3px 6px' }}>
              <strong>Agents of Foreign Insurance Companies</strong> (Sec. 124)
            </td>
          </tr>
          {PT_ATC_TABLE_2551Q.filter(a => a.sectionGroup === 'sec124').map(a => (
            <tr key={a.code} style={{ background: SILVER_ROW_BG }}>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.displayCode}</td>
              <td style={{ border: CELL_BORDER, padding: '2.5px 6px' }}>{a.description}</td>
              <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.rate}%</td>
            </tr>
          ))}
        </tbody>
      </table>

      {renderBottomEBirControls()}
    </div>,
  ];

  // =========================================================================
  // 2) BIR FORM 2550Q — JANUARY 2023 (ENCS) / v2024 RECREATION (2 PAGES)
  // =========================================================================
  const render2550QPages = () => {
    const renderDualVatRow = (opts: {
      itemNo: string;
      label: React.ReactNode;
      colA?: number;
      onChangeA?: (v: number) => void;
      disabledA?: boolean;
      colB: number;
      onChangeB?: (v: number) => void;
      disabledB?: boolean;
      bold?: boolean;
    }) => (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 205px 205px',
          background: SILVER_ROW_BG,
          borderBottom: CELL_BORDER,
          alignItems: 'center',
        }}
      >
        <div style={{ padding: '3px 8px', fontSize: '10.5px', fontWeight: opts.bold ? 700 : 400 }}>
          <strong style={{ marginRight: '6px' }}>{opts.itemNo}</strong>
          {opts.label}
        </div>
        <div style={{ borderLeft: CELL_BORDER, padding: '2px 5px' }}>
          {opts.colA !== undefined ? (
            <EBirMoneyInput value={opts.colA} onChange={opts.onChangeA} disabled={opts.disabledA || fieldsLocked} bold={opts.bold} />
          ) : (
            <div style={{ height: '22px' }} />
          )}
        </div>
        <div style={{ borderLeft: CELL_BORDER, padding: '2px 5px' }}>
          <EBirMoneyInput value={opts.colB} onChange={opts.onChangeB} disabled={opts.disabledB || fieldsLocked} bold={opts.bold} />
        </div>
      </div>
    );

    return [
      // Page 1
      <div key="2550Q-p1">
        {renderOfficialPageHeader(1)}
        {renderQuarterlyPeriodStrip({ includeReturnPeriodDates: true })}
        {renderBackgroundInfoBlock({
          tinNo: '7',
          rdoNo: '8',
          nameNo: '9',
          addrNo: '10',
          zipNo: '10A',
          contactNo: '11',
          emailNo: '12',
          reliefNo: '14',
          reliefSpecifyNo: '14A',
          extraRow: (
            <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', fontSize: '10.5px' }}>
              <div>
                <strong style={{ fontSize: '12px', marginRight: '6px' }}>13</strong>
                <strong>Taxpayer Classification (EOPT Act — RA 11976):</strong>
              </div>
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                {(['micro', 'small', 'medium', 'large'] as const).map(tier => (
                  <label key={tier} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', textTransform: 'capitalize' }}>
                    <input
                      type="radio"
                      checked={draft.taxpayerTier === tier}
                      disabled={fieldsLocked}
                      onChange={() => updateDraft('taxpayerTier', tier)}
                    />
                    {tier}
                  </label>
                ))}
              </div>
            </div>
          ),
        })}
        {renderPartBanner('Part II - Total Tax Payable')}
        {renderPartRow({
          itemNo: '15',
          label: (
            <span>
              Net VAT Payable/(Excess Input Tax){' '}
              <button
                type="button"
                onClick={() => setCurrentPage(2)}
                style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}
              >
                (From Part IV, Item 56)
              </button>
            </span>
          ),
          value: totals.vat56NetVatPayable,
          disabled: true,
        })}
        <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 22px', fontSize: '10.5px' }}>
          Less: Total Tax Credits/Payments
        </div>
        {renderPartRow({ itemNo: '16', label: 'Creditable VAT Withheld (From Part V - Schedule 3, Column D)', value: draft.creditableTaxWithheld2307, onChange: v => updateDraft('creditableTaxWithheld2307', v), indent: true })}
        {renderPartRow({ itemNo: '17', label: 'Advance VAT Payments (From Part V - Schedule 4)', value: draft.vatAdvancePayments, onChange: v => updateDraft('vatAdvancePayments', v), indent: true })}
        {renderPartRow({ itemNo: '18', label: 'VAT paid in return previously filed, if this is an amended return', value: draft.taxPaidInPrevReturn, onChange: v => updateDraft('taxPaidInPrevReturn', v), disabled: !draft.amendedReturn, indent: true })}
        {renderPartRow({
          itemNo: '19',
          label: 'Other Credits/Payment (Specify)',
          inlineInput: <EBirTextInput value={draft.otherTaxCreditsSpecify} onChange={v => updateDraft('otherTaxCreditsSpecify', v)} disabled={fieldsLocked} width={210} />,
          value: draft.otherTaxCredits,
          onChange: v => updateDraft('otherTaxCredits', v),
          indent: true,
        })}
        {renderPartRow({ itemNo: '20', label: 'Total Tax Credits/Payment (Sum of Items 16 to 19)', value: totals.totalTaxCredits, disabled: true })}
        {renderPartRow({ itemNo: '21', label: 'Tax Still Payable/(Excess Credits) (Item 15 Less Item 20)', value: totals.taxStillPayable, disabled: true })}
        <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 34px', fontSize: '10.5px' }}>Add: Penalties</div>
        {renderPartRow({ itemNo: '22', label: 'Surcharge', value: draft.surcharge, onChange: v => updateDraft('surcharge', v), indent: true })}
        {renderPartRow({ itemNo: '23', label: 'Interest', value: draft.interest, onChange: v => updateDraft('interest', v), indent: true })}
        {renderPartRow({ itemNo: '24', label: 'Compromise', value: draft.compromise, onChange: v => updateDraft('compromise', v), indent: true })}
        {renderPartRow({ itemNo: '25', label: 'Total Penalties (Sum of Items 22 to 24)', value: totals.totalPenalties, disabled: true })}
        {renderPartRow({ itemNo: '26', label: 'TOTAL AMOUNT PAYABLE/(Excess Credits) (Sum of Items 21 and 25)', value: totals.totalAmountPayable, disabled: true, bold: true })}
        {renderJuratSignatoryAndPaymentFooter()}
        {renderBottomEBirControls()}
      </div>,

      // Page 2
      <div key="2550Q-p2">
        {renderOfficialPageHeader(2)}
        {renderPage2TaxpayerRepeatStrip()}
        {renderPartBanner('Part IV - Details of VAT Computation')}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 205px 205px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '10px', textAlign: 'center' }}>
          <div style={{ padding: '4px' }}>Total Sales and Output Tax</div>
          <div style={{ borderLeft: CELL_BORDER, padding: '4px' }}>A. Sales for the Quarter (Exclusive of VAT)</div>
          <div style={{ borderLeft: CELL_BORDER, padding: '4px' }}>B. Output Tax for the Quarter</div>
        </div>
        {renderDualVatRow({ itemNo: '31', label: 'VATable-Sales to Private Individuals/Corporations', colA: draft.vatSalesPrivate, onChangeA: v => updateDraft('vatSalesPrivate', v), colB: totals.vat31Output, disabledB: true })}
        {renderDualVatRow({ itemNo: '32', label: 'VATable-Sales to Government', colA: draft.vatSalesGov, onChangeA: v => updateDraft('vatSalesGov', v), colB: totals.vat32Output, disabledB: true })}
        {renderDualVatRow({ itemNo: '33', label: 'Zero-Rated Sales', colA: draft.vatZeroRatedSales, onChangeA: v => updateDraft('vatZeroRatedSales', v), colB: 0, disabledB: true })}
        {renderDualVatRow({ itemNo: '34', label: 'Exempt Sales', colA: draft.vatExemptSales, onChangeA: v => updateDraft('vatExemptSales', v), colB: 0, disabledB: true })}
        {renderDualVatRow({ itemNo: '35', label: 'Total Sales & Output Tax Due (Sum of Items 31A to 34A)/(Sum of Items 31B and 32B)', colA: totals.vat35TotalSales, disabledA: true, colB: totals.vat35TotalOutput, disabledB: true, bold: true })}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 205px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '10px' }}>
          <div style={{ padding: '4px 12px' }}>Less: Allowable Input Tax</div>
          <div style={{ borderLeft: CELL_BORDER, padding: '4px', textAlign: 'center' }}>B. Input Tax</div>
        </div>
        {renderPartRow({ itemNo: '36', label: 'Input Tax Carried Over from Previous Quarter', value: draft.vatCarriedOverPrevQtr, onChange: v => updateDraft('vatCarriedOverPrevQtr', v) })}
        {renderPartRow({ itemNo: '37', label: 'Input Tax Deferred on Capital Goods Exceeding P1 Million from Previous Quarter', value: draft.vatDeferredCapitalPrevQtr, onChange: v => updateDraft('vatDeferredCapitalPrevQtr', v) })}
        {renderPartRow({ itemNo: '38', label: 'Transitional Input Tax', value: draft.vatTransitionalInput, onChange: v => updateDraft('vatTransitionalInput', v) })}
        {renderPartRow({ itemNo: '39', label: 'Presumptive Input Tax', value: draft.vatPresumptiveInput, onChange: v => updateDraft('vatPresumptiveInput', v) })}
        {renderPartRow({ itemNo: '40', label: 'Others (Specify)', inlineInput: <EBirTextInput value={draft.vatOtherCarryOverSpecify} onChange={v => updateDraft('vatOtherCarryOverSpecify', v)} disabled={fieldsLocked} width={200} />, value: draft.vatOtherCarryOverInput, onChange: v => updateDraft('vatOtherCarryOverInput', v) })}
        {renderPartRow({ itemNo: '41', label: 'Total (Sum of Items 36B to 40B)', value: totals.vat41CarryOverInput, disabled: true, bold: true })}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 205px 205px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '10px', textAlign: 'center' }}>
          <div style={{ padding: '4px' }}>Current Transactions</div>
          <div style={{ borderLeft: CELL_BORDER, padding: '4px' }}>A. Purchases</div>
          <div style={{ borderLeft: CELL_BORDER, padding: '4px' }}>B. Input Tax</div>
        </div>
        {renderDualVatRow({
          itemNo: '42',
          label: 'Domestic Purchases',
          colA: draft.vatDomesticPurchases,
          onChangeA: v => {
            updateDraft('vatDomesticPurchases', v);
            updateDraft('vatDomesticInputTax', round2(v * 0.12));
          },
          colB: draft.vatDomesticInputTax,
          onChangeB: v => updateDraft('vatDomesticInputTax', v),
        })}
        {renderDualVatRow({
          itemNo: '43',
          label: 'Services Rendered by Non-residents',
          colA: draft.vatNonResidentServices,
          onChangeA: v => {
            updateDraft('vatNonResidentServices', v);
            updateDraft('vatNonResidentInputTax', round2(v * 0.12));
          },
          colB: draft.vatNonResidentInputTax,
          onChangeB: v => updateDraft('vatNonResidentInputTax', v),
        })}
        {renderDualVatRow({
          itemNo: '44',
          label: 'Importations',
          colA: draft.vatImportations,
          onChangeA: v => {
            updateDraft('vatImportations', v);
            updateDraft('vatImportationsInputTax', round2(v * 0.12));
          },
          colB: draft.vatImportationsInputTax,
          onChangeB: v => updateDraft('vatImportationsInputTax', v),
        })}
        {renderDualVatRow({
          itemNo: '45',
          label: 'Others (Specify)',
          colA: draft.vatOtherPurchases,
          onChangeA: v => updateDraft('vatOtherPurchases', v),
          colB: draft.vatOtherPurchasesInputTax,
          onChangeB: v => updateDraft('vatOtherPurchasesInputTax', v),
        })}
        {renderDualVatRow({ itemNo: '46', label: 'Domestic Purchases with No Input Tax', colA: draft.vatPurchasesNoInputTax, onChangeA: v => updateDraft('vatPurchasesNoInputTax', v), colB: 0, disabledB: true })}
        {renderDualVatRow({ itemNo: '47', label: 'VAT-Exempt Importations', colA: draft.vatExemptImportations, onChangeA: v => updateDraft('vatExemptImportations', v), colB: 0, disabledB: true })}
        {renderDualVatRow({ itemNo: '48', label: 'Total Current Purchases/Input Tax (Sum of Items 42A to 47A)/(Sum of Items 42B to 45B)', colA: totals.vat48CurrentPurchases, disabledA: true, colB: totals.vat48CurrentInput, disabledB: true, bold: true })}
        {renderPartRow({ itemNo: '49', label: 'Total Available Input Tax (Sum of Items 41B and 48B)', value: totals.vat49AvailableInput, disabled: true, bold: true })}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 228px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '10px' }}>
          <div style={{ padding: '4px 12px' }}>Less: Deductions from Input Tax</div>
          <div style={{ borderLeft: CELL_BORDER, padding: '4px', textAlign: 'center' }}>B. Input Tax</div>
        </div>
        {renderPartRow({ itemNo: '50', label: 'Input Tax on Purchases/Importation of Capital Goods exceeding P1 Million deferred for the succeeding period', value: draft.vatDeferredCapitalNextPeriod, onChange: v => updateDraft('vatDeferredCapitalNextPeriod', v) })}
        {renderPartRow({ itemNo: '51', label: 'Input Tax Attributable to VAT Exempt Sales (From Part V - Schedule 2)', value: draft.vatInputAttrToExempt, onChange: v => updateDraft('vatInputAttrToExempt', v) })}
        {renderPartRow({ itemNo: '52', label: 'VAT Refund/TCC claimed', value: draft.vatRefundTccClaimed, onChange: v => updateDraft('vatRefundTccClaimed', v) })}
        {renderPartRow({ itemNo: '53', label: 'Others (Specify)', value: draft.vatOtherDeductionsInput, onChange: v => updateDraft('vatOtherDeductionsInput', v) })}
        {renderPartRow({ itemNo: '54', label: 'Total Deductions from Input Tax (Sum of Items 50B to 53B)', value: totals.vat54DeductionsInput, disabled: true })}
        {renderPartRow({ itemNo: '55', label: 'Total Allowable Input Tax (Item 49B Less Item 54B)', value: totals.vat55AllowableInput, disabled: true, bold: true })}
        {renderPartRow({
          itemNo: '56',
          label: (
            <span>
              Net VAT Payable/(Excess Input Tax) (Item 35B Less Item 55B){' '}
              <button
                type="button"
                onClick={() => setCurrentPage(1)}
                style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}
              >
                (To Part II, Item 15)
              </button>
            </span>
          ),
          value: totals.vat56NetVatPayable,
          disabled: true,
          bold: true,
        })}
        {renderBottomEBirControls()}
      </div>,
    ];
  };

  // =========================================================================
  // 3) BIR FORM 1601-C & 1604-C — COMPENSATION WITHHOLDING RECREATION
  // =========================================================================
  const render1601CPages = () => [
    <div key="1601C-p1">
      {renderOfficialPageHeader(1)}
      {formId === '1604-C' ? renderQuarterlyPeriodStrip() : renderMonthlyPeriodStrip('WW010')}
      {renderBackgroundInfoBlock({
        tinNo: '6',
        rdoNo: '7',
        nameNo: '8',
        nameLabel: "Withholding Agent's Name (Last Name, First Name, Middle Name for Individual OR Registered Name for Non-Individual)",
        addrNo: '9',
        zipNo: '9A',
        contactNo: '10',
        emailNo: '12',
        showWithholdingCategory: { itemNo: '11' },
        reliefNo: '13',
        reliefSpecifyNo: '13A',
      })}
      {renderPartBanner('PART II - COMPUTATION OF TAX')}
      {renderPartRow({ itemNo: '14', label: 'Total Amount of Compensation', value: draft.comp14Total, onChange: v => updateDraft('comp14Total', v) })}
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 22px', fontSize: '10.5px' }}>
        Less: Non-Taxable/Exempt Compensation
      </div>
      {renderPartRow({ itemNo: '15', label: 'Statutory Minimum Wage for Minimum Wage Earners (MWEs)', value: draft.comp15MweBasic, onChange: v => updateDraft('comp15MweBasic', v), indent: true })}
      {renderPartRow({ itemNo: '16', label: 'Holiday Pay, Overtime Pay, Night Shift Differential Pay, Hazard Pay (for MWEs only)', value: draft.comp16MweHolidayOt, onChange: v => updateDraft('comp16MweHolidayOt', v), indent: true })}
      {renderPartRow({ itemNo: '17', label: '13th Month Pay and Other Benefits', value: draft.comp17ThirteenthMonth, onChange: v => updateDraft('comp17ThirteenthMonth', v), indent: true })}
      {renderPartRow({ itemNo: '18', label: 'De Minimis Benefits', value: draft.comp18DeMinimis, onChange: v => updateDraft('comp18DeMinimis', v), indent: true })}
      {renderPartRow({ itemNo: '19', label: "SSS, GSIS, PHIC, HDMF Mandatory Contributions & Union Dues (employee's share only)", value: draft.comp19MandatoryContrib, onChange: v => updateDraft('comp19MandatoryContrib', v), indent: true })}
      {renderPartRow({
        itemNo: '20',
        label: 'Other Non-Taxable Compensation (specify)',
        inlineInput: <EBirTextInput value={draft.comp20Specify} onChange={v => updateDraft('comp20Specify', v)} disabled={fieldsLocked} width={190} />,
        value: draft.comp20OtherNonTaxable,
        onChange: v => updateDraft('comp20OtherNonTaxable', v),
        indent: true,
      })}
      {renderPartRow({ itemNo: '21', label: 'Total Non-Taxable Compensation (Sum of Items 15 to 20)', value: totals.comp21TotalNonTaxable, disabled: true })}
      {renderPartRow({ itemNo: '22', label: 'Total Taxable Compensation (Item 14 Less Item 21)', value: totals.comp22TotalTaxable, disabled: true })}
      {renderPartRow({ itemNo: '23', label: 'Less: Taxable compensation not subject to withholding tax (for employees, other than MWEs, receiving P250,000 & below for the year)', value: draft.comp23Less250kExempt, onChange: v => updateDraft('comp23Less250kExempt', v) })}
      {renderPartRow({ itemNo: '24', label: 'Net Taxable Compensation (Item 22 Less Item 23)', value: totals.comp24NetTaxable, disabled: true })}
      {renderPartRow({ itemNo: '25', label: 'Total Taxes Withheld', value: draft.comp25TaxWithheld, onChange: v => updateDraft('comp25TaxWithheld', v) })}
      {renderPartRow({
        itemNo: '26',
        label: (
          <span>
            Add/(Less): Adjustment of Taxes Withheld from Previous Month/s{' '}
            <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
              (From Part IV - Schedule 1, Item 4)
            </button>
          </span>
        ),
        value: draft.comp26PrevMonthAdjustment,
        onChange: v => updateDraft('comp26PrevMonthAdjustment', v),
      })}
      {renderPartRow({ itemNo: '27', label: 'Taxes Withheld for Remittance (Sum of Items 25 and 26)', value: totals.comp27TaxesForRemittance, disabled: true })}
      {renderPartRow({ itemNo: '28', label: 'Less: Tax Remitted in Return Previously Filed, if this is an amended return', value: draft.taxPaidInPrevReturn, onChange: v => updateDraft('taxPaidInPrevReturn', v), disabled: !draft.amendedReturn })}
      {renderPartRow({ itemNo: '29', label: 'Other Remittances Made (specify)', value: draft.otherTaxCredits, onChange: v => updateDraft('otherTaxCredits', v) })}
      {renderPartRow({ itemNo: '30', label: 'Total Tax Remittances Made (Sum of Items 28 and 29)', value: totals.totalTaxCredits, disabled: true })}
      {renderPartRow({ itemNo: '31', label: 'Tax Still Due/(Over-remittance) (Item 27 Less Item 30)', value: totals.taxStillPayable, disabled: true })}
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 28px', fontSize: '10.5px' }}>Add: Penalties</div>
      {renderPartRow({ itemNo: '32', label: 'Surcharge', value: draft.surcharge, onChange: v => updateDraft('surcharge', v), indent: true })}
      {renderPartRow({ itemNo: '33', label: 'Interest', value: draft.interest, onChange: v => updateDraft('interest', v), indent: true })}
      {renderPartRow({ itemNo: '34', label: 'Compromise', value: draft.compromise, onChange: v => updateDraft('compromise', v), indent: true })}
      {renderPartRow({ itemNo: '35', label: 'Total Penalties (Sum of Items 32 to 34)', value: totals.totalPenalties, disabled: true })}
      {renderPartRow({ itemNo: '36', label: 'TOTAL AMOUNT STILL DUE/(Over-remittance) (Sum of Items 31 and 35)', value: totals.totalAmountPayable, disabled: true, bold: true })}
      {renderJuratSignatoryAndPaymentFooter()}
      {renderBottomEBirControls()}
    </div>,

    <div key="1601C-p2">
      {renderOfficialPageHeader(2)}
      {renderPage2TaxpayerRepeatStrip()}
      {renderPartBanner('PART IV - SCHEDULE 1: ADJUSTMENT OF TAXES WITHHELD FROM PREVIOUS MONTH/S')}
      {renderPartRow({
        itemNo: '4',
        label: (
          <span>
            Total Adjustment of Taxes Withheld from Previous Month/s{' '}
            <button type="button" onClick={() => setCurrentPage(1)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
              (To Part II, Item 26)
            </button>
          </span>
        ),
        value: draft.comp26PrevMonthAdjustment,
        onChange: v => updateDraft('comp26PrevMonthAdjustment', v),
        bold: true,
      })}
      <div style={{ padding: '10px', fontSize: '10.5px', background: '#ffffff', borderBottom: CELL_BORDER }}>
        Note: For employee-by-employee annual Alphalist validation and BIR Form 2316 Certificates, open <strong>Compliance → BIR → Alphalist (1604-E/CF)</strong>.
      </div>
      {renderBottomEBirControls()}
    </div>,
  ];

  // =========================================================================
  // 4) BIR FORM 0619-E — MONTHLY EXPANDED WITHHOLDING RECREATION (1 PAGE)
  // =========================================================================
  const render0619EPages = () => [
    <div key="0619E-p1">
      {renderOfficialPageHeader(1)}
      {renderMonthlyPeriodStrip('WME10', 'WE')}
      {renderBackgroundInfoBlock({
        tinNo: '7',
        rdoNo: '8',
        nameNo: '9',
        nameLabel: "Withholding Agent's Name (Last Name, First Name, Middle Name for Individual OR Registered Name for Non-Individual)",
        addrNo: '10',
        zipNo: '10A',
        contactNo: '11',
        emailNo: '13',
        showWithholdingCategory: { itemNo: '12' },
      })}
      {renderPartBanner('Part II - Tax Remittance')}
      {renderPartRow({ itemNo: '14', label: 'Amount of Remittance', value: draft.ewt0619Amount, onChange: v => updateDraft('ewt0619Amount', v) })}
      {renderPartRow({ itemNo: '15', label: 'Less: Amount Remitted from Previously Filed Form, if this is an amended form', value: draft.taxPaidInPrevReturn, onChange: v => updateDraft('taxPaidInPrevReturn', v), disabled: !draft.amendedReturn })}
      {renderPartRow({ itemNo: '16', label: 'Net Amount of Remittance (Item 14 Less Item 15)', value: totals.taxStillPayable, disabled: true })}
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 8px', fontSize: '10.5px' }}>
        <strong>17</strong> Add: Penalties
      </div>
      {renderPartRow({ itemNo: '17A', label: 'Surcharge', value: draft.surcharge, onChange: v => updateDraft('surcharge', v), indent: true })}
      {renderPartRow({ itemNo: '17B', label: 'Interest', value: draft.interest, onChange: v => updateDraft('interest', v), indent: true })}
      {renderPartRow({ itemNo: '17C', label: 'Compromise', value: draft.compromise, onChange: v => updateDraft('compromise', v), indent: true })}
      {renderPartRow({ itemNo: '17D', label: 'Total Penalties (Sum of Items 17A to 17C)', value: totals.totalPenalties, disabled: true, indent: true })}
      {renderPartRow({ itemNo: '18', label: 'Total Amount of Remittance (Sum of Items 16 and 17D)', value: totals.totalAmountPayable, disabled: true, bold: true })}
      {renderJuratSignatoryAndPaymentFooter()}
      {renderBottomEBirControls()}
    </div>,
  ];

  // =========================================================================
  // 5) BIR FORM 1601-EQ / 1604-E / 1601-FQ / 1604-F / 1600-VT — EWT, FWT & GMP
  // =========================================================================
  const render1601EQOr1600VTPages = () => {
    const is1600 = formId === '1600-VT';
    const isFwt = formId === '1601-FQ' || formId === '1604-F';
    const atcCatalog = is1600 ? GMP_1600VT_ATCS : isFwt ? FWT_1601FQ_ATCS : EW_ATC_CODES;

    return [
      <div key={`${formId}-p1`}>
        {renderOfficialPageHeader(1)}
        {is1600 ? renderMonthlyPeriodStrip('WV010', 'WV') : renderQuarterlyPeriodStrip()}
        {renderBackgroundInfoBlock({
          tinNo: '6',
          rdoNo: '7',
          nameNo: '8',
          nameLabel: "Withholding Agent's Name (Last Name, First Name, Middle Name for Individual OR Registered Name for Non-Individual)",
          addrNo: '9',
          zipNo: '9A',
          contactNo: '10',
          emailNo: '12',
          showWithholdingCategory: { itemNo: '11' },
        })}
        {renderPartBanner('Part II - Computation of Tax')}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '150px 1fr 94px 235px',
            background: SILVER_HEADER_BG,
            borderBottom: CELL_BORDER,
            fontWeight: 700,
            fontSize: '10px',
            textAlign: 'center',
          }}
        >
          <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>ATC</div>
          <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>Tax Base (Consolidated for the Period)</div>
          <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>Tax Rate</div>
          <div style={{ padding: '4px' }}>Tax Withheld (Consolidated)</div>
        </div>

        {draft.atcRows.map((row, idx) => (
          <div
            key={idx}
            style={{
              display: 'grid',
              gridTemplateColumns: '150px 1fr 94px 235px',
              background: SILVER_ROW_BG,
              borderBottom: CELL_BORDER,
              alignItems: 'center',
            }}
          >
            <div style={{ borderRight: CELL_BORDER, padding: '3px 6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontWeight: 700, fontSize: '11.5px', width: '18px' }}>{13 + idx}</span>
              <select
                disabled={fieldsLocked}
                value={row.atcCode}
                onChange={e => {
                  const code = e.target.value;
                  const found = atcCatalog.find(a => a.code === code);
                  updateAtcRow(idx, {
                    atcCode: code,
                    rate: found ? found.rate : 0,
                    taxableBase: code ? row.taxableBase : 0,
                  });
                }}
                style={{ ...INSET_BASE, width: '104px', height: '22px', backgroundColor: fieldsLocked ? '#efefef' : '#ffffff' }}
              >
                <option value="">-</option>
                {atcCatalog.map(a => (
                  <option key={a.code} value={a.code} title={a.description}>{a.code}</option>
                ))}
              </select>
            </div>
            <div style={{ borderRight: CELL_BORDER, padding: '2px 5px' }}>
              <EBirMoneyInput value={row.taxableBase} onChange={v => updateAtcRow(idx, { taxableBase: v })} disabled={fieldsLocked || !row.atcCode} />
            </div>
            <div style={{ borderRight: CELL_BORDER, padding: '2px 5px', display: 'flex', alignItems: 'center', gap: '3px' }}>
              <EBirMoneyInput value={row.rate} disabled width="64px" />
              <span style={{ fontWeight: 700 }}>%</span>
            </div>
            <div style={{ padding: '2px 5px' }}>
              <EBirMoneyInput value={totals.scheduleRowTaxDues[idx] || 0} disabled />
            </div>
          </div>
        ))}

        {renderPartRow({ itemNo: '19', label: 'Total Taxes Withheld for the Period (Sum of Items 13 to 18)', value: totals.taxDueFromSchedule, disabled: true })}
        {!is1600 && (
          <>
            {renderPartRow({ itemNo: '20', label: 'Less: Remittances Made: 1st Month of the Quarter (BIR Form 0619-E)', value: draft.ewt1601EqMonth1Remitted, onChange: v => updateDraft('ewt1601EqMonth1Remitted', v) })}
            {renderPartRow({ itemNo: '21', label: '2nd Month of the Quarter (BIR Form 0619-E)', value: draft.ewt1601EqMonth2Remitted, onChange: v => updateDraft('ewt1601EqMonth2Remitted', v), indent: true })}
          </>
        )}
        {renderPartRow({ itemNo: '22', label: 'Tax Remitted in Return Previously Filed, if this is an amended return', value: draft.taxPaidInPrevReturn, onChange: v => updateDraft('taxPaidInPrevReturn', v), disabled: !draft.amendedReturn })}
        {renderPartRow({ itemNo: '23', label: 'Over-remittance from Previous Quarter of the same taxable year', value: draft.ewt1601EqOverRemitPrevQtr, onChange: v => updateDraft('ewt1601EqOverRemitPrevQtr', v) })}
        {renderPartRow({ itemNo: '24', label: 'Total Remittances Made (Sum of Items 20 to 23)', value: totals.totalTaxCredits, disabled: true })}
        {renderPartRow({ itemNo: '25', label: 'Tax Still Due/(Over-remittance) (Item 19 less Item 24)', value: totals.taxStillPayable, disabled: true })}
        <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 28px', fontSize: '10.5px' }}>Add: Penalties</div>
        {renderPartRow({ itemNo: '26', label: 'Surcharge', value: draft.surcharge, onChange: v => updateDraft('surcharge', v), indent: true })}
        {renderPartRow({ itemNo: '27', label: 'Interest', value: draft.interest, onChange: v => updateDraft('interest', v), indent: true })}
        {renderPartRow({ itemNo: '28', label: 'Compromise', value: draft.compromise, onChange: v => updateDraft('compromise', v), indent: true })}
        {renderPartRow({ itemNo: '29', label: 'Total Penalties (Sum of Items 26 to 28)', value: totals.totalPenalties, disabled: true })}
        {renderPartRow({ itemNo: '30', label: 'TOTAL AMOUNT STILL DUE/(Over-remittance) (Sum of Items 25 and 29)', value: totals.totalAmountPayable, disabled: true, bold: true })}
        {renderJuratSignatoryAndPaymentFooter({ showOverpaymentRow: true, includeCarryOverOption: true })}
        {renderBottomEBirControls()}
      </div>,

      <div key={`${formId}-p2`}>
        {renderOfficialPageHeader(2)}
        {renderPage2TaxpayerRepeatStrip()}
        <div style={{ background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontWeight: 700, fontSize: '11px' }}>
          Alphanumeric Tax Code (ATC) Reference Schedule
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9.8px' }}>
          <thead>
            <tr style={{ background: SILVER_HEADER_BG, fontWeight: 700 }}>
              <td style={{ border: CELL_BORDER, width: '74px', textAlign: 'center', padding: '4px' }}>ATC</td>
              <td style={{ border: CELL_BORDER, padding: '4px 6px' }}>Nature of Income Payment</td>
              <td style={{ border: CELL_BORDER, width: '64px', textAlign: 'center', padding: '4px' }}>Tax Rate</td>
            </tr>
          </thead>
          <tbody>
            {atcCatalog.slice(0, 32).map(a => (
              <tr key={a.code} style={{ background: SILVER_ROW_BG }}>
                <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px', fontWeight: 700 }}>{a.code}</td>
                <td style={{ border: CELL_BORDER, padding: '2.5px 6px' }}>{a.description.replace(/&lt;/g, '<').replace(/&gt;/g, '>')}</td>
                <td style={{ border: CELL_BORDER, textAlign: 'center', padding: '2.5px 4px' }}>{a.rate}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        {renderBottomEBirControls()}
      </div>,
    ];
  };

  // =========================================================================
  // 6) BIR FORM 0605 — PAYMENT FORM RECREATION (1 PAGE)
  // =========================================================================
  const render0605Pages = () => [
    <div key="0605-p1">
      {renderOfficialPageHeader(1)}
      {renderQuarterlyPeriodStrip()}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
        <div style={{ borderRight: CELL_BORDER, padding: '4px 8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <strong style={{ fontSize: '12px' }}>6</strong>
          <span style={{ fontSize: '10px' }}>ATC</span>
          <select
            disabled={fieldsLocked}
            value={draft.payment0605Atc}
            onChange={e => {
              const found = PAYMENT_0605_ATCS.find(a => a.code === e.target.value);
              updateDraft('payment0605Atc', e.target.value);
              if (found) updateDraft('payment0605TaxType', found.taxType);
            }}
            style={{ ...INSET_BASE, flex: 1, height: '22px', backgroundColor: fieldsLocked ? '#efefef' : '#ffffff' }}
          >
            {PAYMENT_0605_ATCS.map(a => (
              <option key={a.code} value={a.code}>{a.code} — {a.description}</option>
            ))}
          </select>
        </div>
        <div style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <strong style={{ fontSize: '12px' }}>8</strong>
          <span style={{ fontSize: '10px' }}>Tax Type Code</span>
          <EBirTextInput value={draft.payment0605TaxType} onChange={v => updateDraft('payment0605TaxType', v.slice(0, 3))} disabled={fieldsLocked} width={72} center />
          <span style={{ fontSize: '10px', marginLeft: '8px' }}>Line of Business:</span>
          <EBirTextInput value={draft.lineOfBusiness} onChange={v => updateDraft('lineOfBusiness', v)} disabled={fieldsLocked} width={180} />
        </div>
      </div>

      {renderBackgroundInfoBlock({
        tinNo: '9',
        rdoNo: '10',
        nameNo: '13',
        addrNo: '15',
        zipNo: '16',
        contactNo: '14',
        emailNo: '14A',
        extraRow: (
          <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10.5px' }}>
            <div style={{ borderRight: CELL_BORDER, padding: '5px 8px' }}>
              <div style={{ fontWeight: 700, marginBottom: '4px' }}>17 Manner of Payment</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                {([
                  ['self_assessment', 'Self-Assessment / Voluntary'],
                  ['prelim_audit', 'Preliminary/Final Assessment / Deficiency'],
                  ['penalties', 'Penalties / Compromise'],
                  ['delinquent_account', 'Accounts Receivable / Delinquent Account'],
                  ['tax_deposit', 'Tax Deposit / Advance Payment'],
                  ['second_installment', 'Income Tax Second Installment (Individual)'],
                ] as const).map(([val, lbl]) => (
                  <label key={val} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <input type="radio" checked={draft.payment0605Manner === val} disabled={fieldsLocked} onChange={() => updateDraft('payment0605Manner', val)} />
                    {lbl}
                  </label>
                ))}
              </div>
            </div>
            <div style={{ padding: '5px 8px' }}>
              <div style={{ fontWeight: 700, marginBottom: '4px' }}>18 Type of Payment</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {([
                  ['installment', 'Installment'],
                  ['partial', 'Partial Payment'],
                  ['full', 'Full Payment'],
                ] as const).map(([val, lbl]) => (
                  <label key={val} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <input type="radio" checked={draft.payment0605Type === val} disabled={fieldsLocked} onChange={() => updateDraft('payment0605Type', val)} />
                    {lbl}
                  </label>
                ))}
              </div>
            </div>
          </div>
        ),
      })}

      {renderPartBanner('Part II - Computation of Tax')}
      {renderPartRow({ itemNo: '19', label: 'Basic Tax / Deposit / Advance Payment', value: draft.payment0605BasicTax, onChange: v => updateDraft('payment0605BasicTax', v) })}
      {renderPartRow({ itemNo: '20A', label: 'Add: Penalties — Surcharge', value: draft.surcharge, onChange: v => updateDraft('surcharge', v), indent: true })}
      {renderPartRow({ itemNo: '20B', label: 'Interest', value: draft.interest, onChange: v => updateDraft('interest', v), indent: true })}
      {renderPartRow({ itemNo: '20C', label: 'Compromise', value: draft.compromise, onChange: v => updateDraft('compromise', v), indent: true })}
      {renderPartRow({ itemNo: '20D', label: 'Total Penalties (Sum of Items 20A to 20C)', value: totals.totalPenalties, disabled: true })}
      {renderPartRow({ itemNo: '21', label: 'TOTAL AMOUNT PAYABLE (Sum of Items 19 and 20D)', value: totals.totalAmountPayable, disabled: true, bold: true })}
      {renderJuratSignatoryAndPaymentFooter()}
      {renderBottomEBirControls()}
    </div>,
  ];

  // =========================================================================
  // 7) INCOME TAX & FRINGE BENEFIT FORMS (1701Q / 1701 / 1701A / 1701MS /
  //    1702Q / 1702RT / 1702EX / 1702MX / 1603) — 2-PAGE RECREATION
  // =========================================================================
  const renderIncomeOr1603Pages = () => {
    const is1603 = formId === '1603';
    const is1700 = formId === '1700';
    const is1701MS = formId === '1701MS';
    const isIndividualItr = formId.startsWith('1701') || is1700;
    const isQuarterly = meta.periodKind === 'quarterly';

    return [
      // Page 1
      <div key={`${formId}-p1`}>
        {renderOfficialPageHeader(1)}
        {renderQuarterlyPeriodStrip()}
        {renderBackgroundInfoBlock({
          tinNo: '6',
          rdoNo: '7',
          nameNo: '8',
          addrNo: '9',
          zipNo: '9A',
          contactNo: '10',
          emailNo: '11',
          reliefNo: '12',
          reliefSpecifyNo: '12A',
          extraRow: is1700 ? (
            <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '5px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', fontSize: '10.5px' }}>
              <div>
                <strong style={{ fontSize: '12px', marginRight: '6px' }}>13</strong>
                <strong>Income Tax Regime:</strong>
                <span style={{ marginLeft: '8px', color: '#333' }}>Purely Compensation Income — Graduated Income Tax Rates (Sec. 24(A), TRAIN / EOPT)</span>
              </div>
            </div>
          ) : !is1603 ? (
            <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '5px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', fontSize: '10.5px' }}>
              <div>
                <strong style={{ fontSize: '12px', marginRight: '6px' }}>13</strong>
                <strong>{is1701MS ? 'EOPT Tier (Micro / Small) & Tax Rate:' : isIndividualItr ? 'Tax Rate / Method of Deduction Availed:' : 'Method of Deduction:'}</strong>
                <span style={{ marginLeft: '8px', color: '#333' }}>({totals.itrEffectiveRateLabel})</span>
                {is1701MS && (
                  <span style={{ marginLeft: '12px', display: 'inline-flex', gap: '10px' }}>
                    {(['micro', 'small'] as const).map(tier => (
                      <label key={tier} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', textTransform: 'capitalize' }}>
                        <input
                          type="radio"
                          checked={draft.taxpayerTier === tier}
                          disabled={fieldsLocked}
                          onChange={() => updateDraft('taxpayerTier', tier)}
                        />
                        {tier}
                      </label>
                    ))}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap' }}>
                {isIndividualItr && ['1701Q', '1701A', '1701MS'].includes(formId) && (
                  <>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <input type="radio" checked={draft.individualRateOption === 'graduated'} disabled={fieldsLocked} onChange={() => updateDraft('individualRateOption', 'graduated')} />
                      Graduated Income Tax Rates
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <input type="radio" checked={draft.individualRateOption === '8_percent'} disabled={fieldsLocked} onChange={() => { updateDraft('individualRateOption', '8_percent'); updateDraft('itrLess250k8Percent', 250000); }} />
                      8% Flat Income Tax Rate
                    </label>
                  </>
                )}
                {(!isIndividualItr || draft.individualRateOption === 'graduated') && (
                  <>
                    {formId !== '1701A' && (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <input type="radio" checked={draft.itrDeductionMode === 'itemized'} disabled={fieldsLocked} onChange={() => updateDraft('itrDeductionMode', 'itemized')} />
                        Itemized Deduction [Sec. 34(A-J)]
                      </label>
                    )}
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <input type="radio" checked={draft.itrDeductionMode === 'osd'} disabled={fieldsLocked} onChange={() => updateDraft('itrDeductionMode', 'osd')} />
                      Optional Standard Deduction (40% OSD)
                    </label>
                  </>
                )}
              </div>
            </div>
          ) : undefined,
        })}

        {renderPartBanner('Part II - Total Tax Payable')}
        {renderPartRow({
          itemNo: '14',
          label: (
            <span>
              {is1603 ? 'Total Fringe Benefits Tax Due' : 'Total Income Tax Due'}{' '}
              <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
                (From Page 2 Computation Schedule)
              </button>
            </span>
          ),
          value: totals.taxDueFromSchedule,
          disabled: true,
        })}
        {renderPartRow({
          itemNo: '15',
          label: (
            <span>
              Less: Total Tax Credits/Payments{' '}
              <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
                (From Page 2 Tax Credits Schedule)
              </button>
            </span>
          ),
          value: totals.totalTaxCredits,
          disabled: true,
        })}
        {renderPartRow({ itemNo: '16', label: 'Net Tax Payable / (Overpayment) (Item 14 Less Item 15)', value: totals.taxStillPayable, disabled: true })}
        <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '3px 28px', fontSize: '10.5px' }}>Add: Penalties</div>
        {renderPartRow({ itemNo: '17', label: 'Surcharge', value: draft.surcharge, onChange: v => updateDraft('surcharge', v), indent: true })}
        {renderPartRow({ itemNo: '18', label: 'Interest', value: draft.interest, onChange: v => updateDraft('interest', v), indent: true })}
        {renderPartRow({ itemNo: '19', label: 'Compromise', value: draft.compromise, onChange: v => updateDraft('compromise', v), indent: true })}
        {renderPartRow({ itemNo: '20', label: 'Total Penalties (Sum of Items 17 to 19)', value: totals.totalPenalties, disabled: true })}
        {renderPartRow({ itemNo: '21', label: 'TOTAL AMOUNT PAYABLE / (Overpayment) (Sum of Items 16 and 20)', value: totals.totalAmountPayable, disabled: true, bold: true })}
        {renderJuratSignatoryAndPaymentFooter({ showOverpaymentRow: !isQuarterly, includeCarryOverOption: true })}
        {renderBottomEBirControls()}
      </div>,

      // Page 2
      <div key={`${formId}-p2`}>
        {renderOfficialPageHeader(2)}
        {renderPage2TaxpayerRepeatStrip()}
        {is1603 ? (
          <>
            {renderPartBanner('Schedule 1 - Computation of Fringe Benefits Tax (Sec. 33)')}
            {renderPartRow({ itemNo: '1', label: 'Total Monetary Value of Fringe Benefits Paid (Rank-and-File Excluded)', value: draft.fringeBenefitCashValue, onChange: v => updateDraft('fringeBenefitCashValue', v) })}
            {renderPartRow({ itemNo: '2', label: 'Grossed-Up Monetary Value (Monetary Value ÷ 65%)', value: draft.fringeBenefitCashValue > 0 ? round2(draft.fringeBenefitCashValue / 0.65) : 0, disabled: true })}
            {renderPartRow({
              itemNo: '3',
              label: (
                <span>
                  Fringe Benefits Tax Due (35% of Grossed-Up Monetary Value){' '}
                  <button type="button" onClick={() => setCurrentPage(1)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
                    (To Part II, Item 14)
                  </button>
                </span>
              ),
              value: totals.taxDueFromSchedule,
              disabled: true,
              bold: true,
            })}
            {renderPartRow({ itemNo: '4', label: 'Less: Tax Remitted in Return Previously Filed (if amended)', value: draft.taxPaidInPrevReturn, onChange: v => updateDraft('taxPaidInPrevReturn', v), disabled: !draft.amendedReturn })}
          </>
        ) : (
          <>
            {renderPartBanner('Part IV - Computation of Income Tax')}
            {renderPartRow({ itemNo: '27', label: 'Sales / Revenues / Receipts / Fees', value: draft.itrSalesReceipts, onChange: v => updateDraft('itrSalesReceipts', v) })}
            {renderPartRow({ itemNo: '28', label: 'Less: Sales Returns, Allowances and Discounts', value: draft.itrSalesReturnsDiscounts, onChange: v => updateDraft('itrSalesReturnsDiscounts', v) })}
            {renderPartRow({ itemNo: '29', label: 'Net Sales / Revenues / Receipts / Fees (Item 27 Less Item 28)', value: totals.itrNetSales, disabled: true, bold: true })}
            {!(isIndividualItr && draft.individualRateOption === '8_percent') && (
              <>
                {renderPartRow({ itemNo: '30', label: 'Less: Cost of Sales / Services', value: draft.itrCostOfSalesServices, onChange: v => updateDraft('itrCostOfSalesServices', v) })}
                {renderPartRow({ itemNo: '31', label: 'Gross Income/(Loss) from Operation (Item 29 Less Item 30)', value: totals.itrGrossIncome, disabled: true })}
              </>
            )}
            {renderPartRow({ itemNo: '32', label: 'Add: Non-Operating and Other Taxable Income', value: draft.itrOtherTaxableIncome, onChange: v => updateDraft('itrOtherTaxableIncome', v) })}
            {renderPartRow({ itemNo: '33', label: 'Total Gross Income (Sum of Items 31 and 32)', value: totals.itrTotalGrossIncome, disabled: true, bold: true })}

            {isIndividualItr && draft.individualRateOption === '8_percent' ? (
              renderPartRow({ itemNo: '34', label: 'Less: Allowable Reduction from Gross Sales/Receipts for Purely Self-Employed (Max P250,000)', value: draft.itrLess250k8Percent, onChange: v => updateDraft('itrLess250k8Percent', v) })
            ) : draft.itrDeductionMode === 'osd' ? (
              renderPartRow({ itemNo: '38', label: 'Less: Optional Standard Deduction (OSD) — 40%', value: totals.itrOsdDeduction, disabled: true })
            ) : (
              <>
                {renderPartRow({ itemNo: '34', label: 'Less: Ordinary Allowable Itemized Deductions', value: draft.itrOrdinaryItemizedDeductions, onChange: v => updateDraft('itrOrdinaryItemizedDeductions', v) })}
                {renderPartRow({ itemNo: '35', label: 'Special Allowable Itemized Deductions', value: draft.itrSpecialDeductions, onChange: v => updateDraft('itrSpecialDeductions', v) })}
                {renderPartRow({ itemNo: '36', label: 'Allowance for Net Operating Loss Carry-Over (NOLCO)', value: draft.itrNolco, onChange: v => updateDraft('itrNolco', v) })}
                {renderPartRow({ itemNo: '37', label: 'Total Allowable Itemized Deductions (Sum of Items 34 to 36)', value: totals.itrTotalDeductions, disabled: true })}
              </>
            )}

            {renderPartRow({ itemNo: '39', label: 'Net Taxable Income/(Loss) (Item 33 Less Deductions)', value: totals.itrNetTaxableIncome, disabled: true, bold: true })}
            {renderPartRow({ itemNo: '41', label: `Income Tax Due — Regular / Chosen Regime (${totals.itrEffectiveRateLabel})`, value: totals.itrRegularTaxDue, disabled: true })}
            {formId.startsWith('1702') && formId !== '1702EX' && formId !== '1702MX' && (
              renderPartRow({ itemNo: '42', label: 'Minimum Corporate Income Tax (MCIT)', value: totals.itrMcitDue, disabled: true })
            )}
            {renderPartRow({
              itemNo: '43',
              label: (
                <span>
                  Total Income Tax Due{' '}
                  <button type="button" onClick={() => setCurrentPage(1)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
                    (To Part II, Item 14)
                  </button>
                </span>
              ),
              value: totals.taxDueFromSchedule,
              disabled: true,
              bold: true,
            })}

            {renderPartBanner('Schedule of Tax Credits / Payments')}
            {renderPartRow({ itemNo: '44', label: "Prior Year's Excess Credits Other Than MCIT", value: draft.itrPriorYearExcessCredits, onChange: v => updateDraft('itrPriorYearExcessCredits', v) })}
            {renderPartRow({ itemNo: '45', label: 'Income Tax Payments from Previous Quarter/s of the Same Taxable Year', value: draft.itrPriorQuartersTaxPaid, onChange: v => updateDraft('itrPriorQuartersTaxPaid', v) })}
            {renderPartRow({ itemNo: '48', label: 'Creditable Tax Withheld per BIR Form No. 2307', value: draft.creditableTaxWithheld2307, onChange: v => updateDraft('creditableTaxWithheld2307', v) })}
            {renderPartRow({ itemNo: '51', label: 'Tax Paid in Return Previously Filed, if this is an Amended Return', value: draft.taxPaidInPrevReturn, onChange: v => updateDraft('taxPaidInPrevReturn', v), disabled: !draft.amendedReturn })}
            {renderPartRow({ itemNo: '53', label: 'Other Tax Credits/Payments', value: draft.otherTaxCredits, onChange: v => updateDraft('otherTaxCredits', v) })}
            {renderPartRow({
              itemNo: '55',
              label: (
                <span>
                  Total Tax Credits / Payments{' '}
                  <button type="button" onClick={() => setCurrentPage(1)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>
                    (To Part II, Item 15)
                  </button>
                </span>
              ),
              value: totals.totalTaxCredits,
              disabled: true,
              bold: true,
            })}
          </>
        )}
        {renderBottomEBirControls()}
      </div>,
    ];
  };

  const rendererCtx: FormRendererContext = {
    formId,
    meta,
    year,
    month,
    quarter,
    draft,
    totals,
    fieldsLocked,
    updateDraft,
    getExtraNum,
    getExtraStr,
    setExtra,
    setCurrentPage,
    renderBottomControls: () => renderBottomEBirControls(),
    renderJuratAndPayment: (_partTitle: string, _startItemNo: number, includePayment = true) =>
      includePayment ? (
        renderJuratSignatoryAndPaymentFooter({
          showOverpaymentRow: formId.startsWith('170') && !formId.endsWith('Q'),
          includeCarryOverOption: true,
        })
      ) : (
        <div style={{ backgroundColor: '#ffffff', borderBottom: CELL_BORDER }}>
          <div style={{ padding: '5px 8px', fontSize: '9.6px', lineHeight: 1.28, textAlign: 'justify', borderBottom: CELL_BORDER }}>
            &nbsp;&nbsp;&nbsp;&nbsp;I/We declare under the penalties of perjury that this return, and all its attachments, have been made in good faith, verified by me/us, and to the best of my/our knowledge and belief, is true and correct pursuant to the provisions of the National Internal Revenue Code, as amended, and the regulations issued under authority thereof. Further, I give my consent to the processing of my information as contemplated under the *Data Privacy Act of 2012 (R.A. No. 10173) for legitimate and lawful purposes.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
            <div style={{ borderRight: CELL_BORDER }}>
              <div style={{ height: '34px', padding: '3px 6px', fontSize: '10px' }}>For Individual:</div>
              <div style={{ borderTop: CELL_BORDER, textAlign: 'center', padding: '3px 6px', fontSize: '9.5px' }}>
                Signature over Printed Name of Taxpayer/Authorized Representative/Tax Agent
              </div>
            </div>
            <div>
              <div style={{ height: '34px', padding: '3px 6px', fontSize: '10px' }}>For Non-Individual:</div>
              <div style={{ borderTop: CELL_BORDER, textAlign: 'center', padding: '3px 6px', fontSize: '9.5px' }}>
                Signature over Printed Name of President/Vice President/Authorized Officer or Tax Agent
              </div>
            </div>
          </div>
        </div>
      ),
  };

  const pages = (() => {
    switch (formId) {
      case '2551Q': return render2551QPages();
      case '2550Q': return renderOfficial2550QPages(rendererCtx);
      case '1601-C': return render1601CPages();
      case '0619-E': return render0619EPages();
      case '0619-F': return renderOfficial0619FPages(rendererCtx);
      case '1601-EQ':
      case '1600-VT': return render1601EQOr1600VTPages();
      case '1601-FQ': return renderOfficial1601FQPages(rendererCtx);
      case '1604-C': return renderOfficial1604CPages(rendererCtx);
      case '1604-E': return renderOfficial1604EPages(rendererCtx);
      case '1604-F': return renderOfficial1604FPages(rendererCtx);
      case '0605': return render0605Pages();
      case '1700': return render1700Pages(rendererCtx);
      case '1701Q': return render1701QPages(rendererCtx);
      case '1701A': return render1701APages(rendererCtx);
      case '1701MS': return render1701MSPages(rendererCtx);
      case '1701': return render1701Pages(rendererCtx);
      case '1702Q': return render1702QPages(rendererCtx);
      case '1702RT': return render1702RTPages(rendererCtx);
      case '1702EX': return render1702EXPages(rendererCtx);
      case '1702MX': return render1702MXPages(rendererCtx);
      default: return renderIncomeOr1603Pages();
    }
  })();

  return (
    <div className="rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm">
      {/* Validation Status Banners */}
      {validationErrors.length > 0 && (
        <div className="no-print bg-rose-50 border-b border-rose-300 px-4 py-2.5 text-xs text-rose-900">
          <div className="font-bold flex items-center gap-1.5 mb-1">
            <AlertTriangle className="w-4 h-4 text-rose-600" /> Form Validation Failed — Please check the following:
          </div>
          <ul className="list-disc list-inside space-y-0.5">
            {validationErrors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}
      {validationNotice && validationErrors.length === 0 && (
        <div className="no-print bg-emerald-50 border-b border-emerald-300 px-4 py-2 text-xs text-emerald-900 flex items-center justify-between gap-3">
          <span className="font-bold flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" /> {validationNotice}
          </span>
          {isValidated && canEdit && (
            <button type="button" onClick={handleEditUnlock} className="px-2.5 py-0.5 rounded border border-emerald-400 bg-white hover:bg-emerald-100 font-bold text-emerald-800">
              Unlock to Edit
            </button>
          )}
        </div>
      )}

      {/* Clean BIR Form Sheet Container (no desktop window chrome or flag backdrop) */}
      <div className="bg-slate-100/80 dark:bg-slate-900/60 p-3 sm:p-4 overflow-x-auto">
        <div
          style={{
            width: '850px',
            margin: '0 auto',
            backgroundColor: '#ffffff',
            border: '1px solid #9ca3af',
            boxShadow: '0 2px 10px rgba(0, 0, 0, 0.08)',
            fontFamily: 'Arial, Helvetica, sans-serif',
            color: '#000000',
          }}
        >
          {pages.map((pageContent, idx) => (
            <div
              key={idx}
              ref={el => {
                pageRefs.current[idx] = el;
              }}
              className="ebir-form-page-sheet"
              style={{ display: currentPage === idx + 1 ? 'block' : 'none' }}
            >
              {pageContent}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
