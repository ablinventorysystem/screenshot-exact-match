import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { fmtDate, labelize, peso } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

interface LinkedTxn {
  id: string;
  type: string;
  ref_no: string;
  txn_date: string;
  status: string;
  total: number;
  parent_txn_id: string | null;
}

function txnRoute(t: LinkedTxn): { to: string; search: Record<string, unknown> } {
  switch (t.type) {
    case "sales_order":
      return { to: "/sales-orders", search: { id: t.id, isNew: false, template: undefined } };
    case "invoice":
      return { to: "/invoices", search: { id: t.id, isNew: false, fromSo: undefined } };
    case "purchase_order":
      return { to: "/purchase-orders", search: { id: t.id, isNew: false } };
    case "bill":
      return { to: "/bills", search: { id: t.id, poId: undefined, isNew: false } };
    case "shipment":
      return { to: "/shipments", search: {} };
    case "receipt":
      return { to: "/receipts", search: {} };
    case "return":
      return { to: "/returns", search: {} };
    case "vendor_return":
      return { to: "/returns-to-vendors", search: {} };
    default:
      return { to: "/dashboard", search: {} };
  }
}

export function TransactionHistorySheet({
  txnId,
  refNo,
  onClose,
}: {
  txnId: string | null;
  refNo?: string | undefined;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: ["txn-history-panel", txnId],
    enabled: !!txnId,
    queryFn: async () => {
      const [{ data: logs, error: logErr }, { data: selfTxn }] = await Promise.all([
        supabase
          .from("audit_log")
          .select("*")
          .eq("record_id", txnId!)
          .order("changed_at", { ascending: false })
          .limit(50),
        supabase
          .from("transactions")
          .select("id, type, ref_no, txn_date, status, total, parent_txn_id")
          .eq("id", txnId!)
          .maybeSingle(),
      ]);

      // Fetch parent (if any) and children, plus grandchildren
      let parent: LinkedTxn | null = null;
      if (selfTxn?.parent_txn_id) {
        const { data: p } = await supabase
          .from("transactions")
          .select("id, type, ref_no, txn_date, status, total, parent_txn_id")
          .eq("id", selfTxn.parent_txn_id)
          .maybeSingle();
        parent = (p as LinkedTxn | null) ?? null;
      }

      const rootId = parent?.id ?? txnId!;
      const { data: children } = await supabase
        .from("transactions")
        .select("id, type, ref_no, txn_date, status, total, parent_txn_id")
        .or(`parent_txn_id.eq.${txnId!},parent_txn_id.eq.${rootId}`)
        .order("txn_date", { ascending: true });

      const childIds = (children ?? []).map((c) => c.id);
      let grandChildren: LinkedTxn[] = [];
      if (childIds.length > 0) {
        const { data: gc } = await supabase
          .from("transactions")
          .select("id, type, ref_no, txn_date, status, total, parent_txn_id")
          .in("parent_txn_id", childIds)
          .order("txn_date", { ascending: true });
        grandChildren = (gc ?? []) as LinkedTxn[];
      }

      return {
        logs: logs ?? [],
        logErr,
        selfTxn: selfTxn as LinkedTxn | null,
        parent,
        children: (children ?? []) as LinkedTxn[],
        grandChildren,
      };
    },
  });

  const renderNode = (t: LinkedTxn, depth = 0) => {
    const dest = txnRoute(t);
    const isCurrent = t.id === txnId;
    return (
      <div
        key={t.id}
        style={{ marginLeft: `${depth * 14}px` }}
        className={`flex items-center justify-between rounded-[6px] border px-3 py-2 text-xs ${isCurrent ? "border-primary/50 bg-primary/5" : "bg-card"}`}
      >
        <div className="min-w-0">
          <Link
            to={dest.to as any}
            search={dest.search as any}
            onClick={onClose}
            className="link-ref font-medium"
          >
            {t.ref_no}
          </Link>
          <span className="ml-1.5 text-muted-foreground">
            · {labelize(t.type)} · {fmtDate(t.txn_date)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="tabular-nums">₱{peso(t.total)}</span>
          <Badge variant="outline">{labelize(t.status)}</Badge>
        </div>
      </div>
    );
  };

  return (
    <Sheet open={!!txnId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:w-[480px] sm:max-w-[480px]">
        <SheetHeader>
          <SheetTitle>Transaction history {refNo ? `— ${refNo}` : ""}</SheetTitle>
        </SheetHeader>

        {q.isLoading ? (
          <div className="mt-4 space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : q.isError ? (
          <div className="mt-4 rounded-[6px] border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            Could not load transaction history. Database update may be required.
          </div>
        ) : (
          <div className="mt-4 space-y-6 text-sm">
            {/* (b) Linked transactions tree */}
            <div>
              <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Linked transactions
              </h4>
              {!q.data?.parent && (q.data?.children ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No linked transactions found.</p>
              ) : (
                <div className="space-y-1.5">
                  {q.data?.parent && renderNode(q.data.parent, 0)}
                  {q.data?.selfTxn && renderNode(q.data.selfTxn, q.data.parent ? 1 : 0)}
                  {(q.data?.children ?? [])
                    .filter((c) => c.id !== txnId && c.parent_txn_id === txnId)
                    .map((c) => (
                      <div key={c.id} className="space-y-1.5">
                        {renderNode(c, q.data?.parent ? 2 : 1)}
                        {(q.data?.grandChildren ?? [])
                          .filter((gc) => gc.parent_txn_id === c.id)
                          .map((gc) => renderNode(gc, q.data?.parent ? 3 : 2))}
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* (a) Activity timeline */}
            <div>
              <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Activity timeline
              </h4>
              {(q.data?.logs ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No activity recorded yet.</p>
              ) : (
                <ul className="space-y-2">
                  {(q.data?.logs ?? []).map((l: any) => {
                    const dataObj = (l.data && typeof l.data === "object" ? l.data : {}) as Record<string, any>;
                    const diffObj = (l.diff && typeof l.diff === "object" ? l.diff : dataObj["diff"]) as
                      | Record<string, { before?: unknown; after?: unknown }>
                      | undefined;
                    return (
                      <li key={l.id} className="rounded-[6px] border p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{labelize(l.action)}</span>
                          <span className="text-muted-foreground">
                            {new Date(l.changed_at).toLocaleString()}
                          </span>
                        </div>
                        {(dataObj["user_email"] || dataObj["message"]) && (
                          <div className="mt-1 text-muted-foreground">
                            {dataObj["message"] ? <div>{String(dataObj["message"])}</div> : null}
                            {dataObj["user_email"] ? <div>By: {String(dataObj["user_email"])}</div> : null}
                          </div>
                        )}
                        {diffObj && Object.keys(diffObj).length > 0 && (
                          <div className="mt-1.5 space-y-0.5 rounded bg-muted/40 p-2 font-mono text-[11px]">
                            {Object.entries(diffObj).map(([k, v]) => (
                              <div key={k}>
                                <span className="text-muted-foreground">{k}:</span>{" "}
                                <span className="line-through opacity-60">{String(v?.before ?? "—")}</span>{" "}
                                → <span className="font-medium">{String(v?.after ?? "—")}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
