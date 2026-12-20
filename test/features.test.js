// Tests for: sensible start hours, dietary filtering, Open-Meteo weather, complete MRT list, price labels.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { spawn } = require('node:child_process');
const { generateOptions } = require('../hourly-planner');
const { startIsSuitable, timingProfile, rankStarts } = require('../suitable-hours');
const { assessText, dietaryFit, cleanDietary } = require('../dietary');
const { classifyPrice, isOfficialSource } = require('../pricing');
const { weatherFor, summarise, clearCache } = require('../weather');
const { AREA_COORDS } = require('../planner');
const { MRT_STATIONS } = require('../mrt-stations');
const { validateCandidates } = require('../discovery');

const hours = Array.from({ length: 15 }, (_, i) => String(8 + i).padStart(2, '0') + ':00'); // 08:00 .. 22:00
function outing(over = {}) {
  const windows = hours.map((slot, i) => ({ id: 'w' + i, date: '2026-12-20', slot }));
  const p = {
    budget: 100,
    availability: windows.map((w) => w.id),
    startArea: 'Clementi',
    maxTravel: 0,
    ratings: { food: 3, outdoors: 3, games: 3, arts: 3, sports: 3 },
    exclusions: [],
    dietary: [],
  };
  return {
    code: 'T',
    windows,
    members: [
      { id: 'a', name: 'A', preferences: structuredClone({ ...p, ...over }) },
      { id: 'b', name: 'B', preferences: structuredClone({ ...p, ...over }) },
    ],
  };
}
const base = {
  lat: 1.3,
  lng: 103.85,
  cost: 10,
  slots: ['Morning', 'Afternoon', 'Evening'],
  durationMin: 90,
};
const startOf = (o, r) => o.windows.find((w) => w.id === r.options[0].windowId).slot;

test('start times are category-appropriate, not the earliest shared hour', () => {
  const o = outing();
  const ktv = generateOptions(o, [{ ...base, id: 'k', name: 'Karaoke room', category: 'games' }]);
  assert.ok(
    Number(startOf(o, ktv).slice(0, 2)) >= 12,
    'KTV starts after noon, got ' + startOf(o, ktv)
  );
  const meal = generateOptions(o, [
    { ...base, id: 'm', name: 'Dinner place', category: 'food', dietKind: 'mixed' },
  ]);
  assert.ok(['17:00', '18:00', '19:00', '20:00', '21:00'].includes(startOf(o, meal)));
  const lunch = generateOptions(o, [
    { ...base, id: 'l', name: 'Some restaurant', category: 'food' },
  ]);
  assert.ok(
    ['11:00', '12:00', '13:00', '14:00', '17:00', '18:00', '19:00', '20:00'].includes(
      startOf(o, lunch)
    )
  );
  const park = generateOptions(o, [
    { ...base, id: 'p', name: 'Coastal park walk', category: 'outdoors', durationMin: 120 },
  ]);
  const h = Number(startOf(o, park).slice(0, 2));
  assert.ok(h <= 9 || h >= 16, 'park avoids midday heat, got ' + h);
  const brunch = generateOptions(o, [
    { ...base, id: 'b', name: 'Brunch and bakeries', category: 'food' },
  ]);
  assert.ok(Number(startOf(o, brunch).slice(0, 2)) <= 11);
});
test('several suitable ranges are allowed and a different shared window is used when needed', () => {
  assert.equal(startIsSuitable({ ...base, name: 'Some restaurant', category: 'food' }, 12), true);
  assert.equal(startIsSuitable({ ...base, name: 'Some restaurant', category: 'food' }, 18), true);
  assert.equal(startIsSuitable({ ...base, name: 'Some restaurant', category: 'food' }, 15), false);
  const o = outing(); // only 12:00-15:00 free: parks are not suggested, indoor games are
  for (const m of o.members)
    m.preferences.availability = o.windows
      .filter((w) => ['12:00', '13:00', '14:00', '15:00'].includes(w.slot))
      .map((w) => w.id);
  const r = generateOptions(o, [
    { ...base, id: 'p', name: 'Coastal park walk', category: 'outdoors' },
  ]);
  assert.equal(r.ok, false);
  assert.match(r.detail, /hours: 1/);
  assert.equal(
    generateOptions(o, [{ ...base, id: 'g', name: 'Bowling session', category: 'games' }]).ok,
    true
  );
});
test('official opening hours and closed days are respected', () => {
  const a = {
    ...base,
    name: 'National Gallery Singapore',
    category: 'arts',
    durationMin: 120,
    openHours: { open: 10, close: 19 },
  };
  assert.equal(startIsSuitable(a, 17, '2026-12-20'), true);
  assert.equal(startIsSuitable(a, 18, '2026-12-20'), false); // would end 20:00, after closing
  const walk = { ...base, name: 'TreeTop Walk', category: 'outdoors', closedDays: [1] };
  assert.equal(startIsSuitable(walk, 8, '2026-12-21'), false); // Monday
  assert.equal(startIsSuitable(walk, 8, '2026-12-20'), true);
  assert.equal(
    timingProfile({ name: 'Jewel Changi Canopy Park', category: 'outdoors' }).heat,
    false
  );
});

test('dietary needs are a firm constraint on food venues only', () => {
  const o = outing({ dietary: ['halal'] });
  const unknownCafe = {
    ...base,
    id: 'u',
    name: 'Quiet Cafe',
    category: 'food',
    discovered: true,
    diet: assessText('Quiet Cafe', 'Quiet Cafe in Bugis serves coffee.'),
  };
  const halalCafe = {
    ...base,
    id: 'h',
    name: 'Warong Nasi',
    category: 'food',
    discovered: true,
    diet: assessText('Warong Nasi', 'Warong Nasi is halal-certified (MUIS).'),
  };
  const porkPlace = {
    ...base,
    id: 'p',
    name: 'Pork House',
    category: 'food',
    discovered: true,
    diet: assessText('Pork House', 'Pork House serves pork. Non-halal.'),
  };
  const centre = {
    ...base,
    id: 'c',
    name: 'Maxwell Food Centre',
    category: 'food',
    dietKind: 'mixed',
  };
  const games = { ...base, id: 'g', name: 'Bowling session', category: 'games' };
  for (const [a, ok] of [
    [unknownCafe, false],
    [halalCafe, true],
    [porkPlace, false],
    [centre, false],
    [games, true],
  ]) {
    assert.equal(generateOptions(o, [a]).ok, ok, a.name);
  }
  const r = generateOptions(o, [unknownCafe]);
  assert.match(r.detail, /Dietary needs \(Halal\) removed 1 food venue/);
  const withNotes = generateOptions(o, [halalCafe]).options[0];
  assert.match(withNotes.dietNotes[0], /Halal/);
  // Vegan is stricter: a mixed venue is not assumed to be vegan-friendly; stricter tags cover looser needs.
  assert.equal(generateOptions(outing({ dietary: ['vegan'] }), [centre]).ok, false);
  assert.equal(
    dietaryFit({ category: 'food', diet: { tags: { vegetarian: 'yes' } } }, ['no-beef', 'no-pork'])
      .ok,
    true
  );
  assert.equal(
    dietaryFit({ category: 'food', diet: { tags: { halal: 'yes' } } }, ['no-beef']).ok,
    false
  );
  assert.deepEqual(cleanDietary(['halal', 'bogus', 'halal', 'no-beef']), ['halal', 'no-beef']);
});
test('dietary evidence must be near the venue name and negations are respected', () => {
  const far =
    'Warong Nasi sells nasi padang. ' + 'x '.repeat(400) + 'Other Stall is halal-certified.';
  assert.equal(assessText('Warong Nasi', far).tags.halal, 'unknown');
  assert.equal(assessText('A', 'A is halal-certified and we do not serve pork.').tags.halal, 'yes');
  assert.equal(assessText('A', 'A is a vegetarian restaurant.').tags['no-beef'], 'yes');
  assert.equal(
    assessText('Maxwell Food Centre', 'Maxwell Food Centre has many stalls').kind,
    'mixed'
  );
  const sources = [
    {
      id: 's1',
      url: 'https://venue.example/x',
      title: 'Warong Nasi',
      content: 'Warong Nasi in Bugis. Halal-certified. Adult admission S$18 per person.',
    },
  ];
  const [c] = validateCandidates(
    {
      activities: [
        {
          name: 'Warong Nasi',
          category: 'food',
          sourceId: 's1',
          area: 'Bugis',
          cost: null,
          priceQuote: '',
          durationMin: 60,
          reason: 'x',
        },
      ],
    },
    sources
  );
  assert.equal(c.diet.tags.halal, 'yes');
});

test('complete MRT list: every station is accepted and the page offers the same list', () => {
  assert.ok(MRT_STATIONS.length >= 143);
  for (const [name] of MRT_STATIONS)
    assert.ok(
      AREA_COORDS[name] ||
        AREA_COORDS[Object.keys(AREA_COORDS).find((k) => k.toLowerCase() === name.toLowerCase())],
      name
    );
  for (const n of [
    'Bedok South',
    'Sungei Bedok',
    'Xilin',
    'Punggol Coast',
    'Marina South Pier',
    'Haw Par Villa',
    'Tuas Link',
  ])
    assert.ok(AREA_COORDS[n], n);
  assert.deepEqual(AREA_COORDS['Orchard'], [1.304, 103.8318]); // original entries unchanged
  assert.ok(AREA_COORDS['Harbourfront'] && !AREA_COORDS['HarbourFront']);
  for (const [, lat, lng] of MRT_STATIONS)
    assert.ok(lat > 1.2 && lat < 1.5 && lng > 103.6 && lng < 104.1);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const block = html.match(/const AREAS = \[([\s\S]*?)\];/)[1];
  const areas = JSON.parse('[' + block.replace(/\/\/.*$/gm, '') + ']');
  assert.equal(new Set(areas).size, areas.length);
  for (const a of areas) assert.ok(AREA_COORDS[a], 'page area missing on server: ' + a);
  for (const old of ['Ang Mo Kio', 'Bedok', 'Bishan', 'Bugis', 'Harbourfront', 'Yishun'])
    assert.ok(areas.includes(old));
  assert.ok(areas.length >= 143);
});

test('price labels: free, verified, estimated, unavailable', () => {
  assert.equal(
    classifyPrice({ discovered: true, name: 'X', cost: 0, sourceUrl: 'https://a.example' }).status,
    'free'
  );
  assert.equal(
    classifyPrice({
      discovered: true,
      name: 'Gardens by the Bay',
      cost: 8,
      sourceUrl: 'https://www.gardensbythebay.com.sg/x',
    }).status,
    'verified'
  );
  assert.equal(
    classifyPrice({
      discovered: true,
      name: 'Nparks Garden',
      cost: 5,
      sourceUrl: 'https://www.nparks.gov.sg/x',
    }).status,
    'verified'
  );
  assert.equal(
    classifyPrice({
      discovered: true,
      name: 'Example Games',
      cost: 18,
      sourceUrl: 'https://www.tripadvisor.com.sg/x',
    }).status,
    'estimated'
  );
  assert.equal(
    classifyPrice({
      discovered: true,
      name: 'X',
      cost: null,
      costFloor: 10,
      sourceUrl: 'https://a.example',
    }).status,
    'estimated'
  );
  assert.equal(
    classifyPrice({ discovered: true, name: 'X', cost: null, costFloor: null }).status,
    'unavailable'
  );
  assert.equal(classifyPrice({ name: 'Sample', cost: 12 }).status, 'estimated');
  assert.equal(
    classifyPrice({
      name: 'Sample',
      cost: 0,
      priceStatus: 'free',
      priceSourceUrl: 'https://s.example',
    }).sourceUrl,
    'https://s.example'
  );
  assert.equal(
    isOfficialSource('https://singaporeguide.example/best', 'National Museum of Singapore'),
    false
  );
  const acts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'activities.json'), 'utf8'));
  assert.equal(acts.length, 32);
  for (const a of acts.filter((a) => a.priceStatus)) {
    assert.ok(a.priceSourceUrl.startsWith('https://') && a.priceCheckedOn);
    assert.ok(['free', 'verified', 'estimated'].includes(a.priceStatus));
  }
});

test('weather: Open-Meteo summary, advisory, out-of-range and failure handling', async () => {
  clearCache();
  const day = '2026-12-20',
    now = Date.parse('2026-12-19T05:00:00Z');
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.match(String(url), /api\.open-meteo\.com\/v1\/forecast/);
    assert.match(String(url), /start_date=2026-12-20/);
    return {
      ok: true,
      json: async () => ({
        hourly: {
          time: [`${day}T14:00`, `${day}T15:00`],
          temperature_2m: [30.2, 31.4],
          precipitation_probability: [70, 20],
          weather_code: [80, 3],
        },
      }),
    };
  };
  const park = { name: 'East Coast Park cycling', category: 'outdoors' };
  const w = await weatherFor(
    { date: day, startHour: 14, durationMin: 90, activity: park },
    { fetchImpl, now }
  );
  assert.equal(w.available, true);
  assert.equal(w.rainChance, 70);
  assert.match(w.summary, /30–31 °C/);
  assert.match(w.advisory, /indoor backup/);
  const indoor = await weatherFor(
    {
      date: day,
      startHour: 14,
      durationMin: 90,
      activity: { name: 'Bowling session', category: 'games' },
    },
    { fetchImpl, now }
  );
  assert.equal(indoor.advisory, null);
  assert.equal(calls, 1, 'second lookup for the same date uses the cache');
  const far = await weatherFor(
    { date: '2027-03-01', startHour: 10, durationMin: 60, activity: park },
    { fetchImpl, now }
  );
  assert.equal(far.available, false);
  assert.match(far.reason, /16 days/);
  assert.equal(
    await weatherFor(
      { date: '2026-12-01', startHour: 10, durationMin: 60, activity: park },
      { fetchImpl, now }
    ),
    null
  );
  clearCache();
  const down = await weatherFor(
    { date: day, startHour: 14, durationMin: 60, activity: park },
    {
      fetchImpl: async () => {
        throw new Error('offline');
      },
      now,
    }
  );
  assert.equal(down.available, false);
  assert.equal(summarise({ time: [], temperature_2m: [] }, day, 9, 60, park).available, false);
});

test('API: dietary saved and validated, MRT start accepted, hours/price/weather fields on options', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-feat-'));
  for (const f of [
    'server.js',
    'config.js',
    'planner.js',
    'hourly-planner.js',
    'discovery.js',
    'storage.js',
    'locations.js',
    'preference-match.js',
    'activities.json',
    'mrt-stations.js',
    'suitable-hours.js',
    'itinerary.js',
    'dietary.js',
    'pricing.js',
    'weather.js',
    'expenses.js',
  ])
    fs.copyFileSync(path.join(__dirname, '..', f), path.join(root, f));
  fs.cpSync(path.join(__dirname, '..', 'public'), path.join(root, 'public'), { recursive: true });
  const mock = path.join(root, 'mock.cjs');
  fs.writeFileSync(
    mock,
    `global.fetch=async(url)=>{ if(String(url).includes('tavily'))return {ok:false,status:432}; if(String(url).includes('open-meteo')){const d=new URL(url).searchParams.get('start_date');const time=[],t=[],p=[],c=[];for(let h=0;h<24;h++){time.push(d+'T'+String(h).padStart(2,'0')+':00');t.push(29);p.push(65);c.push(80);}
   return {ok:true,json:async()=>({hourly:{time,temperature_2m:t,precipitation_probability:p,weather_code:c}})};} throw new Error('no network in tests');};`
  );
  const port = 34000 + Math.floor(Math.random() * 900);
  const proc = spawn(process.execPath, ['--require', mock, 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      RENDER: 'false',
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      PORT: String(port),
      DATA_DIR: path.join(root, 'persistent'),
      GEMINI_API_KEY: 'test',
      GEMINI_API_KEY_BACKUP: '',
      TAVILY_API_KEY: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    proc.stdout.once('data', resolve);
    proc.once('exit', (c) => reject(Error('exit ' + c)));
  });
  t.after(async () => {
    if (proc.exitCode === null) {
      proc.kill();
      await new Promise((r) => proc.once('exit', r));
    }
    // Windows can keep the folder locked for a moment after the process exits (and OneDrive/antivirus may too), so retry.
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* temp folder cleanup is best effort */
    }
  });
  const api = async (method, ep, body) => {
    const r = await fetch(`http://localhost:${port}${ep}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: await r.json() };
  };
  const date = new Date(Date.now() + 8 * 3600000 + 86400000).toISOString().slice(0, 10);
  const c = (
    await api('POST', '/api/outings', {
      name: 'Feature test',
      organiser: 'Alex',
      dates: [date],
      slots: hours,
    })
  ).data;
  const j = (await api('POST', `/api/outings/${c.code}/join`, { name: 'Sam' })).data;
  const prefs = {
    budget: 100,
    availability: Array.from({ length: 15 }, (_, i) => 'w' + (i + 1)),
    startArea: 'Bedok South',
    maxTravel: 0,
    ratings: { food: 3, outdoors: 3, games: 3, arts: 3, sports: 3 },
    exclusions: [],
  };
  const bad = await api('PUT', `/api/outings/${c.code}/preferences`, {
    memberId: c.memberId,
    preferences: { ...prefs, startArea: 'Not a station' },
  });
  assert.equal(bad.status, 400);
  const saved = await api('PUT', `/api/outings/${c.code}/preferences`, {
    memberId: c.memberId,
    preferences: { ...prefs, dietary: ['halal', 'nonsense', 'no-beef'] },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.you.preferences.dietary, ['halal', 'no-beef']);
  assert.equal(
    (
      await api('PUT', `/api/outings/${c.code}/preferences`, {
        memberId: j.memberId,
        preferences: prefs,
      })
    ).status,
    200
  ); // older clients omit dietary
  assert.equal(
    JSON.stringify((await api('GET', `/api/outings/${c.code}?me=${j.memberId}`)).data).includes(
      'no-beef'
    ),
    false,
    'dietary needs stay private'
  );
  const gen = await api('POST', `/api/outings/${c.code}/generate`, {
    memberId: c.memberId,
    mode: 'web',
  });
  assert.equal(gen.status, 200);
  assert.equal(gen.data.status, 'voting');
  for (const o of gen.data.options) {
    assert.ok(['free', 'verified', 'estimated', 'unavailable'].includes(o.priceStatus), o.name);
    assert.ok(o.timingNote);
    assert.ok(o.weather && o.weather.available, 'weather attached');
    if (o.category === 'food') assert.ok(o.dietNotes.length >= 1);
    const h = Number(o.startTime.slice(0, 2));
    if (o.category === 'outdoors') assert.ok(h <= 9 || h >= 16, o.name + ' ' + o.startTime);
  }
  const outdoor = gen.data.options.find((o) => o.category === 'outdoors');
  if (outdoor) assert.match(outdoor.weather.advisory || '', /indoor backup/);
});

test('best suitable hour wins across different shared dates, not just the first date', () => {
  const a = { name: 'Bowling session', category: 'games', durationMin: 60 };
  const windows = [
    { date: '2026-12-20', slot: '12:00' },
    { date: '2026-12-21', slot: '14:00' },
  ];
  assert.equal(rankStarts(a, windows)[0].date, '2026-12-21');
});
test('web mixed venues and explicitly negated diets do not satisfy firm dietary needs', () => {
  const a = {
    category: 'food',
    discovered: true,
    diet: assessText('Food Hall', 'Food Hall has stalls.'),
  };
  assert.equal(dietaryFit(a, ['halal']).ok, false);
  assert.equal(assessText('Cafe', 'Cafe has no vegan options.').tags.vegan, 'no');
  assert.equal(assessText('Cafe', 'Cafe is vegetarian.').tags.vegetarian, 'yes');
});
