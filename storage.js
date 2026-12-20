const fs = require('node:fs');
const path = require('node:path');
class StorageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StorageError';
    this.status = 503;
  }
}
function validPayload(v) {
  return (
    v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    v.outings &&
    typeof v.outings === 'object' &&
    !Array.isArray(v.outings)
  );
}
function createStorage({ env = process.env, fetchImpl = fetch, root = __dirname } = {}) {
  const url = env.SUPABASE_URL?.trim();
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!!url !== !!key)
    throw new StorageError('Set both SUPABASE_URL and SUPABASE_SECRET_KEY, then restart.');
  if (env.RENDER === 'true' && !url)
    throw new StorageError(
      'Supabase is required on Render so outings are not saved to temporary disk. Add SUPABASE_URL and SUPABASE_SECRET_KEY.'
    );
  let endpoint,
    version = 0,
    failed = false,
    queue = Promise.resolve();
  const headers = { 'Content-Type': 'application/json' };
  if (url) {
    let base;
    try {
      base = new URL(url);
    } catch {
      throw new StorageError('SUPABASE_URL must be the HTTPS project URL.');
    }
    if (
      base.protocol !== 'https:' ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash
    )
      throw new StorageError('Use the Supabase HTTPS project URL without a path or query string.');
    endpoint = base.origin + '/rest/v1/groupplan_state';
    headers.apikey = key;
    if (key.startsWith('eyJ')) {
      let claims;
      try {
        claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
      } catch {}
      if (claims?.role !== 'service_role')
        throw new StorageError('Use a server-only secret key, not an anon/publishable key.');
      headers.Authorization = 'Bearer ' + key;
    } else if (!key.startsWith('sb_secret_'))
      throw new StorageError(
        'Use the Supabase server-only secret key (sb_secret_...), not a publishable key.'
      );
  }
  const dir = path.resolve(env.DATA_DIR || root),
    file = path.join(dir, 'data.json');
  async function request(method, suffix = '', body) {
    let res;
    try {
      res = await fetchImpl(endpoint + suffix, {
        method,
        headers: { ...headers, Prefer: 'return=representation' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new StorageError('Cannot reach Supabase. Check project availability and SUPABASE_URL.');
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403)
        throw new StorageError(
          'Supabase denied database access. Check the server secret key and SQL setup.'
        );
      if (res.status === 404)
        throw new StorageError(
          'Supabase table was not found. Run supabase-setup.sql in the correct project.'
        );
      throw new StorageError(
        `Supabase storage request failed (HTTP ${res.status}). Check the SQL setup and project status.`
      );
    }
    try {
      return await res.json();
    } catch {
      throw new StorageError('Supabase returned an unreadable database response.');
    }
  }
  async function load() {
    if (!endpoint) {
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.existsSync(file)) return { outings: {} };
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        throw new StorageError(
          'Local data.json is unreadable. Restore a valid backup instead of overwriting it.'
        );
      }
      if (!validPayload(data)) throw new StorageError('Local data.json has an unexpected format.');
      return data;
    }
    let rows = await request('GET', '?id=eq.main&select=payload,version');
    if (!Array.isArray(rows)) throw new StorageError('Unexpected Supabase row response.');
    if (!rows.length) {
      // Normal SQL setup already inserts main. This covers an intentionally empty table.
      try {
        await request('POST', '', [{ id: 'main', payload: { outings: {} }, version: 0 }]);
      } catch (error) {
        // A second instance may have created main. Re-read without overwriting it.
        rows = await request('GET', '?id=eq.main&select=payload,version');
        if (!rows.length) throw error;
      }
      if (!rows.length) rows = await request('GET', '?id=eq.main&select=payload,version');
    }
    const row = rows[0];
    if (!row || !validPayload(row.payload) || !Number.isSafeInteger(row.version) || row.version < 0)
      throw new StorageError('Stored Supabase state is invalid. Restore a valid backup.');
    version = row.version;
    return row.payload;
  }
  function save(data) {
    const snapshot = JSON.stringify(data);
    const work = queue.then(async () => {
      if (failed)
        throw new StorageError(
          'Storage is paused after a failed write. Restart the service to reload saved data.'
        );
      try {
        if (!endpoint) {
          fs.writeFileSync(file + '.tmp', snapshot);
          fs.renameSync(file + '.tmp', file);
          return;
        }
        const next = version + 1;
        const rows = await request('PATCH', `?id=eq.main&version=eq.${version}&select=version`, {
          payload: JSON.parse(snapshot),
          version: next,
          updated_at: new Date().toISOString(),
        });
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0].version !== next)
          throw new StorageError(
            'Another server changed the saved state. Restart this service before editing again.'
          );
        version = next;
      } catch (error) {
        failed = true;
        throw error instanceof StorageError
          ? error
          : new StorageError('Could not save outing data. Check storage and restart the service.');
      }
    });
    queue = work.catch(() => {});
    return work;
  }
  return { load, save, healthy: () => !failed, mode: endpoint ? 'supabase' : 'local' };
}
module.exports = { createStorage, StorageError };
