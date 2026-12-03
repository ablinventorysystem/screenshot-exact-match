import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, Pencil, Printer, ZoomIn, ZoomOut } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { mergeDocxTemplate, type DocxMergeData } from "@/lib/docx-templates";
import {
  fetchLayoutRenderDataForTxn,
  PrintLayoutJsonSchema,
  type LayoutRenderData,
  type PrintLayoutRecord,
} from "@/lib/print-layouts";
import { writeAuditLog } from "@/lib/txn-lookups";
import { downloadBirPdf } from "@/components/BirInvoicePdf";
import { LayoutPrintRenderer } from "@/components/LayoutPrintRenderer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface FormTemplateRecord {
  id: string;
  name: string;
  doc_type: "invoice" | "sales_receipt" | "purchase_order";
  file_path: string;
  file_name: string;
  is_default: boolean;
}

const DOC_TYPE_LABELS: Record<string, string> = {
  invoice: "Invoice",
  sales_receipt: "Sales receipt",
  purchase_order: "Purchase order",
};

const TEMPLATE_BUFFER_CACHE = new Map<string, ArrayBuffer>();

async function loadTemplateBuffer(filePath: string): Promise<ArrayBuffer> {
  const cached = TEMPLATE_BUFFER_CACHE.get(filePath);
  if (cached) return cached;
  const { data, error } = await supabase.storage.from("backups").download(filePath);
  if (error || !data) throw new Error(error?.message ?? "Failed to download template");
  const buf = await data.arrayBuffer();
  TEMPLATE_BUFFER_CACHE.set(filePath, buf);
  return buf;
}

export function pickTemplateForTransaction(
  templates: FormTemplateRecord[],
  docType: "invoice" | "sales_receipt" | "purchase_order",
  terms?: string | null,
): FormTemplateRecord | null {
  const normTerms = (terms ?? "").trim().toLowerCase();
  const isCashTerms = normTerms === "cod" || normTerms === "due on receipt";

  if (docType === "invoice") {
    if (isCashTerms) {
      const cashTpl = templates.find((t) => /cash\s*invoice/i.test(t.name));
      if (cashTpl) return cashTpl;
    }
    const inv = templates.filter((t) => t.doc_type === "invoice");
    return inv.find((t) => t.is_default) ?? inv[0] ?? null;
  }

  if (docType === "sales_receipt") {
    const sr = templates.filter((t) => t.doc_type === "sales_receipt");
    if (sr.length > 0) return sr.find((t) => t.is_default) ?? sr[0]!;
    const cashTpl = templates.find((t) => /cash\s*invoice/i.test(t.name));
    if (cashTpl) return cashTpl;
    const inv = templates.filter((t) => t.doc_type === "invoice");
    return inv.find((t) => t.is_default) ?? inv[0] ?? null;
  }

  const po = templates.filter((t) => t.doc_type === "purchase_order");
  return po.find((t) => t.is_default) ?? po[0] ?? null;
}

async function fetchMergeDataForTxn(
  txnId: string,
  docType: "invoice" | "sales_receipt" | "purchase_order",
  company: { name: string; tin: string | null; branch_code: string; vat_registered: boolean; percentage_tax_rate: number },
): Promise<{ data: DocxMergeData; rawTxn: Record<string, any>; terms: string | null }> {
  const { data: txn, error } = await supabase.from("transactions").select("*").eq("id", txnId).single();
  if (error || !txn) throw new Error(error?.message ?? "Transaction not found");
  const t = txn as Record<string, any>;

  const { data: txnLines } = await supabase
    .from("transaction_lines")
    .select("*, item:items(sku, name, uom)")
    .eq("transaction_id", txnId)
    .order("line_no");

  let partyTin: string | null = null;
  let partyAddress = t["billing_address"] ?? t["bill_to"] ?? "";
  if (t["party_id"]) {
    const table = docType === "purchase_order" ? "vendors" : "customers";
    const { data: party } = await supabase
      .from(table)
      .select("tin, registered_address, terms")
      .eq("id", t["party_id"])
      .maybeSingle();
    if (party) {
      partyTin = party.tin ?? null;
      if (!partyAddress) partyAddress = party.registered_address ?? "";
    }
  }

  let termsLabel: string | null = t["terms"] ?? null;
  if (!termsLabel && t["terms_id"]) {
    const { data: trm } = await (supabase.from("terms" as any) as any).select("name").eq("id", t["terms_id"]).maybeSingle();
    if (trm?.name) termsLabel = trm.name;
  }

  let salesRepLabel: string | null = t["sales_rep"] ?? null;
  if (!salesRepLabel && t["sales_rep_id"]) {
    const { data: rep } = await (supabase.from("sales_reps" as any) as any).select("name").eq("id", t["sales_rep_id"]).maybeSingle();
    if (rep?.name) salesRepLabel = rep.name;
  }

  const lines = (txnLines ?? []).map((l: any, idx: number) => {
    const it = l.item as { sku?: string; name?: string; uom?: string } | null;
    return {
      lineNo: l.line_no ?? idx + 1,
      name: it?.name ?? l.description ?? "",
      sku: it?.sku ?? "",
      description: l.description ?? it?.name ?? "",
      partNo: l.part_no ?? "",
      qty: Number(l.qty ?? 0),
      uom: l.uom ?? it?.uom ?? "pcs",
      rate: Number(l.rate ?? 0),
      amount: Number(l.amount ?? 0),
      taxCode: l.tax_code ?? "",
    };
  });

  const vatAmt = Number(t["vat_amount"] ?? 0);
  const total = Number(t["total"] ?? 0);
  const subtotal =
    Number(t["vatable_sales"] ?? 0) +
    Number(t["vat_exempt_sales"] ?? 0) +
    Number(t["zero_rated_sales"] ?? 0) ||
    Math.max(0, total - vatAmt);

  const title =
    docType === "purchase_order"
      ? "Purchase Order"
      : docType === "sales_receipt"
        ? "Sales Receipt"
        : "Sales Invoice";

  return {
    terms: termsLabel,
    rawTxn: t,
    data: {
      title,
      companyName: company.name,
      companyAddress: "",
      companyTin: company.tin ?? "",
      refNo: t["ref_no"] ?? "",
      txnDate: t["txn_date"] ?? "",
      dueDate: t["due_date"] ?? null,
      partyName: t["party_name"] ?? "",
      billTo: partyAddress,
      shipTo: t["shipping_address"] ?? t["ship_to"] ?? partyAddress,
      partyTin,
      terms: termsLabel,
      salesRep: salesRepLabel,
      customerPo: t["customer_po"] ?? t["po_reference"] ?? null,
      subtotal,
      taxAmount: vatAmt,
      ewtAmount: Number(t["ewt_amount"] ?? 0),
      wht1Rate: Number(t["wht1_rate"] ?? 0),
      wht1Amount: Number(t["wht1_amount"] ?? 0),
      wht2Rate: Number(t["wht2_rate"] ?? 0),
      wht2Amount: Number(t["wht2_amount"] ?? 0),
      totalAmountDue: Math.max(0, total - (Number(t["wht1_amount"] ?? 0) + Number(t["wht2_amount"] ?? 0) || Number(t["ewt_amount"] ?? 0))),
      total,
      balance: Number(t["balance"] ?? t["amount_due"] ?? total),
      comment: t["comment"] ?? t["notes"] ?? null,
      vendorMessage: t["vendor_notes"] ?? t["customer_message"] ?? t["notes"] ?? null,
      footer: `${company.name}${company.tin ? ` · TIN ${company.tin}` : ""}`,
      lines,
    },
  };
}

export function CreatePdfDialog({
  open,
  onOpenChange,
  docType,
  txnIds,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  docType: "invoice" | "sales_receipt" | "purchase_order";
  txnIds: string[];
}) {
  const { company, companyId } = useCompany();
  const navigate = useNavigate();
  const prefKey = `abl.pdf.tpl.${companyId ?? "none"}.${docType}`;

  const [selectedChoice, setSelectedChoice] = useState<string>("");
  const [zoom, setZoom] = useState<number>(0.85);
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [mergedBuffers, setMergedBuffers] = useState<{ refNo: string; buf: ArrayBuffer }[]>([]);
  const [layoutDatasets, setLayoutDatasets] = useState<LayoutRenderData[]>([]);

  const previewRef = useRef<HTMLDivElement>(null);
  const printHostRef = useRef<HTMLDivElement>(null);

  const templatesQ = useQuery({
    queryKey: ["form-templates-all", companyId],
    enabled: open && !!companyId,
    staleTime: 60 * 1000,
    queryFn: async () => {
      try {
        const { data, error } = await (supabase.from("form_templates" as any) as any)
          .select("id, name, doc_type, file_path, file_name, is_default")
          .eq("company_id", companyId)
          .order("name");
        if (error) return [] as FormTemplateRecord[];
        return (data ?? []) as FormTemplateRecord[];
      } catch {
        return [] as FormTemplateRecord[];
      }
    },
  });

  const layoutsQ = useQuery({
    queryKey: ["print-layouts", companyId],
    enabled: open && !!companyId,
    staleTime: 60 * 1000,
    queryFn: async () => {
      try {
        const { data, error } = await (supabase.from("print_layouts" as any) as any)
          .select("*")
          .eq("company_id", companyId)
          .eq("active", true)
          .order("name");
        if (error) return [] as PrintLayoutRecord[];
        return (data ?? []) as PrintLayoutRecord[];
      } catch {
        return [] as PrintLayoutRecord[];
      }
    },
  });

  const firstTxnTermsQ = useQuery({
    queryKey: ["pdf-first-txn-terms", txnIds[0]],
    enabled: open && txnIds.length > 0,
    queryFn: async () => {
      const { data } = await (supabase.from("transactions") as any)
        .select("terms, terms_id")
        .eq("id", txnIds[0]!)
        .maybeSingle();
      if (!data) return null;
      if (data.terms) return data.terms as string;
      if (data.terms_id) {
        const { data: trm } = await (supabase.from("terms" as any) as any).select("name").eq("id", data.terms_id).maybeSingle();
        return (trm?.name as string | undefined) ?? null;
      }
      return null;
    },
  });

  const wordTemplates = templatesQ.data ?? [];
  const designerLayouts = layoutsQ.data ?? [];

  const autoChoice = useMemo(() => {
    const typeLayouts = designerLayouts.filter((l) => l.doc_type === docType);
    const defLayout = typeLayouts.find((l) => l.is_default) ?? typeLayouts[0];
    if (defLayout) return `designer:${defLayout.id}`;
    const wordPick = pickTemplateForTransaction(wordTemplates, docType, firstTxnTermsQ.data);
    if (wordPick) return `word:${wordPick.id}`;
    return "builtin:default";
  }, [designerLayouts, wordTemplates, docType, firstTxnTermsQ.data]);

  useEffect(() => {
    if (!open) {
      setMergedBuffers([]);
      setLayoutDatasets([]);
      setRenderError(null);
      return;
    }
    const saved = localStorage.getItem(prefKey);
    if (saved) {
      const [kind, id] = saved.split(":");
      const exists =
        (kind === "designer" && designerLayouts.some((l) => l.id === id)) ||
        (kind === "word" && wordTemplates.some((w) => w.id === id)) ||
        kind === "builtin";
      if (exists) {
        setSelectedChoice(saved);
        return;
      }
    }
    setSelectedChoice(autoChoice);
  }, [open, autoChoice, prefKey, designerLayouts, wordTemplates]);

  const handleChoiceChange = (val: string) => {
    setSelectedChoice(val);
    try {
      localStorage.setItem(prefKey, val);
    } catch {
      // ignore
    }
  };

  const [choiceKind, choiceId] = selectedChoice.split(":");
  const activeLayout = useMemo(
    () => (choiceKind === "designer" ? designerLayouts.find((l) => l.id === choiceId) ?? null : null),
    [choiceKind, choiceId, designerLayouts],
  );
  const activeWord = useMemo(
    () => (choiceKind === "word" ? wordTemplates.find((w) => w.id === choiceId) ?? null : null),
    [choiceKind, choiceId, wordTemplates],
  );

  // Render Designer Layout datasets
  useEffect(() => {
    if (!open || !company || !companyId || !activeLayout || txnIds.length === 0) return;
    let cancelled = false;
    (async () => {
      setRendering(true);
      setRenderError(null);
      try {
        const list: LayoutRenderData[] = [];
        for (const id of txnIds) {
          list.push(await fetchLayoutRenderDataForTxn(id, docType, company));
        }
        if (!cancelled) setLayoutDatasets(list);
      } catch (err: any) {
        if (!cancelled) setRenderError(err?.message ?? "Failed to load transaction data");
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, activeLayout, txnIds, company, companyId, docType]);

  // Render Word Template
  useEffect(() => {
    if (!open || !company || !companyId || !activeWord || txnIds.length === 0) return;
    let cancelled = false;
    (async () => {
      setRendering(true);
      setRenderError(null);
      try {
        const rawTemplateBuf = await loadTemplateBuffer(activeWord.file_path);
        const results: { refNo: string; buf: ArrayBuffer }[] = [];
        for (const id of txnIds) {
          const { data } = await fetchMergeDataForTxn(id, docType, company);
          const merged = await mergeDocxTemplate(rawTemplateBuf, data);
          results.push({ refNo: data.refNo, buf: merged });
          await writeAuditLog(companyId, "pdf_generated", docType, id, {
            template_name: activeWord.name,
            message: `PDF generated using template ${activeWord.name}`,
          });
        }
        if (cancelled) return;
        setMergedBuffers(results);

        const [{ renderAsync }] = await Promise.all([import("docx-preview")]);
        for (const container of [previewRef.current, printHostRef.current]) {
          if (!container) continue;
          container.innerHTML = "";
          for (let i = 0; i < results.length; i++) {
            const pageDiv = document.createElement("div");
            pageDiv.className = i < results.length - 1 ? "docx-page-set break-after-page" : "docx-page-set";
            container.appendChild(pageDiv);
            await renderAsync(results[i]!.buf, pageDiv, undefined, { inWrapper: true, ignoreWidth: false, ignoreHeight: false });
          }
        }
      } catch (err: any) {
        if (!cancelled) setRenderError(err?.message ?? "Failed to render template");
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, activeWord, txnIds, company, companyId, docType]);

  const handleBuiltInFallback = async () => {
    if (!company || !companyId || txnIds.length === 0) return;
    try {
      for (const id of txnIds) {
        const { data, rawTxn } = await fetchMergeDataForTxn(id, docType, company);
        await downloadBirPdf(company, {
          documentTitle: docType === "purchase_order" ? "SALES ORDER" : "SALES INVOICE",
          refNo: data.refNo,
          birSeriesNo: rawTxn["bir_series_no"] ?? null,
          txnDate: data.txnDate,
          terms: data.terms ?? null,
          poReference: data.customerPo ?? null,
          buyerName: data.partyName,
          buyerTin: data.partyTin ?? null,
          buyerAddress: data.billTo,
          lines: data.lines.map((l) => ({ qty: l.qty, uom: l.uom, description: l.description, rate: l.rate, amount: l.amount })),
          vatableSales: Number(rawTxn["vatable_sales"] ?? data.subtotal),
          vatExemptSales: Number(rawTxn["vat_exempt_sales"] ?? 0),
          zeroRatedSales: Number(rawTxn["zero_rated_sales"] ?? 0),
          vatAmount: data.taxAmount,
          discountAmount: Number(rawTxn["discount_amount"] ?? 0),
          ewtAtc: rawTxn["ewt_atc"] ?? null,
          ewtRate: Number(rawTxn["ewt_rate"] ?? 0),
          ewtAmount: data.ewtAmount,
          wht1Rate: Number(rawTxn["wht1_rate"] ?? 0),
          wht1Amount: Number(rawTxn["wht1_amount"] ?? 0),
          wht1Atc: (company as any)?.default_wht1_atc ?? null,
          wht2Rate: Number(rawTxn["wht2_rate"] ?? 0),
          wht2Amount: Number(rawTxn["wht2_amount"] ?? 0),
          wht2Atc: (company as any)?.default_wht2_atc ?? null,
          total: data.total,
          amountDue: data.totalAmountDue ?? Math.max(0, data.total - data.ewtAmount),
          notes: data.comment ?? null,
        });
        await writeAuditLog(companyId, "pdf_generated", docType, id, {
          template_name: "Built-in layout",
          message: "Printed using built-in layout",
        });
      }
      toast.success("Built-in PDF downloaded");
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to generate PDF");
    }
  };

  const handleDownloadDocx = () => {
    for (const item of mergedBuffers) {
      const blob = new Blob([item.buf], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${item.refNo || docType}.docx`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const handlePrint = async () => {
    if (companyId && activeLayout) {
      for (const id of txnIds) {
        await writeAuditLog(companyId, "pdf_generated", docType, id, {
          layout_name: activeLayout.name,
          message: `Printed using layout ${activeLayout.name}`,
        });
      }
    }
    window.print();
  };

  const parsedLayoutJson = useMemo(() => {
    if (!activeLayout) return null;
    const p = PrintLayoutJsonSchema.safeParse(activeLayout.layout);
    return p.success ? p.data : null;
  }, [activeLayout]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[92vh] max-w-5xl flex-col gap-3 rounded-[10px] print:hidden">
          <DialogHeader>
            <DialogTitle>Generate PDF {txnIds.length > 1 ? `(${txnIds.length} documents)` : ""}</DialogTitle>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedChoice}
                onChange={(e) => handleChoiceChange(e.target.value)}
                className="h-9 w-64 rounded-[6px] border bg-background px-2.5 text-sm"
              >
                {designerLayouts.length > 0 && (
                  <optgroup label="Designer layouts">
                    {designerLayouts.map((l) => (
                      <option key={l.id} value={`designer:${l.id}`}>
                        {l.name}{l.is_default ? " (Default)" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                {wordTemplates.length > 0 && (
                  <optgroup label="Word templates">
                    {wordTemplates.map((w) => (
                      <option key={w.id} value={`word:${w.id}`}>
                        {w.name}{w.is_default ? " (Default)" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Built-in">
                  <option value="builtin:default">Built-in BIR Layout</option>
                </optgroup>
              </select>
              {activeLayout && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-[6px]"
                  onClick={() => {
                    onOpenChange(false);
                    void navigate({ to: "/settings/form-templates/designer/$id", params: { id: activeLayout.id } });
                  }}
                >
                  <Pencil className="mr-1 h-3.5 w-3.5" /> Edit layout
                </Button>
              )}
            </div>

            {choiceKind !== "builtin" && (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="icon" className="h-8 w-8 rounded-[6px]" onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))}>
                  <ZoomOut className="h-4 w-4" />
                </Button>
                <span className="w-11 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
                <Button type="button" variant="outline" size="icon" className="h-8 w-8 rounded-[6px]" onClick={() => setZoom((z) => Math.min(1.5, Math.round((z + 0.15) * 100) / 100))}>
                  <ZoomIn className="h-4 w-4" />
                </Button>
                {activeWord && (
                  <Button type="button" variant="outline" size="sm" className="rounded-[6px]" disabled={rendering || mergedBuffers.length === 0} onClick={handleDownloadDocx}>
                    <Download className="mr-1.5 h-4 w-4" /> Download .docx
                  </Button>
                )}
                <Button type="button" size="sm" className="rounded-[6px]" disabled={rendering} onClick={() => void handlePrint()}>
                  <Printer className="mr-1.5 h-4 w-4" /> Print / Save as PDF
                </Button>
              </div>
            )}
          </div>

          {choiceKind === "builtin" ? (
            <div className="space-y-4 rounded-[10px] border bg-muted/30 p-6 text-sm">
              <p className="font-medium text-foreground">
                No form template selected for {DOC_TYPE_LABELS[docType] ?? docType}. Using built-in layout.{" "}
                <Link to="/settings/form-templates" onClick={() => onOpenChange(false)} className="text-primary underline">
                  Manage templates in Settings &gt; Form templates
                </Link>
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => onOpenChange(false)} className="rounded-[6px]">Close</Button>
                <Button onClick={() => void handleBuiltInFallback()} className="rounded-[6px]">
                  <Download className="mr-1.5 h-4 w-4" /> Download built-in PDF
                </Button>
              </div>
            </div>
          ) : (
            <>
              {renderError && (
                <div className="rounded-[6px] border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                  {renderError}
                </div>
              )}
              <div className="relative min-h-[420px] flex-1 overflow-auto rounded-[6px] border bg-muted/40 p-4">
                {rendering && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/70">
                    <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
                    <span className="text-sm">Preparing preview...</span>
                  </div>
                )}
                {activeLayout && parsedLayoutJson ? (
                  <div className="flex flex-col items-center gap-6">
                    {layoutDatasets.map((ds, idx) => (
                      <LayoutPrintRenderer
                        key={idx}
                        layout={parsedLayoutJson}
                        widthMm={Number(activeLayout.width_mm)}
                        heightMm={Number(activeLayout.height_mm)}
                        offsetXMm={Number(activeLayout.offset_x_mm)}
                        offsetYMm={Number(activeLayout.offset_y_mm)}
                        printScale={Number(activeLayout.print_scale)}
                        data={ds}
                        zoom={zoom}
                      />
                    ))}
                  </div>
                ) : (
                  <div ref={previewRef} style={{ transform: `scale(${zoom})`, transformOrigin: "top center" }} className="mx-auto" />
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Print-only portal */}
      {open &&
        choiceKind !== "builtin" &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="docx-print-portal hidden print:block">
            <style>{`
              @media print {
                @page { size: ${activeLayout ? `${activeLayout.width_mm}mm ${activeLayout.height_mm}mm` : "letter"}; margin: 0; }
                body > *:not(.docx-print-portal) { display: none !important; }
                .docx-print-portal { display: block !important; background: #fff !important; }
                .docx-print-portal .docx-wrapper { background: transparent !important; padding: 0 !important; }
                .docx-print-portal .docx-wrapper > section.docx { box-shadow: none !important; margin: 0 !important; }
                .docx-print-portal .break-after-page { page-break-after: always; break-after: page; }
              }
            `}</style>
            {activeLayout && parsedLayoutJson ? (
              layoutDatasets.map((ds, idx) => (
                <div key={idx} className={idx < layoutDatasets.length - 1 ? "break-after-page" : ""}>
                  <LayoutPrintRenderer
                    layout={parsedLayoutJson}
                    widthMm={Number(activeLayout.width_mm)}
                    heightMm={Number(activeLayout.height_mm)}
                    offsetXMm={Number(activeLayout.offset_x_mm)}
                    offsetYMm={Number(activeLayout.offset_y_mm)}
                    printScale={Number(activeLayout.print_scale)}
                    data={ds}
                    forPrint
                  />
                </div>
              ))
            ) : (
              <div ref={printHostRef} />
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
