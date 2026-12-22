import { NextResponse } from "next/server";
import { requireAgentApiContext } from "@/lib/auth/agent-api";
import {
  buildAgentStockList,
  DEFAULT_LOW_STOCK_THRESHOLD,
  resolveCustomerMatch,
} from "@/lib/orders/agent-order-resolution";
import { getTodayInBangkok } from "@/lib/orders/date";
import { getCustomersForOrder } from "@/lib/orders/manage";
import {
  loadActiveProductsForAgent,
  loadCustomerPriceMap,
} from "@/lib/orders/manual-order-service";
import { getStockDashboardData } from "@/lib/stock/admin";
import { normalizeSearch } from "@/lib/utils/search";

export async function GET(request: Request) {
  const auth = await requireAgentApiContext(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q")?.trim() ?? "";
  const lowStockOnlyParam = searchParams.get("lowStockOnly");
  const onlyLowStock = lowStockOnlyParam === "true" || lowStockOnlyParam === "1";
  const thresholdRaw = searchParams.get("lowStockThreshold");
  const parsedThreshold = thresholdRaw !== null ? Number(thresholdRaw) : DEFAULT_LOW_STOCK_THRESHOLD;
  const lowStockThreshold = Number.isFinite(parsedThreshold)
    ? parsedThreshold
    : DEFAULT_LOW_STOCK_THRESHOLD;

  const customerIdParam = searchParams.get("customerId");
  const customerCodeParam = searchParams.get("customerCode");
  const customerQueryParam = searchParams.get("customerQuery");

  const { organizationId } = auth.context;
  const [customers, catalogProducts, stockData] = await Promise.all([
    getCustomersForOrder(organizationId),
    loadActiveProductsForAgent(organizationId),
    getStockDashboardData(organizationId, 0, 0, false),
  ]);

  const normalizedQuery = normalizeSearch(query);
  const filteredCustomers = normalizedQuery
    ? customers.filter(
        (customer) =>
          normalizeSearch(customer.name).includes(normalizedQuery) ||
          normalizeSearch(customer.code).includes(normalizedQuery),
      )
    : customers;

  const stockItems = buildAgentStockList(stockData.products, {
    lowStockThreshold,
    onlyLowStock,
    query: query || null,
  });

  const stockById = new Map(stockItems.map((item) => [item.id, item] as const));
  const products = catalogProducts
    .filter((product) => !onlyLowStock && !normalizedQuery ? true : stockById.has(product.id))
    .map((product) => {
      const stockInfo = stockById.get(product.id);
      const availableQuantity =
        stockInfo?.availableQuantity ?? Number(product.stockQuantity) - Number(product.reservedQuantity);
      return {
        availableQuantity,
        categoryName: stockInfo?.categoryName ?? null,
        id: product.id,
        isLowStock: stockInfo?.isLowStock ?? availableQuantity <= lowStockThreshold,
        name: product.name,
        onHandQuantity: Number(product.stockQuantity),
        reservedQuantity: Number(product.reservedQuantity),
        saleUnits: product.saleUnits,
        sku: product.sku,
        unit: product.unit,
      };
    });

  let selectedCustomer: { code: string; id: string; name: string } | null = null;
  let customerPrices: Record<string, number> | null = null;
  let customerLookupError: string | null = null;

  if (customerIdParam || customerCodeParam || customerQueryParam) {
    const match = resolveCustomerMatch(customers, {
      customerCode: customerCodeParam,
      customerId: customerIdParam,
      customerQuery: customerQueryParam,
    });
    if (match.customer) {
      selectedCustomer = {
        code: match.customer.code,
        id: match.customer.id,
        name: match.customer.name,
      };
      customerPrices = await loadCustomerPriceMap(organizationId, match.customer.id);
    } else {
      customerLookupError = match.error ?? "ไม่พบร้านค้า";
    }
  }

  return NextResponse.json({
    customerCount: filteredCustomers.length,
    ...(customerLookupError ? { customerLookupError } : {}),
    ...(customerPrices ? { customerPrices } : {}),
    customers: filteredCustomers,
    lowStockCount: stockItems.filter((item) => item.isLowStock).length,
    lowStockThreshold,
    organizationId,
    products,
    ...(selectedCustomer ? { selectedCustomer } : {}),
    today: getTodayInBangkok(),
  });
}
