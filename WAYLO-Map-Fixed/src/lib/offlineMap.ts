export interface MapPlace {
  id: string;
  name: string;
  address?: string;
  aliases?: string[];
  lat: number;
  lng: number;
  category: "home" | "food" | "fuel" | "health" | "custom";
}

const STORAGE_KEY = "waylo_offline_places_v1";

export const DEFAULT_PLACES: MapPlace[] = [
  {
    id: "home-17-sreemani-para",
    name: "17 Sreemani Para",
    address: "17 Sreemani Para, Baranagar, Kolkata",
    aliases: [
      "home",
      "my home",
      "sreemani para",
      "shreemani para",
      "srimani para",
      "17 shreemani para",
      "17 srimani para",
    ],
    // Replace with your exact home latitude and longitude
    lat: 22.6414,
    lng: 88.3698,
    category: "home",
  },
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(no|number|#)\b/g, "")
    .replace(/shreemani|srimani/g, "sreemani")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function loadPlaces(): MapPlace[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_PLACES));
      return DEFAULT_PLACES;
    }
    const parsed = JSON.parse(raw) as MapPlace[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_PLACES;
  } catch {
    return DEFAULT_PLACES;
  }
}

export function upsertPlace(place: MapPlace): MapPlace[] {
  const current = loadPlaces();
  const next = [place, ...current.filter((item) => item.id !== place.id)];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function setHomeLocation(lat: number, lng: number, label = "17 Sreemani Para"): MapPlace[] {
  const existingHome = loadPlaces().find((p) => p.category === "home");
  return upsertPlace({
    id: existingHome?.id ?? "home-17-sreemani-para",
    name: label,
    address: `${label}, Baranagar, Kolkata`,
    aliases: [
      "home",
      "my home",
      "sreemani para",
      "shreemani para",
      "srimani para",
    ],
    lat,
    lng,
    category: "home",
  });
}

export function searchOfflinePlaces(query: string): MapPlace[] {
  const q = normalize(query);
  const places = loadPlaces();
  if (!q) return places;

  return places.filter((place) => {
    const fields = [place.name, place.address ?? "", ...(place.aliases ?? [])].map(normalize);
    return fields.some((field) => field.includes(q) || q.includes(field));
  });
}