// Free, keyless, CORS-friendly public APIs. These work from any static host
// (GitHub Pages included) — no API keys, no proxy needed.
import { loadData, saveData } from "./claude";

export type Coords = { lat: number; lon: number };

const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const memCoords: Record<string, Coords> = {};

// ---- Open-Meteo geocoder: city name -> coords + timezone + country ----
export async function geocodeCity(
  name: string
): Promise<{ name: string; country: string; lat: number; lon: number; tz: string } | null> {
  const res = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en&format=json`
  );
  if (!res.ok) throw new Error(`geocoder ${res.status}`);
  const data = await res.json();
  const r = data?.results?.[0];
  if (!r) return null;
  return { name: r.name, country: r.country || "", lat: r.latitude, lon: r.longitude, tz: r.timezone || "UTC" };
}

export async function resolveCoords(city: string, country?: string): Promise<Coords> {
  const key = k(`${city}-${country || ""}`);
  if (memCoords[key]) return memCoords[key];
  const stored = await loadData<Coords>(`coords-${key}`);
  if (stored) {
    memCoords[key] = stored;
    return stored;
  }
  const g = await geocodeCity(city);
  if (!g) throw new Error("city not found in geocoder");
  const c = { lat: g.lat, lon: g.lon };
  memCoords[key] = c;
  saveData(`coords-${key}`, c);
  return c;
}

// ---- Open-Meteo weather (WMO weather codes) ----
export const wmoText = (code: number): string => {
  if (code === 0) return "Clear";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code >= 85 && code <= 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "Mixed";
};

export type OMWeather = {
  temp: number;
  feels: number;
  humidity: number;
  wind: number;
  code: number;
  rainToday: number;
  daily: { day: string; high: number; low: number; code: number; rain: number }[];
};

export async function fetchOpenMeteo(lat: number, lon: number): Promise<OMWeather> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&forecast_days=4&timezone=auto`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`weather service ${res.status}`);
  const d = await res.json();
  const daily: OMWeather["daily"] = (d.daily?.time || []).slice(1, 4).map((t: string, i: number) => ({
    day: new Date(t + "T12:00:00").toLocaleDateString("en", { weekday: "short" }),
    high: d.daily.temperature_2m_max[i + 1],
    low: d.daily.temperature_2m_min[i + 1],
    code: d.daily.weather_code[i + 1],
    rain: d.daily.precipitation_probability_max?.[i + 1] ?? 0,
  }));
  return {
    temp: d.current.temperature_2m,
    feels: d.current.apparent_temperature,
    humidity: d.current.relative_humidity_2m,
    wind: d.current.wind_speed_10m,
    code: d.current.weather_code,
    rainToday: d.daily?.precipitation_probability_max?.[0] ?? 0,
    daily,
  };
}

// ---- Live exchange rates (open.er-api.com, 150+ currencies) ----
export async function fetchRateER(from: string, to: string): Promise<number> {
  const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`);
  if (!res.ok) throw new Error(`rate service ${res.status}`);
  const d = await res.json();
  const rate = d?.rates?.[to];
  if (d?.result !== "success" || typeof rate !== "number") throw new Error(`no rate for ${from} to ${to}`);
  return rate;
}

// ---- Nearby places via OpenStreetMap Overpass ----
export type Poi = { name: string; sub: string };

export async function fetchNearbyOSM(lat: number, lon: number): Promise<{ eateries: Poi[]; attractions: Poi[] }> {
  const q =
    `[out:json][timeout:25];(` +
    `node["amenity"~"restaurant|food_court"]["name"](around:1500,${lat},${lon});` +
    `node["tourism"~"attraction|museum|viewpoint|gallery|zoo|theme_park"]["name"](around:4000,${lat},${lon});` +
    `way["tourism"~"attraction|museum|gallery|zoo|theme_park"]["name"](around:4000,${lat},${lon});` +
    `);out center 80;`;
  const res = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "data=" + encodeURIComponent(q),
  });
  if (!res.ok) throw new Error(`places service ${res.status}`);
  const d = await res.json();
  const eateries: Poi[] = [];
  const attractions: Poi[] = [];
  const seen = new Set<string>();
  for (const el of d.elements || []) {
    const t = el.tags || {};
    const name: string = t.name;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    if (t.amenity) {
      eateries.push({ name, sub: t.cuisine ? String(t.cuisine).replace(/_/g, " ").replace(/;/g, ", ") : "restaurant" });
    } else {
      attractions.push({ name, sub: String(t.tourism || "sight").replace(/_/g, " ") });
    }
  }
  return { eateries: eateries.slice(0, 8), attractions: attractions.slice(0, 8) };
}

export const gmaps = (q: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

export const flightLinks = (no: string) => ({
  fr24: `https://www.flightradar24.com/data/flights/${no.toLowerCase()}`,
  fa: `https://www.flightaware.com/live/flight/${encodeURIComponent(no)}`,
  google: `https://www.google.com/search?q=${encodeURIComponent(no + " flight status")}`,
});
