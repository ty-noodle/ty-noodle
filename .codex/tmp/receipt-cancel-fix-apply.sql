begin;
set local lock_timeout='5s';
-- Older receipts stored purchased pack quantities separately from the stock delta.
-- Repair their reconstructed base-unit cost; do not infer an unknown opening cost.
update public.product_cost_history h
set cost_after=case when coalesce((m.metadata->>'unit_ratio')::numeric,1)>0 then i.unit_cost/coalesce((m.metadata->>'unit_ratio')::numeric,1) else i.unit_cost end,
    unit_label=case when coalesce((m.metadata->>'unit_ratio')::numeric,1)<>1 then p.unit else h.unit_label end
from public.inventory_receipt_items i join public.inventory_movements m on m.receipt_item_id=i.id and m.movement_type='receipt'
join public.products p on p.id=i.product_id
where h.receipt_id=i.receipt_id and h.product_id=i.product_id and h.changed_at=m.created_at
  and h.changed_by_name='รับเข้าสินค้า (ประวัติเดิม)' and not i.is_bonus and m.metadata ? 'unit_ratio';
with predecessors as (
  select id,lag(cost_after) over w as previous_cost,lag(unit_label) over w as previous_unit
  from public.product_cost_history where sale_unit_id is null
  window w as (partition by organization_id,product_id order by changed_at,event_sequence)
)
update public.product_cost_history h set cost_before=p.previous_cost,unit_before=p.previous_unit
from predecessors p where p.id=h.id and h.changed_by_name='รับเข้าสินค้า (ประวัติเดิม)';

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
    (p.id in (select product_id from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt')
     or p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items))) order by p.id for update;
  update public.product_cost_history set voided=true where receipt_id=p_receipt_id and organization_id=p_organization_id;
  for v_old_item in select distinct product_id from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt'
  loop
    if not exists(select 1 from jsonb_array_elements(p_items) i where (i->>'productId')::uuid=v_old_item.product_id and not coalesce((i->>'isBonus')::boolean,false)) then
      perform public.restore_product_receipt_cost(p_organization_id,v_old_item.product_id,p_receipt_id);
    end if;
  end loop;

  if exists(select 1 from public.inventory_receipt_items i where i.receipt_id=p_receipt_id and i.organization_id=p_organization_id
      and not exists(select 1 from public.inventory_movements m where m.receipt_id=p_receipt_id and m.organization_id=p_organization_id and m.product_id=i.product_id and m.movement_type='receipt')) then
    raise exception 'ไม่พบประวัติจำนวนที่เข้าสต็อกจริง กรุณาตรวจสอบบิลก่อนดำเนินการ';
  end if;

  -- Reverse previous stock impact from this receipt before writing the new item set.
  for v_old_item in
    select product_id, sum(quantity_delta) as quantity_received
    from public.inventory_movements
    where receipt_id = p_receipt_id and organization_id = p_organization_id and movement_type = 'receipt'
    group by product_id order by product_id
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


create or replace function public.cancel_inventory_receipt(p_organization_id uuid,p_receipt_id uuid,p_cancelled_by uuid)
returns timestamptz language plpgsql security invoker set search_path='' as $cancel$
declare receipt public.inventory_receipts%rowtype; item record; v_stock numeric; v_cancelled_at timestamptz;
begin
  select * into receipt from public.inventory_receipts where id=p_receipt_id and organization_id=p_organization_id for update;
  if not found then raise exception 'ไม่พบรายการรับเข้า'; end if;
  if receipt.cancelled_at is not null then return receipt.cancelled_at; end if;
  if p_cancelled_by is not null and not exists(select 1 from public.app_users where id=p_cancelled_by and organization_id=p_organization_id) then raise exception 'ผู้ยกเลิกไม่อยู่ในองค์กรนี้'; end if;
  perform p.id from public.products p join (select distinct product_id from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt') i on i.product_id=p.id
    where p.organization_id=p_organization_id order by p.id for update of p;
  if exists(select 1 from public.inventory_receipt_items i where i.receipt_id=p_receipt_id and i.organization_id=p_organization_id
      and not exists(select 1 from public.inventory_movements m where m.receipt_id=p_receipt_id and m.organization_id=p_organization_id and m.product_id=i.product_id and m.movement_type='receipt')) then
    raise exception 'ไม่พบประวัติจำนวนที่เข้าสต็อกจริง กรุณาตรวจสอบบิลก่อนดำเนินการ';
  end if;
  v_cancelled_at:=clock_timestamp();
  update public.inventory_receipts set cancelled_at=v_cancelled_at,cancelled_by=p_cancelled_by where id=p_receipt_id and organization_id=p_organization_id;
  for item in select product_id,sum(quantity_delta) as quantity from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt' group by product_id order by product_id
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

-- Preserve the seven-argument entry point's pack-to-base conversion.
create or replace function public.create_inventory_receipt(p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb)
returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,
  (select jsonb_agg(i || jsonb_build_object('quantityReceived',(i->>'quantityReceived')::numeric*coalesce((i->>'unitRatio')::numeric,1),
    'unitCost',(i->>'unitCost')::numeric/nullif(coalesce((i->>'unitRatio')::numeric,1),0),
    'unit',(select p.unit from public.products p where p.id=(i->>'productId')::uuid and p.organization_id=p_organization_id))) from jsonb_array_elements(p_items) i),
  null::text,null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) to service_role;

insert into supabase_migrations.schema_migrations(version,name,statements) values('20261127020805','fix_receipt_cancellation_legacy_units',array[$migration$-- Older receipts stored purchased pack quantities separately from the stock delta.
-- Repair their reconstructed base-unit cost; do not infer an unknown opening cost.
update public.product_cost_history h
set cost_after=case when coalesce((m.metadata->>'unit_ratio')::numeric,1)>0 then i.unit_cost/coalesce((m.metadata->>'unit_ratio')::numeric,1) else i.unit_cost end,
    unit_label=case when coalesce((m.metadata->>'unit_ratio')::numeric,1)<>1 then p.unit else h.unit_label end
from public.inventory_receipt_items i join public.inventory_movements m on m.receipt_item_id=i.id and m.movement_type='receipt'
join public.products p on p.id=i.product_id
where h.receipt_id=i.receipt_id and h.product_id=i.product_id and h.changed_at=m.created_at
  and h.changed_by_name='รับเข้าสินค้า (ประวัติเดิม)' and not i.is_bonus and m.metadata ? 'unit_ratio';
with predecessors as (
  select id,lag(cost_after) over w as previous_cost,lag(unit_label) over w as previous_unit
  from public.product_cost_history where sale_unit_id is null
  window w as (partition by organization_id,product_id order by changed_at,event_sequence)
)
update public.product_cost_history h set cost_before=p.previous_cost,unit_before=p.previous_unit
from predecessors p where p.id=h.id and h.changed_by_name='รับเข้าสินค้า (ประวัติเดิม)';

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
    (p.id in (select product_id from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt')
     or p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items))) order by p.id for update;
  update public.product_cost_history set voided=true where receipt_id=p_receipt_id and organization_id=p_organization_id;
  for v_old_item in select distinct product_id from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt'
  loop
    if not exists(select 1 from jsonb_array_elements(p_items) i where (i->>'productId')::uuid=v_old_item.product_id and not coalesce((i->>'isBonus')::boolean,false)) then
      perform public.restore_product_receipt_cost(p_organization_id,v_old_item.product_id,p_receipt_id);
    end if;
  end loop;

  if exists(select 1 from public.inventory_receipt_items i where i.receipt_id=p_receipt_id and i.organization_id=p_organization_id
      and not exists(select 1 from public.inventory_movements m where m.receipt_id=p_receipt_id and m.organization_id=p_organization_id and m.product_id=i.product_id and m.movement_type='receipt')) then
    raise exception 'ไม่พบประวัติจำนวนที่เข้าสต็อกจริง กรุณาตรวจสอบบิลก่อนดำเนินการ';
  end if;

  -- Reverse previous stock impact from this receipt before writing the new item set.
  for v_old_item in
    select product_id, sum(quantity_delta) as quantity_received
    from public.inventory_movements
    where receipt_id = p_receipt_id and organization_id = p_organization_id and movement_type = 'receipt'
    group by product_id order by product_id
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


create or replace function public.cancel_inventory_receipt(p_organization_id uuid,p_receipt_id uuid,p_cancelled_by uuid)
returns timestamptz language plpgsql security invoker set search_path='' as $cancel$
declare receipt public.inventory_receipts%rowtype; item record; v_stock numeric; v_cancelled_at timestamptz;
begin
  select * into receipt from public.inventory_receipts where id=p_receipt_id and organization_id=p_organization_id for update;
  if not found then raise exception 'ไม่พบรายการรับเข้า'; end if;
  if receipt.cancelled_at is not null then return receipt.cancelled_at; end if;
  if p_cancelled_by is not null and not exists(select 1 from public.app_users where id=p_cancelled_by and organization_id=p_organization_id) then raise exception 'ผู้ยกเลิกไม่อยู่ในองค์กรนี้'; end if;
  perform p.id from public.products p join (select distinct product_id from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt') i on i.product_id=p.id
    where p.organization_id=p_organization_id order by p.id for update of p;
  if exists(select 1 from public.inventory_receipt_items i where i.receipt_id=p_receipt_id and i.organization_id=p_organization_id
      and not exists(select 1 from public.inventory_movements m where m.receipt_id=p_receipt_id and m.organization_id=p_organization_id and m.product_id=i.product_id and m.movement_type='receipt')) then
    raise exception 'ไม่พบประวัติจำนวนที่เข้าสต็อกจริง กรุณาตรวจสอบบิลก่อนดำเนินการ';
  end if;
  v_cancelled_at:=clock_timestamp();
  update public.inventory_receipts set cancelled_at=v_cancelled_at,cancelled_by=p_cancelled_by where id=p_receipt_id and organization_id=p_organization_id;
  for item in select product_id,sum(quantity_delta) as quantity from public.inventory_movements where receipt_id=p_receipt_id and organization_id=p_organization_id and movement_type='receipt' group by product_id order by product_id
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

-- Preserve the seven-argument entry point's pack-to-base conversion.
create or replace function public.create_inventory_receipt(p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb)
returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,
  (select jsonb_agg(i || jsonb_build_object('quantityReceived',(i->>'quantityReceived')::numeric*coalesce((i->>'unitRatio')::numeric,1),
    'unitCost',(i->>'unitCost')::numeric/nullif(coalesce((i->>'unitRatio')::numeric,1),0),
    'unit',(select p.unit from public.products p where p.id=(i->>'productId')::uuid and p.organization_id=p_organization_id))) from jsonb_array_elements(p_items) i),
  null::text,null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb) to service_role;
$migration$]);
commit;
select version,name from supabase_migrations.schema_migrations where version='20261127020805';