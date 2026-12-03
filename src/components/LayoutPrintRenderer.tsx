import React from "react";
import {
  formatFieldValue,
  paginateLines,
  type LayoutRenderData,
  type PrintLayoutField,
  type PrintLayoutJson,
} from "@/lib/print-layouts";

interface LayoutPrintRendererProps {
  layout: PrintLayoutJson;
  widthMm: number;
  heightMm: number;
  offsetXMm?: number;
  offsetYMm?: number;
  printScale?: number;
  data: LayoutRenderData;
  zoom?: number;
  forPrint?: boolean;
}

function fieldStyle(f: PrintLayoutField, fontScale: number): React.CSSProperties {
  const scaledPt = Math.round(((f.font_size_pt * fontScale) / 100) * 10) / 10;
  return {
    position: "absolute",
    left: `${f.x_mm}mm`,
    top: `${f.y_mm}mm`,
    width: `${f.width_mm}mm`,
    height: `${f.height_mm}mm`,
    fontFamily: f.font_family,
    fontSize: `${scaledPt}pt`,
    fontWeight: f.bold ? 700 : 400,
    fontStyle: f.italic ? "italic" : "normal",
    textDecoration: f.underline ? "underline" : "none",
    textAlign: f.align,
    letterSpacing: `${f.letter_spacing}px`,
    lineHeight: f.line_height,
    color: f.color,
    overflow: "hidden",
    whiteSpace: f.wrap ? "pre-line" : "nowrap",
    textOverflow: f.shrink_to_fit ? "ellipsis" : "clip",
    display: "flex",
    alignItems:
      f.valign === "middle" ? "center" : f.valign === "bottom" ? "flex-end" : "flex-start",
    justifyContent:
      f.align === "right" ? "flex-end" : f.align === "center" ? "center" : "flex-start",
  };
}

export const LayoutPrintRenderer = React.memo(function LayoutPrintRenderer({
  layout,
  widthMm,
  heightMm,
  offsetXMm = 0,
  offsetYMm = 0,
  printScale = 100,
  data,
  zoom = 1,
  forPrint = false,
}: LayoutPrintRendererProps) {
  const linePages = paginateLines(data.lines, layout.table.max_rows_per_page);
  const scaleFactor = (printScale || 100) / 100;

  return (
    <div className={forPrint ? "layout-print-pages" : "flex flex-col items-center gap-6"}>
      {linePages.map((pageLines, pageIdx) => {
        const isFirst = pageIdx === 0;
        const isLast = pageIdx === linePages.length - 1;
        const visibleFields = layout.fields.filter((f) => {
          if (!f.visible) return false;
          if (f.category === "totals") return isLast;
          if (!isFirst && !layout.table.repeat_header_on_pages) return false;
          return true;
        });

        return (
          <div
            key={pageIdx}
            className={pageIdx < linePages.length - 1 ? "break-after-page" : ""}
            style={{
              position: "relative",
              width: `${widthMm}mm`,
              height: `${heightMm}mm`,
              background: "#ffffff",
              color: "#000000",
              overflow: "hidden",
              border: forPrint ? "none" : "1px solid #cbd5e1",
              transform: forPrint
                ? `translate(${offsetXMm}mm, ${offsetYMm}mm) scale(${scaleFactor})`
                : `scale(${zoom})`,
              transformOrigin: forPrint ? "top left" : "top center",
            }}
          >
            {visibleFields.map((f) => {
              if (f.kind === "line") {
                return (
                  <div
                    key={f.id}
                    style={{
                      position: "absolute",
                      left: `${f.x_mm}mm`,
                      top: `${f.y_mm}mm`,
                      width: `${f.width_mm}mm`,
                      borderTop: `${Math.max(0.3, f.height_mm)}mm solid ${f.color || "#000"}`,
                    }}
                  />
                );
              }
              if (f.kind === "box") {
                return (
                  <div
                    key={f.id}
                    style={{
                      position: "absolute",
                      left: `${f.x_mm}mm`,
                      top: `${f.y_mm}mm`,
                      width: `${f.width_mm}mm`,
                      height: `${f.height_mm}mm`,
                      border: `0.3mm solid ${f.color || "#000"}`,
                    }}
                  />
                );
              }
              if (f.kind === "image") {
                return f.image_url ? (
                  <img
                    key={f.id}
                    src={f.image_url}
                    alt={f.label}
                    style={{
                      position: "absolute",
                      left: `${f.x_mm}mm`,
                      top: `${f.y_mm}mm`,
                      width: `${f.width_mm}mm`,
                      height: `${f.height_mm}mm`,
                      objectFit: "contain",
                    }}
                  />
                ) : null;
              }
              return (
                <div key={f.id} style={fieldStyle(f, layout.font_scale)}>
                  <span className="w-full">{formatFieldValue(f, data)}</span>
                </div>
              );
            })}

            {layout.table.visible && (
              <>
                {layout.table.show_header &&
                  layout.table.columns
                    .filter((c) => c.visible)
                    .map((c) => (
                      <div
                        key={`hdr-${c.key}`}
                        style={{
                          position: "absolute",
                          left: `${c.x_mm}mm`,
                          top: `${layout.table.header_y_mm}mm`,
                          width: `${c.width_mm}mm`,
                          height: `${layout.table.row_height_mm}mm`,
                          fontFamily: layout.table.font_family,
                          fontSize: `${((c.font_size_pt ?? layout.table.font_size_pt) * layout.font_scale) / 100}pt`,
                          fontWeight: 700,
                          textAlign: c.align,
                          overflow: "hidden",
                        }}
                      >
                        {c.label}
                      </div>
                    ))}
                {pageLines.map((row, rIdx) =>
                  layout.table.columns
                    .filter((c) => c.visible)
                    .map((c) => (
                      <div
                        key={`r-${rIdx}-${c.key}`}
                        style={{
                          position: "absolute",
                          left: `${c.x_mm}mm`,
                          top: `${layout.table.y_mm + rIdx * layout.table.row_height_mm}mm`,
                          width: `${c.width_mm}mm`,
                          height: `${layout.table.row_height_mm}mm`,
                          fontFamily: layout.table.font_family,
                          fontSize: `${((c.font_size_pt ?? layout.table.font_size_pt) * layout.font_scale) / 100}pt`,
                          textAlign: c.align,
                          overflow: "hidden",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {(row as unknown as Record<string, string>)[c.key] ?? ""}
                      </div>
                    )),
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
});
