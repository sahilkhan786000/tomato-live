import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Point } from "./api";

const city = { lat: 28.6139, lng: 77.209 };
type Pin = Point & {
  key: string;
  label: string;
  kind: "rider" | "pickup" | "dropoff";
};

export default function FleetMap({
  pins,
  center = city,
  label = "Delivery map",
  fitKey = "map",
}: {
  pins: Pin[];
  center?: Point;
  label?: string;
  fitKey?: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const markers = useRef<L.LayerGroup | null>(null);
  const fit = useRef("");
  const [tileError, setTileError] = useState(false);
  useEffect(() => {
    if (!element.current) return;
    const instance = L.map(element.current, {
      scrollWheelZoom: false,
      zoomControl: true,
    }).setView([city.lat, city.lng], 13);
    const tiles = L.tileLayer(
      "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 19,
      },
    ).addTo(instance);
    tiles.on("tileerror", () => setTileError(true));
    tiles.on("tileload", () => setTileError(false));
    map.current = instance;
    markers.current = L.layerGroup().addTo(instance);
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(element.current);
    return () => {
      resize.disconnect();
      instance.remove();
      map.current = null;
      markers.current = null;
      fit.current = "";
    };
  }, []);
  useEffect(() => {
    const instance = map.current,
      group = markers.current;
    if (!instance || !group) return;
    group.clearLayers();
    for (const pin of pins) {
      const node = document.createElement("span");
      node.textContent = pin.label;
      const marker = L.circleMarker([pin.lat, pin.lng], {
        radius: pin.kind === "rider" ? 8 : 6,
        color: "#fff",
        weight: 2,
        fillColor:
          pin.kind === "rider"
            ? "#d9382a"
            : pin.kind === "pickup"
              ? "#272b39"
              : "#308478",
        fillOpacity: 1,
      });
      marker.bindTooltip(node).addTo(group);
    }
    const key = fitKey + "-" + pins.map((p) => p.key).join(",");
    if (key !== fit.current) {
      fit.current = key;
      if (pins.length > 1)
        instance.fitBounds(
          L.latLngBounds(pins.map((p) => [p.lat, p.lng] as [number, number])),
          { padding: [32, 32], maxZoom: 16 },
        );
      else
        instance.setView(
          pins.length ? [pins[0].lat, pins[0].lng] : [center.lat, center.lng],
          pins.length ? 15 : 13,
        );
    }
  }, [center.lat, center.lng, fitKey, pins]);
  return (
    <div className="map-frame">
      <div
        ref={element}
        className="map-canvas"
        aria-label={label}
        role="region"
      />
      {tileError && <span className="map-notice">Basemap unavailable</span>}
    </div>
  );
}
