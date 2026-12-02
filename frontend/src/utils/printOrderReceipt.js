import Swal from "sweetalert2";
import { printReceipt } from "./printReceipt";
import { RECEIPT_PRINT_MODES } from "../components/receipt/receiptConstants";

// Admin "Print Receipt" action, shared by Live Orders and Order History.
//
// Prints in A4 mode (the current HP Ink Tank test setup). On failure it shows
// the same dialog style as utils/showErrorModal.js, but with print-specific
// wording: describeError() (used by showErrorModal) is built for API failures
// and would describe any non-HTTP error as "Couldn't reach CampusCraves",
// which is wrong for a printing problem. Raw error text is never shown.
export function printOrderReceipt(order) {
  return printReceipt(order, { mode: RECEIPT_PRINT_MODES.A4 }).catch((err) => {
    console.error("Failed to print receipt:", err);

    return Swal.fire({
      icon: "error",
      title: "That didn't go through",
      text: "Couldn't prepare this receipt for printing. Please try again.",
      confirmButtonColor: "#2563eb",
      confirmButtonText: "OK",
    });
  });
}

export default printOrderReceipt;
