-- Catch-up, self-sufficient, idempotent migration for schema, payments, and returns.
-- Safe to run on a database in ANY state (fully migrated, partially migrated, or missing recent migrations).

-- ============================================================================
-- (a) ALL MISSING TABLES, COLUMNS, INDEXES, AND RLS POLICIES FIRST
-- ============================================================================

-- 1. public.transactions columns
alter table public.transactions
  add column if not exists bir_series_no text,
  add column if not exists price_entry_mode text not null default 'exclusive',
  add column if not exists wht1_rate numeric(7,4) not null default 0,
  add column if not exists wht1_amount numeric(18,2) not null default 0,
  add column if not exists wht2_rate numeric(7,4) not null default 0,
  add column if not exists wht2_amount numeric(18,2) not null default 0,
  add column if not exists ewt_amount numeric(18,2) not null default 0,
  add column if not exists deposit_amount numeric(18,2) not null default 0,
  add column if not exists amount_due numeric(18,2) not null default 0,
  add column if not exists balance numeric(18,2) not null default 0,
  add column if not exists total numeric(18,2) not null default 0,
  add column if not exists voided boolean not null default false,
  add column if not exists void_reason text,
  add column if not exists voided_at timestamptz,
  add column if not exists payment_method text,
  add column if not exists deposit_account_id text,
  add column if not exists deposit_account text,
  add column if not exists payment_reference text,
  add column if not exists cheque_no text,
  add column if not exists cheque_bank text,
  add column if not exists cheque_date date,
  add column if not exists applied_amount numeric(14,2) not null default 0,
  add column if not exists unapplied_amount numeric(14,2) not null default 0,
  add column if not exists order_stage text,
  add column if not exists restock_location_id uuid references public.locations(id) on delete set null,
  add column if not exists credit_handling text;

-- 2. public.transaction_lines columns
alter table public.transaction_lines
  add column if not exists qty_returned numeric(18,6) not null default 0,
  add column if not exists restock boolean not null default true,
  add column if not exists reason text;

-- 3. public.companies settings columns
alter table public.companies
  add column if not exists invoice_price_mode text not null default 'inclusive',
  add column if not exists allow_both_wht boolean not null default false,
  add column if not exists default_wht1_rate numeric(6,2) not null default 1,
  add column if not exists default_wht2_rate numeric(6,2) not null default 5,
  add column if not exists default_wht1_atc text not null default 'WC010',
  add column if not exists default_wht2_atc text not null default 'WC158';

-- 4. public.form_2307_records columns
alter table public.form_2307_records
  add column if not exists wht_slot smallint not null default 1;

-- 5. public.audit_log columns & index
alter table public.audit_log
  add column if not exists diff jsonb;

create index if not exists audit_log_record_changed_idx
  on public.audit_log(record_id, changed_at desc);

-- 6. public.payment_applications table & indexes
create table if not exists public.payment_applications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  payment_id uuid not null references public.transactions(id) on delete cascade,
  invoice_id uuid not null references public.transactions(id) on delete cascade,
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  unique (payment_id, invoice_id)
);

create index if not exists idx_pay_apps_payment on public.payment_applications(payment_id);
create index if not exists idx_pay_apps_invoice on public.payment_applications(invoice_id);
create index if not exists idx_txn_customer_open
  on public.transactions(company_id, party_id, type, status, balance);

alter table public.payment_applications enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'payment_applications' and policyname = 'Company members can read payment_applications'
  ) then
    create policy "Company members can read payment_applications"
      on public.payment_applications for select
      using (company_id in (select company_id from public.company_members where user_id = auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where tablename = 'payment_applications' and policyname = 'Company writers can write payment_applications'
  ) then
    create policy "Company writers can write payment_applications"
      on public.payment_applications for all
      using (company_id in (select company_id from public.company_members where user_id = auth.uid()))
      with check (company_id in (select company_id from public.company_members where user_id = auth.uid()));
  end if;
end $$;

-- 7. public.credit_applications table & indexes
create table if not exists public.credit_applications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  credit_id uuid not null references public.transactions(id) on delete cascade,
  invoice_id uuid not null references public.transactions(id) on delete cascade,
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  unique (credit_id, invoice_id)
);

create index if not exists idx_cred_apps_credit on public.credit_applications(credit_id);
create index if not exists idx_cred_apps_invoice on public.credit_applications(invoice_id);

alter table public.credit_applications enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'credit_applications' and policyname = 'Company members can read credit_applications'
  ) then
    create policy "Company members can read credit_applications"
      on public.credit_applications for select
      using (company_id in (select company_id from public.company_members where user_id = auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where tablename = 'credit_applications' and policyname = 'Company writers can write credit_applications'
  ) then
    create policy "Company writers can write credit_applications"
      on public.credit_applications for all
      using (company_id in (select company_id from public.company_members where user_id = auth.uid()))
      with check (company_id in (select company_id from public.company_members where user_id = auth.uid()));
  end if;
end $$;

-- ============================================================================
-- (b) TYPE CONVERSIONS, DATA NORMALIZATION & SAFE UNIQUE INDEXES
-- ============================================================================
alter table public.transactions drop constraint if exists transactions_bir_series_uniq;
drop index if exists public.transactions_bir_series_uniq;

do $$
declare
  v_type text;
begin
  select data_type into v_type
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'transactions'
    and column_name = 'bir_series_no';

  if v_type in ('integer', 'bigint', 'smallint', 'numeric') then
    begin
      alter table public.transactions alter column bir_series_no drop identity if exists;
    exception when others then null;
    end;
    alter table public.transactions alter column bir_series_no drop default;
    alter table public.transactions
      alter column bir_series_no type text
      using (case when bir_series_no is null then null else lpad(bir_series_no::text, 7, '0') end);
  end if;
end $$;

update public.transactions
set bir_series_no = null
where trim(coalesce(bir_series_no::text, '')) = ''
   or (type <> 'invoice' and bir_series_no is not null);

do $$
declare
  v_dups text;
begin
  create unique index if not exists transactions_bir_series_uniq
    on public.transactions(company_id, bir_series_no)
    where bir_series_no is not null and type = 'invoice';
exception when unique_violation then
  select string_agg(bir_series_no, ', ') into v_dups
  from (
    select bir_series_no
    from public.transactions
    where bir_series_no is not null and type = 'invoice'
    group by company_id, bir_series_no
    having count(*) > 1
    limit 5
  ) s;
  raise notice 'Skipped transactions_bir_series_uniq due to existing duplicate invoice bir_series_no values: %', coalesce(v_dups, 'unknown');
end $$;

do $$
begin
  create unique index if not exists transactions_company_type_ref_uniq
    on public.transactions(company_id, type, ref_no)
    where ref_no is not null and ref_no <> '';
exception when unique_violation then
  raise notice 'Skipped transactions_company_type_ref_uniq due to existing duplicate (company_id, type, ref_no) values.';
end $$;

-- ============================================================================
-- (c) FUNCTIONS (recompute_invoice_balance, void_payment)
-- ============================================================================
create or replace function public.recompute_invoice_balance(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv record;
  v_wht numeric;
  v_amount_due numeric;
  v_paid numeric;
  v_credited numeric;
  v_balance numeric;
  v_status text;
  v_is_voided boolean;
begin
  select id, total, wht1_amount, wht2_amount, ewt_amount, deposit_amount, voided, status::text as status_text
  into v_inv
  from public.transactions
  where id = p_invoice_id;

  if v_inv.id is null then
    return;
  end if;

  v_is_voided := coalesce(v_inv.voided, false)
    or lower(coalesce(v_inv.status_text, '')) in ('void', 'voided');

  if v_is_voided then
    return;
  end if;

  v_wht := case
    when coalesce(v_inv.wht1_amount, 0) + coalesce(v_inv.wht2_amount, 0) > 0
      then coalesce(v_inv.wht1_amount, 0) + coalesce(v_inv.wht2_amount, 0)
    else coalesce(v_inv.ewt_amount, 0)
  end;

  v_amount_due := greatest(0, round(coalesce(v_inv.total, 0) - v_wht, 2));

  select coalesce(sum(pa.amount), 0) into v_paid
  from public.payment_applications pa
  join public.transactions p on p.id = pa.payment_id
  where pa.invoice_id = p_invoice_id
    and coalesce(p.voided, false) = false
    and lower(coalesce(p.status::text, '')) not in ('void', 'voided');

  select coalesce(sum(ca.amount), 0) into v_credited
  from public.credit_applications ca
  join public.transactions c on c.id = ca.credit_id
  where ca.invoice_id = p_invoice_id
    and coalesce(c.voided, false) = false
    and lower(coalesce(c.status::text, '')) not in ('void', 'voided');

  v_balance := greatest(0, round(v_amount_due - coalesce(v_inv.deposit_amount, 0) - v_paid - v_credited, 2));

  if v_balance <= 0.005 and v_amount_due > 0 then
    v_status := 'paid';
  elsif v_balance < v_amount_due - 0.005 then
    v_status := 'partially_paid';
  else
    v_status := 'open';
  end if;

  update public.transactions
  set amount_due = v_amount_due,
      balance = v_balance,
      status = v_status::public.txn_status
  where id = p_invoice_id;
end;
$$;

create or replace function public.void_payment(
  p_payment_id uuid,
  p_reason text default 'Voided'
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app record;
begin
  update public.transactions
  set voided = true,
      void_reason = p_reason,
      voided_at = now(),
      status = 'void'::public.txn_status,
      unapplied_amount = 0,
      applied_amount = 0
  where id = p_payment_id;

  for v_app in
    select invoice_id from public.payment_applications where payment_id = p_payment_id
  loop
    perform public.recompute_invoice_balance(v_app.invoice_id);
  end loop;
end;
$$;

-- ============================================================================
-- (d) TRIGGERS FOR AUTOMATIC BALANCE RECOMPUTATION
-- ============================================================================
create or replace function public.trg_recompute_invoice_balance_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.recompute_invoice_balance(old.invoice_id);
    return old;
  else
    perform public.recompute_invoice_balance(new.invoice_id);
    if tg_op = 'UPDATE' and old.invoice_id is distinct from new.invoice_id then
      perform public.recompute_invoice_balance(old.invoice_id);
    end if;
    return new;
  end if;
end;
$$;

drop trigger if exists trg_pay_apps_recompute_balance on public.payment_applications;
create trigger trg_pay_apps_recompute_balance
  after insert or update or delete on public.payment_applications
  for each row execute function public.trg_recompute_invoice_balance_fn();

drop trigger if exists trg_cred_apps_recompute_balance on public.credit_applications;
create trigger trg_cred_apps_recompute_balance
  after insert or update or delete on public.credit_applications
  for each row execute function public.trg_recompute_invoice_balance_fn();

-- ============================================================================
-- (e) BACKFILL ALL EXISTING NON-VOIDED INVOICES
-- ============================================================================
do $$
declare
  v_id uuid;
  v_count int := 0;
begin
  for v_id in
    select id
    from public.transactions
    where type = 'invoice'
      and coalesce(voided, false) = false
      and lower(coalesce(status::text, '')) not in ('void', 'voided')
  loop
    perform public.recompute_invoice_balance(v_id);
    v_count := v_count + 1;
  end loop;
  raise notice 'catchup_schema_and_payments_returns: recomputed % non-voided invoices', v_count;
end $$;
