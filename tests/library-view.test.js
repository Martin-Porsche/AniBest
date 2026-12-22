import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { continueRecords, readProgressRecency, recordProgressRecency } from '../src/library-state.js'

// Load the real view without Vite's styling side-effect import in Node.
const moduleUrl = new URL('../src/library-view.js', import.meta.url)
const source = (await readFile(moduleUrl, 'utf8'))
  .replace(/^import '\.\/library-view\.css'\r?\n/m, '')
  .replace(/from '(\.\/[^']+)'/g, (_, relative) => 'from ' + JSON.stringify(new URL(relative, moduleUrl).href))
const { renderLibrary } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const h = (template, ...values) => template.replace(/\$(\d+)/g, (_, n) => String(values[Number(n)] ?? ''))

function show(index, watched, episodes = 12) {
  const id = 'kitsu-' + index
  return { anime_id: id, watched_episodes: watched, status: 'watching',
    anime: { id, title: 'Title ' + index, episodes, genre: 'Fantasy' } }
}

function render(entries, filter = 'all', context = {}) {
  return renderLibrary({ entries, filter, byId: (_, anime) => anime, cover: () => '', safe, h, ...context })
}
const editIds = (html) => [...html.matchAll(/data-action="edit" data-id="(.*?)"/g)].map(([,id]) => id)

test('at-cap Watching rows do not crowd out three actionable Continue watching slots', () => {
  const entries = [show(1, 12), show(2, 0), show(3, 9999, null), show(4, 2), show(5, null), show(6, 8)]
  const html = render(entries)
  assert.ok(html.indexOf('library-filters') < html.indexOf('library-continue-title'))
  const quick = /class="library-section library-continue"[\s\S]*?<\/section>/.exec(html)?.[0]
  assert.deepEqual(editIds(quick), ['kitsu-2', 'kitsu-4', 'kitsu-5'])
  assert.deepEqual(editIds(html), ['kitsu-2', 'kitsu-4', 'kitsu-5', 'kitsu-1', 'kitsu-3', 'kitsu-6'])
  assert.ok(html.includes('data-action="filter" data-id="watching" aria-pressed="false"'))
  assert.deepEqual(editIds(render(entries, 'watching')), ['kitsu-1', 'kitsu-2', 'kitsu-3', 'kitsu-4', 'kitsu-5', 'kitsu-6'])
})

test('when Watching has no actionable episode there is no empty shortcut section', () => {
  const entries = [show(7, 12), show(8, 9999, null)]
  const html = render(entries)
  assert.doesNotMatch(html, /library-continue-title/)
  assert.deepEqual(editIds(html), ['kitsu-7', 'kitsu-8'])
})


test('true empty library starts in the catalog without zero-value status filters', () => {
  const html = render([])
  assert.match(html, /Which anime do you want to add/)
  assert.match(html, /id="library-first-add"/)
  assert.match(html, /href="#discover"/)
  assert.doesNotMatch(html, /library-filters/)
})

test('library search matches only locally saved titles without accents and retains the selected status', () => {
  const sample = [
    { ...show(1, 3), anime: { ...show(1, 3).anime, title: 'Šesté nebe' } },
    { ...show(2, 1), status: 'planned', anime: { ...show(2, 1).anime, title: 'Šesté nebe: Film' } },
  ]
  const html = render(sample, 'watching', { query: '  SESTE NEBE  ' })
  assert.deepEqual(editIds(html), ['kitsu-1'])
  assert.match(html, /data-id="watching" aria-pressed="true"/)
  assert.match(html, /id="library-search"/)
  assert.doesNotMatch(html, /library-continue-title/)
  assert.match(render(sample, 'watching', { query: 'a no-match title' }), /data-action="clear-library-search"/)
})

test('last episode is a separate manual action while unknown length has no fake cap', () => {
  const html = render([show(1, 12), show(2, 9999, null)], 'all', { continuingIds: ['kitsu-1'] })
  assert.match(html, /data-action="increment-progress" data-id="kitsu-1"[^>]+ disabled>/)
  assert.match(html, /data-action="complete-progress" data-id="kitsu-1">Mark completed/)
  assert.doesNotMatch(html, /data-action="complete-progress" data-id="kitsu-2"/)
  assert.doesNotMatch(html, /9,999 \/ 9,999|9 999 \/ 9 999/)
})

test('Continue keeps the active order through a cap, but next opening ranks by local progress recency', () => {
  const byId = new Map()
  const storage = {
    getItem: key => byId.get(key),
    setItem: (key, value) => byId.set(key, value),
  }
  const guest = [show(1, 12), show(2, 3), show(3, 4), show(4, 5)].map(entry => ({ entry, anime: entry.anime }))
  recordProgressRecency(storage, undefined, 'kitsu-4', 42)
  recordProgressRecency(storage, 'owner-fixture', 'kitsu-2', 42)
  assert.deepEqual(readProgressRecency(storage, undefined), { 'kitsu-4': 42 })
  assert.deepEqual(readProgressRecency(storage, 'owner-fixture'), { 'kitsu-2': 42 })
  assert.deepEqual(continueRecords(guest, readProgressRecency(storage), ['kitsu-1', 'kitsu-2', 'kitsu-3']).map(row=>row.anime.id), ['kitsu-1','kitsu-2','kitsu-3'])
  assert.deepEqual(continueRecords(guest, readProgressRecency(storage)).map(row=>row.anime.id), ['kitsu-4','kitsu-2','kitsu-3'])
})
