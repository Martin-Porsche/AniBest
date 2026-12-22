export function createDiscoveryCameo(random = Math.random) {
  const seen = new Set()
  let activeId = ''
  return {
    get activeId() { return activeId },
    observe(id) {
      if (!id) return false
      if (activeId === id) return true
      activeId = ''
      if (seen.has(id)) return false
      seen.add(id)
      if (random() < 0.01) activeId = id
      return activeId === id
    },
    dismiss(id) {
      if (!id || id !== activeId) return false
      activeId = ''
      return true
    },
    reset() {
      seen.clear()
      activeId = ''
    },
  }
}
