// Self-contained static browser benchmark against deterministic, isolated Kitsu fixtures.
// node scripts/verify-discover-progressive.mjs <baseline checkout> [candidate checkout] [paired rounds]
// ANIBEST_PLAYWRIGHT_MODULE and ANIBEST_BROWSER_EXECUTABLE can point to an existing Playwright and Edge.
// ANIBEST_EXPECT_PROGRESSIVE=1 asserts the early interaction and hydration acceptance gates.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { build } from 'vite'

const [, , baselineArg, candidateArg = '.', countArg = '3'] = process.argv
const rounds = Number(countArg)
assert.ok(baselineArg && Number.isInteger(rounds) && rounds >= 1 && rounds <= 8,
  'supply a baseline directory and 1-8 paired rounds')
const { chromium } = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')
const strict = process.env.ANIBEST_EXPECT_PROGRESSIVE === '1'
const rootTmp = await mkdtemp(join(tmpdir(), 'anibest-progressive-'))
const noEnv = join(rootTmp, 'empty-env')
await mkdir(noEnv)
const catalogOrigin = 'https://kitsu.app'
const mediaOrigin = 'https://media.kitsu.app'
const catalogPath = '/api/edge/anime'
const mediaPath = /^\/anime\/poster\/9\d{5}\/medium\.png$/
const predecessor = '920250'
const blockedTitle = 'Fixture Orbital Messenger Season 2'
const syntheticNote = 'LOCAL-SYNTHETIC-NOTE-NOT-FOR-THE-CATALOG'
const fakeImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=', 'base64')
const sleep = n => new Promise(resolve => setTimeout(resolve, n))
const ms = n => Number.isFinite(n) ? Math.round(n * 10) / 10 : null
const selectedGenres = { '': 'all', isekai: 'isekai', mecha: 'mecha' }
const delays = { regular: [650, 1500], equal: [720, 745], hydration: [650, 1500] }

const cacheOff = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html' }
const servers = []
async function staticPreview(label, root) {
  const dist = join(rootTmp, label)
  await build({
    root: resolve(root), configFile: false, envDir: noEnv, base: './', logLevel: 'error',
    define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '""' },
    build: { outDir: dist, emptyOutDir: true },
  })
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const file = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
    if (!file.startsWith(dist + sep)) return res.writeHead(404).end()
    try {
      const data = await readFile(file)
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' }).end(data)
    } catch { res.writeHead(404).end() }
  })
  servers.push(server)
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', ok).once('error', fail))
  return 'http://127.0.0.1:' + server.address().port
}

const title = group => ({ all: 'Any', isekai: 'Isekai', mecha: 'Mecha' }[group]) + ' fixture'
const posterUrl = id => mediaOrigin + '/anime/poster/' + id + '/medium.png'
function anime(id, name, extra = {}) {
  return {
    id: String(id), type: 'anime',
    attributes: { canonicalTitle: name, titles: { en: name }, ageRating: 'PG', nsfw: false,
      episodeCount: 12, status: 'finished', startDate: '2021-01-02', subtype: 'TV',
      slug: 'fixture-' + id, synopsis: 'A controlled synthetic story.', posterImage: { medium: posterUrl(id) }, ...extra },
    relationships: { categories: { data: [{ id: 'isekai', type: 'categories' }] }, mediaRelationships: { data: [] } },
  }
}
const category = { type: 'categories', id: 'isekai', attributes: { slug: 'isekai', title: 'Isekai' } }
const mechaTag = { type: 'categories', id: 'mecha', attributes: { slug: 'mecha', title: 'Mecha' } }
function catalogFixture(kind, genre, lane, offset) {
  const head = ({ all: 920000, isekai: 921000, mecha: 922000 }[genre]) + (lane === 'popular' ? 0 : 100) + offset
  const allowed = ['A', 'B', 'C', 'D'].map((letter, i) => anime(head + i + 1, title(genre) + ' ' + lane + ' ' + letter))
  const included = [category, mechaTag]
  if (kind === 'hydration' && lane === 'popular' && !offset) {
    const dependent = anime(920249, blockedTitle)
    dependent.relationships.mediaRelationships.data.push({ id: 'fixture-predecessor', type: 'mediaRelationships' })
    included.push({ id: 'fixture-predecessor', type: 'mediaRelationships', attributes: { role: 'prequel' },
      relationships: { destination: { data: { id: predecessor, type: 'anime' } } } })
    allowed.push(dependent)
  }
  const data = [...allowed, anime(head + 8, 'Blocked by content', { nsfw: true }), anime(head + 9, 'Blocked by age', { ageRating: 'R18' })]
  if (genre === 'mecha') {
    for (const resource of data) resource.relationships.categories.data = [{ id: 'mecha', type: 'categories' }]
  }
  return { data, included, meta: { count: data.length } }
}

function inspectBrowser({ saved, note }) {
  Math.random = () => 0.5
  const known = [{ anime_id: 'kitsu-999899',
    anime: { id: 'kitsu-999899', title: 'Unshared fixture title', genre: 'Fantasy', episodes: 12 }, status: 'completed', rating: 10, note }]
  if (saved) {
    for (const id of ['920001', '920002', '920003', '920004']) {
      const anime_id = 'kitsu-' + id
      known.push({ anime_id, anime: { id: anime_id, title: 'Already saved fixture', genre: 'Fantasy', episodes: 12 },
        status: 'completed', rating: null, note: '' })
    }
  }
  localStorage.setItem('anibest:guest-locale:v1', 'en')
  localStorage.setItem('anibest:demo:v1', JSON.stringify(known))
  const events = []
  const cards = []
  const posters = []
  const activeTheme = () => document.querySelector('[data-action="discover-genre"][aria-pressed="true"]')?.dataset.id
  window.fixture = { events, cards, posters, pending: new Set() }
  // Timestamp when fixture headers really reached the application in the browser's clock.
  const realFetch = window.fetch
  let ticket = 0
  window.fetch = async (input, ...args) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href)
    if (url.origin !== 'https://kitsu.app') return realFetch(input, ...args)
    const lane = url.pathname.endsWith('/anime') ? (url.searchParams.get('sort') === '-startDate' ? 'recent' : 'popular') : 'hydration'
    const id = ++ticket
    const genre = url.searchParams.get('filter[categories]') || 'all'
    events.push({ id, lane, genre, type: 'start', t: performance.now() })
    window.fixture.pending.add(id)
    try {
      const res = await realFetch(input, ...args)
      events.push({ id, lane, genre, type: 'ok', t: performance.now(), status: res.status })
      return res
    } catch (error) {
      events.push({ id, lane, genre, type: 'aborted', t: performance.now() })
      throw error
    } finally { window.fixture.pending.delete(id) }
  }
  let node, lastTheme, lastPrompt
  new MutationObserver(() => {
    const theme = activeTheme()
    if (!theme) return
    const card = document.querySelector('.discover-card[data-anime-id]')
    const prompt = Boolean(document.querySelector('[data-action="catalog-next"]:not([aria-disabled="true"]):not(:disabled)'))
    if (node === card && lastTheme === theme && lastPrompt === prompt) return
    node = card
    lastTheme = theme
    lastPrompt = prompt
    cards.push({ theme, prompt, id: card?.dataset.animeId, title: card?.querySelector('h2')?.textContent,
      t: performance.now(), h: card?.getBoundingClientRect().height,
      actionY: document.querySelector('[data-action="skip"]')?.getBoundingClientRect().y,
      dockY: document.querySelector('.main-nav')?.getBoundingClientRect().y,
    })
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'data-anime-id'] })
  document.addEventListener('load', event => {
    if (event.target.matches?.('.discover-card img.catalog-poster')) {
      posters.push({ id: event.target.closest('.discover-card')?.dataset.animeId, t: performance.now(), width: event.target.naturalWidth })
    }
  }, true)
}

async function swipeLeft(page, context) {
  const rect = await page.locator('.discover-card[data-anime-id]').boundingBox()
  assert.ok(rect && rect.width > 145)
  const session = await context.newCDPSession(page)
  try {
    const y = Math.round(rect.y + rect.height / 2)
    const x = Math.round(rect.x + rect.width * .72)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 65, y }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 96, y }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally { await session.detach() }
}

async function measure(browser, origin, mode, check) {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, serviceWorkers: 'block' })
  const work = new Set()
  const privacy = []
  const imageReads = []
  const errors = []
  const kind = mode === 'hydration' ? mode : mode === 'equal' ? mode : 'regular'
  await context.addInitScript(inspectBrowser, { saved: mode === 'allSaved', note: syntheticNote })
  try {
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === origin) return route.continue()
      const authorization = await request.headerValue('authorization')
      const isCatalog = url.origin === catalogOrigin && (url.pathname === catalogPath || url.pathname === catalogPath + '/' + predecessor)
      const isImage = url.origin === mediaOrigin && mediaPath.test(url.pathname)
      if (!isCatalog && !isImage) { privacy.push('unexpected egress: ' + url.origin + url.pathname); return route.abort() }
      if (request.method() !== 'GET' || authorization || request.postData() || request.url().includes('999899') || request.url().includes(syntheticNote)) {
        privacy.push('a private field or non-read request attempted to leave the app'); return route.abort()
      }
      const task = (async () => {
        if (isImage) {
          imageReads.push(url.pathname)
          await sleep(220)
          return route.fulfill({ contentType: 'image/png', body: fakeImage, headers: cacheOff })
        }
        if (url.pathname.endsWith('/' + predecessor)) {
          await sleep(1150)
          return route.fulfill({ headers: cacheOff, json: { data: anime(predecessor, 'Fixture Orbital Messenger'), included: [category] } })
        }
        const filter = url.searchParams.get('filter[categories]') ?? ''
        const lane = url.searchParams.get('sort') === '-startDate' ? 'recent' : 'popular'
        const wait = delays[kind][lane === 'recent' ? 1 : 0]
        const offset = Number(url.searchParams.get('page[offset]') ?? 0)
        assert.ok(Object.hasOwn(selectedGenres, filter), 'only public fixture filters used')
        await sleep(wait)
        return route.fulfill({ headers: cacheOff, json: catalogFixture(kind, selectedGenres[filter], lane, offset) })
      })()
      work.add(task)
      await task.catch(() => {}).finally(() => work.delete(task))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(11000)
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(origin + '/#discover')
    const card = page.locator('.discover-card[data-anime-id]')
    const read = () => page.evaluate(() => ({
      cards: window.fixture.cards.slice(), events: window.fixture.events.slice(), posters: window.fixture.posters.slice(),
      pending: window.fixture.pending.size, feedback: document.querySelector('#catalog-feedback')?.textContent,
      id: document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId ?? null,
      actionY: document.querySelector('[data-action="skip"]')?.getBoundingClientRect().y,
      cardHeight: document.querySelector('.discover-card[data-anime-id]')?.getBoundingClientRect().height,
    }))
    await card.waitFor()
    if (mode === 'fastReturn') {
      await page.waitForFunction(() => window.fixture.pending.size === 0)
      const choose = theme => page.locator('[data-action="discover-genre"][data-id=' + JSON.stringify(theme) + ']').tap()
      const launched = genre => page.waitForFunction(genre =>
        window.fixture.events.some(event => event.genre === genre && event.type === 'start'), genre)
      const firstTap = await page.evaluate(() => performance.now())
      await choose('isekai')
      await page.waitForFunction(since => window.fixture.cards.some(entry =>
        entry.theme === 'isekai' && entry.id && entry.t >= since), firstTap)
      const preview = await read()
      const seen = preview.cards.find(entry => entry.theme === 'isekai' && entry.id && entry.t >= firstTap)
      if (check) assert.ok(preview.events.some(event => event.genre === 'isekai' && event.lane === 'recent' && event.type === 'start') &&
        !preview.events.some(event => event.genre === 'isekai' && event.lane === 'recent' && event.type !== 'start'),
      'the revisited theme is already visible but its companion is still in flight')
      await choose('mecha')
      await launched('mecha')
      await page.waitForTimeout(100)
      const started = await page.evaluate(() => performance.now())
      await choose('isekai')
      await page.waitForFunction(started => window.fixture.cards.some(entry =>
        entry.theme === 'isekai' && entry.id && entry.t >= started), started)
      await page.waitForFunction(() => window.fixture.pending.size === 0)
      const state = await read()
      const first = state.cards.find(entry => entry.theme === 'isekai' && entry.id && entry.t >= started)
      const launches = state.events.filter(event => event.genre === 'isekai' && event.lane === 'popular' && event.type === 'start')
      assert.match(first.title, /^Isekai fixture /)
      assert.ok(!state.cards.some(entry => entry.id && entry.t >= started && entry.theme !== 'isekai'), 'fast switch never publishes the old selection')
      if (check) assert.equal(launches.length, 1, 'return adopts the original in-flight theme request')
      assert.deepEqual(errors, [])
      assert.deepEqual(privacy, [])
      return { first: ms(first.t - started), initialTheme: ms(seen.t - firstTap), launches: launches.length }
    }
    const first = (await read()).cards.find(entry => entry.id)
    assert.ok(first?.id)
    assert.doesNotMatch(first.title, /Blocked|Season 2/)
    assert.equal(await page.locator('[data-action="save-discovery"]').getAttribute('aria-disabled'), null)
    let interactionAt = null
    let undoRestored = null
    if (mode === 'interactions') {
      const libraryHas = id => page.evaluate(id => new Promise((ok, fail) => {
        const open = indexedDB.open('anibest:demo:v2', 1)
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const db = open.result
          const read = db.transaction('library', 'readonly').objectStore('library').get('entries')
          read.onerror = () => { db.close(); fail(read.error) }
          read.onsuccess = () => { db.close(); ok(read.result.some(entry => entry.anime_id === id)) }
        }
      }), id)
      await swipeLeft(page, context)
      await page.waitForFunction(id => document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId !== id &&
        document.querySelector('#discover-last-action')?.textContent.startsWith('Skipped'), first.id)
      const save = page.locator('[data-action="save-discovery"]')
      const savedId = await save.getAttribute('data-id')
      await save.tap()
      await page.waitForFunction(() => document.querySelector('#discover-last-action')?.textContent.startsWith('Saved'))
      assert.equal(await libraryHas(savedId), true, 'the early save is in the isolated watchlist')
      await page.locator('[data-action="undo-discovery"]').tap()
      undoRestored = savedId
      await page.waitForFunction(id => document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId === id &&
        !document.querySelector('[data-action="undo-discovery"]'), savedId)
      assert.equal(await libraryHas(savedId), false, 'Undo removed the exact just-saved entry')
      assert.equal(await libraryHas(first.id), false, 'gesture skip never saved the title')
      interactionAt = await page.evaluate(() => performance.now())
    }
    await page.waitForFunction(type => window.fixture.events.some(event =>
      event.lane === type && event.type !== 'start') && window.fixture.pending.size === 0, mode === 'hydration' ? 'hydration' : 'recent')
    await page.waitForTimeout(100)
    if (mode === 'passive' || mode === 'equal' || mode === 'hydration') {
      await page.waitForFunction(id => window.fixture.posters.some(poster => poster.id === id && poster.width > 0), first.id)
    }
    const settled = await read()
    const companion = settled.events.find(event => event.lane === 'recent' && event.type !== 'start')
    const hydration = settled.events.find(event => event.lane === 'hydration' && event.type !== 'start')
    assert.ok(companion, 'the supplemental request completed or was canceled')
    assert.ok(settled.cards.every(entry => !entry.id || !/Blocked|Season 2/.test(entry.title)), 'every visible title stayed eligible')
    if (mode === 'passive' || mode === 'equal' || mode === 'hydration') {
      assert.equal(settled.id, first.id, 'the final batch preserves the visible card')
      assert.ok(Math.abs(settled.actionY - first.actionY) < 1 && Math.abs(settled.cardHeight - first.h) < 1,
        'the final batch does not shift the swipe geometry')
      assert.equal(settled.cards.filter(entry => entry.id === first.id).length, 1, 'the final batch does not remount the visible card')
      const prefetchReads = imageReads.filter(path => !path.includes('/' + first.id.slice(6) + '/'))
      assert.deepEqual(prefetchReads, [], 'no speculative next-poster transfer')
      assert.equal(imageReads.length, 1, 'keep the visible poster on the same DOM node')
      assert.ok(settled.posters.some(poster => poster.id === first.id && poster.width > 0), 'real browser decoded the mock poster')
    }
    if (mode === 'allSaved') {
      assert.match(first.title, /fixture recent/, 'the recent lane must supply the first unseen title')
      assert.ok(!settled.cards.some(entry => entry.prompt), 'need no artificial Load more prompt for the first unseen title')
      if (check) assert.equal(settled.events.filter(event => event.lane === 'recent' && event.type === 'start').length, 1,
        'do not abort and repeat a needed recent request')
    }
    if (mode === 'interactions') assert.equal(settled.id, undoRestored, 'late completion does not undo the restored card')
    if (check && mode === 'interactions') {
      assert.ok(interactionAt < companion.t, 'touch skip, save and Undo are functional before the companion settles')
    }
    if (check && mode === 'passive') assert.ok(first.t + 250 < companion.t, 'first eligible card is useful appreciably before the late lane')
    if (check && mode === 'hydration') {
      assert.match(first.title, /fixture popular/, 'first verified title is from the lane with optional hydration')
      assert.ok(first.t + 250 < (hydration?.t ?? -Infinity), 'ordinary title renders before optional predecessor hydration')
    }
    if (mode === 'equal') {
      assert.equal(companion.type, 'ok', 'healthy near-equal companion arrives normally')
      const lanes = new Set([first.title.split(' ')[2]])
      for (let tries = 0; lanes.size < 2 && tries < 7; ++tries) {
        const previous = await card.getAttribute('data-anime-id')
        await page.locator('[data-action="skip"]').tap()
        await page.waitForFunction(id => document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId !== id, previous)
        if (!(await card.count())) break
        lanes.add((await card.locator('h2').textContent()).split(' ')[2])
      }
      assert.deepEqual([...lanes].sort(), ['popular', 'recent'], 'both healthy lanes remain reachable after the first card')
    }
    assert.deepEqual(privacy, [])
    assert.deepEqual(errors, [])
    const firstPoster = settled.posters.find(poster => poster.id === first.id)
    let warm = null
    if (mode === 'passive') {
      await page.locator('[data-action="discover-genre"][data-id="isekai"]').tap()
      await page.waitForFunction(() => window.fixture.cards.some(entry => entry.theme === 'isekai' && entry.id) && window.fixture.pending.size === 0)
      const before = await page.evaluate(() => performance.now())
      await page.locator('[data-action="discover-genre"][data-id="all"]').tap()
      await page.waitForFunction(since => window.fixture.cards.some(entry => entry.theme === 'all' && entry.id && entry.t >= since), before)
      const warmed = await read()
      warm = ms(warmed.cards.find(entry => entry.theme === 'all' && entry.id && entry.t >= before).t - before)
      assert.ok(!warmed.events.some(event => event.genre === 'all' && event.type === 'start' && event.t >= before),
        'same visited theme reuses raw data without an extra Kitsu call')
    }
    return {
      first: ms(first.t), poster: ms(firstPoster?.t), companion: ms(companion.t), companionOutcome: companion.type,
      hydration: ms(hydration?.t), interaction: ms(interactionAt), warm, cardHeight: first.h, actionY: first.actionY,
      requests: settled.events.filter(event => event.type === 'start').map(({ lane, t }) => ({ lane, t: ms(t) })),
    }
  } finally {
    await context.close()
    await Promise.allSettled([...work])
  }
}

const cases = ['passive', 'interactions', 'equal', 'hydration', 'allSaved', 'fastReturn']
let browser
try {
  const baseline = await staticPreview('baseline', baselineArg)
  const candidate = await staticPreview('candidate', candidateArg)
  browser = await chromium.launch({ headless: true, executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE, args: ['--disable-background-networking'] })
  const results = []
  for (let round = 0; round < rounds; ++round) {
    const row = {}
    for (const mode of cases) {
      try {
        const [before, after] = await Promise.all([measure(browser, baseline, mode, false), measure(browser, candidate, mode, strict)])
        row[mode] = { before, after }
      } catch (error) { throw new Error('Round ' + (round + 1) + ', ' + mode, { cause: error }) }
    }
    results.push(row)
    console.error('completed paired round ' + (round + 1))
  }
  const median = values => {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
    const i = Math.floor(sorted.length / 2)
    return sorted.length ? (sorted.length % 2 ? sorted[i] : ms((sorted[i] + sorted[i - 1]) / 2)) : null
  }
  const medians = Object.fromEntries(cases.map(mode => [mode, Object.fromEntries(['before', 'after'].map(side => [side,
    Object.fromEntries(['first', 'poster', 'companion', 'hydration', 'interaction', 'warm', 'initialTheme', 'launches'].map(key =>
      [key, median(results.map(result => result[mode][side][key]))])),
  ]))]))
  console.log(JSON.stringify({ viewport: '320x568', delays, rounds, medians, results }, null, 2))
} finally {
  await browser?.close()
  await Promise.all(servers.map(server => new Promise(done => server.close(done))))
  if (dirname(resolve(rootTmp)) === resolve(tmpdir()) && basename(rootTmp).startsWith('anibest-progressive-')) {
    await rm(rootTmp, { recursive: true, force: true })
  }
}
