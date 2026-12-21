# More from this artist ("Keep going"): Design Spec

Date: 2026-12-19
Status: built on `claude/more-from-artist` (2026-12-19), to try on the preview

## Intent

A song comes on and you want to stay with it for a while. One tap queues 3 more songs by the same artist right after the current one; then the radio carries on where it was.

**Anti-goals.** The current song must not be cut or restarted. The songs already in Up next are not lost, only pushed down. A wrong-artist song (a loose search hit) is worse than one fewer song.

**Non-goals.** No "similar artists" or mood detection (that is Discover's job). No count picker. Not in Moments. Not from a follower window in this version.

## Owner's choices (2026-12-19)

- **Source:** the station decides. Library: songs by that artist you have played, most played first. Discover: the artist's top songs you have not played. Mix: alternate, starting with one you have played. Whichever kind runs short, the other fills in.
- **Count:** 3 per tap. Tapping again on one of those songs adds 3 more after it.
- **Moments:** the button is hidden (a moment is a record of what you played then, and Save this moment saves it).

## Design

**1. The button.** In the controls row, after Next (on phones it sits at the row's right end, so play stays centered): `#radioMoreBtn`, a `radio-btn` with `ph-list-plus`, `aria-label="More from <artist>"`, and a tooltip with the same words. Hidden when: no radio is running, `radioActiveHow === "moments"`, `radioFollower()`, or the playing track is not one of this session's (`uriToIndices`). Disabled with a busy look while its own lookup runs (`radioMoreBusy`). `radioRenderNow()` keeps it in step with the playing track.

**2. Candidates** (`radioMoreCandidates(artist, station)`, async; the name is `trackMeta[idx].lfmArtist` when present, so it matches ListenBrainz's keys):
- *Played:* the `tracks` map of `radioPlayMaps(user)` (keys `radioNameKey(artist) + "||" + radioNameKey(track)`, top 3000 recordings), filtered by the artist's key, sorted by plays. The key is normalized (lowercase, remaster tags gone), which is fine to search with. When the stats are not ready, this source is empty.
- *Top songs:* `lbArtistTopRecordings(mbid)` when the artist's MBID is known (`trackMeta.artistMbid`, or the play maps' `artistMbids`), else, or when it fails, `spotifyArtistTopTracks()` (also fills `searchCache`). Top songs you have played (play map count > 0) are dropped for Discover, kept for Library as a fallback.
- Both lists drop anything in `radioSeen` and the playing song. Order them per the source choice above; a pure helper `radioMoreOrder(played, top, station, n)` does the ordering (unit-tested).

**3. Matching.** The same path as `radioFill()`: `spotifySearch()` (the plain-query fallback must pass `spotifyLooseMatch`), stop on `spotifyBlockedFor()`, `SEARCH_DELAY` between searches, bail when `radioSession` changes. A hit whose URI is already queued is skipped. Keep going down the list until 3 hits or the list ends. A pure helper is not needed here; the radio-engine test covers it with the network stubbed.

**4. Insert after the playing track.** The queue only grows at the end today (`allTrackCount++`), so this needs a new helper, `radioInsertAfter(idx, entries)`: shift `matchedUris` / `trackMeta` entries after `idx` down by the number of entries, put the new ones at `idx + 1...`, bump `allTrackCount`, and rebuild `uriToIndices` from scratch (`registerUri`). `nowPlayingIndex` does not move. Each new `trackMeta` gets `more: <artist>` plus the usual fields (`fromPast` when it came from your plays, so the year chip logic still has its flag). Rows render as they arrive is not needed: insert all at once, then `radioRenderQueue()`.

The shift logic is pure on plain objects: `radioShiftInsert(matched, meta, count, idx, entries)` returns the new maps and count (unit-tested: sparse indices, duplicate URIs, insert at the end).

**5. Getting them to Spotify without a cut.** Set `radioContextLastUri` to the playing URI. The existing seam then fires near the end of the current song (`radioMaybeSeam()` with the SDK, `radioRemoteTick()` on another device) and sends everything after it, starting with the first inserted song. If the current song is already within the seam window, `radioSeamReissue()` is called directly. Next pressed meanwhile is already handled by `radioSkipHandled()`, since the current URI is the last one sent. A phone driver (`radioPhoneDriver()`) has no seam: it re-issues from the current position (`radioReissue()`), as its top-up does.

**6. Up next and the hero.** `radioChipText()`: `m.more` gives "More from <artist>", with its own icon (not the sparkle used for new music, not the clock used for your past). The hero's `#radioSource` chip shows the same while one of them plays.

**7. Refill and hand-off.** The low-water check counts the inserted songs like any others, so a top-up comes later than it would have. Fine. After the insert: `handoffChanged()` (the note carries the new order), `checkLikedTracks()`.

**8. Feedback.** No toast on success (the rows appearing is the feedback). If nothing was found: a warn toast, "No more songs by <artist> found." If Spotify is limiting: `spotifyLimitMessage()`.

## Tests

- `radio-helpers`: `radioShiftInsert` (sparse, duplicates, at end), `radioMoreOrder` (each station, one list short, both empty), `radioChipText` with `more`.
- `radio-engine`: a tap with the network stubbed: 3 inserted after the current index, the old Up next shifted, `radioContextLastUri` set to the current URI, no `play` request before the seam.

## Decided while building

- Icon: `ph-list-plus` (songs added to the list), for the button and the chip; owner's pick from nine candidates on the icon canvas (https://claude.ai/artifact/7D39BfRNCspSbUmVFb1xpP). The "More from <artist>" label and tooltip say whose songs. The chip uses the quiet `past` colors.
- Next on an inserted song skips that song only, as everywhere else.
- If the playing song changed during the lookup, the songs go after the one playing when they are ready.
- `more` travels in the hand-off note, so a follower shows the chip.
