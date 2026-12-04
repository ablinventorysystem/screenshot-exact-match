import type { SupabaseClient } from "@supabase/supabase-js";
import { round2 } from "@/lib/ph-tax";
import { computeInvoiceOpenBalance } from "@/lib/payments";

export interface OpenInvoiceRow {
  id: string;
  ref_no: string;
  type: string;
  txn_date: string;
  due_date: string | null;
  party_id: string;
  original_amount: number;
  open_balance: number;
  voided: boolean;
}

const PAGE_SIZE = 1000;

export async function fetchCustomerOpenInvoices(
  client: SupabaseClient<any, any, any>,
  companyId: string,
  customerId: string
): Promise<OpenInvoiceRow[]> {
  const allRows: any[] = [];
  let from = 0;

  while (true) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await (client
      .from("transactions")
      .select(
        "id, ref_no, type, txn_date, due_date, party_id, total, amount_due, balance, wht1_amount, wht2_amount, ewt_amount, deposit_amount, status, voided, archived"
      )
      .eq("company_id", companyId)
      .eq("party_id", customerId)
      .eq("voided", false)
      .eq("archived", false)
      .in("type", ["invoice", "journal_entry"] as any)
      .in("status", ["open", "partially_paid"] as any)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("txn_date", { ascending: true })
      .range(from, to) as any);

    if (error) throw error;
    const batch = data ?? [];
    allRows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return allRows
    .map((t: any) => {
      const netDue = computeInvoiceOpenBalance({
        total: Number(t.total ?? 0),
        wht1Amount: Number(t.wht1_amount ?? 0),
        wht2Amount: Number(t.wht2_amount ?? 0),
        ewtAmount: Number(t.ewt_amount ?? 0),
        depositAmount: Number(t.deposit_amount ?? 0),
        paidAmount: 0,
      });
      const rawBal = Number(t.balance ?? 0);
      const openBal =
        t.status === "open" && rawBal === 0 && netDue > 0
          ? netDue
          : Math.max(0, round2(rawBal || Number(t.amount_due ?? netDue)));
      return {
        id: t.id,
        ref_no: t.ref_no,
        type: t.type,
        txn_date: t.txn_date,
        due_date: t.due_date ?? null,
        party_id: t.party_id ?? "",
        original_amount: netDue || Number(t.amount_due ?? t.total ?? 0),
        open_balance: openBal,
        voided: Boolean(t.voided),
      };
    })
    .filter((i: OpenInvoiceRow) => i.open_balance > 0);
}
