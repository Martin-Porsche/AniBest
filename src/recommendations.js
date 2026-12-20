const STATUS_WEIGHT = new Map([
  ['planned', 0.45],
  ['watching', 1],
  ['completed', 1.4],
])
const GENRE_LIMIT = 6
const SKIP_WEIGHT = 0.25
const SKIP_LIMIT = 1.25
const DIVERSE_PREFIX = 18

const GENRE_ALIASES = new Map([
  ['akcni', 'action'], ['dobrodruzne', 'adventure'], ['komedie', 'comedy'],
  ['horor', 'horror'], ['mysteriozni', 'mystery'], ['psychologicke', 'psychological'],
  ['romantika', 'romance'], ['scifi', 'science-fiction'], ['sci-fi', 'science-fiction'],
  ['ze-zivota', 'slice-of-life'], ['sportovni', 'sports'], ['sport', 'sports'],
  ['nadprirozene', 'supernatural'],
])
const GENERIC_GENRES = new Set([
  'anime', 'serial', 'tv', 'film', 'movie', 'special', 'ona', 'ova', 'music',
  'hudebni', 'unknown', 'neznamy', 'bez-zanru', 'podrobnosti-nejsou-dostupne',
])

function genreKeys(value) {
  const genre = typeof value === 'string' || Array.isArray(value) ? value : value?.genre
  const labels = Array.isArray(genre) ? genre : [genre]
  const keys = new Set()
  for (const label of labels) {
    if (typeof label !== 'string') continue
    for (const part of label.split(/[,;|/]/u)) {
      const slug = part.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
      const key = GENRE_ALIASES.get(slug) ?? slug
      if (key && !GENERIC_GENRES.has(key)) keys.add(key)
      if (keys.size === 3) return [...keys]
    }
  }
  return [...keys]
}

function libraryWeight({ status, rating }) {
  const base = STATUS_WEIGHT.get(status)
  if (base === undefined) return 0
  if (!Number.isInteger(rating) || rating < 1 || rating > 10) return base
  // Explicit dislikes beat the fact that a show was completed.
  if (rating <= 5) return (rating - 5) * 0.8
  if (rating === 6) return base * 0.4
  return base * 0.5 + (rating - 5) * 0.8
}

function genreScores(entries, skippedAnime, lookup) {
  const weights = new Map()
  const savedIds = new Set()
  function weightFor(genre) {
    if (!weights.has(genre)) weights.set(genre, { likes: 0, dislikes: 0, skips: 0 })
    return weights.get(genre)
  }
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = entry?.anime_id
    if (typeof id !== 'string' || !id || savedIds.has(id)) continue
    savedIds.add(id)
    const weight = libraryWeight(entry)
    if (!weight) continue
    const snapshotGenres = genreKeys(entry.anime)
    const genres = snapshotGenres.length ? snapshotGenres
      : genreKeys(typeof lookup === 'function' ? lookup(id, entry.anime) : undefined)
    for (const genre of genres) {
      const contribution = weight / genres.length
      const totals = weightFor(genre)
      if (contribution > 0) totals.likes = Math.min(GENRE_LIMIT, totals.likes + contribution)
      else totals.dislikes = Math.min(GENRE_LIMIT, totals.dislikes - contribution)
    }
  }

  const skips = skippedAnime instanceof Map ? skippedAnime
    : Array.isArray(skippedAnime) ? skippedAnime.map((anime) => [anime?.id, anime]) : []
  const skippedIds = new Set()
  for (const [id, anime] of skips) {
    if (typeof id !== 'string' || !id || skippedIds.has(id) || savedIds.has(id)) continue
    skippedIds.add(id)
    const genres = genreKeys(anime)
    for (const genre of genres) {
      const totals = weightFor(genre)
      totals.skips = Math.min(SKIP_LIMIT, totals.skips + SKIP_WEIGHT / genres.length)
    }
  }
  const scores = new Map()
  for (const [genre, totals] of weights) {
    const affinity = totals.likes - totals.dislikes - totals.skips
    if (Math.abs(affinity) > 1e-8) scores.set(genre, affinity)
  }
  return scores
}

export function rankRecommendations(items, entries = [], skippedAnime = new Map(), lookup, recentDecisions = []) {
  if (items.length < 2) return [...items]
  const scores = genreScores(entries, skippedAnime, lookup)
  if (!scores.size) return [...items]

  const remaining = items.map((item, index) => {
    const genres = genreKeys(item)
    const affinity = genres.length
      ? genres.reduce((total, genre) => total + (scores.get(genre) ?? 0), 0) / genres.length
      : 0
    // Keep a small preference for the provider's original order when tastes are close.
    return { item, index, genre: genres[0] ?? '', affinity, score: affinity + 0.72 / (1 + index / 10) }
  })
  if (!remaining.some(({ affinity }) => Math.abs(affinity) > 1e-8)) return [...items]
  remaining.sort((a, b) => b.score - a.score || a.index - b.index)

  // The head is recalculated after every swipe. Remember the last real decisions
  // so an alternate is actually shown after a same-genre streak.
  const [previousGenre, latestGenre] = (Array.isArray(recentDecisions) ? recentDecisions.slice(-2) : [])
    .map((decision) => genreKeys(decision?.anime ?? decision)[0])
  const repeatedGenre = previousGenre && previousGenre === latestGenre ? latestGenre : ''
  const result = []
  function alternative(excludedGenre) {
    return remaining.findIndex(({ genre, affinity }) => genre && genre !== excludedGenre && affinity >= 0)
  }
  while (remaining.length && result.length < DIVERSE_PREFIX) {
    const nextGenre = remaining[0].genre
    const firstAfterStreak = !result.length && repeatedGenre === nextGenre
    const thirdOfSameGenre = result.length >= 2 && result.at(-1).genre === nextGenre && result.at(-2).genre === nextGenre
    const alternate = nextGenre && (firstAfterStreak || thirdOfSameGenre) ? alternative(nextGenre) : -1
    result.push(remaining.splice(alternate > 0 ? alternate : 0, 1)[0])
  }
  return [...result, ...remaining].map(({ item }) => item)
}
