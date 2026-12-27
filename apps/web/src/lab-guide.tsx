import {
  CheckCircle2,
  CircleDashed,
  ShieldCheck,
  AlertCircle,
} from "lucide-react";
import type { Options, Run, Scenario } from "./lab-model";
import { money, short } from "./ui";

type Details = Run["details"];
type Check = Run["checks"][number];
export function plan(
  o: Options,
  stage: Scenario,
  d?: Details,
): [string, string, string] {
  const count = stage === "limit" && stage !== o.scenario ? 85 : o.requests;
  const amount = d?.checkout ? money(d.checkout.total) : "₹249.00";
  const riders = d?.tuning?.riders ?? o.riders;
  const orders = d?.tuning?.orders ?? o.orders;
  const manual = o.manual && stage === o.scenario;
  switch (stage) {
    case "engine":
      return [
        `One customer sends ${o.requests} identical checkouts for a Garden bowl (${amount}). They all use the same retry key, which identifies a single purchase.`,
        "We change the quantity but reuse the key, try to read the order as another customer and ask the kitchen to accept before payment.",
        manual
          ? "Try the buttons out of order. Then pay, accept, mark ready, assign a rider, pick up and deliver. Cancellation ends the test."
          : "Only one order should exist. The three invalid actions should fail. After payment, follow live updates through delivery.",
      ];
    case "payment":
      return [
        `One customer orders one Garden bowl for ${amount}. A simulated payment provider sends messages called webhooks. No money moves.`,
        "We send four invalid notices. We then send eight copies of one correctly signed payment confirmation at the same time, as if the provider retried it.",
        "All four invalid notices and seven duplicate copies should be rejected. The database should contain exactly one successful payment.",
      ];
    case "fleet":
      return [
        `${riders} simulated rider${riders === 1 ? "" : "s"} share GPS positions every five seconds. The map ranks riders within ${o.radius} km of the test area center.`,
        "Rider 1 stops sending locations. Watch the timer and the nearby rider list. After 60 seconds of silence the rider must disappear from the search.",
        manual
          ? "Choose a rider to stop or resume updates. Leave Rider 1 silent for a full minute to verify the cutoff."
          : "When Rider 1 sends a new position the server should mark them online again. Redis stores the latest fix and last contact time.",
      ];
    case "dispatch":
      return [
        "One paid order becomes ready. Three riders send their positions near the same kitchen.",
        manual
          ? "Accept the offer, decline it or let 30 seconds pass. If the first rider declines or times out, the next rider gets a chance."
          : "The nearest rider gets the first offer. We send 12 acceptance requests for that one offer at the same time.",
        "All 12 replies must refer to the same assignment. Only one rider should pick up and deliver the order.",
      ];
    case "expiry":
      return [
        "One ready order, three nearby riders and a 30-second offer for the closest rider.",
        "The first rider waits until the server deadline passes and then tries to accept. A new offer should go to the next eligible rider.",
        "The late request should be blocked. We send 12 simultaneous accepts for the new offer. Only the replacement rider should get the delivery.",
      ];
    case "race":
      return [
        "One rider has two delivery slots. Four orders compete for those slots. The first offer deliberately expires.",
        "We race eight kitchen actions, send 12 accepts for one offer and later try to complete a delivery eight times. Watch how many slots are occupied.",
        "Only one action should succeed per status change. Each order should have one assignment and the rider should never carry more than two.",
      ];
    case "load":
      return [
        `${orders} orders, ${riders} moving riders, ${d?.tuning?.restaurants ?? Math.min(10, orders)} kitchens and ${d?.tuning?.customers ?? Math.min(200, orders)} customers. Each rider can carry two orders.`,
        "The simulator places orders, sends signed payments and follows each delivery. The seed repeats the inputs. Actual response times can vary.",
        "Compare orders created in 120 seconds with deliveries completed in that window. The database audit checks for duplicate assignments and overloaded riders.",
      ];
    case "support":
      return [
        `The customer asks “${o.question}” about one new, unpaid ${amount} order. No rider has been assigned.`,
        "The assistant can read this customer’s order through approved tools. Open the evidence to compare the answer with the records.",
        "An unavailable ETA or unknown cause is valid. If the provider is unavailable, the lab labels the records-based answer and skips native AI verification.",
      ];
    case "batch":
      return [
        `One rider has one order and a spare slot. Pickup 2 is ${o.offset} km north of the kitchen area center. Stops 3 and 4 are deliveries.`,
        "The dashed line shows the original route. The worker measures the extra travel and delay for customer 1 if the rider adds pickup 2.",
        "The second offer should appear only if the route meets all limits. Rejecting an excessive detour is a successful test.",
      ];
    case "surge":
      return [
        d?.demand
          ? `${d.demand} orders are waiting. The only rider is beyond the usual ${d.radius} km radius, inside the expanded ${d.expanded?.toFixed(1)} km radius.`
          : "Several orders are ready at the kitchen. The only rider is just outside the normal search area.",
        "The worker compares waiting orders with nearby free slots. It retries the local search before widening the radius.",
        d?.threshold
          ? `Expansion must wait at least ${d.threshold} seconds. The next worker retry can take longer. The outside rider should receive an offer.`
          : "A fresh order should stay local. Sustained demand with too few free slots should let the worker reach the more distant rider.",
      ];
    case "limit":
      return [
        `One rider sends ${count} location updates in a burst. The server allows 60 per minute for this rider. Normal five-second updates use only 12.`,
        `We send up to ${Math.min(count, o.concurrency)} requests at once. Every update uses the same rider account so all requests share one quota.`,
        count > 60
          ? `Expect 60 accepted updates and ${count - 60} blocked with HTTP 429. The server tells the rider how long to wait before trying again.`
          : "All updates should fit within the limit. Choose more than 60 requests to see the server block the excess.",
      ];
    case "tour":
      return [
        "Start with repeated checkout attempts and a delivery. Then watch the server check fake and duplicate payment messages.",
        "Next, one rider accepts an offer 12 times. A second test checks whether two orders can travel together.",
        "The final test sends 85 location updates in a burst. The report shows the result of each of the five tests.",
      ];
    case "all":
      return [
        "The lab runs 11 tests on private orders. It includes a full minute of rider silence, two 30-second offer timeouts and one support question.",
        "The final workload uses 200 orders and 100 riders. To test 300 orders separately, choose Peak hour and select Evaluator.",
        "Each test reports passed, failed or skipped. Open an individual result to inspect its evidence. A skipped check remains unverified.",
      ];
  }
}
export function ScenarioGuide({
  options,
  stage,
  details,
}: {
  options: Options;
  stage: Scenario;
  details?: Details;
}) {
  const labels =
    stage === "tour" || stage === "all"
      ? ["First", "Next", "Finally"]
      : ["Test data", "What the lab does", "What should happen"];
  if (
    [
      options.orders,
      options.requests,
      options.radius,
      options.riders,
      options.offset,
      options.concurrency,
    ].some((n) => !Number.isFinite(n) || n < 0)
  )
    return <p role="status">Complete the settings to preview this test.</p>;
  return (
    <ol className="lab-plan">
      {plan(options, stage, details).map((line, i) => (
        <li key={i}>
          <span>{i + 1}</span>
          <div>
            <strong>{labels[i]}</strong>
            <p>{line}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function outcome(check: Check, d?: Details) {
  if (check.status !== "passed")
    return check.status === "failed"
      ? "The lab could not verify the expected outcome. " + check.detail
      : check.detail;
  switch (check.name) {
    case "engine":
      return check.detail.includes("Cancellation")
        ? "The kitchen cancelled the order. This ends the test before delivery."
        : "Retrying checkout created one order. The server blocked the changed basket, another customer’s access and early kitchen acceptance. Live tracking reached delivery.";
    case "payment":
      return "Only one payment was saved. The server blocked four invalid notices and seven repeat copies of the valid confirmation.";
    case "fleet":
      return "The silent rider disappeared from nearby results after a minute and came back online after sharing a new position.";
    case "dispatch":
    case "expiry":
      return (
        (check.name === "expiry" ? "The late acceptance was blocked. " : "") +
        (d?.dispatch?.choice && d.dispatch.choice !== "assign"
          ? "The next rider"
          : "The nearest rider") +
        " received one assignment even though the lab sent 12 accepts."
      );
    case "limit":
      return d?.burst
        ? d.burst.blocked
          ? `The server accepted ${d.burst.allowed} updates and blocked ${d.burst.blocked} above the limit. The first blocked reply asked the rider to wait ${d.burst.retrySeconds} seconds.`
          : `All ${d.burst.sent} updates fit within the rider’s quota.`
        : check.detail;
    case "batch":
      return d?.score?.compatible
        ? "The worker assigned both orders to the same rider and verified both deliveries."
        : "The worker protected the first delivery by withholding the second offer.";
    case "support":
      return "The AI provider used order tools. Compare its answer with the evidence below.";
    case "race":
      return "Four deliveries finished without duplicate assignments or an overloaded rider. The late accept was blocked and only one competing delivery update succeeded.";
    case "load":
      return check.detail + ". The database confirmed every delivery.";
    case "surge":
      return "The worker waited before expanding its search. " + check.detail;
    default:
      return check.detail;
  }
}
const cases = [
  [
    "forged",
    "False signature",
    "The message claimed to come from the provider but failed the signature check.",
    "INVALID_SIGNATURE",
  ],
  [
    "modified",
    "Changed message",
    "One space was added after signing. Even that small edit changes the signed data.",
    "INVALID_SIGNATURE",
  ],
  [
    "stale",
    "Expired notice",
    "The notice was six minutes old. The server allows up to five minutes.",
    "INVALID_TIMESTAMP",
  ],
  [
    "amount",
    "Wrong amount",
    "The notice claimed one paisa more than the order total.",
    "AMOUNT_MISMATCH",
  ],
] as const;
export function PaymentEvidence({
  details: d,
  finished,
}: {
  details?: Details;
  finished: boolean;
}) {
  const p = d?.payment,
    order = d?.checkout;
  const invalid = p?.checks.filter((row) =>
    cases.some(([kind, , , code]) => row.kind === kind && row.code === code),
  ).length;
  return (
    <div className="lab-payment">
      <div className="lab-receipt">
        <div>
          <span className="lab-kicker">Simulated checkout</span>
          <h3>{order ? order.quantity + " × " + order.item : "Test order"}</h3>
          {order && <small title={order.id}>Order #{short(order.id)}</small>}
        </div>
        <div>
          <strong>{order ? money(order.total) : "—"}</strong>
          <small>No real charge</small>
        </div>
      </div>
      {!p && finished ? (
        <p>
          Detailed payment checks are unavailable for this run. Start a new
          simulation to see the individual responses.
        </p>
      ) : (
        <>
          <h3>Would the server trust a false payment?</h3>
          <p className="muted">
            The provider sends a payment notice, called a webhook. We change one
            thing at a time. Each of these four notices should be blocked.
          </p>
          {cases.map(([kind, label, why, code]) => {
            const row = p?.checks.find((c) => c.kind === kind);
            const ok = row?.code === code;
            const Icon = row ? (ok ? CheckCircle2 : AlertCircle) : CircleDashed;
            return (
              <div className="lab-case" key={kind}>
                <Icon
                  size={18}
                  className={row ? (ok ? "good" : "bad") : "muted"}
                />
                <div>
                  <strong>{label}</strong>
                  <p>
                    {kind === "amount" && order
                      ? money(order.total + 1) +
                        " was submitted for a " +
                        money(order.total) +
                        " order."
                      : why}
                  </p>
                </div>
                <span
                  className={
                    "lab-tag " + (row ? (ok ? "passed" : "failed") : "")
                  }
                >
                  {row
                    ? (ok ? "Blocked" : "Unexpected") + " · " + row.status
                    : finished
                      ? "No result"
                      : "Pending"}
                </span>
              </div>
            );
          })}
          <h3>What if the same payment arrives eight times?</h3>
          <p>
            The provider repeats one valid confirmation with the same event ID.
            The server should save it once, even if all eight copies arrive
            together.
          </p>
          {p?.submitted ? (
            <div className="lab-copies">
              <strong>{p.accepted} accepted</strong>
              <strong>{p.duplicates} duplicates blocked</strong>
              <span>
                <ShieldCheck size={18} />
                {p.recorded ?? "—"} payment{p.recorded === 1 ? "" : "s"} in the
                database
              </span>
            </div>
          ) : (
            <p className="muted">
              {finished
                ? "No retry results recorded."
                : "Waiting for the retry test…"}
            </p>
          )}
          {d?.api && p && (
            <div className="lab-total">
              <strong>Where the {d.api.requests} requests went</strong>
              <p>
                1 checkout + {p.checks.length} altered notices + {p.submitted}{" "}
                copies of the valid notice.
              </p>
              <p>
                {invalid} invalid notices and {p.duplicates} duplicates account
                for {d.api.expectedBusinessRejections} expected rejections. An
                expected rejection means the safeguard worked.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
