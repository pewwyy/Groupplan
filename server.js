require('./config');
// GroupPlan server. Zero dependencies: run `node server.js` (Node 22+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AREA_COORDS, travelMinutes } = require('./planner');
const { generateOptions } = require('./hourly-planner');
const { discoverActivities, settings, DiscoveryError } = require('./discovery');
const { createStorage, StorageError } = require('./storage');
const generating = new Set();
const lastAttempt = new Map();

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ACTIVITIES = JSON.parse(fs.readFileSync(path.join(__dirname, 'activities.json'), 'utf8'));
const ACTIVITY_BY_ID = Object.fromEntries(ACTIVITIES.map((a) => [a.id, a]));

const CATEGORIES = ['food', 'outdoors', 'games', 'arts', 'sports'];
const SLOTS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0') + ':00');
const TRAVEL_LIMITS = [0, 15, 30, 45, 60]; // 0 = any
const MAX_MEMBERS = 12;
const MAX_WINDOWS = 168;   // up to 7 dates x 24 hours
const MAX_DATES = 7;
const SLOT_START = Object.fromEntries(SLOTS.map(s => [s, s]));
Object.assign(SLOT_START, { Morning: '10:00', Afternoon: '14:00', Evening: '18:30' });

// Persistence: server-only Supabase in hosting; local JSON when running without database variables.
const storage = createStorage();
let db;
const save = () => storage.save(db);

// ---------- helpers ----------
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!db.outings[c]) return c;
  }
}
const newId = () => crypto.randomBytes(12).toString('hex');
const cleanText = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20000) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function getOuting(code) {
  const o = db.outings[String(code).toUpperCase()];
  if (!o) throw new HttpError(404, 'Outing not found. Check the code and try again.');
  return o;
}

function getMember(outing, memberId) {
  const m = outing.members.find((x) => x.id === memberId);
  if (!m) throw new HttpError(403, 'Join this outing first.');
  return m;
}

function requireOrganiser(outing, memberId) {
  const m = getMember(outing, memberId);
  if (!m.isOrganiser) throw new HttpError(403, 'Only the organiser can do that.');
  return m;
}

// Planning state. status: 'collecting' -> 'voting' -> 'confirmed'
function resetPlanning(outing, notice) {
  outing.status = 'collecting';
  outing.round = 1;
  outing.options = [];
  outing.votes = {};
  outing.confirmed = null;
  outing.lastResult = null;
  outing.discovery = null;
  outing.notice = notice || null;
}

// Run the planner and move the outing to voting (or record why nothing fits).
function tryGenerate(outing, activities = ACTIVITIES) {
  const r = generateOptions(outing, activities);
  outing.notice = null;
  if (!r.ok) {
    outing.lastResult = { message: r.message, detail: r.detail || null, dominant: r.dominant };
    outing.options = [];
    outing.status = 'collecting';
    return false;
  }
  outing.lastResult = null;
  outing.options = r.options.map(o => ({...o, activity: activities.find(a => a.id === o.activityId)}));
  outing.status = 'voting';
  outing.round = 1;
  outing.votes = {};
  return true;
}

// What a viewer is allowed to see. Other members' preferences and votes are never sent.
function viewFor(outing, memberId) {
  const me = memberId && outing.members.find((m) => m.id === memberId);
  const confirmed = outing.status === 'confirmed';
  const options = outing.options.map((o) => {
    const a = o.activity || ACTIVITY_BY_ID[o.activityId];
    return {
      id: o.id,
      name: a.name,
      category: a.category,
      area: a.area,
      mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.name + ' Singapore')}`,
      window: outing.windows.find((w) => w.id === o.windowId),
      startTime: SLOT_START[(outing.windows.find((w) => w.id === o.windowId) || {}).slot],
      durationMin: a.durationMin,
      cost: a.cost,
      costFloor: a.costFloor ?? null,
      costEstimated: true,
      discovered: !!a.discovered,
      tentative: !!o.tentative || !!a.discovered,
      unverifiedChecks: o.unverifiedChecks || [],
      sourceUrl: a.sourceUrl || null,
      sourceTitle: a.sourceTitle || null,
      sourceExcerpt: a.sourceExcerpt || null,
      priceQuote: a.priceQuote || null,
      warnings: a.warnings || ['Sample prices, location and opening hours need checking.'],
      aiReason: a.aiReason || null,
      travelMin: me && me.preferences ? travelMinutes(me.preferences.startArea, a) : null,
      explanation: o.explanation,
      fairness: o.fairness,
      votes: confirmed ? (outing.confirmed.counts[o.id] || 0) : undefined,
    };
  });
  return {
    code: outing.code,
    name: outing.name,
    area: outing.area,
    windows: outing.windows,
    timeZone: 'Asia/Singapore',
    discovery: me ? (outing.discovery || null) : null,
    services: me ? settings() : null,
    generating: generating.has(outing.code),
    groupAvailability: me ? {
      total: outing.members.length,
      responded: outing.members.filter(m => !!m.preferences).length,
      counts: Object.fromEntries(outing.windows.map(w => [w.id,
        outing.members.filter(m => m.preferences && m.preferences.availability.includes(w.id)).length])),
    } : null,
    status: outing.status,
    round: outing.round,
    notice: outing.notice,
    lastResult: outing.lastResult,
    slotRequests: outing.slotRequests || [],
    options,
    confirmed: confirmed
      ? { optionId: outing.confirmed.optionId, note: outing.confirmed.note }
      : null,
    members: outing.members.map((m) => ({
      name: m.name,
      isOrganiser: m.isOrganiser,
      submitted: !!m.preferences,
      voted: !!outing.votes[m.id],
    })),
    you: me
      ? {
          name: me.name,
          isOrganiser: me.isOrganiser,
          preferences: me.preferences || null,
          vote: outing.votes[me.id] || null,
          requestedSlots: (outing.slotRequests || []).includes(me.name),
        }
      : null,
  };
}

function validDate(date) {
  const d = new Date(date + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

function validateWindow(w) {
  const date = cleanText(w && w.date, 10);
  const slot = cleanText(w && w.slot, 20);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !validDate(date) || !SLOTS.includes(slot)) {
    throw new HttpError(400, 'Each time window needs a date and an hourly start time.');
  }
  return { date, slot };
}

// The organiser picks dates and times of day; every date x time-of-day pair becomes a cell
// of the when2meet-style availability grid.
function buildWindows(dates, slots) {
  if (!Array.isArray(dates) || dates.length < 1 || dates.length > MAX_DATES) {
    throw new HttpError(400, `Pick between 1 and ${MAX_DATES} possible dates.`);
  }
  const cleanDates = [...new Set(dates.map((d) => cleanText(d, 10)))];
  for (const d of cleanDates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !validDate(d)) throw new HttpError(400, 'Each date must be a valid date.');
  }
  const wantSlots = SLOTS.filter((x) => Array.isArray(slots) && slots.includes(x));
  if (!wantSlots.length) throw new HttpError(400, 'Offer at least one hourly block.');
  cleanDates.sort();
  const windows = [];
  for (const date of cleanDates) for (const slot of wantSlots) windows.push({ id: 'w' + (windows.length + 1), date, slot });
  return windows;
}

function validatePreferences(outing, p) {
  p = p || {};
  const budget = Number(p.budget);
  if (!Number.isFinite(budget) || budget < 0 || budget > 1000) {
    throw new HttpError(400, 'Enter a budget between 0 and 1000.');
  }
  const validIds = new Set(outing.windows.map((w) => w.id));
  const availability = Array.isArray(p.availability) ? p.availability.filter((id) => validIds.has(id)) : [];
  if (!availability.length) throw new HttpError(400, 'Pick at least one time window you can make.');
  const startArea = cleanText(p.startArea, 40);
  if (!AREA_COORDS[startArea]) throw new HttpError(400, 'Choose where you will start from.');
  const maxTravel = Number(p.maxTravel);
  if (!TRAVEL_LIMITS.includes(maxTravel)) throw new HttpError(400, 'Choose a travel limit.');
  const ratings = {};
  for (const c of CATEGORIES) {
    const r = Number(p.ratings && p.ratings[c]);
    ratings[c] = Number.isInteger(r) && r >= 1 && r <= 5 ? r : 3;
  }
  const exclusions = Array.isArray(p.exclusions) ? p.exclusions.filter((c) => CATEGORIES.includes(c)) : [];
  return {
    budget: Math.round(budget * 100) / 100,
    availability: [...new Set(availability)],
    startArea,
    maxTravel,
    ratings,
    exclusions: [...new Set(exclusions)],
    updatedAt: Date.now(),
  };
}

function tally(outing) {
  const counts = {};
  for (const o of outing.options) counts[o.id] = 0;
  for (const optId of Object.values(outing.votes)) if (optId in counts) counts[optId]++;
  return counts;
}

// ---------- API ----------
async function handleApi(req, res, pathname) {
  const url = new URL(req.url, 'http://x');
  let m;
  const route = (method, re) => req.method === method && (m = pathname.match(re));
  const CODE = '([A-Za-z0-9]+)';

  // Create an outing (creator becomes the organiser)
  if (route('POST', /^\/api\/outings$/)) {
    const b = await readBody(req);
    const name = cleanText(b.name, 60);
    const organiser = cleanText(b.organiser, 30);
    const area = cleanText(b.area, 60) || 'Singapore';
    if (!name) throw new HttpError(400, 'Give your outing a name.');
    if (!organiser) throw new HttpError(400, 'Enter your display name.');
    const windows = buildWindows(b.dates, b.slots);
    const code = newCode();
    const memberId = newId();
    const outing = {
      code, name, area, windows, createdAt: Date.now(),
      members: [{ id: memberId, name: organiser, isOrganiser: true, preferences: null }],
    };
    outing.slotRequests = [];
    resetPlanning(outing);
    db.outings[code] = outing;
    await save();
    return send(res, 201, { code, memberId });
  }

  // Read an outing (pass ?me=<memberId> to see your own details)
  if (route('GET', new RegExp(`^/api/outings/${CODE}$`))) {
    const outing = getOuting(m[1]);
    return send(res, 200, viewFor(outing, url.searchParams.get('me')));
  }

  // Join an outing
  if (route('POST', new RegExp(`^/api/outings/${CODE}/join$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const name = cleanText(b.name, 30);
    if (!name) throw new HttpError(400, 'Enter your display name.');
    if (outing.status === 'confirmed') throw new HttpError(409, 'This plan is already confirmed.');
    if (outing.members.length >= MAX_MEMBERS) throw new HttpError(400, 'This outing is full.');
    if (outing.members.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
      throw new HttpError(409, 'Someone already joined with that name. Try another.');
    }
    const memberId = newId();
    outing.members.push({ id: memberId, name, isOrganiser: false, preferences: null });
    if (outing.status !== 'collecting' || outing.lastResult) {
      resetPlanning(outing, `${name} joined, so the options were cleared. The organiser can generate new ones once everyone has responded.`);
    }
    await save();
    return send(res, 201, { memberId });
  }

  // Submit or edit your preferences
  if (route('PUT', new RegExp(`^/api/outings/${CODE}/preferences$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (outing.status === 'confirmed') throw new HttpError(409, 'The plan is confirmed, so preferences are locked.');
    const wasPlanning = outing.status === 'voting' || !!outing.lastResult;
    member.preferences = validatePreferences(outing, b.preferences);
    if (wasPlanning) {
      resetPlanning(outing, 'Preferences changed. Options and votes were cleared; the organiser can generate again. Web searches run only when requested.');
    }
    await save();
    return send(res, 200, viewFor(outing, member.id));
  }

  // Organiser adds another date (all offered times of day). The "no suitable options" fix.
  if (route('POST', new RegExp(`^/api/outings/${CODE}/windows$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    requireOrganiser(outing, b.memberId);
    if (outing.status === 'confirmed') throw new HttpError(409, 'The plan is confirmed.');
    const date = cleanText(b.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !validDate(date)) throw new HttpError(400, 'Pick a valid date.');
    if (!outing.windows.some(w => w.date === date) && new Set(outing.windows.map(w => w.date)).size >= MAX_DATES) throw new HttpError(400, 'At most seven dates are supported.');
    const offered = SLOTS.filter((x) => outing.windows.some((w) => w.slot === x));
    const fresh = offered.filter((slot) => !outing.windows.some((w) => w.date === date && w.slot === slot));
    if (!fresh.length) throw new HttpError(400, 'That date is already on the grid.');
    if (outing.windows.length + fresh.length > MAX_WINDOWS) throw new HttpError(400, 'The grid is full.');
    let next = Math.max(...outing.windows.map((x) => Number(x.id.slice(1)))) + 1;
    for (const slot of fresh) outing.windows.push({ id: 'w' + next++, date, slot });
    outing.windows.sort((a, c) => (a.date + SLOTS.indexOf(a.slot)).localeCompare(c.date + SLOTS.indexOf(c.slot)));
    resetPlanning(outing, 'The organiser added a new date. Members can update their availability, then the organiser can generate options.');
    outing.slotRequests = [];
    await save();
    return send(res, 200, viewFor(outing, b.memberId));
  }

  // A member asks the organiser for more time slots (shown when nothing fits)
  if (route('POST', new RegExp(`^/api/outings/${CODE}/request-slots$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (!outing.slotRequests) outing.slotRequests = [];
    if (!outing.slotRequests.includes(member.name)) outing.slotRequests.push(member.name);
    await save();
    return send(res, 200, viewFor(outing, member.id));
  }

  // Organiser generates the shortlist (everyone must have responded)
  if (route('POST', new RegExp(`^/api/outings/${CODE}/generate$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    requireOrganiser(outing, b.memberId);
    if (outing.status !== 'collecting') throw new HttpError(409, 'Options are already generated.');
    if (!outing.members.every((x) => x.preferences)) throw new HttpError(400, 'Wait until everyone has responded.');
    if (generating.has(outing.code)) throw new HttpError(409, 'A search is already running for this outing.');
    if (lastAttempt.has(outing.code) && Date.now() - lastAttempt.get(outing.code) < 15000) throw new HttpError(429, 'Please wait 15 seconds between searches.');
    const mode = b.mode === 'sample' ? 'sample' : 'web';
    const signature = () => JSON.stringify([outing.members, outing.windows, outing.status]);
    const before = signature();
    const snapshot = structuredClone(outing);
    generating.add(outing.code);
    lastAttempt.set(outing.code, Date.now());
    try {
      let activities = ACTIVITIES;
      let discovery = { mode: 'sample', message: 'Sample dataset mode: no web search or AI calls were made.', review: [] };
      if (mode === 'web') {
        const common = snapshot.windows.filter(w => snapshot.members.every(m => m.preferences.availability.includes(w.id)));
        if (!common.length) throw new HttpError(400, 'There is no shared hour. Update availability before using web-search credits.');
        const result = await discoverActivities(snapshot);
        if (before !== signature()) throw new HttpError(409, 'Group inputs changed during the search. Generate again with the updated preferences.');
        activities = result.activities;
        discovery = { mode: 'web', cached: result.cached, searchedAt: result.searchedAt,
          sources: result.sources, found: result.activities.length,
          review: [], retrievalNotes:result.retrievalNotes || [],
          message: `Web discovery found ${result.activities.length} source-backed candidates. Candidates with missing details can enter the vote as tentative suggestions. Known conflicts are excluded; unknown prices or travel times are not treated as checked. Verify details before committing.` };
      }
      if (before !== signature()) throw new HttpError(409, 'Group inputs changed. Generate again.');
      const ok = tryGenerate(outing, activities);
      outing.discovery = discovery;
      if (!ok && mode === 'web' && !activities.length) outing.lastResult.detail = 'Search did not return usable activity names with supporting source references. Try broader categories.';
      await save();
    } finally { generating.delete(outing.code); }
    return send(res, 200, viewFor(outing, b.memberId));
  }

  // Vote for an option (can be changed until the organiser confirms)
  if (route('PUT', new RegExp(`^/api/outings/${CODE}/vote$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (outing.status !== 'voting') throw new HttpError(409, 'Voting is not open.');
    if (!outing.options.some((o) => o.id === b.optionId)) throw new HttpError(400, 'Pick one of the options.');
    outing.votes[member.id] = b.optionId;
    await save();
    return send(res, 200, viewFor(outing, member.id));
  }

  // Organiser confirms the winner once everyone has voted
  if (route('POST', new RegExp(`^/api/outings/${CODE}/confirm$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    requireOrganiser(outing, b.memberId);
    if (outing.status !== 'voting') throw new HttpError(409, 'Voting is not open.');
    if (!outing.members.every((x) => outing.votes[x.id])) throw new HttpError(400, 'Wait until everyone has voted.');
    const counts = tally(outing);
    const top = Math.max(...Object.values(counts));
    const tied = outing.options.filter((o) => counts[o.id] === top);
    if (tied.length > 1 && outing.round === 1) {
      // Tie: runoff between the tied options
      const names = tied.map((o) => (o.activity || ACTIVITY_BY_ID[o.activityId]).name).join(' and ');
      outing.options = tied;
      outing.round = 2;
      outing.votes = {};
      outing.notice = `It was a tie between ${names}. Everyone votes again between just these.`;
    } else {
      let note = null;
      let winner = tied[0]; // options are kept in fairness-rank order
      if (tied.length > 1) note = 'Still tied after the runoff, so the option with the better group-fit ranking was chosen.';
      outing.status = 'confirmed';
      outing.confirmed = { optionId: winner.id, counts, note };
      outing.notice = null;
    }
    await save();
    return send(res, 200, viewFor(outing, b.memberId));
  }

  throw new HttpError(404, 'Not found');
}

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

async function start() {
  db = await storage.load();
// Earlier day-part availability is not precise enough to infer hourly responses.
let migrated = false;
for (const o of Object.values(db.outings)) {
  if (!o.status) resetPlanning(o);
  if (!o.slotRequests) o.slotRequests = [];
  if (o.status !== 'confirmed' && o.windows.some(w => !SLOTS.includes(w.slot))) {
    const dates = [...new Set(o.windows.map(w => w.date))];
    o.windows = buildWindows(dates, SLOTS.filter(s => s >= '08:00' && s < '23:00'));
    for (const m of o.members) m.preferences = null;
    resetPlanning(o, 'Availability now uses hourly blocks. Please re-enter your preferences; earlier votes and options have been cleared.');
    migrated = true;
  }
}
if (migrated) await save();

http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  try {
    if (req.method === 'GET' && pathname === '/healthz') return send(res, storage.healthy() ? 200 : 503, { status: storage.healthy() ? 'ok' : 'storage unavailable' });
    if (pathname.startsWith('/api/') && !storage.healthy()) throw new StorageError('Storage is unavailable. Restart the service to reload saved data before editing.');
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
    return serveStatic(req, res, pathname);
  } catch (e) {
    if (e instanceof StorageError) return send(res, 503, {error: e.message});
    if (e instanceof DiscoveryError) return send(res, e.status, {error: e.message});
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error('Unexpected server error:', e.name); // never print provider payloads or keys
    return send(res, 500, { error: 'Server error' });
  }
}).listen(PORT, '0.0.0.0', () => console.log(`GroupPlan running at http://localhost:${PORT}`));

}
start().catch(error => {
  console.error(error instanceof StorageError ? error.message : 'Server startup failed. Check environment and database setup.');
  process.exitCode = 1;
});
