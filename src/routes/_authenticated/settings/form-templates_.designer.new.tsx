import React, { Suspense } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { LayoutDocType } from "@/lib/print-layouts";

const PrintLayoutDesigner = React.lazy(() =>
  import("@/components/PrintLayoutDesigner").then((m) => ({ default: m.PrintLayoutDesigner })),
);

export const Route = createFileRoute("/_authenticated/settings/form-templates_/designer/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    docType:
      s["docType"] === "sales_receipt" || s["docType"] === "purchase_order"
        ? (s["docType"] as LayoutDocType)
        : ("invoice" as LayoutDocType),
  }),
  head: () => ({
    meta: [{ title: "New Print Layout — ABL Inventory" }],
  }),
  component: NewDesignerPage,
});

function NewDesignerPage() {
  const { docType } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading layout designer...</div>}>
      <PrintLayoutDesigner
        initialDocType={docType}
        onClose={() => void navigate({ to: "/settings/form-templates" })}
        onSavedId={(id) =>
          void navigate({ to: "/settings/form-templates/designer/$id", params: { id } })
        }
      />
    </Suspense>
  );
}
