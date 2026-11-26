"use client";

import Image from "next/image";
import { ChevronLeft, Factory, Package2, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { saveSupplierProductsAction } from "@/app/(workspace)/settings/suppliers/actions";
import type { StockProductOption } from "@/lib/stock/admin";

type Props = {
  supplier: { id: string; name: string };
  products: StockProductOption[];
  linkedProductIds: string[];
  onClose: () => void;
  onSaved: (message: string) => void;
};

export function SupplierProductsDialog({ supplier, products, linkedProductIds, onClose, onSaved }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [selected, setSelected] = useState(() => new Set(linkedProductIds));
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [error, setError] = useState("");
  const [pending, startSave] = useTransition();
  const categories = [...new Set(products.flatMap((product) => product.categoryName ? [product.categoryName] : []))];
  const normalizedQuery = query.trim().toLowerCase();
  const visible = products.filter((product) => (category === "all" || product.categoryName === category)
    && (!normalizedQuery || `${product.name} ${product.sku}`.toLowerCase().includes(normalizedQuery)));
  const allVisibleSelected = visible.length > 0 && visible.every((product) => selected.has(product.id));
  const changed = selected.size !== linkedProductIds.length || linkedProductIds.some((id) => !selected.has(id));

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  function close() {
    if (pending) return;
    if (changed && !confirm("ยังไม่ได้บันทึกการผูกสินค้า ต้องการออกโดยไม่บันทึกหรือไม่?")) return;
    onClose();
  }

  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleVisible() {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const product of visible) {
        if (allVisibleSelected) next.delete(product.id); else next.add(product.id);
      }
      return next;
    });
  }

  function save() {
    setError("");
    startSave(async () => {
      try {
        const result = await saveSupplierProductsAction(supplier.id, [...selected]);
        if (result.status === "error") setError(result.message);
        else onSaved(result.message);
      } catch {
        setError("เชื่อมต่อไม่สำเร็จ กรุณาลองบันทึกอีกครั้ง");
      }
    });
  }

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); close(); }}
      className="fixed inset-0 m-0 h-dvh max-h-dvh w-screen max-w-none border-0 bg-white p-0 text-[#111] backdrop:bg-black/40 lg:m-auto lg:h-[min(90dvh,850px)] lg:w-[620px] lg:rounded-xl"
      style={{ fontFamily: "var(--font-sukhumvit), sans-serif" }}>
      <div className="flex h-full flex-col">
        <header className="flex h-[50px] shrink-0 items-center gap-3 bg-[#003366] px-3 text-white">
          <button type="button" onClick={close} disabled={pending} aria-label="ย้อนกลับ" className="flex size-11 items-center justify-center disabled:opacity-50"><ChevronLeft size={25} /></button>
          <h2 id={titleId} className="flex-1 text-[21px] font-bold text-white">ผูกสินค้า</h2>
          <button type="button" onClick={close} disabled={pending} aria-label="ปิด" className="flex size-11 items-center justify-center disabled:opacity-50"><X size={24} /></button>
        </header>
        <div className="shrink-0 px-4">
          <div className="flex min-h-[50px] items-center gap-3 border-b border-slate-300 py-3"><Factory size={25} className="shrink-0" /><h3 className="min-w-0 break-words text-[19px] font-bold">{supplier.name}</h3></div>
          <p className="py-3 text-sm">เลือกสินค้าที่รับเข้าจากโรงงานนี้</p>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" size={21} />
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="ค้นหาสินค้า" placeholder="ค้นหาชื่อสินค้า / รหัส"
              className="h-10 w-full rounded-md border border-slate-400 bg-white pl-10 pr-3 text-base text-black outline-none placeholder:text-black focus:border-[#003366] focus:ring-1 focus:ring-[#003366]" />
          </div>
          <div className="mt-2 flex overflow-x-auto border-b border-slate-300 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="หมวดหมู่สินค้า">
            {[{ id: "all", name: "ทั้งหมด" }, ...categories.map((name) => ({ id: name, name }))].map((item) => (
              <button key={item.id} type="button" onClick={() => setCategory(item.id)} aria-pressed={category === item.id}
                className={`relative min-h-12 shrink-0 whitespace-nowrap px-3 text-[15px] ${category === item.id ? "font-bold after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full after:bg-[#003366]" : "font-medium"}`}>{item.name}</button>
            ))}
          </div>
          <div className="flex min-h-12 items-center justify-between gap-2"><h3 className="text-base font-bold">สินค้าทั้งหมด</h3><button type="button" onClick={toggleVisible} disabled={pending || visible.length === 0} className="min-h-11 text-sm disabled:opacity-50">{allVisibleSelected ? "ยกเลิกเลือกทั้งหมด" : "เลือกทั้งหมด"}</button></div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <fieldset disabled={pending} className="m-0 min-w-0 border-0 p-0">
            <legend className="sr-only">เลือกสินค้าที่ผูกกับผู้ขาย</legend>
            {visible.map((product) => (
              <label key={product.id} className={`flex min-h-[64px] cursor-pointer items-center gap-3 border-b border-slate-300 px-4 py-2 ${selected.has(product.id) ? "bg-[#eaf4ff]" : "bg-white"}`}>
                <input type="checkbox" checked={selected.has(product.id)} onChange={() => toggle(product.id)} aria-label={product.name} className="size-5 shrink-0 accent-[#003366]" />
                <span className="relative flex size-12 shrink-0 items-center justify-center">
                  {product.imageUrl ? <Image src={product.imageUrl} alt="" fill sizes="48px" className="object-contain" /> : <Package2 size={28} />}
                </span>
                <span className="min-w-0 flex-1"><span className="block break-words text-base font-bold leading-snug">{product.name}</span><span className="mt-0.5 block text-[13px]">{product.sku} · หน่วย: {product.unit}</span></span>
              </label>
            ))}
          </fieldset>
          {visible.length === 0 && <p className="px-4 py-8 text-center text-sm">{products.length ? "ไม่พบสินค้าที่ค้นหา" : "ยังไม่มีสินค้าในระบบ"}</p>}
        </div>
        {error && <p role="alert" className="shrink-0 border-t border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">{error}</p>}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-300 bg-white px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          <p aria-live="polite" className="text-base font-bold">เลือกแล้ว {selected.size} รายการ</p>
          <button type="button" onClick={save} disabled={pending} className="min-h-11 min-w-28 rounded-md bg-[#003366] px-6 text-base font-bold text-white disabled:opacity-50">{pending ? "กำลังบันทึก..." : "บันทึก"}</button>
        </footer>
      </div>
    </dialog>
  );
}
