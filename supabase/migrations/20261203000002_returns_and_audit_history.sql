-- Returns qty_returned, vendor_return txn_type, and audit_log diff/index
-- Idempotent migration: safe to run multiple times.

-- 1. Add qty_returned to transaction_lines
alter table public.transaction_lines
  add column if not exists qty_returned numeric(18,6) not null default 0;

-- 2. Add vendor_return to txn_type enum if not already present
do $$
begin
  if exists (select 1 from pg_type where typname = 'txn_type') then
    begin
      alter type public.txn_type add value if not exists 'vendor_return';
    exception when duplicate_object then null;
    end;
  end if;
end $$;

-- 3. Add diff jsonb column to audit_log and index on (record_id, changed_at desc)
alter table public.audit_log
  add column if not exists diff jsonb;

create index if not exists audit_log_record_changed_idx
  on public.audit_log(record_id, changed_at desc);

-- 4. Ensure doc_sequences has vendor_return prefix for existing companies
do $$
declare
  c record;
begin
  for c in select id from public.companies loop
    insert into public.doc_sequences (company_id, txn_type, prefix, next_no, padding)
    values (c.id, 'vendor_return', 'VRET-', 1, 5)
    on conflict do nothing;
  end loop;
exception when others then
  -- Ignore if txn_type enum or unique constraint differs
  null;
end $$;
