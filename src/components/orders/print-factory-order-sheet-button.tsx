"use client";

import { FileText, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState } from "react";

type PrintFactoryOrderSheetButtonProps = {
  date: string;
  endDate?: string;
  label?: string;
};

export function PrintFactoryOrderSheetButton({
  date,
  endDate,
  label = "พิมพ์ใบสั่งของ",
}: PrintFactoryOrderSheetButtonProps) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [loading, setLoading] = useState(false);
  const url = useMemo(
    () => `/orders/factory-order-sheet?date=${date}${endDate ? `&endDate=${endDate}` : ""}`,
    [date, endDate],
  );

  function handleOpen(showPrices: boolean) {
    if (loading) return;
    setLoading(true);
    dialogRef.current?.close();
    router.push(`${url}${showPrices ? "&showPrices=1" : ""}`);
  }

  return (
    <>
    <button
      type="button"
      onClick={() => dialogRef.current?.showModal()}
      disabled={loading}
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#003366]/20 bg-white px-3 py-1.5 text-[13px] font-bold text-[#003366] shadow-sm transition hover:bg-[#003366]/5 hover:shadow-md active:scale-[0.98] disabled:opacity-50 print:hidden md:gap-2 md:px-6 md:py-2.5 md:text-sm"
    >
      <FileText className="h-3.5 w-3.5 md:h-4.5 md:w-4.5" strokeWidth={2.5} />
      {loading ? "กำลังโหลด..." : label}
    </button>
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-sm rounded-3xl border-0 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-900/40 backdrop:backdrop-blur-sm print:hidden"
    >
      <div className="mb-5 flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-lg font-black text-[#003366]">เลือกรูปแบบใบสั่งของ</h2>
        <button type="button" aria-label="ปิด" onClick={() => dialogRef.current?.close()} className="rounded-full p-2 text-slate-500 hover:bg-slate-100">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="grid gap-3">
        <button type="button" disabled={loading} onClick={() => handleOpen(false)} className="rounded-2xl border border-slate-200 p-4 text-left transition hover:bg-slate-50 disabled:opacity-50">
          <span className="block text-sm font-bold">ไม่แสดงราคา (แบบเดิม)</span>
          <span className="mt-1 block text-xs text-slate-500">รายการสินค้าและจำนวนแยกตามรถ</span>
        </button>
        <button type="button" disabled={loading} onClick={() => handleOpen(true)} className="rounded-2xl border border-[#003366]/20 bg-blue-50/50 p-4 text-left transition hover:bg-blue-50 disabled:opacity-50">
          <span className="block text-sm font-bold text-[#003366]">แสดงราคา</span>
          <span className="mt-1 block text-xs text-slate-500">เพิ่มยอดเงินรายสินค้าและยอดรวม จากต้นทุนในหน้าจัดการสินค้า</span>
        </button>
      </div>
    </dialog>
    </>
  );
}
