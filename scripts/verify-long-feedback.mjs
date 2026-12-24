import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { build } from 'vite'
import { once } from 'node:events'
const { chromium } = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')

// Isolated Vite build + real guest library editor; no account or external requests.
const root = fileURLToPath(new URL('../', import.meta.url))
const parent = await realpath(tmpdir())
const dir = await mkdtemp(path.join(parent, 'anibest-long-feedback-'))
await build({ root, configFile: false, envDir: false, base: './', logLevel: 'error', build: { outDir: dir, emptyOutDir: true } })
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' }
const server = createServer(async (req, res) => {
  const relative = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/+/, '') || 'index.html'
  const file = path.resolve(dir, relative)
  if (file !== dir && !file.startsWith(dir + path.sep)) return res.writeHead(403).end()
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch { res.writeHead(404).end() }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const title = 'ExtremelyLongUnbrokenRomanizedTitle'.repeat(6).slice(0,160)
const genre = 'SomeUnbrokenCatalogGenre'.repeat(6).slice(0,100)
const id = 'kitsu-720001'
const fixture = { anime_id: id, anime: { id, title, genre, episodes: 12 }, status: 'watching', watched_episodes: 3, rating: 8, note: '' }
const browser = await chromium.launch({ executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE })
try {
  for (const locale of ['cs', 'en']) for (const scale of [100, 200]) {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 }, serviceWorkers:'block' })
    try {
      await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
      await context.addInitScript(({ locale, fixture }) => {
        localStorage.setItem('anibest:demo:v1', JSON.stringify([fixture]))
        localStorage.setItem('anibest:guest-locale:v1', locale)
      }, {locale, fixture})
      const page = await context.newPage()
      await page.goto(origin + '/#library')
      await page.locator('[data-action=edit]').first().waitFor()
      if (scale === 200) {
        const cdp = await context.newCDPSession(page)
        await cdp.send('Page.enable')
        await cdp.send('Page.setFontSizes', {fontSizes: {standard:32,fixed:26}})
        await page.addStyleTag({content:'* {line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important} p{margin-bottom:2em!important}'})
      }
      await page.evaluate(() => document.fonts.ready)
      await page.locator('.library-filters [data-id=watching]').focus()
      await page.keyboard.press('Enter')
      await page.locator('[data-action=edit]').first().focus()
      await page.keyboard.press('Enter')
      const meta = await page.locator('#editor[open] .editor-selected .editor-meta').evaluate(e => ({
        text: e.textContent, width: e.clientWidth, scroll: e.scrollWidth,
        dialogWidth: e.closest('dialog').clientWidth, dialogScroll: e.closest('dialog').scrollWidth
      }))
      assert(meta.text.includes(genre), 'editor metadata must retain full genre')
      assert(meta.scroll <= meta.width + 1, JSON.stringify(meta))
      assert(meta.dialogScroll <= meta.dialogWidth + 1, JSON.stringify(meta))
      await page.locator('#editor select[name=status]').selectOption('planned')
      await page.locator('#editor [type=submit]').click()
      await page.locator('.library-show-saved').waitFor()
      const m = await page.locator('#feedback').evaluate(e => ({
        text:e.textContent, documentWidth:document.documentElement.clientWidth, documentScroll: document.documentElement.scrollWidth,
        feedbackWidth:e.clientWidth, feedbackScroll:e.scrollWidth, font:getComputedStyle(document.documentElement).fontSize
      }))
      assert.equal(m.font, scale===200?'32px':'16px')
      assert(m.text.includes(title), 'status feedback must retain full title')
      assert(m.documentScroll <= m.documentWidth+1, JSON.stringify(m))
      assert(m.feedbackScroll <= m.feedbackWidth+1, JSON.stringify(m))
      const feedbackAction = page.locator('.library-show-saved')
      assert(await feedbackAction.isVisible(), 'status feedback CTA still available')
      await feedbackAction.focus()
      await page.keyboard.press('Enter')
      assert(await page.locator(`[data-library-entry="${id}"]`).isVisible(), 'saved title reachable after feedback')
      console.log(locale, scale, 'PASS', m.feedbackWidth, m.feedbackScroll, m.documentWidth, m.documentScroll)
    } finally { await context.close() }
  }
} finally {
  await browser.close(); await new Promise(ok => server.close(ok))
  const actual = await realpath(dir)
  if (path.dirname(actual) === parent && path.basename(actual).startsWith('anibest-long-feedback-')) await rm(actual, { recursive: true, force: true })
}
