import React, { Suspense } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

const PrintLayoutDesigner = React.lazy(() =>
  import("@/components/PrintLayoutDesigner").then((m) => ({ default: m.PrintLayoutDesigner })),
);

export const Route = createFileRoute("/_authenticated/settings/form-templates_/designer/$id")({
  head: () => ({
    meta: [{ title: "Edit Print Layout — ABL Inventory" }],
  }),
  component: EditDesignerPage,
});

function EditDesignerPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  return (
    <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading layout designer...</div>}>
      <PrintLayoutDesigner
        layoutId={id}
        onClose={() => void navigate({ to: "/settings/form-templates" })}
      />
    </Suspense>
  );
}
