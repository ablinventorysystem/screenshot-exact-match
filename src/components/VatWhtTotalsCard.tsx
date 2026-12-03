import { peso } from "@/lib/format";
import type { InvoiceTotalsResult, PriceMode } from "@/lib/ph-tax";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

export function VatWhtTotalsCard({
  totals,
  priceEntryMode,
  onPriceEntryModeChange,
  wht1Enabled,
  wht1Rate,
  onWht1Toggle,
  onWht1RateChange,
  wht2Enabled,
  wht2Rate,
  onWht2Toggle,
  onWht2RateChange,
  allowBothWht,
  depositAmount = 0,
  readOnly = false,
}: {
  totals: InvoiceTotalsResult;
  priceEntryMode: PriceMode;
  onPriceEntryModeChange: (mode: PriceMode) => void;
  wht1Enabled: boolean;
  wht1Rate: number;
  onWht1Toggle: (on: boolean) => void;
  onWht1RateChange: (rate: number) => void;
  wht2Enabled: boolean;
  wht2Rate: number;
  onWht2Toggle: (on: boolean) => void;
  onWht2RateChange: (rate: number) => void;
  allowBothWht: boolean;
  depositAmount?: number | undefined;
  readOnly?: boolean | undefined;
}) {
  const handleWht1 = (on: boolean) => {
    onWht1Toggle(on);
    if (on && !allowBothWht && wht2Enabled) {
      onWht2Toggle(false);
    }
  };

  const handleWht2 = (on: boolean) => {
    onWht2Toggle(on);
    if (on && !allowBothWht && wht1Enabled) {
      onWht1Toggle(false);
    }
  };

  return (
    <div className="flex flex-col justify-between rounded-[10px] border bg-card p-4">
      <div className="space-y-2 text-sm">
        <div className="flex items-center justify-between border-b pb-2 text-xs text-muted-foreground">
          <span>Price entry mode</span>
          <button
            type="button"
            disabled={readOnly}
            onClick={() =>
              onPriceEntryModeChange(priceEntryMode === "inclusive" ? "exclusive" : "inclusive")
            }
            className="rounded-[6px] border px-2 py-0.5 font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {priceEntryMode === "inclusive" ? "VAT-inclusive" : "VAT-exclusive"}
          </button>
        </div>

        <div className="flex justify-between">
          <span className="text-muted-foreground">Total Sales (VAT Inclusive)</span>
          <span className="tabular-nums">₱{peso(totals.totalSalesVatInclusive)}</span>
        </div>

        {totals.vatExemptSales > 0 && (
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">VAT-Exempt Sales</span>
            <span className="tabular-nums">₱{peso(totals.vatExemptSales)}</span>
          </div>
        )}

        {totals.zeroRatedSales > 0 && (
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Zero-Rated Sales</span>
            <span className="tabular-nums">₱{peso(totals.zeroRatedSales)}</span>
          </div>
        )}

        <div className="flex justify-between">
          <span className="text-muted-foreground">Less: VAT</span>
          <span className="tabular-nums">₱{peso(totals.lessVat)}</span>
        </div>

        <div className="flex justify-between">
          <span className="text-muted-foreground">Amount: Net of VAT</span>
          <span className="tabular-nums">₱{peso(totals.netOfVat)}</span>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2">
            <Switch checked={wht1Enabled} disabled={readOnly} onCheckedChange={handleWht1} />
            <span className="text-xs">Withholding Tax 1</span>
            <Input
              type="number"
              min="0"
              max="100"
              step="any"
              className="h-7 w-14 text-right text-xs"
              value={wht1Rate}
              disabled={readOnly}
              onChange={(e) => onWht1RateChange(parseFloat(e.target.value) || 0)}
            />
            <span className="text-xs text-muted-foreground">%</span>
          </div>
          <span className={`text-xs tabular-nums ${totals.wht1Amount > 0 ? "text-destructive" : "text-muted-foreground"}`}>
            {totals.wht1Amount > 0 ? `-₱${peso(totals.wht1Amount)}` : "₱0.00"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Switch checked={wht2Enabled} disabled={readOnly} onCheckedChange={handleWht2} />
            <span className="text-xs">Withholding Tax 2</span>
            <Input
              type="number"
              min="0"
              max="100"
              step="any"
              className="h-7 w-14 text-right text-xs"
              value={wht2Rate}
              disabled={readOnly}
              onChange={(e) => onWht2RateChange(parseFloat(e.target.value) || 0)}
            />
            <span className="text-xs text-muted-foreground">%</span>
          </div>
          <span className={`text-xs tabular-nums ${totals.wht2Amount > 0 ? "text-destructive" : "text-muted-foreground"}`}>
            {totals.wht2Amount > 0 ? `-₱${peso(totals.wht2Amount)}` : "₱0.00"}
          </span>
        </div>

        <div className="flex justify-between border-t pt-2.5 text-base font-bold">
          <span>TOTAL AMOUNT DUE</span>
          <span className="tabular-nums">₱{peso(totals.totalAmountDue)}</span>
        </div>

        {depositAmount > 0 && (
          <div className="flex justify-between pt-1 text-sm font-medium text-primary">
            <span>Balance due</span>
            <span className="tabular-nums">₱{peso(totals.balanceDue)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
