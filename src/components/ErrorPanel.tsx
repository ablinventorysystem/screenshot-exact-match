import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface ErrorPanelProps {
  title: string;
  error: unknown;
  source?: string;
  migrationHint?: string;
  onRetry?: () => void;
}

export interface ParsedDbError {
  code: string | null;
  message: string;
  hint: string | null;
  details: string | null;
  isMissingDbObject: boolean;
}

const MISSING_OBJECT_CODES = new Set(["42703", "42P01", "42883", "PGRST202", "PGRST204"]);

export function parseDbError(error: unknown): ParsedDbError {
  if (!error || typeof error !== "object") {
    return {
      code: null,
      message: typeof error === "string" ? error : "Unknown error",
      hint: null,
      details: null,
      isMissingDbObject: false,
    };
  }
  const e = error as Record<string, unknown>;
  const code = typeof e["code"] === "string" ? e["code"] : null;
  const message = typeof e["message"] === "string" ? e["message"] : String(error);
  const hint = typeof e["hint"] === "string" ? e["hint"] : null;
  const details = typeof e["details"] === "string" ? e["details"] : null;
  const isMissingDbObject = code !== null && MISSING_OBJECT_CODES.has(code);
  return { code, message, hint, details, isMissingDbObject };
}

export function ErrorPanel({
  title,
  error,
  source,
  migrationHint = "20261204000003_open_invoices_schema_and_grants.sql",
  onRetry,
}: ErrorPanelProps) {
  const [open, setOpen] = useState(false);
  const parsed = parseDbError(error);

  useEffect(() => {
    if (error) {
      console.error(`[ErrorPanel${source ? `:${source}` : ""}]`, error);
    }
  }, [error, source]);

  return (
    <div className="rounded-[6px] border border-destructive/40 bg-destructive/5 p-4 text-left text-sm text-destructive">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {parsed.isMissingDbObject ? (
            <p className="font-medium">
              Database update required: run <code className="rounded bg-destructive/10 px-1 py-0.5 text-xs">{migrationHint}</code>
            </p>
          ) : (
            <p className="font-medium">{title}</p>
          )}
        </div>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="mt-2 inline-flex items-center gap-1 text-xs text-destructive/80 hover:underline"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Technical details
      </button>

      {open && (
        <div className="mt-2 space-y-1 rounded-[6px] border border-destructive/20 bg-background p-2.5 font-mono text-xs text-foreground">
          {source && <div>Source: {source}</div>}
          {parsed.code && <div>Code: {parsed.code}</div>}
          <div>Message: {parsed.message}</div>
          {parsed.hint && <div>Hint: {parsed.hint}</div>}
          {parsed.details && <div>Details: {parsed.details}</div>}
        </div>
      )}
    </div>
  );
}
