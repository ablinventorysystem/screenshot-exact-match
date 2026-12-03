import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SalesOrderForm } from "@/routes/_authenticated/sales-orders";

export const Route = createFileRoute("/_authenticated/sales-orders_/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    template: typeof s["template"] === "string" ? s["template"] : undefined,
  }),
  head: () => ({
    meta: [{ title: "New Sales Order — ABL Inventory" }],
  }),
  component: NewSalesOrderPage,
});

function NewSalesOrderPage() {
  const { template } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <SalesOrderForm
      templateId={template}
      onBack={() => void navigate({ to: "/sales-orders", search: { id: undefined, isNew: false, template: undefined } })}
      onSavedId={(id) => void navigate({ to: "/sales-orders", search: { id, isNew: false, template: undefined } })}
    />
  );
}
