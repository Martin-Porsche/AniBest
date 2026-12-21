import test from 'node:test'
import assert from 'node:assert/strict'
import { currentLocale, localizeGenre, localizeSynopsis, normalizeLocale, readGuestLocale, saveGuestLocale, setLocale, tr } from '../src/i18n.js'

test('defaults to English, limits available languages, and only updates presentation', () => {
  assert.equal(currentLocale, 'en')
  assert.equal(tr('Moje anime', 'My Anime'), 'My Anime')
  assert.equal(normalizeLocale('en-US'), null)
  assert.equal(normalizeLocale('__proto__'), null)
  assert.equal(setLocale('cs'), 'cs')
  assert.equal(tr('Moje anime', 'My Anime'), 'Moje anime')
  assert.equal(localizeGenre('Nadpřirozené'), 'Nadpřirozené')
  setLocale('bad')
  assert.equal(localizeGenre('Nadpřirozené'), 'Supernatural')
  assert.equal(localizeGenre('Kitsu Original Category'), 'Kitsu Original Category')
  const title = {id: 'kitsu-90', description: 'Kitsu original synopsis'}
  assert.equal(localizeSynopsis(title), 'Kitsu original synopsis')
  assert.match(localizeSynopsis({id: 'seste-nebe', description: 'Ukázka'}), /courier/i)
})

test('guest preference survives a reload, rejects invalid choices and handles unavailable storage', (t) => {
  const values = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const install = (value) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true })
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage)
  install({
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
  })
  assert.equal(readGuestLocale(), 'en')
  assert.equal(saveGuestLocale('cs'), true)
  assert.equal(readGuestLocale(), 'cs')
  assert.equal(saveGuestLocale('other'), false)
  assert.equal(readGuestLocale(), 'cs')
  assert.deepEqual([...values.keys()], ['anibest:guest-locale:v1'])
  install({ getItem() { throw Error('unavailable') }, setItem() { throw Error('unavailable') } })
  assert.equal(readGuestLocale(), 'en')
  assert.equal(saveGuestLocale('cs'), false)
})
