import Image from "next/image";
import type { StockReceiptDetail } from "@/lib/stock/admin";
import { fmtDateTimeTH } from "@/lib/utils/date";

export function StockReceiptDocument({ detail }: { detail: StockReceiptDetail }) {
  const summaries = new Map<string, { name: string; unit: string; quantity: number; total: number }>();
  for (const item of detail.items) {
    const key = JSON.stringify([item.productId, item.unit]);
    const summary = summaries.get(key) ?? { name: item.productName, unit: item.unit, quantity: 0, total: 0 };
    summary.quantity = Math.round((summary.quantity + item.quantityReceived) * 1000) / 1000;
    summary.total = Math.round((summary.total + item.lineTotal) * 100) / 100;
    summaries.set(key, summary);
  }
  const unitLabel = (unit: string) => unit === "kg" ? "กก." : unit;
  const money = (value: number) => value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <div className="bg-white px-4 py-5 text-[16px] font-normal leading-[1.5] text-black" style={{ fontFamily: "var(--font-sukhumvit), sans-serif" }}>
      {detail.cancelledAt && <p className="mb-3 border border-red-700 px-3 py-2 text-center text-[16px] font-bold text-red-800">ยกเลิกแล้ว · ไม่นำไปรวมสต็อกและยอดรับเข้า</p>}
      <div className="mb-2 flex justify-end"><Image src="/ty-noodles-logo.png" alt="T&Y Noodle" width={56} height={56} loading="eager" className="object-contain" /></div>
      <div className="mb-4 text-center">
        <p className="text-[16px]">T&Y Noodle - ใบรับสินค้าเข้า</p>
        <p className="mt-0.5 text-[18px] font-bold">เลขที่ออเดอร์: {detail.receiptNumber}</p>
        <p className="mt-1 text-[16px]">{fmtDateTimeTH(detail.receivedAt)}</p>
      </div>
      <div className="mb-4 h-[2px] bg-black" />
      <p className="mb-3 text-[16px]"><strong>ผู้จำหน่าย:</strong> {detail.supplierName}</p>
      <table className="w-full table-fixed border-collapse text-[16px]">
        <thead><tr className="border-b border-[#ccc]">
          <th className="py-2 text-left">สินค้า</th><th className="w-[64px] py-2 text-center">จำนวน</th><th className="w-[48px] py-2 text-center">หน่วย</th><th className="w-[100px] py-2 text-right">รวม (บาท)</th>
        </tr></thead>
        <tbody>{detail.items.map((item, index) => <tr key={index} className="border-b border-[#ccc]">
          <td className="break-words py-3 pr-2 text-[16px]">{item.productName}{item.isBonus ? " (แถม)" : ""}</td>
          <td className="py-3 text-center">{item.quantityReceived.toLocaleString("th-TH", { maximumFractionDigits: 3 })}</td>
          <td className="py-3 text-center">{unitLabel(item.unit)}</td><td className="py-3 text-right font-bold">{money(item.lineTotal)}</td>
        </tr>)}</tbody>
      </table>
      <div className="mt-4 flex items-center justify-between gap-3 text-[18px] font-bold"><span>ยอดรวมทั้งหมด</span><span className="text-[18px]">{money(detail.totalAmount)} บาท</span></div>
      <div className="mt-4 space-y-2 text-[14px]">
        {Array.from(summaries.entries()).map(([key, summary]) => <div key={key}>
          {summaries.size > 1 && <p className="font-bold">{summary.name}</p>}
          <p>จำนวนรับเข้ารวม {summary.quantity.toLocaleString("th-TH", { maximumFractionDigits: 3 })} {unitLabel(summary.unit)}</p>
          <p>ต้นทุนเฉลี่ยรวมแถม {money(summary.quantity > 0 ? summary.total / summary.quantity : 0)} บาท/{unitLabel(summary.unit)} (แสดงประกอบ)</p>
        </div>)}
      </div>
      {detail.notes && <p className="mt-4 whitespace-pre-wrap text-[16px]">หมายเหตุ: {detail.notes}</p>}
      <p className="pb-4 pt-8 text-center text-[18px] font-bold">เส้นรังนก T&Y Noodle</p>
    </div>
  );
}
