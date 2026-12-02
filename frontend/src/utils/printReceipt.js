// Browser-native receipt printing (window.print()).
//
// The receipt is rendered into an isolated, hidden, same-origin <iframe> and
// that iframe's window is printed. Why an iframe instead of printing the app
// page:
//   - The rest of the application is never part of the print document, so
//     nothing has to be hidden with global print CSS.
//   - The @page size/margin rules live only in the iframe, so they cannot
//     affect any other page or print in the app.
//   - The receipt CSS is injected inline (Vite `?inline`), so styles are
//     guaranteed to be present before print() is called.
//
// Receipt content comes from buildReceiptData() + <ThermalReceipt />, which
// know nothing about printing; a future print bridge can reuse them as-is.
// No packages, no printer SDK, no bridge.

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

import ThermalReceipt from "../components/receipt/ThermalReceipt";
import { buildReceiptData } from "../components/receipt/buildReceiptData";
import {
  RECEIPT_DEFAULT_PRINT_MODE,
  RECEIPT_PAPER_WIDTH_MM,
  RECEIPT_PRINT_MODES,
} from "../components/receipt/receiptConstants";
import receiptCss from "../components/receipt/thermalReceipt.css?inline";
import receiptPrintCss from "../components/receipt/thermalReceiptPrint.css?inline";

const PX_PER_MM = 96 / 25.4;

// Safety net only. Desktop Chrome/Edge/Firefox fire `afterprint` when the
// dialog closes (Print or Cancel), which is the normal cleanup path. Some
// browsers (notably Safari / mobile) return from print() immediately and
// may not fire it for an iframe; the print preview has been captured by then,
// so removing the iframe a while later is safe.
const FALLBACK_CLEANUP_MS = 60_000;

// One receipt print at a time. Starting a new one cleans up the previous
// print root first so nothing is ever left behind in the DOM.
let activeJob = null;

const nextFrame = () =>
  new Promise((resolve) => window.requestAnimationFrame(() => resolve()));

// Exact sheet for a thermal printer, or an A4 sheet with the receipt kept at
// its true 80mm width (top-left) for testing on a regular printer.
const pageCssFor = (mode, contentHeightPx) => {
  if (mode === RECEIPT_PRINT_MODES.THERMAL) {
    const heightMm = Math.ceil(contentHeightPx / PX_PER_MM) + 4;
    return `@page { size: ${RECEIPT_PAPER_WIDTH_MM}mm ${heightMm}mm; margin: 0; }`;
  }

  return "@page { size: A4 portrait; margin: 5mm; }";
};

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);

/**
 * Print a receipt for an admin order object.
 *
 * Resolves once the print dialog has closed and the temporary print root has
 * been removed. Rejects (with nothing left in the DOM) if the receipt cannot
 * be prepared.
 *
 * @param {object} order   Admin order (same shape the admin lists return).
 * @param {{ mode?: "a4" | "thermal" }} [options]
 */
export function printReceipt(order, { mode = RECEIPT_DEFAULT_PRINT_MODE } = {}) {
  const data = buildReceiptData(order);

  if (!data) {
    return Promise.reject(new Error("No order data to print."));
  }

  if (!Object.values(RECEIPT_PRINT_MODES).includes(mode)) {
    return Promise.reject(new Error(`Unknown receipt print mode: ${mode}`));
  }

  if (activeJob) activeJob.cleanup();

  return new Promise((resolve, reject) => {
    const previouslyFocused = document.activeElement;

    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("tabindex", "-1");
    iframe.title = "Receipt print";
    Object.assign(iframe.style, {
      position: "fixed",
      top: "0",
      left: "-10000px",
      width: `${RECEIPT_PAPER_WIDTH_MM}mm`,
      height: "0",
      border: "0",
    });

    let root = null;
    let fallbackTimer = null;
    let done = false;

    const job = {};

    const cleanup = () => {
      if (done) return;
      done = true;

      window.clearTimeout(fallbackTimer);

      try {
        iframe.contentWindow?.removeEventListener("afterprint", cleanup);
      } catch {
        // Window already gone.
      }

      try {
        root?.unmount();
      } catch {
        // Nothing mounted.
      }

      iframe.remove();

      if (activeJob === job) activeJob = null;

      if (previouslyFocused && typeof previouslyFocused.focus === "function") {
        previouslyFocused.focus({ preventScroll: true });
      }

      resolve();
    };

    job.cleanup = cleanup;
    activeJob = job;

    const fail = (error) => {
      cleanup();
      reject(error);
    };

    (async () => {
      try {
        document.body.appendChild(iframe);

        const win = iframe.contentWindow;
        const doc = iframe.contentDocument;

        if (!win || !doc) throw new Error("Could not create the print frame.");

        doc.open();
        doc.write(
          "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
            `<title>Receipt ${escapeHtml(data.orderId)}</title>` +
            "</head><body><div id=\"receipt-print-root\"></div></body></html>"
        );
        doc.close();

        const style = doc.createElement("style");
        style.textContent = `${receiptCss}\n${receiptPrintCss}`;
        doc.head.appendChild(style);

        const container = doc.getElementById("receipt-print-root");
        root = createRoot(container);

        // Render synchronously so the receipt exists before measuring/printing.
        flushSync(() => {
          root.render(createElement(ThermalReceipt, { data }));
        });

        // Let layout settle (fonts are system monospace, but wait anyway).
        if (doc.fonts?.ready) await doc.fonts.ready;
        await nextFrame();
        await nextFrame();

        if (done) return; // Superseded by a newer print while preparing.

        const pageStyle = doc.createElement("style");
        pageStyle.textContent = pageCssFor(mode, container.scrollHeight);
        doc.head.appendChild(pageStyle);

        win.addEventListener("afterprint", cleanup);
        fallbackTimer = window.setTimeout(cleanup, FALLBACK_CLEANUP_MS);

        win.focus();
        // Blocks until the dialog closes in desktop Chrome/Edge/Firefox; the
        // `afterprint` listener does the cleanup either way.
        win.print();
      } catch (error) {
        fail(error);
      }
    })();
  });
}
