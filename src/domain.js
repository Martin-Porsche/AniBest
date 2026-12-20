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

  return { anime_id: anime_id.trim(), status, rating: normalizedRating, note: normalizedNote };
}
