-- Dual Withholding Tax ATC settings & multi-slot Form 2307 tracker
alter table public.companies
  add column if not exists default_wht1_atc text not null default 'WC010',
  add column if not exists default_wht2_atc text not null default 'WC158';

alter table public.form_2307_records
  add column if not exists wht_slot smallint not null default 1;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'form_2307_records_company_id_payment_txn_id_key'
  ) then
    alter table public.form_2307_records
      drop constraint form_2307_records_company_id_payment_txn_id_key;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'form_2307_records_company_txn_slot_key'
  ) then
    alter table public.form_2307_records
      add constraint form_2307_records_company_txn_slot_key
      unique (company_id, payment_txn_id, wht_slot);
  end if;
end $$;
