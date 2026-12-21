const unresolved = Symbol('unresolved')
const satisfied = Symbol('satisfied')
const maxDepth = 32
const writtenNumbers = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 壱: 1, 弐: 2, 参: 3 }

function ordinal(value) {
  if (/^[0-9]{1,3}$/u.test(value)) return Number(value)
  if (Object.hasOwn(writtenNumbers, value)) return writtenNumbers[value]
  if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/u.test(value)) {
    const [tens, units] = value.split('十')
    return (writtenNumbers[tens] || 1) * 10 + (writtenNumbers[units] || 0)
  }
  if (!/^x{0,3}(?:ix|iv|v?i{0,3})$/u.test(value)) return 0
  return [...value].reduce((sum, digit, index) => {
    const values = { i: 1, v: 5, x: 10 }
    return sum + (values[digit] < values[value[index + 1]] ? -values[digit] : values[digit])
  }, 0)
}

function nameKey(value) {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase().normalize('NFD')
    .replace(/(?<=\p{Script=Latin})\p{M}+/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() : ''
}

function splitStage(value) {
  let match = /^(.*?) (season|part|cour|s) ?([0-9]{1,3}|[ivx]{1,8})$/u.exec(value)
  if (match) return { base: match[1], kind: match[2] === 's' ? 'season' : match[2], number: ordinal(match[3]) }
  match = /^(.*?) ([0-9]{1,3})(?:st|nd|rd|th) (season|part|cour)$/u.exec(value)
  if (match) return { base: match[1], kind: match[3], number: ordinal(match[2]) }
  match = /^(.*?)\s*第\s*([0-9]{1,3}|[一二三四五六七八九十壱弐参]{1,3})\s*(シース\p{M}*ン|クール|期|部)$/u.exec(value)
  if (match?.[1]) return { base: match[1].trim(), kind: match[3] === '部' ? 'part' : match[3] === 'クール' ? 'cour' : 'season', number: ordinal(match[2]) }
  match = /^(.*?)\s*(シース\p{M}*ン|クール)\s*([0-9]{1,3})$/u.exec(value)
  if (match?.[1]) return { base: match[1].trim(), kind: match[2] === 'クール' ? 'cour' : 'season', number: ordinal(match[3]) }
}

const usableId = (id) => typeof id === 'string' && id.trim() !== ''
const rows = (items) => items instanceof Map ? items.values() : items ?? []

function aliases(anime) {
  let sourceSlug = ''
  if (typeof anime.sourceUrl === 'string') {
    const slug = /^https:\/\/kitsu\.app\/anime\/([a-z0-9-]+)\/?$/iu.exec(anime.sourceUrl)
    sourceSlug = slug?.[1] ?? ''
  }
  const names = [anime.title, anime.slug, sourceSlug, ...(Array.isArray(anime.titleAliases) ? anime.titleAliases.slice(0, 20) : [])]
  return names.map(nameKey).filter(Boolean)
}

function insertIndex(index, key, id) {
  if (!index.has(key)) index.set(key, new Set())
  index.get(key).add(id)
}
const stageKey = (base, kind, number) => base + '\0' + kind + '\0' + number

/**
 * Apply season prerequisites to Discovery candidates. The two display inputs must already
 * satisfy the selected catalog/content filters. Metadata may describe hidden predecessors
 * and is never itself promoted; library snapshots only prove membership or identify ancestors.
 */
export function filterSeriesOrder(items, entries = [], skippedIds = [], related = [], seriesMetadata = []) {
  const owned = new Set()
  const skipped = new Set(skippedIds instanceof Map ? skippedIds.keys() : skippedIds)
  const records = new Map()
  function remember(anime, display, primary = false) {
    if (!usableId(anime?.id)) return
    const id = anime.id
    if (!records.has(id)) records.set(id, {
      id, anime: null, names: new Set(), ancestry: [], parents: new Set(), graph: null, incomplete: false, hint: 0, subtype: null, primary: false,
    })
    const record = records.get(id)
    if (display && (!record.anime || (primary && !record.primary))) record.anime = anime
    record.primary ||= primary
    for (const alias of aliases(anime)) record.names.add(alias)
    if (Array.isArray(anime.prerequisites) || anime.seriesDataIncomplete === true) {
      const complete = anime.seriesDataIncomplete !== true
      if (record.graph !== true || complete) {
        if (record.graph == null || (complete && !record.graph)) record.parents = new Set()
        for (const parent of Array.isArray(anime.prerequisites) ? anime.prerequisites : []) {
          if (usableId(parent)) record.parents.add(parent)
        }
        record.graph = complete
        record.incomplete = !complete
      }
    }
    if (Number.isSafeInteger(anime.seasonHint) && anime.seasonHint > 1) record.hint = Math.max(record.hint, anime.seasonHint)
    record.subtype ??= typeof anime.subtype === 'string' ? anime.subtype.toLowerCase() : null
  }
  for (const anime of rows(seriesMetadata)) remember(anime, false)
  for (const anime of rows(related)) remember(anime, true)
  for (const anime of rows(items)) remember(anime, true, true)
  for (const entry of entries) {
    if (!usableId(entry?.anime_id)) continue
    owned.add(entry.anime_id)
    if (entry.anime?.id === entry.anime_id) remember(entry.anime, false)
  }

  const exactNames = new Map()
  const exactStages = new Map()
  for (const record of records.values()) {
    for (const name of record.names) {
      let marker = splitStage(name)
      const seriesLike = !record.subtype || record.subtype === 'tv' || record.subtype === 'ona'
      if (seriesLike) {
        insertIndex(exactNames, name, record.id)
        if (marker?.number > 0) insertIndex(exactStages, stageKey(marker.base, marker.kind, marker.number), record.id)
      }
      while (marker?.number > 0) {
        if (marker.number > 1) {
          record.ancestry.push(marker)
          break
        }
        marker = splitStage(marker.base)
      }
    }
  }

  function identifyLower(record, markers, kind, number) {
    const matches = new Set()
    for (const marker of markers) {
      for (const id of exactStages.get(stageKey(marker.base, kind, number)) ?? []) {
        if (id !== record.id) matches.add(id)
      }
      if (number === 1) for (const id of exactNames.get(marker.base) ?? []) {
        if (id === record.id) continue
        // A sequel occasionally has the unnumbered franchise name as one of its aliases.
        if (records.get(id).ancestry.some(stage => stage.base === marker.base && stage.kind === kind && stage.number > 1)) continue
        matches.add(id)
      }
    }
    return matches
  }

  function linkedAncestors(record) {
    const all = new Set([record.id])
    const levels = [new Set([record.id])]
    for (let distance = 1; distance <= maxDepth; ++distance) {
      const current = new Set()
      for (const id of levels[distance - 1]) {
        for (const parent of records.get(id)?.parents ?? []) if (!all.has(parent)) current.add(parent)
      }
      if (!current.size) break
      for (const id of current) all.add(id)
      levels.push(current)
    }
    all.delete(record.id)
    return { all, levels }
  }

  const evaluated = new Map()
  function visit(id, path = new Set()) {
    if (path.has(id) || path.size >= maxDepth) return unresolved
    if (evaluated.has(id)) return evaluated.get(id)
    const record = records.get(id)
    if (!record) return owned.has(id) ? satisfied : unresolved
    path.add(id)
    const result = evaluate(record, path)
    path.delete(id)
    evaluated.set(id, result)
    return result
  }

  function evaluate(record, path) {
    const typed = record.ancestry
    const number = typed.length ? Math.max(...typed.map((marker) => marker.number)) : record.hint
    if (number > 1) {
      const earlier = checkEarlier(record, number, path)
      if (earlier !== satisfied) return earlier
    }
    for (const parent of record.parents) {
      const candidate = visit(parent, path)
      if (candidate !== satisfied) return candidate
    }
    if (record.incomplete && number < 2) return unresolved
    if (owned.has(record.id)) return satisfied
    return skipped.has(record.id) || !record.anime ? unresolved : record.id
  }

  function checkEarlier(record, number, path) {
    if (number > maxDepth + 1) return unresolved
    const alternatives = record.ancestry.filter(stage => stage.number === number)
    const kinds = new Set(alternatives.map(stage => stage.kind))
    if (kinds.size > 1) return unresolved
    const [kind] = kinds
    const { all, levels } = linkedAncestors(record)
    const used = new Set()
    const nested = alternatives.some(stage => splitStage(stage.base)?.number > 0)

    for (let previous = 1; previous < number; ++previous) {
      const exact = identifyLower(record, alternatives, kind, previous)
      const linked = [...exact].filter(id => all.has(id))
      let verified = []
      if (!linked.length && !record.incomplete && !nested) {
        // A confirmed predecessor may have a completely different name. A lexical
        // match alone cannot overrule that link, or make one ID prove two ordinals.
        verified = [...(levels[number - previous] ?? [])].filter(id => {
          if (used.has(id)) return false
          const earlier = records.get(id)
          for (const variant of alternatives) {
            if (previous !== 1 && earlier?.names.has(variant.base)) return false
            if (earlier?.ancestry.some(stage => stage.base === variant.base && stage.kind === kind && stage.number !== previous)) return false
          }
          return true
        })
      }
      const candidates = linked.length ? linked : verified.length ? verified : [...exact]
      if (candidates.length !== 1 || used.has(candidates[0])) return unresolved
      const id = candidates[0]
      used.add(id)
      const candidate = visit(id, path)
      if (candidate !== satisfied) return candidate
    }
    return satisfied
  }

  const selected = new Set()
  const eligible = []
  for (const anime of rows(items)) {
    if (!usableId(anime?.id) || owned.has(anime.id) || skipped.has(anime.id)) continue
    const id = visit(anime.id)
    if (id === unresolved || id === satisfied || selected.has(id)) continue
    selected.add(id)
    eligible.push(records.get(id).anime)
  }
  return eligible
}
