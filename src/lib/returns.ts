import { round2 } from "@/lib/ph-tax";

export type ReturnReason =
  | "Defective"
  | "Wrong item"
  | "Damaged in transit"
  | "Customer changed mind"
  | "Over-shipped"
  | "Other";

export type CreditHandlingMode = "apply_to_invoice" | "customer_credit" | "refund";

export interface ReturnLineCalcInput {
  return_qty: number;
  unit_price: number;
  vat_rate?: number;
}

export interface ReturnTotalsResult {
  totalCreditVatInclusive: number;
  lessVat: number;
  netOfVat: number;
  wht1Reversal: number;
  wht2Reversal: number;
  totalWhtReversal: number;
  totalCreditToCustomer: number;
}

export function computeReturnTotals(
  lines: ReturnLineCalcInput[],
  opts: { vatRatePercent?: number; wht1Rate?: number; wht2Rate?: number } = {},
): ReturnTotalsResult {
  const vatRate = opts.vatRatePercent ?? 12;
  const totalCreditVatInclusive = round2(
    lines.reduce((s, l) => s + Math.max(0, Number(l.return_qty || 0)) * Math.max(0, Number(l.unit_price || 0)), 0),
  );
  const netOfVat = vatRate > 0 ? round2(totalCreditVatInclusive / (1 + vatRate / 100)) : totalCreditVatInclusive;
  const lessVat = round2(totalCreditVatInclusive - netOfVat);

  const wht1Reversal = opts.wht1Rate && opts.wht1Rate > 0 ? round2((netOfVat * opts.wht1Rate) / 100) : 0;
  const wht2Reversal = opts.wht2Rate && opts.wht2Rate > 0 ? round2((netOfVat * opts.wht2Rate) / 100) : 0;
  const totalWhtReversal = round2(wht1Reversal + wht2Reversal);
  const totalCreditToCustomer = Math.max(0, round2(totalCreditVatInclusive - totalWhtReversal));

  return {
    totalCreditVatInclusive,
    lessVat,
    netOfVat,
    wht1Reversal,
    wht2Reversal,
    totalWhtReversal,
    totalCreditToCustomer,
  };
}

export function validateReturnLineQty(
  returnQty: number,
  invoicedQty?: number | null,
  returnedBefore = 0,
): string | null {
  if (returnQty < 0) return "Return quantity cannot be negative";
  if (invoicedQty !== undefined && invoicedQty !== null) {
    const maxReturnable = Math.max(0, round2(invoicedQty - returnedBefore));
    if (returnQty > maxReturnable + 0.0001) {
      return `Cannot exceed ${maxReturnable} (invoiced ${invoicedQty} minus returned ${returnedBefore})`;
    }
  }
  return null;
}

export interface LinkedInvoicePreview {
  id: string;
  ref_no: string;
  due_date: string | null;
  txn_date: string;
  balance_before: number;
  balance_after: number;
  applied: number;
}

export function computeCreditHandlingPreview(params: {
  customerBalanceBefore: number;
  linkedInvoices: { id: string; ref_no: string; due_date: string | null; txn_date: string; balance: number }[];
  totalCreditToCustomer: number;
  mode: CreditHandlingMode;
}): {
  invoices: LinkedInvoicePreview[];
  excessCustomerCredit: number;
  customerBalanceAfter: number;
} {
  const { customerBalanceBefore, linkedInvoices, totalCreditToCustomer, mode } = params;
  const sorted = [...linkedInvoices].sort((a, b) => {
    const da = a.due_date ?? a.txn_date;
    const db = b.due_date ?? b.txn_date;
    return da.localeCompare(db) || a.txn_date.localeCompare(b.txn_date);
  });

  if (mode !== "apply_to_invoice") {
    return {
      invoices: sorted.map((inv) => ({
        id: inv.id,
        ref_no: inv.ref_no,
        due_date: inv.due_date,
        txn_date: inv.txn_date,
        balance_before: round2(inv.balance),
        balance_after: round2(inv.balance),
        applied: 0,
      })),
      excessCustomerCredit: mode === "customer_credit" ? round2(totalCreditToCustomer) : 0,
      customerBalanceAfter:
        mode === "customer_credit"
          ? round2(customerBalanceBefore - totalCreditToCustomer)
          : round2(customerBalanceBefore),
    };
  }

  let remaining = round2(totalCreditToCustomer);
  const invoices: LinkedInvoicePreview[] = sorted.map((inv) => {
    const bal = Math.max(0, round2(inv.balance));
    const applied = remaining > 0 ? round2(Math.min(bal, remaining)) : 0;
    remaining = round2(remaining - applied);
    return {
      id: inv.id,
      ref_no: inv.ref_no,
      due_date: inv.due_date,
      txn_date: inv.txn_date,
      balance_before: bal,
      balance_after: round2(bal - applied),
      applied,
    };
  });

  return {
    invoices,
    excessCustomerCredit: Math.max(0, remaining),
    customerBalanceAfter: round2(customerBalanceBefore - totalCreditToCustomer),
  };
}
