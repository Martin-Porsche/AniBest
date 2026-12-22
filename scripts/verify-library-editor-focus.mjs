// Run with Playwright available: node scripts/verify-library-editor-focus.mjs [webkit|firefox|chromium]
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const browserName = process.argv[2] ?? 'webkit'
assert.ok(['webkit', 'firefox', 'chromium'].includes(browserName))
const playwright = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const dist = await mkdtemp(join(tmpdir(), 'anibest-focus-'))
const storageKey = 'anibest:demo:v1'
const targetId = 'kitsu-610100'
const editSelector = `[data-action="edit"][data-id="${targetId}"]`
const movedSelector = '[data-action="show-library-status"][data-id="watching"]'
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
let server, browser

try {
  // Use only bundled code and a synthetic guest library; never load developer env files.
  await build({ root, configFile: false, envDir: false, base: './', logLevel: 'error', build: { outDir: dist, emptyOutDir: true } })
  server = createServer(async (request, response) => {
    const path = resolve(dist, '.' + (request.url === '/' ? '/index.html' : request.url))
    if (!path.startsWith(dist + sep)) return response.writeHead(404).end()
    try {
      const body = await readFile(path)
      response.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(body)
    } catch { response.writeHead(404).end() }
  })
  await new Promise((ok, reject) => server.listen(0, '127.0.0.1', ok).once('error', reject))
  const origin = `http://127.0.0.1:${server.address().port}`
  browser = await playwright[browserName].launch({ headless: true, executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.addInitScript(key => {
    if (localStorage.getItem(key)) return
    const entries = Array.from({ length: 100 }, (_, i) => {
      const id = `kitsu-${610001 + i}`
      return { anime_id: id, anime: { id, title: `Fixture ${i + 1}`, genre: 'Fantasy', episodes: 12 }, status: 'planned', rating: null, note: '' }
    })
    localStorage.setItem(key, JSON.stringify(entries))
    localStorage.setItem('anibest:guest-locale:v1', 'cs')
  }, storageKey)
  const page = await context.newPage()
  await page.goto(`${origin}/#library`)
  await page.locator('[data-action="filter"][data-id="planned"]').click()
  await page.locator('#library-search').fill('Fixture')
  const edit = page.locator(editSelector)
  await edit.scrollIntoViewIfNeeded()
  const scroll = await page.evaluate(() => window.scrollY)
  assert.ok(scroll > 5000)

  await edit.click()
  await page.locator('#entry-form [name="note"]').fill('Retained fixture note')
  await page.locator('#entry-form button[type="submit"]').click()
  await page.locator('#editor[open]').waitFor({ state: 'detached' })
  await page.waitForFunction(selector => document.activeElement?.matches(selector), editSelector)
  assert.equal(await page.evaluate(() => window.scrollY), scroll)
  assert.equal(await page.locator('#library-search').inputValue(), 'Fixture')
  assert.equal(await page.locator('[data-action="filter"][data-id="planned"]').getAttribute('aria-pressed'), 'true')

  await edit.click()
  await page.locator('#entry-form [name="status"]').selectOption('watching')
  await page.locator('#entry-form button[type="submit"]').click()
  await page.locator(movedSelector).waitFor()
  await page.waitForFunction(selector => document.activeElement?.matches(selector), movedSelector)
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('[data-action="filter"][data-id="watching"]').getAttribute('aria-pressed'), 'true')
  assert.equal(await edit.count(), 1)
  // Verify persistence through the real application after reload, not the import-only v1 backup.
  await page.reload()
  await page.locator('[data-action="filter"][data-id="watching"]').click()
  await edit.click()
  assert.equal(await page.locator('#entry-form [name="note"]').inputValue(), 'Retained fixture note')
  assert.equal(await page.locator('#entry-form [name="status"]').inputValue(), 'watching')
  await page.keyboard.press('Escape')
  await page.locator('#editor[open]').waitFor({ state: 'detached' })
  await page.locator('[data-action="filter"][data-id="all"]').click()
  const relocated = page.locator('[data-action="edit"][data-id="kitsu-610099"]')
  await relocated.scrollIntoViewIfNeeded()
  const oldY = await page.evaluate(() => window.scrollY)
  assert.ok(oldY > 5000)
  await relocated.click()
  await page.locator('#entry-form [name="status"]').selectOption('watching')
  await page.locator('#entry-form button[type="submit"]').click()
  await page.waitForFunction(() => document.activeElement?.dataset.id === 'kitsu-610099')
  assert.ok(await relocated.evaluate(button => {
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return hit === button || button.contains(hit)
  }), 'a row relocated to Continue keeps its focused Edit in view, clear of the mobile dock')

  const live = page.locator('#library-results-feedback')
  const search = page.locator('#library-search')
  await search.fill('not a fixture title')
  assert.match(await live.textContent(), /nejsou|No titles/)
  await search.fill('Fixture')
  await search.evaluate(input => {
    input.focus()
    input.setSelectionRange(2, 5)
    window.cachedTestSearch = input
  })
  const other = await context.newPage()
  await other.goto(`${origin}/#library`)
  await other.locator('[data-action="edit"][data-id="kitsu-610001"]').click()
  await other.locator('#entry-form [name="note"]').fill('A sibling tab saved this note')
  await other.locator('#entry-form button[type="submit"]').click()
  await page.getByText('A sibling tab saved this note', { exact: true }).waitFor()
  assert.deepEqual(await search.evaluate(input => [
    input === window.cachedTestSearch, input === document.activeElement, input.selectionStart, input.selectionEnd,
  ]), [true, true, 2, 5], 'passive refresh reuses the native search input and its selection')
  await other.close()
  console.log(`${browserName} PASS: relocated Edit in view, live search result count and cross-tab search/caret intact.`)
  console.log(`${browserName} PASS: deep editor save restores focus and exact scroll; moving a row focuses the destination-filter action.`)
} finally {
  await browser?.close()
  await new Promise(ok => server ? server.close(ok) : ok())
  await rm(dist, { recursive: true, force: true })
}
