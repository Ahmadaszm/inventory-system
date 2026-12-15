/* ZMZM Inventory — resilient SW for slow/mobile (3G) networks */
const CACHE = "zmzm-shell-v5"
const PRECACHE = ["/", "/login", "/manifest.json", "/logo.svg", "/offline.html"]

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        Promise.all(
          PRECACHE.map((url) =>
            cache.add(url).catch(() => {
              /* ignore individual failures on slow 3G */
            })
          )
        )
      )
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  )
})

function networkWithTimeout(request, ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer))
}

async function cachePut(req, res) {
  try {
    if (!res || !res.ok) return
    const cache = await caches.open(CACHE)
    await cache.put(req, res.clone())
  } catch {
    /* ignore quota */
  }
}

async function offlineFallback(req) {
  let cached = await caches.match(req)
  if (cached) return cached

  try {
    const u = new URL(req.url)
    if (u.search) {
      cached = await caches.match(u.pathname)
      if (cached) return cached
    }
  } catch {}

  cached = await caches.match("/")
  if (cached) return cached

  cached = await caches.match("/offline.html")
  if (cached) return cached

  return new Response(
    "<!DOCTYPE html><html lang=ar dir=rtl><body style='font-family:sans-serif;padding:2rem;text-align:center'><h1>لا يوجد اتصال</h1><p>أعد المحاولة عند توفر الشبكة</p><button onclick='location.reload()'>إعادة</button></body></html>",
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  )
}

self.addEventListener("fetch", (event) => {
  const req = event.request
  if (req.method !== "GET") return

  let url
  try {
    url = new URL(req.url)
  } catch {
    return
  }

  if (url.origin !== self.location.origin) return

  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/_next/") ||
    url.pathname.includes("auth")
  ) {
    return
  }

  const acceptsHtml = (req.headers.get("accept") || "").includes("text/html")
  if (req.mode === "navigate" || acceptsHtml) {
    // 25s — avoid false offline on slow 3G
    event.respondWith(
      networkWithTimeout(req, 25000)
        .then((res) => {
          if (res && res.ok) cachePut(req, res)
          return res
        })
        .catch(() => offlineFallback(req))
    )
    return
  }

  if (
    url.pathname.match(/\.(js|css|svg|png|jpg|jpeg|webp|woff2?|ico)$/) ||
    url.pathname === "/manifest.json"
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const network = fetch(req)
          .then((res) => {
            if (res && res.ok) cachePut(req, res)
            return res
          })
          .catch(() => cached)
        return cached || network
      })
    )
  }
})

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting()
  }
})
