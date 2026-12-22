const databaseName = 'anibest:demo:v2'
const storeName = 'library'
const entryKey = 'entries'

export function makeGuestLibrary({ openDatabase, legacyEntries, onChange = () => {} }) {
  let connection
  function database() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        let request
        try { request = openDatabase(databaseName, 1) } catch (error) { reject(error); return }
        let blocked = false
        request.onupgradeneeded = () => request.result.createObjectStore(storeName)
        request.onerror = () => reject(request.error)
        request.onblocked = () => {
          blocked = true
          reject(new Error('Guest library database is blocked'))
        }
        request.onsuccess = () => {
          const db = request.result
          if (blocked) { db.close(); return }
          db.onversionchange = () => { db.close(); connection = null }
          resolve(db)
        }
      }).catch(error => { connection = null; throw error })
    }
    return connection
  }
  async function transact(stillCurrent, operation) {
    try {
      const db = await database()
      if (!stillCurrent()) return null
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite')
        const store = tx.objectStore(storeName)
        let result = null
        let changed = false
        let failed
        const request = store.get(entryKey)
        request.onsuccess = () => {
          if (!stillCurrent()) return
          try {
            const uninitialized = request.result === undefined
            const current = uninitialized ? legacyEntries() : request.result
            if (!Array.isArray(current)) throw new TypeError('Invalid guest library snapshot')
            result = operation(current)
            changed = Boolean(result?.next && result.next !== current)
            if (uninitialized || changed) store.put(changed ? result.next : current, entryKey)
          } catch (error) {
            failed = error
            tx.abort()
          }
        }
        tx.oncomplete = () => {
          if (changed) {
            try { onChange() } catch {}
          }
          resolve(result)
        }
        tx.onabort = () => reject(failed ?? tx.error ?? new Error('Guest library transaction aborted'))
      })
    } catch (error) {
      throw Object.assign(new Error('Guest library transaction failed', { cause: error }), { code: 'GUEST_STORE_UNAVAILABLE' })
    }
  }
  return {
    read: async () => (await transact(() => true, entries => ({ entries }))).entries,
    mutate: transact,
  }
}
