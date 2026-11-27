"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { Calendar, Camera, Check, ChevronLeft, ChevronRight, Factory, ImagePlus, Loader2, Package2, Search, Trash2, X } from "lucide-react";
import {
  useActionState,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  startTransition,
  useRef,
} from "react";
import { getStockReceiptDetailAction, receiveStockAction } from "@/app/(workspace)/settings/stock/actions";
import type { ReceiveStockActionState } from "@/app/(workspace)/settings/stock/actions";
import type { StockProductOption, StockSupplierOption, StockReceiptDetail } from "@/lib/stock/admin";
import { buildStockReceiptItems, getReceiptAmounts, type StockReceiptDraft } from "@/lib/stock/receipt-items";
import { StockReceiptItemFields } from "@/components/settings/stock-receipt-item-fields";
import { StockReceiptDetailModal } from "@/components/settings/stock-receipt-detail-modal";
import { ThaiDatePicker } from "@/components/ui/thai-date-picker";

type StockReceiveFormProps = {
  products: StockProductOption[];
  suppliers: StockSupplierOption[];
  returnHref: string;
  onClose?: () => void;
};

const initialReceiveStockState: ReceiveStockActionState = {
  fieldErrors: {},
  message: "",
  status: "idle",
};

export function StockReceiveForm(props: StockReceiveFormProps) {
  const [savedReceipt, setSavedReceipt] = useState<StockReceiptDetail | null>(null);
  const router = useRouter();

  if (savedReceipt) {
    return <StockReceiptDetailModal detail={savedReceipt} onClose={() => {
      if (props.onClose) props.onClose();
      else router.replace(props.returnHref);
      router.refresh();
    }} />;
  }

  return <StockReceiveDraftForm {...props} onSaved={setSavedReceipt} />;
}

function StockReceiveDraftForm({
  products,
  suppliers,
  returnHref,
  onClose,
  onSaved,
}: StockReceiveFormProps & { onSaved: (receipt: StockReceiptDetail) => void }) {
  const router = useRouter();
  const [actionState, formAction, isPending] = useActionState(
    receiveStockAction,
    initialReceiveStockState,
  );

  // Flow: 1: Info (Supplier/Date), 2: Products (Search/Select), 3: Photo & Submit
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selections, setSelections] = useState<Record<string, StockReceiptDraft>>({});
  const [supplierId, setSupplierId] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [receiveDate, setReceiveDate] = useState(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()));
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [receiptImage, setReceiptImage] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [isSupplierDrawerOpen, setIsSupplierDrawerOpen] = useState(false);
  const [draftSupplierId, setDraftSupplierId] = useState("");
  const [supplierQuery, setSupplierQuery] = useState("");
  const [notes, setNotes] = useState("");
  const panelRef = useRef<HTMLElement>(null);
  const supplierSearchRef = useRef<HTMLInputElement>(null);
  const supplierButtonRef = useRef<HTMLButtonElement>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isOpeningReceipt, setIsOpeningReceipt] = useState(false);
  const openingReceiptRef = useRef(false);
  
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const deferredQuery = useDeferredValue(searchQuery);
  const supplierProducts = useMemo(() => {
    const ids = new Set(suppliers.find((supplier) => supplier.id === supplierId)?.productIds ?? []);
    return products.filter((product) => product.isActive && ids.has(product.id));
  }, [products, suppliers, supplierId]);

  const categories = useMemo(() => {
    const cats = new Set<string>();
    supplierProducts.forEach(p => {
      if (p.categoryName) cats.add(p.categoryName);
    });
    return Array.from(cats).sort();
  }, [supplierProducts]);

  const filteredProducts = useMemo(() => {
    let result = supplierProducts;
    
    // Category Filter
    if (selectedCategory !== "all") {
      result = result.filter(p => p.categoryName === selectedCategory);
    }
    
    // Search Query
    const q = deferredQuery.trim().toLowerCase();
    if (q) {
      result = result.filter((p) => 
        p.name.toLowerCase().includes(q) || 
        p.sku.toLowerCase().includes(q)
      );
    }
    
    return result;
  }, [deferredQuery, supplierProducts, selectedCategory]);

  const toggleProduct = (productId: string) => {
    setSelections(prev => {
      if (prev[productId]) {
        const next = { ...prev };
        delete next[productId];
        return next;
      }
      const product = products.find((item) => item.id === productId);
      return { ...prev, [productId]: { quantity: "", bonusQuantity: "", unitCost: (product?.costPrice ?? 0).toFixed(2) } };
    });
  };

  const updateDraft = (productId: string, field: keyof StockReceiptDraft, value: string) => {
    setSelections((previous) => ({ ...previous, [productId]: { ...previous[productId], [field]: value } }));
  };

  const selectedCount = Object.keys(selections).length;

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setReceiptImage(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setImagePreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const [isClosing, setIsClosing] = useState(false);

  const showAlert = (message: string) => {
    setValidationError(message);
    setTimeout(() => setValidationError(null), 3000);
  };
  const displayErrorMessage =
    validationError ?? (actionState.status === "error" ? actionState.message : null);

  async function openSavedReceipt(receiptId: string | undefined, message: string) {
    if (openingReceiptRef.current) return;
    setValidationError(null);
    setSuccessMessage(message);
    setIsClosing(true);
    if (!receiptId) {
      setValidationError("บันทึกรับเข้าแล้ว แต่ไม่พบเลขรายการสำหรับเปิดบิล กรุณาเปิดจากประวัติรับเข้า");
      return;
    }
    openingReceiptRef.current = true;
    setIsOpeningReceipt(true);
    try {
      const receipt = await getStockReceiptDetailAction(receiptId);
      if (!receipt) throw new Error("Receipt unavailable");
      onSaved(receipt);
    } catch {
      setValidationError("บันทึกรับเข้าแล้ว แต่เปิดใบรับเข้าไม่สำเร็จ กรุณาลองเปิดอีกครั้ง");
    } finally {
      openingReceiptRef.current = false;
      setIsOpeningReceipt(false);
    }
  }

  const handleSuccess = useEffectEvent(openSavedReceipt);

  useEffect(() => {
    if (actionState.status === "success") {
      void handleSuccess(actionState.receiptId, actionState.message || "บันทึกรับสินค้าเรียบร้อยแล้ว");
    }
  }, [actionState.message, actionState.receiptId, actionState.status]);

  const handleClose = () => {
    if (isPending) return;
    setIsClosing(true);
    setTimeout(() => {
      if (onClose) onClose();
      else router.replace(returnHref);
      if (actionState.status === "success") router.refresh();
    }, 400);
  };

  const onSubmit = () => {
    if (isPending || isClosing) return;
    setValidationError(null);
    setSuccessMessage(null);

    const formData = new FormData();
    formData.append("supplierId", supplierId);
    formData.append("supplierName", supplierName);
    formData.append("receivedAt", receiveDate);
    formData.append("notes", notes);
    
    if (receiptImage) {
      formData.append("receiptImage", receiptImage);
    }

    let items;
    try { items = buildStockReceiptItems(supplierProducts, selections); }
    catch (error) { showAlert(error instanceof Error ? error.message : "ข้อมูลสินค้าไม่ถูกต้อง"); return; }

    formData.append("itemsJson", JSON.stringify(items));
    
    startTransition(() => {
      formAction(formData);
    });
  };

  const nextStep = () => {
    if (step === 1) {
      if (!supplierId) {
        openSupplierDrawer();
        return;
      }
      setStep(2);
      return;
    }

    if (step === 2) {
      if (selectedCount === 0) {
        showAlert("กรุณาเลือกสินค้าอย่างน้อย 1 รายการ");
        return;
      }

      try { buildStockReceiptItems(supplierProducts, selections); }
      catch (error) { showAlert(error instanceof Error ? error.message : "ข้อมูลสินค้าไม่ถูกต้อง"); return; }

      setStep(3);
    }
  };

  const openSupplierDrawer = () => {
    setDraftSupplierId(supplierId);
    setSupplierQuery("");
    setIsSupplierDrawerOpen(true);
  };

  const selectedProducts = supplierProducts.filter((product) => selections[product.id]);
  const amounts = selectedProducts.map((product) => {
    const draft = selections[product.id];
    try { return getReceiptAmounts(Number(draft.quantity), Number(draft.bonusQuantity), Number(draft.unitCost)); }
    catch { return null; }
  });
  const total = Math.round(amounts.reduce((sum, amount) => sum + (amount?.total ?? 0), 0) * 100) / 100;
  const money = (value: number) => value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const quantity = (value: number) => value.toLocaleString("th-TH", { maximumFractionDigits: 3 });
  const unitLabel = (unit: string) => unit === "kg" ? "กก." : unit;
  const dateLabel = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" }).format(new Date(`${receiveDate}T00:00:00+07:00`));
  const primaryClass = "flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#003366] px-4 text-[16px] font-bold text-white disabled:opacity-50";

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    return () => { document.body.style.overflow = previousOverflow; previousFocus?.focus(); };
  }, []);

  useEffect(() => {
    if (isSupplierDrawerOpen) supplierSearchRef.current?.focus();
    else supplierButtonRef.current?.focus();
  }, [isSupplierDrawerOpen]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || (event.target instanceof Node && !panelRef.current?.contains(event.target) && !isSupplierDrawerOpen)) return;
    if (event.key === "Escape" && panelRef.current?.querySelector('[aria-controls="receive-date-dialog"][aria-expanded="true"]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (isSupplierDrawerOpen) setIsSupplierDrawerOpen(false);
      else handleClose();
    }
    if (event.key === "Tab") {
      const scope = isSupplierDrawerOpen ? document.getElementById("receipt-supplier-picker") : panelRef.current;
      const controls = Array.from(scope?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), [tabindex="0"]') ?? []);
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === scope)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === scope)) { event.preventDefault(); first?.focus(); }
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 text-[14px] font-normal leading-[1.4] text-[#111] md:items-center md:p-6" onKeyDown={handleKeyDown}>
      <button type="button" aria-label="ปิดรับสินค้าเข้าคลัง" tabIndex={-1} className="absolute inset-0" onClick={handleClose} disabled={isPending} />
      <section ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="stock-receive-title" aria-busy={isPending || isOpeningReceipt} inert={isSupplierDrawerOpen} className={`relative flex w-full flex-col overflow-hidden bg-white outline-none md:max-w-[720px] md:rounded-lg ${step === 1 ? "max-h-[90dvh] rounded-t-xl" : "h-dvh md:h-[min(900px,94dvh)]"} ${isClosing ? "opacity-70" : ""}`}>
        <header className="flex h-[50px] shrink-0 items-center gap-2 bg-[#003366] px-3 text-white">
          {step > 1 && <button type="button" aria-label="ย้อนกลับ" disabled={isPending || actionState.status === "success"} onClick={() => setStep(step === 3 ? 2 : 1)} className="flex size-11 shrink-0 items-center justify-center"><ChevronLeft size={24} /></button>}
          <h2 id="stock-receive-title" className="flex-1 text-[22px] font-bold text-white">รับสินค้าเข้าคลัง</h2>
          <button type="button" aria-label="ปิดหน้าต่าง" onClick={handleClose} disabled={isPending} className="flex size-11 shrink-0 items-center justify-center"><X size={25} /></button>
        </header>
        <nav aria-label="ขั้นตอนรับเข้า" className="mx-4 flex h-11 shrink-0 items-center justify-center gap-5 border-b border-slate-300 text-[16px]">
          {["ข้อมูล", "เลือกสินค้า", "ตรวจสอบ"].map((label, index) => <span key={label} className="contents">{index > 0 && <span aria-hidden="true">/</span>}<span aria-current={step === index + 1 ? "step" : undefined} className={step === index + 1 ? "font-bold" : ""}>{label}</span></span>)}
        </nav>
        {(displayErrorMessage || successMessage) && <p role={displayErrorMessage ? "alert" : "status"} className={`shrink-0 px-4 py-2 text-[14px] ${displayErrorMessage ? "bg-red-50 text-red-800" : "bg-green-50 text-green-900"}`}>{displayErrorMessage || successMessage}</p>}

        {step === 1 && <div className="space-y-3 overflow-y-auto px-4 py-4">
          <div className="space-y-1 text-[14px] font-semibold"><p id="receive-date-label">วันที่รับเข้า</p><div aria-labelledby="receive-date-label" className="[&_button]:min-h-11 [&_button]:rounded-md [&_button]:shadow-none [&_span]:text-[#111]"><ThaiDatePicker id="receive-date" name="receive-date" value={receiveDate} onChange={setReceiveDate} compact matchFieldHeight /></div></div>
          <div className="space-y-1 text-[14px] font-semibold"><p id="receive-supplier-label">โรงงาน / ผู้จำหน่าย</p><button ref={supplierButtonRef} type="button" aria-labelledby="receive-supplier-label receive-supplier-value" onClick={openSupplierDrawer} className="flex min-h-11 w-full items-center gap-2 rounded-md border border-slate-300 px-3 text-left text-[16px]"><span id="receive-supplier-value" className="flex-1 truncate">{supplierName || "เลือกโรงงาน / ผู้จำหน่าย"}</span><ChevronRight size={20} /></button></div>
        </div>}

        {step === 2 && <>
          <div className="shrink-0 px-4">
            <div className="flex min-h-11 items-center gap-2 border-b border-slate-300 text-[14px]"><Calendar size={18} className="shrink-0" /><p className="min-w-0 flex-1 truncate font-semibold">{dateLabel} · {supplierName}</p><button type="button" onClick={() => setStep(1)} className="min-h-11 shrink-0 underline underline-offset-4">แก้ไข</button></div>
            <label className="my-3 flex h-10 items-center gap-2 rounded-md border border-slate-400 px-3"><Search size={20} className="shrink-0" /><input aria-label="ค้นหาสินค้า" placeholder="ค้นหาชื่อสินค้า / รหัส" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[#111]" /></label>
            <div role="tablist" aria-label="หมวดหมู่สินค้า" className="flex overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-slate-300">
              {[{ id: "all", name: "ทั้งหมด" }, ...categories.map((name) => ({ id: name, name }))].map((category) => <button key={category.id} type="button" role="tab" aria-selected={selectedCategory === category.id} onClick={() => setSelectedCategory(category.id)} className={`min-h-11 shrink-0 border-b-[3px] px-3 text-[16px] ${selectedCategory === category.id ? "border-[#003366] font-bold" : "border-transparent"}`}>{category.name}</button>)}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {filteredProducts.map((product) => <div key={product.id} className={selections[product.id] ? "bg-[#eaf4ff]" : "mx-4 border-b border-slate-300"}>
              <label className={`flex min-h-[62px] cursor-pointer items-center gap-3 py-2 ${selections[product.id] ? "px-4" : ""}`}>
                <input type="checkbox" aria-label={`เลือก ${product.name}`} checked={!!selections[product.id]} onChange={() => toggleProduct(product.id)} className="size-5 shrink-0 accent-[#003366]" />
                {product.imageUrl ? <Image src={product.imageUrl} alt="" width={44} height={48} className="h-12 w-11 shrink-0 object-contain" /> : <Package2 size={40} className="shrink-0" />}
                <span className="min-w-0"><span className="block text-[18px] font-bold">{product.name}</span><span className="block text-[14px]">{product.sku} · คงเหลือ {quantity(product.onHandQuantity)} {unitLabel(product.unit)}</span></span>
              </label>
              {selections[product.id] && <StockReceiptItemFields value={selections[product.id]} unit={product.unit} onChange={(field, value) => updateDraft(product.id, field, value)} />}
            </div>)}
            {filteredProducts.length === 0 && <p className="px-4 py-8 text-center text-[14px]">{supplierProducts.length === 0 ? "ยังไม่มีสินค้าผูกกับโรงงานนี้ กรุณาผูกสินค้าในหน้าจัดการผู้ขาย" : "ไม่พบสินค้าที่ค้นหา"}</p>}
          </div>
        </>}

        {step === 3 && <div inert={isPending || actionState.status === "success"} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="relative space-y-2 border-b border-slate-300 py-3 pr-12 text-[14px]">
            <p className="flex items-center gap-3"><Calendar size={20} /><strong>วันที่รับเข้า</strong><span>{dateLabel}</span></p>
            <p className="flex items-start gap-3"><Factory size={20} className="shrink-0" /><strong className="shrink-0">โรงงาน</strong><span>{supplierName}</span></p>
            <button type="button" onClick={() => setStep(1)} className="absolute right-0 top-1 min-h-11 underline underline-offset-4">แก้ไข</button>
          </div>
          <div className="flex items-center justify-between gap-2"><h3 className="text-[18px] font-bold text-[#111]">ตรวจสอบรายการ</h3><button type="button" onClick={() => setStep(2)} className="min-h-11 text-[14px] underline underline-offset-4">แก้ไขสินค้า</button></div>
          <table className="w-full table-fixed text-[14px]">
            <thead className="bg-[#e9eaec]"><tr><th className="rounded-l-md px-2 py-2 text-left">สินค้า / จำนวน</th><th className="w-[112px] rounded-r-md px-2 py-2 text-right">ยอดเงิน</th></tr></thead>
            <tbody>{selectedProducts.flatMap((product, index) => {
              const draft = selections[product.id];
              return [Number(draft.quantity) > 0 && <tr key={`${product.id}-paid`} className="border-b border-slate-300"><td className="py-3 pr-2"><strong className="block text-[16px]">{product.name}</strong><span>ซื้อ {quantity(Number(draft.quantity))} {unitLabel(product.unit)} × {money(Number(draft.unitCost))} บาท</span></td><td className="py-3 text-right align-top text-[16px] font-bold">{money(amounts[index]?.total ?? 0)}</td></tr>, Number(draft.bonusQuantity) > 0 && <tr key={`${product.id}-bonus`} className="border-b border-slate-300"><td className="py-3 pr-2"><strong className="block text-[16px]">{product.name} (แถม)</strong>{quantity(Number(draft.bonusQuantity))} {unitLabel(product.unit)}</td><td className="py-3 text-right align-top text-[16px] font-bold">0.00</td></tr>];
            })}</tbody>
          </table>
          <div className="flex justify-between gap-2 text-[16px] font-bold"><span>ยอดเงินที่จ่าย</span><span>{money(total)} บาท</span></div>
          <div className="space-y-2 bg-[#f0f1f2] p-3 text-[14px]">{selectedProducts.map((product, index) => <div key={product.id}>{selectedCount > 1 && <strong className="block">{product.name}</strong>}<p>รับเข้าสต็อก {quantity(amounts[index]?.receivedQuantity ?? 0)} {unitLabel(product.unit)}</p><p>ต้นทุนเฉลี่ยรวมแถม {money(amounts[index]?.averageCost ?? 0)} บาท/{unitLabel(product.unit)} (แสดงประกอบ)</p></div>)}</div>
          <div><p className="mb-2 text-[16px] font-bold">รูปบิล / ใบส่งของ <span className="font-normal">(ไม่บังคับ)</span></p>
            <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" aria-label="ถ่ายรูปบิล" className="hidden" onChange={handleImageChange} />
            <input ref={galleryInputRef} type="file" accept="image/*" aria-label="เลือกรูปบิล" className="hidden" onChange={handleImageChange} />
            <div className="grid grid-cols-2 gap-3"><button type="button" onClick={() => cameraInputRef.current?.click()} className="flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-400 text-[16px] font-semibold"><Camera size={21} />ถ่ายรูป</button><button type="button" onClick={() => galleryInputRef.current?.click()} className="flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-400 text-[16px] font-semibold"><ImagePlus size={21} />เลือกรูป</button></div>
            {imagePreview && <div className="mt-2 flex items-center gap-3 rounded-md border border-slate-300 p-2"><Image src={imagePreview} alt="รูปบิลที่แนบ" width={48} height={48} unoptimized className="size-12 object-contain" /><span className="min-w-0 flex-1 truncate text-[14px]">{receiptImage?.name}</span><button type="button" aria-label="ลบรูปบิล" className="flex size-11 items-center justify-center" onClick={() => { setReceiptImage(null); setImagePreview(null); if (cameraInputRef.current) cameraInputRef.current.value = ""; if (galleryInputRef.current) galleryInputRef.current.value = ""; }}><Trash2 size={19} /></button></div>}
          </div>
          <label className="block text-[16px] font-bold">หมายเหตุ <span className="font-normal">(ไม่บังคับ)</span><textarea aria-label="หมายเหตุ" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="ระบุหมายเหตุ" rows={2} className="mt-2 block min-h-[60px] w-full resize-y rounded-md border border-slate-400 p-3 text-[16px] font-normal outline-none focus:border-[#003366] placeholder:text-[#555]" /></label>
        </div>}

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-300 bg-white px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          {step > 1 && <div className="min-w-0 text-[14px]"><p>{step === 2 ? `เลือก ${selectedCount} รายการ` : `${selectedCount} สินค้า`}{step === 3 && selectedCount === 1 ? ` · รับเข้า ${quantity(amounts[0]?.receivedQuantity ?? 0)} ${unitLabel(selectedProducts[0].unit)}` : ""}</p><p className="text-[16px] font-bold">{money(total)} บาท</p></div>}
          {actionState.status === "success" ? <button type="button" disabled={isOpeningReceipt || !actionState.receiptId} onClick={() => void openSavedReceipt(actionState.receiptId, actionState.message)} className={`${primaryClass} shrink-0`}>{isOpeningReceipt && <Loader2 size={18} className="animate-spin" />}{isOpeningReceipt ? "กำลังเปิดใบรับเข้า..." : "เปิดใบรับเข้าอีกครั้ง"}</button> : <button type="button" disabled={isPending || isClosing || (step === 2 && selectedCount === 0)} onClick={step === 3 ? onSubmit : nextStep} className={`${primaryClass} ${step === 1 ? "w-full" : "shrink-0"}`}>{isPending && <Loader2 size={18} className="animate-spin" />}{step === 1 ? "เลือกสินค้า" : step === 2 ? "ตรวจสอบ" : isPending ? "กำลังบันทึก..." : "บันทึกรับเข้า"}{step < 3 && <ChevronRight size={21} />}</button>}
        </footer>
      </section>

      {isSupplierDrawerOpen && <div className="absolute inset-0 z-10 flex items-end justify-center bg-black/40 md:items-center md:p-6">
        <button type="button" aria-label="ยกเลิกเลือกโรงงาน" tabIndex={-1} className="absolute inset-0" onClick={() => setIsSupplierDrawerOpen(false)} />
        <section id="receipt-supplier-picker" role="dialog" aria-modal="true" aria-labelledby="supplier-picker-title" className="relative flex h-[min(540px,90dvh)] w-full flex-col overflow-hidden rounded-t-xl bg-white md:max-w-[540px] md:rounded-lg">
          <header className="flex h-[50px] shrink-0 items-center gap-2 bg-[#003366] px-3 text-white"><button type="button" aria-label="กลับไปข้อมูลรับเข้า" onClick={() => setIsSupplierDrawerOpen(false)} className="flex size-11 items-center justify-center"><ChevronLeft size={24} /></button><h3 id="supplier-picker-title" className="flex-1 text-[22px] font-bold text-white">เลือกโรงงาน / ผู้ขาย</h3><button type="button" aria-label="ปิดเลือกโรงงาน" onClick={() => setIsSupplierDrawerOpen(false)} className="flex size-11 items-center justify-center"><X size={24} /></button></header>
          <label className="mx-4 my-3 flex min-h-10 shrink-0 items-center gap-2 rounded-md border border-slate-400 px-3"><Search size={20} /><input ref={supplierSearchRef} aria-label="ค้นหาโรงงาน" placeholder="ค้นหาชื่อโรงงาน / ผู้ขาย" value={supplierQuery} onChange={(event) => setSupplierQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[#111]" /></label>
          <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="radiogroup" aria-label="โรงงาน / ผู้จำหน่าย">{suppliers.filter((supplier) => supplier.name.toLowerCase().includes(supplierQuery.trim().toLowerCase())).map((supplier) => <label key={supplier.id} className={`relative flex min-h-[52px] cursor-pointer items-center gap-3 border-b border-slate-200 px-4 text-[16px] ${draftSupplierId === supplier.id ? "bg-[#eaf4ff] font-bold" : ""}`}><span className="flex-1">{supplier.name}</span><input type="radio" name="draft-supplier" value={supplier.id} checked={draftSupplierId === supplier.id} onChange={() => setDraftSupplierId(supplier.id)} className="size-5 appearance-none rounded-full border border-slate-400 checked:border-[#003366] checked:bg-[#003366]" />{draftSupplierId === supplier.id && <Check size={15} className="pointer-events-none absolute right-[18.5px] text-white" />}</label>)}{!suppliers.some((supplier) => supplier.name.toLowerCase().includes(supplierQuery.trim().toLowerCase())) && <p className="p-6 text-center text-[14px]">ไม่พบโรงงาน / ผู้ขาย</p>}</div>
          <footer className="shrink-0 border-t border-slate-300 px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]"><button type="button" disabled={!draftSupplierId} className={`${primaryClass} w-full`} onClick={() => { const supplier = suppliers.find((item) => item.id === draftSupplierId); if (!supplier) return; if (supplier.id !== supplierId) { setSelections({}); setSearchQuery(""); setSelectedCategory("all"); } setSupplierId(supplier.id); setSupplierName(supplier.name); setIsSupplierDrawerOpen(false); }}>ใช้โรงงานนี้</button></footer>
        </section>
      </div>}
    </div>
  );
}
