// Converts an admin order object into plain, display-ready receipt data.
//
// Pure function: no React, DOM or printing. The ThermalReceipt component and
// any future print mechanism (window.print, a local print bridge, ESC/POS)
// consume the object returned here, so the receipt content is defined once.
//
// Only fields confirmed in the live schema and returned by the admin order
// endpoints are read (orders, users.name/phone, order_items with
// food_items.name). Taxes, charges, discounts and customer instructions do not
// exist in the schema and are deliberately not produced.

import {
  RECEIPT_BRAND_NAME,
  RECEIPT_CANTEEN_NAME,
  RECEIPT_FOOTER_LINES,
} from "./receiptConstants";

import {
  formatMoney,
  formatOrderId,
  formatPaise,
  formatPaymentMethod,
  formatPaymentStatus,
  formatPhone,
  formatReceiptDateTime,
  formatToken,
  itemsSubtotalPaise,
  lineTotalPaise,
  toPaise,
} from "./receiptFormat";

const text = (value) =>
  value === null || value === undefined ? "" : String(value).trim();

const buildItems = (orderItems) =>
  (Array.isArray(orderItems) ? orderItems : []).map((item, index) => {
    const quantity = Number(item?.quantity);

    return {
      key: item?.id ?? `item-${index}`,
      name: text(item?.food_items?.name) || "Item",
      quantity: Number.isInteger(quantity) && quantity > 0 ? quantity : 0,
      unitPrice: formatMoney(item?.price_at_time),
      lineTotal: formatPaise(lineTotalPaise(item)),
    };
  });

// Refund block only when the order actually carries refund data.
const buildRefund = (order) => {
  const amountPaise = toPaise(order?.refund_amount);
  const isRefunded = order?.status === "Refunded";

  if (amountPaise === null && !isRefunded && !order?.refund_id) return null;

  return {
    amount: amountPaise !== null ? formatPaise(amountPaise) : "",
    type: formatPaymentStatus(order?.refund_type),
    status: formatPaymentStatus(order?.refund_status),
    reason: text(order?.refund_reason),
    refundedAt: formatReceiptDateTime(order?.refunded_at),
  };
};

export const buildReceiptData = (order) => {
  if (!order || typeof order !== "object") return null;

  const items = buildItems(order.order_items);
  const customerName = text(order.user?.name);
  const customerPhone = formatPhone(order.user?.phone);
  const cancelReason = order.status === "Rejected" ? text(order.cancel_reason) : "";

  return {
    brandName: RECEIPT_BRAND_NAME,
    canteenName: RECEIPT_CANTEEN_NAME,

    orderId: formatOrderId(order.id),
    token: formatToken(order.token_number),
    orderedAt: formatReceiptDateTime(order.created_at),
    status: text(order.status),
    cancelReason,

    customer:
      customerName || customerPhone
        ? { name: customerName, phone: customerPhone }
        : null,

    items,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal: formatPaise(itemsSubtotalPaise(order.order_items)),
    total: formatMoney(order.total_amount),

    paymentMethod: formatPaymentMethod(order.payment_method),
    paymentStatus: formatPaymentStatus(order.payment_status),

    refund: buildRefund(order),

    footerLines: [...RECEIPT_FOOTER_LINES],
  };
};
