export type OrderPrintDocument = "packing" | "vehicle" | "factory";

export type OrderPrintStore = {
  id: string;
  code: string;
  name: string;
  vehicleNames: string[];
};

export function parsePrintCustomerIds(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const ids = (Array.isArray(value) ? value.join(",") : value).split(",").map((id) => id.trim());
  if (!ids.length || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    throw new Error("รายชื่อร้านค้าที่เลือกไม่ถูกต้อง กรุณากลับไปเลือกร้านก่อนพิมพ์");
  }
  return [...new Set(ids)];
}

export function buildOrderPrintUrl({ document, date, endDate, customerIds, layout, showPrices }: {
  document: OrderPrintDocument;
  date: string;
  endDate?: string;
  customerIds: string[];
  layout?: "standard" | "transposed";
  showPrices?: boolean;
}) {
  const ids = parsePrintCustomerIds(customerIds) ?? [];
  const paths = { packing: "packing-list", vehicle: "vehicle-product-summary", factory: "factory-order-sheet" };
  const params = new URLSearchParams({ date, customers: ids.join(",") });
  if (endDate) params.set("endDate", endDate);
  if (document === "packing" && layout === "transposed") params.set("layout", layout);
  if (document === "factory" && showPrices) params.set("showPrices", "1");
  return `/orders/${paths[document]}?${params}`;
}
