import { tr } from './i18n.js'
import { planEntryEdit, rowToken, storedEntry } from './watchlist-edit.js'

export const editStampColumns = 'entry_instance,entry_revision'
const columns = 'user_id,anime_id,status,rating,note,anime,watched_episodes,' + editStampColumns
const rowId = /^[a-z0-9][a-z0-9-]{0,79}$/
const validToken = value => typeof value === 'string' && rowToken.test(value)
const progressRpc = 'increment_watch_progress_once'
const errorWith = (code, message = code) => Object.assign(new Error(message), { code })
const unavailable = () => errorWith('WATCHLIST_SCHEMA_REQUIRED', tr(
  'Bezpečné ukládání vyžaduje aktualizaci databáze.',
  'Safe watchlist changes require a database update.',
))
const uncertain = (entry = null) => Object.assign(errorWith('PROGRESS_UNCONFIRMED'), { entry })

export function missingEditStamps(error) {
  return ['42703', 'PGRST204'].includes(error?.code) && /\bentry_(instance|revision)\b/i.test(error?.message ?? '')
}

export function makeWatchlistTransport({ endpoint, apiKey, getSession, fetcher = (...args) => fetch(...args), timeout = 10000 }) {
  function url(path, query = {}) {
    const u = new URL('rest/v1/' + path, endpoint.endsWith('/') ? endpoint : endpoint + '/')
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v)
    return u
  }

  async function requestContext(userId, execute) {
    if (!validToken(userId)) throw new TypeError('Invalid account.')
    const controller = new AbortController()
    let timer
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(errorWith('WATCHLIST_TIMEOUT'))
      }, timeout)
    })
    async function run() {
      const { data, error } = await getSession()
      if (controller.signal.aborted) throw errorWith('WATCHLIST_TIMEOUT')
      if (error || data?.session?.user?.id !== userId || !data.session.access_token) throw errorWith('WATCHLIST_ACCOUNT_CHANGED')
      const headers = { apikey: apiKey, Authorization: 'Bearer ' + data.session.access_token }
      const request = async (target, method = 'GET', body, prefer) => {
        if (controller.signal.aborted) throw errorWith('WATCHLIST_TIMEOUT')
        const response = await fetcher(target, {
          method, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
          headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(prefer ? { Prefer: prefer } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal,
        })
        const payload = await response.json()
        if (!response.ok) {
          if (missingEditStamps(payload) || ['42P01', '42883', 'PGRST202', 'PGRST205'].includes(payload?.code)) throw unavailable()
          throw errorWith(payload?.code || 'WATCHLIST_REQUEST_FAILED')
        }
        return payload
      }
      return execute(request)
    }
    try { return await Promise.race([run(), deadline]) }
    finally { clearTimeout(timer) }
  }

  const owned = (userId, id) => ({ user_id: 'eq.' + userId, anime_id: 'eq.' + id })
  function readRow(rows, userId, id) {
    if (!Array.isArray(rows) || rows.length > 1) throw errorWith('WATCHLIST_RESPONSE_INVALID')
    if (!rows.length) return null
    const row = rows[0]
    if (row.user_id !== userId || row.anime_id !== id || !validToken(row.entry_instance) ||
        !validToken(row.entry_revision)) throw errorWith('WATCHLIST_RESPONSE_INVALID')
    return storedEntry(row)
  }
  async function latest(request, userId, id) {
    return readRow(await request(url('watchlist', { select: columns, ...owned(userId, id) })), userId, id)
  }
  function checkEntry(entry) {
    if (!rowId.test(entry?.anime_id ?? '')) throw new TypeError('Invalid watchlist entry.')
    return storedEntry(entry)
  }

  return {
    create(userId, input) {
      const entry = checkEntry(input)
      const id = entry.anime_id
      if (id.startsWith('kitsu-') && !entry.anime) return Promise.resolve({ state: 'metadata-missing' })
      delete entry.entry_instance
      delete entry.entry_revision
      return requestContext(userId, async (request) => {
        const rows = await request(url('watchlist', { select: columns, on_conflict: 'user_id,anime_id' }),
          'POST', { user_id: userId, ...entry }, 'resolution=ignore-duplicates,return=representation,missing=default')
        const saved = readRow(rows, userId, id)
        return saved ? { state: 'saved', entry: saved, progressChanged: saved.watched_episodes != null } : { state: 'exists', entry: await latest(request, userId, id) }
      })
    },
    edit(userId, base, input, choices, { completeAt } = {}) {
      const draft = checkEntry(input)
      const id = draft.anime_id
      if (!validToken(base?.entry_instance)) return Promise.reject(unavailable())
      return requestContext(userId, async (request) => {
        let current = await latest(request, userId, id)
        function nextPlan() {
          const plan = planEntryEdit(base, draft, current, choices)
          if (plan.state === 'saved' && completeAt && Object.keys(plan.patch).length &&
              (current.status !== 'watching' || (current.watched_episodes ?? 0) < completeAt)) {
            return { state: 'changed' }
          }
          return plan
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const plan = nextPlan()
          if (plan.state !== 'saved' || !Object.keys(plan.patch).length) return { ...plan, current }
          const urlParams = { ...owned(userId, id), select: columns,
            entry_instance: 'eq.' + current.entry_instance, entry_revision: 'eq.' + current.entry_revision }
          const rows = await request(url('watchlist', urlParams), 'PATCH', plan.patch, 'return=representation')
          const saved = readRow(rows, userId, id)
          if (saved) return { state: 'saved', entry: saved, progressChanged: Object.hasOwn(plan.patch, 'watched_episodes') }
          current = await latest(request, userId, id)
        }
        const plan = nextPlan()
        return plan.state !== 'saved' || !Object.keys(plan.patch).length
          ? { ...plan, current } : { state: 'contended', current }
      })
    },
    remove(userId, base) {
      const { anime_id: id } = checkEntry(base)
      if (!validToken(base.entry_instance) || !validToken(base.entry_revision)) return Promise.reject(unavailable())
      return requestContext(userId, async (request) => {
        const condition = { ...owned(userId, id), select: columns,
          entry_instance: 'eq.' + base.entry_instance, entry_revision: 'eq.' + base.entry_revision }
        const removed = readRow(await request(url('watchlist', condition), 'DELETE', undefined, 'return=representation'), userId, id)
        if (removed) return { state: 'saved' }
        const current = await latest(request, userId, id)
        return { state: current ? 'changed' : 'deleted', current }
      })
    },
    async increment(userId, id, operation) {
      const { instance, key, requestedAt, limit } = operation
      if (!rowId.test(id) || !validToken(key) || !validToken(instance) || !Number.isInteger(limit) || limit < 1 || limit > 9999 ||
          typeof requestedAt !== 'string' || !Number.isFinite(Date.parse(requestedAt))) {
        throw new TypeError('Invalid episode operation.')
      }
      try {
        return await requestContext(userId, async (request) => {
          const result = await request(url('rpc/' + progressRpc), 'POST', {
            p_expected_user_id: userId, p_anime_id: id, p_entry_instance: instance,
            p_operation_id: key, p_requested_at: requestedAt, p_max_episodes: limit,
          })
          if (!Number.isInteger(result?.count) || result.count < 0 || result.count > 9999 ||
              !Object.hasOwn(result, 'current')) throw errorWith('WATCHLIST_RESPONSE_INVALID')
          return { count: result.count, current: readRow(result.current ? [result.current] : [], userId, id) }
        })
      } catch (error) {
        if (['WATCHLIST_ACCOUNT_CHANGED', 'WATCHLIST_SCHEMA_REQUIRED', '22023', '42501', 'P0002', '55000'].includes(error?.code)) throw error
        // Never blindly turn an uncertain response into another increment. Confirm against a receipt and the current row.
        let result
        try {
          result = await requestContext(userId, async (request) => {
            const receipts = await request(url('watch_progress_receipts', {
              select: 'user_id,operation_id,anime_id,entry_instance,episode_count',
              ...owned(userId, id), operation_id: 'eq.' + key, entry_instance: 'eq.' + instance,
            }))
            const current = await latest(request, userId, id)
            const receipt = receipts?.length === 1 && receipts[0]
            if (receipt?.user_id === userId && receipt.operation_id === key && receipt.anime_id === id &&
                receipt.entry_instance === instance && Number.isInteger(receipt.episode_count) &&
                receipt.episode_count >= 0 && receipt.episode_count <= 9999) {
              return { count: receipt.episode_count, current }
            }
            return { current }
          })
        } catch { throw uncertain() }
        if (!Object.hasOwn(result, 'count')) throw uncertain(result.current)
        return result
      }
    },
  }
}
