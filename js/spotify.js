
// ═════════════════════════════════════════════════════════════════════════════
// PKCE + AUTH
// ═════════════════════════════════════════════════════════════════════════════
function rndStr(n) { const c="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~",a=new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a,b=>c[b%c.length]).join(""); }
async function sha256(s) { return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); }
function b64url(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,""); }

// Each visitor's own Spotify app: its Client ID is kept in this browser (a self-hosted copy may build one in: SPOTIFY_CLIENT_ID).
// Tokens belong to the app that issued them, so a different ID signs out.
const SPOTIFY_CLIENT_ID_KEY = "stm_spotify_client_id";
function spotifyClientIdValid(s) { return /^[0-9a-f]{32}$/i.test(String(s == null ? "" : s).trim()); }
function spotifyShortId(id) { id = String(id || ""); return id.slice(0, 6) + "…" + id.slice(-5); }
function spotifyStoredClientId() {
  let s = "";
  try { s = localStorage.getItem(SPOTIFY_CLIENT_ID_KEY) || ""; } catch {}
  return spotifyClientIdValid(s) ? s.trim() : "";
}
// The Client ID logins use: the built-in one if this copy has one, else the visitor's; "" when there is none yet
function spotifyClientId(builtIn = SPOTIFY_CLIENT_ID) { return spotifyClientIdValid(builtIn) ? builtIn.trim() : spotifyStoredClientId(); }
function spotifySetClientId(id) {
  id = String(id == null ? "" : id).trim();
  if (!spotifyClientIdValid(id)) return false;
  if (id !== spotifyStoredClientId()) spotifyClearTokens();
  try { localStorage.setItem(SPOTIFY_CLIENT_ID_KEY, id); } catch {}
  return true;
}
function spotifyForgetClientId() { try { localStorage.removeItem(SPOTIFY_CLIENT_ID_KEY); } catch {} }
function spotifyClearTokens() {
  try { ["spotify_access_token", "spotify_refresh_token", "spotify_token_expires"].forEach(k => localStorage.removeItem(k)); } catch {}
}
// A session made with the old built-in app (before each visitor brought their own): its tokens cannot be refreshed
// without that app, so it is signed out once and the visitor sets up their own
function spotifyNeedsAppMove() {
  let rt = null;
  try { rt = localStorage.getItem("spotify_refresh_token"); } catch {}
  return !!rt && !spotifyClientId();
}

async function initiateSpotifyAuth() {
  const clientId = spotifyClientId();
  if (!clientId) return;  // Connect stays locked until there is one; nothing to send Spotify
  const v = rndStr(128), ch = b64url(await sha256(v));
  const user = $("usernameInput").value.trim();
  sessionStorage.setItem("spotify_code_verifier", v);
  sessionStorage.setItem("lb_username", user);
  // an installed app (PWA) can come back from Spotify in a new browsing context where sessionStorage is empty: keep a copy for the round trip
  try { localStorage.setItem("spotify_code_verifier", v); localStorage.setItem("lb_username", user || localStorage.getItem("lb_username") || ""); } catch {}
  // state: the return must carry what this browser sent, so a login another site starts cannot land here
  const state = rndStr(32);
  sessionStorage.setItem("spotify_auth_state", state);
  try { localStorage.setItem("spotify_auth_state", state); } catch {}
  window.location.href = "https://accounts.spotify.com/authorize?" + new URLSearchParams({ client_id:clientId, response_type:"code", redirect_uri:SPOTIFY_REDIRECT_URI, scope:SPOTIFY_SCOPES, code_challenge_method:"S256", code_challenge:ch, state, show_dialog:"true" });
}
// The state the last login sent (null if none), removed so it is used once
function spotifyTakeAuthState() {
  let s = null;
  try { s = sessionStorage.getItem("spotify_auth_state") || localStorage.getItem("spotify_auth_state"); } catch {}
  try { sessionStorage.removeItem("spotify_auth_state"); localStorage.removeItem("spotify_auth_state"); } catch {}
  return s;
}
// What the page URL says about a return from Spotify's login: null (not a return), { code }, or { error: message }
function spotifyAuthReturn(params, wantState) {
  const code = params.get("code"), err = params.get("error");
  if (!code && !err) return null;
  if (err) return { error: err === "access_denied" ? "Spotify was not connected. Press Connect Spotify to try again." : "Spotify login failed (" + err + "). Try again." };
  if (!wantState || params.get("state") !== wantState) return { error: "Spotify login could not be checked. Press Connect Spotify to try again." };
  return { code };
}
async function exchangeCodeForToken(code) {
  const r = await fetch("https://accounts.spotify.com/api/token", { method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body: new URLSearchParams({ client_id:spotifyClientId(), grant_type:"authorization_code", code, redirect_uri:SPOTIFY_REDIRECT_URI, code_verifier:sessionStorage.getItem("spotify_code_verifier") || localStorage.getItem("spotify_code_verifier") }) });
  try { localStorage.removeItem("spotify_code_verifier"); } catch {}  // single use
  if (!r.ok) throw new Error("Token exchange failed");
  const d = await r.json();
  localStorage.setItem("spotify_access_token", d.access_token);
  localStorage.setItem("spotify_refresh_token", d.refresh_token);
  localStorage.setItem("spotify_token_expires", Date.now() + d.expires_in * 1000);
  const u = sessionStorage.getItem("lb_username") || localStorage.getItem("lb_username"); if (u) { $("usernameInput").value = u; refreshLibraryYears(); }
  window.history.replaceState({}, document.title, window.location.pathname);
  return d.access_token;
}
async function refreshSpotifyToken() {
  const rt = localStorage.getItem("spotify_refresh_token"); if (!rt) return null;
  const r = await fetch("https://accounts.spotify.com/api/token", { method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body: new URLSearchParams({ client_id:spotifyClientId(), grant_type:"refresh_token", refresh_token:rt }) });
  if (!r.ok) return null; const d = await r.json();
  localStorage.setItem("spotify_access_token", d.access_token);
  if (d.refresh_token) localStorage.setItem("spotify_refresh_token", d.refresh_token);
  localStorage.setItem("spotify_token_expires", Date.now() + d.expires_in * 1000);
  return d.access_token;
}
async function getSpotifyToken() { const e = parseInt(localStorage.getItem("spotify_token_expires")||"0"); if (Date.now() < e - 60000) return localStorage.getItem("spotify_access_token"); return refreshSpotifyToken(); }
function disconnectSpotify() {
  spotifyClearTokens();
  spotifyToken = null;
  if (window._stmPlayer) { window._stmPlayer.disconnect(); window._stmPlayer = null; }
  sdkReady = false; sdkDeviceId = null;
  handleReset();
  updateSpotifyUI(false);
}

// ═════════════════════════════════════════════════════════════════════════════
// SPOTIFY API HELPERS (auto-refresh on 401, surface 403 scope errors)
// ═════════════════════════════════════════════════════════════════════════════
async function spGet(path) {
  let token = await getSpotifyToken(); if (!token) throw new Error("no token");
  let r = await fetch("https://api.spotify.com/v1" + path, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 401) {
    token = await refreshSpotifyToken();
    if (token) r = await fetch("https://api.spotify.com/v1" + path, { headers: { Authorization: "Bearer " + token } });
  }
  if (!r.ok) {
    let msg = r.status;
    try { const e = await r.clone().json(); msg = (e.error && e.error.message) || r.status; } catch {}
    console.error("spGet", path, r.status, msg);
    if (r.status === 403) throw Object.assign(new Error("Spotify 403: " + msg), { status: 403, spotifyMsg: msg });
    throw new Error("Spotify GET " + r.status + ": " + msg);
  }
  return r.json();
}
async function spPut(path, body) {
  let token = await getSpotifyToken(); if (!token) throw new Error("no token");
  const opts = (t) => body !== null
    ? { method: "PUT", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { method: "PUT", headers: { Authorization: "Bearer " + t } };
  let r = await fetch("https://api.spotify.com/v1" + path, opts(token));
  if (r.status === 401) { token = await refreshSpotifyToken(); if (token) r = await fetch("https://api.spotify.com/v1" + path, opts(token)); }
  if (r.status === 403) throw Object.assign(new Error("Spotify 403"), { status: 403 });
  if (!r.ok) throw new Error("Spotify PUT " + r.status);
  return r.status === 204 ? {} : r.json().catch(() => ({}));
}
async function spDelete(path, body) {
  let token = await getSpotifyToken(); if (!token) throw new Error("no token");
  const opts = (t) => body !== null
    ? { method: "DELETE", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { method: "DELETE", headers: { Authorization: "Bearer " + t } };
  let r = await fetch("https://api.spotify.com/v1" + path, opts(token));
  if (r.status === 401) { token = await refreshSpotifyToken(); if (token) r = await fetch("https://api.spotify.com/v1" + path, opts(token)); }
  if (r.status === 403) throw Object.assign(new Error("Spotify 403"), { status: 403 });
  if (!r.ok) throw new Error("Spotify DELETE " + r.status);
  return {};
}

// ═════════════════════════════════════════════════════════════════════════════
// SPOTIFY API
// ═════════════════════════════════════════════════════════════════════════════
// Runs one Spotify search query, handling 429 retry. Returns { item } on success,
// or { rateLimited: true } / { error: true } so the caller can decide whether to fall back.
async function runSpotifySearch(token, q, retries, limit) {
  if (retries === undefined) retries = 2;
  try {
    const r = await fetch("https://api.spotify.com/v1/search?" + new URLSearchParams({ q, type: "track", limit: String(limit || 1) }), { headers: { Authorization: "Bearer " + token } });
    if (r.status === 429) {
      const w = parseInt(r.headers.get("Retry-After") || "5"), secs = isNaN(w) ? 5 : w;
      // A short hiccup is waited out; a long Retry-After trips a cooldown so nothing keeps hitting Spotify
      if (secs <= 5 && retries > 0) { await new Promise(x => setTimeout(x, secs * 1000)); return runSpotifySearch(token, q, retries - 1, limit); }
      spotifyBlockedUntil = Date.now() + secs * 1000;
      lastSearchError = "Rate limited (429)";
      return { rateLimited: true };
    }
    if (r.status === 403) { lastSearchError = SPOTIFY_NOT_REGISTERED; return { error: true }; }  // search needs no scope: a 403 is the account
    if (!r.ok) { if (!lastSearchError) { try { const e = await r.json(); lastSearchError = r.status+": "+(e.error?e.error.message:r.statusText); } catch(e) { lastSearchError = r.status+": "+r.statusText; } } return { error: true }; }
    const d = await r.json();
    const items = (d.tracks && d.tracks.items) || [];
    return limit > 1 ? { item: items[0] || null, items } : { item: items[0] || null };
  } catch (err) { if (!lastSearchError) lastSearchError = err.message; return { error: true }; }
}

// A Spotify app in Development Mode only answers the accounts its owner added (at most 5): any other gets a 403
const SPOTIFY_NOT_REGISTERED = "This Spotify account isn't on that Spotify app's user list yet. If the app is a friend's, ask them to add your Spotify email under User Management in Spotify's dashboard. If it's yours, sign in with the Spotify account that created it.";
// Right after connecting: a 403 from /me means the account was not added. Anything else (a hiccup, offline) says nothing.
async function spotifyCheckAccess(token) {
  try {
    const r = await fetch("https://api.spotify.com/v1/me", { headers: { Authorization: "Bearer " + token } });
    if (r.status === 403) { showStatus(SPOTIFY_NOT_REGISTERED, "error"); return false; }
  } catch (e) {}
  return true;
}
// Why a radio found nothing to play
function spotifyNoMatchMessage() {
  if (lastSearchError === SPOTIFY_NOT_REGISTERED) return SPOTIFY_NOT_REGISTERED;
  return "No tracks matched" + (lastSearchError ? " (" + lastSearchError + ")" : "");
}

// Milliseconds left of the cooldown after a Spotify 429 (0 when searches are allowed)
function spotifyBlockedFor() { return Math.max(0, spotifyBlockedUntil - Date.now()); }
function spotifyLimitMessage() { return "Spotify is limiting searches. Try again in about " + radioRateLimitText(spotifyBlockedFor()) + "."; }

// Lowercase, no accents or punctuation, single spaces ("Beyoncé" -> "beyonce", "AC/DC" -> "ac dc")
function spotifyNorm(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}
// Equal, or one contains the other as whole words ("Yamaha" ~ "Yamaha - Remastered 2011"; "Air" does not match "Fair")
function spotifyLooseMatch(a, b) {
  a = spotifyNorm(a); b = spotifyNorm(b);
  if (!a || !b) return false;
  return a === b || (" " + a + " ").includes(" " + b + " ") || (" " + b + " ").includes(" " + a + " ");
}
// First search result by the scrobble's artist with the scrobble's title, else null
function spotifyPickMatch(items, artist, track) {
  return (items || []).find(it => it && (it.artists || []).some(a => spotifyLooseMatch(a.name, artist)) && spotifyLooseMatch(it.name, track)) || null;
}

async function spotifySearch(token, artist, track) {
  const ck = (artist + "||" + track).toLowerCase();
  if (ck in searchCache) return searchCache[ck];
  if (spotifyBlockedFor() > 0) return null;  // cooling down after a 429: send nothing

  // Field-qualified search first (precise, but brittle against punctuation/remaster
  // tags/apostrophes that differ between Last.fm and Spotify's catalog metadata)
  let res = await runSpotifySearch(token, "track:" + track + " artist:" + artist);
  if (res.rateLimited || res.error) return null; // transient failure -- don't poison the cache

  // No hit → retry with a plain unqualified query, which Spotify's relevance
  // ranking handles much more forgivingly than strict field matching
  // The plain query always returns something (Spotify ranks, it never says "no match"), so a hit
  // only counts when it is by the same artist and has the same title: otherwise a song that is
  // missing from Spotify is replaced by an unrelated one ("Delta Spirit - Yamaha" -> Kanye West's "School Spirit")
  if (!res.item) {
    const plain = await runSpotifySearch(token, artist + " " + track, undefined, 5);
    if (plain.rateLimited || plain.error) return null; // transient failure -- don't poison the cache
    res = { item: spotifyPickMatch(plain.items, artist, track) };
  }

  searchCache[ck] = res.item;
  return res.item;
}

// An artist's most popular songs on Spotify (names, best first, only that artist's): Discover's source when ListenBrainz
// will not give them. Every hit goes into the search cache, so the song search that follows sends nothing. [] during a
// cooldown or on a failure.
async function spotifyArtistTopTracks(token, artist) {
  if (!token || spotifyBlockedFor() > 0) return [];
  const res = await runSpotifySearch(token, 'artist:"' + String(artist).replace(/"/g, "") + '"', undefined, 10);
  const mine = (res.items || []).filter(it => it && it.name && (it.artists || []).some(a => spotifyLooseMatch(a.name, artist)));
  mine.forEach(it => { searchCache[(artist + "||" + it.name).toLowerCase()] = it; });
  return mine.map(it => it.name);
}

// A listen ListenBrainz recorded from Spotify carries the track's ID: one exact lookup instead of a search (no mismatch).
// Same cache key and the same 429 handling as spotifySearch; null when Spotify has no such track or the call failed.
async function spotifyTrackById(token, id, artist, track, retries) {
  const ck = (artist + "||" + track).toLowerCase();
  if (ck in searchCache) return searchCache[ck];
  if (spotifyBlockedFor() > 0) return null;
  if (retries === undefined) retries = 2;
  try {
    const r = await fetch("https://api.spotify.com/v1/tracks/" + encodeURIComponent(id), { headers: { Authorization: "Bearer " + token } });
    if (r.status === 429) {
      const w = parseInt(r.headers.get("Retry-After") || "5"), secs = isNaN(w) ? 5 : w;
      if (secs <= 5 && retries > 0) { await new Promise(x => setTimeout(x, secs * 1000)); return spotifyTrackById(token, id, artist, track, retries - 1); }
      spotifyBlockedUntil = Date.now() + secs * 1000;
      lastSearchError = "Rate limited (429)";
      return null;
    }
    if (!r.ok) return null;
    const t = await r.json();
    if (!t || !t.uri) return null;
    searchCache[ck] = t;
    return t;
  } catch (e) { return null; }
}

async function transferPlayback(token, deviceId) {
  await fetch("https://api.spotify.com/v1/me/player", {
    method: "PUT",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ device_ids: [deviceId], play: false })
  });
  await new Promise(r => setTimeout(r, 800));
}

// Making this browser the player takes several requests: transfer, a short wait, then shuffle and repeat off (both persist on the
// account: with shuffle left on our queue is reordered, with "repeat context" left on Spotify replays our list from the start).
async function spotifyPrepareSdk(token, deviceId) {
  await fetch("https://api.spotify.com/v1/me/player", {
    method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ device_ids: [deviceId], play: false })
  });
  await new Promise(r => setTimeout(r, 300));
  await spotifyResetPlayMode(token, deviceId);
}
// Shuffle and repeat off, together (neither waits for the other)
function spotifyResetPlayMode(token, deviceId) {
  const put = (what, state) => fetch("https://api.spotify.com/v1/me/player/" + what + "?state=" + state + "&device_id=" + encodeURIComponent(deviceId), {
    method: "PUT", headers: { Authorization: "Bearer " + token }
  }).catch(() => {});
  return Promise.all([put("shuffle", "false"), put("repeat", "off")]);
}
// The radio calls this as soon as it starts, so the device is ready by the time the first song is picked (only this browser:
// another device keeps the full logic in spotifyPlay, which has to look at the device list)
let spotifyPrepared = null, spotifyPrewarmP = null;
function spotifyPrewarm(token) {
  if (!sdkPlaying() || !sdkDeviceId) return null;
  const id = sdkDeviceId;
  spotifyPrewarmP = spotifyPrepareSdk(token, id).then(() => { spotifyPrepared = { id, at: Date.now() }; }).catch(() => {}).then(() => { spotifyPrewarmP = null; });
  return spotifyPrewarmP;
}

// opts.quick: already playing on the SDK device, so skip the transfer and shuffle reset (a shorter seam)
async function spotifyPlay(token, uris, positionMs, opts) {
  const playUris = uris.slice(0, 100);
  const body = positionMs > 0 ? { uris: playUris, position_ms: positionMs } : { uris: playUris };
  const lastUri = playUris[playUris.length - 1];

  // Prefer SDK device when ready (unless the user picked another Spotify Connect device)
  if (sdkPlaying() && sdkDeviceId) {
    if (!(opts && opts.quick)) {
      if (spotifyPrewarmP) await spotifyPrewarmP;  // the radio started getting the device ready while it picked the first song
      const warm = spotifyPrepared && spotifyPrepared.id === sdkDeviceId && Date.now() - spotifyPrepared.at < 60000;
      spotifyPrepared = null;
      if (!warm) await spotifyPrepareSdk(token, sdkDeviceId);
    }
    const r = await fetch("https://api.spotify.com/v1/me/player/play?device_id=" + sdkDeviceId, {
      method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (r.ok || r.status === 204) { radioContextLastUri = lastUri; return true; }
    // SDK play failed — fall through to remote
  }
  // opts.sdkOnly: only this browser's player will do (a pick of This browser): no other device, so a success means it plays here
  if (opts && opts.sdkOnly) return false;

  // The swap at the seam on another device: no device list, transfer or resets (the session's first play did them); straight to the
  // picked device, or wherever Spotify is already playing. If that fails the full logic below runs.
  if (opts && opts.quick && !sdkPlaying() && await spotifyPlayDirect(token, body, playbackDeviceId)) { radioContextLastUri = lastUri; return true; }

  // Remote: the device the user picked, else the active device, else transfer to an available one
  const devices = await getSpotifyDevices(token);
  let device = null;
  if (playbackDeviceId) {
    device = devices.find(d => d.id === playbackDeviceId);
    // Not listed is not always gone: Spotify leaves some devices it is playing on out of the list (many Sonos)
    if (!device && await spotifyPlayDirect(token, body, playbackDeviceId)) { radioContextLastUri = lastUri; return true; }
    if (!device) {
      // Gone (switched off, or Spotify closed on it): back to automatic, and through the SDK if this browser has it
      const name = playbackDeviceName;
      setPlaybackDevice(null);
      showStatus(name + " is not available right now. Playing here instead.", "warn");
      if (sdkPlaying() && sdkDeviceId) return spotifyPlay(token, uris, positionMs, opts);
    } else if (!device.is_active) await transferPlayback(token, device.id);
  }
  // Another STM window's browser player is not a speaker for this window: one without a player of its own (a phone) would
  // otherwise take over the music of the window that has one
  const otherStm = d => d.name === STM_PLAYER_NAME && d.id !== sdkDeviceId;
  const usable = devices.filter(d => !otherStm(d));
  if (!device) device = usable.find(d => d.is_active);
  // Nothing listed as active: Spotify may still be playing on a device it does not list (moved there from the
  // Spotify app, e.g. a Sonos). A play without device_id goes to that device; only if there is none, pick one
  const stmIsActive = devices.some(d => d.is_active && otherStm(d));
  if (!device && !stmIsActive && devices.length && await spotifyPlayDirect(token, body)) { radioContextLastUri = lastUri; return true; }

  if (!device) {
    const onPhone = typeof navigator !== "undefined" && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || "");
    device = (onPhone && usable.find(d => d.type === "Smartphone" && !d.is_restricted)) || usable.find(d => !d.is_restricted) || usable[0];
    if (!device && devices.length) { showStatus("There is no device to play on here. Open Spotify on this device, then press play again.", "warn"); return false; }
    if (!device) {
      // No devices at all — try without device_id as last resort
      const r = await fetch("https://api.spotify.com/v1/me/player/play", {
        method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (r.ok || r.status === 204) { radioContextLastUri = lastUri; return true; }
      return false;
    }
    // Transfer to inactive device with 800ms delay (matches SpotiMix transferPlayback)
    await transferPlayback(token, device.id);
  }

  // Shuffle and repeat off on the remote device too (preserves our order; see spotifyPrepareSdk)
  await spotifyResetPlayMode(token, device.id);

  const r = await fetch("https://api.spotify.com/v1/me/player/play?device_id=" + device.id, {
    method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (r.ok || r.status === 204) { radioContextLastUri = lastUri; return true; }
  return false;
}

// One play request (on deviceId, or wherever Spotify is playing when it is omitted): true when Spotify took it
async function spotifyPlayDirect(token, body, deviceId) {
  if (isUnlistedDeviceId(deviceId)) deviceId = null;  // no real id to send: Spotify plays on the device it is already on
  try {
    const r = await fetch("https://api.spotify.com/v1/me/player/play" + (deviceId ? "?device_id=" + encodeURIComponent(deviceId) : ""), {
      method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true  // a phone page that is being hidden (handoffHiddenFlush) may be frozen before the answer comes back
    });
    return r.ok || r.status === 204;
  } catch { return false; }
}

async function spotifyAddToQueue(token, uri) {
  const r = await fetch("https://api.spotify.com/v1/me/player/queue?" + new URLSearchParams({uri}), {
    method:"POST", headers:{Authorization:"Bearer "+token} });
  return r.ok || r.status === 204;
}

// The in-browser SDK device drives playback (ready, and the user has not sent the music to another device)
function sdkPlaying() { return sdkReady && !playbackDeviceId; }

async function getSpotifyDevices(token) {
  const r = await fetch("https://api.spotify.com/v1/me/player/devices", { headers:{Authorization:"Bearer "+token} });
  if (!r.ok) return []; return (await r.json()).devices || [];
}

// /me/player rather than /currently-playing: same item / is_playing / progress_ms, plus the device it plays on
async function getCurrentlyPlaying(token) {
  try {
    const r = await fetch("https://api.spotify.com/v1/me/player", { headers:{Authorization:"Bearer "+token} });
    if (r.status === 204 || !r.ok) return null;
    return await r.json();
  } catch { return null; }
}

// =========================================================================
// SPOTIFY WEB PLAYBACK SDK
// =========================================================================
function initSDKPlayer() {
  if (!spotifyToken) return;
  if (window._stmPlayer) return; // guard: localStorage tokens cause both DOMContentLoaded and onSpotifyWebPlaybackSDKReady to call this
  const player = new Spotify.Player({
    name: STM_PLAYER_NAME,
    getOAuthToken: async cb => {
      // Proactively refresh if token expires within 5 minutes (matches SpotiMix)
      const expiry = parseInt(localStorage.getItem("spotify_token_expires") || "0");
      if (Date.now() > expiry - 5 * 60 * 1000) await refreshSpotifyToken();
      cb(localStorage.getItem("spotify_access_token") || "");
    },
    volume: 0.8
  });
  player.addListener('ready', ({ device_id }) => {
    const reconnecting = sdkNeedsRetransfer;
    sdkDeviceId = device_id;
    sdkReady = true;
    // another Connect device picked: polling keeps following it; a follower (hand-off) polls anyway, the music is the driver's
    if (!playbackDeviceId && !radioFollower()) stopPolling();
    if (typeof radioSyncVolume === "function") radioSyncVolume();
    // Re-transfer playback to SDK device after auth error recovery (never on a follower: the music stays on the driver's device)
    if (reconnecting && sessionQueue.size > 0 && !sessionPaused && !playbackDeviceId && !radioFollower()) {
      sdkNeedsRetransfer = false;
      getSpotifyToken().then(t => { if (t) transferPlayback(t, sdkDeviceId).catch(() => {}); });
    }
  });
  player.addListener('not_ready', () => {
    sdkReady = false;
    sdkDeviceId = null;
    if (sessionQueue.size > 0) startPolling();
    if (typeof radioSyncVolume === "function") radioSyncVolume();
  });
  player.addListener('player_state_changed', state => {
    if (state) onSDKStateChange(state);
    else if (sdkPlaying() && sessionQueue.size > 0) sdkLostPlayback();  // moved to another device (e.g. from the Spotify app)
  });
  player.addListener('initialization_error', () => {
    sdkReady = false;
    showStatus("This browser can't run the Spotify player, so the music will play on another device if one is open.", "warn");
  });
  player.addListener('account_error', () => {
    sdkReady = false;
    showStatus("Spotify Premium is needed to play in this browser. The music will play on another device if one is open.", "warn");
  });
  player.addListener('authentication_error', async () => {
    sdkReady = false;
    if (sessionQueue.size > 0) startPolling();
    const ok = await refreshSpotifyToken();
    if (ok && player) {
      sdkNeedsRetransfer = true;
      player.disconnect();
      player.connect();
    }
  });
  // connect() resolves false when Spotify refuses the browser player; without this the radio silently plays on another device
  player.connect().then(ok => { if (ok === false) showStatus("Spotify could not start the browser player, so the music will play on another device if one is open.", "warn"); }).catch(() => {});
  // connect() can also hang with no error when the connection to Spotify is blocked (VPN, DNS filter, ad blocker)
  setTimeout(() => { if (!sdkReady && window._stmPlayer === player) showStatus("The browser player did not connect to Spotify. A VPN, ad blocker or DNS filter can block it; the music will play on another device if one is open.", "warn"); }, 12000);
  window._stmPlayer = player;
}

window.onSpotifyWebPlaybackSDKReady = () => { initSDKPlayer(); };


// =========================================================================
// SAVE AS SPOTIFY PLAYLIST
// =========================================================================
async function getSpotifyUserId(token) {
  const r = await fetch("https://api.spotify.com/v1/me", { headers: { Authorization: "Bearer " + token } });
  if (!r.ok) return null;
  return (await r.json()).id;
}

async function createSpotifyPlaylist(token, name, desc) {
  const r = await fetch("https://api.spotify.com/v1/me/playlists", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ name, description: desc, public: false })
  });
  if (!r.ok) return null;
  return await r.json();
}

async function addTracksToPlaylist(token, playlistId, uris) {
  for (let i = 0; i < uris.length; i += 100) {
    const batch = uris.slice(i, i + 100);
    const method = i === 0 ? "PUT" : "POST";
    try {
      let r = await fetch("https://api.spotify.com/v1/playlists/" + playlistId + "/items", {
        method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ uris: batch })
      });
      if (r.status === 401) {
        const refreshed = await refreshSpotifyToken();
        if (refreshed) {
          r = await fetch("https://api.spotify.com/v1/playlists/" + playlistId + "/items", {
            method, headers: { Authorization: "Bearer " + refreshed, "Content-Type": "application/json" },
            body: JSON.stringify({ uris: batch })
          });
        }
      }
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error("Adding tracks failed (" + r.status + "): " + (err?.error?.message || "unknown"));
      }
    } catch (e) { throw e; }
  }
  return true;
}

// Save tracks as a private Spotify playlist named "Time Machine: <label>". The button shows the progress, then opens the
// playlist; stillCurrent() false means the view moved on meanwhile (the button belongs to another moment by then).
async function saveAsPlaylist(btn, uris, label, stillCurrent) {
  const current = () => !stillCurrent || stillCurrent();
  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    const token = await getSpotifyToken();
    if (!token) throw new Error("Spotify expired. Reconnect.");
    if (!uris.length) throw new Error("No matched tracks to save");
    const now = new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
    const desc = "Created by Scrobble Time Machine on " + now + " - " + uris.length + " tracks";
    const playlist = await createSpotifyPlaylist(token, "Time Machine: " + label, desc);
    if (!playlist) throw new Error("Could not create playlist. Disconnect and reconnect Spotify.");
    await addTracksToPlaylist(token, playlist.id, uris);
    if (!current()) return;
    btn.textContent = "Saved! Open";
    btn.className = "btn-save-playlist saved";
    btn.disabled = false;
    btn.onclick = function() {
      if (playlist.external_urls && playlist.external_urls.spotify) window.open(playlist.external_urls.spotify, "_blank");
    };
  } catch (err) {
    if (current()) { btn.textContent = "Save this moment"; btn.disabled = false; }
    const msg = (err.message || "").toLowerCase();
    if (msg.includes("403") || msg.includes("401") || msg.includes("permission")) {
      showStatus("Permission error -- disconnect and reconnect Spotify.", "error");
    } else {
      showStatus("Could not save: " + err.message, "error");
    }
  }
}
