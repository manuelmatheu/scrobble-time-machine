# Artist bio from Wikipedia: Design Spec

Date: 2026-12-11
Status: short design (small change), pending the owner's review

## Intent

The artist panel in the radio view lost two things with v2.14:

- **The bio.** It came from Last.fm's `artist.getInfo`, which needs Pro since 2026-12-01, so v2.14 removed it.
- **The photo, in practice.** It still comes from Spotify (`GET /artists/{id}`, still supported, `images` kept in the February 2026 changes), but since v2.14 the whole panel only shows when ListenBrainz has play counts (`radioRenderInfo()`, `js/radio.js`). With a freshly imported history the stats are not computed yet, so the owner sees neither counts, nor photo, nor bio in Library.

Goal: the panel shows the photo and a short bio again, on every station, whether or not ListenBrainz stats are ready.

**Anti-goals.** A bio of the wrong artist (a "Low" or "Yes" mix-up) is worse than no bio. The lookups must not slow down playback, fills or Discover.

**Non-goals.** No Last.fm page scraping (fragile, against its terms, little gain). No bio in Up next rows. No translation.

## Approaches (owner picked 1)

1. **Wikipedia, found through the artist's MusicBrainz ID (picked).** MBID -> Wikidata item -> Wikipedia article summary. It gets the right article for ambiguous names. It takes about three requests per artist, cached.
2. Wikipedia search by name. It's faster, but it shows the wrong article for ambiguous names. Rejected (anti-goal).
3. TheAudioDB. One request, but the free key is a test key, coverage is patchy, and it adds a new dependency. Rejected.

## Design

**1. The panel shows when it has anything.** `#radioInfo` shows when there are counts, a bio, or a photo (photo: wide desktop only, as today). Each part fills in independently as its lookup returns, still guarded by `radioSession` and `radioInfoIdx`.

**2. The artist's MBID, cheapest source first.**
- From the listen itself: `track_metadata.mbid_mapping.artist_mbids[0]`. `lbNormalizeListens()` keeps it as `artistMbid` and `trackMeta` carries it. This covers most Library and Moments songs.
- From Discover's similar-artist picks, which already carry `mbid`.
- From the ListenBrainz top-artist stats when they are loaded: `radioLoadPlayMaps()` also keeps a name key -> MBID map.
- Else one MusicBrainz name search (the existing query, spaced with `mbLastAt`). It is accepted only when the top hit's name matches the artist by `radioNameKey()` and its score is 100. Otherwise there is no bio.

**3. Wikidata** (CORS open with `origin=*`, verified 2026-12-11):
- `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P434=<mbid>&srlimit=1&format=json&origin=*` -> item id (`Q44190`). P434 is the item's own MusicBrainz artist ID, so there is no MusicBrainz call in this step. MusicBrainz often answers 503 when it is busy: 2 of 3 calls did during the check.
- `action=wbgetentities&ids=<Q>&props=sitelinks&sitefilter=<lang>wiki|enwiki&format=json&origin=*` -> article title. `<lang>` was first the browser's language; since 2026-12-11 it is always English (`sitefilter=enwiki`), to match the app, which is in English (owner's call after seeing Spanish bios).

**4. Wikipedia summary** (CORS open, verified): `https://<lang>.wikipedia.org/api/rest_v1/page/summary/<title>`. It gives `extract` (plain text), `thumbnail.source`, and `content_urls.desktop.page`. A `type` of `disambiguation` means no bio.

**5. Caching and failures.** A per-artist promise cache, like `radioPhotoCache`. A failed or busy lookup is not cached, so it is tried again the next time the artist plays. A definite "none" (no MBID match, no Wikidata item, no article) is cached for the session. A missing bio shows nothing: no toast, no placeholder text.

**6. UI.** The bio block comes back in `.radio-info-body`, on every width as before v2.14:
- artist name;
- the extract clamped to 4 lines;
- a "Read more on Wikipedia" link, which also serves as attribution: Wikipedia text is CC BY-SA.

The link uses existing tokens, like the footer links: `--text-tertiary`, with `--lastfm-red-text` on hover. There is no new token, and the `contrast` and `design-system` tests must pass. The photo stays wide-desktop only and Spotify first. The Wikipedia thumbnail is used only when Spotify has no image, and then the photo links to the Wikipedia page.

**7. Code placement (builder's call, suggested).**
- A new `js/wikipedia.js` for the Wikidata and Wikipedia fetchers and their pure parsers. It loads after `listenbrainz.js`, is added to `sw.js` SHELL with `CACHE` bumped, and its pure parsers are exported through the `module.exports` guard.
- The MusicBrainz request moves into `mbSearchArtists()`, next to `mbArtistMbid()`. The name-match guard (`radioExactMbid()`) sits in `radio.js`, where `radioNameKey()` lives.

**8. Tests.**
- Pure: the Wikidata search and sitelink parsers (language pick, fallback to English), the summary parser (disambiguation, missing thumbnail, unsafe URLs rejected like `radioArtistPhotoFromSpotify`), the MusicBrainz name guard, and `artistMbid` kept by `lbNormalizeListens`.
- Engine (`radio-engine`): the panel shows with a bio and no counts; a stale lookup does not paint over a newer track.

**9. Release.** The change rides in v2.14: changelog entry and `ROADMAP.md`, where the "Later: an artist bio from Wikipedia" item is checked off. There is no version bump.
