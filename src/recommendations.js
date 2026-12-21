const STATUS_WEIGHT = new Map([
  ['planned', 0.45],
  ['watching', 1],
  ['completed', 1.4],
])
const GENRE_LIMIT = 6
const SKIP_WEIGHT = 0.25
const SKIP_LIMIT = 1.25
const DIVERSE_PREFIX = 18
const COLD_BAND = 12
const DIVERSITY_LOOKAHEAD = 16
const AVERSION_THRESHOLD = -1.5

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
    for (const part of label.split(/[,;|/+&]/u)) {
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

function genreScores(entries, skippedAnime, lookup, recentDecisions) {
  const weights = new Map()
  const saved = new Map()
  function weightFor(genre) {
    if (!weights.has(genre)) weights.set(genre, { likes: 0, dislikes: 0, skips: 0, fresh: 0 })
    return weights.get(genre)
  }
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = entry?.anime_id
    if (typeof id !== 'string' || !id || saved.has(id)) continue
    saved.set(id, { entry, genres: [] })
    const weight = libraryWeight(entry)
    if (!weight) continue
    const snapshotGenres = genreKeys(entry.anime)
    const genres = snapshotGenres.length ? snapshotGenres
      : genreKeys(typeof lookup === 'function' ? lookup(id, entry.anime) : undefined)
    saved.get(id).genres = genres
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
    if (typeof id !== 'string' || !id || skippedIds.has(id) || saved.has(id)) continue
    skippedIds.add(id)
    const genres = genreKeys(anime)
    for (const genre of genres) {
      const totals = weightFor(genre)
      totals.skips = Math.min(SKIP_LIMIT, totals.skips + SKIP_WEIGHT / genres.length)
    }
  }
  // A fresh confirmed save is stronger than an old plan, never stronger than a rating.
  // Use only the strongest recent boost per genre so repeated saves cannot stack it.
  const decisions = Array.isArray(recentDecisions) ? recentDecisions.slice(-2).reverse() : []
  decisions.forEach((decision, index) => {
    if (decision?.action !== 'save') return
    const match = saved.get(decision.anime?.id)
    if (match?.entry.status !== 'planned' || match.entry.rating != null) return
    const genres = match.genres.length ? match.genres : genreKeys(decision.anime)
    for (const genre of genres) {
      const totals = weightFor(genre)
      totals.fresh = Math.max(totals.fresh, (index === 0 ? 0.85 : 0.40) / genres.length)
    }
  })
  const scores = new Map()
  for (const [genre, totals] of weights) {
    const affinity = Math.min(GENRE_LIMIT, totals.likes + totals.fresh) - totals.dislikes - totals.skips
    if (Math.abs(affinity) > 1e-8) scores.set(genre, affinity)
  }
  return scores
}

function uniqueItems(items) {
  const seen = new Set()
  return items.filter((item) => {
    const id = item?.id
    if (typeof id !== 'string' || !id) return true
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

function scoreCandidates(items, scores, protectAversion) {
  return items.map((item, index) => {
    const genres = genreKeys(item)
    const affinities = genres.map((genre) => scores.get(genre) ?? 0)
    const mean = affinities.length ? affinities.reduce((total, value) => total + value, 0) / affinities.length : 0
    const worst = Math.min(0, ...affinities)
    const hasAversion = protectAversion && worst <= AVERSION_THRESHOLD
    // Do not let a strongly disliked genre disappear into the other genre scores.
    // The skip-only cap is milder than the aversion threshold.
    const blendPenalty = hasAversion && affinities.length > 1 ? Math.min(2.4, -worst * 0.72) : 0
    return { item, index, genre: genres[0] ?? '', affinity: mean - blendPenalty, hasAversion }
  })
}

function affinitiesDiffer(candidates) {
  return candidates.length > 1 && candidates.some(({ affinity }) => Math.abs(affinity - candidates[0].affinity) > 1e-8)
}

export function hasRecommendationSignals(items, entries = [], skippedAnime = new Map(), lookup, recentDecisions = []) {
  if (items.length < 2) return false
  const scores = genreScores(entries, skippedAnime, lookup, recentDecisions)
  return scores.size > 0 && affinitiesDiffer(scoreCandidates(uniqueItems(items), scores, true))
}

function sessionVariation(item, index, seed) {
  // A small deterministic UX mixer: the same title and session keep the same variation.
  const key = typeof item?.id === 'string' && item.id ? item.id : 'position-' + index
  let value = seed
  for (let i = 0; i < key.length; i++) value = Math.imul(value ^ key.charCodeAt(i), 31)
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b)
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b)
  return ((value ^ (value >>> 16)) >>> 0) / 0x100000000
}

export function recommendationDeck(items, entries = [], skippedAnime = new Map(), lookup, recentDecisions = [], seed) {
  const seeded = Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff
  const choices = seeded ? uniqueItems(items) : items
  if (choices.length < 2) return { items: [...choices], hasSignals: false }
  const scores = genreScores(entries, skippedAnime, lookup, seeded ? recentDecisions : [])
  if (!seeded && !scores.size) return { items: [...choices], hasSignals: false }

  const remaining = scoreCandidates(choices, scores, seeded)
  const hasSignals = affinitiesDiffer(remaining)
  if (!seeded && !remaining.some(({ affinity }) => Math.abs(affinity) > 1e-8)) {
    return { items: [...choices], hasSignals: false }
  }
  for (const candidate of remaining) {
    const { item, index, affinity } = candidate
    const variation = seeded ? sessionVariation(item, index, seed) : 0
    candidate.score = seeded && !hasSignals
      // Shuffle within a provider page-sized band, not across the whole catalog.
      ? -Math.floor(index / COLD_BAND) + variation
      : affinity + 0.72 / (1 + index / 10) + variation * 0.24
  }
  remaining.sort((a, b) => b.score - a.score || a.index - b.index)

  // The head is recalculated after every swipe. Remember the last real decisions
  // so an alternate is actually shown after a same-genre streak.
  const [previous, latest] = (Array.isArray(recentDecisions) ? recentDecisions.slice(-2) : [])
    .map((decision) => decision?.anime ?? decision)
  const previousGenre = genreKeys(previous)[0]
  const latestGenre = genreKeys(latest)[0]
  const sameTitle = seeded && previous?.id && previous.id === latest?.id
  const repeatedGenre = !sameTitle && previousGenre && previousGenre === latestGenre ? latestGenre : ''
  const result = []
  function alternative(excludedGenre) {
    const limit = seeded ? Math.min(DIVERSITY_LOOKAHEAD, remaining.length) : remaining.length
    for (let index = 1; index < limit; index++) {
      const { genre, affinity, hasAversion } = remaining[index]
      if (genre && genre !== excludedGenre && affinity >= 0 && !hasAversion) return index
    }
    return -1
  }
  while (remaining.length && result.length < DIVERSE_PREFIX) {
    const nextGenre = remaining[0].genre
    const firstAfterStreak = !result.length && repeatedGenre === nextGenre
    const thirdOfSameGenre = result.length >= 2 && result.at(-1).genre === nextGenre && result.at(-2).genre === nextGenre
    const alternate = nextGenre && (firstAfterStreak || thirdOfSameGenre) ? alternative(nextGenre) : -1
    result.push(remaining.splice(alternate > 0 ? alternate : 0, 1)[0])
  }
  return { items: [...result, ...remaining].map(({ item }) => item), hasSignals }
}

export function rankRecommendations(items, entries = [], skippedAnime = new Map(), lookup, recentDecisions = [], seed) {
  return recommendationDeck(items, entries, skippedAnime, lookup, recentDecisions, seed).items
}
