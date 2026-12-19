const assert = require("node:assert/strict");
const r = require("../js/radio.js");

// radioPickTime: a year in proportion to its listens, then a uniform second inside it
const seq = (...v) => { let k = 0; return () => v[k++]; };
const W2 = [{ from: 0, to: 9, count: 1 }, { from: 100, to: 109, count: 3 }];
assert.equal(r.radioPickTime(W2, seq(0.2, 0)), 0);
assert.equal(r.radioPickTime(W2, seq(0.3, 0.999)), 109);
assert.equal(r.radioPickTime([{ from: 5, to: 5, count: 1 }], seq(0.5, 0.5)), 5);
let inSecond = 0;
for (let k = 0; k < 4000; k++) if (r.radioPickTime(W2) >= 100) inSecond++;
assert.ok(inSecond / 4000 > 0.70 && inSecond / 4000 < 0.80, "weighted by count: " + inSecond / 4000);

// radioWeightsFor: year rows clipped to the history's span; one year keeps its row; no stats = the whole span
const YC = [{ year: 2010, from: 100, to: 199, count: 5 }, { year: 2011, from: 200, to: 299, count: 7 }];
assert.deepEqual(r.radioWeightsFor(YC, null, { oldest: 150, latest: 250 }), [{ from: 150, to: 199, count: 5 }, { from: 200, to: 250, count: 7 }]);
assert.deepEqual(r.radioWeightsFor(YC, 2011, { oldest: 150, latest: 250 }), [{ from: 200, to: 250, count: 7 }]);
assert.deepEqual(r.radioWeightsFor(YC, null, { oldest: 210, latest: 250 }), [{ from: 210, to: 250, count: 7 }]);  // a row clipped away is dropped
assert.deepEqual(r.radioWeightsFor(YC, 2009, { oldest: 100, latest: 299 }), []);
assert.deepEqual(r.radioWeightsFor(null, null, { oldest: 150, latest: 250 }), [{ from: 150, to: 250, count: 1 }]);
const y14r = r.radioYearRange(2014);
assert.deepEqual(r.radioWeightsFor(null, 2014, { oldest: y14r.from + 50, latest: 2e9 }), [{ from: y14r.from + 50, to: y14r.to, count: 1 }]);
assert.deepEqual(r.radioWeightsFor(null, 2014, { oldest: y14r.to + 1, latest: 2e9 }), []);
// partly computed stats: the listens they have not counted yet (before the counted years) are one more row, so old years
// stay reachable; one year inside that stretch is a uniform row of its own
const REST = { from: 20, to: 99, count: 40 };
assert.deepEqual(r.radioWeightsFor(YC, null, { oldest: 20, latest: 299 }, REST), [{ from: 100, to: 199, count: 5 }, { from: 200, to: 299, count: 7 }, { from: 20, to: 99, count: 40 }]);
assert.deepEqual(r.radioWeightsFor(YC, 2011, { oldest: 20, latest: 299 }, REST), [{ from: 200, to: 299, count: 7 }]);
const y05r = r.radioYearRange(2005), REST05 = { from: y05r.from - 1000, to: y05r.to + 1000, count: 9 };
assert.deepEqual(r.radioWeightsFor([{ year: 2020, from: y05r.to + 2000, to: y05r.to + 3000, count: 5 }], 2005, { oldest: REST05.from, latest: 2e9 }, REST05), [{ from: y05r.from, to: y05r.to, count: 1 }]);
assert.deepEqual(r.radioWeightsFor(YC, 2009, { oldest: 100, latest: 299 }, null), [], "no rest: a year the stats do not know has nothing");

// radioPickFromListens: one random listen inside the range, as a Library pick
const L = (track, uts, spotifyId) => ({ artist: "Radiohead", track, album: "OK Computer", uts, spotifyId: spotifyId || null });
const u13 = Math.floor(new Date(2013, 5, 1).getTime() / 1000), u14 = Math.floor(new Date(2014, 5, 1).getTime() / 1000);
for (const x of [0, 0.5, 0.999]) assert.equal(r.radioPickFromListens([L("late", u14), L("early", u13)], y14r, () => x).track, "late");
assert.equal(r.radioPickFromListens([L("early", u13)], y14r), null);
assert.equal(r.radioPickFromListens([], null), null);
assert.deepEqual(r.radioPickFromListens([L("Airbag", u14, "sp1")], null, () => 0), { artist: "Radiohead", track: "Airbag", album: "OK Computer", page: null, year: 2014, spotifyId: "sp1", artistMbid: null });
assert.equal(r.radioPickFromListens([Object.assign(L("Airbag", u14), { artistMbid: "a74b1b7f-71a5-4011-9441-d0b5e4122711" })], null, () => 0).artistMbid, "a74b1b7f-71a5-4011-9441-d0b5e4122711");
assert.equal(r.radioPickFromListens([L("a", u13), L("b", u14)], null, () => 0.99).track, "b");

// radioRemaining / radioUrisFrom (matched is sparse and index-keyed)
const matched = { 0: "a", 1: "b", 3: "c" };
assert.equal(r.radioRemaining(matched, 4, "a"), 2);
assert.equal(r.radioRemaining(matched, 4, "b"), 1);
assert.equal(r.radioRemaining(matched, 4, "c"), 0);
assert.equal(r.radioRemaining(matched, 4, "zzz"), Infinity);
assert.deepEqual(r.radioUrisFrom(matched, 4, "b"), ["b", "c"]);
assert.deepEqual(r.radioUrisFrom(matched, 4, null), ["a", "b", "c"]);
assert.deepEqual(r.radioUrisFrom(matched, 4, "zzz"), []);

// radioShouldRefill
const s = { active: true, refilling: false, exhausted: false, remaining: 2 };
assert.equal(r.radioShouldRefill(s, 2), true);
assert.equal(r.radioShouldRefill({ ...s, remaining: 3 }, 2), false);
assert.equal(r.radioShouldRefill({ ...s, refilling: true }, 2), false);
assert.equal(r.radioShouldRefill({ ...s, exhausted: true }, 2), false);
assert.equal(r.radioShouldRefill({ ...s, active: false }, 2), false);
assert.equal(r.radioShouldRefill({ ...s, remaining: Infinity }, 2), false);

// radioRemoteLeft: ms left in a track from a /me/player reading, extrapolated between polls (another Connect device)
assert.equal(r.radioRemoteLeft({ pos: 100000, dur: 180000, playing: true, at: 1000 }, 6000), 75000);   // 5s since the reading
assert.equal(r.radioRemoteLeft({ pos: 100000, dur: 180000, playing: false, at: 1000 }, 6000), 80000);  // paused: the clock does not run
assert.equal(r.radioRemoteLeft({ pos: 0, dur: 0, playing: true, at: 0 }, 5), null);                    // no duration yet
assert.equal(r.radioRemoteLeft(null, 5), null);

// radioSeamDue: swap new tracks in only at the end of the last queued track
assert.equal(r.radioSeamDue(true, true, 178500, 180000, 1500), true);
assert.equal(r.radioSeamDue(true, true, 10000, 180000, 1500), false);   // mid-song: never
assert.equal(r.radioSeamDue(true, false, 179000, 180000, 1500), false); // not the last track we sent to Spotify
assert.equal(r.radioSeamDue(false, true, 179000, 180000, 1500), false); // nothing pending
assert.equal(r.radioSeamDue(true, true, 0, 0, 1500), false);            // no duration yet

// Discover helpers
assert.deepEqual(r.discoverParseStation({ playlist: [{ name: "A", artists: [{ name: "X" }] }, { name: "", artists: [{ name: "Y" }] }, { name: "B", artists: [] }, null] }), [{ artist: "X", track: "A" }]);
assert.deepEqual(r.discoverParseStation(null), []);
assert.deepEqual(r.discoverInterleave([1, 2, 3, 4, 5], ["a", "b"], 2), [1, 2, "a", 3, 4, "b", 5]);
assert.deepEqual(r.discoverInterleave([], ["a"], 2), ["a"]);
assert.deepEqual(r.discoverShuffle([1, 2, 3, 4], () => 0).sort(), [1, 2, 3, 4]);
assert.equal(r.discoverVerdict(10, 2), "skip");
assert.equal(r.discoverVerdict(0, 0), "new-artist");
assert.equal(r.discoverVerdict(7, 0), "new-song");
assert.equal(r.discoverVerdict(null, null), "unknown");
assert.equal(r.discoverVerdict(0, null), "new-artist");
assert.match(r.discoverStatsHtml("Band", 0, "new-artist", "Last.fm pick"), /New to you.*never played <strong>Band<\/strong>.*Picked for you by Last\.fm/);
assert.match(r.discoverStatsHtml("Band", 12, "new-song", "Similar to Seed"), /New song.*12 times, never this one.*Similar to <strong>Seed<\/strong>/);
assert.equal(r.discoverStatsHtml("Band", null, "unknown", ""), "");

// Mix pattern
assert.deepEqual([0, 1, 2, 3].map(i => r.mixKindAt("balanced", i)), ["past", "new", "past", "new"]);
assert.deepEqual([0, 1, 2, 3, 4].map(i => r.mixKindAt("mostly-past", i)), ["past", "past", "past", "new", "past"]);
assert.deepEqual([0, 1, 2, 3].map(i => r.mixKindAt("mostly-new", i)), ["new", "new", "new", "past"]);
assert.equal(r.mixKindAt("nonsense", 1), "new");
assert.equal(r.mixKindAt("balanced", -1), "new");

// radioCoverUrl (Spotify lists images largest first)
const hit = { album: { images: [{ url: "big" }, { url: "mid" }, { url: "small" }] } };
assert.equal(r.radioCoverUrl(hit), "small");
assert.equal(r.radioCoverUrl(hit, "medium"), "mid");
assert.equal(r.radioCoverUrl({ album: { images: [{ url: "only" }] } }, "medium"), "only");
assert.equal(r.radioCoverUrl({ album: { images: [] } }), "");
assert.equal(r.radioCoverUrl(null), "");

// radioTransportRequest: REST fallback for the radio controls when the SDK is not driving playback
assert.deepEqual(r.radioTransportRequest("toggle", false), { method: "PUT", path: "/me/player/pause" });
assert.deepEqual(r.radioTransportRequest("toggle", true), { method: "PUT", path: "/me/player/play" });
assert.deepEqual(r.radioTransportRequest("next", false), { method: "POST", path: "/me/player/next" });
assert.deepEqual(r.radioTransportRequest("prev", true), { method: "POST", path: "/me/player/previous" });
assert.equal(r.radioTransportRequest("bogus", false), null);

// radioVolumeIcon: off, minimum, normal, loud
assert.deepEqual([0, 1, 33, 34, 66, 67, 100].map(r.radioVolumeIcon), ["ph-speaker-x", "ph-speaker-none", "ph-speaker-none", "ph-speaker-low", "ph-speaker-low", "ph-speaker-high", "ph-speaker-high"]);

// radioNameKey: names from different sources compare equal (case, spaces, "the", remaster tags)
assert.equal(r.radioNameKey("The Beatles "), r.radioNameKey("beatles"));
assert.equal(r.radioNameKey("Song - 2011 Remaster"), r.radioNameKey("song"));
assert.equal(r.radioNameKey("Song (Remastered 2009)"), "song");
assert.equal(r.radioNameKey("Hey  Jude"), "hey jude");
assert.equal(r.radioNameKey("Song - Mono Version"), "song");
assert.notEqual(r.radioNameKey("Theme"), r.radioNameKey("me"));
assert.equal(r.radioNameKey(undefined), "");
// typographic quotes and accents from MusicBrainz names match the plain ones; a live version stays apart
assert.equal(r.radioNameKey("Don’t Stop Me Now"), r.radioNameKey("Don't Stop Me Now"));
assert.equal(r.radioNameKey("Th’ Legendary Shack*Shakers"), r.radioNameKey("Th' Legendary Shack*Shakers"));
assert.equal(r.radioNameKey("“Heroes”"), r.radioNameKey('"Heroes"'));
assert.equal(r.radioNameKey("Beyoncé"), r.radioNameKey("Beyonce"));
assert.notEqual(r.radioNameKey("Song - Live Version"), r.radioNameKey("Song"));

// radioPlaysText / radioStatsHtml
assert.equal(r.radioPlaysText(1), "1 time");
assert.equal(r.radioPlaysText(62), "62 times");
assert.equal(r.radioPlaysText(0), "0 times");
assert.equal(r.radioPlaysText(1234), "1,234 times");
assert.equal(r.radioStatsHtml("Arcade Fire", 62, "Ready To Start", 1), "You've listened to <strong>Arcade Fire</strong> 62 times and <strong>Ready To Start</strong> 1 time.");
assert.equal(r.radioStatsHtml("Arcade Fire", 62, "Ready To Start", null), "You've listened to <strong>Arcade Fire</strong> 62 times.");
assert.equal(r.radioStatsHtml("Arcade Fire", null, "Ready To Start", 1), "");
assert.equal(r.radioStatsHtml("A<b>", 2, "T", 1, s => s.replace(/</g, "&lt;")), "You've listened to <strong>A&lt;b></strong> 2 times and <strong>T</strong> 1 time.");

// radioYearRange: a calendar year in local time, as unix seconds; 0 means every year
assert.equal(r.radioYearRange(0), null);
const y14 = r.radioYearRange(2014);
assert.equal(new Date(y14.from * 1000).getFullYear(), 2014);
assert.equal(new Date(y14.to * 1000).getFullYear(), 2014);
assert.equal(new Date((y14.to + 1) * 1000).getFullYear(), 2015);
assert.equal(new Date((y14.from - 1) * 1000).getFullYear(), 2013);

// radioFirstYear: the When list starts at the first year with listens, else the oldest listen's year
assert.equal(r.radioFirstYear({ years: [{ year: 2012 }, { year: 2009 }], span: { oldest: 1 } }), 2009);
assert.equal(r.radioFirstYear({ years: null, span: { oldest: Math.floor(new Date(2011, 5, 1).getTime() / 1000) } }), 2011);
assert.equal(r.radioFirstYear({ years: null, span: { oldest: 0 } }), 0);
assert.equal(r.radioFirstYear(null), 0);
// stats that have not counted the oldest listens yet: the list starts at the oldest listen
assert.equal(r.radioFirstYear({ years: [{ year: 2020 }], span: { oldest: Math.floor(new Date(2006, 5, 1).getTime() / 1000) }, rest: { from: 1, to: 2, count: 3 } }), 2006);

// radioMomentFromTracks: listens (newest first) -> the run around one point, oldest first
const sc = (name, uts, extra) => Object.assign({ artist: "A", track: name, album: "Al", uts, spotifyId: null }, extra);
const T0 = 1394560000;
// newest first: an evening session (3 songs, 4 minutes apart), then 5 hours of silence, then an older session of 2
const page = [sc("e3", T0 + 480), sc("e2", T0 + 240), sc("e1", T0), sc("o2", T0 - 5 * 3600), sc("o1", T0 - 5 * 3600 - 200)];
const mom = r.radioMomentFromTracks(page, 1, 2 * 3600, 15);
assert.deepEqual(mom.tracks.map(t => t.track), ["e1", "e2", "e3"]);  // in the order they were played
assert.equal(mom.start, T0); assert.equal(mom.end, T0 + 480);
assert.deepEqual(mom.tracks[0], { artist: "A", track: "e1", album: "Al", uts: T0, spotifyId: null, artistMbid: null });
assert.deepEqual(r.radioMomentFromTracks(page, 4, 2 * 3600, 15).tracks.map(t => t.track), ["o1", "o2"]);  // the point picks the session
assert.equal(r.radioMomentFromTracks([sc("x", T0, { spotifyId: "sp9" })], 0, 3600, 15).tracks[0].spotifyId, "sp9");
assert.equal(r.radioMomentFromTracks([sc("x", T0, { artistMbid: "m1" })], 0, 3600, 15).tracks[0].artistMbid, "m1");

// radioExactMbid: a MusicBrainz hit counts only when it is the same name with a perfect score (no wrong bio)
const LOW = [{ id: "low-id", name: "Low", score: 100 }, { id: "atl", name: "All Time Low", score: 88 }];
assert.equal(r.radioExactMbid(LOW, "Low"), "low-id");
assert.equal(r.radioExactMbid(LOW, "low "), "low-id");
assert.equal(r.radioExactMbid([{ id: "x", name: "Down Low", score: 100 }], "Low"), null);
assert.equal(r.radioExactMbid([{ id: "dp", name: "Daft Punk", score: 100 }], "Daft Punk feat. Pharrell Williams"), null);
assert.equal(r.radioExactMbid([{ id: "low-id", name: "Low", score: 97 }], "Low"), null);
assert.equal(r.radioExactMbid([], "Low"), null);
assert.equal(r.radioExactMbid(null, "Low"), null);
// a long session is cut at max, starting at the point
const long = []; for (let k = 9; k >= 0; k--) long.push(sc("s" + k, T0 + k * 200));
assert.deepEqual(r.radioMomentFromTracks(long, 9, 3600, 4).tracks.map(t => t.track), ["s0", "s1", "s2", "s3"]);
assert.deepEqual(r.radioMomentFromTracks(long, 0, 3600, 4).tracks.map(t => t.track), ["s6", "s7", "s8", "s9"]);
// entries without a time or artist and a missing list are skipped
const odd = [sc("notime", 0), sc("ok", T0), sc("noartist", T0 - 10, { artist: "" })];
assert.deepEqual(r.radioMomentFromTracks(odd, 0, 3600, 15).tracks.map(t => t.track), ["ok"]);
assert.equal(r.radioMomentFromTracks(undefined, 0, 3600, 15), null);

// radioMomentLabel / radioMomentChip / radioMomentMeta: the moment's date, part of day and songs
const at = (y, mo, d, h, mi) => Math.floor(new Date(y, mo - 1, d, h, mi).getTime() / 1000);
assert.equal(r.radioMomentLabel(at(2014, 3, 11, 21, 4)), "Tuesday, March 11, 2014 · evening");
assert.match(r.radioMomentLabel(at(2014, 3, 11, 9, 0)), /morning$/);
assert.match(r.radioMomentLabel(at(2014, 3, 11, 15, 0)), /afternoon$/);
assert.match(r.radioMomentLabel(at(2014, 3, 11, 2, 0)), /night$/);
assert.equal(r.radioMomentChip(at(2014, 3, 11, 21, 4)), "Mar 11, 2014");
assert.equal(r.radioMomentMeta({ size: 11, start: at(2014, 3, 11, 21, 4), end: at(2014, 3, 11, 21, 52) }), "11 songs you played between 21:04 and 21:52, in that order.");
assert.equal(r.radioMomentMeta({ size: 1, start: at(2014, 3, 11, 8, 5), end: at(2014, 3, 11, 8, 5) }), "1 song you played at 08:05.");
assert.equal(r.radioMomentMeta(null), "");

// radioHomeHeadline / radioSessionTitle: the Library options show in the headline and the radio title
assert.equal(r.radioHomeHeadline("library", "songs", 0), "Your library, shuffled across every year.");
assert.equal(r.radioHomeHeadline("library", "songs", 2014), "Your 2014, shuffled.");
assert.equal(r.radioHomeHeadline("library", "moments", 0), "Your past, one moment at a time.");
assert.equal(r.radioHomeHeadline("library", "moments", 2014), "Back in 2014, as you played it.");
assert.equal(r.radioHomeHeadline("discover", "moments", 2014), "New music, picked from your taste.");  // the options belong to Library
assert.equal(r.radioSessionTitle("library", "songs", 0), "Library radio");
assert.equal(r.radioSessionTitle("library", "moments", 2014), "Library radio · Moments · 2014");
assert.equal(r.radioSessionTitle("mix", "songs", 0), "Mix radio");

// radioLibraryYears: newest first, down to the first scrobble (a saved year older than that stays listed)
assert.deepEqual(r.radioLibraryYears(2022, 2025, 0), [2025, 2024, 2023, 2022]);
assert.deepEqual(r.radioLibraryYears(0, 2025, 0), [2025]);  // not loaded yet: this year only
assert.deepEqual(r.radioLibraryYears(0, 2025, 2023), [2025, 2024, 2023]);

// radioChipText: the Discover reason, else the moment's date, else the year
assert.equal(r.radioChipText({ source: "Last.fm pick", fromPast: false }), "Last.fm pick");
assert.equal(r.radioChipText({ fromPast: true, year: 2014, moment: { chip: "Mar 11, 2014" } }), "Mar 11, 2014");
assert.equal(r.radioChipText({ fromPast: true, year: 2014 }), "From 2014");
assert.equal(r.radioChipText({}), "");
// a row that starts a new moment gets the divider class, with the moment date in its chip
const mrow = r.radioQueueRowHtml(2, { name: "S", artist: "A", fromPast: true, year: 2014, moment: { chip: "Mar 11, 2014" } }, s => s, true);
assert.match(mrow, /radio-row radio-row-play moment-start/);
assert.match(mrow, /radio-chip past.*Mar 11, 2014/);
assert.doesNotMatch(r.radioQueueRowHtml(2, { name: "S", artist: "A" }, s => s, false), /moment-start/);

// radioRateLimitText: how long until Spotify lets searches through again
assert.equal(r.radioRateLimitText(0), "a moment");
assert.equal(r.radioRateLimitText(1000), "1 second");
assert.equal(r.radioRateLimitText(30000), "30 seconds");
assert.equal(r.radioRateLimitText(60000), "60 seconds");
assert.equal(r.radioRateLimitText(120000), "2 minutes");
assert.equal(r.radioRateLimitText(61 * 60000), "61 minutes");
assert.equal(r.radioRateLimitText(2 * 3600000), "2 hours");
assert.equal(r.radioRateLimitText(5400000), "2 hours");

// radioQueueRowHtml: Up next row with cover (no year: it is the year of one random scrobble)
const row = r.radioQueueRowHtml(3, { name: "A <b>", artist: "X", art: "https://i.scdn.co/image/abc", year: 2014 }, s => s.replace(/</g, "&lt;"));
assert.match(row, /radioPlayFrom\(3\)/);
assert.match(row, /<img class="radio-row-art" src="https:\/\/i\.scdn\.co\/image\/abc"/);
assert.match(row, /A &lt;b>/);
assert.doesNotMatch(row, /radio-row-year/);
// no cover: placeholder tile
const bare = r.radioQueueRowHtml(1, { name: "B", artist: "Y" });
assert.match(bare, /<div class="radio-row-art"><\/div>/);
// a cover URL that is not plain https never reaches the attribute
assert.doesNotMatch(r.radioQueueRowHtml(1, { name: "B", artist: "Y", art: 'javascript:alert(1)' }), /<img/);
assert.doesNotMatch(r.radioQueueRowHtml(1, { name: "B", artist: "Y", art: 'https://x/" onerror="y' }), /<img/);

// radioArtistPhotoFromSpotify: smallest https image that is at least 296px wide, else the largest
const imgs = [{ url: "https://i.scdn.co/640", width: 640, height: 640 }, { url: "https://i.scdn.co/320", width: 320, height: 320 }, { url: "https://i.scdn.co/160", width: 160, height: 160 }];
assert.deepEqual(r.radioArtistPhotoFromSpotify({ images: imgs, external_urls: { spotify: "https://open.spotify.com/artist/abc" } }), { url: "https://i.scdn.co/320", link: "https://open.spotify.com/artist/abc" });
assert.equal(r.radioArtistPhotoFromSpotify({ images: [imgs[2]] }).url, "https://i.scdn.co/160");
assert.equal(r.radioArtistPhotoFromSpotify({ images: [] }), null);
assert.equal(r.radioArtistPhotoFromSpotify({}), null);
assert.equal(r.radioArtistPhotoFromSpotify(null), null);
// only plain https URLs reach the page; the Spotify link must be an open.spotify.com page
assert.equal(r.radioArtistPhotoFromSpotify({ images: [{ url: "javascript:alert(1)", width: 640 }, { url: 'https://x/" onerror="y', width: 640 }] }), null);
assert.equal(r.radioArtistPhotoFromSpotify({ images: [imgs[1]], external_urls: { spotify: "https://evil.example/x" } }).link, "");
// radioArtistId: first artist, from the SDK uri or the Web API id
assert.equal(r.radioArtistId({ artists: [{ name: "A", uri: "spotify:artist:1dfeR4HaWDbWqFHLkxsg1d" }] }), "1dfeR4HaWDbWqFHLkxsg1d");
assert.equal(r.radioArtistId({ artists: [{ id: "4Z8W4fKeB5YxbusRsdQVPb", name: "B" }] }), "4Z8W4fKeB5YxbusRsdQVPb");
assert.equal(r.radioArtistId({ artists: [] }), "");
assert.equal(r.radioArtistId({ artists: [{ name: "local", uri: "spotify:local:a:b" }] }), "");
assert.equal(r.radioArtistId(null), "");

// radioShiftInsert: More from <artist> goes right after the playing song; later songs move down, sparse gaps and duplicates kept
{
  const matched = { 0: "a", 1: "b", 3: "d", 4: "a" }, meta = { 0: { n: "a" }, 1: { n: "b" }, 3: { n: "d" }, 4: { n: "a2" } };
  const r1 = r.radioShiftInsert(matched, meta, 5, 1, [{ uri: "x", meta: { n: "x" } }, { uri: "y", meta: { n: "y" } }]);
  assert.deepEqual(r1.matched, { 0: "a", 1: "b", 2: "x", 3: "y", 5: "d", 6: "a" });
  assert.equal(r1.count, 7);
  assert.equal(r1.meta[2].n, "x"); assert.equal(r1.meta[6].n, "a2"); assert.equal(r1.meta[4], undefined);  // the gap at 2 moved to 4
  assert.deepEqual(matched, { 0: "a", 1: "b", 3: "d", 4: "a" }, "inputs untouched");
  const r2 = r.radioShiftInsert({ 0: "a" }, { 0: {} }, 1, 0, [{ uri: "x", meta: {} }]);  // playing the last song: appended
  assert.deepEqual(r2.matched, { 0: "a", 1: "x" }); assert.equal(r2.count, 2);
}

// radioMoreOrder: Library plays yours first, Discover new ones first, Mix alternates; each name once (by radioNameKey)
{
  const played = [{ track: "karma police", plays: 40 }, { track: "airbag", plays: 12 }];
  const top = ["Creep", "Karma Police", "No Surprises"];
  const names = l => l.map(c => c.track + (c.fromPast ? "*" : ""));
  assert.deepEqual(names(r.radioMoreOrder(played, top, "library")), ["karma police*", "airbag*", "Creep", "No Surprises"]);
  assert.deepEqual(names(r.radioMoreOrder(played, top, "discover")), ["Creep", "No Surprises", "karma police*", "airbag*"]);
  assert.deepEqual(names(r.radioMoreOrder(played, top, "mix")), ["karma police*", "Creep", "airbag*", "No Surprises"]);
  assert.deepEqual(names(r.radioMoreOrder([], top, "library")), ["Creep", "Karma Police", "No Surprises"], "nothing played: top songs");
  assert.deepEqual(names(r.radioMoreOrder(played, [], "discover")), ["karma police*", "airbag*"], "no top songs: yours");
  assert.deepEqual(r.radioMoreOrder([], [], "mix"), []);
  assert.deepEqual(names(r.radioMoreOrder([], ["Song", "Song - 2011 Remaster"], "library")), ["Song"], "a remaster is the same song");
}

// More from <artist>: its own chip text and look, ahead of the Discover reason or the year
{
  const m = { more: "Radiohead", source: "Similar to Blur", fromPast: true, year: 2009, name: "Creep", artist: "Radiohead" };
  assert.equal(r.radioChipText(m), "More from Radiohead");
  assert.deepEqual(r.radioChipKind(m), { cls: "past", icon: "ph ph-user-sound" });
  assert.deepEqual(r.radioChipKind({ source: "Last.fm pick" }), { cls: "", icon: "ph-fill ph-sparkle" });
  assert.deepEqual(r.radioChipKind({ fromPast: true, year: 2009 }), { cls: "past", icon: "ph ph-clock" });
  assert.match(r.radioQueueRowHtml(3, m, s => s), /radio-chip past"><i class="ph ph-user-sound"[^>]*><\/i><span>More from Radiohead/);
}

console.log("radio helpers: ok");
