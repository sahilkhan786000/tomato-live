import {
  Activity,
  Bike,
  Bot,
  BrickWall,
  Clock3,
  FlaskConical,
  GitBranch,
  Layers,
  MapPinned,
  Route,
  ShieldCheck,
  Timer,
  Waypoints,
} from "lucide-react";
export const catalog = {
  engine: [
    GitBranch,
    "Order engine",
    "M1 · M2 · M5",
    "Can a repeated checkout create two orders? Follow one order from payment to delivery.",
  ],
  payment: [
    ShieldCheck,
    "Payment security",
    "M6",
    "Can a fake or repeated payment notice mark an order paid more than once?",
  ],
  fleet: [
    Bike,
    "Live fleet",
    "M3",
    "See who is closest to the kitchen and what happens when a rider stops sharing their location.",
  ],
  dispatch: [
    MapPinned,
    "Dispatch arena",
    "M4",
    "What happens if a rider taps Accept twelve times for the same order?",
  ],
  expiry: [
    Clock3,
    "Offer timeout",
    "M4",
    "Watch a rider miss the 30-second deadline and see who gets the next offer.",
  ],
  race: [
    Waypoints,
    "Concurrency battle",
    "G1",
    "Four orders compete for a rider with two slots. Can simultaneous actions break that limit?",
  ],
  load: [
    Activity,
    "Peak hour",
    "G2",
    "Send up to 300 orders to a moving fleet. Compare how many are placed and delivered within two minutes.",
  ],
  support: [
    Bot,
    "AI inspector",
    "M7",
    "Ask about a test order and see which records the assistant used to answer.",
  ],
  batch: [
    Layers,
    "Smart batching",
    "Bonus",
    "Move the second pickup to see when a detour makes two deliveries too far apart to share.",
  ],
  surge: [
    Route,
    "Surge dispatch",
    "Bonus",
    "When nearby riders are unavailable, see how long orders wait before the search expands.",
  ],
  limit: [
    BrickWall,
    "Rate limiting",
    "Bonus",
    "Send a burst of location updates. See how many the server allows and when the rider can retry.",
  ],
  tour: [
    FlaskConical,
    "Engineering demo",
    "5 scenarios",
    "Watch five automatic tests, one at a time. Each step shows its inputs and the result.",
  ],
  all: [
    Timer,
    "Complete evaluation",
    "11 scenarios",
    "Run all 11 scenarios in sequence and collect their results in one report.",
  ],
} as const;
export type Scenario = keyof typeof catalog;
export type Options = {
  scenario: Scenario;
  orders: number;
  riders: number;
  seed: number;
  concurrency: number;
  requests: number;
  radius: number;
  offset: number;
  question: string;
  manual: boolean;
  bonuses: boolean;
};
export const defaults = (scenario: Scenario): Options => ({
  scenario,
  orders: scenario === "all" ? 200 : 10,
  riders: scenario === "all" ? 100 : 5,
  seed: 42,
  concurrency: 32,
  requests: scenario === "limit" ? 85 : 25,
  radius: 3,
  offset: 0.15,
  question: "Why is my order late?",
  manual: false,
  bonuses: true,
});
export type Frame = {
  at: number;
  created: number;
  paid: number;
  assigned: number;
  delivered: number;
  ready: number;
  expired: number;
  batched: number;
  load: number;
  potential: number;
  requests: number;
  blocked: number;
  errors: number;
  p95: number | null;
  rps: number;
  pings: number;
  dispatch: number | null;
  online: number;
};
export type Dot = {
  lat: number;
  lng: number;
  id: string;
  at: number;
  load: number;
  distance?: number;
};
export type Run = {
  id: string;
  started: number;
  ended?: number;
  status: string;
  stage: Scenario;
  options: Options;
  series: Frame[];
  points: Dot[];
  events: { text: string; at: number }[];
  checks: { name: Scenario; status: string; detail: string }[];
  orders: {
    id: string;
    status: string;
    at: string;
    paid: boolean;
    assigned?: string;
    offer?: { expiresAt: string; riderId: string };
  }[];
  reports: Partial<Record<Scenario, Run["details"]>>;
  details: {
    last?: Frame;
    distinct?: number;
    guards?: { conflict: number; denied: number; unpaid: number };
    fleet?: { rider: string; nearby: number; nearestKm: number };
    excludedAfterMs?: number;
    reconnected?: boolean;
    ranking?: { riderId: string; distanceKm: number }[];
    late?: { status: number; afterMs: number };
    surge?: { distanceKm: number; waitSeconds: number };
    checkout?: {
      id: string;
      total: number;
      quantity: number;
      item: string;
      attempts: number;
    };
    payment?: {
      checks: { kind: string; code: string; status: number }[];
      submitted: number;
      accepted: number;
      duplicates: number;
      recorded: number | null;
    };
    burst?: {
      sent: number;
      allowed: number;
      blocked: number;
      retrySeconds: number | null;
    };
    dispatch?: {
      attempts: number;
      assignments: number;
      rider: string;
      choice: string;
    };
    policy?: {
      maxAddedKm: number;
      maxDetourKm: number;
      maxAnchorDelaySeconds: number;
    };
    tuning?: {
      orders: number;
      riders: number;
      customers: number;
      restaurants: number;
      arrivalSeconds: number;
    };
    calls?: { route: string; ms: number; code: string; at: number }[];
    frames?: {
      event: string;
      status: string;
      eta?: number | null;
      at: number;
    }[];
    responded?: boolean;
    deadline?: number;
    resetAt?: number;
    radius?: number;
    expanded?: number;
    threshold?: number;
    silentSince?: number;
    muted?: number[];
    demand?: number;
    offline?: boolean;
    score?: {
      compatible: boolean;
      addedMeters: number;
      relativeMeters?: number;
      anchorDelaySeconds: number;
    };
    stops?: { lat: number; lng: number }[];
    support?: {
      question: string;
      answer: string;
      tools?: { provider: string; tools: string[]; response_ms: number };
      mode: string;
      evidence?: {
        status?: { status: string; payment: string };
        delay?: {
          reason: string;
          evidence?: { elapsed_seconds?: number; threshold_seconds?: number };
        };
        assignment?: { assigned: boolean };
      };
    };
    result?: {
      adversarialChecks?: {
        lateAcceptance?: { status: number; millisecondsAfterDeadline: number };
        conflictingRestaurantTransitions?: {
          attempts: number;
          successfulTransitions: number;
        };
        duplicateDelivery?: { attempts: number; successfulTransitions: number };
        duplicateOfferAcceptance?: {
          attempts: number;
          distinctAssignments: number;
        };
        capacityContention?: {
          fullRiderPolls: number;
          actionableExtraOffers: number;
        };
      };
      lifecycle: {
        generated: number;
        deliveredByClient: number;
        creationWindowSeconds: number | null;
        lastDeliverySeconds: number | null;
        assignmentSuccessPercent: number | null;
        generatedWithin120Seconds: number;
        deliveredWithin120Seconds: number;
      };
      audit?: {
        readyToFirstOfferMs?: { p95: number };
        duplicateAssignmentOrders: number;
        historical: {
          overCapacityRiders: number;
          peakConcurrentLoad: number;
          checkedRiders: number;
        };
      };
    };
    api?: {
      requests: number;
      latencyMs?: { p50: number; p95: number; p99: number };
      expectedBusinessRejections: number;
      unexpectedFailures: number;
      requestsPerSecond: number;
    };
  };
};
export type Snapshot = { online: boolean; busy: boolean; run: Run | null };
export const isActive = (r?: Run | null) =>
  r?.status === "running" || r?.status === "queued";
export function displayTime(at: number) {
  return new Date(at).toLocaleTimeString("en-GB", { hour12: false });
}
export function duration(ms: number) {
  return (
    Math.floor(ms / 60000) +
    ":" +
    String(Math.floor(ms / 1000) % 60).padStart(2, "0")
  );
}
