# ListenBrainz as the history source: Design Spec

Date: 2026-12-03
Status: written from the conversation, pending the owner's review

## 1. Intent

**Outcome.** Scrobble Time Machine works again for every visitor without anyone paying Last.fm. The listening history comes from ListenBrainz (free, open, readable without a key). Library (Songs and Moments, every year or one year), Mix, Discover, the home card count, the year picker and the play counts in the info panel all work as before.

**Why.** Since 2026-12-01 a Last.fm API key only works for scrobbling unless its owner pays for Pro (official posts: support.last.fm/t/121030 and /t/121188). Every method the app calls (`user.getRecentTracks`, `artist.getInfo`, `track.getInfo`, `artist.getSimilar`, `artist.getTopTracks`) now returns HTTP 403, error 33 "Pro Required". The owner will not pay a subscription to read their own data.

**What would make this a failure even if it technically works.** Library stops feeling random across the whole history (stuck in one period, or the same few songs); Discover plays songs the user knows well; a visitor without ListenBrainz, or with an import still running, gets a generic error and no idea what to do.

**For whom.** The owner first (ListenBrainz user `manuelmatheu`, Last.fm history import in progress), then any visitor who brings their own Spotify app (v2.13).

## 2. What ListenBrainz offers (verified with live calls on 2026-12-03)

- **CORS open** (`Access-Control-Allow-Origin: *`) on `api.listenbrainz.org` and `labs.api.listenbrainz.org`: the browser calls them directly, no Vercel function.
- **Rate limit** 30 requests per window, reported in `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset-In` (seconds; exposed to the browser). The docs ask for a meaningful User-Agent; a browser cannot set one, which is fine.
- **No token needed** for: `/1/user/{u}/listens`, `/1/user/{u}/listen-count`, `/1/stats/user/{u}/*`, `/1/popularity/top-recordings-for-artist/{artist_mbid}`, labs `similar-artists`. **A token is required** (401) for `/1/metadata/lookup/` and `/1/explore/lb-radio`: this design does not use them.
- **Listens** `GET /1/user/{u}/listens?count=N&max_ts=T` returns the N listens just before T, newest first; `min_ts=T` returns the N listens just after T (still newest first within the batch). Not both at once. `count` max 1000. The payload also carries `oldest_listen_ts` and `latest_listen_ts`. Unknown user: 404. A listen: `listened_at` (unix s), `track_metadata.artist_name`, `.track_name`, `.release_name`, `.additional_info` (Spotify-recorded listens carry `origin_url` `https://open.spotify.com/track/<id>` and `spotify_artist_ids`), `.mbid_mapping` (`artist_mbids`, `recording_mbid`, when mapped). Imported data can contain exact duplicates (same track, same second).
- **Count** `GET /1/user/{u}/listen-count` -> `{payload:{count}}`.
- **Stats** (computed periodically, not live; `last_updated` in the payload; **HTTP 204 with no body when not computed yet**, e.g. a new account):
  - `listening-activity?range=all_time`: one row per year (`time_range` "2009", `from_ts`, `to_ts`, `listen_count`).
  - `artists?range=...&count=<=1000&offset=`: `artist_name`, `artist_mbid`, `listen_count`, plus `total_artist_count`.
  - `recordings?range=...&count=<=1000&offset=`: `track_name`, `artist_name`, `listen_count`, plus `total_recording_count`.
- **Similar artists** `GET https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=<mbid>&algorithm=session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30` -> `[{artist_mbid, name, score, ...}]`, best first.
- **An artist's top songs** `GET /1/popularity/top-recordings-for-artist/<mbid>` -> `[{recording_name, artist_name, recording_mbid, ...}]`, most played first.
- The ListenBrainz docs ask apps not to page through a user's whole history with the listens endpoint (they offer an export instead). Random single reads are fine.

The Last.fm web player's "recommended" station (`/api/lfm-station`, undocumented, no key) still works and stays.

## 3. Goals, non-goals, anti-goals

**Goals.**
1. Library Songs, Library Moments, every year and one year, and Mix read the history from ListenBrainz.
2. Random picks stay spread over the whole history (or the whole year), weighted by how much the user listened in each year.
3. Home card: total listens and the years for the picker come from ListenBrainz.
4. Discover keeps two sources: the Last.fm station (when a Last.fm username is given) and artists similar to the user's top artists (ListenBrainz similar artists plus their top songs).
5. Discover still drops songs the user already knows, and the info panel still shows "your plays" for the artist and the song, from ListenBrainz stats.
6. Listens that carry a Spotify track ID play without a Spotify search.
7. Clear guidance on the landing and in errors: no ListenBrainz account, unknown username, history still importing, stats not ready yet.

**Non-goals.**
- Keeping any Last.fm API call (no Pro key, no fallback to the old API). `LASTFM_API_KEY` goes.
- The artist bio (ListenBrainz has none). Its block in the info panel is removed. A Wikipedia bio could come later.
- Downloading the whole history into the browser (option 3 in Approaches).
- Writing to ListenBrainz (submitting listens, loves) and ListenBrainz user tokens.
- Importing history for the user: setup lives in the README guide.

**Anti-goals.** See "What would make this a failure" in part 1.

## 4. Approaches (the owner picked 1)

1. **Pick a random moment in time (picked).** A random timestamp, with years weighted by their listen counts, then the listen(s) just before it. Changes the fetch and parse layer, radio start, the home card, and Discover's sources; the queue, fills, seams, sessions and playback are untouched. Fits how ListenBrainz addresses listens (by time).
2. **Fake positions.** Translate "scrobble #N" into an estimated time so the position-based engine stays as is. Rejected: keeps a numbering that does not exist, rough estimates, every later change works around it.
3. **Local copy of the history.** Download everything once into IndexedDB; exact positions and counts. Rejected: a large first download (hundreds of thousands of listens), the export needs a token, ListenBrainz asks apps not to page through histories, and the copy goes stale.

**Picked: B, "ListenBrainz for history, Last.fm username optional for the station"** (the other option was ListenBrainz only, dropping the station).

## 5. Design

### 5.1 Usernames and storage
- **ListenBrainz username** (required): new key `lb_username` in `localStorage`, same handling as today's `lastfm_username` (also `sessionStorage` and the PKCE round-trip copy). On first load after the update, if `lb_username` is absent and `lastfm_username` exists, prefill the ListenBrainz field with it (not saved until the user starts or changes it; owner's call: many people use the same name).
- **Last.fm username** (optional): keeps `lastfm_username`; used only by the station (`/api/lfm-station`).
- **Landing step 1** becomes "Your ListenBrainz username" with help text ("Free. Import your Last.fm history once at listenbrainz.org; we only read your public listens.") and a link to the README's ListenBrainz section, plus a smaller optional field "Last.fm username (optional, for Discover's Last.fm picks)". Connect Spotify unlocks on the ListenBrainz username alone. The home card's username input becomes the ListenBrainz username; the Last.fm one sits in the Discover options (shown only when Discover or Mix is selected) — builder's call on exact placement, matching DESIGN.md.
- The username check happens on start (and on the home card count): 404 -> "No ListenBrainz user called X."

### 5.2 New module `js/listenbrainz.js` (replaces `js/lastfm.js`'s API calls)
Keeps `getLastFmStation()` (move it, or keep a slim `lastfm.js` with only the station). New functions, all `fetch` to `https://api.listenbrainz.org/1`:
- `lbListens(user, {maxTs|minTs, count})` -> normalized listens `[{artist, track, album, uts, spotifyId|null, artistMbid|null}]`, newest first, exact duplicates (same artist, track, uts) removed. `spotifyId` from `additional_info.spotify_id` or the last path part of an `open.spotify.com/track/` `origin_url`.
- `lbListenCount(user)`, `lbYearCounts(user)` (`listening-activity all_time` -> `[{year, from, to, count}]`, years with count > 0; `null` on 204), `lbTopArtists(user, range, count, offset)`, `lbTopRecordings(...)`, `lbSimilarArtists(mbid)` (labs), `lbArtistTopRecordings(mbid)`.
- Errors: 404 -> a "no such user" error; 429 or `X-RateLimit-Remaining` 0 -> a cooldown like Spotify's (`lbBlockedUntil` from `X-RateLimit-Reset-In`; while blocked, Library fills stop their batch and continue after it; message only if it lasts more than a few seconds); other failures -> "ListenBrainz is not answering. Try again in a moment."
- Request pacing: stay under 30 per window. `RADIO_CONCURRENCY` (4 today) is fine; Discover vetting must not add per-candidate ListenBrainz calls (see 5.5).

### 5.3 Library sampling (replaces positions)
- **Weights:** at radio start (and for the home card), `lbYearCounts(user)`. Every year: the whole list. One year: that year only. `radioTotal` (a count) is replaced by `radioWeights` (the year rows in use); the "No scrobbles in YEAR" check uses that year's count.
- **Fallback when stats are not ready (204):** use `oldest_listen_ts`..`latest_listen_ts` from a `count=1` listens call as one uniform window; for one year, the year's dates clipped to that window. Years for the picker in that case: from the oldest listen's year to now (as today's `fetchEarliestYear()`).
- **`radioPickTime(weights, rand)`** (pure, tested): pick a year with probability proportional to its count, then a uniform second inside it (clipped to oldest/latest listen and to now).
- **Songs:** each of the `RADIO_CONCURRENCY` reads is `lbListens(user, {maxTs: t, count: 25})`, then one listen chosen at random from the batch that lies inside the active range. Taking one of 25 instead of the single nearest spreads picks out of the listen just before a long silence. If the batch has nothing inside the range (t near the start of a year), retry once with `minTs: t`. The pick's `year` comes from its `uts`; `page` becomes `null` (no positions any more; check the hand-off note and `no-page-numbers` test still hold).
- **Moments:** two reads around t in parallel: `maxTs: t, count: MOMENT_FETCH` and `minTs: t, count: MOMENT_FETCH / 2`; merge (dedupe), then `radioMomentFromTracks` on the merged list with the index of the listen nearest t. The function keeps its rule (no silence over 2 hours, oldest first, at most 15) but takes normalized listens instead of Last.fm objects. Next moment and Save this moment are unchanged.
- **Mix** uses the same Library path, so it follows automatically.

### 5.4 Spotify IDs
A pick with a `spotifyId` skips `spotifySearch()` and becomes `spotify:track:<id>` directly (still recorded in `searchCache` under its artist/track key so later duplicates match). Picks without one (most imported Last.fm listens) search as today.

### 5.5 Discover
- **Station:** unchanged, only when a Last.fm username is set. Without one, Discover runs on the similar-artist source alone, and the Discover option says so once ("Add your Last.fm username for Last.fm's picks").
- **Seeds:** `lbTopArtists(user, "month", 5)` (artist name + MBID). If empty/204, `range=all_time`. If still empty, today's Spotify top artists (`user-top-read`) — those have no MBID, so they need one MusicBrainz lookup each (`https://musicbrainz.org/ws/2/artist?query=artist:"<name>"&fmt=json&limit=1`, CORS is believed open but unverified: builder checks; if it is not, drop this fallback and Discover needs ListenBrainz stats or the station).
- **Similar artists:** `lbSimilarArtists(seedMbid)`, top 15 names with MBIDs (cached per seed, failures not cached, as today). **Top songs:** `lbArtistTopRecordings(mbid)`, first 10 (cached per artist).
- **Vetting ("songs you have played are dropped"):** no per-candidate calls. At Discover start, load the user's all-time stats once per session: artists (up to `LB_VET_ARTIST_PAGES` pages of 1000, default 3) into a map name -> plays, and recordings (up to `LB_VET_RECORDING_PAGES`, default 3) into a map "artist||track" -> plays. Keys use `radioTrackKey`-style lowercasing plus light normalization (trim, collapse spaces, strip a trailing " - Remastered..." style suffix: builder's call on the exact rules, tested). Verdict:
  - track in the recordings map -> skip;
  - artist in the artists map -> "new-song" with its plays;
  - artist not in the map and the map is complete (`total_artist_count` <= loaded) -> "new-artist" (0 plays);
  - otherwise -> "unknown" (a rarely played artist or song can slip through; accepted).
  The saved-songs check (`discoverIsSaved`) stays.
- **Stats not ready (204):** vetting maps are empty -> every candidate is "unknown" (as today when Last.fm failed). Discover shows a quiet note once: "Your ListenBrainz stats aren't ready yet, so Discover can't skip songs you know."

### 5.6 Info panel
`radioArtistInfoP` / `radioTrackPlaysP` read the same all-time maps (loaded lazily for Library too, once per session; the maps are shared with Discover). Artist plays and song plays show as today when found; nothing when not. The bio block (`#radioBio`, "Read more on Last.fm") is removed, with its parser (`radioParseBio`) and CSS.

### 5.7 Messages
- Landing / home: no ListenBrainz username -> step 1 as above.
- 404 -> "No ListenBrainz user called X. Check the name, or create an account at listenbrainz.org."
- 0 listens -> "Your ListenBrainz history is empty. If you just started an import from Last.fm, it can take a few hours." Library and Mix can't start; Discover can.
- Rate limit / unreachable -> see 5.2.
- Any leftover Last.fm error 33 handling is not needed: no Last.fm API calls remain.

### 5.8 Everything else that mentions Last.fm
- `js/config.js`: drop `LASTFM_API_KEY`; add `LB_API`, `LB_LABS_API`, the similar-artists algorithm string, `LB_VET_*`. The `KEYS_HOSTS` / "Setup required" rule stays about the Spotify ID only.
- `index.html`: eyebrow "ListenBrainz · Spotify", footer "Powered by ListenBrainz" (keep a credit for Last.fm's station when used), script tag, version history comment.
- `js/spotify.js` (lines ~46-79): the username copy that survives the Spotify round trip (`sessionStorage` + `localStorage`, for the PWA) carries `lb_username` (and `lastfm_username` when set), and restores both.
- `js/handoff.js`: songs keep `page` (now always `null`) and `lfmArtist` / `lfmTrack` (the names used for play-count lookups; renaming them is optional), so a note written by an older window still reads during the deploy.
- `sw.js`: SHELL list gets `js/listenbrainz.js` (and loses `js/lastfm.js` if it goes); bump `CACHE`.
- README: Getting started gains "Set up ListenBrainz" (account, Last.fm import with start date 01/01/1971, the Last.fm privacy setting, don't also connect Spotify while the Last.fm sync keeps running, to avoid duplicates); Self-hosting loses the Last.fm key.
- CLAUDE.md, `docs/architecture.md`, `DESIGN.md` (landing step, info panel): updated to the new source.
- Version: **v2.14** (user-visible change): changelog headline "Your history now comes from ListenBrainz".

### 5.9 Tests
- `radio-helpers`: `radioPickTime` (weights respected over many draws with a seeded rand, one year stays inside, clipping), listen normalization (Spotify ID from `origin_url`, duplicates removed, missing fields), `radioMomentFromTracks` on normalized listens, the vetting verdict with complete and incomplete maps, name normalization.
- `radio-engine`: network stub switched from Last.fm to ListenBrainz shapes (listens, 204 stats fallback, 404, 429 cooldown), Songs and Moments fills, one year, Discover with and without a Last.fm username, a pick with a Spotify ID making no search request.
- `auth`: `landingState` with the ListenBrainz username step; the prefill from `lastfm_username`.
- `no-page-numbers`, `no-time-travel`, `design-system`, `contrast`, `motion`: still pass.
- Manual: the owner's account once the import lands (each station, Songs and Moments, every year and one year, Next moment, Save this moment, Discover with and without a Last.fm username).

## 6. Left to the builder
Exact landing and home layout of the two username fields (within DESIGN.md); whether `lastfm.js` shrinks to the station or merges into `listenbrainz.js`; name normalization details; constants' final values (25-listen window, vetting pages); how the "stats not ready" and "importing" notes look (toast vs inline, following the toast rules in CLAUDE.md).
