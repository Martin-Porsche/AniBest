// Real browser regressions for cross-tab conflicts when another tab's notification is late.
// Local build and fake catalog only; no account or external network requests.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const parent = await realpath(tmpdir())
const dist = await mkdtemp(join(parent, 'anibest-duplicate-'))
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html' }
const fixture = { data: ['67321','67322','67323','67324'].map(id => ({
  type: 'anime', id,
  attributes: { canonicalTitle: 'Fixture ' + id, synopsis: 'A synthetic story.', nsfw: false, ageRating: 'PG', episodeCount: 12, status: 'finished', startDate: '2012-09-10', subtype: 'TV' },
  relationships: { categories: { data: [] }, mediaRelationships: { data: [] } },
})), included: [], meta: { count: 4 } }
let server, browser

try {
  await build({ root, configFile: false, envDir: false, base: './', logLevel: 'error', build: { outDir: dist, emptyOutDir: true } })
  server = createServer(async (req, res) => {
    const path = resolve(dist, '.' + (req.url === '/' ? '/index.html' : req.url))
    if (!path.startsWith(dist + sep)) return res.writeHead(404).end()
    try {
      const body = await readFile(path)
      res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream' }).end(body)
    } catch { res.writeHead(404).end() }
  })
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', ok).once('error', fail))
  const origin = 'http://127.0.0.1:' + server.address().port
  const { chromium } = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')
  browser = await chromium.launch({ headless: true, executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE })
  for (const [mode, navigate] of [['duplicate', false], ['duplicate', true], ['undo', false], ['undo', true], ['editor', true]]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
    try {
      await context.addInitScript(() => { Math.random = () => .31 })
      await context.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin === origin) return route.continue()
        if (url.origin === 'https://kitsu.app' && url.pathname === '/api/edge/anime') return route.fulfill({ json: fixture })
        return route.abort()
      })
      const page = await context.newPage()
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(origin + '/#discover')
      const card = page.locator('.discover-card[data-anime-id]')
      const save = page.locator('[data-action="save-discovery"]')
      await card.waitFor()
      const first = await card.getAttribute('data-anime-id')
      const title = await card.locator('.anime-title').innerText()
      const undo = page.locator('[data-action="undo-discovery"]')
      if (mode !== 'duplicate') {
        await save.click()
        await undo.waitFor()
      }
      if (mode === 'editor') {
        await page.locator('.main-nav [href="#library"]').click()
        await page.locator('[data-action="edit"][data-id="' + first + '"]').click()
        await page.locator('#entry-form [name="note"]').fill('My competing edit')
      }
      // A separate IndexedDB connection represents another tab which has committed
      // a watchlist entry or changed our saved row before its notification arrives.
      const other = await page.evaluate(async ({ first, title, mode }) => {
        let entry = { anime_id: first, status: 'watching', rating: 8, note: 'Other tab note', watched_episodes: 2,
          anime: { id: first, title, genre: 'Seriál', episodes: 12, description: 'A synthetic story.', poster: null, accent: '#586f75' },
          entry_instance: crypto.randomUUID(), entry_revision: crypto.randomUUID() }
        const db = await new Promise((ok, fail) => { const r = indexedDB.open('anibest:demo:v2', 1); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error) })
        await new Promise((ok, fail) => {
          const tx = db.transaction('library', 'readwrite')
          const store = tx.objectStore('library')
          if (mode !== 'duplicate') {
            const read = store.get('entries')
            read.onsuccess = () => {
              const found = read.result.find(row => row.anime_id === first)
              if (!found) { tx.abort(); return }
              entry = { ...found, note: 'Other tab note', entry_revision: crypto.randomUUID() }
              store.put([entry], 'entries')
            }
          } else store.put([entry], 'entries')
          tx.oncomplete = ok; tx.onabort = () => fail(tx.error ?? new Error('Missing saved fixture'))
        })
        db.close()
        return entry
      }, { first, title, mode })
      if (mode === 'editor') {
        // Submit and close while the conflicting write is still being processed.
        // The adopted snapshot must update Library, even though its editor no longer exists.
        await page.evaluate(async () => {
          const db = await new Promise((ok, fail) => { const r = indexedDB.open('anibest:demo:v2', 1); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error) })
          await new Promise(ok => {
            const tx = db.transaction('library', 'readwrite'), store = tx.objectStore('library'), until = performance.now() + 300
            let firstRead = true
            const keep = () => { const read = store.get('entries'); read.onsuccess = () => { if (firstRead) { firstRead = false; ok() } if (performance.now() < until) keep() } }
            tx.oncomplete = () => db.close(); keep()
          })
          document.querySelector('#entry-form').requestSubmit()
          document.querySelector('#editor').close()
        })
        await page.locator('[data-library-entry="' + first + '"] .library-note').filter({ hasText: 'Other tab note' }).waitFor()
      } else if (navigate) {
        await page.evaluate(action => { document.querySelector('[data-action="' + action + '"]').click(); location.hash = '#library' }, mode === 'undo' ? 'undo-discovery' : 'save-discovery')
        await page.locator('[data-library-entry="' + first + '"] .library-note').filter({ hasText: 'Other tab note' }).waitFor()
      } else {
        await (mode === 'undo' ? undo : save).click()
        await page.waitForFunction(({ id, message }) => document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId !== id &&
          document.querySelector('#feedback')?.textContent.includes(message), { id: first, message: mode === 'undo' ? 'Nothing was removed' : 'already in your watchlist' })
        assert.equal(await undo.count(), 0, 'duplicate or rejected undo leaves no new undo')
        const second = await card.getAttribute('data-anime-id')
        await page.locator('[data-action="skip"]').click()
        await page.waitForFunction(id => document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId !== id, second)
      }
      // A late notification must not alter or duplicate the authoritative entry.
      const snapshot = await page.evaluate(async () => {
        const channel = new BroadcastChannel('anibest:demo:v2:changed')
        channel.postMessage('changed'); channel.close()
        const db = await new Promise((ok, fail) => { const r = indexedDB.open('anibest:demo:v2', 1); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error) })
        const rows = await new Promise((ok, fail) => { const r = db.transaction('library').objectStore('library').get('entries'); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error) })
        db.close(); return rows
      })
      assert.deepEqual(snapshot, [other], 'rejected attempt leaves other tab’s note, rating, progress and row identity intact')
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  }
  console.log('PASS: late cross-tab duplicate Save, conflicting Undo and closing the editor reconcile Discover and Library; other tab’s entry is untouched.')
} finally {
  await browser?.close()
  await new Promise(ok => server ? server.close(ok) : ok())
  const actual = await realpath(dist)
  if (dirname(actual) === parent && basename(actual).startsWith('anibest-duplicate-')) await rm(actual, { recursive: true, force: true })
}
