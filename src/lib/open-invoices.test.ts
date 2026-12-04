import { describe, expect, it, vi } from "vitest";
import { fetchCustomerOpenInvoices } from "./open-invoices";
import { parseDbError } from "@/components/ErrorPanel";

function makeMockClient(batches: Array<{ data: any[] | null; error: any }>) {
  let callIdx = 0;
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    gt: () => chain,
    order: () => chain,
    range: vi.fn(async () => {
      const res = batches[callIdx] ?? { data: [], error: null };
      callIdx += 1;
      return res;
    }),
  };
  return {
    from: vi.fn(() => chain),
    _chain: chain,
  } as any;
}

describe("fetchCustomerOpenInvoices", () => {
  it("returns open invoices and filters out zero-balance rows", async () => {
    const client = makeMockClient([
      {
        data: [
          {
            id: "inv-1",
            ref_no: "SI-000001",
            type: "invoice",
            txn_date: "2026-11-01",
            due_date: "2026-12-01",
            party_id: "cust-1",
            total: 1000,
            amount_due: 1000,
            balance: 1000,
            wht1_amount: 0,
            wht2_amount: 0,
            ewt_amount: 0,
            deposit_amount: 0,
            status: "open",
            voided: false,
            archived: false,
          },
          {
            id: "inv-2",
            ref_no: "SI-000002",
            type: "invoice",
            txn_date: "2026-11-02",
            due_date: "2026-12-02",
            party_id: "cust-1",
            total: 500,
            amount_due: 0,
            balance: 0,
            wht1_amount: 0,
            wht2_amount: 0,
            ewt_amount: 0,
            deposit_amount: 500,
            status: "partially_paid",
            voided: false,
            archived: false,
          },
        ],
        error: null,
      },
    ]);

    const rows = await fetchCustomerOpenInvoices(client, "comp-1", "cust-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe("inv-1");
    expect(rows[0]?.open_balance).toBe(1000);
  });

  it("returns an empty list when customer has no open invoices", async () => {
    const client = makeMockClient([{ data: [], error: null }]);
    const rows = await fetchCustomerOpenInvoices(client, "comp-1", "cust-1");
    expect(rows).toEqual([]);
  });

  it("paginates when more than 1000 invoices are returned", async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `inv-${i}`,
      ref_no: `SI-${i}`,
      type: "invoice",
      txn_date: "2026-11-01",
      due_date: "2026-12-01",
      party_id: "cust-1",
      total: 100,
      amount_due: 100,
      balance: 100,
      status: "open",
      voided: false,
      archived: false,
    }));
    const page2 = [
      {
        id: "inv-1000",
        ref_no: "SI-1000",
        type: "invoice",
        txn_date: "2026-11-01",
        due_date: "2026-12-01",
        party_id: "cust-1",
        total: 250,
        amount_due: 250,
        balance: 250,
        status: "open",
        voided: false,
        archived: false,
      },
    ];
    const client = makeMockClient([
      { data: page1, error: null },
      { data: page2, error: null },
    ]);

    const rows = await fetchCustomerOpenInvoices(client, "comp-1", "cust-1");
    expect(rows).toHaveLength(1001);
    expect(client._chain.range).toHaveBeenCalledTimes(2);
    expect(client._chain.range).toHaveBeenNthCalledWith(1, 0, 999);
    expect(client._chain.range).toHaveBeenNthCalledWith(2, 1000, 1999);
  });

  it("throws PostgREST/Postgres errors so ErrorPanel can surface them", async () => {
    const client = makeMockClient([
      { data: null, error: { code: "42703", message: "column transactions.archived does not exist" } },
    ]);
    await expect(fetchCustomerOpenInvoices(client, "comp-1", "cust-1")).rejects.toMatchObject({
      code: "42703",
    });
  });
});

describe("parseDbError", () => {
  it.each(["42703", "42P01", "42883", "PGRST202", "PGRST204"])(
    "flags %s as missing DB object",
    (code) => {
      const parsed = parseDbError({ code, message: "missing" });
      expect(parsed.isMissingDbObject).toBe(true);
      expect(parsed.code).toBe(code);
    }
  );

  it("handles permission denied and timeout without flagging as missing DB object", () => {
    expect(parseDbError({ code: "42501", message: "permission denied" }).isMissingDbObject).toBe(false);
    expect(parseDbError({ code: "57014", message: "statement timeout" }).isMissingDbObject).toBe(false);
  });
});
