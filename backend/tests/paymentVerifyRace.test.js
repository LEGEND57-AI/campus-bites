// POST /api/payment/verify racing the payment.captured webhook.
//
// Run with:  npm test          (see backend/package.json)
//
// Razorpay calls the webhook at about the same moment the customer's browser
// calls /verify, so either can create the order first. These tests drive the
// REAL routes/payment.js and the REAL routes/paymentWebhook.js against each
// other over an in-memory stand-in for Supabase. Nothing here touches the
// network (apart from loopback to its own server), Supabase or Razorpay.
//
// The stand-in models the two database properties the order flow relies on:
//   - an UPDATE ... WHERE is atomic (the CREATED -> PAID claim), and
//   - orders.payment_id is unique (the create_order_with_items RPC fails with
//     23505 on a duplicate).
// The RPC itself is not defined in this repository (it lives in Supabase), so
// the stand-in only mirrors the arguments the code passes and the order fields
// the code reads back.

import { test, describe, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";

const KEY_SECRET = "test-razorpay-key-secret";
const WEBHOOK_SECRET = "test-razorpay-webhook-secret";

// Read when the routes are first imported / on each request.
process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();

  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("waitFor timed out");
    }

    await sleep(5);
  }
}

// ---------------------------------------------------------------------------
// In-memory database
// ---------------------------------------------------------------------------

const db = { orders: [], payment_intents: [], food_items: [] };

// Added to every query / RPC, so interleavings between the two handlers can be
// forced. Mutation still happens in one synchronous block after the delay, which
// is what makes the claim atomic, exactly like a single UPDATE ... WHERE.
let queryLatency = () => 0;
let rpcDelayMs = 0;
let nextOrderId = 1166;
let nextToken = 1;

class Query {
  constructor(table) {
    this.table = table;
    this.op = "select";
    this.filters = [];
    this.inFilter = null;
    this.patch = null;
    this.returning = false;
  }

  select() {
    if (this.op === "update") this.returning = true;
    return this;
  }

  update(patch) {
    this.op = "update";
    this.patch = patch;
    return this;
  }

  eq(column, value) {
    this.filters.push([column, value]);
    return this;
  }

  in(column, values) {
    this.inFilter = [column, values];
    return this;
  }

  async exec() {
    await sleep(queryLatency());

    const rows = db[this.table].filter(
      (row) =>
        this.filters.every(([column, value]) => row[column] === value) &&
        (!this.inFilter || this.inFilter[1].includes(row[this.inFilter[0]]))
    );

    if (this.op === "update") {
      rows.forEach((row) => Object.assign(row, this.patch));

      return {
        data: this.returning ? rows.map((row) => ({ ...row })) : null,
        error: null,
      };
    }

    return { data: rows.map((row) => ({ ...row })), error: null };
  }

  async maybeSingle() {
    const { data, error } = await this.exec();

    return { data: data && data.length ? data[0] : null, error };
  }

  then(resolve, reject) {
    return this.exec().then(resolve, reject);
  }
}

const fakeSupabase = {
  from: (table) => new Query(table),

  async rpc(name, args) {
    assert.equal(name, "create_order_with_items");

    await sleep(rpcDelayMs);

    // Check and insert in one synchronous block: the unique constraint.
    if (db.orders.some((order) => order.payment_id === args.p_payment_id)) {
      return {
        data: null,
        error: { code: "23505", message: "duplicate key value violates unique constraint" },
      };
    }

    const order = {
      id: nextOrderId++,
      user_id: args.p_user_id,
      total_amount: args.p_total_amount,
      token_number: args.p_token_number,
      token_date: args.p_token_date,
      payment_id: args.p_payment_id,
      payment_time: args.p_payment_time,
      status: "Pending",
    };

    db.orders.push(order);

    return { data: { ...order }, error: null };
  },
};

// ---------------------------------------------------------------------------
// Module mocks, installed before either route is imported
// ---------------------------------------------------------------------------

let razorpayPaymentStatus = "captured";
// When set, the amount (in paise) Razorpay reports for every payment, instead
// of echoing the intent's own total.
let razorpayAmountOverride = null;
let razorpayFetches = [];
let createdOrderNotifications = 0;

const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };

let paymentRouter;
let webhookRouter;
let server;
let baseUrl;

before(async () => {
  const at = (path) => new URL(path, import.meta.url).href;

  mock.module(at("../db.js"), { namedExports: { supabase: fakeSupabase } });

  mock.module(at("../utils/razorpay.js"), {
    namedExports: {
      razorpay: {
        payments: {
          fetch: async (paymentId) => {
            razorpayFetches.push(paymentId);

            const intent = db.payment_intents.find(
              (row) => row.razorpay_payment_id === paymentId || row.expectedPaymentId === paymentId
            );

            return {
              status: razorpayPaymentStatus,
              amount:
                razorpayAmountOverride ??
                Math.round((intent?.total_amount ?? 200) * 100),
            };
          },
        },
        orders: { fetch: async () => ({ notes: {} }) },
      },
    },
  });

  // The test user is chosen per request, so one server can serve many users.
  mock.module(at("../middleware/auth.js"), {
    namedExports: {
      authenticate: (req, _res, next) => {
        req.user = { id: req.headers["x-test-user"] || "user-1" };
        next();
      },
    },
  });

  mock.module(at("../middleware/rateLimiter.js"), {
    namedExports: { paymentLimiter: (_req, _res, next) => next() },
  });

  mock.module(at("../utils/tokenGenerator.js"), {
    namedExports: {
      generateDailyToken: async () => ({
        token_number: nextToken++,
        token_date: "2026-11-05",
      }),
    },
  });

  mock.module(at("../utils/notificationService.js"), {
    namedExports: {
      createNotification: async () => {
        createdOrderNotifications++;
      },
    },
  });

  mock.module(at("../socket/emitters.js"), {
    namedExports: {
      emitOrderUpdate() {},
      emitAdminOrderUpdate() {},
      emitAnalyticsUpdate() {},
    },
  });

  mock.module(at("../utils/logger.js"), { defaultExport: noopLogger });

  paymentRouter = (await import("../routes/payment.js")).default;
  webhookRouter = (await import("../routes/paymentWebhook.js")).default;

  // Same order as server.js: the webhook gets the raw body, then JSON parsing.
  const app = express();
  app.use(
    "/api/payment/webhook",
    express.raw({ type: "application/json" }),
    webhookRouter
  );
  app.use(express.json());
  app.use("/api/payment", paymentRouter);

  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server?.close();
});

// ---------------------------------------------------------------------------
// Fixtures and requests
// ---------------------------------------------------------------------------

// One purchase: a payment intent created at /create-order time, plus the ids
// Razorpay would hand back. `key` keeps parallel purchases apart.
function seedPurchase({ key = "T1", userId = "user-1", intentStatus = "CREATED" } = {}) {
  const purchase = {
    userId,
    razorpayOrderId: `order_${key}`,
    razorpayPaymentId: `pay_${key}`,
    intentId: `intent_${key}`,
  };

  if (!db.food_items.some((item) => item.id === 1)) {
    db.food_items.push({ id: 1, price: 100, name: "Paneer Rice Bowl", available: true });
  }

  db.payment_intents.push({
    id: purchase.intentId,
    user_id: userId,
    razorpay_order_id: purchase.razorpayOrderId,
    // lets the Razorpay stub report the right amount before the intent is paid
    expectedPaymentId: purchase.razorpayPaymentId,
    items: [{ foodItemId: 1, quantity: 2, price: 100 }],
    total_amount: 200,
    status: intentStatus,
    order_id: null,
  });

  return purchase;
}

const intentOf = (purchase) =>
  db.payment_intents.find((row) => row.id === purchase.intentId);

const ordersOf = (purchase) =>
  db.orders.filter((order) => order.payment_id === purchase.razorpayPaymentId);

async function callVerify(purchase, { user = purchase.userId, signature } = {}) {
  const started = Date.now();

  const response = await fetch(`${baseUrl}/api/payment/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-user": user },
    body: JSON.stringify({
      razorpay_order_id: purchase.razorpayOrderId,
      razorpay_payment_id: purchase.razorpayPaymentId,
      razorpay_signature:
        signature ??
        crypto
          .createHmac("sha256", KEY_SECRET)
          .update(`${purchase.razorpayOrderId}|${purchase.razorpayPaymentId}`)
          .digest("hex"),
    }),
  });

  return {
    status: response.status,
    body: await response.json(),
    ms: Date.now() - started,
  };
}

// A genuine, correctly signed payment.captured delivery.
async function callWebhook(purchase, { amountPaise = 20000 } = {}) {
  const raw = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: purchase.razorpayPaymentId,
          order_id: purchase.razorpayOrderId,
          amount: amountPaise,
        },
      },
    },
  });

  const response = await fetch(`${baseUrl}/api/payment/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-razorpay-signature": crypto
        .createHmac("sha256", WEBHOOK_SECRET)
        .update(raw)
        .digest("hex"),
    },
    body: raw,
  });

  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  db.orders.length = 0;
  db.payment_intents.length = 0;
  db.food_items.length = 0;
  queryLatency = () => 0;
  rpcDelayMs = 0;
  nextOrderId = 1166;
  nextToken = 1;
  razorpayPaymentStatus = "captured";
  razorpayAmountOverride = null;
  razorpayFetches = [];
  createdOrderNotifications = 0;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("POST /api/payment/verify vs the payment.captured webhook", () => {
  test("verify before the webhook creates exactly one order (201), and a late webhook adds none", async () => {
    const purchase = seedPurchase();

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 201);
    assert.equal(verified.body.success, true);
    assert.equal(verified.body.alreadyCreated, undefined);
    assert.equal(verified.body.order.payment_id, purchase.razorpayPaymentId);
    assert.equal(ordersOf(purchase).length, 1);
    assert.equal(intentOf(purchase).status, "ORDER_CREATED");

    // Razorpay delivers the webhook after the fact: it must find the order.
    const webhook = await callWebhook(purchase);

    assert.equal(webhook.status, 200);
    assert.equal(ordersOf(purchase).length, 1);
    assert.equal(db.orders.length, 1);
  });

  test("webhook created the order first: verify answers 200 with that same order and creates nothing", async () => {
    const purchase = seedPurchase();

    assert.equal((await callWebhook(purchase)).status, 200);
    assert.equal(ordersOf(purchase).length, 1);

    const webhookOrder = { ...ordersOf(purchase)[0] };
    const intentBefore = { ...intentOf(purchase) };

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 200);
    assert.deepEqual(verified.body, {
      success: true,
      alreadyCreated: true,
      order: webhookOrder,
    });

    // Read-only branch: no new order, nothing in the intent changed.
    assert.equal(db.orders.length, 1);
    assert.deepEqual(intentOf(purchase), intentBefore);
    assert.equal(createdOrderNotifications, 1, "no second notification");
  });

  test("verifying the same payment twice keeps returning the one order", async () => {
    const purchase = seedPurchase();

    const first = await callVerify(purchase);
    const second = await callVerify(purchase);
    const third = await callVerify(purchase);

    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(third.status, 200);
    assert.equal(second.body.order.id, first.body.order.id);
    assert.equal(third.body.order.id, first.body.order.id);
    assert.equal(db.orders.length, 1);
  });

  test("webhook claimed the intent but has not inserted the order yet: verify waits and returns it (200)", async () => {
    const purchase = seedPurchase();

    // The real webhook, held up inside create_order_with_items.
    rpcDelayMs = 700;

    const webhook = callWebhook(purchase);

    await waitFor(() => intentOf(purchase).status === "PAID");
    assert.equal(ordersOf(purchase).length, 0, "order not inserted yet");

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 200);
    assert.equal(verified.body.alreadyCreated, true);
    assert.equal(verified.body.order.payment_id, purchase.razorpayPaymentId);
    assert.ok(verified.ms >= 450, `should have waited for the order (${verified.ms}ms)`);
    assert.ok(verified.ms < 2500, `should not use the whole wait (${verified.ms}ms)`);

    assert.equal((await webhook).status, 200);
    assert.equal(ordersOf(purchase).length, 1);
    assert.equal(db.orders.length, 1);
  });

  test("order never appears: verify answers 409 ORDER_PENDING after the bounded wait, creating nothing", async () => {
    // A claim the webhook holds and never completes (e.g. it is wedged).
    const purchase = seedPurchase({ intentStatus: "PAID" });

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 409);
    assert.deepEqual(verified.body, {
      success: false,
      code: "ORDER_PENDING",
      message: "Payment received. Order confirmation is pending.",
    });

    // 5 polls, 500ms apart.
    assert.ok(verified.ms >= 2400, `waited the full bounded window (${verified.ms}ms)`);
    assert.ok(verified.ms < 4000, `and no longer (${verified.ms}ms)`);

    assert.equal(db.orders.length, 0, "no order created");
    assert.equal(intentOf(purchase).status, "PAID", "the other side's claim is not reverted");
  });

  test("order belongs to another user: nothing about it is returned (order exists up front)", async () => {
    const purchase = seedPurchase({ userId: "user-1" });

    // Someone else's order is attached to this payment id.
    db.orders.push({
      id: 9001,
      user_id: "user-2",
      total_amount: 987.65,
      token_number: 4242,
      payment_id: purchase.razorpayPaymentId,
      status: "Pending",
    });

    // The authenticated user is user-1; the order is user-2's.
    const verified = await callVerify(purchase, { user: "user-1" });

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment verification failed" });

    const serialized = JSON.stringify(verified.body);
    for (const secret of ["9001", "user-2", "987.65", "4242", "Pending"]) {
      assert.ok(!serialized.includes(secret), `response must not contain ${secret}`);
    }

    assert.equal(db.orders.length, 1, "no order created or changed");
  });

  test("order belongs to another user: nothing is returned when it appears during the wait", async () => {
    const purchase = seedPurchase({ userId: "user-1", intentStatus: "PAID" });

    setTimeout(() => {
      db.orders.push({
        id: 9002,
        user_id: "user-2",
        total_amount: 555.55,
        token_number: 3131,
        payment_id: purchase.razorpayPaymentId,
        status: "Pending",
      });
    }, 600);

    const verified = await callVerify(purchase, { user: "user-1" });

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment verification failed" });

    const serialized = JSON.stringify(verified.body);
    for (const secret of ["9002", "user-2", "555.55", "3131"]) {
      assert.ok(!serialized.includes(secret), `response must not contain ${secret}`);
    }
  });

  test("a different logged-in user cannot read someone else's order through a valid signature", async () => {
    const purchase = seedPurchase({ userId: "user-1" });

    assert.equal((await callWebhook(purchase)).status, 200);
    assert.equal(ordersOf(purchase).length, 1);

    const verified = await callVerify(purchase, { user: "user-2" });

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment verification failed" });
    assert.equal(db.orders.length, 1);
  });

  test("a webhook and a verify racing at every offset create exactly one order", async () => {
    // 24 independent purchases run at once. Each starts the two handlers at a
    // different offset and in both orders, with random per-query latency, so
    // the handlers interleave at every step of the claim / create / finalize
    // sequence.
    let seed = 20260514;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    queryLatency = () => Math.floor(random() * 6);
    rpcDelayMs = 25;

    const offsets = [0, 1, 3, 8, 15, 30];
    const runs = [];

    for (let i = 0; i < 24; i++) {
      const purchase = seedPurchase({ key: `C${i}`, userId: `user-c${i}` });
      const offset = offsets[i % offsets.length];
      const verifyFirst = i % 2 === 0;

      runs.push(
        (async () => {
          const webhookCall = async () => {
            if (verifyFirst) await sleep(offset);
            return callWebhook(purchase);
          };

          const verifyCall = async () => {
            if (!verifyFirst) await sleep(offset);
            return callVerify(purchase);
          };

          const [webhook, verified] = await Promise.all([webhookCall(), verifyCall()]);

          return { purchase, webhook, verified, offset, verifyFirst };
        })()
      );
    }

    for (const { purchase, webhook, verified, offset, verifyFirst } of await Promise.all(runs)) {
      const label = `${purchase.razorpayPaymentId} (verifyFirst=${verifyFirst}, offset=${offset}ms)`;
      const orders = ordersOf(purchase);

      assert.equal(orders.length, 1, `${label}: exactly one order`);
      assert.equal(webhook.status, 200, `${label}: webhook acknowledged`);
      assert.ok(
        verified.status === 200 || verified.status === 201,
        `${label}: verify must not report failure (got ${verified.status} ${JSON.stringify(verified.body)})`
      );
      assert.equal(verified.body.success, true, label);
      assert.equal(verified.body.order.id, orders[0].id, `${label}: same order`);
      assert.equal(intentOf(purchase).status, "ORDER_CREATED", label);
      assert.equal(intentOf(purchase).order_id, orders[0].id, label);
    }

    assert.equal(db.orders.length, 24, "one order per purchase, none extra");
    assert.equal(
      new Set(db.orders.map((order) => order.payment_id)).size,
      24,
      "every payment id used once"
    );
  });

  test("two verify calls (a double submit) racing a webhook still create one order", async () => {
    queryLatency = () => 2;
    rpcDelayMs = 30;

    const purchase = seedPurchase();

    const [a, b, webhook] = await Promise.all([
      callVerify(purchase),
      callVerify(purchase),
      callWebhook(purchase),
    ]);

    assert.equal(webhook.status, 200);
    assert.ok([200, 201].includes(a.status), `first verify: ${a.status}`);
    assert.ok([200, 201].includes(b.status), `second verify: ${b.status}`);
    assert.equal(ordersOf(purchase).length, 1);
    assert.equal(a.body.order.id, ordersOf(purchase)[0].id);
    assert.equal(b.body.order.id, ordersOf(purchase)[0].id);
  });
});

describe("protections /verify keeps", () => {
  test("a bad signature is refused before any order is looked up or returned", async () => {
    const purchase = seedPurchase();

    assert.equal((await callWebhook(purchase)).status, 200);

    const verified = await callVerify(purchase, { signature: "0".repeat(64) });

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment verification failed" });
    assert.equal(db.orders.length, 1);
  });

  test("an amount mismatch is still refused and the claim released for a retry", async () => {
    const purchase = seedPurchase();

    // The intent was created for 200.00; Razorpay reports only 150.00 captured.
    razorpayAmountOverride = 15000;

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment amount mismatch" });
    assert.equal(db.orders.length, 0, "no order created");
    assert.equal(
      intentOf(purchase).status,
      "CREATED",
      "claim released so a legitimate retry can proceed"
    );
  });
});

// Orders are created with payment_capture: 1, so a payment Razorpay reports as
// `authorized` is captured on its own moments later, and only then does the
// webhook (or a repeat of /verify) create the order.
describe("a payment that is authorized but not yet captured", () => {
  const ORDER_PENDING = {
    success: false,
    code: "ORDER_PENDING",
    message: "Payment received. Order confirmation is pending.",
  };

  test("is answered 409 ORDER_PENDING, creating nothing and leaving the intent unclaimed", async () => {
    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 409);
    assert.deepEqual(verified.body, ORDER_PENDING);

    assert.equal(db.orders.length, 0, "no order for an uncaptured payment");
    assert.equal(
      intentOf(purchase).status,
      "CREATED",
      "the claim belongs to whoever sees the capture"
    );
    assert.deepEqual(razorpayFetches, [purchase.razorpayPaymentId]);
  });

  test("authorized -> pending -> captured -> confirmed by the webhook (200, the one order)", async () => {
    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";
    const pending = await callVerify(purchase);

    assert.equal(pending.status, 409);
    assert.equal(pending.body.code, "ORDER_PENDING");
    assert.equal(db.orders.length, 0);

    // Razorpay captures; the webhook creates the order.
    razorpayPaymentStatus = "captured";
    assert.equal((await callWebhook(purchase)).status, 200);
    assert.equal(ordersOf(purchase).length, 1);

    const webhookOrder = { ...ordersOf(purchase)[0] };

    // The same verification, re-sent, now finds it.
    const confirmed = await callVerify(purchase);

    assert.equal(confirmed.status, 200);
    assert.deepEqual(confirmed.body, {
      success: true,
      alreadyCreated: true,
      order: webhookOrder,
    });
    assert.equal(db.orders.length, 1);
  });

  test("authorized -> pending -> captured -> confirmed by verify itself when the webhook is late (201, the one order)", async () => {
    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";
    assert.equal((await callVerify(purchase)).status, 409);
    assert.equal(db.orders.length, 0);

    // Captured, and the re-sent verification gets there before the webhook.
    razorpayPaymentStatus = "captured";
    const confirmed = await callVerify(purchase);

    assert.equal(confirmed.status, 201);
    assert.equal(confirmed.body.success, true);
    assert.equal(ordersOf(purchase).length, 1);
    assert.equal(intentOf(purchase).status, "ORDER_CREATED");

    // The webhook then arrives and adds nothing.
    assert.equal((await callWebhook(purchase)).status, 200);
    assert.equal(db.orders.length, 1);
  });

  test("authorized -> pending -> captured, then the webhook and a re-sent verify race: one order", async () => {
    queryLatency = () => 3;
    rpcDelayMs = 25;

    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";
    assert.equal((await callVerify(purchase)).status, 409);

    razorpayPaymentStatus = "captured";

    const [webhook, verified] = await Promise.all([
      callWebhook(purchase),
      callVerify(purchase),
    ]);

    assert.equal(webhook.status, 200);
    assert.ok(
      verified.status === 200 || verified.status === 201,
      `re-sent verify must not report failure (got ${verified.status})`
    );
    assert.equal(ordersOf(purchase).length, 1);
    assert.equal(verified.body.order.id, ordersOf(purchase)[0].id);
    assert.equal(db.orders.length, 1);
  });

  test("checking again while still authorized stays pending and never creates anything", async () => {
    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";

    for (let i = 0; i < 3; i++) {
      const verified = await callVerify(purchase);

      assert.equal(verified.status, 409);
      assert.deepEqual(verified.body, ORDER_PENDING);
    }

    assert.equal(db.orders.length, 0);
    assert.equal(intentOf(purchase).status, "CREATED");
  });

  test("a bad signature is refused before Razorpay is even asked", async () => {
    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";

    const verified = await callVerify(purchase, { signature: "0".repeat(64) });

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment verification failed" });
    assert.deepEqual(razorpayFetches, []);
  });

  test("another student's authorized payment is not reported as received", async () => {
    const purchase = seedPurchase({ userId: "user-1" });

    razorpayPaymentStatus = "authorized";

    const verified = await callVerify(purchase, { user: "user-2" });

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment intent not found" });
    assert.equal(db.orders.length, 0);
  });

  test("an authorized payment for the wrong amount is refused, not reported as pending", async () => {
    const purchase = seedPurchase();

    razorpayPaymentStatus = "authorized";
    razorpayAmountOverride = 15000;

    const verified = await callVerify(purchase);

    assert.equal(verified.status, 400);
    assert.deepEqual(verified.body, { error: "Payment amount mismatch" });
    assert.equal(db.orders.length, 0);
    assert.equal(intentOf(purchase).status, "CREATED");
  });

  test("a payment that failed, was refunded or was never authorized is still refused", async () => {
    for (const status of ["failed", "refunded", "created"]) {
      const purchase = seedPurchase({ key: `S-${status}` });

      razorpayPaymentStatus = status;

      const verified = await callVerify(purchase);

      assert.equal(verified.status, 400, status);
      assert.deepEqual(verified.body, { error: "Payment not captured" }, status);
      assert.equal(db.orders.length, 0, status);
    }
  });
});
