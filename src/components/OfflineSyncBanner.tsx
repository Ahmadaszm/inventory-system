"use client"

import { useCallback, useEffect, useState } from "react"
import { countPending, isOnline, listPending, syncAll } from "@/lib/offlineQueue"

export function OfflineSyncBanner({
  sessionId,
  onSynced,
}: {
  sessionId?: string
  onSynced?: () => void
}) {
  const [online, setOnline] = useState(true)
  const [pending, setPending] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [msg, setMsg] = useState("")

  const refresh = useCallback(async () => {
    try {
      const n = await countPending(sessionId)
      setPending(n)
    } catch {
      setPending(0)
    }
  }, [sessionId])

  const runSync = useCallback(async () => {
    if (!isOnline() || syncing) return
    setSyncing(true)
    setMsg("")
    try {
      const { synced, failed } = await syncAll(sessionId)
      await refresh()
      if (synced > 0) {
        setMsg(`تمت مزامنة ${synced} عملية`)
        onSynced?.()
      }
      if (failed > 0) setMsg((m) => (m ? `${m} · فشل ${failed}` : `فشل مزامنة ${failed}`))
    } catch (e: any) {
      setMsg(e?.message || "خطأ في المزامنة")
    } finally {
      setSyncing(false)
    }
  }, [sessionId, syncing, refresh, onSynced])

  useEffect(() => {
    setOnline(isOnline())
    refresh()

    const onOn = () => {
      setOnline(true)
      runSync()
    }
    const onOff = () => setOnline(false)
    window.addEventListener("online", onOn)
    window.addEventListener("offline", onOff)

    const timer = setInterval(() => {
      if (isOnline()) runSync()
      else refresh()
    }, 30000)

    return () => {
      window.removeEventListener("online", onOn)
      window.removeEventListener("offline", onOff)
      clearInterval(timer)
    }
  }, [refresh, runSync])

  if (online && pending === 0 && !msg) return null

  return (
    <div
      className={`rounded-xl px-3 py-2 text-sm flex items-center justify-between gap-2 ${
        !online
          ? "bg-amber-50 border border-amber-300 text-amber-950"
          : pending > 0
            ? "bg-blue-50 border border-blue-300 text-blue-950"
            : "bg-emerald-50 border border-emerald-300 text-emerald-900"
      }`}
      role="status"
    >
      <div className="min-w-0">
        {!online ? (
          <p className="font-semibold">
            وضع بدون إنترنت — العد يُحفظ على الجهاز
            {pending > 0 ? ` (${pending} بانتظار المزامنة)` : ""}
          </p>
        ) : pending > 0 ? (
          <p className="font-semibold">
            {syncing ? "جاري المزامنة..." : `${pending} عملية بانتظار المزامنة`}
          </p>
        ) : (
          <p>{msg || "متصل"}</p>
        )}
        {msg && online && pending > 0 ? (
          <p className="text-xs opacity-80">{msg}</p>
        ) : null}
      </div>
      {online && pending > 0 && (
        <button
          type="button"
          disabled={syncing}
          onClick={runSync}
          className="shrink-0 text-xs font-bold px-3 py-1.5 rounded-lg bg-blue-600 text-white disabled:opacity-50"
        >
          {syncing ? "..." : "مزامنة الآن"}
        </button>
      )}
    </div>
  )
}

export async function getPendingForSession(sessionId: string) {
  return listPending(sessionId)
}
