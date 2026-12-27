import type { Redis } from "ioredis";
import { z } from "zod";
import { Failure } from "./auth.js";

export const maxGeoLatitude = 85.05112878;
export const coordinates = z.object({
  lat: z.number().min(-maxGeoLatitude).max(maxGeoLatitude),
  lng: z.number().min(-180).max(180),
});
export const locationInput = coordinates
  .extend({
    sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();
export const radiusSchema = z.number().positive().max(50);
export const presenceMs = 60_000;
const geoKey = "tomato:riders:geo";
const seenKey = "tomato:riders:last-seen";
const latestPrefix = "tomato:riders:latest:";
export const riderLocationChannel = "tomato:riders:location";
export const liveLocation = coordinates.extend({
  last_seen_ms: z.coerce.number().int().positive(),
});
export type LiveLocation = z.infer<typeof liveLocation>;
const serverTime = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
`;

// The location hash and the indexes change together. Ignored pings never extend presence.
const ingest =
  serverTime +
  `
local rider, lat, lng, sequence, ttl = unpack(ARGV)
local previous = redis.call('HGET', KEYS[3], 'sequence')
if previous and (sequence == '' or tonumber(sequence) <= tonumber(previous)) then
  return 0
end
redis.call('GEOADD', KEYS[1], lng, lat, rider)
redis.call('ZADD', KEYS[2], now, rider)
redis.call('HSET', KEYS[3], 'lat', lat, 'lng', lng, 'last_seen_ms', now)
if sequence ~= '' then
  redis.call('HSET', KEYS[3], 'sequence', sequence)
end
redis.call('PEXPIRE', KEYS[3], ttl)
if ARGV[6] == '1' then
  local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now - tonumber(ttl), 'LIMIT', 0, 10)
  if #stale > 0 then
    redis.call('ZREM', KEYS[1], unpack(stale))
    redis.call('ZREM', KEYS[2], unpack(stale))
  end
  redis.call('PEXPIRE', KEYS[1], ttl * 3)
  redis.call('PEXPIRE', KEYS[2], ttl * 3)
end
redis.call('PUBLISH', KEYS[4], cjson.encode({
  rider_id = rider, lat = tonumber(lat), lng = tonumber(lng), last_seen_ms = now
}))
return 1
`;

const search =
  serverTime +
  `
local lng, lat, radius, ttl, limit, latestPrefix = unpack(ARGV)
local nearby = redis.call('GEOSEARCH', KEYS[1], 'FROMLONLAT', lng, lat,
  'BYRADIUS', radius, 'km', 'ASC', 'WITHDIST')
local results = {}
for _, candidate in ipairs(nearby) do
  local seen = redis.call('ZSCORE', KEYS[2], candidate[1])
  if seen and now - tonumber(seen) < tonumber(ttl)
      and redis.call('EXISTS', latestPrefix .. candidate[1]) == 1 then
    table.insert(results, candidate)
    if tonumber(limit) > 0 and #results >= tonumber(limit) then break end
  end
end
return results
`;

const cleanup =
  serverTime +
  `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now - tonumber(ARGV[1]), 'LIMIT', 0, 500)
if #stale > 0 then
  redis.call('ZREM', KEYS[1], unpack(stale))
  redis.call('ZREM', KEYS[2], unpack(stale))
end
return #stale
`;

export class RiderLocations {
  constructor(
    private redis: Redis,
    private defaultRadiusKm: number,
    private scope: string | null = null,
  ) {}

  scoped(scope: string | null) {
    return scope === this.scope
      ? this
      : new RiderLocations(this.redis, this.defaultRadiusKm, scope);
  }

  private key(key: string) {
    return scopedChannel(key, this.scope);
  }

  private async run(script: string, keys: string[], args: (string | number)[]) {
    if (this.redis.status !== "ready")
      throw new Failure(503, "LOCATION_UNAVAILABLE");
    try {
      return await this.redis.eval(script, keys.length, ...keys, ...args);
    } catch (error) {
      console.error(
        "Redis rider location command failed",
        error instanceof Error ? error.name : "Unknown error",
      );
      throw new Failure(503, "LOCATION_UNAVAILABLE");
    }
  }

  async update(
    riderId: string,
    { lat, lng, sequence }: z.infer<typeof locationInput>,
  ) {
    const result = await this.run(
      ingest,
      [
        this.key(geoKey),
        this.key(seenKey),
        this.key(latestPrefix) + riderId,
        this.key(riderLocationChannel),
      ],
      [riderId, lat, lng, sequence ?? "", presenceMs, this.scope ? "1" : "0"],
    );
    return { accepted: result === 1 };
  }

  async nearest(
    center: z.infer<typeof coordinates>,
    options: { radiusKm?: number; limit?: number | null } = {},
  ) {
    const { lat, lng } = coordinates.parse(center);
    const radius = radiusSchema.parse(options.radiusKm ?? this.defaultRadiusKm);
    const limit =
      options.limit === null
        ? 0
        : z
            .number()
            .int()
            .min(1)
            .max(500)
            .parse(options.limit ?? 50);
    const result = await this.run(
      search,
      [this.key(geoKey), this.key(seenKey)],
      [lng, lat, radius, presenceMs, limit, this.key(latestPrefix)],
    );
    return z
      .array(z.tuple([z.string(), z.coerce.number()]))
      .parse(result)
      .map(([riderId, distanceKm]) => ({ riderId, distanceKm }));
  }

  async prune() {
    return this.run(
      cleanup,
      [this.key(geoKey), this.key(seenKey)],
      [presenceMs],
    );
  }

  // Read only the current lab cohort, in a single bounded Redis round trip.
  async latestMany(riders: string[]) {
    if (riders.length > 100) throw new Failure(400, "INVALID_INPUT");
    const pipeline = this.redis.pipeline();
    for (const id of riders)
      pipeline.hmget(this.key(latestPrefix) + id, "lat", "lng", "last_seen_ms");
    const rows = await pipeline.exec();
    if (!rows) throw new Failure(503, "LOCATION_UNAVAILABLE");
    return rows.map(([error, values]) => {
      if (error || !Array.isArray(values))
        throw new Failure(503, "LOCATION_UNAVAILABLE");
      const [lat, lng, last_seen_ms] = values;
      return lat == null || lng == null || last_seen_ms == null
        ? null
        : liveLocation.parse({
            lat: Number(lat),
            lng: Number(lng),
            last_seen_ms,
          });
    });
  }
  async latest(riderId: string) {
    const result = await this.run(
      "return redis.call('HMGET', KEYS[1], 'lat', 'lng', 'last_seen_ms')",
      [this.key(latestPrefix) + riderId],
      [],
    );
    const [lat, lng, last_seen_ms] = z
      .tuple([
        z.string().nullable(),
        z.string().nullable(),
        z.string().nullable(),
      ])
      .parse(result);
    if (lat === null || lng === null || last_seen_ms === null) return null;
    return liveLocation.parse({
      lat: Number(lat),
      lng: Number(lng),
      last_seen_ms,
    });
  }

  async isOnline(riderId: string) {
    return (
      (await this.run(
        serverTime +
          `
local seen = redis.call('ZSCORE', KEYS[1], ARGV[1])
if seen and now - tonumber(seen) < tonumber(ARGV[2]) then
  return redis.call('EXISTS', KEYS[2])
end
return 0
`,
        [this.key(seenKey), this.key(latestPrefix) + riderId],
        [riderId, presenceMs],
      )) === 1
    );
  }
}

export function scopedChannel(channel: string, scope: string | null) {
  return scope ? "tomato:scope:" + scope + ":" + channel : channel;
}
