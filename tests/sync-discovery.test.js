import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { normalizeCatalogAnime } from '../src/domain.js'

const owner = '00000000-0000-4000-8000-000000000001'
const otherOwner = '00000000-0000-4000-8000-000000000002'
const demo = { anime_id: 'sample-title', status: 'planned', rating: null, note: '' }
const catalog = {
  ...demo,
  anime_id: 'kitsu-11469',
  anime: {
    id: 'kitsu-11469', title: 'The "First" Part: 100% (Pilot) & Notes', genre: 'Adventure',
    episodes: 12, description: 'Public catalog text.', prerequisites: ['kitsu-99'],
  },
}

const sourceUrl = new URL('../src/sync.js', import.meta.url)
const original = await readFile(sourceUrl, 'utf8')
let sequence = 0

async function loadTransport(t, options = {}) {
  const name = '__localAniBestTransport' + ++sequence
  const fixture = { user: { id: options.user ?? owner }, access_token: 'fixture-token' }
  globalThis[name] = { auth: { getSession: () => options.getSession ? options.getSession(fixture) : Promise.resolve({ data: { session: fixture } }), getUser: () => options.getUser ? options.getUser(fixture) : Promise.resolve({ data: { user: fixture.user } }) } }
  t.after(() => { delete globalThis[name] })
  const source = original
    .replace('import { createClient } from "@supabase/supabase-js";', 'const createClient=()=>globalThis.' + name + ';')
    .replace('import.meta.env?.VITE_SUPABASE_URL', '"https://anibest-fixture.invalid"')
    .replace('import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY', '"sb_publishable_ANIBEST_fixture_local"')
    .replace(/from "(\.\/[^"]+)"/g, (_, reference) => 'from ' + JSON.stringify(new URL(reference, sourceUrl).href))
  return { ...(await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))), fixture }
}

test('discovery insertion never replaces an existing entry and confirms which row was inserted', async (t) => {
  const { sync } = await loadTransport(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (request, init) => {
    const url = new URL(request)
    calls++
    assert.equal(url.origin + url.pathname, 'https://anibest-fixture.invalid/rest/v1/watchlist')
    assert.deepEqual(Object.fromEntries(url.searchParams), { select: 'user_id,anime_id', on_conflict: 'user_id,anime_id' })
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.Prefer, 'resolution=ignore-duplicates,return=representation,missing=default')
    assert.equal(init.headers.Authorization, 'Bearer fixture-token')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.deepEqual(JSON.parse(init.body), {
      user_id: owner, anime_id: catalog.anime_id, status: 'planned', rating: null,
      note: '', anime: normalizeCatalogAnime(catalog.anime),
    })
    return Response.json(calls === 1 ? [{ user_id: owner, anime_id: catalog.anime_id }] : [])
  })
  assert.equal(await sync.saveDiscovery(owner, catalog), true)
  assert.equal(await sync.saveDiscovery(owner, catalog), false)
  assert.equal(calls, 2)
})

test('undo atomically conditions deletion on ownership, pristine fields, and the exact snapshot', async (t) => {
  const { sync } = await loadTransport(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (request, init) => {
    calls++
    const url = new URL(request)
    assert.equal(init.method, 'DELETE')
    assert.equal(init.headers.Prefer, 'return=representation')
    assert.equal(init.body, undefined)
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      select: 'user_id,anime_id', user_id: 'eq.' + owner,
      anime_id: 'eq.' + (calls === 1 ? catalog.anime_id : demo.anime_id),
      status: 'eq.planned', rating: 'is.null', note: 'eq.', watched_episodes: 'is.null',
      anime: calls === 1 ? 'eq.' + JSON.stringify(normalizeCatalogAnime(catalog.anime)) : 'is.null',
    })
    return Response.json(calls === 1 ? [{ user_id: owner, anime_id: catalog.anime_id }] : [])
  })
  assert.equal(await sync.undoDiscoverySave(owner, catalog), true)
  assert.equal(await sync.undoDiscoverySave(owner, demo), false)
})

test('an account change or malformed entry never sends a discovery mutation', async (t) => {
  const { sync } = await loadTransport(t, { user: otherOwner })
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  await assert.rejects(sync.saveDiscovery(owner, demo), { code: 'DISCOVERY_ACCOUNT_CHANGED' })
  await assert.rejects(sync.undoDiscoverySave(owner, demo), { code: 'DISCOVERY_ACCOUNT_CHANGED' })
  await assert.rejects(sync.saveDiscovery(owner, { ...catalog, anime: null }), TypeError)
  await assert.rejects(sync.undoDiscoverySave(owner, { ...demo, watched_episodes: 0 }), TypeError)
  assert.equal(mock.mock.callCount(), 0)
})

test('old-schema and unconfirmed responses fail closed without retrying a weaker request', async (t) => {
  const { sync } = await loadTransport(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    if (calls === 1) return Response.json({ code: '42703', message: 'column watched_episodes does not exist' }, { status: 400 })
    return Response.json([{ user_id: otherOwner, anime_id: catalog.anime_id }])
  })
  await assert.rejects(sync.undoDiscoverySave(owner, demo), { code: 'DISCOVERY_SCHEMA_REQUIRED' })
  await assert.rejects(sync.saveDiscovery(owner, catalog), { code: 'DISCOVERY_SAVE_FAILED' })
  assert.equal(calls, 2)
})


test('a stalled session lookup times out with no late save or undo request', async (t) => {
  const waiting = []
  const { sync } = await loadTransport(t, {
    getSession: (fixture) => new Promise(resolve => {
      waiting.push(() => resolve({ data: { session: fixture } }))
    }),
  })
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    nativeTimeout(callback, delay === 10000 ? 1 : delay, ...args))
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  const save = sync.saveDiscovery(owner, demo)
  const undo = sync.undoDiscoverySave(owner, demo)
  await Promise.all([
    assert.rejects(save, { code: 'DISCOVERY_SAVE_FAILED' }),
    assert.rejects(undo, { code: 'DISCOVERY_SAVE_FAILED' }),
  ])
  assert.equal(waiting.length, 2)
  waiting.forEach(resolve => resolve())
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fetchMock.mock.callCount(), 0)
})


test('watchlist reads reject a mismatched account before making a request', async (t) => {
  const { sync } = await loadTransport(t, { user: otherOwner })
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_ACCOUNT_CHANGED' })
  assert.equal(mock.mock.callCount(), 0)
})

test('watchlist reads use one captured bearer, owner filter, and bounded keyset pagination', async (t) => {
  const { sync } = await loadTransport(t)
  const first = Array.from({ length: 500 }, (_, i) => ({ user_id: owner, anime_id: 'sample-' + String(i).padStart(3, '0'), status: 'planned', rating: null, note: '' }))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (request, init) => {
    calls++
    const url = new URL(request)
    assert.equal(url.searchParams.get('user_id'), 'eq.' + owner)
    assert.equal(url.searchParams.get('limit'), '500')
    assert.equal(url.searchParams.get('order'), 'anime_id.asc')
    assert.equal(init.headers.Authorization, 'Bearer fixture-token')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(url.searchParams.get('anime_id'), calls === 1 ? null : 'gt.sample-499')
    return Response.json(calls === 1 ? first : [{ user_id: owner, anime_id: 'sample-500', status: 'planned' }])
  })
  const entries = await sync.load(owner)
  assert.equal(entries.length, 501)
  assert.equal(entries.at(-1).anime_id, 'sample-500')
  assert.equal(calls, 2)
})

test('watchlist read fails rather than accepting a duplicate page or foreign owner', async (t) => {
  const { sync } = await loadTransport(t)
  const first = Array.from({ length: 500 }, (_, i) => ({ user_id: owner, anime_id: 'sample-' + String(i).padStart(3, '0'), status: 'planned' }))
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(first))
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_RESPONSE_INVALID' })
  assert.equal(mock.mock.callCount(), 2)
  mock.mock.mockImplementation(async () => Response.json([{ user_id: otherOwner, anime_id: 'foreign', status: 'planned' }]))
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_RESPONSE_INVALID' })
})

test('watchlist read times out without a late fetch if auth is stalled', async (t) => {
  let resolveSession
  const { sync } = await loadTransport(t, { getSession: fixture => new Promise(resolve => { resolveSession = () => resolve({ data: { session: fixture } }) }) })
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => nativeTimeout(callback, delay === 10000 ? 1 : delay, ...args))
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_TIMEOUT' })
  resolveSession()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mock.mock.callCount(), 0)
})

test('watchlist legacy schema fallback preserves owner, session and pagination', async (t) => {
  const { sync } = await loadTransport(t)
  const actual = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    actual.push(url.searchParams.get('select'))
    assert.equal(init.headers.Authorization, 'Bearer fixture-token')
    assert.equal(url.searchParams.get('user_id'), 'eq.' + owner)
    if (actual.length === 1) return Response.json({ code: '42703', message: 'column watched_episodes does not exist' }, { status: 400 })
    if (actual.length === 2) return Response.json({ code: '42703', message: 'column anime does not exist' }, { status: 400 })
    if (actual.length === 3) return Response.json({ code: '42703', message: 'column entry_revision does not exist' }, { status: 400 })
    return Response.json([{ user_id: owner, anime_id: 'sample-title', status: 'planned' }])
  })
  assert.deepEqual(await sync.load(owner), [{ anime_id: 'sample-title', status: 'planned', watched_episodes: null }])
  assert.ok(actual[0].includes('watched_episodes'))
  assert.ok(!actual[1].includes('watched_episodes'))
  assert.ok(!actual[2].split(',').includes('anime'))
  assert.ok(!actual[3].includes('entry_revision'))
})

test('a watchlist load with stalled network is aborted and rejects instead of loading forever', async (t) => {
  const { sync } = await loadTransport(t)
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => nativeTimeout(callback, delay === 10000 ? 5 : delay, ...args))
  let signal
  t.mock.method(globalThis, 'fetch', async (_, init) => { signal = init.signal; return new Promise(() => {}) })
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_TIMEOUT' })
  assert.equal(signal.aborted, true)
})

test('account language update times out during session lookup without a late write', async (t) => {
  let resolveSession
  const { sync } = await loadTransport(t, { getSession: fixture => new Promise(resolve => { resolveSession = () => resolve({ data: { session: fixture } }) }) })
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => nativeTimeout(callback, delay === 10000 ? 1 : delay, ...args))
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ id: owner, user_metadata: { anibest_locale: 'cs' } }))
  const pending = sync.saveLocale('cs', owner)
  const timeout = new Promise((_, reject) => nativeTimeout(() => reject(new Error('TEST: locale save never settled')), 50))
  await assert.rejects(Promise.race([pending, timeout]), { code: 'ACCOUNT_LANGUAGE_TIMEOUT' })
  resolveSession()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mock.mock.callCount(), 0)
})

test('watchlist read refuses invalid or non-increasing ids under C collation', async (t) => {
  const { sync } = await loadTransport(t)
  const row = anime_id => ({ user_id: owner, anime_id, status: 'planned' })
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json([row('sample-2'), row('sample-1')]))
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_RESPONSE_INVALID' })
  mock.mock.mockImplementation(async () => Response.json([row('bad,filter')]))
  await assert.rejects(sync.load(owner), { code: 'WATCHLIST_RESPONSE_INVALID' })
})

test('language updates are verified against the captured account and use bounded requests', async (t) => {
  const { sync } = await loadTransport(t)
  const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.pathname, '/auth/v1/user')
    assert.equal(init.method, 'PUT')
    assert.equal(init.headers.Authorization, 'Bearer fixture-token')
    assert.equal(init.cache, 'no-store')
    assert.ok(init.signal instanceof AbortSignal)
    assert.deepEqual(JSON.parse(init.body), { data: { anibest_locale: 'cs' } })
    return Response.json({ id: owner, user_metadata: { anibest_locale: 'cs' } })
  })
  assert.equal((await sync.saveLocale('cs', owner)).user_metadata.anibest_locale, 'cs')
  await assert.rejects(sync.saveLocale('cs', otherOwner))
  assert.equal(mock.mock.callCount(), 1)
})

test('account profile refresh has a deadline even when auth is stalled', async (t) => {
  const { sync } = await loadTransport(t, { getUser: () => new Promise(() => {}) })
  const nativeTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => nativeTimeout(callback, delay === 10000 ? 1 : delay, ...args))
  await assert.rejects(sync.accountProfile(), { code: 'ACCOUNT_PROFILE_TIMEOUT' })
})