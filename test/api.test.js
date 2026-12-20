const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { spawn } = require('node:child_process');
test('complete app: web discovery, saved source snapshots, heat map, voting, restart, stale search and missing keys', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-ai-test-'));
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
    `global.fetch=async(url,req)=>{
 const fs=require('node:fs');
 if(fs.existsSync('provider-failure')){
    const [match,status]=fs.readFileSync('provider-failure','utf8').split(' ');
    if(url.includes(match))return {ok:false,status:Number(status)};
 }
 const missing=require('node:fs').existsSync('unknown-fixture');
 const three=fs.existsSync('three-fixture');
 if(url.endsWith('/extract')) return {ok:true,json:async()=>({results:[]})};
 if(url.includes('tavily')) return {ok:true,json:async()=>({results:[{url:'https://example.com/games',title:'Example Games',content:three?'Example Games in Bugis. Adult admission S$18 per person. Mystery Games in Bugis. Third Games in Bugis.':missing?'Example Games at Sentosa Cove.':'Example Games in Bugis. Adult admission S$18 per person.'}]})};
 await new Promise(r=>setTimeout(r,200));
 return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({activities:[{name:'Example Games',category:'games',area:missing?'Sentosa Cove':'Bugis',sourceId:'s1',cost:missing?null:18,priceQuote:missing?'':'Adult admission S$18 per person.',durationMin:90},...(three?['Mystery Games','Third Games'].map(name=>({name,category:'games',area:'Bugis',sourceId:'s1',cost:null,priceQuote:'',durationMin:90})):[])]})}}]})};};`
  );
  const port = 33000 + Math.floor(Math.random() * 1000);
  let proc;
  async function start(keys = true) {
    proc = spawn(process.execPath, ['--require', mock, 'server.js'], {
      cwd: root,
      env: {
        ...process.env,
        RENDER: 'false',
        SUPABASE_URL: '',
        SUPABASE_SECRET_KEY: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
        PORT: String(port),
        DATA_DIR: path.join(root, 'persistent'),
        GEMINI_API_KEY: keys ? 'fake-key' : '',
        GEMINI_API_KEY_BACKUP: '',
        TAVILY_API_KEY: keys ? 'fake-key' : '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      proc.stdout.once('data', resolve);
      proc.once('error', reject);
      proc.once('exit', (c) => reject(Error('Server exited ' + c)));
    });
  }
  async function stop() {
    if (proc && proc.exitCode === null) {
      proc.kill();
      await new Promise((r) => proc.once('exit', r));
    }
  }
  t.after(async () => {
    await stop();
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* temp folder cleanup is best effort on Windows */
    }
  });
  async function api(method, endpoint, body) {
    const r = await fetch(`http://localhost:${port}${endpoint}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: await r.json() };
  }
  async function create() {
    const c = (
      await api('POST', '/api/outings', {
        name: 'AI test',
        organiser: 'Alex',
        dates: ['2026-12-20'],
        slots: ['14:00', '15:00', '16:00'],
      })
    ).data;
    const url = '/api/outings/' + c.code;
    const j = (await api('POST', url + '/join', { name: 'Sam' })).data;
    const prefs = {
      budget: 30,
      availability: ['w1', 'w2'],
      startArea: 'Clementi',
      maxTravel: 0,
      ratings: { food: 3, outdoors: 4, games: 5, arts: 3, sports: 3 },
      exclusions: [],
    };
    for (const id of [c.memberId, j.memberId])
      assert.equal(
        (await api('PUT', url + '/preferences', { memberId: id, preferences: prefs })).status,
        200
      );
    return { c, j, url, prefs };
  }
  await start();
  {
    const c = (
      await api('POST', '/api/outings', {
        name: 'Per date',
        organiser: 'Alex',
        days: [
          { date: '2026-12-21', slots: ['19:00', '20:00'] },
          { date: '2026-12-20', slots: ['08:00', '09:00', '10:00'] },
        ],
      })
    ).data;
    const o = (await api('GET', '/api/outings/' + c.code + '?me=' + c.memberId)).data;
    assert.deepEqual(
      o.windows.map((w) => w.date + ' ' + w.slot),
      [
        '2026-12-20 08:00',
        '2026-12-20 09:00',
        '2026-12-20 10:00',
        '2026-12-21 19:00',
        '2026-12-21 20:00',
      ]
    );
    const bad = await api('POST', '/api/outings', {
      name: 'Bad',
      organiser: 'Alex',
      days: [{ date: '2026-12-20', slots: [] }],
    });
    assert.equal(bad.status, 400);
  }
  let { c, j, url, prefs } = await create();
  let view = (await api('GET', url + '?me=' + c.memberId)).data;
  assert.equal(view.groupAvailability.counts.w1, 2);
  assert.equal(fs.existsSync(path.join(root, 'persistent', 'data.json')), true);
  assert.equal(fs.existsSync(path.join(root, 'data.json')), false);
  assert.equal((await api('GET', '/healthz')).data.status, 'ok');
  assert.equal((await api('GET', url)).data.groupAvailability, null);
  assert.equal(
    (
      await api('POST', url + '/expenses', {
        memberId: c.memberId,
        title: 'Before confirmation',
        amount: '10',
        payer: 'Alex',
        participants: ['Alex', 'Sam'],
      })
    ).status,
    409
  );
  // New fields are validated, saved only in the member's own response, and used by filtering.
  assert.equal(
    (
      await api('PUT', url + '/preferences', {
        memberId: c.memberId,
        preferences: { ...prefs, activityCount: 5 },
      })
    ).status,
    400
  );
  assert.equal(
    (
      await api('PUT', url + '/preferences', {
        memberId: c.memberId,
        preferences: { ...prefs, meal: 'brunch' },
      })
    ).status,
    400
  );
  assert.equal(
    (
      await api('PUT', url + '/preferences', {
        memberId: c.memberId,
        preferences: { ...prefs, otherPreferences: 'x'.repeat(301) },
      })
    ).status,
    400
  );
  let saved = (
    await api('PUT', url + '/preferences', {
      memberId: c.memberId,
      preferences: { ...prefs, activityCount: 2, meal: 'meal', otherPreferences: 'Quiet place' },
    })
  ).data;
  assert.equal(saved.you.preferences.activityCount, 2);
  assert.equal(saved.you.preferences.meal, 'meal');
  assert.equal('maxDuration' in saved.you.preferences, false);
  assert.equal(saved.you.preferences.otherPreferences, 'Quiet place');
  const otherView = (await api('GET', url + '?me=' + j.memberId)).data;
  assert.equal(JSON.stringify(otherView).includes('Quiet place'), false);
  await api('PUT', url + '/preferences', {
    memberId: c.memberId,
    preferences: { ...prefs, activityCount: 1, meal: 'none', otherPreferences: '' },
  });
  let gen = await api('POST', url + '/generate', { memberId: c.memberId });
  assert.equal(gen.status, 200);
  assert.equal(gen.data.discovery.mode, 'web');
  assert.equal(gen.data.options[0].name, 'Example Games');
  assert.equal(gen.data.options[0].startTime, '14:00');
  assert.ok(gen.data.options[0].sourceUrl);
  const str = JSON.stringify(gen.data);
  assert.equal(str.includes('fake-key'), false);
  assert.equal(str.includes(j.memberId), false);
  assert.equal(
    (await api('PUT', url + '/vote', { memberId: c.memberId, optionId: 'o1' })).status,
    200
  );
  assert.equal(
    (await api('PUT', url + '/vote', { memberId: j.memberId, optionId: 'o1' })).status,
    200
  );
  assert.equal(
    (await api('POST', url + '/confirm', { memberId: c.memberId })).data.status,
    'confirmed'
  );
  const exp = await api('POST', url + '/expenses', {
    memberId: c.memberId,
    title: 'Dinner',
    amount: '33.01',
    payer: 'Alex',
    participants: ['Alex', 'Sam'],
  });
  assert.equal(exp.status, 201);
  assert.deepEqual(exp.data.expenses.transfers, [{ from: 'Sam', to: 'Alex', cents: 1650 }]);
  const expId = exp.data.expenses.entries[0].id;
  assert.equal((await api('GET', url)).data.expenses, null);
  assert.equal(
    (await api('GET', url + '?me=' + j.memberId)).data.expenses.entries[0].canDelete,
    false
  );
  assert.equal(
    (await api('DELETE', url + '/expenses/' + expId, { memberId: j.memberId })).status,
    403
  );
  assert.equal(
    (
      await api('POST', url + '/expenses', {
        memberId: j.memberId,
        title: 'Invalid',
        amount: '10.001',
        payer: 'Sam',
        participants: ['Alex'],
      })
    ).status,
    400
  );
  assert.equal(
    (
      await api('POST', url + '/expenses', {
        memberId: j.memberId,
        title: 'Invalid',
        amount: '10',
        payer: 'Sam',
        participants: ['Unknown'],
      })
    ).status,
    400
  );
  await stop();
  await start();
  view = (await api('GET', url + '?me=' + c.memberId)).data;
  assert.equal(view.options[0].name, 'Example Games');
  assert.equal(view.status, 'confirmed');
  assert.equal(view.expenses.totalCents, 3301);
  assert.equal(
    (await api('DELETE', url + '/expenses/' + expId, { memberId: c.memberId })).data.expenses
      .totalCents,
    0
  );
  // Regression from the user's run: missing costs and an unmapped area must be review-only.
  fs.writeFileSync(path.join(root, 'unknown-fixture'), 'yes');
  ({ c, j, url, prefs } = await create());
  await api('PUT', url + '/preferences', {
    memberId: c.memberId,
    preferences: { ...prefs, budget: 28, maxTravel: 30 },
  });
  gen = await api('POST', url + '/generate', { memberId: c.memberId, mode: 'web' });
  assert.equal(gen.status, 200);
  assert.equal(gen.data.status, 'collecting');
  assert.equal(gen.data.options.length, 0);
  assert.deepEqual(gen.data.discovery.review, []);
  fs.unlinkSync(path.join(root, 'unknown-fixture'));
  // Three distinct source-backed options, including two with unknown pricing, survive reload
  // and are voteable with explicit budget uncertainty (no fake zero-price).
  fs.writeFileSync(path.join(root, 'three-fixture'), 'yes');
  ({ c, j, url, prefs } = await create());
  await api('PUT', url + '/preferences', {
    memberId: c.memberId,
    preferences: { ...prefs, budget: 26 },
  });
  gen = await api('POST', url + '/generate', { memberId: c.memberId });
  assert.equal(gen.status, 200);
  assert.equal(gen.data.options.length, 3);
  assert.equal(gen.data.options[0].cost, 18);
  const unknown = gen.data.options.find((o) => o.cost === null);
  assert.equal(unknown.priceLabel, 'Unknown');
  assert.equal(unknown.conditionalBudget, true);
  assert.ok(unknown.priceSourceUrl);
  assert.match(unknown.budgetNote, /not verified/);
  await stop();
  await start();
  view = (await api('GET', url + '?me=' + c.memberId)).data;
  assert.equal(view.status, 'voting');
  assert.equal(view.options.length, 3);
  for (const id of [c.memberId, j.memberId])
    assert.equal(
      (await api('PUT', url + '/vote', { memberId: id, optionId: unknown.id })).status,
      200
    );
  assert.equal(
    (await api('POST', url + '/confirm', { memberId: c.memberId })).data.status,
    'confirmed'
  );
  fs.unlinkSync(path.join(root, 'three-fixture'));
  // The default is web. Only quota responses may switch to the backup automatically.
  for (const [i, spec] of [
    'tavily 432',
    'generativelanguage 429',
    'extract 429',
    'tavily 401',
    'generativelanguage 500',
  ].entries()) {
    ({ c, j, url, prefs } = await create());
    fs.writeFileSync(path.join(root, 'provider-failure'), spec);
    await api('PUT', url + '/preferences', {
      memberId: c.memberId,
      preferences: { ...prefs, budget: 21 + i },
    });
    const response = await api('POST', url + '/generate', { memberId: c.memberId });
    if (i < 3) {
      assert.equal(response.status, 200);
      assert.equal(response.data.discovery.fallback, 'quota');
      assert.equal(response.data.discovery.provider, i === 1 ? 'Gemini' : 'Tavily');
      assert.equal(response.data.status, 'voting');
      assert.ok(response.data.options.every((o) => !o.discovered && o.cost <= 21 + i));
      const guest = (await api('GET', url)).data;
      assert.equal(guest.options, undefined);
      const friend = (await api('GET', url + '?me=' + j.memberId)).data;
      assert.equal(friend.discovery.fallback, 'quota');
    } else assert.equal(response.status, i === 3 ? 503 : 502);
  }
  fs.unlinkSync(path.join(root, 'provider-failure'));
  // A fresh profile bypasses the search cache; concurrent edits must invalidate pending results.
  ({ c, j, url, prefs } = await create());
  await api('PUT', url + '/preferences', {
    memberId: j.memberId,
    preferences: { ...prefs, budget: 29 },
  });
  const pending = api('POST', url + '/generate', { memberId: c.memberId, mode: 'web' });
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(
    (await api('POST', url + '/generate', { memberId: c.memberId, mode: 'web' })).status,
    409
  );
  await api('PUT', url + '/preferences', {
    memberId: j.memberId,
    preferences: { ...prefs, budget: 25 },
  });
  assert.equal((await pending).status, 409);
  assert.equal((await api('GET', url + '?me=' + c.memberId)).data.status, 'collecting');
  // An unavailable member can submit zero blocks and receive a conflict without web calls.
  ({ c, j, url, prefs } = await create());
  assert.equal(
    (
      await api('PUT', url + '/preferences', {
        memberId: j.memberId,
        preferences: { ...prefs, availability: [] },
      })
    ).status,
    200
  );
  gen = await api('POST', url + '/generate', { memberId: c.memberId, mode: 'web' });
  assert.equal(gen.status, 200);
  assert.equal(gen.data.lastResult.dominant, 'time');
  assert.match(gen.data.discovery.message, /No web calls/);
  await stop();
  await start(false);
  ({ c, j, url } = await create());
  gen = await api('POST', url + '/generate', { memberId: c.memberId, mode: 'web' });
  assert.equal(gen.status, 503);
  assert.match(gen.data.error, /\.env/);
  ({ c, j, url } = await create());
  gen = await api('POST', url + '/generate', { memberId: c.memberId, mode: 'sample' });
  assert.equal(gen.status, 503);
  assert.match(gen.data.error, /\.env/);
});
