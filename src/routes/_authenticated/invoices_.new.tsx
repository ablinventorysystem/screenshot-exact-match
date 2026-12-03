import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { InvoiceForm } from "@/components/InvoiceForm";

export const Route = createFileRoute("/_authenticated/invoices_/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    fromSO: typeof s["fromSO"] === "string" ? s["fromSO"] : typeof s["fromSo"] === "string" ? s["fromSo"] : undefined,
  }),
  head: () => ({
    meta: [{ title: "New Invoice — ABL Inventory" }],
  }),
  component: NewInvoicePage,
});

function NewInvoicePage() {
  const { fromSO } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <InvoiceForm
      fromSoId={fromSO}
      onClose={() => void navigate({ to: "/invoices", search: { id: undefined, isNew: false, fromSo: undefined } })}
      onSaved={(id) => void navigate({ to: "/invoices", search: { id, isNew: false, fromSo: undefined } })}
    />
  );
}
