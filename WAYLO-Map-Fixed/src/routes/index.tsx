import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type {
  ErrorEvent as MapErrorEvent,
  GeoJSONSource,
  Map as MapLibreMap,
  Marker,
  StyleSpecification,
} from "maplibre-gl";

import {
  Search,
  LocateFixed,
  Layers,
  Navigation,
  Bookmark,
  Clock3,
  MapPin,
  X,
  Download,
  Route as RouteIcon,
  Home,
  Fuel,
  Hospital,
  Coffee,
  Settings,
  LoaderCircle,
  ChevronRight,
  Map as MapIcon,
  CornerUpRight,
  Share2,
  Sparkles,
  WifiOff,
  Compass,
  type LucideIcon,
} from "lucide-react";

import "maplibre-gl/dist/maplibre-gl.css";

export const Route = createFileRoute("/")({
  component: Index,
});

type Place = {
  id: string;
  name: string;
  address: string;
  lat: number;
  lon: number;
  category?: string | undefined;
  type?: string | undefined;
};

type RouteStep = {
  instruction: string;
  distance: number;
  location?: [number, number] | undefined;
};

type RouteInfo = {
  distance: number;
  duration: number;
  coordinates: [number, number][];
  offlineFallback?: boolean | undefined;
  steps: RouteStep[];
};

type PanelKey = "explore" | "saved" | "offline" | "recent" | "settings";
type ChipKey = "Home" | "Food" | "Fuel" | "Health";

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_id?: string | number;
    osm_type?: string;
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    city?: string;
    county?: string;
    state?: string;
    country?: string;
    osm_value?: string;
    type?: string;
  };
}

interface NominatimItem {
  place_id?: string | number;
  osm_type?: string;
  osm_id?: string | number;
  name?: string;
  display_name?: string;
  lat: string | number;
  lon: string | number;
  type?: string;
  category?: string;
  address?: {
    amenity?: string;
    shop?: string;
    building?: string;
    road?: string;
    neighbourhood?: string;
    suburb?: string;
    city_district?: string;
    city?: string;
    state?: string;
  };
}

interface GeoapifyFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    place_id?: string;
    name?: string;
    address_line1?: string;
    street?: string;
    city?: string;
    formatted?: string;
    lat?: number;
    lon?: number;
    result_type?: string;
    categories?: string[];
  };
}

interface OverpassElement {
  id: string | number;
  type: "node" | "way" | "relation";
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string | undefined>;
}

interface OsrcManeuver {
  type?: string;
  modifier?: string;
  location?: [number, number];
}

interface OsrmStep {
  name?: string;
  distance: number;
  maneuver?: OsrcManeuver;
}

interface ValhallaManeuver {
  instruction?: string;
  length?: number;
  begin_shape_index?: number;
}

const HOME: [number, number] = [88.3754, 22.6497];
const SEARCH_CACHE_KEY = "waylo-search-cache-v1";
const ROUTE_CACHE_KEY = "waylo-route-cache-v1";

const envRecord: Record<string, string | undefined> =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

const GEOAPIFY_KEY = String(
  envRecord["VITE_GEOAPIFY_KEY"] || envRecord["VITE_MAP_API_KEY"] || "",
).trim();

const CUSTOM_TILE_URL = String(envRecord["VITE_MAP_TILE_URL"] || "").trim();

function runAsync(promise: Promise<unknown>): void {
  void promise.catch(() => undefined);
}

function buildTileStyle(): StyleSpecification {
  const tiles = CUSTOM_TILE_URL
    ? [CUSTOM_TILE_URL]
    : GEOAPIFY_KEY
      ? [
          `https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=${encodeURIComponent(GEOAPIFY_KEY)}`,
        ]
      : ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

  return {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles,
        tileSize: 256,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' +
          (GEOAPIFY_KEY
            ? ' &copy; <a href="https://www.geoapify.com/">Geoapify</a>'
            : ""),
      },
    },
    layers: [
      {
        id: "osm",
        type: "raster",
        source: "osm",
        minzoom: 0,
        maxzoom: 19,
      },
    ],
  };
}

function readSearchCache(): Place[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(SEARCH_CACHE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Place[]) : [];
  } catch {
    return [];
  }
}

function writeSearchCache(places: Place[]): void {
  try {
    if (typeof localStorage === "undefined" || !places.length) return;
    const current = readSearchCache();
    const merged = [...places, ...current];
    const deduped: Place[] = [];
    for (const p of merged) {
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      const exists = deduped.some(
        (item) =>
          Math.abs(item.lat - p.lat) < 0.0003 &&
          Math.abs(item.lon - p.lon) < 0.0003 &&
          item.name.toLowerCase() === p.name.toLowerCase(),
      );
      if (!exists) deduped.push(p);
    }
    localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(deduped.slice(0, 250)));
  } catch {
    /* storage unavailable */
  }
}

function readCachedRoute(key: string): RouteInfo | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(ROUTE_CACHE_KEY);
    const mapObj = raw ? (JSON.parse(raw) as Record<string, RouteInfo>) : {};
    return mapObj[key] || null;
  } catch {
    return null;
  }
}

function writeCachedRoute(key: string, route: RouteInfo): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(ROUTE_CACHE_KEY);
    const mapObj: Record<string, RouteInfo> = raw ? (JSON.parse(raw) as Record<string, RouteInfo>) : {};
    const keys = Object.keys(mapObj);
    const oldestKey = keys[0];
    if (keys.length >= 35 && oldestKey !== undefined) {
      delete mapObj[oldestKey];
    }
    mapObj[key] = route;
    localStorage.setItem(ROUTE_CACHE_KEY, JSON.stringify(mapObj));
  } catch {
    /* storage unavailable */
  }
}

function decodePolyline(encoded: string, precision = 5): [number, number][] {
  const factor = 10 ** precision;
  const points: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    points.push([lat / factor, lon / factor]);
  }
  return points;
}

function describeManeuver(step: OsrmStep): string {
  const type = step.maneuver?.type || "continue";
  const modifier = step.maneuver?.modifier;
  const road = step.name ? `${step.name}` : "route";
  if (type === "depart") return `Start on ${road}`;
  if (type === "arrive") return "You have arrived";
  if (type === "roundabout" || type === "rotary") return `Roundabout · ${road}`;
  if (modifier === "straight" && type !== "arrive") return `Continue · ${road}`;
  if (type === "turn" && modifier) return `Turn ${modifier} · ${road}`;
  if (type === "merge") return `Merge · ${road}`;
  if (type === "fork" && modifier) return `Keep ${modifier} · ${road}`;
  return road;
}

function prettyDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m))} m`;
}

function prettyTime(s: number): string {
  const mins = Math.max(1, Math.round(s / 60));
  return mins >= 60 ? `${Math.floor(mins / 60)} hr ${mins % 60} min` : `${mins} min`;
}

function formatArrivalTime(secondsFromNow: number): string {
  const target = new Date(Date.now() + Math.max(0, secondsFromNow) * 1000);
  return target.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function metersBetween(a: [number, number], b: [number, number]): number {
  const dLat = (b[1] - a[1]) * 111320;
  const dLon = (b[0] - a[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

function estimateTravelSeconds(distanceMeters: number, mode: "driving" | "walking"): number {
  const roadMeters = distanceMeters * 1.25;
  const speedMps = mode === "walking" ? 1.35 : 7.5;
  return Math.max(60, roadMeters / speedMps);
}

function buildOfflineFallbackRoute(
  origin: [number, number],
  dest: [number, number],
  mode: "driving" | "walking",
): RouteInfo {
  const stepsCount = 24;
  const coordinates: [number, number][] = [];
  for (let i = 0; i <= stepsCount; i++) {
    const t = i / stepsCount;
    const wave = Math.sin(t * Math.PI) * 0.0008;
    coordinates.push([
      origin[0] + (dest[0] - origin[0]) * t + wave,
      origin[1] + (dest[1] - origin[1]) * t - wave * 0.6,
    ]);
  }
  const distance = Math.max(50, metersBetween(origin, dest) * 1.18);
  const duration = estimateTravelSeconds(distance, mode);
  const midPoint = coordinates[Math.floor(coordinates.length / 2)] || dest;
  const quarterPoint = coordinates[Math.floor(coordinates.length / 4)] || origin;

  return {
    distance,
    duration,
    coordinates,
    offlineFallback: true,
    steps: [
      {
        instruction: "Head toward destination (Offline mode)",
        distance: distance * 0.5,
        location: quarterPoint,
      },
      {
        instruction: "Continue along offline path",
        distance: distance * 0.35,
        location: midPoint,
      },
      {
        instruction: "Arrive near destination",
        distance: distance * 0.15,
        location: dest,
      },
    ],
  };
}

function bearingBetween(a: [number, number], b: [number, number]): number {
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function hasBengaliScript(text: string): boolean {
  return /[\u0980-\u09FF]/.test(text);
}

function transliterateBengaliRough(input: string): string {
  const map: Record<string, string> = {
    "\u0985": "o",
    "\u0986": "a",
    "\u0987": "i",
    "\u0988": "i",
    "\u0989": "u",
    "\u098A": "u",
    "\u098B": "ri",
    "\u098F": "e",
    "\u0990": "oi",
    "\u0993": "o",
    "\u0994": "ou",
    "\u0995": "k",
    "\u0996": "kh",
    "\u0997": "g",
    "\u0998": "gh",
    "\u0999": "ng",
    "\u099A": "ch",
    "\u099B": "chh",
    "\u099C": "j",
    "\u099D": "jh",
    "\u099E": "n",
    "\u099F": "t",
    "\u09A0": "th",
    "\u09A1": "d",
    "\u09A2": "dh",
    "\u09A3": "n",
    "\u09A4": "t",
    "\u09A5": "th",
    "\u09A6": "d",
    "\u09A7": "dh",
    "\u09A8": "n",
    "\u09AA": "p",
    "\u09AB": "ph",
    "\u09AC": "b",
    "\u09AD": "bh",
    "\u09AE": "m",
    "\u09AF": "j",
    "\u09B0": "r",
    "\u09B2": "l",
    "\u09B6": "sh",
    "\u09B7": "sh",
    "\u09B8": "s",
    "\u09B9": "h",
    "\u09DC": "r",
    "\u09DD": "rh",
    "\u09DF": "y",
    "\u09CE": "t",
    "\u0982": "ng",
    "\u0983": "h",
    "\u09BE": "a",
    "\u09BF": "i",
    "\u09C0": "i",
    "\u09C1": "u",
    "\u09C2": "u",
    "\u09C3": "ri",
    "\u09C7": "e",
    "\u09C8": "oi",
    "\u09CB": "o",
    "\u09CC": "ou",
    "\u09E6": "0",
    "\u09E7": "1",
    "\u09E8": "2",
    "\u09E9": "3",
    "\u09EA": "4",
    "\u09EB": "5",
    "\u09EC": "6",
    "\u09ED": "7",
    "\u09EE": "8",
    "\u09EF": "9",
  };

  let out = "";
  for (const ch of input) {
    if (ch === "\u09CD") continue;
    if (ch === "\u09CD\u09AF" || ch === "\u09AF") {
      out += "y";
      continue;
    }
    if (ch === "\u09B0") {
      out += "r";
      continue;
    }
    out += map[ch] ?? ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

function buildQueryVariants(raw: string): string[] {
  const clean = raw.trim().replace(/\s+/g, " ");
  const variants = new Set<string>([clean]);

  const withoutNoPrefix = clean
    .replace(/^[\d০-৯]+\s*(?:নম্বর|নং|no\.?|number|#)?\s*/i, "")
    .trim();
  if (withoutNoPrefix && withoutNoPrefix !== clean) {
    variants.add(withoutNoPrefix);
  }

  const corePlace = withoutNoPrefix
    .replace(/\s*(?:লেন|lane|রোড|road|গলি|street|st\.?|পাড়া|para)$/i, "")
    .trim();
  if (corePlace && corePlace.length >= 2 && corePlace !== withoutNoPrefix) {
    variants.add(corePlace);
  }

  if (hasBengaliScript(clean)) {
    const roman = transliterateBengaliRough(withoutNoPrefix || clean);
    if (roman && roman.length >= 2) {
      variants.add(roman);
      variants.add(`${roman} lane`);
      variants.add(roman.replace(/\blane\b/i, "").trim());
    }
  }

  const lower = clean.toLowerCase();
  if (lower.includes("srimoni") || lower.includes("shrimoni") || lower.includes("sreemoni")) {
    variants.add(clean.replace(/s[rh]?ee?moni/gi, "sreemoni"));
    variants.add(clean.replace(/s[rh]?ee?moni/gi, "srimoni"));
    variants.add(clean.replace(/s[rh]?ee?moni/gi, "shrimoni"));
  }
  if (lower.includes("soroni") || lower.includes("soronipara") || lower.includes("saranipara")) {
    variants.add(clean.replace(/s[oa]roni/gi, "soroni"));
    variants.add(clean.replace(/s[oa]roni/gi, "sarani"));
    variants.add("Saranipara");
    variants.add("Soronipara");
  }
  if (clean.includes("শ্রীমণি") || clean.includes("শ্রীমনি") || clean.includes("শ্রীমন্তি")) {
    variants.add("Sreemonipara");
    variants.add("Srimonipara");
    variants.add("Shrimonipara");
  }
  if (clean.includes("সরণিপাড়া") || clean.includes("সরণিপাড়া") || clean.includes("সরণীপাড়া")) {
    variants.add("Saranipara");
    variants.add("Soronipara");
    variants.add("Saranipara Lane");
  }

  return Array.from(variants)
    .map((v) => v.trim())
    .filter((v) => v.length >= 2)
    .slice(0, 5);
}

async function reverseGeocodePlace(lng: number, lat: number): Promise<Place> {
  const fallbackName = `Area near ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  const cached = readSearchCache();
  const nearestCached = cached
    .map((p) => ({ place: p, dist: metersBetween([lng, lat], [p.lon, p.lat]) }))
    .filter((x) => x.dist < 180)
    .sort((a, b) => a.dist - b.dist)[0]?.place;

  if (!navigator.onLine) {
    if (nearestCached) {
      return {
        ...nearestCached,
        id: `rev-${lng.toFixed(5)}-${lat.toFixed(5)}`,
        name: nearestCached.name,
        address: nearestCached.address,
      };
    }
    return {
      id: `rev-${lng.toFixed(5)}-${lat.toFixed(5)}`,
      name: fallbackName,
      address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
      lat,
      lon: lng,
      category: "Map point",
    };
  }

  try {
    const nomUrl = new URL("https://nominatim.openstreetmap.org/reverse");
    nomUrl.searchParams.set("format", "jsonv2");
    nomUrl.searchParams.set("addressdetails", "1");
    nomUrl.searchParams.set("accept-language", "en,bn");
    nomUrl.searchParams.set("lat", String(lat));
    nomUrl.searchParams.set("lon", String(lng));

    const nomRes = await fetch(nomUrl.toString());
    if (nomRes.ok) {
      const data = (await nomRes.json()) as NominatimItem;
      const addr = data.address || {};
      const title =
        data.name ||
        addr.amenity ||
        addr.shop ||
        addr.building ||
        addr.road ||
        addr.neighbourhood ||
        addr.suburb ||
        addr.city_district ||
        addr.city ||
        (data.display_name ? String(data.display_name).split(",")[0] : "") ||
        nearestCached?.name ||
        fallbackName;

      const formattedAddress =
        data.display_name ||
        [addr.road, addr.suburb, addr.city, addr.state].filter(Boolean).join(", ") ||
        `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

      return {
        id: data.place_id ? `rev-${data.place_id}` : `rev-${lng.toFixed(5)}-${lat.toFixed(5)}`,
        name: String(title),
        address: String(formattedAddress),
        lat,
        lon: lng,
        category: data.type || data.category || addr.amenity || addr.road || "Place",
      };
    }
  } catch {
    /* fallback below */
  }

  try {
    const phUrl = new URL("https://photon.komoot.io/reverse");
    phUrl.searchParams.set("lat", String(lat));
    phUrl.searchParams.set("lon", String(lng));
    const phRes = await fetch(phUrl.toString());
    if (phRes.ok) {
      const phData = (await phRes.json()) as { features?: PhotonFeature[] };
      const feat = phData.features?.[0];
      const props = feat?.properties || {};
      const title =
        props.name ||
        props.street ||
        props.district ||
        props.city ||
        nearestCached?.name ||
        fallbackName;
      const addr =
        [props.name, props.street, props.district, props.city, props.state]
          .filter((part, idx, all) => part && all.indexOf(part) === idx)
          .join(", ") || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

      return {
        id: `rev-ph-${lng.toFixed(5)}-${lat.toFixed(5)}`,
        name: String(title),
        address: addr,
        lat,
        lon: lng,
        category: props.osm_value || props.type || "Place",
      };
    }
  } catch {
    /* fallback below */
  }

  return {
    id: `rev-${lng.toFixed(5)}-${lat.toFixed(5)}`,
    name: nearestCached?.name || fallbackName,
    address: nearestCached?.address || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
    lat,
    lon: lng,
    category: "Map point",
  };
}

const OSM_TYPE: Record<string, string> = { node: "N", way: "W", relation: "R" };

async function searchPhoton(
  text: string,
  center: { lat: number; lng: number } | undefined,
  signal: AbortSignal,
): Promise<Place[]> {
  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", text);
  url.searchParams.set("limit", "15");
  if (center) {
    url.searchParams.set("lat", String(center.lat));
    url.searchParams.set("lon", String(center.lng));
  }
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as { features?: PhotonFeature[] };
  return (data.features || []).flatMap((f, i) => {
    const c = f.geometry?.coordinates;
    const p = f.properties || {};
    if (!Array.isArray(c) || c.length < 2) return [];
    const name = p.name || p.street || p.district || p.city || p.county || "Unnamed place";
    const address = [p.name, p.street, p.housenumber, p.district, p.city, p.state, p.country]
      .filter((part, idx, all) => part && all.indexOf(part) === idx)
      .join(", ");
    const cat = p.osm_value || p.type;
    return [
      {
        id: p.osm_id ? `${p.osm_type || "X"}${p.osm_id}` : `ph-${c[0]}-${c[1]}-${i}`,
        name,
        address: address || name,
        lat: Number(c[1]),
        lon: Number(c[0]),
        ...(cat ? { category: cat } : {}),
      } satisfies Place,
    ];
  });
}

async function searchNominatim(
  text: string,
  center: { lat: number; lng: number } | undefined,
  signal: AbortSignal,
): Promise<Place[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "15");
  url.searchParams.set("dedupe", "1");
  url.searchParams.set("accept-language", hasBengaliScript(text) ? "bn,en" : "en,bn");
  url.searchParams.set("q", text);
  if (center) {
    const d = 0.75;
    url.searchParams.set(
      "viewbox",
      `${center.lng - d},${center.lat + d},${center.lng + d},${center.lat - d}`,
    );
  }
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as NominatimItem[];
  return data.map((p, i) => ({
    id:
      p.osm_type && p.osm_id
        ? `${OSM_TYPE[p.osm_type] || "X"}${p.osm_id}`
        : `nm-${p.place_id ?? i}`,
    name: p.name || String(p.display_name || "").split(",")[0] || "Unnamed place",
    address: p.display_name || "Unnamed address",
    lat: Number(p.lat),
    lon: Number(p.lon),
    ...(p.type ? { category: p.type } : {}),
  }));
}

async function searchGeoapify(
  text: string,
  center: { lat: number; lng: number } | undefined,
  signal: AbortSignal,
): Promise<Place[]> {
  if (!GEOAPIFY_KEY) return [];
  const url = new URL("https://api.geoapify.com/v1/geocode/autocomplete");
  url.searchParams.set("text", text);
  url.searchParams.set("limit", "15");
  url.searchParams.set("format", "geojson");
  url.searchParams.set("lang", hasBengaliScript(text) ? "bn" : "en");
  if (center) url.searchParams.set("bias", `proximity:${center.lng},${center.lat}`);
  url.searchParams.set("apiKey", GEOAPIFY_KEY);
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as { features?: GeoapifyFeature[] };
  return (data.features || []).flatMap((f, i) => {
    const p = f.properties || {};
    const lat = Number(p.lat ?? f.geometry?.coordinates?.[1]);
    const lon = Number(p.lon ?? f.geometry?.coordinates?.[0]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const name = p.name || p.address_line1 || p.street || p.city || "Unnamed place";
    const cat = p.result_type || (Array.isArray(p.categories) ? p.categories[0] : undefined);
    return [
      {
        id: p.place_id ? `G${p.place_id}` : `ga-${lon}-${lat}-${i}`,
        name,
        address: p.formatted || name,
        lat,
        lon,
        ...(cat ? { category: cat } : {}),
      } satisfies Place,
    ];
  });
}

function mergePlaces(list: Place[], center?: { lat: number; lng: number }): Place[] {
  const seenIds = new Set<string>();
  const seenSpots = new Set<string>();
  const out: Place[] = [];
  for (const place of list) {
    if (!Number.isFinite(place.lat) || !Number.isFinite(place.lon)) continue;
    const spot = `${place.name.toLowerCase()}|${place.lat.toFixed(3)}|${place.lon.toFixed(3)}`;
    if (seenIds.has(place.id) || seenSpots.has(spot)) continue;
    seenIds.add(place.id);
    seenSpots.add(spot);
    out.push(place);
  }
  if (center) {
    const c: [number, number] = [center.lng, center.lat];
    out.sort((a, b) => metersBetween(c, [a.lon, a.lat]) - metersBetween(c, [b.lon, b.lat]));
  }
  return out.slice(0, 30);
}

const NEARBY_FILTERS: Record<string, string> = {
  Food: '["amenity"~"^(restaurant|cafe|fast_food|food_court|bar)$"]',
  Fuel: '["amenity"="fuel"]',
  Health: '["amenity"~"^(hospital|clinic|pharmacy|doctors)$"]',
};

async function searchNearby(
  kind: ChipKey,
  center: { lat: number; lng: number },
  signal: AbortSignal,
): Promise<Place[]> {
  const filter = NEARBY_FILTERS[kind];
  if (!filter) return [];

  const c: [number, number] = [center.lng, center.lat];
  const overpassQuery = `[out:json][timeout:25];(node${filter}(around:8000,${center.lat},${center.lng});way${filter}(around:8000,${center.lat},${center.lng});relation${filter}(around:8000,${center.lat},${center.lng}););out center 100;`;

  try {
    const res = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(overpassQuery)}`,
      signal,
    });

    if (res.ok) {
      const data = (await res.json()) as { elements?: OverpassElement[] };
      const osmPlaces: Place[] = (data.elements || [])
        .map((el) => {
          const lat = el.lat ?? el.center?.lat;
          const lon = el.lon ?? el.center?.lon;
          const t = el.tags || {};
          const type = t["amenity"] || kind.toLowerCase();
          const address =
            [
              t["addr:housenumber"],
              t["addr:street"],
              t["addr:suburb"],
              t["addr:city"],
            ]
              .filter(Boolean)
              .join(", ") || `${kind} near ${center.lat.toFixed(3)}, ${center.lng.toFixed(3)}`;
          return {
            id: `${OSM_TYPE[el.type] || "X"}${el.id}`,
            name:
              t["name"] ||
              t["name:en"] ||
              `${type[0]?.toUpperCase() || ""}${type.slice(1).replace(/_/g, " ")}`,
            address,
            lat: Number(lat),
            lon: Number(lon),
            category: type,
          } satisfies Place;
        })
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));

      if (osmPlaces.length > 0) {
        return osmPlaces
          .sort((a, b) => metersBetween(c, [a.lon, a.lat]) - metersBetween(c, [b.lon, b.lat]))
          .slice(0, 40);
      }
    }
  } catch {
    /* fallback below */
  }

  const fallbackQuery =
    kind === "Food"
      ? "restaurant cafe"
      : kind === "Fuel"
        ? "petrol pump fuel"
        : "hospital clinic pharmacy";
  const photonUrl = new URL("https://photon.komoot.io/api/");
  photonUrl.searchParams.set("q", fallbackQuery);
  photonUrl.searchParams.set("limit", "25");
  photonUrl.searchParams.set("lat", String(center.lat));
  photonUrl.searchParams.set("lon", String(center.lng));

  const fallbackRes = await fetch(photonUrl.toString(), { signal });
  if (!fallbackRes.ok) return [];
  const fallbackData = (await fallbackRes.json()) as { features?: PhotonFeature[] };

  return (fallbackData.features || [])
    .flatMap((f, i) => {
      const coords = f.geometry?.coordinates;
      const props = f.properties || {};
      if (!Array.isArray(coords) || coords.length < 2) return [];
      const lat = Number(coords[1]);
      const lon = Number(coords[0]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
      if (metersBetween(c, [lon, lat]) > 10000) return [];
      const name = props.name || props.street || kind;
      const address =
        [props.street, props.district, props.city, props.state].filter(Boolean).join(", ") ||
        name;
      return [
        {
          id: `near-${props.osm_id ?? i}-${lon}-${lat}`,
          name,
          address,
          lat,
          lon,
          category: kind.toLowerCase(),
        } satisfies Place,
      ];
    })
    .sort((a, b) => metersBetween(c, [a.lon, a.lat]) - metersBetween(c, [b.lon, b.lat]))
    .slice(0, 30);
}

function createNavArrowElement(): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "user-location";
  el.style.width = "40px";
  el.style.height = "40px";
  el.style.display = "flex";
  el.style.alignItems = "center";
  el.style.justifyContent = "center";
  el.style.borderRadius = "999px";
  el.style.background = "#ffffff";
  el.style.border = "2px solid #f27a1a";
  el.style.boxShadow = "0 6px 18px rgba(242, 122, 26, 0.28)";
  el.innerHTML = `<svg class="user-location-arrow" width="20" height="20" viewBox="0 0 24 24" style="transform: rotate(0deg); transition: transform 200ms ease-out;">
    <polygon points="12,2 20,21 12,16.5 4,21" fill="#f27a1a" stroke="#ffffff" stroke-width="1.2" stroke-linejoin="round" />
  </svg>`;
  return el;
}

function createDestinationPinElement(): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "destination-pin";
  el.style.display = "flex";
  el.style.flexDirection = "column";
  el.style.alignItems = "center";
  el.innerHTML = `<div style="width:22px;height:22px;border-radius:999px;background:#f27a1a;border:3px solid #ffffff;box-shadow:0 6px 16px rgba(242,122,26,0.4);"></div>`;
  return el;
}

function WayloMark({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-label="WAYLO logo">
      <defs>
        <linearGradient id="wayloOrangeBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ff9b26" />
          <stop offset="100%" stopColor="#f26b1d" />
        </linearGradient>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="17" fill="url(#wayloOrangeBg)" />

      <path
        d="M32 10C21.5 10 13 18.4 13 28.8C13 41.2 32 54.5 32 54.5C32 54.5 51 41.2 51 28.8C51 18.4 42.5 10 32 10Z"
        fill="#ffffff"
      />

      <polygon points="25,35 30,22 41,27 32,30" fill="#f57c1f" />
    </svg>
  );
}

function Index() {
  const mapNode = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const userMarker = useRef<Marker | null>(null);
  const destinationMarker = useRef<Marker | null>(null);
  const navWatchId = useRef<number | null>(null);
  const lastRerouteAt = useRef(0);
  const searchAbort = useRef<AbortController | null>(null);
  const routeRef = useRef<RouteInfo | null>(null);
  const navigatingRef = useRef(false);
  const userPosRef = useRef<[number, number]>(HOME);
  const stepIdx = useRef(1);
  const prevNavPoint = useRef<[number, number] | null>(null);
  const lastCameraUpdateAt = useRef(0);
  const tapSeq = useRef(0);

  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 900 : true,
  );
  const [query, setQuery] = useState("");
  const [activeChip, setActiveChip] = useState<ChipKey | null>(null);
  const [results, setResults] = useState<Place[]>([]);
  const [selected, setSelected] = useState<Place | null>(null);
  const [userPosition, setUserPosition] = useState<[number, number]>(HOME);
  const [status, setStatus] = useState("Online");
  const [loading, setLoading] = useState(false);
  const [routeInfo, setRouteInfo] = useState<RouteInfo | null>(null);
  const [routeMode, setRouteMode] = useState<"driving" | "walking">("driving");
  const [navigating, setNavigating] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [offlineRouting, setOfflineRouting] = useState(true);

  const [saved, setSaved] = useState<Place[]>(() => {
    try {
      return typeof localStorage !== "undefined"
        ? (JSON.parse(localStorage.getItem("waylo-saved") || "[]") as Place[])
        : [];
    } catch {
      return [];
    }
  });

  const [panel, setPanel] = useState<PanelKey>("explore");

  const [recent, setRecent] = useState<Place[]>(() => {
    try {
      return typeof localStorage !== "undefined"
        ? (JSON.parse(localStorage.getItem("waylo-recent") || "[]") as Place[])
        : [];
    } catch {
      return [];
    }
  });

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState("");
  const [error, setError] = useState("");
  const [nextInstruction, setNextInstruction] = useState("Continue along route");
  const [nextStepDistance, setNextStepDistance] = useState("250 m");
  const [thenInstruction, setThenInstruction] = useState("");
  const [remainingDistance, setRemainingDistance] = useState<number | null>(null);
  const [remainingDuration, setRemainingDuration] = useState<number | null>(null);
  const [showLayers, setShowLayers] = useState(false);

  routeRef.current = routeInfo;
  navigatingRef.current = navigating;
  userPosRef.current = userPosition;

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      runAsync(navigator.serviceWorker.register("/sw.js"));
    }
  }, []);

  useEffect(() => {
    const syncViewport = () => setIsDesktop(window.innerWidth >= 900);
    syncViewport();
    window.addEventListener("resize", syncViewport);
    return () => window.removeEventListener("resize", syncViewport);
  }, []);

  useEffect(() => {
    const on = () => setStatus("Online");
    const off = () => setStatus("Offline");
    setStatus(navigator.onLine ? "Online" : "Offline");

    window.addEventListener("online", on);
    window.addEventListener("offline", off);

    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("waylo-saved", JSON.stringify(saved));
    } catch {
      /* storage unavailable */
    }
  }, [saved]);

  useEffect(() => {
    try {
      localStorage.setItem("waylo-recent", JSON.stringify(recent.slice(0, 20)));
    } catch {
      /* storage unavailable */
    }
  }, [recent]);

  const placeUserPin = useCallback((point: [number, number], zoom = 16) => {
    userPosRef.current = point;
    setUserPosition(point);
    mapRef.current?.flyTo({
      center: point,
      zoom,
      essential: true,
    });

    if (userMarker.current) {
      userMarker.current.setLngLat(point);
    } else if (mapRef.current) {
      userMarker.current = new maplibregl.Marker({
        element: createNavArrowElement(),
        anchor: "center",
      })
        .setLngLat(point)
        .addTo(mapRef.current);
    }
  }, []);

  const selectMapCoordinate = useCallback((lng: number, lat: number) => {
    const seq = ++tapSeq.current;
    const initialPlace: Place = {
      id: `pin-${lng.toFixed(5)}-${lat.toFixed(5)}`,
      name: "Finding place name…",
      address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
      lat,
      lon: lng,
      category: "Map point",
    };

    setPanel("explore");
    setSelected(initialPlace);
    setActiveChip(null);
    setResults([]);
    setRouteInfo(null);
    setNavigating(false);
    setRemainingDistance(null);
    setRemainingDuration(null);

    if (destinationMarker.current) {
      destinationMarker.current.remove();
    }

    if (mapRef.current) {
      destinationMarker.current = new maplibregl.Marker({
        element: createDestinationPinElement(),
        anchor: "center",
      })
        .setLngLat([lng, lat])
        .addTo(mapRef.current);
    }

    runAsync(
      reverseGeocodePlace(lng, lat).then((resolved) => {
        if (tapSeq.current !== seq) return;
        setSelected(resolved);
        setQuery(resolved.name);
        writeSearchCache([resolved]);
        setRecent((old) => [resolved, ...old.filter((p) => p.id !== resolved.id)].slice(0, 20));
      }),
    );
  }, []);

  useEffect(() => {
    if (!mapNode.current || mapRef.current) return;

    maplibregl.setWorkerUrl(maplibreWorkerUrl);

    const map = new maplibregl.Map({
      container: mapNode.current,
      style: buildTileStyle(),
      center: HOME,
      zoom: 14,
      attributionControl: {},
    });

    map.addControl(
      new maplibregl.NavigationControl({
        showCompass: true,
      }),
      "top-right",
    );

    map.on("load", () => {
      setMapReady(true);
      setMapError("");
      requestAnimationFrame(() => map.resize());
    });

    map.on("click", (e) => {
      if (navigatingRef.current) return;
      selectMapCoordinate(e.lngLat.lng, e.lngLat.lat);
    });

    map.on("error", (event: MapErrorEvent) => {
      const message = event.error?.message || "Map tile request failed";
      if (!navigator.onLine) return;
      if (!map.isStyleLoaded() || /tile|raster|source/i.test(message)) {
        setMapError("Some map tiles could not load. Cached tiles will still display offline.");
      }
    });

    const resizeMap = () => map.resize();
    window.addEventListener("resize", resizeMap);
    const visibilityHandler = () => {
      if (document.visibilityState === "visible") requestAnimationFrame(resizeMap);
    };
    document.addEventListener("visibilitychange", visibilityHandler);
    const loadTimeout = window.setTimeout(() => {
      if (!map.loaded() && navigator.onLine) {
        setMapError("Map is taking longer than expected; cached tiles remain available.");
      }
    }, 15000);

    mapRef.current = map;

    return () => {
      window.clearTimeout(loadTimeout);
      window.removeEventListener("resize", resizeMap);
      document.removeEventListener("visibilitychange", visibilityHandler);
      if (navWatchId.current !== null) navigator.geolocation?.clearWatch(navWatchId.current);
      map.remove();
      mapRef.current = null;
    };
  }, [selectMapCoordinate]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;

    const map = mapRef.current;
    const coords = routeInfo?.coordinates || [];

    const routeData = {
      type: "Feature" as const,
      properties: {},
      geometry: {
        type: "LineString" as const,
        coordinates: coords,
      },
    };

    const existingSource = map.getSource("waylo-route") as GeoJSONSource | undefined;
    if (existingSource) {
      existingSource.setData(routeData);
    } else {
      map.addSource("waylo-route", {
        type: "geojson",
        data: routeData,
      });

      map.addLayer({
        id: "waylo-route-casing",
        type: "line",
        source: "waylo-route",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#ffffff",
          "line-width": 11,
          "line-opacity": 0.95,
        },
      });

      map.addLayer({
        id: "waylo-route-line",
        type: "line",
        source: "waylo-route",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#f27a1a",
          "line-width": 7,
        },
      });
    }

    if (coords.length > 1 && !navigatingRef.current) {
      const firstCoord = coords[0];
      if (!firstCoord) return;
      const bounds = coords.reduce(
        (b, c) => b.extend(c),
        new maplibregl.LngLatBounds(firstCoord, firstCoord),
      );

      map.fitBounds(bounds, {
        padding: {
          top: 120,
          bottom: isDesktop ? 260 : 320,
          left: isDesktop ? 420 : 50,
          right: 60,
        },
        maxZoom: 16,
        duration: 600,
      });
    }
  }, [routeInfo, mapReady, isDesktop]);

  const locate = useCallback(() => {
    setError("");

    if (!navigator.geolocation) {
      placeUserPin(HOME, 16);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const point: [number, number] = [pos.coords.longitude, pos.coords.latitude];
        placeUserPin(point, 16);
      },
      () => {
        placeUserPin(userPosRef.current, 16);
      },
      {
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 15000,
      },
    );
  }, [placeUserPin]);

  useEffect(() => {
    if (mapReady) placeUserPin(HOME, 15);
  }, [mapReady, placeUserPin]);

  const searchPlaces = useCallback(
    async (text: string) => {
      searchAbort.current?.abort();
      const trimmed = text.trim();
      if (!trimmed) {
        setResults([]);
        return;
      }

      const variants = buildQueryVariants(trimmed);
      const qLower = trimmed.toLowerCase();
      const cached = readSearchCache();
      const localMatches = [...saved, ...recent, ...cached].filter(
        (p) =>
          p.name.toLowerCase().includes(qLower) ||
          p.address.toLowerCase().includes(qLower) ||
          variants.some(
            (v) =>
              p.name.toLowerCase().includes(v.toLowerCase()) ||
              p.address.toLowerCase().includes(v.toLowerCase()),
          ),
      );

      const activeOrigin = userPosRef.current;
      const center = { lat: activeOrigin[1], lng: activeOrigin[0] };

      if (!navigator.onLine) {
        const dedupedOffline = mergePlaces(localMatches, center);
        setResults(dedupedOffline);
        if (!dedupedOffline.length) {
          setError("Offline mode: no cached or saved match found for this query.");
        }
        return;
      }

      const ctrl = new AbortController();
      searchAbort.current = ctrl;
      setLoading(true);
      setError("");

      try {
        const promises: Promise<Place[]>[] = [];
        for (const qv of variants) {
          promises.push(searchGeoapify(qv, center, ctrl.signal).catch(() => [] as Place[]));
          promises.push(searchPhoton(qv, center, ctrl.signal).catch(() => [] as Place[]));
          promises.push(searchNominatim(qv, center, ctrl.signal).catch(() => [] as Place[]));
        }

        const nestedResults = await Promise.all(promises);
        if (ctrl.signal.aborted) return;

        const merged = mergePlaces([...localMatches, ...nestedResults.flat()], center);
        setResults(merged);
        if (merged.length) writeSearchCache(merged);

        if (!merged.length) {
          setError("No places found. Try a broader place or street name.");
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const fallbackLocal = mergePlaces(localMatches, center);
        setResults(fallbackLocal);
        if (!fallbackLocal.length) {
          setError(e instanceof Error ? e.message : "Search failed.");
        }
      } finally {
        if (searchAbort.current === ctrl) setLoading(false);
      }
    },
    [saved, recent],
  );

  const runNearby = useCallback(async (kind: ChipKey) => {
    if (kind === "Home") return;
    const map = mapRef.current;
    if (!map) return;
    setActiveChip(kind);
    searchAbort.current?.abort();
    const ctrl = new AbortController();
    searchAbort.current = ctrl;
    setLoading(true);
    setError("");
    try {
      const activeOrigin = userPosRef.current;
      const center = { lat: activeOrigin[1], lng: activeOrigin[0] };
      if (!navigator.onLine) {
        const cached = readSearchCache().filter((p) =>
          (p.category || p.address || "").toLowerCase().includes(kind.toLowerCase()),
        );
        setResults(mergePlaces(cached, center));
        if (!cached.length) setError("Offline mode: no cached nearby places for this filter.");
        return;
      }
      const found = await searchNearby(kind, center, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setResults(found);
      if (found.length) writeSearchCache(found);
      setQuery("");
      if (!found.length)
        setError(`No ${kind.toLowerCase()} places found near your current location.`);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setError(e instanceof Error ? e.message : "Nearby search failed.");
    } finally {
      if (searchAbort.current === ctrl) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (query.trim().length >= 2) {
        runAsync(searchPlaces(query));
      } else if (query.trim().length === 0) {
        setResults([]);
      }
    }, 450);

    return () => window.clearTimeout(timer);
  }, [query, searchPlaces]);

  const choosePlace = (place: Place) => {
    setPanel("explore");
    setSelected(place);
    setQuery(place.name);
    setResults([]);
    setRouteInfo(null);
    setNavigating(false);
    setRemainingDistance(null);
    setRemainingDuration(null);

    writeSearchCache([place]);
    setRecent((old) => [place, ...old.filter((p) => p.id !== place.id)].slice(0, 20));

    mapRef.current?.flyTo({
      center: [place.lon, place.lat],
      zoom: 16,
      duration: 650,
    });

    if (destinationMarker.current) {
      destinationMarker.current.remove();
    }

    if (mapRef.current) {
      destinationMarker.current = new maplibregl.Marker({
        element: createDestinationPinElement(),
        anchor: "center",
      })
        .setLngLat([place.lon, place.lat])
        .addTo(mapRef.current);
    }
  };

  const getRoute = async (): Promise<RouteInfo | null> => {
    if (!selected) return null;

    const origin = userPosRef.current;
    const dest: [number, number] = [selected.lon, selected.lat];
    const cacheKey = `${routeMode}:${origin[0].toFixed(3)},${origin[1].toFixed(3)}->${dest[0].toFixed(3)},${dest[1].toFixed(3)}`;

    setLoading(true);
    setError("");

    try {
      if (!navigator.onLine) {
        const cachedRoute = readCachedRoute(cacheKey);
        if (cachedRoute) {
          const activeIdx = Math.min(1, Math.max(cachedRoute.steps.length - 1, 0));
          stepIdx.current = activeIdx;
          setRouteInfo(cachedRoute);
          setRemainingDistance(cachedRoute.distance);
          setRemainingDuration(cachedRoute.duration);
          setNextInstruction(cachedRoute.steps[activeIdx]?.instruction || "Continue along route");
          setNextStepDistance(
            prettyDistance(cachedRoute.steps[activeIdx]?.distance || cachedRoute.distance),
          );
          setThenInstruction(cachedRoute.steps[activeIdx + 1]?.instruction || "");
          return cachedRoute;
        }
        if (offlineRouting) {
          const fallback = buildOfflineFallbackRoute(origin, dest, routeMode);
          stepIdx.current = 1;
          setRouteInfo(fallback);
          setRemainingDistance(fallback.distance);
          setRemainingDuration(fallback.duration);
          setNextInstruction(fallback.steps[1]?.instruction || "Continue along offline path");
          setNextStepDistance(prettyDistance(fallback.steps[1]?.distance || fallback.distance));
          setThenInstruction(fallback.steps[2]?.instruction || "");
          return fallback;
        }
        throw new Error("No internet connection and offline routing is disabled.");
      }

      let distance = 0;
      let duration = 0;
      let coordinates: [number, number][] = [];
      let steps: RouteStep[] = [];

      if (routeMode === "walking") {
        const res = await fetch("https://valhalla1.openstreetmap.de/route", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            locations: [
              { lon: origin[0], lat: origin[1] },
              { lon: dest[0], lat: dest[1] },
            ],
            costing: "pedestrian",
            units: "kilometers",
            directions_options: { units: "kilometers" },
          }),
        });
        if (!res.ok) throw new Error("Walking route service is temporarily unavailable.");
        const data = (await res.json()) as {
          trip?: {
            summary: { length: number; time: number };
            legs: Array<{ shape: string; maneuvers?: ValhallaManeuver[] }>;
          };
        };
        const leg = data.trip?.legs?.[0];
        if (!data.trip || !leg) throw new Error("No walking route was found.");
        const decoded = decodePolyline(leg.shape, 6);
        coordinates = decoded.map(([lat, lon]) => [lon, lat]);
        distance = data.trip.summary.length * 1000;
        duration = data.trip.summary.time;
        steps = (leg.maneuvers || []).map((m) => {
          const point = decoded[m.begin_shape_index ?? 0];
          const step: RouteStep = {
            instruction: m.instruction || "Continue",
            distance: (m.length || 0) * 1000,
          };
          if (point) {
            step.location = [point[1], point[0]];
          }
          return step;
        });
      } else {
        const url = `https://router.project-osrm.org/route/v1/driving/${origin[0]},${origin[1]};${dest[0]},${dest[1]}?overview=full&geometries=geojson&steps=true`;
        const res = await fetch(url);
        if (!res.ok) throw new Error("Driving route service is temporarily unavailable.");
        const data = (await res.json()) as {
          code: string;
          routes?: Array<{
            distance: number;
            duration: number;
            geometry: { coordinates: [number, number][] };
            legs: Array<{ steps: OsrmStep[] }>;
          }>;
        };
        const r = data.routes?.[0];
        if (data.code !== "Ok" || !r) {
          throw new Error("No route was found for this destination.");
        }
        distance = r.distance;
        duration = r.duration;
        coordinates = r.geometry.coordinates;
        steps = r.legs
          .flatMap((l) => l.steps)
          .map((s) => {
            const step: RouteStep = {
              instruction: describeManeuver(s),
              distance: s.distance,
            };
            if (s.maneuver?.location) {
              step.location = s.maneuver.location;
            }
            return step;
          });
      }

      const computed: RouteInfo = { distance, duration, coordinates, steps };
      writeCachedRoute(cacheKey, computed);

      const activeIdx = Math.min(1, Math.max(steps.length - 1, 0));
      stepIdx.current = activeIdx;
      setRouteInfo(computed);
      setRemainingDistance(distance);
      setRemainingDuration(duration);
      setNextInstruction(steps[activeIdx]?.instruction || "Continue along route");
      setNextStepDistance(prettyDistance(steps[activeIdx]?.distance || distance));
      setThenInstruction(steps[activeIdx + 1]?.instruction || "");
      return computed;
    } catch (e) {
      if (offlineRouting) {
        const fallback = buildOfflineFallbackRoute(origin, dest, routeMode);
        stepIdx.current = 1;
        setRouteInfo(fallback);
        setRemainingDistance(fallback.distance);
        setRemainingDuration(fallback.duration);
        setNextInstruction(fallback.steps[1]?.instruction || "Continue along offline path");
        setNextStepDistance(prettyDistance(fallback.steps[1]?.distance || fallback.distance));
        setThenInstruction(fallback.steps[2]?.instruction || "");
        return fallback;
      }
      setError(e instanceof Error ? e.message : "Could not calculate route.");
      return null;
    } finally {
      setLoading(false);
    }
  };

  const getRouteRef = useRef(getRoute);
  getRouteRef.current = getRoute;

  const updateLiveProgress = useCallback(
    (point: [number, number], heading: number, forceCamera = false) => {
      userPosRef.current = point;
      setUserPosition(point);

      if (userMarker.current) {
        userMarker.current.setLngLat(point);
      } else if (mapRef.current) {
        userMarker.current = new maplibregl.Marker({
          element: createNavArrowElement(),
          anchor: "center",
        })
          .setLngLat(point)
          .addTo(mapRef.current);
      }

      const arrowEl = userMarker.current
        ?.getElement()
        .querySelector(".user-location-arrow") as HTMLElement | null;
      if (arrowEl) {
        arrowEl.style.transform = `rotate(${heading}deg)`;
      }

      const now = Date.now();
      if (autoFollow && (forceCamera || now - lastCameraUpdateAt.current > 700)) {
        lastCameraUpdateAt.current = now;
        mapRef.current?.easeTo({
          center: point,
          zoom: Math.max(mapRef.current.getZoom(), 16),
          duration: 400,
        });
      }

      const route = routeRef.current;
      if (!route || !selected) return;

      const destDist = metersBetween(point, [selected.lon, selected.lat]);
      const avgSpeedMps =
        route.distance > 0 && route.duration > 0
          ? Math.max(2.5, route.distance / route.duration)
          : routeMode === "walking"
            ? 1.35
            : 7.5;
      const estRemainingDist = Math.min(route.distance, Math.max(0, destDist * 1.15));
      setRemainingDistance(estRemainingDist);
      setRemainingDuration(Math.max(10, estRemainingDist / avgSpeedMps));

      if (route.steps.length > 0) {
        while (stepIdx.current < route.steps.length - 1) {
          const loc = route.steps[stepIdx.current]?.location;
          if (loc && metersBetween(point, loc) < 30) stepIdx.current += 1;
          else break;
        }
        const step = route.steps[stepIdx.current];
        if (step) {
          setNextInstruction(step.instruction);
          setNextStepDistance(
            step.location
              ? prettyDistance(metersBetween(point, step.location))
              : prettyDistance(step.distance),
          );
          setThenInstruction(route.steps[stepIdx.current + 1]?.instruction || "");
        }
      }

      if (!route.offlineFallback && navigator.onLine && route.coordinates.length > 0) {
        let nearest = Infinity;
        for (const c of route.coordinates) {
          nearest = Math.min(nearest, metersBetween(point, c));
        }
        if (nearest > 140 && Date.now() - lastRerouteAt.current > 15000) {
          lastRerouteAt.current = Date.now();
          runAsync(getRouteRef.current());
        }
      }
    },
    [autoFollow, routeMode, selected],
  );

  useEffect(() => {
    if (!navigating || !selected || !navigator.geolocation) return;
    prevNavPoint.current = userPosRef.current;

    navWatchId.current = navigator.geolocation.watchPosition(
      (pos) => {
        setError("");
        const point: [number, number] = [pos.coords.longitude, pos.coords.latitude];
        const prev = prevNavPoint.current;
        const heading =
          typeof pos.coords.heading === "number" &&
          Number.isFinite(pos.coords.heading) &&
          pos.coords.heading >= 0
            ? pos.coords.heading
            : prev && metersBetween(prev, point) > 2
              ? bearingBetween(prev, point)
              : 0;

        prevNavPoint.current = point;
        updateLiveProgress(point, heading);
      },
      (geoError) => {
        if (geoError.code === 1) {
          setError("Location permission denied; using approximate position.");
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );

    return () => {
      if (navWatchId.current !== null) navigator.geolocation?.clearWatch(navWatchId.current);
      navWatchId.current = null;
    };
  }, [navigating, selected, updateLiveProgress]);

  const startNavigation = async () => {
    if (!selected) return;
    const origin = userPosRef.current;
    const activeRoute = routeInfo || (await getRoute());
    const dist = activeRoute?.distance ?? metersBetween(origin, [selected.lon, selected.lat]);
    const dur = activeRoute?.duration ?? estimateTravelSeconds(dist, routeMode);

    setRemainingDistance(dist);
    setRemainingDuration(dur);
    setNavigating(true);
    setPanel("explore");
    updateLiveProgress(origin, bearingBetween(origin, [selected.lon, selected.lat]), true);
  };

  const toggleSave = () => {
    if (!selected) return;
    setSaved((old) =>
      old.some((p) => p.id === selected.id)
        ? old.filter((p) => p.id !== selected.id)
        : [selected, ...old],
    );
  };

  const sharePlace = async () => {
    if (!selected) return;
    const shareText = `${selected.name} — ${selected.address} (${selected.lat.toFixed(5)}, ${selected.lon.toFixed(5)})`;
    try {
      if (navigator.share) {
        await navigator.share({ title: selected.name, text: shareText });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(shareText);
        setError("Copied place details to clipboard.");
      }
    } catch {
      /* share cancelled */
    }
  };

  const isSaved = selected ? saved.some((p) => p.id === selected.id) : false;
  const cachedPlaces = readSearchCache();

  const previewDistanceM = useMemo(
    () => (selected ? metersBetween(userPosition, [selected.lon, selected.lat]) : 0),
    [selected, userPosition],
  );
  const previewDurationSec = useMemo(
    () => (selected ? estimateTravelSeconds(previewDistanceM, routeMode) : 0),
    [selected, previewDistanceM, routeMode],
  );

  const displayDistanceM =
    navigating && remainingDistance !== null
      ? remainingDistance
      : routeInfo
        ? routeInfo.distance
        : previewDistanceM;
  const displayDurationSec =
    navigating && remainingDuration !== null
      ? remainingDuration
      : routeInfo
        ? routeInfo.duration
        : previewDurationSec;

  const navItems: Array<{
    key: PanelKey;
    label: string;
    Icon: LucideIcon;
  }> = [
    { key: "explore", label: "Explore", Icon: MapIcon },
    { key: "saved", label: "Saved", Icon: Bookmark },
    { key: "offline", label: "Offline", Icon: Download },
    { key: "recent", label: "Recent", Icon: Clock3 },
    { key: "settings", label: "Settings", Icon: Settings },
  ];

  const cardHorizontalOffset = isDesktop && !navigating ? "calc(50% + 70px)" : "50%";
  const cardMaxWidth = isDesktop
    ? "min(520px, calc(100vw - 320px))"
    : "min(560px, calc(100vw - 24px))";

  return (
    <main
      className="app-shell"
      style={{ position: "relative", width: "100vw", height: "100vh", overflow: "hidden" }}
    >
      <div className="map-wrap" style={{ position: "relative", width: "100%", height: "100%" }}>
        <div
          ref={mapNode}
          className="map-canvas"
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: 1 }}
        />

        {!mapReady && (
          <div className="map-loading" style={{ zIndex: 10 }}>
            {mapError ? (
              mapError
            ) : (
              <>
                <LoaderCircle className="spin" size={22} /> Preparing map…
              </>
            )}
          </div>
        )}

        {!navigating && (
          <>
            <div
              className="map-brand"
              style={{
                zIndex: 20,
                background: "#ffffff",
                border: "1px solid rgba(20,22,25,0.12)",
                borderRadius: 18,
                padding: "8px 12px",
                boxShadow: "0 8px 24px rgba(20,22,25,0.1)",
              }}
            >
              <WayloMark />
              <div>
                <strong style={{ color: "#141619", letterSpacing: "0.02em" }}>WAYLO</strong>
                <small style={{ color: "#4b5563", display: "block" }}>AKN · Ankit Das</small>
              </div>
            </div>

            <div className="map-status" style={{ zIndex: 20 }}>
              {status === "Online" ? (
                <span className="status-dot online" />
              ) : (
                <WifiOff size={13} style={{ color: "#d97706" }} />
              )}
              {status}
            </div>
          </>
        )}

        <div
          className="map-actions"
          style={{
            zIndex: 20,
            top: navigating ? 156 : undefined,
          }}
        >
          <button type="button" className="map-fab" aria-label="My location" onClick={locate}>
            <LocateFixed />
          </button>

          <button
            type="button"
            className="map-fab"
            aria-label="Follow position"
            onClick={() => {
              setAutoFollow((v) => !v);
              mapRef.current?.easeTo({ center: userPosRef.current, zoom: 16, duration: 400 });
            }}
            style={{
              background: autoFollow && navigating ? "#fff3b8" : undefined,
              color: autoFollow && navigating ? "#141619" : undefined,
            }}
          >
            <Compass />
          </button>

          <button
            type="button"
            className="map-fab"
            aria-label="Map layers"
            onClick={() => setShowLayers((v) => !v)}
          >
            <Layers />
          </button>
        </div>

        {showLayers && (
          <div className="layers-menu" style={{ zIndex: 30 }}>
            <b>Map style</b>
            <button
              type="button"
              onClick={() => {
                mapRef.current?.setStyle(buildTileStyle());
                setShowLayers(false);
              }}
            >
              Standard street map
            </button>
            <button
              type="button"
              onClick={() => {
                placeUserPin(HOME, 15);
                setShowLayers(false);
              }}
            >
              Center on Home
            </button>
          </div>
        )}

        {navigating && routeInfo && (
          <>
            <div
              className="nav-top-banner"
              style={{
                position: "fixed",
                top: 14,
                left: "50%",
                transform: "translateX(-50%)",
                width: "min(560px, calc(100vw - 24px))",
                zIndex: 32,
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: 6,
              }}
            >
              <div
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  background: "#141619",
                  color: "#ffffff",
                  border: "1px solid #ffe066",
                  borderRadius: 18,
                  padding: isDesktop ? "14px 18px" : "12px 16px",
                  boxShadow: "0 10px 26px rgba(0,0,0,0.22)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    minWidth: 54,
                    color: "#ffe066",
                  }}
                >
                  <CornerUpRight size={28} strokeWidth={2.6} />
                  <span style={{ fontSize: 13, fontWeight: 700, marginTop: 2 }}>
                    {nextStepDistance}
                  </span>
                </div>
                <strong style={{ fontSize: isDesktop ? 20 : 17, lineHeight: 1.2, flex: 1 }}>
                  {nextInstruction}
                </strong>
              </div>

              {thenInstruction && (
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    background: "#23272d",
                    color: "#fff3b8",
                    borderRadius: 12,
                    padding: "6px 12px",
                    fontSize: 13,
                    fontWeight: 600,
                    boxShadow: "0 6px 16px rgba(0,0,0,0.18)",
                  }}
                >
                  <span>Then</span>
                  <CornerUpRight size={15} />
                  <span>{thenInstruction}</span>
                </div>
              )}
            </div>

            <div
              className="nav-bottom-card"
              style={{
                position: "fixed",
                bottom: 16,
                left: "50%",
                transform: "translateX(-50%)",
                width: "min(560px, calc(100vw - 24px))",
                background: "#ffffff",
                borderRadius: 24,
                padding: "16px 20px",
                boxShadow: "0 14px 34px rgba(0,0,0,0.2)",
                zIndex: 33,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 26, fontWeight: 800, color: "#141619", lineHeight: 1.1 }}>
                  {prettyTime(displayDurationSec)}
                </div>
                <div style={{ fontSize: 14, color: "#5f6368", marginTop: 4, fontWeight: 500 }}>
                  {prettyDistance(displayDistanceM)} · {formatArrivalTime(displayDurationSec)}
                  {routeInfo.offlineFallback ? " · Offline route" : ""}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setNavigating(false)}
                aria-label="Stop navigation"
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 999,
                  border: "none",
                  background: "#141619",
                  color: "#ffe066",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  boxShadow: "0 6px 16px rgba(20, 22, 25, 0.3)",
                }}
              >
                <X size={22} strokeWidth={2.5} />
              </button>
            </div>
          </>
        )}

        {error && (
          <div className="toast-error" style={{ zIndex: 35, top: navigating ? 164 : undefined }}>
            <span>{error}</span>
            <button type="button" onClick={() => setError("")} aria-label="Dismiss error">
              <X />
            </button>
          </div>
        )}

        {!navigating && (
          <section
            className="top-search-overlay"
            style={{
              position: "fixed",
              top: 16,
              left: cardHorizontalOffset,
              transform: "translateX(-50%)",
              width: cardMaxWidth,
              zIndex: 30,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              pointerEvents: "auto",
            }}
          >
            <div
              className="search-box"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                background: "#ffffff",
                border: "1px solid rgba(20,22,25,0.12)",
                borderRadius: 999,
                padding: "10px 14px",
                boxShadow: "0 8px 24px rgba(0,0,0,0.08)",
              }}
            >
              <Search size={18} />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (activeChip) setActiveChip(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && query.trim()) {
                    runAsync(searchPlaces(query));
                  }
                }}
                placeholder="Search places, lanes or addresses"
                aria-label="Search places, lanes or addresses"
                style={{
                  flex: 1,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontSize: 14,
                }}
              />
              {loading && <LoaderCircle className="spin" size={16} />}
              {query && (
                <button
                  type="button"
                  className="clear-btn"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    setResults([]);
                    setError("");
                  }}
                >
                  <X size={16} />
                </button>
              )}
              <button
                type="button"
                aria-label="Search now"
                onClick={() => {
                  if (query.trim()) runAsync(searchPlaces(query));
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  border: "none",
                  background: "#141619",
                  color: "#ffe066",
                  borderRadius: 999,
                  padding: "6px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Search
              </button>
            </div>

            <div
              className="quick-chips"
              style={{
                alignSelf: "center",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexWrap: "wrap",
                gap: 6,
                background: "#ffffff",
                border: "1px solid rgba(20,22,25,0.12)",
                borderRadius: 999,
                padding: "5px 8px",
                boxShadow: "0 6px 18px rgba(0,0,0,0.08)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setActiveChip("Home");
                  const origin = userPosRef.current;
                  choosePlace({
                    id: "home-place",
                    name: "Home",
                    address: `${origin[1].toFixed(4)}, ${origin[0].toFixed(4)}`,
                    lat: origin[1],
                    lon: origin[0],
                    category: "Home location",
                  });
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  border: "none",
                  borderRadius: 999,
                  padding: "5px 11px",
                  fontSize: 12,
                  fontWeight: activeChip === "Home" ? 700 : 500,
                  background: activeChip === "Home" ? "#fff3b8" : "transparent",
                  color: "#141619",
                  cursor: "pointer",
                }}
              >
                <Home size={13} /> Home
              </button>
              <button
                type="button"
                onClick={() => runAsync(runNearby("Food"))}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  border: "none",
                  borderRadius: 999,
                  padding: "5px 11px",
                  fontSize: 12,
                  fontWeight: activeChip === "Food" ? 700 : 500,
                  background: activeChip === "Food" ? "#fff3b8" : "transparent",
                  color: "#141619",
                  cursor: "pointer",
                }}
              >
                <Coffee size={13} /> Food
              </button>
              <button
                type="button"
                onClick={() => runAsync(runNearby("Fuel"))}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  border: "none",
                  borderRadius: 999,
                  padding: "5px 11px",
                  fontSize: 12,
                  fontWeight: activeChip === "Fuel" ? 700 : 500,
                  background: activeChip === "Fuel" ? "#fff3b8" : "transparent",
                  color: "#141619",
                  cursor: "pointer",
                }}
              >
                <Fuel size={13} /> Fuel
              </button>
              <button
                type="button"
                onClick={() => runAsync(runNearby("Health"))}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  border: "none",
                  borderRadius: 999,
                  padding: "5px 11px",
                  fontSize: 12,
                  fontWeight: activeChip === "Health" ? 700 : 500,
                  background: activeChip === "Health" ? "#fff3b8" : "transparent",
                  color: "#141619",
                  cursor: "pointer",
                }}
              >
                <Hospital size={13} /> Health
              </button>
            </div>

            {results.length > 0 && (
              <ul
                className="search-results"
                style={{
                  listStyle: "none",
                  margin: 0,
                  padding: 6,
                  background: "#ffffff",
                  borderRadius: 16,
                  maxHeight: 280,
                  overflowY: "auto",
                  boxShadow: "0 10px 28px rgba(0,0,0,0.12)",
                }}
              >
                {results.map((place) => {
                  const distM = metersBetween(userPosition, [place.lon, place.lat]);
                  return (
                    <li key={place.id}>
                      <button
                        type="button"
                        className="result-item"
                        onClick={() => choosePlace(place)}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: "8px 10px",
                          border: "none",
                          background: "transparent",
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <MapPin size={16} />
                        <div className="result-meta" style={{ flex: 1, minWidth: 0 }}>
                          <strong style={{ display: "block", fontSize: 13 }}>{place.name}</strong>
                          <small style={{ display: "block", fontSize: 11, opacity: 0.75 }}>
                            {place.address} · {prettyDistance(distM)}
                          </small>
                        </div>
                        <ChevronRight size={16} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {!navigating && panel === "explore" && selected && (
          <aside
            className="place-sheet"
            style={{
              position: "fixed",
              bottom: 78,
              left: cardHorizontalOffset,
              transform: "translateX(-50%)",
              width: cardMaxWidth,
              maxHeight: "48vh",
              overflowY: "auto",
              background: "#ffffff",
              borderRadius: 24,
              padding: "16px 18px",
              boxShadow: "0 14px 36px rgba(0,0,0,0.18)",
              zIndex: 26,
            }}
          >
            <div
              className="sheet-header"
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: "#141619" }}>
                  {selected.name}
                </h3>
                <p style={{ margin: "4px 0 2px", fontSize: 13, color: "#4b5563" }}>
                  {selected.address}
                </p>
                <div
                  style={{
                    display: "inline-flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 6,
                    fontSize: 13,
                    fontWeight: 600,
                    color: "#141619",
                  }}
                >
                  <span>
                    {prettyDistance(displayDistanceM)} away · {prettyTime(displayDurationSec)} by{" "}
                    {routeMode}
                  </span>
                  <span style={{ color: "#6b7280", fontWeight: 500 }}>
                    · ETA {formatArrivalTime(displayDurationSec)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close place card"
                onClick={() => {
                  setSelected(null);
                  setActiveChip(null);
                  setRouteInfo(null);
                  setNavigating(false);
                  destinationMarker.current?.remove();
                  destinationMarker.current = null;
                }}
                style={{
                  border: "none",
                  background: "#f3f4f6",
                  borderRadius: 999,
                  width: 34,
                  height: 34,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div
              className="mode-row"
              style={{ display: "flex", gap: 8, marginTop: 12, marginBottom: 12 }}
            >
              <button
                type="button"
                className={routeMode === "driving" ? "mode-btn active" : "mode-btn"}
                onClick={() => setRouteMode("driving")}
                style={{
                  padding: "6px 14px",
                  borderRadius: 999,
                  border: "1px solid #141619",
                  background: routeMode === "driving" ? "#141619" : "#ffffff",
                  color: routeMode === "driving" ? "#ffe066" : "#141619",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Driving
              </button>
              <button
                type="button"
                className={routeMode === "walking" ? "mode-btn active" : "mode-btn"}
                onClick={() => setRouteMode("walking")}
                style={{
                  padding: "6px 14px",
                  borderRadius: 999,
                  border: "1px solid #141619",
                  background: routeMode === "walking" ? "#141619" : "#ffffff",
                  color: routeMode === "walking" ? "#ffe066" : "#141619",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Walking
              </button>
            </div>

            <div
              className="sheet-actions"
              style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}
            >
              <button
                type="button"
                className="primary-btn"
                onClick={() => runAsync(getRoute())}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "9px 14px",
                  borderRadius: 999,
                  border: "1px solid #141619",
                  background: "#fff6cc",
                  color: "#141619",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                <RouteIcon size={15} /> Directions
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => runAsync(startNavigation())}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "9px 14px",
                  borderRadius: 999,
                  border: "none",
                  background: "#141619",
                  color: "#ffe066",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                <Navigation size={15} /> Start
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={toggleSave}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "9px 14px",
                  borderRadius: 999,
                  border: "1px solid #e5e7eb",
                  background: "#f9fafb",
                  color: "#141619",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <Bookmark size={15} /> {isSaved ? "Saved" : "Save"}
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => runAsync(sharePlace())}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "9px 14px",
                  borderRadius: 999,
                  border: "1px solid #e5e7eb",
                  background: "#f9fafb",
                  color: "#141619",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <Share2 size={15} /> Share
              </button>
            </div>

            <div
              style={{
                background: "#fffbe6",
                border: "1px solid #f6e59c",
                borderRadius: 16,
                padding: "10px 14px",
                fontSize: 12,
                color: "#141619",
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <Sparkles size={16} style={{ color: "#141619", flexShrink: 0, marginTop: 1 }} />
              <div>
                <strong>Trip overview:</strong> {prettyDistance(displayDistanceM)} from your
                current location ({selected.lat.toFixed(4)}, {selected.lon.toFixed(4)}). Works
                online and offline with cached data.
              </div>
            </div>
          </aside>
        )}

        {!navigating && panel !== "explore" && (
          <aside
            className="drawer-panel"
            style={{
              position: "fixed",
              bottom: 92,
              left: cardHorizontalOffset,
              transform: "translateX(-50%)",
              width: cardMaxWidth,
              maxHeight: "44vh",
              overflowY: "auto",
              background: "#ffffff",
              borderRadius: 20,
              padding: 16,
              boxShadow: "0 12px 32px rgba(0,0,0,0.14)",
              zIndex: 28,
            }}
          >
            <div
              className="drawer-head"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 10,
              }}
            >
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {panel === "saved" && `Saved Places (${saved.length})`}
                {panel === "offline" && `Offline & Cached (${cachedPlaces.length})`}
                {panel === "recent" && `Recent Places (${recent.length})`}
                {panel === "settings" && "Settings"}
              </h3>
              <button
                type="button"
                aria-label="Close panel"
                onClick={() => setPanel("explore")}
                style={{ border: "none", background: "transparent", cursor: "pointer" }}
              >
                <X size={18} />
              </button>
            </div>

            {panel === "saved" &&
              (saved.length === 0 ? (
                <p className="empty-msg">No saved places yet.</p>
              ) : (
                <ul className="drawer-list">
                  {saved.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => choosePlace(p)}>
                        <strong>{p.name}</strong>
                        <small>{p.address}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              ))}

            {panel === "offline" && (
              <>
                <p className="empty-msg">
                  Cached places, visited routes, and loaded map tiles stay ready for offline use.
                </p>
                <ul className="drawer-list">
                  {cachedPlaces.slice(0, 15).map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => choosePlace(p)}>
                        <strong>{p.name}</strong>
                        <small>{p.address}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {panel === "recent" &&
              (recent.length === 0 ? (
                <p className="empty-msg">No recent places yet.</p>
              ) : (
                <ul className="drawer-list">
                  {recent.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => choosePlace(p)}>
                        <strong>{p.name}</strong>
                        <small>{p.address}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              ))}

            {panel === "settings" && (
              <div
                className="settings-rows"
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                <label
                  className="setting-item"
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                >
                  <span>Auto-follow during navigation</span>
                  <input
                    type="checkbox"
                    checked={autoFollow}
                    onChange={(e) => setAutoFollow(e.target.checked)}
                  />
                </label>
                <label
                  className="setting-item"
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                >
                  <span>Offline route fallback when disconnected</span>
                  <input
                    type="checkbox"
                    checked={offlineRouting}
                    onChange={(e) => setOfflineRouting(e.target.checked)}
                  />
                </label>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    try {
                      localStorage.removeItem(SEARCH_CACHE_KEY);
                      localStorage.removeItem(ROUTE_CACHE_KEY);
                      localStorage.removeItem("waylo-recent");
                      setRecent([]);
                      setError("Cleared cached search & route history.");
                    } catch {
                      /* storage unavailable */
                    }
                  }}
                >
                  Clear offline cache
                </button>
              </div>
            )}
          </aside>
        )}

        {!navigating && (
          <nav
            className="bottom-nav"
            aria-label="Main navigation"
            style={{
              position: "fixed",
              bottom: 16,
              left: isDesktop ? "calc(50% + 70px)" : "50%",
              transform: "translateX(-50%)",
              display: "flex",
              alignItems: "center",
              gap: 6,
              background: "#ffffff",
              padding: "8px 12px",
              borderRadius: 24,
              boxShadow: "0 10px 28px rgba(0,0,0,0.12)",
              zIndex: 29,
            }}
          >
            {navItems.map(({ key, label, Icon }) => {
              const active = panel === key;
              return (
                <button
                  key={key}
                  type="button"
                  className={active ? "nav-item active" : "nav-item"}
                  onClick={() => setPanel(key)}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 3,
                    border: "none",
                    background: active ? "#fff3b8" : "transparent",
                    color: active ? "#141619" : "#555",
                    borderRadius: 16,
                    padding: "6px 12px",
                    fontSize: 12,
                    fontWeight: active ? 700 : 500,
                    cursor: "pointer",
                  }}
                >
                  <Icon size={18} />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </main>
  );
}