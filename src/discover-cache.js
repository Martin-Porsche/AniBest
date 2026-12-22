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
const validCatalogId = id => typeof id === 'string' && /^kitsu-[1-9][0-9]{0,15}$/.test(id)
const publicLists = ['items', 'related', 'seriesMetadata']
const maxInvalidated = 128
const stopped = signal => signal.reason ?? new DOMException('Aborted', 'AbortError')
const completePage = page => Array.isArray(page?.items) && page.items.length > 0 && page.cacheable !== false &&
  !Object.values(page.state?.feeds ?? {}).some(feed => feed.failures > 0)

export function createDiscoverPageCache({ fetchFirst, clock = Date.now, ttl = 120000, capacity = 6, warmInterval = 18000, onHardRevocations }) {
  const ready = new Map()
  const pending = new Map()
  const invalidated = new Map()
  let warmAfter = -Infinity
  let generation = 0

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
    const revoked = new Set(flight?.revoked)
    for (const id of Array.isArray(page.revokedIds) ? page.revokedIds : []) {
      if (!validCatalogId(id)) continue
      revoked.add(id)
      flight?.revoked.add(id)
    }
    const now = clock()
    for (const field of publicLists) {
      if (!Array.isArray(page[field])) continue
      for (const item of page[field]) if ((invalidated.get(item?.id) ?? -Infinity) > now) revoked.add(item.id)
    }
    if (!revoked.size) return page
    const allowed = item => !revoked.has(item?.id)
    const result = { ...page, revokedIds: [...revoked] }
    for (const field of publicLists) {
      if (Array.isArray(page[field])) result[field] = page[field].filter(allowed)
    }
    return result
  }
  function invalidateTitles(ids, sourceFlight) {
    if (!Array.isArray(ids)) return
    const now = clock()
    const active = ids.filter(validCatalogId)
    if (!active.length) return
    for (const [id, expires] of invalidated) if (expires <= now) invalidated.delete(id)
    const newlyRevoked = []
    for (const id of active) {
      if (!invalidated.has(id)) newlyRevoked.push(id)
      invalidated.delete(id)
      invalidated.set(id, now + ttl)
    }
    while (invalidated.size > maxInvalidated) invalidated.delete(invalidated.keys().next().value)

    for (const [key, saved] of ready) {
      const page = withoutRevoked(null, saved.page)
      if (!completePage(page)) ready.delete(key)
      else if (page !== saved.page) ready.set(key, { ...saved, page })
    }
    for (const flight of pending.values()) {
      if (flight === sourceFlight || !flight.preview) continue
      const page = withoutRevoked(flight, flight.preview)
      const removed = publicLists.some(field => page[field]?.length !== flight.preview[field]?.length)
      if (!removed) continue
      flight.preview = page
      for (const tell of [...flight.readers]) tell(page)
    }
    if (newlyRevoked.length && typeof onHardRevocations === 'function') {
      const expected = generation
      queueMicrotask(() => {
        if (generation !== expected) return
        try { onHardRevocations(newlyRevoked) } catch { /* A view listener cannot corrupt the cache. */ }
      })
    }
  }
  function start(filters, warm) {
    const key = keyOf(filters)
    const controller = new AbortController()
    const flight = { key, filters, controller, warm, retained: false, readers: new Set(), preview: undefined, revoked: new Set() }
    pending.set(key, flight)

    const completed = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw stopped(controller.signal)
      return fetchFirst(filters, {
        signal: controller.signal,
        onPreview(page) {
          if (controller.signal.aborted || pending.get(key) !== flight || !Array.isArray(page?.items)) return
          invalidateTitles(page.hardRevokedIds, flight)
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
      if (!controller.signal.aborted && pending.get(key) === flight) invalidateTitles(result?.hardRevokedIds, flight)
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
    flight.retained = false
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
    load, prefetch, invalidateTitles: ids => invalidateTitles(ids),
    isInvalidated: id => (invalidated.get(id) ?? -Infinity) > clock(),
    retainPreviewed(filters) {
      const flight = pending.get(keyOf(selection(filters)))
      if (!flight?.preview?.items.length || [...pending.values()].some(other => other !== flight && other.warm)) return false
      flight.warm = true
      flight.retained = true
      return true
    },
    cancelPrefetch(keep) {
      const chosen = keep && selection(keep)
      const kept = chosen && keyOf(chosen)
      for (const flight of pending.values()) {
        if (!flight.warm || flight.key === kept) continue
        // Preserve the single retained previewed flight when only the theme changes.
        if (flight.retained && chosen?.age === flight.filters.age && chosen.sort === flight.filters.sort) continue
        stop(flight)
      }
    },
    clear() {
      generation++
      ready.clear()
      invalidated.clear()
      for (const flight of pending.values()) stop(flight)
    },
  }
}
