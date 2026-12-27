import { Component, lazy, Suspense, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bike, Clock3, Radio, Signal, Truck } from "lucide-react";
import {
  api,
  ApiError,
  type Delay,
  type Demo,
  type Offer,
  type Operations,
  type Order,
  type Status,
  type Workspace,
} from "./api";
import { RecentOperations } from "./recent-operations";
import { AdminInvite } from "./admin-invite";
import { FleetMap, type Pin } from "./map";
import { Button } from "./components/ui/button";
import {
  done,
  Empty,
  ErrorNote,
  Heading,
  money,
  Panel,
  short,
  Skeleton,
  StatusPill,
  title,
  when,
} from "./ui";

const StatusChart = lazy(() => import("./status-chart"));
class OrderChart extends Component<{ statuses: Operations["statuses"] }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    const { statuses } = this.props;
    if (this.state.failed)
      return (
        <dl className="detail-list">
          {statuses.map((row) => (
            <div key={row.status}>
              <dt>{title(row.status)}</dt>
              <dd>{row.count}</dd>
            </div>
          ))}
        </dl>
      );
    return (
      <Suspense fallback={<Skeleton />}>
        <StatusChart statuses={statuses} />
      </Suspense>
    );
  }
}
function OrderCard({
  order,
  action,
}: {
  order: Order;
  action?: React.ReactNode;
}) {
  return (
    <article className="order-card">
      <header data-guide="cardStatus" className="row spread">
        <div>
          <h3>Order #{short(order.id)}</h3>
          <small>{when(order.createdAt)}</small>
        </div>
        <StatusPill status={order.status} />
      </header>
      <div className="order-lines">
        {order.items.map((item) => (
          <div key={item.id}>
            <span>
              {item.quantity} × {item.name}
            </span>
            <strong>{money(item.unitPrice * item.quantity)}</strong>
          </div>
        ))}
        <div className="total">
          <span>{order.payment?.succeededAt ? "Paid" : "Payment pending"}</span>
          <strong>{money(order.total)}</strong>
        </div>
      </div>
      {action}
    </article>
  );
}

function useStatus(token: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: Status }) =>
      api("/orders/" + id + "/status", {
        token,
        method: "POST",
        body: { status },
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["workspace"] }),
  });
}

export function RestaurantDesk({
  orders,
  token,
}: {
  orders: Order[];
  token: string;
}) {
  const [view, setView] = useState("active");
  const update = useStatus(token);
  const active = orders.filter((order) => !done(order.status));
  const complete = orders.filter((order) => done(order.status));
  const shown = view === "active" ? active : complete;
  return (
    <>
      <Heading
        eyebrow="Restaurant workspace"
        title="Kitchen orders"
        detail="Review payments, manage preparation and hand off orders to dispatch."
      />
      <div className="summary-grid">
        <Metric
          label="Incoming"
          value={active.filter((o) => o.status === "PLACED").length}
        />
        <Metric
          label="In preparation"
          value={active.filter((o) => o.status === "ACCEPTED").length}
        />
        <Metric
          label="Ready for pickup"
          value={active.filter((o) => o.status === "READY").length}
        />
        <Metric label="Completed or cancelled" value={complete.length} />
      </div>
      <Panel
        focus="kitchen-orders"
        title="Order queue"
        aside={
          <div className="segmented" aria-label="Order view">
            <button
              aria-pressed={view === "active"}
              onClick={() => setView("active")}
            >
              Active
            </button>
            <button
              aria-pressed={view === "complete"}
              onClick={() => setView("complete")}
            >
              History
            </button>
          </div>
        }
      >
        <ErrorNote error={update.error} />
        {shown.length ? (
          <div className="order-grid">
            {shown.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                action={
                  <div className="row wrap">
                    {order.status === "PLACED" && (
                      <Button
                        data-guide="acceptOrder"
                        disabled={
                          !order.payment?.succeededAt || update.isPending
                        }
                        onClick={() =>
                          update.mutate({ id: order.id, status: "ACCEPTED" })
                        }
                      >
                        Accept order
                      </Button>
                    )}
                    {order.status === "ACCEPTED" && (
                      <Button
                        data-guide="ready"
                        disabled={update.isPending}
                        onClick={() =>
                          update.mutate({ id: order.id, status: "READY" })
                        }
                      >
                        Mark ready
                      </Button>
                    )}
                    {["PLACED", "ACCEPTED"].includes(order.status) && (
                      <Button
                        className="secondary"
                        disabled={update.isPending}
                        onClick={() =>
                          update.mutate({ id: order.id, status: "CANCELLED" })
                        }
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                }
              />
            ))}
          </div>
        ) : (
          <Empty
            title={
              view === "active" ? "No active orders" : "No finished orders"
            }
            detail="Orders for this kitchen will appear here."
          />
        )}
      </Panel>
    </>
  );
}

export function useDemoMovement(demo: Demo | undefined, enabled: boolean) {
  const [error, setError] = useState<unknown>();
  const token = demo?.riders[0].token,
    id = demo?.riders[0].id;
  const lat = demo?.near.lat,
    lng = demo?.near.lng;
  useEffect(() => {
    if (
      !enabled ||
      token === undefined ||
      !id ||
      lat === undefined ||
      lng === undefined
    )
      return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let progress = 0,
      previous = "";
    async function ping() {
      try {
        const current = await api<Workspace>("/workspace", {
          token,
          signal: controller.signal,
        });
        const order = current.orders[0];
        const stage = (order?.id ?? "") + (order?.status ?? "");
        if (previous !== stage) {
          progress = 0;
          previous = stage;
        }
        progress = Math.min(1, progress + 0.13);
        const start =
          order?.status === "PICKED_UP"
            ? order.restaurant
            : { lat: lat!, lng: lng! };
        const destination =
          order?.status === "PICKED_UP"
            ? order.customer
            : (order?.restaurant ?? start);
        await api("/riders/" + id + "/location", {
          token,
          method: "POST",
          signal: controller.signal,
          body: {
            lat: start.lat + (destination.lat - start.lat) * progress,
            lng: start.lng + (destination.lng - start.lng) * progress,
          },
        });
        if (!controller.signal.aborted) setError(undefined);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure);
      }
      if (!controller.signal.aborted) timer = setTimeout(ping, 5000);
    }
    void ping();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [enabled, id, token, lat, lng]);
  return enabled ? error : undefined;
}

function OfferRow({
  offer,
  offset,
  pending,
  accept,
  decline,
}: {
  offer: Offer;
  offset: number;
  pending: boolean;
  accept: () => void;
  decline: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const remaining = Math.max(
    0,
    Math.ceil((Date.parse(offer.expires_at) - now - offset) / 1000),
  );
  return (
    <article className="offer-row">
      <div>
        <h3>Order #{short(offer.order_id)}</h3>
        <p className="muted fine">
          <Clock3 size={14} />{" "}
          {remaining > 0
            ? remaining + "s estimated remaining"
            : "Deadline reached"}
        </p>
      </div>
      <div className="row wrap">
        <Button data-guide="acceptOffer" onClick={accept} disabled={pending}>
          Accept
        </Button>
        <Button className="secondary" onClick={decline} disabled={pending}>
          Decline
        </Button>
      </div>
    </article>
  );
}

export function RiderDesk({
  data,
  actorId,
  token,
  isDemo,
  moving,
  setMoving,
  movementError,
  receivedAt,
}: {
  data: Workspace;
  actorId: string;
  token: string;
  isDemo: boolean;
  moving: boolean;
  setMoving: (value: boolean) => void;
  movementError: unknown;
  receivedAt: number;
}) {
  const cache = useQueryClient();
  const { rider } = data;
  const update = useStatus(token);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const offerAction = useMutation({
    mutationFn: ({
      id,
      action,
    }: {
      id: string;
      action: "accept" | "decline";
    }) =>
      api("/riders/" + actorId + "/offers/" + id + "/" + action, {
        token,
        method: "POST",
      }),
    onSettled: () =>
      cache.invalidateQueries({ queryKey: ["workspace", token] }),
  });
  useEffect(() => {
    if (!sharing) return;
    if (!navigator.geolocation) {
      setLocationError("This browser has no location service.");
      setSharing(false);
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function sample() {
      navigator.geolocation.getCurrentPosition(
        async ({ coords }) => {
          if (controller.signal.aborted) return;
          try {
            await api("/riders/" + actorId + "/location", {
              token,
              method: "POST",
              body: { lat: coords.latitude, lng: coords.longitude },
              signal: controller.signal,
            });
            if (!controller.signal.aborted) setLocationError(null);
          } catch (error) {
            if (!controller.signal.aborted)
              setLocationError(
                error instanceof Error
                  ? error.message
                  : "Location update failed.",
              );
          }
          if (!controller.signal.aborted) timer = setTimeout(sample, 5000);
        },
        (failure) => {
          if (controller.signal.aborted) return;
          setLocationError(
            "Location permission or a current position is unavailable.",
          );
          if (failure.code === 1) setSharing(false);
          else timer = setTimeout(sample, 5000);
        },
        { timeout: 4000, maximumAge: 4000 },
      );
    }
    sample();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sharing, actorId, token]);
  const current = data.orders[0];
  const pins: Pin[] = [];
  if (rider?.fix)
    pins.push({
      ...rider.fix,
      key: "rider",
      kind: "rider",
      label: "Your reported position",
    });
  if (current)
    pins.push(
      {
        ...current.restaurant,
        key: "pickup",
        kind: "pickup",
        label: "Restaurant pickup",
      },
      {
        ...current.customer,
        key: "dropoff",
        kind: "dropoff",
        label: "Delivery destination",
      },
    );
  const offset = (data.server_time_ms ?? receivedAt) - receivedAt;
  return (
    <>
      <Heading
        eyebrow="Rider workspace"
        title="Delivery run"
        detail="Manage availability, review offers and update your active deliveries."
        action={
          isDemo ? (
            <Button onClick={() => setMoving(!moving)}>
              <Radio size={17} />
              {moving ? "Stop simulation" : "Start location simulation"}
            </Button>
          ) : (
            <div className="row wrap">
              <Button
                className="secondary"
                onClick={() => {
                  setSharing(false);
                  setMoving(!moving);
                }}
              >
                {moving ? "Stop simulation" : "Simulate location"}
              </Button>
              <Button
                onClick={() => {
                  setMoving(false);
                  setLocationError(null);
                  setSharing((value) => !value);
                }}
                aria-pressed={sharing}
              >
                <Radio size={17} />
                {sharing ? "Stop sharing location" : "Share device location"}
              </Button>
            </div>
          )
        }
      />
      <ErrorNote
        error={
          movementError ?? (locationError ? new Error(locationError) : null)
        }
      />
      <div className="summary-grid three">
        <Metric
          label="Presence"
          value={<StatusPill status={rider?.presence ?? "Unavailable"} />}
        />
        <Metric
          label="Confirmed load"
          value={rider ? `${rider.activeLoad} / ${rider.capacity}` : "—"}
        />
        <Metric label="Actionable offers" value={data.offers.length} />
      </div>
      <div className="content-grid">
        <div className="column">
          <Panel
            focus="rider-offers"
            title="Incoming offers"
            aside={<Bike size={18} />}
          >
            <ErrorNote error={offerAction.error} />
            {data.offers.length ? (
              data.offers.map((offer) => (
                <OfferRow
                  key={offer.offer_id}
                  offer={offer}
                  offset={offset}
                  pending={offerAction.isPending}
                  accept={() =>
                    offerAction.mutate({ id: offer.offer_id, action: "accept" })
                  }
                  decline={() =>
                    offerAction.mutate({
                      id: offer.offer_id,
                      action: "decline",
                    })
                  }
                />
              ))
            ) : (
              <Empty
                title="No offers right now"
                detail="Keep sending location pings to remain available for dispatch."
              />
            )}
          </Panel>
          <Panel focus="rider-assignments" title="Current assignments">
            <ErrorNote error={update.error} />
            {data.orders.length ? (
              data.orders.map((order) => {
                const batch = data.route_batches?.find(
                  (route) => route.order_id === order.id,
                );
                const blocked =
                  order.status === "READY"
                    ? batch?.pickup_blocked
                    : batch?.delivery_blocked;
                return (
                  <OrderCard
                    key={order.id}
                    order={order}
                    action={
                      (order.status === "READY" ||
                        order.status === "PICKED_UP") && (
                        <div className="column">
                          {batch && (
                            <p className="fine muted">
                              Paired with #{short(batch.anchor_order_id)}
                              {blocked
                                ? " · complete the earlier stop first"
                                : ""}
                            </p>
                          )}
                          <Button
                            data-guide={
                              order.status === "READY" ? "pickup" : "deliver"
                            }
                            disabled={update.isPending || blocked}
                            onClick={() =>
                              update.mutate({
                                id: order.id,
                                status:
                                  order.status === "READY"
                                    ? "PICKED_UP"
                                    : "DELIVERED",
                              })
                            }
                          >
                            {order.status === "READY"
                              ? "Confirm pickup"
                              : "Complete delivery"}
                          </Button>
                        </div>
                      )
                    }
                  />
                );
              })
            ) : (
              <Empty
                title="No active delivery"
                detail="Accept an offer to reserve a carrying slot."
              />
            )}
          </Panel>
          <Panel title="Assignment history">
            {data.assignment_history?.length ? (
              <div className="order-picker">
                {data.assignment_history.map((row) => (
                  <div className="row wrap" key={row.id}>
                    <strong>#{short(row.orderId)}</strong>
                    <StatusPill status={row.order.status} />
                    <span className="muted">{when(row.endedAt)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="No completed assignments"
                detail="Closed deliveries appear here."
              />
            )}
          </Panel>
        </div>
        <Panel
          focus="rider-map"
          title={moving ? "Simulated rider position" : "Current rider position"}
          aside={<StatusPill status={rider?.presence ?? "Unknown"} />}
        >
          <FleetMap pins={pins} center={rider ?? undefined} fitKey={actorId} />
          <p className="muted fine map-footer">
            {isDemo
              ? "Simulation posts position updates to the API every five seconds. Presence expires 60 seconds after the last accepted ping."
              : "Availability uses the last position received by the API."}
          </p>
        </Panel>
      </div>
    </>
  );
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: React.ReactNode;
  detail?: string;
}) {
  return (
    <div className="metric">
      <p>{label}</p>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function ProductionActivity({ data }: { data: Operations }) {
  const [tab, setTab] = useState<"Orders" | "Riders" | "Restaurants">("Orders");
  const riders = new Map(
    data.fleet.map((r) => [r.id, r.user.displayName ?? short(r.id)]),
  );
  const headings = {
    Orders: ["Order", "Restaurant", "Payment", "Total", "Status", "Rider"],
    Riders: ["Rider", "Presence", "Load", "Active deliveries", "Joined"],
    Restaurants: ["Restaurant", "Pickup coordinates", "Orders", "Joined"],
  };
  const rows: React.ReactNode[][] =
    tab === "Orders"
      ? data.orders.map((o) => {
          const assignment = o.assignments[0];
          return [
            <span title={o.id}>
              #{short(o.id)}
              <small>{when(o.createdAt)}</small>
            </span>,
            o.restaurant.user.displayName ?? short(o.restaurant.id),
            o.payment?.succeededAt ? "Paid" : "Pending",
            money(o.total),
            <StatusPill status={o.status} />,
            assignment
              ? (riders.get(assignment.riderId) ?? short(assignment.riderId))
              : "Unassigned",
          ];
        })
      : tab === "Riders"
        ? data.fleet.map((r) => [
            <span>
              {riders.get(r.id)}
              <small>#{short(r.id)}</small>
            </span>,
            title(r.presence),
            r.activeLoad + " / " + r.capacity,
            r.assignments
              .map(
                (a) => "#" + short(a.orderId) + " · " + title(a.order.status),
              )
              .join(", ") || "None",
            when(r.user.createdAt),
          ])
        : data.restaurants.map((r) => [
            <span>
              {r.user.displayName}
              <small>#{short(r.id)}</small>
            </span>,
            r.lat.toFixed(5) + ", " + r.lng.toFixed(5),
            r._count.orders,
            when(r.user.createdAt),
          ]);
  return (
    <Panel title="Production activity" className="production-activity">
      <div className="row wrap">
        {(["Orders", "Riders", "Restaurants"] as const).map((name) => (
          <Button
            key={name}
            aria-pressed={tab === name}
            className={tab === name ? "" : "secondary"}
            onClick={() => setTab(name)}
          >
            {name}
          </Button>
        ))}
      </div>
      {rows.length ? (
        <div
          className="activity-scroll"
          tabIndex={0}
          role="region"
          aria-label={tab}
        >
          <table>
            <thead>
              <tr>
                {headings[tab].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, i) => (
                    <td key={i}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title={"No " + tab.toLowerCase() + " yet"}
          detail="New activity will appear here automatically."
        />
      )}
      <p className="fine muted">
        {tab === "Orders"
          ? "Latest 60 orders"
          : "Up to 1,000 " + tab.toLowerCase()}{" "}
        · {rows.length} shown
      </p>
    </Panel>
  );
}
export function OperationsDesk({
  token,
  isDemo,
}: {
  token: string;
  isDemo: boolean;
}) {
  const [selected, setSelected] = useState("");
  const view = useQuery({
    queryKey: ["operations", token],
    queryFn: ({ signal }) => api<Operations>("/operations", { token, signal }),
    refetchInterval: 5000,
  });
  const cache = useQueryClient();
  useEffect(() => {
    if (!token && view.error instanceof ApiError && view.error.status === 401)
      void cache.invalidateQueries({ queryKey: ["account-session"] });
  }, [cache, token, view.error]);
  const data = view.data;
  const selectedId = selected || data?.orders[0]?.id;
  const delay = useQuery({
    queryKey: ["delay", token, selectedId],
    enabled: !!selectedId,
    queryFn: ({ signal }) =>
      api<Delay>(
        (isDemo ? "/demo/orders/" : "/admin/orders/") + selectedId + "/delay",
        { token, signal },
      ),
    refetchInterval: 10000,
  });
  const online = data?.fleet.filter((r) => r.presence === "online").length ?? 0;
  const offline =
    data?.fleet.filter((r) => r.presence === "offline").length ?? 0;
  const unknown =
    data?.fleet.filter((r) => r.presence === "unavailable").length ?? 0;
  const load = data?.fleet.reduce((sum, r) => sum + r.activeLoad, 0) ?? 0;
  const capacity = data?.fleet.reduce((sum, r) => sum + r.capacity, 0) ?? 0;
  const pins: Pin[] =
    data?.fleet.flatMap((r) =>
      r.fix
        ? [
            {
              ...r.fix,
              key: r.id,
              label: "Rider #" + short(r.id),
              kind: "rider",
            },
          ]
        : [],
    ) ?? [];
  return (
    <>
      <Heading
        eyebrow={isDemo ? "Evaluation · read-only" : "Admin workspace"}
        title="Operations center"
        detail={
          isDemo
            ? "Monitor the riders and orders created in this demo session."
            : "Monitor live fleet activity, dispatch and service health."
        }
        action={
          data && (
            <span className="pill ready">
              <span />
              Auto-refresh · 5s
            </span>
          )
        }
      />
      {!isDemo && data?.canInviteAdmins && <AdminInvite />}
      <ErrorNote error={view.error} retry={() => void view.refetch()} />
      {view.isPending ? (
        <Skeleton />
      ) : (
        data && (
          <>
            <div className="summary-grid">
              <Metric
                label="Online riders"
                value={online}
                detail={`${offline} offline${unknown ? ", " + unknown + " unknown" : ""}`}
              />
              <Metric
                label="Pending dispatch"
                value={data.dispatch.unassigned}
                detail={data.dispatch.pending + " awaiting relay"}
              />
              <Metric
                label="Capacity in use"
                value={
                  capacity ? Math.round((load / capacity) * 100) + "%" : "—"
                }
                detail={`${load} of ${capacity} observed slots`}
              />
              <Metric
                label="Average dispatch"
                value={
                  data.dispatch.average_seconds === null
                    ? "—"
                    : data.dispatch.average_seconds + "s"
                }
                detail={data.dispatch.sample_count + " measured orders"}
              />
            </div>
            {!isDemo && data.scope === "live" && (
              <ProductionActivity data={data} />
            )}
            <div className="content-grid">
              <div className="column">
                <Panel
                  focus="fleet-map"
                  title="Fleet positions"
                  aside={<Signal size={17} />}
                >
                  <FleetMap pins={pins} label="Online fleet positions" />
                  <p className="map-footer fine muted">
                    {data.fleet.length} riders listed · {pins.length} with
                    current fixes · refreshed{" "}
                    {new Date(data.observed_at_ms).toLocaleTimeString()}
                  </p>
                </Panel>
                <Panel
                  title="Dispatch and service health"
                  aside={<Truck size={18} />}
                >
                  <dl className="detail-list">
                    <div>
                      <dt>Assignments</dt>
                      <dd>{data.dispatch.assignments}</dd>
                    </div>
                    <div>
                      <dt>Expired offers</dt>
                      <dd>
                        {data.offers.find((o) => o.status === "EXPIRED")
                          ?.count ?? 0}
                      </dd>
                    </div>
                    <div>
                      <dt>PostgreSQL</dt>
                      <dd>{title(data.services.database)}</dd>
                    </div>
                    <div>
                      <dt>Redis</dt>
                      <dd>{title(data.services.redis)}</dd>
                    </div>
                    {!isDemo && (
                      <div>
                        <dt>Dispatch worker</dt>
                        <dd>
                          {data.services.dispatch_worker
                            ? "Recently reported"
                            : "No recent sample"}
                        </dd>
                      </div>
                    )}
                    {!isDemo &&
                      data.services.dispatch_worker &&
                      Object.entries(data.services.dispatch_worker.counts).map(
                        ([state, count]) => (
                          <div key={state}>
                            <dt>Queue · {title(state)}</dt>
                            <dd>{count}</dd>
                          </div>
                        ),
                      )}
                  </dl>
                </Panel>
                <RecentOperations token={token} />
              </div>
              <div className="column">
                <Panel title="Orders by status">
                  <div
                    className="chart"
                    role="img"
                    aria-label={data.statuses
                      .map((row) => title(row.status) + " " + row.count)
                      .join(", ")}
                  >
                    <OrderChart statuses={data.statuses} />
                  </div>
                </Panel>
                <Panel title="Delay evidence">
                  {data.orders.length ? (
                    <>
                      <label>
                        Inspect order{" "}
                        <select
                          value={selectedId}
                          onChange={(event) => setSelected(event.target.value)}
                        >
                          {data.orders.map((o) => (
                            <option value={o.id} key={o.id}>
                              #{short(o.id)} · {title(o.status)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <ErrorNote error={delay.error} />
                      {delay.isFetching && !delay.data ? (
                        <Skeleton />
                      ) : (
                        delay.data && (
                          <div className="delay-info">
                            <StatusPill status={delay.data.reason} />
                            <dl className="detail-list">
                              {Object.entries(delay.data.evidence).map(
                                ([key, value]) => (
                                  <div key={key}>
                                    <dt>{title(key)}</dt>
                                    <dd>
                                      {value === null
                                        ? "Unavailable"
                                        : String(value)}
                                    </dd>
                                  </div>
                                ),
                              )}
                            </dl>
                          </div>
                        )
                      )}
                    </>
                  ) : (
                    <Empty
                      title="No orders to inspect"
                      detail="Select an order once the session has activity."
                    />
                  )}
                </Panel>
              </div>
            </div>
          </>
        )
      )}
    </>
  );
}
