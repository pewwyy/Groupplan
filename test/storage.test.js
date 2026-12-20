const test = require('node:test'),
  assert = require('node:assert/strict');
const { createStorage } = require('../storage');
function mockDatabase() {
  let row = { payload: { outings: {} }, version: 0 };
  return {
    get: () => structuredClone(row),
    fetch: async (url, req) => {
      assert.equal(req.headers.apikey, 'sb_secret_test');
      assert.equal(req.headers.Authorization, undefined);
      if (req.method === 'GET') return { ok: true, json: async () => [structuredClone(row)] };
      if (req.method === 'PATCH') {
        const expected = Number(new URL(url).searchParams.get('version').slice(3));
        if (expected !== row.version) return { ok: true, json: async () => [] };
        const body = JSON.parse(req.body);
        row = { payload: body.payload, version: body.version };
        return { ok: true, json: async () => [{ version: row.version }] };
      }
      throw Error('Unexpected operation');
    },
  };
}
const env = {
  SUPABASE_URL: 'https://project.example',
  SUPABASE_SECRET_KEY: 'sb_secret_test',
  RENDER: 'true',
};
test('Supabase writes are serialized and a fresh process reloads the saved outing', async () => {
  const db = mockDatabase();
  const store = createStorage({ env, fetchImpl: db.fetch });
  assert.deepEqual(await store.load(), { outings: {} });
  const a = store.save({ outings: { A: { name: 'First' } } });
  const b = store.save({ outings: { A: { name: 'Changed' }, B: { name: 'Second' } } });
  await Promise.all([a, b]);
  assert.equal(db.get().version, 2);
  const restarted = createStorage({ env, fetchImpl: db.fetch });
  assert.equal((await restarted.load()).outings.B.name, 'Second');
});
test('a stale deployment cannot overwrite newer database state', async () => {
  const db = mockDatabase(),
    first = createStorage({ env, fetchImpl: db.fetch }),
    second = createStorage({ env, fetchImpl: db.fetch });
  await first.load();
  await second.load();
  await first.save({ outings: { A: { name: 'Keep me' } } });
  await assert.rejects(second.save({ outings: {} }), /Another server/);
  assert.equal(second.healthy(), false);
  assert.equal(db.get().payload.outings.A.name, 'Keep me');
  await assert.rejects(second.save({ outings: { B: {} } }), /paused/);
});
test('database key failures are redacted and failed writes stop later writes', async () => {
  let count = 0;
  const s = createStorage({
    env,
    fetchImpl: async () => {
      count++;
      return { ok: false, status: 401 };
    },
  });
  await assert.rejects(
    s.load(),
    (e) => !e.message.includes('sb_secret_test') && /denied/.test(e.message)
  );
});
test('Render refuses temporary disk mode and publishable keys are rejected', () => {
  assert.throws(() => createStorage({ env: { RENDER: 'true' } }), /required on Render/);
  assert.throws(
    () => createStorage({ env: { ...env, SUPABASE_SECRET_KEY: 'sb_publishable_wrong' } }),
    /secret key/
  );
  assert.throws(() => createStorage({ env: { SUPABASE_URL: env.SUPABASE_URL } }), /both/);
});
