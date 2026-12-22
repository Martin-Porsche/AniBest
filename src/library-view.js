import './library-view.css'
import { continueRecords, searchableLibraryTitle } from './library-state.js'
import { episodeProgressLimit, statusLabel, statuses } from './domain.js'
import { currentLocale, episodeProgressLabel, localizeGenre, tr } from './i18n.js'

export function renderLibrary(ctx) {
  const { entries, filter, query = '', continuingIds, loading, remoteReady, isSignedIn, byId, cover, safe, h } = ctx
  const copy = (cs, en) => safe(tr(cs, en))
  const numbers = new Intl.NumberFormat(currentLocale)
  const count = (value) => safe(numbers.format(value))
  const unavailable = isSignedIn && !remoteReady
  const attribution = entries.some((entry) => entry.anime_id.startsWith('kitsu-'))
    ? h('<p class="catalog-attribution">$0 <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a></p>',
      copy('Data a plakáty:', 'Data and posters:')) : ''
  const heading = (canAdd = false) => h('<header class="section-header library-header"><div><h1 class="page-title" tabindex="-1">$0</h1>$1</div>$2</header>',
    copy('Moje anime', 'My anime'), attribution, canAdd
      ? h('<button type="button" class="button button-primary library-add" data-action="add"><span aria-hidden="true">+</span> $0</button>',
        copy('Zapsat anime', 'Add anime')) : '')

  if (loading) {
    return heading() + h('<section class="empty-state library-empty"><p role="status">$0</p></section>',
      copy('Načítám knihovnu…', 'Loading your library…'))
  }
  if (unavailable) {
    return heading() + h('<section class="empty-state library-empty"><h2>$0</h2><p>$1</p><button type="button" class="button button-secondary" data-action="refresh">$2</button></section>',
      copy('Knihovna není dostupná', 'Your library is unavailable'),
      copy('Zkontroluj připojení a zkus to znovu.', 'Check your connection and try again.'),
      copy('Zkusit znovu', 'Try again'))
  }

  const seen = new Set()
  const records = entries.flatMap((entry) => {
    const anime = byId(entry.anime_id, entry.anime)
    if (!anime || seen.has(anime.id)) return []
    seen.add(anime.id)
    return [{ entry, anime }]
  })
  const counts = new Map()
  for (const { entry } of records) counts.set(entry.status, (counts.get(entry.status) || 0) + 1)

  const filters = ['all', ...Object.keys(statuses)].map((id) => h(
    '<button type="button" class="button button-secondary" data-action="filter" data-id="$0" aria-pressed="$1"><span class="library-filter-label">$2</span><span class="library-filter-count">$3</span></button>',
    safe(id), filter === id, id === 'all' ? copy('Všechno', 'All') : safe(statusLabel(id)),
    count(id === 'all' ? records.length : counts.get(id) || 0),
  )).join('')
  const toolbar = h('<div class="library-tools"><label class="field library-search"><span class="library-sr-only">$0</span><input id="library-search" type="search" value="$1" placeholder="$0" autocomplete="off"></label><div class="toolbar library-filters" role="group" aria-label="$2">$3</div><span class="library-sr-only" id="library-results-feedback" role="status" aria-atomic="true"></span></div>',
    copy('Hledat v knihovně…', 'Search your library…'), safe(query), copy('Stav anime', 'Watch status'), filters)
  const term = searchableLibraryTitle(query)
  const matches = term ? records.filter(({ anime }) => searchableLibraryTitle(anime.title).includes(term)) : records
  const visible = filter === 'all' ? matches : matches.filter(({ entry }) => entry.status === filter)
  const discover = h('<a class="button button-ghost library-discover" href="#discover">$0 <span aria-hidden="true">→</span></a>',
    copy('Objevovat anime', 'Discover anime'))
  const results = (body) => h('<div id="library-results">$0</div>', body)

  if (!records.length) {
    return heading() + h('<section class="empty-state library-empty library-first-add"><h2>$0</h2><form id="library-first-add" class="library-first-form"><label class="field"><span>$1</span><input type="search" name="title" placeholder="$2" minlength="2" maxlength="100" required autocomplete="off"></label><button class="button button-primary" type="submit">$3</button></form><div class="library-empty-actions">$4</div></section>',
      copy('Jaké anime chceš přidat?', 'Which anime do you want to add?'), copy('Název anime', 'Anime title'),
      copy('Např. Naruto', 'E.g. Naruto'), copy('Najít v katalogu', 'Find in catalog'), discover)
  }
  const header = heading(true) + toolbar
  if (!visible.length && term) {
    return header + results(h('<section class="empty-state library-empty"><h2 tabindex="-1">$0</h2><p>$1</p><button type="button" class="button button-secondary" data-action="clear-library-search">$2</button></section>',
      copy('V knihovně jsme nic nenašli', 'No saved anime matches'),
      copy('Zkus jiný název nebo stavový filtr.', 'Try another title or watch status.'),
      copy('Vymazat hledání', 'Clear search')))
  }
  if (!visible.length) {
    const label = statusLabel(filter)
    const emptyTitle = label
      ? h(copy('V „$0“ zatím nic není', 'Nothing in “$0” yet'), safe(label))
      : copy('Tomuto filtru nic neodpovídá', 'Nothing matches this filter')
    return header + results(h('<section class="empty-state library-empty"><h2 tabindex="-1">$0</h2><p>$1</p><div class="library-empty-actions"><button type="button" class="button button-secondary" data-action="filter" data-id="all">$2</button>$3</div></section>',
      emptyTitle, copy('Ostatní záznamy najdeš pod filtrem Všechno.', 'Select All to see the rest of your library.'),
      copy('Zobrazit všechno', 'Show all'), discover))
  }

  const renderRecord = ({ anime, entry }, heading, shortcut) => {
    const title = safe(anime.title)
    const rating = entry.rating == null ? '' : h('<span class="library-rating"><span class="library-sr-only">$0</span>$1/$2</span>',
      copy('Hodnocení: ', 'Rating: '), count(entry.rating), count(10))
    const note = entry.note ? h('<p class="note library-note">$0</p>', safe(entry.note)) : ''
    const watched = entry.watched_episodes ?? 0
    const limit = episodeProgressLimit(anime)
    const total = anime.episodes === limit ? limit : null
    const tracking = entry.status === 'watching'
    const finish = tracking && total !== null ? h('<button type="button" class="button button-secondary library-finish" data-action="complete-progress" data-id="$0"$1>$2</button>', safe(anime.id), watched < limit ? ' hidden' : '', copy('Označit jako dokoukané', 'Mark completed')) : ''
    const increment = tracking ? h(
      '<button type="button" class="button button-secondary library-progress-increment" data-action="increment-progress" data-id="$0" aria-label="$1"$2>+1</button>',
      safe(anime.id), h(copy('+1 díl: $0', '+1 episode: $0'), title), watched >= limit ? ' disabled' : '',
    ) : ''
    const progress = tracking || entry.watched_episodes != null ? h(
      '<div class="library-progress"><p class="library-progress-count"><span aria-hidden="true">$0</span><strong aria-hidden="true">$1</strong><span class="library-sr-only">$2</span></p>$3</div>',
      copy('Zhlédnuté díly', 'Episodes watched'),
      total == null ? count(watched) : h('$0 / $1', count(watched), count(total)),
      safe(episodeProgressLabel(watched, total)), increment,
    ) : ''
    return h(
      '<article class="anime-card library-record$9" data-library-entry="$6"><div class="library-cover" aria-hidden="true">$0</div><div class="anime-card-body library-record-body"><$11 class="anime-title">$1</$11><div class="library-record-meta"><span class="status-chip library-status">$2</span><span class="anime-meta">$3</span>$4</div>$5</div><div class="entry-actions library-record-action">$10<button type="button" class="button button-secondary" data-action="edit" data-id="$6" aria-label="$7">$8</button></div>$13$12</article>',
      cover(anime), title, safe(statusLabel(entry.status)), safe(localizeGenre(anime.genre)), rating, shortcut ? '' : note,
      safe(anime.id), h(copy('Upravit $0', 'Edit $0'), title), copy('Upravit', 'Edit'),
      progress ? ' library-record-progress' : '', progress, heading, shortcut ? note : '', finish,
    )
  }
  const gallery = (group, heading = 'h2', shortcut = false) => h('<div class="watchlist-grid library-list">$0</div>',
    group.map(record => renderRecord(record, heading, shortcut)).join(''))
  const continuing = filter === 'all' && !term
    ? continueRecords(visible, {}, continuingIds ?? [])
    : []
  if (!continuing.length) return header + results(gallery(visible))

  const continuedIds = new Set(continuing.map(({ anime }) => anime.id))
  const remainder = visible.filter(({ anime }) => !continuedIds.has(anime.id))
  const next = h('<section class="library-section library-continue" aria-labelledby="library-continue-title"><h2 id="library-continue-title">$0</h2>$1</section>',
    copy('Pokračovat ve sledování', 'Continue watching'), gallery(continuing, 'h3', true))
  const rest = remainder.length ? h('<section class="library-section library-remainder" aria-labelledby="library-remainder-title"><h2 id="library-remainder-title">$0</h2>$1</section>',
    copy('Další anime v knihovně', 'More from your library'), gallery(remainder, 'h3')) : ''
  return header + results(next + rest)
}
