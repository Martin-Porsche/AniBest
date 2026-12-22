import assert from 'node:assert/strict'
import test from 'node:test'
import { loadRecommendationPool } from '../src/discovery-pool.js'

const page = (ids, hasMore = true) => ({ items: ids.map(id => ({ id })), hasMore })
const ids = result => result.items.map(item => item.id)
const summary = calls => calls.map(({ page, filters }) => [filters.sort, page])

test('starts public feeds in parallel, forwards only chosen genre and age, and interleaves roughly 2:1', async () => {
  const calls = []
  const controller = new AbortController()
  const pending = loadRecommendationPool(undefined, {
    signal: controller.signal,
    filters: { genre: 'romantic-comedy', age: 'PG', sort: 'recommended', account: 'private', notes: 'private' },
    fetchPage(nextPage, options) {
      return new Promise(resolve => calls.push({ page: nextPage, ...options, resolve }))
    },
  })
  assert.deepEqual(summary(calls), [['popular', 1], ['recent', 1]])
  assert.equal(calls[0].signal, controller.signal)
  assert.notEqual(calls[1].signal, controller.signal)
  assert.equal(calls[1].signal.aborted, false)
  for (const call of calls) {
    assert.deepEqual(call.filters, { genre: 'romantic-comedy', age: 'PG', sort: call.filters.sort })
  }
  calls[1].resolve(page(['r1', 'r2', 'r3']))
  calls[0].resolve(page(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']))
  const result = await pending
  assert.deepEqual(ids(result), ['p1', 'p2', 'r1', 'p3', 'p4', 'r2', 'p5', 'p6', 'r3'])
  assert.equal(result.hasMore, true)
})

test('drops duplicates across both sources and batches while keeping independent exhausted cursors', async () => {
  const calls = []
  const options = { fetchPage(nextPage, { filters }) {
    calls.push({ page: nextPage, filters })
    if (filters.sort === 'recent') return page(['p1', 'r1'], false)
    return nextPage === 1 ? page(['p1', 'p2', 'p1', 'p3']) : page(['r1', 'p3', 'p4'], false)
  } }
  const first = await loadRecommendationPool(undefined, options)
  const second = await loadRecommendationPool(first.state, options)
  const exhausted = await loadRecommendationPool(second.state, options)
  assert.deepEqual(ids(first), ['p1', 'p2', 'r1', 'p3'])
  assert.deepEqual(ids(second), ['p4'])
  assert.deepEqual(ids(exhausted), [])
  assert.deepEqual(summary(calls), [['popular', 1], ['recent', 1], ['popular', 2]])
  assert.equal(second.hasMore, false)
  assert.equal(exhausted.hasMore, false)
})

test('a failing companion retries the same cursor once, then parks without slowing further pages', async () => {
  const calls = []
  const options = { fetchPage(nextPage, { filters }) {
    calls.push({ page: nextPage, filters })
    if (filters.sort === 'recent') throw Error('supplement unavailable')
    return page(['p' + nextPage], nextPage < 3)
  } }
  const first = await loadRecommendationPool(undefined, options)
  const second = await loadRecommendationPool(first.state, options)
  const third = await loadRecommendationPool(second.state, options)
  assert.deepEqual(ids(first), ['p1'])
  assert.deepEqual(ids(second), ['p2'])
  assert.deepEqual(ids(third), ['p3'])
  assert.deepEqual(summary(calls), [['popular', 1], ['recent', 1], ['popular', 2], ['recent', 1], ['popular', 3]])
  assert.equal(first.hasMore, true)
  assert.equal(third.hasMore, true)
  await assert.rejects(loadRecommendationPool(third.state, options), /supplement unavailable/)
  assert.deepEqual(summary(calls).slice(-1), [['recent', 1]])
  const recovered = await loadRecommendationPool(third.state, { fetchPage(nextPage,{filters}) {
    assert.equal(nextPage, 1)
    assert.equal(filters.sort, 'recent')
    return page(['r1'], false)
  } })
  assert.deepEqual(ids(recovered), ['r1'])
  assert.equal(recovered.hasMore, false)
})

test('advances a recovered feed independently and tolerates missing popular results', async () => {
  const calls = []
  let unavailable = true
  const options = { fetchPage(nextPage, { filters }) {
    calls.push({ page: nextPage, filters })
    if (filters.sort === 'popular' && unavailable) throw Error('primary unavailable')
    return filters.sort === 'popular' ? page(['p1']) : page(['r' + nextPage], nextPage < 2)
  } }
  const first = await loadRecommendationPool(undefined, options)
  unavailable = false
  const second = await loadRecommendationPool(first.state, options)
  assert.deepEqual(ids(first), ['r1'])
  assert.deepEqual(ids(second), ['p1', 'r2'])
  assert.deepEqual(summary(calls), [['popular', 1], ['recent', 1], ['popular', 1], ['recent', 2]])
})

test('a total outage exposes the preferred provider error and leaves page state available for retry', async () => {
  const first = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) { return page([filters.sort + '1']) } })
  const preferred = Error('primary offline')
  const seen = []
  await assert.rejects(loadRecommendationPool(first.state, { fetchPage(nextPage, { filters }) {
    seen.push([filters.sort, nextPage])
    throw filters.sort === 'popular' ? preferred : Error('recent offline')
  } }), error => error === preferred)
  const recovered = await loadRecommendationPool(first.state, { fetchPage(nextPage, { filters }) {
    seen.push([filters.sort, nextPage])
    return page([filters.sort + '2'], false)
  } })
  assert.deepEqual(seen, [['popular', 2], ['recent', 2], ['popular', 2], ['recent', 2]])
  assert.deepEqual(ids(recovered), ['popular2', 'recent2'])
})

test('empty but nonterminal pages advance without losing the next opportunity', async () => {
  const calls = []
  const options = { fetchPage(nextPage, { filters }) {
    calls.push({ page: nextPage, filters })
    if (filters.sort === 'recent') return page([], false)
    return nextPage === 1 ? page([]) : page(['p2'], false)
  } }
  const first = await loadRecommendationPool(undefined, options)
  assert.deepEqual(ids(first), [])
  assert.equal(first.hasMore, true)
  assert.deepEqual(ids(await loadRecommendationPool(first.state, options)), ['p2'])
  assert.deepEqual(summary(calls), [['popular', 1], ['recent', 1], ['popular', 2]])
})

test('abort before or during a request does not publish candidate pages or advance the input state', async () => {
  const first = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) { return page([filters.sort + '1']) } })
  const controller = new AbortController()
  const reason = new DOMException('Changed genre', 'AbortError')
  const calls = []
  const pending = loadRecommendationPool(first.state, {
    signal: controller.signal,
    fetchPage(nextPage, options) {
      return new Promise(resolve => calls.push({ page: nextPage, ...options, resolve }))
    },
  })
  calls[0].resolve(page(['stale']))
  controller.abort(reason)
  assert.equal(calls[1].signal.aborted, true)
  await assert.rejects(pending, error => error === reason)
  calls[1].resolve(page(['also-stale']))
  await assert.rejects(loadRecommendationPool(first.state, {
    signal: controller.signal,
    fetchPage() { assert.fail('an already-aborted deck called the catalog') },
  }), error => error === reason)
  const fresh = await loadRecommendationPool(first.state, { fetchPage(nextPage, { filters }) {
    assert.equal(nextPage, 2)
    return page([filters.sort + '2'])
  } })
  assert.deepEqual(ids(fresh), ['popular2', 'recent2'])
})

test('changing either public filter resets the cursors and previously seen candidate IDs', async () => {
  const options = {
    filters: { genre: 'action', age: 'PG' },
    fetchPage: (offset, { filters }) => {
      assert.equal(offset, 1)
      return page([filters.sort + '1'])
    },
  }
  const first = await loadRecommendationPool(undefined, options)
  const otherGenre = await loadRecommendationPool(first.state, { ...options, filters: { genre: 'drama', age: 'PG' } })
  const otherAge = await loadRecommendationPool(first.state, { ...options, filters: { genre: 'action', age: 'R' } })
  assert.deepEqual(ids(first), ids(otherGenre))
  assert.deepEqual(ids(first), ids(otherAge))
})

test('the real catalog adapter applies theme and safety filters to both public lanes', async (t) => {
  const calls = []
  const categories = [
    { type: 'categories', id: 'romance', attributes: { slug: 'romance', title: 'Romance' } },
    { type: 'categories', id: 'comedy', attributes: { slug: 'comedy', title: 'Comedy' } },
  ]
  const resource = (id, attributes = {}, tags = categories) => ({
    type: 'anime', id,
    attributes: { canonicalTitle: 'Title ' + id, ageRating: 'PG', nsfw: false, status: 'finished', ...attributes },
    relationships: { categories: { data: tags.map(({ id }) => ({ type: 'categories', id })) } },
  })
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const url = new URL(address)
    calls.push({ params: url.searchParams, init })
    const recent = url.searchParams.get('sort') === '-startDate'
    const data = recent ? [
      resource('11'), resource('21'), resource('22', { status: 'upcoming' }),
      resource('23', { ageRating: 'R' }), resource('24', { nsfw: true }),
    ] : [
      resource('11'), resource('12'), resource('13', {}, categories.slice(0, 1)),
    ]
    return Response.json({ data, included: categories, meta: { count: data.length } })
  })
  const result = await loadRecommendationPool(undefined, { filters: { genre: 'romantic-comedy', age: 'PG' } })
  assert.deepEqual(ids(result), ['kitsu-11', 'kitsu-12', 'kitsu-21'])
  assert.equal(result.hasMore, false)
  assert.deepEqual(calls.map(({ params }) => params.get('sort')), ['popularityRank', '-startDate'])
  for (const { params, init } of calls) {
    assert.equal(params.get('filter[categories]'), 'romance,comedy')
    assert.equal(params.get('filter[ageRating]'), 'PG')
    assert.equal(params.get('page[offset]'), '0')
    assert.equal(params.has('filter[text]'), false)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.body, undefined)
  }
  assert.equal(calls[0].params.has('filter[status]'), false)
  assert.equal(calls[1].params.get('filter[status]'), 'current,finished')
})

test('a loaded pool waits at most two seconds for a stalled recent page without advancing that lane', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) { return page([filters.sort + '0']) } })
  const controller = new AbortController()
  let supplemental
  let finished = false
  const resultPromise = loadRecommendationPool(first.state, {
    signal: controller.signal,
    fetchPage(_, { signal, filters }) {
      if (filters.sort === 'popular') return page(['p1'])
      supplemental = signal
      return new Promise(() => {})
    },
  }).then(value => {
    finished = true
    return value
  })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(1999)
  assert.equal(finished, false)
  assert.equal(supplemental.aborted, false)
  t.mock.timers.tick(1)
  const result = await resultPromise
  assert.deepEqual(ids(result), ['p1'])
  assert.equal(supplemental.aborted, true)
  assert.equal(controller.signal.aborted, false)
  assert.deepEqual(result.state.feeds.recent, { page: 2, hasMore: true, failures: 0 })
})

test('first usable popular page defers only the slow recent cursor and accepts it next batch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let recentSignal, finishRecent
  const calls = []
  const pending = loadRecommendationPool(undefined, {
    fetchPage(cursor, { signal, filters: { sort } }) {
      calls.push([sort, cursor])
      if (sort === 'popular') return page(['popular1'])
      recentSignal = signal
      return new Promise(resolve => { finishRecent = resolve })
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(349)
  assert.equal(recentSignal.aborted, false)
  t.mock.timers.tick(1)
  assert.equal(recentSignal.aborted, true)
  const result = await pending
  assert.deepEqual(ids(result), ['popular1'])
  assert.equal(result.deferredRecent, true)
  assert.deepEqual(result.state.feeds.recent, { page: 1, hasMore: true, failures: 0 })
  finishRecent({ ...page(['stale-recent'], false), related: [{ id: 'stale-relation' }] })
  assert.deepEqual(result.related, [])
  const next = await loadRecommendationPool(result.state, {
    fetchPage(cursor, { filters: { sort } }) {
      calls.push([sort, cursor])
      return page(sort === 'popular' ? ['p2', 'p3', 'p4'] : ['p3', 'recent1', 'recent2'], false)
    },
  })
  assert.deepEqual(calls, [['popular', 1], ['recent', 1], ['popular', 2], ['recent', 1]])
  assert.deepEqual(ids(next), ['p2', 'p3', 'recent1', 'p4', 'recent2'])
  assert.equal(next.hasMore, false)
})

test('a blocked sequel does not start the early deadline for usable recent results', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let recentSignal, finishRecent
  const pending = loadRecommendationPool(undefined, {
    fetchPage(_, { signal, filters: { sort } }) {
      if (sort === 'popular') return { items: [{
        id: 'sequel', title: 'Saga Season 2', seasonHint: 2, prerequisites: ['missing'], seriesDataIncomplete: false,
      }], hasMore: false }
      recentSignal = signal
      return new Promise(resolve => { finishRecent = resolve })
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(3000)
  assert.equal(recentSignal.aborted, false)
  finishRecent(page(['independent'], false))
  assert.ok(ids(await pending).includes('independent'))
})

test('the recent lane retains the provider timeout when the popular lane rejects', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let supplemental
  let complete
  const pending = loadRecommendationPool(undefined, {
    fetchPage(_, { signal, filters }) {
      if (filters.sort === 'popular') throw Error('primary offline')
      supplemental = signal
      return new Promise(resolve => { complete = resolve })
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(6000)
  assert.equal(supplemental.aborted, false)
  complete(page(['r1'], false))
  assert.deepEqual(ids(await pending), ['r1'])
})

test('an empty or duplicate-only popular batch does not cut short its useful recent companion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) { return page([filters.sort + '1']) } })
  for (const popular of [[], ['popular1']]) {
    let supplemental
    let finish
    const pending = loadRecommendationPool(first.state, { fetchPage(_, { signal, filters }) {
      if (filters.sort === 'popular') return page(popular)
      supplemental = signal
      return new Promise(resolve => { finish = resolve })
    } })
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(2500)
    assert.equal(supplemental.aborted, false)
    finish(page(['recent2']))
    assert.deepEqual(ids(await pending), ['recent2'])
  }
})

test('tries a parked lane once when the only healthy lane fails outright', async () => {
  const calls = []
  const primary = Error('primary offline')
  const s1 = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) {
    if (filters.sort === 'recent') throw Error('recent offline')
    return page(['popular1'])
  } })
  const s2 = await loadRecommendationPool(s1.state, { fetchPage(_, { filters }) {
    if (filters.sort === 'recent') throw Error('recent offline')
    return page(['popular2'])
  } })
  const result = await loadRecommendationPool(s2.state, { fetchPage(nextPage,{filters}) {
    calls.push([filters.sort,nextPage])
    if (filters.sort === 'popular') throw primary
    return page(['recent1'], false)
  } })
  assert.deepEqual(calls, [['popular', 3], ['recent', 1]])
  assert.deepEqual(ids(result), ['recent1'])
  assert.equal(result.hasMore, true)
})

test('deduplicates public series sidecars and fills missing information without adding candidates', async () => {
  const result = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) {
    if (filters.sort === 'popular') {
      return {
        ...page(['p1', 'p2'], false),
        related: [undefined, { id: '' }, { id: 'kitsu-1', title: 'First', poster: null, prerequisites: [], titleAliases: ['Name'] }],
        seriesMetadata: [{ id: 'kitsu-3', title: 'Third', startDate: null, prerequisites: ['kitsu-2'], seriesDataIncomplete: true }],
      }
    }
    return {
      ...page(['r1'], false),
      related: [{ id: 'kitsu-1', title: 'Different title', poster: 'public-card.jpg', titleAliases: ['Name', 'Alt'] }, { id: 'kitsu-2', title: 'Second' }],
      seriesMetadata: [
        { id: 'kitsu-3', startDate: '2021-01-01', prerequisites: ['kitsu-2', 'kitsu-1'], seriesDataIncomplete: false },
        { id: 'kitsu-4', seasonHint: 2 },
      ],
    }
  } })
  assert.deepEqual(ids(result), ['p1', 'p2', 'r1'])
  assert.deepEqual([...result.state.seen], ['p1', 'p2', 'r1'])
  assert.deepEqual(result.related, [
    { id: 'kitsu-1', title: 'First', poster: 'public-card.jpg', prerequisites: [], titleAliases: ['Name', 'Alt'] },
    { id: 'kitsu-2', title: 'Second' },
  ])
  assert.deepEqual(result.seriesMetadata, [
    { id: 'kitsu-3', title: 'Third', startDate: '2021-01-01', prerequisites: ['kitsu-2', 'kitsu-1'], seriesDataIncomplete: false },
    { id: 'kitsu-4', seasonHint: 2 },
  ])
})

test('partial pages propagate only successful sidecars and do not mark related IDs as seen', async () => {
  const first = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) {
    if (filters.sort === 'recent') throw Error('supplement offline')
    return { ...page(['popular1']), related: [{ id: 'kitsu-42' }], seriesMetadata: [{ id: 'kitsu-43' }] }
  } })
  assert.deepEqual(first.related, [{ id: 'kitsu-42' }])
  assert.deepEqual(first.seriesMetadata, [{ id: 'kitsu-43' }])
  assert.equal(first.state.seen.has('kitsu-42'), false)
  const next = await loadRecommendationPool(first.state, { fetchPage(cursor, { filters }) {
    if (filters.sort === 'popular') {
      assert.equal(cursor, 2)
      return { ...page(['kitsu-42'], false), related: null }
    }
    assert.equal(cursor, 1)
    return { ...page(['recent1'], false), seriesMetadata: [{ id: 'kitsu-44' }] }
  } })
  assert.deepEqual(ids(next), ['kitsu-42', 'recent1'])
  assert.deepEqual(next.related, [])
  assert.deepEqual(next.seriesMetadata, [{ id: 'kitsu-44' }])
  const exhausted = await loadRecommendationPool(next.state, { fetchPage() { assert.fail('an exhausted deck called the catalog') } })
  assert.deepEqual(exhausted.related, [])
  assert.deepEqual(exhausted.seriesMetadata, [])
})

test('complete series evidence discards a provisional requirement in either lane but keeps aliases', async () => {
  const partial = { id: 'kitsu-7', prerequisites: ['kitsu-99'], seriesDataIncomplete: true, titleAliases: ['Partial alias'] }
  const exact = { id: 'kitsu-7', prerequisites: ['kitsu-6'], seriesDataIncomplete: false, titleAliases: ['Verified alias'] }
  for (const [popular, recent] of [[partial, exact], [exact, partial]]) {
    const result = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) {
      return { ...page([], false), seriesMetadata: [filters.sort === 'popular' ? popular : recent] }
    } })
    assert.deepEqual(result.seriesMetadata[0].prerequisites, ['kitsu-6'])
    assert.equal(result.seriesMetadata[0].seriesDataIncomplete, false)
    assert.deepEqual(new Set(result.seriesMetadata[0].titleAliases), new Set(['Partial alias', 'Verified alias']))
  }

  for (const seriesDataIncomplete of [true, false]) {
    const result = await loadRecommendationPool(undefined, { fetchPage(_, { filters }) {
      return { ...page([], false), seriesMetadata: [{ ...(filters.sort === 'popular' ? partial : exact), seriesDataIncomplete }] }
    } })
    assert.deepEqual(result.seriesMetadata[0].prerequisites, ['kitsu-99', 'kitsu-6'])
    assert.equal(result.seriesMetadata[0].seriesDataIncomplete, seriesDataIncomplete)
  }
})

test('a fulfilled lane with optional predecessor outage marks the merged pool uncacheable', async () => {
  const result = await loadRecommendationPool(undefined, {
    fetchPage(_, { filters: { sort } }) {
      return sort === 'recent' ? { ...page(['recent'], false), cacheable: false } : page(['popular'], false)
    },
  })
  assert.deepEqual(ids(result), ['popular', 'recent'])
  assert.equal(result.cacheable, false)
  assert.equal(result.hasMore, false)
})
test('one recent-only recovery never consumes the existing popular cursor or parks a failed recovery', async () => {
  const calls = []
  const initial = await loadRecommendationPool(undefined, {
    fetchPage(_, { filters: { sort } }) { return page([sort + '1']) },
  })
  assert.equal(initial.deferredRecent, undefined)
  const outage = Error('supplement offline')
  await assert.rejects(loadRecommendationPool(initial.state, {
    recentOnly: true,
    fetchPage(cursor, { filters: { sort } }) {
      calls.push([sort, cursor])
      throw outage
    },
  }), error => error === outage)
  const next = await loadRecommendationPool(initial.state, {
    recentOnly: true,
    fetchPage(cursor, { filters: { sort } }) {
      calls.push([sort, cursor])
      return page(['recent2'], false)
    },
  })
  assert.deepEqual(calls, [['recent', 2], ['recent', 2]])
  assert.deepEqual(ids(next), ['recent2'])
  assert.deepEqual(next.state.feeds.popular, initial.state.feeds.popular)
  assert.equal(next.state.feeds.recent.hasMore, false)
  assert.equal(next.hasMore, true)
  assert.equal(next.deferredRecent, undefined)
})

const previewRoot = (id, title = id) => ({ id, title, ageRating: 'PG', seasonHint: null, prerequisites: [], seriesDataIncomplete: false })
const browserCatalogRow = (id, title, attributes = {}, relations = []) => ({
  id: String(id), type: 'anime',
  attributes: { canonicalTitle: title, ageRating: 'PG', nsfw: false, status: 'finished', subtype: 'TV', ...attributes },
  relationships: { categories: { data: [] }, mediaRelationships: { data: relations.map(id => ({ type: 'mediaRelationships', id })) } },
})

test('progressive popular preview does not restart or shorten its already pending recent feed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const popular = previewRoot('p')
  const recent = previewRoot('r')
  const previews = []
  const calls = []
  let finish, recentSignal, complete = false
  const pending = loadRecommendationPool(undefined, {
    onPreview: value => previews.push(ids(value)),
    fetchPage(cursor, { filters: { sort }, signal, onPreview }) {
      calls.push([sort, cursor])
      if (sort === 'popular') {
        onPreview({ items: [popular] })
        return { items: [popular], hasMore: false }
      }
      recentSignal = signal
      return new Promise(resolve => { finish = resolve })
    },
  }).then(value => (complete = true, value))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(previews, [['p']])
  t.mock.timers.tick(2500)
  assert.equal(complete, false)
  assert.equal(recentSignal.aborted, false)
  finish({ items: [recent, popular], hasMore: true })
  const result = await pending
  assert.deepEqual(calls, [['popular', 1], ['recent', 1]])
  assert.deepEqual(previews, [['p'], ['p', 'r']])
  assert.deepEqual(ids(result), ['p', 'r'])
  assert.deepEqual(result.state.feeds, {
    popular: { page: 2, hasMore: false, failures: 0 }, recent: { page: 2, hasMore: true, failures: 0 },
  })
})

test('a later resolved prequel on a shared title revokes its preview and excludes it from the final deck', async (t) => {
  const root = browserCatalogRow(87001, 'Shared Title')
  const later = browserCatalogRow(87001, 'Shared Title', {}, ['receipt'])
  const parent = browserCatalogRow(87002, 'Earlier Title')
  const edge = { id: 'receipt', type: 'mediaRelationships', attributes: { role: 'prequel' },
    relationships: { destination: { data: { id: parent.id, type: 'anime' } } } }
  let finishRecent
  t.mock.method(globalThis, 'fetch', (address) => {
    if (new URL(address).searchParams.get('sort') === '-startDate') {
      return new Promise(resolve => { finishRecent = () => resolve(Response.json({ data: [later], included: [parent, edge] })) })
    }
    return Response.json({ data: [root], included: [] })
  })
  const snapshots = []
  const pending = loadRecommendationPool(undefined, { onPreview: value => snapshots.push(value) })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(ids(snapshots[0]), ['kitsu-87001'])
  finishRecent()
  const result = await pending
  assert.ok(snapshots.some(snapshot => snapshot.revokedIds?.includes('kitsu-87001') && !ids(snapshot).includes('kitsu-87001')))
  assert.deepEqual(result.revokedIds, ['kitsu-87001'])
  assert.ok(!ids(result).includes('kitsu-87001'))
  assert.deepEqual(result.related.map(({ id }) => id), ['kitsu-87002'])
})

test('explicit denial on a shared linked parent emits empty revocation and cannot leak a denied card', async (t) => {
  const root = browserCatalogRow(88001, 'Shared Title')
  const laterParent = browserCatalogRow(88001, 'Denied Update', { nsfw: true })
  const child = browserCatalogRow(88002, 'Following Title', {}, ['relation'])
  const edge = { id: 'relation', type: 'mediaRelationships', attributes: { role: 'prequel' },
    relationships: { destination: { data: { id: root.id, type: 'anime' } } } }
  let finishRecent
  t.mock.method(globalThis, 'fetch', (address) => {
    if (new URL(address).searchParams.get('sort') === '-startDate') {
      return new Promise(resolve => { finishRecent = () => resolve(Response.json({ data: [child], included: [laterParent, edge] })) })
    }
    return Response.json({ data: [root], included: [] })
  })
  const snapshots = []
  const pending = loadRecommendationPool(undefined, { onPreview: value => snapshots.push(value) })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(ids(snapshots[0]), ['kitsu-88001'])
  finishRecent()
  const result = await pending
  assert.deepEqual(snapshots.at(-1), { items: [], related: [], seriesMetadata: [], revokedIds: ['kitsu-88001'], hardRevokedIds: ['kitsu-88001'] })
  assert.deepEqual(result.revokedIds, ['kitsu-88001'])
  assert.deepEqual(result.hardRevokedIds, ['kitsu-88001'])
  assert.ok(!JSON.stringify(result).includes('Denied Update'))
})

test('definitive preview revocation is sticky even if settlement replaces its evidence', async () => {
  const root = previewRoot('shared', 'Original title')
  const alternate = previewRoot('alternate', 'Different title')
  const snapshots = []
  const result = await loadRecommendationPool(undefined, {
    onPreview: value => snapshots.push(value),
    fetchPage(_, { filters: { sort }, onPreview }) {
      if (sort === 'popular') { onPreview({ items: [root] }); return { items: [root], hasMore: false } }
      onPreview({ items: [previewRoot('shared', 'Mismatched title')] })
      onPreview({ items: [alternate] })
      return { items: [alternate], hasMore: false }
    },
  })
  assert.deepEqual(snapshots.map(ids), [['shared'], [], ['alternate']])
  assert.deepEqual(result.revokedIds, ['shared'])
  assert.deepEqual(ids(result), ['alternate'])
  assert.ok(result.state.seen.has('shared'))
})

test('aborting a progressive deck prevents any later preview and keeps cursors uncommitted', async () => {
  const controller = new AbortController()
  const previews = []
  let pushRecent, finishRecent
  const pending = loadRecommendationPool(undefined, {
    signal: controller.signal,
    onPreview: value => previews.push(ids(value)),
    fetchPage(_, { filters: { sort }, onPreview }) {
      if (sort === 'popular') {
        const p = previewRoot('popular')
        onPreview({ items: [p] })
        return { items: [p], hasMore: true }
      }
      pushRecent = onPreview
      return new Promise(resolve => { finishRecent = resolve })
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  const late = { items: [previewRoot('late')], hasMore: true }
  pushRecent(late)
  finishRecent(late)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(previews, [['popular']])
})

test('authoritative later-page revocation suppresses the same ID from another lane and its related sidecar', async () => {
  const id = 'kitsu-408'
  const first = await loadRecommendationPool(undefined, {
    fetchPage(_, { filters }) { return page([filters.sort === 'popular' ? id : 'recent-first']) },
  })
  const second = await loadRecommendationPool(first.state, {
    fetchPage(_, { filters }) {
      return filters.sort === 'popular' ? { ...page(['good']), hardRevokedIds: [id] } : {
        ...page([id]),
        related: [{ id }], seriesMetadata: [{ id }],
      }
    },
  })
  assert.deepEqual(ids(second), ['good'])
  assert.deepEqual(second.revokedIds, [id])
  assert.deepEqual(second.hardRevokedIds, [id])
  assert.deepEqual(second.related, [])
  assert.deepEqual(second.seriesMetadata, [])
})