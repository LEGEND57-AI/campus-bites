import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from "framer-motion";
import { useMotionPreset } from "../hooks/useMotionPreset";

// ---------------- Confirmation animation ----------------
// One continuous sequence, played once on mount (storyboard timings):
//   0.0s  blue background, centre glow and light waves fade in
//   0.05s glossy 3D success badge scales in, rings appear (large by 0.2s)
//   0.2s  white check draws itself (stroke-dasharray / stroke-dashoffset),
//         complete by ~0.6s
//   0.8s  one success pulse: badge breathes, a light ring expands outward
//   1.15s badge shrinks up and fades while the existing receipt slides up
//         underneath (they overlap, like one movement), in place by ~1.6s
//   then  the receipt's own parts reveal in order
// Only transform and opacity are animated, so nothing shifts layout, and the
// settled receipt card is the original layout. The page is reached only after
// an order exists (cash) or Razorpay verification returned "confirmed"
// (NewCart.jsx), so nothing here can celebrate an unverified payment.
// Reduced motion: no intro, static background, quick opacity fades only.
const EASE_OUT = [0.16, 1, 0.3, 1];
const INTRO_MS = 1150; // then the badge exits while the receipt enters

// White check. pathLength="1" normalises the path so strokeDasharray 1 /
// strokeDashoffset 1 -> 0 draws exactly its full length.
const CHECK_PATH = "M10.5 18.5 L15.5 23.5 L25.5 12.5";

// 3D badge / background colours. Tailwind has no tokens for gradients and
// lighting, so they are named here once (design.md §1: no scattered raw
// values) and kept to Tailwind's blue scale.
const BLUE_50 = "239, 246, 255";  // blue-50
const BLUE_200 = "191, 219, 254"; // blue-200
const BLUE_300 = "147, 197, 253"; // blue-300
const BLUE_400 = "96, 165, 250";  // blue-400
const BLUE_600 = "37, 99, 235";   // blue-600 (#2563EB, the page's brand blue)
const BLUE_700 = "29, 78, 216";   // blue-700
const BLUE_800 = "30, 64, 175";   // blue-800
const BLUE_900 = "30, 58, 138";   // blue-900

// Badge sizing (outer light-blue circle): ~144px on a 320px phone, ~172px on
// 390px, ~181px on 412px, 200px from tablets up -- the storyboard's
// proportions, where the badge spans about half a phone's width.
const BADGE_SIZE = "clamp(9rem, 40vw + 1rem, 12.5rem)";

const BACKGROUND_STYLE = {
  backgroundImage: `linear-gradient(160deg, rgb(${BLUE_50}) 0%, rgb(${BLUE_200}) 45%, rgb(${BLUE_300}) 100%)`,
};

const GLOSSY_BADGE_STYLE = {
  // Lit from the top-left: light blue highlight -> brand blue -> deep rim.
  backgroundImage: `radial-gradient(circle at 34% 28%, rgb(${BLUE_400}) 0%, rgb(${BLUE_600}) 45%, rgb(${BLUE_700}) 80%, rgb(${BLUE_800}) 100%)`,
  boxShadow: [
    `inset 0 -0.6rem 1.1rem rgba(${BLUE_900}, 0.35)`,     // lower depth
    `inset 0 0.35rem 0.7rem rgba(255, 255, 255, 0.28)`,    // upper bevel
    `inset -0.25rem -0.3rem 0.5rem rgba(${BLUE_300}, 0.55)`, // rim light
    `0 0 0 0.3rem rgba(${BLUE_300}, 0.65)`,                // light-blue edge
    `0 1rem 2.2rem rgba(${BLUE_600}, 0.45)`,               // soft drop glow
  ].join(", "),
};

const SPECULAR_STYLE = {
  // Glossy reflection on the upper-left of the sphere.
  backgroundImage: "radial-gradient(ellipse at center, rgba(255, 255, 255, 0.95) 0%, rgba(255, 255, 255, 0.35) 45%, rgba(255, 255, 255, 0) 70%)",
};

const RINGS = [1.35, 1.75, 2.2];

const OrderSuccess = () => {

  const location = useLocation();
  const navigate = useNavigate();

  // Hooks stay above the early return below.
  const { reduce } = useMotionPreset();
  const [showIntro, setShowIntro] = useState(!reduce);

  useEffect(() => {
    if (!showIntro) return undefined;
    const timer = setTimeout(() => setShowIntro(false), INTRO_MS);
    return () => clearTimeout(timer);
  }, [showIntro]);

  // Entrance props for receipt parts. Delays are relative to the receipt
  // appearing. Reduced motion: opacity only, no movement or scale.
  const enter = (delay, from = { y: 8 }, duration = 0.4) =>
    reduce
      ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.15 } }
      : {
          initial: { opacity: 0, ...from },
          animate: { opacity: 1, y: 0, scale: 1 },
          transition: { duration, delay, ease: EASE_OUT },
        };

  // The receipt card rises from the lower half while the badge leaves
  // (storyboard 1.3s), and is in place by ~1.6s.
  const enterReceipt = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.15 } }
    : {
        initial: { opacity: 0, y: "60vh" },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.45, ease: [0.25, 0.46, 0.45, 0.94] },
      };

  const detailsVariants = {
    hidden: {},
    show: {
      transition: reduce ? {} : { delayChildren: 0.32, staggerChildren: 0.06 },
    },
  };

  const rowVariants = reduce
    ? { hidden: { opacity: 0 }, show: { opacity: 1, transition: { duration: 0.15 } } }
    : {
        hidden: { opacity: 0, y: 8 },
        show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: "easeOut" } },
      };

  // This page only means something when it is reached from a checkout, which
  // hands it the order in navigation state. A direct visit, a pasted link or a
  // bookmark has none: there is nothing true to show, so nothing is invented
  // and the student is sent to their orders instead. (Destructuring the state
  // before checking it threw on exactly that visit.)
  const state =
    location.state && typeof location.state === "object"
      ? location.state
      : null;

  useEffect(() => {

    if (!state) {
      // replace, so Back does not return to this page and bounce again.
      navigate("/orders", { replace: true });
    }

  }, [state, navigate]);

  if (!state) {
    return null;
  }

  const {
    tokenNumber,
    total,
    paymentMethod,
  } = state;

  const items = Array.isArray(state.items) ? state.items : [];

  const isCash = paymentMethod === "CASH";


  return (
    <div
      className="relative min-h-screen flex items-center justify-center p-3 overflow-hidden"
      // Tapping anywhere during the intro skips straight to the receipt.
      onClick={showIntro ? () => setShowIntro(false) : undefined}
    >

      {/* ---------- Background: blue glow and light waves ---------- */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={BACKGROUND_STYLE}
      >

        {/* Soft white glow at the centre */}
        <motion.div
          className="absolute inset-0"
          style={{ backgroundImage: "radial-gradient(circle at 50% 45%, rgba(255, 255, 255, 0.8) 0%, rgba(255, 255, 255, 0) 55%)" }}
          initial={reduce ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.35 }}
        />

        {/* Curved light sweeps: drift once, slowly, then stay (design.md
            §18.4: no infinite motion). */}
        <motion.div
          className="absolute rounded-full"
          style={{
            width: "140vmax", height: "140vmax", top: "-95vmax", right: "-70vmax",
            backgroundImage: "radial-gradient(circle at 30% 70%, rgba(255, 255, 255, 0.7) 0%, rgba(255, 255, 255, 0) 60%)",
          }}
          initial={reduce ? false : { x: 30, y: -20, opacity: 0 }}
          animate={{ x: 0, y: 0, opacity: 1 }}
          transition={{ duration: 4.5, ease: "easeOut", opacity: { duration: 0.35 } }}
        />
        <motion.div
          className="absolute rounded-full"
          style={{
            width: "120vmax", height: "120vmax", bottom: "-85vmax", left: "-60vmax",
            backgroundImage: `radial-gradient(circle at 60% 30%, rgba(${BLUE_400}, 0.35) 0%, rgba(${BLUE_400}, 0) 60%)`,
          }}
          initial={reduce ? false : { x: -30, y: 20, opacity: 0 }}
          animate={{ x: 0, y: 0, opacity: 1 }}
          transition={{ duration: 4.5, ease: "easeOut", opacity: { duration: 0.35 } }}
        />
        <motion.div
          className="absolute rounded-full"
          style={{
            width: "110vmax", height: "110vmax", bottom: "-70vmax", right: "-55vmax",
            border: "1px solid rgba(255, 255, 255, 0.55)",
            backgroundImage: "radial-gradient(circle at 35% 25%, rgba(255, 255, 255, 0.45) 0%, rgba(255, 255, 255, 0) 45%)",
          }}
          initial={reduce ? false : { x: 20, y: 25, opacity: 0 }}
          animate={{ x: 0, y: 0, opacity: 1 }}
          transition={{ duration: 4.5, ease: "easeOut", opacity: { duration: 0.35 } }}
        />

      </motion.div>


      {/* ---------- Stage 1: glossy 3D success badge (temporary) ---------- */}
      <AnimatePresence>

      {showIntro && (

        <motion.div
          key="intro"
          role="status"
          aria-label="Order confirmed"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
          exit={{ opacity: 0, scale: 0.4, y: "-30vh", transition: { duration: 0.45, ease: [0, 0, 0.2, 1] } }}
        >

          <motion.div
            className="relative flex items-center justify-center"
            style={{ width: BADGE_SIZE, height: BADGE_SIZE }}
            initial={{ scale: 1 }}
            animate={{ scale: [1, 1, 1.05, 1] }}
            transition={{ duration: 1.1, times: [0, 0.73, 0.85, 1], ease: "easeInOut" }}
          >

            {/* Translucent light rings */}
            {RINGS.map((factor, index) => (
              <motion.span
                key={factor}
                className="absolute rounded-full"
                style={{
                  width: `${factor * 100}%`,
                  height: `${factor * 100}%`,
                  border: "1px solid rgba(255, 255, 255, 0.6)",
                  backgroundImage: `radial-gradient(circle, rgba(${BLUE_200}, 0) 55%, rgba(255, 255, 255, ${0.28 - index * 0.07}) 100%)`,
                }}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.6, delay: 0.05 + index * 0.06, ease: EASE_OUT }}
              />
            ))}

            {/* One success pulse: a ring of light expands outward */}
            <motion.span
              className="absolute inset-0 rounded-full"
              style={{ boxShadow: `0 0 0 0.25rem rgba(${BLUE_300}, 0.7), 0 0 2.5rem rgba(${BLUE_400}, 0.55)` }}
              initial={{ opacity: 0, scale: 1 }}
              animate={{ opacity: [0, 0.9, 0], scale: [1, 1.15, 1.9] }}
              transition={{ duration: 0.65, delay: 0.8, times: [0, 0.2, 1], ease: "easeOut" }}
            />

            {/* Outer light-blue circle */}
            <motion.div
              className="absolute inset-0 rounded-full"
              style={{
                backgroundColor: `rgba(${BLUE_200}, 0.55)`,
                boxShadow: `inset 0 0 0 1px rgba(255, 255, 255, 0.7), 0 0 2.5rem rgba(${BLUE_400}, 0.35)`,
              }}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.4, delay: 0.02, ease: EASE_OUT }}
            />

            {/* Glossy blue badge */}
            <motion.div
              className="relative rounded-full flex items-center justify-center"
              style={{ width: "78%", height: "78%", ...GLOSSY_BADGE_STYLE }}
              initial={{ opacity: 0, scale: 0.4 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: "spring", stiffness: 260, damping: 20, delay: 0.06 }}
            >

              {/* Specular highlight */}
              <span
                className="absolute rounded-full"
                style={{ width: "58%", height: "36%", top: "7%", left: "13%", transform: "rotate(-24deg)", ...SPECULAR_STYLE }}
              />

              <svg
                aria-hidden="true"
                viewBox="0 0 36 36"
                className="relative w-[62%] h-[62%]"
                style={{ filter: `drop-shadow(0 0.15rem 0.2rem rgba(${BLUE_900}, 0.35))` }}
              >
                <motion.path
                  d={CHECK_PATH}
                  fill="none"
                  className="stroke-white"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  pathLength="1"
                  strokeDasharray="1"
                  initial={{ strokeDashoffset: 1 }}
                  animate={{ strokeDashoffset: 0 }}
                  transition={{ duration: 0.4, delay: 0.2, ease: "easeOut" }}
                />
              </svg>

            </motion.div>

          </motion.div>

        </motion.div>

      )}

      </AnimatePresence>


      {/* ---------- Stage 2: the existing receipt ---------- */}
      {!showIntro && (

      <motion.div
        className="relative z-10 bg-white w-full max-w-md rounded-3xl shadow-xl p-5"
        {...enterReceipt}
      >


        {/* Success Icon (already drawn: the intro played the celebration) */}
        <div className="flex justify-center mb-3">

          <motion.div
            className="
            w-16 h-16
            rounded-full
            bg-blue-100
            flex
            items-center
            justify-center
            text-3xl"
            {...enter(0.05, { scale: 0.85 }, 0.3)}
          >

            <svg
              aria-hidden="true"
              viewBox="0 0 36 36"
              className="w-9 h-9"
            >
              <circle cx="18" cy="18" r="18" className="fill-blue-600" />
              <path
                d={CHECK_PATH}
                fill="none"
                className="stroke-white"
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>

          </motion.div>

        </div>


        {/* Heading */}

        <motion.h1
          className="text-2xl font-bold text-blue-600 text-center"
          {...enter(0.08, { y: 6 }, 0.3)}
        >

          Order Confirmed

        </motion.h1>


        <motion.p
          className="text-center text-gray-500 text-sm mt-1"
          {...enter(0.12, { y: 6 }, 0.3)}
        >

          {
            isCash
              ? "Your order has been received. Please pay at the counter."
              : "Payment received successfully. Your food will be prepared shortly."
          }

        </motion.p>


        {/* Order Token */}

        <motion.div
          className="
          mt-4
          bg-blue-600
          text-white
          rounded-2xl
          py-3 px-5
          text-center"
          {...enter(0.15, { y: 16, scale: 0.97 }, 0.4)}
        >

          <p className="text-xs opacity-90">
            ORDER TOKEN
          </p>

          {/* The value is exactly what the backend returned; only its
              appearance is animated. */}
          <motion.h2
            className="text-3xl font-bold"
            {...enter(0.28, { scale: 0.85 }, 0.3)}
          >

            {
              tokenNumber
                ? `#${String(tokenNumber).padStart(2, "0")}`
                : "N/A"
            }

          </motion.h2>

        </motion.div>



        {/* Receipt */}

        <motion.div
          className="mt-4 border rounded-xl p-3"
          variants={detailsVariants}
          initial="hidden"
          animate="show"
        >


          <motion.div className="flex justify-between mb-2" variants={rowVariants}>

            <span className="font-medium">
              Total Amount
            </span>


            <span className="font-bold text-blue-600">

              ₹{typeof total === "number" ? total.toFixed(2) : "0.00"}

            </span>

          </motion.div>



          <motion.div className="flex justify-between mb-2" variants={rowVariants}>

            <span>
              Payment
            </span>


            <span>

              {
                isCash
                  ? "💵 Cash"
                  : "📱 Online"
              }

            </span>

          </motion.div>



          <motion.div className="flex justify-between mb-2" variants={rowVariants}>

            <span>
              Payment Status
            </span>


            <span
              className={`
                px-3 py-1
                rounded-full
                text-xs
                font-semibold

                ${isCash
                  ? "bg-yellow-100 text-yellow-700"
                  : "bg-green-100 text-green-700"
                }
              `}
            >

              {
                isCash
                  ? "Pending"
                  : "Paid"
              }

            </span>

          </motion.div>



          {/* Items appear together as one staggered unit (design.md §19:
              never stagger more than five things). */}
          <motion.div className="border-t pt-2 mt-2" variants={rowVariants}>


            <h3 className="font-semibold mb-1">

              🍽 Ordered Items

            </h3>


            {
              items.map((item) => (

                <div key={item.id || item.name}
                  className="flex justify-between text-sm"
                >

                  <span>

                    {item.name}

                  </span>


                  <span>

                    × {item.quantity}

                  </span>


                </div>

              ))
            }


          </motion.div>


        </motion.div>



        {/* Bottom Message */}

        <motion.div
          className="
          mt-3
          bg-gray-100
          rounded-xl
          p-2
          text-center"
          {...enter(0.5, { y: 6 }, 0.3)}
        >

          {
            isCash

              ?

              <p className="text-sm text-gray-700">

                💰 Pay at the counter. Your order will start preparing after payment confirmation.

              </p>

              :

              <p className="text-sm text-gray-700">

                ⏱ Estimated preparation time: 10 - 15 minutes.

              </p>
          }


        </motion.div>



        {/* Button -- clickable as soon as the receipt is shown; only its
            appearance is animated. `transition-colors` (not `transition`) so
            the CSS transition does not fight Framer Motion over
            transform/opacity; the hover colour fade is unchanged. */}

        <motion.button
          onClick={() => navigate("/orders")}
          className="
            mt-4
            w-full
            bg-blue-600
            hover:bg-blue-700
            text-white
            py-2.5
            rounded-xl
            font-semibold
            transition-colors
          "
          {...enter(0.55, { y: 8 }, 0.3)}
        >

          View My Orders

        </motion.button>


      </motion.div>

      )}

    </div>
  );

};


export default OrderSuccess;
