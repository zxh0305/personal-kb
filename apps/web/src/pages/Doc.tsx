import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Download,
  FileQuestion,
  Highlighter,
  Minus,
  Plus,
  Star,
} from 'lucide-react'
import type { DocumentDto } from '@zhiji/shared'
import { AppShell } from '@/components/AppShell'
import { ErrorBlock, LoadingBlock } from '@/components/States'
import { FileIcon } from '@/components/FileIcon'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtBytes, fmtTime, fmtSizeLong } from '@/lib/format'
import { renderMarkdown } from '@/lib/markdown'
import { parsePptx, revokeMedia, type PptxSlide, type PptxEl } from '@/lib/pptx'
import { prepareMarkdown } from '@/lib/md-prepare'
import { useInvalidate } from '@/lib/queries'
import { Link } from '@/App'

interface TocItem {
  id: string
  text: string
  level: number
}

/**
 * 阅读页：右侧信息 / 目录 / 相关文档；中间按文件类型渲染。
 * - PDF：pdf.js（按需加载，按页渲染，支持页码与缩放）
 * - DOC/DOCX：mammoth 转 HTML
 * - PPT/PPTX：读取 ppt/slides/slideN.xml 提取文字大纲
 * - MD/TXT：Markdown 渲染，支持文内搜索高亮
 */
export function DocPage({ id, navigate }: { id: string; navigate: (to: string) => void }) {
  const toast = useToast()
  const invalidate = useInvalidate()

  const doc = useQuery({ queryKey: ['doc', id], queryFn: () => api.get<DocumentDto>(`/library/${id}`) })
  const siblings = useQuery({
    queryKey: ['docs', 'related', doc.data?.categoryId ?? ''],
    queryFn: () => api.get<{ items: DocumentDto[] }>(`/library?limit=8&categoryId=${doc.data!.categoryId}`),
    enabled: !!doc.data,
  })

  // 记录“最近查看”
  useEffect(() => {
    if (!doc.data) return
    api.post(`/library/${doc.data.id}/view`).then(() => invalidate()).catch(() => {})
  }, [doc.data?.id])

  const [starred, setStarred] = useState<boolean | null>(null)
  useEffect(() => {
    setStarred(doc.data?.starred ?? null)
  }, [doc.data?.starred])

  const toggleStar = async () => {
    if (!doc.data || starred === null) return
    const next = !starred
    setStarred(next)
    try {
      await api.patch(`/library/${doc.data.id}`, { starred: next })
      toast.success(next ? '已收藏' : '已取消收藏')
      invalidate()
    } catch (e) {
      setStarred(!next)
      toast.error((e as Error).message)
    }
  }

  const d = doc.data
  const cats = d ? d.categoryPath.split(' / ') : []

  return (
    <AppShell
      active="library"
      title={
        d ? (
          <span className="flex min-w-0 items-center gap-3">
            <FileIcon ext={d.ext} size={34} />
            <span className="min-w-0">
              <span className="block truncate">{d.name}</span>
              <span className="mt-1 flex flex-wrap items-center gap-2.5 text-[12px] font-normal text-ink-3">
                <span className="tag bg-chip text-ink-2">{d.categoryPath}</span>
                <span className="tabular-nums">{fmtBytes(d.sizeBytes)}</span>
                {d.pageCount ? <span>共 {d.pageCount} 页</span> : null}
                <span>更新于 {fmtTime(d.updatedAt)}</span>
              </span>
            </span>
          </span>
        ) : (
          <span className="block h-8 w-56 animate-pulse rounded bg-raise" />
        )
      }
      subtitle={
        d ? (
          <nav className="flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
            <Link to="/library" className="hover:text-brand">
              知识库
            </Link>
            {cats.map((c) => (
              <span key={c} className="flex items-center gap-1">
                <span className="text-[#ccd3dd]">/</span>
                <span>{c}</span>
              </span>
            ))}
          </nav>
        ) : undefined
      }
      actions={
        d ? (
          <>
            <button className="btn btn-ghost" onClick={() => setDownload(d)}>
              <Download size={14} /> 下载
            </button>
            <button className={`btn btn-ghost ${starred ? '!border-warn/40 !text-warn' : ''}`} onClick={toggleStar}>
              <Star size={14} className={starred ? 'fill-warn' : ''} /> {starred ? '已收藏' : '收藏'}
            </button>
            <button className="btn btn-primary" onClick={() => openInApp(d)}>
              <ArrowUpRight size={15} /> 用其它应用打开
            </button>
          </>
        ) : undefined
      }
    >
      {doc.isLoading && (
        <div className="grid gap-5 lg:grid-cols-[1fr_280px]">
          <div className="card">
            <LoadingBlock rows={8} />
          </div>
          <div className="card">
            <LoadingBlock rows={4} />
          </div>
        </div>
      )}
      {doc.error && (
        <div className="card">
          <ErrorBlock
            message={`${(doc.error as Error).message}。可能链接已失效，或文档已被删除。`}
            onRetry={() => doc.refetch()}
          />
          <div className="flex justify-center pb-8">
            <button className="btn btn-ghost" onClick={() => navigate('/library')}>
              <ChevronLeft size={14} /> 返回知识库
            </button>
          </div>
        </div>
      )}

      {d && (
        <div className="grid items-start gap-5 lg:grid-cols-[1fr_280px]">
          <section className="min-w-0">
            <Viewer doc={d} />
            <div className="mt-3 flex items-center justify-between px-1 text-[12px] text-ink-3">
              <button className="flex items-center gap-1 hover:text-brand" onClick={() => navigate('/library')}>
                <ChevronLeft size={13} /> 返回知识库
              </button>
              <span>本地存储 · 文件不会离开这台电脑</span>
            </div>
          </section>

          <aside className="flex flex-col gap-4 lg:sticky lg:top-[72px]">
            <div className="card p-4">
              <h3 className="mb-3 text-[13px] font-semibold">文档信息</h3>
              {(
                [
                  ['类型', `${d.ext.toUpperCase()} 文档`],
                  ['所属分类', d.categoryPath],
                  ['大小', fmtSizeLong(d.sizeBytes)],
                  ...(d.pageCount ? [['页数', `${d.pageCount} 页`]] : []),
                  ['创建时间', fmtTime(d.createdAt)],
                  ['最近修改', fmtTime(d.updatedAt)],
                  ['最近查看', d.lastViewedAt ? fmtTime(d.lastViewedAt) : '刚刚'],
                ] as [string, string][]
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-dashed border-line py-2 text-[12.5px] last:border-0">
                  <span className="shrink-0 text-ink-3">{k}</span>
                  <span className="min-w-0 truncate text-right font-medium">{v}</span>
                </div>
              ))}
            </div>

            <div className="card p-4">
              <h3 className="mb-2 text-[13px] font-semibold">相关文档</h3>
              <div className="flex flex-col">
                {(siblings.data?.items ?? [])
                  .filter((x) => x.id !== d.id)
                  .slice(0, 5)
                  .map((x) => (
                    <Link
                      key={x.id}
                      to={`/docs/${x.id}`}
                      className="flex items-center gap-2 border-b border-dashed border-line py-2 text-[12.5px] text-ink-2 last:border-0 hover:text-brand"
                    >
                      <span className="min-w-0 flex-1 truncate">{x.name}</span>
                      <span className="shrink-0 text-[10.5px] uppercase text-ink-3">{x.ext}</span>
                    </Link>
                  ))}
                {siblings.data && siblings.data.items.filter((x) => x.id !== d.id).length === 0 && (
                  <p className="py-2 text-[12px] text-ink-3">该分类下暂无其他文档</p>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
    </AppShell>
  )
}

/* 下载 / 用其它应用打开：浏览器原生能力，直接触发 */
function setDownload(d: DocumentDto) {
  window.location.href = `/api/library/public/${d.id}/file?download=1`
}

function openInApp(d: DocumentDto) {
  // 本地模式：交给系统默认程序（下载 + 系统关联）；浏览器会按内容类型打开
  window.open(`/api/library/public/${d.id}/file?download=1`, '_blank')
}

/* ======================= 预览器 ======================= */

function Viewer({ doc }: { doc: DocumentDto }) {
  switch (doc.ext) {
    case 'pdf':
      return <PdfViewer url={`/api/library/public/${doc.id}/file`} pageCountHint={doc.pageCount} />
    case 'doc':
    case 'docx':
    case 'ppt':
    case 'pptx':
      return <OfficeViewer doc={doc} />
    default:
      return <TextViewer doc={doc} />
  }
}

function Unavailable({ message }: { message: string }) {
  return (
    <div className="card flex flex-col items-center justify-center gap-3 px-6 py-20 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-raise text-ink-3">
        <FileQuestion size={22} />
      </div>
      <p className="text-[13.5px] font-medium text-ink-2">暂时无法预览</p>
      <p className="max-w-[380px] text-[12.5px] leading-relaxed text-ink-3">{message}</p>
    </div>
  )
}

/* ---------- Office：优先 LibreOffice 高保真 PDF，缺失时按格式降级 ---------- */

function OfficeViewer({ doc }: { doc: DocumentDto }) {
  const [state, setState] = useState<
    { s: 'trying' } | { s: 'pdf'; url: string } | { s: 'fallback'; note: string }
  >({ s: 'trying' })

  useEffect(() => {
    let cancelled = false
    let blobUrl: string | null = null
    setState({ s: 'trying' })
    ;(async () => {
      try {
        const res = await fetch(`/api/library/public/${doc.id}/render`)
        const ct = res.headers.get('content-type') ?? ''
        if (res.ok && ct.includes('pdf')) {
          const blob = await res.blob()
          blobUrl = URL.createObjectURL(blob)
          if (!cancelled) setState({ s: 'pdf', url: blobUrl })
          return
        }
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
        if (!cancelled)
          setState({ s: 'fallback', note: j?.error?.message ?? '高保真渲染不可用，使用内置渲染器。' })
      } catch {
        if (!cancelled) setState({ s: 'fallback', note: '' })
      }
    })()
    return () => {
      cancelled = true
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [doc.id])

  if (state.s === 'trying')
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={6} label="正在准备高保真渲染（LibreOffice 转换）…" />
      </div>
    )
  if (state.s === 'pdf') return <PdfViewer url={state.url} pageCountHint={doc.pageCount} />

  // 降级路径
  const hint = state.note ? `${state.note}` : ''
  if (doc.ext === 'pptx') {
    return (
      <div className="flex flex-col gap-2">
        {hint && (
          <div className="rounded-xl border border-warn/40 bg-warn-soft px-4 py-2.5 text-[12.5px] text-[#8a6100] dark:text-warn">
            {hint} 以下为内置渲染器还原的文字版式（ fidelity 有限）。
          </div>
        )}
        <PptxViewer doc={doc} />
      </div>
    )
  }
  if (doc.ext === 'docx') return <DocxViewer doc={doc} />
  return (
    <Unavailable
      message={`老版 .${doc.ext}（二进制格式）暂不支持内嵌预览；${hint || ''} 请点击右上角「下载」或「用其它应用打开」后查看。安装 LibreOffice 后可获得高保真预览。`}
    />
  )
}

/* ---------- PDF ---------- */

function PdfViewer({ url, pageCountHint }: { url: string; pageCountHint?: number | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState<number>(pageCountHint ?? 0)
  const [scale, setScale] = useState(1)
  const [rendering, setRendering] = useState(true)
  const pdfRef = useRef<{ getPage: (n: number) => Promise<any>; numPages: number } | null>(null)
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null)

  // 加载 PDF（pdf.js 体积大，动态引入）
  const [docReady, setDocReady] = useState(0) // 文档加载完成计数，驱动渲染 effect 重跑
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const pdfjs = await import('pdfjs-dist')
        const workerUrl = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
        const loading = pdfjs.getDocument({ url, withCredentials: false })
        const pdf = await loading.promise
        if (cancelled) return
        pdfRef.current = pdf as never
        setPages(pdf.numPages)
        setDocReady((n) => n + 1)
        setLoadError(null)
      } catch (e) {
        if (!cancelled) setLoadError((e as Error).message || '无法读取 PDF 文件')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [url])

  // 渲染当前页
  useEffect(() => {
    let cancelled = false
    const render = async () => {
      const pdf = pdfRef.current
      const canvas = canvasRef.current
      if (!pdf || !canvas) return
      setRendering(true)
      try {
        const p = await pdf.getPage(Math.min(page, pdf.numPages))
        // 适配容器宽度（上限 1.6 倍）
        const container = wrapRef.current?.clientWidth ?? 720
        const base = p.getViewport({ scale: 1 })
        const fit = Math.min(1.6, Math.max(0.4, (container - 48) / base.width))
        const viewport = p.getViewport({ scale: fit * scale })
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        renderTaskRef.current?.cancel()
        const ctx = canvas.getContext('2d')!
        const task = p.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
        renderTaskRef.current = task
        await task.promise
        if (!cancelled) setRendering(false)
      } catch (e) {
        // 渲染被取消属于正常流程
        if (!cancelled && (e as Error).name !== 'RenderingCancelledException') {
          setLoadError((e as Error).message)
        }
      }
    }
    render()
    return () => {
      cancelled = true
    }
  }, [page, scale, docReady])

  if (loadError) return <Unavailable message={loadError} />

  return (
    <div className="card overflow-hidden" ref={wrapRef}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2 text-[12.5px] text-ink-2">
        <span className="text-ink-3">阅读</span>
        <span className="text-neutral">|</span>
        <button className="rounded p-1 hover:bg-raise hover:text-brand disabled:opacity-40" onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))} disabled={scale <= 0.6} aria-label="缩小">
          <Minus size={13} />
        </button>
        <span className="w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
        <button className="rounded p-1 hover:bg-raise hover:text-brand disabled:opacity-40" onClick={() => setScale((s) => Math.min(2.5, +(s + 0.15).toFixed(2)))} disabled={scale >= 2.5} aria-label="放大">
          <Plus size={13} />
        </button>
        <div className="ml-auto flex items-center gap-3 text-ink-3">
          <button className="flex items-center gap-1 hover:text-brand disabled:opacity-40" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
            <ChevronLeft size={13} /> 上一页
          </button>
          <span className="tabular-nums">
            <b className="text-ink">{page}</b> / {pages || '–'}
          </span>
          <button className="flex items-center gap-1 hover:text-brand disabled:opacity-40" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages}>
            下一页 <ChevronRight size={13} />
          </button>
        </div>
      </div>
      <div className="flex min-h-[420px] justify-center bg-chip p-6">
        {rendering && !pages && <div className="self-center text-[12.5px] text-ink-3">正在加载 PDF…</div>}
        <canvas ref={canvasRef} className={`rounded bg-card shadow-pop transition-opacity ${rendering ? 'opacity-60' : 'opacity-100'}`} />
      </div>
    </div>
  )
}

/* ---------- DOCX ---------- */

function DocxViewer({ doc }: { doc: DocumentDto }) {
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/library/public/${doc.id}/file`)
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error?.message ?? `读取失败（${res.status}）`)
        const buf = await res.arrayBuffer()
        if (doc.ext === 'doc') {
          // 老版 .doc 是二进制容器，直接解码没有意义：给出明确提示而不是乱码
          throw new Error('老版 .doc（Word 97-2003）为二进制格式，暂不支持内嵌预览；请用右上角“下载 / 用其它应用打开”后查看。')
        }
        const mammoth = await import('mammoth')
        const result = await mammoth.convertToHtml({ arrayBuffer: buf })
        if (!cancelled) setHtml(result.value || '<p>（文档没有可提取的文字内容）</p>')
      } catch (e) {
        if (!cancelled) setError((e as Error).message)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [doc.id, doc.ext])

  if (error) return <Unavailable message={error} />
  if (html === null)
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={8} label="正在解析 Word 文档…" />
      </div>
    )
  return (
    <div className="card p-8 sm:p-12">
      <div className="md-body mx-auto max-w-[760px] text-[13.5px] leading-[1.85] text-ink" dangerouslySetInnerHTML={{ __html: sanitizeDocx(html) }} />
    </div>
  )
}

/** mammoth 输出只包含 p/h1-h6/ul/ol/li/table/img/b 等结构，这里去掉脚本与内联事件 */
function sanitizeDocx(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+="[^"]*"/gi, '').replace(/javascript:/gi, '')
}

/* ---------- PPTX：纯 JS 版式渲染（形状/文本/图片/表格，无外部依赖） ---------- */

function PptxViewer({ doc }: { doc: DocumentDto }) {
  const [slides, setSlides] = useState<PptxSlide[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [mode, setMode] = useState<'slide' | 'outline'>('slide')
  const wrapRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(880)
  const mediaRef = useRef<string[]>([])

  // 容器宽度自适应
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/library/public/${doc.id}/file`)
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error?.message ?? `读取失败（${res.status}）`)
        const parsed = await parsePptx(await res.blob())
        if (cancelled) {
          revokeMedia(mediaRef.current)
          return
        }
        for (const s of parsed.slides) for (const el of s.els) if (el.kind === 'image') mediaRef.current.push(el.src)
        setSlides(parsed.slides)
      } catch (e) {
        if (!cancelled) setError((e as Error).message)
      }
    })()
    return () => {
      cancelled = true
      revokeMedia(mediaRef.current)
      mediaRef.current = []
    }
  }, [doc.id])

  if (error) return <Unavailable message={error} />
  if (!slides) {
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={6} label="正在解析幻灯片…" />
      </div>
    )
  }

  const slide = slides[active] ?? slides[0]
  const scale = width / slide.w
  const ptToPx = width / (slide.w / 12_700)

  const renderEl = (el: PptxEl, i: number) => {
    const style: React.CSSProperties = {
      position: 'absolute',
      left: el.x * scale,
      top: el.y * scale,
      width: el.w * scale,
      height: el.h * scale,
    }
    if (el.kind === 'image') {
      return <img key={i} src={el.src} style={style} className="object-contain" alt="" />
    }
    if (el.kind === 'table') {
      return (
        <div key={i} style={{ ...style, overflow: 'hidden' }}>
          <table className="w-full h-full border-collapse" style={{ fontSize: Math.max(9, 14 * ptToPx / 0.75 * 0.75) }}>
            <tbody>
              {el.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci} className={`border border-[#b9c0cc] px-1.5 py-1 align-middle ${ri === 0 && el.header ? 'bg-chip font-semibold' : ''}`}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    // 文本形状
    const justify = el.anchor === 'ctr' ? 'center' : el.anchor === 'b' ? 'flex-end' : 'flex-start'
    const pad = 91440 * scale * 0.5
    return (
      <div
        key={i}
        style={{
          ...style,
          background: el.fill ?? undefined,
          padding: `${45720 * scale}px ${91440 * scale}px`,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: justify,
          overflow: 'hidden',
          borderRadius: 2,
        }}
      >
        {el.paras.map((para, pi) => {
          const indent = para.lvl * 0.6
          return (
            <div
              key={pi}
              style={{
                fontSize: Math.max(9, (para.runs[0]?.sizePt ?? 14) * ptToPx),
                fontWeight: para.runs[0]?.bold ? 650 : undefined,
                color: para.runs[0]?.color ?? undefined,
                textAlign: para.algn === 'ctr' ? 'center' : para.algn === 'r' ? 'right' : 'left',
                marginLeft: indent + 'em',
                lineHeight: 1.35,
                whiteSpace: 'pre-wrap',
              }}
            >
              {para.bullet ? `${para.bullet} ` : ''}
              {para.runs.map((r, ri) => (
                <span key={ri} style={{ fontWeight: r.bold ? 650 : undefined, color: r.color ?? undefined, fontSize: r.sizePt ? r.sizePt * ptToPx : undefined }}>
                  {r.text}
                </span>
              ))}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="card overflow-hidden" ref={wrapRef}>
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 text-[12.5px]">
        <span className="text-ink-3">幻灯片</span>
        <div className="flex rounded-lg border border-line p-0.5 text-[11.5px]">
          <button className={`rounded px-2 py-0.5 ${mode === 'slide' ? 'bg-[#f1f3f7] font-medium' : 'text-ink-3'}`} onClick={() => setMode('slide')}>
            版式
          </button>
          <button className={`rounded px-2 py-0.5 ${mode === 'outline' ? 'bg-[#f1f3f7] font-medium' : 'text-ink-3'}`} onClick={() => setMode('outline')}>
            大纲
          </button>
        </div>
        <span className="ml-auto tabular-nums text-ink-3">
          <b className="text-ink">{active + 1}</b> / {slides.length}
        </span>
        <button className="rounded p-1 hover:bg-raise hover:text-brand disabled:opacity-40" disabled={active === 0} onClick={() => setActive((i) => i - 1)} aria-label="上一页">
          <ChevronLeft size={14} />
        </button>
        <button
          className="rounded p-1 hover:bg-raise hover:text-brand disabled:opacity-40"
          disabled={active === slides.length - 1}
          onClick={() => setActive((i) => i + 1)}
          aria-label="下一页"
        >
          <ChevronRight size={14} />
        </button>
      </div>

      {mode === 'slide' ? (
        <div className="grid gap-4 p-5 sm:grid-cols-[190px_1fr]">
          {/* 幻灯片缩略列表 */}
          <div className="flex max-h-[540px] flex-col gap-1 overflow-y-auto scrollbar-thin">
            {slides.map((s, i) => (
              <button
                key={i}
                onClick={() => setActive(i)}
                className={`truncate rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors ${
                  i === active ? 'bg-brand-soft font-medium text-brand' : 'text-ink-2 hover:bg-raise'
                }`}
              >
                {i + 1}. {s.title}
              </button>
            ))}
          </div>
          {/* 画布 */}
          <div>
            <div
              className="relative mx-auto w-full overflow-hidden rounded-xl border border-line bg-white shadow-[0_6px_24px_rgb(20_30_50/0.12)]"
              style={{ height: slide.h * scale }}
            >
              {slide.els.map(renderEl)}
            </div>
            <p className="mt-2 text-center text-[11.5px] text-ink-3">
              由内置渲染器按原始版式还原 · 图表等复杂对象建议下载后用 PowerPoint / Keynote 打开
            </p>
          </div>
        </div>
      ) : (
        /* 大纲视图 */
        <div className="p-5">
          <h3 className="mb-3 text-[16px] font-semibold">{slide.title}</h3>
          <div className="md-body mx-auto max-w-[760px]">
            {slide.outline.map((b, i) =>
              b.kind === 'para' ? (
                <p key={i} style={{ marginLeft: b.level * 1.2 + 'em' }} className={b.level === 0 ? 'my-1.5 text-[13.5px] text-ink' : 'my-1 text-[12.5px] text-ink-2'}>
                  {b.level > 0 && <span className="mr-1.5 text-ink-3">–</span>}
                  {b.text}
                </p>
              ) : (
                <table key={i} className="my-2 w-full">
                  <tbody>
                    {b.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((c, ci) => (
                          <td key={ci} className={`border border-line px-2 py-1 text-[12.5px] ${ri === 0 ? 'bg-sunken font-medium' : ''}`}>
                            {c}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ),
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/* ---------- Markdown / TXT ---------- */

function TextViewer({ doc }: { doc: DocumentDto }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api
      .get<{ content: string }>(`/library/public/${doc.id}/text`)
      .then((r) => setText(r.content))
      .catch((e: Error) => setError(e.message))
  }, [doc.id])

  const isMd = doc.ext === 'md'
  const html = useMemo(() => {
    if (text === null) return ''
    if (!isMd) {
      const lines = text.split('\n').map((l) => escapeHtml(l)).join('\n')
      return `<p class="whitespace-pre-wrap">${lines}</p>`
    }
    return renderMarkdown(prepareMarkdown(text))
  }, [text, isMd])

  // 文内搜索：基于 React 数据做高亮（先按纯文本切分，再交给渲染器），
  // 不再直接改写 dangerouslySetInnerHTML 的 DOM——那样 React 重渲染会以 HTML 为准覆盖掉高亮。
  const highlighted = useMemo(() => {
    const q = query.trim()
    if (!q) return html
    const esc = (x: string) => x.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
    const re = new RegExp(`(${esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi')
    // 只对渲染后的段落/列表/表格文字做替换，跳过标签本身
    return html.replace(/>([^<]+)</g, (_m, text: string) => `>${text.replace(re, '<mark class="zj-hl">$1</mark>')}<`)
  }, [html, query])

  // 有命中时滚动到第一处
  useEffect(() => {
    if (!query.trim()) return
    const t = setTimeout(() => {
      bodyRef.current?.querySelector('mark.zj-hl')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 60)
    return () => clearTimeout(t)
  }, [highlighted, query])

  if (error) return <Unavailable message={error} />
  if (text === null)
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={8} />
      </div>
    )

  const toc: TocItem[] = text
    .split('\n')
    .map((l, i) => {
      const m = l.match(/^(#{1,4})\s+(.*)$/)
      return m ? { id: `h-${i}`, text: m[2], level: m[1].length } : null
    })
    .filter(Boolean) as TocItem[]

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
        <Highlighter size={13} className="text-ink-3" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="在文档中搜索"
          className="flex-1 bg-transparent py-1 text-[12.5px] outline-none placeholder:text-ink-3"
        />
        <span className="text-[11.5px] text-ink-3">
          {query.trim() ? `${(highlighted.match(/<mark/g) ?? []).length} 处命中` : `${text.length} 字符`}
        </span>
      </div>
      {toc.length > 1 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line bg-sunken px-4 py-2">
          {toc.slice(0, 12).map((t) => (
            <span key={t.id} className={`text-[11.5px] ${t.level <= 2 ? 'font-medium text-ink-2' : 'text-ink-3'}`}>
              {t.text}
            </span>
          ))}
        </div>
      )}
      <div className="p-8 sm:p-12">
        <div ref={bodyRef} className="md-body mx-auto max-w-[760px] text-[13.5px] leading-[1.85] text-ink" dangerouslySetInnerHTML={{ __html: highlighted }} />
      </div>
    </div>
  )
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
