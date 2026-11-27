"use client";

import { X, Camera, ChevronLeft, Edit3, Ban, Loader2 } from "lucide-react";
import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";
import { StockReceiptDocument } from "./stock-receipt-document";
import { PackingListPrintButton } from "@/app/(workspace)/orders/packing-list/preview/print-button";
import { cancelStockReceiptAction } from "@/app/(workspace)/settings/stock/actions";
import type { StockReceiptDetail } from "@/lib/stock/admin";

type Props = { detail: StockReceiptDetail; onClose: () => void; onEdit?: () => void; onCancelled?: () => void };

export function StockReceiptDetailModal({ detail, onClose, onEdit, onCancelled }: Props) {
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const cancellingRef = useRef(false);
  const [showImage, setShowImage] = useState(false);
  const captureId = useId();
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    return () => { document.body.style.overflow = previousOverflow; previousFocus?.focus(); };
  }, []);

  async function handleCancel() {
    if (cancellingRef.current || detail.cancelledAt) return;
    if (!window.confirm(`ยกเลิกรับเข้า ${detail.receiptNumber} ใช่หรือไม่?\nจำนวนซื้อและของแถมจะถูกถอนออกจากสต็อก บิลยังเก็บไว้ตรวจสอบย้อนหลัง\nหากใช้สินค้าไปแล้ว ยอดคงเหลืออาจติดลบ`)) return;
    cancellingRef.current = true;
    setIsCancelling(true);
    setCancelError("");
    try {
      const result = await cancelStockReceiptAction(detail.id);
      if (result.status !== "success") { setCancelError(result.message); return; }
      onClose();
      onCancelled?.();
    } catch { setCancelError("ยกเลิกรับเข้าไม่สำเร็จ กรุณาลองใหม่"); }
    finally { cancellingRef.current = false; setIsCancelling(false); }
  }

  return (
    <div className="fixed inset-0 z-[500] flex items-center justify-center bg-black/40 text-[14px] font-normal leading-[1.4] text-[#111] md:p-6" onKeyDown={(event) => {
      if (event.defaultPrevented || !panelRef.current?.contains(event.target as Node)) return;
      if (event.key === "Escape" && !isCancelling) { event.preventDefault(); if (showImage) setShowImage(false); else onClose(); }
      if (event.key === "Tab") {
        const scope = showImage ? panelRef.current.querySelector('[data-original-image]') : panelRef.current;
        const buttons = scope?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const first = buttons?.[0]; const last = buttons?.[buttons.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panelRef.current)) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <button type="button" tabIndex={-1} aria-label="ปิดใบรับสินค้าเข้า" disabled={isCancelling} onClick={onClose} className="absolute inset-0" />
      <section ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-busy={isCancelling} aria-labelledby={`receipt-title-${captureId}`} className="relative flex h-dvh w-full flex-col overflow-hidden bg-white outline-none md:h-[min(900px,94dvh)] md:max-w-[680px] md:rounded-lg">
        <header className="flex h-[50px] shrink-0 items-center gap-2 bg-[#003366] px-3 text-white">
          <button type="button" aria-label="กลับไปหน้าสต็อก" disabled={isCancelling} onClick={onClose} className="flex size-11 items-center justify-center"><ChevronLeft size={24} /></button>
          <h2 id={`receipt-title-${captureId}`} className="flex-1 text-center text-[22px] font-bold text-white">ใบรับสินค้าเข้า</h2>
          <button type="button" aria-label="ปิดหน้าต่าง" disabled={isCancelling} onClick={onClose} className="flex size-11 items-center justify-center"><X size={24} /></button>
        </header>
        <div inert={isCancelling} className={`grid shrink-0 gap-3 border-b border-slate-300 px-4 py-3 ${onEdit ? "grid-cols-2" : "grid-cols-1"}`}>
          {onEdit && <button type="button" disabled={isCancelling || !!detail.cancelledAt} onClick={onEdit} className="flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-400 text-[16px] font-semibold"><Edit3 size={19} />แก้ไขบิล</button>}
          <PackingListPrintButton documentTitle="ใบรับสินค้าเข้า" dateLabel={detail.receiptNumber} hidePrintButton targetSelector={`[data-receipt-export="${captureId}"]`} saveButtonClassName="flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-[#003366] px-3 text-[16px] font-bold text-white disabled:opacity-50" />
        </div>
        {cancelError && <p role="alert" className="shrink-0 bg-red-50 px-4 py-2 text-[14px] text-red-800">{cancelError}</p>}
        <div inert={isCancelling} className="min-h-0 flex-1 overflow-y-auto">
          <StockReceiptDocument detail={detail} />
          {detail.receiptUrl && <button type="button" onClick={() => setShowImage(true)} className="mx-4 mb-4 flex min-h-11 w-[calc(100%-2rem)] items-center justify-center gap-2 rounded-md border border-slate-400 text-[14px] font-semibold"><Camera size={20} />ดูรูปบิลต้นฉบับ</button>}
        </div>
        {!detail.cancelledAt && <div className="shrink-0 border-t border-slate-300 p-3 pb-[max(12px,env(safe-area-inset-bottom))]"><button type="button" disabled={isCancelling} onClick={handleCancel} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-red-700 text-[16px] font-semibold text-red-800 disabled:opacity-50">{isCancelling ? <Loader2 size={19} className="animate-spin" /> : <Ban size={19} />}{isCancelling ? "กำลังยกเลิก..." : "ยกเลิกรับเข้า"}</button></div>}
        {showImage && detail.receiptUrl && <div data-original-image role="dialog" aria-modal="true" aria-label="รูปบิลต้นฉบับ" className="absolute inset-0 z-10 flex flex-col bg-black/95 p-4" onClick={() => setShowImage(false)}>
          <button autoFocus type="button" aria-label="ปิดรูปบิลต้นฉบับ" className="ml-auto flex size-11 items-center justify-center text-white" onClick={() => setShowImage(false)}><X size={24} /></button>
          <div className="relative min-h-0 flex-1"><Image src={detail.receiptUrl} alt="รูปบิลต้นฉบับ" fill unoptimized className="object-contain" /></div>
        </div>}
      </section>
      <div aria-hidden="true" className="pointer-events-none fixed -left-[10000px] top-0">
        <div data-receipt-export={captureId} data-capture-width="480" style={{ width: 480 }}><StockReceiptDocument detail={detail} /></div>
      </div>
    </div>
  );
}
