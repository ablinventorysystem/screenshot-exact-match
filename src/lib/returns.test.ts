import { describe, expect, it } from "vitest";
import { computeCreditHandlingPreview, computeReturnTotals, validateReturnLineQty } from "./returns";

describe("Itemized Returns & Credit Memo math", () => {
  it("computes 3,000 / WHT1 1% / return 1,120 exact reconciliation (credit 1,110.00, new due 1,863.21)", () => {
    const res = computeReturnTotals([{ return_qty: 1, unit_price: 1120 }], {
      vatRatePercent: 12,
      wht1Rate: 1,
    });
    expect(res.totalCreditVatInclusive).toBe(1120);
    expect(res.netOfVat).toBe(1000);
    expect(res.lessVat).toBe(120);
    expect(res.wht1Reversal).toBe(10);
    expect(res.totalCreditToCustomer).toBe(1110);

    const preview = computeCreditHandlingPreview({
      customerBalanceBefore: 2973.21,
      linkedInvoices: [
        { id: "si-1", ref_no: "SI-000001", due_date: "2026-11-30", txn_date: "2026-11-01", balance: 2973.21 },
      ],
      totalCreditToCustomer: res.totalCreditToCustomer,
      mode: "apply_to_invoice",
    });
    expect(preview.invoices[0]?.applied).toBe(1110);
    expect(preview.invoices[0]?.balance_after).toBe(1863.21);
    expect(preview.customerBalanceAfter).toBe(1863.21);
  });

  it("handles return from an invoice with both WHT1 1% and WHT2 5%", () => {
    const res = computeReturnTotals([{ return_qty: 1, unit_price: 1120 }], {
      vatRatePercent: 12,
      wht1Rate: 1,
      wht2Rate: 5,
    });
    expect(res.netOfVat).toBe(1000);
    expect(res.wht1Reversal).toBe(10);
    expect(res.wht2Reversal).toBe(50);
    expect(res.totalWhtReversal).toBe(60);
    expect(res.totalCreditToCustomer).toBe(1060);
  });

  it("validates return quantity cannot exceed invoiced minus returned before", () => {
    expect(validateReturnLineQty(2, 5, 3)).toBeNull();
    expect(validateReturnLineQty(3, 5, 3)).toContain("Cannot exceed 2");
    expect(validateReturnLineQty(-1, 5, 0)).toContain("negative");
  });

  it("keeps excess as customer credit when invoice is already fully paid", () => {
    const preview = computeCreditHandlingPreview({
      customerBalanceBefore: 0,
      linkedInvoices: [
        { id: "si-1", ref_no: "SI-000001", due_date: "2026-11-30", txn_date: "2026-11-01", balance: 0 },
      ],
      totalCreditToCustomer: 1110,
      mode: "apply_to_invoice",
    });
    expect(preview.invoices[0]?.applied).toBe(0);
    expect(preview.excessCustomerCredit).toBe(1110);
    expect(preview.customerBalanceAfter).toBe(-1110);
  });
});
