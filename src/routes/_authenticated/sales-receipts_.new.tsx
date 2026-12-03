import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SalesReceiptForm } from "@/components/SalesReceiptForm";

export const Route = createFileRoute("/_authenticated/sales-receipts_/new")({
  head: () => ({
    meta: [{ title: "New Sales Receipt — ABL Inventory" }],
  }),
  component: NewSalesReceiptPage,
});

function NewSalesReceiptPage() {
  const navigate = useNavigate();
  return (
    <SalesReceiptForm
      onClose={() => void navigate({ to: "/sales-receipts", search: { id: undefined, isNew: false } })}
      onSaved={() => void navigate({ to: "/sales-receipts", search: { id: undefined, isNew: false } })}
    />
  );
}
