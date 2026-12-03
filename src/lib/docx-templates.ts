export const SUPPORTED_MERGE_FIELDS = [
  "Title",
  "CompanyName",
  "CompanyAddress",
  "CompanyTIN",
  "RefNo",
  "RefNumber",
  "Date",
  "TxnDate",
  "DueDate",
  "PartyName",
  "PartyAddress",
  "PartyTIN",
  "BillTo",
  "VendorAddress",
  "ShipTo",
  "Terms",
  "SalesRep",
  "CustomerPO",
  "Subtotal",
  "SubTotal",
  "Tax",
  "TaxAmount",
  "EwtAmount",
  "Total",
  "Balance",
  "Comment",
  "VendorMessage",
  "Footer",
  "TableStart:Lines",
  "LineNo",
  "Name",
  "ItemSku",
  "ItemName",
  "Description",
  "PartNo",
  "Quantity",
  "Qty",
  "Uom",
  "UnitPrice",
  "Rate",
  "Amount",
  "TaxCode",
  "TableEnd:Lines",
] as const;

export interface ParsedDocxTemplate {
  recognized: string[];
  unknown: string[];
  hasLinesRegion: boolean;
}

export interface DocxMergeLine {
  lineNo: number;
  name: string;
  sku: string;
  description: string;
  partNo?: string;
  qty: number;
  uom: string;
  rate: number;
  amount: number;
  taxCode?: string;
}

export interface DocxMergeData {
  title: string;
  companyName: string;
  companyAddress: string;
  companyTin: string;
  refNo: string;
  txnDate: string;
  dueDate?: string | null;
  partyName: string;
  billTo: string;
  shipTo: string;
  partyTin?: string | null;
  terms?: string | null;
  salesRep?: string | null;
  customerPo?: string | null;
  subtotal: number;
  taxAmount: number;
  ewtAmount: number;
  wht1Rate?: number;
  wht1Amount?: number;
  wht2Rate?: number;
  wht2Amount?: number;
  totalAmountDue?: number;
  total: number;
  balance: number;
  comment?: string | null;
  vendorMessage?: string | null;
  footer?: string | null;
  lines: DocxMergeLine[];
}

const KNOWN_SET = new Set<string>(SUPPORTED_MERGE_FIELDS);

export function formatDocxDate(iso?: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}/${dd}/${d.getFullYear()}`;
}

export function formatDocxMoney(n: number | undefined | null): string {
  const val = Number(n ?? 0);
  return val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toWordTextXml(val: string): string {
  const parts = val.replace(/\r\n/g, "\n").split("\n");
  if (parts.length === 1) return `<w:t xml:space="preserve">${escapeXml(parts[0] ?? "")}</w:t>`;
  return parts
    .map((p, idx) =>
      idx === 0
        ? `<w:t xml:space="preserve">${escapeXml(p)}</w:t>`
        : `<w:br/><w:t xml:space="preserve">${escapeXml(p)}</w:t>`,
    )
    .join("");
}

function buildHeaderMap(data: DocxMergeData): Record<string, string> {
  const dateFmt = formatDocxDate(data.txnDate);
  const dueFmt = formatDocxDate(data.dueDate);
  const subFmt = formatDocxMoney(data.subtotal);
  const taxFmt = formatDocxMoney(data.taxAmount);
  const ewtFmt = formatDocxMoney(data.ewtAmount);
  const wht1Fmt = formatDocxMoney(data.wht1Amount ?? 0);
  const wht2Fmt = formatDocxMoney(data.wht2Amount ?? 0);
  const totFmt = formatDocxMoney(data.total);
  const totDueFmt = formatDocxMoney(data.totalAmountDue ?? Math.max(0, data.total - data.ewtAmount));
  const balFmt = formatDocxMoney(data.balance);

  return {
    Title: data.title,
    CompanyName: data.companyName,
    CompanyAddress: data.companyAddress,
    CompanyTIN: data.companyTin,
    RefNo: data.refNo,
    RefNumber: data.refNo,
    Date: dateFmt,
    TxnDate: dateFmt,
    DueDate: dueFmt,
    PartyName: data.partyName,
    PartyAddress: data.billTo,
    BillTo: data.billTo,
    VendorAddress: data.billTo,
    ShipTo: data.shipTo || data.billTo,
    PartyTIN: data.partyTin ?? "",
    Terms: data.terms ?? "",
    SalesRep: data.salesRep ?? "",
    CustomerPO: data.customerPo ?? "",
    Subtotal: subFmt,
    SubTotal: subFmt,
    Tax: taxFmt,
    TaxAmount: taxFmt,
    TotalSalesVatInclusive: totFmt,
    LessVAT: taxFmt,
    NetOfVAT: subFmt,
    EwtAmount: ewtFmt,
    WithholdingTax1: wht1Fmt,
    WithholdingTax1Rate: data.wht1Rate ? `${data.wht1Rate}%` : "0%",
    WithholdingTax1Amount: wht1Fmt,
    WithholdingTax2: wht2Fmt,
    WithholdingTax2Rate: data.wht2Rate ? `${data.wht2Rate}%` : "0%",
    WithholdingTax2Amount: wht2Fmt,
    TotalAmountDue: totDueFmt,
    Total: totFmt,
    Balance: balFmt,
    Comment: data.comment ?? "",
    VendorMessage: data.vendorMessage ?? data.comment ?? "",
    Footer: data.footer ?? "",
  };
}

function buildLineMap(line: DocxMergeLine): Record<string, string> {
  const qtyStr = Number.isInteger(line.qty) ? String(line.qty) : String(line.qty);
  const rateStr = formatDocxMoney(line.rate);
  const amtStr = formatDocxMoney(line.amount);
  return {
    LineNo: String(line.lineNo),
    Name: line.name || line.sku,
    ItemSku: line.sku,
    ItemName: line.name,
    Description: line.description,
    PartNo: line.partNo ?? "",
    Quantity: qtyStr,
    Qty: qtyStr,
    Uom: line.uom,
    UnitPrice: rateStr,
    Rate: rateStr,
    Amount: amtStr,
    TaxCode: line.taxCode ?? "",
  };
}

/**
 * Replaces Word complex MERGEFIELD sequences, <w:fldSimple>, «Field», and {{Field}} in XML.
 */
function replaceMergeFieldsInXml(xml: string, values: Record<string, string>, stripUnknown = true): string {
  // 1a. Replace self-closing <w:fldSimple w:instr="...MERGEFIELD FieldName..." />
  let out = xml.replace(
    /<w:fldSimple\b[^>]*w:instr="[^"]*MERGEFIELD\s+([A-Za-z0-9_:.-]+)[^"]*"[^>]*\/>/gi,
    (_match, fieldName: string) => {
      const key = fieldName.trim();
      if (key === "TableStart:Lines" || key === "TableEnd:Lines") return "";
      if (key in values) return `<w:r>${toWordTextXml(values[key] ?? "")}</w:r>`;
      return stripUnknown ? "" : _match;
    },
  );

  // 1b. Replace <w:fldSimple w:instr="...MERGEFIELD FieldName...">...</w:fldSimple>
  out = out.replace(
    /<w:fldSimple\b[^>]*w:instr="[^"]*MERGEFIELD\s+([A-Za-z0-9_:.-]+)[^"]*"[^>]*>([\s\S]*?)<\/w:fldSimple>/gi,
    (_match, fieldName: string, inner: string) => {
      const key = fieldName.trim();
      if (key === "TableStart:Lines" || key === "TableEnd:Lines") return "";
      if (key in values) {
        const rPrMatch = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(inner);
        const rPr = rPrMatch ? rPrMatch[0] : "";
        return `<w:r>${rPr}${toWordTextXml(values[key] ?? "")}</w:r>`;
      }
      return stripUnknown ? "" : _match;
    },
  );

  // 2. Replace complex fields: <w:r>...fldChar begin...</w:r> ... instrText MERGEFIELD ... <w:r>...fldChar end...</w:r>
  // We match individual runs inside complex fields safely without crossing paragraph boundaries.
  out = out.replace(
    /<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:fldChar\b[^>]*w:fldCharType="begin"[^>]*\/>[\s\S]*?<w:fldChar\b[^>]*w:fldCharType="end"[^>]*\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g,
    (block) => {
      // Only handle blocks that contain a single MERGEFIELD and don't span multiple paragraphs
      if (block.includes("</w:p>")) return block;
      const instrText = Array.from(block.matchAll(/<w:instrText[^>]*>([\s\S]*?)<\/w:instrText>/g))
        .map((m) => m[1])
        .join("");
      const mf = /MERGEFIELD\s+([A-Za-z0-9_:.-]+)/i.exec(instrText);
      if (!mf?.[1]) return block;
      const key = mf[1].trim();
      if (key === "TableStart:Lines" || key === "TableEnd:Lines") return "";
      const rPrMatch = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(block);
      const rPr = rPrMatch ? rPrMatch[0] : "";
      if (key in values) {
        return `<w:r>${rPr}${toWordTextXml(values[key] ?? "")}</w:r>`;
      }
      return stripUnknown ? "" : block;
    },
  );

  // 3. Replace «FieldName» and {{FieldName}}
  out = out.replace(/«([A-Za-z0-9_:.-]+)»/g, (_m, f: string) => {
    const key = f.trim();
    if (key === "TableStart:Lines" || key === "TableEnd:Lines") return "";
    if (key in values) return escapeXml(values[key] ?? "");
    return stripUnknown ? "" : _m;
  });
  out = out.replace(/\{\{\s*([A-Za-z0-9_:.-]+)\s*\}\}/g, (_m, f: string) => {
    const key = f.trim();
    if (key === "TableStart:Lines" || key === "TableEnd:Lines") return "";
    if (key in values) return escapeXml(values[key] ?? "");
    return stripUnknown ? "" : _m;
  });

  return out;
}

function extractSearchableXmlText(xml: string): string {
  const instrAttrs = Array.from(xml.matchAll(/w:instr="([^"]*)"/gi)).map((m) => m[1]).join(" ");
  const textNodes = xml.replace(/<[^>]+>/g, " ");
  return `${instrAttrs} ${textNodes}`;
}

function expandLinesInXml(xml: string, data: DocxMergeData): string {
  // Find any <w:tr>...</w:tr> that contains TableStart:Lines
  return xml.replace(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g, (rowXml) => {
    const plain = extractSearchableXmlText(rowXml);
    if (!/TableStart:Lines/i.test(plain)) return rowXml;

    const rowsToRender =
      data.lines.length > 0
        ? data.lines
        : [{ lineNo: 1, name: "", sku: "", description: "", qty: 0, uom: "", rate: 0, amount: 0 }];

    return rowsToRender
      .map((line) => replaceMergeFieldsInXml(rowXml, buildLineMap(line), false))
      .join("");
  });
}

export async function parseDocxTemplate(file: File | ArrayBuffer): Promise<ParsedDocxTemplate> {
  const JSZip = (await import("jszip")).default;
  const buf = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  const xmlFiles = Object.keys(zip.files).filter(
    (name) => /^word\/(document|header\d*|footer\d*)\.xml$/i.test(name),
  );

  const found = new Set<string>();
  for (const name of xmlFiles) {
    const xml = await zip.file(name)?.async("string");
    if (!xml) continue;
    const text = extractSearchableXmlText(xml);

    for (const m of text.matchAll(/MERGEFIELD\s+([A-Za-z0-9_:.-]+)/g)) {
      if (m[1]) found.add(m[1].trim());
    }
    for (const m of text.matchAll(/«([A-Za-z0-9_:.-]+)»/g)) {
      if (m[1]) found.add(m[1].trim());
    }
    for (const m of text.matchAll(/\{\{\s*([A-Za-z0-9_:.-]+)\s*\}\}/g)) {
      if (m[1]) found.add(m[1].trim());
    }
  }

  const recognized: string[] = [];
  const unknown: string[] = [];
  for (const f of found) {
    if (KNOWN_SET.has(f)) recognized.push(f);
    else unknown.push(f);
  }

  return {
    recognized: recognized.sort(),
    unknown: unknown.sort(),
    hasLinesRegion: found.has("TableStart:Lines"),
  };
}

export async function mergeDocxTemplate(
  templateBuffer: ArrayBuffer,
  data: DocxMergeData,
): Promise<ArrayBuffer> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(templateBuffer);
  const headerValues = buildHeaderMap(data);

  const xmlFiles = Object.keys(zip.files).filter(
    (name) => /^word\/(document|header\d*|footer\d*)\.xml$/i.test(name),
  );

  for (const name of xmlFiles) {
    const xml = await zip.file(name)?.async("string");
    if (!xml) continue;
    let merged = expandLinesInXml(xml, data);
    merged = replaceMergeFieldsInXml(merged, headerValues, true);
    zip.file(name, merged);
  }

  return await zip.generateAsync({ type: "arraybuffer" });
}
