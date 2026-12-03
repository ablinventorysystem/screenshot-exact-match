import React, { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckSquare,
  ChevronDown,
  Paperclip,
  Printer,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate, labelize, num, peso, todayISO } from "@/lib/format";
import { getItemAvailability, roundQty } from "@/lib/inventory";
import { computeTax, type DiscountType, type PriceMode, type TaxKind } from "@/lib/ph-tax";
import { fetchTxnLookups, nextDocRef, writeAuditLog } from "@/lib/txn-lookups";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, type Action, type Column, type FetchArgs } from "@/components/DataTable";
import { BarcodeScanBar } from "@/components/BarcodeTools";
import { downloadBirPdf } from "@/components/BirInvoicePdf";
import { SearchableSelect } from "@/components/SearchableSelect";
import { CustomerSelect, ItemSelect, type CustomerOption, type ItemOption } from "@/components/EntitySelects";
import { SalesOrderActionModals, type ActiveActionModal, type SoHeader, type SoLine } from "@/components/SalesOrderActions";
import { TransactionHistorySheet } from "@/components/TransactionHistorySheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface SoListRow {
  id: string;
  ref_no: string;
  txn_date: string;
  due_date: string | null;
  party_id: string | null;
  party_name: string | null;
  terms: string | null;
  status: string;
  voided: boolean;
  archived: boolean;
  total: number;
  amount_due: number;
  notes: string | null;
  job_id: string | null;
}

export const Route = createFileRoute("/_authenticated/sales-orders")({
  validateSearch: (s: Record<string, unknown>) => ({
    id: typeof s["id"] === "string" ? s["id"] : undefined,
    isNew: s["new"] === "1" || s["new"] === true,
    template: typeof s["template"] === "string" ? s["template"] : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Sales orders — ABL Inventory" },
      { name: "description", content: "Customer sales orders and partial fulfillment workflow." },
    ],
  }),
  component: SalesOrdersPage,
});

function statusBadge(status: string, voided: boolean) {
  if (voided || status === "void") return <Badge variant="destructive">Voided</Badge>;
  if (status === "closed" || status === "fully_shipped") return <Badge variant="secondary">{labelize(status)}</Badge>;
  if (status === "partially_shipped" || status === "partially_invoiced") return <Badge variant="outline">{labelize(status)}</Badge>;
  return <Badge variant="outline">{status === "open" || status === "pending" ? "Open" : labelize(status)}</Badge>;
}

function SalesOrdersPage() {
  const { id, isNew, template } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { company, companyId, canWrite, isAdmin } = useCompany();
  const qc = useQueryClient();

  const [quickViewId, setQuickViewId] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [rowModal, setRowModal] = useState<{ modal: ActiveActionModal; so: SoHeader; lines: SoLine[] } | null>(null);

  if (id || isNew) {
    return (
      <SalesOrderForm
        soId={id}
        templateId={template}
        onBack={() => void navigate({ search: { id: undefined, isNew: false, template: undefined } })}
        onSavedId={(savedId) => void navigate({ search: { id: savedId, isNew: false, template: undefined } })}
      />
    );
  }

  const loadSoForAction = async (soId: string): Promise<{ so: SoHeader; lines: SoLine[] } | null> => {
    const { data: txn } = await supabase.from("transactions").select("*").eq("id", soId).maybeSingle();
    if (!txn) return null;
    const { data: dbLines } = await supabase
      .from("transaction_lines")
      .select("*, item:items(sku, name, uom, type, tracking, preferred_vendor_id), tax:tax_codes(kind, rate)")
      .eq("transaction_id", soId)
      .order("line_no");
    const so: SoHeader = {
      id: txn.id,
      ref_no: txn.ref_no,
      txn_date: txn.txn_date,
      due_date: txn.due_date ?? "",
      party_id: txn.party_id ?? "",
      party_name: txn.party_name ?? "",
      location_id: txn.location_id ?? "",
      ship_to: txn.ship_to ?? "",
      bill_to: txn.bill_to ?? "",
      terms: txn.terms ?? "",
      sales_rep: txn.sales_rep ?? "",
      notes: txn.notes ?? "",
      price_mode: (txn.price_mode as PriceMode) || "exclusive",
      discount_type: txn.discount_type,
      discount_rate: Number(txn.discount_rate),
      sc_pwd_id: txn.sc_pwd_id ?? "",
      sc_pwd_name: txn.sc_pwd_name ?? "",
      ewt_atc: txn.ewt_atc ?? "",
      ewt_rate: Number(txn.ewt_rate),
      status: txn.status,
      voided: txn.voided,
    };
    const mapped: SoLine[] = (dbLines ?? []).map((l) => {
      const it = l.item as unknown as { sku: string; name: string; uom: string; type: string; tracking: string; preferred_vendor_id: string | null } | null;
      const tc = l.tax as unknown as { kind: TaxKind; rate: number } | null;
      return {
        id: l.id,
        item_id: l.item_id ?? "",
        sku: it?.sku ?? "",
        name: it?.name ?? "",
        description: l.description ?? it?.name ?? "",
        qty: Number(l.qty),
        qty_fulfilled: Number(l.qty_fulfilled),
        qty_invoiced: Number(l.qty_invoiced),
        uom: l.uom ?? it?.uom ?? "pc",
        rate: Number(l.rate),
        discount_rate: Number(l.discount_rate ?? 0),
        tax_code_id: l.tax_code_id ?? "",
        tax_kind: tc?.kind ?? "vat",
        tax_rate: Number(tc?.rate ?? 12),
        amount: Number(l.amount),
        lot_id: l.lot_id ?? "",
        serial_id: l.serial_id ?? "",
        preferred_vendor_id: it?.preferred_vendor_id ?? null,
        item_type: it?.type ?? "inventory",
        tracking: it?.tracking ?? "none",
      };
    });
    return { so, lines: mapped };
  };

  const openActionModal = async (soId: string, modal: ActiveActionModal) => {
    const loaded = await loadSoForAction(soId);
    if (!loaded) return void toast.error("Could not load sales order");
    setRowModal({ modal, ...loaded });
  };

  const handleDownloadPdf = async (soId: string) => {
    if (!company) return;
    const loaded = await loadSoForAction(soId);
    if (!loaded) return;
    const { so, lines } = loaded;
    const tax = computeTax(
      lines.map((l) => ({ qty: l.qty, rate: l.rate * (1 - l.discount_rate / 100), kind: l.tax_kind, taxRate: l.tax_rate })),
      { priceMode: so.price_mode, vatRegistered: company.vat_registered ?? true, percentageTaxRate: Number(company.percentage_tax_rate ?? 3), discountType: so.discount_type, discountRate: so.discount_rate, ewtRate: so.ewt_rate },
    );
    void downloadBirPdf(company, {
      documentTitle: "SALES ORDER",
      refNo: so.ref_no,
      txnDate: so.txn_date,
      terms: so.terms,
      buyerName: so.party_name,
      buyerAddress: so.bill_to,
      lines: lines.map((l) => ({ qty: l.qty, uom: l.uom, description: l.description, rate: l.rate, amount: l.amount })),
      vatableSales: tax.vatableSales,
      vatExemptSales: tax.vatExemptSales,
      zeroRatedSales: tax.zeroRatedSales,
      vatAmount: tax.vatAmount,
      discountAmount: tax.discountAmount,
      ewtAtc: so.ewt_atc,
      ewtRate: so.ewt_rate,
      ewtAmount: tax.ewtAmount,
      total: tax.totalAmountDue,
      amountDue: tax.amountDueAfterWithholding,
      notes: so.notes,
    });
  };

  const handleCreateJob = async (r: SoListRow) => {
    if (!companyId || !canWrite) return;
    try {
      const { refNo: jobNo } = await nextDocRef(companyId, "job", "JOB-");
      const { data: job, error } = await supabase
        .from("production_jobs")
        .insert({
          company_id: companyId,
          job_no: jobNo,
          name: `${r.ref_no} — ${r.party_name ?? "Customer Job"}`,
          status: "open",
          start_date: todayISO(),
          due_date: r.due_date,
        })
        .select("id, job_no")
        .single();
      if (error) throw error;
      await supabase.from("transactions").update({ job_id: job.id }).eq("id", r.id);
      await writeAuditLog(companyId, "create_job", "sales_order", r.id, { job_id: job.id, job_no: job.job_no });
      toast.success(`Job ${job.job_no} created and linked to ${r.ref_no}`);
      qc.invalidateQueries({ queryKey: ["sales_orders", companyId] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create job");
    }
  };

  const handleDeleteOrders = async (rows: SoListRow[]) => {
    if (!companyId || !canWrite) return void toast.error("Read-only users cannot delete orders");
    let deleted = 0;
    for (const r of rows) {
      const { count } = await supabase
        .from("transactions")
        .select("id", { count: "exact", head: true })
        .eq("parent_txn_id", r.id)
        .in("type", ["shipment", "invoice"]);
      if ((count ?? 0) > 0) {
        toast.error(`Cannot delete ${r.ref_no}: it already has shipments or invoices`);
        continue;
      }
      await supabase.from("transaction_lines").delete().eq("transaction_id", r.id);
      const { error } = await supabase.from("transactions").delete().eq("id", r.id);
      if (error) {
        // Fallback soft-delete if RLS restricts hard delete
        await supabase.from("transactions").update({ archived: true, voided: true, status: "void" }).eq("id", r.id);
      }
      await writeAuditLog(companyId, "delete", "sales_order", r.id, { ref_no: r.ref_no });
      deleted++;
    }
    if (deleted > 0) {
      toast.success(`Deleted ${deleted} sales order(s)`);
      qc.invalidateQueries({ queryKey: ["sales_orders", companyId] });
    }
  };

  const fetchPage = async (a: FetchArgs) => {
    let q = supabase
      .from("transactions")
      .select("id, ref_no, txn_date, due_date, party_id, party_name, terms, status, voided, archived, total, amount_due, notes, job_id", { count: "exact" })
      .eq("company_id", companyId)
      .eq("type", "sales_order");

    if (a.filter === "unarchived") q = q.eq("archived", false);
    else if (a.filter === "archived") q = q.eq("archived", true);
    else if (a.filter === "open") q = q.eq("archived", false).in("status", ["open", "pending", "partially_shipped", "partially_invoiced"]).eq("voided", false);
    else if (a.filter === "closed") q = q.eq("status", "closed");
    else if (a.filter === "voided") q = q.eq("voided", true);

    if (a.search) q = q.or(`ref_no.ilike.%${a.search}%,party_name.ilike.%${a.search}%,notes.ilike.%${a.search}%`);

    const sortMap: Record<string, string> = { ref: "ref_no", date: "txn_date", customer: "party_name", amount: "total" };
    const { data, count, error } = await q
      .order(sortMap[a.sort.key] ?? "txn_date", { ascending: a.sort.dir === "asc" })
      .order("ref_no", { ascending: false })
      .range((a.page - 1) * a.pageSize, a.page * a.pageSize - 1);
    if (error) throw error;
    return { rows: (data ?? []) as SoListRow[], total: count ?? 0 };
  };

  const columns: Column<SoListRow>[] = [
    {
      key: "ref",
      header: "Ref #",
      sortable: true,
      cell: (r) => {
        const hasShipment = ["partially_shipped", "fully_shipped", "closed"].includes(r.status);
        const isReady = !r.voided && r.status !== "void";
        return (
          <div className="flex flex-col gap-0.5">
            <button type="button" className="link-ref text-left" onClick={() => void navigate({ search: { id: r.id, isNew: false, template: undefined } })}>
              {r.ref_no}
            </button>
            <div className="flex items-center gap-1.5 text-slate-500">
              {isReady && <CheckSquare className="h-3.5 w-3.5" aria-label="Ready / Approved" />}
              {hasShipment && <Truck className="h-3.5 w-3.5 text-emerald-600" aria-label="Has shipments" />}
            </div>
          </div>
        );
      },
      csv: (r) => r.ref_no,
    },
    { key: "date", header: "Date", sortable: true, cell: (r) => fmtDate(r.txn_date), csv: (r) => fmtDate(r.txn_date) },
    { key: "customer", header: "Customer", sortable: true, cell: (r) => r.party_name ?? "—", csv: (r) => r.party_name ?? "" },
    { key: "terms", header: "Terms", cell: (r) => r.terms || "—", csv: (r) => r.terms ?? "" },
    {
      key: "amount",
      header: "Amount",
      sortable: true,
      cell: (r) => <div className="text-right tabular-nums">₱{peso(r.total)}</div>,
      csv: (r) => String(r.total),
    },
    {
      key: "payments",
      header: "Payments",
      cell: (r) => {
        const paid = Math.max(0, Number(r.total ?? 0) - Number(r.amount_due ?? r.total ?? 0));
        return <div className="text-right tabular-nums">{paid > 0 ? `₱${peso(paid)}` : ""}</div>;
      },
      csv: (r) => String(Math.max(0, Number(r.total ?? 0) - Number(r.amount_due ?? r.total ?? 0))),
    },
    { key: "status", header: "Status", cell: (r) => statusBadge(r.status, r.voided), csv: (r) => r.status },
    { key: "comment", header: "Comment", cell: (r) => r.notes ?? "", csv: (r) => r.notes ?? "" },
  ];

  // Exact SOS row chevron menu order with separators
  const rowActions: Action<SoListRow>[] = [
    { label: "Quick view", onSelect: (rows) => rows[0] && setQuickViewId(rows[0].id) },
    { label: "PDF", onSelect: (rows) => rows[0] && void handleDownloadPdf(rows[0].id) },
    { label: "Email", onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "email") },
    { label: "Create pick ticket", separatorBefore: true, onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "pick_ticket") },
    {
      label: "Create shipment",
      disabled: (r) => r.voided || r.status === "closed",
      onSelect: (rows) => rows[0] && void navigate({ to: "/shipments/new", search: { fromSO: rows[0].id } }),
    },
    {
      label: "Create invoice",
      disabled: (r) => r.voided || r.status === "closed",
      onSelect: (rows) => rows[0] && void navigate({ to: "/invoices/new", search: { fromSO: rows[0].id } }),
    },
    { label: "Create purchase order", separatorBefore: true, onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "po") },
    { label: "Create transfer", separatorBefore: true, onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "transfer") },
    { label: "Create job", separatorBefore: true, onSelect: (rows) => rows[0] && void handleCreateJob(rows[0]) },
    { label: "Create work order", onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "work_order") },
    { label: "View profit/loss", separatorBefore: true, onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "pnl") },
    {
      label: "Use as template",
      separatorBefore: true,
      onSelect: (rows) => rows[0] && void navigate({ to: "/sales-orders/new", search: { template: rows[0].id } }),
    },
    { label: "Create RMA", separatorBefore: true, onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "rma") },
    { label: "Create return", onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "return") },
    {
      label: (r) => (r.archived ? "Unarchive" : "Archive"),
      separatorBefore: true,
      onSelect: async (rows) => {
        const r = rows[0];
        if (!r || !canWrite) return;
        await supabase.from("transactions").update({ archived: !r.archived }).eq("id", r.id);
        toast.success(r.archived ? "Order unarchived" : "Order archived");
      },
    },
    {
      label: (r) => (r.status === "closed" ? "Open" : "Close"),
      onSelect: async (rows) => {
        const r = rows[0];
        if (!r || !canWrite) return;
        const next = r.status === "closed" ? "open" : "closed";
        await supabase.from("transactions").update({ status: next }).eq("id", r.id);
        toast.success(next === "closed" ? "Order closed" : "Order reopened");
      },
    },
    { label: "Delete", onSelect: handleDeleteOrders },
    { label: "Show transaction history", separatorBefore: true, onSelect: (rows) => rows[0] && setHistoryId(rows[0].id) },
  ];

  const batchActions: Action<SoListRow>[] = [
    { label: "PDF", onSelect: async (rows) => { for (const r of rows) await handleDownloadPdf(r.id); } },
    { label: "Email", onSelect: (rows) => rows[0] && void openActionModal(rows[0].id, "email") },
    {
      label: "Archive",
      onSelect: async (rows) => {
        if (!canWrite) return;
        await supabase.from("transactions").update({ archived: true }).in("id", rows.map((r) => r.id));
        toast.success(`${rows.length} order(s) archived`);
      },
    },
    {
      label: "Unarchive",
      onSelect: async (rows) => {
        if (!canWrite) return;
        await supabase.from("transactions").update({ archived: false }).in("id", rows.map((r) => r.id));
        toast.success(`${rows.length} order(s) unarchived`);
      },
    },
    {
      label: "Open",
      onSelect: async (rows) => {
        if (!canWrite) return;
        await supabase.from("transactions").update({ status: "open" }).in("id", rows.map((r) => r.id));
        toast.success(`${rows.length} order(s) opened`);
      },
    },
    {
      label: "Close",
      onSelect: async (rows) => {
        if (!canWrite) return;
        await supabase.from("transactions").update({ status: "closed" }).in("id", rows.map((r) => r.id));
        toast.success(`${rows.length} order(s) closed`);
      },
    },
    { label: "Delete", onSelect: handleDeleteOrders },
    {
      label: "Create invoice",
      onSelect: async (rows) => {
        if (rows.length === 1 && rows[0]) {
          void navigate({ to: "/invoices/new", search: { fromSO: rows[0].id } });
          return;
        }
        const custIds = new Set(rows.map((r) => r.party_id).filter(Boolean));
        if (custIds.size !== 1 || !companyId) {
          return void toast.error("Select sales orders from the same customer to create a combined invoice");
        }
        const first = rows[0]!;
        const { refNo: invRef, seriesNo } = await nextDocRef(companyId, "invoice", "INV-");
        const { data: allLines } = await supabase
          .from("transaction_lines")
          .select("*")
          .in("transaction_id", rows.map((r) => r.id));
        const remainingLines = (allLines ?? []).filter((l) => Number(l.qty) - Number(l.qty_invoiced) > 0);
        if (remainingLines.length === 0) return void toast.error("No remaining quantities to invoice");
        const tot = remainingLines.reduce((s, l) => s + (Number(l.qty) - Number(l.qty_invoiced)) * Number(l.rate), 0);
        const { data: inv, error } = await supabase
          .from("transactions")
          .insert({
            company_id: companyId,
            type: "invoice",
            ref_no: invRef,
            bir_series_no: seriesNo,
            txn_date: todayISO(),
            party_type: "customer",
            party_id: first.party_id,
            party_name: first.party_name,
            parent_txn_id: first.id,
            status: "open",
            total: tot,
            amount_due: tot,
            notes: `Combined invoice from ${rows.map((r) => r.ref_no).join(", ")}`,
          } as any)
          .select("id")
          .single();
        if (error) return void toast.error(error.message);
        await supabase.from("transaction_lines").insert(
          remainingLines.map((l, idx) => ({
            company_id: companyId,
            transaction_id: inv.id,
            line_no: idx + 1,
            item_id: l.item_id,
            description: l.description,
            qty: Number(l.qty) - Number(l.qty_invoiced),
            uom: l.uom,
            rate: l.rate,
            amount: (Number(l.qty) - Number(l.qty_invoiced)) * Number(l.rate),
            source_line_id: l.id,
          })) as any,
        );
        for (const l of remainingLines) {
          await supabase.from("transaction_lines").update({ qty_invoiced: l.qty }).eq("id", l.id);
        }
        toast.success(`Combined invoice ${invRef} created`);
        void navigate({ to: "/invoices", search: { id: inv.id, isNew: false, fromSo: undefined } });
      },
    },
    {
      label: "Create shipment",
      onSelect: (rows) => {
        if (rows[0]) void navigate({ to: "/shipments/new", search: { fromSO: rows[0].id } });
      },
    },
  ];

  return (
    <div className="p-6">
      <PageHeader title="Sales orders" subtitle="showing unarchived sales orders" />
      {companyId && (
        <DataTable<SoListRow>
          id="sales-orders"
          queryKey={["sales_orders", companyId]}
          columns={columns}
          fetchPage={fetchPage}
          defaultSort={{ key: "date", dir: "desc" }}
          filters={[
            { value: "unarchived", label: "Unarchived" },
            { value: "open", label: "Open / Partial" },
            { value: "closed", label: "Closed" },
            { value: "archived", label: "Archived" },
            { value: "voided", label: "Voided" },
            { value: "all", label: "All" },
          ]}
          rowActions={rowActions}
          batchActions={batchActions}
          {...(canWrite ? { onAdd: () => void navigate({ to: "/sales-orders/new", search: { template: undefined } }) } : {})}
        />
      )}

      {/* Quick View Side Panel */}
      <QuickViewSheet soId={quickViewId} onClose={() => setQuickViewId(null)} />

      {/* Transaction History Side Panel */}
      <TransactionHistorySheet txnId={historyId} onClose={() => setHistoryId(null)} />

      {/* Action Modals from Row Chevron Menu */}
      {rowModal && company && (
        <SalesOrderActionModals
          modal={rowModal.modal}
          onClose={() => setRowModal(null)}
          so={rowModal.so}
          lines={rowModal.lines}
          company={company}
          isAdmin={isAdmin}
          onDone={() => {
            setRowModal(null);
            qc.invalidateQueries({ queryKey: ["sales_orders", companyId] });
          }}
        />
      )}
    </div>
  );
}

function QuickViewSheet({ soId, onClose }: { soId: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["so_quick_view", soId],
    enabled: !!soId,
    queryFn: async () => {
      const { data: txn } = await supabase.from("transactions").select("*").eq("id", soId!).single();
      const { data: lines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name)")
        .eq("transaction_id", soId!)
        .order("line_no");
      return { txn, lines: lines ?? [] };
    },
  });

  return (
    <Sheet open={!!soId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Quick view — {q.data?.txn?.ref_no ?? "..."}</SheetTitle>
        </SheetHeader>
        {q.data?.txn && (
          <div className="mt-4 space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/40 p-3">
              <div><span className="text-muted-foreground">Customer:</span> {q.data.txn.party_name}</div>
              <div><span className="text-muted-foreground">Date:</span> {fmtDate(q.data.txn.txn_date)}</div>
              <div><span className="text-muted-foreground">Terms:</span> {q.data.txn.terms || "—"}</div>
              <div><span className="text-muted-foreground">Status:</span> {labelize(q.data.txn.status)}</div>
            </div>
            <div className="rounded-md border">
              <table className="w-full text-xs">
                <thead className="border-b bg-muted/40 text-left">
                  <tr>
                    <th className="px-2 py-2">Item</th>
                    <th className="px-2 py-2 text-right">Qty</th>
                    <th className="px-2 py-2 text-right">Shipped</th>
                    <th className="px-2 py-2 text-right">Invoiced</th>
                    <th className="px-2 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.lines.map((l: any) => (
                    <tr key={l.id} className="border-b last:border-b-0">
                      <td className="px-2 py-1.5">{l.item?.sku ? `${l.item.sku} — ` : ""}{l.description}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{l.qty}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{l.qty_fulfilled}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{l.qty_invoiced}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">₱{peso(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between border-t pt-2 font-medium">
              <span>Total</span>
              <span>₱{peso(q.data.txn.total)}</span>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function HistorySheet({ soId, onClose }: { soId: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["so_history", soId],
    enabled: !!soId,
    queryFn: async () => {
      const [{ data: logs }, { data: children }] = await Promise.all([
        supabase.from("audit_log").select("*").eq("record_id", soId!).order("changed_at", { ascending: false }).limit(50),
        supabase.from("transactions").select("id, type, ref_no, txn_date, status, total").eq("parent_txn_id", soId!).order("created_at", { ascending: false }),
      ]);
      return { logs: logs ?? [], children: children ?? [] };
    },
  });

  return (
    <Sheet open={!!soId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Transaction history</SheetTitle>
        </SheetHeader>
        <div className="mt-4 space-y-5 text-sm">
          <div>
            <h4 className="mb-2 text-xs font-medium uppercase text-muted-foreground">Linked transactions</h4>
            {(q.data?.children ?? []).length === 0 ? (
              <p className="text-xs text-muted-foreground">No linked shipments, invoices, or pick tickets.</p>
            ) : (
              <ul className="space-y-1.5">
                {(q.data?.children ?? []).map((c: any) => (
                  <li key={c.id} className="flex items-center justify-between rounded border px-3 py-2 text-xs">
                    <span><span className="font-medium">{c.ref_no}</span> · {labelize(c.type)} · {fmtDate(c.txn_date)}</span>
                    <Badge variant="outline">{labelize(c.status)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="mb-2 text-xs font-medium uppercase text-muted-foreground">Audit log</h4>
            {(q.data?.logs ?? []).length === 0 ? (
              <p className="text-xs text-muted-foreground">No audit entries recorded yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {(q.data?.logs ?? []).map((l: any) => (
                  <li key={l.id} className="rounded border px-3 py-2 text-xs">
                    <div className="font-medium">{labelize(l.action)}</div>
                    <div className="text-muted-foreground">{new Date(l.created_at).toLocaleString()}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function SalesOrderForm({
  soId,
  templateId,
  onBack,
  onSavedId,
}: {
  soId?: string | undefined;
  templateId?: string | undefined;
  onBack: () => void;
  onSavedId: (id: string) => void;
}) {
  const { company, companyId, canWrite, isAdmin } = useCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [modal, setModal] = useState<ActiveActionModal>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [header, setHeader] = useState<SoHeader>({
    id: soId ?? "",
    ref_no: "(Auto)",
    txn_date: todayISO(),
    due_date: "",
    party_id: "",
    party_name: "",
    location_id: "",
    ship_to: "",
    bill_to: "",
    terms: "Net 30",
    sales_rep: "",
    notes: "",
    price_mode: (company?.price_mode as PriceMode) ?? "exclusive",
    discount_type: "none",
    discount_rate: 0,
    sc_pwd_id: "",
    sc_pwd_name: "",
    ewt_atc: "",
    ewt_rate: 0,
    status: "open",
    voided: false,
  });

  const [customerTin, setCustomerTin] = useState("");
  const [customerTaxType, setCustomerTaxType] = useState("");
  const [lines, setLines] = useState<SoLine[]>([]);

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  const taxCodesQ = useQuery({
    queryKey: ["so_tax_codes", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data } = await supabase.from("tax_codes").select("id, code, kind, rate").eq("company_id", companyId).eq("archived", false);
      return data ?? [];
    },
  });

  const atcQ = useQuery({
    queryKey: ["so_atc_codes", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data } = await supabase.from("atc_codes").select("code, description, rate").eq("company_id", companyId).eq("archived", false);
      return data ?? [];
    },
  });

  const loadSourceId = soId || templateId;
  const detailQ = useQuery({
    queryKey: ["so_detail", loadSourceId],
    enabled: !!loadSourceId,
    queryFn: async () => {
      const { data: txn, error } = await supabase.from("transactions").select("*").eq("id", loadSourceId!).single();
      if (error) throw error;
      const { data: txnLines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name, uom, type, tracking, preferred_vendor_id), tax:tax_codes(kind, rate)")
        .eq("transaction_id", loadSourceId!)
        .order("line_no");
      return { txn, lines: txnLines ?? [] };
    },
  });

  const relatedQ = useQuery({
    queryKey: ["so_related", soId],
    enabled: !!soId,
    queryFn: async () => {
      const { data } = await supabase
        .from("transactions")
        .select("id, type, ref_no, txn_date, status, total, parent_txn_id")
        .eq("company_id", companyId)
        .eq("parent_txn_id", soId!)
        .order("txn_date", { ascending: false });
      return data ?? [];
    },
  });

  useEffect(() => {
    if (!detailQ.data) return;
    const { txn, lines: dbLines } = detailQ.data;
    const isTemplate = Boolean(templateId && !soId);
    setHeader({
      id: isTemplate ? "" : txn.id,
      ref_no: isTemplate ? "(Auto)" : txn.ref_no,
      txn_date: isTemplate ? todayISO() : txn.txn_date,
      due_date: isTemplate ? "" : (txn.due_date ?? ""),
      party_id: txn.party_id ?? "",
      party_name: txn.party_name ?? "",
      location_id: txn.location_id ?? "",
      ship_to: txn.ship_to ?? "",
      bill_to: txn.bill_to ?? "",
      terms: txn.terms ?? "",
      sales_rep: txn.sales_rep ?? "",
      notes: txn.notes ?? "",
      price_mode: (txn.price_mode as PriceMode) || "exclusive",
      discount_type: txn.discount_type,
      discount_rate: Number(txn.discount_rate),
      sc_pwd_id: txn.sc_pwd_id ?? "",
      sc_pwd_name: txn.sc_pwd_name ?? "",
      ewt_atc: txn.ewt_atc ?? "",
      ewt_rate: Number(txn.ewt_rate),
      status: isTemplate ? "open" : txn.status,
      voided: isTemplate ? false : txn.voided,
    });
    const mapped: SoLine[] = dbLines.map((l) => {
      const it = l.item as unknown as { sku: string; name: string; uom: string; type: string; tracking: string; preferred_vendor_id: string | null } | null;
      const tc = l.tax as unknown as { kind: TaxKind; rate: number } | null;
      return {
        ...(isTemplate ? {} : { id: l.id }),
        item_id: l.item_id ?? "",
        sku: it?.sku ?? "",
        name: it?.name ?? "",
        description: l.description ?? it?.name ?? "",
        qty: Number(l.qty),
        qty_fulfilled: isTemplate ? 0 : Number(l.qty_fulfilled),
        qty_invoiced: isTemplate ? 0 : Number(l.qty_invoiced),
        uom: l.uom ?? it?.uom ?? "pc",
        rate: Number(l.rate),
        discount_rate: Number(l.discount_rate ?? 0),
        tax_code_id: l.tax_code_id ?? "",
        tax_kind: tc?.kind ?? "vat",
        tax_rate: Number(tc?.rate ?? 12),
        amount: Number(l.amount),
        lot_id: l.lot_id ?? "",
        serial_id: l.serial_id ?? "",
        preferred_vendor_id: it?.preferred_vendor_id ?? null,
        item_type: it?.type ?? "inventory",
        tracking: it?.tracking ?? "none",
      };
    });
    setLines(mapped);
    setDirty(isTemplate);
  }, [detailQ.data, templateId, soId]);

  useEffect(() => {
    if (!header.party_id) {
      setCustomerTin("");
      setCustomerTaxType("");
      return;
    }
    supabase
      .from("customers")
      .select("tin, tax_type")
      .eq("id", header.party_id)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          setCustomerTin(data.tin ?? "");
          setCustomerTaxType(labelize(data.tax_type));
        }
      });
  }, [header.party_id]);

  // Check availability for lines when items/location change
  useEffect(() => {
    if (!companyId || lines.length === 0) return;
    let active = true;
    (async () => {
      const updated = await Promise.all(
        lines.map(async (l) => {
          if (!l.item_id) return l;
          const avail = await getItemAvailability(companyId, l.item_id, header.location_id || null);
          return { ...l, onHand: avail.onHand, committed: avail.committed, available: avail.available };
        }),
      );
      if (active) setLines(updated);
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, header.location_id, lines.length]);

  const taxResult = useMemo(() => {
    return computeTax(
      lines.map((l) => ({
        qty: l.qty,
        rate: l.rate * (1 - l.discount_rate / 100),
        kind: l.tax_kind,
        taxRate: l.tax_rate,
      })),
      {
        priceMode: header.price_mode,
        vatRegistered: company?.vat_registered ?? true,
        percentageTaxRate: Number(company?.percentage_tax_rate ?? 3),
        discountType: header.discount_type,
        discountRate: header.discount_rate,
        ewtRate: header.ewt_rate,
      },
    );
  }, [lines, header.price_mode, header.discount_type, header.discount_rate, header.ewt_rate, company]);

  const addLineByItem = async (itemId: string, item?: ItemOption) => {
    let it = item;
    if (!it) {
      const { data } = await supabase
        .from("items")
        .select("id, sku, name, description, barcode, price, cost, uom, type, tracking, decimals_allowed, preferred_vendor_id, tax_code_id, tax_code:tax_codes(id, code, kind, rate)")
        .eq("id", itemId)
        .maybeSingle();
      if (!data) return;
      it = data as unknown as ItemOption;
    }
    const avail = await getItemAvailability(companyId, it.id, header.location_id || null);
    setDirty(true);
    setLines((prev) => [
      ...prev,
      {
        item_id: it!.id,
        sku: it!.sku,
        name: it!.name,
        description: it!.description || it!.name,
        qty: 1,
        qty_fulfilled: 0,
        qty_invoiced: 0,
        uom: it!.uom,
        rate: Number(it!.price),
        discount_rate: 0,
        tax_code_id: it!.tax_code?.id ?? "",
        tax_kind: (it!.tax_code?.kind as TaxKind) ?? "vat",
        tax_rate: Number(it!.tax_code?.rate ?? 12),
        amount: Number(it!.price),
        lot_id: "",
        serial_id: "",
        preferred_vendor_id: it!.preferred_vendor_id,
        item_type: it!.type,
        tracking: it!.tracking,
        onHand: avail.onHand,
        committed: avail.committed,
        available: avail.available,
      },
    ]);
  };

  const handleSave = async (closeAfter = false): Promise<string | null> => {
    if (!header.party_id) {
      toast.error("Select a customer");
      return null;
    }
    if (lines.length === 0) {
      toast.error("Add at least one line item");
      return null;
    }
    setSaving(true);
    try {
      const { data: savedId, error } = await supabase.rpc("save_transaction", {
        p: {
          id: header.id || null,
          company_id: companyId,
          type: "sales_order",
          status: header.status,
          txn_date: header.txn_date,
          due_date: header.due_date || null,
          party_type: "customer",
          party_id: header.party_id,
          party_name: header.party_name,
          location_id: header.location_id || lookups?.locations[0]?.id || null,
          ship_to: header.ship_to,
          bill_to: header.bill_to,
          terms: header.terms,
          sales_rep: header.sales_rep,
          notes: header.notes,
          price_mode: header.price_mode,
          vatable_sales: taxResult.vatableSales,
          vat_exempt_sales: taxResult.vatExemptSales,
          zero_rated_sales: taxResult.zeroRatedSales,
          vat_amount: taxResult.vatAmount,
          percentage_tax_amount: taxResult.percentageTax,
          discount_type: header.discount_type,
          discount_rate: header.discount_rate,
          discount_amount: taxResult.discountAmount,
          sc_pwd_id: header.sc_pwd_id || null,
          sc_pwd_name: header.sc_pwd_name || null,
          ewt_atc: header.ewt_atc || null,
          ewt_rate: header.ewt_rate,
          ewt_amount: taxResult.ewtAmount,
          total: taxResult.totalAmountDue,
          amount_due: taxResult.amountDueAfterWithholding,
          lines: lines.map((l, idx) => ({
            item_id: l.item_id,
            description: l.description,
            qty: l.qty,
            qty_fulfilled: l.qty_fulfilled,
            qty_invoiced: l.qty_invoiced,
            uom: l.uom,
            rate: l.rate,
            discount_rate: l.discount_rate,
            amount: taxResult.lines[idx]?.net ?? roundQty(l.qty * l.rate * (1 - l.discount_rate / 100), 2),
            tax_code_id: l.tax_code_id || null,
            vat_amount: taxResult.lines[idx]?.vat ?? 0,
            lot_id: l.lot_id || null,
            serial_id: l.serial_id || null,
            picked: Boolean((l as { picked?: boolean }).picked),
            source_line_id: (l as { source_line_id?: string | null }).source_line_id ?? null,
          })),
        },
      });
      if (error) throw error;
      await writeAuditLog(companyId, header.id ? "update" : "create", "sales_order", savedId, { ref_no: header.ref_no });
      toast.success("Sales Order saved");
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["sales_orders", companyId] });
      if (closeAfter) onBack();
      else onSavedId(savedId);
      return savedId;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const hasOpenShipQty = lines.some((l) => l.qty - l.qty_fulfilled > 0);
  const hasOpenInvoiceQty = lines.some((l) => l.qty - l.qty_invoiced > 0);
  const isClosedOrVoid = header.voided || header.status === "closed" || header.status === "void";

  const goWithSaveCheck = async (target: "shipment" | "invoice") => {
    if (!soId) return;
    if (dirty) {
      const ok = window.confirm("You have unsaved changes. Save the Sales Order before continuing?");
      if (!ok) return;
      const saved = await handleSave(false);
      if (!saved) return;
    }
    if (target === "shipment") {
      void navigate({ to: "/shipments/new", search: { fromSO: soId } });
    } else {
      void navigate({ to: "/invoices/new", search: { fromSO: soId } });
    }
  };

  const handlePrint = () => {
    if (!company) return;
    void downloadBirPdf(company, {
      documentTitle: "SALES ORDER",
      refNo: header.ref_no,
      txnDate: header.txn_date,
      terms: header.terms,
      buyerName: header.party_name,
      buyerTin: customerTin,
      buyerAddress: header.bill_to,
      lines: lines.map((l) => ({
        qty: l.qty,
        uom: l.uom,
        description: l.description,
        rate: l.rate,
        amount: l.amount,
      })),
      vatableSales: taxResult.vatableSales,
      vatExemptSales: taxResult.vatExemptSales,
      zeroRatedSales: taxResult.zeroRatedSales,
      vatAmount: taxResult.vatAmount,
      discountAmount: taxResult.discountAmount,
      ewtAtc: header.ewt_atc,
      ewtRate: header.ewt_rate,
      ewtAmount: taxResult.ewtAmount,
      total: taxResult.totalAmountDue,
      amountDue: taxResult.amountDueAfterWithholding,
      notes: header.notes,
    });
  };

  const handleClose = () => {
    if (dirty && !window.confirm("You have unsaved changes. Discard and close?")) return;
    onBack();
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Top Action Bar matching SOS Inventory */}
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-2.5">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={handleClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
          <h1 className="text-lg font-medium text-foreground">
            {soId ? `Sales order | ${header.ref_no}` : "Sales order"}
          </h1>
          {statusBadge(header.status, header.voided)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="icon" onClick={handlePrint} title="Print / PDF" className="rounded-[6px]">
            <Printer className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" onClick={() => toast.info("Attachments available on saved orders")} title="Attachments" className="rounded-[6px]">
            <Paperclip className="h-4 w-4" />
          </Button>
          {soId && (
            <>
              <Button
                variant="outline"
                size="sm"
                className="rounded-[6px]"
                disabled={isClosedOrVoid || !hasOpenShipQty}
                title={isClosedOrVoid ? "Order is closed or voided" : !hasOpenShipQty ? "Nothing left to ship" : "Create shipment"}
                onClick={() => void goWithSaveCheck("shipment")}
              >
                Create shipment
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="rounded-[6px]"
                disabled={isClosedOrVoid || !hasOpenInvoiceQty}
                title={isClosedOrVoid ? "Order is closed or voided" : !hasOpenInvoiceQty ? "Nothing left to invoice" : "Create invoice"}
                onClick={() => void goWithSaveCheck("invoice")}
              >
                Create invoice
              </Button>
            </>
          )}
          {soId && company && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="rounded-[6px]">
                  More <ChevronDown className="ml-1 h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={handlePrint}>PDF</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setModal("email")}>Email</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setModal("pick_ticket")}>Create pick ticket</DropdownMenuItem>
                <DropdownMenuItem disabled={isClosedOrVoid || !hasOpenShipQty} onClick={() => void goWithSaveCheck("shipment")}>
                  Create shipment
                </DropdownMenuItem>
                <DropdownMenuItem disabled={isClosedOrVoid || !hasOpenInvoiceQty} onClick={() => void goWithSaveCheck("invoice")}>
                  Create invoice
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setModal("po")}>Create purchase order</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setModal("transfer")}>Create transfer</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setModal("work_order")}>Create work order</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setModal("pnl")}>View profit/loss</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void navigate({ to: "/sales-orders/new", search: { template: soId } })}>
                  Use as template
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setModal("rma")}>Create RMA</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setModal("return")}>Create return</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {canWrite && !header.voided && (
            <>
              <Button variant="outline" size="sm" onClick={() => void handleSave(false)} disabled={saving} className="rounded-[6px]">
                Save
              </Button>
              <Button size="sm" onClick={() => void handleSave(true)} disabled={saving} className="rounded-[6px]">
                {saving ? "Saving…" : "Save and close"}
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1400px] p-4 md:p-6">
        <PageHeader
          title={soId ? `Sales Order ${header.ref_no}` : "New Sales Order"}
          subtitle={customerTin ? `TIN ${customerTin} · ${customerTaxType}` : "Customer order & fulfillment"}
          actions={statusBadge(header.status, header.voided)}
        />

        <Tabs defaultValue="order">
          <TabsList className="mb-4">
            <TabsTrigger value="order">Order</TabsTrigger>
            {soId && <TabsTrigger value="related">Related transactions</TabsTrigger>}
          </TabsList>

          <TabsContent value="order" className="space-y-4">
            <div className="grid grid-cols-1 gap-4 rounded-[10px] border bg-card p-5 md:grid-cols-3">
              <div>
                <Label htmlFor="so-cust">Customer *</Label>
                <div className="mt-1">
                  <CustomerSelect
                    id="so-cust"
                    value={header.party_id}
                    selectedLabel={header.party_name || undefined}
                    onChange={(id, c?: CustomerOption) => {
                      setDirty(true);
                      setHeader((h) => ({
                        ...h,
                        party_id: id,
                        party_name: c?.name ?? "",
                        bill_to: c?.registered_address ?? h.bill_to,
                        ship_to: c?.registered_address ?? h.ship_to,
                        terms: c?.terms ?? h.terms,
                        ewt_atc: c?.default_atc ?? h.ewt_atc,
                        sc_pwd_id: c?.sc_pwd_id ?? "",
                        sc_pwd_name: c?.sc_pwd_name ?? "",
                      }));
                    }}
                  />
                </div>
              </div>
              <div>
                <Label htmlFor="so-loc">Location</Label>
                <div className="mt-1">
                  <SearchableSelect
                    id="so-loc"
                    value={header.location_id}
                    options={lookups?.locations ?? []}
                    placeholder="Default location"
                    onChange={(val) => {
                      setDirty(true);
                      setHeader((h) => ({ ...h, location_id: val }));
                    }}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label htmlFor="so-date">Order date</Label>
                  <Input id="so-date" type="date" value={header.txn_date} onChange={(e) => { setDirty(true); setHeader((h) => ({ ...h, txn_date: e.target.value })); }} className="mt-1 rounded-[6px]" />
                </div>
                <div>
                  <Label htmlFor="so-due">Due date</Label>
                  <Input id="so-due" type="date" value={header.due_date} onChange={(e) => { setDirty(true); setHeader((h) => ({ ...h, due_date: e.target.value })); }} className="mt-1 rounded-[6px]" />
                </div>
              </div>
              <div>
                <Label htmlFor="so-bill">Bill to</Label>
                <Input id="so-bill" value={header.bill_to} onChange={(e) => { setDirty(true); setHeader((h) => ({ ...h, bill_to: e.target.value })); }} className="mt-1 rounded-[6px]" />
              </div>
              <div>
                <Label htmlFor="so-ship">Ship to</Label>
                <Input id="so-ship" value={header.ship_to} onChange={(e) => { setDirty(true); setHeader((h) => ({ ...h, ship_to: e.target.value })); }} className="mt-1 rounded-[6px]" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label htmlFor="so-terms">Terms</Label>
                  <div className="mt-1">
                    <SearchableSelect
                      id="so-terms"
                      value={(lookups?.terms ?? []).find((t) => t.name === header.terms)?.id ?? ""}
                      selectedLabel={header.terms || undefined}
                      options={lookups?.terms ?? []}
                      placeholder="Select terms..."
                      onChange={(_id, opt) => {
                        setDirty(true);
                        setHeader((h) => ({ ...h, terms: opt?.name ?? "" }));
                      }}
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="so-rep">Sales rep</Label>
                  <div className="mt-1">
                    <SearchableSelect
                      id="so-rep"
                      value={(lookups?.salesReps ?? []).find((r) => r.name === header.sales_rep)?.id ?? ""}
                      selectedLabel={header.sales_rep || undefined}
                      options={lookups?.salesReps ?? []}
                      placeholder="Select rep..."
                      onChange={(_id, opt) => {
                        setDirty(true);
                        setHeader((h) => ({ ...h, sales_rep: opt?.name ?? "" }));
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-[10px] border bg-card p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="section-label">Line items</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-72">
                    <BarcodeScanBar placeholder="Scan barcode / SKU to add…" onMatch={(m) => void addLineByItem(m.itemId)} />
                  </div>
                  <div className="w-64">
                    <ItemSelect
                      value=""
                      locationId={header.location_id || undefined}
                      placeholder="+ Add item..."
                      onChange={(itemId, item) => itemId && void addLineByItem(itemId, item)}
                    />
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-2">Item / Description</th>
                      <th className="w-20 py-2 pr-2 text-right">Qty</th>
                      <th className="w-16 py-2 pr-2">UOM</th>
                      <th className="w-24 py-2 pr-2 text-right">Rate</th>
                      <th className="w-16 py-2 pr-2 text-right">Disc%</th>
                      <th className="w-28 py-2 pr-2">Tax</th>
                      <th className="w-24 py-2 pr-2 text-right">Amount</th>
                      <th className="w-28 py-2 pr-2 text-right">Ship / Inv / Rem</th>
                      <th className="w-28 py-2 pr-2 text-right">Avail</th>
                      <th className="w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.length === 0 && (
                      <tr>
                        <td colSpan={10} className="py-6 text-center text-muted-foreground">
                          No lines yet. Add an item or scan a barcode above.
                        </td>
                      </tr>
                    )}
                    {lines.map((l, idx) => {
                      const short = l.item_type === "inventory" && l.available !== undefined && l.qty > l.available;
                      const remaining = Math.max(0, l.qty - l.qty_fulfilled);
                      return (
                        <tr key={idx} className="border-b">
                          <td className="py-1.5 pr-2">
                            <Input
                              value={l.description}
                              onChange={(e) => { setDirty(true); setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x))); }}
                              className="h-8 rounded-[6px]"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <Input
                              type="number"
                              step="any"
                              value={l.qty}
                              onChange={(e) => {
                                setDirty(true);
                                const q = Number(e.target.value) || 0;
                                setLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, qty: q, amount: roundQty(q * x.rate * (1 - x.discount_rate / 100), 2) } : x,
                                  ),
                                );
                              }}
                              className="h-8 rounded-[6px] text-right"
                            />
                          </td>
                          <td className="py-1.5 pr-2">{l.uom}</td>
                          <td className="py-1.5 pr-2">
                            <Input
                              type="number"
                              step="any"
                              value={l.rate}
                              onChange={(e) => {
                                setDirty(true);
                                const r = Number(e.target.value) || 0;
                                setLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, rate: r, amount: roundQty(x.qty * r * (1 - x.discount_rate / 100), 2) } : x,
                                  ),
                                );
                              }}
                              className="h-8 rounded-[6px] text-right"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <Input
                              type="number"
                              step="any"
                              value={l.discount_rate}
                              onChange={(e) => {
                                setDirty(true);
                                const d = Number(e.target.value) || 0;
                                setLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, discount_rate: d, amount: roundQty(x.qty * x.rate * (1 - d / 100), 2) } : x,
                                  ),
                                );
                              }}
                              className="h-8 rounded-[6px] text-right"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <SearchableSelect
                              value={l.tax_code_id}
                              options={(taxCodesQ.data ?? []).map((t) => ({ id: t.id, name: t.code }))}
                              clearable={false}
                              className="h-8 text-xs"
                              onChange={(val) => {
                                setDirty(true);
                                const tc = (taxCodesQ.data ?? []).find((t) => t.id === val);
                                setLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx
                                      ? {
                                          ...x,
                                          tax_code_id: val,
                                          tax_kind: (tc?.kind as TaxKind) ?? "vat",
                                          tax_rate: Number(tc?.rate ?? 12),
                                        }
                                      : x,
                                  ),
                                );
                              }}
                            />
                          </td>
                          <td className="py-1.5 pr-2 text-right font-medium">₱{peso(l.amount)}</td>
                          <td className="py-1.5 pr-2 text-right text-xs text-muted-foreground">
                            {num(l.qty_fulfilled, 0)} / {num(l.qty_invoiced, 0)} / {num(remaining, 0)}
                          </td>
                          <td className={`py-1.5 pr-2 text-right text-xs ${short ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                            {l.available !== undefined ? `${num(l.available, 0)} (${num(l.onHand ?? 0, 0)} OH)` : "—"}
                          </td>
                          <td className="py-1.5 text-right">
                            <button
                              type="button"
                              aria-label="Remove line"
                              onClick={() => { setDirty(true); setLines((prev) => prev.filter((_, i) => i !== idx)); }}
                              className="text-destructive"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-[10px] border bg-card p-5 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="so-disc">Discount type</Label>
                    <div className="mt-1">
                      <SearchableSelect
                        id="so-disc"
                        value={header.discount_type}
                        clearable={false}
                        options={[
                          { id: "none", name: "None" },
                          { id: "regular", name: "Regular %" },
                          { id: "senior", name: "Senior Citizen (20%)" },
                          { id: "pwd", name: "PWD (20%)" },
                        ]}
                        onChange={(v) => { setDirty(true); setHeader((h) => ({ ...h, discount_type: (v || "none") as DiscountType })); }}
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="so-atc">EWT ATC</Label>
                    <div className="mt-1">
                      <SearchableSelect
                        id="so-atc"
                        value={header.ewt_atc}
                        options={(atcQ.data ?? []).map((a) => ({ id: a.code, name: `${a.code} (${a.rate}%)` }))}
                        placeholder="None"
                        onChange={(val) => {
                          setDirty(true);
                          const a = (atcQ.data ?? []).find((x) => x.code === val);
                          setHeader((h) => ({ ...h, ewt_atc: val, ewt_rate: Number(a?.rate ?? 0) }));
                        }}
                      />
                    </div>
                  </div>
                </div>
                <div>
                  <Label htmlFor="so-notes">Comment / Notes</Label>
                  <Input id="so-notes" value={header.notes} onChange={(e) => { setDirty(true); setHeader((h) => ({ ...h, notes: e.target.value })); }} className="mt-1 rounded-[6px]" />
                </div>
              </div>

              <div className="rounded-[10px] border bg-card p-5 text-sm space-y-1.5">
                <div className="flex justify-between"><span className="text-muted-foreground">VATable Sales</span><span>₱{peso(taxResult.vatableSales)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">VAT-Exempt Sales</span><span>₱{peso(taxResult.vatExemptSales)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Zero-Rated Sales</span><span>₱{peso(taxResult.zeroRatedSales)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">VAT 12%</span><span>₱{peso(taxResult.vatAmount)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Discount</span><span>-₱{peso(taxResult.discountAmount)}</span></div>
                <div className="flex justify-between border-t pt-1.5 font-medium"><span>Total</span><span>₱{peso(taxResult.totalAmountDue)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Less EWT ({header.ewt_atc || "0%"})</span><span>-₱{peso(taxResult.ewtAmount)}</span></div>
                <div className="flex justify-between border-t pt-1.5 text-base font-medium"><span>Amount Due</span><span>₱{peso(taxResult.amountDueAfterWithholding)}</span></div>
              </div>
            </div>
          </TabsContent>

          {soId && (
            <TabsContent value="related">
              <div className="rounded-[10px] border bg-card p-5">
                <h3 className="section-label mb-3">Related transactions ({header.ref_no})</h3>
                {(relatedQ.data ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No linked Pick Tickets, Shipments, Invoices, or Returns yet.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {(relatedQ.data ?? []).map((t) => (
                      <li key={t.id} className="flex items-center justify-between rounded-md border bg-surface px-3 py-2">
                        <div>
                          {t.type === "invoice" ? (
                            <Link to="/invoices" search={{ id: t.id, isNew: false, fromSo: undefined }} className="link-ref font-medium">
                              {t.ref_no}
                            </Link>
                          ) : (
                            <span className="font-medium">{t.ref_no}</span>
                          )}{" "}
                          · {labelize(t.type)} · {fmtDate(t.txn_date)}
                        </div>
                        <div className="flex items-center gap-3">
                          <Badge variant="outline">{labelize(t.status)}</Badge>
                          <span>₱{peso(t.total)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </TabsContent>
          )}
        </Tabs>

        {company && (
          <SalesOrderActionModals
            modal={modal}
            onClose={() => setModal(null)}
            so={header}
            lines={lines}
            company={company}
            isAdmin={isAdmin}
            onDone={() => void detailQ.refetch()}
          />
        )}
      </div>
    </div>
  );
}
