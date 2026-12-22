import { catalogFilters } from './catalog-api.js'

function selection(filters) {
  const { genre, age, sort } = filters ?? {}
  if (!catalogFilters.genre.includes(genre) || !catalogFilters.age.includes(age) ||
      !(sort === 'recommended' || catalogFilters.sort.includes(sort))) {
    throw new TypeError('Invalid discovery filters')
  }
  return { genre, age, sort }
}
const keyOf = ({ genre, age, sort }) => JSON.stringify([genre, age, sort])
const stopped = signal => signal.reason ?? new DOMException('Aborted', 'AbortError')
const completePage = page => Array.isArray(page?.items) && page.items.length > 0 && page.cacheable !== false &&
  !Object.values(page.state?.feeds ?? {}).some(feed => feed.failures > 0)

export function createDiscoverPageCache({ fetchFirst, clock = Date.now, ttl = 120000, capacity = 6, warmInterval = 18000 }) {
  const ready = new Map()
  const pending = new Map()
  let warmAfter = -Infinity

  function snapshot(key) {
    const saved = ready.get(key)
    if (!saved) return undefined
    ready.delete(key)
    if (saved.expires <= clock()) return undefined
    ready.set(key, saved)
    return structuredClone(saved.page)
  }
  function stop(flight) {
    if (pending.get(flight.key) === flight) pending.delete(flight.key)
    flight.controller.abort()
  }
  function withoutRevoked(flight, page) {
    if (!page || typeof page !== 'object') return page
    for (const id of Array.isArray(page.revokedIds) ? page.revokedIds : []) {
      if (typeof id === 'string' && /^kitsu-[1-9][0-9]{0,15}$/.test(id)) flight.revoked.add(id)
    }
    if (!flight.revoked.size) return page
    const allowed = item => !flight.revoked.has(item?.id)
    const result = { ...page, revokedIds: [...flight.revoked] }
    for (const field of ['items', 'related', 'seriesMetadata']) {
      if (Array.isArray(page[field])) result[field] = page[field].filter(allowed)
    }
    return result
  }
  function start(filters, warm) {
    const key = keyOf(filters)
    const controller = new AbortController()
    const flight = { key, controller, warm, readers: new Set(), preview: undefined, revoked: new Set() }
    pending.set(key, flight)

    const completed = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw stopped(controller.signal)
      return fetchFirst(filters, {
        signal: controller.signal,
        onPreview(page) {
          if (controller.signal.aborted || pending.get(key) !== flight || !Array.isArray(page?.items)) return
          // The latest replacement is available to an adopting click, never to read().
          try { flight.preview = structuredClone(withoutRevoked(flight, page)) } catch { return }
          for (const tell of [...flight.readers]) tell(flight.preview)
        },
      })
    })
    let abort
    const canceled = new Promise((_, reject) => {
      abort = () => reject(stopped(controller.signal))
      controller.signal.addEventListener('abort', abort, { once: true })
    })
    flight.promise = Promise.race([completed, canceled]).then(result => {
      const page = withoutRevoked(flight, result)
      if (!controller.signal.aborted && pending.get(key) === flight && completePage(page)) {
        ready.delete(key)
        ready.set(key, { page: structuredClone(page), expires: clock() + ttl })
        while (ready.size > capacity) ready.delete(ready.keys().next().value)
      }
      return page
    }).finally(() => {
      controller.signal.removeEventListener('abort', abort)
      if (pending.get(key) === flight) pending.delete(key)
      flight.preview = undefined
    })
    // A speculative request might not have a foreground consumer.
    void flight.promise.catch(() => {})
    return flight
  }
  function load(filters, { signal, useCache = true, onPreview } = {}) {
    if (signal?.aborted) return Promise.reject(stopped(signal))
    const chosen = selection(filters)
    const key = keyOf(chosen)
    if (useCache) {
      const hit = snapshot(key)
      if (hit) return Promise.resolve(hit)
    } else ready.delete(key)
    const flight = pending.get(key) ?? start(chosen, false)
    // A foreground click adopts the speculative request. Leaving the view cancels it
    // if no other reader still needs it.
    flight.warm = false
    return new Promise((resolve, reject) => {
      let live = true
      function tell(page) {
        if (!live || !onPreview) return
        try { onPreview(structuredClone(page)) } catch {}
      }
      function finish(callback, value) {
        if (!live) return
        live = false
        signal?.removeEventListener('abort', abort)
        flight.readers.delete(tell)
        if (!flight.warm && flight.readers.size === 0 && pending.get(key) === flight) stop(flight)
        callback(value)
      }
      function abort() { finish(reject, stopped(signal)) }
      flight.readers.add(tell)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      if (flight.preview) tell(flight.preview)
      flight.promise.then(
        page => {
          if (!live) return
          try { finish(resolve, structuredClone(page)) } catch (error) { finish(reject, error) }
        },
        error => finish(reject, error),
      )
    })
  }
  function prefetch(filters) {
    const chosen = selection(filters)
    const key = keyOf(chosen)
    if (clock() < warmAfter || pending.size || snapshot(key)) return false
    warmAfter = clock() + warmInterval
    start(chosen, true)
    return true
  }
  return {
    read: filters => snapshot(keyOf(selection(filters))),
    load, prefetch,
    retainPreviewed(filters) {
      const flight = pending.get(keyOf(selection(filters)))
      if (!flight?.preview?.items.length || [...pending.values()].some(other => other !== flight && other.warm)) return false
      flight.warm = true
      return true
    },
    cancelPrefetch(keep) {
      const kept = keep && keyOf(selection(keep))
      for (const flight of pending.values()) {
        if (flight.warm && flight.key !== kept) stop(flight)
      }
    },
    clear() {
      ready.clear()
      for (const flight of pending.values()) stop(flight)
    },
  }
}
