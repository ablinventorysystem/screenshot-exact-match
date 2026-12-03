import { createFileRoute, Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate, labelize, peso } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, type Column, type FetchArgs } from "@/components/DataTable";
import { Badge } from "@/components/ui/badge";

interface VendorReturnRow {
  id: string;
  ref_no: string;
  txn_date: string;
  party_name: string | null;
  po_reference: string | null;
  parent_txn_id: string | null;
  total: number;
  status: string;
  notes: string | null;
}

export const Route = createFileRoute("/_authenticated/returns-to-vendors")({
  head: () => ({
    meta: [
      { title: "Returns to vendors — ABL Inventory" },
      { name: "description", content: "Vendor returns and debit/credit memos." },
    ],
  }),
  component: ReturnsToVendorsPage,
});

function ReturnsToVendorsPage() {
  const { companyId } = useCompany();

  const fetchPage = async (a: FetchArgs) => {
    let q = supabase
      .from("transactions")
      .select("id, ref_no, txn_date, party_name, po_reference, parent_txn_id, total, status, notes", { count: "exact" })
      .eq("company_id", companyId)
      .eq("party_type", "vendor")
      .in("type", ["vendor_return" as any, "return"]);
    if (a.search) q = q.or(`ref_no.ilike.%${a.search}%,party_name.ilike.%${a.search}%,po_reference.ilike.%${a.search}%`);
    const { data, count, error } = await q
      .order(a.sort.key === "ref" ? "ref_no" : "txn_date", { ascending: a.sort.dir === "asc" })
      .range((a.page - 1) * a.pageSize, a.page * a.pageSize - 1);
    if (error) {
      // Fallback if vendor_return enum is not migrated yet
      const fb = await supabase
        .from("transactions")
        .select("id, ref_no, txn_date, party_name, po_reference, parent_txn_id, total, status, notes", { count: "exact" })
        .eq("company_id", companyId)
        .eq("party_type", "vendor")
        .eq("type", "return")
        .order("txn_date", { ascending: false })
        .range((a.page - 1) * a.pageSize, a.page * a.pageSize - 1);
      return { rows: (fb.data ?? []) as VendorReturnRow[], total: fb.count ?? 0 };
    }
    return { rows: (data ?? []) as VendorReturnRow[], total: count ?? 0 };
  };

  const columns: Column<VendorReturnRow>[] = [
    { key: "ref", header: "Ref #", sortable: true, cell: (r) => <span className="font-medium">{r.ref_no}</span>, csv: (r) => r.ref_no },
    { key: "date", header: "Date", sortable: true, cell: (r) => fmtDate(r.txn_date), csv: (r) => fmtDate(r.txn_date) },
    { key: "vendor", header: "Vendor", sortable: true, cell: (r) => r.party_name ?? "—", csv: (r) => r.party_name ?? "" },
    {
      key: "po",
      header: "PO",
      cell: (r) =>
        r.parent_txn_id ? (
          <Link to="/purchase-orders" search={{ id: r.parent_txn_id, isNew: false }} className="link-ref">
            {r.po_reference || "View PO"}
          </Link>
        ) : (
          r.po_reference ?? "—"
        ),
      csv: (r) => r.po_reference ?? "",
    },
    { key: "amount", header: "Amount", cell: (r) => <div className="text-right tabular-nums">₱{peso(r.total)}</div>, csv: (r) => String(r.total) },
    { key: "status", header: "Status", cell: (r) => <Badge variant="outline">{labelize(r.status)}</Badge>, csv: (r) => r.status },
    { key: "comment", header: "Comment", cell: (r) => r.notes ?? "", csv: (r) => r.notes ?? "" },
  ];

  return (
    <div className="p-6">
      <PageHeader title="Returns to vendors" subtitle="Vendor returns and Input VAT credit reversals" />
      {companyId && (
        <DataTable<VendorReturnRow>
          id="returns-to-vendors"
          queryKey={["vendor_returns", companyId]}
          columns={columns}
          fetchPage={fetchPage}
          defaultSort={{ key: "date", dir: "desc" }}
        />
      )}
    </div>
  );
}
