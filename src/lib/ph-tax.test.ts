import { describe, expect, it } from "vitest";
import { computeInvoiceTotals, computeTax, type TaxOptions } from "./ph-tax";

const base: TaxOptions = {
  priceMode: "exclusive",
  vatRegistered: true,
  percentageTaxRate: 3,
  discountType: "none",
  discountRate: 0,
  ewtRate: 0,
};

const vat12 = { kind: "vat" as const, taxRate: 12 };
const exempt = { kind: "exempt" as const, taxRate: 0 };

describe("computeTax", () => {
  it("computes VAT-exclusive 12% correctly", () => {
    const r = computeTax([{ qty: 10, rate: 100, ...vat12 }], base);
    expect(r.vatableSales).toBe(1000);
    expect(r.vatAmount).toBe(120);
    expect(r.totalAmountDue).toBe(1120);
  });

  it("extracts 12% VAT from VAT-inclusive price", () => {
    const r = computeTax([{ qty: 1, rate: 1120, ...vat12 }], { ...base, priceMode: "inclusive" });
    expect(r.vatableSales).toBe(1000);
    expect(r.vatAmount).toBe(120);
    expect(r.totalAmountDue).toBe(1120);
  });

  it("applies SC/PWD 20% discount and exempts from VAT", () => {
    const r = computeTax([{ qty: 1, rate: 1120, ...vat12 }], {
      ...base,
      priceMode: "inclusive",
      discountType: "senior",
    });
    expect(r.vatableSales).toBe(0);
    expect(r.vatAmount).toBe(0);
    expect(r.vatExemptSales).toBe(800);
    expect(r.discountAmount).toBe(200);
    expect(r.totalAmountDue).toBe(800);
  });

  it("computes Non-VAT 3% percentage tax", () => {
    const r = computeTax([{ qty: 1, rate: 1000, ...vat12 }], { ...base, vatRegistered: false });
    expect(r.vatAmount).toBe(0);
    expect(r.nonVatSales).toBe(1000);
    expect(r.percentageTax).toBe(30);
  });
});

describe("computeInvoiceTotals (VAT-inclusive & dual WHT)", () => {
  const incBase = {
    priceEntryMode: "inclusive" as const,
    vatRegistered: true,
    wht1Enabled: false,
    wht1Rate: 1,
    wht2Enabled: false,
    wht2Rate: 5,
  };

  it("handles 3,000.00 (no WHT, WHT1 1%, WHT2 5%)", () => {
    const noWht = computeInvoiceTotals([{ qty: 3, rate: 1000, ...vat12 }], incBase);
    expect(noWht.totalSalesVatInclusive).toBe(3000);
    expect(noWht.lessVat).toBe(321.43);
    expect(noWht.netOfVat).toBe(2678.57);
    expect(noWht.totalAmountDue).toBe(3000);

    const w1 = computeInvoiceTotals([{ qty: 3, rate: 1000, ...vat12 }], { ...incBase, wht1Enabled: true });
    expect(w1.wht1Amount).toBe(26.79);
    expect(w1.totalAmountDue).toBe(2973.21);

    const w2 = computeInvoiceTotals([{ qty: 3, rate: 1000, ...vat12 }], { ...incBase, wht2Enabled: true });
    expect(w2.wht2Amount).toBe(133.93);
    expect(w2.totalAmountDue).toBe(2866.07);

    const both = computeInvoiceTotals([{ qty: 3, rate: 1000, ...vat12 }], {
      ...incBase,
      wht1Enabled: true,
      wht2Enabled: true,
    });
    expect(both.wht1Amount).toBe(26.79);
    expect(both.wht2Amount).toBe(133.93);
    expect(both.totalWht).toBe(160.72);
    expect(both.totalAmountDue).toBe(2839.28);
  });

  it("handles 1,249.56 with WHT1 1% and with both WHT1 1% + WHT2 5%", () => {
    const w1 = computeInvoiceTotals([{ qty: 1, rate: 1249.56, ...vat12 }], { ...incBase, wht1Enabled: true });
    expect(w1.wht1Amount).toBe(11.16);
    expect(w1.totalAmountDue).toBe(1238.4);

    const both = computeInvoiceTotals([{ qty: 1, rate: 1249.56, ...vat12 }], {
      ...incBase,
      wht1Enabled: true,
      wht2Enabled: true,
    });
    expect(both.wht1Amount).toBe(11.16);
    expect(both.wht2Amount).toBe(55.78);
    expect(both.totalWht).toBe(66.94);
    expect(both.totalAmountDue).toBe(1182.62);
  });

  it("handles 1,000.00 with WHT1 1%", () => {
    const r = computeInvoiceTotals([{ qty: 1, rate: 1000, ...vat12 }], { ...incBase, wht1Enabled: true });
    expect(r.lessVat).toBe(107.14);
    expect(r.netOfVat).toBe(892.86);
    expect(r.wht1Amount).toBe(8.93);
    expect(r.totalAmountDue).toBe(991.07);
  });

  it("handles 47,088.00 with WHT1, WHT2, and both active", () => {
    const lines = [
      { qty: 4, rate: 4920, ...vat12 },
      { qty: 3, rate: 9136, ...vat12 },
    ];
    const w1 = computeInvoiceTotals(lines, { ...incBase, wht1Enabled: true });
    expect(w1.totalSalesVatInclusive).toBe(47088);
    expect(w1.lessVat).toBe(5045.14);
    expect(w1.netOfVat).toBe(42042.86);
    expect(w1.wht1Amount).toBe(420.43);
    expect(w1.totalAmountDue).toBe(46667.57);

    const w2 = computeInvoiceTotals(lines, { ...incBase, wht2Enabled: true });
    expect(w2.wht2Amount).toBe(2102.14);
    expect(w2.totalAmountDue).toBe(44985.86);

    const both = computeInvoiceTotals(lines, { ...incBase, wht1Enabled: true, wht2Enabled: true });
    expect(both.totalWht).toBe(2522.57);
    expect(both.totalAmountDue).toBe(44565.43);
  });

  it("handles mixed VATable 1,120.00 + VAT-exempt 500.00", () => {
    const r = computeInvoiceTotals(
      [
        { qty: 1, rate: 1120, ...vat12 },
        { qty: 1, rate: 500, ...exempt },
      ],
      incBase,
    );
    expect(r.vatableSales).toBe(1000);
    expect(r.lessVat).toBe(120);
    expect(r.vatExemptSales).toBe(500);
    expect(r.totalSalesVatInclusive).toBe(1620);
  });

  it("handles zero total, 0.01, and VAT-exclusive mode", () => {
    const zero = computeInvoiceTotals([], incBase);
    expect(zero.totalSalesVatInclusive).toBe(0);
    expect(zero.totalAmountDue).toBe(0);

    const cent = computeInvoiceTotals([{ qty: 1, rate: 0.01, ...vat12 }], incBase);
    expect(cent.totalSalesVatInclusive).toBe(0.01);
    expect(cent.netOfVat + cent.lessVat).toBeCloseTo(0.01, 2);

    const exc = computeInvoiceTotals([{ qty: 1, rate: 1000, ...vat12 }], {
      ...incBase,
      priceEntryMode: "exclusive",
      wht1Enabled: true,
    });
    expect(exc.netOfVat).toBe(1000);
    expect(exc.lessVat).toBe(120);
    expect(exc.totalSalesVatInclusive).toBe(1120);
    expect(exc.wht1Amount).toBe(10);
    expect(exc.totalAmountDue).toBe(1110);
  });
});
