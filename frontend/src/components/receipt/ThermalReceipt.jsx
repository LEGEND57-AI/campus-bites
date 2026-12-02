import "./thermalReceipt.css";

// Display-only 80mm POS-style receipt (high-contrast design).
//
// Takes the plain object from buildReceiptData(); it never reads the raw
// order, never fetches data and never prints. Optional lines (phone, cancel
// reason, refund) render only when the data has them. All amounts and
// calculations come from buildReceiptData unchanged: line totals are
// price_at_time x quantity, Grand Total is the order's total_amount.

// "Label : Value" row. The colon column position is set per section in CSS.
const Row = ({ label, value }) => (
  <div className="thermal-receipt__kv">
    <span className="thermal-receipt__kv-label">{label}</span>
    <span className="thermal-receipt__kv-colon">:</span>
    <span className="thermal-receipt__kv-value">{value}</span>
  </div>
);

const Dashed = () => <hr className="thermal-receipt__dashed" />;
const Double = () => <hr className="thermal-receipt__double" />;

const ThermalReceipt = ({ data }) => {
  if (!data) return null;

  const { customer, refund } = data;

  return (
    <div className="thermal-receipt" aria-label={`Receipt ${data.orderId}`}>
      {/* HEADER */}
      <header className="thermal-receipt__header">
        <p className="thermal-receipt__brand">{data.brandName}</p>
        <p className="thermal-receipt__canteen">{data.canteenName}</p>
        <p className="thermal-receipt__doc-title">Order Receipt</p>
      </header>

      <Dashed />

      {/* TOKEN */}
      <section className="thermal-receipt__token-box">
        <p className="thermal-receipt__token-label">Token</p>
        <p className="thermal-receipt__token">{data.token}</p>
        {data.status && (
          <p className="thermal-receipt__status">{data.status}</p>
        )}
      </section>

      <Dashed />

      {/* ORDER DETAILS */}
      <section className="thermal-receipt__details">
        <Row label="Order ID" value={data.orderId} />
        {data.orderedAt && <Row label="Date" value={data.orderedAt} />}
        {customer?.name && <Row label="Customer" value={customer.name} />}
        {customer?.phone && <Row label="Phone" value={customer.phone} />}
        {data.cancelReason && <Row label="Reason" value={data.cancelReason} />}
      </section>

      <Dashed />

      {/* ORDER ITEMS */}
      <section>
        <div className="thermal-receipt__items-head">
          <span>Item</span>
          <span className="thermal-receipt__qty">Qty</span>
          <span className="thermal-receipt__amount">Amount</span>
        </div>

        {data.items.length === 0 ? (
          <div className="thermal-receipt__item">
            <span className="thermal-receipt__item-name">No items</span>
          </div>
        ) : (
          data.items.map((item) => (
            <div className="thermal-receipt__item" key={item.key}>
              <span className="thermal-receipt__item-name">{item.name}</span>
              <span className="thermal-receipt__qty">{item.quantity}</span>
              <span className="thermal-receipt__amount">{item.lineTotal}</span>
            </div>
          ))
        )}
      </section>

      <Dashed />

      {/* TOTALS */}
      <div className="thermal-receipt__subtotal">
        <span>Subtotal ({data.itemCount} items)</span>
        <span>{data.subtotal}</span>
      </div>

      <Double />

      <div className="thermal-receipt__grand-total">
        <span>Grand Total</span>
        <span>{data.total}</span>
      </div>

      <Double />

      {/* PAYMENT DETAILS */}
      <section
        className={`thermal-receipt__payment${refund ? " thermal-receipt__payment--refund" : ""}`}
      >
        <p className="thermal-receipt__section-title">Payment Details</p>
        {data.paymentMethod && <Row label="Method" value={data.paymentMethod} />}
        {data.paymentStatus && <Row label="Status" value={data.paymentStatus} />}

        {refund && (
          <>
            {refund.amount && <Row label="Refunded" value={refund.amount} />}
            {refund.type && <Row label="Refund Type" value={refund.type} />}
            {refund.status && <Row label="Refund Status" value={refund.status} />}
            {refund.refundedAt && <Row label="Refund Date" value={refund.refundedAt} />}
            {refund.reason && <Row label="Reason" value={refund.reason} />}
          </>
        )}
      </section>

      <Dashed />

      {/* FOOTER */}
      <footer className="thermal-receipt__footer">
        <p className="thermal-receipt__thanks">Thank You!</p>
        <p className="thermal-receipt__collect">
          Please collect your order when your token is called.
        </p>
        <p className="thermal-receipt__powered">Powered by {data.brandName}</p>
      </footer>
    </div>
  );
};

export default ThermalReceipt;
