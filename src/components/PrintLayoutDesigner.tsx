import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Copy,
  Download,
  Eye,
  EyeOff,
  Grid,
  Italic,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  Printer,
  Redo2,
  RotateCcw,
  Save,
  Trash2,
  Underline,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { writeAuditLog } from "@/lib/txn-lookups";
import {
  FIELD_CATALOG_BY_TYPE,
  FONT_FAMILIES,
  formatFieldValue,
  getDefaultLayout,
  getSampleLayoutData,
  mmToPx,
  PAPER_PRESETS,
  PrintLayoutJsonSchema,
  pxToMm,
  scaleLayoutToPaper,
  snapMm,
  type LayoutDocType,
  type Orientation,
  type PaperKey,
  type PrintLayoutField,
  type PrintLayoutJson,
  type PrintLayoutRecord,
} from "@/lib/print-layouts";
import { LayoutPrintRenderer } from "@/components/LayoutPrintRenderer";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const COLORS = ["#000000", "#1e3a8a", "#0f766e", "#b91c1c", "#475569"];
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

export function PrintLayoutDesigner({
  layoutId,
  initialDocType = "invoice",
  onClose,
  onSavedId,
}: {
  layoutId?: string | undefined;
  initialDocType?: LayoutDocType | undefined;
  onClose: () => void;
  onSavedId?: ((id: string) => void) | undefined;
}) {
  const { company, companyId, canWrite } = useCompany();
  const qc = useQueryClient();

  const [name, setName] = useState("Custom Layout");
  const [docType, setDocType] = useState<LayoutDocType>(initialDocType);
  const [paper, setPaper] = useState<PaperKey>("letter");
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  const [widthMm, setWidthMm] = useState(215.9);
  const [heightMm, setHeightMm] = useState(279.4);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [printScale, setPrintScale] = useState(100);
  const [isDefault, setIsDefault] = useState(false);
  const [bgPath, setBgPath] = useState<string | null>(null);
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  const [showBg, setShowBg] = useState(true);

  const [layout, setLayout] = useState<PrintLayoutJson>(() => getDefaultLayout(initialDocType));
  const [history, setHistory] = useState<PrintLayoutJson[]>([]);
  const [future, setFuture] = useState<PrintLayoutJson[]>([]);

  const [mode, setMode] = useState<"design" | "preview">("design");
  const [gridMm, setGridMm] = useState<number>(1);
  const [zoom, setZoom] = useState<number>(0.9);
  const [fullscreen, setFullscreen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [fieldSearch, setFieldSearch] = useState("");
  const [catFilter, setCatFilter] = useState<"all" | "header" | "party" | "table" | "totals" | "custom">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tableSelected, setTableSelected] = useState(false);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});

  const [paperModal, setPaperModal] = useState<{ nextPaper: PaperKey; nextW: number; nextH: number } | null>(null);
  const [testPrintOpen, setTestPrintOpen] = useState(false);

  const canvasRef = useRef<HTMLDivElement>(null);
  const draftKey = `abl.designer.draft.${layoutId ?? "new"}`;

  // Load existing layout from Supabase
  const existingQ = useQuery({
    queryKey: ["print-layout-detail", layoutId],
    enabled: !!layoutId,
    queryFn: async () => {
      const { data, error } = await (supabase.from("print_layouts" as any) as any)
        .select("*")
        .eq("id", layoutId!)
        .maybeSingle();
      if (error) throw error;
      return data as PrintLayoutRecord | null;
    },
  });

  useEffect(() => {
    const rec = existingQ.data;
    if (!rec) return;
    setName(rec.name);
    setDocType(rec.doc_type);
    setPaper(rec.paper);
    setOrientation(rec.orientation);
    setWidthMm(Number(rec.width_mm));
    setHeightMm(Number(rec.height_mm));
    setOffsetX(Number(rec.offset_x_mm ?? 0));
    setOffsetY(Number(rec.offset_y_mm ?? 0));
    setPrintScale(Number(rec.print_scale ?? 100));
    setIsDefault(Boolean(rec.is_default));
    setBgPath(rec.background_path);
    const parsed = PrintLayoutJsonSchema.safeParse(rec.layout);
    setLayout(parsed.success ? parsed.data : getDefaultLayout(rec.doc_type));
    setDirty(false);
  }, [existingQ.data]);

  // Load background signed URL if bgPath exists
  useEffect(() => {
    if (!bgPath) {
      setBgUrl(null);
      return;
    }
    supabase.storage
      .from("backups")
      .createSignedUrl(bgPath, 3600)
      .then(({ data }) => {
        if (data?.signedUrl) setBgUrl(data.signedUrl);
      });
  }, [bgPath]);

  // Restore local draft for new layouts
  useEffect(() => {
    if (layoutId) return;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const valid = PrintLayoutJsonSchema.safeParse(parsed.layout);
      if (valid.success) {
        setLayout(valid.data);
        if (parsed.name) setName(parsed.name);
      }
    } catch {
      // ignore invalid draft
    }
  }, [layoutId, draftKey]);

  // Auto-save draft
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ name, docType, layout }));
      } catch {
        // ignore storage quota
      }
    }, 500);
    return () => clearTimeout(t);
  }, [dirty, name, docType, layout, draftKey]);

  const commitLayout = useCallback((next: PrintLayoutJson) => {
    setHistory((h) => [...h.slice(-39), layout]);
    setFuture([]);
    setLayout(next);
    setDirty(true);
  }, [layout]);

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1]!;
      setFuture((f) => [layout, ...f]);
      setLayout(prev);
      setDirty(true);
      return h.slice(0, -1);
    });
  }, [layout]);

  const redo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0]!;
      setHistory((h) => [...h, layout]);
      setLayout(next);
      setDirty(true);
      return f.slice(1);
    });
  }, [layout]);

  const sampleData = useMemo(() => {
    const base = getSampleLayoutData(docType);
    if (company) {
      base.values["CompanyName"] = company.name;
      base.values["CompanyTIN"] = company.tin ?? "";
    }
    return base;
  }, [docType, company]);

  const primaryField = useMemo(
    () => (selectedIds.length === 1 ? layout.fields.find((f) => f.id === selectedIds[0]) ?? null : null),
    [layout.fields, selectedIds],
  );

  const updateField = useCallback(
    (id: string, patch: Partial<PrintLayoutField>, recordHistory = true) => {
      const next: PrintLayoutJson = {
        ...layout,
        fields: layout.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
      };
      if (recordHistory) commitLayout(next);
      else {
        setLayout(next);
        setDirty(true);
      }
    },
    [layout, commitLayout],
  );

  // Keyboard shortcuts: Ctrl+Z, Ctrl+Y, Ctrl+D, Delete, Arrow nudge
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        if (primaryField && primaryField.category === "custom") {
          const dup: PrintLayoutField = {
            ...primaryField,
            id: `custom-${Date.now()}`,
            x_mm: primaryField.x_mm + 4,
            y_mm: primaryField.y_mm + 4,
          };
          commitLayout({ ...layout, fields: [...layout.fields, dup] });
          setSelectedIds([dup.id]);
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedIds.length > 0) {
          e.preventDefault();
          commitLayout({
            ...layout,
            fields: layout.fields.map((f) => (selectedIds.includes(f.id) ? { ...f, visible: false } : f)),
          });
          setSelectedIds([]);
        }
      } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key) && selectedIds.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 0.5;
        const dx = e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
        const dy = e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0;
        commitLayout({
          ...layout,
          fields: layout.fields.map((f) =>
            selectedIds.includes(f.id) && !f.locked
              ? { ...f, x_mm: Math.round((f.x_mm + dx) * 10) / 10, y_mm: Math.round((f.y_mm + dy) * 10) / 10 }
              : f,
          ),
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo, primaryField, selectedIds, layout, commitLayout]);

  // Pointer drag / resize for fields
  const startFieldPointer = (
    e: React.PointerEvent,
    field: PrintLayoutField,
    action: "move" | (typeof HANDLES)[number],
  ) => {
    e.stopPropagation();
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) => (prev.includes(field.id) ? prev.filter((x) => x !== field.id) : [...prev, field.id]));
      setTableSelected(false);
      return;
    }
    setSelectedIds([field.id]);
    setTableSelected(false);
    if (field.locked) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { x: field.x_mm, y: field.y_mm, w: field.width_mm, h: field.height_mm };
    const prevSnapshot = layout;

    const onMove = (ev: PointerEvent) => {
      const dxMm = pxToMm((ev.clientX - startX) / zoom);
      const dyMm = pxToMm((ev.clientY - startY) / zoom);
      let nx = orig.x;
      let ny = orig.y;
      let nw = orig.w;
      let nh = orig.h;

      if (action === "move") {
        nx = snapMm(orig.x + dxMm, gridMm);
        ny = snapMm(orig.y + dyMm, gridMm);
        // Alignment guides against other visible fields
        let gx: number | undefined;
        let gy: number | undefined;
        for (const other of layout.fields) {
          if (other.id === field.id || !other.visible) continue;
          if (Math.abs(other.x_mm - nx) < 1) {
            nx = other.x_mm;
            gx = other.x_mm;
          }
          if (Math.abs(other.y_mm - ny) < 1) {
            ny = other.y_mm;
            gy = other.y_mm;
          }
        }
        setGuides({ ...(gx !== undefined ? { x: gx } : {}), ...(gy !== undefined ? { y: gy } : {}) });
      } else {
        if (action.includes("e")) nw = Math.max(3, snapMm(orig.w + dxMm, gridMm));
        if (action.includes("s")) nh = Math.max(2, snapMm(orig.h + dyMm, gridMm));
        if (action.includes("w")) {
          const right = orig.x + orig.w;
          nx = Math.min(right - 3, snapMm(orig.x + dxMm, gridMm));
          nw = right - nx;
        }
        if (action.includes("n")) {
          const bottom = orig.y + orig.h;
          ny = Math.min(bottom - 2, snapMm(orig.y + dyMm, gridMm));
          nh = bottom - ny;
        }
      }

      setLayout((cur) => ({
        ...cur,
        fields: cur.fields.map((f) =>
          f.id === field.id
            ? {
                ...f,
                x_mm: Math.round(nx * 10) / 10,
                y_mm: Math.round(ny * 10) / 10,
                width_mm: Math.round(nw * 10) / 10,
                height_mm: Math.round(nh * 10) / 10,
              }
            : f,
        ),
      }));
      setDirty(true);
    };

    const onUp = () => {
      setGuides({});
      setHistory((h) => [...h.slice(-39), prevSnapshot]);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Drag Lines table block
  const startTableDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    setSelectedIds([]);
    setTableSelected(true);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = layout.table.x_mm;
    const origY = layout.table.y_mm;
    const origHdrY = layout.table.header_y_mm;
    const origCols = layout.table.columns;
    const prevSnapshot = layout;

    const onMove = (ev: PointerEvent) => {
      const dx = snapMm(pxToMm((ev.clientX - startX) / zoom), gridMm);
      const dy = snapMm(pxToMm((ev.clientY - startY) / zoom), gridMm);
      setLayout((cur) => ({
        ...cur,
        table: {
          ...cur.table,
          x_mm: Math.round((origX + dx) * 10) / 10,
          y_mm: Math.round((origY + dy) * 10) / 10,
          header_y_mm: Math.round((origHdrY + dy) * 10) / 10,
          columns: origCols.map((c) => ({ ...c, x_mm: Math.round((c.x_mm + dx) * 10) / 10 })),
        },
      }));
      setDirty(true);
    };
    const onUp = () => {
      setHistory((h) => [...h.slice(-39), prevSnapshot]);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handlePaperSelect = (nextKey: PaperKey) => {
    const preset = PAPER_PRESETS[nextKey];
    const nextW = orientation === "portrait" ? preset.widthMm : preset.heightMm;
    const nextH = orientation === "portrait" ? preset.heightMm : preset.widthMm;
    setPaperModal({ nextPaper: nextKey, nextW, nextH });
  };

  const applyPaperChange = (scaleMode: "proportional" | "independent" | "keep") => {
    if (!paperModal) return;
    const { nextPaper, nextW, nextH } = paperModal;
    if (scaleMode !== "keep") {
      commitLayout(scaleLayoutToPaper(layout, widthMm, heightMm, nextW, nextH, scaleMode === "proportional"));
    }
    setPaper(nextPaper);
    setWidthMm(nextW);
    setHeightMm(nextH);
    setPaperModal(null);
    setDirty(true);
  };

  const handleSave = async (saveAsNew = false) => {
    if (!companyId || !canWrite) return void toast.error("You do not have permission to save layouts");
    let targetName = name.trim();
    if (saveAsNew) {
      const entered = window.prompt("Save layout as:", `${targetName} (Copy)`);
      if (!entered?.trim()) return;
      targetName = entered.trim();
      setName(targetName);
    }
    if (!targetName) return void toast.error("Layout name is required");

    const parsed = PrintLayoutJsonSchema.safeParse(layout);
    if (!parsed.success) {
      return void toast.error("Invalid layout structure");
    }

    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (isDefault) {
        await (supabase.from("print_layouts" as any) as any)
          .update({ is_default: false })
          .eq("company_id", companyId)
          .eq("doc_type", docType);
      }

      const payload = {
        company_id: companyId,
        name: targetName,
        doc_type: docType,
        paper,
        orientation,
        width_mm: widthMm,
        height_mm: heightMm,
        layout: parsed.data,
        offset_x_mm: offsetX,
        offset_y_mm: offsetY,
        print_scale: printScale,
        background_path: bgPath,
        is_default: isDefault,
        updated_at: new Date().toISOString(),
        active: true,
      };

      if (layoutId && !saveAsNew) {
        const { error } = await (supabase.from("print_layouts" as any) as any).update(payload).eq("id", layoutId);
        if (error) throw error;
        await writeAuditLog(companyId, "update", "print_layout", layoutId, { name: targetName });
        toast.success("Layout saved");
      } else {
        const { data: ins, error } = await (supabase.from("print_layouts" as any) as any)
          .insert({ ...payload, created_by: user?.id ?? null })
          .select("id")
          .single();
        if (error) throw error;
        await writeAuditLog(companyId, "create", "print_layout", ins.id, { name: targetName });
        toast.success("Layout created");
        localStorage.removeItem(draftKey);
        onSavedId?.(ins.id);
      }
      setDirty(false);
      await qc.invalidateQueries({ queryKey: ["print-layouts", companyId] });
      await qc.invalidateQueries({ queryKey: ["form-templates-combined", companyId] });
    } catch (e: any) {
      toast.error(e?.message?.includes("print_layouts") ? "Database update required: apply print_layouts migration" : e?.message ?? "Failed to save layout");
    } finally {
      setSaving(false);
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ name, docType, paper, orientation, widthMm, heightMm, layout }, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name.replace(/\s+/g, "_")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (f: File | null) => {
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      const valid = PrintLayoutJsonSchema.safeParse(obj.layout ?? obj);
      if (!valid.success) return void toast.error("Invalid layout JSON schema");
      commitLayout(valid.data);
      if (obj.name) setName(obj.name);
      toast.success("Layout JSON imported");
    } catch {
      toast.error("Could not parse JSON file");
    }
  };

  const handleBgUpload = async (f: File | null) => {
    if (!f || !companyId) return;
    const path = `${companyId}/layout-bg/${Date.now()}-${f.name}`;
    const { error } = await supabase.storage.from("backups").upload(path, f, { upsert: true });
    if (error) return void toast.error(error.message);
    setBgPath(path);
    setDirty(true);
    toast.success("Background guide uploaded");
  };

  const addCustomElement = (kind: "text" | "line" | "box" | "image") => {
    const id = `${kind}-${Date.now()}`;
    const newField: PrintLayoutField = {
      ...getDefaultLayout(docType).fields[0]!,
      id,
      key: id,
      label: kind === "text" ? "Custom text" : kind === "line" ? "Line" : kind === "box" ? "Box" : "Logo",
      category: "custom",
      kind,
      visible: true,
      locked: false,
      x_mm: 20,
      y_mm: 30,
      width_mm: kind === "line" ? 80 : 40,
      height_mm: kind === "line" ? 0.5 : 12,
      static_text: kind === "text" ? "Sample text" : undefined,
    };
    commitLayout({ ...layout, fields: [...layout.fields, newField] });
    setSelectedIds([id]);
    setTableSelected(false);
  };

  const catalog = FIELD_CATALOG_BY_TYPE[docType];
  const filteredFields = useMemo(() => {
    const existingKeys = new Set(layout.fields.map((f) => f.key));
    const missingCatalog = catalog
      .filter((c) => !existingKeys.has(c.key))
      .map((c) => ({
        ...getDefaultLayout(docType).fields[0]!,
        id: `cat-${c.key}`,
        key: c.key,
        label: c.label,
        category: c.category,
        visible: false,
        x_mm: 20,
        y_mm: 40,
        width_mm: 45,
        height_mm: 5,
      }));
    const combined = [...layout.fields, ...missingCatalog];
    return combined.filter((f) => {
      if (catFilter !== "all" && catFilter !== "table" && f.category !== catFilter) return false;
      if (fieldSearch.trim() && !f.label.toLowerCase().includes(fieldSearch.toLowerCase())) return false;
      return true;
    });
  }, [layout.fields, catalog, docType, catFilter, fieldSearch]);

  const toggleFieldVisible = (f: PrintLayoutField) => {
    const exists = layout.fields.some((x) => x.id === f.id);
    if (exists) {
      updateField(f.id, { visible: !f.visible });
    } else {
      commitLayout({ ...layout, fields: [...layout.fields, { ...f, visible: true }] });
      setSelectedIds([f.id]);
    }
  };

  const canvasWpx = mmToPx(widthMm) * zoom;
  const canvasHpx = mmToPx(heightMm) * zoom;

  return (
    <div className={`flex flex-col bg-background ${fullscreen ? "fixed inset-0 z-50" : "h-[calc(100vh-56px)]"}`}>
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2 text-xs">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => {
            if (dirty && !window.confirm("Discard unsaved layout changes?")) return;
            onClose();
          }}
          aria-label="Close designer"
        >
          <X className="h-4 w-4" />
        </Button>
        <Input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} className="h-8 w-44 text-xs font-medium" />

        {/* Doc type tabs */}
        <div className="flex rounded-[6px] border p-0.5">
          {(["invoice", "sales_receipt", "purchase_order"] as LayoutDocType[]).map((dt) => (
            <button
              key={dt}
              type="button"
              onClick={() => { setDocType(dt); setDirty(true); }}
              className={`rounded-[4px] px-2 py-1 text-xs ${docType === dt ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
            >
              {dt === "invoice" ? "Invoice" : dt === "sales_receipt" ? "Sales receipt" : "Purchase order"}
            </button>
          ))}
        </div>

        {/* Mode toggle */}
        <div className="flex rounded-[6px] border p-0.5">
          <button
            type="button"
            onClick={() => setMode("design")}
            className={`rounded-[4px] px-2 py-1 ${mode === "design" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
          >
            Layout designer
          </button>
          <button
            type="button"
            onClick={() => setMode("preview")}
            className={`rounded-[4px] px-2 py-1 ${mode === "preview" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
          >
            Print PDF Preview
          </button>
        </div>

        <select
          value={paper}
          onChange={(e) => handlePaperSelect(e.target.value as PaperKey)}
          className="h-8 rounded-[6px] border bg-background px-2 text-xs"
        >
          {Object.entries(PAPER_PRESETS).map(([k, v]) => (
            <option key={k} value={k}>{v.label}</option>
          ))}
        </select>

        <Button variant="outline" size="icon" className="h-8 w-8 rounded-[6px]" onClick={undo} disabled={history.length === 0} title="Undo (Ctrl+Z)">
          <Undo2 className="h-3.5 w-3.5" />
        </Button>
        <Button variant="outline" size="icon" className="h-8 w-8 rounded-[6px]" onClick={redo} disabled={future.length === 0} title="Redo (Ctrl+Y)">
          <Redo2 className="h-3.5 w-3.5" />
        </Button>

        <Button
          variant={gridMm > 0 ? "secondary" : "outline"}
          size="sm"
          className="h-8 rounded-[6px] px-2"
          onClick={() => setGridMm((g) => (g === 0 ? 1 : g === 1 ? 2 : g === 2 ? 5 : 0))}
          title="Snap grid"
        >
          <Grid className="mr-1 h-3.5 w-3.5" />
          {gridMm > 0 ? `${gridMm}mm` : "Off"}
        </Button>

        <select
          value={String(zoom)}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="h-8 rounded-[6px] border bg-background px-2 text-xs"
        >
          <option value="0.5">50%</option>
          <option value="0.75">75%</option>
          <option value="0.9">90%</option>
          <option value="1">100%</option>
          <option value="1.25">125%</option>
          <option value="1.5">150%</option>
        </select>

        <Button variant="outline" size="icon" className="h-8 w-8 rounded-[6px]" onClick={() => setFullscreen((f) => !f)} title="Fullscreen">
          {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </Button>

        <Button variant="outline" size="sm" className="h-8 rounded-[6px]" onClick={() => commitLayout(getDefaultLayout(docType))}>
          <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset to Default
        </Button>

        <Button variant="outline" size="sm" className="h-8 rounded-[6px]" onClick={() => { setTestPrintOpen(true); setTimeout(() => window.print(), 150); }}>
          <Printer className="mr-1 h-3.5 w-3.5" /> Print test page
        </Button>

        <Button variant="outline" size="icon" className="h-8 w-8 rounded-[6px]" onClick={handleExportJson} title="Export JSON">
          <Download className="h-3.5 w-3.5" />
        </Button>
        <label className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[6px] border hover:bg-muted" title="Import JSON">
          <Upload className="h-3.5 w-3.5" />
          <input type="file" accept=".json" className="hidden" onChange={(e) => void handleImportJson(e.target.files?.[0] ?? null)} />
        </label>

        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="outline" size="sm" className="h-8 rounded-[6px]" disabled={saving} onClick={() => void handleSave(true)}>
            Save As...
          </Button>
          <Button size="sm" className="h-8 rounded-[6px]" disabled={saving} onClick={() => void handleSave(false)}>
            <Save className="mr-1 h-3.5 w-3.5" /> {saving ? "Saving..." : "Save Layout"}
          </Button>
        </div>
      </div>

      {/* Main 3-Pane Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Field Catalog */}
        <aside className="flex w-64 shrink-0 flex-col border-r bg-card">
          <div className="border-b p-3 space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Fields ({filteredFields.length})
            </div>
            <Input
              value={fieldSearch}
              onChange={(e) => setFieldSearch(e.target.value)}
              placeholder="Search fields..."
              className="h-8 text-xs"
            />
            <div className="flex flex-wrap gap-1">
              {(["all", "header", "party", "totals", "custom"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCatFilter(c)}
                  className={`rounded px-1.5 py-0.5 text-[11px] ${catFilter === c ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
                >
                  {c === "party" ? "Party" : c}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1 pt-1">
              <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => addCustomElement("text")}>
                <Plus className="mr-1 h-3 w-3" /> Add text
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => addCustomElement("line")}>
                <Plus className="mr-1 h-3 w-3" /> Add line
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => addCustomElement("box")}>
                <Plus className="mr-1 h-3 w-3" /> Add box
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => addCustomElement("image")}>
                <Plus className="mr-1 h-3 w-3" /> Add logo
              </Button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            <button
              type="button"
              onClick={() => { setSelectedIds([]); setTableSelected(true); }}
              className={`flex w-full items-center justify-between rounded-[6px] border px-2 py-1.5 text-left text-xs ${tableSelected ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
            >
              <div>
                <div className="font-medium">Items table</div>
                <div className="text-[10px] text-muted-foreground">{layout.table.x_mm} × {layout.table.y_mm} mm</div>
              </div>
              <span
                role="button"
                onClick={(e) => {
                  e.stopPropagation();
                  commitLayout({ ...layout, table: { ...layout.table, visible: !layout.table.visible } });
                }}
              >
                {layout.table.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />}
              </span>
            </button>

            {filteredFields.map((f) => {
              const isSel = selectedIds.includes(f.id);
              return (
                <div
                  key={f.id}
                  onClick={() => {
                    if (!f.visible) toggleFieldVisible(f);
                    setSelectedIds([f.id]);
                    setTableSelected(false);
                  }}
                  className={`flex cursor-pointer items-center justify-between rounded-[6px] border px-2 py-1.5 text-xs ${isSel ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{f.label}</div>
                    <div className="text-[10px] text-muted-foreground tabular-nums">
                      {f.x_mm} × {f.y_mm} mm
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFieldVisible(f);
                    }}
                    className="ml-2 text-muted-foreground hover:text-foreground"
                  >
                    {f.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>
                </div>
              );
            })}
          </div>
        </aside>

        {/* Center Canvas */}
        <main
          className="relative flex-1 overflow-auto bg-slate-200/70 p-8"
          onClick={() => { setSelectedIds([]); setTableSelected(false); }}
        >
          {mode === "preview" ? (
            <div className="flex flex-col items-center gap-4">
              <div className="flex items-center gap-2 rounded-[6px] border bg-card px-3 py-1.5 text-xs">
                <span>Print PDF Preview ({widthMm} × {heightMm} mm)</span>
                <Button size="sm" className="h-7 rounded-[6px]" onClick={() => window.print()}>
                  <Printer className="mr-1 h-3.5 w-3.5" /> Print / Save as PDF
                </Button>
              </div>
              <LayoutPrintRenderer
                layout={layout}
                widthMm={widthMm}
                heightMm={heightMm}
                offsetXMm={offsetX}
                offsetYMm={offsetY}
                printScale={printScale}
                data={sampleData}
                zoom={zoom}
              />
            </div>
          ) : (
            <div className="mx-auto w-fit">
              <div
                ref={canvasRef}
                style={{
                  position: "relative",
                  width: `${canvasWpx}px`,
                  height: `${canvasHpx}px`,
                  background: "#ffffff",
                  boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
                  backgroundImage:
                    gridMm > 0
                      ? `linear-gradient(to right, rgba(148,163,184,0.2) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.2) 1px, transparent 1px)`
                      : undefined,
                  backgroundSize: gridMm > 0 ? `${mmToPx(gridMm) * zoom}px ${mmToPx(gridMm) * zoom}px` : undefined,
                }}
              >
                {/* Background guide image (never printed) */}
                {showBg && bgUrl && (
                  <img
                    src={bgUrl}
                    alt="Template guide"
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                    style={{ opacity: layout.background_opacity }}
                  />
                )}

                {/* Non-printable margin guide */}
                <div
                  className="pointer-events-none absolute border border-dashed border-sky-300"
                  style={{
                    left: `${mmToPx(layout.margin_mm) * zoom}px`,
                    top: `${mmToPx(layout.margin_mm) * zoom}px`,
                    right: `${mmToPx(layout.margin_mm) * zoom}px`,
                    bottom: `${mmToPx(layout.margin_mm) * zoom}px`,
                  }}
                />

                {/* Alignment guides */}
                {guides.x !== undefined && (
                  <div className="pointer-events-none absolute top-0 bottom-0 w-px bg-blue-500" style={{ left: `${mmToPx(guides.x) * zoom}px` }} />
                )}
                {guides.y !== undefined && (
                  <div className="pointer-events-none absolute left-0 right-0 h-px bg-blue-500" style={{ top: `${mmToPx(guides.y) * zoom}px` }} />
                )}

                {/* Draggable Fields */}
                {layout.fields
                  .filter((f) => f.visible)
                  .map((f) => {
                    const isSel = selectedIds.includes(f.id);
                    const inMargin =
                      layout.show_margin_warning &&
                      (f.x_mm < layout.margin_mm ||
                        f.y_mm < layout.margin_mm ||
                        f.x_mm + f.width_mm > widthMm - layout.margin_mm ||
                        f.y_mm + f.height_mm > heightMm - layout.margin_mm);

                    return (
                      <div
                        key={f.id}
                        onPointerDown={(e) => startFieldPointer(e, f, "move")}
                        style={{
                          position: "absolute",
                          left: `${mmToPx(f.x_mm) * zoom}px`,
                          top: `${mmToPx(f.y_mm) * zoom}px`,
                          width: `${mmToPx(f.width_mm) * zoom}px`,
                          height: `${mmToPx(f.height_mm) * zoom}px`,
                          fontFamily: f.font_family,
                          fontSize: `${((f.font_size_pt * layout.font_scale) / 100) * zoom}pt`,
                          fontWeight: f.bold ? 700 : 400,
                          fontStyle: f.italic ? "italic" : "normal",
                          textDecoration: f.underline ? "underline" : "none",
                          textAlign: f.align,
                          color: f.color,
                          cursor: f.locked ? "not-allowed" : "move",
                          userSelect: "none",
                        }}
                        className={`group ${
                          isSel
                            ? "ring-2 ring-blue-600 bg-blue-50/40"
                            : inMargin
                              ? "border border-amber-400 bg-amber-50/30"
                              : "border border-dashed border-slate-300 hover:border-blue-400"
                        }`}
                      >
                        {inMargin && isSel && (
                          <span className="absolute -top-5 left-0 inline-flex items-center gap-0.5 rounded bg-amber-500 px-1 py-0.5 text-[9px] font-medium text-white whitespace-nowrap">
                            <AlertTriangle className="h-2.5 w-2.5" /> Margin warning
                          </span>
                        )}
                        {f.kind === "line" ? (
                          <div className="w-full border-t" style={{ borderColor: f.color }} />
                        ) : f.kind === "box" ? (
                          <div className="h-full w-full border" style={{ borderColor: f.color }} />
                        ) : (
                          <div className="h-full w-full overflow-hidden whitespace-pre-line leading-tight">
                            {formatFieldValue(f, sampleData) || f.label}
                          </div>
                        )}
                        {isSel && !f.locked &&
                          HANDLES.map((h) => (
                            <span
                              key={h}
                              onPointerDown={(e) => startFieldPointer(e, f, h)}
                              className="absolute h-2 w-2 border border-blue-600 bg-white"
                              style={{
                                top: h.includes("n") ? -4 : h.includes("s") ? "calc(100% - 4px)" : "calc(50% - 4px)",
                                left: h.includes("w") ? -4 : h.includes("e") ? "calc(100% - 4px)" : "calc(50% - 4px)",
                                cursor: `${h}-resize`,
                              }}
                            />
                          ))}
                      </div>
                    );
                  })}

                {/* Lines Table Block */}
                {layout.table.visible && (
                  <div
                    onPointerDown={startTableDrag}
                    style={{
                      position: "absolute",
                      left: `${mmToPx(layout.table.x_mm) * zoom}px`,
                      top: `${mmToPx(layout.table.y_mm) * zoom}px`,
                      width: `${mmToPx(layout.table.width_mm) * zoom}px`,
                      height: `${mmToPx(layout.table.row_height_mm * Math.min(4, layout.table.max_rows_per_page)) * zoom}px`,
                      fontFamily: layout.table.font_family,
                      fontSize: `${((layout.table.font_size_pt * layout.font_scale) / 100) * zoom}pt`,
                      cursor: "move",
                    }}
                    className={`bg-sky-50/20 ${tableSelected ? "ring-2 ring-blue-600" : "border border-dashed border-sky-400"}`}
                  >
                    {sampleData.lines.slice(0, 2).map((row, rIdx) => (
                      <div
                        key={rIdx}
                        style={{
                          position: "relative",
                          height: `${mmToPx(layout.table.row_height_mm) * zoom}px`,
                        }}
                      >
                        {layout.table.columns
                          .filter((c) => c.visible)
                          .map((c) => (
                            <span
                              key={c.key}
                              style={{
                                position: "absolute",
                                left: `${mmToPx(c.x_mm - layout.table.x_mm) * zoom}px`,
                                width: `${mmToPx(c.width_mm) * zoom}px`,
                                textAlign: c.align,
                                overflow: "hidden",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {(row as unknown as Record<string, string>)[c.key]}
                            </span>
                          ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>

        {/* Right Panel: Properties */}
        <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-l bg-card p-3 text-xs space-y-4">
          {primaryField ? (
            <>
              <div className="flex items-center justify-between border-b pb-2">
                <span className="font-semibold">{primaryField.label}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => updateField(primaryField.id, { locked: !primaryField.locked })}
                    title={primaryField.locked ? "Unlock" : "Lock"}
                    className="rounded p-1 hover:bg-muted"
                  >
                    {primaryField.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                  </button>
                  {primaryField.category === "custom" && (
                    <button
                      type="button"
                      onClick={() => {
                        commitLayout({
                          ...layout,
                          fields: layout.fields.filter((f) => f.id !== primaryField.id),
                        });
                        setSelectedIds([]);
                      }}
                      className="rounded p-1 text-destructive hover:bg-muted"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {primaryField.kind === "text" && (
                <div>
                  <Label className="text-[11px]">Static text</Label>
                  <Input
                    className="mt-1 h-8 text-xs"
                    value={primaryField.static_text ?? ""}
                    onChange={(e) => updateField(primaryField.id, { static_text: e.target.value })}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-[11px]">X (mm)</Label>
                  <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={primaryField.x_mm} onChange={(e) => updateField(primaryField.id, { x_mm: parseFloat(e.target.value) || 0 })} />
                </div>
                <div>
                  <Label className="text-[11px]">Y (mm)</Label>
                  <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={primaryField.y_mm} onChange={(e) => updateField(primaryField.id, { y_mm: parseFloat(e.target.value) || 0 })} />
                </div>
                <div>
                  <Label className="text-[11px]">Width (mm)</Label>
                  <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={primaryField.width_mm} onChange={(e) => updateField(primaryField.id, { width_mm: Math.max(1, parseFloat(e.target.value) || 1) })} />
                </div>
                <div>
                  <Label className="text-[11px]">Height (mm)</Label>
                  <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={primaryField.height_mm} onChange={(e) => updateField(primaryField.id, { height_mm: Math.max(0.5, parseFloat(e.target.value) || 0.5) })} />
                </div>
              </div>

              <div className="space-y-2 border-t pt-3">
                <Label className="text-[11px] font-semibold">Typography</Label>
                <div className="grid grid-cols-3 gap-1.5">
                  <select
                    value={primaryField.font_family}
                    onChange={(e) => updateField(primaryField.id, { font_family: e.target.value })}
                    className="col-span-2 h-8 rounded-[6px] border bg-background px-1.5 text-xs"
                  >
                    {FONT_FAMILIES.map((ff) => (
                      <option key={ff} value={ff}>{ff}</option>
                    ))}
                  </select>
                  <Input
                    type="number"
                    min="4"
                    max="72"
                    className="h-8 text-xs"
                    value={primaryField.font_size_pt}
                    onChange={(e) => updateField(primaryField.id, { font_size_pt: parseFloat(e.target.value) || 8 })}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <Button type="button" size="icon" variant={primaryField.bold ? "secondary" : "outline"} className="h-7 w-7" onClick={() => updateField(primaryField.id, { bold: !primaryField.bold })}>
                    <Bold className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" size="icon" variant={primaryField.italic ? "secondary" : "outline"} className="h-7 w-7" onClick={() => updateField(primaryField.id, { italic: !primaryField.italic })}>
                    <Italic className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" size="icon" variant={primaryField.underline ? "secondary" : "outline"} className="h-7 w-7" onClick={() => updateField(primaryField.id, { underline: !primaryField.underline })}>
                    <Underline className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" size="icon" variant={primaryField.align === "left" ? "secondary" : "outline"} className="ml-1 h-7 w-7" onClick={() => updateField(primaryField.id, { align: "left" })}>
                    <AlignLeft className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" size="icon" variant={primaryField.align === "center" ? "secondary" : "outline"} className="h-7 w-7" onClick={() => updateField(primaryField.id, { align: "center" })}>
                    <AlignCenter className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" size="icon" variant={primaryField.align === "right" ? "secondary" : "outline"} className="h-7 w-7" onClick={() => updateField(primaryField.id, { align: "right" })}>
                    <AlignRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => updateField(primaryField.id, { color: c })}
                      className={`h-5 w-5 rounded-full border ${primaryField.color === c ? "ring-2 ring-primary ring-offset-1" : ""}`}
                      style={{ background: c }}
                    />
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <Label className="text-[11px]">Prefix</Label>
                    <Input className="mt-1 h-7 text-xs" value={primaryField.prefix} onChange={(e) => updateField(primaryField.id, { prefix: e.target.value })} />
                  </div>
                  <div>
                    <Label className="text-[11px]">Suffix</Label>
                    <Input className="mt-1 h-7 text-xs" value={primaryField.suffix} onChange={(e) => updateField(primaryField.id, { suffix: e.target.value })} />
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full rounded-[6px] text-xs"
                  onClick={() =>
                    commitLayout({
                      ...layout,
                      fields: layout.fields.map((f) => ({
                        ...f,
                        font_family: primaryField.font_family,
                        font_size_pt: primaryField.font_size_pt,
                      })),
                    })
                  }
                >
                  <Copy className="mr-1 h-3 w-3" /> Apply font to all fields
                </Button>
              </div>
            </>
          ) : tableSelected ? (
            <div className="space-y-3">
              <div className="border-b pb-2 font-semibold">Items Table Properties</div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-[11px]">Start Y (mm)</Label>
                  <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={layout.table.y_mm} onChange={(e) => commitLayout({ ...layout, table: { ...layout.table, y_mm: parseFloat(e.target.value) || 0 } })} />
                </div>
                <div>
                  <Label className="text-[11px]">Row height (mm)</Label>
                  <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={layout.table.row_height_mm} onChange={(e) => commitLayout({ ...layout, table: { ...layout.table, row_height_mm: Math.max(2, parseFloat(e.target.value) || 4.5) } })} />
                </div>
                <div>
                  <Label className="text-[11px]">Max rows / page</Label>
                  <Input type="number" min="1" max="60" className="mt-1 h-8 text-xs" value={layout.table.max_rows_per_page} onChange={(e) => commitLayout({ ...layout, table: { ...layout.table, max_rows_per_page: Math.max(1, parseInt(e.target.value, 10) || 14) } })} />
                </div>
                <div>
                  <Label className="text-[11px]">Font size (pt)</Label>
                  <Input type="number" min="4" max="24" className="mt-1 h-8 text-xs" value={layout.table.font_size_pt} onChange={(e) => commitLayout({ ...layout, table: { ...layout.table, font_size_pt: parseFloat(e.target.value) || 8 } })} />
                </div>
              </div>
              <label className="flex items-center gap-2">
                <Checkbox checked={layout.table.show_header} onCheckedChange={(v) => commitLayout({ ...layout, table: { ...layout.table, show_header: Boolean(v) } })} />
                Show table header row
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={layout.table.repeat_header_on_pages} onCheckedChange={(v) => commitLayout({ ...layout, table: { ...layout.table, repeat_header_on_pages: Boolean(v) } })} />
                Repeat header fields on every page
              </label>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="text-muted-foreground">
                Click any field on the canvas to edit its position, size, and typography.
              </div>
              <div className="space-y-2 border-t pt-3">
                <div className="font-semibold">Print Calibration & Guide</div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-[11px]">Offset X (mm)</Label>
                    <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={offsetX} onChange={(e) => { setOffsetX(parseFloat(e.target.value) || 0); setDirty(true); }} />
                  </div>
                  <div>
                    <Label className="text-[11px]">Offset Y (mm)</Label>
                    <Input type="number" step="0.5" className="mt-1 h-8 text-xs" value={offsetY} onChange={(e) => { setOffsetY(parseFloat(e.target.value) || 0); setDirty(true); }} />
                  </div>
                  <div>
                    <Label className="text-[11px]">Print scale %</Label>
                    <Input type="number" min="50" max="150" className="mt-1 h-8 text-xs" value={printScale} onChange={(e) => { setPrintScale(parseFloat(e.target.value) || 100); setDirty(true); }} />
                  </div>
                  <div>
                    <Label className="text-[11px]">Font scale %</Label>
                    <Input type="number" min="50" max="200" className="mt-1 h-8 text-xs" value={layout.font_scale} onChange={(e) => commitLayout({ ...layout, font_scale: parseFloat(e.target.value) || 100 })} />
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-1">
                  <Checkbox checked={isDefault} onCheckedChange={(v) => { setIsDefault(Boolean(v)); setDirty(true); }} />
                  Set as default for {docType}
                </label>
                <div className="space-y-1.5 border-t pt-2">
                  <Label className="text-[11px]">Background scan guide (never printed)</Label>
                  <label className="flex cursor-pointer items-center justify-center rounded-[6px] border border-dashed p-2 text-center hover:bg-muted/30">
                    <Upload className="mr-1.5 h-3.5 w-3.5" /> Upload PNG/JPG guide
                    <input type="file" accept="image/*" className="hidden" onChange={(e) => void handleBgUpload(e.target.files?.[0] ?? null)} />
                  </label>
                  {bgUrl && (
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5">
                        <Checkbox checked={showBg} onCheckedChange={(v) => setShowBg(Boolean(v))} /> Show
                      </label>
                      <input
                        type="range"
                        min="0.1"
                        max="0.9"
                        step="0.05"
                        value={layout.background_opacity}
                        onChange={(e) => commitLayout({ ...layout, background_opacity: parseFloat(e.target.value) })}
                        className="w-28"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Fit-to-Paper Dialog */}
      <Dialog open={!!paperModal} onOpenChange={(o) => !o && setPaperModal(null)}>
        <DialogContent className="max-w-md rounded-[10px]">
          <DialogHeader>
            <DialogTitle>Scale layout to new paper?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            New paper size: {paperModal?.nextW} × {paperModal?.nextH} mm. Choose how to adjust existing field positions:
          </p>
          <div className="flex flex-col gap-2 pt-2">
            <Button onClick={() => applyPaperChange("independent")} className="rounded-[6px]">
              Scale X and Y independently to fit paper
            </Button>
            <Button variant="outline" onClick={() => applyPaperChange("proportional")} className="rounded-[6px]">
              Scale uniformly (preserve aspect ratio)
            </Button>
            <Button variant="ghost" onClick={() => applyPaperChange("keep")} className="rounded-[6px]">
              Keep current mm positions
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Print Portal for Preview / Test Page */}
      {(mode === "preview" || testPrintOpen) &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="layout-print-portal hidden print:block">
            <style>{`
              @media print {
                @page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }
                body > *:not(.layout-print-portal) { display: none !important; }
                .layout-print-portal { display: block !important; background: #fff !important; }
                .layout-print-portal .break-after-page { page-break-after: always; break-after: page; }
              }
            `}</style>
            <LayoutPrintRenderer
              layout={layout}
              widthMm={widthMm}
              heightMm={heightMm}
              offsetXMm={offsetX}
              offsetYMm={offsetY}
              printScale={printScale}
              data={sampleData}
              forPrint
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
