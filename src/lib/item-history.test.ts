import { describe, expect, it } from "vitest";
import { computeItemHistory, formatSignedQty } from "./item-history";

describe("computeItemHistory (moving average & transfers)", () => {
  it("computes running quantity and moving average cost on receipts and shipments", () => {
    const res = computeItemHistory(
      [
        {
          id: "1",
          event_type: "receipt",
          ref_no: "RCV-001",
          txn_date: "2026-10-01",
          qty_delta: 10,
          unit_cost: 100,
          from_location_name: "Matina",
        },
        {
          id: "2",
          event_type: "receipt",
          ref_no: "RCV-002",
          txn_date: "2026-10-02",
          qty_delta: 10,
          unit_cost: 120,
          from_location_name: "Matina",
        },
        {
          id: "3",
          event_type: "shipment",
          ref_no: "SHP-001",
          txn_date: "2026-10-03",
          qty_delta: -5,
          unit_cost: 0,
          from_location_name: "Matina",
        },
      ],
      { itemCost: 100 },
    );

    expect(res.ledgerTotalQty).toBe(15);
    // Ordered newest-first
    const [ship, rcv2, rcv1] = res.rows;
    expect(rcv1?.total_qty).toBe(10);
    expect(rcv1?.avg_value).toBe(100);
    expect(rcv1?.total_cost_basis).toBe(1000);

    expect(rcv2?.total_qty).toBe(20);
    expect(rcv2?.avg_value).toBe(110);
    expect(rcv2?.total_cost_basis).toBe(2200);
    expect(rcv2?.variance).toBe(200); // 1200 - 10*100

    expect(ship?.txn_qty).toBe(-5);
    expect(ship?.total_qty).toBe(15);
    expect(ship?.txn_cost_per_unit).toBe(110);
    expect(ship?.cost_basis).toBe(550);
    expect(ship?.total_cost_basis).toBe(1650);
    expect(ship?.avg_value).toBe(110);
  });

  it("renders the SOS shipment example (qty -1, total 0, cost 384.99)", () => {
    const res = computeItemHistory(
      [
        {
          id: "1",
          event_type: "receipt",
          ref_no: "RCV-100",
          txn_date: "2026-10-01",
          qty_delta: 1,
          unit_cost: 384.99,
          from_location_name: "Matina",
        },
        {
          id: "2",
          event_type: "shipment",
          ref_no: "SHP-100",
          txn_date: "2026-10-05",
          qty_delta: -1,
          unit_cost: 384.99,
          from_location_name: "Matina",
        },
      ],
      { itemCost: 384.99 },
    );

    const ship = res.rows[0]!;
    expect(ship.txn_qty).toBe(-1);
    expect(formatSignedQty(ship.txn_qty)).toBe("-1");
    expect(ship.total_qty).toBe(0);
    expect(ship.txn_cost_per_unit).toBe(384.99);
    expect(ship.cost_basis).toBe(384.99);
    expect(ship.total_cost_basis).toBe(0);
    expect(ship.avg_value).toBe(0);
    expect(ship.variance).toBe(0);
  });

  it("handles transfers with From/To locations and location-filtered running balance", () => {
    const movements = [
      {
        id: "1",
        event_type: "receipt",
        ref_no: "RCV-1",
        txn_date: "2026-10-01",
        qty_delta: 10,
        unit_cost: 50,
        location_id: "loc-a",
        from_location_name: "Loc A",
      },
      {
        id: "2",
        event_type: "transfer",
        ref_no: "TRF-1",
        txn_date: "2026-10-02",
        qty_delta: 4,
        unit_cost: 50,
        location_id: "loc-a",
        to_location_id: "loc-b",
        from_location_name: "Loc A",
        to_location_name: "Loc B",
      },
    ];

    const locA = computeItemHistory(movements, { itemCost: 50, locationId: "loc-a" });
    expect(locA.ledgerTotalQty).toBe(6);
    expect(locA.rows[0]?.txn_qty).toBe(-4);
    expect(locA.rows[0]?.from_location).toBe("Loc A");
    expect(locA.rows[0]?.to_location).toBe("Loc B");

    const locB = computeItemHistory(movements, { itemCost: 50, locationId: "loc-b" });
    expect(locB.ledgerTotalQty).toBe(4);
    expect(locB.rows[0]?.txn_qty).toBe(4);
    expect(formatSignedQty(locB.rows[0]!.txn_qty)).toBe("+4");
  });
});
