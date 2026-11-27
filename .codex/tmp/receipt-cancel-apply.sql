begin;
set local lock_timeout='5s';
-- Cancellation retains the bill and balances its stock movements in one transaction.
alter table public.inventory_receipts
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references public.app_users(id) on delete set null;
alter table public.product_cost_history
  add column receipt_id uuid references public.inventory_receipts(id) on delete restrict,
  add column unit_before text,
  add column voided boolean not null default false,
  add column event_sequence bigint generated always as identity;
create index product_cost_history_receipt_idx on public.product_cost_history(receipt_id) where receipt_id is not null;

-- Reconstruct only known legacy cost transitions; an unknown first cost stays NULL.
do $backfill$
declare e record; previous_product uuid; previous_cost numeric; previous_unit text;
begin
  for e in
    select * from (
      select h.product_id,h.organization_id,h.id as history_id,null::uuid as receipt_id,h.cost_after,h.unit_label,h.changed_at,0::numeric as position
      from public.product_cost_history h where h.sale_unit_id is null
      union all
      select i.product_id,i.organization_id,null::uuid,i.receipt_id,i.unit_cost,i.unit,m.created_at,m.stock_after
      from public.inventory_receipt_items i join public.inventory_movements m on m.receipt_item_id=i.id
      where m.movement_type='receipt' and not i.is_bonus
    ) events order by product_id,changed_at,position,history_id
  loop
    if previous_product is distinct from e.product_id then previous_cost:=null; previous_unit:=null; end if;
    if e.receipt_id is not null then
      insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
      values(e.organization_id,e.product_id,e.unit_label,previous_cost,e.cost_after,'รับเข้าสินค้า (ประวัติเดิม)',e.changed_at,e.receipt_id,previous_unit);
    else
      update public.product_cost_history set unit_before=previous_unit where id=e.history_id;
    end if;
    previous_product:=e.product_id; previous_cost:=e.cost_after; previous_unit:=e.unit_label;
  end loop;
end;
$backfill$;

create function public.restore_product_receipt_cost(p_organization_id uuid,p_product_id uuid,p_changed_receipt_id uuid)
returns void language plpgsql security invoker set search_path='' as $restore$
declare p public.products%rowtype; prior public.product_cost_history%rowtype; target public.product_cost_history%rowtype; v_cost numeric; v_unit text;
begin
  select * into strict p from public.products where id=p_product_id and organization_id=p_organization_id for update;
  select h.* into prior from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
  where h.organization_id=p_organization_id and h.product_id=p_product_id and h.sale_unit_id is null
    and ((not h.voided and r.cancelled_at is null) or h.receipt_id=p_changed_receipt_id)
  order by h.changed_at desc,h.event_sequence desc limit 1;
  -- A later bill or manual change owns the current price/unit.
  if prior.receipt_id is distinct from p_changed_receipt_id or p.cost_price is distinct from prior.cost_after or p.unit is distinct from prior.unit_label then return; end if;
  select h.* into target from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
  where h.organization_id=p_organization_id and h.product_id=p_product_id and h.sale_unit_id is null
    and not h.voided and r.cancelled_at is null and h.receipt_id is distinct from p_changed_receipt_id
  order by h.changed_at desc,h.event_sequence desc limit 1;
  if found then v_cost:=target.cost_after; v_unit:=target.unit_label;
  else
    select h.* into target from public.product_cost_history h where h.organization_id=p_organization_id and h.product_id=p_product_id and h.sale_unit_id is null
    order by h.changed_at,h.event_sequence limit 1;
    v_cost:=target.cost_before; v_unit:=target.unit_before;
    if v_cost is null or v_unit is null then raise exception 'บิลเก่านี้ไม่มีข้อมูลต้นทุนก่อนรับเข้า กรุณาตรวจสอบและตั้งต้นทุนที่ถูกต้องในหน้าจัดการสินค้าก่อนยกเลิก'; end if;
  end if;
  update public.products set cost_price=v_cost,unit=v_unit where id=p_product_id and organization_id=p_organization_id;
end;
$restore$;
revoke all on function public.restore_product_receipt_cost(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.restore_product_receipt_cost(uuid,uuid,uuid) to service_role;

CREATE OR REPLACE FUNCTION public.create_inventory_receipt(p_organization_id uuid, p_created_by uuid, p_receipt_number text, p_supplier_name text, p_received_at timestamp with time zone, p_notes text, p_items jsonb, p_receipt_url text DEFAULT NULL::text, p_supplier_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_receipt_id uuid;
  v_item jsonb;
  v_product_id uuid;
  v_quantity numeric(12,3);
  v_unit text;
  v_unit_cost numeric(12,2);
  v_is_bonus boolean;
  v_cost_before numeric(12,2);
  v_unit_before text;
  v_stock_before numeric(12,3);
  v_stock_after numeric(12,3);
  v_reference_number text;
  v_receipt_item_id uuid;
  v_actual_received_at timestamptz;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Receipt must include at least one item';
  end if;

  v_actual_received_at := coalesce(p_received_at, timezone('utc', now()));

  -- Generate standardized RCVYYMMDDXX if not provided
  v_reference_number := nullif(trim(p_receipt_number), '');
  if v_reference_number is null then
    v_reference_number := public.generate_receipt_number(p_organization_id, (v_actual_received_at at time zone 'Asia/Bangkok')::date);
  end if;

  insert into public.inventory_receipts (
    organization_id,
    receipt_number,
    supplier_name,
    supplier_id,
    received_at,
    notes,
    created_by,
    receipt_url
  ) values (
    p_organization_id,
    v_reference_number,
    coalesce(nullif(trim(p_supplier_name), ''), 'ผู้ขาย'),
    p_supplier_id,
    v_actual_received_at,
    nullif(trim(p_notes), ''),
    p_created_by,
    p_receipt_url
  ) returning id into v_receipt_id;

  perform p.id from public.products p where p.organization_id=p_organization_id
    and p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items)) order by p.id for update;
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item ->> 'productId')::uuid;
    v_quantity := (v_item ->> 'quantityReceived')::numeric;
    v_unit := nullif(trim(v_item ->> 'unit'), '');
    v_unit_cost := (v_item ->> 'unitCost')::numeric;
    v_is_bonus := coalesce((v_item ->> 'isBonus')::boolean, false);

    if v_product_id is null or v_quantity is null or v_unit is null or v_unit_cost is null then
      raise exception 'Each receipt item requires productId, quantityReceived, unit, and unitCost';
    end if;
    if v_quantity <= 0 or v_unit_cost < 0 or v_quantity::text = 'NaN' or v_unit_cost::text = 'NaN' then
      raise exception 'Invalid receipt quantity or unit cost';
    end if;
    if v_is_bonus and v_unit_cost <> 0 then
      raise exception 'Bonus items must have zero unit cost';
    end if;

    select stock_quantity,cost_price,unit into v_stock_before,v_cost_before,v_unit_before
    from public.products
    where id = v_product_id and organization_id = p_organization_id
    for update;
    if not found then raise exception 'Product not found'; end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    -- Preserve a current price/unit that predates tracking or was changed outside receipt RPCs.
    if (select jsonb_build_array(h.cost_after,h.unit_label) from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
        where h.organization_id=p_organization_id and h.product_id=v_product_id and h.sale_unit_id is null
          and ((not h.voided and r.cancelled_at is null) or h.receipt_id=v_receipt_id)
        order by h.changed_at desc,h.event_sequence desc limit 1) is distinct from jsonb_build_array(v_cost_before,v_unit_before) then
      insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,unit_before)
      values(p_organization_id,v_product_id,v_unit_before,v_cost_before,v_cost_before,'ต้นทุนก่อนรับเข้า',clock_timestamp(),v_unit_before);
    end if;
    insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
    values(p_organization_id,v_product_id,v_unit,v_cost_before,case when v_is_bonus then v_cost_before else v_unit_cost end,'รับเข้าสินค้า',clock_timestamp(),v_receipt_id,v_unit_before);
    update public.products
    set stock_quantity = v_stock_after,
        cost_price = case when v_is_bonus then cost_price else v_unit_cost end,
        unit = v_unit
    where id = v_product_id;

    insert into public.inventory_receipt_items (
      organization_id, receipt_id, product_id, quantity_received, unit, unit_cost, stock_before, stock_after, is_bonus
    ) values (
      p_organization_id, v_receipt_id, v_product_id, v_quantity, v_unit, v_unit_cost, v_stock_before, v_stock_after, v_is_bonus
    ) returning id into v_receipt_item_id;

    insert into public.inventory_movements (
      organization_id, product_id, receipt_id, receipt_item_id, movement_type, quantity_delta, stock_before, stock_after, reference_number, notes, created_by, metadata
    ) values (
      p_organization_id, v_product_id, v_receipt_id, v_receipt_item_id, 'receipt', v_quantity, v_stock_before, v_stock_after, v_reference_number, nullif(trim(p_notes), ''), p_created_by, jsonb_build_object('source', 'inventory_receipt')
    );
  end loop;

  return v_receipt_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.update_inventory_receipt(p_organization_id uuid, p_receipt_id uuid, p_received_at timestamp with time zone, p_supplier_id uuid, p_supplier_name text, p_notes text, p_items jsonb, p_updated_by uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_reference_number text;
  v_item jsonb;
  v_old_item record;
  v_product_id uuid;
  v_quantity numeric(12,3);
  v_unit text;
  v_unit_cost numeric(12,2);
  v_is_bonus boolean;
  v_cost_before numeric(12,2);
  v_unit_before text;
  v_stock_before numeric(12,3);
  v_stock_after numeric(12,3);
  v_receipt_item_id uuid;
begin
  if p_receipt_id is null then
    raise exception 'Receipt id is required';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Receipt must include at least one item';
  end if;

  select receipt_number
    into v_reference_number
  from public.inventory_receipts
  where id = p_receipt_id
    and organization_id = p_organization_id
    and cancelled_at is null
  for update;

  if v_reference_number is null then
    raise exception 'Receipt not found';
  end if;

  perform p.id from public.products p where p.organization_id=p_organization_id and
    (p.id in (select product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id)
     or p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items))) order by p.id for update;
  update public.product_cost_history set voided=true where receipt_id=p_receipt_id and organization_id=p_organization_id;
  for v_old_item in select distinct product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id
  loop
    if not exists(select 1 from jsonb_array_elements(p_items) i where (i->>'productId')::uuid=v_old_item.product_id and not coalesce((i->>'isBonus')::boolean,false)) then
      perform public.restore_product_receipt_cost(p_organization_id,v_old_item.product_id,p_receipt_id);
    end if;
  end loop;

  -- Reverse previous stock impact from this receipt before writing the new item set.
  for v_old_item in
    select product_id, quantity_received
    from public.inventory_receipt_items
    where receipt_id = p_receipt_id
      and organization_id = p_organization_id
    order by created_at, id
  loop
    select stock_quantity,cost_price,unit
      into v_stock_before,v_cost_before,v_unit_before
    from public.products
    where id = v_old_item.product_id
      and organization_id = p_organization_id
    for update;

    if not found then
      raise exception 'Product % not found while reverting receipt', v_old_item.product_id;
    end if;

    v_stock_after := coalesce(v_stock_before, 0) - coalesce(v_old_item.quantity_received, 0);

    update public.products
    set stock_quantity = v_stock_after,
        updated_at = now()
    where id = v_old_item.product_id
      and organization_id = p_organization_id;
  end loop;

  delete from public.inventory_movements
  where organization_id = p_organization_id
    and receipt_id = p_receipt_id
    and movement_type = 'receipt';

  delete from public.inventory_receipt_items
  where organization_id = p_organization_id
    and receipt_id = p_receipt_id;

  update public.inventory_receipts
  set received_at = coalesce(p_received_at, received_at),
      supplier_id = p_supplier_id,
      supplier_name = coalesce(nullif(trim(p_supplier_name), ''), 'ผู้ขาย'),
      notes = nullif(trim(p_notes), '')
  where id = p_receipt_id
    and organization_id = p_organization_id;

  perform p.id from public.products p where p.organization_id=p_organization_id
    and p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items)) order by p.id for update;
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item ->> 'productId')::uuid;
    v_quantity := (v_item ->> 'quantityReceived')::numeric;
    v_unit := nullif(trim(v_item ->> 'unit'), '');
    v_unit_cost := (v_item ->> 'unitCost')::numeric;
    v_is_bonus := coalesce((v_item ->> 'isBonus')::boolean, false);

    if v_product_id is null or v_quantity is null or v_unit is null or v_unit_cost is null then
      raise exception 'Each receipt item requires productId, quantityReceived, unit, and unitCost';
    end if;
    if v_quantity <= 0 or v_unit_cost < 0 or v_quantity::text = 'NaN' or v_unit_cost::text = 'NaN' then
      raise exception 'Invalid receipt quantity or unit cost';
    end if;
    if v_is_bonus and v_unit_cost <> 0 then
      raise exception 'Bonus items must have zero unit cost';
    end if;

    select stock_quantity,cost_price,unit
      into v_stock_before,v_cost_before,v_unit_before
    from public.products
    where id = v_product_id
      and organization_id = p_organization_id
    for update;

    if not found then
      raise exception 'Product % not found', v_product_id;
    end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    -- Preserve a current price/unit that predates tracking or was changed outside receipt RPCs.
    if (select jsonb_build_array(h.cost_after,h.unit_label) from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
        where h.organization_id=p_organization_id and h.product_id=v_product_id and h.sale_unit_id is null
          and ((not h.voided and r.cancelled_at is null) or h.receipt_id=p_receipt_id)
        order by h.changed_at desc,h.event_sequence desc limit 1) is distinct from jsonb_build_array(v_cost_before,v_unit_before) then
      insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,unit_before)
      values(p_organization_id,v_product_id,v_unit_before,v_cost_before,v_cost_before,'ต้นทุนก่อนรับเข้า',clock_timestamp(),v_unit_before);
    end if;
    insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
    values(p_organization_id,v_product_id,v_unit,v_cost_before,case when v_is_bonus then v_cost_before else v_unit_cost end,'แก้ไขรับเข้าสินค้า',clock_timestamp(),p_receipt_id,v_unit_before);
    update public.products
    set stock_quantity = v_stock_after,
        cost_price = case when v_is_bonus then cost_price else v_unit_cost end,
        unit = v_unit,
        updated_at = now()
    where id = v_product_id
      and organization_id = p_organization_id;

    insert into public.inventory_receipt_items (
      organization_id,
      receipt_id,
      product_id,
      quantity_received,
      unit,
      unit_cost,
      stock_before,
      stock_after,
      is_bonus
    ) values (
      p_organization_id,
      p_receipt_id,
      v_product_id,
      v_quantity,
      v_unit,
      v_unit_cost,
      v_stock_before,
      v_stock_after,
      v_is_bonus
    )
    returning id into v_receipt_item_id;

    insert into public.inventory_movements (
      organization_id,
      product_id,
      receipt_id,
      receipt_item_id,
      movement_type,
      quantity_delta,
      stock_before,
      stock_after,
      reference_number,
      notes,
      created_by,
      metadata
    ) values (
      p_organization_id,
      v_product_id,
      p_receipt_id,
      v_receipt_item_id,
      'receipt',
      v_quantity,
      v_stock_before,
      v_stock_after,
      v_reference_number,
      nullif(trim(p_notes), ''),
      p_updated_by,
      jsonb_build_object('source', 'inventory_receipt', 'updated', true)
    );
  end loop;
end;
$function$;


create function public.cancel_inventory_receipt(p_organization_id uuid,p_receipt_id uuid,p_cancelled_by uuid)
returns timestamptz language plpgsql security invoker set search_path='' as $cancel$
declare receipt public.inventory_receipts%rowtype; item record; v_stock numeric; v_cancelled_at timestamptz;
begin
  select * into receipt from public.inventory_receipts where id=p_receipt_id and organization_id=p_organization_id for update;
  if not found then raise exception 'ไม่พบรายการรับเข้า'; end if;
  if receipt.cancelled_at is not null then return receipt.cancelled_at; end if;
  if p_cancelled_by is not null and not exists(select 1 from public.app_users where id=p_cancelled_by and organization_id=p_organization_id) then raise exception 'ผู้ยกเลิกไม่อยู่ในองค์กรนี้'; end if;
  perform p.id from public.products p join (select distinct product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id) i on i.product_id=p.id
    where p.organization_id=p_organization_id order by p.id for update of p;
  v_cancelled_at:=clock_timestamp();
  update public.inventory_receipts set cancelled_at=v_cancelled_at,cancelled_by=p_cancelled_by where id=p_receipt_id and organization_id=p_organization_id;
  for item in select product_id,sum(quantity_received) as quantity from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id group by product_id order by product_id
  loop
    select stock_quantity into strict v_stock from public.products where id=item.product_id and organization_id=p_organization_id;
    update public.products set stock_quantity=stock_quantity-item.quantity where id=item.product_id and organization_id=p_organization_id;
    perform public.restore_product_receipt_cost(p_organization_id,item.product_id,p_receipt_id);
    insert into public.inventory_movements(organization_id,product_id,receipt_id,movement_type,quantity_delta,stock_before,stock_after,reference_number,notes,created_by,metadata)
    values(p_organization_id,item.product_id,p_receipt_id,'adjustment',-item.quantity,v_stock,v_stock-item.quantity,receipt.receipt_number,'ยกเลิกรับสินค้าเข้า',p_cancelled_by,jsonb_build_object('source','inventory_receipt_cancellation'));
  end loop;
  return v_cancelled_at;
end;
$cancel$;
revoke all on function public.cancel_inventory_receipt(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_inventory_receipt(uuid,uuid,uuid) to service_role;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) to service_role;
revoke all on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) to service_role;

create or replace function public.create_inventory_receipt(p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb) returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,p_items,null::text,null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) to service_role;

create or replace function public.create_inventory_receipt(p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb, p_receipt_url text DEFAULT NULL::text) returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,p_items,p_receipt_url,null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text) to service_role;

insert into supabase_migrations.schema_migrations(version,name,statements) values('20261127015429','cancel_stock_receipts',array[$migration$-- Cancellation retains the bill and balances its stock movements in one transaction.
alter table public.inventory_receipts
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references public.app_users(id) on delete set null;
alter table public.product_cost_history
  add column receipt_id uuid references public.inventory_receipts(id) on delete restrict,
  add column unit_before text,
  add column voided boolean not null default false,
  add column event_sequence bigint generated always as identity;
create index product_cost_history_receipt_idx on public.product_cost_history(receipt_id) where receipt_id is not null;

-- Reconstruct only known legacy cost transitions; an unknown first cost stays NULL.
do $backfill$
declare e record; previous_product uuid; previous_cost numeric; previous_unit text;
begin
  for e in
    select * from (
      select h.product_id,h.organization_id,h.id as history_id,null::uuid as receipt_id,h.cost_after,h.unit_label,h.changed_at,0::numeric as position
      from public.product_cost_history h where h.sale_unit_id is null
      union all
      select i.product_id,i.organization_id,null::uuid,i.receipt_id,i.unit_cost,i.unit,m.created_at,m.stock_after
      from public.inventory_receipt_items i join public.inventory_movements m on m.receipt_item_id=i.id
      where m.movement_type='receipt' and not i.is_bonus
    ) events order by product_id,changed_at,position,history_id
  loop
    if previous_product is distinct from e.product_id then previous_cost:=null; previous_unit:=null; end if;
    if e.receipt_id is not null then
      insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
      values(e.organization_id,e.product_id,e.unit_label,previous_cost,e.cost_after,'รับเข้าสินค้า (ประวัติเดิม)',e.changed_at,e.receipt_id,previous_unit);
    else
      update public.product_cost_history set unit_before=previous_unit where id=e.history_id;
    end if;
    previous_product:=e.product_id; previous_cost:=e.cost_after; previous_unit:=e.unit_label;
  end loop;
end;
$backfill$;

create function public.restore_product_receipt_cost(p_organization_id uuid,p_product_id uuid,p_changed_receipt_id uuid)
returns void language plpgsql security invoker set search_path='' as $restore$
declare p public.products%rowtype; prior public.product_cost_history%rowtype; target public.product_cost_history%rowtype; v_cost numeric; v_unit text;
begin
  select * into strict p from public.products where id=p_product_id and organization_id=p_organization_id for update;
  select h.* into prior from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
  where h.organization_id=p_organization_id and h.product_id=p_product_id and h.sale_unit_id is null
    and ((not h.voided and r.cancelled_at is null) or h.receipt_id=p_changed_receipt_id)
  order by h.changed_at desc,h.event_sequence desc limit 1;
  -- A later bill or manual change owns the current price/unit.
  if prior.receipt_id is distinct from p_changed_receipt_id or p.cost_price is distinct from prior.cost_after or p.unit is distinct from prior.unit_label then return; end if;
  select h.* into target from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
  where h.organization_id=p_organization_id and h.product_id=p_product_id and h.sale_unit_id is null
    and not h.voided and r.cancelled_at is null and h.receipt_id is distinct from p_changed_receipt_id
  order by h.changed_at desc,h.event_sequence desc limit 1;
  if found then v_cost:=target.cost_after; v_unit:=target.unit_label;
  else
    select h.* into target from public.product_cost_history h where h.organization_id=p_organization_id and h.product_id=p_product_id and h.sale_unit_id is null
    order by h.changed_at,h.event_sequence limit 1;
    v_cost:=target.cost_before; v_unit:=target.unit_before;
    if v_cost is null or v_unit is null then raise exception 'บิลเก่านี้ไม่มีข้อมูลต้นทุนก่อนรับเข้า กรุณาตรวจสอบและตั้งต้นทุนที่ถูกต้องในหน้าจัดการสินค้าก่อนยกเลิก'; end if;
  end if;
  update public.products set cost_price=v_cost,unit=v_unit where id=p_product_id and organization_id=p_organization_id;
end;
$restore$;
revoke all on function public.restore_product_receipt_cost(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.restore_product_receipt_cost(uuid,uuid,uuid) to service_role;

CREATE OR REPLACE FUNCTION public.create_inventory_receipt(p_organization_id uuid, p_created_by uuid, p_receipt_number text, p_supplier_name text, p_received_at timestamp with time zone, p_notes text, p_items jsonb, p_receipt_url text DEFAULT NULL::text, p_supplier_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_receipt_id uuid;
  v_item jsonb;
  v_product_id uuid;
  v_quantity numeric(12,3);
  v_unit text;
  v_unit_cost numeric(12,2);
  v_is_bonus boolean;
  v_cost_before numeric(12,2);
  v_unit_before text;
  v_stock_before numeric(12,3);
  v_stock_after numeric(12,3);
  v_reference_number text;
  v_receipt_item_id uuid;
  v_actual_received_at timestamptz;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Receipt must include at least one item';
  end if;

  v_actual_received_at := coalesce(p_received_at, timezone('utc', now()));

  -- Generate standardized RCVYYMMDDXX if not provided
  v_reference_number := nullif(trim(p_receipt_number), '');
  if v_reference_number is null then
    v_reference_number := public.generate_receipt_number(p_organization_id, (v_actual_received_at at time zone 'Asia/Bangkok')::date);
  end if;

  insert into public.inventory_receipts (
    organization_id,
    receipt_number,
    supplier_name,
    supplier_id,
    received_at,
    notes,
    created_by,
    receipt_url
  ) values (
    p_organization_id,
    v_reference_number,
    coalesce(nullif(trim(p_supplier_name), ''), 'ผู้ขาย'),
    p_supplier_id,
    v_actual_received_at,
    nullif(trim(p_notes), ''),
    p_created_by,
    p_receipt_url
  ) returning id into v_receipt_id;

  perform p.id from public.products p where p.organization_id=p_organization_id
    and p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items)) order by p.id for update;
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item ->> 'productId')::uuid;
    v_quantity := (v_item ->> 'quantityReceived')::numeric;
    v_unit := nullif(trim(v_item ->> 'unit'), '');
    v_unit_cost := (v_item ->> 'unitCost')::numeric;
    v_is_bonus := coalesce((v_item ->> 'isBonus')::boolean, false);

    if v_product_id is null or v_quantity is null or v_unit is null or v_unit_cost is null then
      raise exception 'Each receipt item requires productId, quantityReceived, unit, and unitCost';
    end if;
    if v_quantity <= 0 or v_unit_cost < 0 or v_quantity::text = 'NaN' or v_unit_cost::text = 'NaN' then
      raise exception 'Invalid receipt quantity or unit cost';
    end if;
    if v_is_bonus and v_unit_cost <> 0 then
      raise exception 'Bonus items must have zero unit cost';
    end if;

    select stock_quantity,cost_price,unit into v_stock_before,v_cost_before,v_unit_before
    from public.products
    where id = v_product_id and organization_id = p_organization_id
    for update;
    if not found then raise exception 'Product not found'; end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    -- Preserve a current price/unit that predates tracking or was changed outside receipt RPCs.
    if (select jsonb_build_array(h.cost_after,h.unit_label) from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
        where h.organization_id=p_organization_id and h.product_id=v_product_id and h.sale_unit_id is null
          and ((not h.voided and r.cancelled_at is null) or h.receipt_id=v_receipt_id)
        order by h.changed_at desc,h.event_sequence desc limit 1) is distinct from jsonb_build_array(v_cost_before,v_unit_before) then
      insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,unit_before)
      values(p_organization_id,v_product_id,v_unit_before,v_cost_before,v_cost_before,'ต้นทุนก่อนรับเข้า',clock_timestamp(),v_unit_before);
    end if;
    insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
    values(p_organization_id,v_product_id,v_unit,v_cost_before,case when v_is_bonus then v_cost_before else v_unit_cost end,'รับเข้าสินค้า',clock_timestamp(),v_receipt_id,v_unit_before);
    update public.products
    set stock_quantity = v_stock_after,
        cost_price = case when v_is_bonus then cost_price else v_unit_cost end,
        unit = v_unit
    where id = v_product_id;

    insert into public.inventory_receipt_items (
      organization_id, receipt_id, product_id, quantity_received, unit, unit_cost, stock_before, stock_after, is_bonus
    ) values (
      p_organization_id, v_receipt_id, v_product_id, v_quantity, v_unit, v_unit_cost, v_stock_before, v_stock_after, v_is_bonus
    ) returning id into v_receipt_item_id;

    insert into public.inventory_movements (
      organization_id, product_id, receipt_id, receipt_item_id, movement_type, quantity_delta, stock_before, stock_after, reference_number, notes, created_by, metadata
    ) values (
      p_organization_id, v_product_id, v_receipt_id, v_receipt_item_id, 'receipt', v_quantity, v_stock_before, v_stock_after, v_reference_number, nullif(trim(p_notes), ''), p_created_by, jsonb_build_object('source', 'inventory_receipt')
    );
  end loop;

  return v_receipt_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.update_inventory_receipt(p_organization_id uuid, p_receipt_id uuid, p_received_at timestamp with time zone, p_supplier_id uuid, p_supplier_name text, p_notes text, p_items jsonb, p_updated_by uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_reference_number text;
  v_item jsonb;
  v_old_item record;
  v_product_id uuid;
  v_quantity numeric(12,3);
  v_unit text;
  v_unit_cost numeric(12,2);
  v_is_bonus boolean;
  v_cost_before numeric(12,2);
  v_unit_before text;
  v_stock_before numeric(12,3);
  v_stock_after numeric(12,3);
  v_receipt_item_id uuid;
begin
  if p_receipt_id is null then
    raise exception 'Receipt id is required';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Receipt must include at least one item';
  end if;

  select receipt_number
    into v_reference_number
  from public.inventory_receipts
  where id = p_receipt_id
    and organization_id = p_organization_id
    and cancelled_at is null
  for update;

  if v_reference_number is null then
    raise exception 'Receipt not found';
  end if;

  perform p.id from public.products p where p.organization_id=p_organization_id and
    (p.id in (select product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id)
     or p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items))) order by p.id for update;
  update public.product_cost_history set voided=true where receipt_id=p_receipt_id and organization_id=p_organization_id;
  for v_old_item in select distinct product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id
  loop
    if not exists(select 1 from jsonb_array_elements(p_items) i where (i->>'productId')::uuid=v_old_item.product_id and not coalesce((i->>'isBonus')::boolean,false)) then
      perform public.restore_product_receipt_cost(p_organization_id,v_old_item.product_id,p_receipt_id);
    end if;
  end loop;

  -- Reverse previous stock impact from this receipt before writing the new item set.
  for v_old_item in
    select product_id, quantity_received
    from public.inventory_receipt_items
    where receipt_id = p_receipt_id
      and organization_id = p_organization_id
    order by created_at, id
  loop
    select stock_quantity,cost_price,unit
      into v_stock_before,v_cost_before,v_unit_before
    from public.products
    where id = v_old_item.product_id
      and organization_id = p_organization_id
    for update;

    if not found then
      raise exception 'Product % not found while reverting receipt', v_old_item.product_id;
    end if;

    v_stock_after := coalesce(v_stock_before, 0) - coalesce(v_old_item.quantity_received, 0);

    update public.products
    set stock_quantity = v_stock_after,
        updated_at = now()
    where id = v_old_item.product_id
      and organization_id = p_organization_id;
  end loop;

  delete from public.inventory_movements
  where organization_id = p_organization_id
    and receipt_id = p_receipt_id
    and movement_type = 'receipt';

  delete from public.inventory_receipt_items
  where organization_id = p_organization_id
    and receipt_id = p_receipt_id;

  update public.inventory_receipts
  set received_at = coalesce(p_received_at, received_at),
      supplier_id = p_supplier_id,
      supplier_name = coalesce(nullif(trim(p_supplier_name), ''), 'ผู้ขาย'),
      notes = nullif(trim(p_notes), '')
  where id = p_receipt_id
    and organization_id = p_organization_id;

  perform p.id from public.products p where p.organization_id=p_organization_id
    and p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items)) order by p.id for update;
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item ->> 'productId')::uuid;
    v_quantity := (v_item ->> 'quantityReceived')::numeric;
    v_unit := nullif(trim(v_item ->> 'unit'), '');
    v_unit_cost := (v_item ->> 'unitCost')::numeric;
    v_is_bonus := coalesce((v_item ->> 'isBonus')::boolean, false);

    if v_product_id is null or v_quantity is null or v_unit is null or v_unit_cost is null then
      raise exception 'Each receipt item requires productId, quantityReceived, unit, and unitCost';
    end if;
    if v_quantity <= 0 or v_unit_cost < 0 or v_quantity::text = 'NaN' or v_unit_cost::text = 'NaN' then
      raise exception 'Invalid receipt quantity or unit cost';
    end if;
    if v_is_bonus and v_unit_cost <> 0 then
      raise exception 'Bonus items must have zero unit cost';
    end if;

    select stock_quantity,cost_price,unit
      into v_stock_before,v_cost_before,v_unit_before
    from public.products
    where id = v_product_id
      and organization_id = p_organization_id
    for update;

    if not found then
      raise exception 'Product % not found', v_product_id;
    end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    -- Preserve a current price/unit that predates tracking or was changed outside receipt RPCs.
    if (select jsonb_build_array(h.cost_after,h.unit_label) from public.product_cost_history h left join public.inventory_receipts r on r.id=h.receipt_id
        where h.organization_id=p_organization_id and h.product_id=v_product_id and h.sale_unit_id is null
          and ((not h.voided and r.cancelled_at is null) or h.receipt_id=p_receipt_id)
        order by h.changed_at desc,h.event_sequence desc limit 1) is distinct from jsonb_build_array(v_cost_before,v_unit_before) then
      insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,unit_before)
      values(p_organization_id,v_product_id,v_unit_before,v_cost_before,v_cost_before,'ต้นทุนก่อนรับเข้า',clock_timestamp(),v_unit_before);
    end if;
    insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
    values(p_organization_id,v_product_id,v_unit,v_cost_before,case when v_is_bonus then v_cost_before else v_unit_cost end,'แก้ไขรับเข้าสินค้า',clock_timestamp(),p_receipt_id,v_unit_before);
    update public.products
    set stock_quantity = v_stock_after,
        cost_price = case when v_is_bonus then cost_price else v_unit_cost end,
        unit = v_unit,
        updated_at = now()
    where id = v_product_id
      and organization_id = p_organization_id;

    insert into public.inventory_receipt_items (
      organization_id,
      receipt_id,
      product_id,
      quantity_received,
      unit,
      unit_cost,
      stock_before,
      stock_after,
      is_bonus
    ) values (
      p_organization_id,
      p_receipt_id,
      v_product_id,
      v_quantity,
      v_unit,
      v_unit_cost,
      v_stock_before,
      v_stock_after,
      v_is_bonus
    )
    returning id into v_receipt_item_id;

    insert into public.inventory_movements (
      organization_id,
      product_id,
      receipt_id,
      receipt_item_id,
      movement_type,
      quantity_delta,
      stock_before,
      stock_after,
      reference_number,
      notes,
      created_by,
      metadata
    ) values (
      p_organization_id,
      v_product_id,
      p_receipt_id,
      v_receipt_item_id,
      'receipt',
      v_quantity,
      v_stock_before,
      v_stock_after,
      v_reference_number,
      nullif(trim(p_notes), ''),
      p_updated_by,
      jsonb_build_object('source', 'inventory_receipt', 'updated', true)
    );
  end loop;
end;
$function$;


create function public.cancel_inventory_receipt(p_organization_id uuid,p_receipt_id uuid,p_cancelled_by uuid)
returns timestamptz language plpgsql security invoker set search_path='' as $cancel$
declare receipt public.inventory_receipts%rowtype; item record; v_stock numeric; v_cancelled_at timestamptz;
begin
  select * into receipt from public.inventory_receipts where id=p_receipt_id and organization_id=p_organization_id for update;
  if not found then raise exception 'ไม่พบรายการรับเข้า'; end if;
  if receipt.cancelled_at is not null then return receipt.cancelled_at; end if;
  if p_cancelled_by is not null and not exists(select 1 from public.app_users where id=p_cancelled_by and organization_id=p_organization_id) then raise exception 'ผู้ยกเลิกไม่อยู่ในองค์กรนี้'; end if;
  perform p.id from public.products p join (select distinct product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id) i on i.product_id=p.id
    where p.organization_id=p_organization_id order by p.id for update of p;
  v_cancelled_at:=clock_timestamp();
  update public.inventory_receipts set cancelled_at=v_cancelled_at,cancelled_by=p_cancelled_by where id=p_receipt_id and organization_id=p_organization_id;
  for item in select product_id,sum(quantity_received) as quantity from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id group by product_id order by product_id
  loop
    select stock_quantity into strict v_stock from public.products where id=item.product_id and organization_id=p_organization_id;
    update public.products set stock_quantity=stock_quantity-item.quantity where id=item.product_id and organization_id=p_organization_id;
    perform public.restore_product_receipt_cost(p_organization_id,item.product_id,p_receipt_id);
    insert into public.inventory_movements(organization_id,product_id,receipt_id,movement_type,quantity_delta,stock_before,stock_after,reference_number,notes,created_by,metadata)
    values(p_organization_id,item.product_id,p_receipt_id,'adjustment',-item.quantity,v_stock,v_stock-item.quantity,receipt.receipt_number,'ยกเลิกรับสินค้าเข้า',p_cancelled_by,jsonb_build_object('source','inventory_receipt_cancellation'));
  end loop;
  return v_cancelled_at;
end;
$cancel$;
revoke all on function public.cancel_inventory_receipt(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_inventory_receipt(uuid,uuid,uuid) to service_role;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) to service_role;
revoke all on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) to service_role;

create or replace function public.create_inventory_receipt(p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb) returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,p_items,null::text,null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) to service_role;

create or replace function public.create_inventory_receipt(p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb, p_receipt_url text DEFAULT NULL::text) returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,p_items,p_receipt_url,null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text) to service_role;
$migration$]);
commit;
select version,name from supabase_migrations.schema_migrations where version='20261127015429';