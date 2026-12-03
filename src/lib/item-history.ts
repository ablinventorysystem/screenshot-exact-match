import { round2 } from "@/lib/ph-tax";

export type MovementEventType =
  | "receipt"
  | "shipment"
  | "sales_receipt"
  | "invoice"
  | "adjustment"
  | "transfer"
  | "build_consume"
  | "build_produce"
  | "return"
  | "rma"
  | "vendor_return"
  | "opening";

export interface InventoryMovementInput {
  id: string;
  txn_id?: string | null;
  event_type: MovementEventType | string;
  ref_no: string;
  txn_date: string;
  created_at?: string | null;
  qty_delta: number;
  unit_cost: number;
  location_id?: string | null;
  to_location_id?: string | null;
  from_location_name?: string | null;
  to_location_name?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  entity_name?: string | null;
  lot_serial?: string | null;
}

export interface ItemHistoryRow {
  id: string;
  txn_id: string | null;
  txn_date: string;
  created_at: string;
  event_type: string;
  ref_no: string;
  txn_qty: number;
  total_qty: number;
  cost_basis: number;
  variance: number;
  total_cost_basis: number;
  avg_value: number;
  txn_cost_per_unit: number;
  entity_name: string | null;
  from_location: string | null;
  to_location: string | null;
  lot_serial: string | null;
}

export interface ItemHistoryResult {
  rows: ItemHistoryRow[];
  ledgerTotalQty: number;
}

const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

export function formatSignedQty(qty: number, decimals = 0): string {
  const abs = Math.abs(qty);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  if (qty > 0) return `+${formatted}`;
  if (qty < 0) return `-${formatted}`;
  return formatted;
}

/**
 * Computes chronological moving-average costing for item movements,
 * then returns rows sorted newest-first (Date descending).
 */
export function computeItemHistory(
  movements: InventoryMovementInput[],
  opts: { itemCost?: number; locationId?: string | null } = {},
): ItemHistoryResult {
  const itemCost = Number(opts.itemCost ?? 0);
  const locationId = opts.locationId ?? null;

  const filtered = locationId
    ? movements.filter((m) => m.location_id === locationId || m.to_location_id === locationId)
    : movements;

  const sortedAsc = [...filtered].sort((a, b) => {
    const d = a.txn_date.localeCompare(b.txn_date);
    if (d !== 0) return d;
    const c = (a.created_at ?? "").localeCompare(b.created_at ?? "");
    if (c !== 0) return c;
    return a.id.localeCompare(b.id);
  });

  let totalQty = 0;
  let totalCostBasis = 0;
  let avgValue = 0;
  const computed: ItemHistoryRow[] = [];

  for (const m of sortedAsc) {
    let signedQty = Number(m.qty_delta ?? 0);
    if (locationId && m.event_type === "transfer") {
      if (m.location_id === locationId && m.to_location_id !== locationId) {
        signedQty = -Math.abs(signedQty);
      } else if (m.to_location_id === locationId && m.location_id !== locationId) {
        signedQty = Math.abs(signedQty);
      }
    }

    const absQty = Math.abs(signedQty);
    let txnCostPerUnit: number;
    let costBasis: number;

    if (signedQty > 0) {
      txnCostPerUnit = Number(m.unit_cost ?? itemCost);
      costBasis = round2(absQty * txnCostPerUnit);
      totalQty = totalQty + absQty;
      totalCostBasis = round2(totalCostBasis + costBasis);
      avgValue = totalQty > 0 ? round4(totalCostBasis / totalQty) : 0;
    } else if (signedQty < 0) {
      txnCostPerUnit = avgValue > 0 ? avgValue : Number(m.unit_cost || itemCost || 0);
      costBasis = round2(absQty * txnCostPerUnit);
      totalQty = totalQty - absQty;
      totalCostBasis = totalQty === 0 ? 0 : round2(totalCostBasis - costBasis);
      avgValue = totalQty > 0 ? round4(totalCostBasis / totalQty) : 0;
    } else {
      txnCostPerUnit = avgValue;
      costBasis = 0;
    }

    const variance = round2(costBasis - absQty * itemCost);

    let fromLocation = m.from_location_name ?? null;
    let toLocation = m.to_location_name ?? null;
    if (m.event_type !== "transfer") {
      if (signedQty > 0) {
        toLocation = toLocation ?? fromLocation;
        fromLocation = null;
      } else if (signedQty < 0) {
        fromLocation = fromLocation ?? null;
        toLocation = null;
      }
    }

    computed.push({
      id: m.id,
      txn_id: m.txn_id ?? null,
      txn_date: m.txn_date,
      created_at: m.created_at ?? "",
      event_type: m.event_type,
      ref_no: m.ref_no,
      txn_qty: signedQty,
      total_qty: totalQty,
      cost_basis: costBasis,
      variance,
      total_cost_basis: totalCostBasis,
      avg_value: avgValue,
      txn_cost_per_unit: round4(txnCostPerUnit),
      entity_name: m.entity_name ?? null,
      from_location: fromLocation,
      to_location: toLocation,
      lot_serial: m.lot_serial ?? null,
    });
  }

  return {
    rows: computed.reverse(),
    ledgerTotalQty: totalQty,
  };
}
