// Pure formatting helpers for receipts.
//
// No React, DOM or printing code lives here, so the same helpers can be
// reused by the on-screen receipt, window.print(), or a future print bridge.
// Money is handled in integer paise so line totals and subtotals are never
// added as floats.

import {
  PAYMENT_METHOD_LABELS,
  RECEIPT_LOCALE,
  RECEIPT_ORDER_ID_OFFSET,
  RECEIPT_ORDER_ID_PREFIX,
  RECEIPT_TIME_ZONE,
} from "./receiptConstants";

const RUPEE_AMOUNT_PATTERN = /^-?\d+(\.\d+)?$/;

// Rupees (number or numeric string, as Supabase returns `numeric`) -> integer
// paise. Returns null for anything that is not a finite amount.
export const toPaise = (value) => {
  if (value === null || value === undefined || value === "") return null;

  const text = typeof value === "number"
    ? (Number.isFinite(value) ? value.toFixed(2) : "")
    : String(value).trim();

  if (!RUPEE_AMOUNT_PATTERN.test(text)) return null;

  return Math.round(Number(text) * 100);
};

// Integer paise -> "₹123.45".
export const formatPaise = (paise) => {
  const safe = Number.isInteger(paise) ? paise : 0;
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  return `${sign}₹${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
};

// Rupees -> "₹123.45" (invalid input renders as ₹0.00).
export const formatMoney = (value) => formatPaise(toPaise(value) ?? 0);

// price_at_time × quantity, in paise.
export const lineTotalPaise = (item) => {
  const unit = toPaise(item?.price_at_time) ?? 0;
  const qty = Number.isInteger(Number(item?.quantity)) ? Number(item.quantity) : 0;
  return unit * Math.max(qty, 0);
};

// Sum of item line totals, in paise.
export const itemsSubtotalPaise = (items) =>
  (Array.isArray(items) ? items : []).reduce(
    (sum, item) => sum + lineTotalPaise(item),
    0
  );

// Same format as the customer PDF receipt: #CC{10000 + id}.
export const formatOrderId = (id) => {
  const numeric = Number(id);
  if (!Number.isInteger(numeric)) return "#—";
  return `#${RECEIPT_ORDER_ID_PREFIX}${RECEIPT_ORDER_ID_OFFSET + numeric}`;
};

// Same format as the admin cards: two-digit padded token.
export const formatToken = (tokenNumber) => {
  if (tokenNumber === null || tokenNumber === undefined || tokenNumber === "") {
    return "—";
  }
  return `#${String(tokenNumber).padStart(2, "0")}`;
};

// IST date/time, e.g. "02 Dec 2026, 01:05 pm". Empty string when missing or
// invalid, so the caller can omit the line.
export const formatReceiptDateTime = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleString(RECEIPT_LOCALE, {
    timeZone: RECEIPT_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
};

export const formatPaymentMethod = (method) =>
  PAYMENT_METHOD_LABELS[method] || (method ? String(method) : "");

// "PARTIALLY_REFUNDED" -> "Partially Refunded".
export const formatPaymentStatus = (status) => {
  if (!status) return "";
  return String(status)
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
};

// Phone only when a real value exists; never invents a placeholder.
export const formatPhone = (phone) => {
  const text = phone === null || phone === undefined ? "" : String(phone).trim();
  if (!text) return "";
  return /^\d{10}$/.test(text) ? `+91 ${text}` : text;
};
