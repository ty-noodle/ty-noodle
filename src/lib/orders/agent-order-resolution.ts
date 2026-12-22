export const DEFAULT_LOW_STOCK_THRESHOLD = 5;

export type AgentCustomerCandidate = {
  code: string;
  id: string;
  name: string;
  sortOrder?: number;
};

export type AgentSaleUnitOption = {
  baseUnitQuantity: number;
  id: string;
  isDefault: boolean;
  label: string;
  minOrderQty: number;
  stepOrderQty: number | null;
};

export type AgentProductCandidate = {
  id: string;
  name: string;
  saleUnits: AgentSaleUnitOption[];
  sku: string;
  stockQuantity: number;
  unit: string;
};

export type AgentStockInput = {
  categoryName?: string | null;
  id: string;
  isActive: boolean;
  name: string;
  onHandQuantity: number;
  reservedQuantity: number;
  sku: string;
  unit: string;
};

export type AgentStockItem = {
  availableQuantity: number;
  categoryName: string | null;
  id: string;
  isLowStock: boolean;
  name: string;
  onHandQuantity: number;
  reservedQuantity: number;
  sku: string;
  unit: string;
};

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

function cleanOptionalText(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

function resolveNamedEntity<T>(
  items: readonly T[],
  input: {
    id?: string | null;
    code?: string | null;
    query?: string | null;
  },
  descriptor: {
    entityLabel: string;
    missingInputError: string;
    getId: (item: T) => string;
    getCode: (item: T) => string;
    getName: (item: T) => string;
  },
): { match: T | null; candidates?: T[]; error?: string } {
  const id = cleanOptionalText(input.id);
  if (id) {
    const found = items.find((item) => descriptor.getId(item) === id) ?? null;
    return found
      ? { match: found }
      : { match: null, error: `ไม่พบ${descriptor.entityLabel}รหัสอ้างอิง ${id}` };
  }

  const code = cleanOptionalText(input.code);
  if (code) {
    const normalizedCode = normalizeText(code);
    const found =
      items.find((item) => normalizeText(descriptor.getCode(item)) === normalizedCode) ?? null;
    return found
      ? { match: found }
      : { match: null, error: `ไม่พบ${descriptor.entityLabel}รหัส ${code}` };
  }

  const query = cleanOptionalText(input.query);
  if (!query) {
    return { match: null, error: descriptor.missingInputError };
  }

  const normalizedQuery = normalizeText(query);
  const exactMatch = items.find(
    (item) =>
      normalizeText(descriptor.getName(item)) === normalizedQuery ||
      normalizeText(descriptor.getCode(item)) === normalizedQuery,
  );
  if (exactMatch) {
    return { match: exactMatch };
  }

  const partialMatches = items.filter(
    (item) =>
      normalizeText(descriptor.getName(item)).includes(normalizedQuery) ||
      normalizeText(descriptor.getCode(item)).includes(normalizedQuery),
  );

  if (partialMatches.length === 1) {
    return { match: partialMatches[0] };
  }

  if (partialMatches.length > 1) {
    const candidates = partialMatches.slice(0, 5);
    const names = candidates
      .map((item) => `${descriptor.getName(item)} (${descriptor.getCode(item)})`)
      .join(", ");
    return {
      match: null,
      candidates,
      error: `พบ${descriptor.entityLabel}ที่ตรงกับ "${query}" หลายรายการ: ${names}`,
    };
  }

  return {
    match: null,
    error: `ไม่พบ${descriptor.entityLabel}ที่ตรงกับ "${query}"`,
  };
}

/**
 * Resolves a customer by ID, customer code, or name query.
 */
export function resolveCustomerMatch<T extends AgentCustomerCandidate>(
  customers: readonly T[],
  input: {
    customerId?: string | null;
    customerCode?: string | null;
    customerQuery?: string | null;
  },
): { customer: T | null; candidates?: T[]; error?: string } {
  const result = resolveNamedEntity(
    customers,
    {
      id: input.customerId,
      code: input.customerCode,
      query: input.customerQuery,
    },
    {
      entityLabel: "ร้านค้า",
      missingInputError: "กรุณาระบุร้านค้า (customerId, customerCode หรือ customerQuery)",
      getId: (customer) => customer.id,
      getCode: (customer) => customer.code,
      getName: (customer) => customer.name,
    },
  );

  return {
    customer: result.match,
    ...(result.candidates ? { candidates: result.candidates } : {}),
    ...(result.error ? { error: result.error } : {}),
  };
}

/**
 * Resolves a product by ID, SKU, or name query.
 */
export function resolveProductMatch<T extends AgentProductCandidate>(
  products: readonly T[],
  input: {
    productId?: string | null;
    sku?: string | null;
    productQuery?: string | null;
  },
): { product: T | null; candidates?: T[]; error?: string } {
  const result = resolveNamedEntity(
    products,
    {
      id: input.productId,
      code: input.sku,
      query: input.productQuery,
    },
    {
      entityLabel: "สินค้า",
      missingInputError: "กรุณาระบุสินค้า (productId, sku หรือ productQuery)",
      getId: (product) => product.id,
      getCode: (product) => product.sku,
      getName: (product) => product.name,
    },
  );

  return {
    product: result.match,
    ...(result.candidates ? { candidates: result.candidates } : {}),
    ...(result.error ? { error: result.error } : {}),
  };
}

/**
 * Resolves a product's sale unit by ID, label, or default sale unit.
 */
export function resolveSaleUnitMatch(
  product: Pick<AgentProductCandidate, "name" | "saleUnits" | "unit">,
  input: {
    saleUnitId?: string | null;
    saleUnitLabel?: string | null;
  },
): { saleUnit: AgentSaleUnitOption | null; error?: string } {
  const units = product.saleUnits;
  if (units.length === 0) {
    return { saleUnit: null };
  }

  const saleUnitId = cleanOptionalText(input.saleUnitId);
  if (saleUnitId) {
    const byId = units.find((unit) => unit.id === saleUnitId) ?? null;
    return byId
      ? { saleUnit: byId }
      : { saleUnit: null, error: `ไม่พบหน่วยขาย ${saleUnitId} ของสินค้า ${product.name}` };
  }

  const label = cleanOptionalText(input.saleUnitLabel);
  if (label) {
    const normalizedLabel = normalizeText(label);
    const byLabel =
      units.find((unit) => normalizeText(unit.label) === normalizedLabel) ??
      units.find((unit) => normalizeText(unit.label).includes(normalizedLabel)) ??
      null;

    if (!byLabel) {
      return {
        saleUnit: null,
        error: `ไม่พบหน่วยขาย "${label}" สำหรับสินค้า ${product.name}`,
      };
    }

    return { saleUnit: byLabel };
  }

  const defaultUnit = units.find((unit) => unit.isDefault) ?? units[0];
  return { saleUnit: defaultUnit };
}

/**
 * Resolves the unit price using an explicit override first, then customer pricing.
 */
export function resolveItemUnitPrice(input: {
  explicitUnitPrice?: number | null;
  customerPriceByKey: Record<string, number>;
  productId: string;
  saleUnitId: string | null;
}): { unitPrice: number | null; priceSource: "explicit" | "customer_price" | "missing" } {
  if (
    input.explicitUnitPrice !== null &&
    input.explicitUnitPrice !== undefined &&
    Number.isFinite(input.explicitUnitPrice) &&
    input.explicitUnitPrice > 0
  ) {
    return {
      unitPrice: Number(input.explicitUnitPrice),
      priceSource: "explicit",
    };
  }

  const unitPriceBySaleUnit =
    input.saleUnitId && Number.isFinite(input.customerPriceByKey[input.saleUnitId])
      ? Number(input.customerPriceByKey[input.saleUnitId])
      : null;

  if (unitPriceBySaleUnit !== null && unitPriceBySaleUnit > 0) {
    return {
      unitPrice: unitPriceBySaleUnit,
      priceSource: "customer_price",
    };
  }

  const unitPriceByProduct = Number.isFinite(input.customerPriceByKey[input.productId])
    ? Number(input.customerPriceByKey[input.productId])
    : null;

  if (unitPriceByProduct !== null && unitPriceByProduct > 0) {
    return {
      unitPrice: unitPriceByProduct,
      priceSource: "customer_price",
    };
  }

  return {
    unitPrice: null,
    priceSource: "missing",
  };
}

/**
 * Formats active products with available stock and low-stock indicators.
 */
export function buildAgentStockList(
  products: readonly AgentStockInput[],
  options?: {
    lowStockThreshold?: number;
    query?: string | null;
    onlyLowStock?: boolean;
  },
): AgentStockItem[] {
  const threshold = Number.isFinite(options?.lowStockThreshold)
    ? Number(options?.lowStockThreshold)
    : DEFAULT_LOW_STOCK_THRESHOLD;
  const normalizedQuery = normalizeText(cleanOptionalText(options?.query));
  const onlyLowStock = Boolean(options?.onlyLowStock);

  const items: AgentStockItem[] = [];

  for (const product of products) {
    if (!product.isActive) {
      continue;
    }

    const availableQuantity = Number(product.onHandQuantity) - Number(product.reservedQuantity);
    const isLowStock = availableQuantity <= threshold;

    if (onlyLowStock && !isLowStock) {
      continue;
    }

    if (
      normalizedQuery &&
      !normalizeText(product.name).includes(normalizedQuery) &&
      !normalizeText(product.sku).includes(normalizedQuery) &&
      !normalizeText(product.categoryName ?? "").includes(normalizedQuery)
    ) {
      continue;
    }

    items.push({
      availableQuantity,
      categoryName: product.categoryName ?? null,
      id: product.id,
      isLowStock,
      name: product.name,
      onHandQuantity: Number(product.onHandQuantity),
      reservedQuantity: Number(product.reservedQuantity),
      sku: product.sku,
      unit: product.unit,
    });
  }

  return items;
}
