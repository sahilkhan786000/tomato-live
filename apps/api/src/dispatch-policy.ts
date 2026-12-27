import type { Config } from "./config.js";
import type { BatchPolicy } from "./batching.js";
import type { SurgePolicy } from "./surge.js";

export type DispatchPolicy = { batch?: BatchPolicy; surge?: SurgePolicy };
export function dispatchPolicy(config: Config): DispatchPolicy {
  return {
    batch: config.ENABLE_ROUTE_BATCHING
      ? {
          maxAddedKm: config.BATCH_MAX_ADDED_KM,
          maxDetourKm: config.BATCH_MAX_DETOUR_KM,
          maxAnchorDelaySeconds: config.BATCH_MAX_ANCHOR_DELAY_SECONDS,
          speedKmh: config.ETA_AVERAGE_SPEED_KMH,
          roadFactor: config.ETA_ROAD_FACTOR,
        }
      : undefined,
    surge: config.ENABLE_SURGE_DISPATCH
      ? {
          radiusKm: config.RIDER_SEARCH_RADIUS_KM,
          minWaitSeconds: config.SURGE_WAIT_SECONDS,
          minReady: config.SURGE_MIN_READY,
          multiplier: config.SURGE_RADIUS_MULTIPLIER,
        }
      : undefined,
  };
}
