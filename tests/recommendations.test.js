import assert from 'node:assert/strict'
import test from 'node:test'
import { hasRecommendationSignals, rankRecommendations, recommendationDeck } from '../src/recommendations.js'

const anime = (id, genre) => ({ id, genre, title: id })
const record = (id, genre, status = 'completed', rating = null) => ({
  anime_id: id, status, rating, anime: anime(id, genre),
})
const ids = (items) => items.map(({ id }) => id)

test('cold start keeps provider order with no useful evidence', () => {
  const items = Object.freeze([anime('f', 'Fantasy'), anime('a', 'Action'), anime('c', 'Komedie')])
  const empty = rankRecommendations(items)
  assert.deepEqual(empty, items)
  assert.notEqual(empty, items)
  assert.deepEqual(rankRecommendations(items, [
    record('s', 'Seriál'),
    record('m', 'Podrobnosti nejsou dostupné'),
    record('x', 'Sports', 'watching'),
  ]), items)
})

test('rewards watching and completion, but an explicit dislike outweighs completion', () => {
  const items = [anime('a', 'Akční'), anime('f', 'Fantasy'), anime('r', 'Romance'), anime('c', 'Komedie')]
  const entries = [
    record('b1', 'Action', 'completed', 1),
    record('b2', 'Fantasy', 'planned'),
    record('b3', 'Romance', 'watching'),
    record('b4', 'Comedy', 'completed'),
  ]
  assert.deepEqual(ids(rankRecommendations(items, entries)), ['c', 'r', 'f', 'a'])
  const high = [record('b2', 'Fantasy', 'completed', 9), ...entries]
  assert.equal(rankRecommendations(items, high)[0].id, 'f')
})

test('uses snapshot genre or lookup without reading notes, and ignores repeated entry IDs', () => {
  const items = [anime('f', 'Fantasy'), anime('s', 'Sci-fi'), anime('c', 'Comedy')]
  const lookedUp = []
  const lookup = (id) => {
    lookedUp.push(id)
    return anime(id, 'science-fiction')
  }
  const entries = [
    Object.freeze({
      anime_id: 'known', status: 'completed', rating: 10,
      get note() { throw new Error('Notes should never be read by the recommender') },
    }),
    record('known', 'Fantasy', 'completed', 10),
    record('known-but-saved', 'Comedy', 'planned'),
  ]
  assert.deepEqual(ids(rankRecommendations(items, entries, [], lookup)), ['s', 'c', 'f'])
  assert.deepEqual(lookedUp, ['known'])
})

test('weak skip feedback never overrides a strong rating and supports a Map or array', () => {
  const items = [anime('neutral', 'Romance'), anime('liked', 'Akční')]
  const entries = [record('watched', 'Action', 'completed', 10)]
  assert.deepEqual(ids(rankRecommendations(items, entries, new Map([['s1', 'Action']]))), ['liked', 'neutral'])
  assert.deepEqual(ids(rankRecommendations(items, entries, [anime('s1', 'Action')])), ['liked', 'neutral'])
  const cold = rankRecommendations(items, [], new Map([['s1', 'Romance']]))
  assert.deepEqual(ids(cold), ['liked', 'neutral'])
  assert.deepEqual(ids(rankRecommendations(items, entries, new Map([['watched', 'Action']]))), ['liked', 'neutral'])
})

test('bounds accumulated input and does not turn a disliked genre into variety filler', () => {
  const items = [anime('a1', 'Action'), anime('a2', 'Action'), anime('a3', 'Action'), anime('f', 'Fantasy'), anime('h', 'Horror')]
  const many = (n) => Array.from({ length: n }, (_, i) => record('e' + i, 'Action', 'completed', 10))
  const dislike = record('bad', 'Horror', 'completed', 1)
  const few = ids(rankRecommendations(items, [...many(8), dislike]))
  const repeated = ids(rankRecommendations(items, [...many(400), dislike]))
  assert.deepEqual(few, repeated)
  assert.deepEqual(repeated, ['a1', 'a2', 'f', 'a3', 'h'])
  assert.deepEqual(ids(rankRecommendations(items, [dislike, ...many(8)], new Map(
    Array.from({ length: 10 }, (_, n) => ['s' + n, 'Romance']),
  ))), repeated)
})

test('re-ranking after real decisions reaches an alternate and stops the nudge after that', () => {
  let remaining = [
    anime('a1', 'Action'), anime('a2', 'Akční'), anime('a3', 'Action'),
    anime('r1', 'Romance'), anime('r2', 'Romance'), anime('h1', 'Horror'),
  ]
  const entries = [record('favourite', 'Action', 'completed', 10), record('notforme', 'Horror', 'completed', 1)]
  const skipped = new Map()
  const history = []
  function swipe(action) {
    const next = rankRecommendations(remaining, entries, skipped, undefined, history)[0]
    history.push({ anime: next, action })
    if (history.length > 2) history.shift()
    if (action === 'skip') skipped.set(next.id, next)
    else entries.unshift(record(next.id, next.genre, 'planned'))
    remaining = remaining.filter(({ id }) => id !== next.id)
    return next.id
  }
  assert.deepEqual([swipe('skip'), swipe('skip'), swipe('save'), swipe('save')], ['a1', 'a2', 'r1', 'a3'])
  assert.deepEqual([...skipped.keys()], ['a1', 'a2'])
  assert.deepEqual(history.map(({ anime }) => anime.id), ['r1', 'a3'])
})

test('one skip and one save of the same genre also mix the next eligible card', () => {
  const items = [anime('a1', 'Fantasy'), anime('a2', 'Fantasy'), anime('r1', 'Romance')]
  const entries = [record('favourite', 'Fantasy', 'completed', 10)]
  const skipped = new Map([['s1', anime('s1', 'Fantasy')]])
  const history = [{ anime: anime('s1', 'Fantasy'), action: 'skip' }, { anime: anime('s2', 'Fantasy'), action: 'save' }]
  assert.deepEqual(ids(rankRecommendations(items, entries, skipped, undefined, history)), ['r1', 'a1', 'a2'])
  assert.deepEqual(ids(rankRecommendations(items, entries, skipped, undefined, history.map(({ anime }) => anime))), ['r1', 'a1', 'a2'])
  assert.equal(rankRecommendations(items, entries, skipped)[0].id, 'a1')
})

test('normalizes Czech genre labels and provider aliases without reading format labels as genres', () => {
  const entries = [
    record('x', 'Sci fi', 'completed', 10),
    record('s', 'Sportovní', 'completed', 9),
    record('l', 'Ze života', 'watching'),
    record('n', 'Seriál', 'completed', 10),
  ]
  const items = [anime('n1', 'TV'), anime('l1', 'Slice of life'), anime('s1', 'Sports'), anime('x1', 'science-fiction')]
  assert.deepEqual(ids(rankRecommendations(items, entries)), ['x1', 's1', 'l1', 'n1'])
})

test('ranking does not add candidates, drop them, or mutate supplied objects', () => {
  const items = Object.freeze([
    Object.freeze({ ...anime('f', 'Fantasy'), ageRating: 'PG', poster: null }),
    Object.freeze({ ...anime('c', 'Komedie'), ageRating: 'G', poster: null }),
  ])
  const entries = Object.freeze([Object.freeze(record('e', 'Comedy', 'completed', 10))])
  const order = rankRecommendations(items, entries)
  assert.deepEqual(ids(order), ['c', 'f'])
  assert.equal(order[0], items[1])
  assert.equal(order[1], items[0])
  assert.equal(order.length, items.length)
})

test('a session seed varies the cold deck without replacement and stays stable for the same inputs', () => {
  const genres = ['Fantasy', 'Akční', 'Drama', 'Romance']
  const items = Object.freeze(Array.from({ length: 16 }, (_, index) => Object.freeze(anime('title-' + index, genres[index % genres.length]))))
  const first = recommendationDeck(items, [], undefined, undefined, [], 0)
  const next = recommendationDeck(items, [], undefined, undefined, [], 1)
  assert.equal(first.hasSignals, false)
  assert.equal(next.hasSignals, false)
  assert.deepEqual(ids(first.items), ids(rankRecommendations(items, [], undefined, undefined, [], 0)))
  assert.notDeepEqual(ids(first.items), ids(next.items))
  assert.deepEqual(ids(first.items).sort(), ids(items).sort())
  assert.equal(new Set(ids(first.items)).size, items.length)
  assert.deepEqual(ids(rankRecommendations(items, [], undefined, undefined, [], -1)), ids(items))
  assert.deepEqual(ids(rankRecommendations(items, [], undefined, undefined, [], 0x100000000)), ids(items))
  assert.deepEqual(ids(rankRecommendations(items, [], undefined, undefined, [], '0')), ids(items))
})

test('cold variation stays near provider order and mixes available known genres in the opening cards', () => {
  const sameGenre = Array.from({ length: 36 }, (_, index) => anime('fantasy-' + index, 'Fantasy'))
  const shuffled = rankRecommendations(sameGenre, [], undefined, undefined, [], 202601)
  for (let start = 0; start < sameGenre.length; start += 12) {
    assert.deepEqual(ids(shuffled.slice(start, start + 12)).sort(), ids(sameGenre.slice(start, start + 12)).sort())
  }

  const items = [...sameGenre.slice(0, 7), anime('sports', 'Sportovní'), anime('mystery', 'Mystery')]
  for (const seed of [0, 17, 100000, 0xffffffff]) {
    const ranked = rankRecommendations([...items, items[0]], [], undefined, undefined, [], seed)
    assert.equal(ranked.length, items.length)
    assert.ok(new Set(ranked.slice(0, 3).map(({ genre }) => genre)).size >= 2)
  }
})

test('personalization reporting detects candidate-specific feedback rather than a cold shuffle', () => {
  const items = [anime('a', 'Action'), anime('f', 'Fantasy'), anime('f2', 'Fantasy')]
  const unrelated = [record('s', 'Sports', 'completed', 10)]
  const favorite = [record('known', 'Fantasy', 'completed', 10)]
  assert.equal(hasRecommendationSignals(items), false)
  assert.equal(hasRecommendationSignals(items, unrelated), false)
  assert.equal(hasRecommendationSignals(items.slice(1), favorite), false)
  assert.equal(hasRecommendationSignals(items.slice(0, 1), favorite), false)
  assert.equal(hasRecommendationSignals(items, favorite), true)
  const deck = recommendationDeck(items, favorite, undefined, undefined, [], 0)
  assert.equal(deck.hasSignals, true)
  assert.equal(deck.items[0].genre, 'Fantasy')
})

test('latest confirmed save quickly nudges the genre, without overpowering an explicit rating', () => {
  const items = [anime('a', 'Action'), anime('f', 'Fantasy'), anime('r', 'Romance')]
  const older = [record('already-watching', 'Fantasy', 'watching'), record('newly-saved', 'Action', 'planned')]
  const decision = { anime: anime('newly-saved', 'Akční'), action: 'save' }
  const rank = (entries, recent) => rankRecommendations(items, entries, undefined, undefined, recent, 77)
  assert.equal(rank(older, [])[0].id, 'f')
  assert.equal(rank(older, [decision])[0].id, 'a')
  assert.deepEqual(ids(rank(older, [decision, decision])), ids(rank(older, [decision])))
  assert.equal(rank([record('rated', 'Fantasy', 'completed', 10), older[1]], [decision])[0].id, 'f')
  assert.equal(rank([older[0], record('newly-saved', 'Action', 'planned', 1)], [decision])[0].id, 'f')
})

test('seeded diversity never forces a multi-genre blend with a materially disliked genre ahead of a neutral alternate', () => {
  const items = [
    anime('a1', 'Action'), anime('a2', 'Action'), anime('a3', 'Action'),
    anime('f', 'Fantasy'), anime('blend', 'Romance + Horror + Action'),
  ]
  const entries = [
    record('favorite1', 'Action', 'completed', 10),
    record('favorite2', 'Action', 'completed', 10),
    record('disliked', 'Horror', 'completed', 1),
  ]
  const recent = [{ anime: anime('earlier', 'Action'), action: 'skip' }, { anime: anime('later', 'Action'), action: 'save' }]
  for (const seed of [0, 47, 402342]) {
    assert.equal(rankRecommendations(items, entries, undefined, undefined, recent, seed)[0].id, 'f')
    const regular = ids(rankRecommendations(items, entries, undefined, undefined, [], seed))
    assert.ok(regular.indexOf('f') < regular.indexOf('blend'))
  }
})
