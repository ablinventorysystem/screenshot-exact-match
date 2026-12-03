import { Component, type ReactNode, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Download, Filter, Printer, RefreshCw, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate, labelize, num, peso } from "@/lib/format";
import { computeItemHistory, formatSignedQty, type ItemHistoryRow } from "@/lib/item-history";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface ItemHistoryTarget {
  id: string;
  name: string;
  sku: string;
  uom: string;
  tracking: string;
  decimals_allowed: number;
  cost: number;
}

const EVENT_TYPES = [
  "receipt",
  "shipment",
  "sales_receipt",
  "invoice",
  "adjustment",
  "transfer",
  "build_consume",
  "build_produce",
  "return",
  "rma",
  "vendor_return",
  "opening",
];

function sourceTxnRoute(eventType: string, txnId: string): { to: string; search: Record<string, unknown> } {
  switch (eventType) {
    case "invoice":
      return { to: "/invoices", search: { id: txnId, isNew: false, fromSo: undefined } };
    case "sales_receipt":
      return { to: "/sales-receipts", search: { id: txnId, isNew: false } };
    case "shipment":
      return { to: "/shipments", search: { id: txnId, isNew: false } };
    case "receipt":
      return { to: "/receipts", search: {} };
    case "return":
      return { to: "/returns", search: { id: txnId, isNew: false } };
    case "vendor_return":
      return { to: "/returns-to-vendors", search: { id: txnId, isNew: false } };
    case "transfer":
      return { to: "/transfers", search: {} };
    case "adjustment":
      return { to: "/adjustments", search: {} };
    case "build_consume":
    case "build_produce":
      return { to: "/builds", search: {} };
    case "rma":
      return { to: "/rmas", search: {} };
    default:
      return { to: "/dashboard", search: {} };
  }
}

class HistoryErrorBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode; onRetry: () => void }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }
  static getDerivedStateFromError(err: Error) {
    return { hasError: true, message: err?.message ?? "Unexpected error" };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="rounded-[6px] border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          <p className="font-medium">Could not render item history: {this.state.message}</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={() => {
              this.setState({ hasError: false, message: "" });
              this.props.onRetry();
            }}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function ItemHistoryTable({
  item,
  onNavigate,
  externalExportRef,
}: {
  item: ItemHistoryTarget;
  onNavigate?: () => void;
  externalExportRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const { companyId } = useCompany();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [eventFilter, setEventFilter] = useState("");
  const [locationId, setLocationId] = useState<string>("");
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const isTracked = item.tracking !== "none";

  const locsQ = useQuery({
    queryKey: ["locations-min", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data } = await supabase
        .from("locations")
        .select("id, name")
        .eq("company_id", companyId)
        .eq("archived", false)
        .order("name");
      return data ?? [];
    },
  });

  const invQtyQ = useQuery({
    queryKey: ["item-current-qty", item.id, locationId],
    enabled: !!item.id,
    queryFn: async () => {
      let q = supabase.from("inventory_levels").select("qty").eq("item_id", item.id);
      if (locationId) q = q.eq("location_id", locationId);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []).reduce((s, r) => s + Number(r.qty ?? 0), 0);
    },
  });

  const historyQ = useQuery({
    queryKey: ["item-history-ledger", item.id, locationId || "all"],
    enabled: !!item.id,
    queryFn: async (): Promise<{ rows: ItemHistoryRow[]; ledgerTotalQty: number; needsMigration?: boolean }> => {
      const { data, error } = await supabase.rpc("item_history" as any, {
        p_item: item.id,
        p_location: locationId || null,
      });

      if (!error && Array.isArray(data)) {
        const rows: ItemHistoryRow[] = data.map((r: any) => ({
          id: r.id,
          txn_id: r.txn_id ?? null,
          txn_date: r.txn_date,
          created_at: r.created_at ?? "",
          event_type: r.event_type,
          ref_no: r.ref_no ?? "—",
          txn_qty: Number(r.txn_qty ?? 0),
          total_qty: Number(r.total_qty ?? 0),
          cost_basis: Number(r.cost_basis ?? 0),
          variance: Number(r.variance ?? 0),
          total_cost_basis: Number(r.total_cost_basis ?? 0),
          avg_value: Number(r.avg_value ?? 0),
          txn_cost_per_unit: Number(r.txn_cost_per_unit ?? 0),
          entity_name: r.entity_name ?? null,
          from_location: r.from_location ?? null,
          to_location: r.to_location ?? null,
          lot_serial: r.lot_serial ?? null,
        }));
        const ledgerTotalQty = rows.length > 0 ? rows[0]!.total_qty : 0;
        return { rows, ledgerTotalQty };
      }

      // Friendly fallback if migration has not been applied yet
      if (error && /item_history|inventory_movements|does not exist|schema cache/i.test(error.message)) {
        const { data: costRows } = await supabase
          .from("item_cost_history")
          .select("id, transaction_id, txn_date, created_at, txn_ref, qty, unit_cost")
          .eq("item_id", item.id)
          .order("txn_date", { ascending: true });

        const computed = computeItemHistory(
          (costRows ?? []).map((c) => ({
            id: c.id,
            txn_id: c.transaction_id,
            event_type: Number(c.qty) >= 0 ? "receipt" : "shipment",
            ref_no: c.txn_ref ?? "—",
            txn_date: c.txn_date,
            created_at: c.created_at,
            qty_delta: Number(c.qty),
            unit_cost: Number(c.unit_cost),
          })),
          { itemCost: Number(item.cost ?? 0), locationId: locationId || null },
        );
        return { ...computed, needsMigration: true };
      }

      if (error) throw error;
      return { rows: [], ledgerTotalQty: 0 };
    },
  });

  const filteredRows = useMemo(() => {
    const all = historyQ.data?.rows ?? [];
    const q = search.trim().toLowerCase();
    return all.filter((r) => {
      if (dateFrom && r.txn_date < dateFrom) return false;
      if (dateTo && r.txn_date > dateTo) return false;
      if (eventFilter && r.event_type !== eventFilter) return false;
      if (q) {
        const hay = `${r.ref_no} ${r.event_type} ${r.entity_name ?? ""} ${r.from_location ?? ""} ${r.to_location ?? ""} ${r.lot_serial ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [historyQ.data, search, dateFrom, dateTo, eventFilter]);

  const total = filteredRows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pages);
  const pageRows = filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize);
  const fromIdx = total ? (safePage - 1) * pageSize + 1 : 0;
  const toIdx = Math.min(safePage * pageSize, total);

  const exportCsv = () => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const headers = [
      "Date",
      "Event",
      "Ref #",
      "Txn qty",
      "Total qty",
      "Cost basis (PHP)",
      "Variance (PHP)",
      "Total cost basis (PHP)",
      "Avg value (PHP)",
      "Txn cost/unit (PHP)",
      "Entity",
      "From location",
      "To location",
      ...(isTracked ? ["Lot/Serial"] : []),
    ];
    const lines = [
      headers.map(esc).join(","),
      ...filteredRows.map((r) =>
        [
          fmtDate(r.txn_date),
          labelize(r.event_type),
          r.ref_no,
          formatSignedQty(r.txn_qty, item.decimals_allowed),
          num(r.total_qty, item.decimals_allowed),
          r.cost_basis.toFixed(2),
          r.variance.toFixed(2),
          r.total_cost_basis.toFixed(2),
          r.avg_value.toFixed(2),
          r.txn_cost_per_unit.toFixed(2),
          r.entity_name ?? "",
          r.from_location ?? "",
          r.to_location ?? "",
          ...(isTracked ? [r.lot_serial ?? ""] : []),
        ]
          .map(esc)
          .join(","),
      ),
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = `${item.sku}-history.csv`;
    a.click();
  };

  if (externalExportRef) {
    externalExportRef.current = exportCsv;
  }

  const currentQty = invQtyQ.data ?? 0;
  const ledgerQty = historyQ.data?.ledgerTotalQty ?? 0;
  const qtyDiff = Math.round((currentQty - ledgerQty) * 10000) / 10000;

  return (
    <HistoryErrorBoundary onRetry={() => void historyQ.refetch()}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-bold">
              Current quantity: {num(currentQty, item.decimals_allowed)} {item.uom}
            </span>
            {!historyQ.isLoading && !invQtyQ.isLoading && qtyDiff !== 0 && (
              <span className="inline-flex items-center gap-1 rounded-[6px] border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                Ledger total differs from current quantity by {num(qtyDiff, item.decimals_allowed)}
              </span>
            )}
            {historyQ.data?.needsMigration && (
              <span className="text-xs text-muted-foreground">
                (Database update required for full movement ledger; showing cost history fallback)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              {fromIdx} - {toIdx} of {total}
            </span>
            <button
              type="button"
              className="rounded-[6px] px-1.5 py-0.5 hover:bg-muted disabled:opacity-40"
              disabled={safePage <= 1}
              onClick={() => setPage(safePage - 1)}
            >
              «
            </button>
            <span className="px-1 font-medium">
              {safePage} / {pages}
            </span>
            <button
              type="button"
              className="rounded-[6px] px-1.5 py-0.5 hover:bg-muted disabled:opacity-40"
              disabled={safePage >= pages}
              onClick={() => setPage(safePage + 1)}
            >
              »
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Quick search ref #, entity, location..."
            className="h-8 w-64 rounded-[6px]"
          />
          <select
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
              setPage(1);
            }}
            className="h-8 rounded-[6px] border bg-surface px-2 text-xs"
            aria-label="Filter by location"
          >
            <option value="">All locations</option>
            {(locsQ.data ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>

          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" variant="outline" className="h-8 rounded-[6px]">
                <Filter className="mr-1.5 h-3.5 w-3.5" />
                Filter
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72 space-y-3 rounded-[10px] p-3" align="start">
              <div>
                <Label className="text-xs">Event type</Label>
                <select
                  value={eventFilter}
                  onChange={(e) => {
                    setEventFilter(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1 h-8 w-full rounded-[6px] border bg-surface px-2 text-xs"
                >
                  <option value="">All events</option>
                  {EVENT_TYPES.map((ev) => (
                    <option key={ev} value={ev}>
                      {labelize(ev)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">From date</Label>
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => {
                      setDateFrom(e.target.value);
                      setPage(1);
                    }}
                    className="mt-1 h-8 rounded-[6px] text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">To date</Label>
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => {
                      setDateTo(e.target.value);
                      setPage(1);
                    }}
                    className="mt-1 h-8 rounded-[6px] text-xs"
                  />
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="w-full text-xs"
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                  setEventFilter("");
                  setLocationId("");
                  setPage(1);
                }}
              >
                Reset filters
              </Button>
            </PopoverContent>
          </Popover>

          <Button size="sm" variant="outline" className="ml-auto h-8 rounded-[6px]" onClick={exportCsv}>
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Export CSV
          </Button>
        </div>

        <div className="max-h-[55vh] overflow-auto rounded-[6px] border">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b text-left text-muted-foreground">
                <th className="whitespace-nowrap px-2.5 py-2">Date</th>
                <th className="whitespace-nowrap px-2.5 py-2">Event</th>
                <th className="whitespace-nowrap px-2.5 py-2">Ref #</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Txn qty</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Total qty</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Cost basis</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Variance</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Total cost basis</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Avg value</th>
                <th className="whitespace-nowrap px-2.5 py-2 text-right">Txn cost/unit</th>
                <th className="whitespace-nowrap px-2.5 py-2">Entity</th>
                <th className="whitespace-nowrap px-2.5 py-2">From location</th>
                <th className="whitespace-nowrap px-2.5 py-2">To location</th>
                {isTracked && <th className="whitespace-nowrap px-2.5 py-2">Lot/Serial</th>}
              </tr>
            </thead>
            <tbody>
              {historyQ.isLoading &&
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b">
                    <td colSpan={isTracked ? 14 : 13} className="p-2">
                      <Skeleton className="h-4 w-full" />
                    </td>
                  </tr>
                ))}

              {historyQ.isError && (
                <tr>
                  <td colSpan={isTracked ? 14 : 13} className="p-6 text-center text-destructive">
                    <p>Could not load item history. Database update may be required.</p>
                    <Button size="sm" variant="outline" className="mt-2" onClick={() => void historyQ.refetch()}>
                      Retry
                    </Button>
                  </td>
                </tr>
              )}

              {!historyQ.isLoading && !historyQ.isError && pageRows.length === 0 && (
                <tr>
                  <td colSpan={isTracked ? 14 : 13} className="p-8 text-center text-muted-foreground">
                    No inventory movements found for this item.
                  </td>
                </tr>
              )}

              {pageRows.map((r, idx) => (
                <tr key={r.id} className={cn("border-b", idx % 2 === 1 ? "bg-zebra" : "bg-surface")}>
                  <td className="whitespace-nowrap px-2.5 py-1.5">{fmtDate(r.txn_date)}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5">{labelize(r.event_type)}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5">
                    {r.txn_id ? (
                      <button
                        type="button"
                        className="link-ref font-medium text-primary hover:underline"
                        onClick={() => {
                          const dest = sourceTxnRoute(r.event_type, r.txn_id!);
                          onNavigate?.();
                          void navigate({ to: dest.to as any, search: dest.search as any });
                        }}
                      >
                        {r.ref_no}
                      </button>
                    ) : (
                      <span>{r.ref_no}</span>
                    )}
                  </td>
                  <td
                    className={cn(
                      "whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums font-medium",
                      r.txn_qty < 0 && "text-destructive",
                    )}
                  >
                    {formatSignedQty(r.txn_qty, item.decimals_allowed)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                    {num(r.total_qty, item.decimals_allowed)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">₱{peso(r.cost_basis)}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">₱{peso(r.variance)}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">₱{peso(r.total_cost_basis)}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">₱{peso(r.avg_value)}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">₱{peso(r.txn_cost_per_unit)}</td>
                  <td className="max-w-[140px] truncate px-2.5 py-1.5" title={r.entity_name ?? undefined}>
                    {r.entity_name || "—"}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-1.5">{r.from_location || "—"}</td>
                  <td className="whitespace-nowrap px-2.5 py-1.5">{r.to_location || "—"}</td>
                  {isTracked && <td className="whitespace-nowrap px-2.5 py-1.5">{r.lot_serial || "—"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </HistoryErrorBoundary>
  );
}

export function ItemHistoryModal({
  item,
  onClose,
}: {
  item: ItemHistoryTarget | null;
  onClose: () => void;
}) {
  const exportRef = useState<{ current: (() => void) | null }>(() => ({ current: null }))[0];

  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[95vw] max-w-[1100px] rounded-[10px] p-5" showCloseButton={false}>
        <DialogHeader className="flex flex-row items-center justify-between space-y-0 border-b pb-3">
          <DialogTitle className="text-base font-semibold">
            History | <span className="text-teal">{item?.name ?? ""}</span>
          </DialogTitle>
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8 rounded-[6px]"
              title="Export CSV"
              aria-label="Export CSV"
              onClick={() => exportRef.current?.()}
            >
              <Download className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8 rounded-[6px]"
              title="Print"
              aria-label="Print"
              onClick={() => window.print()}
            >
              <Printer className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8 rounded-[6px]"
              title="Close"
              aria-label="Close"
              onClick={onClose}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </DialogHeader>

        {item && (
          <ItemHistoryTable
            item={item}
            onNavigate={onClose}
            externalExportRef={exportRef}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
