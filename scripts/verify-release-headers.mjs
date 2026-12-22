// Exercise the exact Vercel header values with an isolated production build and guest data.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = await mkdtemp(join(tmpdir(), 'anibest-release-headers-'))
const config = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'))
const rule = config.headers.find(item => item.source === '/:path*')
assert.ok(rule)
const headers = Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]))
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml' }
let server, browser
try {
  await build({ root, configFile: false, envDir: false, base: './', logLevel: 'error', build: { outDir: dist, emptyOutDir: true } })
  server = createServer(async (req, res) => {
    const path = resolve(dist, '.' + (req.url === '/' ? '/index.html' : req.url))
    if (!path.startsWith(dist + sep)) return res.writeHead(404).end()
    try { const body = await readFile(path); res.writeHead(200, { ...headers, 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(body) }
    catch { res.writeHead(404).end() }
  })
  await new Promise((ok, reject) => server.listen(0, '127.0.0.1', ok).once('error', reject))
  const origin = `http://127.0.0.1:${server.address().port}`
  const { chromium } = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')
  browser = await chromium.launch({ headless: true, executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await context.addInitScript(() => { Math.random = () => 0.5 })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    if (url.origin === 'https://kitsu.app' && url.pathname === '/api/edge/anime') {
      return route.fulfill({ json: { data: [{ type: 'anime', id: '810001', attributes: { canonicalTitle: 'Fixture title', titles: { en: 'Fixture title' }, ageRating: 'PG', nsfw: false, episodeCount: 12, status: 'finished', startDate: '2021-01-02', subtype: 'TV', slug: 'fixture-title' }, relationships: { categories: { data: [] }, mediaRelationships: { data: [] } } }], included: [], meta: { count: 1 } } })
    }
    return route.abort()
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const response = await page.goto(origin + '/#library')
  for (const [key, value] of Object.entries(headers)) assert.equal(await response.headerValue(key), value)
  await page.locator('[data-action="account"]').click()
  await page.locator('#account[open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#library-first-add input').fill('Fixture')
  await page.locator('#library-first-add button[type="submit"]').click()
  await page.locator('#editor[open]').waitFor()
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#editor [data-action="close"]').click()
  await page.locator('#editor[open]').waitFor({ state: 'detached' })
  await page.locator('.main-nav a[href="#discover"]').click()
  await page.locator('.discover-card[data-anime-id]').first().waitFor()
  assert.deepEqual(errors, [], 'app interaction produces no uncaught JS errors')
  const blocked = await page.evaluate(() => new Promise(resolve => {
    const script = document.createElement('script')
    script.textContent = 'window.__unexpectedInlineScript = true'
    document.addEventListener('securitypolicyviolation', event => resolve(event.violatedDirective.startsWith('script-src') && window.__unexpectedInlineScript !== true), { once: true })
    document.head.append(script)
    setTimeout(() => resolve(false), 500)
  }))
  assert.equal(blocked, true, 'CSP rejects script injected inline')
  console.log('PASS: configured header values applied locally, Library/Account/editor/Discover work and inline script is blocked.')
} finally {
  await browser?.close()
  await new Promise(ok => server ? server.close(ok) : ok())
  await rm(dist, { recursive: true, force: true })
}
