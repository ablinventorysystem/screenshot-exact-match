import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SalesDocList } from "@/components/SalesDocList";
import { SalesReceiptForm } from "@/components/SalesReceiptForm";

export const Route = createFileRoute("/_authenticated/sales-receipts")({
  validateSearch: (s: Record<string, unknown>) => ({
    id: typeof s["id"] === "string" ? s["id"] : undefined,
    isNew: s["new"] === "1" || s["new"] === true || s["isNew"] === true,
  }),
  head: () => ({
    meta: [
      { title: "Sales receipts — ABL Inventory" },
      { name: "description", content: "Cash and POS sales receipts." },
    ],
  }),
  component: SalesReceiptsPage,
});

function SalesReceiptsPage() {
  const { id, isNew } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  if (id || isNew) {
    return (
      <SalesReceiptForm
        receiptId={id}
        onClose={() => void navigate({ search: { id: undefined, isNew: false } })}
        onSaved={(savedId) => void navigate({ search: { id: savedId, isNew: false } })}
      />
    );
  }

  return (
    <SalesDocList
      type="sales_receipt"
      title="Sales receipts"
      subtitle="Immediate cash and POS sales receipts"
      printable
      onAddOverride={() => void navigate({ to: "/sales-receipts/new" })}
      onOpenOverride={(rid) => void navigate({ search: { id: rid, isNew: false } })}
    />
  );
}
