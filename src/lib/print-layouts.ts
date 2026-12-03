import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { formatDocxDate, formatDocxMoney } from "@/lib/docx-templates";

export type LayoutDocType = "invoice" | "sales_receipt" | "purchase_order";
export type PaperKey = "letter" | "legal" | "a4" | "half_letter" | "custom";
export type Orientation = "portrait" | "landscape";

export const PAPER_PRESETS: Record<PaperKey, { label: string; widthMm: number; heightMm: number }> = {
  letter: { label: "Letter (8.5 × 11 in)", widthMm: 215.9, heightMm: 279.4 },
  legal: { label: "Legal (8.5 × 14 in)", widthMm: 215.9, heightMm: 355.6 },
  a4: { label: "A4 (210 × 297 mm)", widthMm: 210, heightMm: 297 },
  half_letter: { label: "Half-letter (8.5 × 5.5 in)", widthMm: 215.9, heightMm: 139.7 },
  custom: { label: "Custom (mm)", widthMm: 215.9, heightMm: 279.4 },
};

export const FONT_FAMILIES = [
  "Times New Roman",
  "Arial",
  "Calibri",
  "Courier New",
  "Roboto",
  "Verdana",
  "Tahoma",
  "Georgia",
] as const;

export const PrintLayoutFieldSchema = z.object({
  id: z.string(),
  key: z.string(),
  label: z.string(),
  category: z.enum(["header", "party", "totals", "custom"]),
  kind: z.enum(["field", "text", "line", "box", "image"]).default("field"),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  x_mm: z.number(),
  y_mm: z.number(),
  width_mm: z.number().min(1),
  height_mm: z.number().min(0.5),
  font_family: z.string().default("Times New Roman"),
  font_size_pt: z.number().min(4).max(72).default(8),
  bold: z.boolean().default(false),
  italic: z.boolean().default(false),
  underline: z.boolean().default(false),
  align: z.enum(["left", "center", "right", "justify"]).default("left"),
  valign: z.enum(["top", "middle", "bottom"]).default("top"),
  letter_spacing: z.number().default(0),
  line_height: z.number().default(1.2),
  uppercase: z.boolean().default(false),
  color: z.string().default("#000000"),
  prefix: z.string().default(""),
  suffix: z.string().default(""),
  number_format: z.enum(["none", "currency", "integer"]).default("none"),
  date_format: z.enum(["MM/DD/YYYY", "DD/MM/YYYY", "Mon DD, YYYY"]).default("MM/DD/YYYY"),
  wrap: z.boolean().default(true),
  max_lines: z.number().int().min(1).max(20).default(4),
  shrink_to_fit: z.boolean().default(false),
  static_text: z.string().optional(),
  image_url: z.string().optional(),
});

export const PrintLayoutTableColSchema = z.object({
  key: z.string(),
  label: z.string(),
  x_mm: z.number(),
  width_mm: z.number().min(2),
  align: z.enum(["left", "center", "right"]).default("left"),
  visible: z.boolean().default(true),
  font_size_pt: z.number().optional(),
});

export const PrintLayoutTableSchema = z.object({
  visible: z.boolean().default(true),
  x_mm: z.number(),
  y_mm: z.number(),
  header_y_mm: z.number(),
  width_mm: z.number().min(10),
  row_height_mm: z.number().min(2).default(4.5),
  max_rows_per_page: z.number().int().min(1).max(60).default(14),
  show_header: z.boolean().default(false),
  repeat_header_on_pages: z.boolean().default(false),
  font_family: z.string().default("Times New Roman"),
  font_size_pt: z.number().min(4).max(24).default(8),
  columns: z.array(PrintLayoutTableColSchema),
});

export const PrintLayoutJsonSchema = z.object({
  margin_mm: z.number().min(0).max(30).default(5),
  font_scale: z.number().min(50).max(200).default(100),
  show_margin_warning: z.boolean().default(true),
  background_opacity: z.number().min(0).max(1).default(0.35),
  background_x_mm: z.number().default(0),
  background_y_mm: z.number().default(0),
  background_scale: z.number().default(100),
  fields: z.array(PrintLayoutFieldSchema),
  table: PrintLayoutTableSchema,
});

export type PrintLayoutField = z.infer<typeof PrintLayoutFieldSchema>;
export type PrintLayoutTableCol = z.infer<typeof PrintLayoutTableColSchema>;
export type PrintLayoutTable = z.infer<typeof PrintLayoutTableSchema>;
export type PrintLayoutJson = z.infer<typeof PrintLayoutJsonSchema>;

export interface PrintLayoutRecord {
  id: string;
  company_id: string;
  name: string;
  doc_type: LayoutDocType;
  paper: PaperKey;
  orientation: Orientation;
  width_mm: number;
  height_mm: number;
  layout: PrintLayoutJson;
  offset_x_mm: number;
  offset_y_mm: number;
  print_scale: number;
  background_path: string | null;
  is_default: boolean;
  version: number;
  updated_at?: string;
}

export function mmToPx(mm: number, dpi = 96): number {
  return (mm * dpi) / 25.4;
}

export function pxToMm(px: number, dpi = 96): number {
  return (px * 25.4) / dpi;
}

export function snapMm(value: number, gridMm: number): number {
  if (gridMm <= 0) return Math.round(value * 10) / 10;
  return Math.round(value / gridMm) * gridMm;
}

export function paginateLines<T>(lines: T[], maxRowsPerPage: number): T[][] {
  const size = Math.max(1, maxRowsPerPage);
  if (lines.length === 0) return [[]];
  const pages: T[][] = [];
  for (let i = 0; i < lines.length; i += size) {
    pages.push(lines.slice(i, i + size));
  }
  return pages;
}

export function scaleLayoutToPaper(
  layout: PrintLayoutJson,
  oldWidthMm: number,
  oldHeightMm: number,
  newWidthMm: number,
  newHeightMm: number,
  uniform = false,
): PrintLayoutJson {
  const rawSx = oldWidthMm > 0 ? newWidthMm / oldWidthMm : 1;
  const rawSy = oldHeightMm > 0 ? newHeightMm / oldHeightMm : 1;
  const sx = uniform ? Math.min(rawSx, rawSy) : rawSx;
  const sy = uniform ? Math.min(rawSx, rawSy) : rawSy;
  const r1 = (n: number) => Math.round(n * 10) / 10;

  return {
    ...layout,
    fields: layout.fields.map((f) => ({
      ...f,
      x_mm: r1(f.x_mm * sx),
      y_mm: r1(f.y_mm * sy),
      width_mm: Math.max(2, r1(f.width_mm * sx)),
      height_mm: Math.max(1, r1(f.height_mm * sy)),
    })),
    table: {
      ...layout.table,
      x_mm: r1(layout.table.x_mm * sx),
      y_mm: r1(layout.table.y_mm * sy),
      header_y_mm: r1(layout.table.header_y_mm * sy),
      width_mm: Math.max(10, r1(layout.table.width_mm * sx)),
      row_height_mm: Math.max(2, r1(layout.table.row_height_mm * sy)),
      columns: layout.table.columns.map((c) => ({
        ...c,
        x_mm: r1(c.x_mm * sx),
        width_mm: Math.max(2, r1(c.width_mm * sx)),
      })),
    },
  };
}

function makeField(
  partial: Partial<PrintLayoutField> & Pick<PrintLayoutField, "id" | "key" | "label" | "category" | "x_mm" | "y_mm" | "width_mm" | "height_mm">,
): PrintLayoutField {
  return PrintLayoutFieldSchema.parse(partial);
}

export function getDefaultLayout(docType: LayoutDocType): PrintLayoutJson {
  if (docType === "purchase_order") {
    return PrintLayoutJsonSchema.parse({
      margin_mm: 5,
      font_scale: 100,
      show_margin_warning: true,
      fields: [
        makeField({ id: "logo", key: "CompanyLogo", label: "Company logo", category: "header", kind: "image", x_mm: 12.7, y_mm: 22, width_mm: 86.6, height_mm: 16.8 }),
        makeField({ id: "title", key: "Title", label: "Title", category: "header", x_mm: 165, y_mm: 27, width_mm: 37, height_mm: 7, font_family: "Arial", font_size_pt: 12, bold: true, align: "right" }),
        makeField({ id: "date", key: "Date", label: "Date", category: "header", x_mm: 143, y_mm: 36, width_mm: 30, height_mm: 5, font_family: "Arial", font_size_pt: 8 }),
        makeField({ id: "ref", key: "RefNumber", label: "PO number", category: "header", x_mm: 175, y_mm: 36, width_mm: 28, height_mm: 5, font_family: "Arial", font_size_pt: 8, bold: true }),
        makeField({ id: "terms", key: "Terms", label: "Terms", category: "header", x_mm: 160, y_mm: 46, width_mm: 40, height_mm: 5, font_family: "Arial", font_size_pt: 8 }),
        makeField({ id: "vendor_addr", key: "VendorAddress", label: "Vendor address", category: "party", x_mm: 14.6, y_mm: 57.5, width_mm: 95, height_mm: 20, font_family: "Arial", font_size_pt: 8 }),
        makeField({ id: "ship_to", key: "ShipTo", label: "Delivered to", category: "party", x_mm: 134.7, y_mm: 57.5, width_mm: 68, height_mm: 20, font_family: "Arial", font_size_pt: 8 }),
        makeField({ id: "total", key: "Total", label: "Total", category: "totals", x_mm: 172, y_mm: 106, width_mm: 30, height_mm: 6, font_family: "Arial", font_size_pt: 8, bold: true, align: "right", prefix: "₱", number_format: "currency" }),
        makeField({ id: "vendor_msg", key: "VendorMessage", label: "Vendor message", category: "totals", x_mm: 12.7, y_mm: 111, width_mm: 190, height_mm: 10, font_family: "Arial", font_size_pt: 7 }),
        makeField({ id: "prep", key: "PreparedBy", label: "Prepared by", category: "totals", x_mm: 12.7, y_mm: 125, width_mm: 55, height_mm: 5, font_family: "Arial", font_size_pt: 7 }),
        makeField({ id: "appr", key: "ApprovedBy", label: "Approved by", category: "totals", x_mm: 161.7, y_mm: 125, width_mm: 45, height_mm: 5, font_family: "Arial", font_size_pt: 7 }),
      ],
      table: {
        visible: true,
        x_mm: 14.7,
        header_y_mm: 82,
        y_mm: 87,
        width_mm: 187.3,
        row_height_mm: 4.5,
        max_rows_per_page: 14,
        show_header: true,
        repeat_header_on_pages: false,
        font_family: "Arial",
        font_size_pt: 7,
        columns: [
          { key: "ItemSku", label: "Item", x_mm: 14.7, width_mm: 30, align: "left", visible: true },
          { key: "Description", label: "Description", x_mm: 46.3, width_mm: 80, align: "left", visible: true },
          { key: "PartNo", label: "Part #", x_mm: 127, width_mm: 3, align: "left", visible: false },
          { key: "Qty", label: "Qty", x_mm: 130.6, width_mm: 18, align: "right", visible: true },
          { key: "Rate", label: "Cost", x_mm: 151.6, width_mm: 22, align: "right", visible: true },
          { key: "Amount", label: "Amount", x_mm: 172, width_mm: 30, align: "right", visible: true },
        ],
      },
    });
  }

  // Invoice & Sales Receipt share Charge Invoice / Cash Invoice default Letter layout
  return PrintLayoutJsonSchema.parse({
    margin_mm: 5,
    font_scale: 100,
    show_margin_warning: true,
    fields: [
      makeField({ id: "date", key: "Date", label: "Date", category: "header", x_mm: 180, y_mm: 46, width_mm: 30, height_mm: 5, font_size_pt: 8 }),
      makeField({ id: "bill_to", key: "BillTo", label: "Customer / BillTo", category: "party", x_mm: 60, y_mm: 49, width_mm: 75, height_mm: 22, font_size_pt: 8 }),
      makeField({ id: "terms", key: "Terms", label: "Terms", category: "header", x_mm: 158, y_mm: 53, width_mm: 40, height_mm: 4.5, font_size_pt: 8 }),
      makeField({ id: "due_date", key: "DueDate", label: "Due date", category: "header", x_mm: 158, y_mm: 56.5, width_mm: 40, height_mm: 4.5, font_size_pt: 8 }),
      makeField({ id: "cust_po", key: "CustomerPO", label: "Customer PO", category: "header", x_mm: 158, y_mm: 60, width_mm: 40, height_mm: 4.5, font_size_pt: 8 }),
      makeField({ id: "ref_no", key: "RefNumber", label: "Reference number", category: "header", x_mm: 84, y_mm: 159, width_mm: 35, height_mm: 4.5, font_size_pt: 8 }),
      makeField({ id: "sales_rep", key: "SalesRep", label: "Sales rep", category: "header", x_mm: 84, y_mm: 163, width_mm: 40, height_mm: 4.5, font_size_pt: 8 }),
      makeField({ id: "tot_vat_inc", key: "TotalSalesVatInclusive", label: "Total Sales (VAT Inc.)", category: "totals", x_mm: 160, y_mm: 164, width_mm: 42, height_mm: 4.5, font_size_pt: 8, align: "right", prefix: "₱", number_format: "currency" }),
      makeField({ id: "less_vat", key: "LessVAT", label: "Less: VAT", category: "totals", x_mm: 160, y_mm: 168.5, width_mm: 42, height_mm: 4.5, font_size_pt: 8, align: "right", prefix: "₱", number_format: "currency" }),
      makeField({ id: "net_vat", key: "NetOfVAT", label: "Amount: Net of VAT", category: "totals", x_mm: 160, y_mm: 173, width_mm: 42, height_mm: 4.5, font_size_pt: 8, align: "right", prefix: "₱", number_format: "currency" }),
      makeField({ id: "wht1", key: "WithholdingTax1Amount", label: "Withholding Tax 1", category: "totals", x_mm: 160, y_mm: 177.5, width_mm: 42, height_mm: 4.5, font_size_pt: 8, align: "right", prefix: "₱", number_format: "currency" }),
      makeField({ id: "wht2", key: "WithholdingTax2Amount", label: "Withholding Tax 2", category: "totals", x_mm: 160, y_mm: 182, width_mm: 42, height_mm: 4.5, font_size_pt: 8, align: "right", prefix: "₱", number_format: "currency" }),
      makeField({ id: "tot_due", key: "TotalAmountDue", label: "Total Amount Due", category: "totals", x_mm: 160, y_mm: 187, width_mm: 42, height_mm: 5, font_size_pt: 8, bold: true, align: "right", prefix: "₱", number_format: "currency" }),
    ],
    table: {
      visible: true,
      x_mm: 13,
      header_y_mm: 86,
      y_mm: 91,
      width_mm: 190,
      row_height_mm: 4.5,
      max_rows_per_page: 14,
      show_header: false,
      repeat_header_on_pages: false,
      font_family: "Times New Roman",
      font_size_pt: 8,
      columns: [
        { key: "ItemSku", label: "Item", x_mm: 13.8, width_mm: 25, align: "left", visible: true },
        { key: "Description", label: "Description", x_mm: 39.8, width_mm: 98, align: "left", visible: true },
        { key: "Qty", label: "Qty", x_mm: 141.6, width_mm: 15, align: "right", visible: true },
        { key: "Rate", label: "Unit price", x_mm: 161, width_mm: 20, align: "right", visible: true },
        { key: "Amount", label: "Amount", x_mm: 181, width_mm: 22, align: "right", visible: true },
      ],
    },
  });
}

export const FIELD_CATALOG_BY_TYPE: Record<LayoutDocType, { key: string; label: string; category: "header" | "party" | "totals" }[]> = {
  invoice: [
    { key: "RefNumber", label: "Reference number", category: "header" },
    { key: "Date", label: "Date", category: "header" },
    { key: "Terms", label: "Terms", category: "header" },
    { key: "DueDate", label: "Due date", category: "header" },
    { key: "CustomerPO", label: "Customer PO", category: "header" },
    { key: "SalesRep", label: "Sales rep", category: "header" },
    { key: "Comment", label: "Comment", category: "header" },
    { key: "CustomerMessage", label: "Customer message", category: "header" },
    { key: "PartyName", label: "Customer name", category: "party" },
    { key: "PartyTIN", label: "Customer TIN", category: "party" },
    { key: "BillTo", label: "Customer address (BillTo)", category: "party" },
    { key: "ShipTo", label: "Ship to", category: "party" },
    { key: "TotalSalesVatInclusive", label: "Total Sales (VAT Inclusive)", category: "totals" },
    { key: "LessVAT", label: "Less: VAT", category: "totals" },
    { key: "NetOfVAT", label: "Amount: Net of VAT", category: "totals" },
    { key: "VatableSales", label: "VATable sales", category: "totals" },
    { key: "VatExemptSales", label: "VAT-exempt sales", category: "totals" },
    { key: "ZeroRatedSales", label: "Zero-rated sales", category: "totals" },
    { key: "DiscountAmount", label: "Discount (SC/PWD)", category: "totals" },
    { key: "WithholdingTax1", label: "Withholding Tax 1 (alias)", category: "totals" },
    { key: "WithholdingTax1Rate", label: "Withholding Tax 1 Rate (%)", category: "totals" },
    { key: "WithholdingTax1Amount", label: "Withholding Tax 1", category: "totals" },
    { key: "WithholdingTax2", label: "Withholding Tax 2 (alias)", category: "totals" },
    { key: "WithholdingTax2Rate", label: "Withholding Tax 2 Rate (%)", category: "totals" },
    { key: "WithholdingTax2Amount", label: "Withholding Tax 2", category: "totals" },
    { key: "TotalAmountDue", label: "Total Amount Due", category: "totals" },
    { key: "Subtotal", label: "Subtotal", category: "totals" },
    { key: "TaxAmount", label: "Tax", category: "totals" },
    { key: "Total", label: "Total", category: "totals" },
    { key: "Deposit", label: "Deposit", category: "totals" },
    { key: "Balance", label: "Balance", category: "totals" },
    { key: "CompanyName", label: "Company name", category: "header" },
    { key: "CompanyTIN", label: "Company TIN", category: "header" },
  ],
  sales_receipt: [
    { key: "RefNumber", label: "Sales receipt no.", category: "header" },
    { key: "Date", label: "Date", category: "header" },
    { key: "PaymentMethod", label: "Payment method", category: "header" },
    { key: "SalesRep", label: "Sales rep", category: "header" },
    { key: "CustomerPO", label: "Customer PO", category: "header" },
    { key: "Comment", label: "Comment", category: "header" },
    { key: "PartyName", label: "Customer name", category: "party" },
    { key: "PartyTIN", label: "Customer TIN", category: "party" },
    { key: "BillTo", label: "Customer address (BillTo)", category: "party" },
    { key: "ShipTo", label: "Ship to", category: "party" },
    { key: "TotalSalesVatInclusive", label: "Total Sales (VAT Inclusive)", category: "totals" },
    { key: "LessVAT", label: "Less: VAT", category: "totals" },
    { key: "NetOfVAT", label: "Amount: Net of VAT", category: "totals" },
    { key: "WithholdingTax1", label: "Withholding Tax 1", category: "totals" },
    { key: "WithholdingTax1Rate", label: "Withholding Tax 1 Rate (%)", category: "totals" },
    { key: "WithholdingTax1Amount", label: "Withholding Tax 1 Amount", category: "totals" },
    { key: "WithholdingTax2", label: "Withholding Tax 2", category: "totals" },
    { key: "WithholdingTax2Rate", label: "Withholding Tax 2 Rate (%)", category: "totals" },
    { key: "WithholdingTax2Amount", label: "Withholding Tax 2 Amount", category: "totals" },
    { key: "TotalAmountDue", label: "Total Amount Due", category: "totals" },
    { key: "Subtotal", label: "Subtotal", category: "totals" },
    { key: "TaxAmount", label: "Tax", category: "totals" },
    { key: "Total", label: "Total", category: "totals" },
  ],
  purchase_order: [
    { key: "Title", label: "Title", category: "header" },
    { key: "RefNumber", label: "PO number", category: "header" },
    { key: "Date", label: "Date", category: "header" },
    { key: "Terms", label: "Terms", category: "header" },
    { key: "PartyName", label: "Vendor name", category: "party" },
    { key: "VendorAddress", label: "Vendor address", category: "party" },
    { key: "PartyTIN", label: "Vendor TIN", category: "party" },
    { key: "ShipTo", label: "Delivered to (ShipTo)", category: "party" },
    { key: "Subtotal", label: "Subtotal", category: "totals" },
    { key: "TaxAmount", label: "Input VAT", category: "totals" },
    { key: "Total", label: "Total", category: "totals" },
    { key: "VendorMessage", label: "Vendor message", category: "totals" },
    { key: "PreparedBy", label: "Prepared by", category: "totals" },
    { key: "ApprovedBy", label: "Approved by", category: "totals" },
    { key: "CompanyName", label: "Company name", category: "header" },
    { key: "CompanyTIN", label: "Company TIN", category: "header" },
  ],
};

export interface LayoutRenderLine {
  ItemSku: string;
  Description: string;
  PartNo: string;
  Qty: string;
  Rate: string;
  Amount: string;
}

export interface LayoutRenderData {
  values: Record<string, string | number | null | undefined>;
  lines: LayoutRenderLine[];
}

export function getSampleLayoutData(docType: LayoutDocType): LayoutRenderData {
  return {
    values: {
      Title: docType === "purchase_order" ? "Purchase Order" : docType === "sales_receipt" ? "Sales Receipt" : "Sales Invoice",
      RefNumber: docType === "purchase_order" ? "PO-00412" : "000123",
      Date: "2026-12-03",
      DueDate: "2027-01-02",
      Terms: "Net 30",
      CustomerPO: "CPO-99201",
      SalesRep: "Juan Dela Cruz",
      PaymentMethod: "Cash",
      PartyName: "Acme Corporation Philippines Inc.",
      PartyTIN: "123-456-789-00000",
      BillTo: "Acme Corporation Philippines Inc.\n123 Business Boulevard, Makati City, Metro Manila",
      VendorAddress: "Acme Supply Co.\n456 Industrial Ave., Davao City",
      ShipTo: "Matina Warehouse\nDavao City",
      TotalSalesVatInclusive: 54500,
      LessVAT: 5839.29,
      NetOfVAT: 48660.71,
      VatableSales: 48660.71,
      VatExemptSales: 0,
      ZeroRatedSales: 0,
      DiscountAmount: 0,
      WithholdingTax1Amount: 486.61,
      WithholdingTax2Amount: 0,
      TotalAmountDue: 54013.39,
      Subtotal: 48660.71,
      TaxAmount: 5839.29,
      Total: 54500,
      Deposit: 0,
      Balance: 54013.39,
      VendorMessage: "Please deliver within 5 business days.",
      PreparedBy: "Admin",
      ApprovedBy: "Manager",
      CompanyName: "Davao Unistar Enterprises",
      CompanyTIN: "000-111-222-00000",
    },
    lines: [
      { ItemSku: "HD.20.11-300", Description: "HDPE Pipe 20mm ISO SDR 11 x 300 mtrs", PartNo: "P-20", Qty: "5", Rate: "6,000.00", Amount: "30,000.00" },
      { ItemSku: "HD.32.11-100", Description: "HDPE Pipe 32mm ISO SDR 11 x 100 mtrs", PartNo: "P-32", Qty: "5", Rate: "4,900.00", Amount: "24,500.00" },
    ],
  };
}

export function formatFieldValue(field: PrintLayoutField, data: LayoutRenderData): string {
  if (field.kind === "text") return field.static_text ?? field.label;
  if (field.kind === "line" || field.kind === "box" || field.kind === "image") return "";
  const raw = data.values[field.key];
  if (raw === null || raw === undefined || raw === "") return "";

  let formatted = String(raw);
  if (field.key.toLowerCase().includes("date") && typeof raw === "string") {
    if (field.date_format === "MM/DD/YYYY") formatted = formatDocxDate(raw);
    else if (field.date_format === "DD/MM/YYYY") {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
      formatted = m ? `${m[3]}/${m[2]}/${m[1]}` : raw;
    } else {
      const d = new Date(raw);
      formatted = Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
    }
  } else if (field.number_format === "currency" && !Number.isNaN(Number(raw))) {
    formatted = formatDocxMoney(Number(raw));
  } else if (field.number_format === "integer" && !Number.isNaN(Number(raw))) {
    formatted = String(Math.round(Number(raw)));
  }

  if (field.uppercase) formatted = formatted.toUpperCase();
  return `${field.prefix}${formatted}${field.suffix}`;
}

export async function fetchLayoutRenderDataForTxn(
  txnId: string,
  docType: LayoutDocType,
  company: { name: string; tin: string | null },
): Promise<LayoutRenderData> {
  const { data: txn, error } = await supabase.from("transactions").select("*").eq("id", txnId).single();
  if (error || !txn) throw new Error(error?.message ?? "Transaction not found");
  const t = txn as Record<string, any>;

  const { data: txnLines } = await supabase
    .from("transaction_lines")
    .select("*, item:items(sku, name, uom)")
    .eq("transaction_id", txnId)
    .order("line_no");

  let partyTin = "";
  let billTo = t["billing_address"] ?? t["bill_to"] ?? "";
  if (t["party_id"]) {
    const table = docType === "purchase_order" ? "vendors" : "customers";
    const { data: party } = await supabase.from(table).select("tin, registered_address").eq("id", t["party_id"]).maybeSingle();
    if (party) {
      partyTin = party.tin ?? "";
      if (!billTo) billTo = party.registered_address ?? "";
    }
  }

  const total = Number(t["total"] ?? 0);
  const vat = Number(t["vat_amount"] ?? 0);
  const netOfVat =
    Number(t["vatable_sales"] ?? 0) + Number(t["vat_exempt_sales"] ?? 0) + Number(t["zero_rated_sales"] ?? 0) ||
    Math.max(0, total - vat);
  const wht1 = Number(t["wht1_amount"] ?? 0);
  const wht2 = Number(t["wht2_amount"] ?? 0);
  const ewt = Number(t["ewt_amount"] ?? 0);

  return {
    values: {
      Title: docType === "purchase_order" ? "Purchase Order" : docType === "sales_receipt" ? "Sales Receipt" : "Sales Invoice",
      RefNumber: t["ref_no"] ?? "",
      Date: t["txn_date"] ?? "",
      DueDate: t["due_date"] ?? "",
      Terms: t["terms"] ?? "",
      CustomerPO: t["customer_po"] ?? t["po_reference"] ?? "",
      SalesRep: t["sales_rep"] ?? "",
      PaymentMethod: t["payment_method"] ?? "",
      PartyName: t["party_name"] ?? "",
      PartyTIN: partyTin,
      BillTo: billTo,
      VendorAddress: billTo,
      ShipTo: t["shipping_address"] ?? t["ship_to"] ?? billTo,
      TotalSalesVatInclusive: total,
      LessVAT: vat,
      NetOfVAT: netOfVat,
      VatableSales: Number(t["vatable_sales"] ?? netOfVat),
      VatExemptSales: Number(t["vat_exempt_sales"] ?? 0),
      ZeroRatedSales: Number(t["zero_rated_sales"] ?? 0),
      DiscountAmount: Number(t["discount_amount"] ?? 0),
      WithholdingTax1: wht1 || (wht2 > 0 ? 0 : ewt),
      WithholdingTax1Rate: `${Number(t["wht1_rate"] ?? 0)}%`,
      WithholdingTax1Amount: wht1 || (wht2 > 0 ? 0 : ewt),
      WithholdingTax2: wht2,
      WithholdingTax2Rate: `${Number(t["wht2_rate"] ?? 0)}%`,
      WithholdingTax2Amount: wht2,
      TotalAmountDue: Math.max(0, total - (wht1 + wht2 || ewt)),
      Subtotal: netOfVat,
      TaxAmount: vat,
      Total: total,
      Deposit: Number(t["deposit_amount"] ?? 0),
      Balance: Number(t["balance"] ?? t["amount_due"] ?? 0),
      Comment: t["comment"] ?? t["notes"] ?? "",
      CustomerMessage: t["customer_message"] ?? "",
      VendorMessage: t["vendor_notes"] ?? t["notes"] ?? "",
      CompanyName: company.name,
      CompanyTIN: company.tin ?? "",
    },
    lines: (txnLines ?? []).map((l: any) => {
      const it = l.item as { sku?: string; name?: string } | null;
      return {
        ItemSku: it?.sku ?? "",
        Description: l.description ?? it?.name ?? "",
        PartNo: l.part_no ?? "",
        Qty: String(Number(l.qty ?? 0)),
        Rate: formatDocxMoney(Number(l.rate ?? 0)),
        Amount: formatDocxMoney(Number(l.amount ?? 0)),
      };
    }),
  };
}
