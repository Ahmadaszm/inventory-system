/**
 * Offline count queue — IndexedDB + localStorage fallback.
 * Counts are saved locally when offline and synced when connectivity returns.
 */

export type PendingCount = {
  id: string
  sessionId: string
  qrCode: string
  countedQty: number
  unit: "PCS" | "KG"
  mode: "add" | "replace"
  notes?: string
  clientEventId: string
  createdAt: number
  itemName?: string
  itemSku?: string
  status: "pending" | "syncing" | "failed"
  lastError?: string
  attempts: number
}

const DB_NAME = "zmzm-offline-v1"
const STORE = "pendingCounts"
const DB_VERSION = 1
const LS_KEY = "zmzm-pending-counts-v1"

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" })
        store.createIndex("sessionId", "sessionId", { unique: false })
        store.createIndex("status", "status", { unique: false })
        store.createIndex("createdAt", "createdAt", { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error("IDB open failed"))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error("aborted"))
  })
}

function lsRead(): PendingCount[] {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

function lsWrite(rows: PendingCount[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(rows))
  } catch {
    /* quota */
  }
}

export async function enqueueCount(
  item: Omit<PendingCount, "status" | "attempts" | "lastError">
): Promise<PendingCount> {
  const row: PendingCount = {
    ...item,
    status: "pending",
    attempts: 0,
  }
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, "readwrite")
    tx.objectStore(STORE).put(row)
    await txDone(tx)
    db.close()
  } catch {
    const all = lsRead().filter((r) => r.id !== row.id)
    all.push(row)
    lsWrite(all)
  }
  return row
}

export async function listPending(sessionId?: string): Promise<PendingCount[]> {
  let rows: PendingCount[] = []
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, "readonly")
    const store = tx.objectStore(STORE)
    rows = await new Promise((resolve, reject) => {
      const req = store.getAll()
      req.onsuccess = () => resolve((req.result || []) as PendingCount[])
      req.onerror = () => reject(req.error)
    })
    await txDone(tx)
    db.close()
  } catch {
    rows = lsRead()
  }
  try {
    const ls = lsRead()
    const ids = new Set(rows.map((r) => r.id))
    for (const r of ls) {
      if (!ids.has(r.id)) rows.push(r)
    }
  } catch {}
  const filtered = sessionId ? rows.filter((r) => r.sessionId === sessionId) : rows
  return filtered.sort((a, b) => a.createdAt - b.createdAt)
}

export async function countPending(sessionId?: string): Promise<number> {
  const rows = await listPending(sessionId)
  return rows.filter((r) => r.status === "pending" || r.status === "failed").length
}

export async function updatePending(
  id: string,
  patch: Partial<PendingCount>
): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, "readwrite")
    const store = tx.objectStore(STORE)
    const existing: PendingCount | undefined = await new Promise((resolve, reject) => {
      const req = store.get(id)
      req.onsuccess = () => resolve(req.result as PendingCount | undefined)
      req.onerror = () => reject(req.error)
    })
    if (existing) {
      store.put({ ...existing, ...patch })
    }
    await txDone(tx)
    db.close()
  } catch {
    const all = lsRead()
    const i = all.findIndex((r) => r.id === id)
    if (i >= 0) {
      all[i] = { ...all[i], ...patch }
      lsWrite(all)
    }
  }
}

export async function removePending(id: string): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, "readwrite")
    tx.objectStore(STORE).delete(id)
    await txDone(tx)
    db.close()
  } catch {}
  try {
    lsWrite(lsRead().filter((r) => r.id !== id))
  } catch {}
}

export function isOnline(): boolean {
  if (typeof navigator === "undefined") return true
  return navigator.onLine
}

export async function syncOne(row: PendingCount): Promise<{ ok: boolean; error?: string }> {
  await updatePending(row.id, { status: "syncing" })
  try {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        qrCode: row.qrCode,
        sessionId: row.sessionId,
        countedQty: row.countedQty,
        clientEventId: row.clientEventId,
        mode: row.mode,
        unit: row.unit,
        notes: row.notes,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const msg = data.error || `HTTP ${res.status}`
      await updatePending(row.id, {
        status: "failed",
        lastError: msg,
        attempts: (row.attempts || 0) + 1,
      })
      return { ok: false, error: msg }
    }
    await removePending(row.id)
    return { ok: true }
  } catch (e: any) {
    const msg = e?.message || "network error"
    await updatePending(row.id, {
      status: "failed",
      lastError: msg,
      attempts: (row.attempts || 0) + 1,
    })
    return { ok: false, error: msg }
  }
}

export async function syncAll(
  sessionId?: string,
  onProgress?: (done: number, total: number, last?: PendingCount) => void
): Promise<{ synced: number; failed: number }> {
  if (!isOnline()) return { synced: 0, failed: 0 }
  const rows = (await listPending(sessionId)).filter(
    (r) => r.status === "pending" || r.status === "failed"
  )
  let synced = 0
  let failed = 0
  for (let i = 0; i < rows.length; i++) {
    if (!isOnline()) break
    const result = await syncOne(rows[i])
    if (result.ok) synced++
    else failed++
    onProgress?.(i + 1, rows.length, rows[i])
  }
  return { synced, failed }
}

export function pendingToHistoryRows(rows: PendingCount[]) {
  return rows.map((r) => ({
    id: `pending-${r.id}`,
    recordId: `pending-${r.id}`,
    qr: r.qrCode,
    status: "PENDING_SYNC",
    qty: r.countedQty,
    unit: r.unit,
    mode: r.mode,
    time: new Date(r.createdAt).toLocaleTimeString("ar-EG"),
    item: r.itemName || r.itemSku || r.qrCode,
    sku: r.itemSku || "",
    countedBy: "محلي (بانتظار المزامنة)",
    totalForItem: r.countedQty,
    qtyPcs: r.unit === "PCS" ? r.countedQty : 0,
    qtyKg: r.unit === "KG" ? r.countedQty : 0,
    stepIndex: 0,
    pending: true,
    pendingId: r.id,
    pendingStatus: r.status,
  }))
}
