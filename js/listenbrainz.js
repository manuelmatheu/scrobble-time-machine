// =============================================================================
// LISTENBRAINZ API
// =============================================================================
// The listening history, play counts and similar artists. Public reads need no key; the browser calls ListenBrainz directly.
// Listens are addressed by time (max_ts / min_ts), not by position: see the Library sampling in radio.js.

let lbBlockedUntil = 0;  // ListenBrainz's rate-limit window is spent until then (from X-RateLimit-Reset-In)
function lbBlockedFor() { return Math.max(0, lbBlockedUntil - Date.now()); }
function lbSleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// One request: the JSON body, or null for 204 (stats not computed yet). Errors carry .status (0 = network).
async function lbFetch(url) {
  const wait = lbBlockedFor();
  if (wait > 0 && wait <= LB_MAX_WAIT_MS) await lbSleep(wait);
  let r;
  try { r = await fetch(url); }
  catch (e) { throw Object.assign(new Error("ListenBrainz is not answering"), { status: 0 }); }
  const remaining = r.headers && r.headers.get("X-RateLimit-Remaining");
  if (r.status === 429 || remaining === "0") {
    const secs = parseFloat(r.headers && r.headers.get("X-RateLimit-Reset-In"));
    lbBlockedUntil = Date.now() + 1000 * (isNaN(secs) ? 10 : secs);
  }
  if (r.status === 204) return null;
  if (!r.ok) {
    const message = r.status === 404 ? "no such user" : r.status === 429 ? "ListenBrainz rate limit" : "ListenBrainz error";
    throw Object.assign(new Error(message), { status: r.status });
  }
  return r.json();
}

// A Spotify track id from a ListenBrainz field: a bare id or an open.spotify.com/track/ link
function lbSpotifyIdFrom(v) {
  if (!v || typeof v !== "string") return null;
  const m = v.match(/^https:\/\/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
  return m ? m[1] : null;
}

// ListenBrainz listens -> [{ artist, track, album, uts, spotifyId }], in the order given (newest first), without exact duplicates
function lbNormalizeListens(raw) {
  const out = [], seen = new Set();
  (Array.isArray(raw) ? raw : []).forEach(l => {
    const tm = l && l.track_metadata;
    const uts = l && parseInt(l.listened_at, 10);
    if (!tm || !tm.artist_name || !tm.track_name || !uts) return;
    const key = uts + "|" + tm.artist_name + "|" + tm.track_name;
    if (seen.has(key)) return;
    seen.add(key);
    const info = tm.additional_info || {};
    const mbids = tm.mbid_mapping && Array.isArray(tm.mbid_mapping.artist_mbids) ? tm.mbid_mapping.artist_mbids : [];
    out.push({ artist: tm.artist_name, track: tm.track_name, album: tm.release_name || "", uts,
      spotifyId: lbSpotifyIdFrom(info.spotify_id) || lbSpotifyIdFrom(info.origin_url),
      artistMbid: MBID_RE.test(String(mbids[0] || "")) ? mbids[0] : null });  // the first artist's MusicBrainz id, when mapped
  });
  return out;
}

const lbUser = user => LB_API + "/user/" + encodeURIComponent(user);
const lbStats = user => LB_API + "/stats/user/" + encodeURIComponent(user);

// Listens just before maxTs, or just after minTs (one of them), plus the span of the whole history
async function lbListens(user, opts) {
  const q = new URLSearchParams({ count: String(opts.count) });
  if (opts.maxTs) q.set("max_ts", String(opts.maxTs));
  else if (opts.minTs) q.set("min_ts", String(opts.minTs));
  const d = await lbFetch(lbUser(user) + "/listens?" + q);
  const p = (d && d.payload) || {};
  return { listens: lbNormalizeListens(p.listens), oldest: p.oldest_listen_ts || 0, latest: p.latest_listen_ts || 0 };
}

async function lbListenCount(user) {
  const d = await lbFetch(lbUser(user) + "/listen-count");
  return (d && d.payload && d.payload.count) || 0;
}

// Listens per year over the whole history, years with none left out; null while the stats are not computed
async function lbYearCounts(user) {
  const d = await lbFetch(lbStats(user) + "/listening-activity?range=all_time");
  if (!d) return null;
  return ((d.payload && d.payload.listening_activity) || [])
    .filter(r => r.listen_count > 0)
    .map(r => ({ year: parseInt(r.time_range, 10), from: r.from_ts, to: r.to_ts, count: r.listen_count }));
}

async function lbTopArtists(user, range, count, offset) {
  const d = await lbFetch(lbStats(user) + "/artists?" + new URLSearchParams({ range, count: String(count), offset: String(offset) }));
  if (!d) return null;
  const p = d.payload || {};
  return { artists: (p.artists || []).map(a => ({ name: a.artist_name, mbid: a.artist_mbid || null, plays: a.listen_count })), total: p.total_artist_count || 0 };
}

async function lbTopRecordings(user, range, count, offset) {
  const d = await lbFetch(lbStats(user) + "/recordings?" + new URLSearchParams({ range, count: String(count), offset: String(offset) }));
  if (!d) return null;
  const p = d.payload || {};
  return { recordings: (p.recordings || []).map(x => ({ artist: x.artist_name, track: x.track_name, plays: x.listen_count })), total: p.total_recording_count || 0 };
}

// Artists listened to alongside this one (best first)
async function lbSimilarArtists(mbid) {
  const d = await lbFetch(LB_LABS_API + "/similar-artists/json?artist_mbids=" + encodeURIComponent(mbid) + "&algorithm=" + LB_SIMILAR_ALGO);
  return (Array.isArray(d) ? d : []).filter(a => a && a.name).map(a => ({ name: a.name, mbid: a.artist_mbid || null }));
}

// An artist's most played songs on ListenBrainz (names, most played first)
async function lbArtistTopRecordings(mbid) {
  const d = await lbFetch(LB_API + "/popularity/top-recordings-for-artist/" + encodeURIComponent(mbid));
  return (Array.isArray(d) ? d : []).map(x => x && x.recording_name).filter(Boolean);
}

// MusicBrainz artist search: the best matches for a name, [{ id, name, score }]. MusicBrainz asks for one request a
// second, so calls are spaced out. Throws when MusicBrainz is busy or fails (it often answers 503).
let mbLastAt = 0;
async function mbSearchArtists(name, limit) {
  const at = Math.max(Date.now(), mbLastAt + 1100);  // reserve the slot first, so calls made together queue up
  mbLastAt = at;
  if (at > Date.now()) await lbSleep(at - Date.now());
  const r = await fetch("https://musicbrainz.org/ws/2/artist?" + new URLSearchParams({ query: 'artist:"' + name.replace(/"/g, "") + '"', fmt: "json", limit: String(limit) }));
  if (!r.ok) { const e = new Error("MusicBrainz HTTP " + r.status); e.status = r.status; throw e; }
  const d = await r.json();
  return (d && Array.isArray(d.artists) ? d.artists : []).map(a => ({ id: a.id, name: a.name, score: a.score }));
}
// An artist's id from its name (the best match), for Discover seeds that come from Spotify
async function mbArtistMbid(name) {
  const hits = await mbSearchArtists(name, 1);
  return (hits[0] && hits[0].id) || null;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { lbNormalizeListens, lbSpotifyIdFrom };
}
