const test = require('node:test'),
  assert = require('node:assert/strict');
const { createLocationResolver, parseCatalogue, matchPlace } = require('../locations');
const { travelEstimate } = require('../planner');
const fixture = {
  type: 'FeatureCollection',
  features: [
    {
      geometry: { type: 'Point', coordinates: [103.85, 1.306] },
      properties: {
        NAME: 'Tekka Market',
        ADDRESSBUILDINGNAME: 'TEKKA CENTRE',
        ADDRESS_MYENV: 'Example test address',
        STATUS: 'Existing',
      },
    },
  ],
};
test('government catalogue parses valid Singapore points and matches Tekka naming variants', () => {
  const records = parseCatalogue(fixture);
  assert.equal(records.length, 1);
  assert.equal(matchPlace('Tekka Centre', records).lat, 1.306);
  const bad = structuredClone(fixture);
  bad.features[0].geometry.coordinates = [0, 0];
  assert.equal(parseCatalogue(bad).length, 0);
});
test('ambiguous branches are not silently resolved to the first result', () => {
  assert.equal(
    matchPlace('Example Cafe', [
      { names: ['Example Cafe'], lat: 1.3, lng: 103.8 },
      { names: ['Example Cafe'], lat: 1.4, lng: 103.9 },
    ]),
    null
  );
});
test('key-free dataset lookup supplies destination coordinates, persists and reuses cached records', async () => {
  let count = 0;
  const resolver = createLocationResolver({
    fetchImpl: async (url) => {
      count++;
      return {
        ok: true,
        json: async () =>
          url.includes('poll-download')
            ? { code: 0, data: { url: 'https://assets.data.gov.sg/test.json' } }
            : fixture,
      };
    },
    oneMapToken: '',
  });
  const state = {};
  const candidate = {
    name: 'Tekka Centre',
    area: 'Tekka Centre',
    lat: null,
    lng: null,
    warnings: ['Location was not stated clearly; travel fit is unverified.'],
  };
  const r = await resolver.enrich([candidate], { state });
  assert.equal(r.activities[0].locationBasis, 'government venue point');
  assert.equal(count, 2);
  assert.ok(travelEstimate('Clementi', r.activities[0]).minutes > 0);
  await resolver.enrich([candidate], { state });
  assert.equal(count, 2);
  assert.ok(state.locationCatalogue.records.length);
});
test('dataset unavailable: explicit sample area centres work and unknown places remain unknown', async () => {
  const resolver = createLocationResolver({
    fetchImpl: async () => {
      throw Error('Offline');
    },
    oneMapToken: '',
  });
  const r = await resolver.enrich(
    [
      { name: 'Gardens by the Bay', area: 'Marina Bay', lat: null, lng: null },
      { name: 'Unknown branch', area: 'Unknown', lat: null, lng: null },
    ],
    { references: [{ area: 'Marina Bay', lat: 1.2816, lng: 103.8636 }] }
  );
  assert.equal(r.activities[0].locationBasis, 'approximate area centre');
  assert.ok(travelEstimate('Clementi', r.activities[0]));
  assert.equal(travelEstimate('Clementi', r.activities[1]), null);
});
test('optional OneMap resolves a matching venue but rejects out-of-country data', async () => {
  const resolver = createLocationResolver({
    oneMapToken: 'fake-token',
    fetchImpl: async (url, req) => {
      if (!url.includes('onemap')) throw Error('Dataset offline');
      assert.equal(req.headers.Authorization, 'fake-token');
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              BUILDING: 'Example Venue',
              ADDRESS: 'Test address',
              LATITUDE: '1.3',
              LONGITUDE: '103.8',
            },
            { BUILDING: 'Invalid Venue', LATITUDE: '51', LONGITUDE: '0' },
          ],
        }),
      };
    },
  });
  const r = await resolver.enrich([
    { name: 'Example Venue', area: 'Unknown', lat: null, lng: null },
    { name: 'Invalid Venue', area: 'Unknown', lat: null, lng: null },
  ]);
  assert.equal(r.activities[0].locationBasis, 'OneMap venue point');
  assert.equal(r.activities[1].lat, null);
});
test('travel time is marked as an approximation and invalid origins stay unknown', () => {
  const e = travelEstimate('Clementi', { lat: 1.3, lng: 103.85 });
  assert.ok(Number.isFinite(e.minutes) && e.minutes >= 10);
  assert.match(e.method, /approximation/);
  assert.equal(travelEstimate('No origin', { lat: 1.3, lng: 103.85 }), null);
});
test('MRT suffix resolves only an exact known area, without guessing unfamiliar stations', async () => {
  const resolver = createLocationResolver({
    fetchImpl: async () => {
      throw Error('offline');
    },
    oneMapToken: '',
  });
  const r = await resolver.enrich([
    { name: 'Example Gallery', area: 'City Hall MRT', lat: null, lng: null },
    { name: 'Unknown', area: 'Unknown MRT', lat: null, lng: null },
  ]);
  assert.equal(r.activities[0].locationBasis, 'approximate area centre');
  assert.ok(r.activities[0].lat > 1);
  assert.equal(r.activities[1].lat, null);
});
