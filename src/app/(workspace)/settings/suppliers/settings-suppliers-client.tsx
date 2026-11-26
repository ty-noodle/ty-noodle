"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, Link2, MoreVertical, Plus, Search } from "lucide-react";
import { AppSidebarLayout } from "@/components/app-sidebar";
import { SupplierForm } from "@/components/settings/supplier-form";
import { SupplierProductsDialog } from "@/components/settings/supplier-products-dialog";
import { deleteSupplierAction } from "./actions";
import type { SettingsSupplier } from "@/lib/settings/admin";
import type { StockProductOption } from "@/lib/stock/admin";

type Props = {
  initialSuppliers: SettingsSupplier[];
  nextSupplierCode: string;
  editingSupplier: SettingsSupplier | null;
  createParam?: string;
  linkingSupplier: SettingsSupplier | null;
  products: StockProductOption[];
  linkedProductIds: string[];
};

export function SettingsSuppliersPageClient({ initialSuppliers, nextSupplierCode, editingSupplier, createParam, linkingSupplier, products, linkedProductIds }: Props) {
  const router = useRouter();
  const [isDeleting, startDeleteTransition] = useTransition();
  const [searchTerm, setSearchTerm] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const query = searchTerm.trim().toLowerCase();
  const filteredSuppliers = initialSuppliers.filter((supplier) => `${supplier.name} ${supplier.code}`.toLowerCase().includes(query));

  function handleDelete(id: string, name: string) {
    if (!confirm(`คุณต้องการลบผู้ขาย "${name}" ใช่หรือไม่?`)) return;
    startDeleteTransition(async () => {
      try {
        const result = await deleteSupplierAction(id);
        if (!result.success) setMessage(result.error ?? "ลบไม่สำเร็จ");
        else { setMenuId(null); router.refresh(); }
      } catch { setMessage("เชื่อมต่อไม่สำเร็จ กรุณาลองใหม่"); }
    });
  }

  function closeProducts() { router.replace("/settings/suppliers", { scroll: false }); }

  return (
    <AppSidebarLayout>
      <div className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-white text-[#111] lg:static lg:z-auto lg:min-h-screen" style={{ fontFamily: "var(--font-sukhumvit), sans-serif" }}>
        <header className="flex h-[50px] shrink-0 items-center gap-2 bg-[#003366] px-3 text-white lg:h-16 lg:px-8">
          <Link href="/settings" aria-label="กลับหน้าตั้งค่า" className="flex size-11 shrink-0 items-center justify-center"><ChevronLeft size={25} /></Link>
          <h1 className="min-w-0 flex-1 text-[21px] font-bold text-white lg:text-2xl">จัดการผู้ขาย</h1>
          <Link href="/settings/suppliers?create" className="flex min-h-11 items-center gap-2 px-1 text-lg font-bold"><Plus size={24} />เพิ่ม</Link>
        </header>
        <main className="w-full flex-1 overflow-y-auto px-4 pb-6 pt-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:mx-auto lg:max-w-5xl lg:px-8">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" size={22} />
            <input type="search" value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} aria-label="ค้นหาผู้ขาย" placeholder="ค้นหาชื่อโรงงาน / ผู้ขาย"
              className="h-10 w-full rounded-md border border-slate-400 bg-white pl-10 pr-3 text-base text-black outline-none placeholder:text-black focus:border-[#003366] focus:ring-1 focus:ring-[#003366]" />
          </div>
          {message && <p role="status" className="mt-3 text-sm">{message}</p>}
          <h2 className="mt-5 border-b border-slate-300 pb-3 text-lg font-bold">โรงงาน / ผู้ขาย</h2>
          <ul>
            {filteredSuppliers.map((supplier) => (
              <li key={supplier.id} className="relative flex min-h-[58px] items-center gap-2 border-b border-slate-300 py-1.5">
                <Link href={`/settings/suppliers?link=${supplier.id}`} className="flex min-h-11 min-w-0 flex-1 items-center break-words text-[17px] font-bold leading-snug">{supplier.name}</Link>
                <Link href={`/settings/suppliers?link=${supplier.id}`} aria-label={`ผูกสินค้า ${supplier.name}`} className="flex min-h-11 shrink-0 items-center gap-1.5 text-[15px] font-semibold text-[#003366]"><Link2 size={19} />ผูกสินค้า</Link>
                <button type="button" aria-label={`จัดการ ${supplier.name}`} aria-expanded={menuId === supplier.id} onClick={() => setMenuId(menuId === supplier.id ? null : supplier.id)} className="flex size-11 shrink-0 items-center justify-center"><MoreVertical size={20} /></button>
                {menuId === supplier.id && (
                  <>
                    <button type="button" aria-label="ปิดเมนู" onClick={() => setMenuId(null)} className="fixed inset-0 z-10 cursor-default" />
                    <div className="absolute right-0 top-[calc(100%-4px)] z-20 min-w-36 rounded-md border border-slate-200 bg-white p-1 shadow-lg" onKeyDown={(event) => { if (event.key === "Escape") setMenuId(null); }}>
                      <Link href={`/settings/suppliers?edit=${supplier.id}`} onClick={() => setMenuId(null)} className="flex min-h-11 items-center rounded px-3 text-sm hover:bg-slate-50">แก้ไขผู้ขาย</Link>
                      <button type="button" disabled={isDeleting} onClick={() => handleDelete(supplier.id, supplier.name)} className="flex min-h-11 w-full items-center rounded px-3 text-sm text-red-800 hover:bg-red-50 disabled:opacity-50">{isDeleting ? "กำลังลบ..." : "ลบผู้ขาย"}</button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
          {filteredSuppliers.length === 0 && <p className="py-8 text-center text-sm">{initialSuppliers.length ? "ไม่พบผู้ขายที่ค้นหา" : "ยังไม่มีผู้ขาย กดเพิ่มเพื่อเริ่มต้น"}</p>}
          <p className="mt-4 text-xs leading-relaxed">เลือก “ผูกสินค้า” เพื่อกำหนดสินค้าของแต่ละโรงงาน</p>
        </main>
      </div>
      {createParam !== undefined && <SupplierForm defaultCode={nextSupplierCode} returnHref="/settings/suppliers" />}
      {editingSupplier && <SupplierForm initialSupplier={editingSupplier} returnHref="/settings/suppliers" />}
      {linkingSupplier && <SupplierProductsDialog key={linkingSupplier.id} supplier={linkingSupplier} products={products} linkedProductIds={linkedProductIds} onClose={closeProducts} onSaved={(text) => { setMessage(text); closeProducts(); router.refresh(); }} />}
    </AppSidebarLayout>
  );
}
