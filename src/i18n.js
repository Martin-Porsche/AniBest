const guestKey = 'anibest:guest-locale:v1'

export let currentLocale = 'en'
export const normalizeLocale = (locale) => locale === 'cs' || locale === 'en' ? locale : null
export const tr = (cs, en) => currentLocale === 'cs' ? cs : en

export function readGuestLocale() {
  try { return normalizeLocale(globalThis.localStorage?.getItem(guestKey)) ?? 'en' }
  catch { return 'en' }
}

export function saveGuestLocale(locale) {
  if (!normalizeLocale(locale)) return false
  try {
    globalThis.localStorage.setItem(guestKey, locale)
    return true
  } catch { return false }
}

export function setLocale(locale) {
  currentLocale = normalizeLocale(locale) ?? 'en'
  const doc = globalThis.document
  if (doc) {
    doc.documentElement.lang = currentLocale
    const skip = doc.querySelector('.skip-link')
    if (skip) skip.textContent = tr('Přeskočit na obsah', 'Skip to content')
    const description = doc.querySelector('meta[name="description"]')
    if (description) description.content = tr('AniBest: osobní knihovna anime a objevování nových titulů.', 'AniBest: your anime library and a place to discover new titles.')
  }
  return currentLocale
}

const genres = new Map([
  ['Akční', 'Action'], ['Dobrodružné', 'Adventure'], ['Komedie', 'Comedy'], ['Drama', 'Drama'],
  ['Fantasy', 'Fantasy'], ['Horor', 'Horror'], ['Mysteriózní', 'Mystery'], ['Psychologické', 'Psychological'],
  ['Romance', 'Romance'], ['Sci-fi', 'Sci-fi'], ['Ze života', 'Slice of Life'],
  ['Sportovní', 'Sports'], ['Nadpřirozené', 'Supernatural'], ['Thriller', 'Thriller'],
  ['Seriál', 'Series'], ['Film', 'Movie'], ['Speciál', 'Special'], ['Hudební', 'Music'],
  ['Podrobnosti nejsou dostupné', 'Details not available'],
])

export const localizeGenre = (genre) => currentLocale === 'en' ? genres.get(genre) ?? genre : genre
const demoSynopses = new Map([
  ['seste-nebe', 'A courier at a flying post office discovers a letter addressed to a star that went dark years ago.'],
  ['nocni-linka', 'The last bus takes passengers to places they thought they had left behind.'],
  ['more-z-papiru', 'Two sisters build a paper boat and set out to fix a mistake on the map of their world.'],
  ['orbitalni-kavarna', 'A barista on a space station discovers that her guests come from different years.'],
  ['posledni-podani', 'Two former rivals have one summer to save a small volleyball club.'],
  ['dva-listky-na-leto', 'Every Friday they sit across from each other on a train. They only start talking when the line is about to close.'],
  ['dum-pro-tri-duchy', 'A student finds a suspiciously cheap room. His three roommates have no idea he is the only one who can see them.'],
  ['tisice-podob-ticha', 'A young sound engineer returns home to record the sounds of a town before the valley floods.'],
])

export const localizeSynopsis = (anime) => (currentLocale === 'en' ? demoSynopses.get(anime?.id) : undefined) ?? anime?.description ?? ''

export function episodeProgressLabel(watched, total) {
  const numbers = new Intl.NumberFormat(currentLocale)
  const seen = numbers.format(watched)
  if (total == null) return tr('Zhlédnuté díly: ' + seen, 'Episodes watched: ' + seen)
  const all = numbers.format(total)
  return tr('Zhlédnuté díly: ' + seen + ' z ' + all, 'Episodes watched: ' + seen + ' of ' + all)
}
