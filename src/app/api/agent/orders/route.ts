import { NextResponse } from "next/server";
import { requireAgentApiContext } from "@/lib/auth/agent-api";
import {
  executeManualOrder,
  previewManualOrder,
  type AgentPreviewItemRequest,
} from "@/lib/orders/manual-order-service";

type CreateAgentOrderBody = {
  approved?: boolean;
  channel?: string | null;
  customerCode?: string | null;
  customerId?: string | null;
  customerQuery?: string | null;
  items?: AgentPreviewItemRequest[];
  notes?: string | null;
  orderDate?: string | null;
};

export async function POST(request: Request) {
  const auth = await requireAgentApiContext(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let body: CreateAgentOrderBody;
  try {
    body = (await request.json()) as CreateAgentOrderBody;
  } catch {
    return NextResponse.json({ error: "รูปแบบข้อมูล JSON ไม่ถูกต้อง" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, { status: 400 });
  }

  if (body.approved !== true) {
    return NextResponse.json(
      {
        error:
          "ต้องได้รับการอนุมัติจากผู้ใช้ก่อนบันทึกออเดอร์ (approved: true) กรุณาเรียก POST /api/agent/orders/preview และทวนรายการให้ผู้ใช้ยืนยันก่อน",
      },
      { status: 400 },
    );
  }

  const preview = await previewManualOrder({
    channel: body.channel ?? "agent",
    customerCode: body.customerCode,
    customerId: body.customerId,
    customerQuery: body.customerQuery,
    items: Array.isArray(body.items) ? body.items : [],
    notes: body.notes,
    orderDate: body.orderDate,
    organizationId: auth.context.organizationId,
  });

  if (!preview.canCreate || !preview.confirmedPayload) {
    return NextResponse.json(
      {
        error: preview.errors.join("; ") || "ไม่สามารถสร้างออเดอร์ได้ กรุณาตรวจสอบรายการอีกครั้ง",
        errors: preview.errors,
        preview,
        warnings: preview.warnings,
      },
      { status: 400 },
    );
  }

  const result = await executeManualOrder({
    channel: preview.confirmedPayload.channel,
    customerId: preview.confirmedPayload.customerId,
    items: preview.confirmedPayload.items,
    metadataSource: "agent_api",
    notes: preview.confirmedPayload.notes,
    orderDate: preview.confirmedPayload.orderDate,
    organizationId: auth.context.organizationId,
    userId: auth.context.userId,
  });

  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({
    customer: preview.customer,
    deliveryNumber: result.deliveryNumber,
    items: preview.items,
    mergedIntoExistingOrder: result.mergedIntoExistingOrder,
    orderDate: result.orderDate,
    orderId: result.orderId,
    orderNumber: result.orderNumber,
    ...(result.receiptWarning ? { receiptWarning: result.receiptWarning } : {}),
    success: true,
    totalAmount: result.totalAmount,
    warnings: preview.warnings,
  });
}
