import test from 'node:test'
import assert from 'node:assert/strict'
import { runEditorSearch } from '../src/editor-search.js'

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

test('changing the editor query ignores a late provider response, even if it ignores abort', async () => {
  const state = { version: 1, items: [], status: 'loading', controller: null }
  const filters = { genre: 'fantasy', age: 'PG' }
  const previous = deferred()
  let draws = 0
  let usedSignal
  const common = { state, filters, isPickerOpen: () => true, remember: (items) => items, render: () => { ++draws } }
  const old = runEditorSearch({ ...common, query: 'Slow title', version: 1, load: (_, { signal }) => {
    usedSignal = signal
    return previous.promise
  } })
  state.controller.abort()
  ++state.version
  const next = runEditorSearch({ ...common, query: 'Latest title', version: 2, load: async () => ['latest'] })
  await next
  assert.equal(usedSignal.aborted, true)
  previous.resolve(['obsolete'])
  await old
  assert.deepEqual(state.items, ['latest'])
  assert.equal(state.status, 'ready')
  assert.equal(draws, 1)
})

test('retry uses the identical title and filters and replaces the error with provider results', async () => {
  const state = { version: 1, items: [], status: 'loading', controller: null }
  const filters = { genre: 'fantasy', age: 'PG' }
  const calls = []
  let draws = 0
  const common = {
    state, filters, query: 'Naruto', isPickerOpen: () => true, remember: (items) => items, render: () => { ++draws },
    load: async (query, options) => {
      calls.push([query, options.filters])
      if (calls.length < 2) throw new Error('test outage')
      return ['Naruto provider result']
    },
  }
  await runEditorSearch({ ...common, version: 1 })
  assert.equal(state.status, 'error')
  assert.deepEqual(state.items, [])
  ++state.version
  await runEditorSearch({ ...common, version: 2 })
  assert.equal(state.status, 'ready')
  assert.deepEqual(state.items, ['Naruto provider result'])
  assert.deepEqual(calls, [['Naruto', filters], ['Naruto', filters]])
  assert.equal(draws, 2)
})
