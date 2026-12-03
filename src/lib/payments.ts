import { round2 } from "@/lib/ph-tax";

export interface OpenInvoiceItem {
  id: string;
  ref_no: string;
  type: string;
  txn_date: string;
  due_date: string | null;
  party_id: string;
  original_amount: number;
  open_balance: number;
  voided?: boolean;
}

export interface CustomerCreditItem {
  id: string;
  ref_no: string;
  type: string;
  txn_date: string;
  available_credit: number;
}

/**
 * Computes an invoice's open balance after withholding, deposits, and payments.
 */
export function computeInvoiceOpenBalance(params: {
  total: number;
  wht1Amount?: number;
  wht2Amount?: number;
  ewtAmount?: number;
  depositAmount?: number;
  paidAmount?: number;
}): number {
  const wht =
    (params.wht1Amount ?? 0) + (params.wht2Amount ?? 0) > 0
      ? (params.wht1Amount ?? 0) + (params.wht2Amount ?? 0)
      : (params.ewtAmount ?? 0);
  const netDue = Math.max(0, round2(params.total - wht));
  return Math.max(0, round2(netDue - (params.depositAmount ?? 0) - (params.paidAmount ?? 0)));
}

/**
 * Filters open invoices strictly for a single customer and sorts by due_date asc, txn_date asc.
 */
export function filterAndSortCustomerInvoices(
  invoices: OpenInvoiceItem[],
  customerId: string,
): OpenInvoiceItem[] {
  if (!customerId) return [];
  return invoices
    .filter((inv) => inv.party_id === customerId && !inv.voided && inv.open_balance > 0)
    .sort((a, b) => {
      const da = a.due_date ?? a.txn_date;
      const db = b.due_date ?? b.txn_date;
      const cmp = da.localeCompare(db);
      if (cmp !== 0) return cmp;
      return a.txn_date.localeCompare(b.txn_date);
    });
}

/**
 * Auto-applies a payment amount to the oldest due invoices first.
 */
export function autoApplyOldestFirst(
  invoices: OpenInvoiceItem[],
  amountAvailable: number,
): {
  allocations: Record<string, number>;
  totalApplied: number;
  unapplied: number;
} {
  let remaining = Math.max(0, round2(amountAvailable));
  const allocations: Record<string, number> = {};
  let totalApplied = 0;

  for (const inv of invoices) {
    if (remaining <= 0) break;
    const bal = Math.max(0, round2(inv.open_balance));
    if (bal <= 0) continue;
    const apply = round2(Math.min(bal, remaining));
    if (apply > 0) {
      allocations[inv.id] = apply;
      totalApplied = round2(totalApplied + apply);
      remaining = round2(remaining - apply);
    }
  }

  return {
    allocations,
    totalApplied,
    unapplied: Math.max(0, round2(amountAvailable - totalApplied)),
  };
}

export function computePaymentSummary(params: {
  amountReceived: number;
  allocations: Record<string, number>;
  creditsApplied: number;
}): {
  amountToApply: number;
  amountToCredit: number;
  totalAvailable: number;
  isUnderpaid: boolean;
} {
  const amountToApply = round2(
    Object.values(params.allocations).reduce((s, v) => s + Math.max(0, Number(v || 0)), 0),
  );
  const totalAvailable = round2(Math.max(0, params.amountReceived) + Math.max(0, params.creditsApplied));
  const isUnderpaid = amountToApply > totalAvailable + 0.001;
  const amountToCredit = isUnderpaid ? 0 : Math.max(0, round2(totalAvailable - amountToApply));

  return {
    amountToApply,
    amountToCredit,
    totalAvailable,
    isUnderpaid,
  };
}

export function deriveInvoiceStatus(params: {
  openBalance: number;
  originalAmountDue: number;
  voided?: boolean | undefined;
}): "open" | "partially_paid" | "paid" | "void" {
  if (params.voided) return "void";
  if (params.openBalance <= 0.005) return "paid";
  if (params.openBalance < params.originalAmountDue - 0.005) return "partially_paid";
  return "open";
}

export function isInvoiceOverdue(params: {
  dueDate: string | null | undefined;
  openBalance: number;
  voided?: boolean;
  todayIso: string;
}): boolean {
  if (params.voided || params.openBalance <= 0.005 || !params.dueDate) return false;
  return params.dueDate < params.todayIso;
}

/**
 * Pure simulation of voiding a payment: reverses all applications and restores invoice balances/statuses.
 */
export function reversePaymentApplications(
  invoices: { id: string; balance: number; amount_due: number; status: string; voided?: boolean }[],
  applications: { invoice_id: string; amount: number }[],
) {
  const appMap = new Map<string, number>();
  for (const a of applications) {
    appMap.set(a.invoice_id, round2((appMap.get(a.invoice_id) ?? 0) + a.amount));
  }
  return invoices.map((inv) => {
    const restore = appMap.get(inv.id) ?? 0;
    if (restore <= 0) return inv;
    const nextBalance = Math.min(inv.amount_due, round2(inv.balance + restore));
    return {
      ...inv,
      balance: nextBalance,
      status: deriveInvoiceStatus({
        openBalance: nextBalance,
        originalAmountDue: inv.amount_due,
        voided: inv.voided,
      }),
    };
  });
}
