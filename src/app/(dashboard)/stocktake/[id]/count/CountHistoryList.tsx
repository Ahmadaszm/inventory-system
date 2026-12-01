"use client"

type Step = {
  id?: string
  qty: number | string
  unit?: string
  mode?: string
  time?: string
  countedAt?: string
  item?: string
  sku?: string
  qr?: string
  totalForItem?: number | string
  qtyPcs?: number
  qtyKg?: number
  recordId?: string
  stepIndex?: number
}

export function CountHistoryList({
  groups,
  onEditStep,
  onDelete,
  onRefresh,
}: {
  groups: [string, Step[]][]
  /** Edit a single مشتاح (step). stepIndex is oldest-first (مشتاح 1 = 0). */
  onEditStep: (h: Step, stepIndex: number, step: Step) => void
  onDelete: (h: Step) => void
  onRefresh: () => void
}) {
  return (
    <div className="bg-white rounded-2xl shadow-sm p-3">
      <div className="flex justify-between items-center mb-2">
        <h2 className="font-bold text-slate-800">سجل الجرد</h2>
        <button type="button" onClick={onRefresh} className="text-sm text-[#9B1B1E]">
          تحديث
        </button>
      </div>
      {groups.length === 0 ? (
        <p className="text-sm text-slate-500 py-4 text-center">لا توجد عمليات بعد</p>
      ) : (
        <ul className="space-y-2 max-h-96 overflow-y-auto">
          {groups.map(([key, steps]) => {
            const h = steps[0]
            const ordered = [...steps].sort((a, b) => {
              const ta = a.time || a.countedAt || ""
              const tb = b.time || b.countedAt || ""
              return String(ta).localeCompare(String(tb))
            })
            const totalLabel =
              Number(h.qtyPcs) > 0 && Number(h.qtyKg) > 0
                ? `${h.qtyPcs} قطعة + ${h.qtyKg} كجم`
                : Number(h.qtyKg) > 0
                  ? `${h.qtyKg} كجم`
                  : `${h.totalForItem ?? h.qty}`
            const unitLabel = (u: string | undefined, q: number | string) =>
              u === "KG" ? `${q} كجم` : `${q} قطعة`
            return (
              <li key={key} className="border rounded-xl p-3 bg-slate-50">
                <div className="flex justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-sm truncate">{h.item}</p>
                    <p className="text-xs text-slate-500 font-mono" dir="ltr">
                      {h.sku || h.qr}
                    </p>
                    {ordered.length > 1 ? (
                      <ul className="mt-2 space-y-1 border-t border-slate-200 pt-2">
                        {ordered.map((s, i) => (
                          <li
                            key={s.id || `${key}-${i}`}
                            className="flex justify-between items-center gap-2 text-xs text-slate-700"
                          >
                            <span className="min-w-0">
                              المشتاح {i + 1}
                              {s.time ? (
                                <span className="text-slate-400 mr-1"> · {s.time}</span>
                              ) : null}
                            </span>
                            <span className="font-bold text-slate-900 shrink-0">
                              {unitLabel(s.unit, s.qty)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                onEditStep(
                                  h,
                                  typeof s.stepIndex === "number" ? s.stepIndex : i,
                                  s
                                )
                              }
                              className="text-[11px] px-2 py-0.5 rounded-lg border bg-white shrink-0"
                            >
                              تعديل
                            </button>
                          </li>
                        ))}
                        <li className="flex justify-between text-sm font-bold text-[#9B1B1E] pt-1 border-t border-dashed border-slate-200">
                          <span>الإجمالي</span>
                          <span>{totalLabel}</span>
                        </li>
                      </ul>
                    ) : (
                      <div className="flex items-center justify-between mt-1 gap-2">
                        <p className="text-sm font-bold text-[#9B1B1E]">{totalLabel}</p>
                        <button
                          type="button"
                          onClick={() => onEditStep(h, 0, ordered[0] || h)}
                          className="text-xs px-2 py-1 rounded-lg border bg-white"
                        >
                          تعديل
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onDelete(h)}
                      className="text-xs px-2 py-1 rounded-lg border border-red-200 text-red-700 bg-white"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
