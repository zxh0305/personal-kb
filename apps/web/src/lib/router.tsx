import { useEffect, useState } from 'react'

/**
 * 轻量路由：不引入路由库。
 * 用 History API + 自定义事件，够用且启动快；页面状态由 TanStack Query 管理。
 * （从 App.tsx 抽出：AppShell 的侧栏导航也要用 Link，避免循环依赖）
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

/** 应用内跳转链接：SPA 导航，保留浏览器“新标签打开”等原生行为 */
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
