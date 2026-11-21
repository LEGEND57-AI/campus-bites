import React, { useState, useRef, useEffect } from "react";
import { ArrowLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useCart } from "../context/CartContext";
import { useAuth } from "../context/AuthContext";
import { orderAPI } from "../services/api";
import ConfirmOrderModal from "../components/cart/ConfirmOrderModal";
import { paymentAPI } from "../services/api";
import { loadRazorpay } from "../utils/loadRazorpay";
import ErrorMessage from "../components/common/ErrorMessage";
import { describeError } from "../utils/errorMessage";

import Sidebar from "../components/dashboard/Sidebar";
import DashboardHeader from "../components/dashboard/DashboardHeader";
import MobileBottomNav from "../components/dashboard/MobileBottomNav";

import CartItem from "../components/cart/CartItem";
import OrderSummary from "../components/cart/OrderSummary";
import EmptyCart from "../components/cart/EmptyCart";


const IDEMPOTENCY_STORAGE_KEY = "campuscraves.cashOrderIdempotency";

// Canonical representation of the cart, mirroring cartFingerprint() in
// backend/routes/orders.js: only food item ids and quantities participate,
// sorted by id so the order items happen to sit in never changes the result,
// and prices are deliberately excluded because a menu price change between two
// attempts does not make it a different order.
//
// Used here to decide whether a stored idempotency key still describes the
// cart being submitted. The backend keeps its own copy of this check as the
// authority; this one only avoids reusing a key for a cart it never belonged
// to, which would otherwise be answered with the backend's 409.
const cartFingerprint = (cartItems) =>
  JSON.stringify(
    cartItems
      .map((item) => [Number(item.id), Number(item.quantity)])
      .sort((a, b) => a[0] - b[0])
  );

// sessionStorage can throw outright (Safari private mode, storage disabled by
// policy). Falling back to a module-scoped value keeps behaviour identical to
// the previous ref-based approach — durable within the tab's lifetime, lost on
// reload — rather than breaking checkout entirely.
let inMemoryIdempotency = null;

const readStoredIdempotency = () => {
  try {
    const raw = sessionStorage.getItem(IDEMPOTENCY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return inMemoryIdempotency;
  }
};

const writeStoredIdempotency = (value) => {
  inMemoryIdempotency = value;

  try {
    if (value === null) {
      sessionStorage.removeItem(IDEMPOTENCY_STORAGE_KEY);
    } else {
      sessionStorage.setItem(IDEMPOTENCY_STORAGE_KEY, JSON.stringify(value));
    }
  } catch {
    // The in-memory fallback above is already updated.
  }
};

// The key to use for this attempt: the stored one when the cart is unchanged,
// so a retry after a reload resolves to the order the first attempt may
// already have created instead of placing a second one. A changed cart is a
// genuinely different order and gets a fresh key.
const getIdempotencyKeyForCart = (fingerprint) => {
  const stored = readStoredIdempotency();

  if (stored && stored.key && stored.fingerprint === fingerprint) {
    return stored.key;
  }

  const key = crypto.randomUUID();

  writeStoredIdempotency({ fingerprint, key });

  return key;
};

// ---------------------------------------------------------------------------
// An online payment Razorpay has taken but the backend has not yet confirmed
//
// Razorpay hands the checkout handler three values once money has moved. The
// webhook may be creating the order at the same moment /verify is called, so
// /verify can answer "not finished yet" (409 ORDER_PENDING) -- and the network
// can fail on the way. Until /verify answers with the order, this payment is
// unresolved: the cart must stay, and the user must not be offered another
// checkout, or they pay twice for one order.
//
// The record is written to localStorage BEFORE /verify is first called, so a
// refresh, a closed tab or a crash at any point afterwards still finds it and
// resumes confirming the SAME payment instead of showing a fresh Pay button.
// Re-sending the same three values is safe: /verify is idempotent on the
// payment id (it returns the existing order, never a second one).
//
// It holds only what that needs, and is deleted the moment the payment is
// confirmed or refused:
//   - the three Razorpay values /verify requires. The signature cannot be left
//     out while /verify is the only way to ask about a payment; it is a proof
//     bound to this one payment that is useless without this student's
//     signed-in session, and it moves no money.
//   - the account it belongs to, and the order total and item names/quantities
//     the confirmation screen shows. Nothing else is kept: the verify body is
//     rebuilt from these when sent (see buildVerifyPayload).
//
// There is deliberately NO expiry. A payment that is not yet confirmed is
// resolved by the backend answering, never by the clock: a timer that
// re-enabled Pay would let a student pay a second time for an order that is
// merely late. See verifyWithRecovery for which answers release it.
//
// Same storage fallback as the idempotency key above: a throwing storage
// (private mode, disabled by policy) degrades to a module-scoped value that
// lasts until the page reloads.
// ---------------------------------------------------------------------------

const PENDING_PAYMENT_STORAGE_KEY = "campuscraves.pendingOnlinePayment";

// After the first attempt, re-send the same verification at most twice more,
// 3s apart. Each call already waits ~2.5s server-side for the webhook, and
// /payment/* is limited to 30 requests per student per 15 minutes, so this is
// deliberately short; past it the student gets "Check again" instead.
const VERIFY_RETRY_DELAYS_MS = [3000, 3000];

let inMemoryPendingPayment = null;

const readStoredPendingPayment = () => {
  try {
    const raw = localStorage.getItem(PENDING_PAYMENT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return inMemoryPendingPayment;
  }
};

const writeStoredPendingPayment = (value) => {
  inMemoryPendingPayment = value;

  try {
    if (value === null) {
      localStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
    } else {
      localStorage.setItem(PENDING_PAYMENT_STORAGE_KEY, JSON.stringify(value));
    }
  } catch {
    // The in-memory fallback above is already updated.
  }
};

// The unresolved payment belonging to this student, or null. A record that is
// malformed, or saved by a different account on a shared browser, is not this
// student's to resume and must not block their Pay button.
const readPendingPayment = (userId) => {
  const record = readStoredPendingPayment();

  if (!record || typeof record !== "object" || !userId) {
    return null;
  }

  const payment = record.payment;

  const wellFormed =
    payment &&
    typeof payment.razorpay_order_id === "string" &&
    typeof payment.razorpay_payment_id === "string" &&
    typeof payment.razorpay_signature === "string" &&
    Array.isArray(record.items);

  if (!wellFormed || record.userId !== userId) {
    return null;
  }

  return record;
};

// The exact body the checkout handler has always sent to /verify, rebuilt from
// the minimal record. The backend reads only the three Razorpay values (items
// are never trusted from the request), but the request is kept byte-for-byte
// what it was rather than changed as a side effect of persisting less.
const buildVerifyPayload = (record) => ({
  razorpay_order_id: record.payment.razorpay_order_id,
  razorpay_payment_id: record.payment.razorpay_payment_id,
  razorpay_signature: record.payment.razorpay_signature,

  paymentMethod: "RAZORPAY",

  items: record.items.map((item) => ({
    foodItemId: item.id,
    quantity: item.quantity,
  })),
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// "Not finished yet", as opposed to refused: the backend's own 409 for a
// payment whose order the webhook is still creating.
const isOrderPendingResponse = (error) =>
  error?.response?.status === 409 &&
  error?.response?.data?.code === "ORDER_PENDING";

// Asks the backend to confirm one payment, re-sending the SAME payload a
// bounded number of times while the answer is "not yet". It never creates a
// Razorpay order and never starts a payment; the only thing it can cause is the
// backend returning the order that already exists.
//
// Resolves, never rejects, to one of:
//   { outcome: "confirmed", order }  2xx with the order
//   { outcome: "pending" }           still unconfirmed: ORDER_PENDING, no
//                                    response (network/timeout), 5xx, 429, an
//                                    expired session (401/403), a missing route
//                                    (404), or a 2xx that did not carry an
//                                    order. The money is taken and none of
//                                    these say anything about it, so none may
//                                    be treated as a failed payment.
//   { outcome: "rejected", error }   the backend definitively refused it. Only
//                                    a 400 is that: every refusal /verify makes
//                                    itself (bad signature, no such intent,
//                                    wrong amount, payment failed/refunded) is
//                                    a 400. This is the one answer that lets the
//                                    student pay again.
//
// Only transient answers (ORDER_PENDING, no response, 5xx) are retried; the
// rest stop at once rather than hammer a limiter or a dead session.
const verifyWithRecovery = async (
  verifyPayload,
  retryDelays = VERIFY_RETRY_DELAYS_MS
) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const { data } = await paymentAPI.verifyPayment(verifyPayload);

      if (data?.order && typeof data.order === "object") {
        return { outcome: "confirmed", order: data.order };
      }

      // A 2xx without an order is not a confirmation we can show.
      return { outcome: "pending" };
    } catch (error) {
      const status = error?.response?.status;

      if (status === 400) {
        return { outcome: "rejected", error };
      }

      console.error("Payment confirmation not complete yet:", error);

      // Worth asking again: the order is on its way, or the request never got
      // a verdict. Anything else (429, 401/403, 404, ...) will not change in a
      // few seconds, so it stops here as "unconfirmed".
      const transient =
        isOrderPendingResponse(error) || !status || status >= 500;

      if (!transient) {
        return { outcome: "pending" };
      }
    }

    // Stop once the retry budget is spent.
    if (attempt >= retryDelays.length) {
      return { outcome: "pending" };
    }

    await wait(retryDelays[attempt]);
  }
};


const NewCart = () => {

  const navigate = useNavigate();

  const {
    items,
    total,
    updateQuantity,
    removeItem,
    clearCart,
    getItemCount,
  } = useCart();

  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [showConfirm, setShowConfirm] = useState(false);
  const [isPlacingOrder, setIsPlacingOrder] = useState(false);
  const [isVerifyingPayment, setIsVerifyingPayment] = useState(false);
  const [isStartingPayment, setIsStartingPayment] = useState(false);

  // Why the last checkout attempt failed. Shown under the order summary; never
  // retried automatically -- the user decides whether to try again.
  const [checkoutError, setCheckoutError] = useState(null);

  // Re-entrancy guard for the online-payment path, held in a ref rather than
  // relying on isStartingPayment: a setState is asynchronous, so two clicks
  // dispatched in the same tick would both observe the old value and both
  // create a Razorpay order. A ref is assigned synchronously and closes that
  // window. Each of those orders would carry a distinct payment id, so
  // orders.payment_id being unique would not stop the user paying twice.
  const onlinePaymentInFlightRef = useRef(false);

  const releaseOnlinePayment = () => {
    onlinePaymentInFlightRef.current = false;
    setIsStartingPayment(false);
  };

  const { user } = useAuth();
  const userId = user?.id ?? null;

  // The payment Razorpay has taken that /verify has not yet confirmed (see the
  // block above NewCart). Non-null disables online Pay and shows the notice;
  // the cash path is unaffected.
  const [unresolvedPayment, setUnresolvedPayment] = useState(null);
  const [isRecheckingPayment, setIsRecheckingPayment] = useState(false);

  const mountedRef = useRef(true);
  const itemsRef = useRef(items);
  const verificationInFlightRef = useRef(false);
  const resumedPaymentIdRef = useRef(null);

  itemsRef.current = items;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The single place a payment is confirmed or left unresolved. The checkout
  // handler, resume-on-load and "Check again" all come through here, so they can
  // never overlap and always settle the same way.
  //
  //   overlay  show the full-screen "Verifying Payment..." (checkout handler and
  //            a reload mid-verification) rather than the inline "Checking...".
  //   delays   the bounded retry schedule for this run.
  const runVerification = async (
    record,
    { overlay, delays = VERIFY_RETRY_DELAYS_MS }
  ) => {
    if (verificationInFlightRef.current) {
      return;
    }

    verificationInFlightRef.current = true;

    if (overlay) {
      setIsVerifyingPayment(true);
    } else {
      setIsRecheckingPayment(true);
    }

    let result;

    try {
      result = await verifyWithRecovery(buildVerifyPayload(record), delays);
    } catch (error) {
      // verifyWithRecovery does not reject. Should something unforeseen throw,
      // the payment is still unconfirmed -- never "failed".
      console.error(error);
      result = { outcome: "pending" };
    }

    verificationInFlightRef.current = false;

    if (result.outcome === "confirmed") {
      writeStoredPendingPayment(null);
      setUnresolvedPayment(null);
      setCheckoutError(null);

      // The cart is cleared only now that an order exists, and only if it still
      // holds what was paid for: a cart the student changed in the meantime is
      // theirs to keep.
      if (cartFingerprint(itemsRef.current) === cartFingerprint(record.items)) {
        clearCart();
      }

      // Not navigated if the student already left this page; the order is in
      // their Orders list.
      if (mountedRef.current) {
        navigate("/order-success", {
          state: {
            tokenNumber: result.order.token_number,
            total: record.total,
            paymentMethod: "RAZORPAY",
            items: record.items,
          },
        });
      }

      return;
    }

    setIsVerifyingPayment(false);
    setIsRecheckingPayment(false);

    if (result.outcome === "pending") {
      // Keep the record (so a reload still knows) and keep the checkout guard
      // held: this payment is unresolved, and no second one may be started.
      writeStoredPendingPayment({ ...record, status: "pending" });
      onlinePaymentInFlightRef.current = true;
      setIsStartingPayment(false);
      setCheckoutError(null);
      setUnresolvedPayment({ ...record, status: "pending" });

      return;
    }

    // Refused outright: nothing to keep waiting for, so the student is back on
    // the cart and a fresh attempt must be possible.
    console.error(result.error);

    writeStoredPendingPayment(null);
    setUnresolvedPayment(null);
    releaseOnlinePayment();

    // Fixed wording whatever the cause: Razorpay has already taken the payment
    // by the time this runs, so "try again" would invite a second charge.
    setCheckoutError(
      "We couldn't confirm your payment. If money was deducted, don't pay again — check your Orders page first."
    );
  };

  // A payment left unresolved by an earlier visit, a refresh, or a closed tab.
  // The record outlives the page, so the Pay button is withheld and the same
  // payment is re-confirmed instead of being offered again.
  useEffect(() => {
    if (!userId) {
      return;
    }

    const record = readPendingPayment(userId);

    if (!record) {
      return;
    }

    const paymentId = record.payment.razorpay_payment_id;

    // StrictMode re-runs effects in development; confirm each payment once.
    if (resumedPaymentIdRef.current === paymentId) {
      return;
    }

    resumedPaymentIdRef.current = paymentId;

    onlinePaymentInFlightRef.current = true;
    setUnresolvedPayment(record);

    if (record.status === "pending") {
      // Already went through the bounded retries on an earlier visit: one quiet
      // check, so opening the cart neither stalls nor spends the rate limit.
      runVerification(record, { overlay: false, delays: [] });
    } else {
      // The page went away while the first confirmation was still running.
      runVerification(record, { overlay: true });
    }
  }, [userId]);

  const handleRecheckPayment = () => {
    const record = unresolvedPayment || readPendingPayment(userId);

    if (record) {
      runVerification(record, { overlay: false, delays: [] });
    }
  };

  const packaging = items.length > 0 ? 10 : 0;
  const delivery = 0;
  const finalTotal = total;

  const handleCheckout = () => {

    if (paymentMethod === "cash") {

      setShowConfirm(true);

      return;

    }

    // Online Payment
    handleOnlinePayment();

  };

  const handleOnlinePayment = async () => {

    // Already creating an order, or a checkout modal is already open. Without
    // this a double-click opened two Razorpay checkouts for two separate
    // orders, and paying both produced two real charges.
    if (onlinePaymentInFlightRef.current) {
      return;
    }

    // A payment Razorpay has already taken is still being confirmed. Read from
    // storage rather than component state, so a reload or a second tab is
    // covered as well: starting another checkout now would charge twice for one
    // order.
    const unresolved = readPendingPayment(userId);

    if (unresolved) {
      setUnresolvedPayment(unresolved);

      return;
    }

    onlinePaymentInFlightRef.current = true;
    setIsStartingPayment(true);

    try {

      if (items.length === 0) {
        releaseOnlinePayment();
        return;
      }

      const payload = {

        items: items.map((item) => ({
          foodItemId: item.id,
          quantity: item.quantity,
        })),

      };

      const { data } =
        await paymentAPI.createOrder(payload);



      const options = {
        key: data.key,

        amount: data.order.amount,

        currency: data.order.currency,

        name: "CampusCraves",

        description: "Food Order",

        order_id: data.order.id,

        handler: async function (response) {

          // Razorpay has taken the money. Everything needed to confirm this
          // exact payment is recorded first, so no refresh or crash from here
          // on can lose track of it and offer a second Pay button.
          const record = {
            userId,

            payment: {
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            },

            // What the confirmation screen shows. It is also what the cart is
            // compared against when the order is confirmed (so a cart the
            // student changed meanwhile is not cleared), and what the verify
            // body's items are rebuilt from.
            total: finalTotal,
            items: items.map((item) => ({
              id: item.id,
              name: item.name,
              quantity: item.quantity,
            })),

            status: "verifying",
          };

          writeStoredPendingPayment(record);
          setUnresolvedPayment(record);

          // Confirms the order exists (the webhook may have created it first),
          // clears the cart and opens the confirmation screen -- or leaves the
          // payment unresolved. See runVerification.
          await runVerification(record, { overlay: true });

        },

        modal: {
          ondismiss: function () {
            // Checkout closed without paying: release the guard so the user
            // can start a genuinely new attempt.
            releaseOnlinePayment();

          },
        },

        theme: {
          color: "#2563eb",
        },
      };

      // checkout.js is no longer in index.html, so it is fetched here -- the
      // first point where it is actually needed. Idempotent and shared, so the
      // double-click guard above and this call cannot produce two script tags.
      // A rejection lands in the catch below, which already releases the guard.
      await loadRazorpay();

      if (!window.Razorpay) {
        throw Object.assign(
          new Error("Razorpay checkout script failed to load"),
          { isRazorpayLoadError: true }
        );
      }

      const razorpay = new window.Razorpay(options);

      razorpay.open();

      setCheckoutError(null);

    } catch (error) {

      setIsVerifyingPayment(false);

      // Order creation or checkout launch failed; nothing is open, so allow a
      // retry.
      releaseOnlinePayment();

      console.error(error);

      // The script-load case says so specifically -- "Failed to create payment
      // order" would be wrong, since the order was created and only the
      // checkout script was missing. Both branches are fixed text: nothing from
      // the underlying load event reaches the user.
      setCheckoutError(
        error?.isRazorpayLoadError
          ? "Could not load the payment gateway. Please check your connection and try again."
          : describeError(error, "Couldn't start the payment. Please try again.")
      );

    }



  };

  const handlePlaceOrder = async () => {

    try {

      setIsPlacingOrder(true);

      // Held in sessionStorage rather than a ref so it survives a reload.
      // Previously a timeout mid-submit followed by a refresh minted a new key
      // and placed a second order, because the cart itself is restored from
      // localStorage and was still there to resubmit.
      const idempotencyKey = getIdempotencyKeyForCart(cartFingerprint(items));

      const payload = {

        items: items.map((item) => ({
          foodItemId: item.id,
          quantity: item.quantity,
        })),

        paymentMethod:
          paymentMethod === "cash"
            ? "CASH"
            : "RAZORPAY",

        idempotencyKey,

      };

      const { data } =
        await orderAPI.placeOrder(payload);

      // The attempt concluded, so the next checkout starts a new one. Cleared
      // before clearCart() below, since clearing the cart changes the
      // fingerprint and a stale entry would only ever be a dead record.
      writeStoredIdempotency(null);

      setCheckoutError(null);

      clearCart();

      setShowConfirm(false);

      navigate("/order-success", {
        state: {
          tokenNumber: data.order.token_number,
          total: finalTotal,
          paymentMethod:
            paymentMethod === "cash"
              ? "CASH"
              : "RAZORPAY",
          items: items.map((item) => ({
            id: item.id,
            name: item.name,
            quantity: item.quantity,
          })),
        },
      });

    }

    catch (error) {

      console.error(error);

      // Retire the key only when the server gave a definitive client-side
      // answer (bad request, or this key already belongs to a different
      // order) — in those cases no order was created for this payload and the
      // next attempt is genuinely new. After a server error or a network
      // failure the order may in fact have been created, so the key is kept
      // and a retry resolves to that same order instead of duplicating it.
      const status = error.response?.status;

      if (typeof status === "number" && status >= 400 && status < 500) {
        writeStoredIdempotency(null);
      }

      // ConfirmOrderModal sits over the page and has no error slot, so it is
      // closed to reveal the message. Placing the order again reuses the kept
      // idempotency key, so it cannot create a duplicate.
      setShowConfirm(false);
      setCheckoutError(
        describeError(error, "Couldn't place your order. Please try again.")
      );

    }

    finally {

      setIsPlacingOrder(false);

    }

  };

  if (isVerifyingPayment) {
    return (
      <div className="min-h-screen bg-[#F4F7FC] flex items-center justify-center">

        <div className="bg-white rounded-[32px] shadow-xl p-10 text-center max-w-md w-full">

          <div
            className="
            w-16
            h-16
            mx-auto
            rounded-full
            border-4
            border-blue-200
            border-t-blue-600
            animate-spin
          "
          />

          <h2 className="mt-8 text-2xl font-bold text-slate-900">
            Verifying Payment...
          </h2>

          <p className="mt-3 text-slate-500 leading-7">
            Please wait while we verify your payment and create your order.
          </p>

        </div>

      </div>
    );
  }


  return (

    <div className="min-h-screen bg-[#F4F7FC] p-0 md:p-3 lg:p-5">

      <div
        className="
      bg-white
      flex
      min-h-screen

      rounded-none
      shadow-none
      overflow-visible

      lg:rounded-[34px]
      md:overflow-hidden
      md:min-h-[calc(100vh-24px)]
      md:shadow-[0_15px_45px_rgba(0,0,0,0.08)]
    "
      >

        <Sidebar />

        <div className="flex-1 min-w-0 flex flex-col">

          <DashboardHeader showSearch={false} />

          <main
            className="
    flex-1
    px-3
    sm:px-4
    md:px-6
    lg:px-8
    py-5
    md:py-8
    pb-28
  "
          >

            <button
              onClick={() => navigate(-1)}
              className="
                flex
                items-center
                gap-2
                text-blue-600
                hover:text-blue-700
                font-medium
                mb-8
              "
            >
              <ArrowLeft size={18} />

              Continue Shopping

            </button>

            <div className="mb-10">

              <h1
                className="
                  text-4xl
                  lg:text-5xl
                  font-bold
                  text-slate-900
                "
              >
                Your Cart
              </h1>

              <p
                className="
                  mt-3
                  text-slate-500
                "
              >
                Review your order before checkout.
              </p>

            </div>

            {/* A payment was taken but the order is not confirmed yet. Not an
                error banner: the payment succeeded. Outside the summary aside
                so it stays visible even if the cart is emptied meanwhile. */}
            {unresolvedPayment && (

              <div
                role="status"
                className="
                  mb-8
                  rounded-2xl
                  border
                  border-amber-200
                  bg-amber-50
                  px-5
                  py-4
                "
              >

                <p className="font-semibold text-amber-900">
                  Payment received. Your order is being confirmed. Please do
                  not pay again.
                </p>

                <p className="mt-1 text-sm text-amber-800">
                  Your cart is kept until the order is confirmed.
                </p>

                <div className="mt-4 flex flex-wrap gap-3">

                  <button
                    type="button"
                    onClick={handleRecheckPayment}
                    disabled={isRecheckingPayment}
                    className="
                      h-10
                      rounded-xl
                      bg-amber-600
                      px-4
                      text-sm
                      font-semibold
                      text-white
                      transition
                      hover:bg-amber-700
                      disabled:opacity-60
                      disabled:cursor-not-allowed
                    "
                  >
                    {isRecheckingPayment ? "Checking..." : "Check again"}
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate("/orders")}
                    className="
                      h-10
                      rounded-xl
                      border
                      border-amber-300
                      bg-white
                      px-4
                      text-sm
                      font-semibold
                      text-amber-900
                      transition
                      hover:bg-amber-100
                    "
                  >
                    View my orders
                  </button>

                </div>

              </div>

            )}

            <div
              className="
                grid
                grid-cols-1
                xl:grid-cols-12
                gap-8
              "
            >

              {/* LEFT SIDE */}

              <section className="xl:col-span-8">

                {/* Cart Header */}

                <div
                  className="
                    bg-white
                    border
                    border-slate-200
                    rounded-[28px]
                    p-6
                    mb-6
                  "
                >

                  <div
                    className="
                      flex
                      flex-col
                      lg:flex-row
                      lg:items-center
                      lg:justify-between
                      gap-4
                    "
                  >

                    <div>

                      <h2 className="text-2xl font-bold text-slate-900">
                        Cart Items
                      </h2>

                      <p className="text-slate-500 mt-1">
                        {getItemCount()} delicious items in your cart
                      </p>

                    </div>

                    <button
                      onClick={clearCart}
                      className="
                        h-11
                        px-5
                        rounded-xl
                        border
                        border-red-200
                        text-red-500
                        hover:bg-red-50
                        transition
                      "
                    >
                      Clear Cart
                    </button>

                  </div>

                </div>

                {/* Cart Items */}

                {items.length === 0 ? (

                  <EmptyCart />

                ) : (

                  <div className="space-y-5">

                    {items.map((item) => (

                      <CartItem
                        key={item.id}
                        item={{
                          ...item,
                          image: item.image || item.image_url,
                        }}
                        onIncrease={() => {

                          if (item.quantity >= 10) {
                            return;
                          }

                          updateQuantity(item.id, 1);

                        }}
                        onDecrease={() => updateQuantity(item.id, -1)}
                        onRemove={() => removeItem(item.id)}
                      />

                    ))}

                  </div>

                )}


              </section>

              {/* RIGHT SIDE */}

              {items.length > 0 && (

                <aside className="xl:col-span-4">

                  <OrderSummary
                    subtotal={total}
                    packaging={packaging}
                    delivery={delivery}
                    total={finalTotal}
                    paymentMethod={paymentMethod}
                    setPaymentMethod={setPaymentMethod}
                    onPlaceOrder={handleCheckout}
                    disabled={
                      isStartingPayment ||
                      (paymentMethod !== "cash" && Boolean(unresolvedPayment))
                    }
                  />

                  <ErrorMessage message={checkoutError} className="mt-4" />

                  {/* Security Info */}

                  <div
                    className="
                    mt-6
                    rounded-[24px]
                    bg-slate-50
                    border
                    border-slate-200
                    p-5
                  "
                  >

                    <h3 className="text-lg font-bold text-slate-900">
                      Safe Checkout
                    </h3>

                    <p className="mt-2 text-sm text-slate-500 leading-6">
                      Your payments are securely processed. CampusCraves never
                      stores your card information.
                    </p>

                  </div>

                </aside>
              )}

            </div>

          </main>

          <ConfirmOrderModal
            open={showConfirm}
            onClose={() => setShowConfirm(false)}
            onConfirm={handlePlaceOrder}
            loading={isPlacingOrder}
            itemCount={getItemCount()}
            total={finalTotal}
            paymentMethod={paymentMethod}
          />

          <MobileBottomNav />

        </div>

      </div>

    </div>
  );
};

export default NewCart;