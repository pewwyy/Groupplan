// Price labels shown with every option: free / verified / estimated / unavailable.
//  free        - explicit free admission (official page for curated data; explicit "free entry" quote for web results)
//  verified    - a specific SGD per-person price taken from the venue's or an official government page
//  estimated   - sample-dataset figure, a "from" price, or a price quoted only by a non-official page
//  unavailable - no usable price; never treated as zero
// This only labels evidence. Budget filtering and ranking are unchanged.
const LABELS = {
  free: 'Free',
  verified: 'Verified (official page)',
  estimated: 'Estimated',
  unavailable: 'Unknown',
};
const NOT_OFFICIAL =
  /(^|\.)(tripadvisor|klook|getyourguide|viator|trip|agoda|expedia|booking|wikipedia|reddit|facebook|instagram|tiktok|youtube|pinterest|medium|blogspot|wordpress|substack|honeycombers|timeout|thesmartlocal|mustsharenews|sethlui|danielfooddiary|burpple|hungrygowhere|yelp|lonelyplanet)\./i;
const OFFICIAL_ALWAYS = /(^|\.)(gov\.sg)$/i;

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}
const alnum = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

// A source counts as official when it is a gov.sg page, or the site's own domain name matches the venue
// name (e.g. gardensbythebay.com.sg for "Gardens by the Bay"). Heuristic: the UI still links the source.
function isOfficialSource(url, venueName) {
  const host = hostOf(url);
  if (!host || NOT_OFFICIAL.test(host + '.')) return false;
  if (OFFICIAL_ALWAYS.test(host)) return true;
  const label = host
    .split('.')
    .filter((p) => !['com', 'sg', 'org', 'net', 'co', 'edu', 'gov', 'www'].includes(p))
    .join('');
  const name = alnum(venueName);
  if (label.length < 5 || !name) return false;
  return name.includes(label) || (name.length >= 8 && label.includes(name));
}

function classifyPrice(a) {
  const finite = Number.isFinite(a.cost);
  const sourceUrl = a.priceSourceUrl || a.sourceUrl || null;
  // Curated entries carry an explicit label and the official page it came from.
  if (a.priceStatus && LABELS[a.priceStatus]) {
    return {
      status: a.priceStatus,
      label: LABELS[a.priceStatus],
      sourceUrl: a.priceSourceUrl || null,
      checkedOn: a.priceCheckedOn || null,
      note: a.priceNote || null,
    };
  }
  if (a.discovered) {
    if (finite && Number.isFinite(a.costMin) && a.costMin < a.cost)
      return {
        status: 'estimated',
        label: 'Estimated range',
        sourceUrl,
        checkedOn: null,
        note: 'Source-backed approximate spending range. Check current prices, any mandatory fees and menu choices.',
      };
    if (finite && a.cost === 0 && a.priceAssumedFree)
      return {
        status: 'free',
        label: 'Free (public place)',
        sourceUrl,
        checkedOn: null,
        note: 'Free to enter according to the AI’s general knowledge of this public place; no retrieved source confirms it. Paid attractions inside may still charge.',
      };
    if (finite && a.cost === 0)
      return {
        status: 'free',
        label: LABELS.free,
        sourceUrl,
        checkedOn: null,
        note: 'Source states free admission.',
      };
    if (finite) {
      if (a.category === 'food')
        return {
          status: 'estimated',
          label: 'Estimated meal price',
          sourceUrl,
          checkedOn: null,
          note: 'Approximate meal spending; extras and charges may vary.',
        };
      const official = isOfficialSource(sourceUrl, a.name);
      return {
        status: official ? 'verified' : 'estimated',
        label: official ? LABELS.verified : LABELS.estimated,
        sourceUrl,
        checkedOn: null,
        note: official
          ? 'Quoted on what looks like the venue or a government page. Prices can change; check before paying.'
          : 'Quoted by a page that does not look official. Treat as an estimate.',
      };
    }
    if (Number.isFinite(a.costFloor))
      return {
        status: 'estimated',
        label: 'Unknown total (starting price only)',
        sourceUrl,
        checkedOn: null,
        note: 'Only a starting ("from") price was found.',
      };
    return {
      status: 'unavailable',
      label: LABELS.unavailable,
      sourceUrl,
      checkedOn: null,
      note: 'No usable price found. Check the linked venue information before committing.',
    };
  }
  if (finite)
    return {
      status: 'estimated',
      label: LABELS.estimated,
      sourceUrl: null,
      checkedOn: null,
      note: 'Sample-dataset figure, not checked against an official page.',
    };
  return {
    status: 'unavailable',
    label: LABELS.unavailable,
    sourceUrl: null,
    checkedOn: null,
    note: null,
  };
}

module.exports = { LABELS, classifyPrice, isOfficialSource };
