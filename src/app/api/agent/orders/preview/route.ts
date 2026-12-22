import { NextResponse } from "next/server";
import { requireAgentApiContext } from "@/lib/auth/agent-api";
import {
  previewManualOrder,
  type AgentPreviewItemRequest,
} from "@/lib/orders/manual-order-service";

type PreviewRequestBody = {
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

  let body: PreviewRequestBody;
  try {
    body = (await request.json()) as PreviewRequestBody;
  } catch {
    return NextResponse.json({ error: "รูปแบบข้อมูล JSON ไม่ถูกต้อง" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, { status: 400 });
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

  return NextResponse.json(preview);
}
