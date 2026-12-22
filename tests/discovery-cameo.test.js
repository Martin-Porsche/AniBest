import assert from 'node:assert/strict'
import test from 'node:test'
import { createDiscoveryCameo } from '../src/discovery-cameo.js'

test('rolls strictly below one percent, exactly once across one hundred equal buckets', () => {
  let index = 0
  const cameo = createDiscoveryCameo(() => index++ / 100)
  const hits = []
  for (let card = 0; card < 100; card++) {
    const id = 'kitsu-' + (card + 1)
    if (cameo.observe(id)) {
      hits.push(card)
      assert.equal(cameo.dismiss(id), true)
    }
  }
  assert.deepEqual(hits, [0])
  assert.equal(index, 100)
  assert.equal(createDiscoveryCameo(() => 0.009999).observe('kitsu-1'), true)
  assert.equal(createDiscoveryCameo(() => 0.01).observe('kitsu-1'), false)
})

test('waiting and repeated observations do not roll again; dismiss resumes the same card', () => {
  let rolls = 0
  let value = 0.01
  const cameo = createDiscoveryCameo(() => { rolls++; return value })
  assert.equal(cameo.observe(null), false)
  assert.equal(cameo.observe(''), false)
  assert.equal(rolls, 0)
  assert.equal(cameo.observe('kitsu-1'), false)
  value = 0
  assert.equal(cameo.observe('kitsu-1'), false, 'a successful rerender cannot reroll a previous miss')
  assert.equal(cameo.observe('kitsu-2'), true)
  assert.equal(cameo.activeId, 'kitsu-2')
  assert.equal(cameo.observe('kitsu-2'), true)
  assert.equal(cameo.dismiss('kitsu-1'), false)
  assert.equal(cameo.dismiss('kitsu-2'), true)
  assert.equal(cameo.dismiss('kitsu-2'), false)
  assert.equal(cameo.observe('kitsu-2'), false, 'the resumed real card cannot recursively trigger another cameo')
  assert.equal(cameo.observe('kitsu-1'), false, 'returning to an already seen real card does not roll')
  assert.equal(rolls, 2)
})

test('reset discards the pending cameo and starts a fresh local session', () => {
  let rolls = 0
  const cameo = createDiscoveryCameo(() => { rolls++; return 0 })
  assert.equal(cameo.observe('kitsu-1'), true)
  cameo.reset()
  assert.ok(!cameo.activeId)
  assert.equal(cameo.dismiss('kitsu-1'), false)
  assert.equal(cameo.observe('kitsu-1'), true)
  assert.equal(rolls, 2)
})
