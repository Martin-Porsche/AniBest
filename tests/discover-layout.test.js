import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setLocale } from '../src/i18n.js'

const dataModule = (source) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
const sourceFor = async (relative, overrides = {}) => {
  const url = new URL(relative, import.meta.url)
  return (await readFile(url, 'utf8'))
    .replace(/^import '\.\/[^']+\.css'\r?\n/gm, '')
    .replace(/from '(\.\/[^']+)'/g, (_, reference) =>
      'from ' + JSON.stringify(overrides[reference] ?? new URL(reference, url).href))
}
const filtersModule = dataModule(await sourceFor('../src/catalog-filters.js'))
const { renderDiscover } = await import(dataModule(await sourceFor('../src/discover-view.js', { './catalog-filters.js': filtersModule })))

const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const h = (template, ...values) => template.replace(/\$(\d+)/g, (_, n) => String(values[Number(n)] ?? ''))
const short = { id: 'kitsu-1', title: 'A short title', genre: 'Fantasy', episodes: 12, description: 'One line.' }
const long = {
  id: 'kitsu-2', title: 'A very long title with a complete final subtitle & credits — '.repeat(5) + 'The Ending',
  description: 'An exceptionally long catalog description. '.repeat(18) + 'This is the final sentence.',
  ageRating: 'PG', episodes: 24, genre: 'Fantasy',
}

function render(overrides = {}) {
  return renderDiscover({
    available: [short], loading: false, remoteReady: true, isSignedIn: false, skippedCount: 0,
    catalogStatus: 'ready', useDemo: false, hasMore: true, pendingAction: null, poster: () => '',
    safe, h, filters: { genre: 'all', age: 'all', sort: 'recommended' }, filtersOpen: false, ...overrides,
  })
}

const stageHooks = (html) =>
  [...html.matchAll(/class="(discover-(?:stage|card|art|content|meta-text|description|actions)|anime-title)(?: [^"]*)?"/g)]
    .map(([, name]) => name)

test('short, long, missing-synopsis, and poster cards keep the same swipe-stage structure', (t) => {
  setLocale('en')
  t.after(() => setLocale('en'))
  const targets = [
    render(),
    render({ available: [long], poster: () => '<img src="local-poster.jpg" alt="">' }),
    render({ available: [{ ...short, description: '', genre: '', episodes: null }] }),
  ]
  const base = stageHooks(targets[0])
  assert.deepEqual(base, [
    'discover-stage', 'discover-card', 'discover-art', 'discover-content', 'discover-meta-text',
    'anime-title', 'discover-description', 'discover-actions',
  ])
  for (const html of targets) {
    assert.deepEqual(stageHooks(html), base)
    assert.match(html, /aria-labelledby="discover-title"/)
    assert.match(html, /<h2 class="anime-title" id="discover-title" tabindex="-1">/)
  }
  assert.match(targets[1], /has-catalog-poster/)
  assert.match(targets[1], /Kitsu: PG/)
  assert.match(targets[2], /No description available\./)
})

test('expanding details exposes the complete escaped title and synopsis below the action row', (t) => {
  setLocale('en')
  t.after(() => setLocale('en'))
  const html = render({ available: [long] })
  const details = /<details class="catalog-synopsis">[\s\S]*?<\/details>/.exec(html)?.[0]
  assert.ok(details, 'a native disclosure is available')
  assert.match(details, /<summary>Anime details<\/summary>/)
  assert.ok(details.includes('<strong>' + safe(long.title) + '</strong>'))
  assert.ok(details.includes('<p>' + safe(long.description) + '</p>'))
  assert.ok(html.indexOf('data-action="save-discovery"') < html.indexOf('<details class="catalog-synopsis">'))
  assert.match(html, /data-action="skip" data-id="kitsu-2"/)
  assert.match(html, /data-action="save-discovery" data-id="kitsu-2"/)
})

test('loading more preserves stage and action hooks without offering a fake swipe target', (t) => {
  setLocale('en')
  t.after(() => setLocale('en'))
  const loadingMore = render({ available: [], catalogStatus: 'loading', loadingNext: true, lastAction: { action: 'skip', anime: short } })
  assert.deepEqual(stageHooks(loadingMore), stageHooks(render()))
  assert.match(loadingMore, /class="discover-stage" aria-hidden="true"/)
  assert.equal((loadingMore.match(/<button[^>]*type="button" disabled/g) ?? []).length, 2)
  assert.doesNotMatch(loadingMore, /data-anime-id=|data-action="(?:skip|save-discovery)"/)
  assert.match(loadingMore, /class="discover-description">Loading more titles\./)
  assert.doesNotMatch(loadingMore, /role="status"/)
  assert.equal((loadingMore.match(/data-action="undo-discovery"/g) ?? []).length, 1)
  assert.match(loadingMore, /Skipped “A short title”/)
  const noResults = render({ available: [], hasMore: false, catalogStatus: 'ready', loadingNext: false })
  assert.doesNotMatch(noResults, /discover-card-loading/)
  assert.match(noResults, /No more anime to discover/)
})

test('Czech and English keep the same action hooks and a localized fallback description', (t) => {
  t.after(() => setLocale('en'))
  const inputs = { available: [{ ...short, description: '' }], lastAction: { action: 'save', anime: short } }
  setLocale('en')
  const en = render(inputs)
  setLocale('cs')
  const cs = render(inputs)
  assert.deepEqual(stageHooks(cs), stageHooks(en))
  assert.equal((cs.match(/data-action="undo-discovery"/g) ?? []).length, 1)
  assert.match(cs, /Podrobnosti o anime/)
  assert.match(cs, /Popis nen\u00ed k dispozici\./)
  assert.match(cs, /Uloženo „A short title“/)
  assert.match(en, /Saved “A short title”/)
})

test('Discover decisions describe the current title, but loading buttons have no stale title reference', (t) => {
  setLocale('en')
  t.after(() => setLocale('en'))
  for (const anime of [short, long]) {
    const html = render({ available: [anime] })
    const [, titleId, titleText] = /<h2[^>]* id="([^"]+)"[^>]*>([^<]*)<\/h2>/.exec(html) ?? []
    assert.ok(titleId, 'the current card has a title target')
    assert.equal(titleText, safe(anime.title))
    for (const action of ['skip', 'save-discovery']) {
      const button = new RegExp('<button[^>]* data-action="' + action + '"[^>]*>').exec(html)?.[0]
      assert.ok(button, action + ' is present')
      assert.doesNotMatch(button, /\bdisabled\b/)
      assert.match(button, new RegExp('data-id="' + anime.id + '"'))
      const describedBy = /aria-describedby="([^"]*)"/.exec(button)?.[1].split(/\s+/) ?? []
      assert.ok(describedBy.includes(titleId), action + ' refers to this card title')
    }
  }

  const held = render({ available: [], catalogStatus: 'loading', loadingNext: true })
  const heldActions = /<div class="discover-actions">([\s\S]*?)<\/div>/.exec(held)?.[1]
  assert.ok(heldActions, 'the action row is reserved during loading')
  const buttons = [...heldActions.matchAll(/<button[^>]*>/g)].map(([button]) => button)
  assert.equal(buttons.length, 2)
  for (const button of buttons) {
    assert.match(button, /\bdisabled\b/)
    assert.doesNotMatch(button, /aria-describedby=/)
  }
  assert.doesNotMatch(held, /id="discover-title"/)
})

test('the only swipe feedback describes the exact latest Undo target, never the current card or a prior result', (t) => {
  setLocale('en')
  t.after(() => setLocale('en'))
  const saved = render({ lastAction: { action: 'save', anime: short } })
  const skipped = render({ available: [short], lastAction: { action: 'skip', anime: long } })
  assert.match(saved, /Saved “A short title”/)
  assert.doesNotMatch(skipped, /Saved “A short title”/)
  assert.ok(skipped.includes('Skipped “' + safe(long.title) + '”'))
  assert.match(skipped, /data-action="undo-discovery" aria-describedby="discover-last-action">Undo/)
  assert.equal((skipped.match(/id="discover-last-action"/g) ?? []).length, 1)
  assert.doesNotMatch(render(), /discover-last-action|data-action="undo-discovery"/)
})


test('the bonus card has one dismiss action and cannot impersonate the underlying real title', (t) => {
  setLocale('en')
  t.after(() => setLocale('en'))
  const html = render({ cameoArtwork: '/fixture-cameo.jpg', lastAction: { action: 'skip', anime: long } })
  assert.deepEqual(stageHooks(html), stageHooks(render()))
  assert.match(html, /data-discovery-cameo aria-labelledby="discover-title"/)
  assert.match(html, /<h2[^>]*>Charlie Kirk<\/h2>/)
  assert.match(html, /src="\/fixture-cameo.jpg"/)
  assert.equal((html.match(/data-action="dismiss-discovery-cameo"/g) ?? []).length, 1)
  assert.doesNotMatch(html, /data-anime-id=|data-action="(?:skip|save-discovery)"/)
  assert.match(html, /data-action="undo-discovery"/)
  assert.doesNotMatch(render({ cameoArtwork: '/fixture-cameo.jpg', available: [], catalogStatus: 'loading' }), /data-discovery-cameo/)
  assert.doesNotMatch(render({ cameoArtwork: '/fixture-cameo.jpg', available: [], hasMore: false }), /data-discovery-cameo/)
})