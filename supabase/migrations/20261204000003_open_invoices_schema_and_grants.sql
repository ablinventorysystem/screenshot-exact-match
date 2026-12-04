-- Ensure archived column, RPC grants, and PostgREST schema reload for open invoices & payments.
-- Idempotent migration: safe to run multiple times.

alter table public.transactions
  add column if not exists archived boolean not null default false;

create index if not exists idx_txn_customer_open
  on public.transactions(company_id, party_id, type, status, balance);

grant execute on function public.recompute_invoice_balance(uuid) to authenticated;
grant execute on function public.void_payment(uuid, text) to authenticated;

notify pgrst, 'reload schema';
