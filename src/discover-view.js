import './discover-view.css'

const arrowLeft = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3m0 0 4 4M3 8l4-4"/></svg>'
const arrowRight = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10m0 0-4-4m4 4-4 4"/></svg>'
const episodesPlural = new Intl.PluralRules('cs')

export function renderDiscover({ available, loading, remoteReady, isSignedIn, skippedCount, safe, h }) {
  const anime = available[0]
  const hasCard = anime && !loading && (!isSignedIn || remoteReady)
  const intro = h(
    '<header class="discover-intro"><div class="discover-heading"><h1 class="page-title" tabindex="-1">Objevovat</h1><p class="discover-catalog">Testovací katalog</p></div>$0</header>',
    hasCard ? '<p class="discover-gesture" id="discover-gesture">Tahem doleva přeskočíš, doprava uložíš.</p>' : '',
  )
  const view = (body) => h('<section class="discover-view">$0$1</section>', intro, body)

  if (loading) {
    return view('<div class="empty-state"><p role="status">Načítám knihovnu…</p></div>')
  }
  if (isSignedIn && !remoteReady) {
    return view('<div class="empty-state"><h2 tabindex="-1">Knihovna není dostupná</h2><p>Až se načte, můžu ti ukázat tituly, které v ní ještě nemáš.</p><button class="button button-secondary" type="button" data-action="refresh">Obnovit knihovnu</button></div>')
  }
  if (!anime) {
    const detail = skippedCount ? 'Přeskočené tituly můžeš projít znovu.' : 'Všechny tituly z testovacího katalogu už máš v knihovně.'
    return view(h(
      '<div class="empty-state"><h2 tabindex="-1">Další anime tu teď není</h2><p>$0</p>$1</div>',
      detail, skippedCount ? '<button class="button button-secondary" type="button" data-action="reset-skipped">Ukázat přeskočené znovu</button>' : '',
    ))
  }
  const tone = /^#[0-9a-f]{6}$/i.test(anime.accent || '') ? anime.accent : '#586f75'
  const unit = { one: 'díl', few: 'díly' }[episodesPlural.select(anime.episodes)] || 'dílů'
  return view(h(
    '<div class="discover-stage"><article class="discover-card" aria-labelledby="discover-title" aria-describedby="discover-gesture"><div class="discover-art" style="--discover-tone:$0" aria-hidden="true"><span class="discover-emblem"></span></div><div class="discover-content"><p class="anime-meta">$1 <span aria-hidden="true">·</span> $2 $3</p><h2 class="anime-title" id="discover-title">$4</h2><p class="discover-description">$5</p></div></article></div><div class="discover-actions"><button class="button button-secondary" type="button" data-action="skip">$6<span>Přeskočit</span></button><button class="button button-primary" type="button" data-action="save-discovery"><span>Do „Chci vidět“</span>$7</button></div>',
    tone, safe(anime.genre), safe(anime.episodes), unit, safe(anime.title), safe(anime.description), arrowLeft, arrowRight,
  ))
}
