import assert from 'node:assert/strict'
import test from 'node:test'
import { catalogFilters, discoverAnime, searchAnime } from '../src/catalog-api.js'
import { normalizeEntry } from '../src/domain.js'

function anime(id, attributes = {}, related = []) {
  return {
    id,
    type: 'anime',
    attributes: {
      canonicalTitle: 'Naruto',
      slug: 'naruto',
      ageRating: 'PG',
      nsfw: false,
      status: 'finished',
      episodeCount: 220,
      synopsis: 'Nindža <b>trénuje.</b>',
      posterImage: { medium: 'https://media.kitsu.app/anime/poster_images/11/medium.jpg' },
      ...attributes,
    },
    relationships: { categories: { data: related.map((id) => ({ id, type: 'categories' })) } },
  }
}

function category(id, slug, title) {
  return { id, type: 'categories', attributes: { slug, title } }
}

test('search sends only a bounded Unicode title and public catalog parameters', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (...args) => {
    calls.push(args)
    return Response.json({ data: [anime('11', {}, ['c1'])], included: [category('c1', 'action', 'Action')] })
  })
  assert.deepEqual(await searchAnime(' '), [])
  assert.deepEqual(await searchAnime('A'), [])
  assert.deepEqual(await searchAnime({ note: 'must not be sent' }), [])
  assert.equal(calls.length, 0)
  const result = await searchAnime('  Naruto　疾風伝   ' + '🙂'.repeat(100))
  const [request, init] = calls[0]
  const url = new URL(request)
  assert.equal(url.origin + url.pathname, 'https://kitsu.app/api/edge/anime')
  const query = url.searchParams.get('filter[text]')
  assert.match(query, /^Naruto 疾風伝 🙂/)
  assert.equal(Array.from(query).length, 80)
  assert.deepEqual([...url.searchParams.keys()].sort(), [
    'fields[anime]', 'fields[categories]', 'filter[ageRating]', 'filter[text]', 'include', 'page[limit]', 'page[offset]',
  ])
  assert.equal(url.searchParams.get('filter[ageRating]'), 'G,PG,R')
  assert.equal(url.searchParams.get('page[limit]'), '12')
  assert.equal(init.method, 'GET')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.referrerPolicy, 'no-referrer')
  assert.equal(init.redirect, 'error')
  assert.equal(init.body, undefined)
  assert.deepEqual(init.headers, { Accept: 'application/vnd.api+json' })
  assert.deepEqual(result, [{
    id: 'kitsu-11',
    title: 'Naruto',
    genre: 'Akční',
    episodes: 220,
    ageRating: 'PG',
    description: 'Nindža trénuje.',
    poster: 'https://media.kitsu.app/anime/poster_images/11/medium.jpg',
    sourceUrl: 'https://kitsu.app/anime/naruto',
    accent: '#586f75',
  }])
})

test('filters restricted or malformed catalog records before exposing any poster', async (t) => {
  const mock = [
    anime('11', { posterImage: { medium: 'https://media.kitsu.app.evil.test/anime.jpg', small: 'https://media.kitsu.app/good.jpeg' }, episodeCount: null }),
    anime('12', { ageRating: 'R18' }),
    anime('13', { ageRating: 'R', nsfw: true }),
    anime('14', { ageRating: null }),
    anime('17', { nsfw: null }),
    anime('18', { nsfw: undefined }),
    anime('15', { ageRating: 'R' }, ['c1']),
    anime('16', { ageRating: 'G', posterImage: {
      medium: 'http://media.kitsu.app/poster.jpg',
      small: 'https://user:pass@media.kitsu.app/poster.jpg',
      large: 'https://media.kitsu.app/poster.svg',
      original: 'https://media.kitsu.app/fake.svg/poster.png',
      tiny: 'https://media.kitsu.app/encoded%2esvg/poster.jpg',
    }, slug: '//other.example', episodeCount: -1 }),
    anime('16', { canonicalTitle: 'Duplicate' }),
    anime('bogus'),
    { ...anime('20'), type: 'manga' },
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: mock, included: [category('c1', 'hentai', 'Hentai')],
  }))
  const items = await searchAnime('Naruto')
  assert.deepEqual(items.map(({ id }) => id), ['kitsu-11', 'kitsu-16'])
  assert.equal(items[0].poster, 'https://media.kitsu.app/good.jpeg')
  assert.equal(items[0].episodes, null)
  assert.equal(items[1].poster, null)
  assert.equal(items[1].sourceUrl, null)
  assert.equal(items[1].episodes, null)
})

test('discovery builds bounded Kitsu offsets and uses unfiltered counts for pagination', async (t) => {
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const parsed = new URL(url)
    urls.push(parsed)
    const offset = Number(parsed.searchParams.get('page[offset]'))
    return Response.json({
      data: offset === 12 ? [anime('12', { ageRating: 'R18' })] : [anime('14')],
      meta: { count: 25 },
      links: { next: 'https://not-kitsu.test/never-fetch-this' },
    })
  })
  assert.deepEqual(await discoverAnime(0), { items: [], related: [], seriesMetadata: [], hasMore: false })
  assert.deepEqual(await discoverAnime(1001), { items: [], related: [], seriesMetadata: [], hasMore: false })
  assert.deepEqual(await discoverAnime(2), { items: [], related: [], seriesMetadata: [], revokedIds: ['kitsu-12'], hardRevokedIds: ['kitsu-12'], hasMore: true })
  const last = await discoverAnime(3)
  assert.equal(last.items[0].id, 'kitsu-14')
  assert.equal(last.hasMore, false)
  assert.equal(urls.length, 2)
  assert.deepEqual(urls.map((url) => url.searchParams.get('page[offset]')), ['12', '24'])
  assert.ok(urls.every((url) => url.hostname === 'kitsu.app' && url.searchParams.get('sort') === 'popularityRank'))
})

test('temporary errors get one automatic retry; rate limits with long waits do not', async (t) => {
  let attempt = 0
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    return ++attempt === 1 ? new Response(null, { status: 503 }) : Response.json({ data: [anime('11')] })
  })
  assert.equal((await searchAnime('Naruto')).length, 1)
  assert.equal(mock.mock.callCount(), 2)
  mock.mock.mockImplementation(async () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  await assert.rejects(searchAnime('Naruto'), /katalog Kitsu teď není dostupný/i)
  assert.equal(mock.mock.callCount(), 3)
})

test('failed requests stop after one retry and invalid JSON is an error', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('network down') })
  await assert.rejects(searchAnime('Naruto'), /nepodařilo připojit/)
  assert.equal(mock.mock.callCount(), 2)
  mock.mock.mockImplementation(async () => new Response('not json'))
  await assert.rejects(searchAnime('Naruto'), /nečitelný katalog/)
  assert.equal(mock.mock.callCount(), 3)
})

test('aborted searches cancel the request and do not retry', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const controller = new AbortController()
  const result = searchAnime('Naruto', { signal: controller.signal })
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  await assert.rejects(discoverAnime(1, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(mock.mock.callCount(), 1)
})

test('a stalled request has a bounded timeout without a second attempt', async (t) => {
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, limit, ...args) => {
    if (limit === 5000) return nativeTimeout(callback, 0, ...args)
    return nativeTimeout(callback, limit, ...args)
  })
  const mock = t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  await assert.rejects(discoverAnime(), /Kitsu se neozvalo včas/)
  assert.equal(mock.mock.callCount(), 1)
})


test('cancellation while waiting for a retry prevents the second request', async (t) => {
  const controller = new AbortController()
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    setTimeout(() => controller.abort(), 0)
    return new Response(null, { status: 503 })
  })
  await assert.rejects(searchAnime('Naruto', { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(mock.mock.callCount(), 1)
})

test('cancellation while reading response JSON is propagated without retry', async (t) => {
  const controller = new AbortController()
  const mock = t.mock.method(globalThis, 'fetch', async (_, { signal }) => ({
    ok: true,
    json: () => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      controller.abort()
    }),
  }))
  await assert.rejects(searchAnime('Naruto', { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(mock.mock.callCount(), 1)
})


test('safe search applies exact genre and age but keeps title relevance by default', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url))
    return Response.json({
      data: [
        anime('11', {}, ['action', 'scifi']),
        anime('12', { ageRating: 'G' }, ['scifi']),
        anime('13', { ageRating: 'R18' }, ['scifi']),
        anime('14', {}, ['tag-with-similar-name']),
        anime('15', {}, ['action']),
        anime('16', {}, []),
        anime('17', {}, ['scifi', 'restricted']),
        anime('18', { nsfw: true }, ['scifi']),
      ],
      included: [
        category('action', 'action', 'Action'),
        category('scifi', 'science-fiction', 'Science Fiction'),
        category('tag-with-similar-name', 'science-fiction-parody', 'Science Fiction Parody'),
        category('restricted', 'erotica', 'Erotica'),
      ],
    })
  })
  const filters = Object.freeze({ genre: 'science-fiction', age: 'PG' })
  const found = await searchAnime('Darling', { filters })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].searchParams.get('filter[categories]'), 'science-fiction')
  assert.equal(calls[0].searchParams.get('filter[ageRating]'), 'PG')
  assert.equal(calls[0].searchParams.get('filter[text]'), 'Darling')
  assert.equal(calls[0].searchParams.has('sort'), false)
  assert.deepEqual(found.map(({ id, genre, ageRating }) => [id, genre, ageRating]), [['kitsu-11', 'Sci-fi', 'PG']])
})

test('only allowlisted filter and sort values are sent to the public provider', async (t) => {
  assert.deepEqual(catalogFilters.age, ['all', 'G', 'PG', 'R'])
  assert.deepEqual(catalogFilters.sort, ['popular', 'recent', 'rated'])
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url))
    return Response.json({ data: [anime('11', { ageRating: 'PG' }), anime('12', { ageRating: 'R18' })] })
  })
  const invalid = { genre: 'adult', age: 'R18', sort: 'ratingRank&auth=true' }
  const found = await searchAnime('Naruto', { filters: invalid })
  assert.deepEqual(found.map(({ id }) => id), ['kitsu-11'])
  assert.equal(calls[0].searchParams.get('filter[ageRating]'), 'G,PG,R')
  assert.equal(calls[0].searchParams.has('filter[categories]'), false)
  assert.equal(calls[0].searchParams.has('sort'), false)
  await searchAnime('Naruto', { filters: { age: 'PG', sort: 'rated' } })
  assert.equal(calls[1].searchParams.get('sort'), 'ratingRank')
  assert.equal(calls[1].searchParams.has('filter[status]'), false)
  await discoverAnime(1, { filters: invalid })
  assert.equal(calls[2].searchParams.get('sort'), 'popularityRank')
  assert.equal(calls[2].searchParams.get('filter[ageRating]'), 'G,PG,R')
  assert.equal(calls.length, 3)
})

test('recent discovery requests released titles, rejects leaked future records, and retains raw paging', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url))
    return Response.json({
      data: [
        anime('11', { ageRating: 'R', status: 'unreleased' }, ['romance']),
        anime('12', { ageRating: 'R', status: 'finished' }, ['romance']),
        anime('13', { ageRating: 'PG', status: 'current' }, ['romance']),
        anime('14', { ageRating: 'R', status: 'current' }, []),
      ],
      included: [category('romance', 'romance', 'Romance')],
      meta: { count: 25 },
    })
  })
  const page = await discoverAnime(2, { filters: { genre: 'romance', age: 'R', sort: 'recent' } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].searchParams.get('sort'), '-startDate')
  assert.equal(calls[0].searchParams.get('filter[status]'), 'current,finished')
  assert.equal(calls[0].searchParams.get('filter[categories]'), 'romance')
  assert.equal(calls[0].searchParams.get('filter[ageRating]'), 'R')
  assert.equal(calls[0].searchParams.get('page[offset]'), '12')
  assert.equal(calls[0].searchParams.get('page[limit]'), '12')
  assert.deepEqual(page.items.map(({ id, ageRating }) => [id, ageRating]), [['kitsu-12', 'R']])
  assert.equal(page.hasMore, true)
})

test('accepts ecchi when Kitsu marks it R and not NSFW, but rejects restricted records', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [
      anime('6550', { canonicalTitle: 'High School DxD', ageRating: 'R' }, ['c1']),
      anime('6551', { ageRating: 'R', nsfw: true }, ['c1']),
      anime('6552', { ageRating: 'R18' }, ['c1']),
      anime('6553', { ageRating: 'R' }, ['c1', 'c2']),
    ],
    included: [category('c1', 'ecchi', 'Ecchi'), category('c2', 'hentai', 'Hentai')],
  }))
  for (const filters of [undefined, { age: 'R' }]) {
    const results = await searchAnime('High School DxD', { filters })
    const page = await discoverAnime(1, { filters })
    assert.deepEqual(results.map(({ id }) => id), ['kitsu-6550'])
    assert.deepEqual(page.items.map(({ id }) => id), ['kitsu-6550'])
  }
  assert.deepEqual(await searchAnime('High School DxD', { filters: { age: 'PG' } }), [])
})

test('Isekai uses the exact category and keeps the broad genre, age, sorting, and raw pagination', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url))
    return Response.json({
      data: [
        anime('31', { canonicalTitle: 'Another world' }, ['isekai', 'fantasy']),
        anime('32', {}, ['similar-name', 'fantasy']),
        anime('33', { ageRating: 'R18' }, ['isekai', 'fantasy']),
        anime('34', { ageRating: 'G' }, ['isekai', 'fantasy']),
        anime('35', { nsfw: true }, ['isekai', 'fantasy']),
        anime('36', {}, ['isekai', 'fantasy', 'restricted']),
      ],
      included: [
        category('isekai', 'isekai', 'Isekai'),
        category('fantasy', 'fantasy', 'Fantasy'),
        category('similar-name', 'isekai-adventure', 'Isekai Adventure'),
        category('restricted', 'hentai', 'Hentai'),
      ],
      meta: { count: 18 },
    })
  })

  const page = await discoverAnime(2, { filters: { genre: 'isekai', age: 'PG', sort: 'rated' } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].searchParams.get('filter[categories]'), 'isekai')
  assert.equal(calls[0].searchParams.get('filter[ageRating]'), 'PG')
  assert.equal(calls[0].searchParams.get('sort'), 'ratingRank')
  assert.equal(calls[0].searchParams.get('page[offset]'), '12')
  assert.equal(calls[0].searchParams.get('page[limit]'), '12')
  assert.equal(page.hasMore, false)
  assert.deepEqual(page.items.map(({ id, genre, ageRating }) => [id, genre, ageRating]), [['kitsu-31', 'Fantasy', 'PG']])
  const saved = normalizeEntry({ anime_id: page.items[0].id, anime: page.items[0], status: 'planned' })
  assert.equal(saved.anime.genre, 'Fantasy')
})

test('Romcom requires both exact romance and comedy tags without relabeling the saved genre', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url))
    return Response.json({
      data: [
        anime('41', {}, ['drama', 'romance', 'comedy']),
        anime('42', {}, ['romance']),
        anime('43', {}, ['comedy']),
        anime('44', {}, ['romance', 'similar-name']),
        anime('45', {}, ['composite-name']),
        anime('46', {}, ['romance', 'comedy', 'restricted']),
        anime('47', { ageRating: 'R' }, ['romance', 'comedy']),
      ],
      included: [
        category('drama', 'drama', 'Drama'),
        category('romance', 'romance', 'Romance'),
        category('comedy', 'comedy', 'Comedy'),
        category('similar-name', 'dark-comedy', 'Dark Comedy'),
        category('composite-name', 'romantic-comedy', 'Romantic Comedy'),
        category('restricted', 'erotica', 'Erotica'),
      ],
    })
  })

  const items = await searchAnime('First date', { filters: { genre: 'romantic-comedy', age: 'PG' } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].searchParams.get('filter[categories]'), 'romance,comedy')
  assert.equal(calls[0].searchParams.get('filter[ageRating]'), 'PG')
  assert.equal(calls[0].searchParams.get('filter[text]'), 'First date')
  assert.equal(calls[0].searchParams.has('sort'), false)
  assert.deepEqual(items.map(({ id, genre, ageRating }) => [id, genre, ageRating]), [['kitsu-41', 'Drama', 'PG']])
  const saved = normalizeEntry({ anime_id: items[0].id, anime: items[0], status: 'planned' })
  assert.equal(saved.anime.genre, 'Drama')
})


function seriesAnime(id, attributes, links = [], tags = []) {
  const resource = anime(id, { subtype: 'TV', ...attributes }, tags)
  resource.relationships.mediaRelationships = { data: links.map((id) => ({ id, type: 'mediaRelationships' })) }
  return resource
}

function seriesLink(id, role, target, type = 'anime') {
  return { id, type: 'mediaRelationships', attributes: { role }, relationships: { destination: { data: { id: target, type } } } }
}

function mhacatalog() {
  const first = seriesAnime('11469', { canonicalTitle: 'Boku no Hero Academia', titles: { en: 'My Hero Academia' }, startDate: '2016-04-03' }, ['s2'], ['school'])
  const second = seriesAnime('12268', { canonicalTitle: 'Boku no Hero Academia 2', titles: { en: 'My Hero Academia Season 2' }, startDate: '2017-04-01' }, ['s1', 'recap', 'alternate', 'novel'], ['school'])
  const third = seriesAnime('13881', { canonicalTitle: 'Boku no Hero Academia 3', titles: { en: 'My Hero Academia Season 3' }, startDate: '2018-04-07' }, ['s2previous'], ['school'])
  const tag = category('school', 'school-life', 'School Life')
  const s1Metadata = { id: first.id, type: 'anime', attributes: first.attributes }
  const s2Metadata = { id: second.id, type: 'anime', attributes: second.attributes }
  const firstPage = { data: first, included: [tag, seriesLink('s2', 'sequel', second.id), s2Metadata] }
  const secondPage = { data: second, included: [
    tag, seriesLink('s1', 'prequel', first.id), s1Metadata,
    seriesLink('recap', 'prequel', '13313'),
    seriesAnime('13313', { canonicalTitle: 'My Hero Academia Season 2: Hero Note', subtype: 'special' }),
    seriesLink('alternate', 'side_story', '5000'),
    seriesAnime('5000', { canonicalTitle: 'Boku no Hero Academia: Alternate' }),
    seriesLink('novel', 'adaptation', '55', 'manga'),
  ] }
  const thirdPage = { data: third, included: [tag, seriesLink('s2previous', 'prequel', second.id), s2Metadata] }
  return { first, second, third, firstPage, secondPage, thirdPage, tag }
}

test('discovery resolves MHA2 to MHA1 without treating its earlier recap or side story as a season', async (t) => {
  const { firstPage, secondPage } = mhacatalog()
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const parsed = new URL(url)
    calls.push(parsed)
    assert.equal(parsed.origin, 'https://kitsu.app')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.deepEqual(init.headers, { Accept: 'application/vnd.api+json' })
    assert.equal(parsed.searchParams.get('include'), 'categories,mediaRelationships.destination')
    assert.equal(parsed.searchParams.get('fields[mediaRelationships]'), 'role,destination')
    assert.equal(init.body, undefined)
    if (parsed.pathname === '/api/edge/anime/11469') {
      assert.deepEqual([...parsed.searchParams.keys()].sort(), ['fields[anime]', 'fields[categories]', 'fields[mediaRelationships]', 'include'])
      return Response.json(firstPage)
    }
    assert.equal(parsed.pathname, '/api/edge/anime')
    return Response.json({ ...secondPage, data: [secondPage.data] })
  })
  const result = await discoverAnime(1, { filters: { genre: 'school-life', age: 'PG', sort: 'recent' } })
  assert.equal(calls.length, 2)
  assert.deepEqual(result.items.map(({ id }) => id), ['kitsu-12268'])
  assert.deepEqual(result.items[0].prerequisites, ['kitsu-11469'])
  assert.equal(result.items[0].seasonHint, 2)
  assert.deepEqual(result.items[0].titleAliases, ['My Hero Academia Season 2'])
  assert.deepEqual(result.related.map(({ id }) => id), ['kitsu-11469'])
  assert.deepEqual(result.related[0].prerequisites, [])
  assert.equal(result.related[0].seriesDataIncomplete, false)
  assert.deepEqual(result.seriesMetadata.map(({ id }) => id), ['kitsu-12268', 'kitsu-11469'])
  assert.ok(result.seriesMetadata.every((row) => !('poster' in row)))
})

test('related candidates never bypass exact theme, strict public age, or response identity checks', async (t) => {
  const { secondPage, firstPage } = mhacatalog()
  const fixture = async (replacement) => {
    const calls = []
    const mock = t.mock.method(globalThis, 'fetch', async (url) => {
      const parsed = new URL(url)
      calls.push(parsed.pathname)
      return Response.json(parsed.pathname.endsWith('/11469') ? replacement : { ...secondPage, data: [secondPage.data] })
    })
    try {
      const result = await discoverAnime(1, { filters: { genre: 'school-life', age: 'PG' } })
      assert.deepEqual(result.items[0].prerequisites, ['kitsu-11469'])
      assert.deepEqual(result.related, [])
      assert.deepEqual(calls, ['/api/edge/anime', '/api/edge/anime/11469'])
      return result
    } finally { mock.mock.restore() }
  }
  await fixture({ ...firstPage, included: [category('school', 'romance', 'Romance'), ...firstPage.included.slice(1)] })
  await fixture({ ...firstPage, included: [category('school', 'hentai', 'Hentai'), ...firstPage.included.slice(1)] })
  const restricted = await fixture({ ...firstPage, data: { ...firstPage.data, attributes: { ...firstPage.data.attributes, ageRating: 'R18', nsfw: true } } })
  assert.ok(!restricted.seriesMetadata.some((row) => row.id === 'kitsu-11469'))
  assert.deepEqual(restricted.revokedIds, ['kitsu-11469'])
  await fixture({ ...firstPage, data: { ...firstPage.data, id: '7000' } })
})

test('an optional bounded two-link lookup can reach MHA1 from MHA3', async (t) => {
  const { firstPage, secondPage, thirdPage } = mhacatalog()
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname } = new URL(url)
    calls.push(pathname)
    if (pathname.endsWith('/11469')) return Response.json(firstPage)
    if (pathname.endsWith('/12268')) return Response.json(secondPage)
    return Response.json({ ...thirdPage, data: [thirdPage.data] })
  })
  const result = await discoverAnime()
  assert.deepEqual(calls, ['/api/edge/anime', '/api/edge/anime/12268', '/api/edge/anime/11469'])
  assert.deepEqual(result.items[0].prerequisites, ['kitsu-12268'])
  assert.deepEqual(result.related.map(({ id, prerequisites }) => [id, prerequisites]), [
    ['kitsu-12268', ['kitsu-11469']], ['kitsu-11469', []],
  ])
})

test('unverified numbered continuation survives as metadata only when lookup is unavailable', async (t) => {
  const { secondPage } = mhacatalog()
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).pathname.endsWith('/11469')) return new Response(null, { status: 503 })
    return Response.json({ ...secondPage, data: [secondPage.data], links: { next: 'https://other.invalid/private' } })
  })
  const result = await discoverAnime()
  assert.equal(result.items[0].seasonHint, 2)
  assert.deepEqual(result.items[0].prerequisites, ['kitsu-11469'])
  assert.deepEqual(result.related, [])
  assert.equal(result.seriesMetadata.find(({ id }) => id === 'kitsu-11469').seriesDataIncomplete, true)
  assert.equal(result.hasMore, true)
})


test('finds an eligible first season through a public intermediate that fails the current theme', async (t) => {
  const { firstPage, secondPage, thirdPage } = mhacatalog()
  const wrongTheme = category('school', 'romance', 'Romance')
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname, searchParams } = new URL(url)
    calls.push(pathname)
    if (pathname.endsWith('/11469')) return Response.json(firstPage)
    if (pathname.endsWith('/12268')) {
      assert.match(searchParams.get('fields[anime]'), /\bstatus\b/)
      return Response.json({ ...secondPage, included: [wrongTheme, ...secondPage.included.slice(1)] })
    }
    return Response.json({ ...thirdPage, data: [thirdPage.data] })
  })
  const result = await discoverAnime(1, { filters: { genre: 'school-life', sort: 'recent' } })
  assert.deepEqual(calls, ['/api/edge/anime', '/api/edge/anime/12268', '/api/edge/anime/11469'])
  assert.deepEqual(result.related.map(({ id }) => id), ['kitsu-11469'])
  assert.deepEqual(result.seriesMetadata.find(({ id }) => id === 'kitsu-12268').prerequisites, ['kitsu-11469'])
})

test('the optional predecessor deadline aborts only that request and keeps the usable page', async (t) => {
  const { secondPage } = mhacatalog()
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, limit, ...args) =>
    nativeTimeout(callback, limit === 1350 ? 1 : limit, ...args))
  let hydratedSignal
  t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    if (new URL(url).pathname.endsWith('/11469')) {
      hydratedSignal = signal
      // Even if a fetch implementation ignores cancellation, the optional task must not block.
      return new Promise(() => {})
    }
    return Promise.resolve(Response.json({ ...secondPage, data: [secondPage.data] }))
  })
  const result = await discoverAnime()
  assert.equal(hydratedSignal.aborted, true)
  assert.equal(result.cacheable, false)
  assert.deepEqual(result.items.map(({ id }) => id), ['kitsu-12268'])
  assert.deepEqual(result.related, [])
})

test('external cancellation aborts both discovery and its optional predecessor lookup', async (t) => {
  const { secondPage } = mhacatalog()
  const controller = new AbortController()
  let hydratedSignal
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (new URL(url).pathname.endsWith('/11469')) {
      hydratedSignal = signal
      controller.abort()
      return new Promise(() => {})
    }
    return Response.json({ ...secondPage, data: [secondPage.data] })
  })
  await assert.rejects(discoverAnime(1, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(hydratedSignal.aborted, true)
})


test('hydration confirms a typed prior series even when its resource was absent and the sequel is unnumbered', async (t) => {
  const { firstPage, secondPage } = mhacatalog()
  const sequel = {
    ...secondPage.data,
    attributes: { ...secondPage.data.attributes, canonicalTitle: 'The Next Journey', titles: { en: 'The Next Journey' } },
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).pathname.endsWith('/11469')) return Response.json(firstPage)
    return Response.json({ data: [sequel], included: secondPage.included.filter(({ id }) => id !== '11469') })
  })
  const result = await discoverAnime()
  assert.equal(result.items[0].seasonHint, null)
  assert.deepEqual(result.items[0].prerequisites, ['kitsu-11469'])
  assert.equal(result.items[0].seriesDataIncomplete, false)
  assert.deepEqual(result.related.map(({ id }) => id), ['kitsu-11469'])
})


test('discovery validates category linkage independently from the larger series relationship index', async (t) => {
  const filler = Array.from({ length: 600 }, (_, position) => seriesLink('rel-' + position, 'sequel', '20'))
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [
      seriesAnime('11', {}, [], ['verified']),
      seriesAnime('12', {}, [], ['unavailable']),
      seriesAnime('13', {}),
    ],
    included: [...filler, category('verified', 'school-life', 'School Life')],
  }))
  const broad = await discoverAnime()
  assert.deepEqual(broad.items.map(({ id }) => id), ['kitsu-11', 'kitsu-13'])
  const themed = await discoverAnime(1, { filters: { genre: 'school-life' } })
  assert.deepEqual(themed.items.map(({ id }) => id), ['kitsu-11'])
  assert.equal(mock.mock.callCount(), 2)
})


test('first-page preview emits only confirmed roots while a verified predecessor is still loading', async (t) => {
  const { firstPage, secondPage } = mhacatalog()
  const standalone = (id, canonicalTitle, extra = {}) => {
    const row = anime(id, { canonicalTitle, slug: 'fixture-' + id, subtype: 'TV', ...extra })
    return { ...row, relationships: { ...row.relationships, mediaRelationships: { data: [] } } }
  }
  const ordinary = standalone('86001', 'Independent Title')
  const noPriorProof = anime('86002', { canonicalTitle: 'Unknown Relations' })
  const numberedPart = standalone('86003', 'Independent Story Part 2')
  const disallowed = standalone('86004', 'Blocked Title', { nsfw: true })
  let finishParent
  const requests = []
  t.mock.method(globalThis, 'fetch', (address) => {
    const url = new URL(address)
    requests.push(url.pathname)
    if (url.pathname.endsWith('/11469')) return new Promise(resolve => { finishParent = resolve })
    return Response.json({ ...secondPage, data: [ordinary, secondPage.data, noPriorProof, numberedPart, disallowed] })
  })
  const previews = []
  let finished = false
  const pending = discoverAnime(1, { onPreview(snapshot) { previews.push(snapshot) } }).then(result => (finished = true, result))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  assert.equal(typeof finishParent, 'function')
  assert.deepEqual(previews.map(({ items }) => items.map(({ id }) => id)), [['kitsu-86001']])
  finishParent(Response.json(firstPage))
  const result = await pending
  assert.ok(result.items.some(({ id }) => id === 'kitsu-12268'))
  assert.ok(result.related.some(({ id }) => id === 'kitsu-11469'))
  assert.equal(requests.length, 2)
  assert.ok(previews.every(({ items }) => !items.some(({ id }) => ['kitsu-12268', 'kitsu-86002', 'kitsu-86003', 'kitsu-86004'].includes(id))))
})

test('preview-triggered cancellation rejects before an optional hydrated lookup can start', async (t) => {
  const { secondPage } = mhacatalog()
  const controller = new AbortController()
  const fake = t.mock.method(globalThis, 'fetch', () => Response.json({ ...secondPage, data: [secondPage.data] }))
  await assert.rejects(discoverAnime(1, {
    signal: controller.signal,
    onPreview() { controller.abort() },
  }), { name: 'AbortError' })
  assert.equal(fake.mock.callCount(), 1)
})

test('Search distinguishes an explicitly empty taxonomy from unavailable or malformed category evidence', async (t) => {
  const noRelationship = { ...anime('401'), relationships: {} }
  const brokenRelationship = { ...anime('402'), relationships: { categories: { data: null } } }
  const missingTarget = anime('403', {}, ['no-included-category'])
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [noRelationship, brokenRelationship, missingTarget, anime('404'), anime('405', {}, ['known'])],
    included: [category('known', 'comedy', 'Comedy')],
  }))
  assert.deepEqual((await searchAnime('Example')).map(({ id }) => id), ['kitsu-404', 'kitsu-405'])
})

test('a contradictory provider category cannot be accepted by ordering duplicate taxonomy rows', async (t) => {
  const contradictory = [category('same', 'drama', 'Drama'), category('same', 'comedy', 'Comedy')]
  const identical = [category('duplicate', 'comedy', 'Comedy'), category('duplicate', 'comedy', 'Comedy')]
  let reverse = false
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [seriesAnime('406', {}, [], ['same']), seriesAnime('407', {}, [], ['duplicate'])],
    included: [...(reverse ? [...contradictory].reverse() : contradictory), ...identical],
  }))
  for (reverse of [false, true]) {
    assert.deepEqual((await searchAnime('Example')).map(({ id }) => id), ['kitsu-407'])
    const previews = []
    const result = await discoverAnime(1, { onPreview: value => previews.push(value) })
    assert.deepEqual(result.items.map(({ id }) => id), ['kitsu-407'])
    assert.deepEqual(previews.flatMap(({ items }) => items.map(({ id }) => id)), ['kitsu-407'])
  }
})

test('later discovery pages expose a hard catalog revocation without promoting or disclosing the disallowed row', async (t) => {
  const ordinary = seriesAnime('408', { canonicalTitle: 'Previously verified' }, [], ['known'])
  const disallowed = seriesAnime('408', { canonicalTitle: 'Must not be exposed', nsfw: true }, [], ['known'])
  const tags = [category('known', 'isekai', 'Isekai')]
  t.mock.method(globalThis, 'fetch', async address => {
    const next = new URL(address).searchParams.get('page[offset]') === '12'
    return Response.json({ data: [next ? disallowed : ordinary], included: tags, meta: { count: 13 } })
  })
  const filters = { genre: 'isekai' }
  const first = await discoverAnime(1, { filters })
  assert.deepEqual(first.items.map(({ id }) => id), ['kitsu-408'])
  const second = await discoverAnime(2, { filters })
  assert.deepEqual(second.items, [])
  assert.deepEqual(second.revokedIds, ['kitsu-408'])
  assert.deepEqual(second.hardRevokedIds, ['kitsu-408'])
  assert.ok(!JSON.stringify(second).includes('Must not be exposed'))
})