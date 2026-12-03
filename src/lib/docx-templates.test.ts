import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
  formatDocxDate,
  formatDocxMoney,
  mergeDocxTemplate,
  parseDocxTemplate,
  type DocxMergeData,
} from "./docx-templates";
import { pickTemplateForTransaction, type FormTemplateRecord } from "@/components/CreatePdfDialog";

async function makeFixtureDocx(xmlBody: string, includeLogo = false): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>${xmlBody}</w:body>
    </w:document>`,
  );
  if (includeLogo) {
    zip.file("word/media/logo.png", new Uint8Array([137, 80, 78, 71]));
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

function makeSampleData(lineCount: number): DocxMergeData {
  const lines = Array.from({ length: lineCount }, (_, i) => ({
    lineNo: i + 1,
    name: `Item ${i + 1}`,
    sku: `SKU-${i + 1}`,
    description: `Description ${i + 1}`,
    qty: i + 1,
    uom: "pcs",
    rate: 100,
    amount: (i + 1) * 100,
  }));
  return {
    title: "Purchase Order",
    companyName: "ABL Enterprises",
    companyAddress: "Davao City",
    companyTin: "123-456-789-00000",
    refNo: "INV-00042",
    txnDate: "2026-12-03",
    dueDate: "2027-01-02",
    partyName: "Acme Corp",
    billTo: "Line 1 Street\nDavao City, 8000",
    shipTo: "Warehouse B\nDavao City",
    partyTin: "999-888-777-00000",
    terms: "Net 30",
    salesRep: "Office Sales",
    customerPo: "CPO-889",
    subtotal: 1234.5,
    taxAmount: 148.14,
    ewtAmount: 0,
    total: 1382.64,
    balance: 1382.64,
    comment: "Deliver morning",
    vendorMessage: "Please confirm delivery",
    footer: "ABL Enterprises",
    lines,
  };
}

describe("docx-templates merge engine", () => {
  it("formats dates MM/DD/YYYY and money #,##0.00", () => {
    expect(formatDocxDate("2026-12-03")).toBe("12/03/2026");
    expect(formatDocxMoney(12345.6)).toBe("12,345.60");
  });

  it("parses complex MERGEFIELD and TableStart:Lines", async () => {
    const buf = await makeFixtureDocx(`
      <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> MERGEFIELD RefNumber </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>«RefNumber»</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:fldSimple w:instr="MERGEFIELD TableStart:Lines"/><w:fldSimple w:instr="MERGEFIELD Name"/><w:fldSimple w:instr="MERGEFIELD TableEnd:Lines"/></w:p></w:tc></w:tr></w:tbl>
    `);
    const parsed = await parseDocxTemplate(buf);
    expect(parsed.hasLinesRegion).toBe(true);
    expect(parsed.recognized).toContain("RefNumber");
    expect(parsed.recognized).toContain("Name");
  });

  it("merges multi-line addresses, 1/5/40 lines, and preserves logo", async () => {
    const xmlBody = `
      <w:p><w:fldSimple w:instr="MERGEFIELD Title"><w:r><w:t>Title</w:t></w:r></w:fldSimple></w:p>
      <w:p><w:fldSimple w:instr="MERGEFIELD Date"><w:r><w:t>Date</w:t></w:r></w:fldSimple></w:p>
      <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> MERGEFIELD BillTo </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>«BillTo»</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
      <w:p><w:fldSimple w:instr="MERGEFIELD Total"><w:r><w:t>Total</w:t></w:r></w:fldSimple></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:fldSimple w:instr="MERGEFIELD TableStart:Lines"/><w:fldSimple w:instr="MERGEFIELD Name"/><w:fldSimple w:instr="MERGEFIELD Amount"/><w:fldSimple w:instr="MERGEFIELD TableEnd:Lines"/></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `;
    const buf = await makeFixtureDocx(xmlBody, true);

    for (const count of [1, 5, 40]) {
      const merged = await mergeDocxTemplate(buf, makeSampleData(count));
      const zip = await JSZip.loadAsync(merged);
      expect(zip.file("word/media/logo.png")).toBeTruthy();
      const docXml = await zip.file("word/document.xml")!.async("string");
      expect(docXml).toContain("12/03/2026");
      expect(docXml).toContain("1,382.64");
      expect(docXml).toContain("Line 1 Street");
      expect(docXml).toContain("<w:br/>");
      expect(docXml).toContain("Davao City, 8000");
      expect(docXml).not.toContain("TableStart:Lines");
      expect(docXml).not.toContain("TableEnd:Lines");
      const rowMatches = docXml.match(/<w:tr\b/g) ?? [];
      expect(rowMatches.length).toBe(count);
    }
  });

  it("picks templates by doc_type and COD/Cash rules", () => {
    const tpls: FormTemplateRecord[] = [
      { id: "1", name: "Charge Invoice", doc_type: "invoice", file_path: "a", file_name: "a.docx", is_default: true },
      { id: "2", name: "Cash Invoice Updated", doc_type: "invoice", file_path: "b", file_name: "b.docx", is_default: false },
      { id: "3", name: "PO Default", doc_type: "purchase_order", file_path: "c", file_name: "c.docx", is_default: true },
    ];
    expect(pickTemplateForTransaction(tpls, "invoice", "Net 30")?.id).toBe("1");
    expect(pickTemplateForTransaction(tpls, "invoice", "COD")?.id).toBe("2");
    expect(pickTemplateForTransaction(tpls, "invoice", "Due on receipt")?.id).toBe("2");
    expect(pickTemplateForTransaction(tpls, "sales_receipt", "COD")?.id).toBe("2");
    expect(pickTemplateForTransaction(tpls, "purchase_order", null)?.id).toBe("3");
  });
});
