import test from "node:test";
import assert from "node:assert/strict";
import { catalog, catalogSearch, filterDiscovery, normalizeCatalogAnime, normalizeEntry, statuses } from "../src/domain.js";

test("the demonstration catalog has eight distinct and complete entries", () => {
  assert.equal(catalog.length, 8);
  assert.equal(new Set(catalog.map(({ id }) => id)).size, catalog.length);
  for (const { id, title, genre, episodes, description, accent } of catalog) {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(title && genre && description);
    assert.ok(Number.isInteger(episodes) && episodes > 0);
    assert.match(accent, /^#[a-f0-9]{6}$/i);
  }
  assert.deepEqual(statuses, { planned: "Chci vidět", watching: "Sleduju", completed: "Dokoukáno" });
});

test("discovery removes saved entries in any state and skipped entries without changing order", () => {
  const [planned, watching, completed, skipped, ...remaining] = catalog;
  const entries = Object.freeze([
    Object.freeze({ anime_id: planned.id, status: "planned" }),
    Object.freeze({ anime_id: watching.id, status: "watching" }),
    Object.freeze({ anime_id: completed.id, status: "completed" }),
  ]);
  assert.deepEqual(filterDiscovery(catalog, entries, new Set([planned.id, skipped.id])), remaining);
  assert.deepEqual(filterDiscovery(catalog, [], [skipped.id]), catalog.filter(({ id }) => id !== skipped.id));
  assert.deepEqual(filterDiscovery(catalog), catalog);
});

test("catalog search handles Czech accents, case, punctuation, and different fields", () => {
  assert.deepEqual(catalogSearch(catalog, "  SESTE NEBE  ").map(({ id }) => id), ["seste-nebe"]);
  assert.deepEqual(catalogSearch(catalog, "sci fi orbitalni").map(({ id }) => id), ["orbitalni-kavarna"]);
  assert.deepEqual(catalogSearch(catalog, "volejbalovy klub").map(({ id }) => id), ["posledni-podani"]);
  assert.deepEqual(catalogSearch(catalog, "neexistujici anime"), []);
  assert.deepEqual(catalogSearch(catalog, "  "), catalog);
});

const entry = { anime_id: "seste-nebe", status: "completed" };

test("entry normalization produces only the persisted fields", () => {
  assert.deepEqual(normalizeEntry({ ...entry, anime_id: " seste-nebe ", rating: " 10 ", note: " Výborné. ", id: "ignored" }), {
    anime_id: "seste-nebe", status: "completed", rating: 10, note: "Výborné.",
  });
  assert.equal(normalizeEntry({ ...entry, rating: 1 }).rating, 1);
  for (const rating of [undefined, null, "", "   "]) {
    assert.deepEqual(normalizeEntry({ ...entry, rating }), { ...entry, rating: null, note: "" });
  }
});

test("entry validation rejects invalid status, ID, rating, and notes longer than 1000 characters", () => {
  assert.throws(() => normalizeEntry({ ...entry, anime_id: " " }), /Vyberte anime/);
  assert.throws(() => normalizeEntry({ ...entry, status: "toString" }), /stav sledování/);
  for (const rating of [0, 11, 6.5, "6.5", "1e1", "0x8", Infinity, NaN, true, []]) {
    assert.throws(() => normalizeEntry({ ...entry, rating }), /od 1 do 10/);
  }
  assert.throws(() => normalizeEntry({ ...entry, note: 123 }), /musí být text/);
  assert.equal(normalizeEntry({ ...entry, note: "ě".repeat(1000) }).note.length, 1000);
  assert.throws(() => normalizeEntry({ ...entry, note: "ě".repeat(1001) }), /1 000 znaků/);
});

const kitsu = {
  id: "kitsu-1555",
  title: " Neon  Genesis ",
  genre: "TV",
  episodes: 26,
  description: "Dlouhý\npopis.",
  poster: "https://media.kitsu.app/anime/poster_images/1555/medium.jpg?1710000000",
  sourceUrl: "https://kitsu.app/anime/neon-genesis",
  ignored: "discarded",
};

test("Kitsu snapshots allow only the expected bounded fields", () => {
  assert.deepEqual(normalizeCatalogAnime(kitsu), {
    id: "kitsu-1555", title: "Neon Genesis", genre: "TV", episodes: 26, description: "Dlouhý popis.",
    poster: kitsu.poster, sourceUrl: kitsu.sourceUrl, accent: "#586f75",
  });
  assert.equal(normalizeCatalogAnime({ ...kitsu, episodes: 0 }).episodes, null);
  assert.equal(normalizeCatalogAnime({ ...kitsu, episodes: "12" }).episodes, null);
  assert.equal([...normalizeCatalogAnime({ ...kitsu, description: "🌙".repeat(1450) }).description].length, 1400);
  assert.equal(normalizeCatalogAnime({ ...kitsu, title: " " }), null);
  for (const id of ["kitsu-0", "kitsu-0001", "kitsu-1-extra", "legacy-slug"]) {
    assert.equal(normalizeCatalogAnime({ ...kitsu, id }), null);
  }
  assert.equal(normalizeCatalogAnime({ ...kitsu, sourceUrl: "https://kitsu.app/not-anime/example" }).sourceUrl, undefined);
});

test("unknown image origins, userinfo, vector images and non-HTTPS are discarded", () => {
  for (const poster of [
    "https://media.kitsu.app.example.invalid/poster.jpg",
    "https://user@media.kitsu.app/poster.jpg",
    "https://media.kitsu.app@other.example.invalid/poster.jpg",
    "https://media.kitsu.app/poster.svg",
    "https://media.kitsu.app/poster.jpg.svg",
    "https://media.kitsu.app/poster.jpg?format=svg",
    "http://media.kitsu.app/poster.jpg",
    "data:image/svg+xml,<svg/>",
  ]) {
    assert.equal(normalizeCatalogAnime({ ...kitsu, poster }).poster, null, poster);
  }
  assert.equal(normalizeCatalogAnime({ ...kitsu, poster: undefined }).poster, null);
});

test("watchlist keeps notes on invalid or mismatched snapshots and attaches matching ones", () => {
  const saved = { anime_id: "kitsu-1555", status: "completed", rating: 7, note: "Keep this." };
  assert.deepEqual(normalizeEntry({ ...saved, anime: kitsu }), { ...saved, anime: normalizeCatalogAnime(kitsu) });
  assert.deepEqual(normalizeEntry({ ...saved, anime: { ...kitsu, id: "kitsu-1556" } }), saved);
  assert.deepEqual(normalizeEntry({ ...saved, anime: { ...kitsu, title: "" } }), saved);
  assert.deepEqual(normalizeEntry(saved), saved);
});
