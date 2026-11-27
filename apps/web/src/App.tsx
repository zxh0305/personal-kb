import { useState, useEffect } from 'react'
import { HomePage } from './pages/Home'
import { TodosPage } from './pages/Todos'
import { NotesPage } from './pages/Notes'
import { LibraryPage } from './pages/Library'
import { DocPage } from './pages/Doc'
import { SyncPage } from './pages/Sync'
import { SettingsPage } from './pages/Settings'

/**
 * 轻量路由：不引入路由库。
 * 用 History API + 自定义事件，够用且启动快；页面状态由 TanStack Query 管理。
 */
export function useRoute(): { path: string; navigate: (to: string, opts?: { replace?: boolean }) => void; query: URLSearchParams } {
  const read = () => window.location.pathname + window.location.search
  const [route, setRoute] = useState(read)

  useEffect(() => {
    const onPop = () => setRoute(read())
    const onNav = () => setRoute(read())
    window.addEventListener('popstate', onPop)
    window.addEventListener('zhiji:navigate', onNav)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('zhiji:navigate', onNav)
    }
  }, [])

  const url = new URL(route, 'http://local')
  return {
    path: url.pathname,
    query: url.searchParams,
    navigate: (to, opts) => {
      const [p, s] = to.split('?')
      const samePath = p === location.pathname
      window.history[opts?.replace ? 'replaceState' : 'pushState']({}, '', s ? `${p}?${s}` : p)
      window.dispatchEvent(new Event('zhiji:navigate'))
      if (!samePath) window.scrollTo({ top: 0 })
    },
  }
}

/** 应用内跳转链接：保留浏览器“新标签打开”等原生行为 */
export function Link({
  to,
  children,
  className,
  onClick,
  ...rest
}: {
  to: string
  children: React.ReactNode
  className?: string
  onClick?: () => void
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'>) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        onClick?.()
        // 只有路径变化时才回到顶部（同一路由内的 hash / 查询变化不应跳走）
        const samePath = to.split('?')[0] === location.pathname
        window.history.pushState({}, '', to)
        window.dispatchEvent(new Event('zhiji:navigate'))
        if (!samePath) window.scrollTo({ top: 0 })
      }}
      {...rest}
    >
      {children}
    </a>
  )
}

const TITLES: Record<string, string> = {
  '/': '知记',
  '/todos': '待办 · 知记',
  '/notes': '笔记 · 知记',
  '/library': '知识库 · 知记',
  '/sync': '同步设置 · 知记',
  '/settings': '偏好设置 · 知记',
}

export function App() {
  const { path, navigate, query } = useRoute()

  useEffect(() => {
    document.title = path.startsWith('/docs/') ? '阅读 · 知记' : (TITLES[path] ?? '知记')
  }, [path])

  if (path === '/' || path === '') return <HomePage navigate={navigate} />
  if (path === '/todos') return <TodosPage navigate={navigate} query={query} />
  if (path === '/notes') return <NotesPage navigate={navigate} query={query} />
  if (path === '/library') return <LibraryPage navigate={navigate} query={query} />
  if (path.startsWith('/docs/')) return <DocPage id={path.slice('/docs/'.length)} navigate={navigate} />
  if (path === '/sync') return <SyncPage navigate={navigate} />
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
}
