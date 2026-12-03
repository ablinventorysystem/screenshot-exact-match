-- Inventory movement ledger, atomic adjustment RPC, backfill, and item_history()
create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  to_location_id uuid references public.locations(id) on delete set null,
  txn_id uuid references public.transactions(id) on delete set null,
  txn_line_id uuid references public.transaction_lines(id) on delete set null,
  event_type text not null check (
    event_type in (
      'receipt', 'shipment', 'sales_receipt', 'invoice', 'adjustment',
      'transfer', 'build_consume', 'build_produce', 'return', 'rma',
      'vendor_return', 'opening'
    )
  ),
  ref_no text not null default '',
  txn_date date not null default current_date,
  qty_delta numeric(18,4) not null,
  unit_cost numeric(18,4) not null default 0,
  lot_id uuid references public.item_lots(id) on delete set null,
  serial_id uuid references public.item_serials(id) on delete set null,
  entity_type text,
  entity_id uuid,
  entity_name text,
  created_at timestamptz not null default now()
);

create index if not exists idx_inv_mov_item_date
  on public.inventory_movements(item_id, txn_date, created_at);
create index if not exists idx_inv_mov_txn
  on public.inventory_movements(txn_id);
create index if not exists idx_inv_mov_company_item
  on public.inventory_movements(company_id, item_id);

alter table public.inventory_movements enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'inventory_movements' and policyname = 'Company members can read inventory_movements'
  ) then
    create policy "Company members can read inventory_movements"
      on public.inventory_movements for select
      using (company_id in (select company_id from public.company_members where user_id = auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where tablename = 'inventory_movements' and policyname = 'Company writers can insert inventory_movements'
  ) then
    create policy "Company writers can insert inventory_movements"
      on public.inventory_movements for insert
      with check (company_id in (select company_id from public.company_members where user_id = auth.uid()));
  end if;
end $$;

create or replace function public.record_inventory_movement(
  p_company_id uuid,
  p_item_id uuid,
  p_location_id uuid,
  p_to_location_id uuid default null,
  p_lot_id uuid default null,
  p_serial_id uuid default null,
  p_delta numeric default 0,
  p_unit_cost numeric default null,
  p_txn_date date default current_date,
  p_ref_no text default '',
  p_txn_id uuid default null,
  p_txn_line_id uuid default null,
  p_event_type text default 'adjustment',
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_entity_name text default null,
  p_skip_movement_log boolean default false
) returns void
language plpgsql
security definer
as $$
declare
  v_existing_id uuid;
  v_existing_qty numeric;
  v_prev_avg numeric;
  v_eff_cost numeric;
  v_total_qty numeric;
  v_old_qty numeric;
  v_new_avg numeric;
begin
  select id, qty into v_existing_id, v_existing_qty
  from public.inventory_levels
  where company_id = p_company_id
    and item_id = p_item_id
    and location_id = p_location_id
    and ((p_lot_id is null and lot_id is null) or lot_id = p_lot_id)
  limit 1;

  if v_existing_id is not null then
    update public.inventory_levels
    set qty = coalesce(v_existing_qty, 0) + p_delta
    where id = v_existing_id;
  else
    insert into public.inventory_levels(company_id, item_id, location_id, lot_id, qty)
    values (p_company_id, p_item_id, p_location_id, p_lot_id, p_delta);
  end if;

  if p_delta <> 0 then
    select running_avg_cost into v_prev_avg
    from public.item_cost_history
    where company_id = p_company_id and item_id = p_item_id
    order by txn_date desc, created_at desc
    limit 1;

    v_prev_avg := coalesce(v_prev_avg, p_unit_cost, 0);
    v_eff_cost := coalesce(p_unit_cost, v_prev_avg);

    select coalesce(sum(qty), 0) into v_total_qty
    from public.inventory_levels
    where company_id = p_company_id and item_id = p_item_id;

    v_old_qty := greatest(0, v_total_qty - p_delta);
    v_new_avg := v_prev_avg;
    if p_delta > 0 and v_total_qty > 0 then
      v_new_avg := (v_old_qty * v_prev_avg + p_delta * v_eff_cost) / v_total_qty;
    end if;

    insert into public.item_cost_history(
      company_id, item_id, serial_id, lot_id, transaction_id,
      txn_date, txn_ref, qty, unit_cost, running_avg_cost
    ) values (
      p_company_id, p_item_id, p_serial_id, p_lot_id, p_txn_id,
      p_txn_date, p_ref_no, p_delta, v_eff_cost, round(v_new_avg, 4)
    );

    if not p_skip_movement_log then
      insert into public.inventory_movements(
        company_id, item_id, location_id, to_location_id, txn_id, txn_line_id,
        event_type, ref_no, txn_date, qty_delta, unit_cost, lot_id, serial_id,
        entity_type, entity_id, entity_name
      ) values (
        p_company_id, p_item_id, p_location_id, p_to_location_id, p_txn_id, p_txn_line_id,
        p_event_type, p_ref_no, p_txn_date, p_delta, v_eff_cost, p_lot_id, p_serial_id,
        p_entity_type, p_entity_id, p_entity_name
      );
    end if;
  end if;
end;
$$;

-- Idempotent backfill from stock-moving transaction_lines (never double-counting invoices)
insert into public.inventory_movements (
  company_id, item_id, location_id, to_location_id, txn_id, txn_line_id,
  event_type, ref_no, txn_date, qty_delta, unit_cost, lot_id, serial_id,
  entity_type, entity_id, entity_name, created_at
)
select
  t.company_id,
  tl.item_id,
  t.location_id,
  t.to_location_id,
  t.id,
  tl.id,
  case t.type::text
    when 'build' then case when tl.qty >= 0 then 'build_produce' else 'build_consume' end
    else t.type::text
  end as event_type,
  t.ref_no,
  t.txn_date,
  case
    when t.type::text in ('shipment', 'sales_receipt', 'vendor_return', 'transfer') then -abs(tl.qty)
    else tl.qty
  end as qty_delta,
  coalesce(tl.rate, i.cost, 0),
  tl.lot_id,
  tl.serial_id,
  t.party_type,
  t.party_id,
  t.party_name,
  t.created_at
from public.transaction_lines tl
join public.transactions t on t.id = tl.transaction_id
join public.items i on i.id = tl.item_id
where t.voided = false
  and tl.item_id is not null
  and tl.qty <> 0
  and t.type::text in ('receipt', 'shipment', 'sales_receipt', 'adjustment', 'transfer', 'build', 'return', 'rma', 'vendor_return')
  and not exists (
    select 1 from public.inventory_movements m where m.txn_line_id = tl.id
  );

create or replace function public.item_history(
  p_item uuid,
  p_location uuid default null
) returns table (
  id uuid,
  txn_id uuid,
  txn_date date,
  created_at timestamptz,
  event_type text,
  ref_no text,
  txn_qty numeric,
  total_qty numeric,
  cost_basis numeric,
  variance numeric,
  total_cost_basis numeric,
  avg_value numeric,
  txn_cost_per_unit numeric,
  entity_name text,
  from_location text,
  to_location text,
  lot_serial text
)
language plpgsql
stable
as $$
declare
  v_item_cost numeric := 0;
  v_total_qty numeric := 0;
  v_total_cost numeric := 0;
  v_avg numeric := 0;
  r record;
  v_signed numeric;
  v_abs numeric;
  v_cpu numeric;
  v_cb numeric;
  v_var numeric;
  v_from text;
  v_to text;
begin
  select coalesce(i.cost, 0) into v_item_cost from public.items i where i.id = p_item;

  create temp table if not exists _tmp_item_hist (
    id uuid,
    txn_id uuid,
    txn_date date,
    created_at timestamptz,
    event_type text,
    ref_no text,
    txn_qty numeric,
    total_qty numeric,
    cost_basis numeric,
    variance numeric,
    total_cost_basis numeric,
    avg_value numeric,
    txn_cost_per_unit numeric,
    entity_name text,
    from_location text,
    to_location text,
    lot_serial text
  ) on commit drop;
  truncate table _tmp_item_hist;

  for r in
    select
      m.*,
      fl.name as from_loc_name,
      tl.name as to_loc_name,
      coalesce(ser.serial_no, lot.lot_no) as lot_ser
    from public.inventory_movements m
    left join public.locations fl on fl.id = m.location_id
    left join public.locations tl on tl.id = m.to_location_id
    left join public.item_lots lot on lot.id = m.lot_id
    left join public.item_serials ser on ser.id = m.serial_id
    where m.item_id = p_item
      and (p_location is null or m.location_id = p_location or m.to_location_id = p_location)
    order by m.txn_date asc, m.created_at asc, m.id asc
  loop
    v_signed := r.qty_delta;
    if p_location is not null and r.event_type = 'transfer' then
      if r.location_id = p_location and coalesce(r.to_location_id, '00000000-0000-0000-0000-000000000000'::uuid) <> p_location then
        v_signed := -abs(r.qty_delta);
      elsif r.to_location_id = p_location and coalesce(r.location_id, '00000000-0000-0000-0000-000000000000'::uuid) <> p_location then
        v_signed := abs(r.qty_delta);
      end if;
    end if;

    v_abs := abs(v_signed);
    if v_signed > 0 then
      v_cpu := coalesce(r.unit_cost, v_item_cost);
      v_cb := round(v_abs * v_cpu, 2);
      v_total_qty := v_total_qty + v_abs;
      v_total_cost := round(v_total_cost + v_cb, 2);
      v_avg := case when v_total_qty > 0 then round(v_total_cost / v_total_qty, 4) else 0 end;
    elsif v_signed < 0 then
      v_cpu := case when v_avg > 0 then v_avg else coalesce(nullif(r.unit_cost, 0), v_item_cost, 0) end;
      v_cb := round(v_abs * v_cpu, 2);
      v_total_qty := v_total_qty - v_abs;
      v_total_cost := case when v_total_qty = 0 then 0 else round(v_total_cost - v_cb, 2) end;
      v_avg := case when v_total_qty > 0 then round(v_total_cost / v_total_qty, 4) else 0 end;
    else
      v_cpu := v_avg;
      v_cb := 0;
    end if;

    v_var := round(v_cb - (v_abs * v_item_cost), 2);
    v_from := r.from_loc_name;
    v_to := r.to_loc_name;
    if r.event_type <> 'transfer' then
      if v_signed > 0 then
        v_to := coalesce(v_to, v_from);
        v_from := null;
      elsif v_signed < 0 then
        v_to := null;
      end if;
    end if;

    insert into _tmp_item_hist values (
      r.id, r.txn_id, r.txn_date, r.created_at, r.event_type, r.ref_no,
      v_signed, v_total_qty, v_cb, v_var, v_total_cost, v_avg, round(v_cpu, 4),
      r.entity_name, v_from, v_to, r.lot_ser
    );
  end loop;

  return query select * from _tmp_item_hist order by txn_date desc, created_at desc, id desc;
end;
$$;
