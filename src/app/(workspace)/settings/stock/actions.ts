"use server";

import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { requireAppRole } from "@/lib/auth/authorization";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getStockReceiptDetail, getStockDashboardData, type StockReceiptDetail, type StockProductOption, type StockSupplierOption } from "@/lib/stock/admin";
import { createActionClient } from "@/lib/supabase/action";
import { isStockReceiptItem, type StockReceiptItemInput } from "@/lib/stock/receipt-items";

export async function fetchStockModalDataAction(): Promise<{
  products: StockProductOption[];
  suppliers: StockSupplierOption[];
}> {
  const session = await requireAppRole("admin");
  const data = await getStockDashboardData(session.organizationId, 0, 0);
  return {
    products: data.products,
    suppliers: data.suppliers,
  };
}
import type { Json } from "@/types/database";

const STOCK_RECEIPT_IMAGES_BUCKET = "stock-receipts";

type ReceiveStockField = "productId" | "totalQuantity";
type ReceiveStockItemInput = StockReceiptItemInput;

export type ReceiveStockActionState = {
  receiptId?: string;
  fieldErrors: Partial<Record<ReceiveStockField, string>>;
  message: string;
  status: "error" | "idle" | "success";
};

export type AdjustStockActionState = {
  message: string;
  status: "error" | "idle" | "success";
};

function revalidateStockSurfaces(organizationId: string) {
  revalidateTag(`stock-${organizationId}`, "max");
  revalidateTag(`orders-${organizationId}`, "max");
  revalidateTag(`settings-${organizationId}`, "max");

  updateTag(`stock-${organizationId}`);
  updateTag(`orders-${organizationId}`);
  updateTag(`settings-${organizationId}`);

  revalidatePath("/stock");
  revalidatePath("/stock/history");
  revalidatePath("/stock/movements");
  revalidatePath("/settings/stock");
  revalidatePath("/settings/products");
  revalidatePath("/dashboard/settings/products");
  revalidatePath("/orders/factory-order-sheet");
  revalidatePath("/orders/incoming");
  revalidatePath("/orders");
  revalidatePath("/dashboard");
}

function getText(formData: FormData, key: string) {
  return String(formData.get(key) ?? "").trim();
}

function getNumber(formData: FormData, key: string) {
  const value = Number(String(formData.get(key) ?? "").replace(/,/g, "").trim());
  return Number.isFinite(value) ? value : Number.NaN;
}

export async function getStockReceiptDetailAction(receiptId: string): Promise<StockReceiptDetail | null> {
  const session = await requireAppRole("admin");
  return getStockReceiptDetail(session.organizationId, receiptId);
}

export async function cancelStockReceiptAction(receiptId: string): Promise<AdjustStockActionState> {
  const session = await requireAppRole("admin");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receiptId)) {
    return { status: "error", message: "รายการรับเข้าไม่ถูกต้อง" };
  }
  try {
    const { error } = await getSupabaseAdmin().rpc("cancel_inventory_receipt", {
      p_organization_id: session.organizationId,
      p_receipt_id: receiptId,
      p_cancelled_by: session.userId,
    });
    if (error) return { status: "error", message: error.message || "ยกเลิกรับเข้าไม่สำเร็จ กรุณาลองใหม่" };
    revalidateStockSurfaces(session.organizationId);
    return { status: "success", message: "ยกเลิกรับเข้าและย้อนสต็อกเรียบร้อยแล้ว" };
  } catch (error) {
    console.error("[cancelStockReceiptAction]", error);
    return { status: "error", message: "ยกเลิกรับเข้าไม่สำเร็จ กรุณาลองใหม่" };
  }
}

export async function receiveStockAction(
  _prevState: ReceiveStockActionState,
  formData: FormData,
): Promise<ReceiveStockActionState> {
  const session = await requireAppRole("admin");

  const itemsJson = getText(formData, "itemsJson");
  let items: ReceiveStockItemInput[] = [];

  if (itemsJson) {
    try {
      items = JSON.parse(itemsJson) as ReceiveStockItemInput[];
    } catch (error) {
      console.error("[receiveStockAction] JSON parse error:", error);
    }
  } else {
    const productId = getText(formData, "productId");
    const totalQuantity = getNumber(formData, "totalQuantity");
    const baseUnit = getText(formData, "baseUnit");
    const avgUnitCost = getNumber(formData, "avgUnitCost");

    if (productId && totalQuantity > 0) {
      items = [
        {
          productId,
          quantityReceived: totalQuantity,
          unit: baseUnit,
          unitCost: Number.isFinite(avgUnitCost) && avgUnitCost >= 0 ? avgUnitCost : 0,
        },
      ];
    }
  }

  if (!Array.isArray(items) || items.length === 0 || !items.every(isStockReceiptItem)) {
    return { fieldErrors: {}, message: "กรุณาเลือกรายการสินค้าและระบุจำนวนก่อนบันทึก", status: "error" };
  }
  const supplierId = getText(formData, "supplierId") || null;
  const admin = getSupabaseAdmin();
  if (supplierId) {
    const { data: links, error: linksError } = await admin.from("supplier_products")
      .select("product_id, suppliers!inner(is_active)")
      .eq("organization_id", session.organizationId).eq("supplier_id", supplierId)
      .eq("suppliers.is_active", true);
    const allowed = new Set((links ?? []).map((link) => link.product_id));
    if (linksError || items.some((item) => !item || !allowed.has(item.productId))) {
      return { fieldErrors: {}, message: "มีสินค้าที่ยังไม่ได้ผูกกับผู้ขายนี้ กรุณาตรวจสอบการผูกสินค้า", status: "error" };
    }
  }

  const receivedAtInput = getText(formData, "receivedAt");
  const receivedAt = receivedAtInput ? new Date(receivedAtInput) : new Date();
  if (Number.isNaN(receivedAt.getTime())) {
    return { fieldErrors: {}, message: "วันที่รับสินค้าไม่ถูกต้อง", status: "error" };
  }

  const receiptNumberInput = getText(formData, "receiptNumber");
  let receiptNumber = receiptNumberInput;

  if (!receiptNumber) {
    const { data: generatedNumber, error: generateError } = await admin.rpc("generate_receipt_number", {
      p_organization_id: session.organizationId,
      p_date: new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit",
      }).format(receivedAt),
    });

    if (generateError || !generatedNumber) {
      return { fieldErrors: {}, message: "สร้างเลขใบรับเข้าไม่สำเร็จ กรุณาลองใหม่", status: "error" };
    }
    receiptNumber = generatedNumber;
  }

  const supplierName = getText(formData, "supplierName") || "ผู้ขาย";
  const notes = getText(formData, "notes");
  const imageFile = formData.get("receiptImage") as File | null;

  let receiptUrl: string | null = null;

  if (imageFile && imageFile.size > 0) {
    try {
      const supabase = await createActionClient();
      const fileExt = imageFile.name.split(".").pop() || "jpg";
      const fileName = `${session.organizationId}/${crypto.randomUUID()}.${fileExt}`;
      const buffer = Buffer.from(await imageFile.arrayBuffer());

      const { error: uploadError } = await supabase.storage
        .from(STOCK_RECEIPT_IMAGES_BUCKET)
        .upload(fileName, buffer, {
          contentType: imageFile.type,
          upsert: false,
        });

      if (uploadError) {
        console.error("[receiveStockAction:upload]", uploadError);
        return {
          fieldErrors: {},
          message: `อัปโหลดรูปบิลไม่สำเร็จ: ${uploadError.message}`,
          status: "error",
        };
      }

      const {
        data: { publicUrl },
      } = supabase.storage.from(STOCK_RECEIPT_IMAGES_BUCKET).getPublicUrl(fileName);

      receiptUrl = publicUrl;
    } catch (error) {
      console.error("[receiveStockAction:upload_catch]", error);
      return {
        fieldErrors: {},
        message: "เกิดข้อผิดพลาดในการอัปโหลดรูปภาพ",
        status: "error",
      };
    }
  }

  const { data: receiptId, error } = await admin.rpc("create_inventory_receipt", {
    p_created_by: session.userId,
    p_items: items,
    p_notes: notes,
    p_organization_id: session.organizationId,
    p_receipt_number: receiptNumber,
    p_received_at: receivedAt.toISOString(),
    p_supplier_name: supplierName,
    p_receipt_url: receiptUrl,
    p_supplier_id: supplierId,
  });

  if (error) {
    return {
      fieldErrors: {},
      message: error.message ?? "ระบบบันทึกรับเข้าไม่สำเร็จ",
      status: "error",
    };
  }

  revalidatePath("/stock");
  revalidatePath("/stock/history");
  revalidatePath("/settings/stock");
  revalidatePath("/settings/products");

  return {
    fieldErrors: {},
    message: "บันทึกรับสินค้าเข้าเรียบร้อยแล้ว",
    receiptId: receiptId ?? undefined,
    status: "success",
  };
}

export type BulkReceiveItem = {
  productId: string;
  quantityReceived: number;
  unit: string;
  unitRatio: number;
};

export async function bulkReceiveStockAction(
  items: BulkReceiveItem[],
  notes: string = "รับเข้าจากการตั้งเตือนสต็อกไม่พอ",
) {
  const session = await requireAppRole("admin");
  const admin = getSupabaseAdmin();

  const { data: receiptNumber, error: generateError } = await admin.rpc("generate_receipt_number", {
    p_organization_id: session.organizationId,
  });
  if (generateError || !receiptNumber) {
    return { success: false, message: "สร้างเลขใบรับเข้าไม่สำเร็จ กรุณาลองใหม่" };
  }

  const { error } = await admin.rpc("create_inventory_receipt", {
    p_created_by: session.userId,
    p_items: items.map((item) => ({
      productId: item.productId,
      quantityReceived: item.quantityReceived,
      unit: item.unit,
      unitRatio: item.unitRatio,
      unitCost: 0,
    })),
    p_notes: notes,
    p_organization_id: session.organizationId,
    p_receipt_number: receiptNumber,
    p_received_at: new Date().toISOString(),
    p_supplier_name: "ดึงข้อมูลสต็อกฉุกเฉิน",
    p_supplier_id: null,
  });

  if (error) {
    return { success: false, message: error.message ?? "ระบบบันทึกรับเข้าไม่สำเร็จ" };
  }

  revalidatePath("/stock");
  revalidatePath("/stock/history");
  revalidatePath("/settings/stock");
  revalidatePath("/settings/products");
  revalidatePath("/orders");

  return { success: true, message: "บันทึกรับสินค้าเข้าเรียบร้อยแล้ว" };
}

export async function adjustStockAction(
  _prevState: AdjustStockActionState,
  formData: FormData,
): Promise<AdjustStockActionState> {
  const session = await requireAppRole("admin");
  const admin = getSupabaseAdmin();

  const productId = getText(formData, "productId");
  const newQuantity = getNumber(formData, "newQuantity");
  const notes = getText(formData, "notes");

  if (!productId) {
    return { status: "error", message: "ไม่พบรหัสสินค้า" };
  }

  if (!Number.isFinite(newQuantity)) {
    return { status: "error", message: "กรุณาระบุจำนวนสินค้าให้ถูกต้อง" };
  }

  const { error } = await admin.rpc("adjust_inventory", {
    p_organization_id: session.organizationId,
    p_product_id: productId,
    p_new_stock_quantity: newQuantity,
    p_adjusted_by: session.userId,
    p_notes: notes || "ปรับปรุงสต็อกด้วยตนเอง",
  });

  if (error) {
    console.error("[adjustStockAction] Error:", error);
    return { status: "error", message: error.message || "ไม่สามารถปรับปรุงสต็อกได้" };
  }

  revalidateStockSurfaces(session.organizationId);

  return { status: "success", message: "ปรับปรุงยอดสต็อกเรียบร้อยแล้ว" };
}

export type UpdateStockReceiptActionState = {
  fieldErrors: Partial<Record<"receivedAt" | "supplierId" | "supplierName" | "notes" | "items", string>>;
  message: string;
  status: "error" | "idle" | "success";
};

export async function updateStockReceiptAction(
  _prevState: UpdateStockReceiptActionState,
  formData: FormData,
): Promise<UpdateStockReceiptActionState> {
  const session = await requireAppRole("admin");
  const admin = getSupabaseAdmin();

  const receiptId = getText(formData, "receiptId");
  const receivedAt = getText(formData, "receivedAt");
  const originalReceivedAt = getText(formData, "originalReceivedAt");
  const supplierId = getText(formData, "supplierId");
  const supplierName = getText(formData, "supplierName");
  const notes = getText(formData, "notes");

  const items: Array<{
    productId: string;
    quantityReceived: number;
    unit: string;
    unitCost: number;
    isBonus: boolean;
  }> = [];

  let itemIndex = 0;
  while (true) {
    const productId = getText(formData, `items[${itemIndex}].productId`);
    const quantityReceived = getNumber(formData, `items[${itemIndex}].quantityReceived`);
    const unit = getText(formData, `items[${itemIndex}].unit`);
    const unitCost = getNumber(formData, `items[${itemIndex}].unitCost`);
    const isBonusText = getText(formData, `items[${itemIndex}].isBonus`);
    const isBonus = isBonusText === "true";

    if (!productId) break;

    if (isBonus && quantityReceived === 0) { itemIndex++; continue; }
    if ((isBonusText && isBonusText !== "true" && isBonusText !== "false")
      || !isStockReceiptItem({ productId, quantityReceived, unit, unitCost, isBonus })) {
      return {
        status: "error",
        message: "Please enter valid item values. Quantity must be greater than 0 and cost cannot be negative.",
        fieldErrors: { items: "Invalid item data." },
      };
    }

    items.push({ productId, quantityReceived, unit, unitCost, isBonus });
    itemIndex++;
  }

  if (!receiptId) {
    return { status: "error", message: "Receipt ID is missing.", fieldErrors: {} };
  }

  if (!receivedAt) {
    return {
      fieldErrors: { receivedAt: "Please choose the receipt date." },
      status: "error",
      message: "Please choose the receipt date.",
    };
  }

  if (items.length === 0) {
    return {
      status: "error",
      message: "At least one item is required.",
      fieldErrors: { items: "No items found." },
    };
  }

  try {
    const parsedDate = new Date(receivedAt + "T00:00:00");
    const originalDate = originalReceivedAt ? new Date(originalReceivedAt) : null;
    if (isNaN(parsedDate.getTime()) || (originalDate && isNaN(originalDate.getTime()))) {
      return {
        fieldErrors: { receivedAt: "Invalid date format." },
        status: "error",
        message: "Invalid date format.",
      };
    }

    const originalDateKey = originalReceivedAt ? originalReceivedAt.split("T")[0] : "";
    const nextReceivedAt =
      originalDate && originalDateKey
        ? originalDateKey === receivedAt
          ? originalDate.toISOString()
          : new Date(
              Date.UTC(
                parsedDate.getUTCFullYear(),
                parsedDate.getUTCMonth(),
                parsedDate.getUTCDate(),
                originalDate.getUTCHours(),
                originalDate.getUTCMinutes(),
                originalDate.getUTCSeconds(),
                originalDate.getUTCMilliseconds(),
              ),
            ).toISOString()
        : parsedDate.toISOString();

    const { error: receiptError } = await admin.rpc("update_inventory_receipt", {
      p_organization_id: session.organizationId,
      p_receipt_id: receiptId,
      p_received_at: nextReceivedAt,
      p_supplier_id: (supplierId || null) as unknown as string,
      p_supplier_name: (supplierName || null) as unknown as string,
      p_notes: (notes || null) as unknown as string,
      p_items: items as unknown as Json,
      p_updated_by: session.userId,
    });

    if (receiptError) {
      console.error("[updateStockReceiptAction] Receipt update error:", receiptError);
      return {
        status: "error",
        message: receiptError.message || "Failed to update the stock receipt.",
        fieldErrors: {},
      };
    }

    revalidatePath("/stock/history");
    revalidatePath("/stock");
    revalidatePath("/settings/stock");
    revalidatePath("/orders");
    revalidatePath("/orders/incoming");

    return {
      status: "success",
      message: "Stock receipt updated successfully.",
      fieldErrors: {},
    };
  } catch (error) {
    console.error("[updateStockReceiptAction] Unexpected error:", error);
    return {
      status: "error",
      message: "Unexpected error while updating the stock receipt.",
      fieldErrors: {},
    };
  }
}
