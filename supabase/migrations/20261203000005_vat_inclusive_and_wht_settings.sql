-- VAT-inclusive price entry mode & dual Withholding Tax settings/columns
alter table public.transactions
  add column if not exists price_entry_mode text not null default 'exclusive',
  add column if not exists wht1_rate numeric(6,2) not null default 0,
  add column if not exists wht1_amount numeric(14,2) not null default 0,
  add column if not exists wht2_rate numeric(6,2) not null default 0,
  add column if not exists wht2_amount numeric(14,2) not null default 0;

alter table public.companies
  add column if not exists invoice_price_mode text not null default 'inclusive',
  add column if not exists allow_both_wht boolean not null default false,
  add column if not exists default_wht1_rate numeric(6,2) not null default 1,
  add column if not exists default_wht2_rate numeric(6,2) not null default 5;
