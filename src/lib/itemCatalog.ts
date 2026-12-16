/**
 * Offline item catalog: sync when online, search locally when offline.
 */

import { arabicNormalize, searchTokens } from "@/lib/arabicSearch"

export type CatalogItem = {
  id: string
  sku: string
  nameAr: string
  nameEn?: string | null
  uom?: string | null
  internalId?: string | null
}

const LS_KEY = "zmzm-item-catalog-v1"
const LS_META = "zmzm-item-catalog-meta-v1"
const DB_NAME = "zmzm-catalog-v1"
const STORE = "items"
const DB_VERSION = 1

type Meta = { syncedAt: number; count: number }

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("no idb"))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: "id" })
        s.createIndex("sku", "sku", { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error("idb open failed"))
  })
}

function lsRead(): CatalogItem[] {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

function lsWrite(items: CatalogItem[]) {
  try {
    const slim = items.slice(0, 3000).map((i) => ({
      id: i.id,
      sku: i.sku,
      nameAr: i.nameAr,
      nameEn: i.nameEn || undefined,
      uom: i.uom || undefined,
      internalId: i.internalId || undefined,
    }))
    localStorage.setItem(LS_KEY, JSON.stringify(slim))
  } catch {}
}

function setMeta(m: Meta) {
  try {
    localStorage.setItem(LS_META, JSON.stringify(m))
  } catch {}
}

export function getCatalogMeta(): Meta | null {
  try {
    const raw = localStorage.getItem(LS_META)
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function saveCatalog(items: CatalogItem[]) {
  setMeta({ syncedAt: Date.now(), count: items.length })
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, "readwrite")
    const store = tx.objectStore(STORE)
    store.clear()
    for (const it of items) {
      store.put(it)
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  } catch {}
  lsWrite(items)
}

export async function loadCatalog(): Promise<CatalogItem[]> {
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, "readonly")
    const store = tx.objectStore(STORE)
    const rows: CatalogItem[] = await new Promise((resolve, reject) => {
      const req = store.getAll()
      req.onsuccess = () => resolve((req.result || []) as CatalogItem[])
      req.onerror = () => reject(req.error)
    })
    db.close()
    if (rows.length) return rows
  } catch {}
  return lsRead()
}

export async function syncCatalogFromServer(
  onProgress?: (n: number) => void
): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0
  const all: CatalogItem[] = []
  let cursor: string | null = null
  let guard = 0
  while (guard < 40) {
    guard++
    const url =
      "/api/items?catalog=1&take=1000" +
      (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")
    const res = await fetch(url)
    if (!res.ok) break
    const data = await res.json()
    const batch = (data.items || []) as CatalogItem[]
    all.push(...batch)
    onProgress?.(all.length)
    if (!data.hasMore || !data.nextCursor) break
    cursor = data.nextCursor
  }
  if (all.length) await saveCatalog(all)
  return all.length
}

/** Merge a batch of items into the existing catalog (keeps offline growing from online searches) */
export async function mergeCatalogItems(batch: CatalogItem[]): Promise<void> {
  if (!batch?.length) return
  const existing = await loadCatalog()
  const map = new Map<string, CatalogItem>()
  for (const it of existing) {
    if (it?.id) map.set(it.id, it)
    else if (it?.sku) map.set("sku:" + it.sku, it)
  }
  for (const it of batch) {
    if (!it) continue
    const key = it.id || ("sku:" + (it.sku || ""))
    if (!key || key === "sku:") continue
    map.set(key, {
      id: it.id || key,
      sku: it.sku || "",
      nameAr: it.nameAr || "",
      nameEn: it.nameEn,
      uom: it.uom,
      internalId: it.internalId,
    })
  }
  await saveCatalog(Array.from(map.values()))
}

function haystack(it: CatalogItem): string {
  return [it.sku, it.nameAr, it.nameEn || "", it.internalId || ""]
    .join(" ")
    .toLowerCase()
}

export async function searchCatalogLocal(q: string, limit = 40): Promise<CatalogItem[]> {
  const query = (q || "").trim()
  if (!query) return []
  const items = await loadCatalog()
  if (!items.length) return []

  const qLower = query.toLowerCase()
  const qNorm = arabicNormalize(query)
  const tokens = searchTokens(query).map((t) => t.toLowerCase())
  const dashRev = query.match(/^(\d+)-(\d+)$/)
  const skuVars = dashRev
    ? [query, `${dashRev[2]}-${dashRev[1]}`].map((s) => s.toLowerCase())
    : [qLower]

  const scored: { it: CatalogItem; score: number }[] = []
  for (const it of items) {
    const h = haystack(it)
    const sku = (it.sku || "").toLowerCase()
    let score = 0
    if (skuVars.some((v) => sku === v)) score += 100
    else if (skuVars.some((v) => sku.includes(v))) score += 50
    if (tokens.length >= 2) {
      if (tokens.every((t) => h.includes(t) || arabicNormalize(h).includes(t))) score += 30
      else continue
    } else {
      if (h.includes(qLower) || arabicNormalize(h).includes(qNorm)) score += 20
      else continue
    }
    scored.push({ it, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((s) => s.it)
}
