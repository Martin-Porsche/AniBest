import { catalogFilters, discoverAnime, discoveryPreview } from './catalog-api.js'
import { filterSeriesOrder } from './series-order.js'

const sorts = ['popular', 'recent']
const mixPattern = ['popular', 'popular', 'recent']
const maxFeedFailures = 2
const firstRecentGraceMs = 350
const recentGraceMs = 2000
const recentDeferred = new DOMException('Recent catalog deadline', 'AbortError')

function abortReason(signal) {
  return signal.reason ?? new DOMException('Aborted', 'AbortError')
}

function abortable(task, signal) {
  if (!signal) return task
  let cancel
  const stop = new Promise((_, reject) => {
    cancel = () => reject(abortReason(signal))
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
  return Promise.race([task, stop]).finally(() => signal.removeEventListener('abort', cancel))
}

const unseen = (item, seen) => typeof item?.id === 'string' && item.id !== '' && !seen.has(item.id)

async function settlePages(requested, feeds, { signal, genre, age, fetchPage, seen, firstBatch, reportPreview }) {
  const recent = requested.includes('recent') ? new AbortController() : null
  const cancelRecent = () => recent?.abort(abortReason(signal))
  let recentPending = Boolean(recent)
  let timer
  if (recent && signal) signal.addEventListener('abort', cancelRecent, { once: true })
  try {
    const pages = requested.map(async (sort) => {
      const preview = reportPreview ? { onPreview: (value, evidence) => reportPreview(sort, evidence ?? value) } : {}
      if (sort === 'recent') {
        try {
          const task = fetchPage(feeds.recent.page, { signal: recent.signal, filters: { genre, age, sort }, ...preview })
          const result = await abortable(task, recent.signal)
          reportPreview?.(sort, result, true)
          return result
        } finally {
          recentPending = false
          clearTimeout(timer)
        }
      }
      const result = await fetchPage(feeds.popular.page, { signal, filters: { genre, age, sort }, ...preview })
      reportPreview?.(sort, result, true)
      // A raw popular result isn't necessarily displayable (for example an unresolved sequel).
      if (recentPending && !signal?.aborted && !reportPreview) {
        const eligible = filterSeriesOrder(result.items, [], [], result.related, result.seriesMetadata)
        if (eligible.some((item) => unseen(item, seen))) {
          timer = setTimeout(() => recent.abort(recentDeferred), firstBatch ? firstRecentGraceMs : recentGraceMs)
        }
      }
      return result
    })
    return await abortable(Promise.allSettled(pages), signal)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancelRecent)
  }
}

function mixCandidates(pages, seen) {
  const positions = { popular: 0, recent: 0 }
  const items = []
  function take(sort) {
    for (const list = pages[sort] ?? []; positions[sort] < list.length;) {
      const item = list[positions[sort]++]
      if (!unseen(item, seen)) continue
      seen.add(item.id)
      return item
    }
  }
  for (let turn = 0; ; ++turn) {
    const preferred = mixPattern[turn % mixPattern.length]
    const item = take(preferred) ?? take(preferred === 'popular' ? 'recent' : 'popular')
    if (!item) return items
    items.push(item)
  }
}

const missing = (value) => value == null || value === ''
const sidecarTextFields = ['title', 'genre', 'description', 'poster', 'sourceUrl', 'accent', 'ageRating', 'subtype', 'startDate', 'episodes', 'seasonHint']
const strings = (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string' && value.trim()) : []

function addSidecar(target, entries) {
  if (!Array.isArray(entries)) return
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.id !== 'string' || !entry.id.trim()) continue
    const prior = target.get(entry.id)
    if (!prior) {
      target.set(entry.id, entry)
      continue
    }
    const merged = { ...entry, ...prior }
    for (const field of sidecarTextFields) {
      if (missing(prior[field]) && !missing(entry[field])) merged[field] = entry[field]
    }
    if (Array.isArray(prior.titleAliases) || Array.isArray(entry.titleAliases)) {
      merged.titleAliases = [...new Set([...strings(prior.titleAliases), ...strings(entry.titleAliases)])]
    }
    const priorComplete = prior.seriesDataIncomplete === false
    const entryComplete = entry.seriesDataIncomplete === false
    if (priorComplete !== entryComplete || Array.isArray(prior.prerequisites) || Array.isArray(entry.prerequisites)) {
      // A partial response may contain a provisional relation, not an additional requirement.
      const prerequisites = priorComplete !== entryComplete
        ? strings((priorComplete ? prior : entry).prerequisites)
        : [...strings(prior.prerequisites), ...strings(entry.prerequisites)]
      merged.prerequisites = [...new Set(prerequisites)]
    }
    if (prior.seriesDataIncomplete === false || entry.seriesDataIncomplete === false) {
      merged.seriesDataIncomplete = false
    } else if (prior.seriesDataIncomplete === true || entry.seriesDataIncomplete === true) {
      merged.seriesDataIncomplete = true
    }
    target.set(entry.id, merged)
  }
}

export async function loadRecommendationPool(state, { signal, filters, recentOnly = false, fetchPage = discoverAnime, onPreview } = {}) {
  if (signal?.aborted) throw abortReason(signal)
  // Only public catalog filters leave this module, never library or recommendation signals.
  const genre = catalogFilters.genre.includes(filters?.genre) ? filters.genre : 'all'
  const age = catalogFilters.age.includes(filters?.age) ? filters.age : 'all'
  const firstBatch = state?.genre !== genre || state?.age !== age
  if (firstBatch) {
    state = {
      genre, age, seen: new Set(),
      feeds: {
        popular: { page: 1, hasMore: true, failures: 0 },
        recent: { page: 1, hasMore: true, failures: 0 },
      },
    }
  }

  // A single recovery can consume the deferred recent cursor without fetching popular again.
  const lanes = recentOnly && !firstBatch && state.feeds.recent.hasMore ? ['recent'] : sorts
  const remaining = lanes.filter((sort) => state.feeds[sort].hasMore)
  if (!remaining.length) return { items: [], related: [], seriesMetadata: [], state, hasMore: false }
  const healthy = remaining.filter((sort) => state.feeds[sort].failures < maxFeedFailures)
  // Let a parked lane resume on its original page once no healthier lane has results left.
  let requested = healthy.length ? healthy : remaining
  const previews = new Map()
  let previous = ''
  const revoked = new Set()
  const hardRevoked = new Set()
  const hardProof = () => hardRevoked.size ? { hardRevokedIds: [...hardRevoked] } : {}
  const rememberHardDenials = (page) => {
    for (const id of page.hardRevokedIds ?? []) if (typeof id === 'string') { hardRevoked.add(id); revoked.add(id) }
  }
  const reportPreview = firstBatch && typeof onPreview === 'function' ? (sort, page, settled = false) => {
    if (signal?.aborted) return
    rememberHardDenials(page)
    const prior = previews.get(sort)
    previews.set(sort, settled && prior?.proof ? { ...page, proof: prior.proof } : page)
    const snapshot = discoveryPreview(sorts.map(lane => previews.get(lane)).filter(Boolean), state.seen)
    for (const id of [...(page.revokedIds ?? []), ...(snapshot.revokedIds ?? [])]) revoked.add(id)
    const revokedIds = [...revoked]
    const items = snapshot.items.filter(({ id }) => !revoked.has(id))
    const key = JSON.stringify([items.map(({ id }) => id), revokedIds, ...hardRevoked])
    if (key !== previous && (previous || items.length || revoked.size)) {
      previous = key
      onPreview({ ...snapshot, items, ...(revoked.size ? { revokedIds } : {}), ...hardProof() })
    }
  } : undefined
  const options = { signal, genre, age, fetchPage, seen: state.seen, firstBatch, reportPreview }
  let pages = await settlePages(requested, state.feeds, options)
  if (signal?.aborted) throw abortReason(signal)
  const failed = ({ status }) => status === 'rejected'
  if (pages.every(failed)) {
    const parked = remaining.filter((sort) => !requested.includes(sort))
    if (parked.length) {
      // A parked lane may recover while the primary is temporarily offline. Try it once.
      const fallback = await settlePages(parked, state.feeds, options)
      if (signal?.aborted) throw abortReason(signal)
      requested = [...requested, ...parked]
      pages = [...pages, ...fallback]
    }
    if (pages.every(failed)) throw (pages[requested.indexOf('popular')] ?? pages[0]).reason
  }

  const feeds = { ...state.feeds }
  const lists = {}
  const related = new Map()
  const seriesMetadata = new Map()
  pages.forEach((result, index) => {
    const sort = requested[index]
    const before = feeds[sort]
    if (result.status === 'fulfilled') {
      rememberHardDenials(result.value)
      for (const id of result.value.revokedIds ?? []) if (typeof id === 'string') revoked.add(id)
      lists[sort] = result.value.items
      addSidecar(related, result.value.related)
      addSidecar(seriesMetadata, result.value.seriesMetadata)
      feeds[sort] = { page: before.page + 1, hasMore: Boolean(result.value.hasMore), failures: 0 }
    } else if (result.reason !== recentDeferred) {
      // Actual errors park the cursor behind a healthier lane. A deferred page stays at its current cursor.
      feeds[sort] = { ...before, failures: before.failures + 1 }
    }
  })

  const keep = ({ id }) => !revoked.has(id)
  if (revoked.size) for (const sort of sorts) lists[sort] = (lists[sort] ?? []).filter(keep)
  const seen = new Set([...state.seen, ...revoked])
  const items = mixCandidates(lists, seen)
  return {
    items, related: [...related.values()].filter(keep), seriesMetadata: [...seriesMetadata.values()].filter(keep),
    ...(revoked.size ? { revokedIds: [...revoked] } : {}), ...hardProof(),
    state: { genre, age, seen, feeds }, hasMore: sorts.some((sort) => feeds[sort].hasMore),
    ...(pages.some((result) => result.status === 'fulfilled' && result.value.cacheable === false) ? { cacheable: false } : {}),
    ...(pages.some((result) => result.status === 'rejected' && result.reason === recentDeferred) ? { deferredRecent: true } : {}),
  }
}
