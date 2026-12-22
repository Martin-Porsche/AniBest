// A provider can still settle after AbortController.abort(). Publish only the active request.
export async function runEditorSearch({ state, version, isPickerOpen, query, filters, load, remember, render }) {
  if (!isPickerOpen() || version !== state.version) return
  const controller = new AbortController()
  state.controller = controller
  const current = () => isPickerOpen() && version === state.version && !controller.signal.aborted
  try {
    const items = await load(query, { signal: controller.signal, filters })
    if (!current()) return
    state.items = remember(items)
    state.status = 'ready'
  } catch {
    if (!current()) return
    state.status = 'error'
  } finally {
    if (current()) {
      state.controller = null
      render()
    }
  }
}
