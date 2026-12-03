-- Fix transactions_bir_series_uniq and add (company_id, type, ref_no) uniqueness
-- Idempotent migration: safe to run multiple times.

-- 1. Drop old non-partial unique index / constraint if it exists
alter table public.transactions drop constraint if exists transactions_bir_series_uniq;
drop index if exists public.transactions_bir_series_uniq;

-- 2. Normalize existing data: bir_series_no is ONLY for invoices
update public.transactions
set bir_series_no = null
where type <> 'invoice' and bir_series_no is not null;

-- 3. Create partial unique index on (company_id, bir_series_no) for invoices only
do $$
begin
  create unique index if not exists transactions_bir_series_uniq
    on public.transactions(company_id, bir_series_no)
    where bir_series_no is not null and type = 'invoice';
exception when unique_violation then
  raise notice 'Skipped transactions_bir_series_uniq due to existing duplicate invoice bir_series_no values.';
end $$;

-- 4. Create unique index on (company_id, type, ref_no) safely
do $$
begin
  create unique index if not exists transactions_company_type_ref_uniq
    on public.transactions(company_id, type, ref_no)
    where ref_no is not null and ref_no <> '';
exception when unique_violation then
  raise notice 'Skipped transactions_company_type_ref_uniq due to existing duplicate (company_id, type, ref_no) values.';
end $$;

-- 5. Add sales receipt / WHT / extra header columns if missing
alter table public.transactions
  add column if not exists payment_method text,
  add column if not exists deposit_account text,
  add column if not exists order_stage text,
  add column if not exists wht1_rate numeric(7,4) not null default 0,
  add column if not exists wht1_amount numeric(18,2) not null default 0,
  add column if not exists wht2_rate numeric(7,4) not null default 0,
  add column if not exists wht2_amount numeric(18,2) not null default 0;
