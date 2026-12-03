/**
 * Philippine VAT / percentage tax / EWT computation.
 * Pure functions: every rate comes from the caller (company settings, tax code
 * table, ATC table) — nothing is hardcoded except the statutory SC/PWD 20%.
 */

export type TaxKind = "vat" | "exempt" | "zero_rated" | "percentage";
export type PriceMode = "exclusive" | "inclusive";
export type DiscountType = "none" | "regular" | "senior" | "pwd";

export interface TaxLineInput {
  qty: number;
  rate: number;
  /** Tax code kind of the line */
  kind: TaxKind;
  /** Tax code rate in percent, e.g. 12 */
  taxRate: number;
}

export interface TaxOptions {
  priceMode: PriceMode;
  /** Seller is VAT-registered. When false, VAT lines carry no VAT and percentage tax applies. */
  vatRegistered: boolean;
  /** Percentage tax rate for Non-VAT sellers, e.g. 3 */
  percentageTaxRate: number;
  discountType: DiscountType;
  /** Percent for regular discounts, e.g. 5 */
  discountRate: number;
  /** EWT rate in percent from the ATC table, applied on the net-of-VAT base */
  ewtRate: number;
}

export interface TaxLineResult {
  gross: number;
  net: number;
  vat: number;
}

export interface TaxResult {
  lines: TaxLineResult[];
  vatableSales: number;
  vatExemptSales: number;
  zeroRatedSales: number;
  /** Sales of a Non-VAT seller (subject to percentage tax) */
  nonVatSales: number;
  totalSales: number;
  vatAmount: number;
  percentageTax: number;
  discountAmount: number;
  totalAmountDue: number;
  ewtAmount: number;
  amountDueAfterWithholding: number;
}

export interface InvoiceTotalsOptions {
  priceEntryMode: PriceMode;
  vatRegistered: boolean;
  vatRatePercent?: number;
  percentageTaxRate?: number;
  discountType?: DiscountType;
  discountRate?: number;
  wht1Enabled: boolean;
  wht1Rate: number;
  wht2Enabled: boolean;
  wht2Rate: number;
  depositOrPaid?: number;
}

export interface InvoiceTotalsResult {
  totalSalesVatInclusive: number;
  lessVat: number;
  netOfVat: number;
  vatableSales: number;
  vatExemptSales: number;
  zeroRatedSales: number;
  discountAmount: number;
  wht1Amount: number;
  wht2Amount: number;
  totalWht: number;
  totalAmountDue: number;
  balanceDue: number;
  taxResult: TaxResult;
}

/** Statutory Senior Citizen / PWD discount (RA 9994, RA 10754). */
export const SC_PWD_DISCOUNT_RATE = 20;

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function computeTax(lines: TaxLineInput[], opts: TaxOptions): TaxResult {
  const isScPwd = opts.discountType === "senior" || opts.discountType === "pwd";
  const discPct =
    opts.discountType === "regular" ? opts.discountRate : isScPwd ? SC_PWD_DISCOUNT_RATE : 0;

  let vatableGross = 0;
  let vatableNetRaw = 0;
  let exempt = 0;
  let zero = 0;
  let nonVat = 0;
  let vatExclusiveAccum = 0;
  let discount = 0;
  let primaryVatRate = 12;
  const out: TaxLineResult[] = [];

  for (const l of lines) {
    const gross = l.qty * l.rate;
    const isVatLine = l.kind === "vat" && opts.vatRegistered;
    if (isVatLine && l.taxRate > 0) primaryVatRate = l.taxRate;

    const base =
      isVatLine && opts.priceMode === "inclusive" ? gross / (1 + l.taxRate / 100) : gross;
    const lineDiscount = (base * discPct) / 100;
    const net = base - lineDiscount;
    discount += lineDiscount;

    let lineVat = 0;
    if (!opts.vatRegistered) {
      nonVat += net;
    } else if (l.kind === "vat") {
      if (isScPwd) {
        exempt += net;
      } else {
        const lineGrossAfterDisc = gross * (1 - discPct / 100);
        vatableGross += lineGrossAfterDisc;
        vatableNetRaw += net;
        lineVat = opts.priceMode === "inclusive" ? lineGrossAfterDisc - net : (net * l.taxRate) / 100;
        vatExclusiveAccum += lineVat;
      }
    } else if (l.kind === "zero_rated") {
      zero += net;
    } else {
      exempt += net;
    }
    out.push({ gross: round2(gross), net: round2(net), vat: round2(lineVat) });
  }

  let vatableSales: number;
  let vatAmount: number;
  if (opts.priceMode === "inclusive" && opts.vatRegistered && !isScPwd && vatableGross > 0) {
    const totalVatInc = round2(vatableGross);
    vatableSales = round2(totalVatInc / (1 + primaryVatRate / 100));
    vatAmount = round2(totalVatInc - vatableSales);
  } else {
    vatableSales = round2(vatableNetRaw);
    vatAmount = round2(vatExclusiveAccum);
  }

  const vatExemptSales = round2(exempt);
  const zeroRatedSales = round2(zero);
  const nonVatSales = round2(nonVat);
  const totalSales = round2(vatableSales + vatExemptSales + zeroRatedSales + nonVatSales);
  const percentageTax = opts.vatRegistered ? 0 : round2((nonVatSales * opts.percentageTaxRate) / 100);
  const totalAmountDue = round2(totalSales + vatAmount);
  const ewtAmount = round2((totalSales * opts.ewtRate) / 100);

  return {
    lines: out,
    vatableSales,
    vatExemptSales,
    zeroRatedSales,
    nonVatSales,
    totalSales,
    vatAmount,
    percentageTax,
    discountAmount: round2(discount),
    totalAmountDue,
    ewtAmount,
    amountDueAfterWithholding: round2(totalAmountDue - ewtAmount),
  };
}

/**
 * Unified Invoice & Sales Receipt totals calculation (single source of truth).
 */
export function computeInvoiceTotals(
  lines: TaxLineInput[],
  opts: InvoiceTotalsOptions,
): InvoiceTotalsResult {
  const defaultRate = opts.vatRatePercent ?? 12;
  const normalizedLines = lines.map((l) => ({
    ...l,
    taxRate: l.kind === "vat" ? (l.taxRate || defaultRate) : 0,
  }));

  const taxResult = computeTax(normalizedLines, {
    priceMode: opts.priceEntryMode,
    vatRegistered: opts.vatRegistered,
    percentageTaxRate: opts.percentageTaxRate ?? 3,
    discountType: opts.discountType ?? "none",
    discountRate: opts.discountRate ?? 0,
    ewtRate: 0,
  });

  const totalSalesVatInclusive = taxResult.totalAmountDue;
  const lessVat = taxResult.vatAmount;
  const netOfVat = taxResult.totalSales;

  const wht1Amount = opts.wht1Enabled ? round2((netOfVat * (opts.wht1Rate || 0)) / 100) : 0;
  const wht2Amount = opts.wht2Enabled ? round2((netOfVat * (opts.wht2Rate || 0)) / 100) : 0;
  const totalWht = round2(wht1Amount + wht2Amount);
  const totalAmountDue = round2(totalSalesVatInclusive - totalWht);
  const balanceDue = Math.max(0, round2(totalAmountDue - (opts.depositOrPaid ?? 0)));

  return {
    totalSalesVatInclusive,
    lessVat,
    netOfVat,
    vatableSales: taxResult.vatableSales,
    vatExemptSales: taxResult.vatExemptSales,
    zeroRatedSales: taxResult.zeroRatedSales,
    discountAmount: taxResult.discountAmount,
    wht1Amount,
    wht2Amount,
    totalWht,
    totalAmountDue,
    balanceDue,
    taxResult: {
      ...taxResult,
      ewtAmount: totalWht,
      amountDueAfterWithholding: totalAmountDue,
    },
  };
}
