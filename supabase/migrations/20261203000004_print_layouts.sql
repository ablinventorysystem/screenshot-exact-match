-- Print Layouts Designer table, RLS, and storage policies
-- Idempotent migration: safe to run multiple times.

create table if not exists public.print_layouts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null,
  doc_type text not null check (doc_type in ('invoice', 'sales_receipt', 'purchase_order')),
  paper text not null default 'letter',
  orientation text not null default 'portrait' check (orientation in ('portrait', 'landscape')),
  width_mm numeric(10,2) not null default 215.9,
  height_mm numeric(10,2) not null default 279.4,
  layout jsonb not null,
  offset_x_mm numeric(8,2) not null default 0,
  offset_y_mm numeric(8,2) not null default 0,
  print_scale numeric(6,2) not null default 100,
  background_path text,
  is_default boolean not null default false,
  version int not null default 1,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  active boolean not null default true
);

create index if not exists print_layouts_company_type_idx
  on public.print_layouts(company_id, doc_type) where active = true;

create unique index if not exists print_layouts_one_default_idx
  on public.print_layouts(company_id, doc_type)
  where is_default = true and active = true;

alter table public.print_layouts enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'print_layouts' and policyname = 'members read'
  ) then
    create policy "members read" on public.print_layouts for select to authenticated
      using (public.is_company_member(company_id));
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'print_layouts' and policyname = 'writers insert'
  ) then
    create policy "writers insert" on public.print_layouts for insert to authenticated
      with check (public.can_write(company_id));
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'print_layouts' and policyname = 'writers update'
  ) then
    create policy "writers update" on public.print_layouts for update to authenticated
      using (public.can_write(company_id)) with check (public.can_write(company_id));
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'print_layouts' and policyname = 'writers delete'
  ) then
    create policy "writers delete" on public.print_layouts for delete to authenticated
      using (public.can_write(company_id));
  end if;
end $$;
