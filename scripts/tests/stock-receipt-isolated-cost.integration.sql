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
