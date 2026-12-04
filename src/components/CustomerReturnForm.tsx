import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate, peso, todayISO } from "@/lib/format";
import { adjustInventoryLevel, roundQty } from "@/lib/inventory";
import { round2 } from "@/lib/ph-tax";
import {
  computeCreditHandlingPreview,
  computeReturnTotals,
  validateReturnLineQty,
  type CreditHandlingMode,
  type ReturnReason,
} from "@/lib/returns";
import { fetchTxnLookups, nextDocRef, writeAuditLog } from "@/lib/txn-lookups";
import { CustomerSelect, type CustomerOption } from "@/components/EntitySelects";
import { FloatingField } from "@/components/TransactionForm";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface ReturnLine {
  key: string;
  source_txn_id: string | null;
  source_ref_no: string;
  source_line_id: string | null;
  source_line_no: number | null;
  item_id: string;
  sku: string;
  name: string;
  description: string;
  uom: string;
  invoiced_qty: number | null;
  returned_before: number;
  return_qty: number;
  unit_price: number;
  item_cost: number;
  tax_code: string;
  restock: boolean;
  reason: ReturnReason;
  rma_ref: string;
}

const REASONS: ReturnReason[] = [
  "Defective",
  "Wrong item",
  "Damaged in transit",
  "Customer changed mind",
  "Over-shipped",
  "Other",
];

const PAYMENT_METHODS = ["Cash", "Cheque", "Bank transfer", "GCash", "Credit card", "Other"] as const;
const DEPOSIT_ACCOUNTS = ["Undeposited Funds", "Cash on Hand", "BDO Checking", "BPI Savings"] as const;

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
  const { company, companyId, canWrite } = useCompany();
  const qc = useQueryClient();

  const [txnDate, setTxnDate] = useState(todayISO());
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [restockLocationId, setRestockLocationId] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [comment, setComment] = useState("");

  const [selectedInvoiceToAdd, setSelectedInvoiceToAdd] = useState("");
  const [linkedInvoices, setLinkedInvoices] = useState<
    { id: string; ref_no: string; due_date: string | null; txn_date: string; balance: number; wht1_rate: number; wht2_rate: number }[]
  >([]);
  const [lines, setLines] = useState<ReturnLine[]>([]);

  const [creditHandling, setCreditHandling] = useState<CreditHandlingMode>("apply_to_invoice");
  const [refundMethod, setRefundMethod] = useState("Cash");
  const [refundAccount, setRefundAccount] = useState("Cash on Hand");
  const [saving, setSaving] = useState(false);

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  // Default location
  useEffect(() => {
    if (!lookups || locationId) return;
    const matina = lookups.locations.find((l) => l.name.toLowerCase().includes("matina")) ?? lookups.locations[0];
    if (matina) {
      setLocationId(matina.id);
      setRestockLocationId(matina.id);
    }
  }, [lookups, locationId]);

  // Customer's non-voided invoices for "Add invoice" dropdown
  const customerInvoicesQ = useQuery({
    queryKey: ["return-customer-invoices", companyId, customerId],
    enabled: !!companyId && !!customerId,
    queryFn: async () => {
      const { data, error } = await (supabase
        .from("transactions")
        .select("id, ref_no, txn_date, due_date, total, amount_due, balance, wht1_rate, wht2_rate, status")
        .eq("company_id", companyId)
        .eq("party_id", customerId)
        .eq("voided", false)
        .in("type", ["invoice", "sales_receipt"])
        .order("txn_date", { ascending: false })
        .limit(100) as any);
      if (error) throw error;
      return (data ?? []) as any[];
    },
  });

  const customerBalanceBefore = useMemo(() => {
    return round2(
      (customerInvoicesQ.data ?? []).reduce((s: number, inv: any) => {
        const rawBal = Number(inv.balance ?? 0);
        const eff = inv.status === "open" && rawBal === 0 ? Number(inv.amount_due ?? inv.total ?? 0) : rawBal;
        return s + eff;
      }, 0),
    );
  }, [customerInvoicesQ.data]);

  const loadInvoiceIntoForm = async (invId: string) => {
    if (!invId) return;
    const { data: txn } = await supabase.from("transactions").select("*").eq("id", invId).maybeSingle();
    if (!txn) return;
    const t = txn as Record<string, any>;
    if (!customerId) {
      setCustomerId(t["party_id"] ?? "");
      setCustomerName(t["party_name"] ?? "");
    }
    if (t["location_id"] && !locationId) {
      setLocationId(t["location_id"]);
      setRestockLocationId(t["location_id"]);
    }

    const rawBal = Number(t["balance"] ?? 0);
    const effBal =
      t["status"] === "open" && rawBal === 0
        ? Number(t["amount_due"] ?? t["total"] ?? 0)
        : rawBal;

    setLinkedInvoices((prev) => {
      if (prev.some((p) => p.id === invId)) return prev;
      return [
        ...prev,
        {
          id: invId,
          ref_no: t["ref_no"] ?? "",
          due_date: t["due_date"] ?? null,
          txn_date: t["txn_date"] ?? todayISO(),
          balance: effBal,
          wht1_rate: Number(t["wht1_rate"] ?? 0),
          wht2_rate: Number(t["wht2_rate"] ?? 0),
        },
      ];
    });

    const { data: dbLines } = await supabase
      .from("transaction_lines")
      .select("*, item:items(sku, name, uom, cost)")
      .eq("transaction_id", invId)
      .order("line_no");

    const newLines: ReturnLine[] = ((dbLines ?? []) as any[]).map((l, idx) => {
      const it = l.item as { sku?: string; name?: string; uom?: string; cost?: number } | null;
      return {
        key: `${invId}-${l.id}-${idx}`,
        source_txn_id: invId,
        source_ref_no: t["ref_no"] ?? "",
        source_line_id: l.id,
        source_line_no: Number(l.line_no ?? idx + 1),
        item_id: l.item_id ?? "",
        sku: it?.sku ?? "",
        name: it?.name ?? "",
        description: l.description ?? it?.name ?? "",
        uom: l.uom ?? it?.uom ?? "pc",
        invoiced_qty: Number(l.qty ?? 0),
        returned_before: Number(l.qty_returned ?? 0),
        return_qty: 0,
        unit_price: Number(l.rate ?? 0),
        item_cost: Number(it?.cost ?? 0),
        tax_code: l.tax_code ?? "12% S",
        restock: true,
        reason: "Defective",
        rma_ref: "",
      };
    });

    setLines((prev) => [...prev, ...newLines]);
    setSelectedInvoiceToAdd("");
  };

  useEffect(() => {
    if (sourceId && companyId) {
      void loadInvoiceIntoForm(sourceId);
    }
  }, [sourceId, companyId]);

  const wht1Rate = linkedInvoices[0]?.wht1_rate ?? 0;
  const wht2Rate = linkedInvoices[0]?.wht2_rate ?? 0;
  const vatRate = Number((company as any)?.default_vat_rate ?? 12);

  const totals = useMemo(
    () =>
      computeReturnTotals(
        lines.map((l) => ({ return_qty: l.return_qty, unit_price: l.unit_price })),
        { vatRatePercent: vatRate, wht1Rate, wht2Rate },
      ),
    [lines, vatRate, wht1Rate, wht2Rate],
  );

  const preview = useMemo(
    () =>
      computeCreditHandlingPreview({
        customerBalanceBefore,
        linkedInvoices,
        totalCreditToCustomer: totals.totalCreditToCustomer,
        mode: creditHandling,
      }),
    [customerBalanceBefore, linkedInvoices, totals.totalCreditToCustomer, creditHandling],
  );

  const lineErrors = useMemo(() => {
    const map: Record<string, string> = {};
    for (const l of lines) {
      const err = validateReturnLineQty(l.return_qty, l.invoiced_qty, l.returned_before);
      if (err) map[l.key] = err;
    }
    return map;
  }, [lines]);

  const handleSave = async (closeAfter: boolean) => {
    if (!companyId) return;
    if (!canWrite) return void toast.error("Read-only users cannot save returns");
    if (!customerId) return void toast.error("Please select a customer");
    if (Object.keys(lineErrors).length > 0) return void toast.error("Fix return quantity errors before saving");
    const activeLines = lines.filter((l) => l.return_qty > 0);
    if (activeLines.length === 0) return void toast.error("Enter a return quantity on at least one line");

    setSaving(true);
    try {
      const { refNo } = await nextDocRef(companyId, "return", "CM-");
      const locId = restockLocationId || locationId || lookups?.locations[0]?.id || null;

      const payload: Record<string, unknown> = {
        company_id: companyId,
        type: "return",
        ref_no: refNo,
        txn_date: txnDate,
        party_type: "customer",
        party_id: customerId,
        party_name: customerName,
        parent_txn_id: linkedInvoices[0]?.id ?? null,
        location_id: locId,
        restock_location_id: locId,
        credit_handling: creditHandling,
        status: creditHandling === "customer_credit" ? "open" : "applied",
        vatable_sales: -totals.netOfVat,
        vat_amount: -totals.lessVat,
        wht1_rate: wht1Rate,
        wht1_amount: totals.wht1Reversal,
        wht2_rate: wht2Rate,
        wht2_amount: totals.wht2Reversal,
        ewt_amount: totals.totalWhtReversal,
        total: -totals.totalCreditVatInclusive,
        amount_due: totals.totalCreditToCustomer,
        balance:
          creditHandling === "customer_credit"
            ? totals.totalCreditToCustomer
            : preview.excessCustomerCredit,
        customer_notes: customerNotes.trim() || null,
        comment: comment.trim() || null,
        notes: comment.trim() || customerNotes.trim() || null,
      };

      let ins = await supabase.from("transactions").insert(payload as any).select("id").single();
      if (ins.error && /column .* does not exist/i.test(ins.error.message)) {
        const fb = { ...payload };
        delete fb["restock_location_id"];
        delete fb["credit_handling"];
        delete fb["wht1_rate"];
        delete fb["wht1_amount"];
        delete fb["wht2_rate"];
        delete fb["wht2_amount"];
        ins = await supabase.from("transactions").insert(fb as any).select("id").single();
      }
      if (ins.error) throw ins.error;
      const returnId = ins.data.id;

      // Insert return lines
      const lineRows = activeLines.map((l, idx) => ({
        company_id: companyId,
        transaction_id: returnId,
        line_no: idx + 1,
        item_id: l.item_id || null,
        description: l.description,
        qty: l.return_qty,
        uom: l.uom,
        rate: l.unit_price,
        amount: round2(l.return_qty * l.unit_price),
        tax_code: l.tax_code,
        source_line_id: l.source_line_id,
        restock: l.restock,
        reason: l.reason,
      }));
      await supabase.from("transaction_lines").insert(lineRows as any);

      // Update qty_returned on source invoice lines
      for (const l of activeLines) {
        if (l.source_line_id) {
          await supabase
            .from("transaction_lines")
            .update({ qty_returned: roundQty(l.returned_before + l.return_qty, 4) } as any)
            .eq("id", l.source_line_id);
        }
        // Restock inventory
        if (l.restock && l.item_id && locId) {
          await adjustInventoryLevel({
            companyId,
            itemId: l.item_id,
            locationId: locId,
            delta: l.return_qty,
            unitCost: l.item_cost,
            txnDate,
            txnRef: refNo,
            transactionId: returnId,
            eventType: "return",
            entityType: "customer",
            entityId: customerId,
            entityName: customerName,
          });
        }
      }

      // Apply credit to linked invoices & recompute balances
      if (creditHandling === "apply_to_invoice") {
        for (const invPrev of preview.invoices) {
          if (invPrev.applied <= 0) continue;
          await supabase.from("credit_applications" as any).insert({
            company_id: companyId,
            credit_id: returnId,
            invoice_id: invPrev.id,
            amount: invPrev.applied,
          });
          const rpc = await supabase.rpc("recompute_invoice_balance" as any, {
            p_invoice_id: invPrev.id,
          });
          if (rpc.error) {
            await supabase
              .from("transactions")
              .update({
                balance: invPrev.balance_after,
                status: invPrev.balance_after <= 0.005 ? "paid" : "partially_paid",
              } as any)
              .eq("id", invPrev.id);
          }
        }
      }

      await writeAuditLog(companyId, "created", "return", returnId, {
        ref_no: refNo,
        customer: customerName,
        credit_to_customer: totals.totalCreditToCustomer,
        credit_handling: creditHandling,
      });

      qc.invalidateQueries({ queryKey: ["return", companyId] });
      qc.invalidateQueries({ queryKey: ["invoices", companyId] });
      qc.invalidateQueries({ queryKey: ["invoice_detail"] });
      qc.invalidateQueries({ queryKey: ["customer-open-invoices", companyId] });
      qc.invalidateQueries({ queryKey: ["customer-credits", companyId] });
      qc.invalidateQueries({ queryKey: ["dashboard", companyId] });
      qc.invalidateQueries({ queryKey: ["reports"] });
      qc.invalidateQueries({ queryKey: ["ph_tax_reports", companyId] });

      toast.success(`Return ${refNo} saved`);
      if (closeAfter) onSaved(returnId);
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to save return");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      {/* Top bar */}
      <div className="flex items-center justify-between border-b bg-card px-6 py-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-[6px]" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
          <h1 className="text-lg font-semibold">Return</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="rounded-[6px]" disabled={saving} onClick={() => void handleSave(false)}>
            Save
          </Button>
          <Button size="sm" className="rounded-[6px]" disabled={saving} onClick={() => void handleSave(true)}>
            Save and close
          </Button>
        </div>
      </div>

      <div className="flex-1 space-y-5 p-6">
        {/* Header */}
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border bg-card p-5 md:grid-cols-3">
          <FloatingField label="Date">
            <Input type="date" value={txnDate} onChange={(e) => setTxnDate(e.target.value)} />
          </FloatingField>
          <FloatingField label="Return reference #">
            <Input value="Assigned upon save" disabled className="bg-muted/50" />
          </FloatingField>
          <FloatingField label="Customer" required>
            <CustomerSelect
              value={customerId}
              selectedLabel={customerName || undefined}
              onChange={(id, c?: CustomerOption) => {
                setCustomerId(id);
                setCustomerName(c?.name ?? "");
                setLinkedInvoices([]);
                setLines([]);
              }}
            />
          </FloatingField>

          <FloatingField label="Location">
            <select
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                if (!restockLocationId) setRestockLocationId(e.target.value);
              }}
              className="h-9 w-full rounded-[6px] border bg-surface px-3 text-sm"
            >
              {(lookups?.locations ?? []).map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </FloatingField>

          <FloatingField label="Restock location">
            <select
              value={restockLocationId}
              onChange={(e) => setRestockLocationId(e.target.value)}
              className="h-9 w-full rounded-[6px] border bg-surface px-3 text-sm"
            >
              {(lookups?.locations ?? []).map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </FloatingField>

          <div>
            <Label className="text-xs text-muted-foreground">Add invoice</Label>
            <div className="mt-1 flex gap-2">
              <select
                value={selectedInvoiceToAdd}
                disabled={!customerId}
                onChange={(e) => setSelectedInvoiceToAdd(e.target.value)}
                className="h-9 flex-1 rounded-[6px] border bg-surface px-2 text-sm"
              >
                <option value="">{customerId ? "Select customer invoice…" : "Select customer first"}</option>
                {(customerInvoicesQ.data ?? []).map((inv: any) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.ref_no} · {fmtDate(inv.txn_date)} · Due ₱{peso(Number(inv.amount_due ?? inv.total ?? 0))}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 rounded-[6px]"
                disabled={!selectedInvoiceToAdd}
                onClick={() => void loadInvoiceIntoForm(selectedInvoiceToAdd)}
              >
                Add
              </Button>
            </div>
          </div>

          <div className="md:col-span-3">
            <Label className="text-xs text-muted-foreground">Customer notes</Label>
            <Textarea
              value={customerNotes}
              onChange={(e) => setCustomerNotes(e.target.value)}
              rows={2}
              className="mt-1 rounded-[6px]"
            />
          </div>
        </div>

        {/* Itemized Lines Grid */}
        <div className="overflow-auto rounded-[10px] border bg-card">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b bg-surface text-left text-muted-foreground">
                <th className="px-2 py-2">#</th>
                <th className="px-2 py-2">Item</th>
                <th className="px-2 py-2">Description</th>
                <th className="px-2 py-2 text-right">Invoiced qty</th>
                <th className="px-2 py-2 text-right">Returned before</th>
                <th className="w-28 px-2 py-2 text-right">Return qty</th>
                <th className="w-28 px-2 py-2 text-right">Unit price</th>
                <th className="px-2 py-2">Tax</th>
                <th className="px-2 py-2 text-right">Credit amount</th>
                <th className="px-2 py-2 text-center">Restock</th>
                <th className="px-2 py-2 text-right">Restock val</th>
                <th className="px-2 py-2">Reason</th>
                <th className="px-2 py-2">Apply to invoice</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={14} className="p-8 text-center text-muted-foreground">
                    Use "Add invoice" above to load invoiced items, or add a manual line.
                  </td>
                </tr>
              ) : (
                lines.map((l, idx) => {
                  const err = lineErrors[l.key];
                  const lineCredit = round2(l.return_qty * l.unit_price);
                  const restockVal = l.restock ? round2(l.return_qty * l.item_cost) : 0;
                  return (
                    <tr key={l.key} className={cn("border-b", idx % 2 === 1 ? "bg-zebra" : "bg-surface")}>
                      <td className="px-2 py-2">{idx + 1}</td>
                      <td className="px-2 py-2 font-medium">{l.sku || "—"}</td>
                      <td className="px-2 py-2 max-w-[160px] truncate">{l.description}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{l.invoiced_qty ?? "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{l.returned_before}</td>
                      <td className="px-2 py-2">
                        <Input
                          type="number"
                          min="0"
                          step="any"
                          value={l.return_qty || ""}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 0;
                            setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, return_qty: val } : x)));
                          }}
                          className={cn("h-7 text-right tabular-nums", err && "border-destructive text-destructive")}
                        />
                        {err && <p className="mt-0.5 text-[10px] text-destructive">{err}</p>}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">₱{peso(l.unit_price)}</td>
                      <td className="px-2 py-2">{l.tax_code}</td>
                      <td className="px-2 py-2 text-right tabular-nums font-medium">₱{peso(lineCredit)}</td>
                      <td className="px-2 py-2 text-center">
                        <Checkbox
                          checked={l.restock}
                          onCheckedChange={(v) =>
                            setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, restock: !!v } : x)))
                          }
                        />
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">₱{peso(restockVal)}</td>
                      <td className="px-2 py-2">
                        <select
                          value={l.reason}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x) => (x.key === l.key ? { ...x, reason: e.target.value as ReturnReason } : x)),
                            )
                          }
                          className="h-7 rounded-[6px] border bg-surface px-1.5 text-xs"
                        >
                          {REASONS.map((r) => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {l.source_ref_no ? `${l.source_ref_no} #${l.source_line_no ?? 1}` : "—"}
                      </td>
                      <td className="px-2 py-2">
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          <div className="border-t p-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-[6px]"
              onClick={() =>
                setLines((prev) => [
                  ...prev,
                  {
                    key: `manual-${Date.now()}`,
                    source_txn_id: null,
                    source_ref_no: "",
                    source_line_id: null,
                    source_line_no: null,
                    item_id: "",
                    sku: "MANUAL",
                    name: "Manual item",
                    description: "Manual return line",
                    uom: "pc",
                    invoiced_qty: null,
                    returned_before: 0,
                    return_qty: 1,
                    unit_price: 0,
                    item_cost: 0,
                    tax_code: "12% S",
                    restock: true,
                    reason: "Defective",
                    rma_ref: "",
                  },
                ])
              }
            >
              <Plus className="mr-1 h-3.5 w-3.5" /> Add line
            </Button>
          </div>
        </div>

        {/* Credit Handling + Totals Card */}
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div className="space-y-4 rounded-[10px] border bg-card p-5 text-sm">
            <h3 className="font-semibold">Credit handling</h3>
            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="creditHandling"
                  checked={creditHandling === "apply_to_invoice"}
                  onChange={() => setCreditHandling("apply_to_invoice")}
                />
                <span>Apply to invoice balance (reduces open balance; excess becomes customer credit)</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="creditHandling"
                  checked={creditHandling === "customer_credit"}
                  onChange={() => setCreditHandling("customer_credit")}
                />
                <span>Keep as customer credit (usable in Receive Payment)</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="creditHandling"
                  checked={creditHandling === "refund"}
                  onChange={() => setCreditHandling("refund")}
                />
                <span>Refund to customer</span>
              </label>
            </div>

            {creditHandling === "refund" && (
              <div className="grid grid-cols-2 gap-3 rounded-[6px] border bg-muted/30 p-3">
                <div>
                  <Label className="text-xs">Payment method</Label>
                  <select
                    value={refundMethod}
                    onChange={(e) => setRefundMethod(e.target.value)}
                    className="mt-1 h-8 w-full rounded-[6px] border bg-surface px-2 text-xs"
                  >
                    {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Deposit / Paid from</Label>
                  <select
                    value={refundAccount}
                    onChange={(e) => setRefundAccount(e.target.value)}
                    className="mt-1 h-8 w-full rounded-[6px] border bg-surface px-2 text-xs"
                  >
                    {DEPOSIT_ACCOUNTS.map((a) => <option key={a} value={a}>{a}</option>)}
                  </select>
                </div>
              </div>
            )}

            {customerId && (
              <div className="space-y-1.5 rounded-[6px] border bg-muted/20 p-3 text-xs">
                <div className="flex justify-between font-medium">
                  <span>Customer balance before / after:</span>
                  <span className="tabular-nums">
                    ₱{peso(customerBalanceBefore)} → ₱{peso(preview.customerBalanceAfter)}
                  </span>
                </div>
                {preview.invoices.map((inv) => (
                  <div key={inv.id} className="flex justify-between text-muted-foreground">
                    <span>Invoice {inv.ref_no} balance before / after:</span>
                    <span className="tabular-nums">
                      ₱{peso(inv.balance_before)} → ₱{peso(inv.balance_after)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div>
              <Label className="text-xs text-muted-foreground">Comment</Label>
              <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className="mt-1 rounded-[6px]" />
            </div>
          </div>

          <div className="ml-auto w-full max-w-sm space-y-2 rounded-[10px] border bg-card p-5 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Total credit (VAT Inclusive)</span>
              <span className="tabular-nums">₱{peso(totals.totalCreditVatInclusive)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Less: VAT</span>
              <span className="tabular-nums">₱{peso(totals.lessVat)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Amount: Net of VAT</span>
              <span className="tabular-nums">₱{peso(totals.netOfVat)}</span>
            </div>
            {totals.wht1Reversal > 0 && (
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Less: Withholding Tax 1 reversal ({wht1Rate}%)</span>
                <span className="tabular-nums text-destructive">-₱{peso(totals.wht1Reversal)}</span>
              </div>
            )}
            {totals.wht2Reversal > 0 && (
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Less: Withholding Tax 2 reversal ({wht2Rate}%)</span>
                <span className="tabular-nums text-destructive">-₱{peso(totals.wht2Reversal)}</span>
              </div>
            )}
            <div className="flex justify-between border-t pt-2.5 text-base font-bold">
              <span>TOTAL CREDIT TO CUSTOMER</span>
              <span className="tabular-nums">₱{peso(totals.totalCreditToCustomer)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
