begin;
set local lock_timeout='5s';
-- Receipt prices belong only to the bill. Never update product cost, unit or cost history.
-- Existing master prices are deliberately retained as currently configured.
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

    select stock_quantity into v_stock_before
    from public.products
    where id = v_product_id and organization_id = p_organization_id
    for update;
    if not found then raise exception 'Product not found'; end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    update public.products
    set stock_quantity = v_stock_after,
        updated_at = now()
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
  v_stock_before numeric(12,3);
  v_stock_after numeric(12,3);
  v_receipt_item_id uuid;
begin
  if p_receipt_id is null then
    raise exception 'Receipt id is required';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Receipt items must be an array';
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
    select stock_quantity
      into v_stock_before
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
    if v_quantity < 0 or v_unit_cost < 0 or v_quantity::text = 'NaN' or v_unit_cost::text = 'NaN' then
      raise exception 'Invalid receipt quantity or unit cost';
    end if;
    if v_is_bonus and v_unit_cost <> 0 then
      raise exception 'Bonus items must have zero unit cost';
    end if;
    if v_quantity = 0 then continue; end if;

    select stock_quantity
      into v_stock_before
    from public.products
    where id = v_product_id
      and organization_id = p_organization_id
    for update;

    if not found then
      raise exception 'Product % not found', v_product_id;
    end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    update public.products
    set stock_quantity = v_stock_after,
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
    insert into public.inventory_movements(organization_id,product_id,receipt_id,movement_type,quantity_delta,stock_before,stock_after,reference_number,notes,created_by,metadata)
    values(p_organization_id,item.product_id,p_receipt_id,'adjustment',-item.quantity,v_stock,v_stock-item.quantity,receipt.receipt_number,'ยกเลิกรับสินค้าเข้า',p_cancelled_by,jsonb_build_object('source','inventory_receipt_cancellation'));
  end loop;
  return v_cancelled_at;
end;
$cancel$;


-- No receipt path may restore the product master cost.
drop function public.restore_product_receipt_cost(uuid,uuid,uuid);
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) to service_role;
revoke all on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) to service_role;
revoke all on function public.cancel_inventory_receipt(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_inventory_receipt(uuid,uuid,uuid) to service_role;

update public.product_cost_history set voided=true where receipt_id is not null or changed_by_name='ต้นทุนก่อนรับเข้า';

insert into supabase_migrations.schema_migrations(version,name,statements) values('20261127122824','isolate_receipt_prices_allow_zero_items',array[$migration$-- Receipt prices belong only to the bill. Never update product cost, unit or cost history.
-- Existing master prices are deliberately retained as currently configured.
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

    select stock_quantity into v_stock_before
    from public.products
    where id = v_product_id and organization_id = p_organization_id
    for update;
    if not found then raise exception 'Product not found'; end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    update public.products
    set stock_quantity = v_stock_after,
        updated_at = now()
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
  v_stock_before numeric(12,3);
  v_stock_after numeric(12,3);
  v_receipt_item_id uuid;
begin
  if p_receipt_id is null then
    raise exception 'Receipt id is required';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Receipt items must be an array';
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
    select stock_quantity
      into v_stock_before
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
    if v_quantity < 0 or v_unit_cost < 0 or v_quantity::text = 'NaN' or v_unit_cost::text = 'NaN' then
      raise exception 'Invalid receipt quantity or unit cost';
    end if;
    if v_is_bonus and v_unit_cost <> 0 then
      raise exception 'Bonus items must have zero unit cost';
    end if;
    if v_quantity = 0 then continue; end if;

    select stock_quantity
      into v_stock_before
    from public.products
    where id = v_product_id
      and organization_id = p_organization_id
    for update;

    if not found then
      raise exception 'Product % not found', v_product_id;
    end if;

    v_stock_after := coalesce(v_stock_before, 0) + v_quantity;

    update public.products
    set stock_quantity = v_stock_after,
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
    insert into public.inventory_movements(organization_id,product_id,receipt_id,movement_type,quantity_delta,stock_before,stock_after,reference_number,notes,created_by,metadata)
    values(p_organization_id,item.product_id,p_receipt_id,'adjustment',-item.quantity,v_stock,v_stock-item.quantity,receipt.receipt_number,'ยกเลิกรับสินค้าเข้า',p_cancelled_by,jsonb_build_object('source','inventory_receipt_cancellation'));
  end loop;
  return v_cancelled_at;
end;
$cancel$;


-- No receipt path may restore the product master cost.
drop function public.restore_product_receipt_cost(uuid,uuid,uuid);
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) to service_role;
revoke all on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) to service_role;
revoke all on function public.cancel_inventory_receipt(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_inventory_receipt(uuid,uuid,uuid) to service_role;

update public.product_cost_history set voided=true where receipt_id is not null or changed_by_name='ต้นทุนก่อนรับเข้า';
$migration$]);
commit;
select version,name from supabase_migrations.schema_migrations where version='20261127122824';