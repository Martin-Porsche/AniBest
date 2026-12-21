import assert from 'node:assert/strict'
import test from 'node:test'
import { filterSeriesOrder } from '../src/series-order.js'

const title = (id, name, extra = {}) => ({ id: 'kitsu-' + id, title: name, ...extra })
const saved = (anime, status = 'planned') => ({ anime_id: anime.id, status })
const list = (...animes) => animes.map(({ id }) => id)
const show = (items, entries, skipped, related, metadata) => list(...filterSeriesOrder(items, entries, skipped, related, metadata))

const hero1 = title(11469, 'Boku no Hero Academia', { titleAliases: ['My Hero Academia'], subtype: 'TV' })
const hero2 = title(12268, 'Boku no Hero Academia 2nd Season', { prerequisites: [hero1.id], subtype: 'TV' })
const hero3 = title(13593, 'Boku no Hero Academia 3rd Season', { prerequisites: [hero2.id], subtype: 'TV' })
const standalone = title(999, 'Blue Period')

test('a fresh library gets MHA season 1 once and leaves surrounding provider order intact', () => {
  assert.deepEqual(show([hero3, standalone, hero2, hero1]), list(hero1, standalone))
  assert.deepEqual(show([standalone, hero3], [], [], [hero2, hero1]), list(standalone, hero1))
})

test('all watchlist statuses unlock the next missing season, and no later season jumps the queue', () => {
  for (const status of ['planned', 'watching', 'completed']) {
    assert.deepEqual(show([hero3, hero2, hero1], [saved(hero1, status)]), list(hero2))
  }
  assert.deepEqual(show([hero3, hero2, hero1], [saved(hero1), saved(hero2)]), list(hero3))
  assert.deepEqual(show([hero3, hero2, hero1], [saved(hero2)]), list(hero1))
})

test('skipping the required season never unlocks the continuation', () => {
  assert.deepEqual(show([hero3, hero2, hero1, standalone], [], new Set([hero1.id])), list(standalone))
  assert.deepEqual(show([hero3, hero2, hero1], [saved(hero1)], new Map([[hero2.id, hero2]])), [])
  assert.deepEqual(show([hero3, hero2, hero1], [], new Set([hero2.id])), list(hero1))
})

test('ineligible metadata can verify an owned prerequisite but is never displayed as a substitute', () => {
  assert.deepEqual(show([hero2], [], [], [], [hero1]), [])
  assert.deepEqual(show([hero2], [saved(hero1)], [], [], [hero1]), list(hero2))
  assert.deepEqual(show([hero2], [saved(hero1)]), list(hero2), 'a verified predecessor ID does not require the snapshot')
  assert.deepEqual(show([standalone], [], [], [hero1]), list(standalone), 'related does not add unsolicited discoveries')
})

test('anchored fallback recognizes season variants, translated aliases, and a validated Kitsu slug', () => {
  const ordinary = title(1, 'Hero Academia', { titleAliases: ['My Hero Academia', '僕のヒーローアカデミア'] })
  const variants = [
    title(2, 'My Hero Academia Season 2'),
    title(2, 'My Hero Academia 2nd Season'),
    title(2, 'My Hero Academia S2'),
    title(2, 'My Hero Academia Season II'),
    title(2, 'My Hero Academia Part 2'),
    title(2, 'My Hero Academia Cour 2'),
    title(2, '僕のヒーローアカデミア第２期'),
    title(2, '僕のヒーローアカデミア第二期'),
    title(2, '別の題名', { titleAliases: ['My Hero Academia Season 2'] }),
    title(2, 'A translated title', { sourceUrl: 'https://kitsu.app/anime/my-hero-academia-2nd-season' }),
  ]
  for (const later of variants) {
    assert.deepEqual(show([later], [], [], [ordinary]), list(ordinary), later.title)
    assert.deepEqual(show([later], [saved(ordinary)], [], [ordinary]), list(later), later.title)
    assert.deepEqual(show([later]), [], later.title)
  }
})

test('a title with unrelated or standalone digits does not get interpreted as a later season', () => {
  const literal = [
    title(10, '86'), title(11, '2.5 Dimensional Seduction'), title(12, '8 Man'),
    title(13, 'One Piece: 3D2Y'), title(14, 'Gundam 00'), title(15, 'Series 7: The Contenders'),
    title(16, 'S2'), title(17, 'In Another World 2.5D'), title(18, 'The Seven Deadly Sins 2'),
  ]
  assert.deepEqual(show(literal), list(...literal))
  const falseSlug = title(19, 'Normal name', { sourceUrl: 'https://example.invalid/anime/my-anime-season-2' })
  assert.deepEqual(show([falseSlug]), list(falseSlug))
})

test('fallback from higher seasons still requires all identified previous seasons to be in the library', () => {
  const one = title(100, 'Arc One')
  const two = title(200, 'Arc One Season 2')
  const three = title(300, 'Arc One Season 3')
  assert.deepEqual(show([three], [], [], [one]), list(one))
  assert.deepEqual(show([three], [saved(one)], [], [one]), [])
  assert.deepEqual(show([three], [saved(one)], [], [one, two]), list(two))
  assert.deepEqual(show([three], [saved(one), saved(two)], [], [one, two]), list(three))
  assert.deepEqual(show([three], [saved(two)], [], [one, two]), list(one))
})

test('literal late season with only an immediate saved ID cannot bypass an unknown earlier season', () => {
  assert.deepEqual(show([hero3], [saved(hero2)]), [])
  assert.deepEqual(show([hero3], [saved(hero2)], [], [hero1]), list(hero1))
})

test('part and cour markers are nested within their named season', () => {
  const one = title(100, 'Arc One')
  const two = title(200, 'Arc One Season 2 Part 1')
  const twoPart2 = title(210, 'Arc One Season 2 Part 2')
  assert.deepEqual(show([twoPart2], [], [], [two, one]), list(one))
  assert.deepEqual(show([twoPart2], [saved(one)], [], [two, one]), list(two))
  assert.deepEqual(show([twoPart2], [saved(one), saved(two)], [], [two, one]), list(twoPart2))
})

test('a similarly named special, ambiguous remake, or unverified numbered source is not guessed', () => {
  const base = title(100, 'Arc One')
  const remake = title(101, 'Arc One')
  const special = title(102, 'Arc One', { subtype: 'special' })
  const dvd = title(102, 'Arc One', { subtype: 'movie' })
  const two = title(200, 'Arc One Season 2')
  assert.deepEqual(show([two], [], [], [base, remake]), [])
  assert.deepEqual(show([two], [], [], [special, dvd]), [])
  assert.deepEqual(show([two], [], [], [base, special]), list(base))
  assert.deepEqual(show([title(1, 'No lexical proof', { seasonHint: 2 })]), [])
})

test('cycles and unknown direct predecessors fail closed without losing unrelated titles', () => {
  const a = title(100, 'Vol 1', { prerequisites: ['kitsu-200'] })
  const b = title(200, 'Vol 2', { prerequisites: ['kitsu-100'] })
  assert.deepEqual(show([a, b, standalone]), list(standalone))
  assert.deepEqual(show([a, b, standalone], [saved(a)]), list(standalone))
  assert.deepEqual(show([title(300, 'Unknown chain', { prerequisites: ['kitsu-9999'] }), standalone]), list(standalone))
  assert.deepEqual(show([title(300, 'Unknown chain', { seriesDataIncomplete: true }), standalone]), list(standalone))
})

test('complete provider metadata supersedes incompatible partial predecessors for the same ID', () => {
  const wrong = title(55, 'Unrelated alternative', { subtype: 'TV' })
  const partial = { ...hero2, seriesDataIncomplete: true, prerequisites: [wrong.id] }
  assert.deepEqual(show([partial], [saved(hero1)], [], [hero1, wrong], [hero2]), list(hero2))
  assert.deepEqual(show([hero2], [saved(hero1)], [], [hero1, wrong], [partial]), list(hero2))
})

test('fallback handles incomplete numbered metadata without claiming unrelated records or mutating input', () => {
  const items = Object.freeze([Object.freeze({ ...hero2, seriesDataIncomplete: true, prerequisites: [] })])
  assert.deepEqual(show(items), [])
  assert.deepEqual(show(items, [], [], [hero1]), list(hero1))
  assert.deepEqual(show(items, [saved(hero1)], [], [hero1]), list(hero2))
  assert.deepEqual(items[0].prerequisites, [])
})

test('a provider edge that jumps from season 3 to season 1 cannot count as season 2', () => {
  const one = title(100, 'School Hero')
  const two = title(200, 'School Hero Season 2', { prerequisites: [one.id] })
  const three = title(300, 'School Hero Season 3', { prerequisites: [one.id] })
  assert.deepEqual(show([three], [saved(one)], [], [one, two]), list(two))
  assert.deepEqual(show([three], [saved(one)], [], [one]), [])
  assert.deepEqual(show([three], [saved(one), saved(two)], [], [one, two]), list(three))
})

test('a split course cannot replace the earlier part in its own season with a saved prior season', () => {
  const one = title(100, 'School Hero')
  const two = title(200, 'School Hero Season 2', { prerequisites: [one.id] })
  const three = title(300, 'School Hero Season 3 Part 1', { prerequisites: [two.id] })
  const threeLater = title(310, 'School Hero Season 3 Part 2', { prerequisites: [two.id] })
  assert.deepEqual(show([threeLater], [saved(one), saved(two)], [], [one, two]), [])
  assert.deepEqual(show([threeLater], [saved(one), saved(two)], [], [one, two, three]), list(three))
})

test('a verified renamed predecessor wins over an unrelated exact title match', () => {
  const prequel = title(201, 'Moon Academy: Original Story', { prerequisites: [] })
  const unrelated = title(301, 'Night School', { prerequisites: [] })
  const sequel = title(401, 'Night School Season 2', { prerequisites: [prequel.id] })
  assert.deepEqual(show([sequel], [], [], [unrelated, prequel]), list(prequel))
  assert.deepEqual(show([sequel], [saved(prequel)], [], [unrelated, prequel]), list(sequel))
  assert.deepEqual(show([sequel], [saved(unrelated)], [], [unrelated, prequel]), list(prequel))
  assert.deepEqual(show([sequel], [], [], [unrelated], [prequel]), [])
})
