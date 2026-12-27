export type Role = "CUSTOMER" | "RESTAURANT" | "RIDER" | "ADMIN";
export type Status =
  "PLACED" | "ACCEPTED" | "READY" | "PICKED_UP" | "DELIVERED" | "CANCELLED";
export type Point = { lat: number; lng: number };
export type Fix = Point & { last_seen_ms: number };
export type Actor = { id: string; token: string };
export type Identity = { id: string; role: Role; displayName?: string | null };
export type Demo = {
  near: Point;
  customers: Actor[];
  restaurants: Actor[];
  riders: Actor[];
};
export type Restaurant = Point & { id: string; displayName?: string | null };
export type History = { id: string; status: Status; createdAt: string };
export type Order = {
  id: string;
  status: Status;
  total: number;
  createdAt: string;
  payment: { succeededAt: string | null } | null;
  items: { id: string; name: string; quantity: number; unitPrice: number }[];
  restaurant: Restaurant;
  customer: Point;
  history: History[];
  assignments: { id: string; riderId: string; startedAt: string }[];
};
export type Offer = { offer_id: string; order_id: string; expires_at: string };
export type Rider = Point & {
  capacity: number;
  activeLoad: number;
  presence: string;
  fix: Fix | null;
};
export type Workspace = {
  mock_payment?: boolean;
  assignment_history?: {
    id: string;
    orderId: string;
    endedAt: string;
    order: { status: Status };
  }[];
  orders: Order[];
  restaurants: Restaurant[];
  rider: Rider | null;
  offers: Offer[];
  server_time_ms?: number;
  route_batches?: {
    order_id: string;
    anchor_order_id: string;
    pickup_blocked: boolean;
    delivery_blocked: boolean;
  }[];
};
export type Tracking = {
  id: string;
  status: Status;
  total: number;
  rider_id: string | null;
  rider_location: Fix | null;
  eta: { state: string; seconds: number | null };
  observed_at_ms: number;
};
export type Operations = {
  canInviteAdmins?: boolean;
  scope: "demo" | "live";
  statuses: { status: Status; count: number }[];
  offers: { status: string; count: number }[];
  fleet: (Pick<Rider, "capacity" | "activeLoad" | "presence" | "fix"> & {
    user: { displayName: string | null; createdAt: string };
    assignments: { orderId: string; order: { status: Status } }[];
    id: string;
  })[];
  restaurants: {
    id: string;
    lat: number;
    lng: number;
    user: { displayName: string; createdAt: string };
    _count: { orders: number };
  }[];
  orders: (Pick<Order, "id" | "status" | "total" | "createdAt"> & {
    restaurant: { id: string; user: { displayName: string | null } };
    payment: { succeededAt: string | null } | null;
    assignments: { riderId: string; endedAt: string | null }[];
  })[];
  events: { order_id: string; event: string; at: string }[];
  dispatch: {
    pending: number;
    unassigned: number;
    assignments: number;
    average_seconds: number | null;
    sample_count: number;
  };
  services: {
    database: string;
    redis: string;
    dispatch_worker: { at: number; counts: Record<string, number> } | null;
  };
  observed_at_ms: number;
};
export type Delay = {
  reason: string;
  evidence: Record<string, string | number | boolean | null>;
};
export type SupportReply = {
  message_id: string;
  order_id: string;
  created_at: string;
  answer: string;
  source?: "gemini";
  demo_details?: { provider: string; tools: string[]; response_ms: number };
  fallback_detail?:
    "timeout" | "rate_limited" | "unavailable" | "validation" | "order_changed";
  mode: "native" | "fallback";
};

const errors: Record<string, string> = {
  LAB_SESSION_REQUIRED:
    "This workspace predates the lab. Reopen it with its workspace key or launch a new evaluation demo.",
  LAB_BUSY: "Another simulation is running. Try again once it finishes.",
  LAB_OFFLINE:
    "The simulation worker is offline. Start the updated worker with evaluation hooks enabled.",
  LAB_ENDED: "This simulation has ended.",
  ADMIN_ACCESS_CHANGED:
    "Access changed. Refresh the list and review the current entry.",
  OWNER_PASSWORD_REQUIRED: "Check your owner password and try again.",
  INVALID_ADMIN_INVITE:
    "Check your setup code or ask the owner for a fresh invitation for this email.",
  INVALID_WORKSPACE_KEY:
    "This workspace key is invalid or expired. Check the key or launch a new demo.",
  ORIGIN_NOT_ALLOWED:
    "The API blocked this site’s origin. Check the frontend proxy or the API’s allowed origins.",
  BATCH_ROUTE_CHANGED:
    "The shared route changed. Refresh to see the next offer.",
  BATCH_STOP_ORDER: "Complete the first order’s current stop before this stop.",
  RATE_LIMITED: "Too many requests.",
  UNAUTHORIZED:
    "This session has expired. Sign in or reconnect your workspace.",
  INVALID_ACCOUNT_INPUT: "Check the email, password and location fields.",
  INVALID_CREDENTIALS: "The email or password does not match this role.",
  ACCOUNT_EXISTS: "This email is already registered.",
  OFFER_NOT_FOUND: "The offer is no longer available.",
  RESTAURANT_NOT_FOUND: "That restaurant is unavailable in your workspace.",
  FORBIDDEN: "This account does not have access to that action.",
  INVALID_INPUT: "Check the supplied information and try again.",
  INVALID_TRANSITION: "This order changed or cannot take that action.",
  PAYMENT_REQUIRED: "Payment must be recorded before acceptance.",
  OFFER_EXPIRED: "This offer has expired. Check the next available offer.",
  OFFER_CLOSED: "This offer is already closed. Refresh your offers.",
  ORDER_UNAVAILABLE: "This order is no longer available.",
  RIDER_OFFLINE: "Send a location ping before accepting an offer.",
  RIDER_AT_CAPACITY: "Your current assignments fill your carrying capacity.",
  LOCATION_UNAVAILABLE: "The live location service is temporarily unavailable.",
  NOT_FOUND: "This route is unavailable. Evaluation hooks may be disabled.",
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    retryAfter?: string | null,
  ) {
    super(
      code === "RATE_LIMITED" && retryAfter
        ? `Too many requests. Try again in ${retryAfter} seconds.`
        : (errors[code] ?? `Request failed (${status}). Try refreshing.`),
    );
  }
}

export async function api<T>(
  path: string,
  options: {
    token?: string;
    method?: string;
    body?: unknown;
    key?: string;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const headers = new Headers();
  if (options.token) headers.set("Authorization", "Bearer " + options.token);
  if (options.body !== undefined)
    headers.set("Content-Type", "application/json");
  if (options.key) headers.set("Idempotency-Key", options.key);
  const response = await fetch("/api" + path, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      body?.error?.code ?? "REQUEST_FAILED",
      response.headers.get("Retry-After"),
    );
  }
  return response.status === 204
    ? (undefined as T)
    : (response.json() as Promise<T>);
}

export async function followOrder(
  id: string,
  token: string,
  signal: AbortSignal,
  onFrame: (event: string, data: Tracking) => void,
) {
  return followFrames<Tracking>(
    "/orders/" + id + "/track",
    token,
    signal,
    onFrame,
    32768,
  );
}
export async function followFrames<T>(
  path: string,
  token: string,
  signal: AbortSignal,
  onFrame: (event: string, data: T) => void,
  limit: number,
) {
  const response = await fetch("/api" + path, {
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      Accept: "text/event-stream",
    },
    signal,
  });
  if (!response.ok || !response.body)
    throw new ApiError(response.status, "TRACKING_UNAVAILABLE");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      buffer += part.value;
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = frame
          .split("\n")
          .find((line) => line.startsWith("event: "))
          ?.slice(7);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        if (event && data) onFrame(event, JSON.parse(data) as T);
        boundary = buffer.indexOf("\n\n");
      }
      if (buffer.length > limit) throw new Error("Tracking frame is too large");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
