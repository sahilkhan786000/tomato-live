import type { Run, Scenario } from "./lab-model";
import { money, short, title } from "./ui";
import { PaymentEvidence } from "./lab-guide";

type Details = Run["details"];
function observations(stage: Scenario, d: Details) {
  const rows: [string, string][] = [];
  const add = (label: string, text: string) => rows.push([label, text]);
  const {
    checkout: c,
    guards: g,
    last: f,
    dispatch,
    burst: b,
    support: s,
    score,
    policy,
    result,
  } = d;
  const frames = d.frames ?? [];
  const estimates = [...frames]
    .reverse()
    .flatMap((x) => (x.eta != null && x.eta > 0 ? [x.eta] : []))
    .filter((n, i, arr) => n !== arr[i - 1]);
  const audit = result?.audit,
    life = result?.lifecycle,
    race = result?.adversarialChecks;
  switch (stage) {
    case "engine":
      if (c && d.distinct)
        add(
          "Repeated checkout",
          `${c.attempts} attempts for ${c.quantity} × ${c.item} at ${money(c.total)} returned order #${short(c.id)}. The database contained ${d.distinct} order.`,
        );
      if (g) {
        add(
          "Changed basket",
          `Reusing the key for two bowls returned HTTP ${g.conflict}. The key belongs to the original purchase.`,
        );
        add(
          "Private order",
          `A different customer tried to open this order and received HTTP ${g.denied} (access denied).`,
        );
        add(
          "Payment required",
          `The kitchen tried to accept before payment. The server returned HTTP ${g.unpaid} (order still unpaid).`,
        );
      }
      if (frames.length)
        add(
          "Customer tracking",
          `Live updates showed ${[...new Set([...frames].reverse().map((x) => title(x.status)))].join(" → ")}. Location updates received in this history · ${frames.filter((x) => x.event === "location").length}.`,
        );
      if (estimates.length)
        add(
          "Delivery estimates",
          "The customer saw these estimates before delivery, in order. " +
            estimates.map((n) => n + " seconds").join(" → ") +
            ".",
        );
      break;
    case "fleet":
      if (d.fleet)
        add(
          "Starting search",
          `${d.fleet.nearby} riders within ${d.radius} km. Rider 1 (#${short(d.fleet.rider)}) was closest at ${Math.round(d.fleet.nearestKm * 1000)} m.`,
        );
      if (d.excludedAfterMs)
        add(
          "Silence check",
          `After ${(d.excludedAfterMs / 1000).toFixed(1)} seconds the server confirmed Rider 1 was offline and absent from nearby results. The cutoff is 60 seconds.`,
        );
      if (d.reconnected)
        add(
          "Back online",
          `A fresh location restored Rider 1’s presence.${f ? " The fleet sent " + f.pings + " accepted updates across the test." : ""}`,
        );
      break;
    case "dispatch":
    case "expiry":
      if (d.ranking?.length)
        add(
          "Distance from the kitchen",
          d.ranking
            .map(
              (x, i) =>
                `${i + 1}. #${short(x.riderId)} · ${Math.round(x.distanceKm * 1000)} m`,
            )
            .join("   /   ") + ". The closest rider got the first offer.",
        );
      if (d.late)
        add(
          "Missed deadline",
          `The first rider tried to accept after 30 seconds. The server returned HTTP ${d.late.status} (offer closed). The response arrived ${d.late.afterMs} ms past the deadline.`,
        );
      if (dispatch)
        add(
          dispatch.choice === "assign" ? "First offer" : "Replacement offer",
          `The lab sent ${dispatch.attempts} simultaneous accepts for rider #${short(dispatch.rider)}. All replies referred to ${dispatch.assignments} distinct assignment.`,
        );
      if (f)
        add(
          "Database check",
          `${f.assigned} order assigned, ${f.delivered} delivered. ${f.expired} offer${f.expired === 1 ? "" : "s"} expired.`,
        );
      break;

    case "batch":
      if (score && policy) {
        add(
          "Extra distance",
          `Sharing adds ${score.addedMeters} m to the first route. The limit is ${Math.round(policy.maxAddedKm * 1000)} m.`,
        );
        if (score.relativeMeters != null)
          add(
            "Compared with a separate trip",
            `The added distance is ${Math.abs(score.relativeMeters)} m ${score.relativeMeters <= 0 ? "shorter" : "longer"} than serving the second order alone. The allowed excess is ${Math.round(policy.maxDetourKm * 1000)} m.`,
          );
        add(
          "First customer",
          `Estimated delay of ${score.anchorDelaySeconds} seconds against a limit of ${policy.maxAnchorDelaySeconds} seconds. ${score.compatible ? "The route fits all limits." : "The route exceeds at least one limit."}`,
        );
        if (f)
          add(
            "Actual deliveries",
            `${f.batched} order${f.batched === 1 ? "" : "s"} joined an existing route. ${f.delivered} of ${f.created} orders were delivered during this test.`,
          );
      }
      break;
    case "surge":
      if (d.surge && d.expanded) {
        add(
          "Local shortage",
          `${d.demand} ready orders and no rider inside ${d.radius} km. The only rider was placed ${d.surge.distanceKm.toFixed(2)} km from the center.`,
        );
        add(
          "Wider search",
          `The first observed offer took ${d.surge.waitSeconds.toFixed(1)} seconds from ready. The minimum wait is ${d.threshold} seconds. The wider ${d.expanded.toFixed(2)} km search reached this rider.`,
        );
        if (f)
          add(
            "Stopping point",
            `${f.assigned} assigned and ${f.ready} still waiting. The test ends after the first acceptance, before delivery.`,
          );
      }
      break;
    case "limit":
      if (b) {
        add(
          "One rider account",
          `${b.sent} location updates shared one allowance of 60 per minute. A rider sending every five seconds uses 12 per minute.`,
        );
        add(
          "Server decision",
          `${b.allowed} accepted + ${b.blocked} blocked = ${b.sent} responses. ${b.blocked ? "HTTP 429 means the limit was reached. The first blocked response asked the rider to wait " + b.retrySeconds + " seconds." : "This burst stayed within the allowance."}`,
        );
      }
      break;
    case "support":
      if (s) {
        add("Customer question", s.question);
        add(
          s.mode === "native"
            ? (s.tools?.provider ?? "AI") + " response"
            : "Answer from order records",
          s.answer,
        );
        const facts = s.evidence;
        if (facts?.status)
          add(
            "Order record",
            `${title(facts.status.status)} · Payment ${facts.status.payment}.${facts.assignment ? " Rider " + (facts.assignment.assigned ? "assigned" : "unassigned") + "." : ""}`,
          );
        if (facts?.delay) {
          const { reason, evidence } = facts.delay;
          const elapsed = evidence?.elapsed_seconds,
            threshold = evidence?.threshold_seconds;
          add(
            "Delay classification",
            title(reason) +
              (elapsed != null && threshold != null
                ? `. Time in this stage was ${elapsed} s. The delay threshold is ${threshold} s.`
                : "") +
              (facts.status?.payment === "pending" && reason === "ON_TRACK"
                ? " Payment is pending, but the order has not been waiting long enough to count as late."
                : ""),
          );
        }
        if (s.tools)
          add(
            "Records checked",
            s.tools.tools
              .map((t) => title(t.replace(/^get_/, "")))
              .join(" · ") +
              ". Response time " +
              s.tools.response_ms +
              " ms.",
          );
      }
      break;
    case "race":
    case "load":
      if (stage === "race" && race) {
        const {
          lateAcceptance: l,
          conflictingRestaurantTransitions: k,
          duplicateDelivery: t,
          duplicateOfferAcceptance: a,
          capacityContention: p,
        } = race;
        if (l)
          add(
            "Expired offer",
            `HTTP ${l.status} returned ${l.millisecondsAfterDeadline} ms after the deadline. The rider needed a new offer.`,
          );
        if (k)
          add(
            "Kitchen race",
            `${k.successfulTransitions} of ${k.attempts} simultaneous requests changed the order to accepted.`,
          );
        if (a)
          add(
            "Repeated acceptance",
            `${a.attempts} taps on Accept led to ${a.distinctAssignments} distinct assignment.`,
          );
        if (p)
          add(
            "Both slots occupied",
            `With both slots occupied, the rider checked for work ${p.fullRiderPolls} times and received ${p.actionableExtraOffers} additional offers.`,
          );
        if (t)
          add(
            "Delivery race",
            `${t.successfulTransitions} of ${t.attempts} requests marked the same order delivered.`,
          );
      }
      if (life) {
        if (stage === "load")
          add(
            "First two minutes",
            `${life.generatedWithin120Seconds} orders created and ${life.deliveredWithin120Seconds} delivered within 120 seconds. Deliveries may continue after checkout closes.`,
          );
        add(
          "Final totals",
          `${life.generated} created${life.creationWindowSeconds != null ? " in " + life.creationWindowSeconds + " s" : ""}, ${life.deliveredByClient} delivered${life.lastDeliverySeconds != null ? " by " + life.lastDeliverySeconds + " s" : ""}.${life.assignmentSuccessPercent != null ? " Assignment rate was " + life.assignmentSuccessPercent + "%." : ""}`,
        );
        if (audit?.readyToFirstOfferMs)
          add(
            "Dispatch speed",
            `The server issued 95% of first offers within ${(audit.readyToFirstOfferMs.p95 / 1000).toFixed(3)} seconds of the kitchen marking food ready.${stage === "race" ? " Orders can wait for a slot when the only rider is full." : ""}`,
          );
        if (audit)
          add(
            "Database audit",
            `${audit.historical.checkedRiders} rider${audit.historical.checkedRiders === 1 ? "" : "s"} checked. Peak load per rider was ${audit.historical.peakConcurrentLoad} of 2. ${audit.duplicateAssignmentOrders} orders with duplicate assignments and ${audit.historical.overCapacityRiders} riders over capacity.`,
          );
        else
          add(
            "Audit unavailable",
            "Assignment and capacity safety could not be verified.",
          );
      }
      break;
  }
  return rows;
}
export function Evidence({
  stage,
  details: d,
}: {
  stage: Scenario;
  details?: Details;
}) {
  if (stage === "payment")
    return (
      <div className="lab-evidence">
        <PaymentEvidence details={d} finished />
      </div>
    );
  const rows = d ? observations(stage, d) : [];
  return (
    <section className="lab-evidence">
      <h3>What the server recorded</h3>
      {rows.length ? (
        <dl>
          {rows.map(([name, text]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>Detailed readings are unavailable for this run.</p>
      )}
      {d?.api && (
        <p className="lab-counts">
          {d.api.requests} API requests · {d.api.expectedBusinessRejections}{" "}
          expected rejections · {d.api.unexpectedFailures} unexpected errors
        </p>
      )}
    </section>
  );
}
