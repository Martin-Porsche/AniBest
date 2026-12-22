import assert from 'node:assert/strict'
import test from 'node:test'
import { makeGuestLibrary } from '../src/guest-library.js'

// A small fault-injectable storage fixture; browser tests validate native IndexedDB serialization.
function configuredDatabase() {
  let committed
  let nextFailure = false
  let queue = Promise.resolve()
  const db = {
    transaction(name, mode) {
      assert.equal(name, 'library')
      assert.equal(mode, 'readwrite')
      let request, aborted, pending
      const tx = {
        objectStore(object) {
          assert.equal(object, 'library')
          return {
            get(key) { assert.equal(key, 'entries'); return request = {} },
            put(value, key) { assert.equal(key, 'entries'); pending = structuredClone(value) },
          }
        },
        abort() { aborted = true },
      }
      queue = queue.then(() => {
        request.result = structuredClone(committed)
        request.onsuccess()
        if (aborted || nextFailure) {
          nextFailure = false
          tx.onabort()
        } else {
          if (pending !== undefined) committed = pending
          tx.oncomplete()
        }
      })
      return tx
    },
  }
  return {
    open(name, version) {
      assert.equal(name, 'anibest:demo:v2')
      assert.equal(version, 1)
      const request = { result: db }
      queueMicrotask(() => request.onsuccess())
      return request
    },
    failNext: () => { nextFailure = true },
    committed: () => structuredClone(committed),
  }
}

test('migrates once, preserves parallel disjoint writes, and never reimports an emptied library', async () => {
  const fixture = configuredDatabase()
  let imports = 0, announced = []
  const open = () => makeGuestLibrary({
    openDatabase: fixture.open,
    legacyEntries: () => { imports++; return [{ id: 'one', note: 'original' }, { id: 'two' }] },
    onChange: () => announced.push(fixture.committed()),
  })
  const a = open(), b = open()
  assert.equal((await a.read())[0].note, 'original')
  const note = (id, value) => (entries) => ({ next: entries.map(entry => entry.id === id ? { ...entry, note: value } : entry) })
  await Promise.all([a.mutate(() => true, note('one', 'A')), b.mutate(() => true, note('two', 'B'))])
  assert.deepEqual((await b.read()).map(entry => entry.note), ['A', 'B'])
  assert.deepEqual(announced.at(-1), fixture.committed())
  assert.equal(imports, 1)
  await b.mutate(() => true, () => ({ next: [] }))
  assert.deepEqual(await open().read(), [])
  assert.equal(imports, 1)
})

test('an aborted write emits no committed notification and leaves the last stored snapshot intact', async () => {
  const fixture = configuredDatabase()
  let announced = 0
  const guest = makeGuestLibrary({
    openDatabase: fixture.open,
    legacyEntries: () => [{ id: 'one' }],
    onChange: () => announced++,
  })
  await guest.read()
  fixture.failNext()
  await assert.rejects(guest.mutate(() => true, () => ({ next: [] })), { code: 'GUEST_STORE_UNAVAILABLE' })
  assert.equal(announced, 0)
  assert.deepEqual(await guest.read(), [{ id: 'one' }])
  await guest.mutate(() => false, () => assert.fail('obsolete account transaction should not run'))
  assert.equal(announced, 0)
})

test('migration failures are fail-closed and do not persist a misleading empty snapshot', async () => {
  const fixture = configuredDatabase()
  const guest = makeGuestLibrary({
    openDatabase: fixture.open,
    legacyEntries: () => { throw new Error('Legacy storage is blocked') },
  })
  await assert.rejects(guest.read(), { code: 'GUEST_STORE_UNAVAILABLE' })
  assert.equal(fixture.committed(), undefined)
  const unsupported = makeGuestLibrary({ openDatabase: () => { throw new Error('No IndexedDB') }, legacyEntries: () => [] })
  await assert.rejects(unsupported.mutate(() => true, () => assert.fail('no fallback write')), { code: 'GUEST_STORE_UNAVAILABLE' })
})
