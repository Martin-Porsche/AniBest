import './catalog-filters.css'

const genres = [
  ['all', 'Všechny žánry'], ['action', 'Akční'], ['adventure', 'Dobrodružné'],
  ['comedy', 'Komedie'], ['drama', 'Drama'], ['fantasy', 'Fantasy'], ['horror', 'Horor'],
  ['mystery', 'Mystérium'], ['romance', 'Romantika'], ['science-fiction', 'Sci-fi'],
  ['slice-of-life', 'Ze života'], ['sports', 'Sport'],
]
const ages = [['all', 'Všechna dostupná'], ['G', 'G · Pro všechny'], ['PG', 'PG · S dohledem'], ['R', 'R · Omezené publikum']]
const sorts = [['recommended', 'Pro tebe'], ['popular', 'Podle popularity'], ['recent', 'Od nejnovějších'], ['rated', 'Nejlépe hodnocené']]
const sliders = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 5.5h12m-12 7h12"/><path d="M7 3.5v4m4 3v4" stroke-width="2"/></svg>'
const chevron = '<svg class="catalog-filter-chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>'

function choice(options, value) {
  return options.some(([id]) => id === value) ? value : options[0][0]
}

function field(key, label, options, value) {
  const choices = options.map(([id, name]) =>
    '<option value="' + id + '"' + (id === value ? ' selected' : '') + '>' + name + '</option>').join('')
  return '<label class="catalog-filter-field"><span>' + label + '</span><select data-catalog-filter="' + key + '">' + choices + '</select></label>'
}

export function renderCatalogAge(rating) {
  return ages.slice(1).some(([code]) => code === rating)
    ? '<span class="catalog-age-code">Kitsu: ' + rating + '</span>' : ''
}

const frontGenres = ['all', 'action', 'fantasy', 'comedy']
const directGenres = [
  ...frontGenres.map((id) => genres.find(([value]) => value === id)),
  ...genres.filter(([id]) => !frontGenres.includes(id)),
]

export function renderDiscoverGenres(selectedGenre = 'all') {
  const selected = choice(genres, selectedGenre)
  const buttons = directGenres.map(([id, name]) =>
    '<button class="button button-secondary catalog-genre" type="button" data-action="discover-genre" data-id="' + id
    + '" aria-pressed="' + (selected === id) + '"' + (id === 'all' ? ' aria-label="Všechny žánry"' : '')
    + '>' + (id === 'all' ? 'Všechny' : name) + '</button>').join('')
  return '<div class="catalog-genres" role="group" aria-label="Žánry anime" data-discover-genre-list>' + buttons + '</div>'
}

export function renderCatalogFilters(filters = {}, scope = 'discover', options = {}) {
  const search = scope === 'search'
  const genre = choice(genres, filters?.genre)
  const age = choice(ages, filters?.age)
  const sort = choice(sorts, filters?.sort)
  const active = Number(age !== 'all') + Number(search ? genre !== 'all' : sort !== 'recommended')
  const count = search
    ? (active === 1 ? '1 filtr' : active === 2 ? '2 filtry' : '0 filtrů')
    : (active === 1 ? '1 změna' : active === 2 ? '2 změny' : 'Výchozí')
  const reset = active
    ? '<button class="button button-ghost catalog-filter-reset" type="button" data-action="reset-catalog-filters">'
      + (search ? 'Obnovit výchozí' : 'Obnovit výchozí nastavení') + '</button>' : ''
  return '<details class="catalog-filters" data-catalog-filters="' + (search ? 'search' : 'discover') + '"' + (options?.open ? ' open' : '') + '>'
    + '<summary class="catalog-filter-summary" data-catalog-filter-toggle><span class="catalog-filter-label">' + sliders
    + '<span>' + (search ? 'Filtry' : 'Další nastavení') + '</span></span>'
    + '<span class="catalog-filter-count' + (active ? ' is-active' : '') + '">' + count + '</span>' + chevron + '</summary>'
    + '<div class="catalog-filter-controls">' + (search ? field('genre', 'Žánr', genres, genre) : '')
    + field('age', 'Věkové označení Kitsu', ages, age) + (search ? '' : field('sort', 'Řazení', sorts, sort)) + '</div>' + reset + '</details>'
}
