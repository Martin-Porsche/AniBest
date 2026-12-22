import test from 'node:test'
import assert from 'node:assert/strict'
import { createDiscoverPageCache } from '../src/discover-cache.js'

const base = { genre: 'isekai', age: 'PG', sort: 'recommended' }
const page = (id = 'a') => ({ items: [{ id }], related: [{ id: 'parent' }], hasMore: true, state: { seen: new Set([id]) } })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('fresh first pages are reusable only for the exact public theme, age and sort', async () => {
  const received = []
  const cache = createDiscoverPageCache({ fetchFirst: async filters => { received.push(filters); return page() } })
  await cache.load({ ...base, note: 'must not leave the browser', user_id: 'private' })
  assert.deepEqual(received, [base])
  assert.equal(cache.read(base).items[0].id, 'a')
  for (const filters of [{ ...base, genre: 'mecha' }, { ...base, age: 'R' }, { ...base, sort: 'popular' }]) {
    assert.equal(cache.read(filters), undefined)
  }
  assert.throws(() => cache.read({ ...base, sort: 'not-a-sort' }), TypeError)
  await cache.load(base)
  assert.equal(received.length, 1)
  await cache.load(base, { useCache: false })
  assert.equal(received.length, 2)
})

test('bounded LRU, expiry and cloned cursor/catalog rows prevent stale or mutable results', async () => {
  let time = 0
  const cache = createDiscoverPageCache({ fetchFirst: async ({ genre }) => page(genre), clock: () => time, ttl: 30, capacity: 2 })
  const a = base, b = { ...base, genre: 'mecha' }, c = { ...base, genre: 'school-life' }
  const returned = await cache.load(a)
  returned.items[0].id = 'modified'
  returned.state.seen.clear()
  await cache.load(b)
  assert.equal(cache.read(a).items[0].id, 'isekai')
  assert.deepEqual(cache.read(a).state.seen, new Set(['isekai']))
  await cache.load(c)
  assert.equal(cache.read(b), undefined)
  assert.ok(cache.read(a))
  time = 30
  assert.equal(cache.read(a), undefined)
})

test('foreground waiters deduplicate and one abort does not cancel the other', async () => {
  let calls = 0, release, inner
  const first = new AbortController(), second = new AbortController()
  const cache = createDiscoverPageCache({ fetchFirst: async (_, { signal }) => {
    ++calls
    inner = signal
    return new Promise(resolve => { release = resolve })
  } })
  const a = cache.load(base, { signal: first.signal })
  const b = cache.load(base, { signal: second.signal })
  await tick()
  assert.equal(calls, 1)
  first.abort()
  await assert.rejects(a, { name: 'AbortError' })
  assert.equal(inner.aborted, false)
  release(page())
  assert.equal((await b).items[0].id, 'a')
})

test('leaving unfinished work aborts it and late success cannot poison the selected page', async () => {
  let release, inner, calls = 0
  const ctl = new AbortController()
  const cache = createDiscoverPageCache({ fetchFirst: async (_, { signal }) => {
    inner = signal
    if (++calls === 1) return new Promise(resolve => { release = resolve })
    return page('new-request')
  } })
  const first = cache.load(base, { signal: ctl.signal })
  await tick()
  ctl.abort()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(inner.aborted, true)
  assert.equal((await cache.load(base)).items[0].id, 'new-request')
  release(page('wrong-stale-request'))
  await tick()
  assert.equal(cache.read(base).items[0].id, 'new-request')
  cache.clear()
  assert.equal(cache.read(base), undefined)
})

test('only one bounded prewarm may start; foreground adoption waits for the same final result', async () => {
  let time = 0, release, inner, calls = 0
  const cache = createDiscoverPageCache({ clock: () => time, warmInterval: 100, fetchFirst: async (_, { signal }) => {
    inner = signal; ++calls
    return new Promise(resolve => { release = resolve })
  } })
  assert.equal(cache.prefetch(base), true)
  assert.equal(cache.prefetch({ ...base, genre: 'mecha' }), false)
  await tick()
  assert.equal(cache.read(base), undefined, 'unfinished requests are never cache hits')
  cache.cancelPrefetch(base)
  const foreground = cache.load(base)
  assert.equal(inner.aborted, false)
  release(page())
  await foreground
  assert.equal(calls, 1)
  assert.equal(cache.prefetch({ ...base, genre: 'mecha' }), false)
  time = 100
  assert.equal(cache.prefetch({ ...base, genre: 'mecha' }), true)
  await tick()
  cache.cancelPrefetch()
  assert.equal(inner.aborted, true)
  release(page('late'))
  await tick()
  assert.equal(cache.read({ ...base, genre: 'mecha' }), undefined)
})

test('failures, empty pages and incomplete lane results are never cached', async () => {
  let count = 0
  const cache = createDiscoverPageCache({ fetchFirst: async () => {
    if (++count === 1) throw new Error('offline')
    if (count === 2) return { items: [] }
    if (count === 3) return { ...page(), cacheable: false }
    if (count === 4) return { ...page(), state: { feeds: { recent: { failures: 1 } } } }
    return page()
  } })
  await assert.rejects(cache.load(base), /offline/)
  for (let i = 0; i < 3; i++) {
    await cache.load(base)
    assert.equal(cache.read(base), undefined)
  }
  await cache.load(base)
  assert.ok(cache.read(base))
})

test('intentionally deferred recent lane stays cacheable with an unchanged cursor, but account clear aborts pending readers', async () => {
  let active, complete
  const retained = { ...page(), deferredRecent: true, state: { seen: new Set(['a']), feeds: { recent: { page: 1, hasMore: true, failures: 0 } } } }
  const cache = createDiscoverPageCache({ fetchFirst: (filters, { signal }) => {
    if (filters.genre === base.genre) return retained
    active = signal
    return new Promise(resolve => { complete = resolve })
  } })
  await cache.load(base)
  assert.deepEqual(cache.read(base), retained)
  const other = { ...base, genre: 'mecha' }
  const reader = cache.load(other)
  await tick()
  cache.clear()
  assert.equal(active.aborted, true)
  await assert.rejects(reader, { name: 'AbortError' })
  complete(retained)
  await tick()
  assert.equal(cache.read(other), undefined)
})

test('a late foreground reader of an unfinished prewarm gets only the newest preview, not a ready cache hit', async () => {
  let publish, resolvePage
  const cache = createDiscoverPageCache({ fetchFirst: (_, { onPreview }) => {
    publish = onPreview
    return new Promise(resolve => { resolvePage = resolve })
  } })
  assert.equal(cache.prefetch(base), true)
  await tick()
  const early = { items: [{ id: 'kitsu-42' }] }
  publish(early)
  early.items[0].id = 'producer mutated'
  publish({ items: [], revokedIds: ['kitsu-42'] })
  assert.equal(cache.read(base), undefined)
  const previews = []
  const active = cache.load(base, { onPreview: result => previews.push(result) })
  assert.deepEqual(previews, [{ items: [], revokedIds: ['kitsu-42'] }])
  const safe = { items: [{ id: 'replacement' }], revokedIds: ['kitsu-42'] }
  publish(safe)
  assert.deepEqual(previews[1], safe)
  resolvePage(page('complete'))
  assert.equal((await active).items[0].id, 'complete')
  assert.equal(cache.read(base).items[0].id, 'complete')
  publish({ items: [{ id: 'late' }] })
  assert.equal(previews.length, 2)
})

test('coalesced readers get independent preview objects and canceled readers get no further previews', async () => {
  let publish, resolvePage
  const cache = createDiscoverPageCache({ fetchFirst: (_, { onPreview }) => {
    publish = onPreview
    return new Promise(resolve => { resolvePage = resolve })
  } })
  const cancel = new AbortController()
  let deliveries = 0
  const first = cache.load(base, { signal: cancel.signal, onPreview: result => {
    deliveries++
    result.items[0].id = 'mutated by first consumer'
  } })
  const secondTitles = []
  const second = cache.load(base, { onPreview: result => secondTitles.push(result.items[0]?.id) })
  await tick()
  publish({ items: [{ id: 'one' }] })
  cancel.abort()
  await assert.rejects(first, { name: 'AbortError' })
  publish({ items: [{ id: 'two' }] })
  resolvePage(page())
  await second
  assert.equal(deliveries, 1)
  assert.deepEqual(secondTitles, ['one', 'two'])
})

test('proven preview revocations cannot re-enter a final cache through a stale lane or sidecar', async () => {
  const dropped = { id: 'kitsu-42' }, compatible = { id: 'kitsu-43' }
  const cache = createDiscoverPageCache({ fetchFirst: async (_, { onPreview }) => {
    onPreview({ items: [dropped] })
    onPreview({ items: [], revokedIds: [dropped.id] })
    onPreview({ items: [dropped, compatible] })
    return { items: [dropped, compatible], related: [dropped], seriesMetadata: [dropped] }
  } })
  const received = []
  const result = await cache.load(base, { onPreview: candidate => received.push(candidate) })
  assert.deepEqual(received.map(candidate => candidate.items), [[dropped], [], [compatible]])
  assert.deepEqual(result, { items: [compatible], related: [], seriesMetadata: [], revokedIds: [dropped.id] })
  assert.deepEqual(cache.read(base), result)
})

test('one retained previewed request supports quick return without a second fetch', async () => {
  const mecha = { ...base, genre: 'mecha' }
  const loads = new Map()
  const cache = createDiscoverPageCache({ fetchFirst: ({ genre }, { signal, onPreview }) => {
    onPreview({ items: [{ id: genre }] })
    return new Promise(resolve => loads.set(genre, { signal, resolve }))
  } })
  const firstOwner = new AbortController()
  const seen = []
  const first = cache.load(base, { signal: firstOwner.signal, onPreview: preview => seen.push(preview.items[0].id) })
  await tick()
  const initial = loads.get(base.genre)
  assert.equal(cache.retainPreviewed(base), true)
  firstOwner.abort()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(initial.signal.aborted, false)
  const secondOwner = new AbortController()
  const second = cache.load(mecha, { signal: secondOwner.signal })
  await tick()
  assert.equal(cache.retainPreviewed(mecha), false, 'keep only one background request')
  cache.cancelPrefetch(base)
  secondOwner.abort()
  await assert.rejects(second, { name: 'AbortError' })
  const same = cache.load(base, { onPreview: preview => seen.push(preview.items[0].id) })
  assert.equal(loads.get(base.genre), initial)
  assert.deepEqual(seen, ['isekai', 'isekai'])
  initial.resolve(page('done'))
  assert.equal((await same).items[0].id, 'done')
})


test('a same-filter theme hop keeps one already previewed flight without retaining a second', async () => {
  const b = { ...base, genre: 'mecha' }, c = { ...base, genre: 'school-life' }
  const flights = new Map()
  const cache = createDiscoverPageCache({ fetchFirst: ({ genre }, { signal, onPreview }) => {
    onPreview({ items: [{ id: genre }] })
    return new Promise(resolve => flights.set(genre, { signal, resolve }))
  } })
  const aOwner = new AbortController()
  const a = cache.load(base, { signal: aOwner.signal })
  await tick()
  const first = flights.get(base.genre)
  cache.cancelPrefetch(b)
  assert.equal(cache.retainPreviewed(base), true)
  aOwner.abort()
  await assert.rejects(a, { name: 'AbortError' })

  const bOwner = new AbortController()
  const bResult = cache.load(b, { signal: bOwner.signal })
  await tick()
  cache.cancelPrefetch(c)
  assert.equal(first.signal.aborted, false, 'a visible public preview is not a hover-prefetch')
  assert.equal(cache.retainPreviewed(b), false, 'only one detached flight can finish')
  bOwner.abort()
  await assert.rejects(bResult, { name: 'AbortError' })
  assert.equal(flights.get(b.genre).signal.aborted, true)

  const returned = []
  const aAgain = cache.load(base, { onPreview: value => returned.push(value.items[0].id) })
  assert.equal(flights.get(base.genre), first)
  assert.deepEqual(returned, ['isekai'])
  first.resolve(page('final-isekai'))
  assert.equal((await aAgain).items[0].id, 'final-isekai')
})

test('retained public previews are cancelled by an age/sort change or leaving Discover', async () => {
  for (const next of [{ ...base, age: 'R' }, { ...base, sort: 'rated' }, undefined]) {
    let source
    const cache = createDiscoverPageCache({ fetchFirst: (_, { signal, onPreview }) => {
      source = signal
      onPreview({ items: [{ id: 'public' }] })
      return new Promise(() => {})
    } })
    const owner = new AbortController()
    const result = cache.load(base, { signal: owner.signal })
    await tick()
    assert.equal(cache.retainPreviewed(base), true)
    owner.abort()
    await assert.rejects(result, { name: 'AbortError' })
    assert.equal(source.aborted, false)
    cache.cancelPrefetch(next)
    assert.equal(source.aborted, true)
  }
})

test('hard catalog denials remove stale rows from ready and pending themes without aborting them', async () => {
  const dropped = { id: 'kitsu-408' }, safe = { id: 'kitsu-409' }
  const b = { ...base, genre: 'mecha' }, c = { ...base, genre: 'school-life' }
  let now = 0, pending
  const source = { items: [dropped, safe], related: [dropped], seriesMetadata: [dropped] }
  const cache = createDiscoverPageCache({ clock: () => now, ttl: 60, fetchFirst({ genre }, options) {
    if (genre !== b.genre) return source
    options.onPreview({ items: [dropped, safe] })
    return new Promise(resolve => { pending = { resolve, signal: options.signal } })
  } })
  await cache.load(base)
  const previews = []
  const inFlight = cache.load(b, { onPreview: result => previews.push(result.items.map(item => item.id)) })
  await tick()
  cache.invalidateTitles([dropped.id])
  assert.equal(cache.isInvalidated(dropped.id), true)
  assert.equal(pending.signal.aborted, false, 'unrelated running fetch continues')
  assert.deepEqual(cache.read(base).items, [safe])
  assert.deepEqual(previews, [[dropped.id, safe.id], [safe.id]])
  pending.resolve(source)
  assert.deepEqual((await inFlight).items, [safe])
  assert.deepEqual((await cache.load(c)).items, [safe], 'late authoritative result cannot restore a known blocked row')
  now = 61
  assert.equal(cache.isInvalidated(dropped.id), false)
  assert.deepEqual((await cache.load(c)).items, [dropped, safe], 'bounded negative evidence may expire after fresh lookup')
})

test('a passive first-page prefetch applies hard proof from either preview or settlement', async () => {
  const dropped = { id: 'kitsu-408' }, safe = { id: 'kitsu-409' }
  const b = { ...base, genre: 'mecha' }
  for (const phase of ['preview', 'settlement']) {
    const cache = createDiscoverPageCache({ fetchFirst({ genre }, { onPreview }) {
      if (genre === base.genre) return { items: [dropped, safe] }
      if (phase === 'preview') onPreview({ items: [safe], hardRevokedIds: [dropped.id] })
      return phase === 'settlement' ? { items: [safe], hardRevokedIds: [dropped.id] } : { items: [safe] }
    } })
    await cache.load(base)
    assert.equal(cache.prefetch(b), true)
    await tick()
    assert.deepEqual(cache.read(base).items, [safe])
    assert.deepEqual(cache.read(b).items, [safe])
  }
})

test('hard proof notifies active deck only once, whether seen via a background preview or final result', async () => {
  const events = []
  const cache = createDiscoverPageCache({ onHardRevocations: ids => events.push(ids), fetchFirst(_, { onPreview }) {
    onPreview({ items: [], hardRevokedIds: ['kitsu-408', 'kitsu-408'] })
    return { items: [], hardRevokedIds: ['kitsu-408'] }
  } })
  assert.equal(cache.prefetch(base), true)
  await tick()
  assert.deepEqual(events, [['kitsu-408']])
  cache.invalidateTitles(['kitsu-408'])
  await tick()
  assert.deepEqual(events, [['kitsu-408']])
  cache.invalidateTitles(['kitsu-409'])
  cache.clear()
  await tick()
  assert.deepEqual(events, [['kitsu-408']], 'cleared cache does not report obsolete known public data')
})