"use client";

import { Minus, Plus } from "lucide-react";
import { getReceiptAmounts, type StockReceiptDraft } from "@/lib/stock/receipt-items";

type Props = { value: StockReceiptDraft; unit: string; onChange: (field: keyof StockReceiptDraft, value: string) => void };
const money = (value: number) => value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function StockReceiptItemFields({ value, unit, onChange }: Props) {
  const unitLabel = unit === "kg" ? "กก." : unit;
  let amounts: ReturnType<typeof getReceiptAmounts> | null = null;
  try { amounts = getReceiptAmounts(Number(value.quantity), Number(value.bonusQuantity), Number(value.unitCost)); } catch { /* Invalid drafts remain editable. */ }
  return (
    <div className="space-y-3 px-4 pb-3 text-[#111]">
      <div className="grid grid-cols-2 gap-3">
        {([{ field: "quantity", label: "จำนวนซื้อ" }, { field: "bonusQuantity", label: "แถม" }] as const).map(({ field, label }) => (
          <label key={field} className="min-w-0 text-[14px] font-semibold">
            {label} ({unitLabel})
            <span className="mt-1 flex h-9 items-center overflow-hidden rounded-md border border-slate-300 bg-white">
              <button type="button" aria-label={`ลด${label}`} onClick={() => onChange(field, String(Math.max(0, Number(value[field] || 0) - 1)))} className="flex size-9 shrink-0 items-center justify-center"><Minus size={18} /></button>
              <input type="number" inputMode="decimal" min="0" step="0.001" aria-label={label} value={value[field]} onChange={(event) => onChange(field, event.target.value)} placeholder="0" className="h-full min-w-0 flex-1 bg-white text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none text-[16px] font-bold outline-none" />
              <button type="button" aria-label={`เพิ่ม${label}`} onClick={() => onChange(field, String(Number(value[field] || 0) + 1))} className="flex size-9 shrink-0 items-center justify-center"><Plus size={18} /></button>
            </span>
          </label>
        ))}
      </div>
      <label className="flex items-center gap-3 text-[14px] font-semibold"><span className="flex-1">ราคาซื้อต่อ {unitLabel} (บาท)</span>
        <input type="number" inputMode="decimal" min="0" step="0.01" aria-label="ราคาซื้อต่อหน่วย" value={value.unitCost} onChange={(event) => onChange("unitCost", event.target.value)} className="h-9 w-[44%] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none rounded-md border border-slate-400 bg-white px-3 text-[16px] font-bold outline-none focus:border-[#003366]" />
      </label>
      {amounts ? <div className="space-y-1 border-t border-slate-200 pt-2 text-[14px]" aria-live="polite">
        <p className="font-bold">ยอดซื้อ {money(amounts.total)} บาท</p>
        <p className="font-bold">รับเข้ารวม {amounts.receivedQuantity.toLocaleString("th-TH", { maximumFractionDigits: 3 })} {unitLabel} · เฉลี่ย {money(amounts.averageCost)} บาท/{unitLabel}</p>
        <p className="text-[12px]">เฉลี่ยรวมแถม แสดงประกอบเท่านั้น</p>
      </div> : <p className="text-[14px] text-red-800">กรุณาระบุจำนวนและราคาให้ถูกต้อง</p>}
    </div>
  );
}
