import { requireAppRole } from "@/lib/auth/authorization";
import { getSettingsData } from "@/lib/settings/admin";
import { SettingsSuppliersPageClient } from "./settings-suppliers-client";
import { getStockDashboardData } from "@/lib/stock/admin";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const metadata = {
  title: "จัดการผู้ขาย",
};

type SettingsSuppliersPageProps = {
  searchParams: Promise<{
    create?: string;
    edit?: string;
    link?: string;
  }>;
};

export default async function SettingsSuppliersPage({
  searchParams,
}: SettingsSuppliersPageProps) {
  const session = await requireAppRole("admin");
  const data = await getSettingsData(session.organizationId);
  const params = await searchParams;
  const editingSupplier = data.suppliers.find((s) => s.id === params.edit) ?? null;
  const linkingSupplier = data.suppliers.find((s) => s.id === params.link) ?? null;
  const [catalog, links] = linkingSupplier ? await Promise.all([
    getStockDashboardData(session.organizationId, 0),
    getSupabaseAdmin().from("supplier_products").select("product_id")
      .eq("organization_id", session.organizationId).eq("supplier_id", linkingSupplier.id),
  ]) : [null, null];
  if (catalog?.setupHint || links?.error) throw new Error("โหลดสินค้าของผู้ขายไม่สำเร็จ กรุณาลองใหม่");

  return (
    <SettingsSuppliersPageClient
      initialSuppliers={data.suppliers}
      nextSupplierCode={data.nextSupplierCode}
      editingSupplier={editingSupplier}
      createParam={params.create}
      linkingSupplier={linkingSupplier}
      products={catalog?.products ?? []}
      linkedProductIds={(links?.data ?? []).map((link) => link.product_id)}
    />
  );
}
