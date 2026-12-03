import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { peso, todayISO } from "@/lib/format";
import { adjustInventoryLevel, roundQty } from "@/lib/inventory";
import { computeTax, type TaxKind } from "@/lib/ph-tax";
import { fetchTxnLookups, nextDocRef, writeAuditLog } from "@/lib/txn-lookups";
import { FloatingField } from "@/components/TransactionForm";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

interface ReturnSourceLine {
  id: string;
  item_id: string;
  sku: string;
  name: string;
  description: string;
  uom: string;
  tracking: string;
  qty_sold: number;
  qty_returned: number;
  max_returnable: number;
  return_qty: number;
  rate: number;
  tax_code_id: string;
  tax_kind: TaxKind;
  tax_rate: number;
  lot_id: string;
  serial_id: string;
}

const REASONS = [
  { id: "Damaged / Defective", name: "Damaged / Defective" },
  { id: "Wrong item shipped", name: "Wrong item shipped" },
  { id: "Customer changed mind", name: "Customer changed mind" },
  { id: "Expired / Short-dated", name: "Expired / Short-dated" },
  { id: "Other", name: "Other" },
];

const REFUND_METHODS = [
  { id: "credit_memo", name: "Credit memo (reduce invoice balance)" },
  { id: "refund", name: "Refund" },
];

export function CustomerReturnForm({
  fromInvoiceId,
  fromSalesReceiptId,
  onClose,
  onSaved,
}: {
  fromInvoiceId?: string | undefined;
  fromSalesReceiptId?: string | undefined;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const sourceId = fromInvoiceId || fromSalesReceiptId || "";
  const { company, companyId } = useCompany();
  const qc = useQueryClient();

  const [txnDate, setTxnDate] = useState(todayISO());
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [billTo, setBillTo] = useState("");
  const [locationId, setLocationId] = useState("");
  const [sourceRef, setSourceRef] = useState("");
  const [sourceTotal, setSourceTotal] = useState(0);
  const [sourceEwt, setSourceEwt] = useState(0);
  const [sourceAmountDue, setSourceAmountDue] = useState(0);

  const [reason, setReason] = useState("Damaged / Defective");
  const [note, setNote] = useState("");
  const [restock, setRestock] = useState(true);
  const [refundMethod, setRefundMethod] = useState<"credit_memo" | "refund">("credit_memo");
  const [lines, setLines] = useState<ReturnSourceLine[]>([]);
  const [saving, setSaving] = useState(false);

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  useEffect(() => {
    if (!sourceId || !companyId) return;
    (async () => {
      const { data: txn } = await supabase.from("transactions").select("*").eq("id", sourceId).maybeSingle();
      if (!txn) return;
      const t = txn as Record<string, any>;
      setSourceRef(t["ref_no"] ?? "");
      setCustomerId(t["party_id"] ?? "");
      setCustomerName(t["party_name"] ?? "");
      setBillTo(t["billing_address"] ?? t["bill_to"] ?? "");
      setLocationId(t["location_id"] ?? "");
      setSourceTotal(Number(t["total"] ?? 0));
      setSourceEwt(Number(t["ewt_amount"] ?? 0));
      setSourceAmountDue(Number(t["amount_due"] ?? t["total"] ?? 0));

      const { data: dbLines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name, uom, tracking), tax:tax_codes(kind, rate)")
        .eq("transaction_id", sourceId)
        .order("line_no");

      const mapped: ReturnSourceLine[] = ((dbLines ?? []) as any[]).map((l) => {
        const it = l.item as { sku?: string; name?: string; uom?: string; tracking?: string } | null;
        const tc = l.tax as { kind?: TaxKind; rate?: number } | null;
        const sold = Number(l.qty ?? 0);
        const returned = Number(l.qty_returned ?? 0);
        const maxRet = Math.max(0, roundQty(sold - returned, 4));
        const inferredKind: TaxKind =
          tc?.kind ??
          (l.tax_code === "0% Z" ? "zero_rated" : l.tax_code === "EX" ? "exempt" : "vat");
        const inferredRate = tc?.rate ?? (inferredKind === "vat" ? 12 : 0);
        return {
          id: l.id,
          item_id: l.item_id ?? "",
          sku: it?.sku ?? "",
          name: it?.name ?? l.description ?? "",
          description: l.description ?? it?.name ?? "",
          uom: l.uom ?? it?.uom ?? "pcs",
          tracking: it?.tracking ?? "none",
          qty_sold: sold,
          qty_returned: returned,
          max_returnable: maxRet,
          return_qty: 0,
          rate: Number(l.rate ?? 0),
          tax_code_id: l.tax_code_id ?? "",
          tax_kind: inferredKind,
          tax_rate: Number(inferredRate),
          lot_id: l.lot_id ?? "",
          serial_id: l.serial_id ?? "",
        };
      });
      setLines(mapped);
    })();
  }, [sourceId, companyId]);

  const trackedItemIds = useMemo(
    () => Array.from(new Set(lines.filter((l) => l.item_id && l.tracking !== "none").map((l) => l.item_id))),
    [lines],
  );
  const lotsQ = useQuery({
    queryKey: ["ret-lots", companyId, trackedItemIds],
    enabled: !!companyId && trackedItemIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from("item_lots").select("id, item_id, lot_no").eq("company_id", companyId!).in("item_id", trackedItemIds);
      return (data ?? []) as { id: string; item_id: string; lot_no: string }[];
    },
  });
  const serialsQ = useQuery({
    queryKey: ["ret-serials", companyId, trackedItemIds],
    enabled: !!companyId && trackedItemIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from("item_serials").select("id, item_id, serial_no").eq("company_id", companyId!).in("item_id", trackedItemIds);
      return (data ?? []) as { id: string; item_id: string; serial_no: string }[];
    },
  });

  const taxResult = useMemo(() => {
    const active = lines.filter((l) => l.return_qty > 0);
    return computeTax(
      active.map((l) => ({
        qty: l.return_qty,
        rate: l.rate,
        kind: l.tax_kind,
        taxRate: l.tax_rate,
      })),
      {
        priceMode: "exclusive",
        vatRegistered: company?.vat_registered ?? true,
        percentageTaxRate: Number(company?.percentage_tax_rate ?? 3),
        discountType: "none",
        discountRate: 0,
        ewtRate: 0,
      },
    );
  }, [lines, company?.vat_registered, company?.percentage_tax_rate]);

  const proportionalEwt = useMemo(() => {
    if (sourceTotal <= 0 || sourceEwt <= 0) return 0;
    return Math.round(((taxResult.totalAmountDue / sourceTotal) * sourceEwt + Number.EPSILON) * 100) / 100;
  }, [taxResult.totalAmountDue, sourceTotal, sourceEwt]);

  const handleSave = async () => {
    if (!companyId || !sourceId) return;
    const active = lines.filter((l) => l.return_qty > 0);
    if (active.length === 0) return void toast.error("Enter return quantity on at least one line");
    for (const l of active) {
      if (l.return_qty > l.max_returnable) {
        return void toast.error(`Return qty exceeds remaining (${l.max_returnable}) for ${l.description}`);
      }
    }

    setSaving(true);
    try {
      const { refNo } = await nextDocRef(companyId, "return", "RET-");
      const locId = locationId || lookups?.locations[0]?.id || null;
      const fullReason = note.trim() ? `${reason}: ${note.trim()}` : reason;
      const netCredit = Math.max(0, Math.round((taxResult.totalAmountDue - proportionalEwt + Number.EPSILON) * 100) / 100);

      const { data: retTxn, error } = await supabase
        .from("transactions")
        .insert({
          company_id: companyId,
          type: "return",
          ref_no: refNo,
          txn_date: txnDate,
          party_type: "customer",
          party_id: customerId || null,
          party_name: customerName || null,
          location_id: locId,
          parent_txn_id: sourceId,
          bill_to: billTo,
          restock,
          return_reason: fullReason,
          status: "closed",
          vatable_sales: taxResult.vatableSales,
          vat_exempt_sales: taxResult.vatExemptSales,
          zero_rated_sales: taxResult.zeroRatedSales,
          vat_amount: taxResult.vatAmount,
          ewt_amount: proportionalEwt,
          total: taxResult.totalAmountDue,
          amount_due: refundMethod === "credit_memo" ? netCredit : 0,
          notes: `${refundMethod === "credit_memo" ? "Credit memo" : "Refund"} for ${sourceRef} — ${fullReason}`,
        } as any)
        .select("id")
        .single();
      if (error) throw error;

      const lineRows = active.map((l, idx) => ({
        company_id: companyId,
        transaction_id: retTxn.id,
        line_no: idx + 1,
        item_id: l.item_id,
        description: l.description,
        qty: l.return_qty,
        uom: l.uom,
        rate: l.rate,
        amount: Math.round((l.return_qty * l.rate + Number.EPSILON) * 100) / 100,
        tax_code_id: l.tax_code_id || null,
        vat_amount: taxResult.lines[idx]?.vat ?? 0,
        source_line_id: l.id,
        lot_id: l.lot_id || null,
        serial_id: l.serial_id || null,
      }));
      const { error: lErr } = await supabase.from("transaction_lines").insert(lineRows as any);
      if (lErr) throw lErr;

      // Restock inventory & update qty_returned on source lines
      for (const l of active) {
        if (restock && locId && l.item_id) {
          await adjustInventoryLevel({
            companyId,
            itemId: l.item_id,
            locationId: locId,
            lotId: l.lot_id || null,
            serialId: l.serial_id || null,
            delta: l.return_qty,
            txnDate,
            txnRef: refNo,
            transactionId: retTxn.id,
          });
        }
        try {
          await supabase
            .from("transaction_lines")
            .update({ qty_returned: roundQty(l.qty_returned + l.return_qty, 4) } as any)
            .eq("id", l.id);
        } catch {
          // Graceful if qty_returned migration not yet applied
        }
      }

      // Reduce invoice balance if credit memo
      if (refundMethod === "credit_memo" && fromInvoiceId) {
        const nextDue = Math.max(0, Math.round((sourceAmountDue - netCredit + Number.EPSILON) * 100) / 100);
        await supabase
          .from("transactions")
          .update({
            amount_due: nextDue,
            credit_memo_txn_id: retTxn.id,
            status: nextDue <= 0 ? "paid" : "open",
          } as any)
          .eq("id", fromInvoiceId);
      }

      await writeAuditLog(companyId, "returned", fromInvoiceId ? "invoice" : "sales_receipt", sourceId, {
        return_ref: refNo,
        return_id: retTxn.id,
        refund_method: refundMethod,
        total: taxResult.totalAmountDue,
        message: `Created ${refundMethod === "credit_memo" ? "credit memo" : "refund"} return ${refNo} (₱${peso(taxResult.totalAmountDue)})`,
      });
      await writeAuditLog(companyId, "create", "return", retTxn.id, {
        ref_no: refNo,
        parent_txn_id: sourceId,
      });

      toast.success(`Return ${refNo} saved`);
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["sales_receipt"] });
      qc.invalidateQueries({ queryKey: ["return"] });
      onSaved(retTxn.id);
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to create return");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <div className="sticky top-0 z-20 flex items-center justify-between border-b bg-card px-4 py-2.5">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
          <h1 className="text-lg font-medium">Return | {sourceRef || "..."}</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onClose} className="rounded-[6px]">Cancel</Button>
          <Button size="sm" disabled={saving} onClick={() => void handleSave()} className="rounded-[6px]">
            {saving ? "Saving..." : "Save return"}
          </Button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 p-4 md:p-6">
        <div className="grid gap-4 rounded-[10px] border bg-card p-4 md:grid-cols-4">
          <FloatingField label="Date">
            <Input type="date" value={txnDate} onChange={(e) => setTxnDate(e.target.value)} />
          </FloatingField>
          <FloatingField label="Customer">
            <Input value={customerName} readOnly className="bg-muted/40" />
          </FloatingField>
          <FloatingField label="Refund method">
            <SearchableSelect
              value={refundMethod}
              options={REFUND_METHODS}
              clearable={false}
              onChange={(v) => setRefundMethod((v as "credit_memo" | "refund") || "credit_memo")}
            />
          </FloatingField>
          <FloatingField label="Restock location">
            <SearchableSelect
              value={locationId}
              options={lookups?.locations ?? []}
              disabled={!restock}
              placeholder="Select location..."
              onChange={setLocationId}
            />
          </FloatingField>
          <FloatingField label="Return reason">
            <SearchableSelect value={reason} options={REASONS} clearable={false} onChange={(v) => setReason(v || "Other")} />
          </FloatingField>
          <FloatingField label="Reason note" className="md:col-span-2">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Additional details..." />
          </FloatingField>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={restock} onCheckedChange={(v) => setRestock(Boolean(v))} />
              Restock returned items to inventory
            </label>
          </div>
        </div>

        <div className="overflow-x-auto rounded-[10px] border bg-card">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2 text-right">Sold</th>
                <th className="px-3 py-2 text-right">Already returned</th>
                <th className="px-3 py-2 text-right">Max returnable</th>
                <th className="w-28 px-3 py-2 text-right">Return qty</th>
                <th className="px-3 py-2 text-right">Unit price</th>
                <th className="px-3 py-2 text-right">Credit amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, idx) => {
                const itemLots = (lotsQ.data ?? []).filter((lt) => lt.item_id === l.item_id);
                const itemSerials = (serialsQ.data ?? []).filter((sr) => sr.item_id === l.item_id);
                return (
                  <tr key={l.id} className="border-b last:border-b-0">
                    <td className="px-3 py-2">
                      <div className="font-medium">{l.sku ? `${l.sku} — ${l.description}` : l.description}</div>
                      {l.tracking === "lot" && itemLots.length > 0 && (
                        <div className="mt-1 w-48">
                          <SearchableSelect
                            value={l.lot_id}
                            options={itemLots.map((x) => ({ id: x.id, name: x.lot_no }))}
                            placeholder="Lot #..."
                            className="h-7 text-xs"
                            onChange={(val) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, lot_id: val } : x)))}
                          />
                        </div>
                      )}
                      {l.tracking === "serial" && itemSerials.length > 0 && (
                        <div className="mt-1 w-48">
                          <SearchableSelect
                            value={l.serial_id}
                            options={itemSerials.map((x) => ({ id: x.id, name: x.serial_no }))}
                            placeholder="Serial #..."
                            className="h-7 text-xs"
                            onChange={(val) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, serial_id: val } : x)))}
                          />
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{l.qty_sold}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{l.qty_returned}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{l.max_returnable}</td>
                    <td className="px-3 py-2 text-right">
                      <Input
                        type="number"
                        step="any"
                        min="0"
                        max={l.max_returnable}
                        className="h-8 text-right text-xs"
                        value={l.return_qty || ""}
                        onChange={(e) => {
                          const v = Math.max(0, Math.min(l.max_returnable, parseFloat(e.target.value) || 0));
                          setLines((p) => p.map((x, i) => (i === idx ? { ...x, return_qty: v } : x)));
                        }}
                      />
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">₱{peso(l.rate)}</td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums">
                      ₱{peso(l.return_qty * l.rate)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="ml-auto w-full max-w-sm space-y-1.5 rounded-[10px] border bg-card p-4 text-sm">
          <div className="flex justify-between"><span className="text-muted-foreground">VATable reversal</span><span>₱{peso(taxResult.vatableSales)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">VAT 12% reversal</span><span>₱{peso(taxResult.vatAmount)}</span></div>
          {proportionalEwt > 0 && (
            <div className="flex justify-between"><span className="text-muted-foreground">Proportional EWT</span><span>-₱{peso(proportionalEwt)}</span></div>
          )}
          <div className="flex justify-between border-t pt-2 font-medium">
            <span>Total credit / refund</span>
            <span>₱{peso(Math.max(0, taxResult.totalAmountDue - proportionalEwt))}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
