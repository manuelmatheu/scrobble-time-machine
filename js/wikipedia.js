// ===== Wikipedia: an artist's bio from its MusicBrainz id =====
// Last.fm's artist.getInfo needs Pro since 2026-12-01, so the bio comes from Wikipedia. Wikidata stores each artist's
// MusicBrainz id (property P434), which finds the right article even for names like "Low" or "Yes".
// Three requests, all open to the browser (CORS): Wikidata search -> Wikidata sitelinks -> Wikipedia summary.

const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The browser's language (primary subtag), for its Wikipedia; English when unknown
function wikiLang() {
  const l = typeof navigator !== "undefined" && navigator && navigator.language;
  const sub = String(l || "").split("-")[0].toLowerCase();
  return /^[a-z]{2,3}$/.test(sub) ? sub : "en";
}

// Wikidata search result -> the item id of the first hit ("Q44190"), or null
function wikiQidFromSearch(d) {
  const hit = d && d.query && Array.isArray(d.query.search) ? d.query.search[0] : null;
  return hit && /^Q\d+$/.test(hit.title) ? hit.title : null;
}

// Wikidata sitelinks -> { lang, title } of the article in lang, else in English, else null
function wikiPickSitelink(d, qid, lang) {
  const links = d && d.entities && d.entities[qid] && d.entities[qid].sitelinks;
  if (!links) return null;
  for (const l of [lang, "en"]) {
    const s = links[l + "wiki"];
    if (s && typeof s.title === "string" && s.title) return { lang: l, title: s.title };
  }
  return null;
}

// Wikipedia page summary -> { title, text, url, thumb } (unsafe URLs become ""), or null when it is not a bio
function wikiSummaryFrom(d) {
  if (!d || d.type === "disambiguation" || typeof d.extract !== "string" || !d.extract.trim()) return null;
  const page = d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page;
  const thumb = d.thumbnail && d.thumbnail.source;
  return {
    title: typeof d.title === "string" ? d.title : "",
    text: d.extract.trim(),
    url: typeof page === "string" && /^https:\/\/[a-z-]+\.wikipedia\.org\/[^"'<>\s]+$/.test(page) ? page : "",
    thumb: typeof thumb === "string" && /^https:\/\/[^"'<>\s]+$/.test(thumb) ? thumb : ""
  };
}

async function wikiJson(url) {
  const r = await fetch(url);
  if (!r.ok) { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
  return r.json();
}

// The bio of the artist with this MusicBrainz id. null when there is none (no Wikidata item, no article, a
// disambiguation page); throws when a service is busy or fails, so the caller can ask again later.
async function wikiArtistBio(mbid, lang) {
  if (!MBID_RE.test(String(mbid || ""))) return null;
  lang = lang || wikiLang();
  const qid = wikiQidFromSearch(await wikiJson(WIKIDATA_API + "?" + new URLSearchParams({
    action: "query", list: "search", srsearch: "haswbstatement:P434=" + mbid, srlimit: "1", format: "json", origin: "*" })));
  if (!qid) return null;
  const pick = wikiPickSitelink(await wikiJson(WIKIDATA_API + "?" + new URLSearchParams({
    action: "wbgetentities", ids: qid, props: "sitelinks", sitefilter: lang === "en" ? "enwiki" : lang + "wiki|enwiki", format: "json", origin: "*" })), qid, lang);
  if (!pick) return null;
  try {
    return wikiSummaryFrom(await wikiJson("https://" + pick.lang + ".wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(pick.title.replace(/ /g, "_"))));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { wikiLang, wikiQidFromSearch, wikiPickSitelink, wikiSummaryFrom };
}
