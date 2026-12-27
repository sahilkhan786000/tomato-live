import { lazy, Suspense } from "react";
import type { Point } from "./api";
export const city = { lat: 28.6139, lng: 77.209 };
export type Pin = Point & {
  key: string;
  label: string;
  kind: "rider" | "pickup" | "dropoff";
};
const Map = lazy(() => import("./map-impl"));
export function FleetMap(props: {
  pins: Pin[];
  center?: Point;
  label?: string;
  fitKey?: string;
}) {
  return (
    <Suspense
      fallback={
        <div className="map-frame map-canvas map-loading" role="status">
          Loading map…
        </div>
      }
    >
      <Map {...props} />
    </Suspense>
  );
}
