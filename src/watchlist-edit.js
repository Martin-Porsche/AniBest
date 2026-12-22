import { normalizeEntry } from './domain.js'

export const entryFields = Object.freeze(['status', 'rating', 'note', 'watched_episodes'])
export const rowToken = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function storedEntry(input) {
  const entry = normalizeEntry(input)
  for (const key of ['entry_instance', 'entry_revision']) {
    if (typeof input[key] === 'string' && rowToken.test(input[key])) entry[key] = input[key]
  }
  return entry
}

const value = (entry, field) => entry[field] ?? (field === 'note' ? '' : null)
export const sameInstance = (a, b) => !!a && !!b &&
  a.anime_id === b.anime_id && (a.entry_instance || null) === (b.entry_instance || null)

export function planEntryEdit(base, draft, latest, choices = {}) {
  if (!latest) return { state: 'deleted' }
  if (!sameInstance(base, latest)) return { state: 'replaced' }
  const conflicts = []
  const patch = {}
  for (const field of entryFields) {
    const before = value(base, field)
    const mine = value(draft, field)
    const saved = value(latest, field)
    if (mine === before || mine === saved) continue
    const resolution = choices[field]
    // A choice applies only to the exact pair the user saw, never to a later concurrent change.
    if (saved !== before && !(resolution && resolution.saved === saved && resolution.mine === mine)) {
      conflicts.push({ field, mine, saved })
    } else if (saved === before || resolution.use === 'mine') {
      patch[field] = mine
    }
  }
  return conflicts.length ? { state: 'conflict', conflicts } : { state: 'saved', patch, entry: { ...latest, ...patch } }
}
