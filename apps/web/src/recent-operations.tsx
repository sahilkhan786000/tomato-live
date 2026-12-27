import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play, Search } from "lucide-react";
import { api, type Status } from "./api";
import {
  Empty,
  ErrorNote,
  Panel,
  short,
  Skeleton,
  StatusPill,
  title,
} from "./ui";
import { Button } from "./components/ui/button";

type Activity = {
  orders: {
    id: string;
    restaurant: string;
    status: Status;
    at: string;
    events: { event: string; at: string; rider?: string }[];
  }[];
  next: string | null;
};
const clock = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
function Stamp({ at }: { at: string }) {
  return (
    <time dateTime={at} title={at}>
      {clock.format(new Date(at))}
    </time>
  );
}
export function RecentOperations({ token }: { token: string }) {
  const [filter, setFilter] = useState({ prefix: "", status: "" });
  const [draft, setDraft] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [expanded, setExpanded] = useState("");
  const before = pages.at(-1);
  const live = !paused && !before && !expanded;
  const query = useQuery({
    queryKey: ["order-activity", token, filter, before],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (filter.prefix) params.set("prefix", filter.prefix);
      if (filter.status) params.set("status", filter.status);
      if (before) params.set("before", before);
      return api<Activity>("/operations/activity?" + params, { token, signal });
    },
    refetchInterval: live ? 5000 : false,
    refetchOnWindowFocus: live,
    refetchOnReconnect: live,
  });
  const next = query.data?.next;
  function change(prefix: string, status: string) {
    setFilter({ prefix, status });
    setPages([]);
    setExpanded("");
    setPaused(false);
  }
  return (
    <Panel
      title="Recent operations"
      className="order-activity"
      aside={
        <button
          className="text-link"
          type="button"
          onClick={() => {
            if (live) setPaused(true);
            else {
              setExpanded("");
              setPages([]);
              setPaused(false);
              if (!before) void query.refetch();
            }
          }}
        >
          {live ? (
            <>
              <Pause size={14} />
              Pause
            </>
          ) : (
            <>
              <Play size={14} />
              Go live
            </>
          )}
        </button>
      }
    >
      <p className="muted fine">
        {live
          ? "Latest update per order · Refreshes every 5 seconds"
          : "Updates paused · Go live to see the newest orders"}
      </p>
      <form
        className="activity-filters"
        onSubmit={(e) => {
          e.preventDefault();
          change(draft.trim(), filter.status);
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Order ID or prefix"
          placeholder="Order ID or prefix"
          maxLength={37}
          pattern={"#?[0-9a-fA-F][0-9a-fA-F\\x2D]{0,35}"}
          title="Enter an order ID or its first characters"
        />
        <Button aria-label="Find order">
          <Search size={16} />
        </Button>
        <select
          aria-label="Filter by order status"
          value={filter.status}
          onChange={(e) => change(filter.prefix, e.target.value)}
        >
          <option value="">All statuses</option>
          {[
            "PLACED",
            "ACCEPTED",
            "READY",
            "PICKED_UP",
            "DELIVERED",
            "CANCELLED",
          ].map((status) => (
            <option value={status} key={status}>
              {title(status)}
            </option>
          ))}
        </select>
      </form>
      {(filter.status || filter.prefix) && (
        <button
          className="text-link fine"
          onClick={() => {
            setDraft("");
            change("", "");
          }}
        >
          Clear filters {filter.prefix}
        </button>
      )}
      <ErrorNote error={query.error} retry={() => void query.refetch()} />
      {query.isPending ? (
        <Skeleton />
      ) : query.data?.orders.length === 0 ? (
        <Empty
          title="No matching activity"
          detail="New orders and updates appear here. Check your filters."
        />
      ) : (
        query.data?.orders.map((row) => (
          <div className="operation-row" key={row.id}>
            <button
              type="button"
              aria-expanded={expanded === row.id}
              onClick={() => setExpanded(expanded === row.id ? "" : row.id)}
            >
              <span>
                <strong>#{short(row.id)}</strong> · {row.restaurant}
              </span>
              <StatusPill status={row.status} />
              <span className="activity-meta">
                {row.events[0]?.event !== row.status && row.events.length
                  ? title(row.events[0].event) + " · "
                  : ""}
                <Stamp at={row.at} />
              </span>
              <span className="activity-action">
                {expanded === row.id
                  ? "Hide timeline"
                  : "Timeline (" + row.events.length + ")"}
              </span>
            </button>
            {expanded === row.id && (
              <div className="activity-expanded">
                <code>{row.id}</code>
                <ol>
                  {row.events.map((entry, i) => (
                    <li key={i}>
                      <span>
                        {title(entry.event)}
                        {entry.rider ? " · " + entry.rider : ""}
                      </span>
                      <Stamp at={entry.at} />
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        ))
      )}
      {(before || next) && (
        <div className="activity-paging">
          <button
            className="text-link"
            disabled={!before}
            onClick={() => {
              setPages(pages.slice(0, -1));
              setExpanded("");
            }}
          >
            Newer
          </button>
          <span>Page {pages.length + 1}</span>
          <button
            className="text-link"
            disabled={!next}
            onClick={() => {
              if (next) setPages([...pages, next]);
              setExpanded("");
            }}
          >
            Older
          </button>
        </div>
      )}
    </Panel>
  );
}
