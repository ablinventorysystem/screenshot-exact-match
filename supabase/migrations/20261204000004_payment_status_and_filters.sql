-- Add payment_status (text with CHECK) and paid_legacy to transactions,
-- update recompute_invoice_balance to maintain payment_status & balance invariant,
-- backfill invoices & sales receipts, and reload PostgREST schema.

alter table public.transactions
  add column if not exists payment_status text not null default 'open',
  add column if not exists paid_legacy boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'transactions_payment_status_check'
  ) then
    alter table public.transactions
      add constraint transactions_payment_status_check
      check (payment_status in ('open', 'partial', 'paid', 'voided'));
  end if;
end $$;

create index if not exists idx_txn_company_type_payment_status
  on public.transactions(company_id, type, payment_status, due_date, txn_date);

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
  v_pay_status text;
  v_is_voided boolean;
begin
  select id, type::text as type_text, total, wht1_amount, wht2_amount, ewt_amount,
         deposit_amount, voided, paid_legacy, status::text as status_text
  into v_inv
  from public.transactions
  where id = p_invoice_id;

  if v_inv.id is null then
    return;
  end if;

  v_is_voided := coalesce(v_inv.voided, false)
    or lower(coalesce(v_inv.status_text, '')) in ('void', 'voided');

  if v_is_voided then
    update public.transactions
    set payment_status = 'voided',
        balance = 0
    where id = p_invoice_id;
    return;
  end if;

  v_wht := case
    when coalesce(v_inv.wht1_amount, 0) + coalesce(v_inv.wht2_amount, 0) > 0
      then coalesce(v_inv.wht1_amount, 0) + coalesce(v_inv.wht2_amount, 0)
    else coalesce(v_inv.ewt_amount, 0)
  end;

  v_amount_due := greatest(0, round(coalesce(v_inv.total, 0) - v_wht, 2));

  if v_inv.type_text = 'sales_receipt' or coalesce(v_inv.paid_legacy, false) then
    update public.transactions
    set amount_due = v_amount_due,
        balance = 0,
        payment_status = 'paid'
    where id = p_invoice_id;
    return;
  end if;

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

  if v_balance <= 0.005 then
    v_balance := 0;
    v_pay_status := 'paid';
  elsif v_balance >= v_amount_due - 0.005 then
    v_pay_status := 'open';
  else
    v_pay_status := 'partial';
  end if;

  update public.transactions
  set amount_due = v_amount_due,
      balance = v_balance,
      payment_status = v_pay_status
  where id = p_invoice_id;
end;
$$;

grant execute on function public.recompute_invoice_balance(uuid) to authenticated;

-- Backfill sales_receipts and invoices safely
do $$
declare
  v_id uuid;
  v_ok int := 0;
  v_err int := 0;
begin
  update public.transactions
  set payment_status = 'paid',
      balance = 0
  where type = 'sales_receipt'
    and coalesce(voided, false) = false
    and (payment_status <> 'paid' or balance <> 0);

  for v_id in
    select id from public.transactions where type = 'invoice'
  loop
    begin
      perform public.recompute_invoice_balance(v_id);
      v_ok := v_ok + 1;
    exception when others then
      v_err := v_err + 1;
    end;
  end loop;

  raise notice 'payment_status backfill: % invoices recomputed, % errors', v_ok, v_err;
end $$;

notify pgrst, 'reload schema';
