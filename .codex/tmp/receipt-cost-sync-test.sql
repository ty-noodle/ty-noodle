begin;
do $$
declare org uuid; p uuid; r uuid;
begin
 select id into strict org from public.organizations order by created_at limit 1;
 insert into public.products(organization_id,sku,name,unit,cost_price,stock_quantity) values(org,'TEST-SYNC-'||gen_random_uuid(),'Cost sync test','kg',10,0) returning id into p;
 r:=public.create_inventory_receipt(org,null,'TEST-'||gen_random_uuid(),'Sync test',now(),null,jsonb_build_array(jsonb_build_object('productId',p,'quantityReceived',500,'unit','kg','unitCost',22,'isBonus',false),jsonb_build_object('productId',p,'quantityReceived',50,'unit','kg','unitCost',0,'isBonus',true)),null,null);
 assert (select cost_price=22 and stock_quantity=550 from public.products where id=p),'Product base cost must be purchase price 22';
 assert (select sum(quantity_received*unit_cost)/sum(quantity_received)=20 from public.inventory_receipt_items where receipt_id=r),'Average including bonus must be 20';
 perform public.cancel_inventory_receipt(org,r,null);
 assert (select cost_price=10 and stock_quantity=0 from public.products where id=p),'Cancelling must restore original cost/stock';
end $$;
rollback;
select true as price_22_average_20_sync_passed;
