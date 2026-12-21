import { tr } from "./i18n.js";

export const catalog = [
  {
    id: "seste-nebe",
    title: "Šesté nebe",
    genre: "Fantasy",
    episodes: 12,
    description: "Poslíček na létající poště objeví dopis adresovaný hvězdě, která už dávno zhasla.",
    accent: "#aa85e9",
  },
  {
    id: "nocni-linka",
    title: "Noční linka",
    genre: "Mysteriózní",
    episodes: 8,
    description: "Poslední autobus odváží cestující na místa, kam se už léta neodvažují vrátit.",
    accent: "#78b4cf",
  },
  {
    id: "more-z-papiru",
    title: "Moře z papíru",
    genre: "Dobrodružné",
    episodes: 13,
    description: "Dvě sestry postaví papírovou loď a vyrazí napravit chybu na mapě svého světa.",
    accent: "#6dc2a9",
  },
  {
    id: "orbitalni-kavarna",
    title: "Orbitální kavárna",
    genre: "Sci-fi",
    episodes: 12,
    description: "Baristka v kavárně na oběžné dráze zjišťuje, proč její hosté přicházejí z různých let.",
    accent: "#629be5",
  },
  {
    id: "posledni-podani",
    title: "Poslední podání",
    genre: "Sportovní",
    episodes: 24,
    description: "Dva bývalí rivalové mají jedno léto na to, aby spolu udrželi malý volejbalový klub.",
    accent: "#e6a56c",
  },
  {
    id: "dva-listky-na-leto",
    title: "Dva lístky na léto",
    genre: "Romance",
    episodes: 10,
    description: "Každý pátek sedí naproti sobě ve vlaku. Osloví se až ve chvíli, kdy má jejich linka skončit.",
    accent: "#d991b5",
  },
  {
    id: "dum-pro-tri-duchy",
    title: "Dům pro tři duchy",
    genre: "Komedie",
    episodes: 12,
    description: "Student získá podezřele levný pokoj. Tři spolubydlící netuší, že je jako jediný vidí.",
    accent: "#cfba69",
  },
  {
    id: "tisice-podob-ticha",
    title: "Tisíce podob ticha",
    genre: "Drama",
    episodes: 11,
    description: "Mladá zvukařka se vrací domů, aby nahrála zvuky městečka před zatopením zdejšího údolí.",
    accent: "#99aaa8",
  },
];

export const statuses = Object.freeze({
  planned: "Chci vidět",
  watching: "Sleduju",
  completed: "Dokoukáno",
});

const englishStatusLabels = Object.freeze({
  planned: "Plan to watch",
  watching: "Watching",
  completed: "Completed",
});

/** Localized display name; the persisted status key stays the same. */
export function statusLabel(status) {
  return Object.hasOwn(statuses, status) ? tr(statuses[status], englishStatusLabels[status]) : "";
}

export function filterDiscovery(items, entries = [], skipped = []) {
  const excluded = new Set(skipped);
  for (const entry of entries) {
    if (entry?.anime_id) excluded.add(entry.anime_id);
  }
  return items.filter(({ id }) => !excluded.has(id));
}

function searchText(value) {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function catalogSearch(items, query = "") {
  const normalized = searchText(query);
  if (!normalized) return [...items];
  const terms = normalized.split(" ");
  return items.filter(({ title, genre, description }) => {
    const text = searchText([title, genre, description].join(" "));
    return terms.every((term) => text.includes(term));
  });
}

const maxEpisodeCount = 9999;

function isKnownEpisodeCount(count) {
  return Number.isInteger(count) && count >= 1 && count <= maxEpisodeCount;
}

export function episodeProgressLimit(anime) {
  const count = anime?.episodes;
  return isKnownEpisodeCount(count) ? count : maxEpisodeCount;
}

function parsedWatchedEpisodes(value) {
  const text = typeof value === "string" ? value.trim() : null;
  if (value == null || text === "") return null;
  const count = typeof value === "number" ? value : text != null && /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(count) || count < 0 || count > maxEpisodeCount) return undefined;
  return count === 0 ? 0 : count;
}

export function normalizeWatchedEpisodes(value) {
  const count = parsedWatchedEpisodes(value);
  if (count === undefined) {
    throw new RangeError(tr(
      "Počet zhlédnutých dílů musí být celé číslo od 0 do 9 999.",
      "Watched episodes must be a whole number from 0 to 9,999.",
    ));
  }
  return count;
}

const catalogId = /^kitsu-[1-9][0-9]{0,15}$/;
const posterPattern = /^https:\/\/media\.kitsu\.app\/[a-z0-9_./-]+\.(?:avif|gif|jpe?g|png|webp)(?:\?[0-9]{1,20})?$/i;
const sourcePattern = /^https:\/\/kitsu\.app\/anime\/[a-z0-9][a-z0-9-]{0,159}\/?$/i;

function catalogText(value, limit) {
  if (typeof value !== "string") return "";
  const text = value.slice(0, limit * 4).replace(/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+/gu, " ").replace(/\s+/g, " ").trim();
  return [...text].slice(0, limit).join("").trimEnd();
}

function catalogUrl(value, pattern, limit) {
  if (typeof value !== "string" || value.length > limit + 32) return null;
  const text = value.trim();
  if (text.length > limit || !pattern.test(text)) return null;
  try {
    return new URL(text).href;
  } catch {
    return null;
  }
}

export function normalizeCatalogAnime(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const id = typeof input.id === "string" ? input.id.trim() : "";
  const title = catalogText(input.title, 160);
  if (!catalogId.test(id) || !title) return null;

  const episodes = isKnownEpisodeCount(input.episodes) ? input.episodes : null;
  const sourceUrl = catalogUrl(input.sourceUrl, sourcePattern, 260);
  return {
    id,
    title,
    genre: catalogText(input.genre, 100),
    episodes,
    description: catalogText(input.description, 1400),
    poster: catalogUrl(input.poster, posterPattern, 500),
    ...(sourceUrl ? { sourceUrl } : {}),
    accent: "#586f75",
  };
}

export function normalizeEntry(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Chybí údaje o anime.");
  }

  const { anime_id, status, rating, note } = input;
  if (typeof anime_id !== "string" || !anime_id.trim()) {
    throw new TypeError("Vyberte anime.");
  }
  if (typeof status !== "string" || !Object.hasOwn(statuses, status)) {
    throw new TypeError("Vyberte platný stav sledování.");
  }

  const value = typeof rating === "string" ? rating.trim() : rating;
  let normalizedRating = null;
  if (value !== null && value !== undefined && value !== "") {
    if (typeof value === "number") {
      normalizedRating = value;
    } else if (typeof value === "string" && /^\d+$/.test(value)) {
      normalizedRating = Number(value);
    }
    if (!Number.isInteger(normalizedRating) || normalizedRating < 1 || normalizedRating > 10) {
      throw new RangeError("Hodnocení musí být celé číslo od 1 do 10.");
    }
  }

  if (note != null && typeof note !== "string") {
    throw new TypeError("Poznámka musí být text.");
  }
  const normalizedNote = note?.trim() ?? "";
  if (normalizedNote.length > 1000) {
    throw new RangeError("Poznámka může mít nejvýše 1 000 znaků.");
  }

  const entry = { anime_id: anime_id.trim(), status, rating: normalizedRating, note: normalizedNote };
  if (Object.hasOwn(input, "watched_episodes")) {
    const count = parsedWatchedEpisodes(input.watched_episodes);
    if (count !== undefined) entry.watched_episodes = count;
  }
  const anime = normalizeCatalogAnime(input.anime);
  if (anime?.id === entry.anime_id) entry.anime = anime;
  return entry;
}
