// Run locally with Playwright available; all Kitsu requests use public synthetic fixtures.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const parent = await realpath(tmpdir())
const dist = await mkdtemp(join(parent, 'anibest-cameo-'))
const media = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const storageKey = 'anibest:demo:v1'
const fixture = ['919101', '919102'].map(id => ({
  type: 'anime', id,
  attributes: { canonicalTitle: 'Fixture ' + id, ageRating: 'PG', nsfw: false, episodeCount: 12, status: 'finished', startDate: '2021-01-02', subtype: 'TV' },
  relationships: { categories: { data: [] }, mediaRelationships: { data: [] } },
}))
let server, browser

async function swipe(context, page, card, direction) {
  const box = await card.boundingBox()
  assert.ok(box)
  const session = await context.newCDPSession(page)
  try {
    const y = Math.round(box.y + box.height / 2)
    const points = (fraction) => [{ x: Math.round(box.x + box.width * fraction), y }]
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(direction === 'left' ? 0.8 : 0.2) })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(0.5) })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(direction === 'left' ? 0.2 : 0.8) })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally { await session.detach() }
}

try {
  await build({ root, configFile: false, envDir: false, base: './', logLevel: 'error', build: { outDir: dist, emptyOutDir: true } })
  server = createServer(async (req, res) => {
    const path = resolve(dist, '.' + (req.url === '/' ? '/index.html' : req.url))
    if (!path.startsWith(dist + sep)) return res.writeHead(404).end()
    try {
      const body = await readFile(path)
      res.writeHead(200, { 'Content-Type': media[extname(path)] ?? 'application/octet-stream' }).end(body)
    }
    catch { res.writeHead(404).end() }
  })
  await new Promise((ok, reject) => server.listen(0, '127.0.0.1', ok).once('error', reject))
  const origin = 'http://127.0.0.1:' + server.address().port
  const { chromium } = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')
  browser = await chromium.launch({ headless: true, executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE })

  for (const mode of ['button', 'left', 'right', 'empty']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })
    let allowRecent
    const slow = new Promise(resolve => { allowRecent = resolve })
    const requests = []
    try {
      await context.addInitScript(({ key, empty }) => {
        localStorage.setItem(key, '[]')
        localStorage.setItem('anibest:guest-locale:v1', 'en')
        window.__cameoFixtureRoll = empty ? 0 : 0.01
        Math.random = () => window.__cameoFixtureRoll
      }, { key: storageKey, empty: mode === 'empty' })
      await context.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin === origin) return route.continue()
        if (url.origin !== 'https://kitsu.app' || url.pathname !== '/api/edge/anime') return route.abort()
        const lane = url.searchParams.get('sort')
        requests.push(lane)
        if (lane === '-startDate') await slow
        await route.fulfill({ json: { data: mode === 'empty' ? [] : fixture, included: [], meta: { count: mode === 'empty' ? 0 : fixture.length } } })
      })
      const page = await context.newPage()
      page.setDefaultTimeout(5000)
      const failures = []
      page.on('pageerror', error => failures.push(error.message))
      const cameo = page.locator('[data-discovery-cameo]')
      const card = page.locator('.discover-card[data-anime-id]')
      const lastAction = page.locator('#discover-last-action')
      await page.goto(origin + '/#discover')
      if (mode === 'empty') {
        await page.locator('.discover-card-loading').waitFor()
        assert.equal(await cameo.count(), 0)
        allowRecent()
        await page.getByRole('heading', { name: 'No more anime to discover' }).waitFor()
        assert.equal(await cameo.count(), 0)
        continue
      }

      await card.waitFor()
      const first = await card.getAttribute('data-anime-id')
      assert.equal(await cameo.count(), 0, 'the 0.01 boundary is not a hit')
      await page.evaluate(() => { window.__cameoFixtureRoll = 0.005 })
      await page.locator('#app-language').selectOption('cs')
      await page.getByRole('heading', { name: 'Objevovat' }).waitFor()
      assert.equal(await card.getAttribute('data-anime-id'), first, 'locale rerender does not reroll')
      const recentDone = page.waitForResponse(response => /sort=-startDate/.test(response.url()))
      allowRecent()
      await recentDone
      await page.waitForTimeout(50)
      assert.equal(await card.getAttribute('data-anime-id'), first, 'late completion does not reroll')
      await page.locator('[data-action="skip"]').tap()
      await cameo.waitFor()
      assert.equal(await cameo.locator('#discover-title').textContent(), 'Charlie Kirk')
      assert.equal(await cameo.getAttribute('data-anime-id'), null)
      await page.waitForFunction(origin => {
        const img = document.querySelector('[data-discovery-cameo] img')
        return img?.complete && img.naturalWidth > 0 && new URL(img.currentSrc).origin === origin
      }, origin)
      const feedback = await lastAction.textContent()
      assert.match(feedback, /Fixture/)
      assert.doesNotMatch(feedback, /Charlie/)
      assert.equal(await page.locator('[data-action="skip"],[data-action="save-discovery"]').count(), 0)
      const actionsBefore = requests.length
      if (mode === 'button') await page.locator('[data-action="dismiss-discovery-cameo"]').tap()
      else await swipe(context, page, cameo, mode)
      await card.waitFor()
      await page.waitForTimeout(75)
      const underlying = 'kitsu-' + fixture.find(({ id }) => 'kitsu-' + id !== first).id
      assert.equal(await card.getAttribute('data-anime-id'), underlying)
      assert.equal(await cameo.count(), 0, 'the underlying real card does not reroll on dismissal')
      assert.equal(await lastAction.textContent(), feedback, 'no new Skip/Save or Undo event')
      assert.equal(requests.length, actionsBefore, 'dismissal does not read the public provider')
      await page.locator('[data-action="undo-discovery"]').tap()
      await page.waitForFunction(id => document.querySelector('.discover-card')?.dataset.animeId === id, first)
      assert.equal(await cameo.count(), 0, 'undo returns to an already seen real card without rerolling')
      assert.equal(requests.length, actionsBefore)
      await page.locator('.main-nav [href="#library"]').tap()
      await page.locator('#library-first-add').waitFor()
      assert.equal(await page.locator('.watchlist-grid [data-action="edit"]').count(), 0, 'real guest library still has no saved records')
      assert.deepEqual(failures, [])
    } finally { allowRecent(); await context.close() }
  }
  console.log('PASS: cameo cutoff, no locale/completion reroll, button and both touch directions preserve the real card and decisions, and empty/loading never show a cameo.')
} finally {
  await browser?.close()
  await new Promise(ok => server ? server.close(ok) : ok())
  const actual = await realpath(dist)
  if (dirname(actual) === parent && basename(actual).startsWith('anibest-cameo-')) {
    await rm(actual, { recursive: true, force: true })
  }
}
