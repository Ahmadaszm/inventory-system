/**
 * Local cache of barcode/SKU → item name so names show offline
 * after the item was seen at least once while online.
 */

export type CachedItem = {
  sku: string
  nameAr: string
  nameEn?: string
  qrCode: string
  updatedAt: number
}

const LS_KEY = "zmzm-item-cache-v1"
const MAX_ENTRIES = 5000

function readAll(): Record<string, CachedItem> {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return {}
    const obj = JSON.parse(raw)
    return obj && typeof obj === "object" ? obj : {}
  } catch {
    return {}
  }
}

function writeAll(map: Record<string, CachedItem>) {
  try {
    const keys = Object.keys(map)
    if (keys.length > MAX_ENTRIES) {
      const sorted = keys
        .map((k) => ({ k, t: map[k].updatedAt || 0 }))
        .sort((a, b) => a.t - b.t)
      for (let i = 0; i < keys.length - MAX_ENTRIES; i++) {
        delete map[sorted[i].k]
      }
    }
    localStorage.setItem(LS_KEY, JSON.stringify(map))
  } catch {
    /* quota / private mode */
  }
}

function normalizeKey(code: string): string {
  return String(code || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .toUpperCase()
}

export function cacheItem(item: {
  sku?: string
  nameAr?: string
  nameEn?: string
  qrCode?: string
}) {
  if (typeof window === "undefined") return
  const sku = String(item.sku || "").trim()
  const nameAr = String(item.nameAr || "").trim()
  if (!sku && !item.qrCode) return
  if (!nameAr) return

  const map = readAll()
  const entry: CachedItem = {
    sku: sku || String(item.qrCode || ""),
    nameAr,
    nameEn: item.nameEn,
    qrCode: String(item.qrCode || sku),
    updatedAt: Date.now(),
  }

  const keys = new Set<string>()
  if (item.qrCode) keys.add(normalizeKey(item.qrCode))
  if (sku) keys.add(normalizeKey(sku))
  for (const k of Array.from(keys)) {
    if (k.includes("-")) {
      const parts = k.split("-")
      if (parts.length === 2 && parts[0] && parts[1]) {
        keys.add(parts[1] + "-" + parts[0])
      }
    }
  }

  for (const k of keys) {
    if (k) map[k] = entry
  }
  writeAll(map)
}

export function lookupCachedItem(code: string): CachedItem | null {
  if (typeof window === "undefined") return null
  const key = normalizeKey(code)
  if (!key) return null
  const map = readAll()
  if (map[key]) return map[key]
  if (key.includes("-")) {
    const parts = key.split("-")
    if (parts.length === 2) {
      const rev = parts[1] + "-" + parts[0]
      if (map[rev]) return map[rev]
    }
  }
  return null
}
