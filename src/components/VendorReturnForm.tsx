import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { peso, todayISO } from "@/lib/format";
import { adjustInventoryLevel, roundQty } from "@/lib/inventory";
import { fetchTxnLookups, nextDocRef, writeAuditLog } from "@/lib/txn-lookups";
import { FloatingField } from "@/components/TransactionForm";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface VendorReturnLine {
  id: string;
  item_id: string;
  sku: string;
  name: string;
  description: string;
  uom: string;
  tracking: string;
  qty_received: number;
  qty_returned: number;
  max_returnable: number;
  return_qty: number;
  rate: number;
  lot_id: string;
  serial_id: string;
}

const REASONS = [
  { id: "Damaged on receipt", name: "Damaged on receipt" },
  { id: "Defective / Rejected", name: "Defective / Rejected" },
  { id: "Over-shipment", name: "Over-shipment" },
  { id: "Wrong item delivered", name: "Wrong item delivered" },
  { id: "Other", name: "Other" },
];

export function VendorReturnForm({
  fromPoId,
  onClose,
  onSaved,
}: {
  fromPoId?: string | undefined;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { company, companyId } = useCompany();
  const qc = useQueryClient();

  const [txnDate, setTxnDate] = useState(todayISO());
  const [poRef, setPoRef] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [vendorName, setVendorName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [reason, setReason] = useState("Damaged on receipt");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<VendorReturnLine[]>([]);
  const [saving, setSaving] = useState(false);

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  useEffect(() => {
    if (!fromPoId || !companyId) return;
    (async () => {
      const { data: po } = await supabase.from("transactions").select("*").eq("id", fromPoId).maybeSingle();
      if (!po) return;
      setPoRef(po.ref_no ?? "");
      setVendorId(po.party_id ?? "");
      setVendorName(po.party_name ?? "");
      setLocationId(po.location_id ?? "");

      const { data: poLines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name, uom, tracking)")
        .eq("transaction_id", fromPoId)
        .order("line_no");

      const mapped: VendorReturnLine[] = ((poLines ?? []) as any[])
        .map((l) => {
          const it = l.item as { sku?: string; name?: string; uom?: string; tracking?: string } | null;
          const received = Number(l.qty_received ?? 0);
          const returned = Number(l.qty_returned ?? 0);
          const maxRet = Math.max(0, roundQty(received - returned, 4));
          return {
            id: l.id,
            item_id: l.item_id ?? "",
            sku: it?.sku ?? "",
            name: it?.name ?? l.description ?? "",
            description: l.description ?? it?.name ?? "",
            uom: l.uom ?? it?.uom ?? "pcs",
            tracking: it?.tracking ?? "none",
            qty_received: received,
            qty_returned: returned,
            max_returnable: maxRet,
            return_qty: 0,
            rate: Number(l.rate ?? 0),
            lot_id: l.lot_id ?? "",
            serial_id: l.serial_id ?? "",
          };
        })
        .filter((l) => l.qty_received > 0);
      setLines(mapped);
    })();
  }, [fromPoId, companyId]);

  const trackedItemIds = useMemo(
    () => Array.from(new Set(lines.filter((l) => l.item_id && l.tracking !== "none").map((l) => l.item_id))),
    [lines],
  );
  const lotsQ = useQuery({
    queryKey: ["vret-lots", companyId, trackedItemIds],
    enabled: !!companyId && trackedItemIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from("item_lots").select("id, item_id, lot_no").eq("company_id", companyId!).in("item_id", trackedItemIds);
      return (data ?? []) as { id: string; item_id: string; lot_no: string }[];
    },
  });
  const serialsQ = useQuery({
    queryKey: ["vret-serials", companyId, trackedItemIds],
    enabled: !!companyId && trackedItemIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from("item_serials").select("id, item_id, serial_no").eq("company_id", companyId!).in("item_id", trackedItemIds);
      return (data ?? []) as { id: string; item_id: string; serial_no: string }[];
    },
  });

  const subtotal = useMemo(
    () => Math.round((lines.reduce((s, l) => s + l.return_qty * l.rate, 0) + Number.EPSILON) * 100) / 100,
    [lines],
  );
  const vatRatePct = Number(company?.default_vat_rate ?? 12);
  const inputVatReversal = Math.round(((subtotal * vatRatePct) / 100 + Number.EPSILON) * 100) / 100;
  const totalCredit = Math.round((subtotal + inputVatReversal + Number.EPSILON) * 100) / 100;

  const handleSave = async () => {
    if (!companyId || !fromPoId) return;
    const active = lines.filter((l) => l.return_qty > 0);
    if (active.length === 0) return void toast.error("Enter return quantity on at least one line");
    for (const l of active) {
      if (l.return_qty > l.max_returnable) {
        return void toast.error(`Return qty exceeds received (${l.max_returnable}) for ${l.description}`);
      }
    }

    setSaving(true);
    try {
      const { refNo } = await nextDocRef(companyId, "vendor_return", "VRET-");
      const locId = locationId || lookups?.locations[0]?.id || null;
      const fullReason = note.trim() ? `${reason}: ${note.trim()}` : reason;

      let ins = await supabase
        .from("transactions")
        .insert({
          company_id: companyId,
          type: "vendor_return",
          ref_no: refNo,
          txn_date: txnDate,
          party_type: "vendor",
          party_id: vendorId || null,
          party_name: vendorName || null,
          location_id: locId,
          parent_txn_id: fromPoId,
          po_reference: poRef || null,
          return_reason: fullReason,
          status: "closed",
          vatable_sales: subtotal,
          input_vat_amount: inputVatReversal,
          total: totalCredit,
          amount_due: totalCredit,
          notes: `Vendor return for ${poRef} — ${fullReason}`,
        } as any)
        .select("id")
        .single();

      // Graceful fallback if txn_type enum doesn't include vendor_return yet
      if (ins.error) {
        ins = await supabase
          .from("transactions")
          .insert({
            company_id: companyId,
            type: "return",
            ref_no: refNo,
            txn_date: txnDate,
            party_type: "vendor",
            party_id: vendorId || null,
            party_name: vendorName || null,
            location_id: locId,
            parent_txn_id: fromPoId,
            po_reference: poRef || null,
            return_reason: fullReason,
            status: "closed",
            vatable_sales: subtotal,
            input_vat_amount: inputVatReversal,
            total: totalCredit,
            amount_due: totalCredit,
            notes: `Vendor return for ${poRef} — ${fullReason}`,
          } as any)
          .select("id")
          .single();
      }
      if (ins.error) throw ins.error;
      const retId = ins.data.id;

      const lineRows = active.map((l, idx) => ({
        company_id: companyId,
        transaction_id: retId,
        line_no: idx + 1,
        item_id: l.item_id,
        description: l.description,
        qty: l.return_qty,
        uom: l.uom,
        rate: l.rate,
        amount: Math.round((l.return_qty * l.rate + Number.EPSILON) * 100) / 100,
        source_line_id: l.id,
        lot_id: l.lot_id || null,
        serial_id: l.serial_id || null,
      }));
      const { error: lErr } = await supabase.from("transaction_lines").insert(lineRows as any);
      if (lErr) throw lErr;

      for (const l of active) {
        if (locId && l.item_id) {
          await adjustInventoryLevel({
            companyId,
            itemId: l.item_id,
            locationId: locId,
            lotId: l.lot_id || null,
            serialId: l.serial_id || null,
            delta: -l.return_qty,
            txnDate,
            txnRef: refNo,
            transactionId: retId,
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

      await writeAuditLog(companyId, "returned", "purchase_order", fromPoId, {
        return_ref: refNo,
        return_id: retId,
        total: totalCredit,
        message: `Returned items to vendor (${refNo}, ₱${peso(totalCredit)})`,
      });
      await writeAuditLog(companyId, "create", "vendor_return", retId, {
        ref_no: refNo,
        parent_txn_id: fromPoId,
      });

      toast.success(`Vendor return ${refNo} saved`);
      qc.invalidateQueries({ queryKey: ["vendor_returns"] });
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      onSaved(retId);
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to save vendor return");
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
          <h1 className="text-lg font-medium">Return to vendor | {poRef || "..."}</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onClose} className="rounded-[6px]">Cancel</Button>
          <Button size="sm" disabled={saving || lines.length === 0} onClick={() => void handleSave()} className="rounded-[6px]">
            {saving ? "Saving..." : "Save vendor return"}
          </Button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 p-4 md:p-6">
        <div className="grid gap-4 rounded-[10px] border bg-card p-4 md:grid-cols-4">
          <FloatingField label="Date">
            <Input type="date" value={txnDate} onChange={(e) => setTxnDate(e.target.value)} />
          </FloatingField>
          <FloatingField label="Vendor">
            <Input value={vendorName} readOnly className="bg-muted/40" />
          </FloatingField>
          <FloatingField label="Return from location">
            <SearchableSelect
              value={locationId}
              options={lookups?.locations ?? []}
              placeholder="Select location..."
              onChange={setLocationId}
            />
          </FloatingField>
          <FloatingField label="Reason">
            <SearchableSelect value={reason} options={REASONS} clearable={false} onChange={(v) => setReason(v || "Other")} />
          </FloatingField>
          <FloatingField label="Note" className="md:col-span-4">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Vendor return notes..." />
          </FloatingField>
        </div>

        <div className="overflow-x-auto rounded-[10px] border bg-card">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2 text-right">Received</th>
                <th className="px-3 py-2 text-right">Already returned</th>
                <th className="px-3 py-2 text-right">Max returnable</th>
                <th className="w-28 px-3 py-2 text-right">Return qty</th>
                <th className="px-3 py-2 text-right">Unit cost</th>
                <th className="px-3 py-2 text-right">Credit amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted-foreground">
                    No received quantities available to return on this PO.
                  </td>
                </tr>
              ) : (
                lines.map((l, idx) => {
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
                      <td className="px-3 py-2 text-right tabular-nums">{l.qty_received}</td>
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
                      <td className="px-3 py-2 text-right font-medium tabular-nums">₱{peso(l.return_qty * l.rate)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="ml-auto w-full max-w-sm space-y-1.5 rounded-[10px] border bg-card p-4 text-sm">
          <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>₱{peso(subtotal)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Input VAT reversal (12%)</span><span>₱{peso(inputVatReversal)}</span></div>
          <div className="flex justify-between border-t pt-2 font-medium">
            <span>Total vendor credit</span>
            <span>₱{peso(totalCredit)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
