const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

global.window = { location: { origin: "http://localhost", pathname: "/" } };
const load = f => vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), { filename: f });
load("config.js");
load("wikipedia.js");

// A fetch stub: answers from a queue of { status, body }, records the URLs asked
let asked = [], answers = [];
global.fetch = async url => {
  asked.push(url);
  const a = answers.shift() || { status: 200, body: {} };
  return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
};
const reset = () => { asked = []; answers = []; };

(async () => {
  // (Node 21+ has a read-only global navigator of its own: define it instead of assigning it)
  const setNav = v => Object.defineProperty(globalThis, "navigator", { value: v, configurable: true, writable: true });

  // wikiQidFromSearch: the item id of the first hit
  assert.equal(wikiQidFromSearch({ query: { search: [{ title: "Q44190" }] } }), "Q44190");
  assert.equal(wikiQidFromSearch({ query: { search: [] } }), null);
  assert.equal(wikiQidFromSearch({ query: { search: [{ title: "Property:P434" }] } }), null);
  assert.equal(wikiQidFromSearch(null), null);

  // wikiPickSitelink: the asked language first, else English, else none
  const SL = { entities: { Q1: { sitelinks: { enwiki: { title: "Low (band)" }, eswiki: { title: "Low (banda)" } } } } };
  assert.deepEqual(wikiPickSitelink(SL, "Q1", "es"), { lang: "es", title: "Low (banda)" });
  assert.deepEqual(wikiPickSitelink(SL, "Q1", "fr"), { lang: "en", title: "Low (band)" });
  assert.equal(wikiPickSitelink({ entities: { Q1: { sitelinks: {} } } }, "Q1", "en"), null);
  assert.equal(wikiPickSitelink({}, "Q1", "en"), null);

  // wikiSummaryFrom: title, text, page and thumbnail; unsafe URLs dropped; disambiguation pages are not a bio
  const S = { type: "standard", title: "Radiohead", extract: "Radiohead are an English rock band.", thumbnail: { source: "https://upload.wikimedia.org/x.jpg" }, content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Radiohead" } } };
  assert.deepEqual(wikiSummaryFrom(S), { title: "Radiohead", text: "Radiohead are an English rock band.", url: "https://en.wikipedia.org/wiki/Radiohead", thumb: "https://upload.wikimedia.org/x.jpg" });
  assert.equal(wikiSummaryFrom({ ...S, title: "Low (banda)" }).title, "Low", "the article's disambiguation suffix is not part of the name");
  assert.equal(wikiSummaryFrom({ ...S, title: "(hed) p.e." }).title, "(hed) p.e.");
  assert.equal(wikiSummaryFrom({ ...S, type: "disambiguation" }), null);
  assert.equal(wikiSummaryFrom({ ...S, extract: "" }), null);
  assert.equal(wikiSummaryFrom(null), null);
  assert.equal(wikiSummaryFrom({ ...S, thumbnail: undefined }).thumb, "");
  assert.equal(wikiSummaryFrom({ ...S, thumbnail: { source: "http://upload.wikimedia.org/x.jpg" } }).thumb, "");
  assert.equal(wikiSummaryFrom({ ...S, content_urls: { desktop: { page: "javascript:alert(1)" } } }).url, "");
  assert.equal(wikiSummaryFrom({ ...S, content_urls: { desktop: { page: "https://evil.example/wiki/x" } } }).url, "");
  assert.equal(wikiSummaryFrom({ ...S, extract: "<script>x</script>" }).text, "<script>x</script>");  // kept as text; the UI uses textContent

  // wikiArtistBio: the three exact URLs, in order
  const MB = "a74b1b7f-71a5-4011-9441-d0b5e4122711";
  reset();
  answers.push({ status: 200, body: { query: { search: [{ title: "Q44190" }] } } },
    { status: 200, body: { entities: { Q44190: { sitelinks: { enwiki: { title: "Radio head" } } } } } },
    { status: 200, body: S });
  assert.equal((await wikiArtistBio(MB, "es")).title, "Radiohead");
  assert.equal(asked[0], "https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement%3AP434%3D" + MB + "&srlimit=1&format=json&origin=*");
  assert.equal(asked[1], "https://www.wikidata.org/w/api.php?action=wbgetentities&ids=Q44190&props=sitelinks&sitefilter=eswiki%7Cenwiki&format=json&origin=*");
  assert.equal(asked[2], "https://en.wikipedia.org/api/rest_v1/page/summary/Radio_head");
  // English only asks for enwiki; a title with a slash or a question mark is encoded
  reset();
  answers.push({ status: 200, body: { query: { search: [{ title: "Q2" }] } } },
    { status: 200, body: { entities: { Q2: { sitelinks: { enwiki: { title: "AC/DC?" } } } } } },
    { status: 200, body: S });
  await wikiArtistBio(MB, "en");
  assert.match(asked[1], /sitefilter=enwiki&/);
  assert.equal(asked[2], "https://en.wikipedia.org/api/rest_v1/page/summary/AC%2FDC%3F");

  // the bio is always in English, like the rest of the app, whatever the browser's language
  reset(); setNav({ language: "es-AR" });
  answers.push({ status: 200, body: { query: { search: [{ title: "Q44190" }] } } },
    { status: 200, body: { entities: { Q44190: { sitelinks: { enwiki: { title: "Radiohead" }, eswiki: { title: "Radiohead" } } } } } },
    { status: 200, body: S });
  await wikiArtistBio(MB);
  assert.match(asked[1], /sitefilter=enwiki&/);
  assert.equal(asked[2], "https://en.wikipedia.org/api/rest_v1/page/summary/Radiohead");
  setNav(undefined);

  // a definite none resolves null, and stops early
  reset(); answers.push({ status: 200, body: { query: { search: [] } } });
  assert.equal(await wikiArtistBio(MB, "en"), null); assert.equal(asked.length, 1);
  reset(); assert.equal(await wikiArtistBio("not-an-mbid", "en"), null); assert.equal(asked.length, 0);
  reset(); answers.push({ status: 200, body: { query: { search: [{ title: "Q1" }] } } }, { status: 200, body: { entities: { Q1: { sitelinks: {} } } } });
  assert.equal(await wikiArtistBio(MB, "en"), null); assert.equal(asked.length, 2);
  reset(); answers.push({ status: 200, body: { query: { search: [{ title: "Q1" }] } } }, { status: 200, body: SL }, { status: 404, body: {} });
  assert.equal(await wikiArtistBio(MB, "en"), null);

  // busy or failing: throws (the caller does not cache it)
  reset(); answers.push({ status: 503, body: {} });
  await assert.rejects(wikiArtistBio(MB, "en"));
  reset(); answers.push({ status: 200, body: { query: { search: [{ title: "Q1" }] } } }, { status: 429, body: {} });
  await assert.rejects(wikiArtistBio(MB, "en"));
  reset(); answers.push({ status: 200, body: { query: { search: [{ title: "Q1" }] } } }, { status: 200, body: SL }, { status: 500, body: {} });
  await assert.rejects(wikiArtistBio(MB, "en"));

  console.log("wikipedia: ok");
})().catch(e => { console.error(e); process.exit(1); });
