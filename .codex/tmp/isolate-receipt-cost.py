from pathlib import Path
s=Path('supabase/migrations/20261127015429_cancel_stock_receipts.sql').read_text(encoding='utf-8')
a=s.index('CREATE OR REPLACE FUNCTION public.create_inventory_receipt');b=s.index('CREATE OR REPLACE FUNCTION public.update_inventory_receipt',a)
create=s[a:b]
s=Path('supabase/migrations/20261127020805_fix_receipt_cancellation_legacy_units.sql').read_text(encoding='utf-8')
a=s.index('CREATE OR REPLACE FUNCTION public.update_inventory_receipt');b=s.index('-- Preserve the seven-argument',a)
rest=s[a:b]
def strip_cost_writes(s):
 start=s.index('    -- Preserve a current price/unit')
 end=s.index('    update public.products',start)
 s=s[:start]+s[end:]
 s=s.replace('        cost_price = case when v_is_bonus then cost_price else v_unit_cost end,\n','').replace('        unit = v_unit\n','        updated_at = now()\n').replace('        unit = v_unit,\n','')
 s=s.replace('  v_cost_before numeric(12,2);\n  v_unit_before text;\n','')
 s=s.replace('select stock_quantity,cost_price,unit into v_stock_before,v_cost_before,v_unit_before','select stock_quantity into v_stock_before').replace('select stock_quantity,cost_price,unit\n      into v_stock_before,v_cost_before,v_unit_before','select stock_quantity\n      into v_stock_before')
 return s
create=strip_cost_writes(create)
rest=strip_cost_writes(rest)
a=rest.index('  update public.product_cost_history set voided=true')
b=rest.index('  if exists(select 1 from public.inventory_receipt_items',a)
rest=rest[:a]+rest[b:]
rest=rest.replace('    perform public.restore_product_receipt_cost(p_organization_id,item.product_id,p_receipt_id);\n','')
rest=rest.replace("if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then\n    raise exception 'Receipt must include at least one item';", "if p_items is null or jsonb_typeof(p_items) <> 'array' then\n    raise exception 'Receipt items must be an array';",1)
# Validate zero rows too, then omit them. The new receipt path still requires positive quantities.
rest=rest.replace('if v_quantity <= 0 or v_unit_cost < 0', 'if v_quantity < 0 or v_unit_cost < 0',1)
needle="    if v_is_bonus and v_unit_cost <> 0 then\n      raise exception 'Bonus items must have zero unit cost';\n    end if;"
assert needle in rest
rest=rest.replace(needle,needle+'\n    if v_quantity = 0 then continue; end if;',1)
header='''-- Receipt prices belong only to the bill. Never update product cost, unit or cost history.
-- Existing master prices are deliberately retained as currently configured.
'''
footer='''
-- Retain a harmless compatibility entry point; cancellation no longer restores master cost.
create or replace function public.restore_product_receipt_cost(p_organization_id uuid,p_product_id uuid,p_changed_receipt_id uuid)
returns void language plpgsql security invoker set search_path='' as $noop$
begin
  return;
end;
$noop$;
revoke all on function public.restore_product_receipt_cost(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.restore_product_receipt_cost(uuid,uuid,uuid) to service_role;
revoke all on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.create_inventory_receipt(uuid,uuid,text,text,timestamptz,text,jsonb,text,uuid) to service_role;
revoke all on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.update_inventory_receipt(uuid,uuid,timestamptz,uuid,text,text,jsonb,uuid) to service_role;
revoke all on function public.cancel_inventory_receipt(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_inventory_receipt(uuid,uuid,uuid) to service_role;
'''
# Hide obsolete receipt-generated cost events, without changing real manual prices/history.
footer+='''\nupdate public.product_cost_history set voided=true where receipt_id is not null or changed_by_name='ต้นทุนก่อนรับเข้า';
'''
Path('supabase/migrations/20261127122824_isolate_receipt_prices_allow_zero_items.sql').write_text(header+create+rest+footer,encoding='utf-8')
p=Path('src/app/(workspace)/settings/stock/actions.ts');s=p.read_text(encoding='utf-8');s=s.replace('    if (isBonus && quantityReceived === 0) { itemIndex++; continue; }\n','');s=s.replace('|| !isStockReceiptItem({ productId, quantityReceived, unit, unitCost, isBonus })) {','|| !isStockReceiptItem({ productId, quantityReceived: quantityReceived === 0 ? 1 : quantityReceived, unit, unitCost, isBonus })) {');s=s.replace('message: "Please enter valid item values. Quantity must be greater than 0 and cost cannot be negative.",','message: "กรุณาระบุจำนวนตั้งแต่ 0 ขึ้นไป และราคาต้องไม่ติดลบ",');s=s.replace('    items.push({ productId, quantityReceived, unit, unitCost, isBonus });','    if (quantityReceived > 0) items.push({ productId, quantityReceived, unit, unitCost, isBonus });');s=s.replace('''  if (items.length === 0) {
    return {
      status: "error",
      message: "At least one item is required.",
      fieldErrors: { items: "No items found." },
    };
  }
''','''  if (itemIndex === 0 && !formData.has("emptyReceipt")) {
    return { status: "error", message: "ไม่พบรายการสินค้า กรุณาเปิดบิลอีกครั้ง", fieldErrors: {} };
  }
''');p.write_text(s,encoding='utf-8')
p=Path('src/components/settings/stock-receipt-edit-modal.tsx');s=p.read_text(encoding='utf-8');s=s.replace('    formData.set("supplierId", supplierId);','    if (receipt.items.length === 0) formData.set("emptyReceipt", "1");\n    formData.set("supplierId", supplierId);');s=s.replace('onClick={() => updateQuantity(item.id, (item.quantityReceived - 1).toString())}','aria-label={`ลดจำนวน ${item.productName}${item.isBonus ? " (แถม)" : ""}`}\n                        onClick={() => updateQuantity(item.id, Math.max(0, item.quantityReceived - 1).toString())}');s=s.replace('step="0.01"\n                          min="0"','step="0.001"\n                          aria-label={`จำนวน ${item.productName}${item.isBonus ? " (แถม)" : ""}`}\n                          min="0"');s=s.replace('              {editableItems.map((item) => (','              <p className="text-sm text-black">ใส่จำนวน 0 เพื่อนำรายการนั้นออกจากบิลเมื่อบันทึก</p>\n              {editableItems.map((item) => (');p.write_text(s,encoding='utf-8')
