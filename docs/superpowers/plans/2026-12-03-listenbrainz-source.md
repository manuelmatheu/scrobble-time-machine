# ListenBrainz as the History Source: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace every Last.fm API call with ListenBrainz (history, counts, years, play counts, similar artists), keeping the keyless Last.fm station for Discover behind an optional Last.fm username, and ship it as v2.14.

**Architecture:** A new `js/listenbrainz.js` holds every ListenBrainz request and turns responses into plain objects. `js/radio.js` swaps position sampling for time sampling (`radioWeights` + `radioPickTime`) and reads play counts from per-session maps built from ListenBrainz stats. The queue, fills, seams, sessions and playback code are untouched. `js/lastfm.js` shrinks to the station.

**Tech Stack:** Plain browser JS loaded as globals (no modules, no build), Node test scripts in `tests/` (`node tests/<name>.test.js` prints `<name>: ok`).

**Spec:** `docs/superpowers/specs/2026-12-03-listenbrainz-source-design.md` (approved 2026-12-03). Read it first: part 2 lists the verified ListenBrainz endpoints and response shapes.

## Global Constraints

- No Last.fm API (`ws.audioscrobbler.com`) call remains anywhere; `LASTFM_API_KEY` is deleted. `/api/lfm-station` stays.
- ListenBrainz base URLs: `https://api.listenbrainz.org/1` and `https://labs.api.listenbrainz.org`. No token, no `Authorization` header, never call `/1/metadata/lookup/` or `/1/explore/lb-radio` (they need a token).
- Similar-artists algorithm string, verbatim: `session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30`.
- Storage keys: `lb_username` (new, required), `lastfm_username` (kept, now optional, station only).
- Copy, verbatim:
  - unknown user: `No ListenBrainz user called NAME. Check the name, or create an account at listenbrainz.org.`
  - empty history: `Your ListenBrainz history is empty. If you just started an import from Last.fm, it can take a few hours.`
  - unreachable: `ListenBrainz is not answering. Try again in a moment.`
  - stats not ready (Discover, once): `Your ListenBrainz stats aren't ready yet, so Discover can't skip songs you know.`
  - Discover without a Last.fm username (once): `Add your Last.fm username for Last.fm's picks.`
  - home meta: `NAME · N listens`; no username: `Enter your ListenBrainz username to start.`
- Toast rules from CLAUDE.md hold: `showStatus(msg, "error"|"warn")` only for failures and things to act on.
- Comments ASCII only in HTML (CLAUDE.md quirk 2). Colors only as tokens in CSS (`tests/design-system.test.js`).
- Version v2.14: version-history comment and footer link in `index.html`, `changelog.html`, `ROADMAP.md`.
- Work on branch `claude/listenbrainz-source`; commit after each task; run all tests before each commit: `for t in tests/*.test.js; do node $t || exit 1; done`.

## Review Focus

1. **Stats computed before the import finished** (the owner's case this week): `listening-activity` only knows recent years while `listen-count` is large. Expected: picks still span the whole history. Rule (Task 3): if the year counts add up to less than half of `lbListenCount`, use the oldest..latest span instead. Test in Task 3.
2. **A random time inside a year but before its first listen, or after a long silence**: expected, the pick is still inside the year (retry with `minTs`), never a song from the year before. Test in Task 3.
3. **Rate limit mid-fill** (429 with `X-RateLimit-Reset-In`): expected, the fill waits and goes on; no "No more new tracks", no error toast loop. Tests in Task 1 (cooldown set) and Task 3 (fill survives).
4. **Name differences between sources** ("The Beatles" vs "the beatles ", "Song - 2011 Remaster"): expected, a song played often is still recognised as played. Test in Task 5 (`radioNameKey`).
5. **Usernames with spaces, capitals or non-ASCII**: expected, requests encode the name and caches key it lowercased. Test in Task 1 (URL encoding).

---

### Task 1: ListenBrainz module

**Files:**
- Create: `js/listenbrainz.js`
- Create: `tests/listenbrainz.test.js`
- Modify: `js/config.js` (constants; leave `LASTFM_API_KEY` until Task 7)
- Modify: `index.html` (script tag `js/listenbrainz.js` after `js/lastfm.js`), `sw.js` (add `js/listenbrainz.js` to `SHELL`)

**Interfaces:**
- Produces (globals; also `module.exports` at the bottom, like `radio.js`):
  - `Listen` = `{ artist: string, track: string, album: string, uts: number, spotifyId: string|null }`
  - `lbNormalizeListens(raw: object[]) -> Listen[]` (pure) newest first as given; drops entries without artist, track or `listened_at`; drops exact duplicates (same artist, track, uts); `spotifyId` from `additional_info.spotify_id` or the last path segment of an `origin_url` / `spotify_id` starting `https://open.spotify.com/track/` (strip any `?query`).
  - `lbFetch(url: string) -> Promise<object|null>`: `null` on 204; throws `Error` with `.status` on non-OK (404 message `"no such user"`, 429 message `"ListenBrainz rate limit"`, else `"ListenBrainz error"`); network failure throws `.status = 0`. After every response, if `X-RateLimit-Remaining` is `"0"` or status is 429, sets `lbBlockedUntil = Date.now() + 1000 * X-RateLimit-Reset-In` (default 10). Before a request, waits out `lbBlockedFor()` with `lbSleep(ms)` when it is at most `LB_MAX_WAIT_MS`.
  - `lbBlockedFor() -> ms`, `lbSleep(ms) -> Promise` (setTimeout; tests replace it).
  - `lbListens(user, { maxTs?, minTs?, count }) -> Promise<{ listens: Listen[], oldest: number, latest: number }>` (`oldest_listen_ts` / `latest_listen_ts`).
  - `lbListenCount(user) -> Promise<number>`
  - `YearCount` = `{ year: number, from: number, to: number, count: number }`
  - `lbYearCounts(user) -> Promise<YearCount[] | null>` from `listening-activity?range=all_time`, only rows with `listen_count > 0`, `year = parseInt(time_range)`; `null` on 204.
  - `lbTopArtists(user, range, count, offset) -> Promise<{ artists: { name, mbid, plays }[], total: number } | null>`
  - `lbTopRecordings(user, range, count, offset) -> Promise<{ recordings: { artist, track, plays }[], total: number } | null>`
  - `lbSimilarArtists(mbid) -> Promise<{ name, mbid }[]>` (labs, order kept)
  - `lbArtistTopRecordings(mbid) -> Promise<string[]>` (`recording_name`, order kept)
- Config constants (`js/config.js`): `LB_API = "https://api.listenbrainz.org/1"`, `LB_LABS_API = "https://labs.api.listenbrainz.org"`, `LB_SIMILAR_ALGO` (string above), `LB_MAX_WAIT_MS = 10000`, `LB_SONG_WINDOW = 25`, `LB_VET_ARTIST_PAGES = 3`, `LB_VET_RECORDING_PAGES = 3`.

- [ ] **Step 1: Write the failing tests** in `tests/listenbrainz.test.js` (load `config.js` then `listenbrainz.js` with `vm.runInThisContext`, as `tests/radio-engine.test.js` does; stub `global.fetch` returning `{ ok, status, headers: { get }, json }`):
  - `lbNormalizeListens`: an entry with `origin_url: "https://open.spotify.com/track/5iHGwGiLwmicVeum5dKryB"` gives `spotifyId === "5iHGwGiLwmicVeum5dKryB"`; one with neither gives `null`; two identical entries (same artist, track, `listened_at`) give one; an entry with no `track_name` is dropped; `album` is `release_name` or `""`.
  - `lbListens("Some User", { maxTs: 1500000000, count: 25 })` requests exactly `https://api.listenbrainz.org/1/user/Some%20User/listens?count=25&max_ts=1500000000` and returns `oldest`/`latest` from the payload.
  - `lbYearCounts`: a 204 gives `null`; rows `{time_range:"2009", listen_count:0}` and `{time_range:"2010", listen_count:5, from_ts:1, to_ts:2}` give `[{ year: 2010, from: 1, to: 2, count: 5 }]`.
  - `lbFetch`: a 404 throws with `.status === 404`; a 429 with `X-RateLimit-Reset-In: 4` throws `"ListenBrainz rate limit"` and `lbBlockedFor()` is between 3000 and 4000; the next `lbFetch` calls `lbSleep` once with that wait before fetching.
  - `lbSimilarArtists("x")` requests `https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=x&algorithm=` + `LB_SIMILAR_ALGO` and maps `name` / `artist_mbid`.
  - Ends with `console.log("listenbrainz: ok")`.

- [ ] **Step 2: Run** `node tests/listenbrainz.test.js`. Expected: FAIL (`lbNormalizeListens is not defined`, or file missing).

- [ ] **Step 3: Implement `js/listenbrainz.js`** with the interfaces above, plus the constants in `config.js`, the script tag and the `SHELL` entry.

- [ ] **Step 4: Run** `node tests/listenbrainz.test.js`. Expected: `listenbrainz: ok`. Run all tests: all `ok`.

- [ ] **Step 5: Commit** `git add js/listenbrainz.js tests/listenbrainz.test.js js/config.js index.html sw.js && git commit -m "ListenBrainz module: listens, counts, stats, similar artists"`

---

### Task 2: Time sampling helpers (pure)

**Files:**
- Modify: `js/radio.js` (helpers near the top; `module.exports` list)
- Test: `tests/radio-helpers.test.js`

**Interfaces:**
- Consumes: `Listen` (Task 1).
- Produces:
  - `Weight` = `{ from: number, to: number, count: number }` (unix s, inclusive).
  - `radioWeightsFor(years: YearCount[]|null, year: number|null, span: { oldest: number, latest: number }) -> Weight[]`: every row clipped to `[span.oldest, span.latest]`, rows emptied by the clip dropped; `year` set keeps only that year's row. `years` null (stats not ready): one row `{ from: span.oldest, to: span.latest, count: 1 }`, or for a year `radioYearRange(year)` clipped to the span; `[]` when the clip leaves nothing.
  - `radioPickTime(weights: Weight[], rand = Math.random) -> number`: the first `rand()` picks a row with probability `count / sum`, the second picks a whole second uniformly in `[from, to]`.
  - `radioPickFromListens(listens: Listen[], range: {from,to}|null, rand = Math.random) -> { artist, track, album, page: null, year, spotifyId } | null`: one random listen among those inside `range` (all when `range` is null); `year` from `uts`.
  - `radioMomentFromTracks(list: Listen[], at: number, gapS, max)`: same rule and return shape as today, input now `Listen[]` (newest first). Replace the Last.fm field reads; keep the algorithm.
- Removes: `radioPickPage`, `radioScrobbleFromTracks` (and their tests).

- [ ] **Step 1: Write the failing tests** in `tests/radio-helpers.test.js` (replace the `radioPickPage` and `radioScrobbleFromTracks` blocks; convert the `radioMomentFromTracks` fixtures to `Listen` objects, same expectations):
  - `radioPickTime([{from:0,to:9,count:1},{from:100,to:109,count:3}], seq(0.2, 0))` is `0`; with `seq(0.3, 0.999)` it is `109` (seq = a rand returning the given values in turn).
  - Over 4000 draws with `Math.random`, the share landing in the second row is between 0.70 and 0.80.
  - `radioWeightsFor([{year:2010,from:100,to:199,count:5},{year:2011,from:200,to:299,count:7}], null, {oldest:150, latest:250})` deep-equals `[{from:150,to:199,count:5},{from:200,to:250,count:7}]`; with `year = 2011` only the second row; with `years = null, year = null` `[{from:150,to:250,count:1}]`.
  - `radioPickFromListens` with listens at uts in 2013 and 2014 and `range = radioYearRange(2014)` returns the 2014 one for any rand; with no listen inside returns `null`; carries `spotifyId` and `page === null`.

- [ ] **Step 2: Run** `node tests/radio-helpers.test.js`. Expected: FAIL (`radioPickTime is not a function`).

- [ ] **Step 3: Implement** the helpers in `js/radio.js`, remove the two old ones, update `module.exports`.

- [ ] **Step 4: Run** `node tests/radio-helpers.test.js`. Expected: `radio-helpers: ok`. (`radio-engine` breaks until Task 3; that is expected inside this task only. Do not commit a red `radio-helpers`.)

- [ ] **Step 5: Commit** `git commit -am "Time sampling helpers for ListenBrainz"`

---

### Task 3: Library, Mix's past half, home card and year picker on ListenBrainz

**Files:**
- Modify: `js/radio.js` (`radioCollectBatch`, `momentCollectBatch`, `startRadio` library branch, `refreshHomeMeta`, `refreshLibraryYears`, `radioFillYears`, state vars)
- Modify: `js/config.js` (state: `radioTotal` -> `radioWeights`; `homeTotalCache` -> `libraryStatsCache`)
- Test: `tests/radio-engine.test.js`

**Interfaces:**
- Consumes: Task 1 `lbListens`, `lbListenCount`, `lbYearCounts`, `lbBlockedFor`; Task 2 helpers.
- Produces:
  - `radioWeights: Weight[]` (replaces `radioTotal`).
  - `radioLibraryStats(user) -> Promise<{ years: YearCount[]|null, span: {oldest, latest}, total: number }>`, cached in `libraryStatsCache = { user (lowercased), stats, at }` for `HOME_TOTAL_FRESH_MS`. Runs `lbListens(user,{count:1})` (span), `lbListenCount`, `lbYearCounts` in parallel. **If the year counts sum to less than half of `total`, `years` is set to `null`** (Review Focus 1). Throws `Error(<unknown-user copy>)` on a 404 and `Error(<unreachable copy>)` on any other failure, so `startRadio`'s existing error toast shows the right words.
  - `radioCollectBatch(user)`: `RADIO_CONCURRENCY` parallel reads: `t = radioPickTime(radioWeights)`, `lbListens(user, { maxTs: t, count: LB_SONG_WINDOW })`, `radioPickFromListens(listens, radioRange)`; if `null`, one retry with `{ minTs: t }`. Same `{ picks, failed, total }` contract as today.
  - `momentCollectBatch(user)`: `lbListens` with `{ maxTs: t, count: MOMENT_FETCH }` and `{ minTs: t, count: MOMENT_FETCH / 2 }` in parallel, merged newest first and deduped by `uts|artist|track`, `at` = index of the listen whose `uts` is nearest `t`; rest as today (moment object, `page: null`). Either read failing counts as a failure only when both fail.
  - `startRadio` (Library and Mix): `stats = await radioLibraryStats(user)`; `stats.total === 0` -> throw the empty-history copy; `radioWeights = radioWeightsFor(stats.years, radioActiveYear, stats.span)`; empty weights for a year -> today's `"No scrobbles in YEAR. Pick another year."` reworded to `"No listens in YEAR. Pick another year."`.
  - `refreshHomeMeta`: `NAME · N listens` from `radioLibraryStats`; total 0 -> the empty-history copy in `#homeMeta`; 404 -> the unknown-user copy; other failure -> unreachable copy.
  - `refreshLibraryYears`: `first` = smallest `year` in `stats.years`, else the year of `stats.span.oldest`. `fetchEarliestYear` is no longer called.

- [ ] **Step 1: Update the engine test's stubs and write the failing cases** in `tests/radio-engine.test.js`:
  - Helper `listen(n, uts = 1500000000)` returning `{ listens: [{ artist: "Artist", track: "Song " + n, album: "", uts, spotifyId: null }], oldest: 1, latest: 2e9 }`; replace every `getLastFmScrobbleAt = async (...) => song(...)` with `lbListens = async (...) => listen(...)` (19 places), and `radioTotal = 1000` in `reset()` with `radioWeights = [{ from: 1400000000, to: 1600000000, count: 1000 }]`. Case 1 asserts `meta0.page === null` instead of the 1..1000 range.
  - Case 12b4: stub `radioLibraryStats` via `libraryStatsCache = { user: 'tester', stats: { years: null, span: { oldest: 1400000000, latest: 1600000000 }, total: 4321 }, at: Date.now() }`; assert the cached stats are reused (no `lbListenCount` call) and `radioWeights.length === 1`; a stale cache calls `lbListenCount` again.
  - Case 12j (Moments): `lbListens` returns `Listen[]` pages; assert the two reads per moment (`count` 30 with `maxTs`, `count` 15 with `minTs`, same `t`), names in played order `m1, m2, m3`, moment ids and sizes as today.
  - Case 12k (one year): `radioRange = radioYearRange(2014)`; `lbListens` returns a 2013 listen for `maxTs` and a 2014 listen for `minTs`: the pick is the 2014 one (Review Focus 2), and every `maxTs`/`minTs` asked lies inside 2014.
  - New case 12l (Review Focus 1): `radioLibraryStats` with `lbYearCounts` -> one 2026 row of 100 and `lbListenCount` -> 50000 returns `years === null`.
  - New case 12m (Review Focus 3): `lbListens` throws `Object.assign(new Error("ListenBrainz rate limit"), { status: 429 })` twice then returns listens: `radioFill(2) === 2`, `radioExhausted === false`, no status matching `/No more new tracks/`.
  - New case 12n: `startRadio` with `radioLibraryStats` total 0 shows the empty-history copy as an error and does not open the radio view.

- [ ] **Step 2: Run** `node tests/radio-engine.test.js`. Expected: FAIL at the first new assertion.

- [ ] **Step 3: Implement** the interfaces above in `js/radio.js` / `js/config.js`.

- [ ] **Step 4: Run all tests.** Expected: every script prints `ok`.

- [ ] **Step 5: Commit** `git commit -am "Library, Moments, one year and the home card read ListenBrainz"`

---

### Task 4: Play listens that carry a Spotify ID without a search

**Files:**
- Modify: `js/spotify.js` (new `spotifyTrackById`), `js/radio.js` (`radioFill`, one line)
- Test: `tests/radio-engine.test.js`

**Interfaces:**
- Produces: `spotifyTrackById(token, id) -> Promise<object|null>`: `GET https://api.spotify.com/v1/tracks/{id}` through the same 401-refresh / 429-cooldown handling `runSpotifySearch()` uses; returns the track object (same fields `radioFill` reads from a search hit: `uri`, `name`, `artists`, `album.images`) or `null`. Stores the result in `searchCache` under the same key `spotifySearch` uses for `(artist, track)`.
- `radioFill`: `const hit = p.spotifyId ? await spotifyTrackById(token, p.spotifyId) : await spotifySearch(token, p.artist, p.track);` and when that ID lookup returns `null` without a cooldown, fall back to `spotifySearch`.

- [ ] **Step 1: Failing test** (new engine case 12o): a pick whose `lbListens` listen has `spotifyId: "abc"`; stub `spotifyTrackById` to record calls and return `{ uri: "spotify:track:abc", name: "Song 0", album: { images: [] } }` and `spotifySearch` to record calls. After `radioFill(1)`: `matchedUris[0] === "spotify:track:abc"`, one `spotifyTrackById` call, zero `spotifySearch` calls. A second pick whose ID lookup returns `null` falls back to one `spotifySearch` call.
- [ ] **Step 2: Run** `node tests/radio-engine.test.js`. Expected: FAIL (`spotifyTrackById` never called).
- [ ] **Step 3: Implement** `spotifyTrackById` and the `radioFill` branch.
- [ ] **Step 4: Run all tests.** Expected: all `ok`.
- [ ] **Step 5: Commit** `git commit -am "Listens recorded from Spotify play by their Spotify ID"`

---

### Task 5: Play counts from ListenBrainz stats (vetting and the info panel); bio removed

**Files:**
- Modify: `js/radio.js` (`radioArtistInfoP`, `radioTrackPlaysP`, `radioInfoFor`, the info panel renderer around `#radioBio`; remove `radioParseBio`, `radioArtistFromInfo`, `radioTrackPlaysFromInfo`)
- Modify: `index.html` (remove the `#radioBio` block and "Read more on Last.fm"), `css/style.css` (remove the now-unused `.radio-bio*` rules)
- Test: `tests/radio-helpers.test.js`, `tests/radio-engine.test.js`

**Interfaces:**
- Consumes: Task 1 `lbTopArtists`, `lbTopRecordings`.
- Produces:
  - `radioNameKey(s: string) -> string` (pure): lowercase, trim, collapse whitespace, strip a trailing ` - ...remaster...` / ` - ...version` / ` (...remaster...)` part, strip a leading `the `.
  - `radioPlayMaps(user) -> Promise<{ artists: Map<string,number>, tracks: Map<string,number>, artistsComplete: boolean, tracksComplete: boolean, ready: boolean }>`: all-time stats, up to `LB_VET_ARTIST_PAGES` / `LB_VET_RECORDING_PAGES` pages of 1000 (stop early when `total` is reached); keys `radioNameKey(artist)` and `radioNameKey(artist) + "||" + radioNameKey(track)`; `ready: false` when either stats call is 204. Cached per lowercased user in `radioPlayMapsCache` (a promise; a rejected one is not cached). Reset where `radioArtistCache` is reset today.
  - `radioArtistInfoP(user, artist) -> Promise<{ plays: number|null } | null>`: from the maps; `plays` = map value, else `0` when `artistsComplete`, else `null`. `null` (not an object) when the maps failed.
  - `radioTrackPlaysP(user, artist, track) -> Promise<number|null>`: map value, else `0` when `tracksComplete`, else `null`.
  - `radioInfoFor(idx) -> { artist, track, plays, trackPlays } | null` (no `bioText` / `bioUrl`). `discoverVerdict` and `discoverVet` keep their signatures.
  - The "stats not ready" note: `discoverVet`'s first call in a session with `ready === false` shows the stats-not-ready copy once with `showStatus(msg, "warn")` (flag `discoverWarnedStats`, reset with the session).

- [ ] **Step 1: Failing tests.** Helpers: `radioNameKey("The Beatles ")` = `radioNameKey("beatles")`; `radioNameKey("Song - 2011 Remaster")` = `radioNameKey("song")`; `radioNameKey("Hey  Jude")` = `"hey jude"`. Engine: rewrite cases 14-16 against stubbed `lbTopArtists` / `lbTopRecordings` (Arcade Fire 62 plays; "Ready To Start" 1, "Wake Up" 9; `total` equal to the rows given so both maps are complete): `radioInfoFor(0)` deep-equals `{ artist: "Arcade Fire", track: "Ready To Start", plays: 62, trackPlays: 1 }`; two `radioInfoFor` calls make one `lbTopArtists` call; a rejected stats call gives `plays: null, trackPlays: null` and is retried on the next call. An artist absent from a complete map gives `plays: 0`; absent from an incomplete map (`total` larger than the rows) gives `null`.
- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement**, remove the bio code, markup and CSS.
- [ ] **Step 4: Run all tests.** Expected: all `ok` (including `design-system`).
- [ ] **Step 5: Commit** `git commit -am "Play counts from ListenBrainz stats; the Last.fm bio is gone"`

---

### Task 6: Discover sources

**Files:**
- Modify: `js/radio.js` (`discoverLoadSeeds`, `discoverSimilarCandidates`, `discoverStationCandidates`, `discoverRefillPool`; remove `discoverParseSimilarArtists`, `discoverParseTopTracks` and their tests)
- Modify: `js/config.js` (state: `radioLastfmUser = ""`, `discoverWarnedNoLastfm = false`)
- Test: `tests/radio-engine.test.js`, `tests/radio-helpers.test.js`

**Interfaces:**
- Consumes: Task 1 `lbTopArtists`, `lbSimilarArtists`, `lbArtistTopRecordings`; Task 5 vetting.
- Produces:
  - `discoverLoadSeeds() -> Promise<{ name, mbid }[]>`: `lbTopArtists(radioUser, "month", 5, 0)`, then `"all_time"` when empty or `null`, then Spotify `/me/top/artists?limit=5&time_range=short_term` names resolved with `mbArtistMbid(name)` (keep today's 403 -> `discoverNeedsReconnect` handling). Seeds without an MBID are dropped.
  - `mbArtistMbid(name) -> Promise<string|null>`: `GET https://musicbrainz.org/ws/2/artist?query=artist:%22NAME%22&fmt=json&limit=1` -> `artists[0].id`. **Step 0 below decides whether this exists.**
  - `discoverSimilarCandidates()`: per seed, `lbSimilarArtists(seed.mbid)` first 15 (cache `discoverSimilarCache[seed.mbid]`), per similar artist `lbArtistTopRecordings(mbid)` first 10 (cache `discoverTopCache[mbid]`); candidate `{ artist, track, source: "Similar to " + seed.name }`. Failures not cached, as today.
  - `discoverStationCandidates(user)`: uses `radioLastfmUser`; when it is empty returns `[]` (not a failure) and shows the no-Last.fm copy once (`showStatus(msg, "warn")`, flag `discoverWarnedNoLastfm`).
  - `discoverRefillPool`: `failed` is true when the similar source rejected or was empty **and** (the station rejected **or** there is no Last.fm username).

- [ ] **Step 0: Check MusicBrainz CORS.** Run `curl -s -D - -o /dev/null -H "Origin: https://stm-lastfm.vercel.app" "https://musicbrainz.org/ws/2/artist?query=artist:%22Radiohead%22&fmt=json&limit=1" | grep -i access-control-allow-origin`. Expected: `Access-Control-Allow-Origin: *`. If it is missing, drop `mbArtistMbid` and the Spotify fallback (seeds come from ListenBrainz only) and note it in the commit message.
- [ ] **Step 1: Failing tests.** Rewrite 12c-12f and 12h-12i stubs: `lbTopArtists` -> `{ artists: [{ name: "Seed Band", mbid: "seed" }], total: 1 }`; `lbSimilarArtists` -> `[{ name: "Sim One", mbid: "sim1" }]`; `lbArtistTopRecordings` -> `["Deep Cut"]`; vetting via the Task 5 stats stubs (Newcomer absent, Regular 40 plays, Played 9 plays with "Heard" in the recordings). Same expectations as today (`dAdded === 3`, sources, kinds, `artistPlays === 40`). New: with `radioLastfmUser = ""` the station stub is never called, Discover still fills from the similar source, and the no-Last.fm copy shows once over two fills. 12d becomes: `lbTopArtists` returns `null` twice and Spotify top artists 403 -> `discoverNeedsReconnect === true` and the station still plays.
- [ ] **Step 2: Run** `node tests/radio-engine.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all tests.** Expected: all `ok`.
- [ ] **Step 5: Commit** `git commit -am "Discover: ListenBrainz similar artists; the Last.fm station needs a Last.fm username"`

---

### Task 7: Usernames, landing, setup check; Last.fm API removed

**Files:**
- Modify: `index.html` (landing step 1, optional Last.fm field, home card inputs, eyebrow, footer), `js/app.js` (restore and save both names), `js/ui.js` (`landingSync`, Discover/Mix showing the Last.fm field), `js/spotify.js` (lines ~46-79: the round-trip copy carries both names), `js/config.js` (`stmSetupNeeded`, delete `LASTFM_API_KEY`), `js/lastfm.js` (only `getLastFmStation` remains), `js/radio.js` (`startRadio` sets `radioLastfmUser`)
- Test: `tests/auth.test.js`

**Interfaces:**
- Produces:
  - `stmInitialUsers(get: (key) => string|null) -> { lb: string, lastfm: string }` (pure, in `js/ui.js`): `lb` = `lb_username`, else `lastfm_username` (prefill only; not written back), `lastfm` = `lastfm_username` or `""`.
  - `stmSetupNeeded(host, clientId = SPOTIFY_CLIENT_ID)`: the Last.fm key parameter and check are removed; the rest unchanged.
  - DOM: `#landingUser` and `#usernameInput` are the ListenBrainz username (labels "Your ListenBrainz username", placeholder "ListenBrainz username", help "Free. Import your Last.fm history once at listenbrainz.org; we only read your public listens." with a link to the README section `#set-up-listenbrainz`). New `#landingLastfm` (optional, label "Last.fm username (optional, for Discover's Last.fm picks)") and `#lastfmInput` on the home card, shown only while Discover or Mix is selected; the two mirror each other like `#landingUser` / `#usernameInput`. Saving writes `lb_username` / `lastfm_username` to `localStorage` and `sessionStorage`.
  - `landingState` keeps its signature; the ListenBrainz username alone unlocks Connect Spotify.
  - Eyebrow `ListenBrainz &middot; Spotify`; footer `Powered by <a href="https://listenbrainz.org">ListenBrainz</a>` plus `and Last.fm's station` when shown. Layout within `DESIGN.md` (builder's call).

- [ ] **Step 1: Failing tests** in `tests/auth.test.js`: replace the `stmSetupNeeded` cases that pass a Last.fm key with two-argument calls (same expectations, drop the `YOUR_LASTFM_API_KEY` case); `stmInitialUsers(k => ({ lastfm_username: "manu" })[k] || null)` deep-equals `{ lb: "manu", lastfm: "manu" }`; with `lb_username: "lbname"` too, `lb === "lbname"`; with nothing, both `""`.
- [ ] **Step 2: Run** `node tests/auth.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces and markup; delete `LASTFM_API_KEY`; shrink `js/lastfm.js`.
- [ ] **Step 4: Verify.** Run all tests (all `ok`), then `grep -rn "audioscrobbler\|LASTFM_API_KEY" js api index.html` prints nothing. Serve locally (`npx serve -l 3000`, open `http://127.0.0.1:3000/`): the landing shows the ListenBrainz step, Connect Spotify unlocks with only that name, a stored `lastfm_username` pre-fills it.
- [ ] **Step 5: Commit** `git commit -am "ListenBrainz username on the landing; Last.fm username optional; no Last.fm API key"`

---

### Task 8: Docs and the v2.14 release

**Files:**
- Modify: `README.md` (Getting started gains `## Set up ListenBrainz`: account at listenbrainz.org, untick "Hide recent listening information" at last.fm/settings/privacy, import from Last.fm at listenbrainz.org/settings/import with start date 01/01/1971, the import is queued and can take hours, don't also connect Spotify in ListenBrainz while the Last.fm sync keeps running; Self-hosting loses the Last.fm key)
- Modify: `CLAUDE.md` (overview, Development test list adds `listenbrainz`, keys paragraph, Radio summary: Library sampling by time, Discover sources, play counts; current version v2.14), `docs/architecture.md` (radio and Discover sections), `DESIGN.md` (landing step, info panel without bio), `ROADMAP.md` (v2.14 entry), `changelog.html` (headline "Your history now comes from ListenBrainz", why, what to do), `index.html` (version-history comment line and footer link text v2.14), `sw.js` (`CACHE = "stm-shell-v5"`)

- [ ] **Step 1:** Write the docs and the release entries above.
- [ ] **Step 2: Verify.** Run all tests: all `ok` (`no-page-numbers`, `headers`, `design-system` included). `grep -rn "Last.fm API\|getrecenttracks\|userplaycount" README.md CLAUDE.md docs/architecture.md` lists only historical mentions (changelog/roadmap past entries).
- [ ] **Step 3: Manual check on the Vercel preview** (point stm-preview at the branch) with the owner's ListenBrainz account once its import shows listens: Library Songs and Moments, every year and one year; Next moment; Save this moment; Discover with and without a Last.fm username; Mix; the info panel's play counts; an unknown username and the empty-history message (a fresh test account).
- [ ] **Step 4: Commit** `git commit -am "v2.14: your history now comes from ListenBrainz"`
