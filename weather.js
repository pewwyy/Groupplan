// Weather from Open-Meteo (free, no API key): https://open-meteo.com/en/docs
// Advisory only. It never removes or re-ranks options. Failures return a short "unavailable" note.
const LAT = 1.3521,
  LNG = 103.8198; // central Singapore
const TTL = 30 * 60 * 1000,
  FAIL_TTL = 5 * 60 * 1000,
  MAX_DAYS_AHEAD = 15;
const cache = new Map(),
  inflight = new Map();
const SOURCE_URL = 'https://open-meteo.com/';

const WMO = [
  [0, 'Clear'],
  [1, 'Mainly clear'],
  [2, 'Partly cloudy'],
  [3, 'Overcast'],
  [45, 'Fog'],
  [48, 'Fog'],
  [51, 'Light drizzle'],
  [53, 'Drizzle'],
  [55, 'Heavy drizzle'],
  [61, 'Light rain'],
  [63, 'Rain'],
  [65, 'Heavy rain'],
  [80, 'Rain showers'],
  [81, 'Rain showers'],
  [82, 'Heavy showers'],
  [95, 'Thunderstorms'],
  [96, 'Thunderstorms'],
  [99, 'Thunderstorms'],
];
function wmoLabel(code) {
  let out = 'Mixed conditions';
  for (const [c, l] of WMO) if (code >= c) out = l;
  return out;
}

const sgToday = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
const dayDiff = (a, b) =>
  Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);

async function loadDay(date, fetchImpl, now) {
  const key = date,
    hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const work = (async () => {
    let value = null;
    try {
      const u = new URL('https://api.open-meteo.com/v1/forecast');
      u.search = new URLSearchParams({
        latitude: LAT,
        longitude: LNG,
        hourly: 'temperature_2m,precipitation_probability,weather_code',
        timezone: 'Asia/Singapore',
        start_date: date,
        end_date: date,
      });
      const r = await fetchImpl(u.href, { signal: AbortSignal.timeout(5000) });
      if (r.ok) {
        const h = (await r.json()).hourly;
        if (h && Array.isArray(h.time) && h.time.length && Array.isArray(h.temperature_2m))
          value = h;
      }
    } catch {
      value = null;
    }
    cache.set(key, { value, expires: now + (value ? TTL : FAIL_TTL) });
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    return value;
  })();
  inflight.set(key, work);
  try {
    return await work;
  } finally {
    inflight.delete(key);
  }
}

const OUTDOOR =
  /park|garden|trail|hike|walk|beach|cycl|kayak|canoe|running|jog|treetop|ridges|waterfront|outdoor/i;
function isOutdoor(activity) {
  if (
    /jewel|canopy park|indoor|\bmall\b|conservatory|aquarium|museum|gallery|climbing|swim|badminton|ice skating|karaoke|escape room|arcade|laser tag|bowling/i.test(
      activity.name || ''
    )
  )
    return false;
  return activity.category === 'outdoors' || OUTDOOR.test(activity.name || '');
}

function summarise(h, date, startHour, durationMin, activity) {
  const hours = Math.max(1, Math.ceil((durationMin || 60) / 60));
  const idx = [];
  for (let i = 0; i < hours; i++) {
    const k = h.time.indexOf(`${date}T${String(startHour + i).padStart(2, '0')}:00`);
    if (k >= 0) idx.push(k);
  }
  if (!idx.length)
    return {
      available: false,
      reason: 'Forecast does not cover this time.',
      source: 'Open-Meteo',
      sourceUrl: SOURCE_URL,
    };
  const temps = idx.map((i) => h.temperature_2m[i]).filter(Number.isFinite);
  const rain = idx.map((i) => (h.precipitation_probability || [])[i]).filter(Number.isFinite);
  const codes = idx.map((i) => (h.weather_code || [])[i]).filter(Number.isFinite);
  const rainChance = rain.length ? Math.max(...rain) : null;
  const tMin = temps.length ? Math.round(Math.min(...temps)) : null,
    tMax = temps.length ? Math.round(Math.max(...temps)) : null;
  const worst = codes.length ? Math.max(...codes) : null;
  const parts = [];
  if (worst !== null) parts.push(wmoLabel(worst));
  if (tMin !== null) parts.push(tMin === tMax ? `${tMin} °C` : `${tMin}–${tMax} °C`);
  if (rainChance !== null) parts.push(`up to ${rainChance}% chance of rain`);
  const outdoor = isOutdoor(activity || {});
  let advisory = null;
  if (
    outdoor &&
    ((rainChance !== null && rainChance >= 60) ||
      (worst !== null && (worst >= 80 || (worst >= 51 && worst <= 67))))
  )
    advisory = 'Rain is likely during this outdoor activity. Have an indoor backup.';
  else if (outdoor && tMax !== null && tMax >= 33)
    advisory = 'It may be hot. Bring water and shade.';
  else if (!outdoor && worst !== null && worst >= 95)
    advisory = 'Thunderstorms are forecast, which may affect travel.';
  return {
    available: true,
    summary: parts.join(', '),
    rainChance,
    tempMin: tMin,
    tempMax: tMax,
    advisory,
    outdoor,
    source: 'Open-Meteo',
    sourceUrl: SOURCE_URL,
  };
}

// Weather for one planned activity slot. Always resolves; never throws.
async function weatherFor(
  { date, startHour, durationMin, activity },
  { fetchImpl = fetch, now = Date.now() } = {}
) {
  if (process.env.WEATHER === 'off') return null;
  const ahead = dayDiff(date, sgToday(now));
  if (ahead < 0) return null;
  if (ahead > MAX_DAYS_AHEAD)
    return {
      available: false,
      reason:
        'Open-Meteo forecasts only reach about 16 days ahead. Check the weather closer to the date.',
      source: 'Open-Meteo',
      sourceUrl: SOURCE_URL,
    };
  const h = await loadDay(date, fetchImpl, now);
  if (!h)
    return {
      available: false,
      reason: 'Weather forecast could not be loaded right now.',
      source: 'Open-Meteo',
      sourceUrl: SOURCE_URL,
    };
  return summarise(h, date, startHour, durationMin, activity);
}

function clearCache() {
  cache.clear();
}
module.exports = { weatherFor, summarise, isOutdoor, wmoLabel, sgToday, clearCache, SOURCE_URL };
