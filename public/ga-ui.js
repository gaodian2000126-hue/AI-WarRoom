// Layout only. The original controls handle room changes, uploads and dispatch.
(() => {
  const get = id => document.getElementById(id)
  const shell = document.querySelector('.wr-shell')
  const narrow = matchMedia('(max-width: 760px)')
  const workbench = () => document.body.classList.contains('workbench-mode')
  const menus = [get('gaAt'), get('gaSpeak')]
  get('btnEmoji').addEventListener('click', closeMenus)
  get('gaSpeak').title = '选择一位成员立即接话'
  function closeMenus() {
    for (const b of menus) b.setAttribute('aria-expanded', 'false')
  }
  function visibility() {
    get('btnToggleDrawer').setAttribute('aria-expanded', String(!workbench() && !shell.classList.contains('drawer-collapsed')))
    get('gaNav').setAttribute('aria-expanded', String(narrow.matches ? shell.classList.contains('show-nav') : !shell.classList.contains('hide-nav')))
  }
  function hideNav() {
    shell.classList.remove('show-nav')
    visibility()
  }
  function closeMembers() {
    shell.classList.add('drawer-collapsed')
    visibility()
  }
  function reset() {
    closeMenus()
    hideNav()
    closeMembers()
  }
  for (const id of ['btnToggleTheme','navAgents','btnAttach','btnEmoji','btnNewRoom','btnOpenConfig','navChats']) {
    get(id).setAttribute('aria-label',get(id).title)
  }
  get('btnSend').title='发送 (Enter) · 换行 (Shift + Enter)'
  get('btnToggleDrawer').setAttribute('aria-controls','rightDrawer')
  get('gaNav').onclick = () => {
    shell.classList.toggle(narrow.matches ? 'show-nav' : 'hide-nav')
    if (narrow.matches && shell.classList.contains('show-nav')) get('roomSearch').focus()
    visibility()
  }
  get('navChats').onclick = () => get('roomSearch').focus()
  get('navAgents').addEventListener('click', hideNav)
  get('btnOpenConfig').addEventListener('click', hideNav)
  get('gaClose').onclick = () => { closeMembers(); get('btnToggleDrawer').focus() }
  get('btnToggleDrawer').addEventListener('click', () => {
    if (workbench()) {
      get('btnCloseWorkbench').click()
      shell.classList.remove('drawer-collapsed')
    }
    hideNav()
    visibility()
  })
  get('roomList').addEventListener('click', hideNav)
  document.addEventListener('click', event => {
    const b = event.target.closest('#gaAt, #gaSpeak')
    const show = b && b.getAttribute('aria-expanded') !== 'true'
    closeMenus()
    if (show) {
      b.setAttribute('aria-expanded', 'true')
      if (!event.detail) get(b.getAttribute('aria-controls')).querySelector('button')?.focus()
    }
    if (!event.target.closest('#gaSide,#gaNav')) hideNav()
  })
  document.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || document.querySelector("dialog[open]")) return
    if (e.target.matches('.conv-item, .member-item') && ['Enter',' '].includes(e.key)) {
      e.preventDefault()
      e.target.click()
    }
    if (e.key !== 'Escape') return
    const modal = document.querySelector('.modal-backdrop:not(.hidden)')
    const menu = menus.find(b => b.getAttribute('aria-expanded') === 'true')
    if (!get('imgLightbox').classList.contains('hidden')) get('imgLightbox').click()
    else if (modal) modal.querySelector('[data-close]')?.click()
    else if (menu) { closeMenus(); menu.focus() }
    else if (!get('emojiPop').classList.contains('hidden')) get('btnEmoji').click()
    else if (shell.classList.contains('show-nav')) { hideNav(); get('gaNav').focus() }
    else if (workbench()) get('btnCloseWorkbench').click()
    else if (!shell.classList.contains('drawer-collapsed')) get('gaClose').click()
  })
  function enableKeyboard() {
    for (const el of document.querySelectorAll('.conv-item, .member-item')) {
      el.tabIndex = 0
      if (el.matches('.conv-item')) {
        el.setAttribute('role','button')
        el.setAttribute('aria-current',String(el.classList.contains('active')))
        el.title = el.querySelector('.conv-name')?.textContent || ''
      }
    }
    get('currentRoomName').title = get('currentRoomName').textContent
  }
  const listWatcher = new MutationObserver(enableKeyboard)
  for (const id of ['roomList','memberList']) listWatcher.observe(get(id),{childList:true})
  new MutationObserver(visibility).observe(document.body,{attributes:true,attributeFilter:['class']})
  narrow.addEventListener('change',hideNav)
  reset()
  enableKeyboard()
})()
