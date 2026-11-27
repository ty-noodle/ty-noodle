begin;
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

-- Run inside BEGIN/ROLLBACK. All products, receipts and costs are isolated fixtures.
do $test$
declare org uuid; p uuid; p2 uuid; r uuid; rows jsonb; before_history bigint; failed boolean;
begin
 select id into strict org from public.organizations order by created_at limit 1;
 insert into public.products(organization_id,sku,name,unit,cost_price,stock_quantity,reserved_quantity) values(org,'TEST-ISOLATED-'||gen_random_uuid(),'Isolated price','kg',37,10,2) returning id into p;
 insert into public.products(organization_id,sku,name,unit,cost_price,stock_quantity) values(org,'TEST-ISOLATED-'||gen_random_uuid(),'Second product','kg',48,20) returning id into p2;
 insert into public.product_sale_units(organization_id,product_id,unit_label,base_unit_quantity,cost_mode,fixed_cost_price,is_active,is_default,sort_order) values(org,p,'kg',1,'fixed',45,true,true,0);
 select count(*) into before_history from public.product_cost_history where product_id in(p,p2);
 rows:=jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',500,'unit','kg','unitCost',22,'isBonus',false),jsonb_build_object('productId',p,'quantityReceived',50,'unit','kg','unitCost',0,'isBonus',true),jsonb_build_object('productId',p2,'quantityReceived',2,'unit','kg','unitCost',99));
 r:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,rows,null,null);
 assert (select stock_quantity=560 and cost_price=37 and unit='kg' and reserved_quantity=2 from public.products where id=p),'Receipt must only change stock';
 assert (select stock_quantity=22 and cost_price=48 from public.products where id=p2);
 assert (select sum(quantity_received*unit_cost)=11000 from public.inventory_receipt_items where receipt_id=r and product_id=p);
 assert (select sum(quantity_received*unit_cost)/sum(quantity_received)=20 from public.inventory_receipt_items where receipt_id=r and product_id=p),'Average is informational';
 assert (select fixed_cost_price=45 and cost_mode='fixed' from public.product_sale_units where product_id=p),'Fixed sale cost must stay unchanged';
 assert (select count(*)=before_history from public.product_cost_history where product_id in(p,p2)),'No receipt cost history should enter master history';

 -- Remove a purchased row by zero, retain the gift and the other product.
 rows:=jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',0,'unit','kg','unitCost',22,'isBonus',false),jsonb_build_object('productId',p,'quantityReceived',50,'unit','kg','unitCost',0,'isBonus',true),jsonb_build_object('productId',p2,'quantityReceived',2,'unit','kg','unitCost',99));
 perform public.update_inventory_receipt(org,r,now(),null,'Test',null,rows,null);
 assert (select stock_quantity=60 and cost_price=37 from public.products where id=p);
 assert (select count(*)=1 and bool_and(is_bonus) from public.inventory_receipt_items where receipt_id=r and product_id=p),'Zero paid line must be absent';
 assert (select sum(quantity_received*unit_cost)=198 from public.inventory_receipt_items where receipt_id=r);
 -- Price edits and changed receipt units must not affect master cost or unit.
 perform public.update_inventory_receipt(org,r,now(),null,'Test',null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',3,'unit','ถุง','unitCost',123)),null);
 assert (select stock_quantity=13 and cost_price=37 and unit='kg' from public.products where id=p);
 assert (select stock_quantity=20 and cost_price=48 from public.products where id=p2);
 -- Every line may be zero: remove all rows, totals and movements; keep the bill.
 perform public.update_inventory_receipt(org,r,now(),null,'Test',null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',0,'unit','ถุง','unitCost',123)),null);
 assert (select count(*)=0 from public.inventory_receipt_items where receipt_id=r),'All-zero edit must leave no bill lines';
 assert (select count(*)=0 from public.inventory_movements where receipt_id=r and movement_type='receipt');
 assert (select stock_quantity=10 and cost_price=37 and unit='kg' from public.products where id=p);
 assert exists(select 1 from public.inventory_receipts where id=r),'Empty receipt remains auditable';
 perform public.update_inventory_receipt(org,r,now(),null,'Test',null,'[]'::jsonb,null);
 perform public.cancel_inventory_receipt(org,r,null);
 assert (select stock_quantity=10 and cost_price=37 from public.products where id=p),'Empty cancellation must not subtract twice';
 -- A later manual change survives receive/edit/cancel; old linked history must not restore it.
 r:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',10,'unit','kg','unitCost',22)),null,null);
 insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,receipt_id,changed_at) values(org,p,'kg',10,22,r,clock_timestamp());
 update public.products set cost_price=39 where id=p;
 perform public.update_inventory_receipt(org,r,now(),null,'Test',null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',8,'unit','kg','unitCost',25)),null);
 assert (select cost_price=39 from public.products where id=p);
 perform public.cancel_inventory_receipt(org,r,null);
 perform public.cancel_inventory_receipt(org,r,null);
 assert (select stock_quantity=10 and cost_price=39 from public.products where id=p),'Cancel must never restore old master cost';
 -- Invalid edits must roll back removals and stock changes.
 r:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',10,'unit','kg','unitCost',22)),null,null);
 failed:=false;
 begin perform public.update_inventory_receipt(org,r,now(),null,'Test',null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',-1,'unit','kg','unitCost',22)),null); exception when others then failed:=true; end;
 assert failed and (select stock_quantity=20 and cost_price=39 from public.products where id=p),'Negative edit must fail atomically';
 assert (select quantity_received=10 from public.inventory_receipt_items where receipt_id=r);
end;
$test$;

-- Run inside BEGIN / ROLLBACK. Uses a real product but persists no stock changes.
do $$
declare
  p public.products%rowtype;
  v_receipt uuid;
  v_items jsonb;
  v_stock numeric;
  v_cost numeric;
  v_failed boolean := false;
begin
  select * into strict p from public.products where is_active order by created_at limit 1;
  v_items := jsonb_build_array(
    jsonb_build_object('productId',p.id,'quantityReceived',1000,'unit',p.unit,'unitCost',20,'isBonus',false),
    jsonb_build_object('productId',p.id,'quantityReceived',100,'unit',p.unit,'unitCost',0,'isBonus',true));
  v_receipt := public.create_inventory_receipt(p.organization_id,null,'TEST-'||gen_random_uuid(),
    'Bonus test',now(),null,v_items,null,null);
  select stock_quantity,cost_price into v_stock,v_cost from public.products where id=p.id;
  if v_stock <> p.stock_quantity+1100 or v_cost <> p.cost_price then
    raise exception 'Expected stock +1100 and unchanged master cost; got stock delta %, cost %',v_stock-p.stock_quantity,v_cost;
  end if;
  if (select sum(quantity_received*unit_cost) from public.inventory_receipt_items where receipt_id=v_receipt) <> 20000
    or (select count(*) from public.inventory_receipt_items where receipt_id=v_receipt and is_bonus and unit_cost=0) <> 1 then
    raise exception 'Receipt must retain separate paid and free rows totaling 20000';
  end if;
  v_items := jsonb_build_array(
    jsonb_build_object('productId',p.id,'quantityReceived',50,'unit',p.unit,'unitCost',0,'isBonus',true),
    jsonb_build_object('productId',p.id,'quantityReceived',500,'unit',p.unit,'unitCost',22,'isBonus',false));
  perform public.update_inventory_receipt(p.organization_id,v_receipt,now(),null,'Bonus test',null,v_items,null);
  select stock_quantity,cost_price into v_stock,v_cost from public.products where id=p.id;
  if v_stock <> p.stock_quantity+550 or v_cost <> p.cost_price then raise exception 'Editing failed to rebalance both rows'; end if;
  if (select sum(quantity_received*unit_cost) from public.inventory_receipt_items where receipt_id=v_receipt) <> 11000 then raise exception 'Edited total is wrong'; end if;
  begin
    perform public.update_inventory_receipt(p.organization_id,v_receipt,now(),null,'Bonus test',null,
      jsonb_build_array(jsonb_build_object('productId',p.id,'quantityReceived',100,'unit',p.unit,'unitCost',1,'isBonus',true)),null);
  exception when others then v_failed := true;
  end;
  if not v_failed or (select stock_quantity from public.products where id=p.id) <> p.stock_quantity+550 then
    raise exception 'Invalid bonus row must fail atomically';
  end if;
end;
$$;

-- Execute in BEGIN/ROLLBACK; creates isolated fixture products and receipts only.
do $test$
declare org uuid; p uuid; p2 uuid; a uuid; b uuid; c uuid; items jsonb; before_time timestamptz; failed boolean;
begin
  select id into strict org from public.organizations order by created_at limit 1;
  insert into public.products(organization_id,sku,name,unit,cost_price,stock_quantity,reserved_quantity)
    values(org,'TEST-CANCEL-'||gen_random_uuid(),'Cancellation fixture','kg',10,10,3) returning id into p;
  insert into public.products(organization_id,sku,name,unit,cost_price,stock_quantity)
    values(org,'TEST-CANCEL-'||gen_random_uuid(),'Second fixture','kg',5,50) returning id into p2;
  items:=jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',1000,'unit','kg','unitCost',20,'isBonus',false),jsonb_build_object('productId',p,'quantityReceived',100,'unit','kg','unitCost',0,'isBonus',true));
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,items,null,null);
  assert (select stock_quantity=1110 and cost_price=10 from public.products where id=p),'Receiving must include both quantities';
  before_time:=public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=10 and cost_price=10 and reserved_quantity=3 from public.products where id=p),'Cancellation must restore stock/cost and preserve reservations';
  assert before_time=public.cancel_inventory_receipt(org,a,null),'Repeated cancellation must return the original timestamp';
  assert (select count(*)=1 from public.inventory_movements where receipt_id=a and metadata->>'source'='inventory_receipt_cancellation'),'Only one reversal per product';
  assert (select sum(quantity_delta)=0 from public.inventory_movements where receipt_id=a),'Net movement must be zero';
  assert (select count(*)=2 from public.inventory_receipt_items where receipt_id=a),'Original bill must remain auditable';
  failed:=false;
  begin perform public.update_inventory_receipt(org,a,now(),null,'Test',null,items,null); exception when others then failed:=true; end;
  assert failed,'Cancelled receipt must not be editable';
  assert (select stock_quantity=10 from public.products where id=p),'Failed edit must be atomic';

  -- Cancel oldest first, then latest: neither cancelled price may remain.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,items,null,null);
  b:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',20,'unit','kg','unitCost',30)),null,null);
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=30 and cost_price=10 from public.products where id=p),'Cancelling an old receipt must retain the new price';
  perform public.cancel_inventory_receipt(org,b,null);
  assert (select stock_quantity=10 and cost_price=10 from public.products where id=p),'All cancelled costs must be skipped';
  -- Cancel latest first, then oldest.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,items,null,null);
  b:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',20,'unit','kg','unitCost',30)),null,null);
  perform public.cancel_inventory_receipt(org,b,null);
  assert (select cost_price=10 from public.products where id=p),'Previous active cost should return';
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select cost_price=10 from public.products where id=p),'Reverse cancellation order must also restore the baseline';

  -- A manual cost change must survive cancelling a receipt.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,items,null,null);
  update public.products set cost_price=77 where id=p;
  insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_at) values(org,p,'kg',20,77,clock_timestamp());
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=10 and cost_price=77 from public.products where id=p),'Manual cost must be preserved';
  -- Edit removes one product, and cancellation reverses the current revision only.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,items,null,null);
  perform public.update_inventory_receipt(org,a,now(),null,'Test',null,jsonb_build_array(jsonb_build_object('productId',p2,'quantityReceived',5,'unit','kg','unitCost',9)),null);
  assert (select stock_quantity=10 and cost_price=77 from public.products where id=p),'Removing a product during edit restores its prior cost';
  assert (select stock_quantity=55 and cost_price=5 from public.products where id=p2);
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=50 and cost_price=5 from public.products where id=p2),'Edited receipt must cancel to the original baseline';
  assert (select stock_quantity=10 and cost_price=77 from public.products where id=p);

  -- Receiving free stock alone must never replace purchase cost.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',5,'unit','kg','unitCost',0,'isBonus',true)),null,null);
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=10 and cost_price=77 from public.products where id=p);
  -- Receipt units cannot change the product master unit.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p2,'quantityReceived',5,'unit','ถุง','unitCost',9)),null,null);
  assert (select unit='kg' from public.products where id=p2),'Receiving must not modify product units';
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select unit='kg' and cost_price=5 from public.products where id=p2),'Product master unit must stay unchanged';

  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,items,null,null);
  failed:=false;
  begin perform public.cancel_inventory_receipt(gen_random_uuid(),a,null); exception when others then failed:=true; end;
  assert failed and (select cancelled_at is null from public.inventory_receipts where id=a),'Another organization cannot cancel this receipt';
  failed:=false;
  begin perform public.cancel_inventory_receipt(org,a,gen_random_uuid()); exception when others then failed:=true; end;
  assert failed and (select cancelled_at is null from public.inventory_receipts where id=a),'Invalid actors must fail atomically';
  -- A later legitimate issue stays in place (negative stock is allowed by this app).
  update public.products set stock_quantity=stock_quantity-1115 where id=p;
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=-1105 and reserved_quantity=3 from public.products where id=p),'Do not erase subsequent usage or reservations';

  -- A price changed outside the tracked RPC must still be snapshotted exactly.
  update public.products set cost_price=88 where id=p2;
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p2,'quantityReceived',5,'unit','kg','unitCost',22)),null,null);
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select cost_price=88 from public.products where id=p2),'Restore the actual pre-receipt price, even if older history differs';

  -- Simulate a legacy bill: two packs contributed 50 kg, while the item retained 2 packs.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p2,'quantityReceived',50,'unit','kg','unitCost',20)),null,null);
  update public.inventory_receipt_items set quantity_received=2,unit='แพ็ก',unit_cost=500 where receipt_id=a;
  update public.inventory_movements set metadata=metadata||jsonb_build_object('unit_ratio',25,'received_unit','แพ็ก') where receipt_id=a;
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=50 and cost_price=88 from public.products where id=p2),'Legacy cancellation must subtract 50 kg, not 2 packs';
  -- Legacy edit must also reverse 50 kg before receiving the replacement quantity.
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p2,'quantityReceived',50,'unit','kg','unitCost',20)),null,null);
  update public.inventory_receipt_items set quantity_received=2,unit='แพ็ก',unit_cost=500 where receipt_id=a;
  perform public.update_inventory_receipt(org,a,now(),null,'Test',null,jsonb_build_array(jsonb_build_object('productId',p2,'quantityReceived',3,'unit','kg','unitCost',22)),null);
  assert (select stock_quantity=53 from public.products where id=p2),'Legacy edit must reverse the actual stock contribution';
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=50 and cost_price=88 from public.products where id=p2);

  -- A legacy bill with no prior-cost snapshot still cancels without touching master prices.
  insert into public.products(organization_id,sku,name,unit,cost_price,stock_quantity) values(org,'TEST-CANCEL-'||gen_random_uuid(),'Legacy fixture','kg',10,10) returning id into p;
  a:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',5,'unit','kg','unitCost',20)),null,null);
  perform public.cancel_inventory_receipt(org,a,null);
  assert (select stock_quantity=10 and cost_price=10 from public.products where id=p),'Legacy cancellation must leave master cost untouched';

  assert not has_function_privilege('anon','public.cancel_inventory_receipt(uuid,uuid,uuid)','execute');
  assert not has_function_privilege('authenticated','public.cancel_inventory_receipt(uuid,uuid,uuid)','execute');
  assert has_function_privilege('service_role','public.cancel_inventory_receipt(uuid,uuid,uuid)','execute');
end;
$test$;

rollback;
select true as isolated_cost_zero_edit_tests_passed;