import React from 'react';
import { round2 } from '../../lib/offlineEBirFormCatalog';
import {
  SILVER_ROW_BG,
  SILVER_HEADER_BG,
  CELL_BORDER,
  FormMoneyInput,
  FormTextInput,
  OfficialPageHeader,
  PageRepeatStrip,
  PartBanner,
  SubBanner,
  SingleMoneyRow,
  DualMoneyRow,
  computeGraduatedTax2023,
  type FormRendererContext,
} from './birFormPrimitives';

function DualHeader({ colA = 'A) Taxpayer / Filer', colB = 'B) Spouse' }: { colA?: string; colB?: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 165px 165px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '10px', textAlign: 'center' }}>
      <div style={{ padding: '3px 8px', textAlign: 'left' }}>Particulars</div>
      <div style={{ borderLeft: CELL_BORDER, padding: '3px 4px' }}>{colA}</div>
      <div style={{ borderLeft: CELL_BORDER, padding: '3px 4px' }}>{colB}</div>
    </div>
  );
}

function TaxpayerHeaderRow(ctx: FormRendererContext, opts: { showQuarter?: boolean; isAnnual?: boolean; prefix: string }) {
  const { draft, fieldsLocked, updateDraft, year, quarter, getExtraStr, setExtra } = ctx;
  const p = opts.prefix;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: opts.showQuarter ? '130px 165px 125px 125px 1fr' : '150px 135px 140px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div><strong>1</strong> For the Year (YYYY)</div>
        <FormTextInput value={String(year)} disabled width={72} align="center" />
      </div>
      {opts.showQuarter && (
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>2</strong> Quarter</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            {[1, 2, 3].map(q => (
              <label key={q}><input type="radio" checked={quarter === q} disabled /> {q === 1 ? '1st' : q === 2 ? '2nd' : '3rd'}</label>
            ))}
          </div>
        </div>
      )}
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div><strong>{opts.showQuarter ? '3' : '2'}</strong> Amended Return?</div>
        <div style={{ display: 'flex', gap: '10px', marginTop: '2px' }}>
          <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
          <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
        </div>
      </div>
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div><strong>{opts.showQuarter ? '4' : '3'}</strong> Short Period Return?</div>
        <div style={{ display: 'flex', gap: '10px', marginTop: '2px' }}>
          <label><input type="radio" checked={getExtraStr(`${p}_short`) === 'yes'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_short`, 'yes')} /> Yes</label>
          <label><input type="radio" checked={getExtraStr(`${p}_short`, 'no') !== 'yes'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_short`, 'no')} /> No</label>
        </div>
      </div>
      <div style={{ padding: '4px 8px' }}>
        <div><strong>{opts.showQuarter ? '4A' : '4'}</strong> Alphanumeric Tax Code (ATC)</div>
        <FormTextInput value={getExtraStr(`${p}_atc`, draft.atcRows[0]?.atcCode || 'II012')} onChange={v => setExtra(`${p}_atc`, v)} disabled={fieldsLocked} width={110} />
      </div>
    </div>
  );
}

function IndividualBackgroundBlock(
  ctx: FormRendererContext,
  opts: { prefix: string; startItem: number; showRateOption?: boolean; showDeduction?: boolean; showMicroOptions?: boolean; showForeignCredit?: boolean }
) {
  const { draft, fieldsLocked, updateDraft, getExtraStr, setExtra } = ctx;
  const p = opts.prefix;
  let n = opts.startItem;
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: '295px 120px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Taxpayer Identification Number (TIN)</div>
          <div style={{ display: 'flex', gap: '3px', alignItems: 'center', marginTop: '2px' }}>
            <FormTextInput value={draft.tin1} onChange={v => updateDraft('tin1', v)} disabled={fieldsLocked} width={42} align="center" />-
            <FormTextInput value={draft.tin2} onChange={v => updateDraft('tin2', v)} disabled={fieldsLocked} width={42} align="center" />-
            <FormTextInput value={draft.tin3} onChange={v => updateDraft('tin3', v)} disabled={fieldsLocked} width={42} align="center" />-
            <FormTextInput value={draft.branchCode} onChange={v => updateDraft('branchCode', v)} disabled={fieldsLocked} width={58} align="center" />
          </div>
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> RDO Code</div>
          <FormTextInput value={draft.rdoCode} onChange={v => updateDraft('rdoCode', v)} disabled={fieldsLocked} width={65} align="center" />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>{n++}</strong> Taxpayer Type</div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '2px' }}>
            {['Single Proprietor', 'Professional', 'Estate', 'Trust', 'Compensation Earner'].map(tt => (
              <label key={tt}><input type="radio" checked={getExtraStr(`${p}_ttype`, 'Single Proprietor') === tt} disabled={fieldsLocked} onChange={() => setExtra(`${p}_ttype`, tt)} /> {tt}</label>
            ))}
          </div>
        </div>
      </div>

      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontSize: '10px' }}>
        <div><strong>{n++}</strong> Taxpayer&apos;s Name (Last Name, First Name, Middle Name)</div>
        <FormTextInput value={draft.taxpayerName} onChange={v => updateDraft('taxpayerName', v)} disabled={fieldsLocked} width="99%" />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Registered Address</div>
          <FormTextInput value={draft.registeredAddress} onChange={v => updateDraft('registeredAddress', v)} disabled={fieldsLocked} width="99%" />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>{n++}</strong> ZIP Code</div>
          <FormTextInput value={draft.zipCode} onChange={v => updateDraft('zipCode', v)} disabled={fieldsLocked} width={74} align="center" />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '155px 1fr 160px 130px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Date of Birth (MM/DD/YYYY)</div>
          <FormTextInput value={getExtraStr(`${p}_dob`)} onChange={v => setExtra(`${p}_dob`, v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Email Address</div>
          <FormTextInput value={draft.emailAddress} onChange={v => updateDraft('emailAddress', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Citizenship</div>
          <FormTextInput value={getExtraStr(`${p}_cit`, 'FILIPINO')} onChange={v => setExtra(`${p}_cit`, v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>{n++}</strong> Civil Status</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            {['Single', 'Married'].map(cs => (
              <label key={cs}><input type="radio" checked={getExtraStr(`${p}_civil`, 'Single') === cs} disabled={fieldsLocked} onChange={() => setExtra(`${p}_civil`, cs)} /> {cs}</label>
            ))}
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '185px 180px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Contact Number</div>
          <FormTextInput value={draft.contactNumber} onChange={v => updateDraft('contactNumber', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Filing Status (if married)</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            <label><input type="radio" checked={getExtraStr(`${p}_fstat`, 'Separate') === 'Joint'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_fstat`, 'Joint')} /> Joint</label>
            <label><input type="radio" checked={getExtraStr(`${p}_fstat`, 'Separate') !== 'Joint'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_fstat`, 'Separate')} /> Separate</label>
          </div>
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>{n++}</strong> Claiming Foreign Tax Credits?</div>
          <div style={{ display: 'flex', gap: '12px', marginTop: '2px' }}>
            <label><input type="radio" checked={getExtraStr(`${p}_ftc`) === 'yes'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_ftc`, 'yes')} /> Yes</label>
            <label><input type="radio" checked={getExtraStr(`${p}_ftc`, 'no') !== 'yes'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_ftc`, 'no')} /> No</label>
          </div>
        </div>
      </div>

      {(opts.showRateOption || opts.showDeduction || opts.showMicroOptions) && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
          <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
            <div><strong>{n++}</strong> Income Tax Rate</div>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '2px' }}>
              <label>
                <input type="radio" checked={draft.individualRateOption !== '8_percent'} disabled={fieldsLocked} onChange={() => updateDraft('individualRateOption', 'graduated')} /> Graduated Rates
              </label>
              <label>
                <input type="radio" checked={draft.individualRateOption === '8_percent'} disabled={fieldsLocked} onChange={() => updateDraft('individualRateOption', '8_percent')} /> 8% IT Rate on Gross Sales/Receipts
              </label>
              {opts.showMicroOptions && (
                <>
                  <label><input type="radio" checked={getExtraStr(`${p}_regime`) === 'exempt'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_regime`, 'exempt')} /> Exempt</label>
                  <label><input type="radio" checked={getExtraStr(`${p}_regime`) === 'special'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_regime`, 'special')} /> Special Rate</label>
                </>
              )}
            </div>
          </div>
          <div style={{ padding: '4px 8px' }}>
            <div><strong>{n++}</strong> Method of Deduction (if Graduated Rates)</div>
            <div style={{ display: 'flex', gap: '12px', marginTop: '2px' }}>
              <label>
                <input type="radio" checked={draft.itrDeductionMode === 'itemized'} disabled={fieldsLocked || draft.individualRateOption === '8_percent'} onChange={() => updateDraft('itrDeductionMode', 'itemized')} /> Itemized Deduction [Sec. 34(A)-(J)]
              </label>
              <label>
                <input type="radio" checked={draft.itrDeductionMode === 'osd'} disabled={fieldsLocked || draft.individualRateOption === '8_percent'} onChange={() => updateDraft('itrDeductionMode', 'osd')} /> Optional Standard Deduction (OSD - 40%)
              </label>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function SpouseBackgroundBlock(ctx: FormRendererContext, prefix: string, startItem: number) {
  const { fieldsLocked, getExtraStr, setExtra } = ctx;
  let n = startItem;
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: '280px 110px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Spouse&apos;s TIN</div>
          <FormTextInput value={getExtraStr(`${prefix}_sp_tin`)} onChange={v => setExtra(`${prefix}_sp_tin`, v)} disabled={fieldsLocked} placeholder="000-000-000-00000" />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> RDO Code</div>
          <FormTextInput value={getExtraStr(`${prefix}_sp_rdo`)} onChange={v => setExtra(`${prefix}_sp_rdo`, v)} disabled={fieldsLocked} width={65} align="center" />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>{n++}</strong> Spouse&apos;s Name (Last Name, First Name, Middle Name)</div>
          <FormTextInput value={getExtraStr(`${prefix}_sp_name`)} onChange={v => setExtra(`${prefix}_sp_name`, v)} disabled={fieldsLocked} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 165px 165px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Spouse&apos;s Source of Income / Employer Name</div>
          <FormTextInput value={getExtraStr(`${prefix}_sp_src`)} onChange={v => setExtra(`${prefix}_sp_src`, v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>{n++}</strong> Citizenship</div>
          <FormTextInput value={getExtraStr(`${prefix}_sp_cit`)} onChange={v => setExtra(`${prefix}_sp_cit`, v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>{n++}</strong> Contact Number</div>
          <FormTextInput value={getExtraStr(`${prefix}_sp_phone`)} onChange={v => setExtra(`${prefix}_sp_phone`, v)} disabled={fieldsLocked} />
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 1. BIR FORM 1700 — Annual Income Tax Return (Purely Compensation Income) — 2 Pages
 * ============================================================================ */
export function render1700Pages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;

  // Schedule 1 Employers (4 rows)
  const empRows = [1, 2, 3, 4].map(i => ({
    idx: i,
    tin: getExtraStr(`1700_emp_${i}_tin`),
    name: getExtraStr(`1700_emp_${i}_name`),
    comp: getExtraNum(`1700_emp_${i}_comp`),
    tax: getExtraNum(`1700_emp_${i}_tax`),
    owner: getExtraStr(`1700_emp_${i}_owner`, 'T'),
  }));
  const empCompT = empRows.filter(r => r.owner !== 'S').reduce((s, r) => s + r.comp, 0);
  const empTaxT = empRows.filter(r => r.owner !== 'S').reduce((s, r) => s + r.tax, 0);
  const empCompS = empRows.filter(r => r.owner === 'S').reduce((s, r) => s + r.comp, 0);
  const empTaxS = empRows.filter(r => r.owner === 'S').reduce((s, r) => s + r.tax, 0);

  // Part V.A Graduated
  const grossCompT = getExtraNum('1700_42a', empCompT || (draft.comp14Total || 0));
  const grossCompS = getExtraNum('1700_42b', empCompS);
  const nonTaxT = getExtraNum('1700_43a', round2((draft.comp17ThirteenthMonth || 0) + (draft.comp18DeMinimis || 0) + (draft.comp19MandatoryContrib || 0)));
  const nonTaxS = getExtraNum('1700_43b', 0);
  const taxableCompT = Math.max(0, round2(grossCompT - nonTaxT));
  const taxableCompS = Math.max(0, round2(grossCompS - nonTaxS));
  const taxDueGradT = computeGraduatedTax2023(taxableCompT);
  const taxDueGradS = computeGraduatedTax2023(taxableCompS);

  // Part V.B 25% NRANETB
  const nraGrossT = getExtraNum('1700_48a');
  const nraGrossS = getExtraNum('1700_48b');
  const nraTaxT = round2(nraGrossT * 0.25);
  const nraTaxS = round2(nraGrossS * 0.25);

  const totalTaxDueT = round2(taxDueGradT + nraTaxT);
  const totalTaxDueS = round2(taxDueGradS + nraTaxS);

  // Part V.C Tax Credits
  const c54a = getExtraNum('1700_54a', empTaxT || (draft.comp25TaxWithheld || 0));
  const c54b = getExtraNum('1700_54b', empTaxS);
  const c55a = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const c55b = draft.amendedReturn ? getExtraNum('1700_55b') : 0;
  const c56a = getExtraNum('1700_56a');
  const c56b = getExtraNum('1700_56b');
  const c57a = getExtraNum('1700_57a', draft.otherTaxCredits);
  const c57b = getExtraNum('1700_57b');
  const totalCredT = round2(c54a + c55a + c56a + c57a);
  const totalCredS = round2(c54b + c55b + c56b + c57b);

  const payableT = round2(totalTaxDueT - totalCredT);
  const payableS = round2(totalTaxDueS - totalCredS);
  const penT = round2(draft.surcharge + draft.interest + draft.compromise);
  const penS = round2(getExtraNum('1700_sur_s') + getExtraNum('1700_int_s') + getExtraNum('1700_comp_s'));
  const totPayT = round2(payableT + penT);
  const totPayS = round2(payableS + penS);
  const aggregatePayable = round2(totPayT + totPayS);

  return [
    <div key="1700-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {TaxpayerHeaderRow(ctx, { isAnnual: true, prefix: '1700' })}
      <PartBanner title="Part I - Background Information on Taxpayer/Filer" />
      {IndividualBackgroundBlock(ctx, { prefix: '1700', startItem: 5 })}

      <PartBanner title="Part II - Background Information on Spouse" />
      {SpouseBackgroundBlock(ctx, '1700', 18)}

      <PartBanner title="Part III - Total Tax Payable" note="(DO NOT enter Centavos; 49 Centavos or Less drop down; 50 or more round up)" />
      <DualHeader />
      <DualMoneyRow itemNo="26" label={<>Tax Due <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part V.A Item 47 / Part V.B Item 53)</button></>} valA={totalTaxDueT} disabledA valB={totalTaxDueS} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="27" label={<>Less: Total Tax Credits/Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part V.C Item 59)</button></>} valA={totalCredT} disabledA valB={totalCredS} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="28" label="Tax Payable/(Overpayment) (Item 26 Less Item 27)" valA={payableT} disabledA valB={payableS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="29" label="Add: Penalties — Surcharge" valA={draft.surcharge} onChangeA={v => updateDraft('surcharge', v)} valB={getExtraNum('1700_sur_s')} onChangeB={v => setExtra('1700_sur_s', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="30" label="Interest" valA={draft.interest} onChangeA={v => updateDraft('interest', v)} valB={getExtraNum('1700_int_s')} onChangeB={v => setExtra('1700_int_s', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="31" label="Compromise" valA={draft.compromise} onChangeA={v => updateDraft('compromise', v)} valB={getExtraNum('1700_comp_s')} onChangeB={v => setExtra('1700_comp_s', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="32" label="Total Penalties (Sum of Items 29 to 31)" valA={penT} disabledA valB={penS} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="33" label="TOTAL AMOUNT PAYABLE/(Overpayment) (Sum of Items 28 and 32)" valA={totPayT} disabledA valB={totPayS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="36" label="AGGREGATE AMOUNT PAYABLE/(Overpayment) (Sum of Item 33A and 33B)" value={aggregatePayable} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part IV - Details of Payment', 38, true)}
      {renderBottomControls()}
    </div>,

    <div key="1700-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Part V - Computation of Tax" />
      <SubBanner title="V.A - For Graduated Income Tax Rate (Citizens, Resident Aliens & NRAs Engaged in Trade/Business)" />
      <DualHeader />
      <DualMoneyRow itemNo="42" label="Gross Compensation Income (From Part VI Schedule 1, Item 5A/5B)" valA={grossCompT} onChangeA={v => setExtra('1700_42a', v)} valB={grossCompS} onChangeB={v => setExtra('1700_42b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="43" label="Less: Non-Taxable / Exempt Compensation (13th Month up to P90,000, SSS/PhilHealth/Pag-IBIG, De Minimis)" valA={nonTaxT} onChangeA={v => setExtra('1700_43a', v)} valB={nonTaxS} onChangeB={v => setExtra('1700_43b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="44" label="Gross Taxable Compensation Income (Item 42 Less Item 43)" valA={taxableCompT} disabledA valB={taxableCompS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="47" label="Tax Due (Based on TRAIN 2023+ Graduated Rate Table) (To Part III, Item 26)" valA={taxDueGradT} disabledA valB={taxDueGradS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="V.B - For Non-Resident Alien Not Engaged in Trade or Business (25% Flat Tax Rate)" />
      <DualMoneyRow itemNo="48" label="Gross Compensation Income Subject to 25% Final Tax" valA={nraGrossT} onChangeA={v => setExtra('1700_48a', v)} valB={nraGrossS} onChangeB={v => setExtra('1700_48b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="53" label="Tax Due (25% of Item 48) (To Part III, Item 26)" valA={nraTaxT} disabledA valB={nraTaxS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="V.C - Tax Credits / Payments" />
      <DualMoneyRow itemNo="54" label="Tax Withheld per BIR Form No. 2316 (From Part VI Schedule 1)" valA={c54a} onChangeA={v => setExtra('1700_54a', v)} valB={c54b} onChangeB={v => setExtra('1700_54b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="55" label="Tax Paid in Return Previously Filed, if this is an Amended Return" valA={c55a} onChangeA={v => updateDraft('taxPaidInPrevReturn', v)} disabledA={!draft.amendedReturn} valB={c55b} onChangeB={v => setExtra('1700_55b', v)} disabledB={!draft.amendedReturn} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="56" label="Foreign Tax Credits, if applicable" valA={c56a} onChangeA={v => setExtra('1700_56a', v)} valB={c56b} onChangeB={v => setExtra('1700_56b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="57" label="Other Tax Credits / Payments" valA={c57a} onChangeA={v => setExtra('1700_57a', v)} valB={c57b} onChangeB={v => setExtra('1700_57b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="59" label="Total Tax Credits / Payments (Sum of Items 54 to 57) (To Part III, Item 27)" valA={totalCredT} disabledA valB={totalCredS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part VI - Schedule 1: Gross Compensation Income and Tax Withheld (per BIR Form No. 2316)" />
      <div style={{ display: 'grid', gridTemplateColumns: '62px 150px 1fr 145px 145px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '9.5px', textAlign: 'center' }}>
        <div style={{ borderRight: CELL_BORDER, padding: '3px' }}>T / S</div>
        <div style={{ borderRight: CELL_BORDER, padding: '3px' }}>Employer&apos;s TIN</div>
        <div style={{ borderRight: CELL_BORDER, padding: '3px' }}>Name of Employer</div>
        <div style={{ borderRight: CELL_BORDER, padding: '3px' }}>Gross Compensation</div>
        <div style={{ padding: '3px' }}>Tax Withheld (2316)</div>
      </div>
      {empRows.map(r => (
        <div key={r.idx} style={{ display: 'grid', gridTemplateColumns: '62px 150px 1fr 145px 145px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ borderRight: CELL_BORDER, padding: '2px 4px', textAlign: 'center' }}>
            <select value={r.owner} disabled={fieldsLocked} onChange={e => setExtra(`1700_emp_${r.idx}_owner`, e.target.value)} style={{ fontSize: '10px', height: '21px' }}>
              <option value="T">T</option>
              <option value="S">S</option>
            </select>
          </div>
          <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}><FormTextInput value={r.tin} onChange={v => setExtra(`1700_emp_${r.idx}_tin`, v)} disabled={fieldsLocked} /></div>
          <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}><FormTextInput value={r.name} onChange={v => setExtra(`1700_emp_${r.idx}_name`, v)} disabled={fieldsLocked} /></div>
          <div style={{ borderRight: CELL_BORDER, padding: '2px 4px' }}><FormMoneyInput value={r.comp} onChange={v => setExtra(`1700_emp_${r.idx}_comp`, v)} disabled={fieldsLocked} wholePeso /></div>
          <div style={{ padding: '2px 4px' }}><FormMoneyInput value={r.tax} onChange={v => setExtra(`1700_emp_${r.idx}_tax`, v)} disabled={fieldsLocked} wholePeso /></div>
        </div>
      ))}
      <DualMoneyRow itemNo="5A/5B" label="Total Gross Compensation (Col A: Taxpayer | Col B: Spouse)" valA={empCompT} disabledA valB={empCompS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 2. BIR FORM 1701Q — Quarterly Income Tax Return (Individual) — 2 Pages
 * ============================================================================ */
export function render1701QPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;
  const is8Pct = draft.individualRateOption === '8_percent';

  // Schedule I — Graduated
  const s36a = draft.itrSalesReceipts;
  const s36b = getExtraNum('1701q_36b');
  const s37a = draft.itrCostOfSalesServices;
  const s37b = getExtraNum('1701q_37b');
  const s38a = Math.max(0, round2(s36a - s37a));
  const s38b = Math.max(0, round2(s36b - s37b));
  const s39a = draft.itrDeductionMode === 'osd' ? round2(s36a * 0.4) : draft.itrOrdinaryItemizedDeductions;
  const s39b = getExtraNum('1701q_39b');
  const s40a = round2(s38a - s39a);
  const s40b = round2(s38b - s39b);
  const s41a = draft.itrOtherTaxableIncome;
  const s41b = getExtraNum('1701q_41b');
  const s42a = Math.max(0, round2(s40a + s41a));
  const s42b = Math.max(0, round2(s40b + s41b));
  const s43a = getExtraNum('1701q_43a'); // Taxable income previous quarter(s)
  const s43b = getExtraNum('1701q_43b');
  const s44a = round2(s42a + s43a);
  const s44b = round2(s42b + s43b);
  const s45a = is8Pct ? 0 : computeGraduatedTax2023(s44a);
  const s45b = is8Pct ? 0 : computeGraduatedTax2023(s44b);

  // Schedule II — 8% Flat
  const s47a = is8Pct ? draft.itrSalesReceipts : 0;
  const s47b = getExtraNum('1701q_47b');
  const s48a = is8Pct ? draft.itrOtherTaxableIncome : 0;
  const s48b = getExtraNum('1701q_48b');
  const s49a = round2(s47a + s48a);
  const s49b = round2(s47b + s48b);
  const s50a = getExtraNum('1701q_50a'); // Cumulative sales prev quarters
  const s50b = getExtraNum('1701q_50b');
  const s51a = round2(s49a + s50a);
  const s51b = round2(s49b + s50b);
  const s52a = is8Pct ? draft.itrLess250k8Percent : 0;
  const s52b = getExtraNum('1701q_52b');
  const s53a = Math.max(0, round2(s51a - s52a));
  const s53b = Math.max(0, round2(s51b - s52b));
  const s54a = is8Pct ? round2(s53a * 0.08) : 0;
  const s54b = round2(s53b * 0.08);

  const taxDueA = is8Pct ? s54a : s45a;
  const taxDueB = is8Pct ? s54b : s45b;

  // Schedule III — Tax Credits
  const c55a = draft.itrPriorYearExcessCredits;
  const c55b = getExtraNum('1701q_55b');
  const c56a = draft.itrPriorQuartersTaxPaid;
  const c56b = getExtraNum('1701q_56b');
  const c57a = getExtraNum('1701q_57a');
  const c57b = getExtraNum('1701q_57b');
  const c58a = draft.creditableTaxWithheld2307;
  const c58b = getExtraNum('1701q_58b');
  const c59a = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const c59b = draft.amendedReturn ? getExtraNum('1701q_59b') : 0;
  const c61a = draft.otherTaxCredits;
  const c61b = getExtraNum('1701q_61b');
  const totCredA = round2(c55a + c56a + c57a + c58a + c59a + c61a);
  const totCredB = round2(c55b + c56b + c57b + c58b + c59b + c61b);

  const netPayA = round2(taxDueA - totCredA);
  const netPayB = round2(taxDueB - totCredB);
  const penA = round2(draft.surcharge + draft.interest + draft.compromise);
  const penB = round2(getExtraNum('1701q_sur_b') + getExtraNum('1701q_int_b') + getExtraNum('1701q_comp_b'));
  const totPayA = round2(netPayA + penA);
  const totPayB = round2(netPayB + penB);

  return [
    <div key="1701q-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {TaxpayerHeaderRow(ctx, { showQuarter: true, prefix: '1701q' })}
      <PartBanner title="Part I - Background Information on Taxpayer/Filer" />
      {IndividualBackgroundBlock(ctx, { prefix: '1701q', startItem: 5, showRateOption: true, showDeduction: true })}

      <PartBanner title="Part II - Background Information on Spouse" />
      {SpouseBackgroundBlock(ctx, '1701q', 17)}

      <PartBanner title="Part III - Total Tax Payable" note="(DO NOT enter Centavos)" />
      <DualHeader />
      <DualMoneyRow itemNo="26" label={<>Tax Due <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Schedule I Item 45 or Schedule II Item 54)</button></>} valA={taxDueA} disabledA valB={taxDueB} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="27" label={<>Less: Total Tax Credits/Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Schedule III Item 63)</button></>} valA={totCredA} disabledA valB={totCredB} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="28" label="Tax Payable/(Overpayment) (Item 26 Less Item 27)" valA={netPayA} disabledA valB={netPayB} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="29" label="Add: Total Penalties (From Schedule IV Item 68)" valA={penA} disabledA valB={penB} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="30" label="TOTAL AMOUNT PAYABLE/(Overpayment) (Sum of Items 28 and 29)" valA={totPayA} disabledA valB={totPayB} disabledB bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="31" label="AGGREGATE AMOUNT PAYABLE/(Overpayment) (Sum of Item 30A and 30B)" value={round2(totPayA + totPayB)} disabled bold fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part IV - Details of Payment', 32, true)}
      {renderBottomControls()}
    </div>,

    <div key="1701q-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Part V - Computation of Tax" />
      <SubBanner title="Schedule I - For Graduated Income Tax Rate (Items 36 to 46)" />
      <DualHeader />
      <DualMoneyRow itemNo="36" label="Sales/Revenues/Receipts/Fees (net of sales returns, allowances and discounts)" valA={s36a} onChangeA={v => updateDraft('itrSalesReceipts', v)} disabledA={is8Pct} valB={s36b} onChangeB={v => setExtra('1701q_36b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="37" label="Less: Cost of Sales/Services (applicable only if availing Itemized Deductions)" valA={s37a} onChangeA={v => updateDraft('itrCostOfSalesServices', v)} disabledA={is8Pct || draft.itrDeductionMode === 'osd'} valB={s37b} onChangeB={v => setExtra('1701q_37b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="38" label="Gross Income/(Loss) from Operation (Item 36 Less Item 37)" valA={s38a} disabledA valB={s38b} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="39" label="Less: Allowable Deductions (Itemized or 40% OSD)" valA={s39a} onChangeA={v => updateDraft('itrOrdinaryItemizedDeductions', v)} disabledA={is8Pct || draft.itrDeductionMode === 'osd'} valB={s39b} onChangeB={v => setExtra('1701q_39b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="40" label="Net Income/(Loss) This Quarter (Item 38 Less Item 39)" valA={s40a} disabledA valB={s40b} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="41" label="Add: Non-Operating and Other Taxable Income" valA={s41a} onChangeA={v => updateDraft('itrOtherTaxableIncome', v)} disabledA={is8Pct} valB={s41b} onChangeB={v => setExtra('1701q_41b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="42" label="Taxable Income This Quarter (Sum of Items 40 and 41)" valA={s42a} disabledA valB={s42b} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="43" label="Add: Taxable Income Previous Quarter/s" valA={s43a} onChangeA={v => setExtra('1701q_43a', v)} disabledA={is8Pct} valB={s43b} onChangeB={v => setExtra('1701q_43b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="44" label="Total Taxable Income to Date (Sum of Items 42 and 43)" valA={s44a} disabledA valB={s44b} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="45" label="Tax Due (Based on TRAIN 2023+ Graduated Rate Table) (To Part III, Item 26)" valA={s45a} disabledA valB={s45b} disabledB bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule II - For 8% Income Tax Rate (Items 47 to 54)" />
      <DualMoneyRow itemNo="47" label="Sales/Revenues/Receipts/Fees This Quarter (net of returns/discounts)" valA={s47a} onChangeA={v => updateDraft('itrSalesReceipts', v)} disabledA={!is8Pct} valB={s47b} onChangeB={v => setExtra('1701q_47b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="48" label="Add: Non-Operating and Other Taxable Income" valA={s48a} onChangeA={v => updateDraft('itrOtherTaxableIncome', v)} disabledA={!is8Pct} valB={s48b} onChangeB={v => setExtra('1701q_48b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="49" label="Total Income for the Quarter (Sum of Items 47 and 48)" valA={s49a} disabledA valB={s49b} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="50" label="Add: Total Taxable Sales/Receipts Previous Quarter/s" valA={s50a} onChangeA={v => setExtra('1701q_50a', v)} disabledA={!is8Pct} valB={s50b} onChangeB={v => setExtra('1701q_50b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="51" label="Cumulative Taxable Income/Sales/Receipts as of This Quarter (Sum of Items 49 and 50)" valA={s51a} disabledA valB={s51b} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="52" label="Less: Allowable Reduction from Gross Sales/Receipts of Purely Self-Employed (Max P250,000)" valA={s52a} onChangeA={v => updateDraft('itrLess250k8Percent', v)} disabledA={!is8Pct} valB={s52b} onChangeB={v => setExtra('1701q_52b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="53" label="Taxable Income/(Loss) To Date (Item 51 Less Item 52)" valA={s53a} disabledA valB={s53b} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="54" label="Tax Due (8% of Item 53) (To Part III, Item 26)" valA={s54a} disabledA valB={s54b} disabledB bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule III - Tax Credits / Payments (Items 55 to 63)" />
      <DualMoneyRow itemNo="55" label="Prior Year's Excess Credits" valA={c55a} onChangeA={v => updateDraft('itrPriorYearExcessCredits', v)} valB={c55b} onChangeB={v => setExtra('1701q_55b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="56" label="Tax Payment/s for the Previous Quarter/s" valA={c56a} onChangeA={v => updateDraft('itrPriorQuartersTaxPaid', v)} valB={c56b} onChangeB={v => setExtra('1701q_56b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="57" label="Creditable Tax Withheld for the Previous Quarter/s" valA={c57a} onChangeA={v => setExtra('1701q_57a', v)} valB={c57b} onChangeB={v => setExtra('1701q_57b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="58" label="Creditable Tax Withheld per BIR Form No. 2307 for this Quarter" valA={c58a} onChangeA={v => updateDraft('creditableTaxWithheld2307', v)} valB={c58b} onChangeB={v => setExtra('1701q_58b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="59" label="Tax Paid in Return Previously Filed, if this is an Amended Return" valA={c59a} onChangeA={v => updateDraft('taxPaidInPrevReturn', v)} disabledA={!draft.amendedReturn} valB={c59b} onChangeB={v => setExtra('1701q_59b', v)} disabledB={!draft.amendedReturn} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="61" label="Other Tax Credits / Payments" valA={c61a} onChangeA={v => updateDraft('otherTaxCredits', v)} valB={c61b} onChangeB={v => setExtra('1701q_61b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="63" label="Total Tax Credits / Payments (Sum of Items 55 to 61) (To Part III, Item 27)" valA={totCredA} disabledA valB={totCredB} disabledB bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule IV - Penalties (Items 64 to 68)" />
      <DualMoneyRow itemNo="64" label="Surcharge" valA={draft.surcharge} onChangeA={v => updateDraft('surcharge', v)} valB={getExtraNum('1701q_sur_b')} onChangeB={v => setExtra('1701q_sur_b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="65" label="Interest" valA={draft.interest} onChangeA={v => updateDraft('interest', v)} valB={getExtraNum('1701q_int_b')} onChangeB={v => setExtra('1701q_int_b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="66" label="Compromise" valA={draft.compromise} onChangeA={v => updateDraft('compromise', v)} valB={getExtraNum('1701q_comp_b')} onChangeB={v => setExtra('1701q_comp_b', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="68" label="Total Penalties (Sum of Items 64 to 66) (To Part III, Item 29)" valA={penA} disabledA valB={penB} disabledB bold fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 3. BIR FORM 1701A — Annual ITR (Purely Business/Profession, OSD or 8%) — 2 Pages
 * ============================================================================ */
export function render1701APages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;
  const is8Pct = draft.individualRateOption === '8_percent';

  // Part IV.A Graduated OSD
  const s36a = is8Pct ? 0 : draft.itrSalesReceipts;
  const s36b = getExtraNum('1701a_36b');
  const s37a = is8Pct ? 0 : draft.itrSalesReturnsDiscounts;
  const s37b = getExtraNum('1701a_37b');
  const s38a = Math.max(0, round2(s36a - s37a));
  const s38b = Math.max(0, round2(s36b - s37b));
  const s39a = is8Pct ? 0 : draft.itrOtherTaxableIncome;
  const s39b = getExtraNum('1701a_39b');
  const s40a = round2(s38a + s39a);
  const s40b = round2(s38b + s39b);
  const s41a = round2(s40a * 0.4); // 40% OSD
  const s41b = round2(s40b * 0.4);
  const s42a = Math.max(0, round2(s40a - s41a));
  const s42b = Math.max(0, round2(s40b - s41b));
  const s46a = is8Pct ? 0 : computeGraduatedTax2023(s42a);
  const s46b = is8Pct ? 0 : computeGraduatedTax2023(s42b);

  // Part IV.B 8% Flat
  const s47a = is8Pct ? draft.itrSalesReceipts : 0;
  const s47b = getExtraNum('1701a_47b');
  const s48a = is8Pct ? draft.itrSalesReturnsDiscounts : 0;
  const s48b = getExtraNum('1701a_48b');
  const s49a = Math.max(0, round2(s47a - s48a));
  const s49b = Math.max(0, round2(s47b - s48b));
  const s50a = is8Pct ? draft.itrOtherTaxableIncome : 0;
  const s50b = getExtraNum('1701a_50b');
  const s51a = round2(s49a + s50a);
  const s51b = round2(s49b + s50b);
  const s52a = is8Pct ? draft.itrLess250k8Percent : 0;
  const s52b = getExtraNum('1701a_52b');
  const s53a = Math.max(0, round2(s51a - s52a));
  const s53b = Math.max(0, round2(s51b - s52b));
  const s56a = is8Pct ? round2(s53a * 0.08) : 0;
  const s56b = round2(s53b * 0.08);

  const taxDueA = is8Pct ? s56a : s46a;
  const taxDueB = is8Pct ? s56b : s46b;

  // Part IV.C Tax Credits
  const c57a = draft.itrPriorYearExcessCredits;
  const c57b = getExtraNum('1701a_57b');
  const c58a = draft.itrPriorQuartersTaxPaid;
  const c58b = getExtraNum('1701a_58b');
  const c59a = getExtraNum('1701a_59a');
  const c59b = getExtraNum('1701a_59b');
  const c60a = draft.creditableTaxWithheld2307;
  const c60b = getExtraNum('1701a_60b');
  const c61a = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const c61b = draft.amendedReturn ? getExtraNum('1701a_61b') : 0;
  const c63a = draft.otherTaxCredits;
  const c63b = getExtraNum('1701a_63b');
  const totCredA = round2(c57a + c58a + c59a + c60a + c61a + c63a);
  const totCredB = round2(c57b + c58b + c59b + c60b + c61b + c63b);

  const netPayA = round2(taxDueA - totCredA);
  const netPayB = round2(taxDueB - totCredB);
  const penA = round2(draft.surcharge + draft.interest + draft.compromise);
  const penB = round2(getExtraNum('1701a_sur_b') + getExtraNum('1701a_int_b') + getExtraNum('1701a_comp_b'));
  const totPayA = round2(netPayA + penA);
  const totPayB = round2(netPayB + penB);

  return [
    <div key="1701a-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {TaxpayerHeaderRow(ctx, { isAnnual: true, prefix: '1701a' })}
      <PartBanner title="Part I - Background Information on Taxpayer/Filer" />
      {IndividualBackgroundBlock(ctx, { prefix: '1701a', startItem: 5, showRateOption: true })}

      <PartBanner title="Part II - Total Tax Payable" note="(DO NOT enter Centavos)" />
      <DualHeader />
      <DualMoneyRow itemNo="20" label={<>Tax Due <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part IV.A Item 46 or Part IV.B Item 56)</button></>} valA={taxDueA} disabledA valB={taxDueB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="21" label={<>Less: Total Tax Credits/Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part IV.C Item 65)</button></>} valA={totCredA} disabledA valB={totCredB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="22" label="Tax Payable/(Overpayment) (Item 20 Less Item 21)" valA={netPayA} disabledA valB={netPayB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="23" label="Less: Portion of Tax Payable Allowed for 2nd Installment (on or before October 15)" valA={getExtraNum('1701a_23a')} onChangeA={v => setExtra('1701a_23a', v)} valB={getExtraNum('1701a_23b')} onChangeB={v => setExtra('1701a_23b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="25" label="Add: Penalties — Surcharge" valA={draft.surcharge} onChangeA={v => updateDraft('surcharge', v)} valB={getExtraNum('1701a_sur_b')} onChangeB={v => setExtra('1701a_sur_b', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="26" label="Interest" valA={draft.interest} onChangeA={v => updateDraft('interest', v)} valB={getExtraNum('1701a_int_b')} onChangeB={v => setExtra('1701a_int_b', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="27" label="Compromise" valA={draft.compromise} onChangeA={v => updateDraft('compromise', v)} valB={getExtraNum('1701a_comp_b')} onChangeB={v => setExtra('1701a_comp_b', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="28" label="Total Penalties (Sum of Items 25 to 27)" valA={penA} disabledA valB={penB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="29" label="TOTAL AMOUNT PAYABLE/(Overpayment)" valA={totPayA} disabledA valB={totPayB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="30" label="AGGREGATE AMOUNT PAYABLE/(Overpayment) (Sum of Item 29A and 29B)" value={round2(totPayA + totPayB)} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 32, true)}
      {renderBottomControls()}
    </div>,

    <div key="1701a-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Part IV - Computation of Income Tax" />
      <SubBanner title="IV.A - For Graduated Income Tax Rate (Optional Standard Deduction — 40% OSD)" />
      <DualHeader />
      <DualMoneyRow itemNo="36" label="Sales/Revenues/Receipts/Fees" valA={s36a} onChangeA={v => updateDraft('itrSalesReceipts', v)} disabledA={is8Pct} valB={s36b} onChangeB={v => setExtra('1701a_36b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="37" label="Less: Sales Returns, Allowances and Discounts" valA={s37a} onChangeA={v => updateDraft('itrSalesReturnsDiscounts', v)} disabledA={is8Pct} valB={s37b} onChangeB={v => setExtra('1701a_37b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="38" label="Net Sales/Revenues/Receipts/Fees (Item 36 Less Item 37)" valA={s38a} disabledA valB={s38b} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="39" label="Add: Other Non-Operating Taxable Income" valA={s39a} onChangeA={v => updateDraft('itrOtherTaxableIncome', v)} disabledA={is8Pct} valB={s39b} onChangeB={v => setExtra('1701a_39b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="40" label="Total Income (Sum of Items 38 and 39)" valA={s40a} disabledA valB={s40b} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="41" label="Less: Allowable Optional Standard Deduction (OSD) (40% of Item 40)" valA={s41a} disabledA valB={s41b} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="42" label="Net Taxable Income/(Loss) (Item 40 Less Item 41)" valA={s42a} disabledA valB={s42b} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="46" label="Tax Due (Based on TRAIN 2023+ Graduated Rate Table) (To Part II, Item 20)" valA={s46a} disabledA valB={s46b} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="IV.B - For 8% Flat Income Tax Rate" />
      <DualMoneyRow itemNo="47" label="Sales/Revenues/Receipts/Fees" valA={s47a} onChangeA={v => updateDraft('itrSalesReceipts', v)} disabledA={!is8Pct} valB={s47b} onChangeB={v => setExtra('1701a_47b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="48" label="Less: Sales Returns, Allowances and Discounts" valA={s48a} onChangeA={v => updateDraft('itrSalesReturnsDiscounts', v)} disabledA={!is8Pct} valB={s48b} onChangeB={v => setExtra('1701a_48b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="49" label="Net Sales/Revenues/Receipts/Fees (Item 47 Less Item 48)" valA={s49a} disabledA valB={s49b} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="50" label="Add: Non-Operating Taxable Income" valA={s50a} onChangeA={v => updateDraft('itrOtherTaxableIncome', v)} disabledA={!is8Pct} valB={s50b} onChangeB={v => setExtra('1701a_50b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="51" label="Total Income (Sum of Items 49 and 50)" valA={s51a} disabledA valB={s51b} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="52" label="Less: Allowable Reduction (Max P250,000)" valA={s52a} onChangeA={v => updateDraft('itrLess250k8Percent', v)} disabledA={!is8Pct} valB={s52b} onChangeB={v => setExtra('1701a_52b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="53" label="Taxable Income (Item 51 Less Item 52)" valA={s53a} disabledA valB={s53b} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="56" label="Tax Due (8% of Item 53) (To Part II, Item 20)" valA={s56a} disabledA valB={s56b} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="IV.C - Tax Credits / Payments (Items 57 to 65)" />
      <DualMoneyRow itemNo="57" label="Prior Year's Excess Credits" valA={c57a} onChangeA={v => updateDraft('itrPriorYearExcessCredits', v)} valB={c57b} onChangeB={v => setExtra('1701a_57b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="58" label="Tax Payments for the First Three (3) Quarters" valA={c58a} onChangeA={v => updateDraft('itrPriorQuartersTaxPaid', v)} valB={c58b} onChangeB={v => setExtra('1701a_58b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="59" label="Creditable Tax Withheld for the First Three (3) Quarters" valA={c59a} onChangeA={v => setExtra('1701a_59a', v)} valB={c59b} onChangeB={v => setExtra('1701a_59b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="60" label="Creditable Tax Withheld per BIR Form No. 2307 for the 4th Quarter" valA={c60a} onChangeA={v => updateDraft('creditableTaxWithheld2307', v)} valB={c60b} onChangeB={v => setExtra('1701a_60b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="61" label="Tax Paid in Return Previously Filed, if Amended Return" valA={c61a} onChangeA={v => updateDraft('taxPaidInPrevReturn', v)} disabledA={!draft.amendedReturn} valB={c61b} onChangeB={v => setExtra('1701a_61b', v)} disabledB={!draft.amendedReturn} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="63" label="Other Tax Credits / Payments" valA={c63a} onChangeA={v => updateDraft('otherTaxCredits', v)} valB={c63b} onChangeB={v => setExtra('1701a_63b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="65" label="Total Tax Credits / Payments (Sum of Items 57 to 63) (To Part II, Item 21)" valA={totCredA} disabledA valB={totCredB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part V - Background Information on Spouse (Items 66 to 75)" />
      {SpouseBackgroundBlock(ctx, '1701a', 66)}
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 4. BIR FORM 1701-MS — Annual ITR for Micro & Small Taxpayers (August 2024) — 2 Pages
 * ============================================================================ */
export function render1701MSPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;
  const is8Pct = draft.individualRateOption === '8_percent';
  const regime = getExtraStr('1701ms_regime', is8Pct ? '8pct' : 'graduated');

  // Part IV.A Compensation
  const compGross = getExtraNum('1701ms_c1');
  const compNonTax = getExtraNum('1701ms_c2');
  const compTaxable = Math.max(0, round2(compGross - compNonTax));

  // Part IV.B1 Graduated / Special / Exempt
  const salesB1 = regime === '8pct' ? 0 : draft.itrSalesReceipts;
  const retB1 = regime === '8pct' ? 0 : draft.itrSalesReturnsDiscounts;
  const netSalesB1 = Math.max(0, round2(salesB1 - retB1));
  const cosB1 = regime === '8pct' || draft.itrDeductionMode === 'osd' ? 0 : draft.itrCostOfSalesServices;
  const grossIncB1 = Math.max(0, round2(netSalesB1 - cosB1));
  const otherIncB1 = regime === '8pct' ? 0 : draft.itrOtherTaxableIncome;
  const totGrossB1 = round2(grossIncB1 + otherIncB1);
  const dedB1 = regime === '8pct'
    ? 0
    : draft.itrDeductionMode === 'osd'
      ? round2(netSalesB1 * 0.4)
      : round2(draft.itrOrdinaryItemizedDeductions + draft.itrSpecialDeductions + draft.itrNolco);
  const netBusB1 = Math.max(0, round2(totGrossB1 - dedB1));
  const totTaxableB1 = round2(compTaxable + netBusB1);
  const taxDueB1 = regime === 'exempt' ? 0 : regime === 'special' ? round2(netBusB1 * (getExtraNum('1701ms_sp_rate', 5) / 100)) : computeGraduatedTax2023(totTaxableB1);

  // Part IV.B2 8%
  const salesB2 = regime === '8pct' ? draft.itrSalesReceipts : 0;
  const otherB2 = regime === '8pct' ? draft.itrOtherTaxableIncome : 0;
  const less250 = regime === '8pct' ? draft.itrLess250k8Percent : 0;
  const taxableB2 = Math.max(0, round2(salesB2 + otherB2 - less250));
  const taxDueB2 = regime === '8pct' ? round2(taxableB2 * 0.08 + computeGraduatedTax2023(compTaxable)) : 0;

  const taxDue = regime === '8pct' ? taxDueB2 : taxDueB1;
  const taxDueS = getExtraNum('1701ms_tax_s');

  // Part V Tax Credits
  const v1 = draft.itrPriorYearExcessCredits;
  const v2 = draft.itrPriorQuartersTaxPaid;
  const v3 = getExtraNum('1701ms_v3');
  const v4 = draft.creditableTaxWithheld2307;
  const v5 = getExtraNum('1701ms_v5', (draft.comp25TaxWithheld || 0));
  const v6 = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const v7 = draft.otherTaxCredits;
  const totCred = round2(v1 + v2 + v3 + v4 + v5 + v6 + v7);
  const totCredS = getExtraNum('1701ms_cred_s');

  const netPay = round2(taxDue - totCred);
  const netPayS = round2(taxDueS - totCredS);
  const pen = round2(draft.surcharge + draft.interest + draft.compromise);
  const totPay = round2(netPay + pen);

  return [
    <div key="1701ms-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {TaxpayerHeaderRow(ctx, { isAnnual: true, prefix: '1701ms' })}
      <PartBanner title="Part I - Background Information on Taxpayer/Filer (EOPT Micro & Small Taxpayers — August 2024)" />
      {IndividualBackgroundBlock(ctx, { prefix: '1701ms', startItem: 5, showRateOption: true, showDeduction: true, showMicroOptions: true })}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 150px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>14</strong> Legal Basis of Tax Relief / Exemption (if Exempt or Special)</div>
          <FormTextInput value={getExtraStr('1701ms_legal')} onChange={v => setExtra('1701ms_legal', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>14A</strong> Investment Promotion Agency (IPA) / Reg. No.</div>
          <FormTextInput value={getExtraStr('1701ms_ipa')} onChange={v => setExtra('1701ms_ipa', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>14B</strong> Effectivity Date</div>
          <FormTextInput value={getExtraStr('1701ms_eff')} onChange={v => setExtra('1701ms_eff', v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" />
        </div>
      </div>

      <PartBanner title="Part II - Total Income Tax Payable" note="(DO NOT enter Centavos)" />
      <DualHeader />
      <DualMoneyRow itemNo="19" label={<>Total Income Tax Due <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part IV)</button></>} valA={taxDue} disabledA valB={taxDueS} onChangeB={v => setExtra('1701ms_tax_s', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="20" label={<>Less: Total Tax Credits / Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part V, Item 10)</button></>} valA={totCred} disabledA valB={totCredS} onChangeB={v => setExtra('1701ms_cred_s', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="21" label="Net Tax Payable / (Overpayment) (Item 19 Less Item 20)" valA={netPay} disabledA valB={netPayS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="22" label="Less: Portion of Tax Payable Allowed for 2nd Installment" valA={getExtraNum('1701ms_22a')} onChangeA={v => setExtra('1701ms_22a', v)} valB={getExtraNum('1701ms_22b')} onChangeB={v => setExtra('1701ms_22b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="25" label="Add: Penalties — Surcharge (10% reduced under EOPT for Micro & Small)" valA={draft.surcharge} onChangeA={v => updateDraft('surcharge', v)} valB={0} disabledB indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="26" label="Interest (50% reduced rate under EOPT for Micro & Small)" valA={draft.interest} onChangeA={v => updateDraft('interest', v)} valB={0} disabledB indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="27" label="Compromise" valA={draft.compromise} onChangeA={v => updateDraft('compromise', v)} valB={0} disabledB indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="28" label="Total Penalties (Sum of Items 25 to 27)" valA={pen} disabledA valB={0} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="30" label="TOTAL AMOUNT PAYABLE / (Overpayment)" valA={totPay} disabledA valB={netPayS} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="31" label="AGGREGATE AMOUNT PAYABLE / (Overpayment)" value={round2(totPay + netPayS)} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 36, true)}
      {renderBottomControls()}
    </div>,

    <div key="1701ms-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Part IV - Computation of Income Tax" />
      <SubBanner title="IV.A - Gross Compensation Income (if Mixed Income Earner)" />
      <SingleMoneyRow itemNo="1" label="Gross Compensation Income (per BIR Form No. 2316)" value={compGross} onChange={v => setExtra('1701ms_c1', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Less: Non-Taxable / Exempt Compensation Income" value={compNonTax} onChange={v => setExtra('1701ms_c2', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="4" label="Taxable Compensation Income (Item 1 Less Item 2)" value={compTaxable} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="IV.B1 - Business / Profession Income (Graduated / Special / Exempt)" />
      <SingleMoneyRow itemNo="5" label="Sales / Revenues / Receipts / Fees" value={salesB1} onChange={v => updateDraft('itrSalesReceipts', v)} disabled={regime === '8pct'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="6" label="Less: Sales Returns, Allowances and Discounts" value={retB1} onChange={v => updateDraft('itrSalesReturnsDiscounts', v)} disabled={regime === '8pct'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="7" label="Net Sales / Revenues / Receipts / Fees" value={netSalesB1} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="8" label="Less: Cost of Sales / Services (if Itemized)" value={cosB1} onChange={v => updateDraft('itrCostOfSalesServices', v)} disabled={regime === '8pct' || draft.itrDeductionMode === 'osd'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="9" label="Gross Income from Operation" value={grossIncB1} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Add: Non-Operating & Other Taxable Income" value={otherIncB1} onChange={v => updateDraft('itrOtherTaxableIncome', v)} disabled={regime === '8pct'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="12" label="Less: Allowable Deductions (Itemized or 40% OSD)" value={dedB1} onChange={v => updateDraft('itrOrdinaryItemizedDeductions', v)} disabled={regime === '8pct' || draft.itrDeductionMode === 'osd'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="15" label="Total Taxable Income (Compensation + Business)" value={totTaxableB1} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18B" label="Income Tax Due — Graduated / Special / Exempt (To Part II, Item 19)" value={taxDueB1} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="IV.B2 - Business / Profession Income (8% Income Tax Rate)" />
      <SingleMoneyRow itemNo="19" label="Net Sales / Revenues / Receipts / Fees" value={salesB2} onChange={v => updateDraft('itrSalesReceipts', v)} disabled={regime !== '8pct'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="20" label="Add: Non-Operating & Other Taxable Income" value={otherB2} onChange={v => updateDraft('itrOtherTaxableIncome', v)} disabled={regime !== '8pct'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="22" label="Less: Allowable Reduction (Max P250,000 if Purely Business)" value={less250} onChange={v => updateDraft('itrLess250k8Percent', v)} disabled={regime !== '8pct'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="23" label="Taxable Income under 8% Rate" value={taxableB2} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="25" label="Total Income Tax Due (8% Business + Graduated Compensation) (To Part II, Item 19)" value={taxDueB2} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part V - Tax Credits / Payments (Items 1 to 10)" />
      <SingleMoneyRow itemNo="1" label="Prior Year's Excess Credits" value={v1} onChange={v => updateDraft('itrPriorYearExcessCredits', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Tax Payments for the First Three (3) Quarters" value={v2} onChange={v => updateDraft('itrPriorQuartersTaxPaid', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="3" label="Creditable Tax Withheld for the First Three (3) Quarters" value={v3} onChange={v => setExtra('1701ms_v3', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="4" label="Creditable Tax Withheld per BIR Form No. 2307 for the 4th Quarter" value={v4} onChange={v => updateDraft('creditableTaxWithheld2307', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="5" label="Tax Withheld per BIR Form No. 2316 (Compensation)" value={v5} onChange={v => setExtra('1701ms_v5', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="6" label="Tax Paid in Return Previously Filed (if Amended)" value={v6} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="7" label="Other Tax Credits / Payments" value={v7} onChange={v => updateDraft('otherTaxCredits', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Total Tax Credits / Payments (To Part II, Item 20)" value={totCred} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part VI - Tax Relief Availment (if Exempt / Special Rate)" />
      <SingleMoneyRow itemNo="1" label="Regular Income Tax Otherwise Due" value={getExtraNum('1701ms_tr1')} onChange={v => setExtra('1701ms_tr1', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="5" label="Total Tax Relief Availed" value={getExtraNum('1701ms_tr5')} onChange={v => setExtra('1701ms_tr5', v)} wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 5. BIR FORM 1701 — Annual Income Tax Return (Individuals, Estates, Trusts) — 4 PAGES
 * ============================================================================ */
export function render1701Pages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;
  const is8Pct = draft.individualRateOption === '8_percent';

  // Schedule 4 — Ordinary Allowable Itemized Deductions (Items 1-17 + 18 Total)
  const itemDedLabels = [
    ['1', 'Amortizations'],
    ['2', 'Bad Debts'],
    ['3', 'Charitable and Other Contributions'],
    ['4', 'Depletion'],
    ['5', 'Depreciation'],
    ['6', 'Entertainment, Amusement and Recreation'],
    ['7', 'Fringe Benefits'],
    ['8', 'Interest'],
    ['9', 'Losses'],
    ['10', 'Pension Trusts'],
    ['11', 'Rental'],
    ['12', 'Research and Development'],
    ['13', 'Salaries, Wages and Allowances'],
    ['14', 'SSS, GSIS, PhilHealth, HDMF and Other Contributions'],
    ['15', 'Taxes and Licenses'],
    ['16', 'Transportation and Travel'],
    ['17a', 'Others — Utilities / Communication / Light & Water'],
    ['17b', 'Others — Professional / Management & Consultancy Fees'],
    ['17c', 'Others — Office Supplies, Repairs & Maintenance'],
    ['17d', 'Others — Miscellaneous Ordinary Operating Expenses'],
  ];
  const sched4SumA = itemDedLabels.reduce((s, [k]) => s + getExtraNum(`1701_s4_${k}_a`), 0);
  const sched4TotalA = sched4SumA > 0 ? round2(sched4SumA) : draft.itrOrdinaryItemizedDeductions;
  const sched4TotalB = round2(itemDedLabels.reduce((s, [k]) => s + getExtraNum(`1701_s4_${k}_b`), 0));

  // Schedule 5 Special Allowable Itemized Deductions
  const sched5A = round2(getExtraNum('1701_s5_1a') + getExtraNum('1701_s5_2a') + getExtraNum('1701_s5_3a') + getExtraNum('1701_s5_4a')) || draft.itrSpecialDeductions;
  const sched5B = round2(getExtraNum('1701_s5_1b') + getExtraNum('1701_s5_2b') + getExtraNum('1701_s5_3b') + getExtraNum('1701_s5_4b'));

  // Schedule 6 NOLCO
  const nolcoA = getExtraNum('1701_nolco_a', draft.itrNolco);
  const nolcoB = getExtraNum('1701_nolco_b');

  // Schedule 2 Compensation
  const compGrossA = getExtraNum('1701_c4a');
  const compGrossB = getExtraNum('1701_c4b');
  const compNonTaxA = getExtraNum('1701_c5a');
  const compNonTaxB = getExtraNum('1701_c5b');
  const compTaxableA = Math.max(0, round2(compGrossA - compNonTaxA));
  const compTaxableB = Math.max(0, round2(compGrossB - compNonTaxB));

  // Schedule 3.A Graduated Business
  const netSalesA = Math.max(0, round2(draft.itrSalesReceipts - draft.itrSalesReturnsDiscounts));
  const netSalesB = Math.max(0, round2(getExtraNum('1701_s3_8b') - getExtraNum('1701_s3_9b')));
  const grossIncA = Math.max(0, round2(netSalesA - (draft.itrDeductionMode === 'osd' ? 0 : draft.itrCostOfSalesServices)));
  const grossIncB = Math.max(0, round2(netSalesB - getExtraNum('1701_s3_11b')));
  const totIncA = round2(grossIncA + draft.itrOtherTaxableIncome);
  const totIncB = round2(grossIncB + getExtraNum('1701_s3_13b'));
  const totDedA = draft.itrDeductionMode === 'osd' ? round2(netSalesA * 0.4) : round2(sched4TotalA + sched5A + nolcoA);
  const totDedB = round2(sched4TotalB + sched5B + nolcoB);
  const netBusA = Math.max(0, round2(totIncA - totDedA));
  const netBusB = Math.max(0, round2(totIncB - totDedB));
  const totalTaxableGradA = round2(compTaxableA + netBusA);
  const totalTaxableGradB = round2(compTaxableB + netBusB);
  const taxDueGradA = is8Pct ? 0 : computeGraduatedTax2023(totalTaxableGradA);
  const taxDueGradB = is8Pct ? 0 : computeGraduatedTax2023(totalTaxableGradB);

  // Schedule 3.B 8%
  const taxable8A = is8Pct ? Math.max(0, round2(netSalesA + draft.itrOtherTaxableIncome - draft.itrLess250k8Percent)) : 0;
  const taxable8B = is8Pct ? Math.max(0, round2(netSalesB + getExtraNum('1701_s3_13b') - getExtraNum('1701_s3b_29b'))) : 0;
  const taxDue8A = is8Pct ? round2(taxable8A * 0.08 + computeGraduatedTax2023(compTaxableA)) : 0;
  const taxDue8B = is8Pct ? round2(taxable8B * 0.08 + computeGraduatedTax2023(compTaxableB)) : 0;

  const totalTaxDueA = is8Pct ? taxDue8A : taxDueGradA;
  const totalTaxDueB = is8Pct ? taxDue8B : taxDueGradB;

  // Part VII Tax Credits
  const credA = round2(
    draft.itrPriorYearExcessCredits +
    draft.itrPriorQuartersTaxPaid +
    getExtraNum('1701_p7_3a') +
    draft.creditableTaxWithheld2307 +
    getExtraNum('1701_p7_5a') +
    (draft.amendedReturn ? draft.taxPaidInPrevReturn : 0) +
    draft.otherTaxCredits
  );
  const credB = round2(
    getExtraNum('1701_p7_1b') + getExtraNum('1701_p7_2b') + getExtraNum('1701_p7_3b') + getExtraNum('1701_p7_4b') + getExtraNum('1701_p7_5b')
  );

  const netPayA = round2(totalTaxDueA - credA);
  const netPayB = round2(totalTaxDueB - credB);
  const penA = round2(draft.surcharge + draft.interest + draft.compromise);
  const penB = round2(getExtraNum('1701_sur_b') + getExtraNum('1701_int_b') + getExtraNum('1701_comp_b'));
  const totPayA = round2(netPayA + penA);
  const totPayB = round2(netPayB + penB);

  return [
    // PAGE 1
    <div key="1701-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {TaxpayerHeaderRow(ctx, { isAnnual: true, prefix: '1701' })}
      <PartBanner title="Part I - Background Information on Taxpayer/Filer (Items 1 to 21A)" />
      {IndividualBackgroundBlock(ctx, { prefix: '1701', startItem: 5, showRateOption: true, showDeduction: true })}

      <PartBanner title="Part II - Total Tax Payable (Items 22 to 32)" note="(DO NOT enter Centavos)" />
      <DualHeader />
      <DualMoneyRow itemNo="22" label={<>Tax Due <button type="button" onClick={() => setCurrentPage(4)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part VI, Item 5)</button></>} valA={totalTaxDueA} disabledA valB={totalTaxDueB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="23" label={<>Less: Total Tax Credits/Payments <button type="button" onClick={() => setCurrentPage(4)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part VII, Item 10)</button></>} valA={credA} disabledA valB={credB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="24" label="Tax Payable/(Overpayment) (Item 22 Less Item 23)" valA={netPayA} disabledA valB={netPayB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="25" label="Less: Portion of Tax Payable Allowed for 2nd Installment (on or before Oct 15)" valA={getExtraNum('1701_25a')} onChangeA={v => setExtra('1701_25a', v)} valB={getExtraNum('1701_25b')} onChangeB={v => setExtra('1701_25b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="27" label="Add: Penalties — Surcharge" valA={draft.surcharge} onChangeA={v => updateDraft('surcharge', v)} valB={getExtraNum('1701_sur_b')} onChangeB={v => setExtra('1701_sur_b', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="28" label="Interest" valA={draft.interest} onChangeA={v => updateDraft('interest', v)} valB={getExtraNum('1701_int_b')} onChangeB={v => setExtra('1701_int_b', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="29" label="Compromise" valA={draft.compromise} onChangeA={v => updateDraft('compromise', v)} valB={getExtraNum('1701_comp_b')} onChangeB={v => setExtra('1701_comp_b', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="30" label="Total Penalties (Sum of Items 27 to 29)" valA={penA} disabledA valB={penB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="31" label="TOTAL AMOUNT PAYABLE/(Overpayment)" valA={totPayA} disabledA valB={totPayB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="32" label="AGGREGATE AMOUNT PAYABLE/(Overpayment) (Sum of Item 31A and 31B)" value={round2(totPayA + totPayB)} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 34, true)}
      {renderBottomControls()}
    </div>,

    // PAGE 2
    <div key="1701-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Part IV - Background Information on Spouse (Items 1 to 12A)" />
      {SpouseBackgroundBlock(ctx, '1701', 1)}

      <PartBanner title="Part V - Computation of Tax" />
      <SubBanner title="Schedule 1 - Gross Compensation Income and Tax Withheld (per BIR Form No. 2316)" />
      {[1, 2].map(i => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '150px 1fr 150px 150px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '2px 4px', gap: '4px' }}>
          <FormTextInput value={getExtraStr(`1701_e${i}_tin`)} onChange={v => setExtra(`1701_e${i}_tin`, v)} disabled={fieldsLocked} placeholder={`Employer ${i} TIN`} />
          <FormTextInput value={getExtraStr(`1701_e${i}_name`)} onChange={v => setExtra(`1701_e${i}_name`, v)} disabled={fieldsLocked} placeholder={`Name of Employer ${i}`} />
          <FormMoneyInput value={getExtraNum(`1701_e${i}_comp`)} onChange={v => setExtra(`1701_e${i}_comp`, v)} disabled={fieldsLocked} wholePeso />
          <FormMoneyInput value={getExtraNum(`1701_e${i}_tax`)} onChange={v => setExtra(`1701_e${i}_tax`, v)} disabled={fieldsLocked} wholePeso />
        </div>
      ))}

      <SubBanner title="Schedule 2 - Taxable Compensation Income (Items 4 to 7)" />
      <DualHeader />
      <DualMoneyRow itemNo="4" label="Gross Compensation Income" valA={compGrossA} onChangeA={v => setExtra('1701_c4a', v)} valB={compGrossB} onChangeB={v => setExtra('1701_c4b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="5" label="Less: Non-Taxable / Exempt Compensation" valA={compNonTaxA} onChangeA={v => setExtra('1701_c5a', v)} valB={compNonTaxB} onChangeB={v => setExtra('1701_c5b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="7" label="Taxable Compensation Income (Item 4 Less Item 5)" valA={compTaxableA} disabledA valB={compTaxableB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule 3.A - Taxable Business Income — Graduated IT Rate (Items 8 to 25)" />
      <DualMoneyRow itemNo="8" label="Sales/Revenues/Receipts/Fees" valA={draft.itrSalesReceipts} onChangeA={v => updateDraft('itrSalesReceipts', v)} disabledA={is8Pct} valB={getExtraNum('1701_s3_8b')} onChangeB={v => setExtra('1701_s3_8b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="9" label="Less: Sales Returns, Allowances and Discounts" valA={draft.itrSalesReturnsDiscounts} onChangeA={v => updateDraft('itrSalesReturnsDiscounts', v)} disabledA={is8Pct} valB={getExtraNum('1701_s3_9b')} onChangeB={v => setExtra('1701_s3_9b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="10" label="Net Sales/Revenues/Receipts/Fees (Item 8 Less Item 9)" valA={netSalesA} disabledA valB={netSalesB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="11" label="Less: Cost of Sales/Services" valA={draft.itrCostOfSalesServices} onChangeA={v => updateDraft('itrCostOfSalesServices', v)} disabledA={is8Pct || draft.itrDeductionMode === 'osd'} valB={getExtraNum('1701_s3_11b')} onChangeB={v => setExtra('1701_s3_11b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="12" label="Gross Income/(Loss) from Operation (Item 10 Less Item 11)" valA={grossIncA} disabledA valB={grossIncB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="13" label="Add: Non-Operating and Other Taxable Income" valA={draft.itrOtherTaxableIncome} onChangeA={v => updateDraft('itrOtherTaxableIncome', v)} disabledA={is8Pct} valB={getExtraNum('1701_s3_13b')} onChangeB={v => setExtra('1701_s3_13b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="14" label="Total Gross Income (Sum of Items 12 and 13)" valA={totIncA} disabledA valB={totIncB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="15" label="Less: Ordinary Allowable Itemized Deductions (From Page 3 Schedule 4)" valA={sched4TotalA} disabledA valB={sched4TotalB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="16" label="Special Allowable Itemized Deductions (From Page 3 Schedule 5)" valA={sched5A} disabledA valB={sched5B} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="17" label="Allowance for NOLCO (From Page 3/4 Schedule 6)" valA={nolcoA} disabledA valB={nolcoB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="18" label="Total Allowable Deductions (Itemized or 40% OSD)" valA={totDedA} disabledA valB={totDedB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="20" label="Net Taxable Income/(Loss) from Business (Item 14 Less Item 18)" valA={netBusA} disabledA valB={netBusB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="24" label="Total Taxable Income (Compensation + Business)" valA={totalTaxableGradA} disabledA valB={totalTaxableGradB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="25" label="Tax Due — Graduated IT Rate (To Part VI, Item 1)" valA={taxDueGradA} disabledA valB={taxDueGradB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 3
    <div key="1701-p3">
      <OfficialPageHeader meta={meta} pageNumber={3} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Schedule 3.B - Taxable Business Income — 8% Income Tax Rate (Items 26 to 32)" />
      <DualHeader />
      <DualMoneyRow itemNo="26" label="Net Sales/Revenues/Receipts/Fees" valA={is8Pct ? netSalesA : 0} disabledA valB={is8Pct ? netSalesB : 0} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="29" label="Less: Allowable Reduction (Max P250,000 if Purely Self-Employed)" valA={is8Pct ? draft.itrLess250k8Percent : 0} onChangeA={v => updateDraft('itrLess250k8Percent', v)} disabledA={!is8Pct} valB={getExtraNum('1701_s3b_29b')} onChangeB={v => setExtra('1701_s3b_29b', v)} disabledB={!is8Pct} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="30" label="Taxable Income under 8% Rate" valA={taxable8A} disabledA valB={taxable8B} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="32" label="Tax Due — 8% IT Rate (To Part VI, Item 2)" valA={taxDue8A} disabledA valB={taxDue8B} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 4 - Ordinary Allowable Itemized Deductions (Items 1 to 18)" />
      <DualHeader />
      {itemDedLabels.map(([k, lbl]) => (
        <DualMoneyRow
          key={k}
          itemNo={k}
          label={lbl}
          valA={getExtraNum(`1701_s4_${k}_a`)}
          onChangeA={v => setExtra(`1701_s4_${k}_a`, v)}
          valB={getExtraNum(`1701_s4_${k}_b`)}
          onChangeB={v => setExtra(`1701_s4_${k}_b`, v)}
          wholePeso
          fieldsLocked={fieldsLocked}
        />
      ))}
      <DualMoneyRow itemNo="18" label="Total Ordinary Allowable Itemized Deductions (Sum of Items 1 to 17d)" valA={sched4TotalA} disabledA valB={sched4TotalB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 5 - Special Allowable Itemized Deductions (Items 1 to 6)" />
      {[1, 2, 3, 4].map(i => (
        <DualMoneyRow key={i} itemNo={String(i)} label={`Special Deduction ${i} (Legal Basis / Law)`} valA={getExtraNum(`1701_s5_${i}a`)} onChangeA={v => setExtra(`1701_s5_${i}a`, v)} valB={getExtraNum(`1701_s5_${i}b`)} onChangeB={v => setExtra(`1701_s5_${i}b`, v)} wholePeso fieldsLocked={fieldsLocked} />
      ))}
      <DualMoneyRow itemNo="6" label="Total Special Allowable Itemized Deductions" valA={sched5A} disabledA valB={sched5B} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 6.A & 6.A.1 - Computation of Net Operating Loss Carry-Over (NOLCO) — Taxpayer" />
      <SingleMoneyRow itemNo="8" label="Total NOLCO Claimed This Year — Taxpayer (To Schedule 3.A, Item 17A)" value={nolcoA} onChange={v => setExtra('1701_nolco_a', v)} wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 4
    <div key="1701-p4">
      <OfficialPageHeader meta={meta} pageNumber={4} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Schedule 6.A.2 - Computation of NOLCO — Spouse (Items 9 to 13)" />
      <SingleMoneyRow itemNo="13" label="Total NOLCO Claimed This Year — Spouse (To Schedule 3.A, Item 17B)" value={nolcoB} onChange={v => setExtra('1701_nolco_b', v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part VI - Summary of Income Tax Due (Items 1 to 5)" />
      <DualHeader />
      <DualMoneyRow itemNo="1" label="Income Tax Due — Graduated Rate (From Schedule 3.A, Item 25)" valA={taxDueGradA} disabledA valB={taxDueGradB} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="2" label="Income Tax Due — 8% Flat Rate (From Schedule 3.B, Item 32)" valA={taxDue8A} disabledA valB={taxDue8B} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="5" label="Total Income Tax Due (To Part II, Item 22)" valA={totalTaxDueA} disabledA valB={totalTaxDueB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part VII - Tax Credits / Payments (Items 1 to 10)" />
      <DualHeader />
      <DualMoneyRow itemNo="1" label="Prior Year's Excess Credits" valA={draft.itrPriorYearExcessCredits} onChangeA={v => updateDraft('itrPriorYearExcessCredits', v)} valB={getExtraNum('1701_p7_1b')} onChangeB={v => setExtra('1701_p7_1b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="2" label="Tax Payments for the First Three (3) Quarters" valA={draft.itrPriorQuartersTaxPaid} onChangeA={v => updateDraft('itrPriorQuartersTaxPaid', v)} valB={getExtraNum('1701_p7_2b')} onChangeB={v => setExtra('1701_p7_2b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="3" label="Creditable Tax Withheld for the First Three (3) Quarters" valA={getExtraNum('1701_p7_3a')} onChangeA={v => setExtra('1701_p7_3a', v)} valB={getExtraNum('1701_p7_3b')} onChangeB={v => setExtra('1701_p7_3b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="4" label="Creditable Tax Withheld per BIR Form No. 2307 for the 4th Quarter" valA={draft.creditableTaxWithheld2307} onChangeA={v => updateDraft('creditableTaxWithheld2307', v)} valB={getExtraNum('1701_p7_4b')} onChangeB={v => setExtra('1701_p7_4b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="5" label="Tax Withheld per BIR Form No. 2316 (Compensation)" valA={getExtraNum('1701_p7_5a')} onChangeA={v => setExtra('1701_p7_5a', v)} valB={getExtraNum('1701_p7_5b')} onChangeB={v => setExtra('1701_p7_5b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="6" label="Tax Paid in Return Previously Filed, if Amended" valA={draft.amendedReturn ? draft.taxPaidInPrevReturn : 0} onChangeA={v => updateDraft('taxPaidInPrevReturn', v)} disabledA={!draft.amendedReturn} valB={0} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="9" label="Other Tax Credits / Payments" valA={draft.otherTaxCredits} onChangeA={v => updateDraft('otherTaxCredits', v)} valB={0} disabledB wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="10" label="Total Tax Credits / Payments (To Part II, Item 23)" valA={credA} disabledA valB={credB} disabledB bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part VIII - Tax Relief Availment (Items 1 to 10)" />
      <DualMoneyRow itemNo="10" label="Total Tax Relief Availed" valA={getExtraNum('1701_p8_10a')} onChangeA={v => setExtra('1701_p8_10a', v)} valB={getExtraNum('1701_p8_10b')} onChangeB={v => setExtra('1701_p8_10b', v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part IX - Reconciliation of Net Income per Books Against Taxable Income (Items 1 to 11)" />
      <DualMoneyRow itemNo="1" label="Net Income/(Loss) per Books" valA={getExtraNum('1701_p9_1a')} onChangeA={v => setExtra('1701_p9_1a', v)} valB={getExtraNum('1701_p9_1b')} onChangeB={v => setExtra('1701_p9_1b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="2" label="Add: Non-Deductible Expenses / Taxable Other Income" valA={getExtraNum('1701_p9_2a')} onChangeA={v => setExtra('1701_p9_2a', v)} valB={getExtraNum('1701_p9_2b')} onChangeB={v => setExtra('1701_p9_2b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="6" label="Less: Non-Taxable Income & Income Subjected to Final Tax / Special Deductions" valA={getExtraNum('1701_p9_6a')} onChangeA={v => setExtra('1701_p9_6a', v)} valB={getExtraNum('1701_p9_6b')} onChangeB={v => setExtra('1701_p9_6b', v)} wholePeso fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="11" label="Net Taxable Income/(Loss) (Reconciled)" valA={round2(getExtraNum('1701_p9_1a') + getExtraNum('1701_p9_2a') - getExtraNum('1701_p9_6a'))} disabledA valB={round2(getExtraNum('1701_p9_1b') + getExtraNum('1701_p9_2b') - getExtraNum('1701_p9_6b'))} disabledB bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}
