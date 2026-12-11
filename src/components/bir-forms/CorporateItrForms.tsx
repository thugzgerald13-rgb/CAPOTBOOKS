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
  QuadMoneyRow,
  type FormRendererContext,
} from './birFormPrimitives';

const CORP_ITEMIZED_DEDUCTIONS: Array<[string, string]> = [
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
  ['17a', 'Others — Communication, Light and Water'],
  ['17b', 'Others — Management and Consultancy Fees'],
  ['17c', 'Others — Professional Fees'],
  ['17d', 'Others — Advertising and Promotions'],
  ['17e', 'Others — Janitorial and Messengerial Services'],
  ['17f', 'Others — Security Services'],
  ['17g', 'Others — Repairs and Maintenance'],
  ['17h', 'Others — Office Supplies'],
  ['17i', 'Others — Miscellaneous Operating Expenses'],
];

function CorpPeriodHeader(ctx: FormRendererContext, opts: { showQuarter?: boolean; prefix: string }) {
  const { draft, fieldsLocked, updateDraft, year, quarter, getExtraStr, setExtra } = ctx;
  const p = opts.prefix;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: opts.showQuarter ? '130px 125px 150px 120px 1fr' : '150px 135px 120px 120px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div><strong>1</strong> Fiscal / Calendar</div>
        <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
          <label><input type="radio" checked={getExtraStr(`${p}_cal`, 'calendar') === 'calendar'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_cal`, 'calendar')} /> Calendar</label>
          <label><input type="radio" checked={getExtraStr(`${p}_cal`, 'calendar') === 'fiscal'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_cal`, 'fiscal')} /> Fiscal</label>
        </div>
      </div>
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div><strong>2</strong> Year Ended (MM/YYYY)</div>
        <FormTextInput value={getExtraStr(`${p}_ye`, `12/${year}`)} onChange={v => setExtra(`${p}_ye`, v)} disabled={fieldsLocked} width={82} align="center" />
      </div>
      {opts.showQuarter && (
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>3</strong> Quarter</div>
          <div style={{ display: 'flex', gap: '6px', marginTop: '2px' }}>
            {[1, 2, 3].map(q => (
              <label key={q}><input type="radio" checked={quarter === q} disabled /> {q === 1 ? '1st' : q === 2 ? '2nd' : '3rd'}</label>
            ))}
          </div>
        </div>
      )}
      <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
        <div><strong>{opts.showQuarter ? '4' : '3'}</strong> Amended?</div>
        <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
          <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
          <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
        </div>
      </div>
      <div style={{ padding: '4px 8px' }}>
        <div><strong>{opts.showQuarter ? '5' : '4'}</strong> Short Period? / ATC</div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '2px' }}>
          <label><input type="checkbox" checked={getExtraStr(`${p}_short`) === 'yes'} disabled={fieldsLocked} onChange={e => setExtra(`${p}_short`, e.target.checked ? 'yes' : 'no')} /> Short Period</label>
          <FormTextInput value={getExtraStr(`${p}_atc`, draft.atcRows[0]?.atcCode || 'IC010')} onChange={v => setExtra(`${p}_atc`, v)} disabled={fieldsLocked} width={76} align="center" />
        </div>
      </div>
    </div>
  );
}

function CorpBackgroundBlock(ctx: FormRendererContext, opts: { prefix: string; showDeduction?: boolean; showExemptLegal?: boolean }) {
  const { draft, fieldsLocked, updateDraft, getExtraStr, setExtra } = ctx;
  const p = opts.prefix;
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: '295px 110px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>6</strong> Taxpayer Identification Number (TIN)</div>
          <div style={{ display: 'flex', gap: '3px', alignItems: 'center', marginTop: '2px' }}>
            <FormTextInput value={draft.tin1} onChange={v => updateDraft('tin1', v)} disabled={fieldsLocked} width={42} align="center" />-
            <FormTextInput value={draft.tin2} onChange={v => updateDraft('tin2', v)} disabled={fieldsLocked} width={42} align="center" />-
            <FormTextInput value={draft.tin3} onChange={v => updateDraft('tin3', v)} disabled={fieldsLocked} width={42} align="center" />-
            <FormTextInput value={draft.branchCode} onChange={v => updateDraft('branchCode', v)} disabled={fieldsLocked} width={58} align="center" />
          </div>
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>7</strong> RDO Code</div>
          <FormTextInput value={draft.rdoCode} onChange={v => updateDraft('rdoCode', v)} disabled={fieldsLocked} width={65} align="center" />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>8</strong> Date of Incorporation / Organization (MM/DD/YYYY)</div>
          <FormTextInput value={getExtraStr(`${p}_inc_date`)} onChange={v => setExtra(`${p}_inc_date`, v)} disabled={fieldsLocked} width={140} placeholder="MM/DD/YYYY" />
        </div>
      </div>

      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontSize: '10px' }}>
        <div><strong>9</strong> Registered Name (As shown in SEC / DTI / CDA Certificate of Registration)</div>
        <FormTextInput value={draft.taxpayerName} onChange={v => updateDraft('taxpayerName', v)} disabled={fieldsLocked} width="99%" />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>10</strong> Registered Address</div>
          <FormTextInput value={draft.registeredAddress} onChange={v => updateDraft('registeredAddress', v)} disabled={fieldsLocked} width="99%" />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>10A</strong> ZIP Code</div>
          <FormTextInput value={draft.zipCode} onChange={v => updateDraft('zipCode', v)} disabled={fieldsLocked} width={74} align="center" />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '190px 1fr 220px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>11</strong> Contact Number</div>
          <FormTextInput value={draft.contactNumber} onChange={v => updateDraft('contactNumber', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>12</strong> Email Address</div>
          <FormTextInput value={draft.emailAddress} onChange={v => updateDraft('emailAddress', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>12A</strong> Main Line of Business / PSIC</div>
          <FormTextInput value={getExtraStr(`${p}_psic`)} onChange={v => setExtra(`${p}_psic`, v)} disabled={fieldsLocked} />
        </div>
      </div>

      {opts.showDeduction && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
          <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
            <div><strong>13</strong> Method of Deduction</div>
            <div style={{ display: 'flex', gap: '16px', marginTop: '2px' }}>
              <label><input type="radio" checked={draft.itrDeductionMode === 'itemized'} disabled={fieldsLocked} onChange={() => updateDraft('itrDeductionMode', 'itemized')} /> Itemized Deductions [Sec. 34(A)-(J)]</label>
              <label><input type="radio" checked={draft.itrDeductionMode === 'osd'} disabled={fieldsLocked} onChange={() => updateDraft('itrDeductionMode', 'osd')} /> Optional Standard Deduction (OSD - 40%)</label>
            </div>
          </div>
          <div style={{ padding: '4px 8px' }}>
            <div><strong>13A</strong> Corporate Tax Rate (CREATE)</div>
            <div style={{ display: 'flex', gap: '12px', marginTop: '2px' }}>
              <label><input type="radio" checked={getExtraStr(`${p}_rate`, '25') === '20'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_rate`, '20')} /> 20% (MSME)</label>
              <label><input type="radio" checked={getExtraStr(`${p}_rate`, '25') !== '20'} disabled={fieldsLocked} onChange={() => setExtra(`${p}_rate`, '25')} /> 25% (Regular)</label>
            </div>
          </div>
        </div>
      )}

      {opts.showExemptLegal && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
          <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
            <div><strong>14</strong> Legal Basis of Tax Relief / Exemption</div>
            <FormTextInput value={getExtraStr(`${p}_legal`)} onChange={v => setExtra(`${p}_legal`, v)} disabled={fieldsLocked} placeholder="e.g. NIRC Sec. 30 / RA 9520 / GPP" />
          </div>
          <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
            <div><strong>15</strong> Investment Promotion Agency (IPA) / Reg. Agency</div>
            <FormTextInput value={getExtraStr(`${p}_ipa`)} onChange={v => setExtra(`${p}_ipa`, v)} disabled={fieldsLocked} />
          </div>
          <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
            <div><strong>16</strong> Certificate / Reg. No.</div>
            <FormTextInput value={getExtraStr(`${p}_regno`)} onChange={v => setExtra(`${p}_regno`, v)} disabled={fieldsLocked} />
          </div>
          <div style={{ padding: '4px 8px' }}>
            <div><strong>17</strong> Effectivity (From - To)</div>
            <FormTextInput value={getExtraStr(`${p}_eff`)} onChange={v => setExtra(`${p}_eff`, v)} disabled={fieldsLocked} />
          </div>
        </div>
      )}
    </>
  );
}

/* ============================================================================
 * 1. BIR FORM 1702Q — Quarterly Income Tax Return (Corporations/Partnerships) — 3 Pages
 * ============================================================================ */
export function render1702QPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;
  const rcitRate = getExtraStr('1702q_rate', '25') === '20' ? 0.20 : 0.25;

  // Schedule 1 Special/Exempt
  const spSales = getExtraNum('1702q_s1_1');
  const spCos = getExtraNum('1702q_s1_2');
  const spGross = Math.max(0, round2(spSales - spCos));
  const spDed = getExtraNum('1702q_s1_4');
  const spTaxable = Math.max(0, round2(spGross - spDed + getExtraNum('1702q_s1_6') + getExtraNum('1702q_s1_8')));
  const spRate = getExtraNum('1702q_s1_rate', 5) / 100;
  const spTaxDue = round2(spTaxable * spRate);

  // Schedule 2 Regular/Normal
  const regSales = draft.itrSalesReceipts;
  const regCos = draft.itrDeductionMode === 'osd' ? 0 : draft.itrCostOfSalesServices;
  const regGross = Math.max(0, round2(regSales - regCos));
  const regDed = draft.itrDeductionMode === 'osd' ? round2(regGross * 0.4) : draft.itrOrdinaryItemizedDeductions;
  const regOther = draft.itrOtherTaxableIncome;
  const regPrevQ = getExtraNum('1702q_s2_8');
  const regTaxable = Math.max(0, round2(regGross - regDed + regOther + regPrevQ));
  const regRcit = round2(regTaxable * rcitRate);

  // Schedule 3 MCIT (2% under CREATE)
  const mcitGrossCum = round2(regGross + regOther + getExtraNum('1702q_s3_2'));
  const mcitDue = getExtraStr('1702q_mcit_on') === 'yes' ? round2(mcitGrossCum * 0.02) : 0;
  const normalTaxDue = Math.max(regRcit, mcitDue);

  // Schedule 4 Tax Credits
  const c1 = draft.itrPriorYearExcessCredits;
  const c2 = draft.itrPriorQuartersTaxPaid;
  const c3 = getExtraNum('1702q_c3');
  const c4 = draft.creditableTaxWithheld2307;
  const c5 = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const c6 = draft.otherTaxCredits;
  const totCred = round2(c1 + c2 + c3 + c4 + c5 + c6);

  const totalTaxDue = round2(spTaxDue + normalTaxDue);
  const netPayable = round2(totalTaxDue - totCred);
  const totPen = round2(draft.surcharge + draft.interest + draft.compromise);
  const grandTotal = round2(netPayable + totPen);

  const atcTable: Array<[string, string, string]> = [
    ['IC010', 'Domestic Corporation — Regular / Normal Rate', '25% / 20% MSME'],
    ['IC011', 'Proprietary Educational Institutions / Non-Profit Hospitals', '10%'],
    ['IC020', 'Taxable Partnership', '25% / 20% MSME'],
    ['IC030', 'Exempt Corporation (Sec. 30 / Cooperatives / GPP)', '0%'],
    ['IC031', 'Non-Stock, Non-Profit Organizations', '0%'],
    ['IC055', 'Minimum Corporate Income Tax (MCIT)', '2%'],
    ['IC070', 'Resident Foreign Corporation — Regular', '25%'],
    ['IC080', 'Regional Operating Headquarters (ROHQ)', '25%'],
    ['IC101', 'Offshore Banking Units / FCDUs', 'Special / 25%'],
    ['IC190', 'Special Rate / PEZA / BOI Registered Enterprise (5% GIE)', '5% GIE'],
  ];

  return [
    // PAGE 1
    <div key="1702q-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {CorpPeriodHeader(ctx, { showQuarter: true, prefix: '1702q' })}
      <PartBanner title="Part I - Background Information (Items 1 to 13A)" />
      {CorpBackgroundBlock(ctx, { prefix: '1702q', showDeduction: true })}

      <PartBanner title="Part II - Total Tax Payable (Items 14 to 25)" />
      <SingleMoneyRow itemNo="14" label={<>Income Tax Due — Regular / Normal Rate <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Schedule 2 / Schedule 3)</button></>} value={normalTaxDue} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="15" label="Income Tax Due — Special / Exempt Rate (From Schedule 1, Item 13)" value={spTaxDue} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="16" label="Total Income Tax Due (Sum of Items 14 and 15)" value={totalTaxDue} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="17" label={<>Less: Total Tax Credits / Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Schedule 4, Item 7)</button></>} value={totCred} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18" label="Net Tax Payable / (Overpayment) (Item 16 Less Item 17)" value={netPayable} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="21" label="Add: Penalties — Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="22" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="23" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="24" label="Total Penalties (Sum of Items 21 to 23)" value={totPen} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="25" label="TOTAL AMOUNT PAYABLE / (Overpayment) (Sum of Items 18 and 24)" value={grandTotal} disabled bold fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 27, true)}
      {renderBottomControls()}
    </div>,

    // PAGE 2
    <div key="1702q-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Part IV - Computation of Tax" />
      <SubBanner title="Schedule 1 - Declaration This Quarter (Special / Exempt Rate — Items 1 to 13)" />
      <SingleMoneyRow itemNo="1" label="Sales / Revenues / Receipts / Fees (Special / Exempt)" value={spSales} onChange={v => setExtra('1702q_s1_1', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Less: Cost of Sales / Services" value={spCos} onChange={v => setExtra('1702q_s1_2', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="3" label="Gross Income from Operation (Item 1 Less Item 2)" value={spGross} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="4" label="Less: Deductions (if applicable)" value={spDed} onChange={v => setExtra('1702q_s1_4', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="6" label="Add: Other Taxable Income" value={getExtraNum('1702q_s1_6')} onChange={v => setExtra('1702q_s1_6', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="8" label="Add: Taxable Income Previous Quarter/s" value={getExtraNum('1702q_s1_8')} onChange={v => setExtra('1702q_s1_8', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Total Taxable Income to Date (Special / Exempt)" value={spTaxable} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="13" label={`Income Tax Due — Special Rate (${(spRate * 100).toFixed(0)}%) (To Part II, Item 15)`} value={spTaxDue} disabled bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule 2 - Declaration This Quarter (Regular / Normal Rate — Items 1 to 13)" />
      <SingleMoneyRow itemNo="1" label="Sales / Revenues / Receipts / Fees" value={regSales} onChange={v => updateDraft('itrSalesReceipts', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Less: Cost of Sales / Services" value={regCos} onChange={v => updateDraft('itrCostOfSalesServices', v)} disabled={draft.itrDeductionMode === 'osd'} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="3" label="Gross Income from Operation (Item 1 Less Item 2)" value={regGross} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="4" label="Less: Allowable Deductions (Itemized or 40% OSD)" value={regDed} onChange={v => updateDraft('itrOrdinaryItemizedDeductions', v)} disabled={draft.itrDeductionMode === 'osd'} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="6" label="Add: Non-Operating and Other Taxable Income" value={regOther} onChange={v => updateDraft('itrOtherTaxableIncome', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="8" label="Add: Taxable Income Previous Quarter/s" value={regPrevQ} onChange={v => setExtra('1702q_s2_8', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Total Taxable Income to Date" value={regTaxable} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="13" label={`Normal Income Tax Due (${(rcitRate * 100).toFixed(0)}% of Item 10)`} value={regRcit} disabled bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule 3 - Computation of Minimum Corporate Income Tax (MCIT — 2% under CREATE)" />
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontSize: '10px' }}>
        <label>
          <input type="checkbox" checked={getExtraStr('1702q_mcit_on') === 'yes'} disabled={fieldsLocked} onChange={e => setExtra('1702q_mcit_on', e.target.checked ? 'yes' : 'no')} /> Subject to MCIT (4th taxable year immediately following commencement of operations)
        </label>
      </div>
      <SingleMoneyRow itemNo="2" label="Gross Income Previous Quarter/s" value={getExtraNum('1702q_s3_2')} onChange={v => setExtra('1702q_s3_2', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="3" label="Total Cumulative Gross Income for MCIT" value={mcitGrossCum} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="6" label="Minimum Corporate Income Tax (2% of Item 3)" value={mcitDue} disabled bold fieldsLocked={fieldsLocked} />

      <SubBanner title="Schedule 4 - Tax Credits / Payments (Items 1 to 7)" />
      <SingleMoneyRow itemNo="1" label="Prior Year's Excess Credits Other Than MCIT" value={c1} onChange={v => updateDraft('itrPriorYearExcessCredits', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Tax Payments for the Previous Quarter/s" value={c2} onChange={v => updateDraft('itrPriorQuartersTaxPaid', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="3" label="Creditable Tax Withheld for the Previous Quarter/s" value={c3} onChange={v => setExtra('1702q_c3', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="4" label="Creditable Tax Withheld per BIR Form No. 2307 for this Quarter" value={c4} onChange={v => updateDraft('creditableTaxWithheld2307', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="5" label="Tax Paid in Return Previously Filed, if Amended" value={c5} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="6" label="Other Tax Credits / Payments" value={c6} onChange={v => updateDraft('otherTaxCredits', v)} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="7" label="Total Tax Credits / Payments (To Part II, Item 17)" value={totCred} disabled bold fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 3 — Official ATC Reference Table
    <div key="1702q-p3">
      <OfficialPageHeader meta={meta} pageNumber={3} />
      <PartBanner title="Alphanumeric Tax Code (ATC) Reference Table — BIR Form No. 1702Q" />
      <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr 140px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '10px', textAlign: 'center' }}>
        <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>ATC</div>
        <div style={{ borderRight: CELL_BORDER, padding: '4px' }}>Description / Taxpayer Classification</div>
        <div style={{ padding: '4px' }}>Tax Rate</div>
      </div>
      {atcTable.map(([code, desc, rate]) => (
        <div key={code} style={{ display: 'grid', gridTemplateColumns: '90px 1fr 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
          <div style={{ borderRight: CELL_BORDER, padding: '4px 6px', fontWeight: 700, textAlign: 'center' }}>{code}</div>
          <div style={{ borderRight: CELL_BORDER, padding: '4px 8px' }}>{desc}</div>
          <div style={{ padding: '4px 6px', textAlign: 'center' }}>{rate}</div>
        </div>
      ))}
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 2. BIR FORM 1702-RT — Annual Income Tax Return (Regular Rate) — 4 PAGES
 * ============================================================================ */
export function render1702RTPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;
  const rcitRate = getExtraStr('1702rt_rate', '25') === '20' ? 0.20 : 0.25;

  // Schedule I Ordinary Itemized Deductions
  const sched1Sum = CORP_ITEMIZED_DEDUCTIONS.reduce((s, [k]) => s + getExtraNum(`1702rt_s1_${k}`), 0);
  const sched1Tot = sched1Sum > 0 ? round2(sched1Sum) : draft.itrOrdinaryItemizedDeductions;

  // Schedule II Special Allowable
  const sched2Tot = round2([1, 2, 3, 4].reduce((s, i) => s + getExtraNum(`1702rt_s2_${i}`), 0)) || draft.itrSpecialDeductions;

  // Schedule III NOLCO
  const nolco = getExtraNum('1702rt_nolco', draft.itrNolco);

  // Part IV Computation of Tax (Items 27-56)
  const netSales = Math.max(0, round2(draft.itrSalesReceipts - draft.itrSalesReturnsDiscounts));
  const cos = draft.itrDeductionMode === 'osd' ? 0 : draft.itrCostOfSalesServices;
  const grossIncOp = Math.max(0, round2(netSales - cos));
  const totGrossInc = round2(grossIncOp + draft.itrOtherTaxableIncome);
  const osdDed = draft.itrDeductionMode === 'osd' ? round2(totGrossInc * 0.4) : 0;
  const totDed = draft.itrDeductionMode === 'osd' ? osdDed : round2(sched1Tot + sched2Tot + nolco);
  const netTaxable = Math.max(0, round2(totGrossInc - totDed));
  const rcitDue = round2(netTaxable * rcitRate);
  const mcitDue = getExtraStr('1702rt_mcit_on') === 'yes' ? round2(totGrossInc * 0.02) : 0;
  const taxDue = Math.max(rcitDue, mcitDue);

  // Tax Credits (Items 44-55)
  const totCred = round2(
    draft.itrPriorYearExcessCredits +
    draft.itrPriorQuartersTaxPaid +
    getExtraNum('1702rt_46') +
    draft.creditableTaxWithheld2307 +
    (draft.amendedReturn ? draft.taxPaidInPrevReturn : 0) +
    draft.otherTaxCredits
  );
  const netPayable = round2(taxDue - totCred);
  const totPen = round2(draft.surcharge + draft.interest + draft.compromise);
  const grandTotal = round2(netPayable + totPen);

  return [
    // PAGE 1
    <div key="1702rt-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {CorpPeriodHeader(ctx, { prefix: '1702rt' })}
      <PartBanner title="Part I - Background Information (Items 1 to 13)" />
      {CorpBackgroundBlock(ctx, { prefix: '1702rt', showDeduction: true })}

      <PartBanner title="Part II - Total Tax Payable (Items 14 to 21)" note="(DO NOT enter Centavos)" />
      <SingleMoneyRow itemNo="14" label={<>Total Income Tax Due <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part IV, Item 43)</button></>} value={taxDue} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="15" label={<>Less: Total Tax Credits / Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Part IV, Item 55)</button></>} value={totCred} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="16" label="Net Tax Payable / (Overpayment) (Item 14 Less Item 15)" value={netPayable} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="17" label="Add: Penalties — Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="19" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="20" label="Total Penalties (Sum of Items 17 to 19)" value={totPen} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="21" label="TOTAL AMOUNT PAYABLE / (Overpayment) (Sum of Items 16 and 20)" value={grandTotal} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 23, true)}
      {renderBottomControls()}
    </div>,

    // PAGE 2
    <div key="1702rt-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Part IV - Computation of Tax (Items 27 to 56)" />
      <SingleMoneyRow itemNo="27" label="Sales / Revenues / Receipts / Fees" value={draft.itrSalesReceipts} onChange={v => updateDraft('itrSalesReceipts', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="28" label="Less: Sales Returns, Allowances and Discounts" value={draft.itrSalesReturnsDiscounts} onChange={v => updateDraft('itrSalesReturnsDiscounts', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="29" label="Net Sales / Revenues / Receipts / Fees (Item 27 Less Item 28)" value={netSales} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="30" label="Less: Cost of Sales / Services" value={cos} onChange={v => updateDraft('itrCostOfSalesServices', v)} disabled={draft.itrDeductionMode === 'osd'} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="31" label="Gross Income from Operation (Item 29 Less Item 30)" value={grossIncOp} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="32" label="Add: Other Taxable Income Not Subjected to Final Tax" value={draft.itrOtherTaxableIncome} onChange={v => updateDraft('itrOtherTaxableIncome', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="33" label="Total Gross Income (Sum of Items 31 and 32)" value={totGrossInc} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="34" label="Less: Ordinary Allowable Itemized Deductions (From Page 3 Schedule I, Item 18)" value={sched1Tot} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="35" label="Special Allowable Itemized Deductions (From Page 3 Schedule II, Item 5)" value={sched2Tot} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="36" label="Allowance for NOLCO (From Page 4 Schedule III, Item 8)" value={nolco} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="38" label="Optional Standard Deduction (OSD - 40% of Item 33)" value={osdDed} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="39" label="Net Taxable Income / (Loss) (Item 33 Less Total Deductions)" value={netTaxable} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="41" label={`Income Tax Due — Regular Rate (${(rcitRate * 100).toFixed(0)}% of Item 39)`} value={rcitDue} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="42" label="Minimum Corporate Income Tax (MCIT — 2% of Item 33, if applicable)" value={mcitDue} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="43" label="Total Income Tax Due (Higher of Item 41 or Item 42) (To Part II, Item 14)" value={taxDue} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <SubBanner title="Less: Tax Credits / Payments (Items 44 to 55)" />
      <SingleMoneyRow itemNo="44" label="Prior Year's Excess Credits Other Than MCIT" value={draft.itrPriorYearExcessCredits} onChange={v => updateDraft('itrPriorYearExcessCredits', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="45" label="Income Tax Payment under MCIT / Regular from Previous Quarter/s" value={draft.itrPriorQuartersTaxPaid} onChange={v => updateDraft('itrPriorQuartersTaxPaid', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="46" label="Creditable Tax Withheld from Previous Quarter/s per BIR Form No. 2307" value={getExtraNum('1702rt_46')} onChange={v => setExtra('1702rt_46', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="47" label="Creditable Tax Withheld per BIR Form No. 2307 for the 4th Quarter" value={draft.creditableTaxWithheld2307} onChange={v => updateDraft('creditableTaxWithheld2307', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="49" label="Tax Paid in Return Previously Filed, if this is an Amended Return" value={draft.amendedReturn ? draft.taxPaidInPrevReturn : 0} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="53" label="Other Tax Credits / Payments" value={draft.otherTaxCredits} onChange={v => updateDraft('otherTaxCredits', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="55" label="Total Tax Credits / Payments (To Part II, Item 15)" value={totCred} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part V - Tax Relief Availment (Items 57 to 59)" />
      <SingleMoneyRow itemNo="57" label="Special Allowable Itemized Deductions × Tax Rate" value={round2(sched2Tot * rcitRate)} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="58" label="Add: Special Tax Credit" value={getExtraNum('1702rt_58')} onChange={v => setExtra('1702rt_58', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="59" label="Total Tax Relief Availment (Sum of Items 57 and 58)" value={round2(sched2Tot * rcitRate + getExtraNum('1702rt_58'))} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 3
    <div key="1702rt-p3">
      <OfficialPageHeader meta={meta} pageNumber={3} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Part VI - Schedules: Schedule I - Ordinary Allowable Itemized Deductions (Items 1 to 18)" />
      {CORP_ITEMIZED_DEDUCTIONS.map(([k, lbl]) => (
        <SingleMoneyRow key={k} itemNo={k} label={lbl} value={getExtraNum(`1702rt_s1_${k}`)} onChange={v => setExtra(`1702rt_s1_${k}`, v)} wholePeso fieldsLocked={fieldsLocked} />
      ))}
      <SingleMoneyRow itemNo="18" label="Total Ordinary Allowable Itemized Deductions (To Part IV, Item 34)" value={sched1Tot} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule II - Special Allowable Itemized Deductions (Items 1 to 5)" />
      {[1, 2, 3, 4].map(i => (
        <SingleMoneyRow key={i} itemNo={String(i)} label={`Special Deduction ${i} (Specify Legal Basis)`} value={getExtraNum(`1702rt_s2_${i}`)} onChange={v => setExtra(`1702rt_s2_${i}`, v)} specifyValue={getExtraStr(`1702rt_s2_${i}_law`)} onChangeSpecify={v => setExtra(`1702rt_s2_${i}_law`, v)} wholePeso fieldsLocked={fieldsLocked} />
      ))}
      <SingleMoneyRow itemNo="5" label="Total Special Allowable Itemized Deductions (To Part IV, Item 35)" value={sched2Tot} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 4
    <div key="1702rt-p4">
      <OfficialPageHeader meta={meta} pageNumber={4} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Schedule III & IIIA - Computation of Net Operating Loss Carry-Over (NOLCO) (Items 1 to 8)" />
      <SingleMoneyRow itemNo="8" label="Total NOLCO Applied Current Year (To Part IV, Item 36)" value={nolco} onChange={v => setExtra('1702rt_nolco', v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule IV - Computation of Minimum Corporate Income Tax (MCIT) (Items 1 to 4)" />
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontSize: '10px' }}>
        <label>
          <input type="checkbox" checked={getExtraStr('1702rt_mcit_on') === 'yes'} disabled={fieldsLocked} onChange={e => setExtra('1702rt_mcit_on', e.target.checked ? 'yes' : 'no')} /> Apply MCIT (2% of Gross Income under CREATE Law)
        </label>
      </div>
      <SingleMoneyRow itemNo="4" label="Excess MCIT Applied This Current Taxable Year" value={getExtraNum('1702rt_mcit_4')} onChange={v => setExtra('1702rt_mcit_4', v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule V - Reconciliation of Net Income per Books Against Taxable Income (Items 1 to 10)" />
      <SingleMoneyRow itemNo="1" label="Net Income / (Loss) per Books" value={getExtraNum('1702rt_r1')} onChange={v => setExtra('1702rt_r1', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Add: Non-Deductible Expenses / Taxable Other Income" value={getExtraNum('1702rt_r2')} onChange={v => setExtra('1702rt_r2', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="5" label="Less: Non-Taxable Income & Income Subjected to Final Tax" value={getExtraNum('1702rt_r5')} onChange={v => setExtra('1702rt_r5', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="7" label="Less: Special Deductions" value={sched2Tot} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Net Taxable Income / (Loss) (Reconciled)" value={round2(getExtraNum('1702rt_r1') + getExtraNum('1702rt_r2') - getExtraNum('1702rt_r5') - sched2Tot)} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 3. BIR FORM 1702-EX — Annual ITR (Exempt Corporations / GPP / Coops) — 3 PAGES
 * ============================================================================ */
export function render1702EXPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, renderBottomControls, renderJuratAndPayment } = ctx;

  const sched1Sum = CORP_ITEMIZED_DEDUCTIONS.reduce((s, [k]) => s + getExtraNum(`1702ex_s1_${k}`), 0);
  const sched1Tot = sched1Sum > 0 ? round2(sched1Sum) : draft.itrOrdinaryItemizedDeductions;
  const sched2Tot = round2([1, 2, 3, 4].reduce((s, i) => s + getExtraNum(`1702ex_s2_${i}`), 0)) || draft.itrSpecialDeductions;

  const netSales = Math.max(0, round2(draft.itrSalesReceipts - draft.itrSalesReturnsDiscounts));
  const grossInc = Math.max(0, round2(netSales - draft.itrCostOfSalesServices));
  const totGross = round2(grossInc + draft.itrOtherTaxableIncome);
  const netExemptInc = Math.max(0, round2(totGross - sched1Tot - sched2Tot));
  const totPen = round2(draft.surcharge + draft.interest + draft.compromise);

  return [
    <div key="1702ex-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {CorpPeriodHeader(ctx, { prefix: '1702ex' })}
      <PartBanner title="Part I - Background Information (Items 1 to 17)" />
      {CorpBackgroundBlock(ctx, { prefix: '1702ex', showExemptLegal: true })}

      <PartBanner title="Part II - Total Tax Payable (Items 18 to 22)" />
      <SingleMoneyRow itemNo="18" label="Total Income Tax Due (Exempt — 0% Tax Rate)" value={0} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="19" label="Add: Penalties — Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="20" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="21" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="22" label="TOTAL AMOUNT PAYABLE (Penalties Only, if Late Filing)" value={totPen} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 24, true)}
      {renderBottomControls()}
    </div>,

    <div key="1702ex-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Part IV - Computation of Tax (Exempt Regime — 0% Tax Rate) (Items 28 to 51)" />
      <SingleMoneyRow itemNo="28" label="Sales / Revenues / Receipts / Fees" value={draft.itrSalesReceipts} onChange={v => updateDraft('itrSalesReceipts', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="29" label="Less: Sales Returns, Allowances and Discounts" value={draft.itrSalesReturnsDiscounts} onChange={v => updateDraft('itrSalesReturnsDiscounts', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="30" label="Net Sales / Revenues / Receipts / Fees" value={netSales} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="31" label="Less: Cost of Sales / Services" value={draft.itrCostOfSalesServices} onChange={v => updateDraft('itrCostOfSalesServices', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="32" label="Gross Income from Operation" value={grossInc} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="33" label="Add: Other Exempt Income" value={draft.itrOtherTaxableIncome} onChange={v => updateDraft('itrOtherTaxableIncome', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="34" label="Total Gross Income" value={totGross} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="35" label="Less: Ordinary Allowable Itemized Deductions (From Page 3 Schedule 1)" value={sched1Tot} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="36" label="Special Allowable Itemized Deductions (From Page 3 Schedule 2)" value={sched2Tot} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="39" label="Net Taxable / Exempt Income" value={netExemptInc} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="40" label="Applicable Income Tax Rate — 0% (EXEMPT)" value={0} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="51" label="Total Income Tax Due (To Part II, Item 18)" value={0} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Part V - Tax Relief Availment (Items 52 to 54)" />
      <SingleMoneyRow itemNo="52" label="Regular Income Tax Otherwise Due (25% of Item 39)" value={round2(netExemptInc * 0.25)} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="54" label="Total Tax Relief Availed" value={round2(netExemptInc * 0.25)} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    <div key="1702ex-p3">
      <OfficialPageHeader meta={meta} pageNumber={3} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Part VI - Schedule 1: Ordinary Allowable Itemized Deductions (Items 1 to 18)" />
      {CORP_ITEMIZED_DEDUCTIONS.map(([k, lbl]) => (
        <SingleMoneyRow key={k} itemNo={k} label={lbl} value={getExtraNum(`1702ex_s1_${k}`)} onChange={v => setExtra(`1702ex_s1_${k}`, v)} wholePeso fieldsLocked={fieldsLocked} />
      ))}
      <SingleMoneyRow itemNo="18" label="Total Ordinary Allowable Itemized Deductions" value={sched1Tot} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 2 - Special Allowable Itemized Deductions (Items 1 to 5)" />
      {[1, 2, 3, 4].map(i => (
        <SingleMoneyRow key={i} itemNo={String(i)} label={`Special Deduction ${i}`} value={getExtraNum(`1702ex_s2_${i}`)} onChange={v => setExtra(`1702ex_s2_${i}`, v)} specifyValue={getExtraStr(`1702ex_s2_${i}_law`)} onChangeSpecify={v => setExtra(`1702ex_s2_${i}_law`, v)} wholePeso fieldsLocked={fieldsLocked} />
      ))}
      <SingleMoneyRow itemNo="5" label="Total Special Allowable Itemized Deductions" value={sched2Tot} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 3 - Reconciliation of Net Income per Books Against Taxable Income (Items 1 to 10)" />
      <SingleMoneyRow itemNo="1" label="Net Income / (Loss) per Books" value={getExtraNum('1702ex_r1')} onChange={v => setExtra('1702ex_r1', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Net Exempt Income / (Loss) (Reconciled)" value={netExemptInc} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}

/* ============================================================================
 * 4. BIR FORM 1702-MX — Annual ITR (Mixed Income / Multiple Tax Regimes) — 4 PAGES
 * ============================================================================ */
export function render1702MXPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, draft, fieldsLocked, getExtraNum, getExtraStr, setExtra, updateDraft, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;

  // 3 Regimes: 0 = Exempt, 1 = Special (e.g. 5% GIE), 2 = Regular (25%)
  const getCol = (row: string, col: 0 | 1 | 2, fallback = 0) => getExtraNum(`1702mx_${row}_c${col}`, fallback);
  const setCol = (row: string, col: 0 | 1 | 2, val: number) => setExtra(`1702mx_${row}_c${col}`, val);

  const r1: [number, number, number] = [getCol('r1', 0), getCol('r1', 1, draft.itrSalesReceipts), getCol('r1', 2)];
  const r2: [number, number, number] = [getCol('r2', 0), getCol('r2', 1, draft.itrSalesReturnsDiscounts), getCol('r2', 2)];
  const r3: [number, number, number] = [Math.max(0, r1[0] - r2[0]), Math.max(0, r1[1] - r2[1]), Math.max(0, r1[2] - r2[2])];
  const r4: [number, number, number] = [getCol('r4', 0), getCol('r4', 1, draft.itrCostOfSalesServices), getCol('r4', 2)];
  const r5: [number, number, number] = [Math.max(0, r3[0] - r4[0]), Math.max(0, r3[1] - r4[1]), Math.max(0, r3[2] - r4[2])];
  const r6: [number, number, number] = [getCol('r6', 0), getCol('r6', 1, draft.itrOtherTaxableIncome), getCol('r6', 2)];
  const r7: [number, number, number] = [r5[0] + r6[0], r5[1] + r6[1], r5[2] + r6[2]];
  const r8: [number, number, number] = [getCol('r8', 0), getCol('r8', 1), getCol('r8', 2, draft.itrOrdinaryItemizedDeductions)];
  const r9: [number, number, number] = [getCol('r9', 0), getCol('r9', 1), getCol('r9', 2, draft.itrSpecialDeductions)];
  const r10: [number, number, number] = [0, getCol('r10', 1), getCol('r10', 2, draft.itrNolco)];
  const r12: [number, number, number] = [
    Math.max(0, r7[0] - r8[0] - r9[0]),
    Math.max(0, r7[1] - r8[1] - r9[1] - r10[1]),
    Math.max(0, r7[2] - r8[2] - r9[2] - r10[2]),
  ];

  const spRate = getExtraNum('1702mx_sp_rate', 5) / 100;
  const regRate = getExtraStr('1702mx_rate', '25') === '20' ? 0.20 : 0.25;
  const taxDueCols: [number, number, number] = [0, round2(r12[1] * spRate), round2(r12[2] * regRate)];
  const totalTaxDue = round2(taxDueCols[0] + taxDueCols[1] + taxDueCols[2]);

  const totCred = round2(
    draft.itrPriorYearExcessCredits +
    draft.itrPriorQuartersTaxPaid +
    getExtraNum('1702mx_c22') +
    draft.creditableTaxWithheld2307 +
    (draft.amendedReturn ? draft.taxPaidInPrevReturn : 0) +
    draft.otherTaxCredits
  );
  const netPayable = round2(totalTaxDue - totCred);
  const totPen = round2(draft.surcharge + draft.interest + draft.compromise);
  const grandTotal = round2(netPayable + totPen);

  const quad = (arr: [number, number, number]): [number, number, number, number] => [arr[0], arr[1], arr[2], round2(arr[0] + arr[1] + arr[2])];

  return [
    // PAGE 1
    <div key="1702mx-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      {CorpPeriodHeader(ctx, { prefix: '1702mx' })}
      <PartBanner title="Part I - Background Information (Items 1 to 13)" />
      {CorpBackgroundBlock(ctx, { prefix: '1702mx', showDeduction: true })}

      <PartBanner title="Part II - Total Tax Payable (Items 14 to 21)" note="(DO NOT enter Centavos)" />
      <SingleMoneyRow itemNo="14" label={<>Total Income Tax Due <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Page 2 Schedule 2, Item 19D)</button></>} value={totalTaxDue} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="15" label={<>Less: Total Tax Credits / Payments <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', fontSize: '10px' }}>(From Page 2 Schedule 3, Item 33)</button></>} value={totCred} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="16" label="Net Tax Payable / (Overpayment) (Item 14 Less Item 15)" value={netPayable} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="17" label="Add: Penalties — Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="19" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="20" label="Total Penalties (Sum of Items 17 to 19)" value={totPen} disabled wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="21" label="TOTAL AMOUNT PAYABLE / (Overpayment) (Sum of Items 16 and 20)" value={grandTotal} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III - Details of Payment', 23, true)}
      {renderBottomControls()}
    </div>,

    // PAGE 2
    <div key="1702mx-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Part IV - Schedule 1: Basis of Tax Relief (Items 1 to 6)" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>1</strong> Investment Promotion Agency (IPA)</div>
          <FormTextInput value={getExtraStr('1702mx_ipa')} onChange={v => setExtra('1702mx_ipa', v)} disabled={fieldsLocked} placeholder="e.g. PEZA / BOI / SBMA" />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>2</strong> Legal Basis (Law / R.A. No.)</div>
          <FormTextInput value={getExtraStr('1702mx_law')} onChange={v => setExtra('1702mx_law', v)} disabled={fieldsLocked} placeholder="e.g. RA 7916 / CREATE" />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div><strong>3</strong> Special Rate (%)</div>
          <FormMoneyInput value={getExtraNum('1702mx_sp_rate', 5)} onChange={v => setExtra('1702mx_sp_rate', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div><strong>4</strong> Effectivity</div>
          <FormTextInput value={getExtraStr('1702mx_eff')} onChange={v => setExtra('1702mx_eff', v)} disabled={fieldsLocked} />
        </div>
      </div>

      <PartBanner title="Schedule 2 - Computation of Tax per Tax Regime (Items 1 to 19)" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 112px 112px 112px 112px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontWeight: 700, fontSize: '9.5px', textAlign: 'center' }}>
        <div style={{ padding: '3px 6px', textAlign: 'left' }}>Particulars</div>
        <div style={{ borderLeft: CELL_BORDER, padding: '3px' }}>A. Exempt</div>
        <div style={{ borderLeft: CELL_BORDER, padding: '3px' }}>B. Special</div>
        <div style={{ borderLeft: CELL_BORDER, padding: '3px' }}>C. Regular</div>
        <div style={{ borderLeft: CELL_BORDER, padding: '3px' }}>D. Total</div>
      </div>
      <QuadMoneyRow itemNo="1" label="Sales / Revenues / Receipts / Fees" vals={quad(r1)} onChange={(c, v) => setCol('r1', c, v)} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="2" label="Less: Sales Returns, Allowances & Discounts" vals={quad(r2)} onChange={(c, v) => setCol('r2', c, v)} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="3" label="Net Sales / Revenues / Receipts / Fees" vals={quad(r3)} disabledCols={[true, true, true, true]} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="4" label="Less: Cost of Sales / Services" vals={quad(r4)} onChange={(c, v) => setCol('r4', c, v)} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="5" label="Gross Income from Operation" vals={quad(r5)} disabledCols={[true, true, true, true]} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="6" label="Add: Other Taxable Income" vals={quad(r6)} onChange={(c, v) => setCol('r6', c, v)} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="7" label="Total Gross Income" vals={quad(r7)} disabledCols={[true, true, true, true]} bold fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="8" label="Less: Ordinary Allowable Itemized Deductions" vals={quad(r8)} onChange={(c, v) => setCol('r8', c, v)} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="9" label="Special Allowable Itemized Deductions" vals={quad(r9)} onChange={(c, v) => setCol('r9', c, v)} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="10" label="Allowance for NOLCO" vals={quad(r10)} onChange={(c, v) => setCol('r10', c, v)} disabledCols={[true, false, false, true]} fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="12" label="Net Taxable Income / (Loss)" vals={quad(r12)} disabledCols={[true, true, true, true]} bold fieldsLocked={fieldsLocked} />
      <QuadMoneyRow itemNo="19" label="Income Tax Due per Regime (To Part II, Item 14)" vals={quad(taxDueCols)} disabledCols={[true, true, true, true]} bold fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 3 - Tax Credits / Payments (Items 20 to 33)" />
      <SingleMoneyRow itemNo="20" label="Prior Year's Excess Credits Other Than MCIT" value={draft.itrPriorYearExcessCredits} onChange={v => updateDraft('itrPriorYearExcessCredits', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="21" label="Income Tax Payment from Previous Quarter/s" value={draft.itrPriorQuartersTaxPaid} onChange={v => updateDraft('itrPriorQuartersTaxPaid', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="22" label="Creditable Tax Withheld Previous Quarter/s (2307)" value={getExtraNum('1702mx_c22')} onChange={v => setExtra('1702mx_c22', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="23" label="Creditable Tax Withheld 4th Quarter (2307)" value={draft.creditableTaxWithheld2307} onChange={v => updateDraft('creditableTaxWithheld2307', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="25" label="Tax Paid in Return Previously Filed (if Amended)" value={draft.amendedReturn ? draft.taxPaidInPrevReturn : 0} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="31" label="Other Tax Credits / Payments" value={draft.otherTaxCredits} onChange={v => updateDraft('otherTaxCredits', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="33" label="Total Tax Credits / Payments (To Part II, Item 15)" value={totCred} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 3
    <div key="1702mx-p3">
      <OfficialPageHeader meta={meta} pageNumber={3} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Schedule 4 - Tax Relief Availment (Items 1 to 7)" />
      <SingleMoneyRow itemNo="7" label="Total Tax Relief Availed (Exempt + Special Rate Savings)" value={round2(r12[0] * regRate + Math.max(0, r12[1] * (regRate - spRate)))} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 5 - Ordinary Allowable Itemized Deductions (Items 1 to 18)" />
      {CORP_ITEMIZED_DEDUCTIONS.slice(0, 16).map(([k, lbl]) => (
        <SingleMoneyRow key={k} itemNo={k} label={lbl} value={getExtraNum(`1702mx_s5_${k}`)} onChange={v => setExtra(`1702mx_s5_${k}`, v)} wholePeso fieldsLocked={fieldsLocked} />
      ))}
      <SingleMoneyRow itemNo="17" label="Others (Utilities, Professional Fees, Repairs, Supplies, Misc.)" value={getExtraNum('1702mx_s5_17')} onChange={v => setExtra('1702mx_s5_17', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18" label="Total Ordinary Allowable Itemized Deductions" value={round2(CORP_ITEMIZED_DEDUCTIONS.slice(0, 16).reduce((s, [k]) => s + getExtraNum(`1702mx_s5_${k}`), 0) + getExtraNum('1702mx_s5_17'))} disabled bold wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 6 - Special Allowable Itemized Deductions (Items 1 to 5)" />
      <SingleMoneyRow itemNo="5" label="Total Special Allowable Itemized Deductions" value={getExtraNum('1702mx_s6_5')} onChange={v => setExtra('1702mx_s6_5', v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 7 - Computation of NOLCO (Regular Rate — Items 1 to 3)" />
      <SingleMoneyRow itemNo="3" label="Net Operating Loss — Regular Rate" value={getExtraNum('1702mx_s7_3')} onChange={v => setExtra('1702mx_s7_3', v)} wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,

    // PAGE 4
    <div key="1702mx-p4">
      <OfficialPageHeader meta={meta} pageNumber={4} />
      <PageRepeatStrip draft={draft} label="Registered Name" />

      <PartBanner title="Schedule 7.1 - Available NOLCO (Regular Rate — Items 4 to 8)" />
      <SingleMoneyRow itemNo="8" label="Total NOLCO Applied Current Year (Regular)" value={r10[2]} onChange={v => setCol('r10', 2, v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 8 & 8.1 - Computation of NOLCO (Special Rate — Items 1 to 8)" />
      <SingleMoneyRow itemNo="8" label="Total NOLCO Applied Current Year (Special)" value={r10[1]} onChange={v => setCol('r10', 1, v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 9 - Computation of Minimum Corporate Income Tax (MCIT — Items 1 to 4)" />
      <SingleMoneyRow itemNo="4" label="Excess MCIT Applied This Current Taxable Year" value={getExtraNum('1702mx_s9_4')} onChange={v => setExtra('1702mx_s9_4', v)} wholePeso fieldsLocked={fieldsLocked} />

      <PartBanner title="Schedule 10 - Reconciliation of Net Income per Books Against Taxable Income (Items 1 to 10)" />
      <SingleMoneyRow itemNo="1" label="Net Income / (Loss) per Books" value={getExtraNum('1702mx_r10_1')} onChange={v => setExtra('1702mx_r10_1', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="2" label="Add: Non-Deductible Expenses / Taxable Other Income" value={getExtraNum('1702mx_r10_2')} onChange={v => setExtra('1702mx_r10_2', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="5" label="Less: Non-Taxable Income & Special Deductions" value={getExtraNum('1702mx_r10_5')} onChange={v => setExtra('1702mx_r10_5', v)} wholePeso fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="10" label="Net Taxable Income / (Loss) (Reconciled)" value={round2(getExtraNum('1702mx_r10_1') + getExtraNum('1702mx_r10_2') - getExtraNum('1702mx_r10_5'))} disabled bold wholePeso fieldsLocked={fieldsLocked} />
      {renderBottomControls()}
    </div>,
  ];
}
