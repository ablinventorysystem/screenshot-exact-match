import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ReceivePaymentForm } from "@/components/ReceivePaymentForm";

export const Route = createFileRoute("/_authenticated/payments_/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    customerId: typeof s["customerId"] === "string" ? s["customerId"] : undefined,
    invoiceId: typeof s["invoiceId"] === "string" ? s["invoiceId"] : undefined,
  }),
  head: () => ({
    meta: [{ title: "Receive Payment — ABL Inventory" }],
  }),
  component: NewPaymentPage,
});

function NewPaymentPage() {
  const { customerId, invoiceId } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <ReceivePaymentForm
      initialCustomerId={customerId}
      initialInvoiceId={invoiceId}
      onClose={() => void navigate({ to: "/payments" })}
      onSaved={() => void navigate({ to: "/payments" })}
    />
  );
}
