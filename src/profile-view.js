import './profile-view.css'
import { currentLocale, tr } from './i18n.js'

const emptyAvatar = '<svg aria-hidden="true" focusable="false" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="16" cy="12" r="4.25"/><path d="M7.5 26v-1a8.5 8.5 0 0 1 17 0v1"/></svg>'
const localImage = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/

export function renderProfile({ mode, bio = '', avatar = null, busy = false, processing = false }, safe, h) {
  const copy = (cs, en) => safe(tr(cs, en))
  const close = h('<button type="button" class="button button-secondary" data-action="close">$0</button>', copy('Zavřít', 'Close'))
  const header = h('<header class="profile-header"><div><h2 id="private-profile-title" tabindex="-1">$0</h2><p id="private-profile-description">$1</p></div>$2</header>',
    copy('Můj profil', 'My profile'), copy('Profilovou fotku a bio vidíš jen ty.', 'Only you can see your profile picture and bio.'),
    mode === 'ready' ? '' : close)
  const status = (message = '', error = false) => h('<p class="status-message profile-status" role="status" aria-atomic="true" data-profile-status$0>$1</p>',
    error ? ' data-error="true"' : '', message)

  if (mode === 'loading') return header + status(copy('Načítám profil…', 'Loading your profile…'))
  if (mode === 'error') {
    return header + status(copy('Profil se nepodařilo načíst.', 'We couldn’t load your profile.'), true) +
      h('<button type="button" class="button button-secondary" data-action="profile-retry">$0</button>', copy('Zkusit znovu', 'Try again'))
  }

  const preview = typeof avatar === 'string' && avatar.length <= 65559 && localImage.test(avatar) ? avatar : ''
  const image = h('<div class="profile-avatar-preview"><img id="profile-avatar-image" alt="$0" width="80" height="80"$1><div id="profile-avatar-empty" role="img" aria-label="$2"$3>$4</div></div>',
    copy('Náhled profilové fotky', 'Profile picture preview'),
    preview ? h(' src="$0"', safe(preview)) : ' hidden',
    copy('Bez profilové fotky', 'No profile picture'), preview ? ' hidden' : '', emptyAvatar)
  const locked = busy || processing
  const avatarControls = h('<section class="profile-avatar-field" aria-labelledby="profile-avatar-title">$0<div class="profile-avatar-copy"><h3 id="profile-avatar-title">$1</h3><div class="profile-avatar-actions"><label class="button button-secondary profile-file" for="profile-avatar-file"><span>$2</span><input id="profile-avatar-file" name="avatar" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" aria-describedby="profile-avatar-help"$3></label><button type="button" class="button button-ghost profile-remove" data-action="profile-remove-avatar"$4$3>$5</button></div><p id="profile-avatar-help" class="profile-help">$6</p></div></section>',
    image, copy('Profilová fotka', 'Profile picture'), copy('Vybrat fotku', 'Choose photo'),
    locked ? ' disabled' : '', preview ? '' : ' hidden', copy('Odebrat fotku', 'Remove photo'), copy('JPG, PNG nebo WebP.', 'JPG, PNG or WebP.'))
  const text = typeof bio === 'string' ? bio : ''
  const count = new Intl.NumberFormat(currentLocale).format(Array.from(text).length)
  const bioField = h('<div class="profile-bio"><label for="profile-bio">$0</label><textarea id="profile-bio" name="bio" rows="3" aria-describedby="profile-bio-help profile-bio-count"$1>$2</textarea><div class="profile-bio-details"><p id="profile-bio-help" class="profile-help">$3</p><p id="profile-bio-count" class="profile-help" data-profile-count>$4 / 160</p></div></div>',
    copy('Krátké bio', 'Short bio'), busy ? ' readonly' : '', safe(text),
    copy('Nepovinné, nejvýš 160 znaků.', 'Optional, up to 160 characters.'), safe(count))
  const actions = h('<div class="profile-actions"><button type="button" class="button button-secondary" data-action="close">$0</button><button type="submit" class="button button-primary"$1>$2</button></div>',
    copy('Zrušit', 'Cancel'), locked ? ' aria-disabled="true"' : '',
    busy ? copy('Ukládám…', 'Saving…') : copy('Uložit profil', 'Save profile'))
  return header + h('<form id="private-profile-form">$0$1$2$3</form>',
    avatarControls, bioField, status(processing ? copy('Připravuji fotku…', 'Preparing your photo…') : ''), actions)
}
