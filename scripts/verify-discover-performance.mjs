// Run with Playwright available and two local previews: node scripts/verify-discover-performance.mjs [baseline] [candidate] [runs]
// Optional: ANIBEST_PLAYWRIGHT_MODULE (package or module URL), ANIBEST_BROWSER_EXECUTABLE, ANIBEST_REQUIRE_LOADING_GEOMETRY=1.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const [, , baseline = 'http://127.0.0.1:5233/', candidate = 'http://127.0.0.1:5234/', roundsArg = '3'] = process.argv
const rounds = Number(roundsArg)
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 10, 'choose 1–10 isolated runs')
const { chromium } = await import(process.env.ANIBEST_PLAYWRIGHT_MODULE ?? 'playwright')
const laneMs = { popular: 650, recent: 1450 }
const themeByCategories = {
  '': 'all', isekai: 'isekai', 'romance,comedy': 'romantic-comedy', 'school-life': 'school-life',
  supernatural: 'supernatural', mecha: 'mecha',
}
const groups = Object.values(themeByCategories)
const categories = Object.keys(themeByCategories).flatMap(key => key.split(',')).filter(Boolean)
const categoryResources = [...new Set(categories)].map(slug => ({
  type: 'categories', id: slug, attributes: { slug, title: slug },
}))
const catalogOrigin = 'https://kitsu.app'
const privateFixtureNote = 'SYNTHETIC PRIVATE WATCHLIST NOTE MUST NOT LEAVE THE BROWSER'
const catalogPath = '/api/edge/anime'
const maxFixtureDelay = laneMs.recent
const localUrl = (value) => {
  const url = new URL(value)
  assert.ok(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  assert.ok(!url.username && !url.password && !url.search)
  url.hash = 'discover'
  return url
}
const roundMs = v => Math.round(v * 10) / 10
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return roundMs(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixturePage(theme, categoryList, lane, age, offset) {
  const tags = theme === 'romantic-comedy' && lane === 'popular' ? ['romance'] : categoryList ? categoryList.split(',') : ['isekai']
  const start = 810000 + 1000 * groups.indexOf(theme) + (lane === 'recent' ? 100 : 0) + offset
  const anime = (index, extra) => {
    const id = String(start + index)
    const title = theme + ' fixture ' + lane + ' ' + index
    return {
      type: 'anime', id,
      attributes: { canonicalTitle: title, titles: { en: title }, ageRating: age, nsfw: false,
        episodeCount: 12, status: 'finished', startDate: '2021-01-02', subtype: 'TV',
        slug: 'fixture-' + id, synopsis: 'An isolated testing title.', ...extra },
      relationships: { categories: { data: tags.map(tag => ({ id: tag, type: 'categories' })) }, mediaRelationships: { data: [] } },
    }
  }
  return { data: [anime(1), anime(2), anime(3, { nsfw: true }), anime(4, { ageRating: 'R18' })], included: categoryResources, meta: { count: 4 } }
}

function inspectDiscover({ note, savedFastLane }) {
  Math.random = () => 0.5
  localStorage.setItem('anibest:guest-locale:v1', 'en')
  const entries = [{
    anime_id: 'kitsu-999899',
    anime: { id: 'kitsu-999899', title: 'Private fixture title', genre: 'Fantasy', episodes: 12 },
    status: 'completed', rating: 10, note,
  }]
  if (savedFastLane) {
    for (const id of ['kitsu-810001', 'kitsu-810002']) {
      entries.push({ anime_id: id, anime: { id, title: 'Saved fixture ' + id, genre: 'Fantasy', episodes: 12 },
        status: 'completed', rating: 10, note: '' })
    }
  }
  localStorage.setItem('anibest:demo:v1', JSON.stringify(entries))
  const recent = []
  window.discoverBench = { recent }
  let previous = ''
  new MutationObserver(() => {
    const theme = document.querySelector('[data-action="discover-genre"][aria-pressed="true"]')?.dataset.id
    if (!theme) return
    const card = document.querySelector('.discover-card[data-anime-id]')
    const skeleton = document.querySelector('.discover-card-loading')
    const action = document.querySelector('.discover-actions button')
    const dock = document.querySelector('.main-nav')
    const next = Boolean(document.querySelector('[data-action="catalog-next"]:not([aria-disabled="true"]):not(:disabled)'))
    const id = card?.dataset.animeId
    const title = card?.querySelector('h2')?.textContent
    const key = [theme, id, Boolean(skeleton), next].join('/')
    if (key === previous) return
    previous = key
    recent.push({ theme, id, title, next, loading: Boolean(skeleton), t: performance.now(), cardH: (card ?? skeleton)?.getBoundingClientRect().height,
      actionY: action ? action.getBoundingClientRect().y + scrollY : null,
      actionBottom: action?.getBoundingClientRect().bottom, dockY: dock?.getBoundingClientRect().top,
      actionDisabled: action?.disabled,
    })
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'data-anime-id'] })
}

async function measure(browser, target, requireGeometry, savedFastLane = false) {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, serviceWorkers: 'block' })
  const requests = []
  const privacyViolations = []
  const handlerStarted = performance.now()
  const pending = new Set()
  let page
  try {
    await context.addInitScript(inspectDiscover, { note: privateFixtureNote, savedFastLane })
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === target.origin) return route.continue()
      // Do not contact any provider. Only the exact public read is fulfilled with synthetic data.
      if (url.origin !== catalogOrigin || url.pathname !== catalogPath) return route.abort()
      const authorization = await request.headerValue('authorization')
      const who = request.url() + (request.postData() ?? '')
      if (request.method() !== 'GET' || authorization || who.includes('999899') || decodeURIComponent(who).includes(privateFixtureNote)) {
        privacyViolations.push('Non-public catalog request')
        return route.abort()
      }
      const kind = url.searchParams.get('filter[categories]') ?? ''
      assert.ok(Object.hasOwn(themeByCategories, kind), 'fixture knows the requested theme')
      const theme = themeByCategories[kind]
      const lane = url.searchParams.get('sort') === '-startDate' ? 'recent' : 'popular'
      const ages = url.searchParams.get('filter[ageRating]')
      const selectedAge = ['G', 'PG', 'R'].includes(ages) ? ages : 'PG'
      const offset = Number(url.searchParams.get('page[offset]') ?? 0)
      const delay = theme === 'school-life' ? 1500 : laneMs[lane]
      const record = { theme, lane, offset, t: roundMs(performance.now() - handlerStarted), waitMs: delay, sent: false }
      requests.push(record)
      const settle = (async () => {
        await sleep(delay)
        try {
          await route.fulfill({ json: fixturePage(theme, kind, lane, selectedAge, offset), headers: { 'Access-Control-Allow-Origin': '*' } })
          record.sent = true
        } catch { /* The owning filter can legitimately cancel a request. */ }
      })()
      pending.add(settle)
      await settle.finally(() => pending.delete(settle))
    })
    page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    const aborted = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('requestfailed', request => {
      const url = new URL(request.url())
      if (url.origin === catalogOrigin && url.pathname === catalogPath) {
        aborted.push([themeByCategories[url.searchParams.get('filter[categories]') ?? ''], request.failure()?.errorText])
      }
    })
    const marks = () => page.evaluate(() => window.discoverBench.recent.slice())
    const pick = theme => page.locator('[data-action="discover-genre"][data-id=' + JSON.stringify(theme) + ']')
    const data = {}
    async function waitForCard(theme, since, label) {
      try {
        await page.waitForFunction(({ theme, since }) =>
          window.discoverBench.recent.some(entry => entry.theme === theme && entry.id && entry.t >= since), { theme, since })
      } catch (error) {
        const feedback = await page.locator('#catalog-feedback').textContent({ timeout: 500 }).catch(() => '')
        throw new Error(target.origin + ' never rendered ' + label + ': ' + JSON.stringify({
          theme, last: (await marks()).slice(-5), feedback,
          requests: requests.slice(-6).map(r => [r.theme, r.lane, r.offset, r.sent]), aborted, errors,
        }), { cause: error })
      }
      const samples = (await marks()).filter(entry => entry.t >= since && entry.theme === theme)
      const landed = samples.find(entry => entry.id)
      assert.ok(landed.title?.startsWith(theme + ' fixture '), 'only render a title belonging to the chosen theme')
      assert.doesNotMatch(landed.title, / [34]$/, 'blocked by age and content filters')
      assert.ok(landed.dockY >= landed.actionBottom, 'loaded actions stay above the phone dock')
      const placeholder = samples.find(entry => entry.loading)
      if (placeholder) {
        assert.equal(placeholder.actionDisabled, true, 'disabled skeleton controls')
        assert.ok(Math.abs(placeholder.cardH - landed.cardH) < 1, 'placeholder and eligible card have same height')
        assert.ok(Math.abs(placeholder.actionY - landed.actionY) < 1, 'actions do not move on load')
      } else if (requireGeometry && ['first', 'unvisitedTheme', 'unvisitedAlternate', 'race'].includes(label)) {
        // A cache hit or already warm provider request legitimately needs no placeholder.
        assert.ok(landed.t - since < 150, 'a visible wait uses stable loading geometry')
      }
      data[label] = { ms: roundMs(landed.t - since), theme, firstId: landed.id,
        placeholder: Boolean(placeholder), cardH: landed.cardH, actionY: landed.actionY,
        dockClearance: roundMs(landed.dockY - landed.actionBottom) }
      return landed
    }
    await page.goto(String(target))
    if (savedFastLane) {
      const firstUnsaved = await waitForCard('all', 0, 'savedFastLane')
      assert.match(firstUnsaved.title, /fixture recent/, "find the first unsaved title even if all fast-lane titles are already saved")
      assert.ok(!(await marks()).some(entry => entry.next), 'never prompt for another batch before trying the deferred lane')
      assert.deepEqual(errors, [], 'no browser exceptions')
      assert.deepEqual(privacyViolations, [])
      return { data, aborted, requests: requests.map(r => [r.theme, r.lane, r.offset, r.waitMs, r.sent]) }
    }
    const initial = await waitForCard('all', 0, 'first')
    // Exclude the supplementary lane from time-to-first, but verify it never replaces the visible card.
    await page.waitForTimeout(Math.max(100, maxFixtureDelay + 400 - initial.t))
    assert.ok((await marks()).filter(m => m.theme === 'all' && m.id).every(m => m.id === initial.id))
    async function switchTo(theme, label, settle = false) {
      const since = await page.evaluate(() => performance.now())
      const callsBefore = requests.length
      await pick(theme).click()
      const landed = await waitForCard(theme, since, label)
      assert.equal(await pick(theme).getAttribute('aria-pressed'), 'true')
      data[label].startedCatalogReads = requests.slice(callsBefore).filter(r => r.theme === theme).length
      if (settle) {
        const remaining = Math.max(50, maxFixtureDelay + 150 - (landed.t - since))
        await page.waitForTimeout(remaining)
        assert.ok((await marks()).filter(m => m.t >= since && m.theme === theme && m.id).every(m => m.id === landed.id),
          'late supplementary feed does not replace a card the user can already see')
      }
    }
    await switchTo('isekai', 'unvisitedTheme', true)
    await switchTo('mecha', 'unvisitedAlternate', true)
    await switchTo('isekai', 'repeatedTheme')
    await switchTo('mecha', 'backAndForth')
    await switchTo('all', 'returnToInitial')
    if (requireGeometry) {
      for (const step of ['repeatedTheme', 'backAndForth', 'returnToInitial']) {
        assert.equal(data[step].startedCatalogReads, 0, 'return to an already visited exact selection does not wait on a new Kitsu call')
      }
    }
    const startingRace = await page.evaluate(() => performance.now())
    await pick('school-life').click()
    await page.waitForTimeout(75)
    const lastClick = await page.evaluate(() => performance.now())
    await pick('supernatural').click()
    await waitForCard('supernatural', lastClick, 'race')
    await page.waitForTimeout(1600)
    const raceSamples = (await marks()).filter(entry => entry.id && entry.t >= startingRace)
    assert.ok(raceSamples.filter(entry => entry.theme === 'supernatural').every(entry => entry.title?.startsWith('supernatural fixture ')),
      'obsolete response never appears under the current selection')
    assert.ok(!raceSamples.some(entry => entry.t >= lastClick && entry.theme === 'school-life'), 'obsolete slow theme never appears after switch')
    assert.equal(await pick('supernatural').getAttribute('aria-pressed'), 'true')
    await switchTo('romantic-comedy', 'noEligibleFastLane')
    assert.match((await marks()).at(-1).title, /fixture recent/, 'the slow lane remains available when the fast lane has no eligible title')
    assert.deepEqual(errors, [], 'no browser exceptions')
    assert.deepEqual(privacyViolations, [])
    return { data, aborted, requests: requests.map(r => [r.theme, r.lane, r.offset, r.waitMs, r.sent]) }
  } finally {
    await context.close()
    await Promise.allSettled([...pending])
  }
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.ANIBEST_BROWSER_EXECUTABLE,
  args: ['--disable-background-networking'] })
try {
  const results = { baseline: [], candidate: [] }
  for (let i = 0; i < rounds; ++i) {
    results.baseline.push(await measure(browser, localUrl(baseline), false))
    results.candidate.push(await measure(browser, localUrl(candidate), process.env.ANIBEST_REQUIRE_LOADING_GEOMETRY === '1'))
  }
  const medians = Object.fromEntries(Object.entries(results).map(([label, measured]) => [label,
    Object.fromEntries(Object.keys(measured[0].data).map(step => [step, median(measured.map(run => run.data[step].ms))]))]))
  const savedFastLane = {
    baseline: await measure(browser, localUrl(baseline), false, true),
    candidate: await measure(browser, localUrl(candidate), process.env.ANIBEST_REQUIRE_LOADING_GEOMETRY === '1', true),
  }
  console.log(JSON.stringify({ fixture: { laneMs, viewport: '320x568', rounds }, medians, results, savedFastLane }, null, 2))
} finally { await browser.close() }
