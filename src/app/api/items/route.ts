import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasPermission } from "@/lib/auth/options"
import prisma from "@/lib/prisma"

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // Lightweight catalog dump for offline search on devices
  const catalogMode = req.nextUrl.searchParams.get("catalog") === "1"
  if (catalogMode) {
    const cursor = req.nextUrl.searchParams.get("cursor") || undefined
    const take = Math.min(2000, Math.max(100, parseInt(req.nextUrl.searchParams.get("take") || "1000", 10) || 1000))
    const rows = await prisma.item.findMany({
      where: { isActive: true },
      select: {
        id: true,
        sku: true,
        nameAr: true,
        nameEn: true,
        uom: true,
        internalId: true,
      },
      orderBy: { id: "asc" },
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    const hasMore = rows.length > take
    const items = hasMore ? rows.slice(0, take) : rows
    const nextCursor = hasMore ? items[items.length - 1]?.id : null
    return NextResponse.json({
      items,
      nextCursor,
      hasMore,
    })
  }

  const {
    arabicNormalize,
    arabicSearchVariants,
    searchTokens,
    scoreItemSearch,
  } = await import("@/lib/arabicSearch")

  const q = (req.nextUrl.searchParams.get("q") || "").trim()
  const variants = q ? arabicSearchVariants(q) : []
  const qNorm = arabicNormalize(q)
  const tokens = q ? searchTokens(q) : []

  // Dash-code reverse: 30-150540 ↔ 150540-30 (common on printed labels)
  const dashRev = q.match(/^(\d+)-(\d+)$/)
  const skuVariants = dashRev ? [q, `${dashRev[2]}-${dashRev[1]}`] : q ? [q] : []

  // Build field OR helper for a single token/variant
  const fieldContains = (v: string) => [
    { sku: { contains: v, mode: "insensitive" as const } },
    { nameAr: { contains: v, mode: "insensitive" as const } },
    { nameEn: { contains: v, mode: "insensitive" as const } },
    { internalId: { contains: v, mode: "insensitive" as const } },
    { model: { contains: v, mode: "insensitive" as const } },
    { size: { contains: v, mode: "insensitive" as const } },
    { color: { contains: v, mode: "insensitive" as const } },
  ]

  // Multi-token: require each token (or a short synonym set) via AND of ORs
  // so DB already narrows to candidates that can satisfy AND logic.
  let whereExtra: Record<string, unknown> = {}
  if (tokens.length >= 2) {
    const andParts = tokens.slice(0, 5).map((t) => {
      const vars = arabicSearchVariants(t).slice(0, 8)
      return { OR: vars.flatMap((v) => fieldContains(v)) }
    })
    whereExtra = { AND: andParts }
  } else if (variants.length > 0) {
    whereExtra = { OR: variants.flatMap((v) => fieldContains(v)) }
  }

  // Exact SKU / internalId hit (including reversed dash form) — highest priority
  let exactItems: Awaited<ReturnType<typeof prisma.item.findMany>> = []
  if (skuVariants.length) {
    exactItems = await prisma.item.findMany({
      where: {
        isActive: true,
        OR: [
          { sku: { in: skuVariants } },
          { internalId: { in: skuVariants } },
        ],
      },
      include: { category: true, brand: true, _count: { select: { cartons: true } } },
      take: 20,
    })
  }

  let items = await prisma.item.findMany({
    where: {
      isActive: true,
      ...whereExtra,
    },
    include: { category: true, brand: true, _count: { select: { cartons: true } } },
    orderBy: { sku: "asc" },
    take: q ? 250 : 500,
  })

  // Fallback: broader load then in-memory filter (covers synonym / normalize edge cases)
  if (q && items.length === 0 && exactItems.length === 0) {
    items = await prisma.item.findMany({
      where: { isActive: true },
      include: { category: true, brand: true, _count: { select: { cartons: true } } },
      orderBy: { sku: "asc" },
      take: 900,
    })
  }

  if (qNorm) {
    const scored = items
      .map((it) => ({ it, score: scoreItemSearch(it, q) }))
      .filter(({ score }) => score > 0)

    // Merge exact SKU matches at the top
    const seen = new Set<string>()
    const merged: typeof items = []
    for (const it of exactItems) {
      if (!seen.has(it.id)) {
        seen.add(it.id)
        merged.push(it)
      }
    }
    for (const { it } of scored.sort((a, b) => b.score - a.score)) {
      if (!seen.has(it.id)) {
        seen.add(it.id)
        merged.push(it)
      }
    }
    items = merged.slice(0, 40)
  } else if (exactItems.length) {
    items = exactItems
  }

  return NextResponse.json({ items })
}

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "يجب تسجيل الدخول" }, { status: 401 })

    const user = session.user as any
    if (!hasPermission(user.role, "items:write") && !hasPermission(user.role, "*")) {
      return NextResponse.json({ error: "ليس لديك صلاحية إضافة أصناف" }, { status: 403 })
    }

    const body = await req.json()
    const sku = String(body.sku || "").trim()
    const nameAr = String(body.nameAr || "").trim()
    const nameEn = String(body.nameEn || nameAr || "").trim()

    if (!sku || !nameAr) {
      return NextResponse.json({ error: "SKU والاسم العربي مطلوبان" }, { status: 400 })
    }

    const existing = await prisma.item.findFirst({
      where: { OR: [{ sku }, { internalId: body.internalId || sku }] },
    })
    if (existing) {
      return NextResponse.json({ error: "SKU أو الرقم الداخلي مستخدم مسبقاً" }, { status: 400 })
    }

    const item = await prisma.item.create({
      data: {
        sku,
        internalId: String(body.internalId || sku).trim(),
        nameEn,
        nameAr,
        description: body.description || null,
        descriptionAr: body.descriptionAr || null,
        sourceType: body.sourceType || "FACTORY",
        uom: body.uom || "PCS",
        unitsPerCarton: Number(body.unitsPerCarton) || 1,
        costPerUnit: Number(body.costPerUnit) || 0,
        currency: body.currency || "USD",
        model: body.model || null,
        size: body.size || null,
        color: body.color || null,
        notes: body.notes || null,
        createdById: user.id,
        isActive: true,
      },
    })

    if (body.qrCode && String(body.qrCode).trim()) {
      const qr = String(body.qrCode).trim()
      const batch = await prisma.batch.create({
        data: {
          itemId: item.id,
          batchNumber: body.batchNumber || `B-${Date.now()}`,
          sourceType: item.sourceType,
        },
      })
      await prisma.carton.create({
        data: {
          qrCode: qr,
          cartonNumber: body.cartonNumber || "CTN-1",
          itemId: item.id,
          batchId: batch.id,
          quantity: Number(body.quantity) || Number(body.unitsPerCarton) || 1,
          originalQty: Number(body.quantity) || Number(body.unitsPerCarton) || 1,
          status: "AVAILABLE",
        },
      })
    }

    return NextResponse.json({ ok: true, item })
  } catch (e: any) {
    console.error(e)
    return NextResponse.json({ error: e?.message || "فشل الحفظ" }, { status: 500 })
  }
}
