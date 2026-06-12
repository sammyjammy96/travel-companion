import React, { useEffect, useState, useCallback } from "react";
import { askClaude, extractJSON, saveData, loadData } from "@/lib/claude";
import { searchCities, currencyName, COUNTRY_CURRENCY, type CityRec } from "@/lib/cities";
import { geocodeCity, resolveCoords, fetchOpenMeteo, wmoText, fetchRateER, fetchNearbyOSM, gmaps, flightLinks, type OMWeather, type Poi } from "@/lib/api";
import { getEmergency } from "@/lib/staticdata";

// ---------------- Types ----------------
type Trip = {
  city: string;
  country: string;
  tz: string; // IANA timezone
  currency: string; // ISO code
  currencyName: string;
};

type Flight = {
  id: string;
  flightNo: string;
  date: string;
  lastChecked?: string;
  data?: FlightData;
  error?: string;
  loading?: boolean;
};

type FlightData = {
  airline: string;
  status: string;
  dep_code: string;
  dep_city: string;
  dep_time: string;
  dep_terminal: string;
  arr_code: string;
  arr_city: string;
  arr_time: string;
  arr_terminal: string;
  delay_minutes: number;
  note: string;
};

type EventsData = {
  disruptions: { title: string; detail: string }[];
  events: { name: string; date: string; type: string; venue: string; impact: string }[];
};

type RateCache = { from: string; to: string; rate: number; asOf: string };

type BriefData = {
  weather: string;
  disruptions: { title: string; detail: string }[];
  happening: { name: string; detail: string }[];
  tip: string;
  generatedAt: string;
  aiOk: boolean;
};

type EssentialsData = {
  emergency: { police: string; ambulance: string; fire: string; note: string };
  tipping: { context: string; norm: string }[];
  etiquette: string[];
};

type PhrasebookData = {
  language: string;
  note: string;
  phrases: { en: string; local: string; say: string }[];
};

const keyify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const wxIcon = (c?: string) => {
  const v = (c || "").toLowerCase();
  if (v.includes("thunder") || v.includes("storm")) return "⛈️";
  if (v.includes("rain") || v.includes("shower") || v.includes("drizzle")) return "🌧️";
  if (v.includes("snow") || v.includes("sleet")) return "🌨️";
  if (v.includes("fog") || v.includes("mist") || v.includes("haze")) return "🌫️";
  if (v.includes("partly") || v.includes("partial")) return "⛅";
  if (v.includes("cloud") || v.includes("overcast")) return "☁️";
  if (v.includes("clear") || v.includes("sun")) return "☀️";
  return "🌤️";
};

const TABS = ["Brief", "Flights", "Weather", "Events", "Nearby", "Currency", "Local"] as const;
type Tab = (typeof TABS)[number];

// ---------------- Clock ----------------
function useClock(tz?: string) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const fmt = (opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: tz }).format(now);
  try {
    return {
      time: fmt({ hour: "2-digit", minute: "2-digit", hour12: false }),
      date: fmt({ weekday: "short", day: "2-digit", month: "short" }),
      ok: true,
    };
  } catch {
    return { time: "--:--", date: "", ok: false };
  }
}

function Clock({ label, tz }: { label: string; tz?: string }) {
  const c = useClock(tz);
  return (
    <div className="chip">
      <span className="label">{label}</span>
      <span className="time">{c.time}</span>
      <span className="date">{c.date}</span>
    </div>
  );
}

// ---------------- Trip setup ----------------
function TripSetup({ onSet, current }: { onSet: (t: Trip) => void; current: Trip | null }) {
  const [city, setCity] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [mCountry, setMCountry] = useState("");
  const [mTz, setMTz] = useState("");
  const [mCur, setMCur] = useState("");

  const suggestions = manual ? [] : searchCities(city);

  const tzList: string[] =
    typeof (Intl as any).supportedValuesOf === "function"
      ? (Intl as any).supportedValuesOf("timeZone")
      : [];

  const pick = (rec: CityRec) => {
    onSet({
      city: rec[0],
      country: rec[1],
      tz: rec[2],
      currency: rec[3],
      currencyName: currencyName(rec[3]),
    });
    setCity("");
    setError("");
  };

  // Geocoder lookup — fallback for cities not in the embedded database.
  // Uses Open-Meteo's free geocoder (no key, works on any host).
  const resolve = async () => {
    if (!city.trim()) return;
    // If the database has a match, just use the top one
    if (suggestions.length > 0) {
      pick(suggestions[0]);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const g = await geocodeCity(city);
      if (!g) throw new Error("not found");
      const cur = COUNTRY_CURRENCY[g.country] || "";
      if (!cur) {
        // Found the place but its currency isn't in the map — just confirm it
        setMCountry(g.country);
        setMTz(g.tz);
        setManual(true);
        setError(`Found ${g.name}, ${g.country} — just enter its 3-letter currency code below and save.`);
        return;
      }
      onSet({ city: g.name, country: g.country, tz: g.tz, currency: cur, currencyName: currencyName(cur) });
      setCity("");
    } catch (e: any) {
      const msg = String(e?.message || e || "unknown error");
      setError(`Couldn't find that place online (${msg}). Use "Set manually" below.`);
      setManual(true);
    } finally {
      setLoading(false);
    }
  };

  const saveManual = () => {
    if (!city.trim() || !mTz.trim() || !mCur.trim()) {
      setError("Manual setup needs at least a city, timezone, and currency code.");
      return;
    }
    try {
      new Intl.DateTimeFormat("en", { timeZone: mTz.trim() }); // validates tz
    } catch {
      setError(`"${mTz}" isn't a valid timezone. Pick one from the list, e.g. Asia/Tokyo.`);
      return;
    }
    const cur = mCur.trim().toUpperCase();
    onSet({
      city: city.trim(),
      country: mCountry.trim() || "—",
      tz: mTz.trim(),
      currency: cur,
      currencyName: currencyName(cur),
    });
    setCity(""); setMCountry(""); setMTz(""); setMCur("");
    setError("");
    setManual(false);
  };

  return (
    <div className="card">
      <div className="section-label">{current ? "Change destination" : "Where are you?"}</div>
      <div className="row">
        <input
          style={{ flex: 1 }}
          placeholder="Search city, e.g. Tokyo"
          value={city}
          onChange={(e) => { setCity(e.target.value); setError(""); }}
          onKeyDown={(e) => e.key === "Enter" && !manual && resolve()}
        />
        {!manual && (
          <button className="btn" onClick={resolve} disabled={loading || !city.trim()}>
            {loading ? "Looking up…" : "Set city"}
          </button>
        )}
      </div>

      {suggestions.length > 0 && (
        <div className="suggest">
          {suggestions.map((s) => (
            <button key={`${s[0]}-${s[1]}`} onClick={() => pick(s)}>
              <span>{s[0]}</span>
              <span className="meta">{s[1]} · {s[3]}</span>
            </button>
          ))}
        </div>
      )}
      {!manual && city.trim().length >= 2 && suggestions.length === 0 && (
        <p className="note">Not in the built-in list — "Set city" will look it up online, or set it manually below.</p>
      )}

      {manual && (
        <>
          <div className="row" style={{ marginTop: 8 }}>
            <input
              style={{ flex: 1, minWidth: 120 }}
              placeholder="Country, e.g. Japan"
              value={mCountry}
              onChange={(e) => setMCountry(e.target.value)}
            />
            <input
              style={{ width: 110 }}
              placeholder="Currency, JPY"
              value={mCur}
              maxLength={3}
              onChange={(e) => setMCur(e.target.value)}
            />
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <input
              style={{ flex: 1 }}
              placeholder="Timezone, e.g. Asia/Tokyo"
              value={mTz}
              onChange={(e) => setMTz(e.target.value)}
              list="tz-options"
            />
            <datalist id="tz-options">
              {tzList.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <button className="btn" onClick={saveManual}>Save</button>
          </div>
        </>
      )}

      <button
        className="btn ghost sm"
        style={{ marginTop: 10 }}
        onClick={() => { setManual(!manual); setError(""); }}
      >
        {manual ? "← Back to city search" : "Set manually instead"}
      </button>

      {error && <div className="error-box">{error}</div>}
      {!current && !error && (
        <p className="note">
          Set your current (or upcoming) city first — weather, events, nearby picks, and currency
          all key off it. Search covers ~300 major cities offline.
        </p>
      )}
    </div>
  );
}

// ---------------- Flights ----------------
function FlightsTab({
  flights,
  setFlights,
}: {
  flights: Flight[];
  setFlights: React.Dispatch<React.SetStateAction<Flight[]>>;
}) {
  const [flightNo, setFlightNo] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));

  const persist = (next: Flight[]) => {
    setFlights(next);
    saveData("flights", next.map(({ loading, ...rest }) => rest));
  };

  const lookup = useCallback(
    async (f: Flight) => {
      const mark = (patch: Partial<Flight>) =>
        setFlights((prev) => {
          const next = prev.map((x: Flight) => (x.id === f.id ? { ...x, ...patch } : x));
          saveData("flights", next.map(({ loading, ...rest }: Flight) => rest));
          return next;
        });
      mark({ loading: true, error: undefined });
      try {
        const text = await askClaude(
          `Search for the current status of flight ${f.flightNo} on ${f.date}. Respond ONLY with JSON, no markdown, exactly this schema: {"airline":"","status":"Scheduled|On Time|Delayed|Boarding|Departed|In Air|Landed|Cancelled","dep_code":"IATA","dep_city":"","dep_time":"local time HH:MM","dep_terminal":"terminal/gate or N/A","arr_code":"IATA","arr_city":"","arr_time":"local time HH:MM","arr_terminal":"terminal/gate or N/A","delay_minutes":0,"note":"one short sentence, anything a traveler should know"}`
        );
        mark({ data: extractJSON<FlightData>(text), lastChecked: new Date().toLocaleTimeString(), loading: false });
      } catch {
        mark({ error: "Live lookup isn't available here — use the tracker links below instead.", loading: false });
      }
    },
    [setFlights]
  );

  const add = () => {
    const no = flightNo.trim().toUpperCase().replace(/\s+/g, "");
    if (!no) return;
    const f: Flight = { id: `${no}-${date}-${Date.now()}`, flightNo: no, date };
    persist([f, ...flights]);
    setFlightNo("");
    lookup(f);
  };

  const remove = (id: string) => persist(flights.filter((f) => f.id !== id));

  const statusColor = (s?: string) => {
    if (!s) return "blue";
    const v = s.toLowerCase();
    if (v.includes("cancel") || v.includes("delay")) return "red";
    if (v.includes("on time") || v.includes("landed")) return "green";
    if (v.includes("air") || v.includes("depart") || v.includes("board")) return "blue";
    return "amber";
  };

  return (
    <div>
      <div className="card">
        <div className="section-label">Track a flight</div>
        <div className="row">
          <input
            style={{ flex: 2, minWidth: 120 }}
            placeholder="Flight no, e.g. SQ318"
            value={flightNo}
            onChange={(e) => setFlightNo(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
          />
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="btn" onClick={add}>Track</button>
        </div>
      </div>

      {flights.length === 0 && (
        <div className="card small">No flights tracked yet. Add a flight number above — status, times, and terminals are looked up live.</div>
      )}

      {flights.map((f) => (
        <div className="card pass" key={f.id}>
          <div className="pass-top">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <span className="mono" style={{ fontWeight: 600, fontSize: 17 }}>{f.flightNo}</span>
                <span className="small" style={{ marginLeft: 10 }}>{f.date}</span>
                {f.data?.airline && <span className="small" style={{ marginLeft: 10 }}>{f.data.airline}</span>}
              </div>
              {f.data && <span className={`status ${statusColor(f.data.status)}`}>{f.data.status}</span>}
            </div>

            {f.loading && (
              <div>
                <div className="searching">Checking live status…</div>
                <div className="skeleton" style={{ width: "70%" }} />
                <div className="skeleton" style={{ width: "45%" }} />
              </div>
            )}

            {f.data && !f.loading && (
              <>
                <div className="flight-route">
                  <div>
                    <div className="airport-code">{f.data.dep_code}</div>
                    <div className="small">{f.data.dep_city}</div>
                    <div className="mono" style={{ fontSize: 14, fontWeight: 500 }}>{f.data.dep_time}</div>
                    <div className="small">{f.data.dep_terminal}</div>
                  </div>
                  <div className="route-line"><span className="plane">✈</span></div>
                  <div style={{ textAlign: "right" }}>
                    <div className="airport-code">{f.data.arr_code}</div>
                    <div className="small">{f.data.arr_city}</div>
                    <div className="mono" style={{ fontSize: 14, fontWeight: 500 }}>{f.data.arr_time}</div>
                    <div className="small">{f.data.arr_terminal}</div>
                  </div>
                </div>
                {f.data.delay_minutes > 0 && (
                  <div className="status red" style={{ marginTop: 4 }}>Delayed {f.data.delay_minutes} min</div>
                )}
                {f.data.note && <p className="note">{f.data.note}</p>}
              </>
            )}

            {f.error && <div className="error-box">{f.error}</div>}
          </div>

          <div className="pass-stub">
            <div className="row">
              <a className="ext" href={flightLinks(f.flightNo).fr24} target="_blank" rel="noreferrer">FR24 ↗</a>
              <a className="ext" href={flightLinks(f.flightNo).fa} target="_blank" rel="noreferrer">FlightAware ↗</a>
              <a className="ext" href={flightLinks(f.flightNo).google} target="_blank" rel="noreferrer">Google ↗</a>
            </div>
            <div className="row">
              <button className="btn ghost sm" onClick={() => lookup(f)} disabled={f.loading}>Refresh</button>
              <button className="btn ghost sm" onClick={() => remove(f.id)}>Remove</button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------- Weather (Open-Meteo, keyless) ----------------
function WeatherTab({ trip }: { trip: Trip }) {
  const [data, setData] = useState<OMWeather | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [asOf, setAsOf] = useState("");

  const fetchWeather = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const c = await resolveCoords(trip.city, trip.country);
      setData(await fetchOpenMeteo(c.lat, c.lon));
      setAsOf(new Date().toLocaleTimeString());
    } catch (e: any) {
      setError(`Couldn't fetch weather (${e?.message || e}). Tap refresh to retry.`);
    } finally {
      setLoading(false);
    }
  }, [trip]);

  useEffect(() => {
    fetchWeather();
  }, [fetchWeather]);

  const advisory = (w: OMWeather): string => {
    if (w.code >= 95) return "Thunderstorms around — plan indoor backups.";
    if (w.rainToday >= 50) return `Rain likely today (${w.rainToday}%) — carry an umbrella.`;
    if (w.temp >= 33) return "Hot out — hydrate and plan shade breaks.";
    if (w.temp <= 5) return "Cold — layer up before heading out.";
    return "";
  };

  return (
    <div className="card">
      <div className="section-label">Weather · {trip.city}</div>
      {loading && (
        <div>
          <div className="searching">Fetching current conditions…</div>
          <div className="skeleton" style={{ width: "55%" }} />
          <div className="skeleton" style={{ width: "80%" }} />
          <div className="skeleton" style={{ width: "65%" }} />
        </div>
      )}
      {data && !loading && (
        <>
          <div className="row" style={{ alignItems: "center", gap: 18 }}>
            <div className="wx-icon">{wxIcon(wmoText(data.code))}</div>
            <div className="big-temp">{Math.round(data.temp)}°</div>
            <div>
              <div style={{ fontWeight: 600, fontSize: 16 }}>{wmoText(data.code)}</div>
              <div className="small">
                Feels {Math.round(data.feels)}° · {data.humidity}% humidity · wind {Math.round(data.wind)} km/h · rain chance today {data.rainToday}%
              </div>
            </div>
          </div>
          {advisory(data) && <p className="note" style={{ fontSize: 13 }}>⚠ {advisory(data)}</p>}
          <div className="forecast-grid">
            {data.daily.map((d, i) => (
              <div className="forecast-day" key={i}>
                <div className="mono" style={{ fontSize: 11.5, fontWeight: 600, letterSpacing: "0.1em" }}>{d.day.toUpperCase()}</div>
                <div style={{ fontSize: 26, margin: "5px 0 2px" }}>{wxIcon(wmoText(d.code))}</div>
                <div className="small" style={{ marginBottom: 4 }}>{wmoText(d.code)}</div>
                <div className="mono" style={{ fontSize: 14, fontWeight: 600 }}>
                  {Math.round(d.high)}° <span style={{ color: "var(--muted)", fontWeight: 400 }}>/ {Math.round(d.low)}°</span>
                </div>
                <div className="small">☔ {d.rain}%</div>
              </div>
            ))}
          </div>
        </>
      )}
      {error && <div className="error-box">{error}</div>}
      <div className="row" style={{ marginTop: 12, justifyContent: "space-between" }}>
        <span className="small">{asOf ? `As of ${asOf} · Open-Meteo` : ""}</span>
        <button className="btn ghost sm" onClick={fetchWeather} disabled={loading}>Refresh</button>
      </div>
    </div>
  );
}

// ---------------- Events ----------------
function EventsTab({ trip }: { trip: Trip }) {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [data, setData] = useState<EventsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const fetchEvents = async () => {
    setLoading(true);
    setError("");
    try {
      const text = await askClaude(
        `Search for major events happening in ${trip.city}, ${trip.country} on or around ${date} (within a few days): concerts, festivals, conferences, sports, public holidays. Also search for any travel disruptions: transport strikes, major closures, severe weather warnings, civil unrest. Respond ONLY with JSON, no markdown: {"disruptions":[{"title":"","detail":"one sentence"}],"events":[{"name":"","date":"","type":"concert|festival|sports|conference|holiday|other","venue":"","impact":"one sentence: crowds, road closures, hotel prices, or why it's worth seeing"}]}. Max 6 events. Empty arrays if nothing found.`
      );
      setData(extractJSON<EventsData>(text));
    } catch {
      setError("Live event search isn't available here — use the links below instead.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <div className="card">
        <div className="section-label">Events &amp; disruptions · {trip.city}</div>
        <div className="row">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="btn" onClick={fetchEvents} disabled={loading}>
            {loading ? "Searching…" : "Check"}
          </button>
        </div>
        {loading && (
          <div style={{ marginTop: 10 }}>
            <div className="searching">Scanning local listings and alerts…</div>
            <div className="skeleton" style={{ width: "75%" }} />
            <div className="skeleton" style={{ width: "60%" }} />
          </div>
        )}
        {error && (
          <>
            <div className="error-box">{error}</div>
            <div className="row" style={{ marginTop: 10 }}>
              <a className="ext" href={`https://www.google.com/search?q=${encodeURIComponent(`events in ${trip.city} ${date}`)}`} target="_blank" rel="noreferrer">Google events ↗</a>
              <a className="ext" href={`https://www.eventbrite.com/d/${encodeURIComponent(trip.city.toLowerCase().replace(/\s+/g, "-"))}/events/`} target="_blank" rel="noreferrer">Eventbrite ↗</a>
              <a className="ext" href={`https://en.wikivoyage.org/wiki/${encodeURIComponent(trip.city.replace(/\s+/g, "_"))}`} target="_blank" rel="noreferrer">Wikivoyage ↗</a>
            </div>
          </>
        )}
      </div>

      {data && data.disruptions?.length > 0 && (
        <div className="card alert-card">
          <div className="section-label" style={{ color: "var(--red)" }}>Heads-up</div>
          {data.disruptions.map((d, i) => (
            <div className="list-item" key={i}>
              <div className="item-name">{d.title}</div>
              <div className="item-meta">{d.detail}</div>
            </div>
          ))}
        </div>
      )}

      {data && (
        <div className="card">
          <div className="section-label">What's on</div>
          {data.events?.length ? (
            data.events.map((e, i) => (
              <div className="list-item" key={i}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span className="item-name">{e.name}</span>
                  <span className="status blue">{e.type}</span>
                </div>
                <div className="item-meta mono">{e.date} · {e.venue}</div>
                <div className="item-meta">{e.impact}</div>
              </div>
            ))
          ) : (
            <p className="small">Nothing major found for that date.</p>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------- Nearby (OpenStreetMap, keyless) ----------------
function NearbyTab({ trip }: { trip: Trip }) {
  const [data, setData] = useState<{ eateries: Poi[]; attractions: Poi[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const fetchNearby = async () => {
    setLoading(true);
    setError("");
    try {
      const c = await resolveCoords(trip.city, trip.country);
      setData(await fetchNearbyOSM(c.lat, c.lon));
    } catch (e: any) {
      setError(`Couldn't fetch places (${e?.message || e}). The map service can be busy — try again in a moment.`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <div className="card">
        <div className="section-label">Nearby · {trip.city}</div>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span className="small">Restaurants and sights around the city centre, from OpenStreetMap. Tap any place to open it in Maps.</span>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn" onClick={fetchNearby} disabled={loading}>
            {loading ? "Searching…" : data ? "Refresh" : "Find places"}
          </button>
          <a className="btn ghost sm" href={gmaps(`things to do in ${trip.city}`)} target="_blank" rel="noreferrer">Open area in Maps ↗</a>
        </div>
        {loading && (
          <div style={{ marginTop: 10 }}>
            <div className="searching">Querying OpenStreetMap…</div>
            <div className="skeleton" style={{ width: "70%" }} />
            <div className="skeleton" style={{ width: "55%" }} />
          </div>
        )}
        {error && <div className="error-box">{error}</div>}
      </div>

      {data && (
        <>
          <div className="card">
            <div className="section-label">Eat</div>
            {data.eateries.length === 0 && <p className="small">No tagged restaurants found near the centre — try the Maps link above.</p>}
            {data.eateries.map((e, i) => (
              <a key={i} className="list-item poi" href={gmaps(`${e.name} ${trip.city}`)} target="_blank" rel="noreferrer">
                <span className="item-name">{e.name}</span>
                <div className="item-meta">{e.sub} · open in Maps ↗</div>
              </a>
            ))}
          </div>
          <div className="card">
            <div className="section-label">See</div>
            {data.attractions.length === 0 && <p className="small">No tagged attractions found near the centre — try the Maps link above.</p>}
            {data.attractions.map((a, i) => (
              <a key={i} className="list-item poi" href={gmaps(`${a.name} ${trip.city}`)} target="_blank" rel="noreferrer">
                <span className="item-name">{a.name}</span>
                <div className="item-meta">{a.sub} · open in Maps ↗</div>
              </a>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------- Currency ----------------
function CurrencyTab({ trip }: { trip: Trip }) {
  const [from, setFrom] = useState(trip.currency || "USD");
  const [to, setTo] = useState("SGD");
  const [amount, setAmount] = useState("100");
  const [cache, setCache] = useState<RateCache | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setFrom(trip.currency || "USD");
    loadData<RateCache>("rate").then((r) => r && setCache(r));
  }, [trip]);

  const fetchRate = async () => {
    const f = from.trim().toUpperCase();
    const t = to.trim().toUpperCase();
    if (!f || !t) return;
    setLoading(true);
    setError("");
    try {
      const rate = await fetchRateER(f, t);
      const rc: RateCache = { from: f, to: t, rate, asOf: new Date().toLocaleString() };
      setCache(rc);
      saveData("rate", rc);
    } catch (e: any) {
      setError(`Couldn't fetch the rate (${e?.message || e}). Check the currency codes and try again.`);
    } finally {
      setLoading(false);
    }
  };

  const amt = parseFloat(amount) || 0;
  const usable = cache && cache.from === from.trim().toUpperCase() && cache.to === to.trim().toUpperCase();
  const converted = usable ? amt * cache!.rate : null;

  return (
    <div className="card">
      <div className="section-label">Currency converter</div>
      <div className="row">
        <input style={{ width: 90 }} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From currency" />
        <span className="mono">→</span>
        <input style={{ width: 90 }} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To currency" />
        <button className="btn" onClick={fetchRate} disabled={loading}>
          {loading ? "Fetching…" : "Get rate"}
        </button>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <input
          style={{ flex: 1 }}
          type="number"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-label="Amount"
        />
        <div className="row">
          {[10, 50, 100, 500].map((v) => (
            <button key={v} className="btn ghost sm" onClick={() => setAmount(String(v))}>{v}</button>
          ))}
        </div>
      </div>

      {usable && (
        <>
          <div className="rate-display">
            {amt.toLocaleString()} {cache!.from} = {converted!.toLocaleString(undefined, { maximumFractionDigits: 2 })} {cache!.to}
          </div>
          <div className="small mono">1 {cache!.from} = {cache!.rate} {cache!.to} · as of {cache!.asOf}</div>
          <p className="note">Rate is cached — the calculator works offline until you refresh it. Indicative mid-market rate; your card or money changer will differ slightly.</p>
        </>
      )}
      {!usable && !loading && <p className="note">Tap "Get rate" to pull the live rate, then the calculator runs instantly on it.</p>}
      {error && <div className="error-box">{error}</div>}
    </div>
  );
}

// ---------------- Daily Brief ----------------
function BriefTab({ trip, flights }: { trip: Trip; flights: Flight[] }) {
  const today = new Date().toISOString().slice(0, 10);
  const cacheKey = `brief-${keyify(trip.city)}-${today}`;
  const [data, setData] = useState<BriefData | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setData(null);
    loadData<BriefData>(cacheKey).then((d) => d && setData(d));
  }, [cacheKey]);

  const generate = async () => {
    setLoading(true);
    // Weather: always from Open-Meteo (works anywhere)
    let weather = "Weather unavailable right now.";
    try {
      const c = await resolveCoords(trip.city, trip.country);
      const w = await fetchOpenMeteo(c.lat, c.lon);
      weather = `${Math.round(w.temp)}°C, ${wmoText(w.code).toLowerCase()} (feels ${Math.round(w.feels)}°). Rain chance today ${w.rainToday}%${w.rainToday >= 50 ? " — carry an umbrella" : ""}.`;
    } catch { /* keep fallback line */ }

    // Events, disruptions, tip: needs AI — only works inside Claude
    let happening: BriefData["happening"] = [];
    let disruptions: BriefData["disruptions"] = [];
    let tip = "";
    let aiOk = true;
    try {
      const text = await askClaude(
        `Search for what's happening in ${trip.city}, ${trip.country} today (${today}): notable events, plus any transport strikes/closures/warnings. Respond ONLY with JSON, no markdown: {"disruptions":[{"title":"","detail":"one sentence"}],"happening":[{"name":"","detail":"one sentence"}],"tip":"one practical local tip for today"}. Max 3 happening items; empty arrays if none.`
      );
      const p = extractJSON<{ disruptions: BriefData["disruptions"]; happening: BriefData["happening"]; tip: string }>(text);
      happening = p.happening || [];
      disruptions = p.disruptions || [];
      tip = p.tip || "";
    } catch {
      aiOk = false;
    }

    const brief: BriefData = { weather, happening, disruptions, tip, aiOk, generatedAt: new Date().toLocaleTimeString() };
    setData(brief);
    saveData(cacheKey, brief);
    setLoading(false);
  };

  const todaysFlights = flights.filter((f) => f.date === today);

  return (
    <div>
      <div className="card">
        <div className="section-label">Daily brief · {trip.city} · {today}</div>
        <p className="small" style={{ margin: "0 0 10px" }}>
          One tap: today's weather, what's on, and anything disruptive — so you don't check four tabs over breakfast.
        </p>
        <button className="btn" onClick={generate} disabled={loading}>
          {loading ? "Compiling…" : data ? "Refresh brief" : "Generate today's brief"}
        </button>
        {loading && (
          <div style={{ marginTop: 10 }}>
            <div className="searching">Compiling weather and local intel…</div>
            <div className="skeleton" style={{ width: "75%" }} />
            <div className="skeleton" style={{ width: "60%" }} />
          </div>
        )}
      </div>

      {todaysFlights.length > 0 && (
        <div className="card">
          <div className="section-label">Your flights today</div>
          {todaysFlights.map((f) => (
            <div className="list-item" key={f.id}>
              <span className="mono" style={{ fontWeight: 600 }}>{f.flightNo}</span>
              {f.data ? (
                <span className="small" style={{ marginLeft: 10 }}>
                  {f.data.dep_code} {f.data.dep_time} → {f.data.arr_code} {f.data.arr_time} · {f.data.status}
                </span>
              ) : (
                <a className="ext" style={{ marginLeft: 10 }} href={flightLinks(f.flightNo).fr24} target="_blank" rel="noreferrer">check on FR24 ↗</a>
              )}
            </div>
          ))}
        </div>
      )}

      {data && !loading && (
        <>
          <div className="card">
            <div className="section-label">Weather</div>
            <p style={{ margin: 0 }}>{data.weather}</p>
          </div>
          {data.disruptions?.length > 0 && (
            <div className="card alert-card">
              <div className="section-label">Heads-up</div>
              {data.disruptions.map((d, i) => (
                <div className="list-item" key={i}>
                  <div className="item-name">{d.title}</div>
                  <div className="item-meta">{d.detail}</div>
                </div>
              ))}
            </div>
          )}
          {data.aiOk ? (
            <>
              <div className="card">
                <div className="section-label">Happening today</div>
                {data.happening?.length ? (
                  data.happening.map((h, i) => (
                    <div className="list-item" key={i}>
                      <div className="item-name">{h.name}</div>
                      <div className="item-meta">{h.detail}</div>
                    </div>
                  ))
                ) : (
                  <p className="small">Quiet day — nothing major on.</p>
                )}
              </div>
              {data.tip && (
                <div className="card">
                  <div className="section-label">Tip of the day</div>
                  <p style={{ margin: 0 }}>💡 {data.tip}</p>
                </div>
              )}
            </>
          ) : (
            <div className="card">
              <div className="section-label">What's on</div>
              <p className="small" style={{ marginTop: 0 }}>Live event lookup needs the Claude app — when hosted, check these instead:</p>
              <div className="row">
                <a className="ext" href={`https://www.google.com/search?q=${encodeURIComponent(`events in ${trip.city} today`)}`} target="_blank" rel="noreferrer">Google events ↗</a>
                <a className="ext" href={`https://en.wikivoyage.org/wiki/${encodeURIComponent(trip.city.replace(/\s+/g, "_"))}`} target="_blank" rel="noreferrer">Wikivoyage ↗</a>
              </div>
            </div>
          )}
          <p className="note" style={{ padding: "0 4px" }}>Generated {data.generatedAt} · cached for today</p>
        </>
      )}
    </div>
  );
}

// ---------------- Local survival kit ----------------
function LocalTab({ trip }: { trip: Trip }) {
  const essKey = `local-${keyify(trip.city)}`;
  const phrKey = `phrases-${keyify(trip.city)}`;
  const [ess, setEss] = useState<EssentialsData | null>(null);
  const [phr, setPhr] = useState<PhrasebookData | null>(null);
  const [loadingEss, setLoadingEss] = useState(false);
  const [loadingPhr, setLoadingPhr] = useState(false);
  const [errEss, setErrEss] = useState("");
  const [errPhr, setErrPhr] = useState("");

  const emergency = getEmergency(trip.country);
  const wikivoyage = `https://en.wikivoyage.org/wiki/${encodeURIComponent(trip.city.replace(/\s+/g, "_"))}`;

  useEffect(() => {
    setEss(null);
    setPhr(null);
    setErrEss("");
    setErrPhr("");
    loadData<EssentialsData>(essKey).then((d) => d && setEss(d));
    loadData<PhrasebookData>(phrKey).then((d) => d && setPhr(d));
  }, [essKey, phrKey]);

  const fetchEssentials = async () => {
    setLoadingEss(true);
    setErrEss("");
    try {
      const text = await askClaude(
        `Search for tipping norms and etiquette for travelers in ${trip.country} (city: ${trip.city}). Respond ONLY with JSON, no markdown: {"tipping":[{"context":"Restaurants","norm":"short norm"},{"context":"Taxis","norm":""},{"context":"Hotels","norm":""}],"etiquette":["4 short do/don't items"]}`
      );
      const p = extractJSON<{ tipping: EssentialsData["tipping"]; etiquette: string[] }>(text);
      const parsed: EssentialsData = { emergency: { police: "", ambulance: "", fire: "", note: "" }, tipping: p.tipping, etiquette: p.etiquette };
      setEss(parsed);
      saveData(essKey, parsed);
    } catch {
      setErrEss("Tipping and etiquette lookup needs the Claude app — the Wikivoyage guide below covers it well.");
    } finally {
      setLoadingEss(false);
    }
  };

  const fetchPhrases = async () => {
    setLoadingPhr(true);
    setErrPhr("");
    try {
      const text = await askClaude(
        `Give me the 8 most useful traveler phrases in the main local language of ${trip.city}, ${trip.country}: hello, thank you, excuse me, how much, where is the toilet, the bill please, I don't understand, help. Respond ONLY with JSON, no markdown: {"language":"language name","note":"one sentence on how widely English is understood there","phrases":[{"en":"English","local":"native script","say":"simple phonetic pronunciation"}]}. If the local language is English, return an empty phrases array and explain in note.`,
        false
      );
      const parsed = extractJSON<PhrasebookData>(text);
      setPhr(parsed);
      saveData(phrKey, parsed);
    } catch {
      setErrPhr("The phrasebook needs the Claude app — the Wikivoyage guide below has a phrase section for most destinations.");
    } finally {
      setLoadingPhr(false);
    }
  };

  return (
    <div>
      <div className="card alert-card">
        <div className="section-label">Emergency · {trip.country}</div>
        <dl className="kv">
          <dt>Police</dt><dd>{emergency.police}</dd>
          <dt>Ambulance</dt><dd>{emergency.ambulance}</dd>
          <dt>Fire</dt><dd>{emergency.fire}</dd>
        </dl>
        {emergency.note && <p className="note">{emergency.note}</p>}
        <p className="note">Built-in data — works fully offline.</p>
      </div>

      <div className="card">
        <div className="section-label">Local norms &amp; phrases</div>
        <div className="row">
          <button className="btn" onClick={fetchEssentials} disabled={loadingEss}>
            {loadingEss ? "Fetching…" : "Tipping & etiquette"}
          </button>
          <button className="btn ghost" onClick={fetchPhrases} disabled={loadingPhr}>
            {loadingPhr ? "Building…" : "Phrasebook"}
          </button>
          <a className="ext" href={wikivoyage} target="_blank" rel="noreferrer">Wikivoyage guide ↗</a>
        </div>
        {(loadingEss || loadingPhr) && (
          <div style={{ marginTop: 10 }}>
            <div className="searching">{loadingEss ? "Pulling local norms…" : "Building phrasebook…"}</div>
            <div className="skeleton" style={{ width: "65%" }} />
          </div>
        )}
        {errEss && <div className="error-box">{errEss}</div>}
        {errPhr && <div className="error-box">{errPhr}</div>}
      </div>

      {ess && ess.tipping?.length > 0 && (
        <>
          <div className="card">
            <div className="section-label">Tipping</div>
            {ess.tipping.map((t, i) => (
              <div className="list-item" key={i}>
                <span className="item-name">{t.context}</span>
                <div className="item-meta">{t.norm}</div>
              </div>
            ))}
          </div>
          <div className="card">
            <div className="section-label">Etiquette</div>
            {ess.etiquette?.map((e, i) => (
              <div className="list-item" key={i}>
                <div className="item-meta" style={{ color: "var(--text)" }}>· {e}</div>
              </div>
            ))}
          </div>
        </>
      )}

      {phr && (
        <div className="card">
          <div className="section-label">Phrasebook · {phr.language}</div>
          {phr.note && <p className="small" style={{ marginTop: 0 }}>{phr.note}</p>}
          {phr.phrases?.map((p, i) => (
            <div className="list-item" key={i}>
              <div className="item-name">{p.en}</div>
              <div style={{ fontSize: 16, margin: "2px 0" }}>{p.local}</div>
              <div className="item-meta mono">🗣 {p.say}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- App ----------------
export default function App() {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [flights, setFlights] = useState<Flight[]>([]);
  const [tab, setTab] = useState<Tab>("Brief");
  const [loaded, setLoaded] = useState(false);
  const [editTrip, setEditTrip] = useState(false);
  const homeTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    (async () => {
      const t = await loadData<Trip>("trip");
      const f = await loadData<Flight[]>("flights");
      if (t) setTrip(t);
      if (f) setFlights(f);
      setLoaded(true);
    })();
  }, []);

  const onSetTrip = (t: Trip) => {
    setTrip(t);
    saveData("trip", t);
  };

  return (
    <div>
      <header className="hero">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <div className="wordmark">Waypoint ✈</div>
            <h1>{trip ? trip.city : "Where to?"}</h1>
            <div className="hero-sub">{trip ? trip.country : "Set your city to get started"}</div>
          </div>
          {trip && (
            <button className="btn ghost sm" onClick={() => setEditTrip(!editTrip)}>
              {editTrip ? "Cancel" : "Change"}
            </button>
          )}
        </div>
        <div className="chips">
          <Clock label="Home" tz={homeTz} />
          {trip && trip.tz !== homeTz && <Clock label="Local" tz={trip.tz} />}
        </div>
      </header>

      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={`tab ${tab === t ? "active" : ""}`}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </nav>

      <main className="page">
        {loaded && (!trip || editTrip) && (
          <TripSetup
            onSet={(t) => {
              onSetTrip(t);
              setEditTrip(false);
            }}
            current={trip}
          />
        )}

        {tab === "Brief" && (trip ? <BriefTab trip={trip} flights={flights} /> : <NeedCity />)}
        {tab === "Flights" && <FlightsTab flights={flights} setFlights={setFlights} />}
        {tab === "Weather" && (trip ? <WeatherTab trip={trip} /> : <NeedCity />)}
        {tab === "Events" && (trip ? <EventsTab trip={trip} /> : <NeedCity />)}
        {tab === "Nearby" && (trip ? <NearbyTab trip={trip} /> : <NeedCity />)}
        {tab === "Currency" && (trip ? <CurrencyTab trip={trip} /> : <NeedCity />)}
        {tab === "Local" && (trip ? <LocalTab trip={trip} /> : <NeedCity />)}
      </main>
    </div>
  );
}

function NeedCity() {
  return <div className="card small">Set your city above first — this tab needs to know where you are.</div>;
}
