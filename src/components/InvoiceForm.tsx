import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { todayISO } from "@/lib/format";
import { computeInvoiceTotals, type PriceMode, type TaxKind } from "@/lib/ph-tax";
import {
  checkRefNoUnique,
  extractNumericSeries,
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
import { downloadBirPdf } from "@/components/BirInvoicePdf";
import { VatWhtTotalsCard } from "@/components/VatWhtTotalsCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

interface InvoiceFormProps {
  invoiceId?: string | undefined;
  fromSoId?: string | undefined;
  onClose: () => void;
  onSaved?: ((id: string) => void) | undefined;
}

interface SoLinePreview {
  source_line_id: string;
  item_id: string;
  item_label: string;
  description: string;
  ordered: number;
  shipped: number;
  invoiced: number;
  remainingToInvoice: number;
  shippedNotInvoiced: number;
  rate: number;
  uom: string;
  class_id: string;
  tax_code: string;
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate || todayISO());
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function InvoiceForm({ invoiceId, fromSoId, onClose, onSaved }: InvoiceFormProps) {
  const { company, companyId } = useCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [pdfOpen, setPdfOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [txnDate, setTxnDate] = useState(todayISO());
  const [refNo, setRefNo] = useState("");
  const [origRefNo, setOrigRefNo] = useState("");
  const [atpWarning, setAtpWarning] = useState<string | null>(null);
  const [priceEntryMode, setPriceEntryMode] = useState<PriceMode>(
    () => ((company as any)?.invoice_price_mode as PriceMode | undefined) ?? "inclusive",
  );
  const [wht1Enabled, setWht1Enabled] = useState(false);
  const [wht1Rate, setWht1Rate] = useState<number>(() => Number((company as any)?.default_wht1_rate ?? 1));
  const [wht2Enabled, setWht2Enabled] = useState(false);
  const [wht2Rate, setWht2Rate] = useState<number>(() => Number((company as any)?.default_wht2_rate ?? 5));
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerTin, setCustomerTin] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [locationId, setLocationId] = useState("");
  const [billingAddress, setBillingAddress] = useState("");
  const [shippingAddress, setShippingAddress] = useState("");
  const [priceTier, setPriceTier] = useState("List Price");
  const [lines, setLines] = useState<TxnFormLine[]>(() => makeInitialLines(5));
  const [shippingTaxCode, setShippingTaxCode] = useState("12% S");
  const [shippingTaxPct, setShippingTaxPct] = useState(12);

  const [termsId, setTermsId] = useState("");
  const [dueDate, setDueDate] = useState(() => addDays(todayISO(), 30));
  const [shipDate, setShipDate] = useState("");
  const [salesRepId, setSalesRepId] = useState("");
  const [depositAmount, setDepositAmount] = useState<number>(0);
  const [depositPct, setDepositPct] = useState<number>(0);
  const [shipMethodId, setShipMethodId] = useState("");
  const [trackingNo, setTrackingNo] = useState("");
  const [channelId, setChannelId] = useState("");
  const [customerPo, setCustomerPo] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [customerMessage, setCustomerMessage] = useState("");
  const [comment, setComment] = useState("");
  const [signature, setSignature] = useState("");
  const [ewtAmount, setEwtAmount] = useState<number>(0);
  const [ewtAtc, setEwtAtc] = useState("");
  const [voided, setVoided] = useState(false);
  const [parentSoId, setParentSoId] = useState<string | null>(fromSoId ?? null);
  const [parentSoRef, setParentSoRef] = useState<string>("");

  // Partial invoice qty picker dialog when creating from SO
  const [qtyDialogOpen, setQtyDialogOpen] = useState(false);
  const [soLinePreviews, setSoLinePreviews] = useState<SoLinePreview[]>([]);
  const [pickedQtys, setPickedQtys] = useState<Record<number, number>>({});

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: lookups } = useQuery({
    queryKey: ["txn-lookups", companyId],
    enabled: !!companyId,
    queryFn: () => fetchTxnLookups(companyId!),
  });

  // Default location to Matina Warehouse & default terms to Net 30
  useEffect(() => {
    if (!lookups || invoiceId || fromSoId) return;
    if (!locationId && lookups.locations.length > 0) {
      const matina = lookups.locations.find((l) => l.name.toLowerCase().includes("matina")) ?? lookups.locations[0];
      if (matina) setLocationId(matina.id);
    }
    if (!termsId && lookups.terms.length > 0) {
      const net30 = lookups.terms.find((t) => t.name === "Net 30" || t.is_default);
      if (net30) setTermsId(net30.id);
    }
  }, [lookups, locationId, termsId, invoiceId, fromSoId]);

  // Load existing invoice or parent SO
  useEffect(() => {
    const loadId = invoiceId || fromSoId;
    if (!loadId || !companyId) return;
    (async () => {
      const { data: txn } = await supabase
        .from("transactions")
        .select("*")
        .eq("id", loadId)
        .maybeSingle();
      if (!txn) return;
      const t = txn as Record<string, any>;
      if (invoiceId) {
        setTxnDate(t["txn_date"] ?? todayISO());
        setRefNo(t["ref_no"] ?? "");
        setOrigRefNo(t["ref_no"] ?? "");
        setVoided(Boolean(t["voided"]));
        setPriceEntryMode((t["price_entry_mode"] as PriceMode | undefined) ?? "exclusive");
        if (Number(t["wht1_rate"] ?? 0) > 0) {
          setWht1Enabled(true);
          setWht1Rate(Number(t["wht1_rate"]));
        }
        if (Number(t["wht2_rate"] ?? 0) > 0) {
          setWht2Enabled(true);
          setWht2Rate(Number(t["wht2_rate"]));
        }
        if (t["parent_txn_id"]) {
          setParentSoId(t["parent_txn_id"]);
          const { data: pso } = await supabase
            .from("transactions")
            .select("ref_no")
            .eq("id", t["parent_txn_id"])
            .maybeSingle();
          if (pso?.ref_no) setParentSoRef(pso.ref_no);
        }
      } else if (fromSoId) {
        setParentSoId(fromSoId);
        setParentSoRef(t["ref_no"] ?? "");
      }

      setCustomerId(t["party_id"] ?? "");
      setCustomerName(t["party_name"] ?? "");
      setCustomerNotes(t["customer_notes"] ?? t["notes"] ?? "");
      setLocationId(t["location_id"] ?? "");
      setBillingAddress(t["billing_address"] ?? t["bill_to"] ?? "");
      setShippingAddress(t["shipping_address"] ?? t["ship_to"] ?? "");
      setPriceTier(t["price_tier"] ?? "List Price");
      setTermsId(t["terms_id"] ?? "");
      setDueDate(t["due_date"] ?? addDays(todayISO(), 30));
      setShipDate(t["ship_date"] ?? "");
      setSalesRepId(t["sales_rep_id"] ?? "");
      setDepositAmount(Number(t["deposit_amount"] ?? 0));
      setDepositPct(Number(t["deposit_pct"] ?? 0));
      setShipMethodId(t["ship_method_id"] ?? "");
      setTrackingNo(t["tracking_no"] ?? "");
      setChannelId(t["channel_id"] ?? "");
      setCustomerPo(t["customer_po"] ?? "");
      setDepartmentId(t["department_id"] ?? "");
      setCustomerMessage(t["customer_message"] ?? "");
      setComment(t["comment"] ?? "");
      setSignature(t["signature"] ?? "");
      setEwtAmount(Number(t["ewt_amount"] ?? 0));
      setEwtAtc(t["ewt_atc"] ?? "");

      const { data: txnLines } = await supabase
        .from("transaction_lines")
        .select("*, item:items(sku, name, uom)")
        .eq("transaction_id", loadId)
        .order("line_no");

      if (txnLines && txnLines.length > 0) {
        if (fromSoId) {
          const previews: SoLinePreview[] = (txnLines as any[]).map((l) => {
            const ordered = Number(l.qty ?? 0);
            const shipped = Number(l.qty_fulfilled ?? l.qty_shipped ?? 0);
            const invoiced = Number(l.qty_invoiced ?? 0);
            const remainingToInvoice = Math.max(0, ordered - invoiced);
            const shippedNotInvoiced = Math.max(0, shipped - invoiced);
            const it = l.item as { sku?: string; name?: string; uom?: string } | null;
            return {
              source_line_id: l.id,
              item_id: l.item_id ?? "",
              item_label: it ? `${it.sku ?? ""} — ${it.name ?? ""}` : l.description ?? "",
              description: l.description ?? it?.name ?? "",
              ordered,
              shipped,
              invoiced,
              remainingToInvoice,
              shippedNotInvoiced,
              rate: Number(l.rate ?? 0),
              uom: l.uom ?? it?.uom ?? "pcs",
              class_id: l.class_id ?? "",
              tax_code: l.tax_code ?? "12% S",
            };
          });
          setSoLinePreviews(previews);
          const hasShippedUninvoiced = previews.some((p) => p.shippedNotInvoiced > 0);
          const initialPicked: Record<number, number> = {};
          previews.forEach((p, idx) => {
            initialPicked[idx] = hasShippedUninvoiced ? p.shippedNotInvoiced : p.remainingToInvoice;
          });
          setPickedQtys(initialPicked);
          setLines(
            previews.map((p, idx) => {
              const q = initialPicked[idx] ?? 0;
              return {
                key: `so-inv-${idx}-${p.source_line_id}`,
                item_id: p.item_id,
                item_label: p.item_label,
                description: p.description,
                qty: q,
                rate: p.rate,
                amount: Math.round((q * p.rate + Number.EPSILON) * 100) / 100,
                uom: p.uom,
                class_id: p.class_id,
                tax_code: p.tax_code,
                source_line_id: p.source_line_id,
              };
            }),
          );
          setQtyDialogOpen(true);
        } else {
          setLines(
            (txnLines as any[]).map((l, idx) => {
              const it = l.item as { sku?: string; name?: string; uom?: string } | null;
              return {
                key: `loaded-${idx}-${l.id}`,
                id: invoiceId ? l.id : undefined,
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
      }
    })();
  }, [invoiceId, fromSoId, companyId]);

  const applyPickedQtys = (mode: "picked" | "all_remaining") => {
    const nextLines: TxnFormLine[] = soLinePreviews
      .map((p, idx) => {
        const q = mode === "all_remaining" ? p.remainingToInvoice : (pickedQtys[idx] ?? 0);
        return {
          key: `so-inv-${idx}-${p.source_line_id}`,
          item_id: p.item_id,
          item_label: p.item_label,
          description: p.description,
          qty: q,
          rate: p.rate,
          amount: Math.round((q * p.rate + Number.EPSILON) * 100) / 100,
          uom: p.uom,
          class_id: p.class_id,
          tax_code: p.tax_code,
          source_line_id: p.source_line_id,
        };
      })
      .filter((l) => l.qty > 0);
    setLines(nextLines.length > 0 ? nextLines : makeInitialLines(1));
    setQtyDialogOpen(false);
    setDirty(true);
  };

  const handleCustomerChange = (id: string, c?: CustomerOption) => {
    setCustomerId(id);
    setDirty(true);
    setErrors((prev) => ({ ...prev, customer: "" }));
    if (c) {
      setCustomerName(c.name);
      setCustomerTin(c.tin ?? "");
      const addr = c.registered_address ?? "";
      setBillingAddress(addr);
      setShippingAddress(addr);
      if (c.default_atc) setEwtAtc(c.default_atc);
      if (c.terms && lookups?.terms) {
        const matchedTerm = lookups.terms.find(
          (t) => t.name.toLowerCase() === c.terms?.toLowerCase(),
        );
        if (matchedTerm) {
          setTermsId(matchedTerm.id);
          if (typeof matchedTerm.days === "number") {
            setDueDate(addDays(txnDate, matchedTerm.days));
          }
        }
      }
    } else if (!id) {
      setCustomerName("");
      setCustomerTin("");
    }
  };

  const handleTermsChange = (id: string) => {
    setTermsId(id);
    setDirty(true);
    const t = lookups?.terms.find((x) => x.id === id);
    if (t && typeof t.days === "number") {
      setDueDate(addDays(txnDate, t.days));
    }
  };

  const allowBothWht = Boolean((company as any)?.allow_both_wht);

  const totals = useMemo(() => {
    const validLines = lines.filter((l) => l.item_id && l.qty > 0);
    return computeInvoiceTotals(
      validLines.map((l) => {
        const tc = TAX_CODE_OPTIONS.find((o) => o.code === l.tax_code) ?? TAX_CODE_OPTIONS[0]!;
        return {
          qty: l.qty,
          rate: l.rate,
          kind: tc.kind as TaxKind,
          taxRate: tc.rate,
        };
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
        depositOrPaid: depositPct > 0 ? 0 : depositAmount,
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
    depositPct,
    depositAmount,
  ]);

  const taxResult = totals.taxResult;
  const wht1Amount = totals.wht1Amount;
  const wht2Amount = totals.wht2Amount;
  const effectiveEwt = wht1Enabled || wht2Enabled ? totals.totalWht : ewtAmount;

  const computedDeposit =
    depositPct > 0
      ? Math.round(((totals.totalAmountDue * depositPct) / 100 + Number.EPSILON) * 100) / 100
      : depositAmount;
  const balance =
    wht1Enabled || wht2Enabled
      ? Math.max(0, Math.round((totals.totalAmountDue - computedDeposit + Number.EPSILON) * 100) / 100)
      : Math.max(
          0,
          Math.round((totals.totalAmountDue - computedDeposit - effectiveEwt + Number.EPSILON) * 100) / 100,
        );

  const validateRefField = async (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      setErrors((p) => ({ ...p, refNo: "Invoice reference # is required" }));
      setAtpWarning(null);
      return false;
    }
    if (trimmed.length > 30) {
      setErrors((p) => ({ ...p, refNo: "Maximum 30 characters" }));
      return false;
    }
    if (company?.invoice_series_start != null && company?.invoice_series_end != null) {
      const numPart = extractNumericSeries(trimmed);
      if (numPart !== null && (numPart < company.invoice_series_start || numPart > company.invoice_series_end)) {
        setAtpWarning(`Outside ATP series (${company.invoice_series_start}–${company.invoice_series_end})`);
      } else {
        setAtpWarning(null);
      }
    }
    if (companyId) {
      const unique = await checkRefNoUnique(companyId, "invoice", trimmed, invoiceId);
      if (!unique) {
        setErrors((p) => ({
          ...p,
          refNo: `Invoice reference # ${trimmed} is already used. Enter a different number.`,
        }));
        return false;
      }
    }
    setErrors((p) => {
      const next = { ...p };
      delete next["refNo"];
      return next;
    });
    return true;
  };

  const handleSave = async (closeAfter: boolean) => {
    if (!companyId) return;
    const trimmedRef = refNo.trim();
    const nextErrors: Record<string, string> = {};
    if (!trimmedRef) nextErrors["refNo"] = "Invoice reference # is required";
    else if (trimmedRef.length > 30) nextErrors["refNo"] = "Maximum 30 characters";
    if (!customerId) nextErrors["customer"] = "Customer is required";
    const validLines = lines.filter((l) => l.item_id && l.qty > 0);
    if (validLines.length === 0) nextErrors["lines"] = "At least one line with item and qty > 0 is required";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      toast.error(Object.values(nextErrors)[0]);
      return;
    }

    const isUnique = await checkRefNoUnique(companyId, "invoice", trimmedRef, invoiceId);
    if (!isUnique) {
      const msg = `Invoice reference # ${trimmedRef} is already used. Enter a different number.`;
      setErrors((p) => ({ ...p, refNo: msg }));
      toast.error(msg);
      return;
    }

    setSaving(true);
    try {
      const finalRef = trimmedRef;
      const birSeries = extractNumericSeries(finalRef);

      const termName = lookups?.terms.find((t) => t.id === termsId)?.name ?? null;
      const repName = lookups?.salesReps.find((r) => r.id === salesRepId)?.name ?? null;

      const payload: Record<string, unknown> = {
        company_id: companyId,
        type: "invoice",
        ref_no: finalRef,
        ...(birSeries ? { bir_series_no: birSeries } : {}),
        txn_date: txnDate,
        due_date: dueDate || null,
        party_type: "customer",
        party_id: customerId,
        party_name: customerName,
        location_id: locationId || null,
        parent_txn_id: parentSoId || null,
        status: balance <= 0 ? "paid" : "open",
        qb_sync_status: "pending",
        vatable_sales: totals.vatableSales,
        vat_exempt_sales: totals.vatExemptSales,
        zero_rated_sales: totals.zeroRatedSales,
        vat_amount: totals.lessVat,
        total: totals.totalSalesVatInclusive,
        amount_due: balance,
        balance,
        price_entry_mode: priceEntryMode,
        bill_to: billingAddress,
        ship_to: shippingAddress,
        billing_address: billingAddress,
        shipping_address: shippingAddress,
        terms: termName,
        sales_rep: repName,
        price_tier: priceTier,
        customer_notes: customerNotes,
        notes: customerNotes || comment || null,
        terms_id: termsId && termsId.length > 20 ? termsId : null,
        sales_rep_id: salesRepId && salesRepId.length > 20 ? salesRepId : null,
        ship_method_id: shipMethodId && shipMethodId.length > 20 ? shipMethodId : null,
        channel_id: channelId && channelId.length > 20 ? channelId : null,
        department_id: departmentId && departmentId.length > 20 ? departmentId : null,
        ship_date: shipDate || null,
        tracking_no: trackingNo || null,
        customer_po: customerPo || null,
        deposit_amount: computedDeposit,
        deposit_pct: depositPct,
        customer_message: customerMessage || null,
        comment: comment || null,
        signature: signature || null,
        ewt_amount: effectiveEwt,
        ewt_atc: ewtAtc || null,
        wht1_rate: wht1Enabled ? wht1Rate : 0,
        wht1_amount: wht1Amount,
        wht2_rate: wht2Enabled ? wht2Rate : 0,
        wht2_amount: wht2Amount,
        shipping_tax_code: shippingTaxCode,
        shipping_tax_pct: shippingTaxPct,
      };

      let savedId = invoiceId;
      if (invoiceId) {
        let upd = await supabase.from("transactions").update(payload as any).eq("id", invoiceId);
        if (upd.error && /wht[12]_|price_entry_mode/i.test(upd.error.message)) {
          const fb = { ...payload };
          delete fb["wht1_rate"]; delete fb["wht1_amount"]; delete fb["wht2_rate"]; delete fb["wht2_amount"]; delete fb["price_entry_mode"];
          upd = await supabase.from("transactions").update(fb as any).eq("id", invoiceId);
        }
        if (upd.error) throw upd.error;
        await supabase.from("transaction_lines").delete().eq("transaction_id", invoiceId);
      } else {
        let ins = await supabase.from("transactions").insert(payload as any).select("id").single();
        if (ins.error && /wht[12]_|price_entry_mode/i.test(ins.error.message)) {
          const fb = { ...payload };
          delete fb["wht1_rate"]; delete fb["wht1_amount"]; delete fb["wht2_rate"]; delete fb["wht2_amount"]; delete fb["price_entry_mode"];
          ins = await supabase.from("transactions").insert(fb as any).select("id").single();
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
        source_line_id: l.source_line_id ?? null,
        vat_amount: taxResult.lines[idx]?.vat ?? 0,
      }));
      const { error: lineErr } = await supabase.from("transaction_lines").insert(lineRows as any);
      if (lineErr) throw lineErr;

      // Update parent SO qty_invoiced and status
      if (parentSoId) {
        const { data: soLines } = await supabase
          .from("transaction_lines")
          .select("id, item_id, qty, qty_fulfilled, qty_invoiced")
          .eq("transaction_id", parentSoId);

        const updatedLineMap = new Map<string, number>();
        for (const l of validLines) {
          const match = (soLines as any[])?.find(
            (sl) => (l.source_line_id && sl.id === l.source_line_id) || sl.item_id === l.item_id,
          );
          if (match) {
            const newInvoiced = Number(match.qty_invoiced ?? 0) + l.qty;
            updatedLineMap.set(match.id, newInvoiced);
            await supabase
              .from("transaction_lines")
              .update({ qty_invoiced: newInvoiced } as any)
              .eq("id", match.id);
          }
        }

        if (soLines && soLines.length > 0) {
          const allInvoiced = (soLines as any[]).every((sl) => {
            const inv = updatedLineMap.get(sl.id) ?? Number(sl.qty_invoiced ?? 0);
            return inv >= Number(sl.qty ?? 0);
          });
          const allShipped = (soLines as any[]).every(
            (sl) => Number(sl.qty_fulfilled ?? 0) >= Number(sl.qty ?? 0),
          );
          const anyInvoiced = (soLines as any[]).some((sl) => {
            const inv = updatedLineMap.get(sl.id) ?? Number(sl.qty_invoiced ?? 0);
            return inv > 0;
          });
          const nextSoStatus =
            allInvoiced && allShipped
              ? "closed"
              : anyInvoiced
                ? "partially_invoiced"
                : undefined;
          if (nextSoStatus) {
            await supabase
              .from("transactions")
              .update({ status: nextSoStatus } as any)
              .eq("id", parentSoId);
          }
        }
        await qc.invalidateQueries({ queryKey: ["sales_orders"] });
        await qc.invalidateQueries({ queryKey: ["so_detail", parentSoId] });
        await qc.invalidateQueries({ queryKey: ["so_related", parentSoId] });
      }

      await writeAuditLog(companyId, invoiceId ? "update" : "create", "invoice", savedId!, {
        ref_no: finalRef,
        parent_so_id: parentSoId,
        ...(invoiceId && origRefNo && origRefNo !== finalRef
          ? { diff: { ref_no: { before: origRefNo, after: finalRef } } }
          : {}),
      });
      await qc.invalidateQueries({ queryKey: ["invoices"] });
      toast.success(`Invoice ${finalRef} saved`);
      setRefNo(finalRef);
      setOrigRefNo(finalRef);
      setDirty(false);
      if (closeAfter) onClose();
      else onSaved?.(savedId!);
    } catch (e: any) {
      const msg = mapTxnSaveError(e, "Invoice", trimmedRef);
      if (msg.includes("already used")) setErrors((p) => ({ ...p, refNo: msg }));
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handlePrint = () => {
    if (!company) return;
    void downloadBirPdf(company, {
      documentTitle: "SALES INVOICE",
      refNo,
      birSeriesNo: null,
      txnDate,
      terms: lookups?.terms.find((t) => t.id === termsId)?.name ?? null,
      poReference: customerPo || null,
      buyerName: customerName,
      buyerTin: customerTin,
      buyerAddress: billingAddress,
      vatableSales: taxResult.vatableSales,
      vatExemptSales: taxResult.vatExemptSales,
      zeroRatedSales: taxResult.zeroRatedSales,
      vatAmount: taxResult.vatAmount,
      discountAmount: 0,
      ewtAtc: ewtAtc || null,
      ewtAmount,
      total: taxResult.totalAmountDue,
      amountDue: balance,
      voided,
      notes: customerNotes || comment || null,
      lines: lines
        .filter((l) => l.item_id && l.qty > 0)
        .map((l) => ({
          description: l.description,
          qty: l.qty,
          uom: l.uom,
          rate: l.rate,
          amount: l.amount,
        })),
    });
  };

  return (
    <>
      <TransactionForm
        title={
          voided
            ? `Invoice ${refNo} (Voided)`
            : refNo.trim()
              ? `Invoice | ${refNo}`
              : parentSoRef
                ? `Invoice | from ${parentSoRef}`
                : "Invoice"
        }
        mode="invoice"
        readOnly={voided}
        dirty={dirty}
        saving={saving}
        locationId={locationId || undefined}
        onClose={onClose}
        onSave={handleSave}
        onPrint={invoiceId ? () => setPdfOpen(true) : handlePrint}
        moreActions={
          invoiceId
            ? [
                { label: "Create PDF", onClick: () => setPdfOpen(true) },
                {
                  label: "Email",
                  onClick: async () => {
                    if (!companyId) return;
                    await writeAuditLog(companyId, "emailed", "invoice", invoiceId, { ref_no: refNo });
                    toast.success(`Email prepared for ${refNo}`);
                  },
                },
                {
                  label: "Create return item",
                  separatorBefore: true,
                  disabled: voided,
                  onClick: () =>
                    void navigate({ to: "/returns/new", search: { fromInvoice: invoiceId, fromSalesReceipt: undefined } }),
                },
                {
                  label: "Show transaction history",
                  separatorBefore: true,
                  onClick: () => setHistoryOpen(true),
                },
              ]
            : undefined
        }
        headerActions={
          parentSoId ? (
            <Link
              to="/sales-orders"
              search={{ id: parentSoId, isNew: false, template: undefined }}
              className="rounded-[6px] border px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-muted"
            >
              SO: {parentSoRef || "View order"}
            </Link>
          ) : undefined
        }
        billingAddress={billingAddress}
        onBillingAddressChange={(v) => {
          setBillingAddress(v);
          setDirty(true);
        }}
        shippingAddress={shippingAddress}
        onShippingAddressChange={(v) => {
          setShippingAddress(v);
          setDirty(true);
        }}
        onSameAsBilling={() => {
          setShippingAddress(billingAddress);
          setDirty(true);
        }}
        priceTier={priceTier}
        onPriceTierChange={(t) => {
          setPriceTier(t);
          setDirty(true);
        }}
        onApplyPriceTier={() => toast.info(`Applied ${priceTier} pricing`)}
        lines={lines}
        onLinesChange={(next) => {
          setLines(next);
          setDirty(true);
        }}
        classes={lookups?.classes ?? []}
        taxResult={taxResult}
        shippingTaxCode={shippingTaxCode}
        onShippingTaxCodeChange={setShippingTaxCode}
        shippingTaxPct={shippingTaxPct}
        onShippingTaxPctChange={setShippingTaxPct}
        ewtAmount={effectiveEwt}
        depositAmount={computedDeposit}
        balance={balance}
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
            depositAmount={computedDeposit}
            readOnly={voided}
          />
        }
        topFields={
          <div className="grid gap-4 md:grid-cols-5">
            <FloatingField label="Date" required>
              <Input
                type="date"
                value={txnDate}
                disabled={voided}
                onChange={(e) => {
                  setTxnDate(e.target.value);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Invoice reference #" required error={errors["refNo"]}>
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
                onBlur={(e) => void validateRefField(e.target.value)}
              />
              {atpWarning && !errors["refNo"] && (
                <span className="text-[11px] text-amber-700">{atpWarning}</span>
              )}
            </FloatingField>
            <FloatingField label="Customer" required error={errors["customer"]}>
              <CustomerSelect
                value={customerId}
                selectedLabel={customerName || undefined}
                disabled={voided}
                onChange={handleCustomerChange}
              />
            </FloatingField>
            <FloatingField label="Location">
              <SearchableSelect
                value={locationId}
                options={lookups?.locations ?? []}
                disabled={voided}
                placeholder="Select location..."
                searchPlaceholder="Search location..."
                onChange={(val) => {
                  setLocationId(val);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Customer notes">
              <Input
                value={customerNotes}
                disabled={voided}
                onChange={(e) => {
                  setCustomerNotes(e.target.value);
                  setDirty(true);
                }}
                placeholder="Internal notes..."
              />
            </FloatingField>
          </div>
        }
        bottomFields={
          <div className="grid gap-4 md:grid-cols-3">
            <FloatingField label="Terms">
              <SearchableSelect
                value={termsId}
                options={lookups?.terms ?? []}
                disabled={voided}
                clearable={false}
                placeholder="Select terms..."
                searchPlaceholder="Search terms..."
                onChange={handleTermsChange}
              />
            </FloatingField>
            <FloatingField label="Due date">
              <Input
                type="date"
                value={dueDate}
                disabled={voided}
                onChange={(e) => {
                  setDueDate(e.target.value);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Ship date">
              <Input
                type="date"
                value={shipDate}
                disabled={voided}
                onChange={(e) => {
                  setShipDate(e.target.value);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Sales rep">
              <SearchableSelect
                value={salesRepId}
                options={lookups?.salesReps ?? []}
                disabled={voided}
                placeholder="Select sales rep..."
                searchPlaceholder="Search sales rep..."
                onChange={(val) => {
                  setSalesRepId(val);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Deposit amount (₱)">
              <Input
                type="number"
                min="0"
                step="any"
                value={depositAmount || ""}
                disabled={voided || depositPct > 0}
                onChange={(e) => {
                  setDepositAmount(parseFloat(e.target.value) || 0);
                  setDepositPct(0);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Deposit %">
              <Input
                type="number"
                min="0"
                max="100"
                step="any"
                value={depositPct || ""}
                disabled={voided || depositAmount > 0}
                onChange={(e) => {
                  setDepositPct(parseFloat(e.target.value) || 0);
                  setDepositAmount(0);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Ship method">
              <SearchableSelect
                value={shipMethodId}
                options={lookups?.shipMethods ?? []}
                disabled={voided}
                placeholder="Select ship method..."
                searchPlaceholder="Search ship method..."
                onChange={(val) => {
                  setShipMethodId(val);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Tracking number">
              <Input
                value={trackingNo}
                disabled={voided}
                onChange={(e) => {
                  setTrackingNo(e.target.value);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Channel">
              <SearchableSelect
                value={channelId}
                options={lookups?.channels ?? []}
                disabled={voided}
                placeholder="Select channel..."
                searchPlaceholder="Search channel..."
                onChange={(val) => {
                  setChannelId(val);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Customer PO">
              <Input
                value={customerPo}
                disabled={voided}
                onChange={(e) => {
                  setCustomerPo(e.target.value);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Department">
              <SearchableSelect
                value={departmentId}
                options={lookups?.departments ?? []}
                disabled={voided}
                placeholder="Select department..."
                searchPlaceholder="Search department..."
                onChange={(val) => {
                  setDepartmentId(val);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <FloatingField label="Creditable Income Tax Withheld (EWT)">
              <Input
                type="number"
                min="0"
                step="any"
                value={effectiveEwt || ""}
                disabled={voided || wht1Enabled || wht2Enabled}
                onChange={(e) => {
                  setEwtAmount(parseFloat(e.target.value) || 0);
                  setDirty(true);
                }}
              />
            </FloatingField>
            <div className="md:col-span-3">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[12px] font-medium text-primary">Customer message</span>
                {!voided && (lookups?.messages ?? []).length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs text-primary"
                    onClick={() => {
                      const msg = lookups?.messages[0]?.body ?? "Thank you for your business!";
                      setCustomerMessage((prev) => (prev ? `${prev}\n${msg}` : msg));
                      setDirty(true);
                    }}
                  >
                    Predefined messages
                  </Button>
                )}
              </div>
              <Textarea
                rows={2}
                value={customerMessage}
                disabled={voided}
                onChange={(e) => {
                  setCustomerMessage(e.target.value);
                  setDirty(true);
                }}
              />
            </div>
            <div className="md:col-span-2">
              <FloatingField label="Comment">
                <Textarea
                  rows={2}
                  value={comment}
                  disabled={voided}
                  onChange={(e) => {
                    setComment(e.target.value);
                    setDirty(true);
                  }}
                />
              </FloatingField>
            </div>
            <div className="flex items-end">
              {signature ? (
                <div className="text-xs text-muted-foreground">Signed: {signature}</div>
              ) : (
                <button
                  type="button"
                  className="text-xs text-primary hover:underline"
                  onClick={() => {
                    const sig = window.prompt("Enter signature name:");
                    if (sig) {
                      setSignature(sig);
                      setDirty(true);
                    }
                  }}
                >
                  No signature (add signature)
                </button>
              )}
            </div>
          </div>
        }
      />

      {/* Partial quantity picker when invoicing from Sales Order */}
      <Dialog open={qtyDialogOpen} onOpenChange={setQtyDialogOpen}>
        <DialogContent className="max-w-2xl rounded-[10px]">
          <DialogHeader>
            <DialogTitle>Select quantities to invoice ({parentSoRef || "Sales Order"})</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="max-h-72 overflow-y-auto rounded-[6px] border">
              <table className="w-full text-xs">
                <thead className="border-b bg-muted/40 text-left">
                  <tr>
                    <th className="px-2 py-2">Item</th>
                    <th className="px-2 py-2 text-right">Ordered</th>
                    <th className="px-2 py-2 text-right">Shipped</th>
                    <th className="px-2 py-2 text-right">Invoiced</th>
                    <th className="px-2 py-2 text-right">Remaining</th>
                    <th className="w-24 px-2 py-2 text-right">Invoice qty</th>
                  </tr>
                </thead>
                <tbody>
                  {soLinePreviews.map((p, idx) => (
                    <tr key={p.source_line_id} className="border-b last:border-b-0">
                      <td className="px-2 py-1.5 font-medium">{p.item_label || p.description}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{p.ordered}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{p.shipped}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{p.invoiced}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{p.remainingToInvoice}</td>
                      <td className="px-2 py-1.5 text-right">
                        <Input
                          type="number"
                          step="any"
                          min="0"
                          max={p.remainingToInvoice}
                          className="h-7 text-right text-xs"
                          value={pickedQtys[idx] ?? 0}
                          onChange={(e) =>
                            setPickedQtys((prev) => ({
                              ...prev,
                              [idx]: Math.max(0, Math.min(p.remainingToInvoice, parseFloat(e.target.value) || 0)),
                            }))
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => applyPickedQtys("all_remaining")}>
                All remaining
              </Button>
              <Button type="button" size="sm" onClick={() => applyPickedQtys("picked")}>
                Use selected quantities
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {invoiceId && (
        <>
          <CreatePdfDialog open={pdfOpen} onOpenChange={setPdfOpen} docType="invoice" txnIds={[invoiceId]} />
          <TransactionHistorySheet txnId={historyOpen ? invoiceId : null} refNo={refNo} onClose={() => setHistoryOpen(false)} />
        </>
      )}
    </>
  );
}
