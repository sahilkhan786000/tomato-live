import type { OrderStatus } from "@prisma/client";
import { presenceMs, type LiveLocation } from "./locations.js";

type Point = { lat: number; lng: number };
export function haversineKm(a: Point, b: Point) {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(b.lat - a.lat);
  const longitudeDelta = toRadians(b.lng - a.lng);
  const value =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(a.lat)) *
      Math.cos(toRadians(b.lat)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, value))));
}

export function estimateEta(
  status: OrderStatus,
  location: LiveLocation | null,
  pickup: Point,
  destination: Point,
  speedKmh: number,
  roadFactor: number,
  now: number,
) {
  if (status === "DELIVERED")
    return { state: "delivered", seconds: 0, estimated_at_ms: null };
  if ((status !== "READY" && status !== "PICKED_UP") || !location) {
    return { state: "unavailable", seconds: null, estimated_at_ms: null };
  }
  if (now - location.last_seen_ms >= presenceMs) {
    return { state: "stale", seconds: null, estimated_at_ms: null };
  }
  const distance =
    status === "PICKED_UP"
      ? haversineKm(location, destination)
      : haversineKm(location, pickup) + haversineKm(pickup, destination);
  const seconds = Math.ceil(((distance * roadFactor) / speedKmh) * 3600);
  return {
    state: "estimated",
    seconds,
    estimated_at_ms: location.last_seen_ms,
  };
}
