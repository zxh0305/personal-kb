import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Code,
  Download,
  Eye,
  FileArchive,
  FileQuestion,
  Highlighter,
  History,
  Loader2,
  Minus,
  PenLine,
  Play,
  Plus,
  Presentation,
  RefreshCw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { FILE_KIND_LABEL, fileKindOf, isBrowserImage, isTextExtractable } from '@zhiji/shared'
import type { AiAnalysisKind, DocVersionDto, DocumentDto } from '@zhiji/shared'
import { AppShell } from '@/components/AppShell'
import { ErrorBlock, LoadingBlock } from '@/components/States'
import { Modal } from '@/components/Modal'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FileIcon } from '@/components/FileIcon'
import { useToast } from '@/components/Toast'
import { api, upload } from '@/lib/api'
import { fmtBytes, fmtTime, fmtSizeLong } from '@/lib/format'
import { renderMarkdown } from '@/lib/markdown'
import { parsePptx, revokeMedia, type PptxSlide, type PptxEl } from '@/lib/pptx'
import { prepareMarkdown } from '@/lib/md-prepare'
import { slidesToOutline, parseOutline } from '@/lib/outline'
import { outlineToPptxBlob } from '@/lib/pptxgen'
import { useInvalidate } from '@/lib/queries'
import { Link } from '@/lib/router'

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

  const d = doc.data
  const cats = d ? d.categoryPath.split(' / ') : []

  /* 替换文件：保留元数据，只换文件本体（Word / PPT 在原软件里改完后换回来） */
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const replaceMut = useMutation({
    mutationFn: async (file: File) => {
      if (!doc.data) throw new Error('文档未加载')
      const form = new FormData()
      form.append('file', file)
      return upload<DocumentDto>(`/library/${doc.data.id}/replace`, form)
    },
    onSuccess: () => {
      toast.success('文件已替换，旧版本已留档')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const onReplacePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) replaceMut.mutate(file)
  }

  /* 历史版本 */
  const versions = useQuery({
    queryKey: ['doc-versions', id],
    queryFn: () => api.get<{ items: DocVersionDto[] }>(`/library/${id}/versions`),
    enabled: !!doc.data,
  })
  const [restoreVer, setRestoreVer] = useState<DocVersionDto | null>(null)
  const [viewVer, setViewVer] = useState<{ label: string; text: string } | null>(null)
  const restoreVerMut = useMutation({
    mutationFn: (vid: string) => api.post<DocumentDto>(`/library/${doc.data!.id}/versions/${vid}/restore`),
    onSuccess: () => {
      toast.success('已恢复到所选版本（当前内容已留档为「恢复前备份」）')
      setRestoreVer(null)
      invalidate()
    },
    onError: (e: Error) => {
      toast.error(e.message)
      setRestoreVer(null)
    },
  })
  const viewVersion = async (v: DocVersionDto) => {
    if (!doc.data) return
    try {
      const res = await fetch(`/api/library/${doc.data.id}/versions/${v.id}/file`)
      if (!res.ok) throw new Error(`读取失败（${res.status}）`)
      setViewVer({ label: `${v.label} · ${fmtTime(v.createdAt)}`, text: await res.text() })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const isTextExt = (ext: string) => ext === 'md' || ext === 'txt'

  /* 在线编辑器切换：preview / Word 编辑稿 / PPT 大纲 */
  const [editor, setEditor] = useState<'none' | 'word' | 'ppt'>('none')
  /** AI 分析侧栏（单文档摘要 / 要点 / 大纲 / 术语 / 待办） */
  const [aiOpen, setAiOpen] = useState(false)
  useEffect(() => setEditor('none'), [doc.data?.id])
  // 不认识的类型能不能给 AI 读，要看内容：和下面的预览器共用同一个探测请求
  const unknownDoc = doc.data && fileKindOf(doc.data.ext) === 'other' ? doc.data : null
  const textProbe = useQuery({
    queryKey: ['doc-text', unknownDoc?.id, unknownDoc?.updatedAt],
    queryFn: () => api.get<{ content: string }>(`/library/public/${unknownDoc!.id}/text`),
    enabled: !!unknownDoc,
    retry: false,
    staleTime: Infinity,
  })
  const aiReadable = !!doc.data && (isTextExtractable(doc.data.ext) || (!!unknownDoc && textProbe.isSuccess))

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
            {(d.ext === 'doc' || d.ext === 'docx') && (
              <button className={`btn btn-ghost ${editor === 'word' ? '!border-brand !text-brand' : ''}`} onClick={() => setEditor(editor === 'word' ? 'none' : 'word')}>
                <PenLine size={14} /> 编辑内容
              </button>
            )}
            {(d.ext === 'ppt' || d.ext === 'pptx') && (
              <button className={`btn btn-ghost ${editor === 'ppt' ? '!border-brand !text-brand' : ''}`} onClick={() => setEditor(editor === 'ppt' ? 'none' : 'ppt')}>
                <Presentation size={14} /> 编辑大纲
              </button>
            )}
            {(d.ext === 'md' || d.ext === 'txt') && (
              <button className="btn btn-ghost" onClick={() => window.location.assign(`/api/library/${d.id}/export/docx`)} title="把这份 Markdown 转成排版完整的 Word 下载">
                <Download size={14} /> 下载 Word
              </button>
            )}
            {aiReadable && (
              <button
                className={`btn btn-ghost ${aiOpen ? '!border-brand !text-brand' : ''}`}
                onClick={() => setAiOpen((v) => !v)}
                title="用 AI 生成摘要、提取要点、大纲与术语"
              >
                <Sparkles size={14} /> AI 分析
              </button>
            )}
            <button
              className="btn btn-ghost"
              onClick={() => replaceInputRef.current?.click()}
              disabled={replaceMut.isPending}
            >
              <RefreshCw size={14} /> {replaceMut.isPending ? '替换中…' : '替换文件'}
            </button>
            <button className="btn btn-ghost" onClick={() => setDownload(d)}>
              <Download size={14} /> 下载
            </button>
            <button className="btn btn-primary" onClick={() => openInApp(d)}>
              <ArrowUpRight size={15} /> 用其它应用打开
            </button>
          </>
        ) : undefined
      }
    >
      {/* 替换文件的隐藏文件选择框 */}
      <input
        ref={replaceInputRef}
        type="file"
        className="hidden"
        onChange={onReplacePicked}
        aria-hidden="true"
        tabIndex={-1}
      />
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
            {editor === 'word' && d ? (
              <WordDraftEditor doc={d} onClose={() => setEditor('none')} />
            ) : editor === 'ppt' && d ? (
              <PptOutlineEditor doc={d} onClose={() => setEditor('none')} />
            ) : (
              <Viewer doc={d} />
            )}
            {aiOpen && aiReadable && <DocAiPanel doc={d} />}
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
                  ['类型', d.ext ? `${FILE_KIND_LABEL[fileKindOf(d.ext)]}（.${d.ext}）` : FILE_KIND_LABEL.other],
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

            <div className="card p-4">
              <h3 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold">
                <History size={13} className="text-ink-3" /> 历史版本
              </h3>
              <div className="flex flex-col">
                {(versions.data?.items ?? []).map((v) => (
                  <div key={v.id} className="flex items-center gap-2 border-b border-dashed border-line py-2 text-[12.5px] last:border-0">
                    <span className="shrink-0 rounded bg-chip px-1.5 py-0.5 text-[10.5px] text-ink-2">{v.label || '留档'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{fmtTime(v.createdAt)}</span>
                      <span className="text-[10.5px] text-ink-3">
                        {v.ext.toUpperCase()} · {fmtBytes(v.sizeBytes)}
                      </span>
                    </span>
                    {isTextExt(v.ext) && (
                      <button className="shrink-0 text-[11.5px] text-ink-3 hover:text-brand" onClick={() => void viewVersion(v)}>
                        查看
                      </button>
                    )}
                    <a
                      className="shrink-0 text-[11.5px] text-ink-3 hover:text-brand"
                      href={`/api/library/${d.id}/versions/${v.id}/file?download=1`}
                    >
                      下载
                    </a>
                    <button className="shrink-0 text-[11.5px] text-ink-3 hover:text-brand" onClick={() => setRestoreVer(v)}>
                      恢复
                    </button>
                  </div>
                ))}
                {versions.data && versions.data.items.length === 0 && (
                  <p className="py-2 text-[12px] leading-relaxed text-ink-3">
                    还没有历史版本——编辑保存或替换文件时自动留档旧文件（每文档最多 20 份）。
                  </p>
                )}
                {versions.isLoading && <p className="py-2 text-[12px] text-ink-3">加载中…</p>}
              </div>
            </div>
          </aside>
        </div>
      )}

      <ConfirmDialog
        open={restoreVer != null}
        title="恢复此版本？"
        message={`将把「${restoreVer ? fmtTime(restoreVer.createdAt) : ''}」的 ${restoreVer?.ext.toUpperCase() ?? ''} 版本恢复为当前文件；现在的内容会先留档为「恢复前备份」。`}
        confirmLabel="恢复"
        busy={restoreVerMut.isPending}
        onCancel={() => setRestoreVer(null)}
        onConfirm={() => restoreVer && restoreVerMut.mutate(restoreVer.id)}
      />
      <Modal open={viewVer != null} title={viewVer ? `版本内容 · ${viewVer.label}` : ''} onClose={() => setViewVer(null)} width={720}>
        <pre className="scrollbar-thin max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-4 font-mono text-[12.5px] leading-[1.8] text-ink">
          {viewVer?.text}
        </pre>
      </Modal>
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

/** 每种文件都能预览：能渲染的直接渲染，不能渲染的至少给出文件信息和下载 */
function Viewer({ doc }: { doc: DocumentDto }) {
  switch (fileKindOf(doc.ext)) {
    case 'pdf':
      return <PdfViewer url={`/api/library/public/${doc.id}/file`} pageCountHint={doc.pageCount} />
    case 'word':
    case 'ppt':
      return <OfficeViewer doc={doc} />
    case 'sheet':
      // 老版 xls 是二进制：有 LibreOffice 就高保真渲染，没有就退到信息卡；xlsx / csv 用内置表格
      return doc.ext === 'xls' ? <OfficeViewer doc={doc} /> : <SheetViewer doc={doc} />
    case 'html':
      return <HtmlViewer doc={doc} />
    case 'image':
      return <ImageViewer doc={doc} />
    case 'audio':
    case 'video':
      return <MediaViewer doc={doc} />
    case 'archive':
      return <ArchiveViewer doc={doc} />
    case 'markdown':
    case 'text':
      return <TextViewer doc={doc} />
    default:
      // 不认识的类型：内容是文本就按文本显示（只读），否则给信息卡
      return <UnknownViewer doc={doc} />
  }
}

/** 不认识的扩展名 / 没扩展名：服务端看过内容，是文本就给读；不是就退到信息卡 */
function UnknownViewer({ doc }: { doc: DocumentDto }) {
  const text = useQuery({
    queryKey: ['doc-text', doc.id, doc.updatedAt],
    queryFn: () => api.get<{ content: string }>(`/library/public/${doc.id}/text`),
    retry: false,
    staleTime: Infinity,
  })
  if (text.isLoading)
    return (
      <div className="card p-8" style={{ minHeight: 420 }}>
        <LoadingBlock rows={6} />
      </div>
    )
  if (text.error || !text.data)
    return <FileInfoViewer doc={doc} note="这类文件浏览器里打不开，但已经原样保存在本地。下载后用对应的程序打开就行。" />
  return (
    <div className="card flex flex-col overflow-hidden">
      <div className="shrink-0 border-b border-line px-5 py-2.5 text-[12px] text-ink-3">
        {doc.ext ? `不认识 .${doc.ext}，但内容是文本` : '没有扩展名，按文本显示'} · 只读 · 下载后可编辑
      </div>
      <pre className="scrollbar-thin m-0 overflow-auto p-5 font-mono text-[12.5px] leading-relaxed text-ink" style={{ height: VIEWER_H }}>
        {text.data.content}
      </pre>
    </div>
  )
}

/** 预览区统一高度：和对话 / 列表卡片一样撑满视口，内容在内部滚动 */
const VIEWER_H = 'max(420px, calc(100vh - 260px))'

/** 浏览器渲染不了的文件：至少把「这是什么」说清楚，并给出下载 */
function FileInfoViewer({ doc, note }: { doc: DocumentDto; note?: string }) {
  return (
    <div className="card flex flex-col items-center justify-center gap-3 px-6 py-16 text-center" style={{ minHeight: 420 }}>
      <FileIcon ext={doc.ext} size={56} />
      <p className="text-[15px] font-semibold">
        {doc.name}
        {doc.ext ? `.${doc.ext}` : ''}
      </p>
      <p className="text-[12.5px] text-ink-3">
        {FILE_KIND_LABEL[fileKindOf(doc.ext)]} · {fmtSizeLong(doc.sizeBytes)} · 已原样保存在本地
      </p>
      {note && <p className="max-w-[420px] text-[12.5px] leading-relaxed text-ink-2">{note}</p>}
      <div className="mt-2 flex gap-2">
        <button className="btn btn-primary" onClick={() => setDownload(doc)}>
          <Download size={14} /> 下载
        </button>
        <button className="btn btn-ghost" onClick={() => openInApp(doc)}>
          <ArrowUpRight size={15} /> 用其它应用打开
        </button>
      </div>
    </div>
  )
}

/** 图片：适应窗口 / 原始大小切换；浏览器不认识的格式（heic、tiff）退到信息卡 */
function ImageViewer({ doc }: { doc: DocumentDto }) {
  const [actual, setActual] = useState(false)
  const [failed, setFailed] = useState(!isBrowserImage(doc.ext))
  if (failed) return <FileInfoViewer doc={doc} note={`浏览器显示不了 ${doc.ext.toUpperCase()} 图片；下载后用看图软件打开。`} />
  return (
    <div className="card flex flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-2 text-[12px] text-ink-3">
        <span>点击图片可切换大小</span>
        <button className="btn btn-ghost !py-1 !text-[12px]" onClick={() => setActual((v) => !v)}>
          {actual ? <ZoomOut size={13} /> : <ZoomIn size={13} />} {actual ? '适应窗口' : '原始大小'}
        </button>
      </div>
      <div className="scrollbar-thin flex min-h-0 items-start justify-center overflow-auto bg-sunken/40 p-6" style={{ height: VIEWER_H }}>
        <img
          src={`/api/library/public/${doc.id}/file`}
          alt={doc.name}
          draggable={false}
          onError={() => setFailed(true)}
          onClick={() => setActual((v) => !v)}
          className={`cursor-zoom-in transition-[max-width] ${actual ? 'max-w-none' : 'max-w-full'}`}
        />
      </div>
    </div>
  )
}

/** 音频 / 视频：浏览器自带播放器；播不了的格式退到信息卡 */
function MediaViewer({ doc }: { doc: DocumentDto }) {
  const [failed, setFailed] = useState(false)
  const isAudio = fileKindOf(doc.ext) === 'audio'
  if (failed) return <FileInfoViewer doc={doc} note={`浏览器播不了 ${doc.ext.toUpperCase()}；下载后用本地播放器打开。`} />
  const url = `/api/library/public/${doc.id}/file`
  return (
    <div className="card flex flex-col items-center justify-center gap-4 p-6" style={{ minHeight: 420 }}>
      {isAudio ? (
        <div className="flex flex-col items-center gap-4">
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-warn-soft text-warn">
            <AudioLines size={28} />
          </span>
          <audio src={url} controls onError={() => setFailed(true)} className="w-[420px] max-w-full" />
        </div>
      ) : (
        <video src={url} controls onError={() => setFailed(true)} className="w-full max-h-[70vh] rounded-xl bg-black" />
      )}
      <p className="text-[12px] text-ink-3">
        {FILE_KIND_LABEL[fileKindOf(doc.ext)]} · {doc.ext.toUpperCase()} · {fmtSizeLong(doc.sizeBytes)}
      </p>
    </div>
  )
}

/** 网页：在沙箱 iframe 里渲染（脚本不运行、不加载外部资源），也可以切到源码 */
function HtmlViewer({ doc }: { doc: DocumentDto }) {
  const [mode, setMode] = useState<'render' | 'source'>('render')
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    if (mode !== 'source') return
    let cancelled = false
    api
      .get<{ content: string }>(`/library/public/${doc.id}/text`)
      .then((r) => !cancelled && setSrc(r.content))
      .catch((e: Error) => !cancelled && setSrc(`（读取失败：${e.message}）`))
    return () => {
      cancelled = true
    }
  }, [mode, doc.id, doc.updatedAt])
  return (
    <div className="card flex flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-2 text-[12px] text-ink-3">
        <span className="truncate">网页在隔离的沙箱里显示：脚本不会运行，也不会加载外部资源</span>
        <div className="flex shrink-0 rounded-lg border border-line p-0.5" role="tablist">
          {(
            [
              ['render', Eye],
              ['source', Code],
            ] as const
          ).map(([m, Icon]) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] transition-colors ${mode === m ? 'bg-raise font-medium text-ink' : 'text-ink-3 hover:text-ink'}`}
            >
              <Icon size={12} /> {m === 'render' ? '渲染' : '源码'}
            </button>
          ))}
        </div>
      </div>
      {mode === 'render' ? (
        <iframe title={doc.name} src={`/api/library/public/${doc.id}/file`} sandbox="" className="w-full border-0 bg-white" style={{ height: VIEWER_H }} />
      ) : (
        <pre className="scrollbar-thin m-0 overflow-auto p-5 font-mono text-[12.5px] leading-relaxed text-ink" style={{ height: VIEWER_H }}>
          {src === null ? '加载中…' : src}
        </pre>
      )}
    </div>
  )
}

/** 表格：xlsx 由服务端转成表格，csv 在这里转；都只读，下载后可编辑 */
function SheetViewer({ doc }: { doc: DocumentDto }) {
  const [state, setState] = useState<{ s: 'loading' } | { s: 'ok'; text: string; rows: number } | { s: 'error'; message: string }>({ s: 'loading' })
  useEffect(() => {
    let cancelled = false
    setState({ s: 'loading' })
    api
      .get<{ content: string }>(`/library/public/${doc.id}/text`)
      .then((r) => {
        if (cancelled) return
        const { table, rows } = doc.ext === 'csv' ? csvToTable(r.content) : { table: r.content, rows: r.content.split('\n').length }
        setState({ s: 'ok', text: table, rows })
      })
      .catch((e: Error) => !cancelled && setState({ s: 'error', message: e.message }))
    return () => {
      cancelled = true
    }
  }, [doc.id, doc.ext, doc.updatedAt])
  const html = useMemo(() => (state.s === 'ok' ? renderMarkdown(prepareMarkdown(state.text)) : ''), [state])
  if (state.s === 'loading')
    return (
      <div className="card p-8" style={{ minHeight: 420 }}>
        <LoadingBlock rows={6} label="正在读取表格…" />
      </div>
    )
  if (state.s === 'error') return <FileInfoViewer doc={doc} note={state.message} />
  return (
    <div className="card flex flex-col overflow-hidden">
      <div className="shrink-0 border-b border-line px-5 py-2.5 text-[12px] text-ink-3">表格预览 · {doc.ext.toUpperCase()} · 约 {state.rows} 行 · 只读，下载后可编辑</div>
      <div className="scrollbar-thin md-body min-h-0 overflow-auto p-5 text-[13px]" style={{ height: VIEWER_H }} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  )
}

/** CSV → Markdown 表格（表头取第一行；支持双引号包裹）；最多渲染 500 行 */
function csvToTable(csv: string): { table: string; rows: number } {
  const lines = csv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim())
  const parse = (line: string) => {
    const cells: string[] = []
    let cur = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"'
          i++
        } else if (ch === '"') quoted = false
        else cur += ch
      } else if (ch === '"') quoted = true
      else if (ch === ',') {
        cells.push(cur)
        cur = ''
      } else cur += ch
    }
    cells.push(cur)
    return cells.map((c) => c.trim().replace(/\|/g, '\\|'))
  }
  const all = lines.map(parse)
  const rows = all.slice(0, 500)
  if (!rows.length) return { table: '（空表格）', rows: 0 }
  const width = Math.max(...rows.map((r) => r.length))
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`
  const table = [line(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n')
  return { table: all.length > rows.length ? `${table}\n\n…（共 ${all.length} 行，只显示前 ${rows.length} 行）` : table, rows: all.length }
}

interface ArchiveListing {
  entries: { name: string; sizeBytes: number }[]
  total: number
  truncated: boolean
}

/** 压缩包：zip 列出里面的文件；其它格式退到信息卡 */
function ArchiveViewer({ doc }: { doc: DocumentDto }) {
  const listing = useQuery({
    queryKey: ['doc-archive', doc.id, doc.updatedAt],
    queryFn: () => api.get<ArchiveListing>(`/library/public/${doc.id}/archive`),
    enabled: doc.ext === 'zip',
    staleTime: Infinity,
  })
  if (doc.ext !== 'zip') return <FileInfoViewer doc={doc} note="这种压缩包暂时列不出里面的内容；下载后用解压软件打开。" />
  if (listing.isLoading)
    return (
      <div className="card p-8" style={{ minHeight: 420 }}>
        <LoadingBlock rows={6} label="正在读取压缩包目录…" />
      </div>
    )
  if (listing.error || !listing.data) return <FileInfoViewer doc={doc} note={(listing.error as Error | undefined)?.message ?? '读取压缩包失败'} />
  const { entries, total, truncated } = listing.data
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name))
  const slash = (name: string) => {
    const i = name.lastIndexOf('/')
    return i < 0 ? ['', name] : [name.slice(0, i + 1), name.slice(i + 1)]
  }
  return (
    <div className="card flex flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-2.5 text-[12px] text-ink-3">
        <FileArchive size={13} /> 压缩包内容 · 共 {total} 个文件{truncated ? `（只列出前 ${entries.length} 个）` : ''} · 下载后解压
      </div>
      <div className="scrollbar-thin min-h-0 overflow-auto p-2" style={{ height: VIEWER_H }}>
        {sorted.length === 0 && <p className="px-3 py-10 text-center text-[12.5px] text-ink-3">压缩包是空的</p>}
        {sorted.map((e) => {
          const [dir, base] = slash(e.name)
          const ext = base.includes('.') ? (base.split('.').pop() ?? '') : ''
          return (
            <div key={e.name} className="flex items-center gap-3 rounded-lg px-3 py-1.5 text-[13px] hover:bg-raise">
              <FileIcon ext={ext} size={22} />
              <span className="min-w-0 flex-1 truncate">
                {dir && <span className="text-ink-3">{dir}</span>}
                <span className="text-ink">{base}</span>
              </span>
              {e.sizeBytes > 0 && <span className="shrink-0 text-[11.5px] tabular-nums text-ink-3">{fmtBytes(e.sizeBytes)}</span>}
            </div>
          )
        })}
      </div>
    </div>
  )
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
  }, [doc.id, doc.updatedAt])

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
  if (doc.ext === 'xls')
    return <FileInfoViewer doc={doc} note={`老版 Excel 需要安装 LibreOffice 才能在这里预览；${hint || ''} 下载后用 Excel / Numbers 打开即可。`} />
  return (
    <Unavailable
      message={`老版 .${doc.ext}（二进制格式）暂不支持内嵌预览；${hint || ''} 请点击右上角「下载」或「用其它应用打开」后查看。安装 LibreOffice 后可获得高保真预览。`}
    />
  )
}

/* ---------- PDF ---------- */

/**
 * PDF 阅读器：连续滚动模式。
 * 所有页面竖向排列，鼠标滚轮 / 触控板一路往下翻即可；页码随滚动位置自动更新。
 * 只渲染视口上下附近几页（IntersectionObserver），几百页的 PDF 也不会卡。
 */
function PdfViewer({ url, pageCountHint }: { url: string; pageCountHint?: number | null }) {
  const pdfRef = useRef<PdfHandle | null>(null)
  const [pages, setPages] = useState<number>(pageCountHint ?? 0)
  const [page, setPage] = useState(1)
  const [scale, setScale] = useState(1)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [present, setPresent] = useState(false)
  const [docTick, setDocTick] = useState(0) // 文档加载完成计数，驱动子组件重渲染
  const scrollerRef = useRef<HTMLDivElement>(null)
  /** 跳页：scrollIntoView 到目标页（带页码高亮，避免 observer 竞态） */
  const jumpTo = (n: number) => {
    const clamped = Math.max(1, Math.min(pages || 1, n))
    setPage(clamped)
    scrollerRef.current?.querySelector<HTMLElement>(`[data-page="${clamped}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  // 加载 PDF（pdf.js 体积大，动态引入）
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const pdfjs = await import('pdfjs-dist')
        const workerUrl = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
        const loading = pdfjs.getDocument({ url, withCredentials: false })
        const pdf = await loading.promise
        if (cancelled) {
          pdf.cleanup()
          return
        }
        pdfRef.current = pdf as never
        setPages(pdf.numPages)
        setDocTick((n) => n + 1)
        setLoadError(null)
      } catch (e) {
        if (!cancelled) setLoadError((e as Error).message || '无法读取 PDF 文件')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [url])

  // 清理：组件卸载 / 换文档时释放 pdf 资源（页面画布 / 字体缓存）
  useEffect(() => () => { pdfRef.current?.cleanup() }, [url])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const onScroll = () => {
      // 以视口上沿略下方为基准线，第一张跨过基准线的页面就是「当前页」
      const base = el.getBoundingClientRect().top + Math.min(120, el.clientHeight * 0.3)
      const first = [...el.querySelectorAll<HTMLElement>('[data-page]')].find((pg) => pg.getBoundingClientRect().bottom >= base)
      setPage(first ? Number(first.dataset.page) : 1)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [docTick])

  /** 跳页输入框（跟随当前页；回车或失焦提交） */
  const [jump, setJump] = useState('1')
  useEffect(() => setJump(String(page)), [page])

  const fitScale = useContainerFit(scrollerRef, pdfRef, docTick)

  if (loadError) return <Unavailable message={loadError} />

  const commitJump = () => {
    const n = Number(jump)
    if (n >= 1 && n <= (pages || 1)) jumpTo(n)
    else setJump(String(page))
  }

  return (
    <div className="card overflow-hidden">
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
        <button
          className="flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-[12px] text-ink-2 transition-colors hover:border-brand hover:text-brand"
          onClick={() => setPresent(true)}
        >
          <Play size={12} /> 播放
        </button>
        <div className="ml-auto flex items-center gap-3 text-ink-3">
          <span className="flex items-center gap-1 tabular-nums">
            <input
              value={jump}
              onChange={(e) => setJump(e.target.value.replace(/\D/g, ''))}
              onBlur={commitJump}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  ;(e.target as HTMLInputElement).blur()
                }
              }}
              className="w-10 rounded-md border border-line bg-transparent px-1 py-0.5 text-center text-[12px] text-ink outline-none focus:border-brand"
              aria-label="跳转到指定页"
            />
            / {pages || '–'}
          </span>
        </div>
      </div>
      <div
        ref={scrollerRef}
        className="scrollbar-thin max-h-[calc(100vh-250px)] overflow-y-auto bg-chip px-6 py-6"
        data-pdf-scroller=""
      >
        {!pages && <div className="py-16 text-center text-[12.5px] text-ink-3">正在加载 PDF…</div>}
        {pages > 0 && Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
          <PdfPage
            key={n}
            n={n}
            pdf={pdfRef.current}
            scale={scale * fitScale}
            active={n === page}
          />
        ))}
      </div>
      {present && (
        <PdfPresent pdf={pdfRef.current} page={page} setPage={jumpTo} pages={pages} onClose={() => setPresent(false)} />
      )}
    </div>
  )
}

/** 适配容器宽度的基础缩放（上限 1.6，下限 0.4），容器变化时重算 */
/** pdfjs 文档句柄（只声明用到的部分） */
interface PdfHandle {
  getPage: (n: number) => Promise<any>
  numPages: number
  cleanup: () => Promise<void>
}

function useContainerFit(scrollerRef: React.RefObject<HTMLDivElement | null>, pdfRef: React.RefObject<PdfHandle | null>, tick: number) {
  const [fit, setFit] = useState(1)
  useEffect(() => {
    let cancelled = false
    const compute = async () => {
      const pdf = pdfRef.current
      const el = scrollerRef.current
      if (!pdf || !el) return
      try {
        const p = await pdf.getPage(1)
        if (cancelled) return
        const base = p.getViewport({ scale: 1 })
        setFit(Math.min(1.6, Math.max(0.4, (el.clientWidth - 48) / base.width)))
      } catch {}
    }
    void compute()
    const ro = new ResizeObserver(() => void compute())
    if (scrollerRef.current) ro.observe(scrollerRef.current)
    return () => {
      cancelled = true
      ro.disconnect()
    }
  }, [tick, scrollerRef, pdfRef])
  return fit
}

/** 单页：只在接近视口时才真正渲染（省 CPU / 内存），远离视口后释放画布 */
function PdfPage({
  n,
  pdf,
  scale,
  active,
}: {
  n: number
  pdf: PdfHandle | null
  scale: number
  active: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(false)
  const [rendered, setRendered] = useState(false)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const taskRef = useRef<{ cancel: () => void } | null>(null)

  // 接近视口才渲染：上下各预渲染 1 页
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { root: null, rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  // 渲染（或按新尺寸重渲染）
  useEffect(() => {
    if (!near || !pdf) return
    let cancelled = false
    ;(async () => {
      try {
        const p = await pdf.getPage(n)
        if (cancelled) return
        const base = p.getViewport({ scale: 1 })
        const viewport = p.getViewport({ scale })
        setSize({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) })
        const canvas = canvasRef.current
        if (!canvas) return
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        taskRef.current?.cancel()
        const ctx = canvas.getContext('2d')!
        const task = p.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
        taskRef.current = task
        await task.promise
        if (!cancelled) setRendered(true)
      } catch (e) {
        if (!cancelled && (e as Error).name !== 'RenderingCancelledException') console.warn('[pdf] page', n, e)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [near, pdf, n, scale])

  // 页尺寸占位：用第一页的宽高比先撑开高度，避免滚动条跳动
  const placeholderH = size?.h ?? Math.round((scale * 612 * 297) / 210) // A4 比例兜底
  return (
    <div
      ref={ref}
      data-page={n}
      className={`mx-auto mb-5 flex justify-center ${active ? 'ring-1 ring-brand/25' : ''}`}
      style={{ minHeight: placeholderH }}
    >
      <canvas ref={canvasRef} className={`rounded bg-card shadow-pop transition-opacity ${rendered ? 'opacity-100' : 'opacity-0'}`} style={{ display: rendered ? 'block' : 'none', maxWidth: '100%' }} />
      {!rendered && (
        <div className="flex items-center justify-center rounded bg-card text-[12px] text-ink-3 shadow-pop" style={{ width: size?.w, height: size?.h ?? placeholderH }}>
          {near ? `第 ${n} 页 渲染中…` : ''}
        </div>
      )}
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
  }, [doc.id, doc.ext, doc.updatedAt])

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

/** 单页幻灯片画布：按给定像素宽把形状元素绝对定位还原（阅读视图与放映共用） */
function SlideCanvas({ slide, width, className }: { slide: PptxSlide; width: number; className?: string }) {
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
    <div className={`relative overflow-hidden bg-white ${className ?? ''}`} style={{ width, height: slide.h * scale }}>
      {slide.els.map(renderEl)}
    </div>
  )
}

/* ---------- 放映模式：PPT 版式与 PDF 共用外壳 ---------- */

function useViewport() {
  const [vp, setVp] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return vp
}

/** 放映键盘：←/→/空格 翻页，Home/End 跳转，Esc 退出；放映期间锁定页面滚动 */
function usePresentKeys(count: number, idx: number, setIdx: (n: number) => void, onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(e.key)) {
        e.preventDefault()
        setIdx(Math.min(count - 1, idx + 1))
      } else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) {
        e.preventDefault()
        setIdx(Math.max(0, idx - 1))
      } else if (e.key === 'Home') {
        e.preventDefault()
        setIdx(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        setIdx(count - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [count, idx, onClose, setIdx])
}

/** 全屏放映外壳：黑底、左右半屏点击翻页、底部页码与操作提示 */
function PresentShell({
  idx,
  total,
  onIdx,
  onClose,
  children,
}: {
  idx: number
  total: number
  onIdx: (updater: (i: number) => number) => void
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <div
      data-present-shell=""
      className="fixed inset-0 z-[200] flex flex-col bg-[#0b0e14]"
      onClick={(e) => {
        if (e.clientX > window.innerWidth / 2) onIdx((i) => Math.min(total - 1, i + 1))
        else onIdx((i) => Math.max(0, i - 1))
      }}
    >
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">{children}</div>
      <div className="pointer-events-none flex items-center justify-between px-5 pb-3 text-[12px] text-white/45">
        <span>← → / 空格 翻页 · 点击左右半屏翻页 · Esc 退出</span>
        <span className="tabular-nums">
          {idx + 1} / {total}
        </span>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
        className="absolute right-4 top-4 rounded-lg bg-white/10 p-2 text-white/70 transition-colors hover:bg-white/20 hover:text-white"
        aria-label="退出放映"
      >
        <X size={16} />
      </button>
    </div>
  )
}

function PptxPresent({ slides, start, onClose }: { slides: PptxSlide[]; start: number; onClose: (finalIdx: number) => void }) {
  const [idx, setIdx] = useState(start)
  const vp = useViewport()
  usePresentKeys(slides.length, idx, setIdx, () => onClose(idx))
  const slide = slides[Math.min(idx, slides.length - 1)]
  const width = Math.min(vp.w * 0.94, vp.h * 0.88 * (slide.w / slide.h))
  return (
    <PresentShell idx={idx} total={slides.length} onIdx={setIdx} onClose={() => onClose(idx)}>
      <SlideCanvas slide={slide} width={width} className="rounded-lg shadow-[0_20px_80px_rgb(0_0_0/0.55)]" />
    </PresentShell>
  )
}

function PdfPresent({
  pdf,
  page,
  setPage,
  pages,
  onClose,
}: {
  pdf: PdfHandle | null
  page: number
  /** 翻页（1-based） */
  setPage: (n: number) => void
  pages: number
  onClose: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const vp = useViewport()
  usePresentKeys(pages || 1, page - 1, (i) => setPage(i + 1), onClose)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      if (!pdf) return
      const canvas = canvasRef.current
      if (!canvas) return
      try {
        const p = await pdf.getPage(Math.min(page, pages || 1))
        const base = p.getViewport({ scale: 1 })
        const fit = Math.min(vp.w / base.width, (vp.h * 0.92) / base.height)
        const viewport = p.getViewport({ scale: fit })
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const ctx = canvas.getContext('2d')!
        const task = p.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
        await task.promise
        if (cancelled) return
      } catch {
        /* 渲染被取消属于正常流程 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pdf, page, vp, pages])

  return (
    <PresentShell
      idx={pages ? page - 1 : 0}
      total={pages || 1}
      onIdx={(updater) => setPage(Math.min(Math.max(1, pages || 1), Math.max(1, updater(page - 1) + 1)))}
      onClose={onClose}
    >
      <canvas ref={canvasRef} className="shadow-[0_20px_80px_rgb(0_0_0/0.55)]" />
    </PresentShell>
  )
}

function PptxViewer({ doc }: { doc: DocumentDto }) {
  const [slides, setSlides] = useState<PptxSlide[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [mode, setMode] = useState<'slide' | 'outline'>('slide')
  const [present, setPresent] = useState(false)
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
}, [doc.id, doc.updatedAt])

  if (error) return <Unavailable message={error} />
  if (!slides) {
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={6} label="正在解析幻灯片…" />
      </div>
    )
  }

  const slide = slides[active] ?? slides[0]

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
        <button
          className="flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-[12px] text-ink-2 transition-colors hover:border-brand hover:text-brand"
          onClick={() => setPresent(true)}
        >
          <Play size={12} /> 播放演示
        </button>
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
            <SlideCanvas
              slide={slide}
              width={width}
              className="mx-auto rounded-xl border border-line shadow-[0_6px_24px_rgb(20_30_50/0.12)]"
            />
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

      {present && (
        <PptxPresent
          slides={slides}
          start={active}
          onClose={(i) => {
            setActive(i)
            setPresent(false)
          }}
        />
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

/* ---------- Markdown / TXT：阅读 + 应用内编辑 ---------- */

function TextViewer({ doc }: { doc: DocumentDto }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  // 编辑态
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [showPreview, setShowPreview] = useState(true)

  useEffect(() => {
    api
      .get<{ content: string }>(`/library/public/${doc.id}/text`)
      .then((r) => setText(r.content))
      .catch((e: Error) => setError(e.message))
  }, [doc.id, doc.updatedAt])

  const isMd = doc.ext === 'md'
  const readHtml = useMemo(() => {
    if (text === null) return ''
    if (!isMd) {
      const lines = text.split('\n').map((l) => escapeHtml(l)).join('\n')
      return `<p class="whitespace-pre-wrap">${lines}</p>`
    }
    return renderMarkdown(prepareMarkdown(text))
  }, [text, isMd])

  /** 编辑器右侧实时预览（仅 md） */
  const draftHtml = useMemo(() => (isMd ? renderMarkdown(prepareMarkdown(draft)) : ''), [draft, isMd])

  // 文内搜索：基于 React 数据做高亮（先按纯文本切分，再交给渲染器），
  // 不再直接改写 dangerouslySetInnerHTML 的 DOM——那样 React 重渲染会以 HTML 为准覆盖掉高亮。
  const highlighted = useMemo(() => {
    const q = query.trim()
    if (!q) return readHtml
    const esc = (x: string) => x.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
    const re = new RegExp(`(${esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi')
    // 只对渲染后的段落/列表/表格文字做替换，跳过标签本身
    return readHtml.replace(/>([^<]+)</g, (_m, t: string) => `>${t.replace(re, '<mark class="zj-hl">$1</mark>')}<`)
  }, [readHtml, query])

  // 有命中时滚动到第一处
  useEffect(() => {
    if (!query.trim()) return
    const t = setTimeout(() => {
      bodyRef.current?.querySelector('mark.zj-hl')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 60)
    return () => clearTimeout(t)
  }, [highlighted, query])

  const startEdit = () => {
    setDraft(text ?? '')
    setDirty(false)
    setEditing(true)
  }

  const save = async () => {
    if (saving || !dirty) return
    setSaving(true)
    try {
      await api.put<DocumentDto>(`/library/${doc.id}/content`, { content: draft })
      setText(draft)
      setEditing(false)
      setDirty(false)
      toast.success('已保存（旧内容已留档为历史版本）')
      invalidate()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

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

  if (editing) {
    return (
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2">
          <PenLine size={13} className="text-brand" />
          <span className="text-[12.5px] font-medium text-brand">编辑中</span>
          {dirty && <span className="h-1.5 w-1.5 rounded-full bg-warn" title="有未保存的修改" />}
          <span className="text-[11.5px] text-ink-3">{draft.length} 字符</span>
          {isMd && (
            <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-2">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-[#3f7dfb]"
                checked={showPreview}
                onChange={(e) => setShowPreview(e.target.checked)}
              />
              实时预览
            </label>
          )}
          <div className="ml-auto flex items-center gap-2">
            <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[10.5px] text-ink-3 sm:block">⌘S 保存</kbd>
            <button className="btn btn-ghost !py-1 !text-[12px]" onClick={() => (dirty ? setDiscardOpen(true) : setEditing(false))}>
              取消
            </button>
            <button className="btn btn-primary !py-1 !text-[12px]" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
        <div className={`grid ${isMd && showPreview ? 'lg:grid-cols-2 lg:divide-x lg:divide-line' : ''}`}>
          <textarea
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setDirty(true)
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                void save()
              }
            }}
            spellCheck={false}
            placeholder="开始输入…"
            className="scrollbar-thin min-h-[560px] w-full resize-y bg-transparent p-8 font-mono text-[13.5px] leading-[1.8] text-ink outline-none placeholder:text-ink-3"
            aria-label="编辑文档内容"
          />
          {isMd && showPreview && (
            <div className="scrollbar-thin min-h-[560px] overflow-auto bg-sunken/50 p-8">
              <div className="md-body mx-auto max-w-[720px] text-[13.5px] leading-[1.85] text-ink" dangerouslySetInnerHTML={{ __html: draftHtml }} />
            </div>
          )}
        </div>
        <ConfirmDialog
          open={discardOpen}
          title="放弃修改？"
          message="有未保存的修改，退出后将丢失。"
          onCancel={() => setDiscardOpen(false)}
          onConfirm={() => {
            setDiscardOpen(false)
            setEditing(false)
            setDirty(false)
          }}
        />
      </div>
    )
  }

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
        <button
          className="flex shrink-0 items-center gap-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-ink-2 transition-colors hover:border-brand hover:text-brand"
          onClick={startEdit}
        >
          <PenLine size={12} /> 编辑
        </button>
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

/* ---------- Word 编辑稿（mai_portal 模式：编辑 Markdown，导出时转成 Word） ---------- */

function WordDraftEditor({ doc, onClose }: { doc: DocumentDto; onClose: () => void }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [draft, setDraft] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [imported, setImported] = useState(false)
  const [showPreview, setShowPreview] = useState(true)
  /** replace：用编辑稿替换原文档；close：有未保存修改时退出 */
  const [confirmKind, setConfirmKind] = useState<'replace' | 'close' | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .get<{ content: string; generated: boolean }>(`/library/${doc.id}/draft`)
      .then((r) => {
        if (cancelled) return
        setDraft(r.content)
        if (r.generated) setImported(true)
      })
      .catch((e: Error) => setError(e.message))
    return () => {
      cancelled = true
    }
  }, [doc.id])

  const saveDraft = async () => {
    if (draft === null || saving) return
    setSaving(true)
    try {
      await api.put(`/library/${doc.id}/draft`, { content: draft })
      setDirty(false)
      toast.success('编辑稿已保存')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /** 导出 Word → 直接作为新文件替换原文档（replace 会自动留档旧文件） */
  const replaceWithDraft = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (dirty) {
        await api.put(`/library/${doc.id}/draft`, { content: draft! })
        setDirty(false)
      }
      const res = await fetch(`/api/library/${doc.id}/export/docx`)
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(j?.error?.message ?? `导出失败（${res.status}）`)
      }
      const blob = await res.blob()
      const form = new FormData()
      form.append('file', new File([blob], `${doc.name}.docx`, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
      await upload(`/library/${doc.id}/replace`, form)
      toast.success('已按编辑稿重新排版并替换原文档（旧文件留档为历史版本）')
      invalidate()
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
      setConfirmKind(null)
    }
  }

  const tryClose = () => (dirty ? setConfirmKind('close') : onClose())

  if (error) return <Unavailable message={error} />
  if (draft === null)
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={8} label="正在从 Word 文件导入编辑稿…" />
      </div>
    )

  const previewHtml = renderMarkdown(prepareMarkdown(draft))

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2">
        <button className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-ink-2 hover:border-brand hover:text-brand" onClick={tryClose}>
          <ChevronLeft size={12} /> 返回预览
        </button>
        <span className="text-[12.5px] font-medium text-brand">Word 编辑稿</span>
        {dirty && <span className="h-1.5 w-1.5 rounded-full bg-warn" title="有未保存的修改" />}
        <span className="text-[11.5px] text-ink-3">{draft.length} 字符</span>
        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-2">
          <input type="checkbox" className="h-3.5 w-3.5 accent-[#3f7dfb]" checked={showPreview} onChange={(e) => setShowPreview(e.target.checked)} />
          实时预览
        </label>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[10.5px] text-ink-3 sm:block">⌘S 保存</kbd>
          <button className="btn btn-ghost !py-1 !text-[12px]" disabled={saving || !dirty} onClick={() => void saveDraft()}>
            {saving ? '保存中…' : '保存草稿'}
          </button>
          <button className="btn btn-ghost !py-1 !text-[12px]" onClick={() => window.location.assign(`/api/library/${doc.id}/export/docx`)}>
            <Download size={12} /> 下载 Word
          </button>
          <button className="btn btn-primary !py-1 !text-[12px]" disabled={busy} onClick={() => setConfirmKind('replace')}>
            {busy ? '排版中…' : '替换原文档'}
          </button>
        </div>
      </div>
      {imported && (
        <div className="border-b border-line bg-warn-soft px-4 py-2 text-[12px] text-[#8a6100] dark:text-warn">
          已从原 Word 文件导入编辑稿：文字、表格、列表会保留；复杂版式（分栏、文本框、艺术字）会被简化。改完点「替换原文档」即可重新排版成 Word。
        </div>
      )}
      <div className="grid lg:grid-cols-2 lg:divide-x lg:divide-line">
        <textarea
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setDirty(true)
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              void saveDraft()
            }
          }}
          spellCheck={false}
          placeholder="编辑稿内容…"
          className="scrollbar-thin min-h-[560px] w-full resize-y bg-transparent p-8 font-mono text-[13.5px] leading-[1.8] text-ink outline-none placeholder:text-ink-3"
          aria-label="Word 编辑稿"
        />
        {showPreview && (
          <div className="scrollbar-thin min-h-[560px] overflow-auto bg-sunken/50 p-8">
            <div className="md-body mx-auto max-w-[720px] text-[13.5px] leading-[1.85] text-ink" dangerouslySetInnerHTML={{ __html: previewHtml }} />
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmKind === 'replace'}
        title="按编辑稿替换原文档？"
        message="会把当前编辑稿转成排版完整的 Word 文件，覆盖原来的文件（旧文件自动留档为历史版本，可随时恢复）。"
        confirmLabel="替换"
        busy={busy}
        onCancel={() => setConfirmKind(null)}
        onConfirm={() => void replaceWithDraft()}
      />
      <ConfirmDialog
        open={confirmKind === 'close'}
        title="放弃未保存的修改？"
        message="编辑稿有未保存的修改，返回预览后修改仍在（可再次进入编辑器继续），但刷新页面后会丢失。"
        confirmLabel="返回预览"
        onCancel={() => setConfirmKind(null)}
        onConfirm={() => {
          setConfirmKind(null)
          onClose()
        }}
      />
    </div>
  )
}

/* ---------- PPT 大纲编辑（按大纲重新生成简洁版 PPT） ---------- */

function PptOutlineEditor({ doc, onClose }: { doc: DocumentDto; onClose: () => void }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [text, setText] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/library/public/${doc.id}/file`)
        if (!res.ok) throw new Error(`读取失败（${res.status}）`)
        const parsed = await parsePptx(await res.blob())
        if (cancelled) return
        // 只用文字大纲，图片等媒体立即释放
        const urls: string[] = []
        for (const s of parsed.slides) for (const el of s.els) if (el.kind === 'image') urls.push(el.src)
        setText(slidesToOutline(parsed.slides))
        revokeMedia(urls)
      } catch (e) {
        if (!cancelled) setError((e as Error).message)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [doc.id])

  const tryClose = () => {
    if (dirty) setConfirmClose(true)
    else onClose()
  }

  const buildBlob = async (): Promise<Blob> => outlineToPptxBlob(parseOutline(text ?? ''))

  const downloadPpt = async () => {
    if (busy) return
    setBusy(true)
    try {
      const blob = await buildBlob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${doc.name}.pptx`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
      toast.success('已生成并下载新 PPT')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const replaceWithOutline = async () => {
    if (busy) return
    setBusy(true)
    try {
      const blob = await buildBlob()
      const form = new FormData()
      form.append('file', new File([blob], `${doc.name}.pptx`, { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }))
      await upload(`/library/${doc.id}/replace`, form)
      toast.success('已按大纲生成新 PPT 并替换原文档（旧文件留档为历史版本）')
      invalidate()
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
      setConfirmReplace(false)
    }
  }

  if (error) return <Unavailable message={error} />
  if (text === null)
    return (
      <div className="card min-h-[420px] p-8">
        <LoadingBlock rows={6} label="正在读取 PPT 大纲…" />
      </div>
    )

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2">
        <button className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-ink-2 hover:border-brand hover:text-brand" onClick={tryClose}>
          <ChevronLeft size={12} /> 返回预览
        </button>
        <span className="text-[12.5px] font-medium text-brand">PPT 大纲编辑</span>
        {dirty && <span className="h-1.5 w-1.5 rounded-full bg-warn" title="有未应用的修改" />}
        <span className="text-[11.5px] text-ink-3">{parseOutline(text).length} 页</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button className="btn btn-ghost !py-1 !text-[12px]" disabled={busy} onClick={() => void downloadPpt()}>
            <Download size={12} /> 下载 PPT
          </button>
          <button className="btn btn-primary !py-1 !text-[12px]" disabled={busy} onClick={() => setConfirmReplace(true)}>
            {busy ? '生成中…' : '替换原文档'}
          </button>
        </div>
      </div>
      <div className="border-b border-line bg-warn-soft px-4 py-2 text-[12px] text-[#8a6100] dark:text-warn">
        大纲编辑会按内容<b>重新生成一份简洁版 PPT</b>（统一的标题+要点版式），不保留原模板、图片与复杂排版；格式：`## 页标题` + 缩进要点。需要保留原排版时请用「替换文件」。
      </div>
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setDirty(true)
        }}
        spellCheck={false}
        placeholder={'## 1. 页标题\n- 要点\n  - 子要点'}
        className="scrollbar-thin min-h-[540px] w-full resize-y bg-transparent p-8 font-mono text-[13.5px] leading-[1.8] text-ink outline-none placeholder:text-ink-3"
        aria-label="PPT 大纲"
      />
      <ConfirmDialog
        open={confirmReplace}
        title="按大纲生成并替换原文档？"
        message="会用当前大纲生成一份简洁版 PPT 覆盖原文件（原模板与图片不保留；旧文件自动留档为历史版本，可随时恢复）。"
        confirmLabel="生成并替换"
        busy={busy}
        onCancel={() => setConfirmReplace(false)}
        onConfirm={() => void replaceWithOutline()}
      />
      <ConfirmDialog
        open={confirmClose}
        title="放弃未应用的修改？"
        message="大纲有未应用的修改，返回预览后修改仍在（可再次进入编辑器继续），但刷新页面后会丢失。"
        confirmLabel="返回预览"
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => {
          setConfirmClose(false)
          onClose()
        }}
      />
    </div>
  )
}

/* ---------- 单文档 AI 分析（阅读页内嵌面板） ---------- */

const AI_KINDS: { key: AiAnalysisKind; label: string }[] = [
  { key: 'summary', label: '摘要' },
  { key: 'keypoints', label: '要点' },
  { key: 'outline', label: '大纲' },
  { key: 'terms', label: '术语' },
  { key: 'action', label: '待办' },
]

function DocAiPanel({ doc }: { doc: DocumentDto }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [kind, setKind] = useState<AiAnalysisKind>('summary')
  const [results, setResults] = useState<Partial<Record<AiAnalysisKind, string>>>({})
  const settings = useQuery({ queryKey: ['ai-settings'], queryFn: () => api.get<{ hasKey: boolean }>('/ai/settings') })

  const analyze = useMutation({
    mutationFn: (k: AiAnalysisKind) => api.post<{ answer: string }>(`/ai/analyze`, { docId: doc.id, kind: k }),
    onSuccess: (r, k) => setResults((prev) => ({ ...prev, [k]: r.answer })),
    onError: (e: Error) => toast.error(e.message),
  })
  // 打开面板即自动生成当前标签的结果（已缓存则跳过）
  const autoStarted = useRef(false)
  useEffect(() => {
    if (autoStarted.current || !settings.data?.hasKey) return
    autoStarted.current = true
    analyze.mutate(kind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.data?.hasKey])
  /** 从「待办」结果里把以 - / 1. 开头的行一键加入待办（进收件箱） */
  const addToTodos = async () => {
    const text = results.action
    if (!text) return
    const lines = text.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim()).filter((l) => l && !/^[【（(]/.test(l) && l.length > 3 && l.length < 200)
    let n = 0
    for (const title of lines.slice(0, 15)) {
      try {
        await api.post('/todos', { title })
        n++
      } catch {}
    }
    if (n) {
      toast.success(`已添加 ${n} 条到收件箱`)
      invalidate()
    } else toast.info('没有识别到可添加的条目')
  }

  const configured = settings.data?.hasKey ?? true
  return (
    <div className="card mt-4 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Sparkles size={14} className="text-brand" />
        <span className="text-[13px] font-semibold">AI 分析</span>
        <div className="ml-2 flex flex-wrap gap-1">
          {AI_KINDS.map((k) => (
            <button
              key={k.key}
              className={`rounded-md px-2.5 py-1 text-[12px] transition-colors ${
                kind === k.key ? 'bg-brand-soft font-medium text-brand' : 'text-ink-2 hover:bg-raise'
              }`}
              onClick={() => {
                setKind(k.key)
                if (!results[k.key] && !analyze.isPending) analyze.mutate(k.key)
              }}
              aria-pressed={kind === k.key}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {kind === 'action' && results.action && (
            <button className="btn btn-ghost !py-1 !text-[12px]" onClick={() => void addToTodos()}>
              加入待办
            </button>
          )}
          <button
            className="rounded p-1 text-[12px] text-ink-3 hover:bg-raise hover:text-brand"
            onClick={() => analyze.mutate(kind)}
            disabled={analyze.isPending}
            title="重新生成"
          >
            <RefreshCw size={13} className={analyze.isPending ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>
      <div className="min-h-[140px] px-5 py-4">
        {!configured ? (
          <p className="text-[12.5px] text-ink-3">
            还没有配置模型。前往{' '}
            <Link to="/insights" className="text-brand hover:underline">
              AI 洞察
            </Link>{' '}
            页填写 API Key 后即可使用。
          </p>
        ) : analyze.isPending && !results[kind] ? (
          <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <Loader2 size={14} className="animate-spin" /> 正在分析…
          </div>
        ) : results[kind] ? (
          <div className="md-body max-w-[760px] text-[13.5px] leading-[1.8] text-ink" dangerouslySetInnerHTML={{ __html: renderMarkdown(prepareMarkdown(results[kind]!)) }} />
        ) : (
          <p className="text-[12.5px] text-ink-3">点击「重新生成」开始分析这份文档。</p>
        )}
      </div>
    </div>
  )
}
