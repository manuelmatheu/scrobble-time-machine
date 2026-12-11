# Artist Bio from Wikipedia Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The radio view's artist panel shows a short Wikipedia bio and the artist photo again, on every station, whether or not ListenBrainz stats are ready.

**Architecture:** A new `js/wikipedia.js` turns an artist MBID into a bio: Wikidata search by P434, then Wikidata sitelinks, then the Wikipedia REST summary. `radio.js` finds the MBID, cheapest source first: the listen, the Discover pick, the stats, and last an exact-name MusicBrainz search. It caches one bio per artist and fills the panel part by part. The panel shows whenever it has counts, a bio or a photo.

**Tech Stack:** Vanilla JS globals (no modules, no build), dependency-free Node test scripts (`vm.runInThisContext` and `require` through the `module.exports` guard).

**Spec:** `docs/superpowers/specs/2026-12-11-artist-bio-design.md`

## Global Constraints

- Wikidata search: `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P434=<mbid>&srlimit=1&format=json&origin=*`
- Wikidata sitelinks: `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=<Q>&props=sitelinks&sitefilter=<lang>wiki|enwiki&format=json&origin=*` (only `enwiki` when lang is `en`)
- Summary: `https://<lang>.wikipedia.org/api/rest_v1/page/summary/<title>` (spaces to `_`, then `encodeURIComponent`)
- Wikipedia language: primary subtag of `navigator.language`, lowercased, must match `/^[a-z]{2,3}$/`, else `en`. Its article if the sitelink exists, else English.
- MusicBrainz name search is accepted only when the top hit's `radioNameKey(name)` equals the artist's and its `score` is 100. Searches keep the `mbLastAt` 1.1 s spacing.
- Not cached: a failed or busy lookup (any non-OK HTTP except a summary 404, or a network error); it is retried the next time the artist plays. Cached for the session: a definite "none".
- No toast, no placeholder text when there is no bio.
- Bio block: artist name (the article `title`), the extract clamped to 4 lines, link text exactly `Read more on Wikipedia`. Shown on every width. Text goes in through `textContent`, never `innerHTML`.
- Photo: wide desktop only (`min-width:1100px`), Spotify first. The Wikipedia thumbnail is used only when Spotify answered with no image, and then the photo links to the Wikipedia page.
- CSS: no new color tokens. The link uses `var(--text-tertiary)`, with hover `var(--lastfm-red-text)` (the footer link pattern). No text under 12px, and no hex or `rgba()` outside the token lines (`design-system` test).
- A new js file goes in `sw.js` SHELL, and `CACHE` goes from `stm-shell-v5` to `stm-shell-v6`. The script tag is in `index.html` after `listenbrainz.js`.
- No version bump: the change rides in v2.14 (changelog and `ROADMAP.md`).

## Review Focus

1. **Ambiguous or multi-artist names** ("Low", "Daft Punk feat. Pharrell Williams") with no MBID on the listen: no bio rather than the wrong one. Pinned in Task 2 (`radioExactMbid`).
2. **Stats not computed yet (204)**, the owner's case today: the panel still shows the bio and photo, with no counts. Pinned in Task 3.
3. **Fast skipping:** a bio or fallback photo that arrives for the previous track never paints over the current one. Pinned in Task 3.
4. **MusicBrainz or Wikidata busy (503/429)**: no bio now and no toast, and the next play of that artist asks again. Pinned in Tasks 1 and 3.
5. **Untrusted text and URLs from Wikipedia:** an extract with `<script>` shows as text, and a non-https or non-Wikipedia page URL drops the link. Pinned in Task 1 (`wikiSummaryFrom`) and Task 3 (textContent).

---

### Task 1: `js/wikipedia.js`, from MBID to bio

**Files:**
- Create: `js/wikipedia.js`
- Create: `tests/wikipedia.test.js`
- Modify: `index.html` (the script tag after `js/listenbrainz.js`, around line 324)
- Modify: `sw.js:4-6` (`CACHE` to `stm-shell-v6`; `"js/wikipedia.js"` after `"js/listenbrainz.js"` in SHELL)
- Modify: `CLAUDE.md` (Development test list: add a `wikipedia` line; "How the tests load code" (2): add `wikipedia` to the list)

**Interfaces:**
- Produces:
  - `wikiLang(): string`
  - `wikiQidFromSearch(d): string | null`: `d.query.search[0].title` when it matches `/^Q\d+$/`.
  - `wikiPickSitelink(d, qid, lang): { lang, title } | null`: `<lang>wiki` first, then `enwiki`.
  - `wikiSummaryFrom(d): { title, text, url, thumb } | null`: null when `d.type === "disambiguation"` or the extract is empty. `url` comes from `content_urls.desktop.page`, kept only if it matches `/^https:\/\/[a-z-]+\.wikipedia\.org\/[^"'<>\s]+$/`, else `""`. `thumb` comes from `thumbnail.source`, kept only if it matches `/^https:\/\/[^"'<>\s]+$/`, else `""`. `title` is `d.title`.
  - `wikiArtistBio(mbid, lang?): Promise<{ title, text, url, thumb } | null>`: resolves null for a definite none (bad MBID format, no item, no sitelink, summary 404, disambiguation); throws on any other non-OK answer or a network error. `lang` defaults to `wikiLang()`.
  - All of these except `wikiArtistBio` go in a `module.exports` guard at the bottom of the file.

- [ ] **Step 1: Write the failing test** `tests/wikipedia.test.js`, in the `listenbrainz.test.js` style: stub `global.window`, load `config.js` and `wikipedia.js` with `vm.runInThisContext`, and use a queued `fetch` stub that records URLs. Assertions:

```js
// wikiLang
global.navigator = { language: "es-AR" }; assert.equal(wikiLang(), "es");
global.navigator = { language: "" };      assert.equal(wikiLang(), "en");
delete global.navigator;                   assert.equal(wikiLang(), "en");
// wikiQidFromSearch
assert.equal(wikiQidFromSearch({ query: { search: [{ title: "Q44190" }] } }), "Q44190");
assert.equal(wikiQidFromSearch({ query: { search: [] } }), null);
assert.equal(wikiQidFromSearch({ query: { search: [{ title: "Property:P434" }] } }), null);
// wikiPickSitelink: browser language first, else English, else none
const SL = { entities: { Q1: { sitelinks: { enwiki: { title: "Low (band)" }, eswiki: { title: "Low (banda)" } } } } };
assert.deepEqual(wikiPickSitelink(SL, "Q1", "es"), { lang: "es", title: "Low (banda)" });
assert.deepEqual(wikiPickSitelink(SL, "Q1", "fr"), { lang: "en", title: "Low (band)" });
assert.equal(wikiPickSitelink({ entities: { Q1: { sitelinks: {} } } }, "Q1", "en"), null);
// wikiSummaryFrom
const S = { type: "standard", title: "Radiohead", extract: "Radiohead are an English rock band.", thumbnail: { source: "https://upload.wikimedia.org/x.jpg" }, content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Radiohead" } } };
assert.deepEqual(wikiSummaryFrom(S), { title: "Radiohead", text: "Radiohead are an English rock band.", url: "https://en.wikipedia.org/wiki/Radiohead", thumb: "https://upload.wikimedia.org/x.jpg" });
assert.equal(wikiSummaryFrom({ ...S, type: "disambiguation" }), null);
assert.equal(wikiSummaryFrom({ ...S, extract: "" }), null);
assert.equal(wikiSummaryFrom({ ...S, thumbnail: undefined }).thumb, "");
assert.equal(wikiSummaryFrom({ ...S, content_urls: { desktop: { page: "javascript:alert(1)" } } }).url, "");
assert.equal(wikiSummaryFrom({ ...S, content_urls: { desktop: { page: "https://evil.example/wiki/x" } } }).url, "");
assert.equal(wikiSummaryFrom({ ...S, extract: "<script>x</script>" }).text, "<script>x</script>");  // kept as text; the UI uses textContent
// wikiArtistBio: the three exact URLs, in order
const MB = "a74b1b7f-71a5-4011-9441-d0b5e4122711";
answers.push({ status: 200, body: { query: { search: [{ title: "Q44190" }] } } },
             { status: 200, body: { entities: { Q44190: { sitelinks: { enwiki: { title: "Radio head" } } } } } },
             { status: 200, body: S });
assert.equal((await wikiArtistBio(MB, "es")).title, "Radiohead");
assert.equal(asked[0], "https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement%3AP434%3D" + MB + "&srlimit=1&format=json&origin=*");
assert.equal(asked[1], "https://www.wikidata.org/w/api.php?action=wbgetentities&ids=Q44190&props=sitelinks&sitefilter=eswiki%7Cenwiki&format=json&origin=*");
assert.equal(asked[2], "https://en.wikipedia.org/api/rest_v1/page/summary/Radio_head");
// definite none: resolves null, and stops early
reset(); answers.push({ status: 200, body: { query: { search: [] } } });
assert.equal(await wikiArtistBio(MB, "en"), null); assert.equal(asked.length, 1);
reset(); assert.equal(await wikiArtistBio("not-an-mbid", "en"), null); assert.equal(asked.length, 0);
reset(); answers.push({ status: 200, body: { query: { search: [{ title: "Q1" }] } } }, { status: 200, body: SL }, { status: 404, body: {} });
assert.equal(await wikiArtistBio(MB, "en"), null);
// busy or failing: throws (the caller does not cache it)
reset(); answers.push({ status: 503, body: {} });
await assert.rejects(wikiArtistBio(MB, "en"));
reset(); answers.push({ status: 200, body: { query: { search: [{ title: "Q1" }] } } }, { status: 429, body: {} });
await assert.rejects(wikiArtistBio(MB, "en"));
console.log("wikipedia: ok");
```

(The exact query strings in `asked[0]` and `asked[1]` assume `URLSearchParams` encoding. If the implementation builds the strings by hand, adjust the expected strings so they match what was actually sent; the parameters and their order stay as listed.)

- [ ] **Step 2: Run it and confirm it fails**

Run: `node tests/wikipedia.test.js`
Expected: FAIL (ENOENT on `js/wikipedia.js`, or `wikiLang is not defined`)

- [ ] **Step 3: Implement the five functions in `js/wikipedia.js`**, as in Interfaces. Use a plain `fetch` (CORS is open, so no `lbFetch`). Validate the MBID with `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i` before any request. Open the file with a short ASCII comment saying what it does and why: Last.fm's bio needs Pro, and Wikidata links the MBID to the article.

- [ ] **Step 4: Add the script tag and the `sw.js` entry, and bump `CACHE`**, as in Files. Also add the `wikipedia` line to the CLAUDE.md test list: `` `wikipedia`: `js/wikipedia.js` with `fetch` stubbed (language pick, Wikidata search and sitelinks, summary parsing and unsafe URLs, none vs. busy). ``

- [ ] **Step 5: Run every test and confirm they pass**

Run: `for t in tests/*.test.js; do node $t || exit 1; done`
Expected: every script prints `<name>: ok`, including `wikipedia: ok`.

- [ ] **Step 6: Commit**

```bash
git add js/wikipedia.js tests/wikipedia.test.js index.html sw.js CLAUDE.md
git commit -m "Wikipedia module: an artist's bio from its MusicBrainz id"
```

---

### Task 2: carry the artist MBID from every source

**Files:**
- Modify: `js/listenbrainz.js`: `lbNormalizeListens()` (lines 39-53); `mbArtistMbid()` (lines 108-119), split.
- Modify: `js/radio.js`:
  - `radioPickFromListens()` (line 43);
  - `radioMomentFromTracks()` (lines 100, 110);
  - the moment picks map (line 300);
  - the similar-artist candidates (line 393);
  - `discoverVet()` return (line 417);
  - `trackMeta` in `radioFill` (line 508);
  - `radioLoadPlayMaps()` (lines 1118-1136);
  - new `radioExactMbid` and `radioArtistMbid`; `radioExactMbid` goes in the `module.exports` list.
- Test: `tests/listenbrainz.test.js`, `tests/radio-helpers.test.js`, `tests/radio-engine.test.js`

**Interfaces:**
- Produces:
  - Listens and Library and moment picks carry `artistMbid: string | null`, from `track_metadata.mbid_mapping.artist_mbids[0]` when it is a UUID.
  - Similar-artist candidates and the `discoverVet()` result carry `artistMbid` (from `a.mbid`; station picks have none).
  - `trackMeta[idx].artistMbid: string | null`.
  - `mbSearchArtists(name, limit): Promise<Array<{ id, name, score }>>` in `listenbrainz.js`: same query and `mbLastAt` spacing as before, with `limit` as given; throws on a non-OK answer. `mbArtistMbid(name)` becomes `mbSearchArtists(name, 1)` and the first `id` or null. It now throws on a non-OK answer; its only caller, `discoverLoadSeeds`, already catches.
  - `radioExactMbid(artists, name): string | null`, pure: the first hit's `id` when `artists[0].score === 100` and `radioNameKey(artists[0].name) === radioNameKey(name)`.
  - `radioPlayMaps()` result gains `artistMbids: Map<nameKey, mbid>`, from the top-artist rows that have an `mbid`.
  - `radioArtistMbid(artist, hint): Promise<string | null>`: returns `hint` when it is a UUID; else `artistMbids` from `radioPlayMaps(radioUser)` (a failed load counts as none); else `radioExactMbid(await mbSearchArtists(artist, 3), artist)`. A throw from `mbSearchArtists` propagates.

- [ ] **Step 1: Write the failing tests.**
  - `listenbrainz.test.js`: update the deepEqual at line 28 to include `artistMbid: null`. Add a listen with `track_metadata.mbid_mapping = { artist_mbids: ["a74b1b7f-71a5-4011-9441-d0b5e4122711", "b"] }`, and assert that `artistMbid` is the first UUID. Assert that `artist_mbids: ["nope"]` gives `null`. Change the `mbArtistMbid` block to also assert that `mbSearchArtists("Low", 3)` asks for `...&limit=3`, returns the `artists` array, and rejects on `{ status: 503 }`.
  - `radio-helpers.test.js`: add `artistMbid` to the `radioPickFromListens` deepEqual at line 39, as a listen field passed through (`L(...)` gains the field, or the test sets it). Assert that a moment's tracks keep `artistMbid`. Add:

```js
const LOW = [{ id: "low-id", name: "Low", score: 100 }, { id: "atl", name: "All Time Low", score: 88 }];
assert.equal(r.radioExactMbid(LOW, "Low"), "low-id");
assert.equal(r.radioExactMbid(LOW, "low "), "low-id");
assert.equal(r.radioExactMbid([{ id: "x", name: "Down Low", score: 100 }], "Low"), null);
assert.equal(r.radioExactMbid([{ id: "dp", name: "Daft Punk", score: 100 }], "Daft Punk feat. Pharrell Williams"), null);
assert.equal(r.radioExactMbid([{ id: "low-id", name: "Low", score: 97 }], "Low"), null);
assert.equal(r.radioExactMbid([], "Low"), null);
```

  - `radio-engine.test.js`, a new numbered block before the final `console.log`:
    - **(a)** a Library fill whose `lbListens` stub returns a listen with `artistMbid: "a74b1b7f-71a5-4011-9441-d0b5e4122711"`: `trackMeta[0].artistMbid` equals it.
    - **(b)** `radioArtistMbid`:
      - a UUID hint is returned with no stats or MusicBrainz call;
      - no hint, with stats rows `[{ name: "Arcade Fire", mbid: "52074ba6-e495-4ef3-9bb4-0703888a9f68", plays: 3 }]`, returns that MBID;
      - no hint and stats `lbTopArtists` throwing: calls the `mbSearchArtists` stub with `(artist, 3)` and returns the exact match;
      - `mbSearchArtists` rejecting makes `radioArtistMbid` reject.

- [ ] **Step 2: Run them and confirm they fail**

Run: `node tests/listenbrainz.test.js; node tests/radio-helpers.test.js; node tests/radio-engine.test.js`
Expected: FAIL on the new `artistMbid` assertions and the undefined `mbSearchArtists`, `radioExactMbid` and `radioArtistMbid`.

- [ ] **Step 3: Implement**, as in Interfaces. Add `artistMbid: p.artistMbid || null` to the `trackMeta` object at line 508, and update the `lfmArtist` comment there ("the listen's own names"; Last.fm getInfo is gone).

- [ ] **Step 4: Run every test and confirm they pass**

Run: `for t in tests/*.test.js; do node $t || exit 1; done`
Expected: every script prints `<name>: ok`.

- [ ] **Step 5: Commit**

```bash
git add js/listenbrainz.js js/radio.js tests/listenbrainz.test.js tests/radio-helpers.test.js tests/radio-engine.test.js
git commit -m "Carry the artist's MusicBrainz id from listens, Discover picks and stats"
```

---

### Task 3: the panel shows the bio, the photo and the counts, each when it has them

**Files:**
- Modify: `index.html:280-282` (inside `.radio-info-body`, after `#radioStats`): add the bio block.

```html
<div class="radio-bio" id="radioBio" style="display:none">
  <h3 class="radio-bio-name" id="radioBioName"></h3>
  <p class="radio-bio-text" id="radioBioText"></p>
  <a class="radio-bio-link" id="radioBioLink" href="#" target="_blank" rel="noopener noreferrer">Read more on Wikipedia</a>
</div>
```

- Modify: `css/style.css`, near `.radio-info-body` (line 265). Restore the pre-v2.14 rules:
  - `.radio-bio-name`: 18px / 800 / -0.3px / margin-bottom 8px;
  - `.radio-bio-text`: 14px / 1.6 / `--text-secondary` / 4-line clamp / margin-bottom 8px;
  - `.radio-bio-link`: 13px, `color:var(--text-tertiary)`, no underline, hover `color:var(--lastfm-red-text)` with underline;
  - a `.radio-stats + .radio-bio` top margin of 12px, so counts and bio don't touch.
- Modify: `js/radio.js`, the artist info and photo section (lines 1137-1230) and the stop paths at lines 900 and 923.
- Modify: `changelog.html`: a v2.14 `<li>` after line 62.
- Modify: `ROADMAP.md:12`: check the item and reword it: `Artist bio from Wikipedia (found through the artist's MusicBrainz id); the artist panel shows even before ListenBrainz has computed your stats`.
- Modify: `docs/architecture.md:173-174`: Artist info and Artist photo bullets. Replace "There is no bio since v2.14" with the Wikipedia chain, the MBID order, the caching rule and the panel visibility rule; note the photo fallback.
- Modify: `CLAUDE.md`, Radio (summary), Views bullet: one clause, `the artist panel (#radioInfo) shows when it has counts, a Wikipedia bio (js/wikipedia.js) or a photo`.
- Test: `tests/radio-engine.test.js`

**Interfaces:**
- Consumes: `wikiArtistBio` (Task 1); `radioArtistMbid` and `trackMeta[idx].artistMbid` (Task 2).
- Produces (all in `radio.js`):
  - `radioArtistBio(artist, mbidHint): Promise<{ title, text, url, thumb } | null>`, never rejects. Cached per `radioNameKey(artist)` in `let radioBioCache = {}` as a promise. A throw anywhere (MBID lookup or Wikipedia) removes the cache entry and resolves null.
  - `radioBioFor(idx): Promise<bio | null>`: from `radioInfoSource(idx)` and `trackMeta[idx].artistMbid`; null when there is no source.
  - `let radioBioNow = null`: the bio showing for `radioInfoIdx`.
  - `let radioPhotoSpotify`: the Spotify answer for `radioPhotoId` (`undefined` while loading, `null` for none).
  - `radioShowBio(bio | null)`: fills `#radioBioName`, `#radioBioText` and `#radioBioLink` with `textContent` and `href`; the link is hidden when `url` is `""`; `#radioBio` is hidden for null.
  - `radioPhotoChoice(spotifyPhoto, bio): { url, link } | null`, pure, in the `module.exports` list. It returns the Spotify photo when there is one; else, when `bio.thumb` exists, `{ url: bio.thumb, link: bio.url }`; else null.
  - `radioUpdateInfoVisibility()`: `#radioInfo` shows when `#radioStats` has content, or `#radioBio` is shown, or (wide, and `#radioArtistImg` has a `src`).
  - `radioRenderInfo` sets only the stats and then calls `radioUpdateInfoVisibility()`. `radioHideInfo` also clears the bio and `radioBioNow`.

- [ ] **Step 1: Write the failing tests** in `radio-engine.test.js`: a new numbered block, using the DOM stub style of test 31 (`mk`, `els`, `matchMedia`). Stub `wikiArtistBio` and `radioArtistMbid` as globals with controllable promises.

```js
// radioPhotoChoice
assert.deepEqual(run("radioPhotoChoice({ url: 'https://i.scdn.co/a', link: 'L' }, { thumb: 'https://upload.wikimedia.org/t', url: 'W' })"), { url: "https://i.scdn.co/a", link: "L" });
assert.deepEqual(run("radioPhotoChoice(null, { thumb: 'https://upload.wikimedia.org/t', url: 'https://en.wikipedia.org/wiki/X' })"), { url: "https://upload.wikimedia.org/t", link: "https://en.wikipedia.org/wiki/X" });
assert.equal(run("radioPhotoChoice(null, { thumb: '', url: 'W' })"), null);
assert.equal(run("radioPhotoChoice(null, null)"), null);
```

Behavior assertions, each with a short message:
  - **Stats not computed (204: `lbTopArtists` returns null) and a bio found:** after `radioSyncInfo()` and a `setImmediate` flush, `els.radioInfo.style.display === ""`, `els.radioBio.style.display === ""`, `els.radioBioName.textContent` is the bio `title`, `els.radioBioText.textContent === "<script>x</script>"` when the extract is that string (and `innerHTML` was not set by the code), and `els.radioBioLink.href` is the bio `url`.
  - **No counts, no bio, no photo:** `els.radioInfo.style.display === "none"`.
  - **Stale bio:** start `radioSyncInfo()` for idx 0 with an unresolved bio promise, move `nowPlayingIndex` to 1 and sync again, then resolve idx 0's bio. `#radioBioName` does not show idx 0's title.
  - **Busy, then retried:** the `wikiArtistBio` stub rejects once. No toast is shown (the `showStatus` stub is not called), `radioBioCache` has no entry for the artist, and the next `radioArtistBio` for that artist calls the stub again. A definite `null` is cached: a second call makes no new stub call.
  - **Photo fallback (wide):** Spotify `spGet` resolves `{ images: [] }` and the bio has `thumb`. `els.radioArtistImg.src === bio.thumb` and `els.radioArtistPhoto.href === bio.url`, in both arrival orders (Spotify first, bio first). When Spotify has an image, the thumb never replaces it.
  - **Narrow:** with `matchMedia` false, the bio still shows and no photo is set.

- [ ] **Step 2: Run it and confirm it fails**

Run: `node tests/radio-engine.test.js`
Expected: FAIL (`radioPhotoChoice is not defined` first)

- [ ] **Step 3: Add the bio block to `index.html` and the CSS rules**, as in Files.

- [ ] **Step 4: Implement the Interfaces in `js/radio.js`.** `radioSyncInfo()` starts the counts and the bio in parallel; each callback checks `sid === radioSession && idx === radioInfoIdx` before painting. On a new artist id, `radioSyncArtistPhoto` sets `radioPhotoSpotify = undefined`. When the Spotify answer arrives, it records the answer and shows `radioPhotoChoice(p, radioBioNow)`. When a bio arrives and `radioPhotoSpotify === null` on a wide screen, the bio callback shows `radioPhotoChoice(null, bio)`. Both end with `radioUpdateInfoVisibility()`. The stop paths at lines 900 and 923 also reset `radioBioNow` and `radioPhotoSpotify`.

- [ ] **Step 5: Run every test and confirm they pass**

Run: `for t in tests/*.test.js; do node $t || exit 1; done`
Expected: every script prints `<name>: ok` (`contrast`, `design-system` and `motion` cover the new CSS).

- [ ] **Step 6: Update the docs and the changelog**, as in Files. Changelog item: `<li><strong>Artist bio is back</strong>, from Wikipedia: a few lines about the artist that's playing, with a link to the full article. The artist panel and its photo now show even while ListenBrainz is still computing your stats</li>`

- [ ] **Step 7: Browser check.**
  - Serve the folder (`npx serve -l 3000`), open `http://127.0.0.1:3000/` at 1100px or wider, and start Library in Songs. The panel shows a bio and a photo within a few seconds of each artist change, with no toast.
  - Skip quickly through 3 songs: the bio always matches the artist playing.
  - Narrow the window below 720px: the bio stays and the photo hides.
  - Check one Discover song.
  - In DevTools, the Network tab shows at most one Wikidata search per artist, and no MusicBrainz call for listens that carry an MBID.

- [ ] **Step 8: Commit**

```bash
git add index.html css/style.css js/radio.js tests/radio-engine.test.js changelog.html ROADMAP.md docs/architecture.md CLAUDE.md
git commit -m "Artist panel: Wikipedia bio, photo fallback, shows without play counts"
```
