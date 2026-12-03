import React, { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { peso } from "@/lib/format";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

export interface CustomerOption {
  id: string;
  name: string;
  registered_name: string | null;
  registered_address: string | null;
  tin: string | null;
  branch_code: string | null;
  phone: string | null;
  tax_type: string;
  terms: string | null;
  default_atc: string | null;
  sc_pwd_id: string | null;
  sc_pwd_name: string | null;
}

export interface VendorOption {
  id: string;
  name: string;
  registered_name: string | null;
  registered_address: string | null;
  tin: string | null;
  branch_code: string | null;
  phone: string | null;
  tax_type: string;
  terms: string | null;
  default_atc: string | null;
}

export interface ItemOption {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  barcode: string | null;
  price: number;
  cost: number;
  uom: string;
  type: string;
  tracking: string;
  decimals_allowed: number;
  preferred_vendor_id: string | null;
  tax_code_id: string | null;
  tax_code?: { id: string; code: string; kind: string; rate: number } | null;
  on_hand?: number;
}

const CUST_COLS =
  "id, name, registered_name, registered_address, tin, branch_code, phone, tax_type, terms, default_atc, sc_pwd_id, sc_pwd_name";
const VEND_COLS =
  "id, name, registered_name, registered_address, tin, branch_code, phone, tax_type, terms, default_atc";
const ITEM_COLS =
  "id, sku, name, description, barcode, price, cost, uom, type, tracking, decimals_allowed, preferred_vendor_id, tax_code_id, tax_code:tax_codes(id, code, kind, rate), inventory_levels(qty, location_id)";

function mapItemRow(r: Record<string, unknown>, locationId?: string | null): ItemOption {
  const levels = (r["inventory_levels"] as { qty: number; location_id: string | null }[] | null) ?? [];
  const onHand = locationId
    ? levels.filter((l) => l.location_id === locationId).reduce((s, l) => s + Number(l.qty ?? 0), 0)
    : levels.reduce((s, l) => s + Number(l.qty ?? 0), 0);
  return {
    id: String(r["id"]),
    sku: String(r["sku"] ?? ""),
    name: String(r["name"] ?? ""),
    description: (r["description"] as string | null) ?? null,
    barcode: (r["barcode"] as string | null) ?? null,
    price: Number(r["price"] ?? 0),
    cost: Number(r["cost"] ?? 0),
    uom: String(r["uom"] ?? "pcs"),
    type: String(r["type"] ?? "inventory"),
    tracking: String(r["tracking"] ?? "none"),
    decimals_allowed: Number(r["decimals_allowed"] ?? 0),
    preferred_vendor_id: (r["preferred_vendor_id"] as string | null) ?? null,
    tax_code_id: (r["tax_code_id"] as string | null) ?? null,
    tax_code: (r["tax_code"] as ItemOption["tax_code"]) ?? null,
    on_hand: onHand,
  };
}

export const CustomerSelect = React.memo(function CustomerSelect({
  id,
  value,
  selectedLabel,
  onChange,
  disabled,
  className,
  placeholder = "Select customer...",
}: {
  id?: string | undefined;
  value: string;
  selectedLabel?: string | undefined;
  onChange: (id: string, customer?: CustomerOption) => void;
  disabled?: boolean | undefined;
  className?: string | undefined;
  placeholder?: string | undefined;
}) {
  const { companyId, canWrite } = useCompany();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);

  const fetchOptions = useCallback(
    async (query: string) => {
      if (!companyId) return [];
      let q = supabase
        .from("customers")
        .select(CUST_COLS)
        .eq("company_id", companyId)
        .eq("archived", false)
        .order("name")
        .limit(50);
      const trimmed = query.trim();
      if (trimmed) {
        q = q.or(
          `name.ilike.%${trimmed}%,registered_name.ilike.%${trimmed}%,tin.ilike.%${trimmed}%,branch_code.ilike.%${trimmed}%,phone.ilike.%${trimmed}%,registered_address.ilike.%${trimmed}%`,
        );
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as CustomerOption[];
    },
    [companyId],
  );

  const fetchById = useCallback(async (cid: string) => {
    const { data } = await supabase.from("customers").select(CUST_COLS).eq("id", cid).maybeSingle();
    return (data as CustomerOption | null) ?? null;
  }, []);

  return (
    <>
      <SearchableSelect<CustomerOption>
        id={id}
        ariaLabel="Customer"
        value={value}
        selectedLabel={selectedLabel}
        onChange={onChange}
        fetchOptions={fetchOptions}
        fetchById={fetchById}
        queryKey={["cust-combobox", companyId]}
        placeholder={placeholder}
        searchPlaceholder="Search customer by name, TIN, phone, city..."
        disabled={disabled}
        className={className}
        panelClassName="min-w-[340px]"
        onAddNew={canWrite ? () => setCreateOpen(true) : undefined}
        addNewLabel="+ Add new customer"
        renderOption={(c) => {
          const secondary = [c.registered_address, c.tin].filter(Boolean).join(" · ");
          return (
            <div className="flex w-full flex-col gap-0.5 overflow-hidden">
              <span className="truncate font-medium text-foreground">{c.name}</span>
              {secondary && <span className="truncate text-xs text-muted-foreground">{secondary}</span>}
            </div>
          );
        }}
      />
      {createOpen && companyId && (
        <QuickCreateCustomerDrawer
          open={createOpen}
          onOpenChange={setCreateOpen}
          companyId={companyId}
          onCreated={(cust) => {
            qc.invalidateQueries({ queryKey: ["cust-combobox", companyId] });
            onChange(cust.id, cust);
          }}
        />
      )}
    </>
  );
});

export const VendorSelect = React.memo(function VendorSelect({
  id,
  value,
  selectedLabel,
  onChange,
  disabled,
  className,
  placeholder = "Select vendor...",
}: {
  id?: string | undefined;
  value: string;
  selectedLabel?: string | undefined;
  onChange: (id: string, vendor?: VendorOption) => void;
  disabled?: boolean | undefined;
  className?: string | undefined;
  placeholder?: string | undefined;
}) {
  const { companyId, canWrite } = useCompany();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);

  const fetchOptions = useCallback(
    async (query: string) => {
      if (!companyId) return [];
      let q = supabase
        .from("vendors")
        .select(VEND_COLS)
        .eq("company_id", companyId)
        .eq("archived", false)
        .order("name")
        .limit(50);
      const trimmed = query.trim();
      if (trimmed) {
        q = q.or(
          `name.ilike.%${trimmed}%,registered_name.ilike.%${trimmed}%,tin.ilike.%${trimmed}%,branch_code.ilike.%${trimmed}%,phone.ilike.%${trimmed}%,registered_address.ilike.%${trimmed}%`,
        );
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as VendorOption[];
    },
    [companyId],
  );

  const fetchById = useCallback(async (vid: string) => {
    const { data } = await supabase.from("vendors").select(VEND_COLS).eq("id", vid).maybeSingle();
    return (data as VendorOption | null) ?? null;
  }, []);

  return (
    <>
      <SearchableSelect<VendorOption>
        id={id}
        ariaLabel="Vendor"
        value={value}
        selectedLabel={selectedLabel}
        onChange={onChange}
        fetchOptions={fetchOptions}
        fetchById={fetchById}
        queryKey={["vend-combobox", companyId]}
        placeholder={placeholder}
        searchPlaceholder="Search vendor by name, TIN, phone, city..."
        disabled={disabled}
        className={className}
        panelClassName="min-w-[340px]"
        onAddNew={canWrite ? () => setCreateOpen(true) : undefined}
        addNewLabel="+ Add new vendor"
        renderOption={(v) => {
          const secondary = [v.registered_address, v.tin].filter(Boolean).join(" · ");
          return (
            <div className="flex w-full flex-col gap-0.5 overflow-hidden">
              <span className="truncate font-medium text-foreground">{v.name}</span>
              {secondary && <span className="truncate text-xs text-muted-foreground">{secondary}</span>}
            </div>
          );
        }}
      />
      {createOpen && companyId && (
        <QuickCreateVendorDrawer
          open={createOpen}
          onOpenChange={setCreateOpen}
          companyId={companyId}
          onCreated={(vend) => {
            qc.invalidateQueries({ queryKey: ["vend-combobox", companyId] });
            onChange(vend.id, vend);
          }}
        />
      )}
    </>
  );
});

export const ItemSelect = React.memo(function ItemSelect({
  id,
  value,
  selectedLabel,
  locationId,
  onChange,
  disabled,
  className,
  placeholder = "Select item...",
}: {
  id?: string | undefined;
  value: string;
  selectedLabel?: string | undefined;
  locationId?: string | undefined;
  onChange: (id: string, item?: ItemOption) => void;
  disabled?: boolean | undefined;
  className?: string | undefined;
  placeholder?: string | undefined;
}) {
  const { companyId, canWrite } = useCompany();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);

  const fetchOptions = useCallback(
    async (query: string) => {
      if (!companyId) return [];
      let q = supabase
        .from("items")
        .select(ITEM_COLS)
        .eq("company_id", companyId)
        .eq("archived", false)
        .order("sku")
        .limit(50);
      const trimmed = query.trim();
      if (trimmed) {
        q = q.or(
          `sku.ilike.%${trimmed}%,name.ilike.%${trimmed}%,description.ilike.%${trimmed}%,barcode.ilike.%${trimmed}%`,
        );
      }
      const { data, error } = await q;
      if (error) throw error;
      return ((data ?? []) as Record<string, unknown>[]).map((r) => mapItemRow(r, locationId));
    },
    [companyId, locationId],
  );

  const fetchById = useCallback(
    async (iid: string) => {
      const { data } = await supabase.from("items").select(ITEM_COLS).eq("id", iid).maybeSingle();
      return data ? mapItemRow(data as Record<string, unknown>, locationId) : null;
    },
    [locationId],
  );

  return (
    <>
      <SearchableSelect<ItemOption>
        id={id}
        ariaLabel="Item"
        value={value}
        selectedLabel={selectedLabel}
        onChange={onChange}
        fetchOptions={fetchOptions}
        fetchById={fetchById}
        queryKey={["item-combobox", companyId, locationId ?? "all"]}
        getOptionLabel={(it) => (it.sku ? `${it.sku} — ${it.name}` : it.name)}
        placeholder={placeholder}
        searchPlaceholder="Search item by SKU, name, description, barcode..."
        disabled={disabled}
        className={className}
        panelClassName="w-[min(560px,calc(100vw-1rem))] min-w-[480px]"
        onAddNew={canWrite ? () => setCreateOpen(true) : undefined}
        addNewLabel="+ Add new item"
        renderOption={(it) => (
          <div className="grid w-full grid-cols-[150px_1fr_auto] items-center gap-3 text-left">
            <span className="truncate font-mono text-xs text-slate-500">{it.sku}</span>
            <div className="min-w-0">
              <div className="truncate text-sm text-foreground">{it.name}</div>
              {it.description && it.description !== it.name && (
                <div className="truncate text-xs text-muted-foreground">{it.description}</div>
              )}
            </div>
            <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
              <div>₱{peso(it.price)} / {it.uom}</div>
              {it.on_hand !== undefined && <div>On hand: {it.on_hand}</div>}
            </div>
          </div>
        )}
      />
      {createOpen && companyId && (
        <QuickCreateItemDrawer
          open={createOpen}
          onOpenChange={setCreateOpen}
          companyId={companyId}
          onCreated={(item) => {
            qc.invalidateQueries({ queryKey: ["item-combobox", companyId] });
            onChange(item.id, item);
          }}
        />
      )}
    </>
  );
});

function QuickCreateCustomerDrawer({
  open,
  onOpenChange,
  companyId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  companyId: string;
  onCreated: (c: CustomerOption) => void;
}) {
  const [name, setName] = useState("");
  const [tin, setTin] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [terms, setTerms] = useState("Net 30");
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return void toast.error("Customer name is required");
    setBusy(true);
    try {
      const { data, error } = await supabase
        .from("customers")
        .insert({
          company_id: companyId,
          name: name.trim(),
          tin: tin.trim() || null,
          registered_address: address.trim() || null,
          phone: phone.trim() || null,
          terms: terms.trim() || "Net 30",
        })
        .select(CUST_COLS)
        .single();
      if (error) throw error;
      toast.success("Customer created");
      onOpenChange(false);
      onCreated(data as CustomerOption);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create customer");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Add new customer</SheetTitle>
        </SheetHeader>
        <form onSubmit={save} className="mt-4 space-y-3">
          <div>
            <Label>Customer name *</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" autoFocus />
          </div>
          <div>
            <Label>TIN</Label>
            <Input value={tin} onChange={(e) => setTin(e.target.value)} placeholder="000-000-000-00000" className="mt-1" />
          </div>
          <div>
            <Label>Address</Label>
            <Input value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>Phone</Label>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Terms</Label>
              <Input value={terms} onChange={(e) => setTerms(e.target.value)} className="mt-1" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save customer"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function QuickCreateVendorDrawer({
  open,
  onOpenChange,
  companyId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  companyId: string;
  onCreated: (v: VendorOption) => void;
}) {
  const [name, setName] = useState("");
  const [tin, setTin] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [terms, setTerms] = useState("Net 30");
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return void toast.error("Vendor name is required");
    setBusy(true);
    try {
      const { data, error } = await supabase
        .from("vendors")
        .insert({
          company_id: companyId,
          name: name.trim(),
          tin: tin.trim() || null,
          registered_address: address.trim() || null,
          phone: phone.trim() || null,
          terms: terms.trim() || "Net 30",
        })
        .select(VEND_COLS)
        .single();
      if (error) throw error;
      toast.success("Vendor created");
      onOpenChange(false);
      onCreated(data as VendorOption);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create vendor");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Add new vendor</SheetTitle>
        </SheetHeader>
        <form onSubmit={save} className="mt-4 space-y-3">
          <div>
            <Label>Vendor name *</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" autoFocus />
          </div>
          <div>
            <Label>TIN</Label>
            <Input value={tin} onChange={(e) => setTin(e.target.value)} placeholder="000-000-000-00000" className="mt-1" />
          </div>
          <div>
            <Label>Address</Label>
            <Input value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>Phone</Label>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Terms</Label>
              <Input value={terms} onChange={(e) => setTerms(e.target.value)} className="mt-1" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save vendor"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function QuickCreateItemDrawer({
  open,
  onOpenChange,
  companyId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  companyId: string;
  onCreated: (i: ItemOption) => void;
}) {
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [uom, setUom] = useState("pcs");
  const [price, setPrice] = useState("0");
  const [cost, setCost] = useState("0");
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sku.trim() || !name.trim()) return void toast.error("SKU and item name are required");
    setBusy(true);
    try {
      const { data, error } = await supabase
        .from("items")
        .insert({
          company_id: companyId,
          sku: sku.trim(),
          name: name.trim(),
          description: description.trim() || null,
          uom: uom.trim() || "pcs",
          price: Number(price) || 0,
          cost: Number(cost) || 0,
          type: "inventory",
        })
        .select(ITEM_COLS)
        .single();
      if (error) throw error;
      toast.success("Item created");
      onOpenChange(false);
      onCreated(mapItemRow(data as Record<string, unknown>));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create item");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Add new item</SheetTitle>
        </SheetHeader>
        <form onSubmit={save} className="mt-4 space-y-3">
          <div>
            <Label>SKU / Code *</Label>
            <Input value={sku} onChange={(e) => setSku(e.target.value)} className="mt-1" autoFocus />
          </div>
          <div>
            <Label>Item name *</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" />
          </div>
          <div>
            <Label>Description</Label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1" />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <Label>UOM</Label>
              <Input value={uom} onChange={(e) => setUom(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Sale price</Label>
              <Input type="number" step="any" value={price} onChange={(e) => setPrice(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Cost</Label>
              <Input type="number" step="any" value={cost} onChange={(e) => setCost(e.target.value)} className="mt-1" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save item"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
