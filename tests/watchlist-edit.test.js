import assert from 'node:assert/strict'
import test from 'node:test'
import { planEntryEdit, storedEntry } from '../src/watchlist-edit.js'

const a = '00000000-0000-4000-8000-000000000001'
const b = '00000000-0000-4000-8000-000000000002'
const base = Object.freeze({ anime_id: 'kitsu-600100', status: 'watching', note: '', rating: null,
  watched_episodes: 3, entry_instance: a, anime: { id: 'kitsu-600100', title: 'Šesté nebe', episodes: 12 } })

test('merge unrelated note/rating/progress/status, retaining the current snapshot and order-independent semantics', () => {
  const latest = { ...base, note: 'Doporučit Janě.', watched_episodes: 4, status: 'completed' }
  const plan = planEntryEdit(base, { ...base, rating: 9 }, latest)
  assert.deepEqual(plan.patch, { rating: 9 })
  assert.deepEqual(plan.entry, { ...latest, rating: 9 })
  assert.equal(plan.entry.anime, latest.anime)
  assert.deepEqual(planEntryEdit(base, {...base, note: latest.note}, latest).patch, {})
})

test('explicit blank clears note only, and zero progress differs from null', () => {
  const start = {...base, note: 'Remove this', watched_episodes: null}
  const out = planEntryEdit(start, {...start, note: '', watched_episodes: 0}, {...start, rating: 10})
  assert.deepEqual(out.patch, {note:'', watched_episodes: 0})
  assert.equal(out.entry.rating, 10)
})

test('a same-field clash preserves both values and requires renewed confirmation after a third edit', () => {
  const draft = { ...base, note: 'Můj text' }
  const current = { ...base, note: 'Jiný text', rating: 9 }
  const { conflicts } = planEntryEdit(base, draft, current)
  assert.deepEqual(conflicts, [{field:'note', mine:'Můj text', saved:'Jiný text'}])
  const chooseMine = { note: { ...conflicts[0], use:'mine' } }
  assert.deepEqual(planEntryEdit(base, draft, current, chooseMine).patch, {note:'Můj text'})
  assert.deepEqual(planEntryEdit(base, draft, current, {note:{...conflicts[0],use:'saved'}}).patch, {})
  assert.equal(planEntryEdit(base, draft, {...current,note:'Třetí text'}, chooseMine).state, 'conflict')
  assert.equal(planEntryEdit(base, {...draft,note:'Nový rozepsaný text'}, current, chooseMine).state, 'conflict')
})

test('deleted or re-added entries stop old edits; stamps survive defensive normalization', () => {
  assert.equal(planEntryEdit(base, {...base,rating:9}, null).state, 'deleted')
  assert.equal(planEntryEdit(base, {...base,rating:9}, {...base,entry_instance:b}).state, 'replaced')
  assert.deepEqual(storedEntry({...base,entry_revision:b}).entry_revision,b)
  assert.equal(storedEntry({...base,entry_revision:'invalid'}).entry_revision, undefined)
})
