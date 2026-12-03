import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, LayoutTemplate, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate } from "@/lib/format";
import {
  parseDocxTemplate,
  SUPPORTED_MERGE_FIELDS,
  type ParsedDocxTemplate,
} from "@/lib/docx-templates";
import { PAPER_PRESETS, type PaperKey, type PrintLayoutRecord } from "@/lib/print-layouts";
import { writeAuditLog } from "@/lib/txn-lookups";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, type Column, type FetchArgs } from "@/components/DataTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface CombinedTemplateRow {
  id: string;
  kind: "designer" | "word";
  name: string;
  doc_type: "invoice" | "sales_receipt" | "purchase_order";
  paper: string;
  is_default: boolean;
  created_at: string;
  uploaded_by_name: string | null;
  file_path?: string;
  file_name?: string;
  rawLayout?: PrintLayoutRecord;
}

const DOC_TYPE_LABELS: Record<string, string> = {
  invoice: "Invoice",
  sales_receipt: "Sales receipt",
  purchase_order: "Purchase order",
};

export const Route = createFileRoute("/_authenticated/settings/form-templates")({
  head: () => ({
    meta: [
      { title: "Form templates — ABL Inventory" },
      { name: "description", content: "Print layout designer and Word (.docx) templates." },
    ],
  }),
  component: FormTemplatesPage,
});

function FormTemplatesPage() {
  const { companyId, canWrite } = useCompany();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [uploadOpen, setUploadOpen] = useState(false);
  const [refOpen, setRefOpen] = useState(false);
  const [name, setName] = useState("");
  const [docType, setDocType] = useState<"invoice" | "sales_receipt" | "purchase_order">("invoice");
  const [isDefault, setIsDefault] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedDocxTemplate | null>(null);
  const [saving, setSaving] = useState(false);
  const [previewTitle, setPreviewTitle] = useState("");
  const [previewBuf, setPreviewBuf] = useState<ArrayBuffer | null>(null);
  const [replaceRow, setReplaceRow] = useState<CombinedTemplateRow | null>(null);

  const fetchPage = async (a: FetchArgs) => {
    const rows: CombinedTemplateRow[] = [];
    try {
      let lq = (supabase.from("print_layouts" as any) as any)
        .select("*")
        .eq("company_id", companyId)
        .eq("active", true);
      if (a.search) lq = lq.ilike("name", `%${a.search}%`);
      const { data: layouts } = await lq;
      for (const l of (layouts ?? []) as PrintLayoutRecord[]) {
        rows.push({
          id: l.id,
          kind: "designer",
          name: l.name,
          doc_type: l.doc_type,
          paper: PAPER_PRESETS[l.paper as PaperKey]?.label ?? l.paper,
          is_default: l.is_default,
          created_at: l.updated_at ?? new Date().toISOString(),
          uploaded_by_name: "Designer",
          rawLayout: l,
        });
      }
    } catch {
      // print_layouts migration may not be applied yet
    }

    try {
      let wq = (supabase.from("form_templates" as any) as any)
        .select("*")
        .eq("company_id", companyId);
      if (a.search) wq = wq.ilike("name", `%${a.search}%`);
      const { data: words } = await wq;
      for (const w of (words ?? []) as any[]) {
        rows.push({
          id: w.id,
          kind: "word",
          name: w.name,
          doc_type: w.doc_type,
          paper: "Word (.docx)",
          is_default: w.is_default,
          created_at: w.created_at,
          uploaded_by_name: w.uploaded_by_name ?? "—",
          file_path: w.file_path,
          file_name: w.file_name,
        });
      }
    } catch {
      // form_templates fallback
    }

    rows.sort((x, y) => (a.sort.dir === "asc" ? x.name.localeCompare(y.name) : y.name.localeCompare(x.name)));
    const start = (a.page - 1) * a.pageSize;
    return { rows: rows.slice(start, start + a.pageSize), total: rows.length };
  };

  const handleFileChange = async (f: File | null) => {
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".docx")) return void toast.error("Only .docx files are supported");
    if (f.size > 5 * 1024 * 1024) return void toast.error("File size must be 5 MB or less");
    setFile(f);
    if (!name) setName(f.name.replace(/\.docx$/i, ""));
    try {
      setParsed(await parseDocxTemplate(f));
    } catch {
      toast.error("Could not parse .docx file");
    }
  };

  const handleUpload = async () => {
    if (!companyId || !file || !name.trim()) return void toast.error("Name and .docx file are required");
    setSaving(true);
    try {
      const path = `${companyId}/templates/${Date.now()}-${file.name}`;
      await supabase.storage.from("backups").upload(path, file, { upsert: true });
      if (isDefault) {
        await (supabase.from("form_templates" as any) as any).update({ is_default: false }).eq("company_id", companyId).eq("doc_type", docType);
      }
      const { data: { user } } = await supabase.auth.getUser();
      const { error } = await (supabase.from("form_templates" as any) as any).insert({
        company_id: companyId,
        name: name.trim(),
        doc_type: docType,
        file_path: path,
        file_name: file.name,
        file_size: file.size,
        is_default: isDefault,
        recognized_fields: parsed?.recognized ?? [],
        unknown_fields: parsed?.unknown ?? [],
        has_lines_region: parsed?.hasLinesRegion ?? false,
        uploaded_by: user?.id ?? null,
        uploaded_by_name: user?.email ?? "Admin",
      });
      if (error) throw error;
      toast.success("Template uploaded");
      setUploadOpen(false);
      setFile(null);
      setName("");
      setParsed(null);
      await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to upload template");
    } finally {
      setSaving(false);
    }
  };

  const downloadTemplateFile = async (row: CombinedTemplateRow) => {
    if (!row.file_path) return;
    const { data, error } = await supabase.storage.from("backups").download(row.file_path);
    if (error || !data) return void toast.error(error?.message ?? "Could not download template");
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = row.file_name || `${row.name}.docx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const previewTemplateFile = async (row: CombinedTemplateRow) => {
    if (row.kind === "designer") {
      void navigate({ to: "/settings/form-templates/designer/$id", params: { id: row.id } });
      return;
    }
    if (!row.file_path) return;
    const { data, error } = await supabase.storage.from("backups").download(row.file_path);
    if (error || !data) return void toast.error(error?.message ?? "Could not load template");
    setPreviewTitle(row.name);
    setPreviewBuf(await data.arrayBuffer());
  };

  const duplicateLayout = async (row: CombinedTemplateRow) => {
    if (row.kind !== "designer" || !row.rawLayout || !companyId) return;
    const { data: { user } } = await supabase.auth.getUser();
    const { id: _id, updated_at: _u, ...rest } = row.rawLayout;
    const { error } = await (supabase.from("print_layouts" as any) as any).insert({
      ...rest,
      company_id: companyId,
      name: `${row.name} (Copy)`,
      is_default: false,
      created_by: user?.id ?? null,
    });
    if (error) return void toast.error(error.message);
    toast.success("Layout duplicated");
    await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
  };

  const setAsDefault = async (row: CombinedTemplateRow) => {
    if (!companyId) return;
    const table = row.kind === "designer" ? "print_layouts" : "form_templates";
    await (supabase.from(table as any) as any).update({ is_default: false }).eq("company_id", companyId).eq("doc_type", row.doc_type);
    await (supabase.from(table as any) as any).update({ is_default: true }).eq("id", row.id);
    await writeAuditLog(companyId, "set_default", table, row.id, { name: row.name, doc_type: row.doc_type });
    toast.success(`${row.name} set as default`);
    await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
  };

  const renameRow = async (row: CombinedTemplateRow) => {
    const next = window.prompt("New name:", row.name);
    if (!next?.trim() || next.trim() === row.name) return;
    const table = row.kind === "designer" ? "print_layouts" : "form_templates";
    const { error } = await (supabase.from(table as any) as any).update({ name: next.trim(), updated_at: new Date().toISOString() }).eq("id", row.id);
    if (error) return void toast.error(error.message);
    toast.success("Renamed");
    await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
  };

  const deleteRow = async (row: CombinedTemplateRow) => {
    if (!window.confirm(`Delete "${row.name}"?`)) return;
    const table = row.kind === "designer" ? "print_layouts" : "form_templates";
    if (row.kind === "designer") {
      await (supabase.from(table as any) as any).update({ active: false }).eq("id", row.id);
    } else {
      await (supabase.from(table as any) as any).delete().eq("id", row.id);
    }
    if (companyId) await writeAuditLog(companyId, "delete", table, row.id, { name: row.name });
    toast.success("Deleted");
    await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
  };

  const handleReplaceFile = async (f: File | null) => {
    if (!f || !replaceRow || !companyId) return;
    if (!f.name.toLowerCase().endsWith(".docx")) return void toast.error("Only .docx files are supported");
    try {
      const res = await parseDocxTemplate(f);
      const path = `${companyId}/templates/${Date.now()}-${f.name}`;
      await supabase.storage.from("backups").upload(path, f, { upsert: true });
      const { error } = await (supabase.from("form_templates" as any) as any)
        .update({
          file_path: path,
          file_name: f.name,
          file_size: f.size,
          recognized_fields: res.recognized,
          unknown_fields: res.unknown,
          has_lines_region: res.hasLinesRegion,
          updated_at: new Date().toISOString(),
        })
        .eq("id", replaceRow.id);
      if (error) throw error;
      toast.success("Template file replaced");
      setReplaceRow(null);
      await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to replace template file");
    }
  };

  const columns: Column<CombinedTemplateRow>[] = [
    {
      key: "name",
      header: "Name",
      sortable: true,
      cell: (r) =>
        r.kind === "designer" ? (
          <button
            type="button"
            className="link-ref text-left"
            onClick={() => void navigate({ to: "/settings/form-templates/designer/$id", params: { id: r.id } })}
          >
            {r.name}
          </button>
        ) : (
          r.name
        ),
      csv: (r) => r.name,
    },
    {
      key: "kind",
      header: "Kind",
      cell: (r) => (
        <Badge variant={r.kind === "designer" ? "default" : "outline"}>
          {r.kind === "designer" ? "Designer layout" : "Word template"}
        </Badge>
      ),
      csv: (r) => r.kind,
    },
    {
      key: "doc_type",
      header: "Document type",
      cell: (r) => DOC_TYPE_LABELS[r.doc_type] ?? r.doc_type,
      csv: (r) => r.doc_type,
    },
    { key: "paper", header: "Paper", cell: (r) => r.paper, csv: (r) => r.paper },
    {
      key: "default",
      header: "Default",
      cell: (r) => (r.is_default ? <Badge variant="secondary">Default</Badge> : "—"),
      csv: (r) => (r.is_default ? "Yes" : "No"),
    },
    { key: "uploaded", header: "Updated", cell: (r) => fmtDate(r.created_at), csv: (r) => fmtDate(r.created_at) },
    { key: "by", header: "By", cell: (r) => r.uploaded_by_name ?? "—", csv: (r) => r.uploaded_by_name ?? "" },
  ];

  return (
    <div className="p-6">
      <PageHeader
        title="Form templates"
        subtitle="design print layouts or upload Word templates used for printing"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setRefOpen(true)} className="rounded-[6px]">
              <FileText className="mr-1.5 h-4 w-4" />
              Merge field reference
            </Button>
            {canWrite && (
              <>
                <Button variant="outline" size="sm" onClick={() => setUploadOpen(true)} className="rounded-[6px]">
                  <Upload className="mr-1.5 h-4 w-4" />
                  Upload template
                </Button>
                <Button
                  size="sm"
                  onClick={() => void navigate({ to: "/settings/form-templates/designer/new", search: { docType: "invoice" } })}
                  className="rounded-[6px]"
                >
                  <LayoutTemplate className="mr-1.5 h-4 w-4" />
                  + New layout
                </Button>
              </>
            )}
          </div>
        }
      />

      {companyId && (
        <DataTable<CombinedTemplateRow>
          id="form-templates"
          queryKey={["form-templates-combined", companyId]}
          columns={columns}
          fetchPage={fetchPage}
          defaultSort={{ key: "name", dir: "asc" }}
          rowActions={[
            {
              label: "Edit",
              disabled: (r) => r.kind !== "designer",
              onSelect: (rows) => rows[0] && void navigate({ to: "/settings/form-templates/designer/$id", params: { id: rows[0].id } }),
            },
            { label: "Preview", onSelect: (rows) => rows[0] && void previewTemplateFile(rows[0]) },
            {
              label: "Duplicate",
              disabled: (r) => r.kind !== "designer",
              onSelect: (rows) => rows[0] && void duplicateLayout(rows[0]),
            },
            {
              label: "Download",
              disabled: (r) => r.kind !== "word",
              onSelect: (rows) => rows[0] && void downloadTemplateFile(rows[0]),
            },
            {
              label: "Replace file",
              disabled: (r) => r.kind !== "word",
              onSelect: (rows) => rows[0] && setReplaceRow(rows[0]),
            },
            { label: "Set as default", onSelect: (rows) => rows[0] && void setAsDefault(rows[0]) },
            { label: "Rename", onSelect: (rows) => rows[0] && void renameRow(rows[0]) },
            { label: "Delete", separatorBefore: true, onSelect: (rows) => rows[0] && void deleteRow(rows[0]) },
          ]}
        />
      )}

      {/* Upload Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Upload Word (.docx) template</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Template file (.docx, max 5 MB)</Label>
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-[10px] border border-dashed p-6 text-center hover:bg-muted/30">
                <Upload className="mb-2 h-6 w-6 text-muted-foreground" />
                <span className="text-sm font-medium">{file ? file.name : "Click to select .docx file"}</span>
                <input type="file" accept=".docx" className="hidden" onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)} />
              </label>
            </div>
            <div className="space-y-1.5">
              <Label>Template name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Standard BIR Invoice" />
            </div>
            <div className="space-y-1.5">
              <Label>Document type</Label>
              <select className="h-9 w-full rounded-[6px] border bg-background px-2.5 text-sm" value={docType} onChange={(e) => setDocType(e.target.value as any)}>
                <option value="invoice">Invoice</option>
                <option value="sales_receipt">Sales receipt</option>
                <option value="purchase_order">Purchase order</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={isDefault} onCheckedChange={(v) => setIsDefault(Boolean(v))} />
              Set as default for this document type
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setUploadOpen(false)}>Cancel</Button>
              <Button disabled={saving} onClick={() => void handleUpload()}>
                <Plus className="mr-1 h-4 w-4" />
                {saving ? "Uploading..." : "Upload"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Merge Field Reference Dialog */}
      <Dialog open={refOpen} onOpenChange={setRefOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Supported Merge Fields</DialogTitle>
          </DialogHeader>
          <div className="grid max-h-80 grid-cols-2 gap-1.5 overflow-y-auto text-xs">
            {SUPPORTED_MERGE_FIELDS.map((f) => (
              <code key={f} className="rounded bg-muted px-2 py-1">{f}</code>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Replace File Dialog */}
      <Dialog open={!!replaceRow} onOpenChange={(o) => !o && setReplaceRow(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Replace template file — {replaceRow?.name}</DialogTitle>
          </DialogHeader>
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-[10px] border border-dashed p-6 text-center hover:bg-muted/30">
            <Upload className="mb-2 h-6 w-6 text-muted-foreground" />
            <span className="text-sm font-medium">Select replacement .docx file</span>
            <input type="file" accept=".docx" className="hidden" onChange={(e) => void handleReplaceFile(e.target.files?.[0] ?? null)} />
          </label>
        </DialogContent>
      </Dialog>

      {/* Template Preview Dialog */}
      <Dialog open={!!previewBuf} onOpenChange={(o) => !o && setPreviewBuf(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Preview — {previewTitle}</DialogTitle>
          </DialogHeader>
          {previewBuf && <DocxRawPreview buffer={previewBuf} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DocxRawPreview({ buffer }: { buffer: ArrayBuffer }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  if (el && el.childElementCount === 0) {
    void import("docx-preview").then(({ renderAsync }) => renderAsync(buffer, el));
  }
  return <div ref={setEl} className="max-h-[70vh] overflow-auto rounded border bg-white p-2" />;
}
