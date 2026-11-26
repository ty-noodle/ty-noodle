alter table public.suppliers add constraint suppliers_id_org_unique unique (id, organization_id);
alter table public.products add constraint products_id_org_unique unique (id, organization_id);

create table public.supplier_products (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  supplier_id uuid not null,
  product_id uuid not null,
  primary key (organization_id, supplier_id, product_id),
  foreign key (supplier_id, organization_id) references public.suppliers(id, organization_id) on delete cascade,
  foreign key (product_id, organization_id) references public.products(id, organization_id) on delete cascade
);
create index supplier_products_product_idx on public.supplier_products (product_id, organization_id);
alter table public.supplier_products enable row level security;
alter table public.supplier_products force row level security;
revoke all on public.supplier_products from public, anon, authenticated;
grant all on public.supplier_products to service_role;

create function public.set_supplier_products(p_organization_id uuid, p_supplier_id uuid, p_product_ids uuid[])
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Serialize replacement saves for the same supplier.
  perform 1 from public.suppliers
  where id = p_supplier_id and organization_id = p_organization_id and is_active
  for update;
  if not found then raise exception 'Supplier not found'; end if;
  if p_product_ids is null or exists (
    select 1 from unnest(p_product_ids) selected(id)
    where not exists (select 1 from public.products p where p.id = selected.id and p.organization_id = p_organization_id)
  ) then
    raise exception 'Invalid product selection';
  end if;

  delete from public.supplier_products
  where organization_id = p_organization_id and supplier_id = p_supplier_id
    and not (product_id = any(p_product_ids));

  insert into public.supplier_products (organization_id, supplier_id, product_id)
  select p_organization_id, p_supplier_id, id from unnest(p_product_ids) selected(id)
  on conflict do nothing;
end;
$$;
revoke all on function public.set_supplier_products(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.set_supplier_products(uuid, uuid, uuid[]) to service_role;
