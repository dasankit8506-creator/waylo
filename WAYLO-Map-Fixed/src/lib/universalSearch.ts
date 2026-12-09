export interface SearchLocation {
  id: string;
  title: string;
  subtitle: string;
  lat: number;
  lng: number;
  source: "cache" | "primary" | "photon" | "nominatim";
}

const CACHE_KEY = "waylo_search_history_cache_v1";

function getCachedLocations(): SearchLocation[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as SearchLocation[]) : [];
  } catch {
    return [];
  }
}

export function cacheSelectedLocation(loc: SearchLocation): void {
  const existing = getCachedLocations();
  const entry: SearchLocation = { ...loc, source: "cache" };
  const updated = [
    entry,
    ...existing.filter(
      (item) =>
        !(
          Math.abs(item.lat - loc.lat) < 0.0002 &&
          Math.abs(item.lng - loc.lng) < 0.0002 &&
          item.title.toLowerCase() === loc.title.toLowerCase()
        )
    ),
  ].slice(0, 200);

  localStorage.setItem(CACHE_KEY, JSON.stringify(updated));
}

function searchCache(query: string): SearchLocation[] {
  const q = query.trim().toLowerCase();
  if (!q) return getCachedLocations().slice(0, 8);

  return getCachedLocations().filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q)
  );
}

// Primary API (works with Geoapify API key in VITE_MAP_API_KEY)
async function searchGeoapify(
  query: string,
  center?: { lat: number; lng: number }
): Promise<SearchLocation[]> {
  const apiKey = import.meta.env["VITE_MAP_API_KEY"]?.trim();
  if (!apiKey) return [];

  const bias = center ? `&bias=proximity:${center.lng},${center.lat}` : "";
  const url = `https://api.geoapify.com/v1/geocode/autocomplete?text=${encodeURIComponent(
    query
  )}&limit=8${bias}&apiKey=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url);
  if (!res.ok) return [];

  const data = (await res.json()) as {
    features?: Array<{
      properties: {
        place_id?: string;
        name?: string;
        address_line1?: string;
        address_line2?: string;
        formatted?: string;
        lat: number;
        lon: number;
      };
    }>;
  };

  return (data.features ?? []).map((f, idx) => {
    const p = f.properties;
    return {
      id: `geoapify-${p.place_id ?? idx}-${p.lat}-${p.lon}`,
      title: p.address_line1 || p.name || query,
      subtitle: p.address_line2 || p.formatted || "",
      lat: p.lat,
      lng: p.lon,
      source: "primary",
    };
  });
}

// Fuzzy fallback API (great for partial names & spelling variations)
async function searchPhoton(
  query: string,
  center?: { lat: number; lng: number }
): Promise<SearchLocation[]> {
  const bias = center ? `&lat=${center.lat}&lon=${center.lng}` : "";
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(
    query
  )}&limit=8${bias}`;

  const res = await fetch(url);
  if (!res.ok) return [];

  const data = (await res.json()) as {
    features?: Array<{
      geometry: { coordinates: [number, number] };
      properties: {
        osm_id?: number;
        name?: string;
        street?: string;
        locality?: string;
        district?: string;
        city?: string;
        state?: string;
        country?: string;
      };
    }>;
  };

  return (data.features ?? []).map((f, idx) => {
    const [lng, lat] = f.geometry.coordinates;
    const p = f.properties;
    const title = p.name || p.street || p.locality || query;
    const subtitle = [p.street, p.locality, p.district, p.city, p.state, p.country]
      .filter((part, i, arr) => Boolean(part) && part !== title && arr.indexOf(part) === i)
      .join(", ");

    return {
      id: `photon-${p.osm_id ?? idx}-${lat}-${lng}`,
      title,
      subtitle,
      lat,
      lng,
      source: "photon",
    };
  });
}

// Detailed address/road fallback via Nominatim
async function searchNominatim(
  query: string,
  center?: { lat: number; lng: number }
): Promise<SearchLocation[]> {
  const viewbox = center
    ? `&viewbox=${center.lng - 0.15},${center.lat + 0.15},${center.lng + 0.15},${
        center.lat - 0.15
      }&bounded=0`
    : "";

  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&q=${encodeURIComponent(
    query
  )}${viewbox}`;

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return [];

  const data = (await res.json()) as Array<{
    place_id: number;
    name?: string;
    display_name: string;
    lat: string;
    lon: string;
  }>;

  return data.map((item) => {
    const parts = item.display_name.split(",").map((s) => s.trim());
    const title = item.name || parts[0] || query;
    const subtitle = parts.slice(1).join(", ");

    return {
      id: `osm-${item.place_id}`,
      title,
      subtitle,
      lat: Number(item.lat),
      lng: Number(item.lon),
      source: "nominatim",
    };
  });
}

export async function universalPlaceSearch(
  query: string,
  mapCenter?: { lat: number; lng: number }
): Promise<SearchLocation[]> {
  const trimmed = query.trim();
  const cached = searchCache(trimmed);

  if (!trimmed || !navigator.onLine) {
    return cached;
  }

  const [primaryRes, photonRes, nominatimRes] = await Promise.allSettled([
    searchGeoapify(trimmed, mapCenter),
    searchPhoton(trimmed, mapCenter),
    searchNominatim(trimmed, mapCenter),
  ]);

  const combined: SearchLocation[] = [
    ...cached,
    ...(primaryRes.status === "fulfilled" ? primaryRes.value : []),
    ...(photonRes.status === "fulfilled" ? photonRes.value : []),
    ...(nominatimRes.status === "fulfilled" ? nominatimRes.value : []),
  ];

  // Deduplicate nearby identical places
  const unique: SearchLocation[] = [];
  for (const item of combined) {
    const isDuplicate = unique.some(
      (u) =>
        Math.abs(u.lat - item.lat) < 0.0004 &&
        Math.abs(u.lng - item.lng) < 0.0004 &&
        u.title.toLowerCase() === item.title.toLowerCase()
    );
    if (!isDuplicate) {
      unique.push(item);
    }
  }

  return unique.slice(0, 12);
}