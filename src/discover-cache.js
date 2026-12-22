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
  function start(filters, warm) {
    const key = keyOf(filters)
    const controller = new AbortController()
    const flight = { key, controller, warm, readers: 0 }
    pending.set(key, flight)

    const completed = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw stopped(controller.signal)
      return fetchFirst(filters, { signal: controller.signal })
    })
    let abort
    const canceled = new Promise((_, reject) => {
      abort = () => reject(stopped(controller.signal))
      controller.signal.addEventListener('abort', abort, { once: true })
    })
    flight.promise = Promise.race([completed, canceled]).then(page => {
      if (!controller.signal.aborted && pending.get(key) === flight && completePage(page)) {
        ready.delete(key)
        ready.set(key, { page: structuredClone(page), expires: clock() + ttl })
        while (ready.size > capacity) ready.delete(ready.keys().next().value)
      }
      return page
    }).finally(() => {
      controller.signal.removeEventListener('abort', abort)
      if (pending.get(key) === flight) pending.delete(key)
    })
    // A speculative request might not have a foreground consumer.
    void flight.promise.catch(() => {})
    return flight
  }
  function load(filters, { signal, useCache = true } = {}) {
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
      function finish(callback, value) {
        if (!live) return
        live = false
        signal?.removeEventListener('abort', abort)
        flight.readers--
        if (!flight.warm && flight.readers === 0 && pending.get(key) === flight) stop(flight)
        callback(value)
      }
      function abort() { finish(reject, stopped(signal)) }
      flight.readers++
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      flight.promise.then(
        page => { if (live) finish(resolve, structuredClone(page)) },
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
