import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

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

function render(entries, filter = 'all') {
  return renderLibrary({ entries, filter, byId: (_, anime) => anime, cover: () => '', safe, h })
}
const editIds = (html) => [...html.matchAll(/data-action="edit" data-id="(.*?)"/g)].map(([,id]) => id)

test('at-cap Watching rows do not crowd out three actionable Continue watching slots', () => {
  const entries = [show(1, 12), show(2, 0), show(3, 9999, null), show(4, 2), show(5, null), show(6, 8)]
  const html = render(entries)
  assert.ok(html.indexOf('library-continue-title') < html.indexOf('library-filters'))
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
