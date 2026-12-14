// GroupPlan MVP server. Zero dependencies: just run `node server.js` (Node 18+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const CATEGORIES = ['food', 'outdoors', 'games', 'arts', 'sports'];
const SLOTS = ['Morning', 'Afternoon', 'Evening'];
const TRAVEL_LIMITS = [0, 15, 30, 45, 60]; // 0 = any
const MAX_MEMBERS = 12;

// ---------- tiny JSON "database" (swap for Firebase/Supabase later) ----------
let db = { outings: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { /* first run */ }
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), () => {}), 200);
}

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
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// What a viewer is allowed to see. Other members' preferences are never sent.
function viewFor(outing, memberId) {
  const me = memberId && outing.members.find((m) => m.id === memberId);
  return {
    code: outing.code,
    name: outing.name,
    area: outing.area,
    windows: outing.windows,
    members: outing.members.map((m) => ({
      name: m.name,
      isOrganiser: m.isOrganiser,
      submitted: !!m.preferences,
    })),
    you: me
      ? { name: me.name, isOrganiser: me.isOrganiser, preferences: me.preferences || null }
      : null,
  };
}

function getOuting(code) {
  const o = db.outings[String(code).toUpperCase()];
  if (!o) throw new HttpError(404, 'Outing not found. Check the code and try again.');
  return o;
}

function validateWindows(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 6) {
    throw new HttpError(400, 'Add between 1 and 6 possible time windows.');
  }
  const seen = new Set();
  return list.map((w) => {
    const date = cleanText(w && w.date, 10);
    const slot = cleanText(w && w.slot, 20);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !SLOTS.includes(slot)) {
      throw new HttpError(400, 'Each time window needs a date and a time of day.');
    }
    const key = date + slot;
    if (seen.has(key)) throw new HttpError(400, 'Two of your time windows are the same.');
    seen.add(key);
    return { id: 'w' + seen.size, date, slot };
  });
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
  if (!startArea) throw new HttpError(400, 'Choose where you will start from.');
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

// ---------- API ----------
async function handleApi(req, res, pathname) {
  const url = new URL(req.url, 'http://x');
  let m;

  // Create an outing (creator becomes the organiser)
  if (req.method === 'POST' && pathname === '/api/outings') {
    const b = await readBody(req);
    const name = cleanText(b.name, 60);
    const organiser = cleanText(b.organiser, 30);
    const area = cleanText(b.area, 60) || 'Singapore';
    if (!name) throw new HttpError(400, 'Give your outing a name.');
    if (!organiser) throw new HttpError(400, 'Enter your display name.');
    const windows = validateWindows(b.windows);
    const code = newCode();
    const memberId = newId();
    db.outings[code] = {
      code, name, area, windows, createdAt: Date.now(),
      members: [{ id: memberId, name: organiser, isOrganiser: true, preferences: null }],
    };
    save();
    return send(res, 201, { code, memberId });
  }

  // Read an outing (pass ?me=<memberId> to see your own preferences)
  if (req.method === 'GET' && (m = pathname.match(/^\/api\/outings\/([A-Za-z0-9]+)$/))) {
    const outing = getOuting(m[1]);
    return send(res, 200, viewFor(outing, url.searchParams.get('me')));
  }

  // Join an outing
  if (req.method === 'POST' && (m = pathname.match(/^\/api\/outings\/([A-Za-z0-9]+)\/join$/))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const name = cleanText(b.name, 30);
    if (!name) throw new HttpError(400, 'Enter your display name.');
    if (outing.members.length >= MAX_MEMBERS) throw new HttpError(400, 'This outing is full.');
    if (outing.members.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
      throw new HttpError(409, 'Someone already joined with that name. Try another.');
    }
    const memberId = newId();
    outing.members.push({ id: memberId, name, isOrganiser: false, preferences: null });
    save();
    return send(res, 201, { memberId });
  }

  // Submit or edit your preferences
  if (req.method === 'PUT' && (m = pathname.match(/^\/api\/outings\/([A-Za-z0-9]+)\/preferences$/))) {
    const outing = getOuting(m[1]);
    const b = await readBody(req);
    const member = outing.members.find((x) => x.id === b.memberId);
    if (!member) throw new HttpError(403, 'Join this outing before submitting preferences.');
    member.preferences = validatePreferences(outing, b.preferences);
    save();
    return send(res, 200, viewFor(outing, member.id));
  }

  throw new HttpError(404, 'Not found');
}

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  try {
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
    return serveStatic(req, res, pathname);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'Server error' });
  }
}).listen(PORT, () => console.log(`GroupPlan running at http://localhost:${PORT}`));
