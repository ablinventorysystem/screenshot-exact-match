import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  GripVertical,
  Paperclip,
  Pencil,
  Plus,
  Printer,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { todayISO } from "@/lib/format";
import { adjustInventoryLevel, getItemAvailability, roundQty } from "@/lib/inventory";
import { fetchTxnLookups, nextDocRef, writeAuditLog } from "@/lib/txn-lookups";
import { FloatingField } from "@/components/TransactionForm";
import { SearchableSelect } from "@/components/SearchableSelect";
import { CustomerSelect, ItemSelect, type CustomerOption, type ItemOption } from "@/components/EntitySelects";
import { downloadPackingSlipPdf } from "@/components/ShippingPdf";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export interface ShipmentLine {
  key: string;
  id?: string | undefined;
  item_id: string;
  item_label?: string | undefined;
  description: string;
  uom: string;
  tracking: string;
  on_hand: number;
  max_remaining: number | null;
  ship_qty: number;
  weight: number;
  volume: number;
  applied_type: string;
  applied_txn_id: string;
  applied_ref: string;
  applied_line_id: string;
  applied_line_no: number | null;
  class_id: string;
  lot_id: string;
  serial_id: string;
}

interface ShipmentFormProps {
  shipmentId?: string | undefined;
  fromSoId?: string | undefined;
  onClose: () => void;
  onSaved?: ((id: string, backToSoId?: string) => void) | undefined;
}

function nowDatetimeLocal(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function makeEmptyShipLine(idx: number): ShipmentLine {
  return {
    key: `shpline-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    item_id: "",
    item_label: "",
    description: "",
    uom: "pcs",
    tracking: "none",
    on_hand: 0,
    max_remaining: null,
    ship_qty: 0,
    weight: 0,
    volume: 0,
    applied_type: "SO",
    applied_txn_id: "",
    applied_ref: "",
    applied_line_id: "",
    applied_line_no: null,
    class_id: "",
    lot_id: "",
    serial_id: "",
  };
}

const PRIORITY_OPTIONS = [
  { id: "Low", name: "Low" },
  { id: "Normal", name: "Normal" },
  { id: "High", name: "High" },
  { id: "Urgent", name: "Urgent" },
];

export function ShipmentForm({ shipmentId, fromSoId, onClose, onSaved }: ShipmentFormProps) {
  const { company, companyId, isAdmin } = useCompany();
  const qc = useQueryClient();

  const [dateTime, setDateTime] = useState(nowDatetimeLocal);
  const [refNo, setRefNo] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [billingAddress, setBillingAddress] = useState("");
  const [shippingAddress, setShippingAddress] = useState("");
  const [editingBilling, setEditingBilling] = useState(false);
  const [editingShipping, setEditingShipping] = useState(false);

  const [addOrderId, setAddOrderId] = useState("");
  const [primarySoId, setPrimarySoId] = useState<string>(fromSoId ?? "");
  const [primarySoRef, setPrimarySoRef] = useState<string>("");

  const [lines, setLines] = useState<ShipmentLine[]>(() => [makeEmptyShipLine(0)]);
  const [overrideShort, setOverrideShort] = useState(false);

  const [shipBy, setShipBy] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [shipMethodId, setShipMethodId] = useState("");
  const [priority, setPriority] = useState("Normal");
  const [shippingCost, setShippingCost] = useState<number>(0);
  const [channelId, setChannelId] = useState("");
  const [comment, setComment] = useState("");

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stockError, setStockError] = useState<string | null>(null);

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  // Open orders for this customer ("Add order" dropdown)
  const openOrdersQ = useQuery({
    queryKey: ["open-customer-sos", companyId, customerId],
    enabled: !!companyId && !!customerId,
    queryFn: async () => {
      const { data } = await supabase
        .from("transactions")
        .select("id, ref_no, txn_date, status")
        .eq("company_id", companyId!)
        .eq("type", "sales_order")
        .eq("party_id", customerId)
        .eq("voided", false)
        .in("status", ["open", "pending", "partially_shipped", "partially_invoiced"])
        .order("txn_date", { ascending: false })
        .limit(50);
      return (data ?? []) as { id: string; ref_no: string; txn_date: string; status: string }[];
    },
  });

  // Lots & Serials for tracked items
  const trackedItemIds = useMemo(
    () => Array.from(new Set(lines.filter((l) => l.item_id && l.tracking !== "none").map((l) => l.item_id))),
    [lines],
  );
  const lotsQ = useQuery({
    queryKey: ["shipment-lots", companyId, trackedItemIds],
    enabled: !!companyId && trackedItemIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase
        .from("item_lots")
        .select("id, item_id, lot_no, expiry_date")
        .eq("company_id", companyId!)
        .in("item_id", trackedItemIds)
        .order("expiry_date", { ascending: true, nullsFirst: false });
      return (data ?? []) as { id: string; item_id: string; lot_no: string; expiry_date: string | null }[];
    },
  });
  const serialsQ = useQuery({
    queryKey: ["shipment-serials", companyId, trackedItemIds],
    enabled: !!companyId && trackedItemIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase
        .from("item_serials")
        .select("id, item_id, serial_no, status")
        .eq("company_id", companyId!)
        .in("item_id", trackedItemIds)
        .eq("status", "available");
      return (data ?? []) as { id: string; item_id: string; serial_no: string; status: string }[];
    },
  });

  const appendLinesFromOrder = useCallback(
    async (soId: string, replaceExisting: boolean) => {
      if (!companyId) return;
      const { data: so } = await supabase.from("transactions").select("*").eq("id", soId).maybeSingle();
      if (!so) return;
      const t = so as Record<string, any>;

      if (replaceExisting) {
        setPrimarySoId(soId);
        setPrimarySoRef(t["ref_no"] ?? "");
        setRefNo(t["ref_no"] ?? "");
        setCustomerId(t["party_id"] ?? "");
        setCustomerName(t["party_name"] ?? "");
        setLocationId(t["location_id"] ?? "");
        setCustomerNotes(t["customer_notes"] ?? t["notes"] ?? "");
        setBillingAddress(t["billing_address"] ?? t["bill_to"] ?? "");
        setShippingAddress(t["shipping_address"] ?? t["ship_to"] ?? "");
        setShipMethodId(t["ship_method_id"] ?? "");
        setChannelId(t["channel_id"] ?? "");
      }

      const { data: soLines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(id, sku, name, uom, tracking)")
        .eq("transaction_id", soId)
        .order("line_no");

      const loc = t["location_id"] || locationId || null;
      const built: ShipmentLine[] = [];
      for (const l of (soLines ?? []) as any[]) {
        const ordered = Number(l.qty ?? 0);
        const fulfilled = Number(l.qty_fulfilled ?? 0);
        const remaining = Math.max(0, roundQty(ordered - fulfilled));
        if (remaining <= 0) continue;
        const it = l.item as { id: string; sku: string; name: string; uom: string; tracking: string } | null;
        const avail = l.item_id ? await getItemAvailability(companyId, l.item_id, loc) : { onHand: 0, committed: 0, available: 0 };
        built.push({
          key: `so-${soId}-${l.id}`,
          item_id: l.item_id ?? "",
          item_label: it ? `${it.sku} — ${it.name}` : l.description ?? "",
          description: l.description ?? it?.name ?? "",
          uom: l.uom ?? it?.uom ?? "pcs",
          tracking: it?.tracking ?? "none",
          on_hand: avail.onHand,
          max_remaining: remaining,
          ship_qty: remaining,
          weight: 0,
          volume: 0,
          applied_type: "SO",
          applied_txn_id: soId,
          applied_ref: t["ref_no"] ?? "",
          applied_line_id: l.id,
          applied_line_no: Number(l.line_no ?? built.length + 1),
          class_id: l.class_id ?? "",
          lot_id: l.lot_id ?? "",
          serial_id: l.serial_id ?? "",
        });
      }

      if (replaceExisting) {
        setLines(built.length > 0 ? built : [makeEmptyShipLine(0)]);
      } else if (built.length > 0) {
        setLines((prev) => {
          const existingIds = new Set(prev.map((x) => x.applied_line_id).filter(Boolean));
          const fresh = built.filter((b) => !existingIds.has(b.applied_line_id));
          if (fresh.length === 0) {
            toast.info("All open lines from that order are already included");
            return prev;
          }
          return [...prev.filter((x) => x.item_id || x.applied_line_id), ...fresh];
        });
        setDirty(true);
      } else {
        toast.info("Selected sales order has no remaining quantities to ship");
      }
    },
    [companyId, locationId],
  );

  // Initial load from SO or existing shipment
  useEffect(() => {
    if (!companyId) return;
    if (fromSoId && !shipmentId) {
      void appendLinesFromOrder(fromSoId, true);
      return;
    }
    if (shipmentId) {
      (async () => {
        const { data: txn } = await supabase.from("transactions").select("*").eq("id", shipmentId).maybeSingle();
        if (!txn) return;
        const t = txn as Record<string, any>;
        setRefNo(t["ref_no"] ?? "");
        setDateTime(t["txn_date"] ? `${t["txn_date"]}T09:00` : nowDatetimeLocal());
        setCustomerId(t["party_id"] ?? "");
        setCustomerName(t["party_name"] ?? "");
        setLocationId(t["location_id"] ?? "");
        setCustomerNotes(t["customer_notes"] ?? t["notes"] ?? "");
        setBillingAddress(t["billing_address"] ?? t["bill_to"] ?? "");
        setShippingAddress(t["shipping_address"] ?? t["ship_to"] ?? "");
        setShipBy(t["ship_by"] ?? "");
        setAssignedTo(t["assigned_to"] ?? "");
        setShipMethodId(t["ship_method_id"] ?? "");
        setPriority(t["priority"] ?? "Normal");
        setShippingCost(Number(t["shipping_cost"] ?? 0));
        setChannelId(t["channel_id"] ?? "");
        setComment(t["comment"] ?? "");
        if (t["parent_txn_id"]) {
          setPrimarySoId(t["parent_txn_id"]);
        }
        const { data: sLines } = await supabase
          .from("transaction_lines")
          .select("*, item:items(sku, name, uom, tracking)")
          .eq("transaction_id", shipmentId)
          .order("line_no");
        if (sLines && sLines.length > 0) {
          setLines(
            (sLines as any[]).map((l, idx) => {
              const it = l.item as { sku?: string; name?: string; uom?: string; tracking?: string } | null;
              return {
                key: `loaded-${idx}-${l.id}`,
                id: l.id,
                item_id: l.item_id ?? "",
                item_label: it ? `${it.sku ?? ""} — ${it.name ?? ""}` : undefined,
                description: l.description ?? "",
                uom: l.uom ?? it?.uom ?? "pcs",
                tracking: it?.tracking ?? "none",
                on_hand: 0,
                max_remaining: null,
                ship_qty: Number(l.qty ?? 0),
                weight: Number(l.weight ?? 0),
                volume: Number(l.volume ?? 0),
                applied_type: "SO",
                applied_txn_id: l.applied_to_txn_id ?? t["parent_txn_id"] ?? "",
                applied_ref: l.applied_to_ref ?? "",
                applied_line_id: l.source_line_id ?? "",
                applied_line_no: l.applied_to_line_no ?? null,
                class_id: l.class_id ?? "",
                lot_id: l.lot_id ?? "",
                serial_id: l.serial_id ?? "",
              };
            }),
          );
        }
      })();
    }
  }, [companyId, fromSoId, shipmentId, appendLinesFromOrder]);

  // Default location if none set
  useEffect(() => {
    if (!lookups || locationId || fromSoId || shipmentId) return;
    if (lookups.locations.length > 0) {
      const matina = lookups.locations.find((l) => l.name.toLowerCase().includes("matina")) ?? lookups.locations[0];
      if (matina) setLocationId(matina.id);
    }
  }, [lookups, locationId, fromSoId, shipmentId]);

  // Suggest FEFO lot when lots load
  useEffect(() => {
    if (!lotsQ.data || lotsQ.data.length === 0) return;
    setLines((prev) =>
      prev.map((l) => {
        if (l.tracking === "lot" && !l.lot_id) {
          const firstLot = lotsQ.data.find((lt) => lt.item_id === l.item_id);
          if (firstLot) return { ...l, lot_id: firstLot.id };
        }
        return l;
      }),
    );
  }, [lotsQ.data]);

  const updateLine = (idx: number, patch: Partial<ShipmentLine>) => {
    setDirty(true);
    setStockError(null);
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const handleSelectItem = async (idx: number, itemId: string, item?: ItemOption) => {
    if (!itemId) {
      updateLine(idx, { item_id: "", item_label: "", on_hand: 0 });
      return;
    }
    const avail = companyId ? await getItemAvailability(companyId, itemId, locationId || null) : { onHand: 0 };
    updateLine(idx, {
      item_id: itemId,
      item_label: item ? `${item.sku} — ${item.name}` : "",
      description: item?.description || item?.name || "",
      uom: item?.uom || "pcs",
      tracking: item?.tracking || "none",
      on_hand: avail.onHand,
      ship_qty: lines[idx]?.ship_qty || 1,
    });
  };

  const fillClassColumn = () => {
    const first = lines.find((l) => Boolean(l.class_id))?.class_id;
    if (!first) return;
    setLines((prev) => prev.map((l) => ({ ...l, class_id: first })));
    setDirty(true);
  };

  const totals = useMemo(() => {
    return lines.reduce(
      (acc, l) => ({
        qty: acc.qty + (Number(l.ship_qty) || 0),
        weight: acc.weight + (Number(l.weight) || 0),
        volume: acc.volume + (Number(l.volume) || 0),
      }),
      { qty: 0, weight: 0, volume: 0 },
    );
  }, [lines]);

  const handleClose = () => {
    if (dirty && !window.confirm("You have unsaved changes. Discard and close?")) return;
    onClose();
  };

  const handleSave = async (closeAfter: boolean) => {
    if (!companyId) return;
    if (!customerId) return void toast.error("Customer is required");
    const validLines = lines.filter((l) => l.item_id && l.ship_qty > 0);
    if (validLines.length === 0) return void toast.error("At least one line with Ship qty > 0 is required");

    // Validate remaining qty & stock
    for (const l of validLines) {
      if (l.max_remaining !== null && l.ship_qty > l.max_remaining && !isAdmin) {
        const msg = `Ship qty (${l.ship_qty}) exceeds remaining order qty (${l.max_remaining}) for ${l.item_label || l.description}.`;
        setStockError(msg);
        toast.error(msg);
        return;
      }
      if (l.ship_qty > l.on_hand && !(overrideShort && isAdmin)) {
        const msg = `Insufficient stock for ${l.item_label || l.description}: On hand ${l.on_hand}, requested ${l.ship_qty}.`;
        setStockError(msg);
        toast.error(msg);
        return;
      }
    }

    setSaving(true);
    setStockError(null);
    try {
      let finalRef = refNo.trim();
      if (!finalRef) {
        const seq = await nextDocRef(companyId, "shipment", "SHP-");
        finalRef = seq.refNo;
      }
      const txnDate = dateTime.slice(0, 10) || todayISO();
      const locId = locationId || lookups?.locations[0]?.id || null;

      const payload: Record<string, unknown> = {
        company_id: companyId,
        type: "shipment",
        ref_no: finalRef,
        txn_date: txnDate,
        party_type: "customer",
        party_id: customerId,
        party_name: customerName,
        location_id: locId,
        parent_txn_id: primarySoId || null,
        status: "shipped",
        shipped_at: new Date().toISOString(),
        bill_to: billingAddress,
        ship_to: shippingAddress,
        billing_address: billingAddress,
        shipping_address: shippingAddress,
        customer_notes: customerNotes || null,
        notes: comment || customerNotes || null,
        comment: comment || null,
        ship_method_id: shipMethodId && shipMethodId.length > 20 ? shipMethodId : null,
        channel_id: channelId && channelId.length > 20 ? channelId : null,
        package_weight: totals.weight || 1,
        ship_by: shipBy || null,
        assigned_to: assignedTo || null,
        priority: priority || "Normal",
        shipping_cost: shippingCost || 0,
      };

      let savedId = shipmentId;
      if (shipmentId) {
        const { error } = await supabase.from("transactions").update(payload as any).eq("id", shipmentId);
        if (error) {
          // Graceful fallback if optional migration columns aren't applied yet
          const fallbackPayload = { ...payload };
          delete fallbackPayload["ship_by"];
          delete fallbackPayload["assigned_to"];
          delete fallbackPayload["priority"];
          delete fallbackPayload["shipping_cost"];
          const { error: e2 } = await supabase.from("transactions").update(fallbackPayload as any).eq("id", shipmentId);
          if (e2) throw e2;
        }
        await supabase.from("transaction_lines").delete().eq("transaction_id", shipmentId);
      } else {
        let insRes = await supabase.from("transactions").insert(payload as any).select("id").single();
        if (insRes.error) {
          const fallbackPayload = { ...payload };
          delete fallbackPayload["ship_by"];
          delete fallbackPayload["assigned_to"];
          delete fallbackPayload["priority"];
          delete fallbackPayload["shipping_cost"];
          insRes = await supabase.from("transactions").insert(fallbackPayload as any).select("id").single();
        }
        if (insRes.error) throw insRes.error;
        savedId = insRes.data.id;
      }

      const lineRows = validLines.map((l, idx) => ({
        company_id: companyId,
        transaction_id: savedId,
        line_no: idx + 1,
        item_id: l.item_id,
        description: l.description,
        qty: l.ship_qty,
        uom: l.uom,
        rate: 0,
        amount: 0,
        class_id: l.class_id && l.class_id.length > 20 ? l.class_id : null,
        source_line_id: l.applied_line_id || null,
        lot_id: l.lot_id || null,
        serial_id: l.serial_id || null,
        weight: l.weight || 0,
        volume: l.volume || 0,
        applied_to_txn_id: l.applied_txn_id || null,
        applied_to_ref: l.applied_ref || null,
        applied_to_line_no: l.applied_line_no,
      }));

      let lineIns = await supabase.from("transaction_lines").insert(lineRows as any);
      if (lineIns.error) {
        const strippedRows = lineRows.map(({ weight: _w, volume: _v, applied_to_txn_id: _at, applied_to_ref: _ar, applied_to_line_no: _al, ...rest }) => rest);
        lineIns = await supabase.from("transaction_lines").insert(strippedRows as any);
      }
      if (lineIns.error) throw lineIns.error;

      // Decrement inventory levels & update SO lines (only on new shipment)
      if (!shipmentId) {
        const touchedSoIds = new Set<string>();
        for (const l of validLines) {
          if (locId) {
            await adjustInventoryLevel({
              companyId,
              itemId: l.item_id,
              locationId: locId,
              lotId: l.lot_id || null,
              serialId: l.serial_id || null,
              delta: -l.ship_qty,
              txnDate,
              txnRef: finalRef,
              transactionId: savedId ?? null,
            });
          }
          if (l.applied_line_id) {
            const { data: sl } = await supabase
              .from("transaction_lines")
              .select("id, qty_fulfilled")
              .eq("id", l.applied_line_id)
              .maybeSingle();
            if (sl) {
              const nextFulfilled = roundQty(Number(sl.qty_fulfilled ?? 0) + l.ship_qty);
              await supabase
                .from("transaction_lines")
                .update({ qty_fulfilled: nextFulfilled, qty_shipped: nextFulfilled } as any)
                .eq("id", sl.id);
            }
          }
          if (l.applied_txn_id) touchedSoIds.add(l.applied_txn_id);
        }

        // Update each applied SO status
        for (const soId of touchedSoIds) {
          const { data: soLines } = await supabase
            .from("transaction_lines")
            .select("qty, qty_fulfilled, qty_invoiced")
            .eq("transaction_id", soId);
          if (soLines && soLines.length > 0) {
            const allShipped = soLines.every((x) => Number(x.qty_fulfilled ?? 0) >= Number(x.qty ?? 0));
            const allInvoiced = soLines.every((x) => Number(x.qty_invoiced ?? 0) >= Number(x.qty ?? 0));
            const nextStatus = allShipped && allInvoiced ? "closed" : allShipped ? "fully_shipped" : "partially_shipped";
            await supabase.from("transactions").update({ status: nextStatus }).eq("id", soId);
          }
          await qc.invalidateQueries({ queryKey: ["so_detail", soId] });
          await qc.invalidateQueries({ queryKey: ["so_related", soId] });
        }
      }

      await writeAuditLog(companyId, shipmentId ? "update" : "create", "shipment", savedId!, {
        ref_no: finalRef,
        parent_so_id: primarySoId || null,
      });
      await qc.invalidateQueries({ queryKey: ["shipments"] });
      await qc.invalidateQueries({ queryKey: ["sales_orders"] });
      toast.success(`Shipment ${finalRef} saved`);
      setRefNo(finalRef);
      setDirty(false);
      if (closeAfter) {
        onSaved?.(savedId!, primarySoId || undefined);
      }
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to save shipment");
    } finally {
      setSaving(false);
    }
  };

  const handlePrint = () => {
    if (!company) return;
    void downloadPackingSlipPdf({
      companyName: company.name,
      refNo: refNo || "SHIPMENT",
      txnDate: dateTime.slice(0, 10),
      customerName: customerName || "Customer",
      shipTo: shippingAddress,
      lines: lines.filter((l) => l.item_id).map((l) => ({ description: l.description, qty: l.ship_qty, uom: l.uom })),
    });
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Top Bar */}
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-2.5">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={handleClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
          <h1 className="text-lg font-medium text-foreground">
            {primarySoRef ? `Shipment | ${primarySoRef}` : refNo ? `Shipment | ${refNo}` : "Shipment"}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={handlePrint} title="Print / Label" className="rounded-[6px]">
            <Printer className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" onClick={() => toast.info("Attachments available after save")} title="Attachments" className="rounded-[6px]">
            <Paperclip className="h-4 w-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="rounded-[6px]">
                More <ChevronDown className="ml-1 h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={handlePrint}>Print shipping label</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" disabled={saving} onClick={() => void handleSave(false)} className="rounded-[6px]">
            Save
          </Button>
          <Button size="sm" disabled={saving} onClick={() => void handleSave(true)} className="rounded-[6px]">
            {saving ? "Saving..." : "Save and close"}
          </Button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5 p-4 md:p-6">
        {stockError && (
          <div className="rounded-[6px] border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm font-medium text-destructive">
            {stockError}
          </div>
        )}

        {/* Top Fields Card */}
        <div className="grid gap-4 rounded-[10px] border bg-card p-4 md:grid-cols-2">
          <FloatingField label="Date/time">
            <div className="flex items-center gap-2">
              <Input
                type="datetime-local"
                value={dateTime}
                onChange={(e) => {
                  setDateTime(e.target.value);
                  setDirty(true);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-[6px] text-primary"
                onClick={() => {
                  setDateTime(nowDatetimeLocal());
                  setDirty(true);
                }}
              >
                Now
              </Button>
            </div>
          </FloatingField>
          <FloatingField label="Shipment reference #">
            <Input
              value={refNo}
              onChange={(e) => {
                setRefNo(e.target.value);
                setDirty(true);
              }}
              placeholder="Auto or SO number..."
            />
          </FloatingField>
          <FloatingField label="Customer" required>
            <CustomerSelect
              value={customerId}
              selectedLabel={customerName || undefined}
              onChange={(id, c?: CustomerOption) => {
                setCustomerId(id);
                setCustomerName(c?.name ?? "");
                if (c?.registered_address) {
                  setBillingAddress(c.registered_address);
                  if (!shippingAddress) setShippingAddress(c.registered_address);
                }
                setDirty(true);
              }}
            />
          </FloatingField>
          <FloatingField label="Location">
            <SearchableSelect
              value={locationId}
              options={lookups?.locations ?? []}
              placeholder="Select location..."
              onChange={(val) => {
                setLocationId(val);
                setDirty(true);
              }}
            />
          </FloatingField>
          <FloatingField label="Customer notes" className="md:col-span-2">
            <Textarea
              rows={2}
              value={customerNotes}
              onChange={(e) => {
                setCustomerNotes(e.target.value);
                setDirty(true);
              }}
            />
          </FloatingField>
        </div>

        {/* Address Blocks */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-[10px] border bg-card p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-medium text-primary">Customer</span>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" onClick={() => setEditingBilling((v) => !v)}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            </div>
            {editingBilling ? (
              <Textarea rows={3} value={billingAddress} onChange={(e) => { setBillingAddress(e.target.value); setDirty(true); }} />
            ) : (
              <p className="whitespace-pre-line text-sm text-muted-foreground">{billingAddress.trim() || "No address entered"}</p>
            )}
          </div>
          <div className="rounded-[10px] border bg-card p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-medium text-primary">Ship to</span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-primary"
                  onClick={() => {
                    setShippingAddress(billingAddress);
                    setDirty(true);
                  }}
                >
                  Same as billing
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7" onClick={() => setEditingShipping((v) => !v)}>
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            {editingShipping ? (
              <Textarea rows={3} value={shippingAddress} onChange={(e) => { setShippingAddress(e.target.value); setDirty(true); }} />
            ) : (
              <p className="whitespace-pre-line text-sm text-muted-foreground">{shippingAddress.trim() || "No address entered"}</p>
            )}
          </div>
        </div>

        {/* Add Order Bar */}
        <div className="flex flex-wrap items-end gap-2">
          <FloatingField label="Add order" className="w-64">
            <SearchableSelect
              value={addOrderId}
              options={(openOrdersQ.data ?? []).map((o) => ({ id: o.id, name: o.ref_no }))}
              placeholder="Select order..."
              disabled={!customerId}
              onChange={setAddOrderId}
            />
          </FloatingField>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 rounded-[6px]"
            disabled={!addOrderId}
            onClick={() => {
              if (addOrderId) {
                void appendLinesFromOrder(addOrderId, false);
                setAddOrderId("");
              }
            }}
          >
            Add
          </Button>
          {isAdmin && (
            <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox checked={overrideShort} onCheckedChange={(v) => setOverrideShort(Boolean(v))} />
              Override insufficient stock (Admin)
            </label>
          )}
        </div>

        {/* Lines Grid */}
        <div className="overflow-x-auto rounded-[10px] border bg-card">
          <table className="w-full min-w-[1050px] border-collapse text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                <th className="w-8 px-2 py-2" />
                <th className="w-8 px-1 py-2" />
                <th className="w-10 px-2 py-2">Line</th>
                <th className="min-w-[190px] px-2 py-2">Item</th>
                <th className="min-w-[180px] px-2 py-2">Description</th>
                <th className="w-20 px-2 py-2 text-right">On hand</th>
                <th className="w-24 px-2 py-2 text-right">Ship qty</th>
                <th className="w-20 px-2 py-2 text-right">Weight</th>
                <th className="w-20 px-2 py-2 text-right">Vol</th>
                <th className="w-44 px-2 py-2">Applied to</th>
                <th className="w-36 px-2 py-2">
                  <div className="flex items-center justify-between gap-1">
                    <span>Class</span>
                    <button type="button" className="text-[11px] text-primary hover:underline" onClick={fillClassColumn}>
                      Fill
                    </button>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, idx) => {
                const itemLots = (lotsQ.data ?? []).filter((lt) => lt.item_id === l.item_id);
                const itemSerials = (serialsQ.data ?? []).filter((sr) => sr.item_id === l.item_id);
                const overStock = l.ship_qty > l.on_hand;
                return (
                  <tr key={l.key} className="border-b last:border-b-0 align-top">
                    <td className="px-2 py-2 text-muted-foreground">
                      <GripVertical className="h-4 w-4" />
                    </td>
                    <td className="px-1 py-2">
                      <button
                        type="button"
                        onClick={() =>
                          setLines((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : [makeEmptyShipLine(0)]))
                        }
                        className="text-muted-foreground hover:text-destructive"
                        title="Delete line"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                    <td className="px-2 py-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                    <td className="px-2 py-1.5">
                      <ItemSelect
                        value={l.item_id}
                        selectedLabel={l.item_label}
                        locationId={locationId || undefined}
                        className="h-8 text-xs"
                        onChange={(id, it) => void handleSelectItem(idx, id, it)}
                      />
                      {l.tracking === "lot" && itemLots.length > 0 && (
                        <div className="mt-1">
                          <SearchableSelect
                            value={l.lot_id}
                            options={itemLots.map((lt) => ({
                              id: lt.id,
                              name: `${lt.lot_no}${lt.expiry_date ? ` (exp ${lt.expiry_date})` : ""}`,
                            }))}
                            placeholder="Lot (FEFO)..."
                            className="h-7 text-[11px]"
                            onChange={(val) => updateLine(idx, { lot_id: val })}
                          />
                        </div>
                      )}
                      {l.tracking === "serial" && itemSerials.length > 0 && (
                        <div className="mt-1">
                          <SearchableSelect
                            value={l.serial_id}
                            options={itemSerials.map((sr) => ({ id: sr.id, name: sr.serial_no }))}
                            placeholder="Serial #..."
                            className="h-7 text-[11px]"
                            onChange={(val) => updateLine(idx, { serial_id: val })}
                          />
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <Textarea
                        rows={1}
                        className="min-h-[32px] resize-y text-xs"
                        value={l.description}
                        onChange={(e) => updateLine(idx, { description: e.target.value })}
                      />
                    </td>
                    <td className={`px-2 py-2.5 text-right text-xs tabular-nums ${overStock ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                      {l.on_hand}
                    </td>
                    <td className="px-2 py-1.5">
                      <Input
                        type="number"
                        step="any"
                        min="0"
                        className="h-8 text-right text-xs"
                        value={l.ship_qty || ""}
                        onChange={(e) => updateLine(idx, { ship_qty: parseFloat(e.target.value) || 0 })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <Input
                        type="number"
                        step="any"
                        min="0"
                        className="h-8 text-right text-xs"
                        value={l.weight || ""}
                        onChange={(e) => updateLine(idx, { weight: parseFloat(e.target.value) || 0 })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <Input
                        type="number"
                        step="any"
                        min="0"
                        className="h-8 text-right text-xs"
                        value={l.volume || ""}
                        onChange={(e) => updateLine(idx, { volume: parseFloat(e.target.value) || 0 })}
                      />
                    </td>
                    <td className="px-2 py-2.5 text-xs text-muted-foreground">
                      {l.applied_ref ? `${l.applied_type} · ${l.applied_ref} · Line #${l.applied_line_no ?? idx + 1}` : "—"}
                    </td>
                    <td className="px-2 py-1.5">
                      <SearchableSelect
                        value={l.class_id}
                        options={lookups?.classes ?? []}
                        placeholder="—"
                        className="h-8 text-xs"
                        onChange={(val) => updateLine(idx, { class_id: val })}
                      />
                    </td>
                  </tr>
                );
              })}
              {/* Totals row */}
              <tr className="border-t bg-muted/20 text-xs font-medium">
                <td colSpan={6} className="px-3 py-2 text-right text-muted-foreground">
                  Totals
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{totals.qty}</td>
                <td className="px-2 py-2 text-right tabular-nums">{totals.weight} lb</td>
                <td className="px-2 py-2 text-right tabular-nums">{totals.volume} cbm</td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
          <div className="border-t px-4 py-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-[6px] border-emerald-600 text-emerald-700 hover:bg-emerald-50"
              onClick={() => setLines((prev) => [...prev, makeEmptyShipLine(prev.length)])}
            >
              <Plus className="mr-1 h-4 w-4" /> Add line
            </Button>
          </div>
        </div>

        {/* Bottom Fields Card */}
        <div className="grid gap-4 rounded-[10px] border bg-card p-4 md:grid-cols-2">
          <FloatingField label="Ship By">
            <Input type="date" value={shipBy} onChange={(e) => { setShipBy(e.target.value); setDirty(true); }} />
          </FloatingField>
          <FloatingField label="Assigned to">
            <Input value={assignedTo} onChange={(e) => { setAssignedTo(e.target.value); setDirty(true); }} placeholder="Staff name..." />
          </FloatingField>
          <FloatingField label="Ship method">
            <SearchableSelect
              value={shipMethodId}
              options={lookups?.shipMethods ?? []}
              placeholder="Select ship method..."
              onChange={(val) => { setShipMethodId(val); setDirty(true); }}
            />
          </FloatingField>
          <FloatingField label="Priority">
            <SearchableSelect
              value={priority}
              options={PRIORITY_OPTIONS}
              clearable={false}
              onChange={(val) => { setPriority(val || "Normal"); setDirty(true); }}
            />
          </FloatingField>
          <FloatingField label="Shipping cost">
            <Input
              type="number"
              step="any"
              min="0"
              value={shippingCost || ""}
              onChange={(e) => { setShippingCost(parseFloat(e.target.value) || 0); setDirty(true); }}
            />
          </FloatingField>
          <FloatingField label="Channel">
            <SearchableSelect
              value={channelId}
              options={lookups?.channels ?? []}
              placeholder="Select channel..."
              onChange={(val) => { setChannelId(val); setDirty(true); }}
            />
          </FloatingField>
          <FloatingField label="Comment" className="md:col-span-2">
            <Textarea rows={2} value={comment} onChange={(e) => { setComment(e.target.value); setDirty(true); }} />
          </FloatingField>
        </div>
      </div>
    </div>
  );
}
