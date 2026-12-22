import { filterSeriesOrder } from './series-order.js'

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

async function fetchPage(url, signal, single = false) {
  ensureActive(signal)
  const controller = new AbortController()
  const cancel = () => {
    clearTimeout(timer)
    controller.abort(abortError(signal))
  }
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
    if (!payload || (single ? payload.data?.type !== 'anime' : !Array.isArray(payload.data))) {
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

function catalogUrl(params, discover = false, id = null) {
  const url = new URL(id === null ? ENDPOINT : ENDPOINT + '/' + id)
  url.search = new URLSearchParams({
    ...(id === null ? { 'filter[ageRating]': 'G,PG,R', 'page[limit]': String(PAGE_SIZE) } : {}),
    'fields[anime]': 'ageRating,nsfw,canonicalTitle,titles,slug,posterImage,episodeCount,synopsis,subtype,categories' + (params['filter[status]'] || discover ? ',status' : '') + (discover ? ',startDate,mediaRelationships' : ''),
    'fields[categories]': 'title,slug',
    include: discover ? 'categories,mediaRelationships.destination' : 'categories',
    ...(discover ? { 'fields[mediaRelationships]': 'role,destination' } : {}),
    ...params,
  })
  return url
}

async function fetchCatalog(params, signal, discover = false) {
  const url = catalogUrl(params, discover)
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

const SERIES_SUBTYPES = new Set(['TV', 'ONA'])
const NON_SERIES_RELATIONS = new Set(['summary', 'recap', 'side_story', 'spin_off', 'parent_story', 'adaptation', 'alternative_version'])
const MAX_INCLUDED = PAGE_SIZE * 50
const MAX_SERIES_LINKS = 40
const SEASON_ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth']
const SEASON_WORD = /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season\b/iu
const SEASON_NUMBER = /\b(?:season|part|cour)\s*[:#-]?\s*([1-9]\d?)\b|\b([1-9]\d?)(?:st|nd|rd|th)\s+season\b|第\s*([1-9]\d?)\s*期/iu

function validAnimeId(id) {
  return typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id)
}

function boundedIncluded(payload) {
  return Array.isArray(payload.included) ? payload.included.slice(0, MAX_INCLUDED) : []
}

function boundedDiscoveryIncluded(payload) {
  const included = []
  let categories = 0
  let media = 0
  if (!Array.isArray(payload.included)) return included
  for (const resource of payload.included) {
    if (resource?.type === 'categories' && categories < MAX_INCLUDED) {
      included.push(resource)
      categories++
    } else if ((resource?.type === 'anime' || resource?.type === 'mediaRelationships') && media < MAX_INCLUDED) {
      included.push(resource)
      media++
    }
    if (categories === MAX_INCLUDED && media === MAX_INCLUDED) break
  }
  return included
}

const conflictingCategory = Symbol('conflicting catalog category')
const conflictingProhibitedCategory = Symbol('conflicting prohibited catalog category')
const prohibitedCategory = (category) => category === conflictingProhibitedCategory || EXCLUDED_CATEGORIES.has(category?.slug)
const rejectedCategory = (category) => category === conflictingCategory || prohibitedCategory(category)

function categoryIndex(included) {
  const tags = new Map()
  for (const entry of included) {
    if (entry?.type !== 'categories' || typeof entry.id !== 'string' || !entry.id) continue
    const { id, attributes } = entry
    if (!tags.has(id)) tags.set(id, attributes)
    else {
      const prior = tags.get(id)
      if (prior === conflictingCategory || prior === conflictingProhibitedCategory || prior?.slug !== attributes?.slug) {
        tags.set(id, prohibitedCategory(prior) || prohibitedCategory(attributes) ? conflictingProhibitedCategory : conflictingCategory)
      }
    }
  }
  return tags
}

function catalogTitle(attributes) {
  return [attributes.canonicalTitle, attributes.titles?.en_jp, attributes.titles?.en, attributes.titles?.ja_jp]
    .map((value) => compactText(value, 160)).find(Boolean)
}

function seriesBase(resource) {
  const a = resource?.attributes
  const title = a ? catalogTitle(a) : null
  const titleAliases = a ? [...new Set([a.titles?.en, a.titles?.en_us, a.titles?.en_jp, a.titles?.ja_jp]
    .map((value) => compactText(value, 160)).filter((alias) => alias && alias !== title))] : []
  const hints = [title, ...titleAliases].flatMap((alias) => {
    if (!alias) return []
    const numeric = alias.match(SEASON_NUMBER)
    if (numeric) return [Number(numeric[1] || numeric[2] || numeric[3])]
    const ordinal = alias.match(SEASON_WORD)?.[1]?.toLowerCase()
    return ordinal ? [SEASON_ORDINALS.indexOf(ordinal) + 1] : []
  })
  const startDate = typeof a?.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.startDate) ? a.startDate : null
  const subtype = typeof a?.subtype === 'string' && /^[a-z]{2,12}$/i.test(a.subtype) ? a.subtype : null
  return { title: title || null, titleAliases, seasonHint: hints.length ? Math.max(...hints) : null, startDate, subtype }
}

function seriesMetadata(resource, index, seenParentIds) {
  const base = seriesBase(resource)
  const links = resource?.relationships?.mediaRelationships?.data
  let seriesDataIncomplete = !Array.isArray(links) || links.length > MAX_SERIES_LINKS
  const edges = Array.isArray(links) ? links.slice(0, MAX_SERIES_LINKS).flatMap((link) => {
    const relation = link?.type === 'mediaRelationships' && index.relationships.get(link.id)
    if (!relation || typeof relation.attributes?.role !== 'string') {
      seriesDataIncomplete = true
      return []
    }
    const target = relation.relationships?.destination?.data
    if (relation.attributes.role === 'prequel' && (!target || !validAnimeId(target.id))) seriesDataIncomplete = true
    return target?.type === 'anime' && validAnimeId(target.id) ? [{ role: relation.attributes.role, id: target.id }] : []
  }) : []
  const nonSeries = new Set(edges.filter(({ role }) => NON_SERIES_RELATIONS.has(role)).map(({ id }) => id))
  const candidates = new Map()
  for (const { role, id } of edges) {
    if (role !== 'prequel' || id === resource.id || nonSeries.has(id) || candidates.has(id)) continue
    const parent = index.anime.get(id)
    if (!parent?.attributes || !parent.attributes.subtype) {
      seenParentIds.add(id)
      seriesDataIncomplete = true
      continue
    }
    if (!SERIES_SUBTYPES.has(parent.attributes.subtype)) continue
    const candidate = seriesBase(parent)
    if ([candidate.title, ...candidate.titleAliases].some((title) => /\b(?:recap|summary|compilation)\b/iu.test(title || ''))) continue
    if (candidate.startDate && base.startDate && candidate.startDate > base.startDate) {
      seriesDataIncomplete = true
      continue
    }
    seenParentIds.add(id)
    candidates.set(id, candidate)
  }
  // Prefer a clear numbered prior season; otherwise retain the observed main-series edges.
  const available = [...candidates]
  const numberedPrior = base.seasonHint > 1 ? available.filter(([, candidate]) =>
    candidate.seasonHint === base.seasonHint - 1) : []
  return {
    id: 'kitsu-' + resource.id,
    ...base,
    prerequisites: (numberedPrior.length ? numberedPrior : available).map(([id]) => 'kitsu-' + id),
    seriesDataIncomplete,
  }
}

function seriesIndex(data, included) {
  const anime = new Map()
  for (const entry of [...included, ...data]) {
    if (entry?.type === 'anime' && validAnimeId(entry.id)) anime.set(entry.id, entry)
  }
  const relationships = new Map(included.filter((entry) => entry?.type === 'mediaRelationships').map((entry) => [entry.id, entry]))
  return { anime, relationships }
}

function rowWithSeries(item, meta) {
  const { title: _title, id: _id, ...series } = meta
  return { ...item, ...series }
}

function relatedSeries(id, index, filters, categories, complete = false) {
  const resource = index.anime.get(id)
  const links = resource?.relationships?.categories?.data
  const restricted = Array.isArray(links) && links.some((link) => rejectedCategory(categories.get(link?.id)))
  const allowed = resource && publicAnime(resource.attributes) && !restricted
  const canFollow = allowed && SERIES_SUBTYPES.has(resource.attributes.subtype)
  const next = new Set()
  const metadata = seriesMetadata(allowed ? resource : { id }, index, next)
  let item = null
  if (canFollow && !metadata.seriesDataIncomplete) {
    const [candidate] = mapAnime([resource], filters, categories)
    if (candidate) item = rowWithSeries(candidate, metadata)
  }
  return { metadata, item, next, canFollow, canHydrate: !complete && (!resource?.attributes || canFollow) }
}

const RELATED_PAGE_LIMIT = 2
const RELATED_PAGE_BUDGET_MS = 1350

async function hydrateRelated(initial, filters, signal, add, register) {
  if (initial.length === 0) return true
  ensureActive(signal)
  const controller = new AbortController()
  let stop
  const deadline = new Promise((resolve) => { stop = resolve })
  const cancel = () => {
    controller.abort()
    stop()
  }
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, RELATED_PAGE_BUDGET_MS)
  let complete = true
  const attempted = new Set()
  const queue = new Map(initial.map((metadata) => [metadata.id, metadata]))
  try {
    while (queue.size > 0 && attempted.size < RELATED_PAGE_LIMIT && !controller.signal.aborted) {
      const current = [...queue.values()].sort((a, b) =>
        Number(a.seasonHint > 1) - Number(b.seasonHint > 1) || Number(!a.subtype) - Number(!b.subtype))
        .slice(0, RELATED_PAGE_LIMIT - attempted.size)
      await Promise.race([
        Promise.all(current.map(async ({ id }) => {
          queue.delete(id)
          attempted.add(id)
          const bareId = id.slice(6)
          try {
            const payload = await fetchPage(catalogUrl({}, true, bareId), controller.signal, true)
            if (controller.signal.aborted) return
            if (payload.data.id !== bareId) { complete = false; return }
            const included = boundedDiscoveryIncluded(payload)
            const index = seriesIndex([payload.data], included)
            const categories = categoryIndex(included)
            register(bareId, index, categories)
            const hydrated = relatedSeries(bareId, index, filters, categories, true)
            add(hydrated)
            if (!hydrated.canFollow) return
            for (const previous of hydrated.next) {
              const earlier = relatedSeries(previous, index, filters, categories)
              const key = earlier.metadata.id
              if (attempted.has(key) || !add(earlier, true)) continue
              if (earlier.canHydrate && !earlier.item) queue.set(key, earlier.metadata)
            }
          } catch {
            complete = false
          }
        })),
        deadline,
      ])
    }
    ensureActive(signal)
    return complete && !controller.signal.aborted
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

const proofTitle = (value) => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : ''
const parentKey = (row) => JSON.stringify([...new Set(row.prerequisites ?? [])].sort())
const verifiedRoot = (row) => row.seriesDataIncomplete === false &&
  Array.isArray(row.prerequisites) && row.prerequisites.length === 0 && !(row.seasonHint > 1)

// Only complete public roots may make a provisional card. A disagreement can revoke it,
// even if an earlier lane was independently complete; unknown peer evidence withholds a preview.
export function discoveryPreview(pages, seen = new Set()) {
  const proofs = new Map()
  const candidates = new Map()
  for (const page of pages) {
    for (const row of [...(page.items ?? []), ...(page.related ?? [])]) {
      if (verifiedRoot(row) && !seen.has(row.id) && !candidates.has(row.id)) candidates.set(row.id, row)
    }
    for (const row of [...(page.items ?? []), ...(page.related ?? []), ...(page.seriesMetadata ?? []), ...(page.proof ?? [])]) {
      if (typeof row?.id !== 'string') continue
      if (!proofs.has(row.id)) proofs.set(row.id, [])
      proofs.get(row.id).push(row)
    }
  }
  const revokedIds = []
  const uncertain = new Set()
  for (const [id, rows] of proofs) {
    const allowed = rows.filter(row => row.blocked !== true)
    if (!allowed.length) continue
    const complete = allowed.filter(row => row.seriesDataIncomplete === false)
    const titles = new Set(allowed.map(row => proofTitle(row.title)).filter(Boolean))
    const ratings = new Set(allowed.map(row => row.ageRating).filter(Boolean))
    const laterHint = allowed.some(row => row.seasonHint > 1)
    if (allowed.length !== rows.length || titles.size > 1 || ratings.size > 1 ||
        new Set(complete.map(parentKey)).size > 1 ||
        (complete.some(verifiedRoot) && (laterHint || allowed.some(row => row.prerequisites?.length)))) {
      revokedIds.push(id)
    } else if (allowed.some(row => row.seriesDataIncomplete === true)) {
      uncertain.add(id)
    }
  }
  const refused = new Set([...revokedIds, ...uncertain])
  const roots = [...candidates.values()].filter(row => !refused.has(row.id))
  const items = filterSeriesOrder(roots, [], [], [], [...proofs.values()].flat().filter(row => !refused.has(row.id)))
  return { items, related: [], seriesMetadata: [], ...(revokedIds.length ? { revokedIds } : {}) }
}

function withoutRevokedDiscovery(page, revokedIds) {
  if (!revokedIds?.length) return page
  const refused = new Set(revokedIds)
  const keep = ({ id }) => !refused.has(id)
  return {
    items: page.items.filter(keep), related: page.related.filter(keep),
    seriesMetadata: page.seriesMetadata.filter(keep), revokedIds,
  }
}

async function mapDiscovery(payload, filters, signal, onPreview) {
  const data = payload.data.slice(0, PAGE_SIZE)
  const included = boundedDiscoveryIncluded(payload)
  const categories = categoryIndex(included)
  const source = mapAnime(data, filters, categories)
  const index = seriesIndex(data, included)
  const seenParentIds = new Set()
  const trackedParents = new Set()
  const initialIds = new Set(source.map(({ id }) => id))
  const categoriesByAnime = new Map()
  for (const { id } of source) seriesMetadata(index.anime.get(id.slice(6)), index, seenParentIds)
  const add = ({ metadata: meta }, onlyMissing = false) => {
    if (initialIds.has(meta.id) || (onlyMissing && trackedParents.has(meta.id))) return false
    trackedParents.add(meta.id)
    return true
  }
  const register = (id, lookup, lookupCategories) => {
    if (initialIds.has('kitsu-' + id)) return
    for (const [relatedId, resource] of lookup.anime) {
      if (relatedId === id || !index.anime.has(relatedId)) {
        index.anime.set(relatedId, resource)
        categoriesByAnime.set(relatedId, lookupCategories)
      }
    }
    for (const [edgeId, relation] of lookup.relationships) {
      if (!index.relationships.has(edgeId)) index.relationships.set(edgeId, relation)
    }
  }
  const pending = []
  for (const id of [...seenParentIds].slice(0, PAGE_SIZE)) {
    const key = 'kitsu-' + id
    if (initialIds.has(key)) continue
    const entry = relatedSeries(id, index, filters, categories, data.some((resource) => resource.id === id))
    add(entry)
    if (entry.canHydrate && !entry.item) pending.push(entry.metadata)
  }
  const snapshot = () => {
    // Re-evaluate the exact typed edges after the bounded lookup fills omitted predecessors.
    const seriesMetadataRows = []
    const items = source.map((item) => {
      const metadata = seriesMetadata(index.anime.get(item.id.slice(6)), index, new Set())
      seriesMetadataRows.push(metadata)
      return rowWithSeries(item, metadata)
    })
    const related = []
    for (const key of trackedParents) {
      const id = key.slice(6)
      const entry = relatedSeries(id, index, filters, categoriesByAnime.get(id) ?? categories, true)
      seriesMetadataRows.push(entry.metadata)
      if (entry.item) related.push(entry.item)
    }
    return { items, related, seriesMetadata: seriesMetadataRows }
  }
  const revoked = new Set()
  const hardRevoked = new Set()
  const hardProof = () => hardRevoked.size ? { hardRevokedIds: [...hardRevoked] } : {}
  const observedResources = () => [
    ...data.map(resource => [resource, categories]),
    ...[...trackedParents].map(key => {
      const id = key.slice(6)
      return [index.anime.get(id), categoriesByAnime.get(id) ?? categories]
    }),
  ]
  function revokeHardDenials(resources) {
    for (const [resource, tagIndex] of resources) {
      if (resource?.type === 'anime' && validAnimeId(resource.id) && hardDiscoveryDenial(resource, tagIndex)) {
        const id = 'kitsu-' + resource.id
        revoked.add(id)
        hardRevoked.add(id)
      }
    }
  }
  const publish = (result) => {
    ensureActive(signal)
    const observe = (resource, tagIndex) => {
      if (resource?.type !== 'anime' || !validAnimeId(resource.id)) return []
      const id = 'kitsu-' + resource.id
      // Recent's released-only sort is not a content gate. Never forward a denied title or poster.
      if (explicitDiscoveryGateFailure(resource, filters, tagIndex)) return [{ id, blocked: true }]
      const [row] = mapAnime([resource], { ...filters, sort: 'popular' }, tagIndex)
      return row ? [rowWithSeries(row, seriesMetadata(resource, index, new Set()))]
        : [{ id, seriesDataIncomplete: true }]
    }
    const resources = observedResources()
    revokeHardDenials(resources)
    const proof = resources.flatMap(([resource, tagIndex]) => observe(resource, tagIndex))
    const evidence = { ...result, proof, ...hardProof() }
    const preview = discoveryPreview([evidence])
    for (const id of preview.revokedIds ?? []) revoked.add(id)
    const safePreview = withoutRevokedDiscovery(preview, [...revoked])
    onPreview({ ...safePreview, ...hardProof() }, evidence)
    ensureActive(signal)
    return withoutRevokedDiscovery(result, [...revoked])
  }
  if (onPreview && pending.length) publish(snapshot())
  const complete = await hydrateRelated(pending, filters, signal, add, register)
  const result = snapshot()
  // An optional outage must not poison a first-page cache after the provider recovers.
  if (!onPreview) revokeHardDenials(observedResources())
  return { ...(onPreview ? publish(result) : withoutRevokedDiscovery(result, [...revoked])), ...hardProof(), ...(complete ? {} : { cacheable: false }) }
}

function hardDiscoveryDenial(resource, categories) {
  const age = resource.attributes?.ageRating
  if (resource.attributes?.nsfw === true || age === 'R18') return true
  const links = resource.relationships?.categories?.data
  return Array.isArray(links) && links.some(link => link?.type === 'categories' && prohibitedCategory(categories.get(link.id)))
}

function explicitDiscoveryGateFailure(resource, filters, categories) {
  const age = resource.attributes?.ageRating
  if (hardDiscoveryDenial(resource, categories) || (typeof age === 'string' && age &&
      (!ALLOWED_AGE_RATINGS.has(age) || (filters.age !== 'all' && filters.age !== age)))) return true
  const links = resource.relationships?.categories?.data
  if (!Array.isArray(links)) return false
  const records = links.map(link => link?.type === 'categories' ? categories.get(link.id) : null)
  const tags = records.map(category => category?.slug)
  return records.some(rejectedCategory) ||
    (tags.every(tag => typeof tag === 'string' && tag) && selectedCategories(filters.genre).some(tag => !tags.includes(tag)))
}

function publicAnime(attributes) {
  return ALLOWED_AGE_RATINGS.has(attributes?.ageRating) && attributes?.nsfw === false
}

function mapAnime(resources, filters, categories) {
  const items = new Map()
  const required = selectedCategories(filters.genre)
  for (const resource of resources.slice(0, PAGE_SIZE)) {
    const id = resource?.id
    const a = resource?.attributes
    if (resource?.type !== 'anime' || !validAnimeId(id)) continue
    if (!publicAnime(a)) continue
    if (filters.age !== 'all' && a.ageRating !== filters.age) continue
    if (filters.sort === 'recent' && !RELEASED_STATUSES.has(a.status)) continue
    const related = resource.relationships?.categories?.data
    if (!Array.isArray(related) || related.some((category) => {
      const slug = categories.get(category?.id)?.slug
      return category?.type !== 'categories' || typeof slug !== 'string' || !slug
    })) continue
    const tags = related.map((category) => categories.get(category.id))
    if (tags.some(rejectedCategory)) continue
    if (!required.every((genre) => tags.some(({ slug }) => slug === genre))) continue
    const title = catalogTitle(a)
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
  return mapAnime(payload.data, selection, categoryIndex(boundedIncluded(payload)))
}

export async function discoverAnime(page = 1, { signal, filters, onPreview } = {}) {
  ensureActive(signal)
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return { items: [], related: [], seriesMetadata: [], hasMore: false }
  const offset = (page - 1) * PAGE_SIZE
  const selection = selectedFilters(filters, 'popular')
  const payload = await fetchCatalog({ ...providerFilters(selection), 'page[offset]': String(offset) }, signal, true)
  const count = payload.meta?.count
  const hasMore = page < MAX_PAGE && payload.data.length > 0 && (
    Number.isSafeInteger(count) ? offset + payload.data.length < count : Boolean(payload.links?.next)
  )
  const publish = page === 1 && typeof onPreview === 'function' ? onPreview : undefined
  return { ...await mapDiscovery(payload, selection, signal, publish), hasMore }
}
