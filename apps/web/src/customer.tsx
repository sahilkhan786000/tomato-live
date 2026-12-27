import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Check, MapPin, Radio, Send, ShoppingBag, Timer } from "lucide-react";
import {
  ApiError,
  api,
  followOrder,
  type Demo,
  type Order,
  type Restaurant,
  type SupportReply,
  type Tracking,
} from "./api";
import { FleetMap, type Pin } from "./map";
import { Button } from "./components/ui/button";
import {
  Empty,
  ErrorNote,
  Heading,
  money,
  Panel,
  short,
  StatusPill,
  title,
  when,
} from "./ui";

function useTracking(id: string | undefined, token: string) {
  const [data, setData] = useState<Tracking | null>(null);
  const [connection, setConnection] = useState("Connecting");
  const cache = useQueryClient();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let backoff = 1000;
    const reconnect = () => {
      if (controller.signal.aborted) return;
      setConnection("Reconnecting");
      timer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 10000);
    };
    function connect() {
      void followOrder(id!, token, controller.signal, (event, next) => {
        if (controller.signal.aborted) return;
        backoff = 1000;
        setConnection("Live");
        setData(next);
        if (event === "status" || event === "assignment")
          void cache.invalidateQueries({ queryKey: ["workspace", token] });
      })
        .then(reconnect)
        .catch((error) => {
          if (controller.signal.aborted) return;
          if (
            error instanceof ApiError &&
            [401, 403, 404].includes(error.status)
          )
            setConnection("Unavailable");
          else reconnect();
        });
    }
    connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, token, cache]);
  return { data: data?.id === id ? data : null, connection };
}

function SupportDetails({ reply }: { reply: SupportReply }) {
  return (
    <details className="support-details">
      <summary>View AI details</summary>
      <dl>
        <dt>Provider</dt>
        <dd>
          {reply.demo_details?.provider ??
            (reply.source === "gemini"
              ? "Gemini"
              : reply.mode === "fallback"
                ? "Local order service"
                : "Not recorded")}
        </dd>
      </dl>
    </details>
  );
}
function SupportChat({
  demo,
  token,
  orderId,
  guidedReply,
  guidedAsking,
}: {
  demo: boolean;
  token: string;
  orderId: string;
  guidedReply?: SupportReply;
  guidedAsking?: boolean;
}) {
  const [question, setQuestion] = useState("");
  const cache = useQueryClient();
  const threadRef = useRef<HTMLDivElement>(null);
  const history = useInfiniteQuery({
    queryKey: [
      "support",
      orderId,
      guidedReply?.order_id === orderId ? guidedReply.message_id : null,
    ],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) =>
      api<{
        messages: { question: string; reply: SupportReply }[];
        next_before: string | null;
      }>(
        "/orders/" +
          orderId +
          "/support" +
          (pageParam ? "?before=" + pageParam : ""),
        { token, signal },
      ),
    getNextPageParam: (page) => page.next_before,
    gcTime: 0,
  });
  const ask = useMutation({
    mutationFn: (text: string) =>
      api<SupportReply>("/support/ask", {
        token,
        method: "POST",
        body: { order_id: orderId, question: text },
      }),
    onSuccess: (reply) => {
      setQuestion("");
      void cache.invalidateQueries({ queryKey: ["support", reply.order_id] });
    },
  });
  const thread =
    history.data?.pages
      .slice()
      .reverse()
      .flatMap((page) => page.messages) ?? [];
  if (
    ask.data &&
    !thread.some((row) => row.reply.message_id === ask.data.message_id)
  )
    thread.push({ question: ask.variables, reply: ask.data });
  const newest = thread.at(-1)?.reply.message_id;
  useEffect(() => {
    const node = threadRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [newest, ask.isPending]);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (question.trim() && !ask.isPending && !guidedAsking)
      ask.mutate(question.trim());
  }
  return (
    <Panel
      focus="order-support"
      title="Tomato Support"
      aside={<span className="support-disclosure">AI-assisted</span>}
    >
      <ErrorNote error={history.error} retry={() => void history.refetch()} />
      <div ref={threadRef} className="chat-thread" aria-live="polite">
        {history.hasNextPage && (
          <button
            type="button"
            className="text-link"
            disabled={history.isFetching}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? "Loading…" : "Show earlier messages"}
          </button>
        )}
        {history.isPending ? (
          <p className="muted">Loading conversation…</p>
        ) : thread.length === 0 && !history.isError ? (
          <p className="muted">Ask about this order’s status, rider or ETA.</p>
        ) : (
          thread.map((item) => (
            <div className="chat-pair" key={item.reply.message_id}>
              <p className="chat-question">{item.question}</p>
              <p data-guide="reply" className="chat-reply">
                {item.reply.answer}
                <small>
                  <time dateTime={item.reply.created_at}>
                    {when(item.reply.created_at)}
                  </time>
                </small>
              </p>
              {demo && <SupportDetails reply={item.reply} />}
            </div>
          ))
        )}
        {(ask.isPending || guidedAsking) && (
          <p className="muted">Checking your order…</p>
        )}
      </div>
      <ErrorNote error={ask.error} />
      <form className="row chat-form" onSubmit={submit}>
        <input
          data-guide="question"
          aria-label="Ask about this order"
          maxLength={500}
          value={guidedAsking ? "Where is my order?" : question}
          readOnly={guidedAsking}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Where is my order?"
          required
        />
        <Button
          data-guide="support"
          aria-label="Send question"
          disabled={guidedAsking || ask.isPending || !question.trim()}
        >
          <Send size={16} />
        </Button>
      </form>
    </Panel>
  );
}

function OrderTracking({
  demo,
  order,
  token,
  evaluation,
  canPay,
  guidedReply,
  guidedAsking,
}: {
  order: Order;
  token: string;
  demo: boolean;
  evaluation: boolean;
  canPay: boolean;
  guidedReply?: SupportReply;
  guidedAsking?: boolean;
}) {
  const cache = useQueryClient();
  const [trackingEnabled, setTrackingEnabled] = useState(true);
  const { data, connection } = useTracking(
    trackingEnabled ? order.id : undefined,
    token,
  );
  const payment = useMutation({
    mutationFn: () =>
      api(
        (evaluation ? "/demo/orders/" : "/account/orders/") + order.id + "/pay",
        {
          token,
          method: "POST",
        },
      ),
    onSuccess: () =>
      cache.invalidateQueries({ queryKey: ["workspace", token] }),
  });
  const cancel = useMutation({
    mutationFn: () =>
      api("/orders/" + order.id + "/status", {
        token,
        method: "POST",
        body: { status: "CANCELLED" },
      }),
    onSuccess: () =>
      cache.invalidateQueries({ queryKey: ["workspace", token] }),
  });
  const pins: Pin[] = [
    {
      ...order.restaurant,
      key: "pickup",
      kind: "pickup",
      label: "Restaurant pickup",
    },
    {
      ...order.customer,
      key: "dropoff",
      kind: "dropoff",
      label: "Delivery destination",
    },
  ];
  if (data?.rider_location)
    pins.push({
      ...data.rider_location,
      key: "rider",
      kind: "rider",
      label: "Assigned rider",
    });
  const status = data?.status ?? order.status;
  const eta = data?.eta;
  return (
    <>
      <Panel
        focus="order-tracking"
        title={"Order #" + short(order.id)}
        aside={<StatusPill status={status} />}
      >
        <div className="tracking-metrics">
          <div data-guide="eta">
            <Timer size={18} />
            <span>Estimated travel time</span>
            <strong>
              {eta?.state === "delivered"
                ? "Delivered"
                : typeof eta?.seconds === "number"
                  ? Math.ceil(eta.seconds / 60) + " min"
                  : eta?.state === "stale"
                    ? "Location stale"
                    : "Unavailable"}
            </strong>
          </div>
          <div>
            <Radio size={18} />
            <span>Tracking connection</span>
            <strong role="status">
              {trackingEnabled ? connection : "Paused"}
            </strong>
          </div>
          <div>
            <MapPin size={18} />
            <span>Rider assignment</span>
            <strong>
              {data?.rider_id || order.assignments.length
                ? "Assigned"
                : "Waiting"}
            </strong>
          </div>
        </div>
        <FleetMap
          pins={pins}
          fitKey={order.id}
          label="Pickup, delivery and assigned rider"
        />
        <div className="row map-footer">
          <div className="map-key">
            <i className="key-pickup" /> Pickup <i className="key-dropoff" />{" "}
            Delivery{" "}
            {data?.rider_location && (
              <>
                <i className="key-rider" /> Rider
              </>
            )}
          </div>
          <button
            type="button"
            className="text-link"
            onClick={() => setTrackingEnabled((v) => !v)}
          >
            {trackingEnabled ? "Pause tracking" : "Resume tracking"}
          </button>
        </div>
        <div className="order-lines">
          {order.items.map((item) => (
            <div key={item.id}>
              <span>
                {item.quantity} × {item.name}
              </span>
              <strong>{money(item.quantity * item.unitPrice)}</strong>
            </div>
          ))}
          <div data-guide="paid" className="total">
            <span>
              Total · {order.payment?.succeededAt ? "Paid" : "Payment pending"}
            </span>
            <strong>{money(order.total)}</strong>
          </div>
        </div>
        {status === "PLACED" && (
          <div className="row wrap">
            {canPay && !order.payment?.succeededAt && (
              <Button
                data-guide="payment"
                onClick={() => payment.mutate()}
                disabled={payment.isPending}
              >
                {payment.isPending ? "Processing…" : "Simulate payment"}
              </Button>
            )}
            <Button
              className="secondary"
              onClick={() => cancel.mutate()}
              disabled={cancel.isPending}
            >
              Cancel order
            </Button>
          </div>
        )}
        <ErrorNote error={payment.error ?? cancel.error} />
      </Panel>
      <Panel focus="order-timeline" title="Order timeline">
        {order.history.length === 0 ? (
          <Empty
            title="No recorded transitions"
            detail="Updates appear when this order changes status."
          />
        ) : (
          <ol className="timeline">
            {order.history.map((item) => (
              <li
                data-guide={
                  item.status === "DELIVERED" ? "delivered" : undefined
                }
                key={item.id}
              >
                <span className="timeline-dot">
                  <Check size={11} />
                </span>
                <div>
                  <strong>{title(item.status)}</strong>
                  <p>{when(item.createdAt)}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Panel>
      <SupportChat
        demo={demo}
        token={token}
        orderId={order.id}
        guidedReply={guidedReply}
        guidedAsking={guidedAsking}
      />
    </>
  );
}

export function Customer({
  orders,
  restaurants,
  token,
  demo,
  evaluation,
  canPay,
  guidedReply,
  guidedAsking,
}: {
  orders: Order[];
  restaurants: Restaurant[];
  token: string;
  demo?: Demo;
  evaluation: boolean;
  canPay: boolean;
  guidedReply?: SupportReply;
  guidedAsking?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const selected = params.get("order");
  function setSelected(id: string) {
    setParams(
      (previous) => {
        previous.set("order", id);
        return previous;
      },
      { replace: true },
    );
  }
  const [restaurant, setRestaurant] = useState("");
  const [item, setItem] = useState("Lunch bowl");
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState("25000");
  const cache = useQueryClient();
  const order = orders.find((row) => row.id === selected) ?? orders[0];
  const attempts = useRef<{ payload: string; key: string } | null>(null);
  const create = useMutation({
    mutationFn: () => {
      const body = {
        restaurant_id: restaurant || restaurants[0]?.id,
        items: [
          {
            name: item.trim(),
            quantity: Number(quantity),
            unit_price: Number(price),
          },
        ],
      };
      const payload = JSON.stringify(body);
      if (attempts.current?.payload !== payload)
        attempts.current = { payload, key: crypto.randomUUID() };
      return api<{ id: string }>("/orders", {
        token,
        method: "POST",
        body,
        key: attempts.current.key,
      });
    },
    onSuccess: async (result) => {
      attempts.current = null;
      await cache.invalidateQueries({ queryKey: ["workspace", token] });
      setSelected(result.id);
    },
  });
  return (
    <>
      <Heading
        eyebrow="Customer workspace"
        title="Your deliveries"
        detail="Place an order, follow its progress and get answers from its records."
      />
      <div className="content-grid">
        <div className="column">
          <Panel
            focus="new-order"
            title="New order"
            aside={<ShoppingBag size={18} />}
          >
            {restaurants.length === 0 ? (
              <Empty
                title="No restaurants available"
                detail="Sign in to a workspace with a restaurant or launch an evaluation demo."
              />
            ) : (
              <form
                className="order-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  create.mutate();
                }}
              >
                <label>
                  Restaurant
                  <select
                    value={restaurant || restaurants[0].id}
                    onChange={(event) => setRestaurant(event.target.value)}
                  >
                    {restaurants.map((r, index) => (
                      <option value={r.id} key={r.id}>
                        {demo
                          ? "Demo kitchen " + (index + 1)
                          : (r.displayName ?? "Restaurant #" + short(r.id))}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Item
                  <input
                    maxLength={120}
                    required
                    value={item}
                    onChange={(event) => setItem(event.target.value)}
                  />
                </label>
                <div className="two-fields">
                  <label>
                    Quantity
                    <input
                      type="number"
                      value={quantity}
                      min={1}
                      max={1000}
                      required
                      onChange={(event) => setQuantity(event.target.value)}
                    />
                  </label>
                  <label>
                    Unit price (paise)
                    <input
                      type="number"
                      value={price}
                      min={1}
                      max={2147483647}
                      required
                      onChange={(event) => setPrice(event.target.value)}
                    />
                  </label>
                </div>
                <div data-guide="total" className="row order-preview">
                  <span>Order total</span>
                  <strong>{money(Number(quantity) * Number(price))}</strong>
                </div>
                {demo && (
                  <p className="muted fine">
                    Simulated pricing and saved demo delivery coordinates.
                  </p>
                )}
                <ErrorNote error={create.error} />
                <Button
                  data-guide="checkout"
                  disabled={create.isPending || !item.trim()}
                >
                  {create.isPending ? "Placing…" : "Place order"}
                </Button>
              </form>
            )}
          </Panel>
          <Panel
            title="Orders"
            aside={<span className="count">{orders.length}</span>}
          >
            {orders.length ? (
              <div className="order-picker">
                {orders.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    aria-pressed={order?.id === row.id}
                    onClick={() => setSelected(row.id)}
                  >
                    <span>
                      <strong>#{short(row.id)}</strong>
                      <small>{money(row.total)}</small>
                    </span>
                    <StatusPill status={row.status} />
                  </button>
                ))}
              </div>
            ) : (
              <Empty
                title="No orders yet"
                detail="Your placed orders and order history appear here."
              />
            )}
          </Panel>
        </div>
        <div className="column">
          {order ? (
            <OrderTracking
              key={order.id}
              demo={!!demo}
              order={order}
              token={token}
              evaluation={evaluation}
              canPay={canPay}
              guidedReply={guidedReply}
              guidedAsking={guidedAsking}
            />
          ) : (
            <Panel title="Live tracking">
              <Empty
                title="Track your first order"
                detail="Place an order to see the pickup, delivery point and rider updates on the map."
              />
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
