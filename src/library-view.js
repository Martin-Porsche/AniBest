import './library-view.css'

export function renderLibrary(ctx) {
  const { entries, filter, loading, remoteReady, isSignedIn, statuses, byId, cover, safe, h } = ctx
  const unavailable = isSignedIn && !remoteReady
  const attribution = entries.some((entry) => entry.anime_id.startsWith('kitsu-'))
    ? '<p class="catalog-attribution">Data a plakáty: <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a></p>' : ''
  const add = !loading && !unavailable
    ? '<button type="button" class="button button-primary library-add" data-action="add"><span aria-hidden="true">+</span> Zapsat anime</button>'
    : ''
  const header = h('<header class="section-header library-header"><div><h1 class="page-title" tabindex="-1">Moje anime</h1><p class="page-description">Co sleduješ, co máš v plánu a co už máš za sebou.</p>$0</div>$1</header>', attribution, add)

  if (loading) {
    return header + '<section class="empty-state library-empty"><p role="status">Načítám knihovnu…</p></section>'
  }
  if (unavailable) {
    return header + '<section class="empty-state library-empty"><h2>Knihovna není dostupná</h2><p>Zkontroluj připojení a zkus to znovu.</p><button type="button" class="button button-secondary" data-action="refresh">Zkusit znovu</button></section>'
  }

  const records = entries.flatMap((entry) => {
    const anime = byId(entry.anime_id, entry.anime)
    return anime ? [{ entry, anime }] : []
  })
  const counts = new Map()
  for (const { entry } of records) counts.set(entry.status, (counts.get(entry.status) || 0) + 1)

  const filters = [['all', 'Všechno'], ...Object.entries(statuses)]
    .map(([id, label]) => h(
      '<button type="button" class="button button-secondary" data-action="filter" data-id="$0" aria-pressed="$1"><span class="library-filter-label">$2</span><span class="library-filter-count">$3</span></button>',
      safe(id), filter === id, safe(label), id === 'all' ? records.length : counts.get(id) || 0,
    )).join('')
  const toolbar = h('<div class="toolbar library-filters" role="group" aria-label="Stav anime">$0</div>', filters)
  const visible = filter === 'all' ? records : records.filter(({ entry }) => entry.status === filter)
  const discover = '<a class="button button-ghost library-discover" href="#discover">Objevovat anime <span aria-hidden="true">→</span></a>'

  if (!records.length) {
    return header + toolbar + h('<section class="empty-state library-empty"><h2>Tvoje knihovna je zatím prázdná</h2><p>Zapiš sérii, kterou už máš za sebou, nebo si najdi něco na příště.</p><div class="library-empty-actions">$0</div></section>', discover)
  }
  if (!visible.length) {
    return header + toolbar + h('<section class="empty-state library-empty"><h2>V „$0“ zatím nic není</h2><p>Ostatní záznamy najdeš pod filtrem Všechno.</p><div class="library-empty-actions"><button type="button" class="button button-secondary" data-action="filter" data-id="all">Zobrazit všechno</button>$1</div></section>', safe(statuses[filter] || 'tomto filtru'), discover)
  }

  const items = visible.map(({ anime, entry }) => {
    const rating = entry.rating == null ? '' : h('<span class="library-rating"><span class="library-sr-only">Hodnocení: </span>$0/10</span>', safe(entry.rating))
    const note = entry.note ? h('<p class="note library-note">$0</p>', safe(entry.note)) : ''
    return h(
      '<article class="anime-card library-record"><div class="library-cover" aria-hidden="true">$0</div><div class="anime-card-body library-record-body"><h2 class="anime-title">$1</h2><div class="library-record-meta"><span class="status-chip library-status">$2</span><span class="anime-meta">$3</span>$4</div>$5</div><div class="entry-actions library-record-action"><button type="button" class="button button-secondary" data-action="edit" data-id="$6" aria-label="Upravit $1">Upravit</button></div></article>',
      cover(anime), safe(anime.title), safe(statuses[entry.status]), safe(anime.genre), rating, note, safe(anime.id),
    )
  }).join('')
  return header + toolbar + h('<div class="watchlist-grid library-list">$0</div>', items)
}
