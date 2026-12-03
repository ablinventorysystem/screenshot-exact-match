import { describe, expect, it } from "vitest";
import {
  formatFieldValue,
  getDefaultLayout,
  getSampleLayoutData,
  mmToPx,
  paginateLines,
  PrintLayoutJsonSchema,
  pxToMm,
  scaleLayoutToPaper,
  snapMm,
} from "./print-layouts";

describe("print-layouts helpers", () => {
  it("converts mm <-> px accurately at 96 dpi", () => {
    expect(mmToPx(25.4, 96)).toBeCloseTo(96, 4);
    expect(pxToMm(96, 96)).toBeCloseTo(25.4, 4);
  });

  it("snaps mm to 1, 2, 5 mm grids", () => {
    expect(snapMm(12.3, 1)).toBe(12);
    expect(snapMm(12.7, 1)).toBe(13);
    expect(snapMm(13.2, 2)).toBe(14);
    expect(snapMm(13.2, 5)).toBe(15);
  });

  it("validates default layouts with zod schema", () => {
    for (const type of ["invoice", "sales_receipt", "purchase_order"] as const) {
      const def = getDefaultLayout(type);
      const parsed = PrintLayoutJsonSchema.safeParse(def);
      expect(parsed.success).toBe(true);
    }
  });

  it("scales Letter layout to Legal proportionally", () => {
    const def = getDefaultLayout("invoice");
    const scaled = scaleLayoutToPaper(def, 215.9, 279.4, 215.9, 355.6, false);
    const origDate = def.fields.find((f) => f.key === "Date")!;
    const scaledDate = scaled.fields.find((f) => f.key === "Date")!;
    expect(scaledDate.x_mm).toBe(origDate.x_mm);
    expect(scaledDate.y_mm).toBeGreaterThan(origDate.y_mm);
  });

  it("paginates lines by maxRowsPerPage", () => {
    const rows = Array.from({ length: 30 }, (_, i) => i + 1);
    const pages = paginateLines(rows, 14);
    expect(pages.length).toBe(3);
    expect(pages[0]?.length).toBe(14);
    expect(pages[1]?.length).toBe(14);
    expect(pages[2]?.length).toBe(2);
  });

  it("formats currency, date, and prefix fields", () => {
    const def = getDefaultLayout("invoice");
    const sample = getSampleLayoutData("invoice");
    const dateField = def.fields.find((f) => f.key === "Date")!;
    const totField = def.fields.find((f) => f.key === "TotalAmountDue")!;
    expect(formatFieldValue(dateField, sample)).toBe("12/03/2026");
    expect(formatFieldValue(totField, sample)).toBe("₱54,013.39");
  });
});
