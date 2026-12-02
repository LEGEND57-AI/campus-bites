import { useEffect, useRef, useState } from "react";
import { MoreVertical, Printer } from "lucide-react";
import { printOrderReceipt } from "../../utils/printOrderReceipt";

// Small three-dot action menu for an admin order card.
//
// Self-contained (its own `relative` wrapper and absolutely positioned
// dropdown) so it can be dropped into existing free space on a card without
// changing the card's own layout. Button styling matches the existing
// three-dot button in Admin Order History (HistoryCard.jsx).

// `floating`: position the menu absolutely (top-right of the nearest
// positioned ancestor) so it takes no space in the card's flow.
const OrderActionsMenu = ({ order, className = "", floating = false }) => {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    const handleClickOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handlePrint = () => {
    setOpen(false);
    printOrderReceipt(order);
  };

  return (
    <div
      ref={menuRef}
      data-receipt-menu
      className={`${floating ? "absolute top-0 right-0 z-10" : "relative"} shrink-0 ${className}`}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={`Actions for token ${order?.token_number ?? order?.id ?? ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
      >
        <MoreVertical size={17} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1 w-44 bg-white rounded-xl shadow-xl border border-slate-100 py-1.5 z-50"
        >
          <button
            type="button"
            role="menuitem"
            onClick={handlePrint}
            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-slate-600 hover:bg-blue-50 hover:text-blue-600 transition"
          >
            <Printer size={15} /> Print Receipt
          </button>
        </div>
      )}
    </div>
  );
};

export default OrderActionsMenu;
