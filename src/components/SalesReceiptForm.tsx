import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { todayISO } from "@/lib/format";
import { adjustInventoryLevel } from "@/lib/inventory";
import { computeInvoiceTotals, type PriceMode, type TaxKind } from "@/lib/ph-tax";
import {
  checkRefNoUnique,
  fetchTxnLookups,
  mapTxnSaveError,
  TAX_CODE_OPTIONS,
  writeAuditLog,
} from "@/lib/txn-lookups";
import {
  FloatingField,
  makeInitialLines,
  TransactionForm,
  type TxnFormLine,
} from "@/components/TransactionForm";
import { SearchableSelect } from "@/components/SearchableSelect";
import { CustomerSelect, type CustomerOption } from "@/components/EntitySelects";
import { CreatePdfDialog } from "@/components/CreatePdfDialog";
import { TransactionHistorySheet } from "@/components/TransactionHistorySheet";
import { VatWhtTotalsCard } from "@/components/VatWhtTotalsCard";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const PAYMENT_METHODS = [
  { id: "Cash", name: "Cash" },
  { id: "Cheque", name: "Cheque" },
  { id: "Bank transfer", name: "Bank transfer" },
  { id: "GCash", name: "GCash" },
  { id: "Credit card", name: "Credit card" },
];

const DEPOSIT_ACCOUNTS = [
  { id: "Undeposited Funds", name: "Undeposited Funds" },
  { id: "Cash on Hand", name: "Cash on Hand" },
  { id: "BDO Checking", name: "BDO Checking" },
  { id: "BPI Savings", name: "BPI Savings" },
];

const PRIORITIES = [
  { id: "Low", name: "Low" },
  { id: "Normal", name: "Normal" },
  { id: "High", name: "High" },
  { id: "Urgent", name: "Urgent" },
];

const ORDER_STAGES = [
  { id: "Paid", name: "Paid" },
  { id: "To be shipped", name: "To be shipped" },
  { id: "Shipped", name: "Shipped" },
  { id: "Completed", name: "Completed" },
];

export function SalesReceiptForm({
  receiptId,
  onClose,
  onSaved,
}: {
  receiptId?: string | undefined;
  onClose: () => void;
  onSaved?: ((id: string) => void) | undefined;
}) {
  const { company, companyId } = useCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [pdfOpen, setPdfOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [txnDate, setTxnDate] = useState(todayISO());
  const [refNo, setRefNo] = useState("");
  const [origRefNo, setOrigRefNo] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [dropShip, setDropShip] = useState(false);
  const [billingAddress, setBillingAddress] = useState("");
  const [shippingAddress, setShippingAddress] = useState("");
  const [priceTier, setPriceTier] = useState("List Price");
  const [lines, setLines] = useState<TxnFormLine[]>(() => makeInitialLines(5));
  const [shippingTaxCode, setShippingTaxCode] = useState("12% S");
  const [shippingTaxPct, setShippingTaxPct] = useState(12);

  const [paymentMethod, setPaymentMethod] = useState("Cheque");
  const [depositAccount, setDepositAccount] = useState("Undeposited Funds");
  const [trackingNo, setTrackingNo] = useState("");
  const [salesRepId, setSalesRepId] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [shipDate, setShipDate] = useState("");
  const [shipMethodId, setShipMethodId] = useState("");
  const [channelId, setChannelId] = useState("");
  const [priority, setPriority] = useState("Normal");
  const [orderStage, setOrderStage] = useState("Paid");
  const [customerPo, setCustomerPo] = useState("");
  const [comment, setComment] = useState("");
  const [voided, setVoided] = useState(false);
  const [priceEntryMode, setPriceEntryMode] = useState<PriceMode>(
    () => ((company as any)?.invoice_price_mode as PriceMode | undefined) ?? "inclusive",
  );
  const [wht1Enabled, setWht1Enabled] = useState(false);
  const [wht1Rate, setWht1Rate] = useState<number>(() => Number((company as any)?.default_wht1_rate ?? 1));
  const [wht2Enabled, setWht2Enabled] = useState(false);
  const [wht2Rate, setWht2Rate] = useState<number>(() => Number((company as any)?.default_wht2_rate ?? 5));

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  useEffect(() => {
    if (!lookups || receiptId) return;
    if (!locationId && lookups.locations.length > 0) {
      const matina = lookups.locations.find((l) => l.name.toLowerCase().includes("matina")) ?? lookups.locations[0];
      if (matina) setLocationId(matina.id);
    }
  }, [lookups, locationId, receiptId]);

  useEffect(() => {
    if (!receiptId || !companyId) return;
    (async () => {
      const { data: txn } = await supabase.from("transactions").select("*").eq("id", receiptId).maybeSingle();
      if (!txn) return;
      const t = txn as Record<string, any>;
      setTxnDate(t["txn_date"] ?? todayISO());
      setRefNo(t["ref_no"] ?? "");
      setOrigRefNo(t["ref_no"] ?? "");
      setVoided(Boolean(t["voided"]));
      setCustomerId(t["party_id"] ?? "");
      setCustomerName(t["party_name"] ?? "");
      setLocationId(t["location_id"] ?? "");
      setPriceEntryMode((t["price_entry_mode"] as PriceMode | undefined) ?? "exclusive");
      if (Number(t["wht1_rate"] ?? 0) > 0) {
        setWht1Enabled(true);
        setWht1Rate(Number(t["wht1_rate"]));
      }
      if (Number(t["wht2_rate"] ?? 0) > 0) {
        setWht2Enabled(true);
        setWht2Rate(Number(t["wht2_rate"]));
      }
      setCustomerNotes(t["customer_notes"] ?? "");
      setDropShip(Boolean(t["drop_ship"]));
      setBillingAddress(t["billing_address"] ?? t["bill_to"] ?? "");
      setShippingAddress(t["shipping_address"] ?? t["ship_to"] ?? "");
      setPriceTier(t["price_tier"] ?? "List Price");
      setPaymentMethod(t["payment_method"] ?? "Cheque");
      setDepositAccount(t["deposit_account"] ?? "Undeposited Funds");
      setTrackingNo(t["tracking_no"] ?? "");
      setSalesRepId(t["sales_rep_id"] ?? "");
      setAssignedTo(t["assigned_to"] ?? "");
      setShipDate(t["ship_date"] ?? "");
      setShipMethodId(t["ship_method_id"] ?? "");
      setChannelId(t["channel_id"] ?? "");
      setPriority(t["priority"] ?? "Normal");
      setOrderStage(t["order_stage"] ?? "Paid");
      setCustomerPo(t["customer_po"] ?? "");
      setComment(t["comment"] ?? t["notes"] ?? "");

      const { data: dbLines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name, uom)")
        .eq("transaction_id", receiptId)
        .order("line_no");
      if (dbLines && dbLines.length > 0) {
        setLines(
          (dbLines as any[]).map((l, idx) => {
            const it = l.item as { sku?: string; name?: string; uom?: string } | null;
            return {
              key: `sr-${idx}-${l.id}`,
              id: l.id,
              item_id: l.item_id ?? "",
              item_label: it ? `${it.sku ?? ""} — ${it.name ?? ""}` : undefined,
              description: l.description ?? "",
              qty: Number(l.qty ?? 0),
              rate: Number(l.rate ?? 0),
              amount: Number(l.amount ?? 0),
              uom: l.uom ?? it?.uom ?? "pcs",
              class_id: l.class_id ?? "",
              tax_code: l.tax_code ?? "12% S",
            };
          }),
        );
      }
    })();
  }, [receiptId, companyId]);

  const allowBothWht = Boolean((company as any)?.allow_both_wht);

  const totals = useMemo(() => {
    const validLines = lines.filter((l) => l.item_id && l.qty > 0);
    return computeInvoiceTotals(
      validLines.map((l) => {
        const tc = TAX_CODE_OPTIONS.find((o) => o.code === l.tax_code) ?? TAX_CODE_OPTIONS[0]!;
        return { qty: l.qty, rate: l.rate, kind: tc.kind as TaxKind, taxRate: tc.rate };
      }),
      {
        priceEntryMode,
        vatRegistered: company?.vat_registered ?? true,
        vatRatePercent: Number((company as any)?.default_vat_rate ?? 12),
        percentageTaxRate: Number(company?.percentage_tax_rate ?? 3),
        discountType: "none",
        discountRate: 0,
        wht1Enabled,
        wht1Rate,
        wht2Enabled,
        wht2Rate,
        depositOrPaid: 0,
      },
    );
  }, [
    lines,
    priceEntryMode,
    company?.vat_registered,
    (company as any)?.default_vat_rate,
    company?.percentage_tax_rate,
    wht1Enabled,
    wht1Rate,
    wht2Enabled,
    wht2Rate,
  ]);

  const taxResult = totals.taxResult;

  const validateRef = async (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      setErrors((p) => ({ ...p, refNo: "Sales receipt reference # is required" }));
      return false;
    }
    if (trimmed.length > 30) {
      setErrors((p) => ({ ...p, refNo: "Maximum 30 characters" }));
      return false;
    }
    if (companyId) {
      const ok = await checkRefNoUnique(companyId, "sales_receipt", trimmed, receiptId);
      if (!ok) {
        setErrors((p) => ({
          ...p,
          refNo: `Sales receipt reference # ${trimmed} is already used. Enter a different number.`,
        }));
        return false;
      }
    }
    setErrors((p) => {
      const n = { ...p };
      delete n["refNo"];
      return n;
    });
    return true;
  };

  const handleSave = async (closeAfter: boolean) => {
    if (!companyId) return;
    const trimmedRef = refNo.trim();
    const nextErrors: Record<string, string> = {};
    if (!trimmedRef) nextErrors["refNo"] = "Sales receipt reference # is required";
    else if (trimmedRef.length > 30) nextErrors["refNo"] = "Maximum 30 characters";
    if (!customerId) nextErrors["customer"] = "Customer is required";
    const validLines = lines.filter((l) => l.item_id && l.qty > 0 && l.rate >= 0);
    if (validLines.length === 0) nextErrors["lines"] = "At least one line with item and qty > 0 is required";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      toast.error(Object.values(nextErrors)[0]);
      return;
    }

    const ok = await checkRefNoUnique(companyId, "sales_receipt", trimmedRef, receiptId);
    if (!ok) {
      const msg = `Sales receipt reference # ${trimmedRef} is already used. Enter a different number.`;
      setErrors((p) => ({ ...p, refNo: msg }));
      toast.error(msg);
      return;
    }

    setSaving(true);
    try {
      const repName = lookups?.salesReps.find((r) => r.id === salesRepId)?.name ?? null;
      const locId = locationId || lookups?.locations[0]?.id || null;

      // Never send bir_series_no for sales_receipt!
      const payload: Record<string, unknown> = {
        company_id: companyId,
        type: "sales_receipt",
        ref_no: trimmedRef,
        txn_date: txnDate,
        party_type: "customer",
        party_id: customerId,
        party_name: customerName,
        location_id: locId,
        status: "paid",
        vatable_sales: totals.vatableSales,
        vat_exempt_sales: totals.vatExemptSales,
        zero_rated_sales: totals.zeroRatedSales,
        vat_amount: totals.lessVat,
        total: totals.totalSalesVatInclusive,
        amount_due: 0,
        balance: 0,
        ewt_amount: totals.totalWht,
        wht1_rate: wht1Enabled ? wht1Rate : 0,
        wht1_amount: totals.wht1Amount,
        wht2_rate: wht2Enabled ? wht2Rate : 0,
        wht2_amount: totals.wht2Amount,
        price_entry_mode: priceEntryMode,
        drop_ship: dropShip,
        bill_to: billingAddress,
        ship_to: shippingAddress,
        billing_address: billingAddress,
        shipping_address: shippingAddress,
        price_tier: priceTier,
        customer_notes: customerNotes || null,
        notes: comment || customerNotes || null,
        comment: comment || null,
        sales_rep: repName,
        sales_rep_id: salesRepId && salesRepId.length > 20 ? salesRepId : null,
        ship_date: shipDate || null,
        ship_method_id: shipMethodId && shipMethodId.length > 20 ? shipMethodId : null,
        channel_id: channelId && channelId.length > 20 ? channelId : null,
        tracking_no: trackingNo || null,
        customer_po: customerPo || null,
        shipping_tax_code: shippingTaxCode,
        shipping_tax_pct: shippingTaxPct,
        payment_method: paymentMethod,
        deposit_account: depositAccount,
        assigned_to: assignedTo || null,
        priority,
        order_stage: orderStage,
      };

      const stripOptional = (obj: Record<string, unknown>) => {
        const copy = { ...obj };
        delete copy["payment_method"];
        delete copy["deposit_account"];
        delete copy["order_stage"];
        delete copy["assigned_to"];
        delete copy["priority"];
        delete copy["wht1_rate"];
        delete copy["wht1_amount"];
        delete copy["wht2_rate"];
        delete copy["wht2_amount"];
        delete copy["price_entry_mode"];
        return copy;
      };

      let savedId = receiptId;
      if (receiptId) {
        let upd = await supabase.from("transactions").update(payload as any).eq("id", receiptId);
        if (upd.error && /column .* does not exist/i.test(upd.error.message)) {
          upd = await supabase.from("transactions").update(stripOptional(payload) as any).eq("id", receiptId);
        }
        if (upd.error) throw upd.error;
        await supabase.from("transaction_lines").delete().eq("transaction_id", receiptId);
      } else {
        let ins = await supabase.from("transactions").insert(payload as any).select("id").single();
        if (ins.error && /column .* does not exist/i.test(ins.error.message)) {
          ins = await supabase.from("transactions").insert(stripOptional(payload) as any).select("id").single();
        }
        if (ins.error) throw ins.error;
        savedId = ins.data.id;
      }

      const lineRows = validLines.map((l, idx) => ({
        company_id: companyId,
        transaction_id: savedId,
        line_no: idx + 1,
        item_id: l.item_id,
        description: l.description,
        qty: l.qty,
        uom: l.uom,
        rate: l.rate,
        amount: l.amount,
        class_id: l.class_id && l.class_id.length > 20 ? l.class_id : null,
        tax_code: l.tax_code,
        vat_amount: taxResult.lines[idx]?.vat ?? 0,
      }));
      const { error: lErr } = await supabase.from("transaction_lines").insert(lineRows as any);
      if (lErr) throw lErr;

      // Decrement inventory on new sales receipt
      if (!receiptId && locId) {
        for (const l of validLines) {
          await adjustInventoryLevel({
            companyId,
            itemId: l.item_id,
            locationId: locId,
            delta: -l.qty,
            txnDate,
            txnRef: trimmedRef,
            transactionId: savedId!,
          });
        }
      }

      await writeAuditLog(companyId, receiptId ? "update" : "create", "sales_receipt", savedId!, {
        ref_no: trimmedRef,
        payment_method: paymentMethod,
        deposit_account: depositAccount,
        ...(receiptId && origRefNo && origRefNo !== trimmedRef
          ? { diff: { ref_no: { before: origRefNo, after: trimmedRef } } }
          : {}),
      });

      await qc.invalidateQueries({ queryKey: ["sales_receipt"] });
      toast.success(`Sales receipt ${trimmedRef} saved`);
      setRefNo(trimmedRef);
      setOrigRefNo(trimmedRef);
      setDirty(false);
      if (closeAfter) onClose();
      else onSaved?.(savedId!);
    } catch (e: any) {
      const msg = mapTxnSaveError(e, "Sales receipt", trimmedRef);
      if (msg.includes("already used")) setErrors((p) => ({ ...p, refNo: msg }));
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <TransactionForm
        title={voided ? `Sales receipt ${refNo} (Voided)` : refNo.trim() ? `Sales receipt | ${refNo}` : "Sales receipt"}
        mode="invoice"
        readOnly={voided}
        dirty={dirty}
        saving={saving}
        locationId={locationId || undefined}
        onClose={onClose}
        onSave={handleSave}
        onPrint={receiptId ? () => setPdfOpen(true) : undefined}
        moreActions={
          receiptId
            ? [
                { label: "Create PDF", onClick: () => setPdfOpen(true) },
                {
                  label: "Email",
                  onClick: async () => {
                    if (!companyId) return;
                    await writeAuditLog(companyId, "emailed", "sales_receipt", receiptId, { ref_no: refNo });
                    toast.success(`Email prepared for ${refNo}`);
                  },
                },
                {
                  label: "Create return item",
                  separatorBefore: true,
                  disabled: voided,
                  onClick: () =>
                    void navigate({ to: "/returns/new", search: { fromInvoice: undefined, fromSalesReceipt: receiptId } }),
                },
                {
                  label: "Show transaction history",
                  separatorBefore: true,
                  onClick: () => setHistoryOpen(true),
                },
              ]
            : undefined
        }
        billingAddress={billingAddress}
        onBillingAddressChange={(v) => { setBillingAddress(v); setDirty(true); }}
        shippingAddress={shippingAddress}
        onShippingAddressChange={(v) => { setShippingAddress(v); setDirty(true); }}
        onSameAsBilling={() => { setShippingAddress(billingAddress); setDirty(true); }}
        priceTier={priceTier}
        onPriceTierChange={(t) => { setPriceTier(t); setDirty(true); }}
        onApplyPriceTier={() => toast.info(`Applied ${priceTier} pricing`)}
        lines={lines}
        onLinesChange={(next) => { setLines(next); setDirty(true); }}
        classes={lookups?.classes ?? []}
        taxResult={taxResult}
        shippingTaxCode={shippingTaxCode}
        onShippingTaxCodeChange={setShippingTaxCode}
        shippingTaxPct={shippingTaxPct}
        onShippingTaxPctChange={setShippingTaxPct}
        balance={0}
        totalsCard={
          <VatWhtTotalsCard
            totals={totals}
            priceEntryMode={priceEntryMode}
            onPriceEntryModeChange={(mode) => {
              setPriceEntryMode(mode);
              setDirty(true);
            }}
            wht1Enabled={wht1Enabled}
            wht1Rate={wht1Rate}
            onWht1Toggle={(on) => {
              setWht1Enabled(on);
              if (on && !allowBothWht) setWht2Enabled(false);
              setDirty(true);
            }}
            onWht1RateChange={(rate) => {
              setWht1Rate(rate);
              setDirty(true);
            }}
            wht2Enabled={wht2Enabled}
            wht2Rate={wht2Rate}
            onWht2Toggle={(on) => {
              setWht2Enabled(on);
              if (on && !allowBothWht) setWht1Enabled(false);
              setDirty(true);
            }}
            onWht2RateChange={(rate) => {
              setWht2Rate(rate);
              setDirty(true);
            }}
            allowBothWht={allowBothWht}
            depositAmount={0}
            readOnly={voided}
          />
        }
        topFields={
          <div className="grid gap-4 md:grid-cols-4">
            <FloatingField label="Date" required>
              <Input type="date" value={txnDate} disabled={voided} onChange={(e) => { setTxnDate(e.target.value); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Sales receipt reference #" required error={errors["refNo"]}>
              <Input
                value={refNo}
                maxLength={30}
                disabled={voided}
                placeholder="Enter the number printed on the form"
                className={errors["refNo"] ? "border-destructive focus-visible:ring-destructive" : undefined}
                onChange={(e) => {
                  setRefNo(e.target.value);
                  setDirty(true);
                  if (errors["refNo"]) setErrors((p) => ({ ...p, refNo: "" }));
                }}
                onBlur={(e) => void validateRef(e.target.value)}
              />
            </FloatingField>
            <FloatingField label="Customer" required error={errors["customer"]}>
              <CustomerSelect
                value={customerId}
                selectedLabel={customerName || undefined}
                disabled={voided}
                onChange={(id, c?: CustomerOption) => {
                  setCustomerId(id);
                  setDirty(true);
                  setErrors((p) => ({ ...p, customer: "" }));
                  if (c) {
                    setCustomerName(c.name);
                    setBillingAddress(c.registered_address ?? "");
                    setShippingAddress(c.registered_address ?? "");
                  } else if (!id) {
                    setCustomerName("");
                  }
                }}
              />
            </FloatingField>
            <FloatingField label="Location">
              <SearchableSelect
                value={locationId}
                options={lookups?.locations ?? []}
                disabled={voided}
                placeholder="Select location..."
                onChange={(val) => { setLocationId(val); setDirty(true); }}
              />
            </FloatingField>
            <FloatingField label="Customer notes" className="md:col-span-3">
              <Input value={customerNotes} disabled={voided} onChange={(e) => { setCustomerNotes(e.target.value); setDirty(true); }} />
            </FloatingField>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={dropShip} disabled={voided} onCheckedChange={(v) => { setDropShip(Boolean(v)); setDirty(true); }} />
                Drop ship
              </label>
            </div>
          </div>
        }
        bottomFields={
          <div className="grid gap-4 md:grid-cols-3">
            <FloatingField label="Payment method">
              <SearchableSelect value={paymentMethod} options={PAYMENT_METHODS} clearable={false} disabled={voided} onChange={(v) => { setPaymentMethod(v || "Cash"); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Deposit account">
              <SearchableSelect value={depositAccount} options={DEPOSIT_ACCOUNTS} clearable={false} disabled={voided} onChange={(v) => { setDepositAccount(v || "Undeposited Funds"); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Tracking number">
              <Input value={trackingNo} disabled={voided} onChange={(e) => { setTrackingNo(e.target.value); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Sales rep">
              <SearchableSelect value={salesRepId} options={lookups?.salesReps ?? []} disabled={voided} placeholder="Select sales rep..." onChange={(v) => { setSalesRepId(v); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Assigned to">
              <Input value={assignedTo} disabled={voided} onChange={(e) => { setAssignedTo(e.target.value); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Ship date">
              <Input type="date" value={shipDate} disabled={voided} onChange={(e) => { setShipDate(e.target.value); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Ship method">
              <SearchableSelect value={shipMethodId} options={lookups?.shipMethods ?? []} disabled={voided} placeholder="Select ship method..." onChange={(v) => { setShipMethodId(v); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Channel">
              <SearchableSelect value={channelId} options={lookups?.channels ?? []} disabled={voided} placeholder="Select channel..." onChange={(v) => { setChannelId(v); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Priority">
              <SearchableSelect value={priority} options={PRIORITIES} clearable={false} disabled={voided} onChange={(v) => { setPriority(v || "Normal"); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Order stage">
              <SearchableSelect value={orderStage} options={ORDER_STAGES} clearable={false} disabled={voided} onChange={(v) => { setOrderStage(v || "Paid"); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Customer PO">
              <Input value={customerPo} disabled={voided} onChange={(e) => { setCustomerPo(e.target.value); setDirty(true); }} />
            </FloatingField>
            <FloatingField label="Comment" className="md:col-span-3">
              <Textarea rows={2} value={comment} disabled={voided} onChange={(e) => { setComment(e.target.value); setDirty(true); }} />
            </FloatingField>
          </div>
        }
      />

      {receiptId && (
        <>
          <CreatePdfDialog open={pdfOpen} onOpenChange={setPdfOpen} docType="sales_receipt" txnIds={[receiptId]} />
          <TransactionHistorySheet txnId={historyOpen ? receiptId : null} refNo={refNo} onClose={() => setHistoryOpen(false)} />
        </>
      )}
    </>
  );
}
