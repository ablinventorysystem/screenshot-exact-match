import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ShipmentForm } from "@/components/ShipmentForm";

export const Route = createFileRoute("/_authenticated/shipments_/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    fromSO: typeof s["fromSO"] === "string" ? s["fromSO"] : undefined,
  }),
  head: () => ({
    meta: [{ title: "New Shipment — ABL Inventory" }],
  }),
  component: NewShipmentPage,
});

function NewShipmentPage() {
  const { fromSO } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <ShipmentForm
      fromSoId={fromSO}
      onClose={() => {
        if (fromSO) {
          void navigate({ to: "/sales-orders", search: { id: fromSO, isNew: false, template: undefined } });
        } else {
          void navigate({ to: "/shipments" });
        }
      }}
      onSaved={(_id, backToSoId) => {
        if (backToSoId) {
          void navigate({ to: "/sales-orders", search: { id: backToSoId, isNew: false, template: undefined } });
        } else {
          void navigate({ to: "/shipments" });
        }
      }}
    />
  );
}
