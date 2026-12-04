-- 1. Return / credit memo columns & credit_applications table
alter table public.transaction_lines
  add column if not exists qty_returned numeric(18,4) not null default 0,
  add column if not exists restock boolean not null default true,
  add column if not exists reason text;

alter table public.transactions
  add column if not exists restock_location_id uuid references public.locations(id) on delete set null,
  add column if not exists credit_handling text;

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

-- 2. Single source of truth: recompute_invoice_balance(p_invoice_id)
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
begin
  select id, total, wht1_amount, wht2_amount, ewt_amount, deposit_amount, voided
  into v_inv
  from public.transactions
  where id = p_invoice_id;

  if v_inv.id is null or v_inv.voided then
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
  where pa.invoice_id = p_invoice_id and p.voided = false;

  select coalesce(sum(ca.amount), 0) into v_credited
  from public.credit_applications ca
  join public.transactions c on c.id = ca.credit_id
  where ca.invoice_id = p_invoice_id and c.voided = false;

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

-- 3. Backfill all existing non-voided invoices (fixes seeded invoices with balance = 0)
do $$
declare
  v_id uuid;
  v_count int := 0;
begin
  for v_id in
    select id from public.transactions where type = 'invoice' and voided = false
  loop
    perform public.recompute_invoice_balance(v_id);
    v_count := v_count + 1;
  end loop;
  raise notice 'recompute_invoice_balance backfilled % non-voided invoices', v_count;
end $$;
