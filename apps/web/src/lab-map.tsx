import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { city } from "./map";
import type { Run } from "./lab-model";
type Point = { lat: number; lng: number };
export function LabMap({
  run,
  offset,
  onChange,
  focus,
}: {
  run?: Run;
  focus?: string;
  offset?: number;
  onChange?: (km: number) => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const group = useRef<L.LayerGroup | null>(null);
  const positions = useRef(new Map<string, Point[]>());
  const fit = useRef("");
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    const m = L.map(node.current!, {
      scrollWheelZoom: false,
      preferCanvas: true,
      // Scenario switches can remove the map before a queued zoom completes.
      zoomAnimation: false,
    }).setView(city, 13);
    map.current = m;
    group.current = L.layerGroup().addTo(m);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m);
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(node.current!);
    return () => {
      resize.disconnect();
      m.remove();
      map.current = null;
      fit.current = "";
      positions.current.clear();
    };
  }, []);
  useEffect(() => {
    const m = map.current,
      g = group.current;
    if (!m || !g) return;
    const { radius, expanded, stops } = run?.details ?? {};
    const route =
      stops ??
      (offset !== undefined
        ? [
            { ...city, lat: city.lat + 0.0002 },
            { ...city, lat: city.lat + offset / 111 },
            { ...city, lng: city.lng + 0.009 },
            { ...city, lng: city.lng + 0.013 },
          ]
        : null);
    const points = run?.points ?? [];
    const key =
      run?.id +
      ":" +
      run?.stage +
      ":" +
      !!route +
      ":" +
      radius +
      ":" +
      (offset ?? "") +
      ":" +
      !!focus;
    if (fit.current !== key) {
      positions.current.clear();
      fit.current = key;
      if (route)
        m.fitBounds(L.latLngBounds(route), { padding: [42, 42], maxZoom: 15 });
      else if (radius)
        m.fitBounds(L.latLng(city).toBounds((expanded ?? radius) * 2000), {
          padding: [14, 14],
        });
      else m.setView(city, run?.stage === "race" ? 15 : 13);
    }
    for (const p of points) {
      const history = positions.current.get(p.id) ?? [];
      if (history.at(-1)?.lat !== p.lat || history.at(-1)?.lng !== p.lng)
        history.push(p);
      positions.current.set(p.id, history.slice(-5));
    }
    let animation = 0;
    function render() {
      cancelAnimationFrame(animation);
      g!.clearLayers();
      const marker = (p: Point, text: string, color: string, drag = false) => {
        const mark = L.marker(p, {
          draggable: drag,
          icon: L.divIcon({
            className: "lab-marker",
            iconSize: [26, 26],
            html: '<b style="background:' + color + '">' + text + "</b>",
          }),
        }).addTo(g!);
        if (drag)
          mark.on("dragend", () =>
            change.current?.(
              Math.min(
                5,
                Math.round(Math.abs(mark.getLatLng().lat - city.lat) * 11100) /
                  100,
              ),
            ),
          );
        return mark;
      };
      if (route) {
        L.polyline([route[0], route[2]], {
          color: "#26364b",
          dashArray: "5 6",
          weight: 3,
        }).addTo(g!);
        L.polyline(route, {
          color:
            run?.details.score?.compatible === false ? "#c5740e" : "#d93727",
          weight: 4,
        }).addTo(g!);
        route.forEach((p, i) =>
          marker(
            p,
            String(i + 1),
            i < 2 ? "#242f42" : "#14806c",
            !!change.current && i === 1,
          ).bindTooltip(i < 2 ? "Pickup " + (i + 1) : "Delivery " + (i - 1)),
        );
      } else marker(city, "K", "#222f45").bindTooltip("Kitchen area");
      if (radius)
        L.circle(city, {
          radius: radius * 1000,
          weight: 2,
          color: "#345ead",
          fillOpacity: 0.04,
          dashArray: "6 5",
        }).addTo(g!);
      if (expanded) {
        L.circle(city, {
          radius: 500,
          weight: 0,
          fillOpacity: Math.min(0.55, (run?.series.at(-1)?.ready ?? 0) / 10),
          fillColor: "#e64721",
        }).addTo(g!);
        if (run?.orders.some((o) => o.offer || o.assigned))
          L.circle(city, {
            radius: expanded * 1000,
            color: "#d64325",
            weight: 2,
            fillOpacity: 0.04,
          }).addTo(g!);
      }
      const groups = new Map<string, typeof points>();
      for (const p of points) {
        const xy = m!.latLngToLayerPoint(p);
        const bin =
          points.length > 25 && m!.getZoom() < 14
            ? Math.floor(xy.x / 19) + ":" + Math.floor(xy.y / 19)
            : p.id;
        groups.set(bin, [...(groups.get(bin) ?? []), p]);
      }
      const moves: ((t: number) => void)[] = [];
      for (const cluster of groups.values()) {
        const p = cluster[0];
        if (cluster.length > 1) {
          marker(p, String(cluster.length), "#394765").on("click", () =>
            m!.setView(p, 15),
          );
          continue;
        }
        const history = positions.current.get(p.id)!;
        const prev = history.at(-2) ?? p;
        const selected = run?.orders.some(
          (o) =>
            o.offer?.riderId === p.id ||
            (o.assigned === p.id && o.status !== "DELIVERED"),
        );
        if (selected)
          L.polyline([city, p], {
            color: "#c33125",
            weight: 2,
            dashArray: "4 5",
          }).addTo(g!);
        if (history.length > 1)
          L.polyline(history, {
            weight: 2,
            color: "#4b6874",
            opacity: 0.6,
          }).addTo(g!);
        const dot = L.circleMarker(prev, {
          radius: p.id === focus ? 12 : selected ? 9 : 6,
          color: "#fff",
          weight: 2,
          fillOpacity: 1,
          fillColor: selected ? "#de3b27" : p.load ? "#8f52b5" : "#057861",
        })
          .bindTooltip(
            "#" +
              p.id.slice(0, 7) +
              " · " +
              p.load +
              "/2 · " +
              (p.distance === undefined
                ? "outside radius"
                : p.distance.toFixed(2) + " km"),
          )
          .addTo(g!);
        const since = Date.now() - p.at;
        if (
          prev === p ||
          since >= 4400 ||
          matchMedia("(prefers-reduced-motion: reduce)").matches
        )
          dot.setLatLng(p);
        else
          moves.push((t) => {
            const f = Math.min(1, Math.max(0, (since + t) / 4400));
            dot.setLatLng([
              prev.lat + (p.lat - prev.lat) * f,
              prev.lng + (p.lng - prev.lng) * f,
            ]);
          });
      }
      const start = performance.now();
      function move() {
        const elapsed = performance.now() - start;
        for (const apply of moves) apply(elapsed);
        if (moves.length && elapsed < 4400)
          animation = requestAnimationFrame(move);
      }
      move();
    }
    render();
    m.on("zoomend", render);
    return () => {
      cancelAnimationFrame(animation);
      m.off("zoomend", render);
    };
  }, [run, offset, focus]);
  const rider = run?.points.find((p) => p.id === focus);
  useEffect(() => {
    if (
      !focus ||
      rider?.lat === undefined ||
      rider?.lng === undefined ||
      !map.current
    )
      return;
    map.current.setView([rider.lat, rider.lng], 16, {
      animate: !matchMedia("(prefers-reduced-motion: reduce)").matches,
    });
  }, [focus, rider?.lat, rider?.lng]);
  return (
    <div
      ref={node}
      className="lab-map"
      aria-label="Simulation map of rider fixes and modeled routes"
    />
  );
}
