-- Receive Payment: payment_applications, payment columns on transactions, indexes, and void_payment()
alter table public.transactions
  add column if not exists payment_method text,
  add column if not exists deposit_account_id text,
  add column if not exists deposit_account text,
  add column if not exists payment_reference text,
  add column if not exists cheque_no text,
  add column if not exists cheque_bank text,
  add column if not exists cheque_date date,
  add column if not exists applied_amount numeric(14,2) not null default 0,
  add column if not exists unapplied_amount numeric(14,2) not null default 0;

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

create or replace function public.void_payment(
  p_payment_id uuid,
  p_reason text default 'Voided'
) returns void
language plpgsql
security definer
as $$
declare
  v_app record;
  v_inv record;
  v_orig_due numeric;
  v_next_bal numeric;
  v_next_status text;
begin
  for v_app in
    select invoice_id, amount from public.payment_applications where payment_id = p_payment_id
  loop
    select id, balance, amount_due, total into v_inv
    from public.transactions
    where id = v_app.invoice_id;

    if v_inv.id is not null then
      v_orig_due := coalesce(nullif(v_inv.amount_due, 0), v_inv.total, 0);
      v_next_bal := least(v_orig_due, coalesce(v_inv.balance, 0) + v_app.amount);
      if v_next_bal <= 0.005 then
        v_next_status := 'paid';
      elsif v_next_bal < v_orig_due - 0.005 then
        v_next_status := 'partially_paid';
      else
        v_next_status := 'open';
      end if;

      update public.transactions
      set balance = v_next_bal, status = v_next_status::public.txn_status
      where id = v_inv.id;
    end if;
  end loop;

  update public.transactions
  set voided = true,
      void_reason = p_reason,
      status = 'void'::public.txn_status,
      unapplied_amount = 0,
      applied_amount = 0
  where id = p_payment_id;
end;
$$;
