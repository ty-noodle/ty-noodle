import "server-only";

import { revalidatePath, revalidateTag } from "next/cache";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { syncBillingSnapshotsForDeliveryNumbers } from "@/lib/billing/actions";
import { revalidateDashboardPages } from "@/lib/dashboard/revalidate-dashboard-pages";
import {
  resolveCustomerMatch,
  resolveItemUnitPrice,
  resolveProductMatch,
  resolveSaleUnitMatch,
  type AgentCustomerCandidate,
  type AgentProductCandidate,
  type AgentSaleUnitOption,
} from "@/lib/orders/agent-order-resolution";
import { getTodayInBangkok, normalizeOrderDate } from "@/lib/orders/date";
import type { IncomingOrderListItem } from "@/lib/orders/detail";
import { getCustomersForOrder } from "@/lib/orders/manage";
import { mergeItemsIntoOrder, type MergeableOrderItemInput } from "@/lib/orders/merge-order-items";
import { notifyUpdatedCustomerReceiptForOrder } from "@/lib/orders/notify-customer-receipt";
import {
  calculateBaseQuantity,
  calculateLineTotal,
  isValidOrderQuantity,
} from "@/lib/orders/quantity-rules";
import { syncDeliveryNoteForOrder } from "@/lib/orders/sync-delivery-note";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

type ServiceAdmin = SupabaseClient<Database>;

export type ManualOrderItemInput = {
  productId: string;
  quantity: number;
  saleUnitBaseQty: number;
  saleUnitId: string | null;
  saleUnitLabel: string;
  unitPrice: number;
};

export type ExecuteManualOrderInput = {
  channel?: string;
  customerId: string;
  items: ManualOrderItemInput[];
  metadataSource?: "manual" | "agent_api";
  notes?: string | null;
  onAfterSave?: () => void;
  orderDate?: string;
  organizationId: string;
  userId: string;
};

export type ExecuteManualOrderResult =
  | { error: string }
  | {
      deliveryNumber?: string;
      incomingOrder?: IncomingOrderListItem;
      mergedIntoExistingOrder: boolean;
      orderDate: string;
      orderId: string;
      orderNumber: string;
      receiptWarning?: string;
      success: true;
      totalAmount: number;
    };

export type AgentPreviewItemRequest = {
  productId?: string | null;
  productQuery?: string | null;
  quantity: number;
  saleUnitId?: string | null;
  saleUnitLabel?: string | null;
  sku?: string | null;
  unitPrice?: number | null;
};

export type PreviewManualOrderInput = {
  channel?: string | null;
  customerCode?: string | null;
  customerId?: string | null;
  customerQuery?: string | null;
  items: AgentPreviewItemRequest[];
  notes?: string | null;
  orderDate?: string | null;
  organizationId: string;
};

export type PreviewManualOrderLine = {
  availableStockBaseQty: number;
  baseUnitLabel: string;
  baseUnitQty: number;
  lineTotal: number;
  priceSource: "explicit" | "customer_price" | "missing";
  productId: string;
  productName: string;
  quantity: number;
  saleUnitBaseQty: number;
  saleUnitId: string | null;
  saleUnitLabel: string;
  sku: string;
  unitPrice: number | null;
};

export type PreviewManualOrderResult = {
  canCreate: boolean;
  confirmedPayload: {
    approved: true;
    channel: string;
    customerId: string;
    items: ManualOrderItemInput[];
    notes: string | null;
    orderDate: string;
  } | null;
  customer: {
    code: string;
    id: string;
    name: string;
  } | null;
  customerCandidates?: AgentCustomerCandidate[];
  errors: string[];
  existingOrder: {
    id: string;
    notes: string | null;
    orderNumber: string;
    totalAmount: number;
  } | null;
  items: PreviewManualOrderLine[];
  notes: string | null;
  ok: boolean;
  orderDate: string;
  totalAmount: number;
  warnings: string[];
  willMergeIntoExistingOrder: boolean;
};

type ProductCatalogEntry = AgentProductCandidate & {
  reservedQuantity: number;
};

function mergeOrderNotes(existingNotes: string | null, nextNotes: string | null) {
  const current = existingNotes?.trim() ?? "";
  const incoming = nextNotes?.trim() ?? "";

  if (!incoming) return current || null;
  if (!current) return incoming;
  if (current.includes(incoming)) return current;
  return `${current} / ${incoming}`;
}

function mapManualItemsToMergeableInputs(
  items: ManualOrderItemInput[],
): MergeableOrderItemInput[] {
  return items.map((item) => ({
    costPrice: 0,
    productId: item.productId,
    productSaleUnitId: item.saleUnitId,
    quantity: item.quantity,
    quantityInBaseUnit: calculateBaseQuantity(item.quantity, item.saleUnitBaseQty),
    saleUnitLabel: item.saleUnitLabel,
    saleUnitRatio: item.saleUnitBaseQty,
    unitPrice: item.unitPrice,
  }));
}

/**
 * Loads customer-specific product prices keyed by product_sale_unit_id (or product_id fallback).
 */
export async function loadCustomerPriceMap(
  organizationId: string,
  customerId: string,
): Promise<Record<string, number>> {
  const admin = getSupabaseAdmin();
  const { data } = await admin
    .from("customer_product_prices")
    .select("product_sale_unit_id, product_id, sale_price")
    .eq("customer_id", customerId)
    .eq("organization_id", organizationId);

  const result: Record<string, number> = {};
  for (const row of data ?? []) {
    const key = row.product_sale_unit_id ?? row.product_id;
    result[key] = Number(row.sale_price);
  }
  return result;
}

export async function loadActiveProductsForAgent(organizationId: string): Promise<ProductCatalogEntry[]> {
  const admin = getSupabaseAdmin();
  const [productsRes, saleUnitsRes] = await Promise.all([
    admin
      .from("products")
      .select("id, name, sku, unit, stock_quantity, reserved_quantity, display_order")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("display_order", { ascending: true })
      .order("name", { ascending: true }),
    admin
      .from("product_sale_units")
      .select(
        "id, product_id, unit_label, base_unit_quantity, is_default, sort_order, min_order_qty, step_order_qty",
      )
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
  ]);

  const saleUnitsByProduct = new Map<string, AgentSaleUnitOption[]>();
  for (const unit of saleUnitsRes.data ?? []) {
    const list = saleUnitsByProduct.get(unit.product_id) ?? [];
    list.push({
      baseUnitQuantity: Number(unit.base_unit_quantity),
      id: unit.id,
      isDefault: unit.is_default,
      label: unit.unit_label,
      minOrderQty: Number(unit.min_order_qty ?? 1),
      stepOrderQty:
        unit.step_order_qty === null || unit.step_order_qty === undefined
          ? null
          : Number(unit.step_order_qty),
    });
    saleUnitsByProduct.set(unit.product_id, list);
  }

  return (productsRes.data ?? []).map((product) => ({
    id: product.id,
    name: product.name,
    reservedQuantity: Number(product.reserved_quantity ?? 0),
    saleUnits: saleUnitsByProduct.get(product.id) ?? [],
    sku: product.sku,
    stockQuantity: Number(product.stock_quantity ?? 0),
    unit: product.unit,
  }));
}

/**
 * Resolves customer, products, units, prices, quantity rules, and stock warnings
 * without mutating the database or sending notifications.
 */
export async function previewManualOrder(
  input: PreviewManualOrderInput,
): Promise<PreviewManualOrderResult> {
  const orderDate = normalizeOrderDate(input.orderDate ?? undefined);
  const notes = String(input.notes ?? "").trim() || null;
  const channel = String(input.channel ?? "agent").trim() || "agent";

  const [customers, products] = await Promise.all([
    getCustomersForOrder(input.organizationId),
    loadActiveProductsForAgent(input.organizationId),
  ]);

  const customerMatch = resolveCustomerMatch(customers, {
    customerCode: input.customerCode,
    customerId: input.customerId,
    customerQuery: input.customerQuery,
  });

  if (!customerMatch.customer) {
    return {
      canCreate: false,
      confirmedPayload: null,
      customer: null,
      ...(customerMatch.candidates ? { customerCandidates: customerMatch.candidates } : {}),
      errors: [customerMatch.error ?? "ไม่พบร้านค้าที่เลือก"],
      existingOrder: null,
      items: [],
      notes,
      ok: false,
      orderDate,
      totalAmount: 0,
      warnings: [],
      willMergeIntoExistingOrder: false,
    };
  }

  const customer = customerMatch.customer;
  const admin = getSupabaseAdmin();
  const [customerPriceByKey, existingOrdersResult] = await Promise.all([
    loadCustomerPriceMap(input.organizationId, customer.id),
    admin
      .from("orders")
      .select("id, order_number, notes, total_amount, status")
      .eq("organization_id", input.organizationId)
      .eq("customer_id", customer.id)
      .eq("order_date", orderDate)
      .order("created_at", { ascending: true }),
  ]);

  const existingOrderRow =
    (existingOrdersResult.data ?? []).find((row) => row.status !== "cancelled") ?? null;

  const existingOrder = existingOrderRow
    ? {
        id: existingOrderRow.id,
        notes: existingOrderRow.notes,
        orderNumber: existingOrderRow.order_number,
        totalAmount: Number(existingOrderRow.total_amount ?? 0),
      }
    : null;

  const errors: string[] = [];
  const warnings: string[] = [];
  const previewItems: PreviewManualOrderLine[] = [];
  const confirmedItems: ManualOrderItemInput[] = [];

  if (existingOrder) {
    warnings.push(
      `พบออเดอร์เดิมของร้าน ${customer.name} วันที่ ${orderDate} (${existingOrder.orderNumber}) ระบบจะรวมรายการนี้เข้าออเดอร์เดิม`,
    );
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    errors.push("กรุณาเพิ่มสินค้าอย่างน้อย 1 รายการ");
  } else {
    for (const rawItem of input.items) {
      const productMatch = resolveProductMatch(products, {
        productId: rawItem.productId,
        productQuery: rawItem.productQuery,
        sku: rawItem.sku,
      });

      if (!productMatch.product) {
        errors.push(productMatch.error ?? "ไม่พบสินค้าที่ระบุ");
        continue;
      }

      const product = productMatch.product;
      const saleUnitMatch = resolveSaleUnitMatch(product, {
        saleUnitId: rawItem.saleUnitId,
        saleUnitLabel: rawItem.saleUnitLabel,
      });

      if (saleUnitMatch.error) {
        errors.push(saleUnitMatch.error);
        continue;
      }

      const saleUnit = saleUnitMatch.saleUnit;
      const quantity = Number(rawItem.quantity);
      const minOrderQty = saleUnit?.minOrderQty ?? 1;
      const stepOrderQty = saleUnit?.stepOrderQty ?? null;

      if (!Number.isFinite(quantity) || !isValidOrderQuantity(quantity, minOrderQty, stepOrderQty)) {
        errors.push(
          `จำนวนสินค้า "${product.name}" ไม่ถูกต้อง (ขั้นต่ำ ${minOrderQty}${stepOrderQty ? ` เพิ่มทีละ ${stepOrderQty}` : ""})`,
        );
        continue;
      }

      const saleUnitBaseQty = saleUnit?.baseUnitQuantity ?? 1;
      const saleUnitLabel = saleUnit?.label ?? product.unit;
      const saleUnitId = saleUnit?.id ?? null;

      const priceResolution = resolveItemUnitPrice({
        customerPriceByKey,
        explicitUnitPrice: rawItem.unitPrice,
        productId: product.id,
        saleUnitId,
      });

      if (priceResolution.unitPrice === null) {
        errors.push(
          `สินค้า "${product.name}" (${saleUnitLabel}) ยังไม่ได้ตั้งราคาสำหรับร้าน ${customer.name} กรุณาระบุราคาต่อหน่วยก่อนบันทึก`,
        );
      }

      const baseUnitQty = calculateBaseQuantity(quantity, saleUnitBaseQty);
      const availableStockBaseQty = Number(product.stockQuantity) - Number(product.reservedQuantity);

      if (baseUnitQty > availableStockBaseQty) {
        warnings.push(
          `สต๊อก "${product.name}" คงเหลือใช้ได้ ${availableStockBaseQty} ${product.unit} แต่สั่ง ${baseUnitQty} ${product.unit}`,
        );
      } else if (availableStockBaseQty - baseUnitQty <= 5) {
        warnings.push(
          `หลังคีย์ออเดอร์ "${product.name}" จะเหลือสต๊อกใช้ได้ ${availableStockBaseQty - baseUnitQty} ${product.unit}`,
        );
      }

      const lineTotal =
        priceResolution.unitPrice !== null
          ? calculateLineTotal(quantity, priceResolution.unitPrice)
          : 0;

      previewItems.push({
        availableStockBaseQty,
        baseUnitLabel: product.unit,
        baseUnitQty,
        lineTotal,
        priceSource: priceResolution.priceSource,
        productId: product.id,
        productName: product.name,
        quantity,
        saleUnitBaseQty,
        saleUnitId,
        saleUnitLabel,
        sku: product.sku,
        unitPrice: priceResolution.unitPrice,
      });

      if (priceResolution.unitPrice !== null) {
        confirmedItems.push({
          productId: product.id,
          quantity,
          saleUnitBaseQty,
          saleUnitId,
          saleUnitLabel,
          unitPrice: priceResolution.unitPrice,
        });
      }
    }
  }

  const totalAmount = previewItems.reduce((sum, item) => sum + item.lineTotal, 0);
  const canCreate = errors.length === 0 && confirmedItems.length > 0;

  return {
    canCreate,
    confirmedPayload: canCreate
      ? {
          approved: true,
          channel,
          customerId: customer.id,
          items: confirmedItems,
          notes,
          orderDate,
        }
      : null,
    customer: {
      code: customer.code,
      id: customer.id,
      name: customer.name,
    },
    errors,
    existingOrder,
    items: previewItems,
    notes,
    ok: errors.length === 0,
    orderDate,
    totalAmount,
    warnings,
    willMergeIntoExistingOrder: Boolean(existingOrder),
  };
}

/**
 * Persists a manual order (creating or merging into today's order),
 * syncs its delivery note and billing snapshots, and triggers LINE receipt notifications.
 */
export async function executeManualOrder(
  input: ExecuteManualOrderInput,
): Promise<ExecuteManualOrderResult> {
  const admin = getSupabaseAdmin() as unknown as ServiceAdmin;
  const customerId = String(input.customerId ?? "").trim();
  const channel = String(input.channel ?? "created").trim() || "created";
  const orderDate = normalizeOrderDate(input.orderDate ?? getTodayInBangkok());
  const notes = String(input.notes ?? "").trim() || null;
  const metadataSource = input.metadataSource ?? "manual";

  if (!customerId) return { error: "กรุณาเลือกลูกค้า" };
  if (!Array.isArray(input.items) || input.items.length === 0) {
    return { error: "กรุณาเพิ่มสินค้าอย่างน้อย 1 รายการ" };
  }

  const saleUnitIds = Array.from(
    new Set(input.items.map((item) => item.saleUnitId).filter((id): id is string => Boolean(id))),
  );
  const saleUnitsQuery =
    saleUnitIds.length > 0
      ? admin
          .from("product_sale_units")
          .select("id, product_id, unit_label, base_unit_quantity, min_order_qty, step_order_qty")
          .eq("organization_id", input.organizationId)
          .eq("is_active", true)
          .in("id", saleUnitIds)
      : Promise.resolve({ data: [], error: null });

  const existingOrdersQuery = admin
    .from("orders")
    .select("id, order_number, notes, subtotal_amount, total_amount, created_at, status")
    .eq("organization_id", input.organizationId)
    .eq("customer_id", customerId)
    .eq("order_date", orderDate)
    .order("created_at", { ascending: true });

  const customerQuery = admin
    .from("customers")
    .select("id, customer_code, name, default_vehicle_id, vehicles(id, name)")
    .eq("id", customerId)
    .eq("organization_id", input.organizationId)
    .single();

  const [saleUnitsResult, existingOrdersResult, customerResult] = await Promise.all([
    saleUnitsQuery,
    existingOrdersQuery,
    customerQuery,
  ]);

  const { data: saleUnits, error: saleUnitsError } = saleUnitsResult;
  if (saleUnitsError) return { error: "ไม่สามารถตรวจสอบหน่วยขายของสินค้าได้" };
  if (customerResult.error || !customerResult.data) {
    return { error: "ไม่พบข้อมูลร้านค้าที่เลือก" };
  }

  const saleUnitsById = new Map((saleUnits ?? []).map((unit) => [unit.id, unit] as const));
  const validatedItems: ManualOrderItemInput[] = [];

  for (const item of input.items) {
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    if (!item.productId || !Number.isFinite(unitPrice) || unitPrice <= 0) {
      return { error: "ข้อมูลสินค้าและราคาไม่ถูกต้อง" };
    }

    const saleUnit = item.saleUnitId ? saleUnitsById.get(item.saleUnitId) : null;
    if (item.saleUnitId && (!saleUnit || saleUnit.product_id !== item.productId)) {
      return { error: "หน่วยขายของสินค้าไม่ถูกต้องหรือไม่ได้เปิดใช้งาน" };
    }

    const stepOrderQty =
      saleUnit?.step_order_qty == null ? null : Number(saleUnit.step_order_qty);
    const minOrderQty = Number(saleUnit?.min_order_qty ?? 1);
    if (!isValidOrderQuantity(quantity, minOrderQty, stepOrderQty)) {
      return {
        error: "จำนวนสินค้าต้องมากกว่า 0 มีทศนิยมได้ไม่เกิน 3 ตำแหน่ง และตรงตามเงื่อนไขการสั่ง",
      };
    }

    const baseUnitQuantity = Number(saleUnit?.base_unit_quantity ?? item.saleUnitBaseQty ?? 1);
    if (!Number.isFinite(baseUnitQuantity) || baseUnitQuantity <= 0) {
      return { error: "อัตราแปลงหน่วยของสินค้าไม่ถูกต้อง" };
    }

    validatedItems.push({
      ...item,
      quantity,
      saleUnitBaseQty: baseUnitQuantity,
      saleUnitLabel: saleUnit?.unit_label ?? item.saleUnitLabel,
      unitPrice,
    });
  }

  const totalAmount = validatedItems.reduce(
    (sum, item) => sum + calculateLineTotal(item.quantity, item.unitPrice),
    0,
  );

  const { data: existingOrderRows, error: existingOrderError } = existingOrdersResult;
  if (existingOrderError) {
    console.error("[executeManualOrder] Existing Order Lookup Error:", existingOrderError);
    return { error: "ไม่สามารถตรวจสอบออเดอร์เดิมได้" };
  }

  const existingOrder =
    (existingOrderRows ?? []).find((row) => row.status !== "cancelled") ?? null;

  let orderId = existingOrder?.id ?? null;
  let effectiveOrderNumber = existingOrder?.order_number ?? null;
  const mergedIntoExistingOrder = Boolean(existingOrder);

  if (!orderId) {
    const { data: nextOrderNumber } = await admin.rpc("next_order_number", {
      p_order_date: orderDate,
      p_organization_id: input.organizationId,
    });

    if (!nextOrderNumber) {
      return { error: "ไม่สามารถสร้างเลขออเดอร์ได้" };
    }

    const { data: newOrder, error: insertError } = await admin
      .from("orders")
      .insert({
        customer_id: customerId,
        fulfillment_status: "pending",
        metadata: { channel, source: metadataSource },
        notes,
        order_date: orderDate,
        order_number: String(nextOrderNumber),
        organization_id: input.organizationId,
        placed_by_user_id: input.userId,
        status: "submitted",
        subtotal_amount: totalAmount,
        total_amount: totalAmount,
      })
      .select("id, order_number")
      .single();

    if (insertError || !newOrder) {
      console.error("[executeManualOrder] Insert Error:", insertError);
      return { error: "ไม่สามารถสร้างออเดอร์ได้" };
    }

    orderId = newOrder.id;
    effectiveOrderNumber = newOrder.order_number;
  } else {
    const currentOrder = existingOrder!;
    const mergedNotes = mergeOrderNotes(currentOrder.notes ?? null, notes);
    const updatePayload: Record<string, unknown> = {
      subtotal_amount: Number(currentOrder.subtotal_amount ?? 0) + totalAmount,
      total_amount: Number(currentOrder.total_amount ?? 0) + totalAmount,
    };

    if (mergedNotes !== (currentOrder.notes ?? null)) {
      updatePayload.notes = mergedNotes;
    }

    const { error: updateExistingOrderError } = await admin
      .from("orders")
      .update(updatePayload)
      .eq("id", orderId);

    if (updateExistingOrderError) {
      console.error("[executeManualOrder] Existing Order Update Error:", updateExistingOrderError);
      return { error: "ไม่สามารถอัปเดตออเดอร์เดิมได้" };
    }
  }

  const mergeResult = await mergeItemsIntoOrder(admin, {
    items: mapManualItemsToMergeableInputs(validatedItems),
    orderId,
    organizationId: input.organizationId,
  });

  if ("error" in mergeResult) {
    console.error("[executeManualOrder] Merge Items Error:", mergeResult.error);
    return { error: mergeResult.error ?? "ไม่สามารถรวมรายการสินค้าในออเดอร์ได้" };
  }

  const syncResult = await syncDeliveryNoteForOrder(admin, {
    orderId,
    organizationId: input.organizationId,
    skipBillingSync: true,
    skipRevalidate: true,
    userId: input.userId,
  });

  if ("error" in syncResult) {
    console.error("[executeManualOrder] Delivery Note Sync Error:", syncResult.error);
    return {
      mergedIntoExistingOrder,
      orderDate,
      orderId,
      orderNumber: String(effectiveOrderNumber),
      receiptWarning: `สร้างออเดอร์สำเร็จ แต่ไม่สามารถสร้างใบส่งของอัตโนมัติได้: ${syncResult.error}`,
      success: true,
      totalAmount,
    };
  }

  const syncedDeliveryNumber = String(syncResult.deliveryNumber);
  effectiveOrderNumber = syncedDeliveryNumber;

  const { data: updatedOrder, error: updateOrderError } = await admin
    .from("orders")
    .update({ order_number: syncedDeliveryNumber })
    .eq("id", orderId)
    .select("id, order_number, order_date, status, fulfillment_status, total_amount, created_at, notes")
    .single();

  if (updateOrderError) {
    console.error("[executeManualOrder] Update Order Number Error:", updateOrderError);
  }

  after(() => {
    syncBillingSnapshotsForDeliveryNumbers({
      customerId,
      deliveryNumbers: [syncedDeliveryNumber],
      organizationId: input.organizationId,
    }).catch((err) => {
      console.error("Background billing sync error:", err);
    });

    notifyUpdatedCustomerReceiptForOrder(admin, {
      orderId,
      organizationId: input.organizationId,
    }).catch((err) => {
      console.error("Background notify error:", err);
    });

    revalidateDashboardPages();
    revalidatePath("/orders/incoming");
    revalidatePath("/orders");
    revalidateTag(`orders-${input.organizationId}`, "max");
    input.onAfterSave?.();
  });

  const customer = customerResult.data;
  const customerVehicle = customer?.vehicles as { id: string; name: string } | null | undefined;
  const productCount =
    "distinctProductCount" in mergeResult && typeof mergeResult.distinctProductCount === "number"
      ? mergeResult.distinctProductCount
      : new Set(validatedItems.map((item) => item.productId)).size;

  const incomingOrder: IncomingOrderListItem | undefined =
    updatedOrder && customer
      ? {
          channelLabel: metadataSource === "agent_api" ? "AI" : "สร้าง",
          createdAt: updatedOrder.created_at,
          customerCode: customer.customer_code,
          customerId,
          customerName: customer.name,
          fulfillmentStatus: updatedOrder.fulfillment_status,
          id: updatedOrder.id,
          notes: updatedOrder.notes,
          orderDate: updatedOrder.order_date,
          orderNumber: updatedOrder.order_number,
          productCount,
          sortOrder: Number.MAX_SAFE_INTEGER,
          status: updatedOrder.status,
          totalAmount: Number(updatedOrder.total_amount),
          vehicleId: customer.default_vehicle_id,
          vehicleName: customerVehicle?.name ?? null,
        }
      : undefined;

  return {
    deliveryNumber: syncedDeliveryNumber,
    incomingOrder,
    mergedIntoExistingOrder,
    orderDate,
    orderId,
    orderNumber: String(effectiveOrderNumber),
    success: true,
    totalAmount: Number(updatedOrder?.total_amount ?? totalAmount),
  };
}
