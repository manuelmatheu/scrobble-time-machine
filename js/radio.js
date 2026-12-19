// =============================================================================
// LIBRARY RADIO - pure helpers (no globals, no DOM; unit-tested with node)
// =============================================================================

// Random 1-based position in the user's scrobble history. With limit=1, Last.fm's
// "page" parameter is an index into the scrobbles, so this is uniform over history.
// Library sampling. ListenBrainz finds listens by time, not by position: a random time is picked, each year weighted by how
// much was played in it, and the listens just before it are read. A weight row is { from, to, count } (unix seconds, inclusive).
function radioPickTime(weights, rand) {
  rand = rand || Math.random;
  const sum = weights.reduce((a, w) => a + w.count, 0);
  let x = rand() * sum, row = weights[weights.length - 1];
  for (const w of weights) { if (x < w.count) { row = w; break; } x -= w.count; }
  return row.from + Math.min(row.to - row.from, Math.floor(rand() * (row.to - row.from + 1)));
}

// The weight rows for a session: years (from ListenBrainz stats, or null when they are not computed) clipped to the span of
// the history; one year keeps only its own row. Without stats the whole span (or the year inside it) is one row. rest: the
// listens the stats have not counted yet, before the counted years ({ from, to, count }, or null): one more row, and a year
// inside it that the stats do not know is a uniform row of its own.
function radioWeightsFor(years, year, span, rest) {
  const clip = (from, to, count) => {
    const f = Math.max(from, span.oldest), t = Math.min(to, span.latest);
    return f <= t ? [{ from: f, to: t, count }] : [];
  };
  if (!years) {
    if (!year) return clip(span.oldest, span.latest, 1);
    const yr = radioYearRange(year);
    return clip(yr.from, yr.to, 1);
  }
  const rows = [].concat(...years.filter(y => !year || y.year === year).map(y => clip(y.from, y.to, y.count)));
  if (!year) return rest ? rows.concat(clip(rest.from, rest.to, rest.count)) : rows;
  if (rows.length || !rest) return rows;
  const yr = radioYearRange(year);
  return yr.to >= rest.from && yr.from <= rest.to ? clip(yr.from, yr.to, 1) : [];
}

// One random listen among those inside range (all of them without a range), as a Library pick; null when none is inside
function radioPickFromListens(listens, range, rand) {
  const inside = (listens || []).filter(l => !range || (l.uts >= range.from && l.uts <= range.to));
  if (!inside.length) return null;
  const l = inside[Math.floor((rand || Math.random)() * inside.length)];
  return { artist: l.artist, track: l.track, album: l.album, page: null, year: new Date(l.uts * 1000).getFullYear(), spotifyId: l.spotifyId || null, artistMbid: l.artistMbid || null };
}

function radioTrackKey(artist, track) {
  return (artist + "||" + track).toLowerCase();
}

// "1 time", "62 times"
function radioPlaysText(n) {
  return n.toLocaleString("en-US") + (n === 1 ? " time" : " times");
}

// "You've listened to <artist> N times and <track> M times." (empty when the artist count is unknown)
function radioStatsHtml(artist, artistPlays, track, trackPlays, esc) {
  esc = esc || (s => s);
  if (artistPlays === null || artistPlays === undefined) return "";
  let s = "You've listened to <strong>" + esc(artist) + "</strong> " + radioPlaysText(artistPlays);
  if (trackPlays !== null && trackPlays !== undefined) s += " and <strong>" + esc(track) + "</strong> " + radioPlaysText(trackPlays);
  return s + ".";
}

// A name as play counts are keyed: case, accents, curly quotes, extra spaces, a leading "the" and remaster / version tags do
// not count ("The Beatles" = "beatles", "Song - 2011 Remaster" = "song", "Don’t" = "Don't"), so a song played often is
// recognised from any source. A live version is a different recording: "Song - Live Version" stays apart.
function radioNameKey(s) {
  return String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .toLowerCase().replace(/\s+/g, " ").trim()
    .replace(/ - ([^-]*)$/, (m, tail) => /\b(remaster(ed)?|version|mono|stereo)\b/.test(tail) && !/\blive\b/.test(tail) ? "" : m)
    .replace(/ [(\[][^)\]]*\bremaster(ed)?\b[^)\]]*[)\]]$/, "")
    .trim().replace(/^the /, "");
}


// How long until Spotify lets searches through again, as words ("30 seconds", "2 minutes", "2 hours")
function radioRateLimitText(ms) {
  if (ms <= 0) return "a moment";
  const secs = Math.ceil(ms / 1000);
  if (secs <= 90) return secs + (secs === 1 ? " second" : " seconds");
  const mins = Math.ceil(secs / 60);
  if (mins < 90) return mins + " minutes";
  const hours = Math.ceil(mins / 60);
  return hours + (hours === 1 ? " hour" : " hours");
}

// ===== Library options: one year, and moments =====
// Unix-second bounds of a calendar year in local time; null for 0 (every year)
function radioYearRange(year) {
  if (!year) return null;
  return { from: Math.floor(new Date(year, 0, 1).getTime() / 1000), to: Math.floor(new Date(year + 1, 0, 1).getTime() / 1000) - 1 };
}

// A moment: the run of listens around one point with no silence longer than gapS, oldest first, at most max tracks.
// list is listens (newest first), at the index of the random point in it. null when nothing is usable.
function radioMomentFromTracks(list, at, gapS, max) {
  const items = [];
  (Array.isArray(list) ? list : []).forEach((t, i) => {
    if (t && t.artist && t.track && t.uts) items.push({ i, artist: t.artist, track: t.track, album: t.album || "", uts: t.uts, spotifyId: t.spotifyId || null, artistMbid: t.artistMbid || null });
  });
  if (!items.length) return null;
  items.sort((a, b) => a.uts - b.uts || b.i - a.i);
  let p = 0, best = Infinity;
  items.forEach((x, k) => { const d = Math.abs(x.i - at); if (d < best) { best = d; p = k; } });
  let s = p, e = p;
  while (s > 0 && items[s].uts - items[s - 1].uts <= gapS) s--;
  while (e < items.length - 1 && items[e + 1].uts - items[e].uts <= gapS) e++;
  if (e - s + 1 > max) { s = Math.max(s, Math.min(p, e - max + 1)); e = s + max - 1; }  // too long: start at the point
  const run = items.slice(s, e + 1).map(x => ({ artist: x.artist, track: x.track, album: x.album, uts: x.uts, spotifyId: x.spotifyId, artistMbid: x.artistMbid }));
  return { tracks: run, start: run[0].uts, end: run[run.length - 1].uts };
}

// "Tuesday, March 11, 2014 · evening" (the moment panel) and "Mar 11, 2014" (the chips)
function radioMomentLabel(uts) {
  const d = new Date(uts * 1000), h = d.getHours();
  const part = h < 5 ? "night" : h < 12 ? "morning" : h < 18 ? "afternoon" : h < 23 ? "evening" : "night";
  return d.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }) + " · " + part;
}
function radioMomentChip(uts) {
  return new Date(uts * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}
function radioClock(uts) {
  return new Date(uts * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}
// The moment panel's line: how many songs, and when
function radioMomentMeta(m) {
  if (!m) return "";
  if (m.size === 1) return "1 song you played at " + radioClock(m.start) + ".";
  return m.size + " songs you played between " + radioClock(m.start) + " and " + radioClock(m.end) + ", in that order.";
}

// Home card headline for the picked station and Library options
function radioHomeHeadline(station, how, year) {
  if (station !== "library") return RADIO_STATIONS[station].headline;
  if (how === "moments") return year ? "Back in " + year + ", as you played it." : "Your past, one moment at a time.";
  return year ? "Your " + year + ", shuffled." : RADIO_STATIONS.library.headline;
}
// Radio view title: the station, plus the Library options in use
function radioSessionTitle(station, how, year) {
  let t = RADIO_STATIONS[station].title;
  if (station === "library") { if (how === "moments") t += " · Moments"; if (year) t += " · " + year; }
  return t;
}

// How many matched tracks come after currentUri (Infinity when it is not ours)
function radioRemaining(matched, count, currentUri) {
  let found = false, after = 0;
  for (let i = 0; i < count; i++) {
    const u = matched[i];
    if (!u) continue;
    if (found) after++; else if (u === currentUri) found = true;
  }
  return found ? after : Infinity;
}

// Matched URIs from currentUri onward (everything when currentUri is null)
function radioUrisFrom(matched, count, currentUri) {
  const uris = [];
  let started = !currentUri;
  for (let i = 0; i < count; i++) {
    const u = matched[i];
    if (!u) continue;
    if (!started && u === currentUri) started = true;
    if (started) uris.push(u);
  }
  return uris;
}

function radioShouldRefill(s, lowWater) {
  return !!s.active && !s.refilling && !s.exhausted && s.remaining <= lowWater;
}

// More from <artist>: put entries ([{ uri, meta }]) right after idx; the songs after it move down. The queue's maps are keyed
// by index (sparse), so they are rebuilt; returns { matched, meta, count } and leaves the inputs alone.
function radioShiftInsert(matched, meta, count, idx, entries) {
  const n = entries.length, m2 = {}, t2 = {};
  for (let i = 0; i < count; i++) {
    const j = i > idx ? i + n : i;
    if (matched[i] !== undefined) m2[j] = matched[i];
    if (meta[i] !== undefined) t2[j] = meta[i];
  }
  entries.forEach((e, k) => { m2[idx + 1 + k] = e.uri; t2[idx + 1 + k] = e.meta; });
  return { matched: m2, meta: t2, count: count + n };
}

// More from <artist>: the songs to try, in order. played: [{ track, plays }] by that artist, most played first; top: the
// artist's top song names. Library starts with songs you played, Discover with top songs you did not, Mix alternates
// (played first); whichever runs short, the other goes on. Each name once. -> [{ track, fromPast }]
function radioMoreOrder(played, top, station) {
  const playedKeys = new Set(played.map(p => radioNameKey(p.track)));
  const mine = played.map(p => ({ track: p.track, fromPast: true }));
  const fresh = top.filter(t => !playedKeys.has(radioNameKey(t))).map(t => ({ track: t, fromPast: false }));
  let list;
  if (station === "discover") list = fresh.concat(mine);
  else if (station === "mix") {
    list = [];
    for (let k = 0; k < Math.max(mine.length, fresh.length); k++) { if (mine[k]) list.push(mine[k]); if (fresh[k]) list.push(fresh[k]); }
  } else list = mine.concat(fresh);
  const seen = new Set();
  return list.filter(c => { const k = radioNameKey(c.track); if (!k || seen.has(k)) return false; seen.add(k); return true; });
}

// ===== Stations =====
const RADIO_STATIONS = {
  library: { blurb: "Your own listens: songs or whole moments, any year or one", eyebrow: "Library radio", headline: "Your library, shuffled across every year.", title: "Library radio", button: "Start Library radio" },
  discover: { blurb: "New music from artists like yours, and Last.fm's picks if you add your Last.fm name", eyebrow: "Discover radio", headline: "New music, picked from your taste.", title: "Discover radio", button: "Start Discover radio" },
  mix: { blurb: "Your past, with new music woven in", eyebrow: "Mix radio", headline: "Your past, with new music woven in.", title: "Mix radio", button: "Start Mix radio" }
};

// Mix: which source the next track comes from. A pattern per balance, repeated.
const MIX_PATTERNS = {
  "mostly-past": ["past", "past", "past", "new"],
  "balanced": ["past", "new"],
  "mostly-new": ["new", "new", "new", "past"]
};
function mixKindAt(balance, cursor) {
  const p = MIX_PATTERNS[balance] || MIX_PATTERNS.balanced;
  return p[((cursor % p.length) + p.length) % p.length];
}

// Last.fm station JSON -> [{ artist, track }] (entries without a title or artist are dropped)
function discoverParseStation(data) {
  const list = data && Array.isArray(data.playlist) ? data.playlist : [];
  const out = [];
  for (const t of list) {
    const artist = t && t.artists && t.artists[0] && t.artists[0].name;
    if (t && typeof t.name === "string" && t.name && typeof artist === "string" && artist) out.push({ artist, track: t.name });
  }
  return out;
}
// Take `ratio` items of a for every item of b, then whatever is left
function discoverInterleave(a, b, ratio) {
  const out = [], r = Math.max(1, ratio || 1), x = a.slice(), y = b.slice();
  while (x.length || y.length) {
    for (let i = 0; i < r && x.length; i++) out.push(x.shift());
    if (y.length) out.push(y.shift());
  }
  return out;
}
function discoverShuffle(list, rand) {
  const a = list.slice(), rnd = rand || Math.random;
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// What a candidate is to you: "skip" (you played the song), "new-artist" (never played the artist),
// "new-song" (an artist you play, a song you have not) or "unknown" (the lookups failed: not a reason to drop it)
function discoverVerdict(artistPlays, trackPlays) {
  if (trackPlays !== null && trackPlays !== undefined && trackPlays > 0) return "skip";
  if (artistPlays === null || artistPlays === undefined) return "unknown";
  return artistPlays === 0 ? "new-artist" : "new-song";
}
// The artist panel's first lines for a Discover track; "" when there is nothing to say
function discoverStatsHtml(artist, artistPlays, kind, source, esc) {
  esc = esc || (s => s);
  let s = "";
  if (kind === "new-artist") s = "<strong>New to you.</strong> You have never played <strong>" + esc(artist) + "</strong>.";
  else if (kind === "new-song" && artistPlays > 0) s = "<strong>New song.</strong> You've listened to <strong>" + esc(artist) + "</strong> " + radioPlaysText(artistPlays) + ", never this one.";
  if (source === "Last.fm pick") s += (s ? " " : "") + "Picked for you by Last.fm.";
  else if (/^Similar to /.test(source || "")) s += (s ? " " : "") + "Similar to <strong>" + esc(source.slice(11)) + "</strong>, who you listen to lately.";
  return s;
}

// REST fallback for the radio controls when the SDK is not driving playback
function radioTransportRequest(action, paused) {
  if (action === "toggle") return { method: "PUT", path: paused ? "/me/player/play" : "/me/player/pause" };
  if (action === "next") return { method: "POST", path: "/me/player/next" };
  if (action === "prev") return { method: "POST", path: "/me/player/previous" };
  return null;
}

function radioCoverUrl(hit, size) {
  const im = hit && hit.album && hit.album.images;
  if (!im || !im.length) return "";
  const pick = size === "medium" ? (im[1] || im[0]) : (im[im.length - 1] || im[0]);
  return pick.url || "";
}

// =============================================================================
// LIBRARY RADIO - engine (uses globals from config.js, spotify.js, player.js)
// =============================================================================
function radioSleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// One Library pick: the listens just before a random time, one of them at random. When none is inside the range (the time
// fell before the year's first listen), the listens just after it.
async function radioReadSong(user) {
  if (!radioWeights.length) throw new Error("No listens to pick from");
  const t = radioPickTime(radioWeights);
  const before = await lbListens(user, { maxTs: t, count: LB_SONG_WINDOW });
  const pick = radioPickFromListens(before.listens, radioRange);
  if (pick) return pick;
  const after = await lbListens(user, { minTs: t, count: LB_SONG_WINDOW });
  return radioPickFromListens(after.listens, radioRange);
}

// Fire RADIO_CONCURRENCY reads in parallel
async function radioCollectBatch(user) {
  const reads = [];
  for (let k = 0; k < RADIO_CONCURRENCY; k++) reads.push(radioReadSong(user));
  const settled = await Promise.allSettled(reads);
  const picks = []; let failed = 0;
  for (const s of settled) {
    if (s.status === "rejected") failed++;
    else if (s.value) picks.push(s.value);
  }
  return { picks, failed, total: settled.length };
}

// Library in Moments: one random time of the history (or of the year), and the listens around it in the order you
// played them. Every pick carries its moment, so the view can say when it was and save it as a playlist.
async function momentCollectBatch(user) {
  if (!radioWeights.length) return { picks: [], failed: 1, total: 1 };
  const t = radioPickTime(radioWeights);
  const [before, after] = await Promise.allSettled([
    lbListens(user, { maxTs: t, count: MOMENT_FETCH }),
    lbListens(user, { minTs: t, count: MOMENT_FETCH / 2 })]);
  if (before.status === "rejected" && after.status === "rejected") return { picks: [], failed: 1, total: 1 };
  const got = [].concat(after.status === "fulfilled" ? after.value.listens : [], before.status === "fulfilled" ? before.value.listens : []);
  const seen = new Set(), list = [];
  got.filter(l => !radioRange || (l.uts >= radioRange.from && l.uts <= radioRange.to)).sort((a, b) => b.uts - a.uts).forEach(l => {
    const k = l.uts + "|" + l.artist + "|" + l.track;
    if (!seen.has(k)) { seen.add(k); list.push(l); }
  });
  let at = 0, best = Infinity;
  list.forEach((l, i) => { const d = Math.abs(l.uts - t); if (d < best) { best = d; at = i; } });
  const m = radioMomentFromTracks(list, at, MOMENT_GAP_S, MOMENT_MAX);
  if (!m) return { picks: [], failed: 0, total: 1 };
  const moment = { id: ++radioMomentSeq, label: radioMomentLabel(m.start), chip: radioMomentChip(m.start), start: m.start, end: m.end, size: m.tracks.length };
  const year = new Date(m.start * 1000).getFullYear();
  return { picks: m.tracks.map(t => ({ artist: t.artist, track: t.track, album: t.album, page: null, year, moment, spotifyId: t.spotifyId, artistMbid: t.artistMbid })), failed: 0, total: 1 };
}

// The user's history at a glance: its span, the total and the listens per year (null when the stats are not computed, or
// when they know far fewer listens than the history has: computed before an import finished). Cached for the home card
// and startRadio. Errors carry the words to show.
async function radioLibraryStats(user) {
  const c = libraryStatsCache;
  if (c.stats && c.user === user.toLowerCase() && Date.now() - c.at < HOME_TOTAL_FRESH_MS) return c.stats;
  let span, total, years;
  try {
    [span, total, years] = await Promise.all([lbListens(user, { count: 1 }), lbListenCount(user), lbYearCounts(user).catch(() => null)]);
  } catch (e) {
    throw Object.assign(new Error(e && e.status === 404 ? lbMsgNoUser(user) : LB_MSG_UNREACHABLE), { status: e ? e.status : 0 });
  }
  const counted = (years || []).reduce((a, y) => a + y.count, 0);
  const useYears = !!(years && years.length && counted >= total / 2);
  // stats that know most of the history but not its oldest listens yet (an import still being counted): those are the rest
  let rest = null;
  if (useYears && counted < total) {
    const first = Math.min(...years.map(y => y.from));
    if (span.oldest && span.oldest < first) rest = { from: span.oldest, to: first - 1, count: total - counted };
  }
  const stats = { years: useYears ? years : null, span: { oldest: span.oldest, latest: span.latest }, total, rest };
  libraryStatsCache = { user: user.toLowerCase(), stats, at: Date.now() };
  return stats;
}

// ===== Discover station =====
// Candidates come from two places, interleaved two to one: Last.fm's personalized station (new set on every call)
// and artists similar to your top artists of the last month (a random song from each one's top 10). Every candidate
// is vetted before it costs a Spotify search: songs you have played are dropped, and so are songs you saved.

// The seeds: your top artists of the month on ListenBrainz (with their MusicBrainz ids), else of all time, else Spotify's top
// artists (user-top-read) looked up on MusicBrainz. Without any, the Last.fm station still works.
async function discoverLoadSeeds() {
  if (discoverSeeds) return discoverSeeds;
  const fromLb = async range => {
    try {
      const d = await lbTopArtists(radioUser, range, 5, 0);
      return d ? d.artists.filter(a => a.mbid).map(a => ({ name: a.name, mbid: a.mbid })) : [];
    } catch { return []; }
  };
  let seeds = await fromLb("month");
  if (!seeds.length) seeds = await fromLb("all_time");
  if (!seeds.length) {
    try {
      const d = await spGet("/me/top/artists?limit=5&time_range=short_term");
      for (const name of ((d && d.items) || []).map(a => a && a.name).filter(Boolean)) {
        const mbid = await mbArtistMbid(name).catch(() => null);
        if (mbid) seeds.push({ name, mbid });
      }
    } catch (e) {
      if (e && e.status === 403) discoverNeedsReconnect = true;
    }
  }
  discoverSeeds = seeds;
  return seeds;
}

// Last.fm's personalized station, for the Last.fm username (optional: without one it is skipped; the field says what it adds)
async function discoverStationCandidates() {
  if (!radioLastfmUser) return [];
  const list = discoverParseStation(await getLastFmStation(radioLastfmUser));
  return discoverShuffle(list).map(c => ({ artist: c.artist, track: c.track, source: "Last.fm pick" }));
}

// A few artists similar to the next seeds in rotation (ListenBrainz), each with one random song of its top 10
async function discoverSimilarCandidates() {
  const seeds = await discoverLoadSeeds();
  if (!seeds.length) return [];
  const out = [];
  for (let k = 0; k < DISCOVER_SEEDS_PER_ROUND; k++) {
    const seed = seeds[discoverSeedRound++ % seeds.length];
    if (!discoverSimilarCache[seed.mbid]) {
      try { discoverSimilarCache[seed.mbid] = (await lbSimilarArtists(seed.mbid)).filter(a => a.mbid).slice(0, 15); } catch { continue; }  // a failure is not cached
    }
    const fresh = discoverShuffle(discoverSimilarCache[seed.mbid].filter(a => !discoverUsedArtists.has(a.name.toLowerCase()))).slice(0, 3);
    await Promise.all(fresh.map(async a => {
      discoverUsedArtists.add(a.name.toLowerCase());
      if (!discoverTopCache[a.mbid]) {
        // ListenBrainz's top songs first; it may ask for a token (401, then it is skipped for the rest of the page), fail, or
        // know none: then Spotify's artist search, whose hits also save the song search that follows
        let songs = [];
        if (!lbTopSongsOff) {
          try { songs = await lbArtistTopRecordings(a.mbid); }
          catch (e) { if (e && e.status === 401) { lbTopSongsOff = true; console.warn("ListenBrainz refused artist top songs (401): using Spotify's artist search"); } }
        }
        if (!songs.length) songs = await spotifyArtistTopTracks(await getSpotifyToken(), a.name).catch(() => []);
        if (!songs.length) return;  // not cached: a failure is tried again later
        discoverTopCache[a.mbid] = songs.slice(0, 10);
      }
      const options = discoverTopCache[a.mbid].filter(t => !radioSeen.has(radioTrackKey(a.name, t)));
      if (options.length) out.push({ artist: a.name, track: options[Math.floor(Math.random() * options.length)], source: "Similar to " + seed.name, artistMbid: a.mbid });
    }));
  }
  return out;
}

// Fill the pool from both sources. failed = true only when nothing at all could be fetched.
async function discoverRefillPool(user, sid) {
  const [st, sim] = await Promise.allSettled([discoverStationCandidates(user), discoverSimilarCandidates()]);
  if (sid !== radioSession) return { failed: false };
  const station = st.status === "fulfilled" ? st.value : [];
  const similar = sim.status === "fulfilled" ? sim.value : [];
  discoverPool.push(...discoverInterleave(station, similar, 2));
  return { failed: (st.status === "rejected" || !radioLastfmUser) && !similar.length };
}

// Your plays of the artist and of the song, and whether it is worth queueing. null = drop it.
async function discoverVet(user, c) {
  const maps = await radioPlayMaps(user).catch(() => null);
  if (maps && !maps.ready && !discoverWarnedStats) { discoverWarnedStats = true; showStatus(LB_MSG_STATS, "warn"); }
  const [artistInfo, trackPlays] = await Promise.all([radioArtistInfoP(user, c.artist), radioTrackPlaysP(user, c.artist, c.track)]);
  const artistPlays = artistInfo ? artistInfo.plays : null;
  const kind = discoverVerdict(artistPlays, trackPlays);
  if (kind === "skip") { radioSeen.add(radioTrackKey(c.artist, c.track)); return null; }
  return { artist: c.artist, track: c.track, album: "", page: null, year: null, source: c.source, kind, artistPlays, artistMbid: c.artistMbid || null };
}

async function discoverIsSaved(uri) {
  try { const r = await spGet("/me/library/contains?uris=" + uri); return Array.isArray(r) && !!r[0]; } catch { return false; }
}

// Same shape as radioCollectBatch: a batch of vetted picks. An empty batch is a failure only when the sources failed.
async function discoverCollectBatch(user, sid) {
  if (discoverPool.length < DISCOVER_BATCH) {
    const r = await discoverRefillPool(user, sid);
    if (sid !== radioSession) return { picks: [], failed: 0, total: 1 };
    if (!discoverPool.length) return { picks: [], failed: r.failed ? 1 : 0, total: 1 };
  }
  const cands = [];
  while (cands.length < DISCOVER_BATCH && discoverPool.length) {
    const c = discoverPool.shift();
    if (!radioSeen.has(radioTrackKey(c.artist, c.track))) cands.push(c);
  }
  const vetted = await Promise.all(cands.map(c => discoverVet(user, c)));
  return { picks: vetted.filter(Boolean), failed: 0, total: 1 };
}

// ===== Mix station =====
// Both sources are collected in parallel (picks wait in radioBuf between rounds) and handed out in the pattern of the
// chosen balance, so the queue alternates between your past and new music. If one source runs dry the other fills in.
async function mixCollectBatch(user, sid) {
  const wanted = { past: radioBuf.past.length < 2, new: radioBuf.new.length < 2 };
  const [past, fresh] = await Promise.all([wanted.past ? radioCollectBatch(user) : null, wanted.new ? discoverCollectBatch(user, sid) : null]);
  if (sid !== radioSession) return { picks: [], failed: 0, total: 1 };
  if (past) radioBuf.past.push(...past.picks.map(p => Object.assign(p, { origin: "past" })));
  if (fresh) radioBuf.new.push(...fresh.picks);
  const picks = [];
  // Hand picks out in pattern order until the source whose turn it is runs empty (the next round fetches more of it)...
  while (picks.length < MIX_BATCH) {
    const kind = mixKindAt(radioActiveBalance, radioMixCursor);
    if (!radioBuf[kind].length) break;
    picks.push(radioBuf[kind].shift()); radioMixCursor++;
  }
  // ...unless that source has nothing at all (down, or dry): then the other one keeps the radio going
  if (!picks.length) {
    const other = mixKindAt(radioActiveBalance, radioMixCursor) === "past" ? "new" : "past";
    while (radioBuf[other].length && picks.length < MIX_BATCH) picks.push(radioBuf[other].shift());
  }
  // A failure only counts when nothing could be fetched from any source we asked
  const asked = [past, fresh].filter(Boolean);
  const failed = !picks.length && asked.length && asked.every(b => b.failed === b.total) ? 1 : 0;
  return { picks, failed, total: 1 };
}

// Pick random scrobbles, match them on Spotify, append matches to the session. Returns
// the number of tracks added. Bails out quietly if the session changes mid-flight.
async function radioFill(want) {
  const sid = radioSession, user = radioUser, station = radioActiveStation;
  const fresh = station !== "library";  // Discover and Mix: more than one round of vetting per fill
  const token = await getSpotifyToken();
  if (!token || sid !== radioSession) return 0;
  if (spotifyBlockedFor() > 0) { lastSearchError = "Rate limited (429)"; showStatus(spotifyLimitMessage(), "error"); return 0; }
  lastSearchError = null;
  let added = 0, attempts = 0;
  while (added < want && attempts < (fresh ? DISCOVER_MAX_ROUNDS : RADIO_MAX_ATTEMPTS)) {
    // picks a previous fill collected but did not need come first (they were already vetted: Discover and Mix pay for that)
    const batch = radioCarry.length ? { picks: radioCarry.splice(0), failed: 0, total: 1 }
      : station === "mix" ? await mixCollectBatch(user, sid) : station === "discover" ? await discoverCollectBatch(user, sid)
      : radioActiveHow === "moments" ? await momentCollectBatch(user) : await radioCollectBatch(user);
    if (sid !== radioSession) return added;
    attempts += fresh ? 1 : batch.total;
    if (batch.failed === batch.total) {
      radioFailures++;
      await radioSleep(Math.min(1000 * radioFailures, 8000));
      if (sid !== radioSession) return added;
      continue;
    }
    radioFailures = 0;
    for (let pi = 0; pi < batch.picks.length; pi++) {
      const p = batch.picks[pi];
      if (added >= want) { radioCarry.push(...batch.picks.slice(pi)); break; }
      const key = radioTrackKey(p.artist, p.track);
      if (radioSeen.has(key)) continue;
      radioSeen.add(key);
      if (spotifyBlockedFor() > 0) { showStatus(spotifyLimitMessage(), "error"); return added; }
      let hit = p.spotifyId ? await spotifyTrackById(token, p.spotifyId, p.artist, p.track) : null;
      if (sid !== radioSession) return added;
      if (!hit && !(p.spotifyId && spotifyBlockedFor() > 0)) hit = await spotifySearch(token, p.artist, p.track);
      if (sid !== radioSession) return added;
      if (!hit && spotifyBlockedFor() > 0) { showStatus(spotifyLimitMessage(), "error"); return added; }
      if (hit && p.source && await discoverIsSaved(hit.uri)) continue;  // saved songs are not new to you
      if (sid !== radioSession) return added;
      if (hit && !uriToIndices[hit.uri]) {
        const idx = allTrackCount++;
        matchedUris[idx] = hit.uri; registerUri(hit.uri, idx); sessionQueue.add(hit.uri); totalMatched++;
        trackMeta[idx] = {
          name: hit.name || p.track,
          artist: (hit.artists && hit.artists.length ? hit.artists.map(a => a.name).join(", ") : p.artist),
          album: p.album, page: p.page, year: p.year, art: radioCoverUrl(hit),
          lfmArtist: p.artist, lfmTrack: p.track,  // the listen's own names, for the play counts and the bio
          artistMbid: p.artistMbid || null  // the artist's MusicBrainz id when the source had it, for the bio
        };
        if (p.source) Object.assign(trackMeta[idx], { source: p.source, kind: p.kind, artistPlays: p.artistPlays });
        else trackMeta[idx].fromPast = true;  // from your history (Library, and the past half of a Mix): shown as "From YEAR"
        if (p.moment) trackMeta[idx].moment = p.moment;  // Library in Moments: shown as the moment's date
        added++;
        radioRenderQueue();  // Up next fills as the tracks arrive, not when the whole fill is done
        // Next moment was pressed before the next moment was queued: its first song is here, play it
        if (radioJumpFrom !== null && p.moment && p.moment.id !== radioJumpFrom) { radioJumpFrom = null; radioPlayFrom(idx); }
      }
      if (added >= want) { radioCarry.push(...batch.picks.slice(pi + 1)); return added; }  // done: no pause before leaving
      await radioSleep(SEARCH_DELAY);
      if (sid !== radioSession) return added;
    }
  }
  return added;
}

// A radio is starting: the home card's controls wait, and the previous session is gone
function beginSession() {
  radioStop();
  currentPhase = "working"; updateRadioButton();
  $("cancelBtn").style.display = ""; $("usernameInput").disabled = true;
  searchCache = {}; sessionQueue = new Set(); sessionPaused = false; sdkInactive = false; stopPolling(); hideStatus();
  if (typeof connectSetCurrent === "function") connectSetCurrent(null);  // the bar waits for this radio's first reading, not the last radio's device
}
function endSessionUI() {
  $("cancelBtn").style.display = "none"; $("usernameInput").disabled = false; updateRadioButton();
}

// Discover and Mix candidates (the seeds, buffers and caches are not in the session note: a new driver rebuilds them)
function radioResetPools() {
  radioBuf = { past: [], new: [] }; radioMixCursor = 0;
  discoverPool = []; discoverSeeds = null; discoverSeedRound = 0; discoverSimilarCache = {}; discoverTopCache = {}; discoverUsedArtists = new Set();
  discoverNeedsReconnect = false; discoverWarnedEmpty = false; discoverWarnedStats = false; radioPlayMapsCache = {};
}

async function startRadio() {
  const user = $("usernameInput").value.trim();
  if (!user || !spotifyToken) return;
  beginSession();
  radioActiveStation = radioStation; radioActiveBalance = radioBalance;
  const library = radioActiveStation === "library";
  radioActiveHow = library ? radioHow : "songs"; radioActiveYear = library ? radioYear : 0;
  radioRange = radioYearRange(radioActiveYear); radioMomentSeq = 0;
  const discover = radioActiveStation === "discover", fresh = radioActiveStation !== "library";
  radioResetPools();
  matchedUris = {}; allTrackCount = 0; uriToIndices = {}; totalMatched = 0;
  trackMeta = {}; radioSeen = new Set(); radioFailures = 0; radioRefilling = false; radioExhausted = false;
  radioCurrentUri = null; radioLastPos = 0; radioPaused = false; radioPendingReissue = false; radioUser = user; radioActive = true;
  radioLastfmUser = String(($("lastfmInput") || {}).value || "").trim();
  radioCarry = []; radioStartedAt = 0;
  const sid = ++radioSession;
  try {
    // Get the device ready (transfer, shuffle and repeat off) while the first song is being picked
    const token0 = await getSpotifyToken();
    if (token0) spotifyPrewarm(token0);
    if (!discover) {
      // the home card usually fetched the library stats already: no request before the first pick
      const stats = await radioLibraryStats(user);
      if (sid !== radioSession) return;
      if (!stats.total) throw new Error(LB_MSG_EMPTY);
      radioWeights = radioWeightsFor(stats.years, radioActiveYear, stats.span, stats.rest);
      if (!radioWeights.length) throw new Error(radioActiveYear ? "No listens in " + radioActiveYear + ". Pick another year." : LB_MSG_EMPTY);
    } else {
      // Discover reads no listens, but its play counts come from this name: one ListenBrainz does not know stops the start.
      // An empty history is fine here, and so is ListenBrainz not answering (the Last.fm station may still play).
      try { await radioLibraryStats(user); } catch (e) { if (e.status === 404) throw e; }
      if (sid !== radioSession) return;
    }
    showRadioView();
    // Playback starts with the first match; the rest of the queue is fetched while it plays (see the top-up below)
    const added = await radioFill(RADIO_START_TRACKS);
    if (sid !== radioSession) return;
    // nothing found: Spotify's cooldown, else reads that kept failing (ListenBrainz down or limiting), else no match on Spotify
    if (!added) throw new Error(spotifyBlockedFor() > 0 ? spotifyLimitMessage() : radioFailures > 0 ? LB_MSG_UNREACHABLE : spotifyNoMatchMessage());
    radioRenderQueue();
    const token = await getSpotifyToken();
    if (!token) throw new Error("Spotify expired. Reconnect.");
    const ok = await spotifyPlay(token, radioUrisFrom(matchedUris, allTrackCount, null));
    if (sid !== radioSession) return;
    if (!ok) {
      const devs = await getSpotifyDevices(token);
      throw new Error(devs.length === 0 ? "No active Spotify device. Open Spotify and try again." : "Playback failed. Make sure Spotify is active.");
    }
    currentPhase = "done";
    showStatus("", "success");
    if (fresh && discoverNeedsReconnect) showStatus("Reconnect Spotify to get picks based on what you play lately.", "warn");
    radioStartedAt = Date.now();
    if (!sdkPlaying() && !radioPhoneDriver()) radioMovedAt = radioStartedAt;  // started on a speaker: it gets the rest of the queue once it is in
    startPolling();
    checkLikedTracks();
    endSessionUI();
    if (typeof handoffStarted === "function") handoffStarted();  // this window drives the new radio: it claims the session note
    // fills the queue behind the first song; the new tracks join at the end of the last one we sent (the seam). A phone adds its 10.
    if (radioPhoneDriver()) handoffPhoneTopUp(); else continueRadio();
  } catch (err) {
    if (sid !== radioSession) return;
    radioStop(); currentPhase = "error"; showStatus(err.message, "error"); endSessionUI();
  }
}

// This window follows another device's radio (hand-off): it never fills, seams or re-issues. handoff.js holds the state;
// the radio test runs without it.
function radioFollower() { return typeof handoffFollowing !== "undefined" && handoffFollowing; }
// A window without a browser player (a phone) that drives a radio cannot top up from the background (spec 5.3): it queues
// PHONE_TOPUP songs whenever it opens (handoffPhoneTopUp), and a track change while its page is hidden adds nothing
function radioPhoneDriver() { return typeof handoffPhoneDriver === "function" && handoffPhoneDriver(); }

// Top up the queue, then re-issue playback from the current track so the new tracks join
// the Spotify context (avoids the persistent user queue)
async function continueRadio() {
  if (!radioActive || radioRefilling || radioExhausted || radioFollower()) return;
  const sid = radioSession;
  let added = 0;
  radioRefilling = true; radioRenderQueue();
  try {
    added = await radioFill(RADIO_REFILL);
    if (sid !== radioSession) return;
    if (!added) {
      // Only a healthy Last.fm + Spotify round that found nothing new means the library is exhausted;
      // a failing search or a missing token is transient and must stay retryable
      const healthy = radioFailures === 0 && !lastSearchError && await getSpotifyToken();
      if (sid !== radioSession) return;
      if (healthy && radioActiveStation !== "library") {
        // New music keeps arriving (the station changes on every call): an empty round is retried on the next track change
        if (!discoverWarnedEmpty) { discoverWarnedEmpty = true; showStatus("No new music found right now. Playing what is queued.", "warn"); }
      } else if (healthy) { radioExhausted = true; showStatus("No more new tracks " + (radioActiveYear ? "from " + radioActiveYear : "in your library") + ". Playing what is queued.", "warn"); }
      return;
    }
    if (radioSkipWanted) { radioSkipWanted = false; await radioSeamReissue(); return; }  // Next was pressed while this top-up ran
    if (radioPaused || radioCanSeam()) { radioPendingReissue = true; return; }  // paused: do not resume it; SDK or a polled device: swap at the seam (radioMaybeSeam / radioRemoteTick)
    await radioReissue();
  } finally {
    radioSkipWanted = false;
    if (sid === radioSession) {
      radioRefilling = false; radioRenderQueue();
      if (added > 0 && typeof handoffChanged === "function") handoffChanged();  // the session note gets the new songs
    }
  }
}

// Re-issue playback from the current track so the queued tracks include the new ones
async function radioReissue() {
  if (radioFollower()) return;
  const sid = radioSession;
  const currentUri = sdkPlaying() ? _sdkCurrentUri : radioCurrentUri;
  if (!currentUri) return;
  const uris = radioUrisFrom(matchedUris, allTrackCount, currentUri);
  if (!uris.length) return;
  const token = await getSpotifyToken();
  if (!token || sid !== radioSession) return;
  await spotifyPlay(token, uris, sdkPlaying() ? _sdkPositionMs : radioLastPos);
  checkLikedTracks();
}

// Track the play/pause state; a top-up that finished while paused re-issues on resume
function radioSetPaused(paused) {
  radioPaused = paused;
  if (!paused && radioPendingReissue && !radioCanSeam() && !radioFollower()) { radioPendingReissue = false; radioReissue(); }
}

// SDK only. A re-issue restarts the stream (device transfer + play), which stutters if it lands a few
// seconds into a song. So new tracks wait until the last track Spotify has queued is about to end, then
// replace the context starting at the first new track.
function radioSeamDue(pending, atLastTrack, positionMs, durationMs, seamMs) {
  return !!pending && !!atLastTrack && durationMs > 0 && durationMs - positionMs <= seamMs;
}

// Tracks we hold that Spotify has not been sent: everything after the last URI of our latest play. Derived from the
// data on purpose: a flag that something is pending can get lost (or never be set), the tracks themselves cannot.
function radioUnsentUris() {
  if (!radioContextLastUri) return [];
  return radioUrisFrom(matchedUris, allTrackCount, radioContextLastUri).slice(1);
}
// Polling (the music plays on another Connect device): is there a recent reading to time a swap from?
function radioCanSeam() {
  return sdkPlaying() || (!!remoteNow && Date.now() - remoteNow.at < REMOTE_FRESH_MS) || (radioStartedAt > 0 && Date.now() - radioStartedAt < REMOTE_FRESH_MS);
}
// ms left in the track of a /me/player reading, extrapolated from when it was taken (null: unknown)
function radioRemoteLeft(r, now) {
  if (!r || !(r.dur > 0)) return null;
  return r.dur - (r.pos + (r.playing ? now - r.at : 0));
}
// The 250ms tick for another device (the SDK timer does not exist there): when the last track we sent is about to end and
// we hold tracks Spotify was not sent, swap them in. Near the end it re-reads /me/player every second, since the position
// is only as exact as the last reading. It never swaps from an old reading (a computer woken from sleep: the music may have
// moved on, or another device may drive the radio now): it reads again first.
function radioRemoteTick() {
  if (!radioActive || sdkPlaying() || radioSeaming || radioPaused || !remoteNow || !remoteNow.playing || radioFollower()) return;
  if (!radioContextLastUri || remoteNow.uri !== radioContextLastUri || !radioUnsentUris().length) return;
  const now = Date.now(), left = radioRemoteLeft(remoteNow, now);
  if (left === null || now - remoteSeamAt < 3000) return;
  const fresh = now - remoteNow.at < REMOTE_FRESH_MS;
  if (fresh && radioSeamDue(true, true, remoteNow.dur - left, remoteNow.dur, RADIO_REMOTE_SEAM_MS)) { remoteSeamAt = now; radioSeamReissue(); return; }
  // Just moved here: the speaker gets the rest now (the move restarted the stream anyway), from where the song is. A fill still
  // running is waited for, so the whole queue goes in one play
  if (fresh && radioMovedAt && !radioRefilling && now - radioMovedAt < RADIO_MOVE_FLUSH_MS && left > 12000) { remoteSeamAt = now; radioMovedAt = 0; radioMoveFlush(remoteNow.dur - left); return; }
  if (left <= 12000 && now - remoteFastAt >= 1000 && typeof pollNowPlaying === "function") { remoteFastAt = now; pollNowPlaying(); }
}
// The flush after a move: the song that plays and every song after it, from its position (one quick play, like a seam)
async function radioMoveFlush(posMs) {
  if (radioFollower()) return;
  radioSeaming = true;
  radioPendingReissue = false;
  try {
    const sid = radioSession;
    const uris = radioUrisFrom(matchedUris, allTrackCount, radioContextLastUri);
    if (uris.length < 2) return;
    const token = await getSpotifyToken();
    if (!token || sid !== radioSession) return;
    let ok = false;
    try { ok = await spotifyPlay(token, uris, Math.max(0, Math.round(posMs)), { quick: true }); } catch {}
    if (ok) checkLikedTracks();
  } finally { radioSeaming = false; }
}
// Spotify ran past the last track we sent (we missed the swap) and moved on to something else: put the tracks back now
function radioRecoverRunOff(prevUri) {
  if (!radioActive || radioSeaming || radioFollower() || !radioContextLastUri || prevUri !== radioContextLastUri || !radioUnsentUris().length) return false;
  radioSeamReissue();
  return true;
}
function radioMaybeSeam() {
  if (!radioActive || !sdkPlaying() || radioSeaming || radioFollower()) return;
  const atLast = !!radioContextLastUri && _sdkCurrentUri === radioContextLastUri;
  if (!radioSeamDue(radioPendingReissue || (atLast && radioUnsentUris().length > 0), atLast, _sdkPositionMs, _sdkDurationMs, RADIO_SEAM_MS)) return;
  radioSeamReissue();
}

// Next on the last track Spotify holds would run off the end of its context and stop the music (the first song of a session plays
// alone until the rest is swapped in). Swap the tracks it does not have in right now instead; true when the skip was handled here.
let radioSkipWanted = false;  // Next was pressed on the last sent track while the queue was still filling: swap as soon as it has tracks
function radioSkipHandled() {
  if (!radioActive || !radioContextLastUri || radioFollower()) return false;
  const cur = sdkPlaying() ? _sdkCurrentUri : remoteNow && remoteNow.uri;
  if (cur !== radioContextLastUri) return false;
  if (radioSeaming) return true;
  if (radioUnsentUris().length) { radioSeamReissue(); return true; }
  if (radioRefilling) { radioSkipWanted = true; return true; }
  return false;
}

async function radioSeamReissue() {
  if (radioFollower()) return;  // the driver swaps the songs in
  radioSeaming = true;  // first, so the next 250ms tick does not fire it again
  radioPendingReissue = false;
  try {
    const sid = radioSession;
    const ending = sdkPlaying() ? _sdkCurrentUri : radioContextLastUri;  // another device: the swap only fires at the last track we sent
    const uris = radioUrisFrom(matchedUris, allTrackCount, ending).slice(1);  // drop the track that is ending
    if (!uris.length) return;
    const token = await getSpotifyToken();
    if (!token || sid !== radioSession) return;
    let ok = false;
    try { ok = await spotifyPlay(token, uris, 0, { quick: true }); } catch {}
    if (!ok && sid === radioSession) ok = await spotifyPlay(token, uris);  // full device logic as a fallback
    if (ok) checkLikedTracks();
  } finally { radioSeaming = false; }
}

// Called from the SDK state handler and the polling fallback on every track change
// Rows in the Up next list: more on wide desktop. The top-up threshold follows it (a full list must stay queued)
function radioUpNextRows() {
  const wide = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(min-width:1100px)").matches;
  if (!wide) return RADIO_UPNEXT_ROWS;
  // the panel is as tall as the left column (the moment panel makes it taller), and rows keep one height: show as many as fit
  const box = typeof $ === "function" ? $("radioUpNext") : null;
  const h = box && box.clientHeight;
  return h > 0 ? Math.max(RADIO_UPNEXT_ROWS_WIDE, Math.floor((h + 1) / RADIO_ROW_PX_WIDE)) : RADIO_UPNEXT_ROWS_WIDE;
}
// Index of the first queued copy of uri (-1: not queued), the order radioUrisFrom sends them in
function radioIndexOf(uri) {
  for (let i = 0; i < allTrackCount; i++) if (matchedUris[i] === uri) return i;
  return -1;
}
function radioMaybeRefill(currentUri, positionMs) {
  const changed = currentUri !== radioCurrentUri;
  radioCurrentUri = currentUri; radioLastPos = positionMs || 0;
  // A song after the last one this window sent plays (a follower's row tap or resume sent the rest of its copy): Spotify holds
  // the queue at least up to it, so the seam moves there and swaps in everything after it, instead of never firing
  if (!radioFollower() && radioContextLastUri && currentUri !== radioContextLastUri) {
    const at = radioIndexOf(currentUri), last = radioIndexOf(radioContextLastUri);
    if (at >= 0 && last >= 0 && at > last) radioContextLastUri = currentUri;
  }
  if (changed && typeof handoffChanged === "function") handoffChanged();  // the session note follows the playing song
  const remaining = radioRemaining(matchedUris, allTrackCount, currentUri);
  if (radioShouldRefill({ active: radioActive, refilling: radioRefilling, exhausted: radioExhausted, remaining }, radioUpNextRows() - 1) && !(radioPhoneDriver() && !pollVisible())) continueRadio();
}

function radioStop() {
  radioActive = false; radioSession++; radioRefilling = false; radioJumpFrom = null;
  if (typeof handoffStopped === "function") handoffStopped();
  radioCurrentUri = null; radioLastPos = 0; radioPaused = false; radioPendingReissue = false; radioContextLastUri = null; remoteNow = null; radioCarry = []; radioStartedAt = 0; radioMovedAt = 0; radioRemoteVolume = null;
  hideRadioView();
}

// =============================================================================
// HOME: library meta line
// =============================================================================
async function refreshHomeMeta() {
  const user = $("usernameInput").value.trim();
  const el = $("homeMeta");
  if (!user) { el.textContent = "Enter your ListenBrainz username to start."; return; }
  try {
    const stats = await radioLibraryStats(user);
    if ($("usernameInput").value.trim() !== user) return;
    el.textContent = stats.total ? user + " · " + stats.total.toLocaleString("en-US") + " listens" : LB_MSG_EMPTY;
  } catch (e) {
    if ($("usernameInput").value.trim() === user) el.textContent = e.message;
  }
}

// =============================================================================
// RADIO VIEW
// =============================================================================
// Volume slider: shown (on wide screens, via CSS) only while the SDK device plays; it starts from the player's real volume
let radioVolumeSynced = false;
// Speaker glyph for a 0-100 volume: off, minimum, normal or loud
const RADIO_VOLUME_ICONS = ["ph-speaker-x", "ph-speaker-none", "ph-speaker-low", "ph-speaker-high"];
function radioVolumeIcon(v) { return RADIO_VOLUME_ICONS[v <= 0 ? 0 : v <= 33 ? 1 : v <= 66 ? 2 : 3]; }
function radioSetVolumeIcon(v) {
  const ic = $("radioVolumeIcon");
  if (!ic || !ic.classList || !ic.classList.contains) return;
  const next = radioVolumeIcon(v);
  if (ic.classList.contains(next)) return;
  RADIO_VOLUME_ICONS.forEach(c => ic.classList.remove(c));
  ic.classList.add(next);
}
// The device a reading reports: its volume, and whether Spotify lets us set it (not on restricted devices such as Sonos)
const RADIO_VOLUME_LOCKED = "This speaker's volume can only be changed from the Spotify app";
function radioSetRemoteVolume(d) {
  if (!d) return;
  const percent = typeof d.volume_percent === "number" ? d.volume_percent : null;
  radioRemoteVolume = { id: d.id || (d.name ? UNLISTED_PREFIX + d.name : null), percent, supported: !!d.supports_volume && !d.is_restricted && percent !== null };
  radioSyncVolume();
}
// Shown (on wide screens, via CSS) while the browser player plays, or while a reading reports the device the music is on.
// That device's volume is greyed out, with the reason, when Spotify does not let us set it.
function radioSyncVolume() {
  const wrap = $("radioVolumeWrap");
  if (!wrap) return;
  const sdk = radioVolumeOnSdk(), rv = sdk ? null : radioRemoteVolume;
  wrap.classList.toggle("sdk", sdk || !!rv);
  const locked = !!rv && !rv.supported, el = $("radioVolume");
  wrap.classList.toggle("locked", locked);
  wrap.title = locked ? RADIO_VOLUME_LOCKED : "";
  if (el) {
    el.disabled = locked;
    el.setAttribute("aria-label", locked ? "Volume. " + RADIO_VOLUME_LOCKED : "Volume");
    // the speaker's volume, unless the slider just changed it (Spotify may not report the change yet)
    if (rv && rv.supported && Date.now() - radioVolumeSentAt >= RADIO_VOLUME_HOLD_MS) {
      el.value = rv.percent; el.style.setProperty("--vol", rv.percent + "%"); radioSetVolumeIcon(rv.percent);
    }
  }
  if (!sdk) { radioVolumeSynced = false; return; }  // back on the browser player: read its volume again
  if (radioVolumeSynced || !window._stmPlayer || !window._stmPlayer.getVolume) return;
  radioVolumeSynced = true;
  Promise.resolve(window._stmPlayer.getVolume()).then(v => {
    const el = $("radioVolume");
    if (el && typeof v === "number") { el.value = Math.round(v * 100); el.style.setProperty("--vol", el.value + "%"); radioSetVolumeIcon(Math.round(v * 100)); }
  }).catch(() => { radioVolumeSynced = false; });
}

// Home card: while a session runs behind the home view it shows what is playing and leads back to it
let radioNowLabel = "", radioNowPaused = false;
function radioSyncHome() {
  const on = radioMinimized;
  const box = $("radioPlaying"), back = $("radioBackBtn"), again = $("radioBtn");
  if (back) back.style.display = on ? "" : "none";
  if (box) box.style.display = on ? "" : "none";
  if (again) {
    again.className = "btn btn-radio " + (on ? "btn-ghost" : "btn-primary");
    again.innerHTML = on ? "Start a new radio" : '<i class="ph-fill ph-play" aria-hidden="true"></i> ' + RADIO_STATIONS[radioStation].button;
  }
  const state = $("radioPlayingState"), track = $("radioPlayingTrack");
  if (state) state.textContent = radioNowPaused ? "Paused" : "Playing now";
  if (box && box.classList && box.classList.toggle) box.classList.toggle("paused", !!radioNowPaused);
  if (track) track.textContent = radioNowLabel || "Tuning...";
}

function radioResetHero() {
  radioHeroLive = false; radioNowLabel = ""; radioNowPaused = false;
  $("radioTrack").textContent = "Tuning...";
  $("radioArtist").textContent = "";
  $("radioArt").removeAttribute("src"); radioArtUrl = "";
  if ($("radioArt").classList) $("radioArt").classList.remove("failed");
  $("radioFill").style.width = "0"; $("radioElapsed").textContent = "0:00"; $("radioDuration").textContent = "0:00";
  $("radioPlay").innerHTML = '<i class="ph-fill ph-play"></i>';
  radioInfoIdx = -1; radioHideInfo();
  radioPhotoId = ""; radioPhotoSpotify = undefined; radioShowArtistPhoto(null);
  radioShowSource(""); radioSyncMore();
  radioMomentShown = null;
  if ($("radioMoment")) $("radioMoment").style.display = "none";
}

// No reading to vouch for: a neutral hero instead of the last song
function radioShowChecking() {
  radioHeroLive = false; radioNowPaused = false;
  const set = (id, t) => { const el = $(id); if (el) el.textContent = t; };
  set("radioTrack", "Checking what's playing…"); set("radioArtist", "");
  const art = $("radioArt");
  if (art) { if (art.removeAttribute) art.removeAttribute("src"); if (art.classList) art.classList.remove("failed"); }
  radioArtUrl = "";
  if ($("radioFill")) $("radioFill").style.width = "0";
  set("radioElapsed", "0:00"); set("radioDuration", "0:00");
  if ($("radioPlay")) $("radioPlay").innerHTML = '<i class="ph-fill ph-play"></i>';
  radioNowLabel = "Checking what's playing…";  // Home's "Playing now" line must not keep the old song either
  // Nor the rest of the view: no now-playing track (heart, chip), no source chip, and the song's info and moment panels go
  // (their buttons act on the now-playing track). The next reading brings them back.
  highlightNowPlaying(-1);
  radioShowSource(""); radioSyncMore();
  radioInfoIdx = -1; radioHideInfo();
  radioMomentShown = null;
  if ($("radioMoment")) $("radioMoment").style.display = "none";
  if (radioMinimized) radioSyncHome();
}

// The "why this track" chip next to NOW PLAYING; kind is radioChipKind()'s look (none: new music's)
function radioShowSource(text, kind) {
  const el = $("radioSource");
  if (!el) return;
  kind = kind || { cls: "", icon: "ph-fill ph-sparkle" };
  el.style.display = text ? "" : "none";
  if (el.classList) el.classList[kind.cls === "past" ? "add" : "remove"]("past");
  const ic = $("radioSourceIcon");
  if (ic) ic.className = kind.icon;
  const t = $("radioSourceText");
  if (t) t.textContent = text || "";
}

// Home card: how much of a Mix is new
const MIX_BALANCE_HELP = {
  "mostly-past": "Three songs from your past for each new one.",
  "balanced": "One song from your past, then one new.",
  "mostly-new": "One song from your past for every three new ones."
};
function radioSetBalance(name) {
  if (!MIX_PATTERNS[name]) name = "balanced";
  radioBalance = name;
  try { localStorage.setItem("stm_mix_balance", name); } catch {}
  if ($("mixBalanceHelp")) $("mixBalanceHelp").textContent = MIX_BALANCE_HELP[name];
  document.querySelectorAll(".seg-opt[data-balance]").forEach(b => { const on = b.dataset.balance === name; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
}

// Home card: the station picked here is the one Start radio plays
let radioStationShown = false;  // the first call (page load) sets the panel without the cross-fade
function radioSetStation(name) {
  if (!RADIO_STATIONS[name]) name = "library";
  const changed = name !== radioStation;
  radioStation = name;
  try { localStorage.setItem("stm_station", name); } catch {}
  document.querySelectorAll(".station-tabs .tab").forEach(b => { const on = b.dataset.station === name; b.classList.toggle("active", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
  const ind = $("stationInd");
  if (ind && ind.style && ind.style.setProperty) ind.style.setProperty("--i", Object.keys(RADIO_STATIONS).indexOf(name));
  const s = RADIO_STATIONS[name];
  const show = (id, on) => { if ($(id)) $(id).style.display = on ? "" : "none"; };
  const apply = () => {
    if ($("stationBlurb")) $("stationBlurb").textContent = s.blurb;
    show("libraryOptions", name === "library"); show("mixBalance", name === "mix"); show("discoverNote", name === "discover"); show("lastfmOpt", name !== "library");
  };
  const inner = $("stationPanelIn");
  if (changed && radioStationShown && inner && inner.classList) {
    inner.classList.add("out");
    setTimeout(() => { if (radioStation === name) apply(); inner.classList.remove("out"); }, 140);  // the panel's height follows the new content (fitStationPanel)
  } else apply();
  radioStationShown = true;
  if ($("radioEyebrow")) $("radioEyebrow").textContent = s.eyebrow;
  radioSyncHeadline();
  radioSyncHome();
}
// The station panel eases to the height of its content. The inline height is only set while the card is visible, so it never starts from 0.
function fitStationPanel() {
  const panel = $("stationPanel"), inner = $("stationPanelIn");
  if (!panel || !inner) return;
  panel.style.height = inner.offsetHeight > 0 ? inner.offsetHeight + "px" : "";
}
function radioSyncHeadline() {
  if ($("homeHeadline")) $("homeHeadline").textContent = radioHomeHeadline(radioStation, radioHow, radioYear);
}

// Home card, Library: how it plays (Songs or Moments) and when (every year or one)
const LIBRARY_HOW_HELP = {
  songs: "One song at a time, each from a different day of your history.",
  moments: "A stretch of what you played back then, in the order you played it. When it ends, the radio jumps to another moment."
};
function radioSetHow(name) {
  if (!LIBRARY_HOW_HELP[name]) name = "songs";
  radioHow = name;
  try { localStorage.setItem("stm_library_how", name); } catch {}
  document.querySelectorAll(".seg-opt[data-how]").forEach(b => { const on = b.dataset.how === name; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
  if ($("libraryHowHelp")) $("libraryHowHelp").textContent = LIBRARY_HOW_HELP[name];
  radioSyncHeadline();
}
// year: 0 for every year. "one" picks the year in the list (the last one used, else the newest)
function radioSetYear(year) {
  if (year === "one") year = parseInt(($("libraryYear") && $("libraryYear").value) || "", 10) || new Date().getFullYear();
  year = parseInt(year, 10) || 0;
  radioYear = year;
  try { localStorage.setItem("stm_library_year", String(year)); } catch {}
  document.querySelectorAll(".seg-opt[data-when]").forEach(b => { const on = (b.dataset.when === "one") === !!year; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
  const sel = $("libraryYear");
  if (sel) {
    sel.style.display = year ? "" : "none";
    if (year) { radioEnsureYearOption(sel, year); sel.value = String(year); }
  }
  if ($("libraryWhenHelp")) $("libraryWhenHelp").textContent = year ? "Only listens from " + year + "." : "Anywhere in your history, from your first scrobble to today.";
  radioSyncHeadline();
}
// The years from the first scrobble to today, newest first (a year saved earlier stays in the list)
function radioLibraryYears(first, now, keep) {
  const out = [];
  for (let y = now; y >= Math.min(first || now, keep || now); y--) out.push(y);
  return out;
}
function radioEnsureYearOption(sel, year) {
  if ([].some.call(sel.options || [], o => o.value === String(year))) return;
  const o = document.createElement("option"); o.value = String(year); o.textContent = String(year);
  sel.appendChild(o);
}
function radioFillYears() {
  const sel = $("libraryYear");
  if (!sel) return;
  const years = radioLibraryYears(libraryYears.first, new Date().getFullYear(), radioYear);
  sel.innerHTML = years.map(y => '<option value="' + y + '">' + y + '</option>').join("");
  if (radioYear) sel.value = String(radioYear);
}
// The When list starts at the year of the user's first listen (from the library stats, shared with the home card)
async function refreshLibraryYears() {
  const user = $("usernameInput").value.trim();
  if (!user || libraryYears.user === user.toLowerCase()) return;
  libraryYears = { user: user.toLowerCase(), first: 0 };
  const stats = await radioLibraryStats(user).catch(() => null);
  if (libraryYears.user !== user.toLowerCase()) return;
  libraryYears.first = radioFirstYear(stats);
  radioFillYears();
}
// The year of the first listen: from the yearly stats (unless they have not counted the oldest listens yet), else from the
// oldest listen; 0 when unknown
function radioFirstYear(stats) {
  if (!stats) return 0;
  if (stats.years && stats.years.length && !stats.rest) return Math.min(...stats.years.map(y => y.year));
  return stats.span && stats.span.oldest ? new Date(stats.span.oldest * 1000).getFullYear() : 0;
}

function showRadioView() {
  const wasHidden = $("radioView").style.display === "none";
  radioMinimized = false; radioSyncHome();
  $("homeView").style.display = "none";
  $("radioView").style.display = "";
  if (typeof connectCheckAnchor === "function") connectCheckAnchor();  // a Play on list opened from Home goes with it
  $("radioTitle").textContent = radioSessionTitle(radioActiveStation, radioActiveHow, radioActiveYear);
  radioResetHero();
  radioRenderQueue();
  if (wasHidden) window.scrollTo(0, 0);  // the home view may have been scrolled; open the new view at its top
}

function hideRadioView() {
  radioMinimized = false; radioSyncHome();
  $("radioView").style.display = "none";
  $("homeView").style.display = "";
  $("radioUpNext").innerHTML = "";
  if (typeof connectCheckAnchor === "function") connectCheckAnchor();  // a Play on list opened from the bar goes with the view
  radioQueueShown = []; radioHeroKey = "";
  restartClass($("homeView"), "view-in");
  radioResetHero();
}

// Home button: show the home view again but keep the session and the music going; the home card leads back
function radioMinimize() {
  if (!radioActive || $("radioView").style.display === "none") return;
  radioMinimized = true; radioSyncHome();
  $("radioView").style.display = "none";
  $("homeView").style.display = "";
  if (typeof connectCheckAnchor === "function") connectCheckAnchor();
  restartClass($("homeView"), "view-in");
}

// Back to radio: return to the session that is still running (the hero and queue kept updating while hidden)
function radioReopen() {
  if (!radioMinimized) return;
  radioMinimized = false; radioSyncHome();
  $("homeView").style.display = "none";
  $("radioView").style.display = "";
  if (typeof connectCheckAnchor === "function") connectCheckAnchor();
  window.scrollTo(0, 0);
}

// Last.fm names for the track at idx (the scrobble's own names, which getInfo knows)
function radioInfoSource(idx) {
  const m = trackMeta[idx];
  // trackMeta can be left over from a radio session that failed to start: only trust it while the radio runs
  return radioActive && m && m.lfmArtist ? { artist: m.lfmArtist, track: m.lfmTrack } : null;
}

// Your play counts, from ListenBrainz's all-time stats: the top artists and songs (up to LB_VET_*_PAGES pages of 1000),
// keyed by radioNameKey. Loaded once per user and radio (a promise, shared by the info panel and Discover; a failed load is
// not kept). complete: the list holds every artist / song, so one missing from it was never played. ready: false while the
// stats are not computed (204).
function radioPlayMaps(user) {
  const k = user.toLowerCase();
  if (!radioPlayMapsCache[k]) {
    const p = radioLoadPlayMaps(user);
    radioPlayMapsCache[k] = p;
    p.catch(() => { if (radioPlayMapsCache[k] === p) delete radioPlayMapsCache[k]; });
  }
  return radioPlayMapsCache[k];
}
async function radioLoadPlayMaps(user) {
  const mbidMap = new Map();  // artist name key -> MusicBrainz id, for the bio
  const load = async (fetchPage, pages, rowsOf, keyOf, mbids) => {
    const map = new Map(); let done = 0, total = 0;
    for (let page = 0; page < pages; page++) {
      const d = await fetchPage(user, "all_time", 1000, page * 1000);
      if (!d) return { map, complete: false, ready: false };
      const rows = rowsOf(d);
      total = d.total;
      rows.forEach(x => { const key = keyOf(x); map.set(key, (map.get(key) || 0) + x.plays); if (mbids && x.mbid && !mbids.has(key)) mbids.set(key, x.mbid); });
      done += rows.length;
      if (done >= total || !rows.length) break;
    }
    return { map, complete: done >= total, ready: true };
  };
  const [a, t] = await Promise.all([
    load(lbTopArtists, LB_VET_ARTIST_PAGES, d => d.artists, x => radioNameKey(x.name), mbidMap),
    load(lbTopRecordings, LB_VET_RECORDING_PAGES, d => d.recordings, x => radioNameKey(x.artist) + "||" + radioNameKey(x.track))]);
  return { artists: a.map, tracks: t.map, artistMbids: mbidMap, artistsComplete: a.complete, tracksComplete: t.complete, ready: a.ready && t.ready };
}

// A MusicBrainz search hit counts only when it is the same name with a perfect score: no bio beats a wrong one
function radioExactMbid(artists, name) {
  const hit = Array.isArray(artists) ? artists[0] : null;
  return hit && hit.id && hit.score === 100 && radioNameKey(hit.name) === radioNameKey(name) ? hit.id : null;
}

// The artist's MusicBrainz id, cheapest source first: the listen or pick (hint), the stats, one exact MusicBrainz search.
// null when none is sure; throws when MusicBrainz is busy (so the caller does not keep the answer).
async function radioArtistMbid(artist, hint) {
  if (MBID_RE.test(String(hint || ""))) return hint;
  const maps = await radioPlayMaps(radioUser).catch(() => null);
  const known = maps && maps.artistMbids && maps.artistMbids.get(radioNameKey(artist));
  if (known) return known;
  return radioExactMbid(await mbSearchArtists(artist, 3), artist);
}
// { plays } for an artist (null plays when unknown), or null when the stats could not be loaded
async function radioArtistInfoP(user, artist) {
  try {
    const m = await radioPlayMaps(user), k = radioNameKey(artist);
    return { plays: m.artists.has(k) ? m.artists.get(k) : (m.artistsComplete ? 0 : null) };
  } catch { return null; }
}
// Your plays of one song, or null when unknown
async function radioTrackPlaysP(user, artist, track) {
  try {
    const m = await radioPlayMaps(user), k = radioNameKey(artist) + "||" + radioNameKey(track);
    return m.tracks.has(k) ? m.tracks.get(k) : (m.tracksComplete ? 0 : null);
  } catch { return null; }
}

// Your play counts for the artist and the song at idx; never throws
async function radioInfoFor(idx) {
  const src = radioInfoSource(idx);
  if (!src) return null;
  const [artist, trackPlays] = await Promise.all([radioArtistInfoP(radioUser, src.artist), radioTrackPlaysP(radioUser, src.artist, src.track)]);
  return { artist: src.artist, track: src.track, plays: artist ? artist.plays : null, trackPlays };
}

// The panel and everything in it go (a new track, a stopped radio); each part comes back as its lookup answers
function radioHideInfo() {
  const box = $("radioInfo"), stats = $("radioStats");
  if (box) box.style.display = "none";
  if (stats) { stats.innerHTML = ""; stats.style.display = "none"; }
  radioBioNow = null; radioShowBio(null);
}

function radioRenderInfo(info, meta) {
  const stats = (radioActive && meta && meta.source && discoverStatsHtml(info.artist, info.plays, meta.kind, meta.source, escHtml))
    || radioStatsHtml(info.artist, info.plays, info.track, info.trackPlays, escHtml);
  $("radioStats").innerHTML = stats;
  $("radioStats").style.display = stats ? "" : "none";
  radioUpdateInfoVisibility();
}

// The panel shows when it has anything: your play counts, a bio, or (wide desktop) a photo
function radioUpdateInfoVisibility() {
  const box = $("radioInfo");
  if (!box) return;
  if (radioInfoIdx < 0) { box.style.display = "none"; return; }  // no track showing (stopped, or "Checking what's playing...")
  const stats = $("radioStats"), img = $("radioArtistImg");
  const photo = radioWide() && img && img.getAttribute && img.getAttribute("src");
  box.style.display = (stats && stats.innerHTML) || radioBioNow || photo ? "" : "none";
}

// ===== Artist bio (Wikipedia) =====
let radioBioCache = {};  // artist name key -> promise of { title, text, url, thumb } | null (a failed lookup is never kept)
let radioBioNow = null;  // the bio showing for radioInfoIdx
// The artist's bio, once per artist. Never rejects: a busy or failing service resolves null and is asked again next time.
function radioArtistBio(artist, mbidHint) {
  const k = radioNameKey(artist);
  if (!(k in radioBioCache)) radioBioCache[k] = radioArtistMbid(artist, mbidHint).then(id => id ? wikiArtistBio(id) : null).catch(() => undefined);
  const p = radioBioCache[k];
  return p.then(b => { if (b === undefined && radioBioCache[k] === p) delete radioBioCache[k]; return b || null; });
}
function radioBioFor(idx) {
  const src = radioInfoSource(idx);
  return src ? radioArtistBio(src.artist, trackMeta[idx] && trackMeta[idx].artistMbid) : Promise.resolve(null);
}
// The lookup for the song at idx failed (a definite none is kept in the cache, a failure is not)
function radioBioFailed(idx) {
  const src = radioInfoSource(idx);
  return !!src && !(radioNameKey(src.artist) in radioBioCache);
}
// Warm the cache for the song after this one, so its bio shows with it. Only with the artist's id: never a MusicBrainz search.
function radioPrefetchBio(idx) {
  const m = trackMeta[idx];
  if (m && MBID_RE.test(String(m.artistMbid || "")) && radioInfoSource(idx)) radioBioFor(idx);
}
// Text only (textContent): Wikipedia's extract is untrusted
function radioShowBio(bio) {
  const box = $("radioBio");
  if (!box) return;
  box.style.display = bio ? "" : "none";
  if (!bio) return;
  $("radioBioName").textContent = bio.title;
  $("radioBioText").textContent = bio.text;
  const link = $("radioBioLink");
  link.style.display = bio.url ? "" : "none";
  if (bio.url) link.href = bio.url; else link.removeAttribute("href");
}

// ===== Artist photo (Spotify) =====
// Last.fm no longer serves artist photos through its API, so the photo comes from Spotify (GET /artists/{id}).
// Pure: the smallest https image that is at least 2x the 148px slot (retina), else the largest; plus the artist's Spotify page.
function radioArtistPhotoFromSpotify(d) {
  const imgs = (d && Array.isArray(d.images) ? d.images : []).filter(i => i && typeof i.url === "string" && /^https:\/\/[^"'<>\s]+$/.test(i.url));
  if (!imgs.length) return null;
  const sorted = imgs.slice().sort((a, b) => (a.width || 0) - (b.width || 0));
  const pick = sorted.find(i => (i.width || 0) >= 296) || sorted[sorted.length - 1];
  const page = d.external_urls && d.external_urls.spotify;
  return { url: pick.url, link: typeof page === "string" && /^https:\/\/open\.spotify\.com\/[^"'<>\s]+$/.test(page) ? page : "" };
}

// Spotify id of the first artist of a playing track (SDK track: artists[].uri; Web API item: artists[].id)
function radioArtistId(track) {
  const a = track && track.artists && track.artists[0];
  if (!a) return "";
  const id = a.id || String(a.uri || "").split(":").pop();
  return /^[A-Za-z0-9]{10,}$/.test(id) ? id : "";
}

let radioPhotoCache = {};  // artist id -> promise of { url, link } | null (a failed request is never kept)
let radioPhotoId = "";     // artist whose photo is showing (or loading)
let radioPhotoSpotify;     // Spotify's answer for radioPhotoId: undefined while loading, null when it has no photo
function radioArtistPhoto(id) {
  if (!(id in radioPhotoCache)) radioPhotoCache[id] = spGet("/artists/" + id).then(radioArtistPhotoFromSpotify, () => undefined);
  return radioPhotoCache[id].then(p => { if (p === undefined) delete radioPhotoCache[id]; return p || null; });
}

function radioShowArtistPhoto(p) {
  const box = $("radioArtistPhoto"), img = $("radioArtistImg");
  if (!box || !img) return;
  if (p) { img.src = p.url; img.style.display = ""; } else { img.removeAttribute("src"); img.style.display = "none"; }
  if (p && p.link) box.href = p.link; else box.removeAttribute("href");
  const label = p && /\.wikipedia\.org\//.test(p.link || "") ? "Open the artist on Wikipedia" : "Open the artist on Spotify";
  if (box.setAttribute) { box.setAttribute("title", label); box.setAttribute("aria-label", label); }
}

// Spotify's photo; when Spotify has none, the bio's picture (linking to the article); else none
function radioPhotoChoice(spotifyPhoto, bio) {
  if (spotifyPhoto) return spotifyPhoto;
  return bio && bio.thumb ? { url: bio.thumb, link: bio.url } : null;
}

function radioWide() {
  return typeof window === "undefined" || !window.matchMedia || window.matchMedia("(min-width:1100px)").matches;
}

// Called on every player event: loads the photo when the playing artist changes (wide desktop only: phones never show it)
function radioSyncArtistPhoto(track) {
  const img = $("radioArtistImg");
  if (!img) return;
  const id = radioArtistId(track);
  const wide = radioWide();
  if (id === radioPhotoId && (!wide || img.getAttribute("src"))) return;
  if (id !== radioPhotoId) { radioPhotoId = id; radioPhotoSpotify = undefined; radioShowArtistPhoto(null); }
  if (!id || !wide) return;
  radioArtistPhoto(id).then(p => {
    if (id !== radioPhotoId) return;
    radioPhotoSpotify = p;
    radioShowArtistPhoto(radioPhotoChoice(p, radioBioNow));
    radioUpdateInfoVisibility();
  });
}

// Load the panel when the playing track changes (radioRenderNow runs on every player event)
function radioSyncInfo() {
  if (nowPlayingIndex === radioInfoIdx) return;
  radioInfoIdx = nowPlayingIndex;
  const idx = radioInfoIdx, sid = radioSession;
  radioHideInfo();
  if (idx < 0 || !radioInfoSource(idx)) return;
  const current = () => sid === radioSession && idx === radioInfoIdx;
  radioInfoFor(idx).then(info => { if (info && current()) radioRenderInfo(info, trackMeta[idx]); });
  const loadBio = retry => radioBioFor(idx).then(bio => {
    if (!current()) return;
    if (!bio && retry && radioBioFailed(idx)) {  // busy: once more, a few seconds later, if this song is still playing
      radioSleep(RADIO_BIO_RETRY_MS).then(() => { if (current()) loadBio(false); });
      return;
    }
    radioBioNow = bio; radioShowBio(bio);
    // Spotify answered with no photo for this artist: the bio's picture stands in
    if (bio && radioPhotoSpotify === null && radioWide()) radioShowArtistPhoto(radioPhotoChoice(null, bio));
    radioUpdateInfoVisibility();
    radioPrefetchBio(idx + 1);
  });
  loadBio(true);
}

// Motion helpers: CSS does the animating, these only restart a class (a no-op where the DOM is stubbed)
function restartClass(el, cls) {
  if (!el || !el.classList) return;
  el.classList.remove(cls);
  void el.offsetWidth;  // reflow, so the animation plays again
  el.classList.add(cls);
}

// Cover: a new URL starts the loading pulse, which ends when the image arrives (or fails)
let radioArtUrl = "";
function radioSetArt(url) {
  const el = $("radioArt");
  if (url === radioArtUrl) return;
  radioArtUrl = url;
  if (el.classList) el.classList.remove("failed");
  if (el.classList && url) {
    el.classList.add("loading");
    el.onload = () => { if (radioArtUrl === url) el.classList.remove("loading"); };
    el.onerror = () => { if (radioArtUrl === url) { el.classList.remove("loading"); el.classList.add("failed"); } };
  }
  if (url) el.src = url; else el.removeAttribute("src");
}

let radioHeroKey = "";  // the track the hero last faded in for
function radioHeroSwap(key) {
  if (key === radioHeroKey) return;
  const first = !radioHeroKey;
  radioHeroKey = key;
  if (!first) restartClass(document.querySelector && document.querySelector(".radio-now"), "hero-swap");
}

// Hero: the playing track (SDK track object or Spotify currently-playing item)
function radioRenderNow(track, paused) {
  radioSetPaused(paused);
  radioHeroLive = true;
  const meta = trackMeta[nowPlayingIndex];
  const img = track.album && track.album.images && track.album.images[0];
  radioHeroSwap(track.uri || track.id || track.name || "");
  radioSetArt(img ? img.url : (meta && meta.art) || "");
  $("radioTrack").textContent = track.name || (meta && meta.name) || "";
  const artists = (track.artists || []).map(a => a.name).join(", ");
  const album = track.album && track.album.name;
  $("radioArtist").textContent = artists + (album ? " · " + album : "");
  $("radioPlay").innerHTML = '<i class="ph-fill ph-' + (paused ? "play" : "pause") + '"></i>';
  radioNowLabel = (track.name || (meta && meta.name) || "") + (artists ? " \u00b7 " + artists : "");
  radioNowPaused = !!paused;
  radioSyncVolume();
  radioShowSource(radioActive && meta ? radioChipText(meta) : "", meta ? radioChipKind(meta) : null);
  radioSyncMore();
  if (radioMinimized) radioSyncHome();
  radioSyncMoment();
  radioSyncInfo();
  radioSyncArtistPhoto(track);
  radioRenderQueue();
}

// Why a track is playing: the Discover reason, the moment's date (Library in Moments) or the year it is from
function radioChipText(m) {
  if (!m) return "";
  if (m.more) return "More from " + m.more;
  if (m.source) return m.source;
  if (m.moment) return m.moment.chip;
  return m.fromPast && m.year ? "From " + m.year : "";
}
// The chip's look: More from <artist> (list plus: songs added), new music (sparkle, accent) or your past (clock, quiet)
function radioChipKind(m) {
  if (m && m.more) return { cls: "past", icon: "ph ph-list-plus" };
  if (m && m.source) return { cls: "", icon: "ph-fill ph-sparkle" };
  return { cls: "past", icon: "ph ph-clock" };
}

// One Up next row: cover (https only, so the URL is safe in an attribute), title and artist.
// newMoment marks the first song of a moment that is not the one playing (a stronger divider above it).
function radioQueueRowHtml(idx, m, esc, newMoment) {
  esc = esc || (s => s);
  const art = /^https:\/\/[^"'<>\s]+$/.test(m.art || "")
    ? '<img class="radio-row-art" src="' + m.art + '" alt="" loading="lazy">'
    : '<div class="radio-row-art"></div>';
  const text = radioChipText(m);
  const kind = radioChipKind(m);
  const chip = !text ? '' : '<span class="radio-chip' + (kind.cls ? ' ' + kind.cls : '') + '"><i class="' + kind.icon + '" aria-hidden="true"></i><span>' + esc(text) + '</span></span>';
  return '<div class="radio-row radio-row-play' + (newMoment ? ' moment-start' : '') + '" onclick="radioPlayFrom(' + idx + ')">' + art
    + '<div class="radio-row-text"><div class="radio-row-title">' + esc(m.name) + '</div><div class="radio-row-artist">' + esc(m.artist) + '</div></div>' + chip + '</div>';
}

// Up next: the matched tracks after the current one, plus a Tuning row while a top-up runs
function radioRenderQueue() {
  const box = $("radioUpNext");
  if (!box) return;
  const upRows = radioUpNextRows();
  let html = "", shown = 0;
  const idxs = [];
  const cur = trackMeta[nowPlayingIndex];
  let prevMoment = cur && cur.moment ? cur.moment.id : null;
  for (let i = Math.max(nowPlayingIndex + 1, 0); i < allTrackCount && shown < upRows; i++) {
    const m = trackMeta[i];
    if (!m) continue;
    const mid = m.moment ? m.moment.id : null;
    html += radioQueueRowHtml(i, m, escHtml, mid !== null && prevMoment !== null && mid !== prevMoment);
    if (mid !== null) prevMoment = mid;
    idxs.push(i);
    shown++;
  }
  if (radioRefilling && shown < upRows) {  // the Tuning row only takes a free slot
    html += '<div class="radio-row radio-row-tuning"><div class="radio-row-art skeleton"></div><div class="radio-row-text"><div class="radio-row-title">Tuning...</div></div></div>';
  }
  box.innerHTML = html;
  // rows are rebuilt on every player event: only a track that was not listed before slides in, and never the first fill
  const prev = radioQueueShown;
  radioQueueShown = idxs;
  if (prev.length && box.children && box.children.length) {
    idxs.forEach((idx, n) => { if (!prev.includes(idx) && box.children[n] && box.children[n].classList) box.children[n].classList.add("radio-row-in"); });
  }
}
let radioQueueShown = [];  // track indices listed in Up next at the last render

// Play the radio from a queued track onward (the Up next rows call this)
// A follower plays the note's songs from that row through the driver's last sent song, so the driver's seam stays right, on the
// device the music is on; never on another STM window's browser player.
async function radioPlayFrom(idx) {
  if (!radioActive || !matchedUris[idx]) return;
  const token = await getSpotifyToken();
  if (!token) return;
  let uris = radioUrisFrom(matchedUris, allTrackCount, matchedUris[idx]);
  if (radioFollower()) {
    const data = await getCurrentlyPlaying(token), d = data && data.device;
    if (d && d.name === STM_PLAYER_NAME && d.id !== sdkDeviceId) return;
    followPlaybackDevice(data);
    const end = uris.indexOf(radioContextLastUri);
    if (end >= 0) uris = uris.slice(0, end + 1);
  }
  const ok = await spotifyPlay(token, uris);
  if (!ok) showStatus("Playback failed. Is Spotify active?", "error");
  else radioPendingReissue = false;  // the new context already holds every queued track
}

// ===== This moment (Library in Moments) =====
// The queued tracks of a moment, in order
function radioMomentIndices(id) {
  const out = [];
  for (let i = 0; i < allTrackCount; i++) if (matchedUris[i] && trackMeta[i] && trackMeta[i].moment && trackMeta[i].moment.id === id) out.push(i);
  return out;
}
// The first queued track after idx that belongs to another moment (-1: none queued yet)
function radioNextMomentIndex(idx) {
  const cur = trackMeta[idx], id = cur && cur.moment ? cur.moment.id : null;
  for (let i = idx + 1; i < allTrackCount; i++) {
    const m = trackMeta[i];
    if (matchedUris[i] && m && m.moment && m.moment.id !== id) return i;
  }
  return -1;
}

let radioMomentShown = null;  // id of the moment the panel shows
function radioSyncMoment() {
  const box = $("radioMoment");
  if (!box) return;
  const meta = radioActive ? trackMeta[nowPlayingIndex] : null;
  const m = meta && meta.moment;
  box.style.display = m ? "" : "none";
  if (!m) { radioMomentShown = null; return; }
  // Next moment works before the next moment is queued (it is fetched then); only a finished library or a pending jump disables
  // it, and on a follower (it adds no songs: the driver does) no next moment queued yet
  const noNext = radioNextMomentIndex(nowPlayingIndex) < 0;
  if ($("momentNextBtn")) $("momentNextBtn").disabled = radioJumpFrom !== null || ((radioExhausted || radioFollower()) && noNext);
  if (m.id === radioMomentShown) return;
  radioMomentShown = m.id;
  $("radioMomentLabel").textContent = m.label;
  $("radioMomentMeta").textContent = radioMomentMeta(m);
  radioResetSaveMoment();
}
function radioResetSaveMoment() {
  const btn = $("momentSaveBtn");
  if (!btn) return;
  btn.disabled = false; btn.className = "btn-save-playlist"; btn.onclick = saveMomentPlaylist;
  btn.innerHTML = '<i class="ph ph-plus" aria-hidden="true"></i> Save this moment';
}

// Next moment: play from the first song of the next queued moment
// When none is queued yet, the rest of this moment is dropped and the next one is fetched; it plays as soon as its first
// song is matched (radioFill)
function radioNextMoment() {
  const idx = radioNextMomentIndex(nowPlayingIndex);
  if (idx >= 0) { radioPlayFrom(idx); return; }
  const cur = trackMeta[nowPlayingIndex], id = cur && cur.moment ? cur.moment.id : null;
  if (!radioActive || id === null || radioExhausted || radioFollower()) return;  // a follower adds no songs: the driver does
  radioCarry = radioCarry.filter(p => !(p.moment && p.moment.id === id));
  radioJumpFrom = id;
  if ($("momentNextBtn")) $("momentNextBtn").disabled = true;
  if (!radioRefilling) continueRadio();
}

// Save the playing moment (its queued songs) as a Spotify playlist named after its date
async function saveMomentPlaylist() {
  const meta = trackMeta[nowPlayingIndex], m = meta && meta.moment;
  if (!m) return;
  const uris = radioMomentIndices(m.id).map(i => matchedUris[i]);
  await saveAsPlaylist($("momentSaveBtn"), uris, m.label, () => radioMomentShown === m.id);
}

// ===== More from this artist =====
// One tap on the playing song queues MORE_FROM_COUNT songs by its artist right after it; the rest of Up next moves down.
// They reach Spotify at the end of the current song (the seam), so nothing is cut. Not in Moments (a moment is what you
// played then), not on a follower (the driver adds songs). Design: docs/superpowers/specs/2026-12-19-more-from-artist-design.md

// Can the playing song (at idx) take More from <artist>?
function radioMoreAllowed(idx) {
  return !!radioActive && radioActiveHow !== "moments" && !radioFollower() && idx >= 0 && !!matchedUris[idx] && !!trackMeta[idx];
}
// The artist name as the listen has it (ListenBrainz keys and searches use it), else Spotify's first artist
function radioMoreArtist(m) {
  return (m && (m.lfmArtist || String(m.artist || "").split(", ")[0])) || "";
}
// The button follows the playing song (radioRenderNow, and the hero's resets)
function radioSyncMore() {
  const btn = $("radioMoreBtn");
  if (!btn) return;
  const idx = typeof nowPlayingIndex === "number" ? nowPlayingIndex : -1;
  const ok = radioMoreAllowed(idx);
  btn.style.display = ok ? "" : "none";
  if (!ok) return;
  const label = "More from " + radioMoreArtist(trackMeta[idx]);
  btn.setAttribute("aria-label", label); btn.title = label;
  btn.disabled = radioMoreBusy;
  btn.setAttribute("aria-busy", radioMoreBusy ? "true" : "false");
}

// Songs by the artist that you played, most played first, from the play maps (your top recordings): [{ track, plays }]
function radioMorePlayed(maps, artist) {
  if (!maps || !maps.tracks) return [];
  const pre = radioNameKey(artist) + "||", out = [];
  maps.tracks.forEach((plays, key) => { if (key.startsWith(pre) && key.length > pre.length) out.push({ track: key.slice(pre.length), plays }); });
  return out.sort((a, b) => b.plays - a.plays);
}
// The artist's top songs: ListenBrainz with the artist's id, else (no id, a failure, a 401) Spotify's artist search
async function radioMoreTop(artist, mbid) {
  let songs = [];
  if (mbid && !lbTopSongsOff) {
    try { songs = await lbArtistTopRecordings(mbid); }
    catch (e) { if (e && e.status === 401) lbTopSongsOff = true; }
  }
  if (!songs.length) songs = await spotifyArtistTopTracks(await getSpotifyToken(), artist).catch(() => []);
  return songs;
}

async function radioMoreFromArtist() {
  const idx = nowPlayingIndex;
  if (!radioMoreAllowed(idx) || radioMoreBusy) return;
  const sid = radioSession, cur = trackMeta[idx], artist = radioMoreArtist(cur), station = radioActiveStation;
  radioMoreBusy = true; radioSyncMore();
  try {
    const token = await getSpotifyToken();
    if (!token || sid !== radioSession) return;
    if (spotifyBlockedFor() > 0) { showStatus(spotifyLimitMessage(), "error"); return; }
    const maps = await radioPlayMaps(radioUser).catch(() => null);
    if (sid !== radioSession) return;
    const mbid = cur.artistMbid || (maps && maps.artistMbids && maps.artistMbids.get(radioNameKey(artist))) || null;
    const top = await radioMoreTop(artist, mbid).catch(() => []);
    if (sid !== radioSession) return;
    const curKey = radioNameKey(cur.lfmTrack || cur.name);
    const list = radioMoreOrder(radioMorePlayed(maps, artist), top, station).filter(c => radioNameKey(c.track) !== curKey);
    const entries = [];
    for (const c of list) {
      if (entries.length >= MORE_FROM_COUNT || spotifyBlockedFor() > 0) break;
      const cached = (artist + "||" + c.track).toLowerCase() in searchCache;  // no pause needed before the next one
      const hit = await spotifySearch(token, artist, c.track);
      if (sid !== radioSession) return;
      // a song already in this session (played or queued) is not "more"
      if (hit && !uriToIndices[hit.uri] && !entries.some(e => e.uri === hit.uri)) {
        radioSeen.add(radioTrackKey(artist, c.track));
        const meta = {
          name: hit.name || c.track,
          artist: (hit.artists && hit.artists.length ? hit.artists.map(a => a.name).join(", ") : artist),
          album: (hit.album && hit.album.name) || "", page: null, year: null, art: radioCoverUrl(hit),
          lfmArtist: artist, lfmTrack: c.track, artistMbid: mbid, more: artist
        };
        if (c.fromPast) meta.fromPast = true;
        entries.push({ uri: hit.uri, meta });
        if (entries.length >= MORE_FROM_COUNT) break;
      }
      if (!cached) await radioSleep(SEARCH_DELAY);
      if (sid !== radioSession) return;
    }
    if (!entries.length) {
      if (spotifyBlockedFor() > 0) showStatus(spotifyLimitMessage(), "error");
      else showStatus("No more songs by " + artist + " found.", "warn");
      return;
    }
    radioMoreInsert(entries, idx);
  } finally {
    radioMoreBusy = false; radioSyncMore();
  }
}

// Put the songs after the one playing now (the song may have changed during the lookup: they still come next), then let the
// seam send them: the current song becomes the last one Spotify was sent, so everything after it is swapped in near its end
function radioMoreInsert(entries, fallbackIdx) {
  const at = nowPlayingIndex >= 0 && matchedUris[nowPlayingIndex] ? nowPlayingIndex : fallbackIdx;
  const r = radioShiftInsert(matchedUris, trackMeta, allTrackCount, at, entries);
  matchedUris = r.matched; trackMeta = r.meta; allTrackCount = r.count;
  uriToIndices = {};
  for (let i = 0; i < allTrackCount; i++) if (matchedUris[i]) registerUri(matchedUris[i], i);
  entries.forEach(e => sessionQueue.add(e.uri));
  totalMatched += entries.length;
  radioRenderQueue();
  const playing = (sdkPlaying() ? _sdkCurrentUri : radioCurrentUri) || matchedUris[at];
  radioContextLastUri = playing;
  // No seam on a phone driver, nor without a recent reading of the device: re-issue from where the song is (as a top-up does)
  if (radioPhoneDriver() || (!radioCanSeam() && !radioPaused)) radioReissue();
  else if (radioPaused && !radioCanSeam()) radioPendingReissue = true;
  checkLikedTracks();
  if (typeof handoffChanged === "function") handoffChanged();
}

// ===== node test exports (no-op in browsers) =====
if (typeof module !== "undefined" && module.exports) {
  module.exports = { radioShiftInsert, radioMoreOrder, radioChipKind, radioVolumeIcon, radioPickTime, radioWeightsFor, radioPickFromListens, radioTrackKey, radioFirstYear, radioNameKey, radioPlaysText, radioStatsHtml, radioYearRange, radioMomentFromTracks, radioMomentLabel, radioMomentChip, radioMomentMeta, radioHomeHeadline, radioSessionTitle, radioLibraryYears, radioChipText, radioRateLimitText, radioRemaining, radioUrisFrom, radioShouldRefill, radioSeamDue, radioCoverUrl, radioTransportRequest, radioQueueRowHtml, radioArtistPhotoFromSpotify, radioArtistId, radioExactMbid, radioPhotoChoice, discoverParseStation, discoverInterleave, discoverShuffle, discoverVerdict, discoverStatsHtml, mixKindAt, radioRemoteLeft };
}

// A resized window changes how many Up next rows fit (wide layout)
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  let _upNextResizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(_upNextResizeTimer);
    _upNextResizeTimer = setTimeout(() => { if (radioActive) radioRenderQueue(); }, 150);
  });
}
