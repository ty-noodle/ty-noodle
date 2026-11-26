-- Run in a transaction and ROLLBACK; only isolated suppliers are changed.
do $$
declare
  v_org uuid;
  v_other_org uuid;
  v_supplier uuid;
  v_product uuid;
  v_second uuid;
  v_failed boolean;
begin
  select organization_id, id into strict v_org, v_product
  from public.products order by created_at limit 1;
  select id into strict v_second from public.products where organization_id = v_org and id <> v_product limit 1;
  insert into public.suppliers (organization_id, supplier_code, name)
  values (v_org, 'TEST-' || gen_random_uuid()::text, 'Supplier product test') returning id into v_supplier;

  perform public.set_supplier_products(v_org, v_supplier, array[v_product, v_product, v_second]);
  if (select count(*) from public.supplier_products where supplier_id = v_supplier) <> 2 then
    raise exception 'Selection must deduplicate product ids';
  end if;
  perform public.set_supplier_products(v_org, v_supplier, array[v_product]);
  if (select count(*) from public.supplier_products where supplier_id = v_supplier) <> 1 then
    raise exception 'Deselected products were not removed';
  end if;

  v_failed := false;
  begin
    perform public.set_supplier_products(v_org, v_supplier, array[v_second, gen_random_uuid()]);
  exception when others then v_failed := true;
  end;
  if not v_failed or not exists(select 1 from public.supplier_products where supplier_id = v_supplier and product_id = v_product) then
    raise exception 'Invalid selection changed saved links';
  end if;

  v_failed := false;
  begin
    perform public.set_supplier_products(gen_random_uuid(), v_supplier, array[v_product]);
  exception when others then v_failed := true;
  end;
  if not v_failed then raise exception 'Cross-organization supplier was accepted'; end if;

  select id into v_other_org from public.organizations where id <> v_org limit 1;
  if v_other_org is not null then
    v_failed := false;
    begin
      insert into public.supplier_products (organization_id, supplier_id, product_id)
      values (v_other_org, v_supplier, v_product);
    exception when foreign_key_violation then v_failed := true;
    end;
    if not v_failed then raise exception 'Cross-organization direct insert was accepted'; end if;
  end if;

  perform public.set_supplier_products(v_org, v_supplier, '{}'::uuid[]);
  if exists(select 1 from public.supplier_products where supplier_id = v_supplier) then
    raise exception 'Empty selection did not unlink all products';
  end if;
  if has_function_privilege('anon', 'public.set_supplier_products(uuid,uuid,uuid[])', 'execute')
    or has_function_privilege('authenticated', 'public.set_supplier_products(uuid,uuid,uuid[])', 'execute') then
    raise exception 'Client roles can change supplier products';
  end if;
end;
$$;
