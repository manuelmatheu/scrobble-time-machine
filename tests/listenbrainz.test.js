const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

global.window = { location: { origin: "http://localhost", pathname: "/" } };
const load = f => vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), { filename: f });
load("config.js");
load("listenbrainz.js");

// A fetch stub: answers from a queue of { status, body, headers }, records the URLs asked
let asked = [], answers = [];
global.fetch = async url => {
  asked.push(url);
  const a = answers.shift() || { status: 200, body: {} };
  const h = a.headers || {};
  return { ok: a.status >= 200 && a.status < 300, status: a.status, headers: { get: k => (k.toLowerCase() in h ? String(h[k.toLowerCase()]) : null) }, json: async () => a.body };
};
let slept = [];
global.lbSleep = async ms => { slept.push(ms); };
const reset = () => { asked = []; answers = []; slept = []; global.lbBlockedUntil = 0; vm.runInThisContext("lbBlockedUntil = 0"); };

const raw = (over, info) => Object.assign({ listened_at: 1500000000, track_metadata: Object.assign({ artist_name: "Radiohead", track_name: "Airbag", release_name: "OK Computer", additional_info: info || {} }) }, over);

(async () => {
  // lbNormalizeListens: Spotify IDs, duplicates, missing fields, album
  const withUrl = raw({}, { origin_url: "https://open.spotify.com/track/5iHGwGiLwmicVeum5dKryB" });
  assert.deepEqual(lbNormalizeListens([withUrl]), [{ artist: "Radiohead", track: "Airbag", album: "OK Computer", uts: 1500000000, spotifyId: "5iHGwGiLwmicVeum5dKryB", artistMbid: null }]);
  // the first artist's MusicBrainz id, when ListenBrainz mapped the listen
  const mapped = raw(); mapped.track_metadata.mbid_mapping = { artist_mbids: ["a74b1b7f-71a5-4011-9441-d0b5e4122711", "b"] };
  assert.equal(lbNormalizeListens([mapped])[0].artistMbid, "a74b1b7f-71a5-4011-9441-d0b5e4122711");
  const badMbid = raw(); badMbid.track_metadata.mbid_mapping = { artist_mbids: ["nope"] };
  assert.equal(lbNormalizeListens([badMbid])[0].artistMbid, null);
  assert.equal(lbNormalizeListens([raw({}, { spotify_id: "https://open.spotify.com/track/abc?si=x" })])[0].spotifyId, "abc");
  assert.equal(lbNormalizeListens([raw({}, { origin_url: "https://www.youtube.com/watch?v=x" })])[0].spotifyId, null);
  assert.equal(lbNormalizeListens([raw()])[0].spotifyId, null);
  assert.equal(lbNormalizeListens([raw(), raw()]).length, 1, "exact duplicates are dropped");
  assert.equal(lbNormalizeListens([raw(), raw({ listened_at: 1500000001 })]).length, 2, "the same song at another time is kept");
  const noTrack = raw(); delete noTrack.track_metadata.track_name;
  assert.equal(lbNormalizeListens([noTrack]).length, 0);
  const noAlbum = raw(); delete noAlbum.track_metadata.release_name;
  assert.equal(lbNormalizeListens([noAlbum])[0].album, "");
  assert.deepEqual(lbNormalizeListens(null), []);

  // lbListens: the exact URL (name encoded), the span from the payload
  reset();
  answers.push({ status: 200, body: { payload: { listens: [withUrl], oldest_listen_ts: 100, latest_listen_ts: 200 } } });
  const got = await lbListens("Some User", { maxTs: 1500000000, count: 25 });
  assert.equal(asked[0], "https://api.listenbrainz.org/1/user/Some%20User/listens?count=25&max_ts=1500000000");
  assert.equal(got.oldest, 100); assert.equal(got.latest, 200); assert.equal(got.listens.length, 1);
  reset(); answers.push({ status: 200, body: { payload: { listens: [] } } });
  await lbListens("u", { minTs: 7, count: 15 });
  assert.equal(asked[0], "https://api.listenbrainz.org/1/user/u/listens?count=15&min_ts=7");

  // lbListenCount
  reset(); answers.push({ status: 200, body: { payload: { count: 4321 } } });
  assert.equal(await lbListenCount("u"), 4321);
  assert.equal(asked[0], "https://api.listenbrainz.org/1/user/u/listen-count");

  // lbYearCounts: 204 is "not computed yet"; empty years are dropped
  reset(); answers.push({ status: 204, body: null });
  assert.equal(await lbYearCounts("u"), null);
  assert.equal(asked[0], "https://api.listenbrainz.org/1/stats/user/u/listening-activity?range=all_time");
  reset(); answers.push({ status: 200, body: { payload: { listening_activity: [{ time_range: "2009", listen_count: 0, from_ts: 0, to_ts: 0 }, { time_range: "2010", listen_count: 5, from_ts: 1, to_ts: 2 }] } } });
  assert.deepEqual(await lbYearCounts("u"), [{ year: 2010, from: 1, to: 2, count: 5 }]);

  // lbTopArtists / lbTopRecordings
  reset(); answers.push({ status: 200, body: { payload: { artists: [{ artist_name: "Primus", artist_mbid: "p1", listen_count: 11 }], total_artist_count: 9 } } });
  assert.deepEqual(await lbTopArtists("u", "month", 5, 0), { artists: [{ name: "Primus", mbid: "p1", plays: 11 }], total: 9 });
  assert.equal(asked[0], "https://api.listenbrainz.org/1/stats/user/u/artists?range=month&count=5&offset=0");
  reset(); answers.push({ status: 204 });
  assert.equal(await lbTopArtists("u", "month", 5, 0), null);
  reset(); answers.push({ status: 200, body: { payload: { recordings: [{ artist_name: "Morphine", track_name: "Buena", listen_count: 172 }], total_recording_count: 3 } } });
  assert.deepEqual(await lbTopRecordings("u", "all_time", 1000, 1000), { recordings: [{ artist: "Morphine", track: "Buena", plays: 172 }], total: 3 });
  assert.equal(asked[0], "https://api.listenbrainz.org/1/stats/user/u/recordings?range=all_time&count=1000&offset=1000");

  // lbSimilarArtists (labs) and lbArtistTopRecordings
  reset(); answers.push({ status: 200, body: [{ name: "Nirvana", artist_mbid: "n1", score: 3 }] });
  assert.deepEqual(await lbSimilarArtists("x"), [{ name: "Nirvana", mbid: "n1" }]);
  assert.equal(asked[0], "https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=x&algorithm=" + LB_SIMILAR_ALGO);
  reset(); answers.push({ status: 200, body: [{ recording_name: "Karma Police" }, { recording_name: "Creep" }] });
  assert.deepEqual(await lbArtistTopRecordings("r1"), ["Karma Police", "Creep"]);
  assert.equal(asked[0], "https://api.listenbrainz.org/1/popularity/top-recordings-for-artist/r1");

  // mbArtistMbid: the best MusicBrainz match; calls are spaced a second apart
  reset(); answers.push({ status: 200, body: { artists: [{ id: "a74b", name: "Radiohead" }] } }, { status: 200, body: { artists: [] } });
  assert.equal(await mbArtistMbid('Radio"head'), "a74b");
  assert.equal(asked[0], "https://musicbrainz.org/ws/2/artist?query=artist%3A%22Radiohead%22&fmt=json&limit=1");
  assert.equal(await mbArtistMbid("Nobody"), null);
  assert.equal(slept.length, 1, "the second lookup waited");
  // mbSearchArtists: the hits with their names and scores; a busy MusicBrainz throws
  reset(); vm.runInThisContext("mbLastAt = 0");
  answers.push({ status: 200, body: { artists: [{ id: "low", name: "Low", score: 100 }] } }, { status: 503, body: {} });
  assert.deepEqual(await mbSearchArtists("Low", 3), [{ id: "low", name: "Low", score: 100 }]);
  assert.equal(asked[0], "https://musicbrainz.org/ws/2/artist?query=artist%3A%22Low%22&fmt=json&limit=3");
  await assert.rejects(mbSearchArtists("Low", 3));
  // calls made together still go out one per 1.1 s (each reserves its slot before waiting)
  reset(); vm.runInThisContext("mbLastAt = 0");
  await Promise.all(["A", "B", "C"].map(n => mbSearchArtists(n, 1)));
  assert.equal(slept.length, 2);
  assert.ok(slept[0] > 1000 && slept[1] > 2100, "spaced, not a burst: " + slept);

  // lbFetch: errors carry the status; a 429 sets the cooldown and the next call waits it out first
  reset(); answers.push({ status: 404, body: { error: "Cannot find user" } });
  await assert.rejects(lbListenCount("nobody"), e => e.status === 404 && e.message === "no such user");
  reset(); answers.push({ status: 429, headers: { "x-ratelimit-reset-in": 4, "x-ratelimit-remaining": 0 } });
  await assert.rejects(lbListenCount("u"), e => e.status === 429 && e.message === "ListenBrainz rate limit");
  const wait = lbBlockedFor();
  assert.ok(wait > 3000 && wait <= 4000, "cooldown from X-RateLimit-Reset-In: " + wait);
  answers.push({ status: 200, body: { payload: { count: 1 } } });
  assert.equal(await lbListenCount("u"), 1);
  assert.equal(slept.length, 1); assert.ok(slept[0] > 3000 && slept[0] <= 4000);
  // the last request of a window (Remaining 0) also sets the cooldown, without an error
  reset(); answers.push({ status: 200, headers: { "x-ratelimit-remaining": 0, "x-ratelimit-reset-in": 2 }, body: { payload: { count: 1 } } });
  await lbListenCount("u");
  assert.ok(lbBlockedFor() > 1000);
  // other failures
  reset(); answers.push({ status: 500 });
  await assert.rejects(lbListenCount("u"), e => e.status === 500 && e.message === "ListenBrainz error");
  reset(); global.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(lbListenCount("u"), e => e.status === 0);

  console.log("listenbrainz: ok");
})().catch(e => { console.error(e); process.exit(1); });
