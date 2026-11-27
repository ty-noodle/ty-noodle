begin;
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
select true as isolated_cost_and_zero_quantity_passed;