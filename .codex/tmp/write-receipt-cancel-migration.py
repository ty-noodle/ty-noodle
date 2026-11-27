from pathlib import Path
header='''-- Cancellation retains the bill and balances its stock movements in one transaction.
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

'''
s=Path('supabase/migrations/20261125133614_stock_receipt_bonus_items.sql').read_text(encoding='utf-8')
s=s[s.index('CREATE OR REPLACE FUNCTION'):s.index('revoke all on function')]
s=s.replace('  v_stock_before numeric(12,3);','  v_cost_before numeric(12,2);\n  v_unit_before text;\n  v_stock_before numeric(12,3);')
s=s.replace('select stock_quantity into v_stock_before','select stock_quantity,cost_price,unit into v_stock_before,v_cost_before,v_unit_before')
s=s.replace('select stock_quantity\n      into v_stock_before','select stock_quantity,cost_price,unit\n      into v_stock_before,v_cost_before,v_unit_before')
# Preserve receipt/item locking; all products lock in a stable order to serialize cancellation and edits.
s=s.replace('  for v_item in select value from jsonb_array_elements(p_items)', '''  perform p.id from public.products p where p.organization_id=p_organization_id
    and p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items)) order by p.id for update;
  for v_item in select value from jsonb_array_elements(p_items)''')
s=s.replace('    update public.products\n    set stock_quantity = v_stock_after,\n        cost_price', '''    insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
    values(p_organization_id,v_product_id,v_unit,v_cost_before,case when v_is_bonus then v_cost_before else v_unit_cost end,'รับเข้าสินค้า',clock_timestamp(),v_receipt_id,v_unit_before);
    update public.products
    set stock_quantity = v_stock_after,
        cost_price''',1)
idx=s.index('CREATE OR REPLACE FUNCTION public.update_inventory_receipt')
a=s[:idx];b=s[idx:]
b=b.replace('and organization_id = p_organization_id\n  for update;', 'and organization_id = p_organization_id\n    and cancelled_at is null\n  for update;',1)
b=b.replace('  -- Reverse previous stock impact', '''  perform p.id from public.products p where p.organization_id=p_organization_id and
    (p.id in (select product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id)
     or p.id in (select (value->>'productId')::uuid from jsonb_array_elements(p_items))) order by p.id for update;
  update public.product_cost_history set voided=true where receipt_id=p_receipt_id and organization_id=p_organization_id;
  for v_old_item in select distinct product_id from public.inventory_receipt_items where receipt_id=p_receipt_id and organization_id=p_organization_id
  loop
    if not exists(select 1 from jsonb_array_elements(p_items) i where (i->>'productId')::uuid=v_old_item.product_id) then
      perform public.restore_product_receipt_cost(p_organization_id,v_old_item.product_id,p_receipt_id);
    end if;
  end loop;

  -- Reverse previous stock impact''')
b=b.replace('    update public.products\n    set stock_quantity = v_stock_after,\n        cost_price', '''    insert into public.product_cost_history(organization_id,product_id,unit_label,cost_before,cost_after,changed_by_name,changed_at,receipt_id,unit_before)
    values(p_organization_id,v_product_id,v_unit,v_cost_before,case when v_is_bonus then v_cost_before else v_unit_cost end,'แก้ไขรับเข้าสินค้า',clock_timestamp(),p_receipt_id,v_unit_before);
    update public.products
    set stock_quantity = v_stock_after,
        cost_price''')
s=a+b
cancel='''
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
'''
# Keep older entry points compatible while ensuring they use the same accounting logic.
for extra in ['', ', p_receipt_url text']:
 params='p_organization_id uuid,p_created_by uuid,p_receipt_number text,p_supplier_name text,p_received_at timestamptz,p_notes text,p_items jsonb'+extra
 types='uuid,uuid,text,text,timestamptz,text,jsonb'+(',text' if extra else '')
 cancel+=f'''\ncreate or replace function public.create_inventory_receipt({params}) returns uuid language sql security invoker set search_path='' as $legacy$
select public.create_inventory_receipt(p_organization_id,p_created_by,p_receipt_number,p_supplier_name,p_received_at,p_notes,p_items,{"p_receipt_url" if extra else "null::text"},null::uuid);
$legacy$;
revoke all on function public.create_inventory_receipt({types}) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt({types}) to service_role;
'''
Path('supabase/migrations/20261127015429_cancel_stock_receipts.sql').write_text(header+s+cancel,encoding='utf-8')
