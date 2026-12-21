const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

global.window = { location: { origin: "http://localhost", pathname: "/" } };
global.document = { getElementById: () => null, createElement: () => ({ set textContent(v) { this.t = String(v); }, get innerHTML() { return this.t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); } }) };  // enough for escHtml
const load = f => vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), { filename: f });
const run = code => vm.runInThisContext(code);
load("config.js");
load("radio.js");
load("spotify.js");
load("ui.js");
load("player.js");
const realSpotifySearch = global.spotifySearch;  // the real one, before the tests stub it
const realSpotifyTrackById = global.spotifyTrackById;
const realSpotifyArtistTopTracks = global.spotifyArtistTopTracks;
const realSpotifyPlay = global.spotifyPlay;
const realShowStatus = global.showStatus;

function reset() {
  run("radioCarry = []; matchedUris = {}; allTrackCount = 0; uriToIndices = {}; totalMatched = 0; trackMeta = {}; sessionQueue = new Set(); radioSeen = new Set(); radioWeights = [{ from: 1400000000, to: 1600000000, count: 1000 }]; radioFailures = 0; radioUser = 'tester'; radioActive = true; radioExhausted = false; radioRefilling = false; radioPaused = false; radioPendingReissue = false; sdkReady = false; lastSearchError = null; radioPlayMapsCache = {}; discoverWarnedStats = false; radioBuf = { past: [], new: [] }; radioMixCursor = 0;");
}
const song = (n, uts) => ({ listens: [{ artist: "Artist", track: "Song " + n, album: "", uts: uts || 1500000000, spotifyId: null }], oldest: 1, latest: 2e9 });
const uriFor = name => "spotify:track:" + name.replace(/ /g, "_");

(async () => {
  global.showStatus = () => {};
  global.getSpotifyToken = async () => "token";
  let sleeps = [];
  global.radioSleep = async ms => { sleeps.push(ms); };
  run("function registerUri(u, i) { (uriToIndices[u] = uriToIndices[u] || []).push(i); }");
  global.spotifySearch = async (token, artist, track) => ({ uri: uriFor(track), name: track, album: { images: [] } });

  // 1. fills unique tracks and records bookkeeping
  reset(); let n = 0;
  global.lbListens = async () => song(n++);
  assert.equal(await run("radioFill(5)"), 5);
  assert.equal(run("allTrackCount"), 5);
  assert.equal(run("matchedUris[0]"), "spotify:track:Song_0");
  assert.equal(run("sessionQueue.size"), 5);
  const meta0 = run("trackMeta[0]");
  assert.equal(meta0.name, "Song 0");
  assert.equal(meta0.page, null);  // no positions on ListenBrainz
  assert.equal(meta0.year, 2017);
  assert.equal(meta0.fromPast, true);  // a Library pick is from your history: "From 2017" in the hero and the Up next row
  assert.match(run("radioQueueRowHtml(0, trackMeta[0], s => s)"), /radio-chip past.*From 2017/);

  // 2. the same scrobble picked twice is queued once
  reset(); const seq = [0, 0, 1, 2]; let c = 0;
  global.lbListens = async () => song(seq[c++]);
  assert.equal(await run("radioFill(3)"), 3);
  assert.deepEqual([0, 1, 2].map(i => run("trackMeta[" + i + "].name")), ["Song 0", "Song 1", "Song 2"]);

  // 3. two different scrobbles that resolve to one Spotify URI are queued once
  reset(); c = 0;
  const seq3 = [0, 1, 2, 3];
  global.lbListens = async () => song(seq3[c++]);
  global.spotifySearch = async (token, artist, track) => ({ uri: track === "Song 1" ? uriFor("Song 0") : uriFor(track), name: track, album: { images: [] } });
  assert.equal(await run("radioFill(3)"), 3);
  assert.equal(new Set(Object.values(run("matchedUris"))).size, 3);
  global.spotifySearch = async (token, artist, track) => ({ uri: uriFor(track), name: track, album: { images: [] } });

  // 4. a fill that goes stale (Cancel, Back, or a new mode) adds nothing
  reset(); n = 0;
  global.lbListens = async () => { run("radioSession++"); return song(n++); };
  assert.equal(await run("radioFill(3)"), 0);
  assert.equal(run("allTrackCount"), 0);

  // 5. Last.fm fails, then recovers: backoff, then the streak resets
  reset(); n = 0; sleeps = []; let fails = 6;
  global.lbListens = async () => { if (fails-- > 0) throw new Error("boom"); return song(n++); };
  assert.equal(await run("radioFill(2)"), 2);
  assert.equal(sleeps[0], 1000);
  assert.equal(run("radioFailures"), 0);

  // 6. Last.fm keeps failing: terminates, backoff is capped at 8 seconds
  reset(); sleeps = [];
  global.lbListens = async () => { throw new Error("down"); };
  assert.equal(await run("radioFill(3)"), 0);
  assert.ok(run("radioFailures") >= 3);
  assert.equal(Math.max(...sleeps), 8000);

  // 7. a library with one unique track: terminates and returns what it found
  reset(); sleeps = [];
  global.lbListens = async () => song(0);
  assert.equal(await run("radioFill(3)"), 1);
  assert.equal(run("radioFailures"), 0);

  // 8. radioMaybeRefill records the now-playing uri and position
  reset();
  run("matchedUris = { 0: 'a', 1: 'b' }; allTrackCount = 2; radioRefilling = true;");
  run("radioMaybeRefill('a', 4200)");
  assert.equal(run("radioCurrentUri"), "a");
  assert.equal(run("radioLastPos"), 4200);

  // shared setup for continueRadio cases: one track already queued and playing
  const existing = "matchedUris = { 0: 'spotify:track:Existing' }; allTrackCount = 1; uriToIndices = { 'spotify:track:Existing': [0] }; radioCurrentUri = 'spotify:track:Existing';";
  const defaultSearch = async (token, artist, track) => ({ uri: uriFor(track), name: track, album: { images: [] } });
  let statuses = [], played = [];
  global.showStatus = m => statuses.push(m);
  global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };
  global.checkLikedTracks = () => {};

  // 9. an exhausted library is marked exhausted, says so, and never re-issues playback
  reset(); statuses = []; played = []; global.spotifySearch = defaultSearch;
  run(existing); run("radioSeen = new Set(['artist||song 0']);");
  global.lbListens = async () => song(0);
  await run("continueRadio()");
  assert.equal(run("radioExhausted"), true);
  assert.ok(statuses.some(m => /No more new tracks/.test(m)));
  assert.equal(played.length, 0);
  assert.equal(run("radioRefilling"), false);

  // 10. a transient Spotify failure (search error, or no token) must not end the stream
  reset(); statuses = []; played = []; n = 0; run(existing);
  global.lbListens = async () => song(n++);
  global.spotifySearch = async () => { run("lastSearchError = 'Rate limited (429)'"); return null; };
  await run("continueRadio()");
  assert.equal(run("radioExhausted"), false);
  assert.ok(!statuses.some(m => /No more new tracks/.test(m)));
  reset(); statuses = []; n = 0; run(existing); global.spotifySearch = defaultSearch;
  global.getSpotifyToken = async () => null;
  await run("continueRadio()");
  assert.equal(run("radioExhausted"), false);
  global.getSpotifyToken = async () => "token";

  // 11. a top-up that finishes while paused must not resume playback; it re-issues on resume
  reset(); played = []; n = 0; global.spotifySearch = defaultSearch; run(existing); run("radioPaused = true;");
  global.lbListens = async () => song(n++);
  await run("continueRadio()");
  assert.equal(played.length, 0);
  assert.equal(run("radioPendingReissue"), true);
  run("radioSetPaused(false)");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  assert.equal(played[0][0], "spotify:track:Existing");
  assert.ok(played[0].length > 1);
  assert.equal(run("radioPendingReissue"), false);
  run("radioSetPaused(false)");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  reset(); played = []; n = 100; run(existing);
  await run("continueRadio()");
  assert.equal(played.length, 1);

  // 12b. with the SDK driving, a finished top-up does not touch playback: it waits for the seam
  reset(); played = []; n = 100; run(existing); run("sdkReady = true; sdkDeviceId = 'dev'; _sdkCurrentUri = 'spotify:track:Existing'; radioContextLastUri = 'spotify:track:Existing'; _sdkDurationMs = 180000; _sdkPositionMs = 12000;");
  global.lbListens = async () => song(n++);
  await run("continueRadio()");
  assert.equal(played.length, 0);
  assert.equal(run("radioPendingReissue"), true);
  run("radioMaybeSeam()");  // mid-song: still nothing
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 0);
  let playOpts = null;
  global.spotifyPlay = async (token, uris, pos, opts) => { played.push(uris); playOpts = opts; return true; };
  run("_sdkPositionMs = 179000;");
  run("radioMaybeSeam(); radioMaybeSeam();");  // two ticks in the window fire once
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  assert.notEqual(played[0][0], "spotify:track:Existing");  // starts at the first new track
  assert.ok(played[0].length > 1);
  assert.deepEqual(playOpts, { quick: true });
  assert.equal(run("radioPendingReissue"), false);
  global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };
  run("sdkReady = false;");

  // 12b1. another Connect device (polling): a finished top-up waits for the end of the last track we sent, then swaps quick
  reset(); played = []; n = 100; run(existing);
  run("sdkReady = false; radioActive = true; radioSeaming = false; radioContextLastUri = 'spotify:track:Existing'; remoteSeamAt = 0; remoteFastAt = 0; remoteNow = { uri: 'spotify:track:Existing', pos: 12000, dur: 180000, playing: true, at: Date.now() };");
  global.lbListens = async () => song(n++);
  await run("continueRadio()");
  assert.equal(played.length, 0);                       // mid-song on a polled device: no re-issue
  assert.equal(run("radioPendingReissue"), true);
  let polls = 0; const realPoll = global.pollNowPlaying; global.pollNowPlaying = () => { polls++; };
  run("radioRemoteTick()");                             // 168s left: nothing, no fast poll
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 0); assert.equal(polls, 0);
  run("remoteNow.pos = 170000; remoteNow.at = Date.now();");  // 10s left: re-sync every second, still no swap
  run("radioRemoteTick(); radioRemoteTick();");
  assert.equal(polls, 1);
  assert.equal(played.length, 0);
  global.pollNowPlaying = realPoll;
  global.spotifyPlay = async (token, uris, pos, opts) => { played.push(uris); playOpts = opts; return true; };
  run("remoteNow.pos = 178500; remoteNow.at = Date.now();");  // 1.5s left: inside the window
  run("radioRemoteTick(); radioRemoteTick();");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);                       // one swap even with two ticks
  assert.notEqual(played[0][0], "spotify:track:Existing");
  assert.deepEqual(playOpts, { quick: true });
  run("radioRemoteTick();");                            // a failed or repeated swap is not retried inside 3s
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  // missed it: Spotify moved on to a track that is not ours. The late recovery re-issues once
  played = []; run("radioContextLastUri = 'spotify:track:Existing'; radioSeaming = false;");
  assert.equal(run("radioRecoverRunOff('spotify:track:Elsewhere')"), false);     // we were not at the last track before
  assert.equal(run("radioRecoverRunOff('spotify:track:Existing')"), true);
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  run("radioContextLastUri = 'spotify:track:Existing'; radioPaused = true;");     // paused: the tick stays quiet
  played = []; run("radioSeaming = false; remoteSeamAt = 0; remoteNow = { uri: 'spotify:track:Existing', pos: 179000, dur: 180000, playing: true, at: Date.now() }; radioRemoteTick();");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 0);
  // no recent reading to time a swap from: the old behaviour (re-issue now) stays
  reset(); played = []; n = 200; run(existing); run("radioPaused = false; remoteNow = null; sdkReady = false;");
  global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };
  await run("continueRadio()");
  assert.equal(played.length, 1);
  run("radioActive = false; radioPaused = false; remoteNow = null; radioContextLastUri = null;");

  // 12b1b. the music just moved to a speaker (or started on one) with only its first song sent: the rest goes at once, from
  // where the song is, not at its end (so the speaker holds the whole queue even if this window closes or sleeps)
  reset(); played = []; n = 300; run(existing);
  run("sdkReady = false; radioActive = true; radioSeaming = false; radioContextLastUri = 'spotify:track:Existing'; remoteSeamAt = 0; remoteFastAt = 0; remoteNow = null;");
  run("setPlaybackDevice({ id: 'spk', name: 'Kitchen', type: 'Speaker' })");
  run("remoteNow = { uri: 'spotify:track:Existing', pos: 12000, dur: 180000, playing: true, at: Date.now() };");
  await run("continueRadio()");
  let flushPos = null;
  global.spotifyPlay = async (token, uris, pos, opts) => { played.push(uris); flushPos = pos; playOpts = opts; return true; };
  run("radioRemoteTick(); radioRemoteTick();");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);                              // once, mid-song
  assert.equal(played[0][0], "spotify:track:Existing");        // from the song that plays...
  assert.ok(played[0].length > 1);                             // ...with the rest behind it
  assert.ok(flushPos >= 12000 && flushPos < 14000);            // where it is, not from the start
  assert.deepEqual(playOpts, { quick: true });
  assert.equal(run("radioMovedAt"), 0);                        // only once: later songs join at the seam as usual
  // a fill still running is waited for (the whole queue goes in one play, not part of it now and the rest later)
  run("radioContextLastUri = 'spotify:track:Existing'; radioSeaming = false; remoteSeamAt = 0; radioMovedAt = Date.now(); radioRefilling = true;"); played = [];
  run("radioRemoteTick();"); await new Promise(r => setImmediate(r));
  assert.equal(played.length, 0); assert.ok(run("radioMovedAt") > 0);
  run("radioRefilling = false;");
  // a move long ago does not count
  run("radioContextLastUri = 'spotify:track:Existing'; radioSeaming = false; remoteSeamAt = 0; radioMovedAt = Date.now() - RADIO_MOVE_FLUSH_MS - 1;"); played = [];
  run("radioRemoteTick();"); await new Promise(r => setImmediate(r));
  assert.equal(played.length, 0);
  run("setPlaybackDevice(null); radioActive = false; remoteNow = null; radioContextLastUri = null; radioMovedAt = 0;");
  global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };

  // 12b2. the swap waits for the last track we sent to Spotify, whatever Spotify reports as queued next (its autoplay can add its own)
  reset(); played = []; run(existing);
  run("sdkReady = true; sdkDeviceId = 'dev'; _sdkCurrentUri = 'spotify:track:Elsewhere'; radioContextLastUri = 'spotify:track:Existing'; _sdkDurationMs = 180000; _sdkPositionMs = 179500; radioPendingReissue = true;");
  run("radioMaybeSeam()");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 0);
  assert.equal(run("radioPendingReissue"), true);  // still waiting
  // 12b3. Next on the last track Spotify holds (the first song plays alone) swaps the unsent tracks in instead of running off the end
  reset(); played = []; n = 100; run(existing); run("radioActive = true; sdkReady = true; sdkDeviceId = 'dev'; _sdkCurrentUri = 'spotify:track:Existing'; radioContextLastUri = 'spotify:track:Existing'; _sdkDurationMs = 180000; _sdkPositionMs = 12000; radioSeaming = false;");
  assert.equal(run("radioSkipHandled()"), false, "nothing unsent and no top-up running: Spotify's own next is fine");
  global.lbListens = async () => song(n++);
  await run("continueRadio()");
  assert.equal(played.length, 0);
  assert.equal(run("radioSkipHandled()"), true);
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  assert.notEqual(played[0][0], "spotify:track:Existing");  // starts at the first new track, mid-song
  run("_sdkCurrentUri = 'spotify:track:Elsewhere'; radioSeaming = false;");
  assert.equal(run("radioSkipHandled()"), false, "not on the last sent track: Spotify's next works");
  // pressed while the top-up is still running: it swaps as soon as the tracks arrive
  reset(); played = []; n = 100; run(existing); run("radioActive = true; sdkReady = true; sdkDeviceId = 'dev'; _sdkCurrentUri = 'spotify:track:Existing'; radioContextLastUri = 'spotify:track:Existing'; radioSeaming = false;");
  const topUp = run("continueRadio()");
  assert.equal(run("radioSkipHandled()"), true);
  await topUp;
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);
  assert.notEqual(played[0][0], "spotify:track:Existing");
  assert.equal(run("radioPendingReissue"), false);
  run("sdkReady = false; radioActive = false; radioContextLastUri = null;");
  // ...and spotifyPlay remembers the end of every context it sends (Spotify caps a play at 100 URIs)
  const realFetch = global.fetch;
  const playCalls = [];
  global.fetch = async (url) => { playCalls.push(String(url)); return { ok: true, status: 204 }; };
  run("sdkReady = true; sdkDeviceId = 'dev'; radioContextLastUri = null;");
  assert.equal(await realSpotifyPlay("t", ["spotify:track:a", "spotify:track:b"]), true);
  assert.equal(run("radioContextLastUri"), "spotify:track:b");
  // a full play also turns shuffle and repeat off (both persist on the account), a quick one skips that
  assert.ok(playCalls.some(u => /me\/player\/shuffle\?state=false/.test(u)));
  assert.ok(playCalls.some(u => /me\/player\/repeat\?state=off/.test(u)));
  playCalls.length = 0;
  await realSpotifyPlay("t", ["spotify:track:q"], 0, { quick: true });
  assert.ok(!playCalls.some(u => /repeat|shuffle/.test(u)));
  await realSpotifyPlay("t", Array.from({ length: 150 }, (_, i) => "spotify:track:n" + i), 0, { quick: true });
  assert.equal(run("radioContextLastUri"), "spotify:track:n99");
  global.fetch = async () => ({ ok: false, status: 500 });
  run("radioContextLastUri = 'keep'; sdkReady = false;");
  global.getSpotifyDevices = async () => [];
  assert.equal(await realSpotifyPlay("t", ["spotify:track:z"]), false);
  assert.equal(run("radioContextLastUri"), "keep");  // a failed play does not move it
  global.fetch = realFetch;
  run("sdkReady = false; radioPendingReissue = false; radioContextLastUri = null;");

  // 12b2b. a quick play on another device goes straight to it: no device list, no transfer, no shuffle/repeat resets; it falls back to the full logic if refused
  {
    const f0 = global.fetch, calls = [];
    run("sdkReady = false; playbackDeviceId = 'cast1'; radioContextLastUri = null;");
    global.fetch = async (url) => { calls.push(String(url)); return { ok: true, status: 204 }; };
    let listed = 0; global.getSpotifyDevices = async () => { listed++; return []; };
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a", "spotify:track:b"], 0, { quick: true }), true);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /me\/player\/play\?device_id=cast1/);
    assert.equal(listed, 0);
    assert.equal(run("radioContextLastUri"), "spotify:track:b");
    // refused: the full device logic runs (the device list is read)
    calls.length = 0; let first = true;
    global.fetch = async (url) => { calls.push(String(url)); if (first) { first = false; return { ok: false, status: 404 }; } return { ok: true, status: 204 }; };
    global.getSpotifyDevices = async () => { listed++; return [{ id: "cast1", name: "Nest", is_active: true }]; };
    assert.equal(await realSpotifyPlay("t", ["spotify:track:c"], 0, { quick: true }), true);
    assert.ok(listed >= 1);
    global.fetch = f0;
    run("playbackDeviceId = null; radioContextLastUri = null;");
  }

  // 12b4. the first sound does not wait for a full queue: playback starts with the first match, the rest is fetched behind it
  {
    reset(); n = 0; played = []; let lfmCalls = 0;
    global.lbListens = async () => { lfmCalls++; return song(n++); };
    // a fill that is done leaves what it already collected (and vetted) for the next one instead of throwing it away
    assert.equal(await run("radioFill(1)"), 1);
    const callsAfterFirst = lfmCalls;
    assert.equal(run("radioCarry.length"), 3, "the other three scrobbles of the batch are kept");
    assert.equal(await run("radioFill(3)"), 3);
    assert.equal(lfmCalls, callsAfterFirst, "the next fill uses the kept picks before asking Last.fm again");
    assert.equal(run("radioCarry.length"), 0);
    // startRadio: one track in the first play, the queue grows behind it, and the swap waits for the end of the first song
    reset(); n = 0; lfmCalls = 0; played = [];
    const els = {};
    global.document.getElementById = id => els[id] || (els[id] = { id, style: {}, className: "", innerHTML: "", textContent: "", value: id === "usernameInput" ? "tester" : "", children: [], classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, removeAttribute() {}, setAttribute() {}, addEventListener() {} });
    global.beginSession = () => {}; global.endSessionUI = () => {}; global.startPolling = () => {}; global.checkLikedTracks = () => {};
    global.lbListenCount = async () => { lfmCalls += 100; return 5000; };
    global.lbYearCounts = async () => null;
    global.spotifyPlay = async (token, uris) => { played.push(uris); run("radioContextLastUri = " + JSON.stringify(uris[uris.length - 1])); return true; };  // like the real one
    run("spotifyToken = 't'; radioStation = 'library'; libraryStatsCache = { user: 'tester', stats: { years: null, span: { oldest: 1400000000, latest: 1600000000 }, total: 4321 }, at: Date.now() };");
    let startErr = ""; const keepShow = global.showStatus; global.showStatus = (m, t) => { if (t === "error") startErr = m; };
    await run("startRadio()");
    global.showStatus = keepShow;
    assert.equal(startErr, "", "startRadio failed: " + startErr);
    assert.equal(played.length, 1);
    assert.equal(played[0].length, 1, "the first play carries only the first match");
    assert.ok(lfmCalls < 100, "the library stats the home card fetched are reused");
    assert.deepEqual(run("radioWeights"), [{ from: 1400000000, to: 1600000000, count: 1 }]);
    for (let i = 0; i < 200 && run("allTrackCount") < 9; i++) await new Promise(r => setImmediate(r));  // the background fill
    assert.ok(run("allTrackCount") >= 9, "the queue fills behind the first song");
    assert.equal(played.length, 1, "no restart mid-song: the new tracks wait for the end of the last one we sent");
    assert.equal(run("radioPendingReissue"), true);
    assert.equal(run("radioUnsentUris().length"), run("allTrackCount") - 1);
    // an old count is not reused
    reset(); lfmCalls = 0; played = [];
    run("libraryStatsCache = { user: 'tester', stats: { years: null, span: { oldest: 1400000000, latest: 1600000000 }, total: 4321 }, at: Date.now() - 3600000 };");
    await run("startRadio()");
    assert.ok(lfmCalls >= 100, "a stale count is fetched again");
    // 12n. an empty history (an import still running) says so and starts nothing
    reset(); played = []; run("radioStop()"); await new Promise(r => setImmediate(r));
    run("libraryStatsCache = { user: 'tester', stats: { years: null, span: { oldest: 0, latest: 0 }, total: 0 }, at: Date.now() };");
    global.document.getElementById("radioView").style.display = "none";
    let emptyErr = ""; global.showStatus = (m, t) => { if (t === "error") emptyErr = m; };
    await run("startRadio()");
    global.showStatus = keepShow;
    assert.equal(emptyErr, "Your ListenBrainz history is empty. If you just started an import from Last.fm, it can take a few hours.");
    assert.equal(played.length, 0);
    assert.equal(global.document.getElementById("radioView").style.display, "none", "the radio view does not open");
    // 12r. ListenBrainz stops answering after the home card read the stats: the start says so, not "No tracks matched"
    run("radioStop()"); await new Promise(r => setImmediate(r)); reset(); played = [];
    run("libraryStatsCache = { user: 'tester', stats: { years: null, span: { oldest: 1400000000, latest: 1600000000 }, total: 4321 }, at: Date.now() };");
    const keepReads = global.lbListens; global.window.scrollTo = () => {};  // the view opens again (12n hid it)
    global.lbListens = async () => { throw Object.assign(new Error("ListenBrainz is not answering"), { status: 0 }); };
    let downErr = ""; global.showStatus = (m, t) => { if (t === "error") downErr = m; };
    await run("startRadio()");
    assert.equal(downErr, "ListenBrainz is not answering. Try again in a moment.");
    assert.equal(played.length, 0);
    global.lbListens = keepReads;
    // 12s. Discover checks the username too: a name ListenBrainz does not know stops the start (its stats would vet nothing)
    run("radioStop()"); await new Promise(r => setImmediate(r)); reset(); played = [];
    run("radioStation = 'discover'; libraryStatsCache = { user: '', stats: null, at: 0 };");
    const keepCount = global.lbListenCount;
    global.lbListenCount = async () => { throw Object.assign(new Error("no such user"), { status: 404 }); };
    let userErr = ""; global.showStatus = (m, t) => { if (t === "error") userErr = m; };
    await run("startRadio()");
    assert.equal(userErr, "No ListenBrainz user called tester. Check the name, or create an account at listenbrainz.org.");
    assert.equal(played.length, 0);
    global.lbListenCount = keepCount; global.showStatus = keepShow; run("radioStation = 'library';");
    run("radioStop()");  // the background fill of the last start must not leak into the next tests
    await new Promise(r => setImmediate(r));
    global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };
  }

  // 12b2c. a prewarmed device is not prepared twice: the transfer and the shuffle/repeat resets happen once, the play follows at once
  {
    const f0 = global.fetch, calls = [];
    run("sdkReady = true; sdkDeviceId = 'dev'; playbackDeviceId = null; radioContextLastUri = null;");
    global.fetch = async (url, o) => { calls.push((o && o.method || "GET") + " " + String(url).replace("https://api.spotify.com/v1", "")); return { ok: true, status: 204 }; };
    const warm = run("spotifyPrewarm('t')");
    assert.ok(warm && typeof warm.then === "function", "the prewarm returns a promise");
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), true);
    const prep = calls.filter(c => /PUT \/me\/player( |$)|shuffle|repeat/.test(c));
    assert.equal(prep.length, 3, "one transfer, one shuffle, one repeat, not a second set: " + calls.join(" | "));
    assert.equal(calls.filter(c => /\/me\/player\/play/.test(c)).length, 1);
    // the next full play prepares again (nothing is warm any more)
    calls.length = 0;
    await realSpotifyPlay("t", ["spotify:track:b"]);
    assert.equal(calls.filter(c => /shuffle|repeat/.test(c)).length, 2);
    // a remote device is not prewarmed (it needs the device list)
    run("playbackDeviceId = 'cast1';");
    assert.equal(run("spotifyPrewarm('t')"), null);
    global.fetch = f0;
    run("sdkReady = false; playbackDeviceId = null; radioContextLastUri = null;");
  }

  // 12b3. the swap is driven by the tracks we hold, not by a flag: it fires with the flag lost, and not when nothing is unsent
  reset(); played = []; run(existing);
  run("matchedUris[1] = 'spotify:track:Later'; matchedUris[2] = 'spotify:track:Latest'; allTrackCount = 3; uriToIndices['spotify:track:Later'] = [1]; uriToIndices['spotify:track:Latest'] = [2];");
  run("sdkReady = true; radioSeaming = false; radioPendingReissue = false; _sdkCurrentUri = 'spotify:track:Existing'; radioContextLastUri = 'spotify:track:Existing'; _sdkDurationMs = 180000; _sdkPositionMs = 179000;");
  assert.deepEqual(run("radioUnsentUris()"), ["spotify:track:Later", "spotify:track:Latest"]);
  global.spotifyPlay = async (token, uris, pos, opts) => { played.push(uris); return true; };
  run("radioMaybeSeam(); radioMaybeSeam();");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);  // one swap even with two ticks in flight
  assert.deepEqual(played[0], ["spotify:track:Later", "spotify:track:Latest"]);
  assert.equal(run("radioSeaming"), false);
  run("radioContextLastUri = 'spotify:track:Latest'; _sdkCurrentUri = 'spotify:track:Latest';");  // the swap's own play moved the end
  assert.deepEqual(run("radioUnsentUris()"), []);
  run("radioMaybeSeam()");
  await new Promise(r => setImmediate(r));
  assert.equal(played.length, 1);  // nothing unsent: nothing to swap
  run("sdkReady = false; radioContextLastUri = null;");
  global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };

  // 12c. Discover: vets candidates (played songs and saved songs are dropped), labels the source, mixes both sources
  const dReset = () => {
    reset(); played = []; statuses = [];
    run("radioActiveStation = 'discover'; discoverPool = []; discoverSeeds = null; discoverSeedRound = 0; discoverSimilarCache = {}; discoverTopCache = {}; discoverUsedArtists = new Set(); discoverNeedsReconnect = false; discoverWarnedEmpty = false; radioLastfmUser = 'tester-lfm';");
    global.radioSleep = async () => {};
    global.spotifySearch = async (token, artist, track) => ({ uri: uriFor(track), name: track, artists: [{ name: artist }], album: { images: [] } });
  };
  const plays = { "Newcomer": [0, 0], "Regular": [40, 0], "Played": [9, 3], "Saver": [2, 0] };  // artist plays, song plays
  // your play counts come from ListenBrainz stats: complete lists, so an artist or song that is not in them was never played
  // the seeds are your top artists of the month (range "month"); the play counts are the all-time lists
  const vetArtists = () => ({ artists: Object.keys(plays).filter(a => plays[a][0]).map(a => ({ name: a, mbid: null, plays: plays[a][0] })), total: 3 });
  const lbSeedsAndCounts = async (u, range) => range === "month" ? { artists: [{ name: "Seed Band", mbid: "seed", plays: 5 }], total: 1 } : vetArtists();
  global.lbTopArtists = lbSeedsAndCounts;
  global.lbTopRecordings = async () => ({ recordings: [{ artist: "Played", track: "Heard", plays: 3 }], total: 1 });
  const stationUsers = [];
  global.getLastFmStation = async u => (stationUsers.push(u), { playlist: [
    { name: "Fresh", artists: [{ name: "Newcomer" }] }, { name: "Heard", artists: [{ name: "Played" }] },
    { name: "Kept", artists: [{ name: "Saver" }] }, { name: "NewSong", artists: [{ name: "Regular" }] }, { name: "", artists: [] }] });
  const similarAsked = [];
  global.lbSimilarArtists = async mbid => { similarAsked.push(mbid); return [{ name: "Sim One", mbid: "sim1" }, { name: "No Id", mbid: null }]; };
  global.lbArtistTopRecordings = async mbid => mbid === "sim1" ? ["Deep Cut"] : [];
  global.mbArtistMbid = async name => "mb-" + name;
  const spCalls = [];
  global.spGet = async path => {
    spCalls.push(path);
    if (path.startsWith("/me/top/artists")) return { items: [{ name: "Seed Band" }] };
    if (path.startsWith("/me/library/contains")) return [path.includes("Kept")];
    return {};
  };
  dReset();
  const dAdded = await run("radioFill(10)");
  assert.equal(dAdded, 3);  // Fresh, NewSong, Deep Cut; "Heard" was played and "Kept" is saved
  const dNames = [0, 1, 2].map(i => run("trackMeta[" + i + "].name")).sort();
  assert.deepEqual(dNames, ["Deep Cut", "Fresh", "NewSong"]);
  const metaOf = n => [0, 1, 2].map(i => run("trackMeta[" + i + "]")).find(m => m.name === n);
  assert.equal(metaOf("Fresh").source, "Last.fm pick");
  assert.equal(metaOf("Fresh").kind, "new-artist");
  assert.equal(metaOf("NewSong").kind, "new-song");
  assert.equal(metaOf("NewSong").artistPlays, 40);
  assert.equal(metaOf("Deep Cut").source, "Similar to Seed Band");
  assert.ok(!spCalls.some(c => c.startsWith("/me/top/artists")), "ListenBrainz seeds come first");
  assert.deepEqual(similarAsked, ["seed"]);
  assert.ok(stationUsers.length && stationUsers.every(u => u === "tester-lfm"), "the station is asked for the Last.fm username");
  assert.equal(run("radioSeen.has('played||heard')"), true);  // a vetted-out song is never retried

  // 12c2. stats not computed yet (204): Discover keeps going without skipping known songs, and says so once
  dReset();
  global.lbTopArtists = async () => null; global.lbTopRecordings = async () => null;
  global.spGet = async path => path.startsWith("/me/library/contains") ? [false] : { items: [{ name: "Seed Band" }] };
  similarAsked.length = 0;
  assert.ok(await run("radioFill(2)") > 0);
  await run("radioFill(2)");
  assert.equal(statuses.filter(m => m === "Your ListenBrainz stats aren't ready yet, so Discover can't skip songs you know.").length, 1);
  assert.ok([0, 1].every(i => run("trackMeta[" + i + "].kind") === "unknown"));
  assert.deepEqual(similarAsked, ["mb-Seed Band"], "no ListenBrainz seeds: Spotify's top artists, found on MusicBrainz");
  global.lbTopArtists = lbSeedsAndCounts;
  global.lbTopRecordings = async () => ({ recordings: [{ artist: "Played", track: "Heard", plays: 3 }], total: 1 });

  // 12c3. no Last.fm username: the station is never asked and the similar artists still play
  dReset(); run("radioLastfmUser = ''"); stationUsers.length = 0;
  global.spGet = async path => path.startsWith("/me/library/contains") ? [false] : { items: [] };
  assert.equal(await run("radioFill(1)"), 1);
  assert.equal(run("trackMeta[0].name"), "Deep Cut");
  await run("radioFill(1)");
  assert.equal(stationUsers.length, 0);
  assert.ok(!statuses.some(m => /Last\.fm/.test(m)), "an optional field is not an error: the hint sits by the field");

  // 12q. ListenBrainz refuses an artist's top songs (a 401: it asks some callers for a token now): the songs come from a
  // Spotify search for the artist instead, and after a 401 ListenBrainz is not asked again this page
  dReset(); run("radioLastfmUser = ''; lbTopSongsOff = false;");
  const topAsked = [], artistSearched = [], keepTop = global.lbArtistTopRecordings, keepWarn = console.warn; console.warn = () => {};
  global.lbArtistTopRecordings = async mbid => { topAsked.push(mbid); throw Object.assign(new Error("ListenBrainz error"), { status: 401 }); };
  global.spotifyArtistTopTracks = async (token, artist) => { artistSearched.push(artist); return ["Spotify Cut"]; };
  global.spGet = async path => path.startsWith("/me/library/contains") ? [false] : { items: [] };
  assert.equal(await run("radioFill(1)"), 1);
  assert.equal(run("trackMeta[0].name"), "Spotify Cut");
  assert.deepEqual(artistSearched, ["Sim One"]);
  run("discoverTopCache = {}; discoverUsedArtists = new Set();");
  await run("radioFill(1)");
  assert.equal(topAsked.length, 1, "after a 401 ListenBrainz is not asked again");
  assert.equal(artistSearched.length, 2);
  // an artist ListenBrainz knows no songs of is searched on Spotify too
  dReset(); run("radioLastfmUser = ''; lbTopSongsOff = false;"); artistSearched.length = 0;
  global.lbArtistTopRecordings = async () => [];
  assert.equal(await run("radioFill(1)"), 1);
  assert.deepEqual(artistSearched, ["Sim One"]);
  global.lbArtistTopRecordings = keepTop; run("lbTopSongsOff = false;"); console.warn = keepWarn;

  // 12q2. the real artist search: the artist's most popular songs on Spotify (only theirs), each one ready for the song search
  {
    const keepFetch = global.fetch; const urls = [];
    global.fetch = async url => { urls.push(url); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ tracks: { items: [
      { uri: "spotify:track:s1", name: "Spotify Cut", artists: [{ name: "Sim One" }] },
      { uri: "spotify:track:x", name: "Other Song", artists: [{ name: "Somebody Else" }] },
      { uri: "spotify:track:s2", name: "Second", artists: [{ name: "Sim One" }] }] } }) }; };
    run("searchCache = {}; spotifyBlockedUntil = 0; lastSearchError = null;");
    assert.deepEqual(await realSpotifyArtistTopTracks("t", "Sim One"), ["Spotify Cut", "Second"]);
    const q = new URL(urls[0]).searchParams;
    assert.equal(q.get("q"), 'artist:"Sim One"'); assert.equal(q.get("limit"), "10"); assert.equal(q.get("type"), "track");
    assert.equal(run("searchCache['sim one||spotify cut'].uri"), "spotify:track:s1", "the song search that follows costs nothing");
    run("spotifyBlockedUntil = Date.now() + 60000"); urls.length = 0;
    assert.deepEqual(await realSpotifyArtistTopTracks("t", "Sim One"), []);
    assert.equal(urls.length, 0, "nothing is sent during a Spotify cooldown");
    global.fetch = keepFetch; run("searchCache = {}; spotifyBlockedUntil = 0;");
  }

  // 12d. Discover without the user-top-read scope: the station still plays, and the app asks to reconnect
  dReset();
  global.lbTopArtists = async () => null;  // no ListenBrainz seeds (and no stats)
  global.spGet = async path => { if (path.startsWith("/me/top/artists")) throw Object.assign(new Error("Spotify 403"), { status: 403 }); if (path.startsWith("/me/library/contains")) return [false]; return {}; };
  assert.equal(await run("radioFill(2)"), 2);
  global.lbTopArtists = lbSeedsAndCounts;
  assert.equal(run("discoverNeedsReconnect"), true);
  assert.ok([0, 1].every(i => run("trackMeta[" + i + "].source") === "Last.fm pick"));

  // 12e. Discover with both sources failing gives up after a few rounds instead of looping
  dReset();
  global.getLastFmStation = async () => { throw new Error("down"); };
  const keepSimilar = global.lbSimilarArtists; global.lbSimilarArtists = async () => { throw new Error("down"); };
  global.spGet = async () => ({ items: [] });
  assert.equal(await run("radioFill(5)"), 0);
  global.lbSimilarArtists = keepSimilar;
  assert.ok(run("radioFailures") > 0);
  assert.equal(run("radioExhausted"), false);

  // 12f. an empty but healthy Discover round warns once and is retried later; it never ends the radio
  dReset();
  global.getLastFmStation = async () => ({ playlist: [] });
  run("radioRefilling = false; radioExhausted = false; radioActive = true;");
  await run("continueRadio()");
  await run("continueRadio()");
  assert.equal(run("radioExhausted"), false);
  assert.equal(statuses.filter(m => /No new music found/.test(m)).length, 1);

  // 12g. Up next rows show where a Discover pick came from (escaped)
  assert.match(run("radioQueueRowHtml(3, { name: 'Song', artist: 'A', source: 'Similar to <b>' }, s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))"), /radio-chip.*Similar to &lt;b&gt;/);
  assert.doesNotMatch(run("radioQueueRowHtml(3, { name: 'Song', artist: 'A' }, s => s)"), /radio-chip/);
  run("radioActiveStation = 'library'");

  // 12h. Mix: alternates your past and new music in the pattern of the balance; each source is vetted its own way
  const mReset = bal => {
    dReset();
    run("radioActiveStation = 'mix'; radioActiveBalance = '" + bal + "'; radioWeights = [{ from: 1400000000, to: 1600000000, count: 1000 }];");
    let sn = 0, fn = 0;
    global.lbListens = async () => ({ listens: [{ artist: "Artist", track: "Old " + (sn++), album: "", uts: 1400000000, spotifyId: null }], oldest: 1, latest: 2e9 });
    global.getLastFmStation = async () => ({ playlist: Array.from({ length: 6 }, () => ({ name: "Fresh " + (fn++), artists: [{ name: "Newcomer" }] })) });
    global.spGet = async path => path.startsWith("/me/library/contains") ? [false] : { items: [] };
    global.lbTopArtists = async () => ({ artists: [], total: 0 });
    global.lbTopRecordings = async () => ({ recordings: [], total: 0 });
  };
  const origin = i => run("trackMeta[" + i + "]").source ? "new" : "past";
  mReset("balanced");
  assert.equal(await run("radioFill(6)"), 6);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(origin), ["past", "new", "past", "new", "past", "new"]);
  assert.equal(run("trackMeta[0].fromPast"), true);   // from your history, shown as "From 2014"
  assert.equal(run("trackMeta[0].year"), 2014);
  assert.equal(run("trackMeta[1].fromPast"), undefined);
  assert.equal(run("trackMeta[1].source"), "Last.fm pick");
  mReset("mostly-past");
  assert.equal(await run("radioFill(8)"), 8);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(origin), ["past", "past", "past", "new", "past", "past", "past", "new"]);
  mReset("mostly-new");
  assert.equal(await run("radioFill(4)"), 4);
  assert.deepEqual([0, 1, 2, 3].map(origin), ["new", "new", "new", "past"]);

  // 12i. Mix: when new music is unavailable the history keeps playing (and the other way round)
  mReset("balanced");
  global.getLastFmStation = async () => { throw new Error("down"); };
  assert.equal(await run("radioFill(4)"), 4);
  assert.deepEqual([0, 1, 2, 3].map(origin), ["past", "past", "past", "past"]);
  mReset("balanced");
  global.lbListens = async () => { throw new Error("rate limit"); };
  assert.equal(await run("radioFill(3)"), 3);
  assert.deepEqual([0, 1, 2].map(origin), ["new", "new", "new"]);
  // ...and only when both fail is it a failure
  mReset("balanced");
  global.lbListens = async () => { throw new Error("x"); };
  global.getLastFmStation = async () => { throw new Error("y"); };
  assert.equal(await run("radioFill(2)"), 0);
  assert.ok(run("radioFailures") > 0);
  run("radioActiveStation = 'library'; radioActiveBalance = 'balanced';");

  // 12j. Library in Moments: one random point, the scrobbles around it in the order played, each carrying its moment
  reset();
  run("radioActiveStation = 'library'; radioActiveHow = 'moments'; radioRange = null; radioMomentSeq = 0;");
  const mPage = (base, names) => names.map((nm, k) => ({ artist: "M", track: nm, album: "", uts: base - k * 240, spotifyId: null }));  // newest first
  const mPages = [mPage(1394567000, ["m3", "m2", "m1"]), mPage(1401631000, ["n2", "n1"])];
  let mp = 0; const mAsked = [];
  // the read before the point returns the moment, the read after it returns nothing new
  global.lbListens = async (user, o) => { mAsked.push(o); return { listens: o.maxTs ? mPages[mp++ % 2] : [], oldest: 1, latest: 2e9 }; };
  global.spotifySearch = defaultSearch;
  assert.equal(await run("radioFill(5)"), 5);
  assert.deepEqual([0, 1, 2, 3, 4].map(i => run("trackMeta[" + i + "].name")), ["m1", "m2", "m3", "n1", "n2"]);
  assert.equal(run("trackMeta[0].moment.id"), 1);
  assert.equal(run("trackMeta[3].moment.id"), 2);
  assert.equal(run("trackMeta[0].moment.size"), 3);
  assert.equal(run("trackMeta[0].fromPast"), true);
  // two reads per moment around the same point: 30 before it, 15 after it
  const mBefore = mAsked.find(o => o.maxTs), mAfter = mAsked.find(o => o.minTs);
  assert.equal(mBefore.count, 30); assert.equal(mAfter.count, 15); assert.equal(mBefore.maxTs, mAfter.minTs);
  assert.ok(mBefore.maxTs >= 1400000000 && mBefore.maxTs <= 1600000000);
  // the listens after the point extend the moment forward
  reset(); run("radioMomentSeq = 0;");
  global.lbListens = async (user, o) => ({ listens: o.maxTs ? mPage(1394567000, ["m2", "m1"]) : mPage(1394567480, ["m4", "m3"]), oldest: 1, latest: 2e9 });
  assert.equal(await run("radioFill(4)"), 4);
  assert.deepEqual([0, 1, 2, 3].map(i => run("trackMeta[" + i + "].name")), ["m1", "m2", "m3", "m4"]);
  // a fill that stops mid-moment keeps the rest of it, in order, for the next one
  reset(); mp = 0; run("radioMomentSeq = 0;");
  global.lbListens = async (user, o) => ({ listens: o.maxTs ? mPages[mp++ % 2] : [], oldest: 1, latest: 2e9 });
  assert.equal(await run("radioFill(2)"), 2);
  assert.equal(await run("radioFill(1)"), 1);
  assert.equal(run("trackMeta[2].name"), "m3");
  // a failing ListenBrainz read counts as a failure (backoff), not as an empty library
  reset(); let mFails = 4, mCalls = 0;
  global.lbListens = async (user, o) => { mCalls++; if (mFails-- > 0) throw new Error("down"); return { listens: o.maxTs ? mPages[0] : [], oldest: 1, latest: 2e9 }; };
  assert.equal(await run("radioFill(1)"), 1);
  assert.equal(mCalls, 6, "two failed rounds (both reads each), then a moment");
  assert.equal(run("radioFailures"), 0);

  // 12k. One year: every read is inside that year, and a read that lands before its first listen retries after the point
  reset(); run("radioActiveHow = 'songs'; radioRange = radioYearRange(2014); radioWeights = radioWeightsFor(null, 2014, { oldest: 1, latest: 2e9 });");
  const yAsked = []; n = 0;
  const u2013 = Math.floor(new Date(2013, 11, 30).getTime() / 1000), u2014 = Math.floor(new Date(2014, 0, 3).getTime() / 1000);
  global.lbListens = async (user, o) => { yAsked.push(o); return song(n++, o.maxTs ? u2013 : u2014); };
  assert.equal(await run("radioFill(2)"), 2);
  const y14 = run("radioYearRange(2014)");
  assert.ok(yAsked.length && yAsked.every(o => { const t = o.maxTs || o.minTs; return t >= y14.from && t <= y14.to; }));
  assert.ok(yAsked.some(o => o.minTs), "a read that found only 2013 retried after the point");
  assert.equal(run("trackMeta[0].year"), 2014); assert.equal(run("trackMeta[1].year"), 2014);
  run("radioRange = null; radioActiveHow = 'songs';");

  // 12l. stats computed before the import finished (they know far fewer listens than the history has): the whole span is used
  run("libraryStatsCache = { user: '', stats: null, at: 0 };");
  global.lbListens = async () => ({ listens: [], oldest: 1100000000, latest: 1790000000 });
  global.lbListenCount = async () => 50000;
  global.lbYearCounts = async () => [{ year: 2026, from: 1767225600, to: 1798761599, count: 100 }];
  const st = await run("radioLibraryStats('Owner')");
  assert.equal(st.years, null); assert.equal(st.total, 50000); assert.deepEqual(st.span, { oldest: 1100000000, latest: 1790000000 });
  global.lbYearCounts = async () => [{ year: 2010, from: 1262304000, to: 1293839999, count: 30000 }, { year: 2026, from: 1767225600, to: 1798761599, count: 20000 }];
  run("libraryStatsCache = { user: '', stats: null, at: 0 };");
  assert.equal((await run("radioLibraryStats('Owner')")).years.length, 2, "stats that cover the history are used");
  assert.equal((await run("radioLibraryStats('Owner')")).rest, null, "complete stats leave nothing uncounted");
  // stats that know most of the history but not its oldest years: those listens are one more row (rest), before the counted years
  global.lbYearCounts = async () => [{ year: 2026, from: 1767225600, to: 1798761599, count: 30000 }];
  run("libraryStatsCache = { user: '', stats: null, at: 0 };");
  const part = await run("radioLibraryStats('Owner')");
  assert.equal(part.years.length, 1);
  assert.deepEqual(part.rest, { from: 1100000000, to: 1767225599, count: 20000 });
  // a 404 names the user; anything else says ListenBrainz is not answering
  run("libraryStatsCache = { user: '', stats: null, at: 0 };");
  global.lbListenCount = async () => { throw Object.assign(new Error("no such user"), { status: 404 }); };
  await assert.rejects(run("radioLibraryStats('Nobody')"), e => e.message === "No ListenBrainz user called Nobody. Check the name, or create an account at listenbrainz.org.");
  global.lbListenCount = async () => { throw Object.assign(new Error("ListenBrainz error"), { status: 500 }); };
  await assert.rejects(run("radioLibraryStats('Nobody')"), e => e.message === "ListenBrainz is not answering. Try again in a moment.");

  // 12m. ListenBrainz rate-limits a fill: it waits and goes on; the library is not marked exhausted
  reset(); statuses = []; let rlFails = 8; n = 0;  // two whole rounds of reads
  global.lbListens = async () => { if (rlFails-- > 0) throw Object.assign(new Error("ListenBrainz rate limit"), { status: 429 }); return song(n++); };
  global.spotifySearch = defaultSearch;
  assert.equal(await run("radioFill(2)"), 2);
  assert.equal(run("radioExhausted"), false);
  assert.ok(!statuses.some(m => /No more new tracks/.test(m)));

  // 12o. a listen recorded from Spotify plays by its Spotify ID (a lookup, no search); a failed lookup falls back to a search
  reset(); const byId = [], searched = []; let idN = 0;
  global.lbListens = async () => ({ listens: [{ artist: "Artist", track: "Song " + idN, album: "", uts: 1500000000, spotifyId: "id" + (idN++) }], oldest: 1, latest: 2e9 });
  global.spotifyTrackById = async (token, id, artist, track) => { byId.push(id); return id === "id0" ? { uri: "spotify:track:abc", name: track, album: { images: [] } } : null; };
  global.spotifySearch = async (token, artist, track) => { searched.push(track); return { uri: uriFor(track), name: track, album: { images: [] } }; };
  assert.equal(await run("radioFill(1)"), 1);
  assert.equal(run("matchedUris[0]"), "spotify:track:abc");
  assert.deepEqual(byId, ["id0"]); assert.deepEqual(searched, []);
  run("radioCarry = []");
  assert.equal(await run("radioFill(1)"), 1);
  assert.equal(byId.length, 2); assert.equal(searched.length, 1, "the lookup failed: one search instead");
  global.spotifySearch = defaultSearch;

  // 12p. the real ID lookup: one GET /v1/tracks/ID, cached under the song's names; Spotify not knowing the ID gives null
  {
    const keepFetch = global.fetch; const urls = [];
    global.fetch = async url => { urls.push(url); return url.endsWith("/good") ? { ok: true, status: 200, json: async () => ({ uri: "spotify:track:good", name: "G" }) } : { ok: false, status: 404, json: async () => ({}) }; };
    run("searchCache = {}; spotifyBlockedUntil = 0;");
    assert.equal((await realSpotifyTrackById("t", "good", "A", "G")).uri, "spotify:track:good");
    assert.equal((await realSpotifyTrackById("t", "good", "a", "g")).uri, "spotify:track:good", "cached under the lowercased names");
    assert.deepEqual(urls, ["https://api.spotify.com/v1/tracks/good"]);
    assert.equal(await realSpotifyTrackById("t", "gone", "B", "H"), null);
    assert.equal(run("'b||h' in searchCache"), false, "a miss is not cached: the search fallback decides");
    global.fetch = keepFetch; run("searchCache = {};");
  }

  // 13. disconnecting Spotify tears the session down
  let resets = 0;
  global.handleReset = () => { resets++; };
  global.updateSpotifyUI = () => {};
  global.localStorage = { removeItem() {}, getItem() { return null; }, setItem() {} };
  run("spotifyToken = 'x'; radioActive = true;");
  run("disconnectSpotify()");
  assert.equal(resets, 1);

  // 14. radioInfoFor: your play counts for the artist and the song, from ListenBrainz stats, using the listen's own names
  reset();
  run("trackMeta = { 0: { lfmArtist: 'Arcade Fire', lfmTrack: 'Ready To Start' }, 1: { lfmArtist: 'Arcade Fire', lfmTrack: 'Wake Up' }, 2: { lfmArtist: 'Broken', lfmTrack: 'Song' } };");
  let artistCalls = 0, trackCalls = 0, failStats = false, artistTotal = 1;
  global.lbTopArtists = async () => { artistCalls++; if (failStats) throw new Error("down"); return { artists: [{ name: "Arcade Fire", mbid: null, plays: 62 }], total: artistTotal }; };
  global.lbTopRecordings = async () => { trackCalls++; return { recordings: [{ artist: "Arcade Fire", track: "Ready To Start", plays: 1 }, { artist: "Arcade Fire", track: "Wake Up", plays: 9 }], total: 2 }; };
  assert.deepEqual(await run("radioInfoFor(0)"), { artist: "Arcade Fire", track: "Ready To Start", plays: 62, trackPlays: 1 });
  assert.equal(artistCalls, 1); assert.equal(trackCalls, 1);

  // 15. the stats are loaded once per user, not per artist or song
  await run("radioInfoFor(0)");
  const second = await run("radioInfoFor(1)");
  assert.equal(second.trackPlays, 9);
  assert.equal(artistCalls, 1); assert.equal(trackCalls, 1);
  // an artist or song missing from a complete list was never played; from an incomplete list it is unknown
  assert.deepEqual(await run("radioInfoFor(2)"), { artist: "Broken", track: "Song", plays: 0, trackPlays: 0 });
  run("radioPlayMapsCache = {}"); artistTotal = 5000;
  global.lbTopArtists = async (u, range, count, offset) => { artistCalls++; return { artists: offset ? [] : [{ name: "Arcade Fire", mbid: null, plays: 62 }], total: artistTotal }; };
  assert.equal((await run("radioInfoFor(2)")).plays, null);

  // 16. a failing stats call never throws, leaves the counts empty, and is retried next time
  run("radioPlayMapsCache = {}"); failStats = true;
  global.lbTopArtists = async () => { artistCalls++; throw new Error("down"); };
  const failed = await run("radioInfoFor(2)");
  assert.equal(failed.plays, null); assert.equal(failed.trackPlays, null);
  const callsAfterFail = artistCalls;
  await run("radioInfoFor(2)");
  assert.equal(artistCalls, callsAfterFail + 1);

  // 17. an index with no metadata yields nothing
  assert.equal(await run("radioInfoFor(99)"), null);

  const realGetElementById = global.document.getElementById;
  // 18. the artist panel only reads the running radio's own scrobble names (left-over metadata is ignored)
  reset();
  run("trackMeta = { 0: { lfmArtist: 'Radio Artist', lfmTrack: 'Radio Song' } };");
  assert.deepEqual(run("radioInfoSource(0)"), { artist: "Radio Artist", track: "Radio Song" });
  assert.equal(run("radioInfoSource(5)"), null);
  run("radioActive = false;");
  assert.equal(run("radioInfoSource(0)"), null);
  run("radioActive = true;");

  // 19. opening the radio view starts at the top, once (not on every refresh), and the title names the Library options
  const viewEls = {};
  global.document.getElementById = id => viewEls[id] || (viewEls[id] = { style: id === "radioView" ? { display: "none" } : {}, textContent: "", innerHTML: "", classList: { add() {}, remove() {} }, removeAttribute() {}, appendChild() {} });
  global.document.querySelectorAll = () => [];
  global.document.body = { classList: { add() {}, remove() {} } };
  global.escHtml = s => s;
  const windowScrolls = [];
  global.window.scrollTo = (x, y) => windowScrolls.push([x, y]);
  run("radioActiveStation = 'library'; radioActiveHow = 'moments'; radioActiveYear = 2014;");
  run("showRadioView()");
  assert.deepEqual(windowScrolls, [[0, 0]]);
  assert.equal(viewEls.radioTitle.textContent, "Library radio · Moments · 2014");
  run("showRadioView()");
  assert.deepEqual(windowScrolls, [[0, 0]]);
  run("radioActiveHow = 'songs'; radioActiveYear = 0;");

  // 24. the radio's Up next rows play from the clicked track onward
  reset(); played = [];
  run("matchedUris = { 0: 'a', 1: 'b', 2: 'c', 3: 'd' }; allTrackCount = 4; trackMeta = { 1: { name: 'B', artist: 'x' }, 2: { name: 'C', artist: 'y' }, 3: { name: 'D', artist: 'z' } }; nowPlayingIndex = 0; radioRefilling = false;");
  run("radioRenderQueue()");
  assert.match(viewEls.radioUpNext.innerHTML, /radioPlayFrom\(2\)/);
  assert.match(viewEls.radioUpNext.innerHTML, /radioPlayFrom\(3\)/);
  assert.doesNotMatch(viewEls.radioUpNext.innerHTML, /radioPlayFrom\(0\)/);
  await run("radioPlayFrom(1)");
  assert.deepEqual(played, [["b", "c", "d"]]);
  await run("radioPlayFrom(9)");
  assert.equal(played.length, 1);
  run("radioActive = false;");
  await run("radioPlayFrom(1)");
  assert.equal(played.length, 1);

  // 25. showing the radio view and going back home
  const slotEls = {};
  global.document.getElementById = id => slotEls[id] || (slotEls[id] = { id, style: id === "radioView" ? { display: "none" } : {}, textContent: "", innerHTML: "", children: [], classList: { add() {}, remove() {} }, removeAttribute() {}, appendChild(c) { this.children.push(c); } });
  run("showRadioView()");
  run("hideRadioView()");
  global.showStatus = () => {}; global.checkLikedTracks = () => {};
  global.spotifyPlay = async () => true;

  // 27. a long Retry-After trips a cooldown: no sleeping, no retries, and later searches make no requests
  let fetchCalls = 0;
  global.fetch = async () => { fetchCalls++; return { status: 429, ok: false, headers: { get: () => "30" } }; };
  run("spotifyBlockedUntil = 0; lastSearchError = null;");
  assert.deepEqual(await run("runSpotifySearch('token', 'q')"), { rateLimited: true });
  assert.equal(fetchCalls, 1);
  assert.ok(run("spotifyBlockedFor()") > 25000);
  assert.equal(run("lastSearchError"), "Rate limited (429)");
  run("searchCache = {};");
  assert.equal(await realSpotifySearch("token", "Some Artist", "Some Track"), null);
  assert.equal(fetchCalls, 1, "a blocked search must not call Spotify");
  // a short Retry-After is waited out once and retried
  run("spotifyBlockedUntil = 0; searchCache = {};");
  let shortCalls = 0;
  global.fetch = async () => { shortCalls++; return shortCalls === 1 ? { status: 429, ok: false, headers: { get: () => "1" } } : { status: 200, ok: true, json: async () => ({ tracks: { items: [{ uri: "spotify:track:ok" }] } }) }; };
  const realTimeout = global.setTimeout;
  global.setTimeout = fn => realTimeout(fn, 0);
  assert.deepEqual(await run("runSpotifySearch('token', 'q')"), { item: { uri: "spotify:track:ok" } });
  global.setTimeout = realTimeout;
  assert.equal(run("spotifyBlockedFor()"), 0);

  // 27b. the plain fallback query only counts when the hit has the same artist and title
  run("spotifyBlockedUntil = 0; searchCache = {};");
  const plainItems = [
    { uri: "spotify:track:school", name: "School Spirit", artists: [{ name: "Kanye West" }] },
    { uri: "spotify:track:yamaha", name: "Yamaha - Remastered 2011", artists: [{ name: "Delta Spirit" }] }
  ];
  const fetched = [];
  global.fetch = async url => {
    const q = new URL(url).searchParams.get("q"); fetched.push(q);
    const items = q.startsWith("track:") ? [] : plainItems;
    return { status: 200, ok: true, json: async () => ({ tracks: { items } }) };
  };
  assert.equal((await realSpotifySearch("token", "Delta Spirit", "Yamaha")).uri, "spotify:track:yamaha");
  run("searchCache = {};");
  plainItems.pop();  // Yamaha is not on Spotify: the top hit is an unrelated song
  assert.equal(await realSpotifySearch("token", "Delta Spirit", "Yamaha"), null);
  assert.equal(run("searchCache['delta spirit||yamaha']"), null);  // a clean miss is cached
  assert.equal(run("spotifyLooseMatch('Air', 'Fair')"), false);
  assert.equal(run("spotifyLooseMatch('Beyoncé', 'beyonce')"), true);

  // 29. radio: a rate limit stops the fill, and a cooldown never marks the library exhausted
  reset();
  run("spotifyBlockedUntil = 0; lastSearchError = null;");
  let radioSearches = 0, radioN = 0;
  global.lbListens = async () => song(radioN++);
  global.spotifySearch = async (token, artist, track) => {
    radioSearches++;
    if (radioSearches === 2) { run("spotifyBlockedUntil = Date.now() + 60000; lastSearchError = 'Rate limited (429)'"); return null; }
    return { uri: uriFor(track), name: track, album: { images: [] } };
  };
  assert.equal(await run("radioFill(5)"), 1);
  assert.equal(radioSearches, 2);
  radioSearches = 0;
  run("radioExhausted = false; radioRefilling = false; matchedUris = { 0: 'spotify:track:Song_0' }; allTrackCount = 1; radioCurrentUri = 'spotify:track:Song_0';");
  await run("continueRadio()");
  assert.equal(radioSearches, 0);
  assert.equal(run("radioExhausted"), false);
  run("spotifyBlockedUntil = 0;");

  // 28. Home keeps the session running; the home card leads back to it
  {
    const els = {};
    const mk = id => { const cl = new Set(); return { id, style: id === "radioView" ? { display: "none" } : { setProperty(k, v) { this[k] = v; } }, textContent: "", innerHTML: "", className: "", value: "80", children: [], cl, classList: { add: c => cl.add(c), remove: c => cl.delete(c), toggle: (c, on) => (on ? cl.add(c) : cl.delete(c)) }, getAttribute(k) { return this[k] === undefined ? null : this[k]; }, setAttribute(k, v) { this[k] = String(v); }, removeAttribute(k) { delete this[k]; }, appendChild(c) { this.children.push(c); } }; };
    global.document.getElementById = id => els[id] || (els[id] = mk(id));
    global.window.scrollTo = () => {};
    reset();
    run("radioActive = true;");
    run("showRadioView()");
    assert.equal(els.radioBackBtn.style.display, "none", "no Back to radio while the radio view is showing");
    run("radioMinimize()");
    assert.equal(els.radioView.style.display, "none");
    assert.equal(els.homeView.style.display, "");
    assert.equal(run("radioActive"), true, "minimizing must not stop the radio");
    assert.equal(run("radioMinimized"), true);
    // the home card: Back to radio + Playing now + a secondary Start a new radio
    assert.equal(els.radioBackBtn.style.display, "");
    assert.equal(els.radioPlaying.style.display, "");
    assert.equal(els.radioPlayingTrack.textContent, "Tuning...");
    assert.match(els.radioBtn.className, /btn-ghost/);
    assert.equal(els.radioBtn.innerHTML, "Start a new radio");
    // a track change while hidden updates the line, and a pause says so
    run("trackMeta = { 0: { name: 'Airbag', artist: 'Radiohead' } }; nowPlayingIndex = 0;");
    run("radioRenderNow({ name: 'Airbag', artists: [{ name: 'Radiohead' }], album: { name: 'OK Computer', images: [] } }, false)");
    assert.equal(els.radioPlayingTrack.textContent, "Airbag \u00b7 Radiohead");
    assert.equal(els.radioPlayingState.textContent, "Playing now");
    run("radioRenderNow({ name: 'Airbag', artists: [{ name: 'Radiohead' }], album: { name: 'OK Computer', images: [] } }, true)");
    assert.equal(els.radioPlayingState.textContent, "Paused");
    // the volume slider shows only while the SDK device plays
    assert.ok(!els.radioVolumeWrap.cl.has("sdk"), "no slider without the SDK");
    run("sdkReady = true; window._stmPlayer = { getVolume: async () => 0.35, setVolume() {} };");
    run("radioRenderNow({ name: 'Airbag', artists: [], album: { images: [] } }, false)");
    assert.ok(els.radioVolumeWrap.cl.has("sdk"));
    await new Promise(r => setImmediate(r));
    assert.equal(els.radioVolume.value, 35, "the slider starts from the player's real volume");
    const vols = [];
    run("window._stmPlayer.setVolume = v => globalThis.__vols.push(v);"); global.__vols = vols;
    await run("setVolume({ value: '60', style: { setProperty(k, v) { globalThis.__prop = [k, v]; } } })");
    assert.deepEqual(vols, [0.6]);
    assert.deepEqual(global.__prop, ["--vol", "60%"]);
    await run("setVolume({ value: '999', style: { setProperty() {} } })");
    assert.deepEqual(vols, [0.6, 1], "volume is clamped to 0-100");
    run("sdkReady = false;");
    await run("setVolume({ value: '10', style: { setProperty() {} } })");
    assert.equal(vols.length, 2, "no SDK, no volume call");
    run("radioRenderNow({ name: 'Airbag', artists: [], album: { images: [] } }, false)");
    assert.ok(!els.radioVolumeWrap.cl.has("sdk"), "the slider hides again when the SDK drops");
    // on a speaker: the slider shows the volume Spotify reports for it, and sets it there
    const volCalls = [], fetchBefore = global.fetch;
    global.fetch = async (url, o) => { volCalls.push((o && o.method || "GET") + " " + String(url).replace("https://api.spotify.com/v1", "")); return { ok: true, status: 204 }; };
    run("radioVolumeSentAt = 0; radioSetRemoteVolume({ id: 'spk', name: 'Kitchen', type: 'Speaker', volume_percent: 42, supports_volume: true })");
    assert.ok(els.radioVolumeWrap.cl.has("sdk"), "the slider shows for a speaker");
    assert.ok(!els.radioVolumeWrap.cl.has("locked")); assert.equal(els.radioVolume.disabled, false);
    assert.equal(Number(els.radioVolume.value), 42, "the slider starts from the speaker's volume");
    await run("setVolume({ value: '55', style: { setProperty() {} } })"); await new Promise(r => setImmediate(r));
    assert.deepEqual(volCalls, ["PUT /me/player/volume?volume_percent=55&device_id=spk"]);
    // dragging: at most one request every RADIO_VOLUME_SEND_MS, and the last value always lands
    for (const v of ["56", "57", "58"]) { els.radioVolume.value = v; await run("setVolume(document.getElementById('radioVolume'))"); }  // the slider itself, as a drag does
    assert.equal(volCalls.length, 1);
    await new Promise(r => setTimeout(r, run("RADIO_VOLUME_SEND_MS") + 50));
    assert.deepEqual(volCalls.slice(1), ["PUT /me/player/volume?volume_percent=58&device_id=spk"]);
    // a reading taken just after a change (Spotify may not have it yet) does not pull the slider back...
    run("radioSetRemoteVolume({ id: 'spk', name: 'Kitchen', type: 'Speaker', volume_percent: 42, supports_volume: true })");
    assert.equal(Number(els.radioVolume.value), 58);
    // ...a later one does (the volume was changed on the speaker or in the Spotify app)
    run("radioVolumeSentAt = 0; radioSetRemoteVolume({ id: 'spk', name: 'Kitchen', type: 'Speaker', volume_percent: 30, supports_volume: true })");
    assert.equal(Number(els.radioVolume.value), 30);
    // a device Spotify does not list (many Sonos) is sent no device_id
    volCalls.length = 0; run("radioVolumeSentAt = 0; radioSetRemoteVolume({ id: 'unlisted:Den', name: 'Den', type: 'Speaker', volume_percent: 20, supports_volume: true })");
    await run("setVolume({ value: '25', style: { setProperty() {} } })"); await new Promise(r => setImmediate(r));
    assert.deepEqual(volCalls, ["PUT /me/player/volume?volume_percent=25"]);
    // a speaker that refuses volume (supports_volume false, or restricted like Sonos): greyed out with the reason, nothing sent
    for (const d of [{ id: 'son', name: 'Sonos', type: 'Speaker', volume_percent: null, supports_volume: false }, { id: 'son', name: 'Sonos', type: 'Speaker', volume_percent: 40, supports_volume: true, is_restricted: true }]) {
      volCalls.length = 0; run("radioVolumeSentAt = 0; radioSetRemoteVolume(" + JSON.stringify(d) + ")");
      assert.ok(els.radioVolumeWrap.cl.has("sdk") && els.radioVolumeWrap.cl.has("locked")); assert.equal(els.radioVolume.disabled, true);
      assert.match(els.radioVolumeWrap.title, /Spotify app/);
      await run("setVolume({ value: '70', style: { setProperty() {} } })"); await new Promise(r => setImmediate(r));
      assert.equal(volCalls.length, 0);
    }
    // back on a speaker that takes it: enabled again, and the reason goes
    run("radioSetRemoteVolume({ id: 'spk', name: 'Kitchen', type: 'Speaker', volume_percent: 30, supports_volume: true })");
    assert.ok(!els.radioVolumeWrap.cl.has("locked")); assert.equal(els.radioVolume.disabled, false); assert.equal(els.radioVolumeWrap.title, "");
    // the radio stops: no speaker volume left to show
    run("radioRemoteVolume = null; radioSyncVolume()");
    assert.ok(!els.radioVolumeWrap.cl.has("sdk"));
    global.fetch = fetchBefore;
    run("window._stmPlayer = undefined;");
    run("radioReopen()");
    assert.equal(els.radioView.style.display, "");
    assert.equal(els.homeView.style.display, "none");
    assert.equal(run("radioMinimized"), false);
    assert.equal(els.radioBackBtn.style.display, "none");
    assert.equal(els.radioPlaying.style.display, "none");
    assert.match(els.radioBtn.className, /btn-primary/);
    assert.match(els.radioBtn.innerHTML, /Start Library radio/);
    // reopening with nothing minimized does nothing
    els.radioView.style.display = "none"; els.homeView.style.display = "";
    run("radioReopen()");
    assert.equal(els.radioView.style.display, "none");
    // minimizing a view that is not showing, or with no session, does nothing
    run("radioMinimize()");
    assert.equal(run("radioMinimized"), false);
    run("radioActive = false;"); els.radioView.style.display = "";
    run("radioMinimize()");
    assert.equal(run("radioMinimized"), false);
    // ending the session clears the home card
    run("radioActive = true;"); run("radioMinimize()");
    assert.equal(run("radioMinimized"), true);
    assert.equal(els.radioBackBtn.style.display, "");
    run("hideRadioView()");
    assert.equal(run("radioMinimized"), false);
    assert.equal(els.radioBackBtn.style.display, "none");
    assert.match(els.radioBtn.innerHTML, /Start Library radio/);
    // the liked state shows on both hearts: the controls row (desktop) and the title row (phones)
    run("matchedUris = { 0: 'spotify:track:abc' }; allTrackCount = 1; nowPlayingIndex = 0; likedSet = new Set(['abc']);");
    run("updateNowPlayingHeart()");
    assert.ok(els.radioHeart.cl.has("liked") && els.radioHeartTitle.cl.has("liked"));
    assert.match(els.radioHeartTitle.innerHTML, /ph-fill/);
    run("likedSet = new Set();"); run("updateNowPlayingHeart()");
    assert.ok(!els.radioHeart.cl.has("liked") && !els.radioHeartTitle.cl.has("liked"));

    // This moment: shown only for a moment's track; Next moment needs a later moment queued; Save saves the moment's songs
    const mA = { id: 1, label: "Tuesday, March 11, 2014 · evening", chip: "Mar 11, 2014", start: 1394564640, end: 1394567520, size: 2 };
    const mB = { id: 2, label: "Sunday, June 1, 2014 · afternoon", chip: "Jun 1, 2014", start: 1401631200, end: 1401631400, size: 1 };
    run("matchedUris = { 0: 'u0', 1: 'u1', 2: 'u2', 3: 'u3' }; allTrackCount = 4; nowPlayingIndex = 0; radioActive = true; radioMomentShown = null;");
    global.__mA = mA; global.__mB = mB;
    run("trackMeta = { 0: { name: 'a', artist: 'x', moment: globalThis.__mA }, 1: { name: 'b', artist: 'x', moment: globalThis.__mA }, 2: { name: 'c', artist: 'y' }, 3: { name: 'd', artist: 'z', moment: globalThis.__mB } };");
    run("radioSyncMoment()");
    assert.equal(els.radioMoment.style.display, "");
    assert.equal(els.radioMomentLabel.textContent, mA.label);
    assert.match(els.radioMomentMeta.textContent, /^2 songs you played between/);
    assert.equal(els.momentNextBtn.disabled, false);
    assert.equal(run("radioNextMomentIndex(0)"), 3, "the next moment is the next track with another moment");
    assert.deepEqual(run("radioMomentIndices(1)"), [0, 1]);
    let saved = null;
    global.saveAsPlaylist = async (btn, uris, label) => { saved = { uris, label }; };
    await run("saveMomentPlaylist()");
    assert.deepEqual(saved, { uris: ["u0", "u1"], label: mA.label });
    played = []; global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };
    await run("radioNextMoment()");
    assert.deepEqual(played, [["u3"]]);
    run("nowPlayingIndex = 3;"); run("radioSyncMoment()");
    assert.equal(els.radioMomentLabel.textContent, mB.label);
    assert.equal(els.momentNextBtn.disabled, false, "no later moment queued yet: pressing it fetches one");
    run("radioExhausted = true; radioMomentShown = null;"); run("radioSyncMoment()");
    assert.equal(els.momentNextBtn.disabled, true, "nothing left to fetch");
    run("radioExhausted = false;");
    // pressing it then drops the rest of this moment, fetches the next one and plays its first song as soon as it is matched
    global.__mC = { id: 3, label: "c", chip: "c", start: 1, end: 1, size: 1 };
    run("radioCarry = [{ artist: 'A', track: 'rest of B', moment: globalThis.__mB }]; radioRefilling = true;");
    run("radioNextMoment()");
    assert.equal(run("radioJumpFrom"), 2);
    assert.equal(run("radioCarry.length"), 0, "the rest of the playing moment is dropped");
    played = [];
    run("radioRefilling = false; radioCarry = [{ artist: 'A', track: 'first of C', moment: globalThis.__mC }];");
    global.spotifySearch = async (token, artist, track) => ({ uri: uriFor(track), name: track, album: { images: [] } });
    await run("radioFill(1)");
    assert.equal(run("radioJumpFrom"), null);
    assert.deepEqual(played, [["spotify:track:first_of_C"]]);
    run("nowPlayingIndex = 2;"); run("radioSyncMoment()");
    assert.equal(els.radioMoment.style.display, "none", "a track without a moment hides the panel");
    // Up next marks where the next moment starts
    run("nowPlayingIndex = 0;"); run("radioRenderQueue()");
    assert.match(els.radioUpNext.innerHTML, /radio-row-play" onclick="radioPlayFrom\(1\)/, "no divider inside the playing moment");
    assert.match(els.radioUpNext.innerHTML, /moment-start" onclick="radioPlayFrom\(3\)/);
  }

  // 29. toasts: only errors and warnings show, one at a time; success dismisses; they expire on their own
  {
    const host = { id: "toastHost", children: [], appendChild(el) { el.parent = this; this.children.push(el); } };
    const mk = () => { const l = {}; const el = { className: "", textContent: "", innerHTML: "", children: [], attrs: {}, listeners: l,
      classList: { add(c) { el.className += " " + c; }, contains: c => (" " + el.className + " ").includes(" " + c + " ") },
      setAttribute(k, v) { el.attrs[k] = v; }, addEventListener(e, f) { l[e] = f; },
      append(...n) { el.children.push(...n); }, remove() { if (el.parent) el.parent.children = el.parent.children.filter(c => c !== el); } }; return el; };
    global.document.getElementById = id => (id === "toastHost" ? host : null);
    global.document.createElement = () => mk();
    const timers = []; const realSet = global.setTimeout, realClear = global.clearTimeout;
    global.setTimeout = (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length - 1; };
    global.clearTimeout = id => { if (timers[id]) timers[id].live = false; };
    const fire = () => { const t = [...timers].reverse().find(x => x.live); if (t) { t.live = false; t.fn(); } };
    const savedShow = global.showStatus; global.showStatus = realShowStatus;
    const text = () => host.children.map(e => e.children[1].textContent);
    global.showStatus("Reading your Last.fm library...", "");
    assert.deepEqual(text(), [], "progress messages are not shown");
    global.showStatus("Spotify is limiting searches.", "error");
    assert.deepEqual(text(), ["Spotify is limiting searches."]);
    assert.match(host.children[0].className, /toast error/);
    assert.equal(host.children[0].children[2].attrs["aria-label"], "Dismiss message");
    global.showStatus("Reading your Last.fm library...", "");
    assert.equal(host.children.length, 1, "progress text does not dismiss a problem");
    global.showStatus("Spotify is limiting searches.", "error");
    assert.equal(host.children.length, 1, "the same message again is not stacked");
    global.showStatus("Playback moved to another session", "warn");
    assert.deepEqual(text(), ["Playback moved to another session"], "a new message replaces the old one");
    assert.match(host.children[0].className, /toast warn/);
    global.showStatus("▶ Library radio", "success");
    assert.match(host.children[0].className, /leaving/, "a success message dismisses a problem (it slides away)");
    fire();  // the removal after the exit animation
    assert.deepEqual(text(), []);
    // it goes away by itself: errors stay longer than warnings
    global.showStatus("Spotify is limiting searches.", "error");
    const errMs = timers.filter(t => t.live).pop().ms;
    global.showStatus("Could not switch devices.", "warn");
    const warnMs = timers.filter(t => t.live).pop().ms;
    assert.ok(errMs > warnMs && warnMs >= 5000, "errors stay longer than warnings");
    fire();  // the dismissal timer
    assert.match(host.children[0].className, /leaving/);
    fire(); assert.deepEqual(text(), []);
    // hovering holds it; leaving re-arms a short timer
    global.showStatus("Hold me", "warn");
    host.children[0].listeners.mouseenter();
    assert.equal(timers.filter(t => t.live).length, 0, "hovering cancels the dismissal");
    host.children[0].listeners.mouseleave();
    assert.equal(timers.filter(t => t.live).pop().ms, 2500);
    // the close button dismisses at once
    host.children[0].children[2].listeners.click();
    assert.match(host.children[0].className, /leaving/);
    fire(); assert.deepEqual(text(), []);
    // text is never parsed as HTML
    global.showStatus("<b>x</b>", "warn");
    assert.equal(host.children[0].children[1].textContent, "<b>x</b>");
    global.setTimeout = realSet; global.clearTimeout = realClear;
    run("removeToast(true)");
    global.showStatus = savedShow;
  }

  // 30. Up next keeps a full list: top up as soon as fewer than RADIO_UPNEXT_ROWS tracks remain
  {
    assert.equal(run("RADIO_LOW_WATER"), run("RADIO_UPNEXT_ROWS") - 1);
    const low = run("RADIO_LOW_WATER");
    assert.equal(run("radioShouldRefill({ active: true, refilling: false, exhausted: false, remaining: " + (low + 1) + " }, RADIO_LOW_WATER)"), false);
    assert.equal(run("radioShouldRefill({ active: true, refilling: false, exhausted: false, remaining: " + low + " }, RADIO_LOW_WATER)"), true);
    // the Tuning row only takes a free slot, so the list never grows past its rows
    const q = { id: "radioUpNext", style: { setProperty(k, v) { this[k] = v; } }, innerHTML: "" };
    global.document.getElementById = id => (id === "radioUpNext" ? q : null);
    const meta = {}; for (let i = 1; i <= 8; i++) meta[i] = { name: "T" + i, artist: "A" };
    run("trackMeta = " + JSON.stringify(meta) + "; allTrackCount = 9; nowPlayingIndex = 0; radioRefilling = true;");
    run("radioRenderQueue()");
    assert.equal((q.innerHTML.match(/radio-row-play/g) || []).length, run("RADIO_UPNEXT_ROWS"));
    assert.doesNotMatch(q.innerHTML, /Tuning/, "no Tuning row when the list is already full");
    run("allTrackCount = 4;");
    run("radioRenderQueue()");
    assert.equal((q.innerHTML.match(/radio-row-play/g) || []).length, 3);
    assert.match(q.innerHTML, /Tuning/, "a Tuning row fills a free slot while topping up");
    run("radioRefilling = false;");
    // wide desktop (1100px and up): 8 rows, and the top-up threshold follows
    global.window.matchMedia = q => ({ matches: /1100/.test(q) });
    run("trackMeta = " + JSON.stringify(meta) + "; allTrackCount = 9; nowPlayingIndex = 0;");
    assert.equal(run("radioUpNextRows()"), run("RADIO_UPNEXT_ROWS_WIDE"));
    assert.equal(run("RADIO_UPNEXT_ROWS_WIDE"), 8);
    run("radioRenderQueue()");
    assert.equal((q.innerHTML.match(/radio-row-play/g) || []).length, 8);
    // the panel is taller than 8 rows (the moment panel stretches the left column): rows keep their height and more of them show
    q.clientHeight = 10 * 51 - 1;  // ten rows, the last one without divider
    assert.equal(run("radioUpNextRows()"), 10);
    q.clientHeight = 300;
    assert.equal(run("radioUpNextRows()"), 8, "never fewer than the wide minimum");
    delete q.clientHeight;
    delete global.window.matchMedia;
    assert.equal(run("radioUpNextRows()"), run("RADIO_UPNEXT_ROWS"));  // no media query support: the phone count
  }

  // 30b. another window took the music: Play brings this window's own queue back here, from where it stopped
  {
    const saved = { token: global.getSpotifyToken, play: global.spotifyPlay, hide: global.hideStatus };
    const plays = [];
    global.getSpotifyToken = async () => "tok";
    global.spotifyPlay = async (t, uris, pos) => { plays.push({ uris, pos }); return true; };
    global.hideStatus = () => {};
    const setup = () => run("sessionQueue = new Set(['u1','u2','u3']); matchedUris = {0:'u1',1:'u2',2:'u3'}; allTrackCount = 3; _sdkCurrentUri = 'u2'; _sdkPositionMs = 61000; sdkInactive = true; sessionPaused = true; _resumeBusy = false;");
    setup(); await run("radioResumeHere()");
    assert.deepEqual(plays[0], { uris: ["u2", "u3"], pos: 61000 }, "resumes the song that was playing, from its position");
    assert.equal(run("sdkInactive"), false); assert.equal(run("sessionPaused"), false);
    setup(); await run("radioResumeHere('next')");
    assert.deepEqual(plays[1], { uris: ["u3"], pos: 0 }, "Next starts the following song");
    setup(); await run("radioResumeHere('restart')");
    assert.deepEqual(plays[2], { uris: ["u2", "u3"], pos: 0 }, "Previous restarts the current song");
    // the controls route there while the window is not the active player
    setup(); plays.length = 0; await run("playerPlayPause()"); await new Promise(r => setTimeout(r, 20));
    assert.equal(plays.length, 1, "Play resumes here instead of toggling a player that is not active");
    global.getSpotifyToken = saved.token; global.spotifyPlay = saved.play; global.hideStatus = saved.hide;
    run("sdkInactive = false; sessionPaused = false; sessionQueue = new Set(); matchedUris = {}; allTrackCount = 0;");
  }

  // 30c. two windows on one account: a window without a player of its own never plays on another STM window's player,
  // and a window whose player starts playing someone else's music stops treating it as its own
  {
    const realFetch = global.fetch, realDevices = global.getSpotifyDevices, stubPlay = global.spotifyPlay, savedStatus = global.showStatus;
    global.spotifyPlay = realSpotifyPlay;
    const calls = [], warns = [];
    global.fetch = async (url, init) => { calls.push({ url: String(url), body: init && init.body }); return { ok: true, status: 204 }; };
    global.showStatus = (m, t) => { if (t === "warn") warns.push(m); };
    run("sdkReady = false; sdkDeviceId = null; playbackDeviceId = null;");
    // only the desktop window's player is listed (and active): nothing to play on, and nothing is sent to it
    global.getSpotifyDevices = async () => [{ id: "desk", name: "Scrobble Time Machine", type: "Computer", is_active: true }];
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), false);
    assert.ok(!calls.some(c => /device_id=desk|me\/player\/play/.test(c.url)), "no play on another STM window");
    assert.ok(/Open Spotify/.test(warns[0]));
    // the phone's own Spotify app is listed too: that is where it plays, after a transfer
    calls.length = 0;
    global.getSpotifyDevices = async () => [{ id: "desk", name: "Scrobble Time Machine", type: "Computer", is_active: true }, { id: "pixel", name: "Pixel", type: "Smartphone", is_active: false }];
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), true);
    assert.ok(calls.some(c => /\/me\/player$/.test(c.url) && /"pixel"/.test(c.body)), "transfers to the phone app");
    assert.ok(calls.some(c => /me\/player\/play\?device_id=pixel/.test(c.url)));
    global.fetch = realFetch; global.getSpotifyDevices = realDevices; global.spotifyPlay = stubPlay; global.showStatus = savedStatus;
    // the desktop window: its player starts playing a song that is not in its queue
    run("sdkReady = true; sdkDeviceId = 'desk'; playbackDeviceId = null; radioActive = true; sdkInactive = false; sessionPaused = false;");
    run("sessionQueue = new Set(['u1','u2']); radioContextLastUri = 'u2'; _sdkCurrentUri = 'u1'; radioCurrentUri = 'u1';");
    const st = uri => ({ paused: false, position: 5000, duration: 200000, track_window: { current_track: { uri } } });
    const warned = []; global.showStatus = (m, t) => warned.push(t);
    run("onSDKStateChange(" + JSON.stringify(st("u2")) + ")");  // our own next song: nothing special
    assert.equal(run("sdkInactive"), false);
    run("_sdkCurrentUri = 'u1';"); run("onSDKStateChange(" + JSON.stringify(st("phone-song")) + ")");
    assert.equal(run("sdkInactive"), true, "someone else's song in the middle of our queue");
    assert.equal(run("_sdkCurrentUri"), "u1", "this window keeps its own song for Play");
    assert.ok(warned.includes("warn"));
    run("onSDKStateChange(" + JSON.stringify(st("phone-song-2")) + ")");
    assert.equal(run("sdkInactive"), true, "stays inactive while someone else's music plays");
    run("onSDKStateChange(" + JSON.stringify(st("u2")) + ")");
    assert.equal(run("sdkInactive"), false, "its own song again: active");
    // Spotify's own autoplay after the last song we sent is not a takeover
    run("sdkInactive = false; sessionPaused = false; _sdkCurrentUri = 'u2';"); run("onSDKStateChange(" + JSON.stringify(st("autoplay")) + ")");
    assert.equal(run("sdkInactive"), false);
    global.showStatus = savedStatus;
    run("sdkReady = false; sdkDeviceId = null; radioActive = false; sdkInactive = false; sessionPaused = false; sessionQueue = new Set(); radioContextLastUri = null; _sdkCurrentUri = null; radioCurrentUri = null;");
  }

  // 31. the artist photo comes from Spotify, once per artist, and only for the artist that is playing
  {
    const els = {};
    const mk = id => ({ id, style: {}, innerHTML: "", textContent: "", getAttribute(k) { return this[k] === undefined ? null : this[k]; }, setAttribute(k, v) { this[k] = String(v); }, removeAttribute(k) { delete this[k]; } });
    global.document.getElementById = id => els[id] || (els[id] = mk(id));
    global.window.matchMedia = () => ({ matches: true });
    const idA = "1dfeR4HaWDbWqFHLkxsg1d", idB = "4Z8W4fKeB5YxbusRsdQVPb";
    const calls = []; const waiting = {};
    global.spGet = path => { calls.push(path); return new Promise((res, rej) => { waiting[path] = { res, rej }; }); };
    const trackOf = id => ({ artists: [{ name: "X", uri: "spotify:artist:" + id }] });
    run("radioPhotoCache = {}; radioPhotoId = '';");
    run("radioSyncArtistPhoto(" + JSON.stringify(trackOf(idA)) + ")");
    run("radioSyncArtistPhoto(" + JSON.stringify(trackOf(idA)) + ")");  // the same artist again: no second request
    assert.deepEqual(calls, ["/artists/" + idA]);
    // the artist changes before the first answer arrives: the late answer must not show
    run("radioSyncArtistPhoto(" + JSON.stringify(trackOf(idB)) + ")");
    waiting["/artists/" + idA].res({ images: [{ url: "https://i.scdn.co/a", width: 640 }] });
    await new Promise(r => setImmediate(r));
    assert.equal(els.radioArtistImg.src, undefined, "a late answer for the previous artist is ignored");
    waiting["/artists/" + idB].res({ images: [{ url: "https://i.scdn.co/b-big", width: 640 }, { url: "https://i.scdn.co/b-mid", width: 320 }, { url: "https://i.scdn.co/b-small", width: 160 }], external_urls: { spotify: "https://open.spotify.com/artist/" + idB } });
    await new Promise(r => setImmediate(r));
    assert.equal(els.radioArtistImg.src, "https://i.scdn.co/b-mid");
    assert.equal(els.radioArtistImg.style.display, "");
    assert.equal(els.radioArtistPhoto.href, "https://open.spotify.com/artist/" + idB);
    // an artist with no photo, and a failed request (not cached, retried next time)
    run("radioSyncArtistPhoto(" + JSON.stringify(trackOf(idA)) + ")");
    await new Promise(r => setImmediate(r));
    assert.equal(els.radioArtistImg.src, "https://i.scdn.co/a", "the cached answer for A shows without a new request");
    assert.equal(calls.length, 2);
    run("radioPhotoCache = {}; radioPhotoId = '';");
    run("radioSyncArtistPhoto(" + JSON.stringify(trackOf(idA)) + ")");
    waiting["/artists/" + idA].rej(new Error("boom"));
    await new Promise(r => setImmediate(r));
    assert.equal(els.radioArtistImg.src, undefined, "a failed lookup shows no photo");
    assert.equal(run("Object.keys(radioPhotoCache).length"), 0, "a failed lookup is not cached");
    // narrow screens (phones) never request the photo
    global.window.matchMedia = () => ({ matches: false });
    const before = calls.length;
    run("radioPhotoId = '';"); run("radioSyncArtistPhoto(" + JSON.stringify(trackOf(idB)) + ")");
    assert.equal(calls.length, before);
    delete global.window.matchMedia;
  }

  global.document.getElementById = realGetElementById;

  // Spotify Connect: a picked device wins over the SDK and over the active device
  {
    const realFetch = global.fetch, realDevices = global.getSpotifyDevices, stubPlay = global.spotifyPlay;
    global.spotifyPlay = realSpotifyPlay;  // the fallback re-enters spotifyPlay by name
    const calls = [];
    global.fetch = async (url, init) => { calls.push({ url: String(url), body: init && init.body }); return { ok: true, status: 204 }; };
    run("sdkReady = true; sdkDeviceId = 'sdk'; playbackDeviceId = null;");
    assert.equal(run("sdkPlaying()"), true);
    run("playbackDeviceId = 'phone'; playbackDeviceName = 'Pixel';");
    assert.equal(run("sdkPlaying()"), false);
    global.getSpotifyDevices = async () => [{ id: "laptop", is_active: true }, { id: "phone", is_active: true }];
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), true);
    const play = calls.find(c => /me\/player\/play/.test(c.url));
    assert.ok(/device_id=phone/.test(play.url), "plays on the picked device, not the SDK or the other active one");
    assert.ok(!calls.some(c => /device_id=sdk/.test(c.url)));
    // an inactive picked device is transferred to first
    calls.length = 0;
    global.getSpotifyDevices = async () => [{ id: "laptop", is_active: true }, { id: "phone", is_active: false }];
    await realSpotifyPlay("t", ["spotify:track:a"]);
    assert.ok(calls.some(c => /\/me\/player$/.test(c.url) && /"phone"/.test(c.body)), "transfers to the picked device");
    // a picked device Spotify does not list but still plays on (many Sonos): played directly, the pick stays
    calls.length = 0;
    global.getSpotifyDevices = async () => [{ id: "laptop", is_active: true }];
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), true);
    assert.equal(run("playbackDeviceId"), "phone");
    assert.ok(calls.some(c => /me\/player\/play\?device_id=phone/.test(c.url)));
    // a picked device that is gone (Spotify refuses it): the pick is cleared, with a warning, and the SDK plays
    calls.length = 0; const warns = [];
    global.showStatus = (m, t) => { if (t === "warn") warns.push(m); };
    global.fetch = async (url, init) => { calls.push({ url: String(url), body: init && init.body }); return /device_id=phone/.test(String(url)) ? { ok: false, status: 404 } : { ok: true, status: 204 }; };
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), true);
    assert.equal(run("playbackDeviceId"), null);
    assert.ok(/Pixel/.test(warns[0]));
    assert.ok(calls.some(c => /me\/player\/play\?device_id=sdk/.test(c.url)));
    global.showStatus = () => {};
    global.fetch = async (url, init) => { calls.push({ url: String(url), body: init && init.body }); return { ok: true, status: 204 }; };
    // automatic, nothing listed as active: play where Spotify is playing (no device_id) before picking a device
    run("sdkReady = false; playbackDeviceId = null;"); calls.length = 0;
    global.getSpotifyDevices = async () => [{ id: "laptop", is_active: false }];
    assert.equal(await realSpotifyPlay("t", ["spotify:track:a"]), true);
    assert.ok(/me\/player\/play$/.test(calls[0].url), "no device_id first");
    assert.ok(!calls.some(c => /\/me\/player$/.test(c.url)), "no transfer away from an unlisted active device");
    run("sdkReady = true;");
    // the session moved to another device outside STM: follow it; back on the SDK device: automatic again
    run("sessionQueue = new Set(['spotify:track:x']);");
    run("followPlaybackDevice({ device: { id: 'sonos', name: 'Living Room', type: 'Speaker' }, item: { uri: 'spotify:track:x' } })");
    assert.equal(run("playbackDeviceId"), "sonos");
    run("followPlaybackDevice({ device: { id: 'other' }, item: { uri: 'spotify:track:not-ours' } })");
    assert.equal(run("playbackDeviceId"), "sonos", "not our session: ignored");
    run("followPlaybackDevice({ device: { id: 'sdk' }, item: { uri: 'spotify:track:x' } })");
    assert.equal(run("playbackDeviceId"), null);
    // with another device picked, SDK state events are ignored (polling follows the device)
    run("playbackDeviceId = 'phone'; nowPlayingIndex = -1; uriToIndices = { 'spotify:track:x': [0] };");
    let highlighted = null; const realHl = global.highlightNowPlaying;
    global.highlightNowPlaying = i => { highlighted = i; };
    run("onSDKStateChange({ paused: true, position: 0, duration: 1000, track_window: { current_track: { uri: 'spotify:track:x' } } })");
    assert.equal(highlighted, null);
    global.highlightNowPlaying = realHl;
    run("playbackDeviceId = null; playbackDeviceName = ''; sdkReady = false; sdkDeviceId = null;");
    global.fetch = realFetch; global.getSpotifyDevices = realDevices; global.spotifyPlay = stubPlay;
  }

  // 32. the artist's MusicBrainz id travels from the listen to trackMeta, and radioArtistMbid finds one cheapest first
  {
    const MBID = "a74b1b7f-71a5-4011-9441-d0b5e4122711", AF = "52074ba6-e495-4ef3-9bb4-0703888a9f68";
    reset();
    global.spotifySearch = async (token, artist, track) => ({ uri: uriFor(track), name: track, album: { images: [] } });
    global.lbListens = async () => ({ listens: [{ artist: "Radiohead", track: "Airbag", album: "", uts: 1500000000, spotifyId: null, artistMbid: MBID }], oldest: 1, latest: 2e9 });
    assert.equal(await run("radioFill(1)"), 1);
    assert.equal(run("trackMeta[0].artistMbid"), MBID, "a Library pick keeps the listen's artist id");
    // a valid hint is used as is: no stats, no MusicBrainz
    let statsCalls = 0; const searches = [];
    global.lbTopArtists = async () => { statsCalls++; return { artists: [{ name: "Arcade Fire", mbid: AF, plays: 3 }], total: 1 }; };
    global.lbTopRecordings = async () => ({ recordings: [], total: 0 });
    global.mbSearchArtists = async (name, limit) => { searches.push([name, limit]); return [{ id: "low-id", name: "Low", score: 100 }]; };
    run("radioPlayMapsCache = {}");
    assert.equal(await run("radioArtistMbid('Radiohead', '" + MBID + "')"), MBID);
    assert.equal(statsCalls, 0); assert.equal(searches.length, 0);
    // no hint: the stats know the artist
    assert.equal(await run("radioArtistMbid('Arcade Fire', null)"), AF);
    assert.equal(searches.length, 0, "no MusicBrainz call when the stats have the id");
    // no hint, stats down: one exact MusicBrainz search
    run("radioPlayMapsCache = {}");
    global.lbTopArtists = async () => { throw new Error("down"); };
    assert.equal(await run("radioArtistMbid('Low', 'not-a-uuid')"), "low-id");
    assert.deepEqual(searches, [["Low", 3]]);
    // MusicBrainz busy: the lookup fails (the caller will not cache it)
    global.mbSearchArtists = async () => { throw new Error("503"); };
    await assert.rejects(run("radioArtistMbid('Low', null)"));
  }

  // 33. the artist panel: a Wikipedia bio, the photo (Spotify first, Wikipedia's when Spotify has none), the counts,
  // each when it has them; it shows even before ListenBrainz has computed the stats
  {
    assert.deepEqual(run("radioPhotoChoice({ url: 'https://i.scdn.co/a', link: 'L' }, { thumb: 'https://upload.wikimedia.org/t', url: 'W' })"), { url: "https://i.scdn.co/a", link: "L" });
    assert.deepEqual(run("radioPhotoChoice(null, { thumb: 'https://upload.wikimedia.org/t', url: 'https://en.wikipedia.org/wiki/X' })"), { url: "https://upload.wikimedia.org/t", link: "https://en.wikipedia.org/wiki/X" });
    assert.equal(run("radioPhotoChoice(null, { thumb: '', url: 'W' })"), null);
    assert.equal(run("radioPhotoChoice(null, null)"), null);

    const els = {};
    const mk = id => ({ id, style: {}, innerHTML: "", textContent: "", getAttribute(k) { return this[k] === undefined ? null : this[k]; }, setAttribute(k, v) { this[k] = String(v); }, removeAttribute(k) { delete this[k]; } });
    global.document.getElementById = id => els[id] || (els[id] = mk(id));
    global.window.matchMedia = () => ({ matches: true });
    const flush = async () => { for (let k = 0; k < 8; k++) await new Promise(r => setImmediate(r)); };
    let toasts = 0; const keepStatus = global.showStatus; global.showStatus = () => { toasts++; };
    const keepMbid = global.radioArtistMbid, keepWiki = global.wikiArtistBio, keepSpGet = global.spGet;
    // stats not computed yet (204): no counts for anyone
    global.lbTopArtists = async () => null; global.lbTopRecordings = async () => null;
    global.radioArtistMbid = async artist => "mbid-" + artist;
    const deferred = () => { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; };
    const wiki = {}; const wikiCalls = [];
    global.wikiArtistBio = mbid => { wikiCalls.push(mbid); const w = wiki[mbid]; return typeof w === "function" ? w() : w ? w.p : Promise.resolve(null); };
    const spot = {};
    global.spGet = p => { const w = spot[p]; return w ? w.p : Promise.resolve({ images: [] }); };
    const ids = { Radiohead: "4Z8W4fKeB5YxbusRsdQVPb", Low: "1dfeR4HaWDbWqFHLkxsg1d", Nobody: "0000000000Nobody0000", Pics: "1111111111Pics111111" };
    const bio = name => ({ title: name, text: "About " + name, url: "https://en.wikipedia.org/wiki/" + name, thumb: "https://upload.wikimedia.org/" + name + ".jpg" });
    const play = (idx, name) => {
      run("nowPlayingIndex = " + idx + "; radioSyncInfo();");
      run("radioSyncArtistPhoto(" + JSON.stringify({ artists: [{ name, uri: "spotify:artist:" + ids[name] }] }) + ")");
    };
    reset();
    run("radioBioCache = {}; radioBioNow = null; radioPhotoSpotify = undefined; radioPhotoCache = {}; radioPhotoId = ''; radioInfoIdx = -1; radioPlayMapsCache = {};");
    run("trackMeta = { 0: { lfmArtist: 'Radiohead', lfmTrack: 'Airbag' }, 1: { lfmArtist: 'Low', lfmTrack: 'Lullaby' }, 2: { lfmArtist: 'Nobody', lfmTrack: 'X' }, 3: { lfmArtist: 'Pics', lfmTrack: 'Y' } };");

    // a bio and no counts: the panel shows, the text goes in as text, and Wikipedia's picture stands in for Spotify's
    wiki["mbid-Radiohead"] = Promise.resolve({ ...bio("Radiohead"), text: "<script>x</script>" });
    wiki["mbid-Radiohead"] = { p: wiki["mbid-Radiohead"] };
    play(0, "Radiohead"); await flush();
    assert.equal(els.radioInfo.style.display, "", "the panel shows without play counts");
    assert.equal(els.radioBio.style.display, "");
    assert.equal(els.radioBioName.textContent, "Radiohead");
    assert.equal(els.radioBioText.textContent, "<script>x</script>");
    assert.equal(els.radioBioText.innerHTML, "", "the bio never goes in as HTML");
    assert.equal(els.radioBioLink.href, "https://en.wikipedia.org/wiki/Radiohead");
    assert.equal(els.radioArtistImg.src, "https://upload.wikimedia.org/Radiohead.jpg", "Spotify has no photo: Wikipedia's");
    assert.equal(els.radioArtistPhoto.href, "https://en.wikipedia.org/wiki/Radiohead");
    assert.equal(toasts, 0);

    // fast skipping: a late bio for the previous track never paints over the current one; photo first, then the bio
    const lowBio = deferred(); wiki["mbid-Low"] = lowBio;
    const slowNobody = deferred(); wiki["mbid-Nobody"] = slowNobody;
    play(2, "Nobody"); play(1, "Low"); await flush();
    slowNobody.res(bio("Nobody")); await flush();
    assert.notEqual(els.radioBioName.textContent, "Nobody", "a late bio for the previous track is ignored");
    assert.equal(els.radioArtistImg.src, undefined, "no photo yet: Spotify has none and the bio has not arrived");
    lowBio.res(bio("Low")); await flush();
    assert.equal(els.radioBioName.textContent, "Low");
    assert.equal(els.radioArtistImg.src, "https://upload.wikimedia.org/Low.jpg", "the bio arriving after Spotify's empty answer");

    // Spotify has a photo: Wikipedia's never replaces it
    spot["/artists/" + ids.Pics] = { p: Promise.resolve({ images: [{ url: "https://i.scdn.co/pics", width: 640 }] }) };
    wiki["mbid-Pics"] = { p: Promise.resolve(bio("Pics")) };
    play(3, "Pics"); await flush();
    assert.equal(els.radioArtistImg.src, "https://i.scdn.co/pics");

    // nothing at all: no counts, no bio, no photo -> no panel
    run("radioBioCache = {};"); wiki["mbid-Nobody"] = null;
    play(2, "Nobody"); await flush();
    assert.equal(els.radioBio.style.display, "none");
    assert.equal(els.radioInfo.style.display, "none", "nothing to show: the panel hides");
    // a new track empties the counts and hides their box, so a bio arriving first never shows an empty box
    els.radioStats.innerHTML = "old counts"; els.radioStats.style.display = "";
    run("radioHideInfo()");
    assert.equal(els.radioStats.innerHTML, ""); assert.equal(els.radioStats.style.display, "none");
    // while no track is showing ("Checking what's playing..."), a late photo does not bring the panel back
    els.radioArtistImg.src = "https://i.scdn.co/late";
    run("radioInfoIdx = -1; radioUpdateInfoVisibility();");
    assert.equal(els.radioInfo.style.display, "none", "no track showing: no panel");
    delete els.radioArtistImg.src;

    // a busy service: no bio now, no toast, not kept (asked again next time); a definite none is kept
    run("radioBioCache = {};"); wikiCalls.length = 0;
    wiki["mbid-Busy"] = () => Promise.reject(new Error("503"));
    assert.equal(await run("radioArtistBio('Busy', null)"), null);
    assert.equal(run("Object.keys(radioBioCache).length"), 0, "a failed lookup is not kept");
    await run("radioArtistBio('Busy', null)");
    assert.equal(wikiCalls.length, 2, "asked again");
    await run("radioArtistBio('Nobody', null)"); await run("radioArtistBio('Nobody', null)");
    assert.equal(wikiCalls.filter(m => m === "mbid-Nobody").length, 1, "a definite none is kept");
    assert.equal(toasts, 0);

    // narrow screens: the bio shows, no photo
    global.window.matchMedia = () => ({ matches: false });
    run("radioBioCache = {}; radioPhotoId = ''; radioShowArtistPhoto(null);");
    play(0, "Radiohead"); await flush();
    assert.equal(els.radioBio.style.display, "");
    assert.equal(els.radioArtistImg.src, undefined, "no photo on a narrow screen");
    assert.equal(els.radioInfo.style.display, "");

    delete global.window.matchMedia;
    global.showStatus = keepStatus; global.radioArtistMbid = keepMbid; global.wikiArtistBio = keepWiki; global.spGet = keepSpGet;
  }

  // 34. the next song's bio is looked up while this one plays (only with the artist id: no MusicBrainz), and a failed
  // lookup for the playing song is tried once more a few seconds later
  {
    const els = {};
    const mk = id => ({ id, style: {}, innerHTML: "", textContent: "", getAttribute(k) { return this[k] === undefined ? null : this[k]; }, setAttribute(k, v) { this[k] = String(v); }, removeAttribute(k) { delete this[k]; } });
    global.document.getElementById = id => els[id] || (els[id] = mk(id));
    global.window.matchMedia = () => ({ matches: false });
    const flush = async () => { for (let k = 0; k < 8; k++) await new Promise(r => setImmediate(r)); };
    const keepWiki = global.wikiArtistBio, keepSearch = global.mbSearchArtists, keepSleep = global.radioSleep;
    const A = "a74b1b7f-71a5-4011-9441-d0b5e4122711", B = "8d455809-96b3-4bb6-8829-ea4beb580d35", C = "46f4e349-ddec-4131-9367-91b630a821d0";
    const bio = name => ({ title: name, text: "About " + name, url: "https://en.wikipedia.org/wiki/" + name, thumb: "" });
    const wikiCalls = []; let wikiAnswer = mbid => Promise.resolve(bio(mbid));
    global.wikiArtistBio = mbid => { wikiCalls.push(mbid); return wikiAnswer(mbid); };
    const searches = []; global.mbSearchArtists = async name => { searches.push(name); return []; };
    global.lbTopArtists = async () => null; global.lbTopRecordings = async () => null;
    let sleeps = []; global.radioSleep = async ms => { sleeps.push(ms); };
    reset();
    run("radioBioCache = {}; radioBioNow = null; radioInfoIdx = -1; radioPlayMapsCache = {};");
    run("trackMeta = { 0: { lfmArtist: 'Radiohead', lfmTrack: 'a', artistMbid: '" + A + "' }, 1: { lfmArtist: 'Phoenix', lfmTrack: 'b', artistMbid: '" + B + "' }, 2: { lfmArtist: 'Simian', lfmTrack: 'c' }, 3: { lfmArtist: 'Pains', lfmTrack: 'd', artistMbid: '" + C + "' } };");
    const play = idx => run("nowPlayingIndex = " + idx + "; radioSyncInfo();");

    play(0); await flush();
    assert.deepEqual(wikiCalls, [A, B], "this song's bio, then the next song's");
    play(1);
    await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
    assert.equal(els.radioBioName.textContent, B, "the next song's bio was ready: it shows at once");
    await flush();
    assert.deepEqual(wikiCalls, [A, B], "no second lookup for a prefetched bio; the next song has no id, so it is not prefetched");
    assert.deepEqual(searches, [], "a prefetch never searches MusicBrainz");

    // a failed lookup for the playing song: one more try, RADIO_BIO_RETRY_MS later
    wikiCalls.length = 0; sleeps = []; let fails = 1;
    wikiAnswer = mbid => fails-- > 0 ? Promise.reject(new Error("503")) : Promise.resolve(bio(mbid));
    play(3); await flush();
    assert.deepEqual(sleeps, [run("RADIO_BIO_RETRY_MS")]);
    assert.equal(wikiCalls.filter(m => m === C).length, 2, "tried again once");
    assert.equal(els.radioBioName.textContent, C, "the retry's bio shows");
    // still failing: only one retry
    run("radioBioCache = {};"); wikiCalls.length = 0; sleeps = []; fails = 99;
    play(0); await flush();
    assert.equal(wikiCalls.filter(m => m === A).length, 2, "one retry, no more");
    assert.equal(els.radioBio.style.display, "none");
    // the song changes while waiting: no retry for the old one
    run("radioBioCache = {};"); wikiCalls.length = 0; fails = 1;
    let wake; global.radioSleep = () => new Promise(r => { wake = r; });
    play(1); await flush();
    wikiAnswer = mbid => Promise.resolve(bio(mbid));
    play(3); await flush();
    const before = wikiCalls.filter(m => m === B).length;
    wake(); await flush();
    assert.equal(wikiCalls.filter(m => m === B).length, before, "no retry once the song has changed");
    assert.equal(els.radioBioName.textContent, C);

    delete global.window.matchMedia;
    global.wikiArtistBio = keepWiki; global.mbSearchArtists = keepSearch; global.radioSleep = keepSleep;
  }

  // More from <artist>: 3 songs by the playing song's artist go right after it; Spotify gets them at the seam, not now
  {
    const keep = { maps: global.radioPlayMaps, lbTop: global.lbArtistTopRecordings, spTop: global.spotifyArtistTopTracks, sleep: global.radioSleep };
    let searched = [], topAsked = [], mapsNow;
    global.radioSleep = async () => {};
    global.radioPlayMaps = async () => mapsNow;
    global.lbArtistTopRecordings = async mbid => { topAsked.push(mbid); return ["Creep", "No Surprises", "Lucky", "Let Down"]; };
    global.spotifyArtistTopTracks = async () => [];
    global.spotifySearch = async (token, artist, track) => { searched.push(track); return { uri: uriFor(track), name: track, artists: [{ name: artist }], album: { images: [] } }; };
    const setup = how => {
      reset(); statuses = []; played = []; searched = []; topAsked = [];
      global.showStatus = m => statuses.push(m); global.spotifyPlay = async (token, uris) => { played.push(uris); return true; };
      run("radioActiveStation = 'library'; radioActiveHow = '" + how + "'; sdkReady = true; playbackDeviceId = null; radioContextLastUri = 'spotify:track:Old_B';");
      run("matchedUris = { 0: uriFor0, 1: 'spotify:track:Old_A', 2: 'spotify:track:Old_B' }; allTrackCount = 3; nowPlayingIndex = 0; _sdkCurrentUri = uriFor0;".replace(/uriFor0/g, "'spotify:track:Creep'"));
      run("uriToIndices = { 'spotify:track:Creep': [0], 'spotify:track:Old_A': [1], 'spotify:track:Old_B': [2] }; sessionQueue = new Set(Object.keys(uriToIndices));");
      run("trackMeta = { 0: { name: 'Creep', artist: 'Radiohead', lfmArtist: 'Radiohead', lfmTrack: 'Creep', artistMbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711' }, 1: { name: 'Old A' }, 2: { name: 'Old B' } };");
      mapsNow = { tracks: new Map([["radiohead||karma police", 40], ["radiohead||airbag", 12], ["blur||song 2", 99]]), artistMbids: new Map() };
    };
    const names = () => { const out = []; for (let i = 0; i < run("allTrackCount"); i++) out.push(run("trackMeta[" + i + "] && trackMeta[" + i + "].name")); return out; };

    // Library: your plays first (most played), then a top song; the playing song is not repeated; Up next moves down
    setup("songs");
    await run("radioMoreFromArtist()");
    assert.deepEqual(names(), ["Creep", "karma police", "airbag", "No Surprises", "Old A", "Old B"]);
    assert.deepEqual(run("uriToIndices['spotify:track:Old_B']"), [5], "the reverse map follows the move");
    assert.equal(run("trackMeta[1].more"), "Radiohead");
    assert.equal(run("trackMeta[1].fromPast"), true);
    assert.equal(run("trackMeta[3].fromPast"), undefined, "a top song you did not play");
    assert.equal(run("radioChipText(trackMeta[3])"), "More from Radiohead");
    assert.deepEqual(topAsked, ["a74b1b7f-71a5-4011-9441-d0b5e4122711"], "the listen's artist id asks ListenBrainz");
    assert.equal(run("radioContextLastUri"), "spotify:track:Creep", "the seam fires at the end of the playing song");
    assert.equal(played.length, 0, "nothing is cut: no play request before the seam");
    assert.equal(run("radioUnsentUris().length"), 5);
    assert.equal(run("radioMoreBusy"), false);
    assert.equal(run("sessionQueue.has('spotify:track:airbag')"), true);

    // Discover: songs you have not played come first
    setup("songs"); run("radioActiveStation = 'discover'");
    await run("radioMoreFromArtist()");
    assert.deepEqual(names().slice(1, 4), ["No Surprises", "Lucky", "Let Down"]);
    assert.equal(run("trackMeta[1].fromPast"), undefined);

    // a song already in this session is skipped, and the search goes on to the next
    setup("songs"); run("matchedUris[1] = 'spotify:track:karma_police'; uriToIndices = { 'spotify:track:Creep': [0], 'spotify:track:karma_police': [1], 'spotify:track:Old_B': [2] };");
    await run("radioMoreFromArtist()");
    assert.deepEqual(names().slice(1, 4), ["airbag", "No Surprises", "Lucky"]);

    // Moments: the button does nothing (a moment is what you played then)
    setup("moments");
    await run("radioMoreFromArtist()");
    assert.equal(run("allTrackCount"), 3); assert.equal(searched.length, 0);

    // nothing found: a warn toast, the queue as it was
    setup("songs"); mapsNow = null;
    global.lbArtistTopRecordings = async () => [];
    await run("radioMoreFromArtist()");
    assert.equal(run("allTrackCount"), 3);
    assert.ok(statuses.some(m => /No more songs by Radiohead found/.test(m)));
    global.lbArtistTopRecordings = async () => ["Creep", "No Surprises", "Lucky", "Let Down"];

    // on another device with no recent reading there is no seam to wait for: re-issue from the playing song
    setup("songs"); run("sdkReady = false; remoteNow = null; radioStartedAt = 0; radioCurrentUri = 'spotify:track:Creep'; radioLastPos = 61000;");
    await run("radioMoreFromArtist()");
    await new Promise(r => setImmediate(r));
    assert.equal(played.length, 1);
    assert.equal(played[0][0], "spotify:track:Creep");
    assert.equal(played[0][1], "spotify:track:karma_police");

    global.radioPlayMaps = keep.maps; global.lbArtistTopRecordings = keep.lbTop; global.spotifyArtistTopTracks = keep.spTop; global.radioSleep = keep.sleep;
    global.spotifySearch = defaultSearch; run("sdkReady = false; nowPlayingIndex = -1;");
  }

  console.log("radio engine: ok");
})().catch(e => { console.error(e); process.exit(1); });
