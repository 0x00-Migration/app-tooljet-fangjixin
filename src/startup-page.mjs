// Loading a second top-level document can close the only Dopame window that owns
// this backend. Boot the original ToolJet document in the existing window.
export const startupPage = state => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><title>ToolJet</title></head><body>
<main style="font:16px system-ui;max-width:38em;margin:15vh auto"><h1>ToolJet</h1><p role="status">${state}</p></main>
<script>
const startup = document.querySelector('main')
const startupStatus = startup.querySelector('[role=status]')
const path = location.pathname.replace(/^\\/app\\/tooljet(?:\\/|$)/, '/') + location.search + location.hash
const healthPath = /^\\/dopame-ent(?:[\\/?#]|$)/.test(path) ? '/dopame-ent/health' : '/api/health'
let mounting = false
async function loadToolJet() {
  const response = await fetch(path, { headers: { Accept: 'text/html' }, cache: 'no-store' })
  if (!response.ok) throw new Error('ToolJet page unavailable')
  const page = new DOMParser().parseFromString(await response.text(), 'text/html')
  const app = page.getElementById('app')
  if (!app) throw new Error('ToolJet is still starting')
  mounting = true
  if (path !== location.pathname + location.search + location.hash) history.replaceState(null, '', path)
  document.documentElement.lang = page.documentElement.lang
  for (const element of page.head.querySelectorAll('base,meta,style,link')) {
    document.head.appendChild(document.importNode(element, true))
  }
  document.body.replaceChildren(startup, document.importNode(app, true))
  for (const original of page.querySelectorAll('script')) {
    const script = document.createElement('script')
    const src = original.getAttribute('src')
    if (original.type) script.type = original.type
    if (src) {
      await new Promise((resolve, reject) => {
        script.onload = resolve
        script.onerror = () => reject(new Error('Could not load ' + src))
        script.src = new URL(src, location.origin + '/').href
        document.head.appendChild(script)
      })
    } else if (original.textContent) {
      script.textContent = original.textContent
      document.head.appendChild(script)
    }
  }
  startup.remove()
}
let failures = 0
async function poll() {
  try {
    const r = await fetch(healthPath, { cache: 'no-store' })
    if (r.ok) { await loadToolJet(); return }
    const status = await r.json()
    startupStatus.textContent = status.state
    if (status.failed) return
    failures = 0
  } catch (error) {
    // A script may already have executed. Retrying the mount would execute it again.
    if (mounting || ++failures >= 3) {
      startupStatus.textContent = 'ToolJet could not load. Reopen the app. ' + String(error.message || error)
      if (mounting) document.body.replaceChildren(startup)
      return
    }
  }
  setTimeout(poll, 1200)
}
poll()
</script></body></html>`
