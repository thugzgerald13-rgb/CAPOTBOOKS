import React from 'react';
import { round2 } from '../../lib/offlineEBirFormCatalog';
import {
  CELL_BORDER,
  SILVER_HEADER_BG,
  SILVER_ROW_BG,
  OfficialPageHeader,
  PageRepeatStrip,
  PartBanner,
  SubBanner,
  SingleMoneyRow,
  DualMoneyRow,
  FormMoneyInput,
  FormTextInput,
  type FormRendererContext,
} from './birFormPrimitives';

/**
 * BIR Form No. 2550Q — April 2024 (ENCS) (2 Pages)
 * Exact official layout:
 *  - Page 1: Items 1–6 Period, Part I Items 7–14A (incl. Item 13 Taxpayer Classification),
 *            Part II Items 15–26 Total Tax Payable, Jurat, Part III Items 27–30 Details of Payment.
 *  - Page 2: Part IV Items 31–61 Details of VAT Computation (incl. EOPT Items 35–36 Uncollected Receivables
 *            & Items 55/58 Unpaid Payables), Part V Schedules 1–4 (Capital Goods >P1M, Input Tax Exempt,
 *            Creditable VAT Withheld, Advance VAT Payment).
 */
export function renderOfficial2550QPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, year, quarter, draft, fieldsLocked, updateDraft, getExtraNum, getExtraStr, setExtra, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;

  // Part IV — Sales & Output Tax (Items 31–37)
  const v31A = getExtraNum('v2550_31A', round2((draft.vatSalesPrivate || 0) + (draft.vatSalesGov || 0)));
  const v31B = round2(v31A * 0.12);
  const v32A = getExtraNum('v2550_32A', (draft.vatZeroRatedSales || 0));
  const v33A = getExtraNum('v2550_33A', (draft.vatExemptSales || 0));
  const v34A = round2(v31A + v32A + v33A);
  const v34B = v31B;
  const v35B = getExtraNum('v2550_35B', 0); // Output VAT on Uncollected Receivables (EOPT)
  const v36B = getExtraNum('v2550_36B', 0); // Output VAT on Recovered Uncollected Receivables (EOPT)
  const v37B = round2(v34B - v35B + v36B);

  // Schedule 1 — Amortized Input Tax from Capital Goods > P1M (3 rows)
  let s1ColE = 0;
  let s1ColI = 0;
  const s1Rows = [1, 2, 3].map(r => {
    const colE = getExtraNum(`v2550_s1_${r}_E`, 0);
    const colG = getExtraNum(`v2550_s1_${r}_G`, 0);
    const colH = colG > 0 ? round2((colE / colG) * 3) : getExtraNum(`v2550_s1_${r}_H`, 0);
    const colI = round2(Math.max(0, colE - colH));
    s1ColE += colE;
    s1ColI += colI;
    return { r, colE, colG, colH, colI };
  });

  // Schedule 2 — Input Tax Attributable to VAT Exempt Sales
  const s2Direct = getExtraNum('v2550_s2_direct', 0);
  const s2NotDirect = getExtraNum('v2550_s2_notDirect', 0);
  const s2Ratable = v34A > 0 ? round2((v33A / v34A) * s2NotDirect) : 0;
  const s2Total = round2(s2Direct + s2Ratable);

  // Schedule 3 — Creditable VAT Withheld (3 rows)
  let s3Total = 0;
  const s3Rows = [1, 2, 3].map(r => {
    const amt = getExtraNum(`v2550_s3_${r}_D`, r === 1 ? draft.creditableTaxWithheld2307 : 0);
    s3Total += amt;
    return { r, amt };
  });

  // Schedule 4 — Advance VAT Payment (3 rows)
  let s4Total = 0;
  const s4Rows = [1, 2, 3].map(r => {
    const amt = getExtraNum(`v2550_s4_${r}_E`, r === 1 ? draft.vatAdvancePayments : 0);
    s4Total += amt;
    return { r, amt };
  });

  // Part IV — Allowable Input Tax (Items 38–61)
  const v38B = getExtraNum('v2550_38B', (draft.vatCarriedOverPrevQtr || 0));
  const v39B = round2(s1ColE || getExtraNum('v2550_39B', (draft.vatDeferredCapitalPrevQtr || 0)));
  const v40B = getExtraNum('v2550_40B', (draft.vatTransitionalInput || 0));
  const v41B = getExtraNum('v2550_41B', (draft.vatPresumptiveInput || 0));
  const v42B = getExtraNum('v2550_42B', (draft.vatOtherCarryOverInput || 0));
  const v43B = round2(v38B + v39B + v40B + v41B + v42B);

  const v44A = getExtraNum('v2550_44A', (draft.vatDomesticPurchases || 0));
  const v44B = getExtraNum('v2550_44B', draft.vatDomesticInputTax || round2(v44A * 0.12));
  const v45A = getExtraNum('v2550_45A', (draft.vatNonResidentServices || 0));
  const v45B = getExtraNum('v2550_45B', draft.vatNonResidentInputTax || round2(v45A * 0.12));
  const v46A = getExtraNum('v2550_46A', (draft.vatImportations || 0));
  const v46B = getExtraNum('v2550_46B', draft.vatImportationsInputTax || round2(v46A * 0.12));
  const v47A = getExtraNum('v2550_47A', (draft.vatOtherPurchases || 0));
  const v47B = getExtraNum('v2550_47B', draft.vatOtherPurchasesInputTax || round2(v47A * 0.12));
  const v48A = getExtraNum('v2550_48A', (draft.vatPurchasesNoInputTax || 0));
  const v49A = getExtraNum('v2550_49A', draft.vatExemptImportations || 0);
  const v50A = round2(v44A + v45A + v46A + v47A + v48A + v49A);
  const v50B = round2(v44B + v45B + v46B + v47B);
  const v51B = round2(v43B + v50B);

  const v52B = round2(s1ColI || getExtraNum('v2550_52B', (draft.vatDeferredCapitalNextPeriod || 0)));
  const v53B = round2(s2Total || getExtraNum('v2550_53B', (draft.vatInputAttrToExempt || 0)));
  const v54B = getExtraNum('v2550_54B', (draft.vatRefundTccClaimed || 0));
  const v55B = getExtraNum('v2550_55B', 0); // Input VAT on Unpaid Payables (EOPT)
  const v56B = getExtraNum('v2550_56B', (draft.vatOtherDeductionsInput || 0));
  const v57B = round2(v52B + v53B + v54B + v55B + v56B);
  const v58B = getExtraNum('v2550_58B', 0); // Input VAT on Settled Unpaid Payables Previously Deducted (EOPT)
  const v59B = round2(v57B - v58B);
  const v60B = round2(v51B - v59B);
  const v61B = round2(v37B - v60B); // Net VAT Payable/(Excess Input Tax) -> Part II Item 15

  // Part II — Total Tax Payable (Items 15–26)
  const p15 = v61B;
  const p16 = round2(s3Total);
  const p17 = round2(s4Total);
  const p18 = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const p19 = draft.otherTaxCredits;
  const p20 = round2(p16 + p17 + p18 + p19);
  const p21 = round2(p15 - p20);
  const p25 = round2(draft.surcharge + draft.interest + draft.compromise);
  const p26 = round2(p21 + p25);

  const qStartMonth = (quarter - 1) * 3 + 1;
  const qEndMonth = qStartMonth + 2;
  const qEndDay = new Date(Date.UTC(year, qEndMonth, 0)).getUTCDate();

  return [
    // ======================= PAGE 1 =======================
    <div key="2550Q-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {/* Items 1 to 6 — Period */}
      <div style={{ display: 'grid', gridTemplateColumns: '175px 155px 215px 160px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>1</strong> For the</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.accountingPeriod === 'calendar'} disabled={fieldsLocked} onChange={() => updateDraft('accountingPeriod', 'calendar')} /> Calendar</label>
            <label><input type="radio" checked={draft.accountingPeriod === 'fiscal'} disabled={fieldsLocked} onChange={() => updateDraft('accountingPeriod', 'fiscal')} /> Fiscal</label>
          </div>
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>2</strong> Year Ended (MM/YYYY)</div>
          <div style={{ display: 'flex', gap: '3px', marginTop: '2px' }}>
            <FormTextInput value={String(draft.yearEndMonth || 12).padStart(2, '0')} onChange={v => updateDraft('yearEndMonth', Math.max(1, Math.min(12, Number(v) || 12)))} disabled={fieldsLocked} width={34} align="center" maxLength={2} />
            <span>/</span>
            <FormTextInput value={String(year)} disabled width={52} align="center" />
          </div>
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>3</strong> Quarter</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            {[1, 2, 3, 4].map(q => (
              <label key={q}><input type="radio" checked={quarter === q} disabled /> {q === 1 ? '1st' : q === 2 ? '2nd' : q === 3 ? '3rd' : '4th'}</label>
            ))}
          </div>
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>5</strong> Amended Return?</div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
          </div>
        </div>
        <div style={{ padding: '4px 6px' }}>
          <div><strong>6</strong> Short Period?</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.shortPeriodReturn} disabled={fieldsLocked} onChange={() => updateDraft('shortPeriodReturn', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.shortPeriodReturn} disabled={fieldsLocked} onChange={() => updateDraft('shortPeriodReturn', false)} /> No</label>
          </div>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px', padding: '4px 8px', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <strong>4 Return Period (MM/DD/YYYY):</strong>
          <span>From</span>
          <FormTextInput value={getExtraStr('v2550_from', `${String(qStartMonth).padStart(2, '0')}/01/${year}`)} onChange={v => setExtra('v2550_from', v)} disabled={fieldsLocked} width={96} align="center" />
          <span>To</span>
          <FormTextInput value={getExtraStr('v2550_to', `${String(qEndMonth).padStart(2, '0')}/${String(qEndDay).padStart(2, '0')}/${year}`)} onChange={v => setExtra('v2550_to', v)} disabled={fieldsLocked} width={96} align="center" />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <strong>Sheet/s Attached:</strong>
          <FormTextInput value={String(draft.sheetsAttached)} onChange={v => updateDraft('sheetsAttached', Number(v) || 0)} disabled={fieldsLocked} width={44} align="center" />
        </div>
      </div>

      <PartBanner title="Part I – Background Information" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>7</strong> Taxpayer Identification Number (TIN)</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <FormTextInput value={draft.tin1} onChange={v => updateDraft('tin1', v)} disabled={fieldsLocked} width={48} align="center" maxLength={3} />
            <span>-</span>
            <FormTextInput value={draft.tin2} onChange={v => updateDraft('tin2', v)} disabled={fieldsLocked} width={48} align="center" maxLength={3} />
            <span>-</span>
            <FormTextInput value={draft.tin3} onChange={v => updateDraft('tin3', v)} disabled={fieldsLocked} width={48} align="center" maxLength={3} />
            <span>-</span>
            <FormTextInput value={draft.branchCode} onChange={v => updateDraft('branchCode', v)} disabled={fieldsLocked} width={66} align="center" maxLength={5} />
          </div>
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div style={{ marginBottom: '2px' }}><strong>8</strong> RDO Code</div>
          <FormTextInput value={draft.rdoCode} onChange={v => updateDraft('rdoCode', v)} disabled={fieldsLocked} width={90} align="center" maxLength={3} />
        </div>
      </div>
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontSize: '10px' }}>
        <div style={{ marginBottom: '2px' }}><strong>9</strong> Taxpayer&apos;s Name (Last Name, First Name, Middle Name for Individual OR Registered Name for Non-Individual)</div>
        <FormTextInput value={draft.taxpayerName} onChange={v => updateDraft('taxpayerName', v)} disabled={fieldsLocked} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>10</strong> Registered Address</div>
          <FormTextInput value={draft.registeredAddress} onChange={v => updateDraft('registeredAddress', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div style={{ marginBottom: '2px' }}><strong>10A</strong> ZIP Code</div>
          <FormTextInput value={draft.zipCode} onChange={v => updateDraft('zipCode', v)} disabled={fieldsLocked} width={80} align="center" maxLength={4} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>11</strong> Contact Number (Landline/Cellphone No.)</div>
          <FormTextInput value={draft.contactNumber} onChange={v => updateDraft('contactNumber', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div style={{ marginBottom: '2px' }}><strong>12</strong> Email Address</div>
          <FormTextInput value={draft.emailAddress} onChange={v => updateDraft('emailAddress', v)} disabled={fieldsLocked} />
        </div>
      </div>
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '10.5px' }}>
        <div><strong>13</strong> Taxpayer Classification (EOPT Act — RA 11976)</div>
        <div style={{ display: 'flex', gap: '20px' }}>
          {(['micro', 'small', 'medium', 'large'] as const).map(tier => (
            <label key={tier} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', textTransform: 'capitalize' }}>
              <input type="radio" checked={draft.taxpayerTier === tier} disabled={fieldsLocked} onChange={() => updateDraft('taxpayerTier', tier)} />
              {tier}
            </label>
          ))}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 290px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px', alignItems: 'center' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span><strong>14</strong> Are you availing of tax relief under Special Law or International Tax Treaty?</span>
          <span style={{ display: 'inline-flex', gap: '12px' }}>
            <label><input type="radio" checked={draft.taxRelief} disabled={fieldsLocked} onChange={() => updateDraft('taxRelief', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.taxRelief} disabled={fieldsLocked} onChange={() => updateDraft('taxRelief', false)} /> No</label>
          </span>
        </div>
        <div style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <strong>14A</strong> If yes, specify:
          <FormTextInput value={draft.taxReliefSpecify} onChange={v => updateDraft('taxReliefSpecify', v)} disabled={!draft.taxRelief || fieldsLocked} />
        </div>
      </div>

      <PartBanner title="Part II – Total Tax Payable" />
      <SingleMoneyRow
        itemNo="15"
        label={<span>Net VAT Payable/(Excess Input Tax) <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>(From Part IV, Item 61)</button></span>}
        value={p15}
        disabled
        fieldsLocked={fieldsLocked}
      />
      <SubBanner title="Less: Tax Credits/Payments" />
      <SingleMoneyRow itemNo="16" label="Creditable VAT Withheld (From Part V - Schedule 3, Column D)" value={p16} disabled indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="17" label="Advance VAT Payments (From Part V - Schedule 4)" value={p17} disabled indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18" label="VAT paid in return previously filed, if this is an amended return" value={p18} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="19" label="Other Credits/Payment (Specify)" value={p19} onChange={v => updateDraft('otherTaxCredits', v)} specifyValue={draft.otherTaxCreditsSpecify} onChangeSpecify={v => updateDraft('otherTaxCreditsSpecify', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="20" label="Total Tax Credits/Payment (Sum of Items 16 to 19)" value={p20} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="21" label="Tax Still Payable/(Excess Credits) (Item 15 Less Item 20)" value={p21} disabled bold fieldsLocked={fieldsLocked} />
      <SubBanner title="Add: Penalties" />
      <SingleMoneyRow itemNo="22" label="Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="23" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="24" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="25" label="Total Penalties (Sum of Items 22 to 24)" value={p25} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="26" label="TOTAL AMOUNT PAYABLE/(Excess Credits) (Sum of Items 21 and 25)" value={p26} disabled bold fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III – Details of Payment', 27, true)}
      {renderBottomControls()}
    </div>,

    // ======================= PAGE 2 =======================
    <div key="2550Q-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} />

      <PartBanner title="Part IV – Details of VAT Computation" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 165px 165px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '4px 8px', textAlign: 'left' }}>Total Sales and Output Tax</div>
        <div style={{ padding: '4px 6px', borderLeft: CELL_BORDER }}>A. Sales for the Quarter (Excl. of VAT)</div>
        <div style={{ padding: '4px 6px', borderLeft: CELL_BORDER }}>B. Output Tax Due</div>
      </div>
      <DualMoneyRow itemNo="31" label="VATable Sales" valA={v31A} onChangeA={v => setExtra('v2550_31A', v)} valB={v31B} disabledB fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="32" label="Zero-Rated Sales" valA={v32A} onChangeA={v => setExtra('v2550_32A', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="33" label="Exempt Sales" valA={v33A} onChangeA={v => setExtra('v2550_33A', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="34" label="Total Sales & Output Tax Due (Sum of Items 31A to 33A) / (Item 31B)" valA={v34A} disabledA valB={v34B} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="35" label="Less: Output VAT on Uncollected Receivables (EOPT)" valB={v35B} onChangeB={v => setExtra('v2550_35B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="36" label="Add: Output VAT on Recovered Uncollected Receivables Previously Deducted" valB={v36B} onChangeB={v => setExtra('v2550_36B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="37" label="Total Adjusted Output Tax Due (Item 34B Less Item 35B Add Item 36B)" valB={v37B} disabledB bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Less: Allowable Input Tax" />
      <DualMoneyRow itemNo="38" label="Input Tax Carried Over from Previous Quarter" valB={v38B} onChangeB={v => setExtra('v2550_38B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="39" label="Input Tax Deferred on Capital Goods Exceeding P1 Million from Previous Quarter (From Part V - Schedule 1 Col E)" valB={v39B} onChangeB={v => setExtra('v2550_39B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="40" label="Transitional Input Tax" valB={v40B} onChangeB={v => setExtra('v2550_40B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="41" label="Presumptive Input Tax" valB={v41B} onChangeB={v => setExtra('v2550_41B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="42" label="Others (Specify)" valB={v42B} onChangeB={v => setExtra('v2550_42B', v)} specifyValue={getExtraStr('v2550_42_spec')} onChangeSpecify={v => setExtra('v2550_42_spec', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="43" label="Total (Sum of Items 38B to 42B)" valB={v43B} disabledB bold fieldsLocked={fieldsLocked} />

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 165px 165px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '4px 8px', textAlign: 'left' }}>Current Transactions</div>
        <div style={{ padding: '4px 6px', borderLeft: CELL_BORDER }}>A. Purchases</div>
        <div style={{ padding: '4px 6px', borderLeft: CELL_BORDER }}>B. Input Tax</div>
      </div>
      <DualMoneyRow itemNo="44" label="Domestic Purchases" valA={v44A} onChangeA={v => { setExtra('v2550_44A', v); setExtra('v2550_44B', round2(v * 0.12)); }} valB={v44B} onChangeB={v => setExtra('v2550_44B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="45" label="Services Rendered by Non-Residents" valA={v45A} onChangeA={v => { setExtra('v2550_45A', v); setExtra('v2550_45B', round2(v * 0.12)); }} valB={v45B} onChangeB={v => setExtra('v2550_45B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="46" label="Importations" valA={v46A} onChangeA={v => { setExtra('v2550_46A', v); setExtra('v2550_46B', round2(v * 0.12)); }} valB={v46B} onChangeB={v => setExtra('v2550_46B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="47" label="Others (Specify)" valA={v47A} onChangeA={v => { setExtra('v2550_47A', v); setExtra('v2550_47B', round2(v * 0.12)); }} valB={v47B} onChangeB={v => setExtra('v2550_47B', v)} specifyValue={getExtraStr('v2550_47_spec')} onChangeSpecify={v => setExtra('v2550_47_spec', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="48" label="Domestic Purchases with No Input Tax" valA={v48A} onChangeA={v => setExtra('v2550_48A', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="49" label="VAT-Exempt Importations" valA={v49A} onChangeA={v => setExtra('v2550_49A', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="50" label="Total Current Purchases/Input Tax (Sum of Items 44A to 49A)/(Sum of Items 44B to 47B)" valA={v50A} disabledA valB={v50B} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="51" label="Total Available Input Tax (Sum of Items 43B and 50B)" valB={v51B} disabledB bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Less: Adjustment/Deductions from Input Tax" />
      <DualMoneyRow itemNo="52" label="Input Tax on Purchases/Importation of Capital Goods exceeding P1 Million deferred for the succeeding period (From Part V Schedule 1, Col I)" valB={v52B} onChangeB={v => setExtra('v2550_52B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="53" label="Input Tax Attributable to VAT Exempt Sales (From Part V - Schedule 2)" valB={v53B} onChangeB={v => setExtra('v2550_53B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="54" label="VAT Refund/TCC Claimed" valB={v54B} onChangeB={v => setExtra('v2550_54B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="55" label="Input VAT on Unpaid Payables (EOPT)" valB={v55B} onChangeB={v => setExtra('v2550_55B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="56" label="Others (Specify)" valB={v56B} onChangeB={v => setExtra('v2550_56B', v)} specifyValue={getExtraStr('v2550_56_spec')} onChangeSpecify={v => setExtra('v2550_56_spec', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="57" label="Total Deductions from Input Tax (Sum of Items 52B to 56B)" valB={v57B} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="58" label="Less/Add: Input VAT on Settled Unpaid Payables Previously Deducted (EOPT)" valB={v58B} onChangeB={v => setExtra('v2550_58B', v)} fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="59" label="Adjusted Deductions from Input Tax (Item 57B Less Item 58B)" valB={v59B} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow itemNo="60" label="Total Allowable Input Tax (Item 51B Less Item 59B)" valB={v60B} disabledB bold fieldsLocked={fieldsLocked} />
      <DualMoneyRow
        itemNo="61"
        label={<span>Net VAT Payable/(Excess Input Tax) (Item 37B Less Item 60B) <button type="button" onClick={() => setCurrentPage(1)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>(To Part II, Item 15)</button></span>}
        valB={v61B}
        disabledB
        bold
        fieldsLocked={fieldsLocked}
      />

      <PartBanner title="Part V – Schedules" />
      <SubBanner title="Schedule 1 – Amortized Input Tax from Capital Goods Exceeding P1M (Attach additional sheet/s, if necessary)" />
      <div style={{ display: 'grid', gridTemplateColumns: '88px 46px 1fr 95px 95px 60px 95px 95px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>(A) Date</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(B) D/I</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(C) Description</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(D) Amount &gt;P1M</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(E) Bal. Input Tax</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(G) Mos.</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(H) Allowable</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(I) Deferred</div>
      </div>
      {s1Rows.map(row => (
        <div key={row.r} style={{ display: 'grid', gridTemplateColumns: '88px 46px 1fr 95px 95px 60px 95px 95px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
          <div style={{ padding: '2px' }}><FormTextInput value={getExtraStr(`v2550_s1_${row.r}_A`)} onChange={v => setExtra(`v2550_s1_${row.r}_A`, v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`v2550_s1_${row.r}_B`)} onChange={v => setExtra(`v2550_s1_${row.r}_B`, v)} disabled={fieldsLocked} align="center" maxLength={1} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`v2550_s1_${row.r}_C`)} onChange={v => setExtra(`v2550_s1_${row.r}_C`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`v2550_s1_${row.r}_D`, 0)} onChange={v => setExtra(`v2550_s1_${row.r}_D`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.colE} onChange={v => setExtra(`v2550_s1_${row.r}_E`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={String(row.colG || '')} onChange={v => setExtra(`v2550_s1_${row.r}_G`, Number(v) || 0)} disabled={fieldsLocked} align="center" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.colH} disabled /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.colI} disabled /></div>
        </div>
      ))}

      <SubBanner title="Schedule 2 – Input Tax Attributable to VAT Exempt Sales" />
      <SingleMoneyRow itemNo="2A" label="Input Tax directly attributable to VAT Exempt Sales" value={s2Direct} onChange={v => setExtra('v2550_s2_direct', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2B" label="Amount of Input Tax not directly attributable to any activity (ratable share auto-computed)" value={s2NotDirect} onChange={v => setExtra('v2550_s2_notDirect', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2C" label="Total Input Tax attributable to Exempt Sales (To Part IV, Item 53)" value={s2Total} disabled bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule 3 – Creditable VAT Withheld (Attach additional sheet/s, if necessary)" />
      <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr 140px 150px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9.5px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>(A) Period Covered</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(B) Name of Withholding Agent</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(C) Income Payment</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(D) VAT Withheld</div>
      </div>
      {s3Rows.map(row => (
        <div key={row.r} style={{ display: 'grid', gridTemplateColumns: '120px 1fr 140px 150px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
          <div style={{ padding: '2px' }}><FormTextInput value={getExtraStr(`v2550_s3_${row.r}_A`)} onChange={v => setExtra(`v2550_s3_${row.r}_A`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`v2550_s3_${row.r}_B`)} onChange={v => setExtra(`v2550_s3_${row.r}_B`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`v2550_s3_${row.r}_C`, 0)} onChange={v => setExtra(`v2550_s3_${row.r}_C`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.amt} onChange={v => setExtra(`v2550_s3_${row.r}_D`, v)} disabled={fieldsLocked} /></div>
        </div>
      ))}
      <SingleMoneyRow itemNo="Tot" label="Total Creditable VAT Withheld (Column D - To Part II, Item 16)" value={s3Total} disabled bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule 4 – Advance VAT Payment (Attach additional sheet/s, if necessary)" />
      <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 1fr 110px 140px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9.5px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>(A) Period Covered</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(B) Name of Miller</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(C) Name of Taxpayer</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(D) OR / Ref No.</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(E) Amount Paid</div>
      </div>
      {s4Rows.map(row => (
        <div key={row.r} style={{ display: 'grid', gridTemplateColumns: '110px 1fr 1fr 110px 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER }}>
          <div style={{ padding: '2px' }}><FormTextInput value={getExtraStr(`v2550_s4_${row.r}_A`)} onChange={v => setExtra(`v2550_s4_${row.r}_A`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`v2550_s4_${row.r}_B`)} onChange={v => setExtra(`v2550_s4_${row.r}_B`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`v2550_s4_${row.r}_C`)} onChange={v => setExtra(`v2550_s4_${row.r}_C`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`v2550_s4_${row.r}_D`)} onChange={v => setExtra(`v2550_s4_${row.r}_D`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.amt} onChange={v => setExtra(`v2550_s4_${row.r}_E`, v)} disabled={fieldsLocked} /></div>
        </div>
      ))}
      <SingleMoneyRow itemNo="Tot" label="Total Advance VAT Payment (To Part II, Item 17)" value={s4Total} disabled bold fieldsLocked={fieldsLocked} />

      {renderBottomControls()}
    </div>,
  ];
}
