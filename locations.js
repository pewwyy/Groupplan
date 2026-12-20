// Destination lookup only. It never invents coordinates or queries private member locations.
const { AREA_COORDS } = require('./planner');
const HAWKER_SOURCE = 'https://data.gov.sg/datasets/d_4a086da0a5553be1d89383cd90d07ecd/view';
const POLL =
  'https://api-open.data.gov.sg/v1/public/api/datasets/d_4a086da0a5553be1d89383cd90d07ecd/poll-download';
const DAYS = 86400000;
const normal = (v) =>
  String(v || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const areaNormal = (v) =>
  normal(v)
    .replace(/\b(mrt|station|interchange)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const stop = new Set([
  'the',
  'at',
  'and',
  'a',
  'an',
  'singapore',
  'centre',
  'center',
  'market',
  'markets',
  'food',
  'hawker',
  'complex',
  'outdoor',
  'gardens',
  'meal',
  'visit',
  'walk',
  'stroll',
  'session',
  'along',
]);
const tokens = (s) =>
  normal(s)
    .split(' ')
    .filter((w) => w && !stop.has(w));
function validPoint(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 1.15 &&
    lat <= 1.5 &&
    lng >= 103.55 &&
    lng <= 104.15
  );
}
function parseCatalogue(data) {
  if (!data || !Array.isArray(data.features)) return [];
  return data.features
    .flatMap((f) => {
      const coords = f.geometry?.coordinates,
        p = f.properties || {};
      if (
        f.geometry?.type !== 'Point' ||
        !Array.isArray(coords) ||
        !validPoint(coords[1], coords[0])
      )
        return [];
      if (p.STATUS && p.STATUS !== 'Existing') return [];
      const names = [p.NAME, p.ADDRESSBUILDINGNAME].filter(
        (x) => typeof x === 'string' && x.trim()
      );
      if (!names.length) return [];
      return [
        {
          names,
          lat: coords[1],
          lng: coords[0],
          address: String(p.ADDRESS_MYENV || '').slice(0, 200),
          sourceUrl: HAWKER_SOURCE,
        },
      ];
    })
    .slice(0, 400);
}
function matchPlace(name, records) {
  const query = normal(name),
    q = tokens(name);
  if (!q.length) return null;
  const matches = records
    .flatMap((record) => {
      const names = record.names || [record.name];
      let score = 0;
      for (const n of names) {
        if (!n) continue;
        const target = normal(n),
          t = tokens(n);
        if (query === target) score = Math.max(score, 100);
        else if (
          q.every((w) => t.includes(w)) &&
          t.every((w) => q.includes(w)) &&
          (q.length > 1 || q[0].length >= 4)
        )
          score = Math.max(score, 90);
        else if (q.length >= 2 && q.every((w) => t.includes(w))) score = Math.max(score, 75);
      }
      return score ? [{ record, score }] : [];
    })
    .sort((a, b) => b.score - a.score);
  if (!matches.length) return null;
  // Do not silently choose a branch when equally strong matches have different coordinates.
  if (
    matches
      .slice(1)
      .some(
        (m) =>
          m.score === matches[0].score &&
          (Math.abs(m.record.lat - matches[0].record.lat) > 0.001 ||
            Math.abs(m.record.lng - matches[0].record.lng) > 0.001)
      )
  )
    return null;
  return matches[0].record;
}
async function getJson(url, fetchImpl, headers = {}) {
  const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Error('Location provider unavailable');
  return r.json();
}
function createLocationResolver({
  fetchImpl = fetch,
  now = () => Date.now(),
  oneMapToken = process.env.ONEMAP_TOKEN || '',
} = {}) {
  let pending = null,
    failedUntil = 0;
  const oneCache = new Map();
  async function catalogue(state) {
    const old = state.locationCatalogue;
    if (old && Array.isArray(old.records) && now() - old.updatedAt < 7 * DAYS) return old.records;
    if (now() < failedUntil) return Array.isArray(old?.records) ? old.records : [];
    if (pending) return pending;
    pending = (async () => {
      try {
        const meta = await getJson(POLL, fetchImpl);
        const download = meta?.data?.url;
        if (meta.code !== 0 || typeof download !== 'string') throw Error('No dataset download');
        const u = new URL(download);
        // A signed dataset asset comes from the fixed official endpoint, not user input.
        if (
          u.protocol !== 'https:' ||
          u.username ||
          u.password ||
          !(
            /(^|\.)data\.gov\.sg$/.test(u.hostname) ||
            /(^|\.)amazonaws\.com$/.test(u.hostname) ||
            /(^|\.)cloudfront\.net$/.test(u.hostname)
          )
        )
          throw Error('Unexpected download host');
        const records = parseCatalogue(await getJson(u.href, fetchImpl));
        if (!records.length) throw Error('Empty location dataset');
        state.locationCatalogue = { updatedAt: now(), records };
        return records;
      } catch {
        failedUntil = now() + 10 * 60000;
        return Array.isArray(old?.records) ? old.records : [];
      } finally {
        pending = null;
      }
    })();
    return pending;
  }
  async function lookupOneMap(name) {
    if (!oneMapToken) return null;
    const key = normal(name),
      cached = oneCache.get(key);
    if (cached && cached.expires > now()) return cached.value;
    let value = null;
    try {
      const u = new URL('https://www.onemap.gov.sg/api/common/elastic/search');
      u.search = new URLSearchParams({
        searchVal: name,
        returnGeom: 'Y',
        getAddrDetails: 'Y',
        pageNum: '1',
      });
      const data = await getJson(u.href, fetchImpl, { Authorization: oneMapToken });
      const records = (Array.isArray(data.results) ? data.results : [])
        .map((r) => ({
          names: [r.BUILDING, r.SEARCHVAL].filter((x) => x && x !== 'NIL'),
          lat: Number(r.LATITUDE),
          lng: Number(r.LONGITUDE),
          address: String(r.ADDRESS || '').slice(0, 200),
          sourceUrl: 'https://www.onemap.gov.sg/',
        }))
        .filter((r) => validPoint(r.lat, r.lng));
      value = matchPlace(name, records);
    } catch {}
    if (oneCache.size > 300) oneCache.delete(oneCache.keys().next().value);
    oneCache.set(key, { value, expires: now() + (value ? 7 * DAYS : 10 * 60000) });
    return value;
  }
  async function enrich(activities, { state = {}, references = [] } = {}) {
    const records = await catalogue(state);
    const areaGroups = {};
    for (const a of references)
      if (validPoint(a.lat, a.lng)) {
        (areaGroups[a.area] ||= []).push([a.lat, a.lng]);
      }
    const areas = { ...AREA_COORDS };
    for (const [name, points] of Object.entries(areaGroups))
      if (!areas[name])
        areas[name] = [
          points.reduce((s, p) => s + p[0], 0) / points.length,
          points.reduce((s, p) => s + p[1], 0) / points.length,
        ];
    let requests = 0;
    const out = [];
    for (const input of activities) {
      const a = structuredClone(input);
      let hit = matchPlace(a.name, records),
        kind = hit ? 'government venue point' : null;
      if (!hit && oneMapToken && requests < 5) {
        requests++;
        hit = await lookupOneMap(a.name);
        if (hit) kind = 'OneMap venue point';
      }
      if (hit) {
        a.lat = hit.lat;
        a.lng = hit.lng;
        a.address = hit.address;
        a.locationSourceUrl = hit.sourceUrl;
        a.locationBasis = kind;
        a.locationLabel = hit.names[0];
      } else if (!validPoint(a.lat, a.lng)) {
        const match = Object.keys(areas).find((n) => areaNormal(n) === areaNormal(a.area));
        if (match) {
          [a.lat, a.lng] = areas[match];
          a.locationBasis = 'approximate area centre';
          a.locationLabel = match;
        }
      } else a.locationBasis ||= a.discovered ? 'approximate area centre' : 'sample location point';
      if (validPoint(a.lat, a.lng)) {
        a.warnings = (a.warnings || []).filter(
          (w) => !/travel|coordinates|location could|location was/i.test(w)
        );
        a.warnings.push(
          'Travel is a rough distance-based estimate, not a live bus/MRT route. Starting point is the selected area centre. Check directions before going.'
        );
      }
      out.push(a);
    }
    return {
      activities: out,
      note: records.length
        ? `Destination matching includes ${records.length} government hawker-centre locations. Travel times remain distance-based estimates.`
        : 'Government location lookup was unavailable. Existing area/sample points are used where possible; unresolved locations remain unknown.',
    };
  }
  return { enrich };
}
module.exports = { createLocationResolver, parseCatalogue, matchPlace, validPoint, HAWKER_SOURCE };
