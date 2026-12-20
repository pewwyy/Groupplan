require('./config');
// GroupPlan server. Zero dependencies: run `node server.js` (Node 22+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AREA_COORDS, travelMinutes, travelEstimate } = require('./planner');
const { generateOptions } = require('./hourly-planner');
const { groupPlan, MEALS } = require('./itinerary');
const { discoverActivities, settings, DiscoveryError } = require('./discovery');
const { createStorage, StorageError } = require('./storage');
const { createLocationResolver } = require('./locations');
const { classifyPrice } = require('./pricing');
const { weatherFor } = require('./weather');
const { cleanDietary } = require('./dietary');
const { parseCents, ledger } = require('./expenses');
const locationResolver = createLocationResolver();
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
const MAX_WINDOWS = 168; // up to 7 dates x 24 hours
const MAX_DATES = 7;
const SLOT_START = Object.fromEntries(SLOTS.map((s) => [s, s]));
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
const cleanText = (v, max) =>
  typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20000) {
        reject(new HttpError(413, 'Request too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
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
  const r = generateOptions(outing, activities, 3, outing.plan);
  outing.notice = null;
  if (!r.ok) {
    outing.lastResult = { message: r.message, detail: r.detail || null, dominant: r.dominant };
    outing.options = [];
    outing.status = 'collecting';
    return r;
  }
  outing.lastResult = null;
  outing.options = r.options.map((o) => ({
    ...o,
    activity: o.activity || activities.find((a) => a.id === o.activityId),
  }));
  outing.status = 'voting';
  outing.round = 1;
  outing.votes = {};
  return r;
}

// What a viewer is allowed to see. Other members' preferences and votes are never sent.
function viewFor(outing, memberId, extras = {}) {
  const me = memberId && outing.members.find((m) => m.id === memberId);
  const confirmed = outing.status === 'confirmed';
  const expenses = outing.expenses || [];
  const options = outing.options.map((o) => {
    const a = o.activity || ACTIVITY_BY_ID[o.activityId];
    return {
      id: o.id,
      name: a.name,
      category: a.category,
      area: a.area,
      address: a.address || null,
      locationBasis: a.locationBasis || 'approximate area centre',
      locationSourceUrl: a.locationSourceUrl || null,
      mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.name + ' Singapore')}`,
      window: outing.windows.find((w) => w.id === o.windowId),
      startTime: SLOT_START[(outing.windows.find((w) => w.id === o.windowId) || {}).slot],
      durationMin: a.durationMin,
      durationNote: a.durationEstimated && a.durationNote ? a.durationNote : null,
      mealNote: o.mealNote || null,
      cost: a.cost,
      costMin: a.costMin ?? a.cost,
      costFloor: a.costFloor ?? null,
      costEstimated: true,
      conditionalBudget: !!o.conditionalBudget,
      budgetNote: o.budgetNote || null,
      ...(() => {
        const p = classifyPrice(a);
        return {
          priceStatus: p.status,
          priceLabel: p.label,
          priceSourceUrl: p.sourceUrl,
          priceCheckedOn: p.checkedOn,
          priceNote: p.note,
        };
      })(),
      openHours: a.openHours || null,
      hoursSourceUrl: a.hoursSourceUrl || null,
      timingNote: o.timingNote || null,
      dietNotes: o.dietNotes || [],
      weather: (extras.weather && extras.weather[o.id]) || null,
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
      travelEstimate: me && me.preferences ? travelEstimate(me.preferences.startArea, a) : null,
      directionsUrl: me?.preferences
        ? `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(me.preferences.startArea + ' Singapore')}&destination=${encodeURIComponent(a.name + ' ' + (a.address || a.area) + ' Singapore')}&travelmode=transit`
        : null,
      groupFit: {
        maxTravelMin:
          Math.max(
            0,
            ...outing.members.map((m) =>
              m.preferences ? travelMinutes(m.preferences.startArea, a) || 0 : 0
            )
          ) || null,
        travelKnownCount: outing.members.filter(
          (m) => m.preferences && travelMinutes(m.preferences.startArea, a) !== null
        ).length,
        memberCount: outing.members.length,
        lowestRating: o.min,
        averageRating: o.avg,
        writtenMatches: o.noteMatch || 0,
      },
      itinerary:
        Array.isArray(o.itinerary) && o.itinerary.length > 1
          ? o.itinerary.map((s) => {
              const sa = s.activity || ACTIVITY_BY_ID[s.activityId];
              const sw = outing.windows.find((x) => x.id === s.windowId) || {};
              const sp = classifyPrice(sa);
              return {
                name: sa.name,
                category: sa.category,
                area: sa.area,
                address: sa.address || null,
                mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(sa.name + ' Singapore')}`,
                date: sw.date,
                startTime: sw.slot,
                durationMin: sa.durationMin,
                durationNote: sa.durationNote || null,
                cost: sa.cost,
                costMin: sa.costMin ?? sa.cost,
                priceLabel: sp.label,
                sourceUrl: sp.sourceUrl || sa.sourceUrl || null,
                legMin: s.legMin ?? null,
                isMain: s.activityId === o.activityId,
                mealKind: s.mealKind || null,
                addedMeal: !!s.addedMeal,
                nearTo: s.nearTo || null,
                nearMin: s.nearMin ?? null,
              };
            })
          : null,
      itineraryMode: o.itineraryMode || null,
      itineraryNote: o.itineraryNote || null,
      explanation: o.explanation,
      fairness: o.fairness,
      votes: confirmed ? outing.confirmed.counts[o.id] || 0 : undefined,
    };
  });
  return {
    expenses:
      me && confirmed
        ? {
            ...ledger(
              expenses,
              outing.members.map((m) => m.name)
            ),
            entries: expenses.map((e) => ({
              ...e,
              canDelete: me.isOrganiser || e.recordedBy === me.name,
            })),
          }
        : null,
    code: outing.code,
    name: outing.name,
    area: outing.area,
    windows: outing.windows,
    plan: outing.plan || { stops: 1, mode: 'same-day', meal: null },
    groupPlan:
      outing.members.length && outing.members.every((x) => x.preferences)
        ? groupPlan(outing)
        : null,
    timeZone: 'Asia/Singapore',
    discovery: me ? outing.discovery || null : null,
    services: me ? settings() : null,
    generating: generating.has(outing.code),
    groupAvailability: me
      ? {
          total: outing.members.length,
          responded: outing.members.filter((m) => !!m.preferences).length,
          counts: Object.fromEntries(
            outing.windows.map((w) => [
              w.id,
              outing.members.filter(
                (m) => m.preferences && m.preferences.availability.includes(w.id)
              ).length,
            ])
          ),
        }
      : null,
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
function buildWindows(dates, slots, days) {
  // New format: days = [{ date, slots: ['08:00', ...] }], each date with its own hours.
  // Legacy format: dates + one shared slots list.
  let plan;
  if (Array.isArray(days) && days.length) {
    if (days.length > MAX_DATES)
      throw new HttpError(400, `Pick between 1 and ${MAX_DATES} possible dates.`);
    const seen = new Set();
    plan = days.map((d) => {
      const date = cleanText(d && d.date, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !validDate(date))
        throw new HttpError(400, 'Each date must be a valid date.');
      if (seen.has(date)) throw new HttpError(400, 'Two of your dates are the same.');
      seen.add(date);
      const want = SLOTS.filter((x) => Array.isArray(d.slots) && d.slots.includes(x));
      if (!want.length) throw new HttpError(400, 'Offer at least one hourly block for every date.');
      return { date, slots: want };
    });
  } else {
    if (!Array.isArray(dates) || dates.length < 1 || dates.length > MAX_DATES) {
      throw new HttpError(400, `Pick between 1 and ${MAX_DATES} possible dates.`);
    }
    const cleanDates = [...new Set(dates.map((d) => cleanText(d, 10)))];
    for (const d of cleanDates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !validDate(d))
        throw new HttpError(400, 'Each date must be a valid date.');
    }
    const wantSlots = SLOTS.filter((x) => Array.isArray(slots) && slots.includes(x));
    if (!wantSlots.length) throw new HttpError(400, 'Offer at least one hourly block.');
    plan = cleanDates.map((date) => ({ date, slots: wantSlots }));
  }
  plan.sort((a, c) => a.date.localeCompare(c.date));
  const windows = [];
  for (const { date, slots: ds } of plan)
    for (const slot of ds) windows.push({ id: 'w' + (windows.length + 1), date, slot });
  return windows;
}

function validatePreferences(outing, p) {
  p = p || {};
  const budget = Number(p.budget);
  if (
    p.budget == null ||
    String(p.budget).trim() === '' ||
    !Number.isFinite(budget) ||
    budget < 0 ||
    budget > 1000
  ) {
    throw new HttpError(400, 'Enter a budget between 0 and 1000.');
  }
  const validIds = new Set(outing.windows.map((w) => w.id));
  const availability = Array.isArray(p.availability)
    ? p.availability.filter((id) => validIds.has(id))
    : [];
  if (!Array.isArray(p.availability) || p.availability.some((id) => !validIds.has(id)))
    throw new HttpError(400, 'Choose availability from the offered time windows.');
  const startArea = cleanText(p.startArea, 40);
  if (!Object.hasOwn(AREA_COORDS, startArea))
    throw new HttpError(400, 'Choose where you will start from.');
  const maxTravel = Number(p.maxTravel);
  if (!TRAVEL_LIMITS.includes(maxTravel)) throw new HttpError(400, 'Choose a travel limit.');
  // Members say how many activities they want and whether to include a meal; lengths are estimated by the app.
  const activityCount = p.activityCount == null ? 1 : Number(p.activityCount);
  if (![1, 2, 3].includes(activityCount)) throw new HttpError(400, 'Choose 1, 2 or 3 activities.');
  // Members only say meal or no meal; lunch or dinner is worked out from the outing's timing. Older saved
  // answers of 'lunch' / 'dinner' are read as "meal".
  let meal = p.meal == null ? 'none' : p.meal;
  if (meal !== 'none' && !MEALS.includes(meal)) throw new HttpError(400, 'Choose meal or no meal.');
  if (meal !== 'none') meal = 'meal';
  if (
    p.otherPreferences != null &&
    (typeof p.otherPreferences !== 'string' || p.otherPreferences.length > 300)
  )
    throw new HttpError(400, 'Other preferences must be text of at most 300 characters.');
  const otherPreferences = cleanText(p.otherPreferences || '', 300);
  const ratings = {};
  for (const c of CATEGORIES) {
    const r = Number(p.ratings && p.ratings[c]);
    ratings[c] = Number.isInteger(r) && r >= 1 && r <= 5 ? r : 3;
  }
  const exclusions = Array.isArray(p.exclusions)
    ? p.exclusions.filter((c) => CATEGORIES.includes(c))
    : [];
  const dietary = cleanDietary(p.dietary);
  return {
    budget: Math.round(budget * 100) / 100,
    availability: [...new Set(availability)],
    startArea,
    maxTravel,
    activityCount,
    meal,
    otherPreferences,
    ratings,
    exclusions: [...new Set(exclusions)],
    dietary,
    updatedAt: Date.now(),
  };
}

function tally(outing) {
  const counts = {};
  for (const o of outing.options) counts[o.id] = 0;
  for (const optId of Object.values(outing.votes)) if (optId in counts) counts[optId]++;
  return counts;
}

// Weather is advisory and cached (30 min per date). Failures never block a response.
async function weatherForOuting(outing) {
  if (!outing.options.length || outing.status === 'collecting') return {};
  const entries = await Promise.all(
    outing.options.map(async (o) => {
      const a = o.activity || ACTIVITY_BY_ID[o.activityId];
      const w = outing.windows.find((x) => x.id === o.windowId);
      if (!a || !w) return [o.id, null];
      try {
        return [
          o.id,
          await weatherFor({
            date: w.date,
            startHour: Number(w.slot.slice(0, 2)),
            durationMin: a.durationMin,
            activity: a,
          }),
        ];
      } catch {
        return [o.id, null];
      }
    })
  );
  return Object.fromEntries(entries);
}
const fullView = async (outing, memberId) =>
  viewFor(outing, memberId, { weather: await weatherForOuting(outing) });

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
    const windows = buildWindows(b.dates, b.slots, b.days);
    const code = newCode();
    const memberId = newId();
    const outing = {
      code,
      name,
      area,
      windows,
      createdAt: Date.now(),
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
    const token = req.headers['x-groupplan-member'] || url.searchParams.get('me');
    if (!token || !outing.members.some((member) => member.id === token)) {
      return send(res, 200, {
        code: outing.code,
        name: outing.name,
        status: outing.status,
        you: null,
        expenses: null,
        groupAvailability: null,
        members: outing.members.map((member, index) => (index === 0 ? { name: member.name } : {})),
      });
    }
    return send(res, 200, await fullView(outing, token));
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
      resetPlanning(
        outing,
        `${name} joined, so the options were cleared. The organiser can generate new ones once everyone has responded.`
      );
    }
    await save();
    return send(res, 201, { memberId });
  }

  // Submit or edit your preferences
  if (route('PUT', new RegExp(`^/api/outings/${CODE}/preferences$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (outing.status === 'confirmed')
      throw new HttpError(409, 'The plan is confirmed, so preferences are locked.');
    const wasPlanning = outing.status === 'voting' || !!outing.lastResult;
    member.preferences = validatePreferences(outing, b.preferences);
    if (wasPlanning) {
      resetPlanning(
        outing,
        'Preferences changed. Options and votes were cleared; the organiser can generate again. Web searches run only when requested.'
      );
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
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !validDate(date))
      throw new HttpError(400, 'Pick a valid date.');
    if (
      !outing.windows.some((w) => w.date === date) &&
      new Set(outing.windows.map((w) => w.date)).size >= MAX_DATES
    )
      throw new HttpError(400, 'At most seven dates are supported.');
    const requested = Array.isArray(b.slots) ? SLOTS.filter((x) => b.slots.includes(x)) : [];
    const offered = requested.length
      ? requested
      : SLOTS.filter((x) => outing.windows.some((w) => w.slot === x));
    const fresh = offered.filter(
      (slot) => !outing.windows.some((w) => w.date === date && w.slot === slot)
    );
    if (!fresh.length) throw new HttpError(400, 'That date is already on the grid.');
    if (outing.windows.length + fresh.length > MAX_WINDOWS)
      throw new HttpError(400, 'The grid is full.');
    let next = Math.max(...outing.windows.map((x) => Number(x.id.slice(1)))) + 1;
    for (const slot of fresh) outing.windows.push({ id: 'w' + next++, date, slot });
    outing.windows.sort(
      (a, c) => a.date.localeCompare(c.date) || SLOTS.indexOf(a.slot) - SLOTS.indexOf(c.slot)
    );
    resetPlanning(
      outing,
      'The organiser added a new date. Members can update their availability, then the organiser can generate options.'
    );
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
    if (!outing.members.every((x) => x.preferences))
      throw new HttpError(400, 'Wait until everyone has responded.');
    if (generating.has(outing.code))
      throw new HttpError(409, 'A search is already running for this outing.');
    // The members' answers decide how many activities and whether there is a meal; the organiser only picks the layout
    // (stops chained on one day, or one per day). Multi-day needs at least as many offered dates as activities.
    outing.plan = groupPlan(outing, b.itineraryMode === 'multi-day' ? 'multi-day' : 'same-day');

    const signature = () => JSON.stringify([outing.members, outing.windows, outing.status]);
    const before = signature();
    const snapshot = structuredClone(outing);
    generating.add(outing.code);

    try {
      let activities, discovery;
      {
        const common = snapshot.windows.filter((w) =>
          snapshot.members.every((m) => m.preferences.availability.includes(w.id))
        );
        if (!common.length) {
          tryGenerate(outing, []);
          outing.discovery = {
            mode: 'web',
            message: 'No web calls made: there is no shared hour.',
            review: [],
          };
          await save();
          return send(res, 200, { ...viewFor(outing, b.memberId), generating: false });
        }
        if (
          CATEGORIES.every((c) =>
            snapshot.members.some((m) => m.preferences.exclusions.includes(c))
          )
        ) {
          outing.lastResult = {
            dominant: 'excluded',
            message: 'Every activity type has been ruled out by at least one member.',
          };
          outing.discovery = {
            mode: 'web',
            message: 'No web calls made. There are no eligible categories.',
            review: [],
          };
          await save();
          return send(res, 200, { ...viewFor(outing, b.memberId), generating: false });
        }
        const remaining = 15000 - (Date.now() - (lastAttempt.get(outing.code) || 0));
        if (remaining > 0)
          throw new HttpError(
            429,
            'Please wait ' + Math.ceil(remaining / 1000) + ' seconds before searching again.'
          );
        lastAttempt.set(outing.code, Date.now());
        try {
          const result = await discoverActivities(snapshot);
          if (before !== signature())
            throw new HttpError(
              409,
              'Group inputs changed during the search. Generate again with the updated preferences.'
            );
          const locations = await locationResolver.enrich(result.activities, {
            state: db,
            references: ACTIVITIES,
          });
          activities = locations.activities.filter(
            (a) => Number.isFinite(a.lat) && Number.isFinite(a.lng)
          );
          discovery = {
            mode: 'web',
            cached: result.cached,
            searchedAt: result.searchedAt,
            sources: result.sources,
            found: result.activities.length,
            review: [],
            retrievalNotes: [...(result.retrievalNotes || []), locations.note],
            message: `Web discovery found ${result.activities.length} source-backed candidates. Price-supported options are prioritised; other source-backed options may show Unknown price. Check price, routes and opening hours before committing.`,
          };
        } catch (error) {
          if (!(error instanceof DiscoveryError) || !error.quotaProvider) throw error;
          activities = ACTIVITIES;
          discovery = {
            mode: 'sample',
            fallback: 'quota',
            provider: error.quotaProvider,
            review: [],
            message: `${error.quotaProvider} reached a usage or rate limit. These ideas come from the saved Singapore activity list. The same group limits still apply.`,
          };
        }
      }
      if (before !== signature()) throw new HttpError(409, 'Group inputs changed. Generate again.');
      // Web discovery rarely returns food venues that are near the chosen activity and have a known price and
      // location. When the group wants a meal, the saved food venues (known prices and coordinates) join the pool as
      // meal suggestions only: they are never offered as the main activity or as an extra activity.
      if (outing.plan && outing.plan.meal && discovery.mode === 'web') {
        const have = new Set(activities.map((a) => String(a.name).toLowerCase()));
        activities = [
          ...activities,
          ...ACTIVITIES.filter((a) => a.category === 'food' && !have.has(a.name.toLowerCase())).map(
            (a) => ({ ...a, mealOnly: true })
          ),
        ];
        discovery.mealNote =
          'Meal suggestions also come from the saved Singapore food list, chosen by distance to the activity.';
      }
      const result = tryGenerate(outing, activities);
      discovery.review = [];
      discovery.shortlistCount = result.ok ? result.options.length : 0;
      if (discovery.shortlistCount < 3)
        discovery.shortlistNote =
          'Only ' +
          discovery.shortlistCount +
          ' of 3 distinct options could be supported within the known group constraints. Try broader interests or revise limits if appropriate.';
      outing.discovery = discovery;
      if (!result.ok && discovery.mode === 'web' && !activities.length)
        outing.lastResult = {
          dominant: 'evidence',
          message: 'No activities had enough supporting information from this search.',
          detail: 'Try broader interests or another category. Your saved limits are unchanged.',
        };
      await save();
    } finally {
      generating.delete(outing.code);
    }
    return send(res, 200, await fullView(outing, b.memberId));
  }

  // Vote for an option (can be changed until the organiser confirms)
  if (route('PUT', new RegExp(`^/api/outings/${CODE}/vote$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (outing.status !== 'voting') throw new HttpError(409, 'Voting is not open.');
    if (!outing.options.some((o) => o.id === b.optionId))
      throw new HttpError(400, 'Pick one of the options.');
    outing.votes[member.id] = b.optionId;
    await save();
    return send(res, 200, await fullView(outing, member.id));
  }

  // Organiser confirms the winner once everyone has voted
  if (route('POST', new RegExp(`^/api/outings/${CODE}/confirm$`))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    requireOrganiser(outing, b.memberId);
    if (outing.status !== 'voting') throw new HttpError(409, 'Voting is not open.');
    if (!outing.members.every((x) => outing.votes[x.id]))
      throw new HttpError(400, 'Wait until everyone has voted.');
    const counts = tally(outing);
    const top = Math.max(...Object.values(counts));
    const tied = outing.options.filter((o) => counts[o.id] === top);
    if (tied.length > 1 && outing.round === 1) {
      // Tie: runoff between the tied options
      const label = (o) =>
        Array.isArray(o.itinerary) && o.itinerary.length > 1
          ? o.itinerary.map((st) => (st.activity || ACTIVITY_BY_ID[st.activityId]).name).join(' → ')
          : (o.activity || ACTIVITY_BY_ID[o.activityId]).name;
      const names = tied.map(label).join(' and ');
      outing.options = tied;
      outing.round = 2;
      outing.votes = {};
      outing.notice = `It was a tie between ${names}. Everyone votes again between just these.`;
    } else {
      let note = null;
      let winner = tied[0]; // options are kept in fairness-rank order
      if (tied.length > 1)
        note =
          'Still tied after the runoff, so the option with the better group-fit ranking was chosen.';
      outing.status = 'confirmed';
      outing.confirmed = { optionId: winner.id, counts, note };
      outing.notice = null;
    }
    await save();
    return send(res, 200, await fullView(outing, b.memberId));
  }

  // Expense ledger is shared only with joined members after confirmation.
  if (route('POST', new RegExp(`^/api/outings/${CODE}/expenses$`))) {
    const outing = getOuting(m[1]),
      b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (outing.status !== 'confirmed')
      throw new HttpError(409, 'Confirm the outing before adding expenses.');
    const title = cleanText(b.title, 80),
      amountCents = parseCents(b.amount);
    const names = outing.members.map((x) => x.name);
    if (!title || amountCents === null)
      throw new HttpError(400, 'Enter a description and an amount from S$0.01 to S$10,000.00.');
    if (!names.includes(b.payer)) throw new HttpError(400, 'Choose a group member who paid.');
    if (
      !Array.isArray(b.participants) ||
      !b.participants.length ||
      b.participants.some((n) => !names.includes(n))
    )
      throw new HttpError(400, 'Select at least one valid participant.');
    const participants = names.filter((n) => b.participants.includes(n));
    outing.expenses ||= [];
    if (outing.expenses.length >= 200)
      throw new HttpError(400, 'This outing has reached its 200-expense limit.');
    outing.expenses.push({
      id: newId(),
      title,
      amountCents,
      payer: b.payer,
      participants,
      recordedBy: member.name,
    });
    await save();
    return send(res, 201, await fullView(outing, member.id));
  }
  if (route('DELETE', new RegExp(`^/api/outings/${CODE}/expenses/([a-f0-9]+)$`))) {
    const outing = getOuting(m[1]),
      b = await readBody(req);
    const member = getMember(outing, b.memberId);
    if (outing.status !== 'confirmed') throw new HttpError(409, 'Confirm the outing first.');
    const e = (outing.expenses || []).find((x) => x.id === m[2]);
    if (!e) throw new HttpError(404, 'Expense not found.');
    if (!member.isOrganiser && e.recordedBy !== member.name)
      throw new HttpError(403, 'Only the recorder or organiser may remove this expense.');
    outing.expenses = outing.expenses.filter((x) => x.id !== e.id);
    await save();
    return send(res, 200, await fullView(outing, member.id));
  }

  throw new HttpError(404, 'Not found');
}

// ---------- static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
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
    if (
      o.status === 'voting' &&
      o.options.some((opt) => {
        const a = opt.activity || ACTIVITY_BY_ID[opt.activityId];
        return (
          !a ||
          (!Number.isFinite(a.cost) && !(opt.conditionalBudget && a.discovered && a.sourceUrl)) ||
          o.members.some(
            (m) =>
              m.preferences?.maxTravel > 0 && travelMinutes(m.preferences.startArea, a) === null
          )
        );
      })
    ) {
      resetPlanning(
        o,
        'Recommendation checks have changed. Please regenerate your shortlist; earlier votes on unverified options have been cleared.'
      );
      migrated = true;
    }
    if (o.status !== 'confirmed' && o.windows.some((w) => !SLOTS.includes(w.slot))) {
      const dates = [...new Set(o.windows.map((w) => w.date))];
      o.windows = buildWindows(
        dates,
        SLOTS.filter((s) => s >= '08:00' && s < '23:00')
      );
      for (const m of o.members) m.preferences = null;
      resetPlanning(
        o,
        'Availability now uses hourly blocks. Please re-enter your preferences; earlier votes and options have been cleared.'
      );
      migrated = true;
    }
  }
  if (migrated) await save();

  http
    .createServer(async (req, res) => {
      const pathname = new URL(req.url, 'http://x').pathname;
      try {
        if (req.method === 'GET' && pathname === '/healthz')
          return send(res, storage.healthy() ? 200 : 503, {
            status: storage.healthy() ? 'ok' : 'storage unavailable',
          });
        if (pathname.startsWith('/api/') && !storage.healthy())
          throw new StorageError(
            'Storage is unavailable. Restart the service to reload saved data before editing.'
          );
        if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
        return serveStatic(req, res, pathname);
      } catch (e) {
        if (e instanceof StorageError) return send(res, 503, { error: e.message });
        if (e instanceof DiscoveryError) return send(res, e.status, { error: e.message });
        if (e instanceof HttpError) return send(res, e.status, { error: e.message });
        console.error('Unexpected server error:', e.name); // never print provider payloads or keys
        return send(res, 500, { error: 'Server error' });
      }
    })
    .listen(PORT, '0.0.0.0', () =>
      console.log(`GroupPlan running at http://localhost:${PORT} — storage: ${storage.mode}`)
    );
}
start().catch((error) => {
  console.error(
    error instanceof StorageError
      ? error.message
      : 'Server startup failed. Check environment and database setup.'
  );
  process.exitCode = 1;
});
