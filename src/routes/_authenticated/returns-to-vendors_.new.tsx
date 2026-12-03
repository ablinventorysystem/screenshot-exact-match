import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { VendorReturnForm } from "@/components/VendorReturnForm";

export const Route = createFileRoute("/_authenticated/returns-to-vendors_/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    fromPO: typeof s["fromPO"] === "string" ? s["fromPO"] : undefined,
  }),
  head: () => ({
    meta: [{ title: "Return to Vendor — ABL Inventory" }],
  }),
  component: NewVendorReturnPage,
});

function NewVendorReturnPage() {
  const { fromPO } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <VendorReturnForm
      fromPoId={fromPO}
      onClose={() => {
        if (fromPO) {
          void navigate({ to: "/purchase-orders", search: { id: fromPO, isNew: false } });
        } else {
          void navigate({ to: "/returns-to-vendors" });
        }
      }}
      onSaved={() => {
        void navigate({ to: "/returns-to-vendors" });
      }}
    />
  );
}
