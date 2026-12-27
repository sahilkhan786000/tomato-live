import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Evidence } from "../src/lab-evidence";
import { outcome, plan } from "../src/lab-guide";
import { defaults } from "../src/lab-model";

it("uses the combined workload and the separate rate-limit burst in previews", () => {
  const o = defaults("all");
  expect(plan(o, "engine")[0]).toContain("25 identical");
  expect(plan(o, "limit")[0]).toContain("85 location");
  expect(plan(o, "load")[0]).toContain("200 orders, 100 moving riders");
});
it("shows the timeline of changing estimates without reporting delivery as a zero-minute prediction", () => {
  const html = renderToStaticMarkup(
    <Evidence
      stage="engine"
      details={{
        frames: [
          { event: "status", status: "DELIVERED", eta: 0, at: 3 },
          { event: "location", status: "READY", eta: 43, at: 2 },
          { event: "assignment", status: "READY", eta: 101, at: 1 },
        ],
      }}
    />,
  );
  expect(html).toContain("101 seconds → 43 seconds");
  expect(html).not.toContain("→ 0 seconds");
});
it("explains why a pending payment may still be on track and identifies records-based replies", () => {
  const html = renderToStaticMarkup(
    <Evidence
      stage="support"
      details={{
        support: {
          question: "Why is it late?",
          answer: "Waiting for payment",
          mode: "fallback",
          evidence: {
            status: { status: "PLACED", payment: "pending" },
            delay: {
              reason: "ON_TRACK",
              evidence: { elapsed_seconds: 3, threshold_seconds: 120 },
            },
          },
        },
      }}
    />,
  );
  expect(html).toContain("Answer from order records");
  expect(html).toContain("3 s");
  expect(html).toContain("120 s");
  expect(html).toContain("not been waiting long enough");
});
it("distinguishes partial reports and unavailable audit data from successful tests", () => {
  const html = renderToStaticMarkup(
    <Evidence
      stage="load"
      details={{
        result: {
          lifecycle: {
            generated: 200,
            generatedWithin120Seconds: 190,
            deliveredWithin120Seconds: 152,
            deliveredByClient: 185,
            lastDeliverySeconds: 131,
            creationWindowSeconds: 125,
            assignmentSuccessPercent: null,
          },
        },
      }}
    />,
  );
  expect(html).toContain("190 orders created and 152 delivered");
  expect(html).toContain("185 delivered by 131 s");
  expect(html).toContain("Audit unavailable");
  expect(
    outcome({ name: "load", status: "failed", detail: "Timing interrupted" }),
  ).toContain("Timing interrupted");
});
