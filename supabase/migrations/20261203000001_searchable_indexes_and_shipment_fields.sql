-- Searchable combobox trigram/lower indexes & Shipment form columns
-- Idempotent migration: safe to run multiple times.

-- 1. Enable pg_trgm if permitted, then create trigram indexes for fast ilike searches
do $$
begin
  create extension if not exists pg_trgm;
  execute 'create index if not exists customers_name_trgm_idx on public.customers using gin (name gin_trgm_ops)';
  execute 'create index if not exists customers_reg_name_trgm_idx on public.customers using gin (registered_name gin_trgm_ops)';
  execute 'create index if not exists customers_tin_trgm_idx on public.customers using gin (tin gin_trgm_ops)';
  execute 'create index if not exists vendors_name_trgm_idx on public.vendors using gin (name gin_trgm_ops)';
  execute 'create index if not exists vendors_reg_name_trgm_idx on public.vendors using gin (registered_name gin_trgm_ops)';
  execute 'create index if not exists vendors_tin_trgm_idx on public.vendors using gin (tin gin_trgm_ops)';
  execute 'create index if not exists items_sku_trgm_idx on public.items using gin (sku gin_trgm_ops)';
  execute 'create index if not exists items_name_trgm_idx on public.items using gin (name gin_trgm_ops)';
  execute 'create index if not exists items_desc_trgm_idx on public.items using gin (description gin_trgm_ops)';
  execute 'create index if not exists items_barcode_trgm_idx on public.items using gin (barcode gin_trgm_ops)';
exception when others then
  -- Fallback btree lower() indexes if pg_trgm is not available
  create index if not exists customers_lower_name_idx on public.customers(company_id, lower(name));
  create index if not exists vendors_lower_name_idx on public.vendors(company_id, lower(name));
  create index if not exists items_lower_sku_idx on public.items(company_id, lower(sku));
  create index if not exists items_lower_name_idx on public.items(company_id, lower(name));
end $$;

-- 2. Shipment header columns on transactions
alter table public.transactions
  add column if not exists ship_by date,
  add column if not exists assigned_to text,
  add column if not exists priority text default 'Normal',
  add column if not exists shipping_cost numeric(18,2) not null default 0;

-- 3. Shipment line columns on transaction_lines
alter table public.transaction_lines
  add column if not exists weight numeric(18,4) not null default 0,
  add column if not exists volume numeric(18,4) not null default 0,
  add column if not exists applied_to_txn_id uuid,
  add column if not exists applied_to_ref text,
  add column if not exists applied_to_line_no int,
  add column if not exists qty_shipped numeric(18,6) not null default 0;
