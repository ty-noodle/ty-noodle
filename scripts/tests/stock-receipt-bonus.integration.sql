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
