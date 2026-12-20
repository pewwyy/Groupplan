// Conservative lexical relevance, never proof that a requirement is satisfied.
const STOP = new Set(
  'a an the and or to for of with want wants would like prefer please somewhere something place places activity activities go going do doing hopping hop cafe cafes'.split(
    ' '
  )
);
function words(s) {
  return [
    ...new Set(
      String(s || '')
        .toLowerCase()
        .match(/[a-z0-9]+/g) || []
    ),
  ].filter((w) => w.length > 2 && !STOP.has(w));
}
function noteScore(outing, activity) {
  const evidence = words((activity.name || '') + ' ' + (activity.sourceExcerpt || ''));
  return outing.members.reduce((sum, m) => {
    const keys = words(m.preferences?.otherPreferences);
    return sum + (keys.length && keys.some((w) => evidence.includes(w)) ? 1 : 0);
  }, 0);
}
module.exports = { words, noteScore };
