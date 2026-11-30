import { lazy, Suspense, useEffect } from 'react'
import { useRoute } from '@/lib/router'

// 页面全部懒加载：首屏只带 AppShell + 首页，其余按需拉取（pdf/docx/pptxgenjs 本来就是独立 chunk）
const HomePage = lazy(() => import('./pages/Home').then((m) => ({ default: m.HomePage })))
const TodosPage = lazy(() => import('./pages/Todos').then((m) => ({ default: m.TodosPage })))
const NotesPage = lazy(() => import('./pages/Notes').then((m) => ({ default: m.NotesPage })))
const LibraryPage = lazy(() => import('./pages/Library').then((m) => ({ default: m.LibraryPage })))
const DocPage = lazy(() => import('./pages/Doc').then((m) => ({ default: m.DocPage })))
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })))
const TrashPage = lazy(() => import('./pages/Trash').then((m) => ({ default: m.TrashPage })))
const InsightsPage = lazy(() => import('./pages/Insights').then((m) => ({ default: m.InsightsPage })))

const TITLES: Record<string, string> = {
  '/': '知记',
  '/todos': '待办 · 知记',
  '/notes': '笔记 · 知记',
  '/library': '知识库 · 知记',
  '/trash': '回收站 · 知记',
  '/insights': 'AI 洞察 · 知记',
  '/settings': '设置 · 知记',
}

function PageFallback() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-ink-3">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-line border-t-brand" />
        <span className="text-[12.5px]">加载中…</span>
      </div>
    </div>
  )
}

/** 旧路径 → 新路径：同步纠正地址栏，再按新路径渲染（避免副作用重定向造成的空白帧） */
const PATH_ALIASES: Record<string, string> = { '/sync': '/settings' }
function useAliasPath(path: string): string {
  const target = PATH_ALIASES[path]
  if (target) {
    window.history.replaceState({}, '', target + window.location.search)
    return target
  }
  return path
}

export function App() {
  const route = useRoute()
  const path = useAliasPath(route.path)
  const { navigate, query } = route

  useEffect(() => {
    document.title = path.startsWith('/docs/') ? '阅读 · 知记' : (TITLES[path] ?? '知记')
  }, [path])

  const page = (() => {
    if (path === '/' || path === '') return <HomePage navigate={navigate} />
    if (path === '/todos') return <TodosPage navigate={navigate} query={query} />
    if (path === '/notes') return <NotesPage navigate={navigate} query={query} />
    if (path === '/library') return <LibraryPage navigate={navigate} query={query} />
    if (path.startsWith('/docs/')) return <DocPage id={path.slice('/docs/'.length)} navigate={navigate} />
    if (path === '/trash') return <TrashPage navigate={navigate} />
    if (path === '/insights') return <InsightsPage navigate={navigate} />
    if (path === '/settings') return <SettingsPage navigate={navigate} />
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-ink-2">
        <div className="text-[40px] font-bold text-[#dfe4ec]">404</div>
        <p className="text-sm">页面不存在</p>
        <button className="btn btn-ghost" onClick={() => navigate('/')}>
          回到首页
        </button>
      </div>
    )
  })()

  return <Suspense fallback={<PageFallback />}>{page}</Suspense>
}
