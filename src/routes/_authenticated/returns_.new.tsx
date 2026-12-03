import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { CustomerReturnForm } from "@/components/CustomerReturnForm";

export const Route = createFileRoute("/_authenticated/returns_/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    fromInvoice: typeof s["fromInvoice"] === "string" ? s["fromInvoice"] : undefined,
    fromSalesReceipt: typeof s["fromSalesReceipt"] === "string" ? s["fromSalesReceipt"] : undefined,
  }),
  head: () => ({
    meta: [{ title: "New Customer Return — ABL Inventory" }],
  }),
  component: NewCustomerReturnPage,
});

function NewCustomerReturnPage() {
  const { fromInvoice, fromSalesReceipt } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <CustomerReturnForm
      fromInvoiceId={fromInvoice}
      fromSalesReceiptId={fromSalesReceipt}
      onClose={() => {
        if (fromInvoice) {
          void navigate({ to: "/invoices", search: { id: fromInvoice, isNew: false, fromSo: undefined } });
        } else if (fromSalesReceipt) {
          void navigate({ to: "/sales-receipts", search: { id: fromSalesReceipt, isNew: false } });
        } else {
          void navigate({ to: "/returns" });
        }
      }}
      onSaved={() => {
        if (fromInvoice) {
          void navigate({ to: "/invoices", search: { id: fromInvoice, isNew: false, fromSo: undefined } });
        } else {
          void navigate({ to: "/returns" });
        }
      }}
    />
  );
}
