const ENDPOINT = 'https://kitsu.app/api/edge/anime'
const PAGE_SIZE = 12
const MAX_PAGE = 1000
const QUERY_LIMIT = 80
const TIMEOUT_MS = 5000
const RETRY_DELAY_MS = 250
const CATALOG_ACCENT = '#586f75'
const THEME_CATEGORIES = new Map([
  ['isekai', ['isekai']], ['romantic-comedy', ['romance', 'comedy']],
  ['school-life', ['school-life']], ['supernatural', ['supernatural']], ['mecha', ['mecha']],
])
export const catalogFilters = Object.freeze({
  genre: Object.freeze(['all', 'action', 'adventure', 'comedy', 'drama', 'fantasy', 'horror', 'mystery', 'romance', 'science-fiction', 'slice-of-life', 'sports', ...THEME_CATEGORIES.keys()]),
  age: Object.freeze(['all', 'G', 'PG', 'R']),
  sort: Object.freeze(['popular', 'recent', 'rated']),
})
const ALLOWED_AGE_RATINGS = new Set(catalogFilters.age.slice(1))
const SORT_KEYS = new Map([
  ['popular', 'popularityRank'], ['recent', '-startDate'], ['rated', 'ratingRank'],
])
const RELEASED_STATUSES = new Set(['current', 'finished'])
const EXCLUDED_CATEGORIES = new Set(['adult', 'erotica', 'explicit-sex', 'hentai', 'pornography'])
const SUBTYPES = new Map([['TV', 'Seriál'], ['movie', 'Film'], ['special', 'Speciál'], ['music', 'Hudební']])
const GENRES = new Map([
  ['action', 'Akční'], ['adventure', 'Dobrodružné'], ['comedy', 'Komedie'],
  ['drama', 'Drama'], ['fantasy', 'Fantasy'], ['horror', 'Horor'],
  ['mystery', 'Mysteriózní'], ['psychological', 'Psychologické'], ['romance', 'Romance'],
  ['science-fiction', 'Sci-fi'], ['sci-fi', 'Sci-fi'], ['slice-of-life', 'Ze života'],
  ['sports', 'Sportovní'], ['supernatural', 'Nadpřirozené'], ['thriller', 'Thriller'],
])

class CatalogError extends Error {
  constructor(message, retryDelay = null) {
    super(message)
    this.name = 'CatalogError'
    this.retryDelay = retryDelay
  }
}

function abortError(signal) {
  return signal.reason ?? new DOMException('Načítání bylo zrušené.', 'AbortError')
}

function ensureActive(signal) {
  if (signal?.aborted) throw abortError(signal)
}

function nextAttempt(response) {
  if (![408, 429, 500, 502, 503, 504].includes(response.status)) return null
  const retryAfter = response.headers.get('retry-after')
  if (!retryAfter) return RETRY_DELAY_MS
  const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
  if (!Number.isFinite(delay) || delay > 1000) return null
  return Math.max(RETRY_DELAY_MS, delay)
}

function pause(duration, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      reject(abortError(signal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, duration)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
  })
}

async function fetchPage(url, signal) {
  ensureActive(signal)
  const controller = new AbortController()
  const cancel = () => controller.abort(abortError(signal))
  const timeoutError = new CatalogError('Kitsu se neozvalo včas. Zkus to znovu.')
  const timer = setTimeout(() => controller.abort(timeoutError), TIMEOUT_MS)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    let response
    try {
      response = await fetch(url.href, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/vnd.api+json' },
        signal: controller.signal,
      })
    } catch {
      ensureActive(signal)
      if (controller.signal.aborted) throw controller.signal.reason
      throw new CatalogError('Ke katalogu Kitsu se nepodařilo připojit.', RETRY_DELAY_MS)
    }
    ensureActive(signal)
    if (!response.ok) {
      throw new CatalogError('Katalog Kitsu teď není dostupný. Zkus to znovu.', nextAttempt(response))
    }
    let payload
    try {
      payload = await response.json()
    } catch {
      ensureActive(signal)
      if (controller.signal.aborted) throw controller.signal.reason
      throw new CatalogError('Kitsu vrátilo nečitelný katalog. Zkus to znovu.')
    }
    ensureActive(signal)
    if (!payload || !Array.isArray(payload.data)) {
      throw new CatalogError('Kitsu vrátilo neúplný katalog. Zkus to znovu.')
    }
    return payload
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

function selectedFilters(input, defaultSort) {
  return {
    genre: catalogFilters.genre.includes(input?.genre) ? input.genre : 'all',
    age: catalogFilters.age.includes(input?.age) ? input.age : 'all',
    sort: catalogFilters.sort.includes(input?.sort) ? input.sort : defaultSort,
  }
}

function selectedCategories(genre) {
  return genre === 'all' ? [] : THEME_CATEGORIES.get(genre) || [genre]
}

function providerFilters({ age, genre, sort }) {
  const params = {}
  if (age !== 'all') params['filter[ageRating]'] = age
  if (genre !== 'all') params['filter[categories]'] = selectedCategories(genre).join(',')
  if (sort) params.sort = SORT_KEYS.get(sort)
  if (sort === 'recent') params['filter[status]'] = [...RELEASED_STATUSES].join(',')
  return params
}

async function fetchCatalog(params, signal) {
  const url = new URL(ENDPOINT)
  url.search = new URLSearchParams({
    'filter[ageRating]': 'G,PG,R',
    'page[limit]': String(PAGE_SIZE),
    'fields[anime]': 'ageRating,nsfw,canonicalTitle,titles,slug,posterImage,episodeCount,synopsis,subtype,categories' + (params['filter[status]'] ? ',status' : ''),
    'fields[categories]': 'title,slug',
    include: 'categories',
    ...params,
  })
  try {
    return await fetchPage(url, signal)
  } catch (error) {
    ensureActive(signal)
    if (!(error instanceof CatalogError) || error.retryDelay == null) throw error
    await pause(error.retryDelay, signal)
    return fetchPage(url, signal)
  }
}

function compactText(value, maxLength) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim()
  const glyphs = Array.from(text)
  return glyphs.length <= maxLength
    ? text
    : glyphs.slice(0, maxLength - 1).join('').trimEnd() + '…'
}

function posterUrl(value) {
  if (typeof value !== 'string' || value.length > 500 || !/^https:\/\/media\.kitsu\.app\//i.test(value)) return null
  try {
    const url = new URL(value)
    const path = decodeURIComponent(url.pathname)
    const raster = /^\/[a-z0-9_./-]+\.(?:avif|gif|jpe?g|png|webp)$/i.test(url.pathname)
    if (url.origin !== 'https://media.kitsu.app' || url.username || url.password || !raster || /\.svgz?(?:[./]|$)/i.test(path)) return null
    return url.origin + url.pathname
  } catch {
    return null
  }
}

function mapAnime(payload, filters) {
  const categorySource = Array.isArray(payload.included) ? payload.included : []
  const categories = new Map(categorySource.slice(0, PAGE_SIZE * 50)
    .filter((entry) => entry?.type === 'categories')
    .map(({ id, attributes }) => [id, attributes]))
  const items = new Map()
  const required = selectedCategories(filters.genre)
  for (const resource of payload.data.slice(0, PAGE_SIZE)) {
    const id = resource?.id
    const a = resource?.attributes
    if (resource?.type !== 'anime' || typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id) || !a) continue
    if (!ALLOWED_AGE_RATINGS.has(a.ageRating) || a.nsfw !== false) continue
    if (filters.age !== 'all' && a.ageRating !== filters.age) continue
    if (filters.sort === 'recent' && !RELEASED_STATUSES.has(a.status)) continue
    const related = resource.relationships?.categories?.data
    const tags = Array.isArray(related) ? related.map((category) => categories.get(category?.id)).filter(Boolean) : []
    if (tags.some(({ slug }) => EXCLUDED_CATEGORIES.has(slug))) continue
    if (!required.every((genre) => tags.some(({ slug }) => slug === genre))) continue
    const title = [a.canonicalTitle, a.titles?.en_jp, a.titles?.en, a.titles?.ja_jp]
      .map((value) => compactText(value, 160)).find(Boolean)
    if (!title) continue

    const genre = (!THEME_CATEGORIES.has(filters.genre) && GENRES.get(filters.genre))
      || tags.map(({ slug }) => GENRES.get(slug)).find(Boolean)
      || compactText(tags[0]?.title, 45)
      || SUBTYPES.get(a.subtype)
      || 'Anime'
    const poster = ['medium', 'small', 'large', 'original', 'tiny']
      .map((size) => posterUrl(a.posterImage?.[size])).find(Boolean) ?? null
    const slug = typeof a.slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(a.slug) && a.slug.length <= 160 ? a.slug : null
    const sourceUrl = slug ? 'https://kitsu.app/anime/' + slug : null
    const episodes = Number.isSafeInteger(a.episodeCount) && a.episodeCount > 0 && a.episodeCount <= 9999 ? a.episodeCount : null
    const animeId = 'kitsu-' + id

    if (!items.has(animeId)) {
      items.set(animeId, {
        id: animeId,
        title,
        genre,
        episodes,
        ageRating: a.ageRating,
        description: compactText(a.synopsis ?? a.description, 1000),
        poster,
        sourceUrl,
        accent: CATALOG_ACCENT,
      })
    }
  }
  return [...items.values()]
}

export async function searchAnime(query, { signal, filters } = {}) {
  ensureActive(signal)
  if (typeof query !== 'string') return []
  const words = query.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const text = Array.from(words.slice(0, QUERY_LIMIT * 2)).slice(0, QUERY_LIMIT).join('').trimEnd()
  if (Array.from(text).length < 2) return []
  const selection = selectedFilters(filters)
  const payload = await fetchCatalog({ ...providerFilters(selection), 'filter[text]': text, 'page[offset]': '0' }, signal)
  return mapAnime(payload, selection)
}

export async function discoverAnime(page = 1, { signal, filters } = {}) {
  ensureActive(signal)
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return { items: [], hasMore: false }
  const offset = (page - 1) * PAGE_SIZE
  const selection = selectedFilters(filters, 'popular')
  const payload = await fetchCatalog({ ...providerFilters(selection), 'page[offset]': String(offset) }, signal)
  const count = payload.meta?.count
  const hasMore = page < MAX_PAGE && payload.data.length > 0 && (
    Number.isSafeInteger(count) ? offset + payload.data.length < count : Boolean(payload.links?.next)
  )
  return { items: mapAnime(payload, selection), hasMore }
}
