import { describe, expect, it } from "vitest";
import {
  autoApplyOldestFirst,
  computeInvoiceOpenBalance,
  computePaymentSummary,
  deriveInvoiceStatus,
  filterAndSortCustomerInvoices,
  reversePaymentApplications,
  type OpenInvoiceItem,
} from "./payments";

const sampleInvoices: OpenInvoiceItem[] = [
  {
    id: "inv-2",
    ref_no: "INV-002",
    type: "invoice",
    txn_date: "2026-10-05",
    due_date: "2026-11-05",
    party_id: "cust-a",
    original_amount: 1000,
    open_balance: 1000,
  },
  {
    id: "inv-1",
    ref_no: "INV-001",
    type: "invoice",
    txn_date: "2026-10-01",
    due_date: "2026-10-15",
    party_id: "cust-a",
    original_amount: 2839.28,
    open_balance: 2839.28,
  },
  {
    id: "inv-other",
    ref_no: "INV-999",
    type: "invoice",
    txn_date: "2026-10-01",
    due_date: "2026-10-10",
    party_id: "cust-b",
    original_amount: 5000,
    open_balance: 5000,
  },
  {
    id: "inv-void",
    ref_no: "INV-000",
    type: "invoice",
    txn_date: "2026-09-01",
    due_date: "2026-09-15",
    party_id: "cust-a",
    original_amount: 500,
    open_balance: 500,
    voided: true,
  },
];

describe("Receive Payment helpers", () => {
  it("never includes invoices of other customers or voided invoices", () => {
    const custA = filterAndSortCustomerInvoices(sampleInvoices, "cust-a");
    expect(custA.map((i) => i.id)).toEqual(["inv-1", "inv-2"]);
    expect(custA.some((i) => i.party_id === "cust-b")).toBe(false);
  });

  it("auto-applies oldest due invoices first and handles partial payment", () => {
    const custA = filterAndSortCustomerInvoices(sampleInvoices, "cust-a");
    const res = autoApplyOldestFirst(custA, 3000);
    expect(res.allocations["inv-1"]).toBe(2839.28);
    expect(res.allocations["inv-2"]).toBe(160.72);
    expect(res.totalApplied).toBe(3000);
    expect(res.unapplied).toBe(0);
    expect(deriveInvoiceStatus({ openBalance: 1000 - 160.72, originalAmountDue: 1000 })).toBe("partially_paid");
  });

  it("handles overpayment to customer credit (unapplied)", () => {
    const custA = filterAndSortCustomerInvoices(sampleInvoices, "cust-a");
    const res = autoApplyOldestFirst(custA, 4500);
    expect(res.totalApplied).toBe(3839.28);
    expect(res.unapplied).toBe(660.72);

    const summary = computePaymentSummary({
      amountReceived: 4500,
      allocations: res.allocations,
      creditsApplied: 0,
    });
    expect(summary.amountToApply).toBe(3839.28);
    expect(summary.amountToCredit).toBe(660.72);
    expect(summary.isUnderpaid).toBe(false);
  });

  it("supports credits applied against invoices and flags underpayment", () => {
    const summary = computePaymentSummary({
      amountReceived: 2000,
      allocations: { "inv-1": 2500 },
      creditsApplied: 500,
    });
    expect(summary.isUnderpaid).toBe(false);
    expect(summary.amountToApply).toBe(2500);
    expect(summary.amountToCredit).toBe(0);

    const underpaid = computePaymentSummary({
      amountReceived: 1000,
      allocations: { "inv-1": 1500 },
      creditsApplied: 0,
    });
    expect(underpaid.isUnderpaid).toBe(true);
  });

  it("respects dual withholding when computing open balance", () => {
    const bal = computeInvoiceOpenBalance({
      total: 3000,
      wht1Amount: 26.79,
      wht2Amount: 133.93,
    });
    expect(bal).toBe(2839.28);
  });

  it("restores invoice balances and statuses when payment is voided", () => {
    const restored = reversePaymentApplications(
      [
        { id: "inv-1", balance: 0, amount_due: 2839.28, status: "paid" },
        { id: "inv-2", balance: 839.28, amount_due: 1000, status: "partially_paid" },
      ],
      [
        { invoice_id: "inv-1", amount: 2839.28 },
        { invoice_id: "inv-2", amount: 160.72 },
      ],
    );
    expect(restored[0]!.balance).toBe(2839.28);
    expect(restored[0]!.status).toBe("open");
    expect(restored[1]!.balance).toBe(1000);
    expect(restored[1]!.status).toBe("open");
  });
});
