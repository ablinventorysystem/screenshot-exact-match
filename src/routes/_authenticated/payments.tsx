import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate, labelize, peso } from "@/lib/format";
import { deriveInvoiceStatus } from "@/lib/payments";
import { round2 } from "@/lib/ph-tax";
import { writeAuditLog } from "@/lib/txn-lookups";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, type Column, type FetchArgs } from "@/components/DataTable";
import { TransactionHistorySheet } from "@/components/TransactionHistorySheet";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

interface PaymentRow {
  id: string;
  ref_no: string;
  txn_date: string;
  party_name: string | null;
  payment_method: string | null;
  deposit_account: string | null;
  deposit_account_id: string | null;
  payment_reference: string | null;
  total: number;
  applied_amount: number;
  unapplied_amount: number;
  comment: string | null;
  notes: string | null;
  status: string;
  voided: boolean;
}

export const Route = createFileRoute("/_authenticated/payments")({
  head: () => ({
    meta: [
      { title: "Payments — ABL Inventory" },
      { name: "description", content: "Customer payments and EWT withholding records." },
    ],
  }),
  component: PaymentsPage,
});

function PaymentsPage() {
  const { companyId, canWrite } = useCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [quickViewId, setQuickViewId] = useState<string | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ id: string; ref: string } | null>(null);

  const fetchPage = async (a: FetchArgs) => {
    let q = supabase
      .from("transactions")
      .select("*", { count: "exact" })
      .eq("company_id", companyId)
      .eq("type", "payment");

    if (a.filter === "applied") q = q.eq("voided", false).gt("applied_amount", 0);
    else if (a.filter === "unapplied") q = q.eq("voided", false).gt("unapplied_amount", 0);
    else if (a.filter === "voided") q = q.eq("voided", true);

    if (a.search) {
      q = q.or(`ref_no.ilike.%${a.search}%,party_name.ilike.%${a.search}%,payment_reference.ilike.%${a.search}%,comment.ilike.%${a.search}%`);
    }

    const sortMap: Record<string, string> = {
      ref: "ref_no",
      date: "txn_date",
      customer: "party_name",
      amount: "total",
    };
    const { data, count, error } = await q
      .order(sortMap[a.sort.key] ?? "txn_date", { ascending: a.sort.dir === "asc" })
      .order("ref_no", { ascending: false })
      .range((a.page - 1) * a.pageSize, a.page * a.pageSize - 1);
    if (error) throw error;
    return { rows: (data ?? []) as unknown as PaymentRow[], total: count ?? 0 };
  };

  const voidPayment = async (row: PaymentRow) => {
    if (!canWrite || !companyId || row.voided) return;
    const reason = window.prompt(`Reason for voiding payment ${row.ref_no}:`);
    if (!reason?.trim()) return;

    // Try atomic RPC first
    const rpcRes = await supabase.rpc("void_payment" as any, {
      p_payment_id: row.id,
      p_reason: reason.trim(),
    });
    if (!rpcRes.error) {
      await writeAuditLog(companyId, "voided", "payment", row.id, { ref_no: row.ref_no, reason: reason.trim() });
      toast.success(`Payment ${row.ref_no} voided and invoice balances restored`);
      qc.invalidateQueries({ queryKey: ["payment", companyId] });
      qc.invalidateQueries({ queryKey: ["invoices", companyId] });
      qc.invalidateQueries({ queryKey: ["invoice_detail"] });
      qc.invalidateQueries({ queryKey: ["customer-open-invoices", companyId] });
      qc.invalidateQueries({ queryKey: ["customer-credits", companyId] });
      qc.invalidateQueries({ queryKey: ["customer"] });
      qc.invalidateQueries({ queryKey: ["customer_txns"] });
      qc.invalidateQueries({ queryKey: ["dashboard", companyId] });
      qc.invalidateQueries({ queryKey: ["reports"] });
      return;
    }

    // Fallback when migration is not applied yet
    const { data: apps } = await supabase
      .from("payment_applications" as any)
      .select("invoice_id, amount")
      .eq("payment_id", row.id);

    for (const app of (apps ?? []) as any[]) {
      const { data: inv } = await (supabase
        .from("transactions")
        .select("id, balance, amount_due, total, wht1_amount, wht2_amount, ewt_amount")
        .eq("id", app.invoice_id)
        .maybeSingle() as any);
      if (inv) {
        const origDue = Number((inv as any).amount_due || (inv as any).total || 0);
        const restored = Math.min(origDue, round2(Number((inv as any).balance ?? 0) + Number(app.amount ?? 0)));
        const nextStatus = deriveInvoiceStatus({ openBalance: restored, originalAmountDue: origDue });
        await supabase
          .from("transactions")
          .update({ balance: restored, status: nextStatus } as any)
          .eq("id", inv.id);
      }
    }

    const { error } = await supabase.rpc("void_transaction", { _id: row.id, _reason: reason.trim() });
    if (error) return void toast.error(error.message);
    await writeAuditLog(companyId, "voided", "payment", row.id, { ref_no: row.ref_no, reason: reason.trim() });
    toast.success(`Payment ${row.ref_no} voided`);
    qc.invalidateQueries({ queryKey: ["payment", companyId] });
    qc.invalidateQueries({ queryKey: ["invoices", companyId] });
  };

  const columns: Column<PaymentRow>[] = [
    {
      key: "ref",
      header: "Ref #",
      sortable: true,
      cell: (r) => (
        <button type="button" className="link-ref text-left" onClick={() => setQuickViewId(r.id)}>
          {r.ref_no}
        </button>
      ),
      csv: (r) => r.ref_no,
    },
    { key: "date", header: "Date", sortable: true, cell: (r) => fmtDate(r.txn_date), csv: (r) => fmtDate(r.txn_date) },
    { key: "customer", header: "Customer", sortable: true, cell: (r) => r.party_name ?? "—", csv: (r) => r.party_name ?? "" },
    { key: "method", header: "Payment method", cell: (r) => r.payment_method || "—", csv: (r) => r.payment_method ?? "" },
    {
      key: "deposit_to",
      header: "Deposit to",
      cell: (r) => r.deposit_account_id || r.deposit_account || "Undeposited Funds",
      csv: (r) => r.deposit_account_id || r.deposit_account || "",
    },
    { key: "ref_no_typed", header: "Reference no.", cell: (r) => r.payment_reference || "—", csv: (r) => r.payment_reference ?? "" },
    { key: "amount", header: "Amount", sortable: true, cell: (r) => `₱${peso(r.total)}`, csv: (r) => String(r.total) },
    {
      key: "applied",
      header: "Applied",
      cell: (r) => `₱${peso(r.applied_amount ?? 0)}`,
      csv: (r) => String(r.applied_amount ?? 0),
    },
    {
      key: "unapplied",
      header: "Unapplied",
      cell: (r) => `₱${peso(r.unapplied_amount ?? 0)}`,
      csv: (r) => String(r.unapplied_amount ?? 0),
    },
    {
      key: "comment",
      header: "Comment",
      cell: (r) => (
        <div className="flex items-center gap-1.5">
          {r.voided && <Badge variant="destructive">Voided</Badge>}
          <span className="truncate">{r.comment || r.notes || "—"}</span>
        </div>
      ),
      csv: (r) => r.comment || r.notes || "",
    },
  ];

  return (
    <div className="p-6">
      <PageHeader title="Payments" subtitle="Customer payments and Form 2307 withholding credits" />
      {companyId && (
        <DataTable<PaymentRow>
          id="payments"
          queryKey={["payment", companyId]}
          columns={columns}
          fetchPage={fetchPage}
          defaultSort={{ key: "date", dir: "desc" }}
          filters={[
            { value: "all", label: "All" },
            { value: "applied", label: "Applied" },
            { value: "unapplied", label: "Unapplied" },
            { value: "voided", label: "Voided" },
          ]}
          batchActions={[
            {
              label: "Void selected",
              onSelect: async (rows) => {
                for (const r of rows) await voidPayment(r);
              },
            },
          ]}
          rowActions={[
            { label: "Quick view", onSelect: (rows) => rows[0] && setQuickViewId(rows[0].id) },
            {
              label: "Show transaction history",
              separatorBefore: true,
              onSelect: (rows) => rows[0] && setHistoryTarget({ id: rows[0].id, ref: rows[0].ref_no }),
            },
            {
              label: "Void",
              separatorBefore: true,
              disabled: (r) => r.voided || !canWrite,
              tooltip: (r) => (r.voided ? "Payment is already voided" : undefined),
              onSelect: async (rows) => {
                if (rows[0]) await voidPayment(rows[0]);
              },
            },
          ]}
          {...(canWrite ? { onAdd: () => void navigate({ to: "/payments/new", search: { customerId: undefined, invoiceId: undefined } }) } : {})}
        />
      )}

      <PaymentQuickViewSheet paymentId={quickViewId} onClose={() => setQuickViewId(null)} />
      <TransactionHistorySheet
        txnId={historyTarget?.id ?? null}
        refNo={historyTarget?.ref}
        onClose={() => setHistoryTarget(null)}
      />
    </div>
  );
}

function PaymentQuickViewSheet({ paymentId, onClose }: { paymentId: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["payment-quick-view", paymentId],
    enabled: !!paymentId,
    queryFn: async () => {
      const [{ data: txn }, { data: apps }] = await Promise.all([
        supabase.from("transactions").select("*").eq("id", paymentId!).single(),
        supabase
          .from("payment_applications" as any)
          .select("id, amount, invoice:transactions!payment_applications_invoice_id_fkey(id, ref_no, txn_date)")
          .eq("payment_id", paymentId!),
      ]);
      return { txn: txn as any, apps: (apps ?? []) as any[] };
    },
  });

  const t = q.data?.txn;
  return (
    <Sheet open={!!paymentId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t ? `Payment ${t.ref_no}` : "Payment"}</SheetTitle>
        </SheetHeader>
        {t && (
          <div className="mt-4 space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-2 rounded-[10px] border bg-card p-4">
              <div><span className="text-muted-foreground">Customer:</span> {t.party_name ?? "—"}</div>
              <div><span className="text-muted-foreground">Date:</span> {fmtDate(t.txn_date)}</div>
              <div><span className="text-muted-foreground">Method:</span> {t.payment_method || "—"}</div>
              <div><span className="text-muted-foreground">Deposit to:</span> {t.deposit_account_id || t.deposit_account || "Undeposited Funds"}</div>
              <div><span className="text-muted-foreground">Ref #:</span> {t.payment_reference || "—"}</div>
              <div><span className="text-muted-foreground">Status:</span> <Badge variant={t.voided ? "destructive" : "outline"}>{t.voided ? "Voided" : labelize(t.status)}</Badge></div>
              <div className="font-semibold"><span className="text-muted-foreground font-normal">Amount:</span> ₱{peso(t.total)}</div>
              <div><span className="text-muted-foreground">Unapplied:</span> ₱{peso(t.unapplied_amount ?? 0)}</div>
            </div>

            <div>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Applied Invoices</h4>
              {(q.data?.apps ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No invoice applications recorded.</p>
              ) : (
                <div className="space-y-1.5">
                  {(q.data?.apps ?? []).map((a: any) => (
                    <div key={a.id} className="flex justify-between rounded-[6px] border px-3 py-2 text-xs">
                      <span>Invoice #{a.invoice?.ref_no ?? "—"} ({fmtDate(a.invoice?.txn_date)})</span>
                      <span className="font-medium tabular-nums">₱{peso(a.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
