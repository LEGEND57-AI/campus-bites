// Centralized receipt constants.
//
// The live schema has no canteen/college table, so the canteen name lives
// here as a single temporary constant. When a canteen/settings source exists,
// replace these values (or read them from that source) without touching the
// receipt component or the print mechanism.

export const RECEIPT_BRAND_NAME = "CampusCraves";

export const RECEIPT_CANTEEN_NAME = "Main Cafeteria";

export const RECEIPT_FOOTER_LINES = Object.freeze([
  "Thank you! Collect your order when your token is called.",
  "This is a computer generated receipt.",
]);

// Matches the existing customer PDF receipt (utils/downloadReceipt.js).
export const RECEIPT_ORDER_ID_PREFIX = "CC";
export const RECEIPT_ORDER_ID_OFFSET = 10000;

export const RECEIPT_TIME_ZONE = "Asia/Kolkata";
export const RECEIPT_LOCALE = "en-IN";

// 80mm thermal paper; ~72mm is the usual printable width.
export const RECEIPT_PAPER_WIDTH_MM = 80;
export const RECEIPT_PRINTABLE_WIDTH_MM = 72;

// Print page modes (used by utils/printReceipt.js):
//   "a4"      - A4 page, receipt stays exactly 80mm wide at the top-left.
//               For testing on a regular printer (HP Ink Tank).
//   "thermal" - page is exactly 80mm wide and as tall as the receipt, no
//               margins. For an 80mm thermal receipt printer.
// Switch this single value when the thermal printer is in use.
export const RECEIPT_PRINT_MODES = Object.freeze({ A4: "a4", THERMAL: "thermal" });
export const RECEIPT_DEFAULT_PRINT_MODE = RECEIPT_PRINT_MODES.A4;

export const PAYMENT_METHOD_LABELS = Object.freeze({
  CASH: "Cash",
  RAZORPAY: "Online (Razorpay)",
});
