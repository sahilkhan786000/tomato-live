import type { PrismaClient, User } from "@prisma/client";
import type { Response } from "express";
import type { Redis } from "ioredis";
import { z } from "zod";
import { adminRemovedChannel } from "./admin-access.js";
import { Failure } from "./auth.js";
import type { Config } from "./config.js";
import { estimateEta } from "./eta.js";
import {
  liveLocation,
  presenceMs,
  riderLocationChannel,
  scopedChannel,
  type LiveLocation,
  type RiderLocations,
} from "./locations.js";
import { trackingChange, trackingChannel } from "./tracking-events.js";

const locationMessage = liveLocation.extend({ rider_id: z.string().uuid() });
const heartbeatMs = 15_000;
const peerLimit = 1000;

function readState(db: PrismaClient, id: string) {
  return db.$transaction(
    (tx) =>
      tx.order.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          total: true,
          createdAt: true,
          customerId: true,
          restaurantId: true,
          customer: {
            select: {
              lat: true,
              lng: true,
              user: { select: { demoScope: true } },
            },
          },
          restaurant: { select: { lat: true, lng: true } },
          assignments: {
            where: { endedAt: null },
            select: { id: true, riderId: true },
            take: 1,
          },
          history: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, createdAt: true },
            take: 1,
          },
        },
      }),
    { isolationLevel: "RepeatableRead" },
  );
}
type State = NonNullable<Awaited<ReturnType<typeof readState>>>;
type Viewer = Pick<User, "id" | "role"> & Partial<Pick<User, "demoScope">>;
type Event = "snapshot" | "status" | "assignment" | "location" | "eta";
type Peer = { res: Response; user: Viewer; expiresAt: number };
type Group = {
  id: string;
  peers: Set<Peer>;
  waiting: number;
  dirty: boolean;
  refreshing?: Promise<void>;
  state?: State;
  riderId?: string;
  locationScope?: string | null;
  location: LiveLocation | null;
  fresh: boolean;
};

function allowed(state: State, viewer: Viewer) {
  switch (viewer.role) {
    case "ADMIN":
      return state.customer.user.demoScope === (viewer.demoScope ?? null);
    case "CUSTOMER":
      return state.customerId === viewer.id;
    case "RESTAURANT":
      return state.restaurantId === viewer.id;
    case "RIDER":
      return state.assignments[0]?.riderId === viewer.id;
  }
}

function write(peer: Peer, frame: string) {
  if (peer.res.destroyed) return;
  // A lagging client can recover with a fresh snapshot. Do not queue frames in memory.
  if (Date.now() >= peer.expiresAt || !peer.res.write(frame))
    peer.res.destroy();
}

export class TrackingHub {
  private readonly groups = new Map<string, Group>();
  private readonly byRider = new Map<string, Set<Group>>();
  private subscriber?: Redis;
  private subscription?: Promise<unknown>;
  private peers = 0;
  private handshakes = 0;
  private closed = false;
  private tick = 0;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private db: PrismaClient,
    private redis: Redis,
    private locations: RiderLocations,
    private config: Pick<Config, "ETA_AVERAGE_SPEED_KMH" | "ETA_ROAD_FACTOR">,
    intervalMs = heartbeatMs,
  ) {
    this.timer = setInterval(() => this.heartbeat(), intervalMs);
    this.timer.unref();
  }

  get activeStreams() {
    return this.peers;
  }

  private async subscribe() {
    if (this.closed || this.redis.status !== "ready")
      throw new Failure(503, "TRACKING_UNAVAILABLE");
    if (!this.subscription) {
      const subscriber = this.redis.duplicate({
        lazyConnect: true,
        enableOfflineQueue: true,
        autoResubscribe: false,
        commandTimeout: 2000,
      });
      this.subscriber = subscriber;
      subscriber.on("error", () =>
        console.error("Tracking subscriber connection failed"),
      );
      subscriber.on("close", () => {
        // Redis cannot replay a gap. Existing streams reconnect and take new snapshots.
        if (this.subscriber === subscriber) this.resetSubscriber();
      });
      subscriber.on("message", (channel, message) =>
        this.receive(channel, message),
      );
      subscriber.on("pmessage", (_pattern, channel, message) =>
        this.receive(channel, message),
      );
      this.subscription = (async () => {
        await subscriber.connect();
        await subscriber.subscribe(
          trackingChannel,
          riderLocationChannel,
          adminRemovedChannel,
        );
        await subscriber.psubscribe(
          "tomato:scope:*:" + trackingChannel,
          "tomato:scope:*:" + riderLocationChannel,
        );
      })().catch(() => {
        if (this.subscriber === subscriber) this.resetSubscriber();
        throw new Failure(503, "TRACKING_UNAVAILABLE");
      });
    }
    await this.subscription;
  }

  private resetSubscriber() {
    const subscriber = this.subscriber;
    this.subscriber = undefined;
    this.subscription = undefined;
    subscriber?.disconnect();
    for (const group of this.groups.values()) {
      for (const peer of group.peers) peer.res.destroy();
      this.indexRider(group, undefined);
    }
    this.groups.clear();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.resetSubscriber();
  }

  private indexRider(group: Group, riderId: string | undefined) {
    if (group.riderId === riderId) return;
    if (group.riderId) {
      const indexed = this.byRider.get(group.riderId);
      indexed?.delete(group);
      if (!indexed?.size) this.byRider.delete(group.riderId);
    }
    group.riderId = riderId;
    group.location = null;
    if (riderId) {
      const indexed = this.byRider.get(riderId) ?? new Set<Group>();
      indexed.add(group);
      this.byRider.set(riderId, indexed);
    }
  }

  private release(group: Group) {
    if (
      group.peers.size ||
      group.waiting ||
      this.groups.get(group.id) !== group
    )
      return;
    this.groups.delete(group.id);
    this.indexRider(group, undefined);
  }

  private payload(group: Group, state: State) {
    const now = Date.now();
    const location = group.location;
    const eta = estimateEta(
      state.status,
      location,
      state.restaurant,
      state.customer,
      this.config.ETA_AVERAGE_SPEED_KMH,
      this.config.ETA_ROAD_FACTOR,
      now,
    );
    const history = state.history[0];
    return {
      id: state.id,
      status: state.status,
      total: state.total,
      rider_id: state.assignments[0]?.riderId ?? null,
      rider_location: group.fresh ? location : null,
      eta,
      observed_at_ms: now,
      status_at_ms: (history?.createdAt ?? state.createdAt).getTime(),
      version: {
        history_id: history?.id ?? null,
        assignment_id: state.assignments[0]?.id ?? null,
        location_at_ms: location?.last_seen_ms ?? null,
      },
    };
  }

  private publishLocal(group: Group, event: Event, only?: Peer) {
    const state = group.state;
    if (!state) return;
    group.fresh =
      !!group.location && Date.now() - group.location.last_seen_ms < presenceMs;
    const frame = `event: ${event}\ndata: ${JSON.stringify(this.payload(group, state))}\n\n`;
    for (const peer of only ? [only] : group.peers) {
      if (!allowed(state, peer.user)) peer.res.destroy();
      else write(peer, frame);
    }
  }

  private receive(channel: string, text: string) {
    if (channel === adminRemovedChannel) {
      for (const group of this.groups.values())
        for (const peer of group.peers)
          if (peer.user.role === "ADMIN" && peer.user.id === text)
            peer.res.destroy();
      return;
    }
    try {
      const value: unknown = JSON.parse(text);
      if (
        channel === trackingChannel ||
        channel.endsWith(":" + trackingChannel)
      ) {
        const group = this.groups.get(trackingChange.parse(value).order_id);
        if (
          group &&
          (!group.state ||
            channel ===
              scopedChannel(
                trackingChannel,
                group.state.customer.user.demoScope,
              ))
        )
          this.scheduleRefresh(group);
      } else if (
        channel === riderLocationChannel ||
        channel.endsWith(":" + riderLocationChannel)
      ) {
        const { rider_id, ...location } = locationMessage.parse(value);
        for (const group of this.byRider.get(rider_id) ?? []) {
          if (
            channel !==
            scopedChannel(riderLocationChannel, group.locationScope ?? null)
          )
            continue;
          if (
            group.location &&
            location.last_seen_ms < group.location.last_seen_ms
          )
            continue;
          group.location = location;
          if (!group.refreshing) this.publishLocal(group, "location");
        }
      }
    } catch {
      console.error("Invalid tracking Pub/Sub message");
    }
  }

  private scheduleRefresh(group: Group) {
    void this.refresh(group, true).catch(() => {
      console.error("Tracking snapshot refresh failed");
      for (const { res } of group.peers) res.destroy();
    });
  }

  private refresh(group: Group, invalidated = false) {
    if (group.refreshing) {
      group.dirty ||= invalidated;
      return group.refreshing;
    }
    group.refreshing = (async () => {
      const previous = group.state;
      const previousLocation = group.location;
      // Register before reading. Any invalidation during the read forces another snapshot.
      do {
        group.dirty = false;
        const state = await readState(this.db, group.id);
        if (this.groups.get(group.id) !== group)
          throw new Failure(503, "TRACKING_UNAVAILABLE");
        if (!state) throw new Failure(404, "ORDER_NOT_FOUND");
        const riderId = state.assignments[0]?.riderId;
        group.locationScope = state.customer.user.demoScope;
        this.indexRider(group, riderId);
        if (riderId) {
          const before = group.location;
          const latest = await this.locations
            .scoped(state.customer.user.demoScope)
            .latest(riderId);
          if (this.groups.get(group.id) !== group)
            throw new Failure(503, "TRACKING_UNAVAILABLE");
          // A Pub/Sub update received while reading the hash wins over an older hash read.
          if (
            group.location === before ||
            (latest &&
              latest.last_seen_ms > (group.location?.last_seen_ms ?? 0))
          )
            group.location = latest ?? group.location;
        }
        group.state = state;
      } while (group.dirty);
      if (previous) {
        const state = group.state;
        if (previous.status !== state.status)
          this.publishLocal(group, "status");
        else if (previous.assignments[0]?.id !== state.assignments[0]?.id)
          this.publishLocal(group, "assignment");
        else if (
          previousLocation?.last_seen_ms !== group.location?.last_seen_ms ||
          previousLocation?.lat !== group.location?.lat ||
          previousLocation?.lng !== group.location?.lng
        )
          this.publishLocal(group, "location");
      }
    })().finally(() => {
      group.refreshing = undefined;
    });
    return group.refreshing;
  }

  async open(id: string, res: Response, user: Viewer, expiresAt: number) {
    if (this.peers + this.handshakes >= peerLimit)
      throw new Failure(503, "TRACKING_BUSY");
    this.handshakes++;
    let group: Group | undefined;
    try {
      await this.subscribe();
      if (!this.subscription || this.closed)
        throw new Failure(503, "TRACKING_UNAVAILABLE");
      if (res.destroyed) return;
      group = this.groups.get(id) ?? {
        id,
        peers: new Set(),
        waiting: 0,
        dirty: false,
        location: null,
        fresh: false,
      };
      this.groups.set(id, group);
      group.waiting++;
      await this.refresh(group);
      if (
        user.role === "ADMIN" &&
        !(await this.db.user.findFirst({
          where: { id: user.id, role: "ADMIN" },
          select: { id: true },
        }))
      )
        throw new Failure(401, "UNAUTHORIZED");
      if (res.destroyed) return;
      if (!group.state || !allowed(group.state, user))
        throw new Failure(403, "FORBIDDEN");
      if (Date.now() >= expiresAt) throw new Failure(401, "UNAUTHORIZED");
      const peer = { res, user, expiresAt };
      const watched = group;
      watched.peers.add(peer);
      this.peers++;
      const expiry = setTimeout(() => res.destroy(), expiresAt - Date.now());
      expiry.unref();
      res.once("close", () => {
        clearTimeout(expiry);
        watched.peers.delete(peer);
        this.peers--;
        this.release(watched);
      });
      res.set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      write(peer, "retry: 2000\n\n");
      this.publishLocal(watched, "snapshot", peer);
    } finally {
      this.handshakes--;
      if (group) {
        group.waiting--;
        this.release(group);
      }
    }
  }

  private heartbeat() {
    this.tick++;
    const admins = new Set<Peer>();
    for (const group of this.groups.values()) {
      if (
        !group.refreshing &&
        group.fresh &&
        group.location &&
        Date.now() - group.location.last_seen_ms >= presenceMs
      )
        this.publishLocal(group, "eta");
      for (const peer of group.peers) {
        if (peer.user.role === "ADMIN") admins.add(peer);
        write(peer, ": heartbeat\n\n");
      }
      // Repair a missed invalidation with one authoritative read per watched order.
      if (this.tick % 2 === 0 && group.peers.size) this.scheduleRefresh(group);
    }
    if (admins.size) {
      // Recover from missed revocations with one read across all watched orders.
      const ids = [...new Set([...admins].map((p) => p.user.id))];
      void this.db.user
        .findMany({
          where: { id: { in: ids }, role: "ADMIN" },
          select: { id: true },
        })
        .then((rows) => {
          const active = new Set(rows.map((r) => r.id));
          for (const peer of admins)
            if (!active.has(peer.user.id)) peer.res.destroy();
        })
        .catch(() => {
          for (const peer of admins) peer.res.destroy();
        });
    }
  }
}
