// =============================================================================
// LAST.FM STATION
// =============================================================================
// No Last.fm API call is left (its keys need Pro since 2026-12-01; the history comes from ListenBrainz). Only the web
// player's station remains, for the optional Last.fm username: it needs no key.
// Last.fm's personalized "recommended" station. The endpoint is undocumented and blocks cross-origin
// requests, so a Vercel function (api/lfm-station.js) fetches it; each call returns a different set of ~24 tracks
async function getLastFmStation(user) {
  const r = await fetch("/api/lfm-station?user=" + encodeURIComponent(user), { cache: "no-store" });
  if (!r.ok) throw new Error("Last.fm station unavailable");
  return r.json();
}
