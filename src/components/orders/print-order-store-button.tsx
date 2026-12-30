"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, LayoutList, Search, Truck, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { buildOrderPrintUrl, type OrderPrintDocument, type OrderPrintStore } from "@/lib/orders/print-selection";

type Props = {
  document: OrderPrintDocument;
  date: string;
  endDate?: string;
  stores: OrderPrintStore[];
  label?: string;
  layout?: "standard" | "transposed";
};

const titles = { packing: "ใบจัดของ", vehicle: "ใบสรุปตามรถ", factory: "ใบสั่งโรงงาน" };

function StorePrintDialog({ document, date, endDate, stores, layout: initialLayout, onClose }: Props & { onClose: () => void }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(() => new Set(stores.map((store) => store.id)));
  const [query, setQuery] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [layout, setLayout] = useState(initialLayout ?? "standard");
  const [showPrices, setShowPrices] = useState(false);
  const [loading, setLoading] = useState(false);
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const vehicles = useMemo(() => [...new Set(stores.flatMap((store) => store.vehicleNames))], [stores]);
  const visible = stores.filter((store) => (!vehicle || store.vehicleNames.includes(vehicle)) && `${store.code} ${store.name}`.toLocaleLowerCase("th").includes(query.trim().toLocaleLowerCase("th")));

  function selectVisible() {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const store of visible) next.add(store.id);
      return next;
    });
  }

  return createPortal(
    <dialog ref={dialogRef} onCancel={onClose} onClose={onClose} aria-label={`เลือกร้านก่อนพิมพ์${titles[document]}`} className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_1rem)] max-w-xl overflow-hidden rounded-2xl border-0 bg-white p-0 text-slate-950 shadow-2xl backdrop:bg-slate-950/50">
      <div className="flex max-h-[90dvh] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-4">
          <div><h2 className="text-lg font-bold">เลือกร้านก่อนพิมพ์{titles[document]}</h2><p className="mt-1 text-xs text-slate-600">{date}{endDate && endDate !== date ? ` – ${endDate}` : ""} · รวมเฉพาะร้านที่เลือกตลอดช่วงวันที่</p></div>
          <button type="button" onClick={onClose} aria-label="ปิดเลือกร้านก่อนพิมพ์" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100"><X className="h-5 w-5" /></button>
        </header>
        <div className="shrink-0 space-y-3 border-b border-slate-200 p-4">
          <label className="flex items-center gap-2 rounded-xl border border-slate-300 px-3"><Search className="h-4 w-4 shrink-0" /><input type="search" aria-label="ค้นหาร้านก่อนพิมพ์" placeholder="ค้นหารหัสหรือชื่อร้าน" value={query} onChange={(event) => setQuery(event.target.value)} className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none" /></label>
          {vehicles.length > 0 && <label className="flex items-center gap-2 text-sm">รถจัดส่ง<select aria-label="กรองร้านตามรถ" value={vehicle} onChange={(event) => setVehicle(event.target.value)} className="h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2"><option value="">ทุกรถ</option>{vehicles.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>}
          <div className="flex items-center justify-between gap-2 text-xs font-semibold"><button type="button" onClick={selectVisible} className="min-h-9 rounded-lg px-2 text-[#003366]">เลือกทั้งหมดที่แสดง</button><button type="button" onClick={() => setSelected(new Set())} className="min-h-9 rounded-lg px-2 text-slate-600">ล้างที่เลือกทั้งหมด</button></div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {visible.map((store) => <label key={store.id} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-3 hover:bg-slate-50"><input type="checkbox" aria-label={`เลือก ${store.code} ${store.name}`} checked={selected.has(store.id)} onChange={() => setSelected((previous) => { const next = new Set(previous); if (next.has(store.id)) next.delete(store.id); else next.add(store.id); return next; })} className="h-5 w-5 shrink-0 accent-[#003366]" /><span className="min-w-0"><span className="block text-sm font-bold">{store.code} · {store.name}</span><span className="mt-0.5 block text-xs text-slate-600">{store.vehicleNames.join(", ") || "ยังไม่กำหนดรถ"}</span></span></label>)}
          {!visible.length && <p className="py-8 text-center text-sm text-slate-500">ไม่พบร้านค้า</p>}
        </div>
        <footer className="shrink-0 space-y-3 border-t border-slate-200 bg-white p-4">
          {document === "packing" && <fieldset className="flex flex-wrap gap-4 text-sm"><legend className="mb-2 text-xs font-semibold text-slate-600">รูปแบบตาราง</legend>{(["standard", "transposed"] as const).map((value) => <label key={value} className="flex min-h-9 items-center gap-2"><input type="radio" name="packing-layout" checked={layout === value} onChange={() => setLayout(value)} />{value === "standard" ? "ตารางมาตรฐาน" : "สลับตาราง"}</label>)}</fieldset>}
          {document === "factory" && <label className="flex min-h-10 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={showPrices} onChange={(event) => setShowPrices(event.target.checked)} className="h-5 w-5 accent-[#003366]" />แสดงราคาและยอดรวม</label>}
          <div className="flex items-center justify-between gap-3"><span className="text-sm font-semibold">เลือก {selected.size} / {stores.length} ร้าน</span><button type="button" disabled={loading || selected.size === 0} onClick={() => { if (loading || !selected.size) return; setLoading(true); router.push(buildOrderPrintUrl({ document, date, endDate, customerIds: stores.filter((store) => selected.has(store.id)).map((store) => store.id), layout, showPrices })); }} className="min-h-11 rounded-xl bg-[#003366] px-5 text-sm font-bold text-white disabled:opacity-40">{loading ? "กำลังเปิด…" : "เปิดเอกสารที่เลือก"}</button></div>
        </footer>
      </div>
    </dialog>, globalThis.document.body,
  );
}

export function PrintOrderStoreButton(props: Props) {
  const [open, setOpen] = useState(false);
  const Icon = props.document === "vehicle" ? Truck : props.document === "packing" ? LayoutList : FileText;
  return <>
    <button type="button" disabled={!props.stores.length} onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#003366]/20 bg-white px-3 py-1.5 text-[13px] font-bold text-[#003366] shadow-sm transition hover:bg-[#003366]/5 disabled:opacity-40 print:hidden md:gap-2 md:px-6 md:py-2.5 md:text-sm"><Icon className="h-4 w-4" />{props.label ?? `พิมพ์${titles[props.document]}`}</button>
    {open && <StorePrintDialog {...props} onClose={() => setOpen(false)} />}
  </>;
}
