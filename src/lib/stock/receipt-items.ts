export type StockReceiptDraft = { quantity: string; bonusQuantity: string; unitCost: string };
export type StockReceiptItemInput = {
  productId: string;
  quantityReceived: number;
  unit: string;
  unitCost: number;
  isBonus?: boolean;
};

function validNumber(value: number, precision: number, max: number) {
  const scaled = value * precision;
  return Number.isFinite(value) && value >= 0 && value <= max && Math.abs(scaled - Math.round(scaled)) < 0.00001;
}

export function getReceiptAmounts(quantity: number, bonusQuantity: number, unitCost: number) {
  if (!validNumber(quantity, 1000, 999999999.999) || !validNumber(bonusQuantity, 1000, 999999999.999)
    || !validNumber(unitCost, 100, 9999999999.99)) throw new Error("จำนวนหรือราคาต่อหน่วยไม่ถูกต้อง");
  const receivedQuantity = Math.round((quantity + bonusQuantity) * 1000) / 1000;
  const total = Math.round(Math.round(quantity * 1000) * Math.round(unitCost * 100) / 1000) / 100;
  return { receivedQuantity, total, averageCost: receivedQuantity > 0 ? total / receivedQuantity : 0 };
}

export function isStockReceiptItem(value: unknown): value is StockReceiptItemInput {
  if (!value || typeof value !== "object") return false;
  const item = value as StockReceiptItemInput;
  return typeof item.productId === "string" && item.productId.length > 0
    && typeof item.unit === "string" && item.unit.trim().length > 0
    && validNumber(item.quantityReceived, 1000, 999999999.999) && item.quantityReceived > 0
    && validNumber(item.unitCost, 100, 9999999999.99)
    && (item.isBonus === undefined || typeof item.isBonus === "boolean")
    && (!item.isBonus || item.unitCost === 0);
}

export function buildStockReceiptItems(products: { id: string; unit: string }[], drafts: Record<string, StockReceiptDraft>): StockReceiptItemInput[] {
  return Object.entries(drafts).flatMap(([productId, draft]) => {
    const product = products.find((item) => item.id === productId);
    if (!product) throw new Error("ไม่พบสินค้าที่เลือก");
    const quantity = Number(draft.quantity);
    const bonusQuantity = Number(draft.bonusQuantity);
    const unitCost = Number(draft.unitCost);
    const { receivedQuantity } = getReceiptAmounts(quantity, bonusQuantity, unitCost);
    if (receivedQuantity <= 0 || (quantity > 0 && !draft.unitCost.trim())) throw new Error("กรุณาระบุจำนวนและราคาต่อหน่วยให้ครบถ้วน");
    return [
      ...(quantity > 0 ? [{ productId, quantityReceived: quantity, unit: product.unit, unitCost, isBonus: false }] : []),
      ...(bonusQuantity > 0 ? [{ productId, quantityReceived: bonusQuantity, unit: product.unit, unitCost: 0, isBonus: true }] : []),
    ];
  });
}
