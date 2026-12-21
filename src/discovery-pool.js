import { catalogFilters, discoverAnime } from './catalog-api.js'

const sorts = ['popular', 'recent']
const mixPattern = ['popular', 'popular', 'recent']
const maxFeedFailures = 2
const recentGraceMs = 2000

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

async function settlePages(requested, feeds, { signal, genre, age, fetchPage, seen }) {
  const recent = requested.includes('recent') ? new AbortController() : null
  const cancelRecent = () => recent?.abort(abortReason(signal))
  let recentPending = Boolean(recent)
  let timer
  if (recent && signal) signal.addEventListener('abort', cancelRecent, { once: true })
  try {
    const pages = requested.map(async (sort) => {
      if (sort === 'recent') {
        try {
          const task = fetchPage(feeds.recent.page, { signal: recent.signal, filters: { genre, age, sort } })
          return await abortable(task, recent.signal)
        } finally {
          recentPending = false
          clearTimeout(timer)
        }
      }
      const result = await fetchPage(feeds.popular.page, { signal, filters: { genre, age, sort } })
      // Don't withhold a healthy popular page for the full timeout of supplemental recent results.
      // If the popular lane fails or is exhausted, let recent wait for the provider's normal limit.
      if (recentPending && !signal?.aborted && result.items.some((item) => unseen(item, seen))) {
        timer = setTimeout(() => recent.abort(new DOMException('Recent catalog deadline', 'AbortError')), recentGraceMs)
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

export async function loadRecommendationPool(state, { signal, filters, fetchPage = discoverAnime } = {}) {
  if (signal?.aborted) throw abortReason(signal)
  // Only public catalog filters leave this module, never library or recommendation signals.
  const genre = catalogFilters.genre.includes(filters?.genre) ? filters.genre : 'all'
  const age = catalogFilters.age.includes(filters?.age) ? filters.age : 'all'
  if (state?.genre !== genre || state?.age !== age) {
    state = {
      genre, age, seen: new Set(),
      feeds: {
        popular: { page: 1, hasMore: true, failures: 0 },
        recent: { page: 1, hasMore: true, failures: 0 },
      },
    }
  }

  const remaining = sorts.filter((sort) => state.feeds[sort].hasMore)
  if (!remaining.length) return { items: [], state, hasMore: false }
  const healthy = remaining.filter((sort) => state.feeds[sort].failures < maxFeedFailures)
  // Let a parked lane resume on its original page once no healthier lane has results left.
  let requested = healthy.length ? healthy : remaining
  const options = { signal, genre, age, fetchPage, seen: state.seen }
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
  pages.forEach((result, index) => {
    const sort = requested[index]
    const before = feeds[sort]
    if (result.status === 'fulfilled') {
      lists[sort] = result.value.items
      feeds[sort] = { page: before.page + 1, hasMore: Boolean(result.value.hasMore), failures: 0 }
    } else {
      // Keep the failed cursor; two partial failures park it behind a healthier lane.
      feeds[sort] = { ...before, failures: before.failures + 1 }
    }
  })

  const seen = new Set(state.seen)
  const items = mixCandidates(lists, seen)
  return { items, state: { genre, age, seen, feeds }, hasMore: sorts.some((sort) => feeds[sort].hasMore) }
}
