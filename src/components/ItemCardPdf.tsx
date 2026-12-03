import { Document, Page, StyleSheet, Text, View, pdf } from "@react-pdf/renderer";
import type { Company } from "@/lib/company";
import { labelize, num, peso } from "@/lib/format";

export interface ItemCardPdfData {
  sku: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: string;
  tracking: string;
  uom: string;
  barcode?: string | null;
  reorderPoint?: number | null;
  cost: number;
  price: number;
  onHand: number;
  locations?: { name: string; qty: number }[];
}

const s = StyleSheet.create({
  page: { padding: 32, fontSize: 10, fontFamily: "Helvetica", color: "#111827" },
  header: { borderBottomWidth: 1, borderBottomColor: "#D1D5DB", paddingBottom: 10, marginBottom: 16 },
  company: { fontSize: 12, fontWeight: "bold", color: "#00796B" },
  title: { fontSize: 16, fontWeight: "bold", marginTop: 6 },
  sub: { fontSize: 9, color: "#6B7280", marginTop: 2 },
  grid: { flexDirection: "row", gap: 16, marginBottom: 16 },
  box: { flex: 1, borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 4, padding: 10 },
  boxTitle: { fontSize: 8, textTransform: "uppercase", color: "#6B7280", marginBottom: 6 },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 2.5 },
  label: { color: "#4B5563" },
  val: { fontWeight: "bold" },
  tableHead: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#9CA3AF", paddingVertical: 4, fontWeight: "bold", fontSize: 9 },
  tableRow: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#E5E7EB", paddingVertical: 4, fontSize: 9 },
});

export function ItemCardPdfDocument({ company, item }: { company: Company; item: ItemCardPdfData }) {
  return (
    <Document>
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <Text style={s.company}>{company.name}</Text>
          <Text style={s.title}>ITEM CARD — {item.name}</Text>
          <Text style={s.sub}>
            SKU: {item.sku} · Type: {labelize(item.type)} · Tracking: {labelize(item.tracking)}
          </Text>
        </View>

        <View style={s.grid}>
          <View style={s.box}>
            <Text style={s.boxTitle}>Item Details</Text>
            <View style={s.row}><Text style={s.label}>SKU</Text><Text style={s.val}>{item.sku}</Text></View>
            <View style={s.row}><Text style={s.label}>Category</Text><Text style={s.val}>{item.category || "—"}</Text></View>
            <View style={s.row}><Text style={s.label}>Unit of Measure</Text><Text style={s.val}>{item.uom}</Text></View>
            <View style={s.row}><Text style={s.label}>Barcode</Text><Text style={s.val}>{item.barcode || item.sku}</Text></View>
            <View style={s.row}><Text style={s.label}>Reorder Point</Text><Text style={s.val}>{item.reorderPoint ?? "—"}</Text></View>
          </View>
          <View style={s.box}>
            <Text style={s.boxTitle}>Valuation &amp; Stock</Text>
            <View style={s.row}><Text style={s.label}>On Hand</Text><Text style={s.val}>{num(item.onHand, 2)} {item.uom}</Text></View>
            <View style={s.row}><Text style={s.label}>Unit Cost</Text><Text style={s.val}>₱{peso(item.cost)}</Text></View>
            <View style={s.row}><Text style={s.label}>Sales Price</Text><Text style={s.val}>₱{peso(item.price)}</Text></View>
            <View style={s.row}><Text style={s.label}>Inventory Value</Text><Text style={s.val}>₱{peso(item.onHand * item.cost)}</Text></View>
          </View>
        </View>

        {item.description && (
          <View style={{ marginBottom: 14 }}>
            <Text style={s.boxTitle}>Description</Text>
            <Text>{item.description}</Text>
          </View>
        )}

        {item.locations && item.locations.length > 0 && (
          <View>
            <Text style={s.boxTitle}>Stock by Location</Text>
            <View style={s.tableHead}>
              <Text style={{ flex: 1 }}>Location</Text>
              <Text style={{ width: 90, textAlign: "right" }}>Quantity ({item.uom})</Text>
            </View>
            {item.locations.map((l, idx) => (
              <View key={idx} style={s.tableRow}>
                <Text style={{ flex: 1 }}>{l.name}</Text>
                <Text style={{ width: 90, textAlign: "right" }}>{num(l.qty, 2)}</Text>
              </View>
            ))}
          </View>
        )}
      </Page>
    </Document>
  );
}

export async function downloadItemCardPdf(company: Company, item: ItemCardPdfData) {
  const blob = await pdf(<ItemCardPdfDocument company={company} item={item} />).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${item.sku}-item-card.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}
