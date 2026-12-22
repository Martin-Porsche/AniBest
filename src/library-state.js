import { episodeProgressLimit } from './domain.js'

const recencyKey = 'anibest:progress-recency:v1:'
const safeId = /^[a-z0-9][a-z0-9-]{0,79}$/

export const searchableLibraryTitle = (value) => String(value ?? '').normalize('NFD')
  .replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

export function readProgressRecency(storage, accountId) {
  try {
    const value = JSON.parse(storage.getItem(recencyKey + (accountId ? 'account:' + accountId : 'guest')) || '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([id, stamp]) => safeId.test(id) && Number.isSafeInteger(stamp) && stamp > 0))
  } catch { return {} }
}

export function recordProgressRecency(storage, accountId, id, now = Date.now()) {
  if (!safeId.test(id)) return
  const recent = readProgressRecency(storage, accountId)
  const latest = Object.values(recent).reduce((max, stamp) => Math.max(max, stamp), 0)
  recent[id] = Math.max(now, Math.min(Number.MAX_SAFE_INTEGER, latest + 1))
  const bounded = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 1000)
  try {
    storage.setItem(recencyKey + (accountId ? 'account:' + accountId : 'guest'), JSON.stringify(Object.fromEntries(bounded)))
  } catch { /* Recency is optional; the progress entry was saved independently. */ }
}

export function continueRecords(records, recent = {}, pinned = [], cap = 3) {
  const byId = new Map(records.filter(({ entry }) => entry.status === 'watching').map(row => [row.anime.id, row]))
  const watching = [...byId.values()]
  const picked = [...new Set(pinned)].map(id => byId.get(id)).filter(Boolean)
  const included = new Set(picked.map(row => row.anime.id))
  const remaining = watching.filter(({ entry, anime }) =>
    !included.has(anime.id) && (entry.watched_episodes ?? 0) < episodeProgressLimit(anime))
  remaining.sort((a, b) => (recent[b.anime.id] ?? 0) - (recent[a.anime.id] ?? 0))
  return [...picked, ...remaining].slice(0, cap)
}
