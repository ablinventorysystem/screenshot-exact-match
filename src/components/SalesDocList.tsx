import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, FileText, Printer } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { useCompany } from "@/lib/company";
import { fmtDate, labelize, num, peso, todayISO } from "@/lib/format";
import { writeAuditLog } from "@/lib/txn-lookups";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, type Action, type Column, type FetchArgs } from "@/components/DataTable";
import { CreatePdfDialog } from "@/components/CreatePdfDialog";
import { TransactionHistorySheet } from "@/components/TransactionHistorySheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CustomerSelect, type CustomerOption } from "@/components/EntitySelects";

type TxnType = Database["public"]["Enums"]["txn_type"];

interface DocRow {
  id: string;
  ref_no: string;
  txn_date: string;
  party_name: string | null;
  status: string;
  total: number;
  notes: string | null;
  voided: boolean;
}

export function SalesDocList({
  type,
  title,
  subtitle,
  printable,
  onAddOverride,
  onOpenOverride,
}: {
  type: TxnType;
  title: string;
  subtitle: string;
  printable?: boolean;
  onAddOverride?: () => void;
  onOpenOverride?: (id: string) => void;
}) {
  const { companyId, canWrite } = useCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [pdfIds, setPdfIds] = useState<string[] | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ id: string; ref: string } | null>(null);

  const fetchPage = async (a: FetchArgs) => {
    let q = supabase
      .from("transactions")
      .select("id, ref_no, txn_date, party_name, status, total, notes, voided", { count: "exact" })
      .eq("company_id", companyId)
      .eq("type", type);
    if (a.filter && a.filter !== "all") q = q.eq("status", a.filter);
    if (a.search) q = q.or(`ref_no.ilike.%${a.search}%,party_name.ilike.%${a.search}%,notes.ilike.%${a.search}%`);
    const sortMap: Record<string, string> = { ref: "ref_no", date: "txn_date", customer: "party_name", total: "total" };
    const { data, count, error } = await q
      .order(sortMap[a.sort.key] ?? "txn_date", { ascending: a.sort.dir === "asc" })
      .order("ref_no", { ascending: false })
      .range((a.page - 1) * a.pageSize, a.page * a.pageSize - 1);
    if (error) throw error;
    return { rows: (data ?? []) as DocRow[], total: count ?? 0 };
  };

  const columns: Column<DocRow>[] = [
    {
      key: "ref",
      header: "Ref #",
      sortable: true,
      cell: (r) => (
        <button type="button" className="link-ref text-left" onClick={() => (onOpenOverride ? onOpenOverride(r.id) : setSelectedId(r.id))}>
          {r.ref_no}
        </button>
      ),
      csv: (r) => r.ref_no,
    },
    { key: "date", header: "Date", sortable: true, cell: (r) => fmtDate(r.txn_date), csv: (r) => fmtDate(r.txn_date) },
    { key: "customer", header: "Customer", sortable: true, cell: (r) => r.party_name ?? "—", csv: (r) => r.party_name ?? "" },
    {
      key: "status",
      header: "Status",
      cell: (r) => <Badge variant={r.voided ? "destructive" : "outline"}>{r.voided ? "Voided" : labelize(r.status)}</Badge>,
      csv: (r) => r.status,
    },
    { key: "total", header: "Total", sortable: true, cell: (r) => `₱${peso(r.total)}`, csv: (r) => String(r.total) },
    { key: "notes", header: "Notes", cell: (r) => r.notes ?? "—", csv: (r) => r.notes ?? "" },
  ];

  const rowActions: Action<DocRow>[] = [
    { label: "Quick view", onSelect: (rows) => rows[0] && setSelectedId(rows[0].id) },
    { label: "Create PDF", onSelect: (rows) => rows[0] && setPdfIds([rows[0].id]) },
    {
      label: "Email",
      onSelect: async (rows) => {
        if (!rows[0] || !companyId) return;
        await writeAuditLog(companyId, "emailed", type, rows[0].id, { ref_no: rows[0].ref_no });
        toast.success(`Email prepared for ${rows[0].ref_no}`);
      },
    },
    ...(type === "sales_receipt"
      ? [
          {
            label: "Create return item",
            separatorBefore: true,
            disabled: (r: DocRow) => r.voided,
            tooltip: (r: DocRow) => (r.voided ? "Cannot create return from a voided receipt" : undefined),
            onSelect: (rows: DocRow[]) =>
              rows[0] && void navigate({ to: "/returns/new", search: { fromInvoice: undefined, fromSalesReceipt: rows[0].id } }),
          } as Action<DocRow>,
        ]
      : []),
    {
      label: "Use as template",
      separatorBefore: true,
      onSelect: () => setCreateOpen(true),
    },
    {
      label: "Void",
      disabled: (r) => r.voided,
      tooltip: (r) => (r.voided ? "Document is already voided" : undefined),
      onSelect: async (rows) => {
        if (!rows[0] || !canWrite || !companyId) return;
        const reason = window.prompt("Reason for voiding:");
        if (!reason?.trim()) return;
        const { error } = await supabase.rpc("void_transaction", { _id: rows[0].id, _reason: reason.trim() });
        if (error) return void toast.error(error.message);
        await writeAuditLog(companyId, "voided", type, rows[0].id, { reason: reason.trim() });
        toast.success(`${rows[0].ref_no} voided`);
        qc.invalidateQueries({ queryKey: [type, companyId] });
      },
    },
    {
      label: "Archive",
      onSelect: async (rows) => {
        if (!rows[0] || !canWrite) return;
        await supabase.from("transactions").update({ archived: true }).eq("id", rows[0].id);
        toast.success(`${rows[0].ref_no} archived`);
        qc.invalidateQueries({ queryKey: [type, companyId] });
      },
    },
    {
      label: "Show transaction history",
      separatorBefore: true,
      onSelect: (rows) => rows[0] && setHistoryTarget({ id: rows[0].id, ref: rows[0].ref_no }),
    },
  ];

  return (
    <div className="p-6">
      <PageHeader title={title} subtitle={subtitle} />
      {companyId && (
        <DataTable<DocRow>
          id={type}
          queryKey={[type, companyId]}
          columns={columns}
          fetchPage={fetchPage}
          defaultSort={{ key: "date", dir: "desc" }}
          rowActions={rowActions}
          batchActions={[
            { label: "PDF", onSelect: (rows) => setPdfIds(rows.map((r) => r.id)) },
            {
              label: "Archive",
              onSelect: async (rows) => {
                if (!canWrite) return;
                await supabase.from("transactions").update({ archived: true }).in("id", rows.map((r) => r.id));
                toast.success(`${rows.length} archived`);
              },
            },
          ]}
          {...(canWrite ? { onAdd: () => (onAddOverride ? onAddOverride() : setCreateOpen(true)) } : {})}
        />
      )}
      {selectedId && (
        <DocDetailDialog
          txnId={selectedId}
          docType={type}
          printable={printable}
          onCreatePdf={() => setPdfIds([selectedId])}
          onShowHistory={(ref) => setHistoryTarget({ id: selectedId, ref })}
          onClose={() => setSelectedId(null)}
        />
      )}
      {type === "sales_receipt" && (
        <CreatePdfDialog
          open={!!pdfIds}
          onOpenChange={(o) => !o && setPdfIds(null)}
          docType="sales_receipt"
          txnIds={pdfIds ?? []}
        />
      )}
      <TransactionHistorySheet
        txnId={historyTarget?.id ?? null}
        refNo={historyTarget?.ref}
        onClose={() => setHistoryTarget(null)}
      />
      <QuickCreateDocDrawer
        type={type}
        title={`New ${title.slice(0, -1)}`}
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={() => qc.invalidateQueries({ queryKey: [type, companyId] })}
      />
    </div>
  );
}

function DocDetailDialog({
  txnId,
  docType,
  printable,
  onCreatePdf,
  onShowHistory,
  onClose,
}: {
  txnId: string;
  docType: TxnType;
  printable?: boolean | undefined;
  onCreatePdf: () => void;
  onShowHistory: (ref: string) => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["doc_detail", txnId],
    queryFn: async () => {
      const { data: txn, error } = await supabase
        .from("transactions")
        .select("*, location:locations!transactions_location_id_fkey(name)")
        .eq("id", txnId)
        .single();
      if (error) throw error;
      const { data: lines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name, uom), lot:item_lots(lot_no, expiry_date)")
        .eq("transaction_id", txnId)
        .order("line_no");
      return { txn, lines: lines ?? [] };
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl rounded-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2">
            <span>{q.data?.txn.ref_no ?? "Document"}</span>
            <div className="flex items-center gap-2">
              {printable && (
                <>
                  <Button size="sm" variant="outline" onClick={onCreatePdf} className="rounded-[6px]">
                    <FileText className="mr-1.5 h-4 w-4" />
                    Create PDF
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => window.print()} className="rounded-[6px]">
                    <Printer className="mr-1.5 h-4 w-4" />
                    Print
                  </Button>
                </>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="rounded-[6px]">
                    More <ChevronDown className="ml-1 h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {docType === "sales_receipt" && (
                    <>
                      <DropdownMenuItem onClick={onCreatePdf}>Create PDF</DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={q.data?.txn.voided}
                        onClick={() => {
                          onClose();
                          void navigate({ to: "/returns/new", search: { fromInvoice: undefined, fromSalesReceipt: txnId } });
                        }}
                      >
                        Create return item
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem onClick={() => onShowHistory(q.data?.txn.ref_no ?? "")}>
                    Show transaction history
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </DialogTitle>
        </DialogHeader>
        {q.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {q.data && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted p-3">
              <div><span className="text-muted-foreground">Customer:</span> {q.data.txn.party_name ?? "—"}</div>
              <div><span className="text-muted-foreground">Date:</span> {fmtDate(q.data.txn.txn_date)}</div>
              <div><span className="text-muted-foreground">Location:</span> {(q.data.txn.location as unknown as { name: string } | null)?.name ?? "—"}</div>
              <div><span className="text-muted-foreground">Status:</span> {labelize(q.data.txn.status)}</div>
            </div>
            {q.data.lines.length > 0 && (
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-1.5">Item</th>
                    <th className="py-1.5">Lot (FEFO)</th>
                    <th className="py-1.5 text-right">Qty</th>
                    <th className="py-1.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.lines.map((l) => {
                    const it = l.item as unknown as { sku: string; name: string; uom: string } | null;
                    const lot = l.lot as unknown as { lot_no: string; expiry_date: string | null } | null;
                    return (
                      <tr key={l.id} className="border-b">
                        <td className="py-1.5">{l.description ?? it?.name ?? "—"}</td>
                        <td className="py-1.5 text-xs text-muted-foreground">
                          {lot ? `${lot.lot_no} (${fmtDate(lot.expiry_date)})` : "—"}
                        </td>
                        <td className="py-1.5 text-right">{num(l.qty, 2)} {it?.uom ?? ""}</td>
                        <td className="py-1.5 text-right">₱{peso(l.amount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <div className="flex justify-between border-t pt-2 font-medium">
              <span>Total</span>
              <span>₱{peso(q.data.txn.total)}</span>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function QuickCreateDocDrawer({
  type,
  title,
  open,
  onOpenChange,
  onCreated,
}: {
  type: TxnType;
  title: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: () => void;
}) {
  const { companyId } = useCompany();
  const [customerId, setCustomerId] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | undefined>();
  const [amount, setAmount] = useState("0");
  const [ewtAmount, setEwtAmount] = useState("0");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerId || !selectedCustomer) return void toast.error("Select a customer");
    setBusy(true);
    try {
      const tot = Number(amount) || 0;
      const ewt = Number(ewtAmount) || 0;
      const { error } = await supabase.rpc("save_transaction", {
        p: {
          company_id: companyId,
          type,
          status: type === "payment" ? "closed" : "open",
          txn_date: todayISO(),
          party_type: "customer",
          party_id: selectedCustomer.id,
          party_name: selectedCustomer.name,
          ewt_atc: selectedCustomer.default_atc ?? null,
          ewt_amount: ewt,
          vatable_sales: tot,
          total: tot,
          amount_due: Math.max(0, tot - ewt),
          notes: notes.trim() || null,
          lines: [],
        },
      });
      if (error) throw error;
      toast.success(`${title} created`);
      setCustomerId("");
      setSelectedCustomer(undefined);
      setAmount("0");
      setEwtAmount("0");
      setNotes("");
      onOpenChange(false);
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <form onSubmit={handleSave} className="mt-4 space-y-3">
          <div>
            <Label htmlFor="qd-cust">Customer *</Label>
            <div className="mt-1">
              <CustomerSelect
                id="qd-cust"
                value={customerId}
                selectedLabel={selectedCustomer?.name}
                onChange={(id, c) => {
                  setCustomerId(id);
                  setSelectedCustomer(c);
                }}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="qd-amt">Amount (₱)</Label>
            <Input id="qd-amt" type="number" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1 rounded-md" />
          </div>
          {type === "payment" && (
            <div>
              <Label htmlFor="qd-ewt">EWT Withheld (₱)</Label>
              <Input id="qd-ewt" type="number" step="any" value={ewtAmount} onChange={(e) => setEwtAmount(e.target.value)} className="mt-1 rounded-md" />
            </div>
          )}
          <div>
            <Label htmlFor="qd-notes">Notes</Label>
            <Input id="qd-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1 rounded-md" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Create</Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
