import React, { useState, useMemo } from 'react';
import {
  formatEBirAmount,
  round2,
  type OfficialBirFormMeta,
  type RecreatedFormDraftState,
  type ComputedRecreatedTotals,
} from '../../lib/offlineEBirFormCatalog';
import { OFFICIAL_BIR_PDF417_BARCODES } from './officialBirBarcodes';

export const SILVER_ROW_BG = 'linear-gradient(180deg, #f5f5f5 0%, #dcdcdc 100%)';
export const SILVER_HEADER_BG = 'linear-gradient(180deg, #eeeeee 0%, #cfcfcf 100%)';
export const CELL_BORDER = '1px solid #9a9a9a';

export const INSET_BASE: React.CSSProperties = {
  borderTop: '2px solid #848484',
  borderLeft: '2px solid #848484',
  borderRight: '1px solid #e4e4e4',
  borderBottom: '1px solid #e4e4e4',
  fontFamily: 'Arial, Helvetica, sans-serif',
  fontSize: '11.5px',
  lineHeight: '1.2',
  padding: '2px 5px',
  outline: 'none',
};

export const OFFICIAL_BIR_LOGO_DATA_URI = 'data:image/png;base64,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';

const CODE128_PATTERNS: readonly string[] = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

export function BirSealImg() {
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

export function resolveOfficialPdf417Uri(formId?: string, pageNumber?: number, code?: string): string | undefined {
  if (formId && pageNumber) {
    const direct = OFFICIAL_BIR_PDF417_BARCODES[`${formId}:P${pageNumber}`];
    if (direct) return direct;
  }
  if (code) {
    const m = code.trim().match(/^([A-Z0-9-]+)\s+.*?\bP(\d+)$/i);
    if (m) {
      const rawForm = m[1].toUpperCase();
      const pg = m[2];
      const normalized = rawForm.replace(/^1702-(RT|EX|MX)$/, '1702$1').replace(/^1701-MS$/, '1701MS');
      return OFFICIAL_BIR_PDF417_BARCODES[`${normalized}:P${pg}`] || OFFICIAL_BIR_PDF417_BARCODES[`${rawForm}:P${pg}`];
    }
  }
  return undefined;
}

export function ScannableCode128Barcode({ code, formId, pageNumber }: { code: string; formId?: string; pageNumber?: number }) {
  const { bars, totalModules } = useMemo(() => {
    const clean = Array.from(String(code || '')).map(ch => {
      const cp = ch.charCodeAt(0);
      return cp >= 32 && cp <= 126 ? ch : ' ';
    }).join('');
    const codes: number[] = [104];
    let checksum = 104;
    for (let i = 0; i < clean.length; i++) {
      const val = clean.charCodeAt(i) - 32;
      codes.push(val);
      checksum += val * (i + 1);
    }
    codes.push(checksum % 103);
    codes.push(106);
    const out: Array<{ x: number; w: number }> = [];
    let x = 10;
    for (const c of codes) {
      const pat = CODE128_PATTERNS[c] || '';
      for (let i = 0; i < pat.length; i++) {
        const w = pat.charCodeAt(i) - 48;
        if (i % 2 === 0) out.push({ x, w });
        x += w;
      }
    }
    return { bars: out, totalModules: x + 10 };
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

export function FormMoneyInput({
  value,
  onChange,
  disabled = false,
  width = '100%',
  bold = false,
  wholePeso = false,
}: {
  value: number;
  onChange?: (next: number) => void;
  disabled?: boolean;
  width?: string | number;
  bold?: boolean;
  wholePeso?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [raw, setRaw] = useState('');
  const fmt = (n: number) => wholePeso
    ? Math.round(Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })
    : formatEBirAmount(n);
  const displayValue = focused ? raw : fmt(value);
  return (
    <input
      type="text"
      inputMode="decimal"
      disabled={disabled}
      value={displayValue}
      onFocus={() => {
        if (disabled) return;
        setFocused(true);
        setRaw(value === 0 ? '' : String(wholePeso ? Math.round(value) : round2(value)));
      }}
      onChange={e => {
        const txt = e.target.value;
        setRaw(txt);
        if (onChange) {
          const cleaned = txt.replace(/,/g, '').trim();
          const parsed = cleaned === '' || cleaned === '-' ? 0 : Number(cleaned);
          if (Number.isFinite(parsed)) onChange(wholePeso ? Math.round(parsed) : round2(parsed));
        }
      }}
      onBlur={() => setFocused(false)}
      style={{
        ...INSET_BASE,
        width,
        height: '21px',
        textAlign: 'right',
        backgroundColor: disabled ? '#dcdcdc' : '#ffffff',
        color: '#000000',
        fontWeight: bold ? 700 : 400,
      }}
    />
  );
}

export function FormTextInput({
  value,
  onChange,
  disabled = false,
  width = '100%',
  align = 'left',
  maxLength,
  placeholder,
}: {
  value: string;
  onChange?: (next: string) => void;
  disabled?: boolean;
  width?: string | number;
  align?: 'left' | 'center' | 'right';
  maxLength?: number;
  placeholder?: string;
}) {
  return (
    <input
      type="text"
      disabled={disabled}
      maxLength={maxLength}
      placeholder={placeholder}
      value={value}
      onChange={e => onChange?.(e.target.value)}
      style={{
        ...INSET_BASE,
        width,
        height: '21px',
        textAlign: align,
        backgroundColor: disabled ? '#dcdcdc' : '#ffffff',
        color: '#000000',
      }}
    />
  );
}

export function PartBanner({ title, note }: { title: string; note?: string }) {
  return (
    <div
      style={{
        background: SILVER_HEADER_BG,
        borderTop: '2px solid #555555',
        borderBottom: CELL_BORDER,
        padding: '3px 10px',
        textAlign: 'center',
        fontWeight: 700,
        fontSize: '12px',
        color: '#000000',
        position: 'relative',
      }}
    >
      <span>{title}</span>
      {note && <span style={{ position: 'absolute', right: '8px', fontSize: '9.5px', fontWeight: 400 }}>{note}</span>}
    </div>
  );
}

export function SubBanner({ title }: { title: string }) {
  return (
    <div
      style={{
        background: '#e4e4e4',
        borderBottom: CELL_BORDER,
        padding: '3px 8px',
        fontWeight: 700,
        fontSize: '11px',
        color: '#000000',
      }}
    >
      {title}
    </div>
  );
}

export function OfficialPageHeader({ meta, pageNumber }: { meta: OfficialBirFormMeta; pageNumber: number }) {
  return (
    <div>
      {pageNumber === 1 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '150px 1fr 150px',
            alignItems: 'center',
            backgroundColor: '#ffffff',
            padding: '5px 10px 4px 10px',
          }}
        >
          <div style={{ display: 'flex', gap: '16px', fontSize: '10px', lineHeight: 1.15, color: '#000' }}>
            <div><div>For BIR</div><div>Use Only</div></div>
            <div><div>BCS/</div><div>Item:</div></div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
            <BirSealImg />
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
        <div style={{ borderRight: CELL_BORDER, padding: '5px 6px', textAlign: 'center', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <div style={{ fontSize: '10px' }}>BIR Form No.</div>
          <div style={{ fontSize: meta.displayFormNo.length > 5 ? '23px' : '28px', fontWeight: 900, lineHeight: 1.05, letterSpacing: '-0.5px' }}>
            {meta.displayFormNo}
          </div>
          <div style={{ fontSize: '9.5px', marginTop: '2px' }}>{meta.edition}</div>
          <div style={{ fontSize: '10px', fontWeight: 700 }}>Page {pageNumber}</div>
        </div>
        <div style={{ padding: '6px 10px', textAlign: 'center', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <div style={{ fontSize: '19px', fontWeight: 800, lineHeight: 1.12 }}>{meta.title}</div>
          {meta.subtitle && (
            <div style={{ fontSize: meta.subtitle.length > 85 ? '9.5px' : '11.5px', fontWeight: 700, lineHeight: 1.2, marginTop: '2px' }}>
              {meta.subtitle}
            </div>
          )}
          {pageNumber === 1 && (
            <div style={{ fontSize: '9px', marginTop: '4px', lineHeight: 1.25 }}>
              Enter all required information in CAPITAL LETTERS using BLACK ink. Mark all applicable boxes with an &ldquo;X&rdquo;.
            </div>
          )}
        </div>
        <div style={{ borderLeft: CELL_BORDER, padding: '4px 6px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <ScannableCode128Barcode code={`${meta.barcodeCode || meta.id} P${pageNumber}`} formId={meta.id} pageNumber={pageNumber} />
        </div>
      </div>
    </div>
  );
}

export function PageRepeatStrip({ draft, label = "Taxpayer's Last Name (if Individual) / Registered Name (if Non-Individual)" }: { draft: RecreatedFormDraftState; label?: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '290px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div style={{ fontSize: '10px', marginBottom: '2px' }}>TIN</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
          <FormTextInput value={draft.tin1} disabled width={42} align="center" />
          <span>-</span>
          <FormTextInput value={draft.tin2} disabled width={42} align="center" />
          <span>-</span>
          <FormTextInput value={draft.tin3} disabled width={42} align="center" />
          <span>-</span>
          <FormTextInput value={draft.branchCode} disabled width={62} align="center" />
        </div>
      </div>
      <div style={{ padding: '4px 8px' }}>
        <div style={{ fontSize: '10px', marginBottom: '2px' }}>{label}</div>
        <FormTextInput value={draft.taxpayerName} disabled width="98%" />
      </div>
    </div>
  );
}

export function SingleMoneyRow({
  itemNo,
  label,
  value,
  onChange,
  disabled = false,
  bold = false,
  indent = false,
  wholePeso = false,
  specifyValue,
  onChangeSpecify,
  fieldsLocked = false,
}: {
  itemNo: string;
  label: React.ReactNode;
  value: number;
  onChange?: (v: number) => void;
  disabled?: boolean;
  bold?: boolean;
  indent?: boolean;
  wholePeso?: boolean;
  specifyValue?: string;
  onChangeSpecify?: (v: string) => void;
  fieldsLocked?: boolean;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
      <div style={{ padding: indent ? '2px 8px 2px 26px' : '2px 8px', fontSize: '10.5px', fontWeight: bold ? 700 : 400, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <strong style={{ minWidth: '24px' }}>{itemNo}</strong>
        <span>{label}</span>
        {onChangeSpecify && (
          <FormTextInput value={specifyValue || ''} onChange={onChangeSpecify} disabled={fieldsLocked} width={180} />
        )}
      </div>
      <div style={{ borderLeft: CELL_BORDER, padding: '2px 6px' }}>
        <FormMoneyInput value={value} onChange={onChange} disabled={disabled || fieldsLocked} bold={bold} wholePeso={wholePeso} />
      </div>
    </div>
  );
}

export function DualMoneyRow({
  itemNo,
  label,
  valA,
  onChangeA,
  disabledA = false,
  valB,
  onChangeB,
  disabledB = false,
  bold = false,
  indent = false,
  wholePeso = false,
  fieldsLocked = false,
  specifyValue,
  onChangeSpecify,
}: {
  itemNo: string;
  label: React.ReactNode;
  valA?: number;
  onChangeA?: (v: number) => void;
  disabledA?: boolean;
  valB?: number;
  onChangeB?: (v: number) => void;
  disabledB?: boolean;
  bold?: boolean;
  indent?: boolean;
  wholePeso?: boolean;
  fieldsLocked?: boolean;
  specifyValue?: string;
  onChangeSpecify?: (v: string) => void;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 165px 165px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
      <div style={{ padding: indent ? '2px 8px 2px 24px' : '2px 8px', fontSize: '10.5px', fontWeight: bold ? 700 : 400, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <strong style={{ minWidth: '24px' }}>{itemNo}</strong>
        <span>{label}</span>
        {onChangeSpecify && (
          <FormTextInput value={specifyValue || ''} onChange={onChangeSpecify} disabled={fieldsLocked} width={150} />
        )}
      </div>
      <div style={{ borderLeft: CELL_BORDER, padding: '2px 5px' }}>
        {valA !== undefined ? (
          <FormMoneyInput value={valA} onChange={onChangeA} disabled={disabledA || fieldsLocked} bold={bold} wholePeso={wholePeso} />
        ) : <div style={{ height: '21px' }} />}
      </div>
      <div style={{ borderLeft: CELL_BORDER, padding: '2px 5px' }}>
        {valB !== undefined ? (
          <FormMoneyInput value={valB} onChange={onChangeB} disabled={disabledB || fieldsLocked} bold={bold} wholePeso={wholePeso} />
        ) : <div style={{ height: '21px' }} />}
      </div>
    </div>
  );
}

export function QuadMoneyRow({
  itemNo,
  label,
  vals,
  onChange,
  disabledCols = [false, false, false, true],
  bold = false,
  wholePeso = true,
  fieldsLocked = false,
}: {
  itemNo: string;
  label: React.ReactNode;
  vals: [number, number, number, number];
  onChange?: (colIdx: 0 | 1 | 2, v: number) => void;
  disabledCols?: [boolean, boolean, boolean, boolean];
  bold?: boolean;
  wholePeso?: boolean;
  fieldsLocked?: boolean;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 112px 112px 112px 112px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
      <div style={{ padding: '2px 6px', fontSize: '10px', fontWeight: bold ? 700 : 400 }}>
        <strong style={{ marginRight: '5px' }}>{itemNo}</strong>{label}
      </div>
      {([0, 1, 2, 3] as const).map(c => (
        <div key={c} style={{ borderLeft: CELL_BORDER, padding: '2px 4px' }}>
          <FormMoneyInput
            value={vals[c]}
            onChange={c < 3 && onChange ? v => onChange(c as 0 | 1 | 2, v) : undefined}
            disabled={disabledCols[c] || fieldsLocked}
            bold={bold || c === 3}
            wholePeso={wholePeso}
          />
        </div>
      ))}
    </div>
  );
}

/** TRAIN Law (RA 10963) 2023+ Graduated Individual Income Tax Rate Table (effective Jan 1, 2023 onwards). */
export function computeGraduatedTax2023(taxableIncome: number): number {
  const x = Math.max(0, Number(taxableIncome) || 0);
  if (x <= 250000) return 0;
  if (x <= 400000) return round2((x - 250000) * 0.15);
  if (x <= 800000) return round2(22500 + (x - 400000) * 0.20);
  if (x <= 2000000) return round2(102500 + (x - 800000) * 0.25);
  if (x <= 8000000) return round2(402500 + (x - 2000000) * 0.30);
  return round2(2202500 + (x - 8000000) * 0.35);
}

export interface FormRendererContext {
  formId: string;
  meta: OfficialBirFormMeta;
  year: number;
  month: number;
  quarter: number;
  draft: RecreatedFormDraftState;
  totals: ComputedRecreatedTotals;
  fieldsLocked: boolean;
  updateDraft: <K extends keyof RecreatedFormDraftState>(key: K, value: RecreatedFormDraftState[K]) => void;
  getExtraNum: (key: string, fallback?: number) => number;
  getExtraStr: (key: string, fallback?: string) => string;
  setExtra: (key: string, value: string | number) => void;
  setCurrentPage: (page: number) => void;
  renderBottomControls: () => React.ReactNode;
  renderJuratAndPayment: (partTitle: string, startItemNo: number, includePayment?: boolean) => React.ReactNode;
}
