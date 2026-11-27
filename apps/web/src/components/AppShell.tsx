import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  BookOpen,
  CheckSquare,
  Command,
  FileUp,
  Home,
  LayoutGrid,
  Menu,
  PenLine,
  RefreshCw,
  Settings2,
  Sparkles,
  Star,
  X,
} from 'lucide-react'
import { useOverview, useSettings } from '@/lib/queries'
import { fmtBytes } from '@/lib/format'
import { GlobalSearch } from './GlobalSearch'

export type NavKey = 'home' | 'todos' | 'notes' | 'library' | 'starred' | 'sync' | 'settings'

const NAV: { key: NavKey; label: string; icon: typeof Home; href: string; countKey?: 'todos' | 'notes' }[] = [
  { key: 'home', label: '首页', icon: Home, href: '/' },
  { key: 'todos', label: '待办', icon: CheckSquare, href: '/todos', countKey: 'todos' },
  { key: 'notes', label: '笔记', icon: PenLine, href: '/notes', countKey: 'notes' },
]

interface ShellProps {
  active: NavKey
  children: ReactNode
  /** 页面头部的标题区 */
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  /** 内容区最大宽度 */
  maxWidth?: number
}

export function AppShell({ active, children, title, subtitle, actions, maxWidth = 1180 }: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const { data: overview } = useOverview()
  const { data: settings } = useSettings()
  const counts = overview?.counts

  const drawerRef = useRef<HTMLElement>(null)
  const menuBtnRef = useRef<HTMLButtonElement>(null)

  // 路由变化时关闭移动端抽屉
  useEffect(() => {
    setMobileOpen(false)
  }, [active])

  // 抽屉：打开后聚焦第一个链接；Esc 关闭；关闭后焦点回到汉堡按钮
  useEffect(() => {
    if (!mobileOpen) return
    const first = drawerRef.current?.querySelector<HTMLElement>('a, button')
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false)
        menuBtnRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mobileOpen])

  return (
    <div className="flex min-h-screen bg-bg">
      {/* ---------- 侧边栏（桌面常驻 / 移动端抽屉） ---------- */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-[rgb(20_28_44/0.28)] lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside
        ref={drawerRef}
        id="app-drawer"
        data-open={mobileOpen ? 'true' : 'false'}
        className={`fixed inset-y-0 left-0 z-50 flex w-[248px] shrink-0 flex-col border-r border-line bg-white px-3.5 py-5 transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0 shadow-pop' : '-translate-x-full'
        }`}
      >
        <div className="mb-1 flex items-center gap-2.5 px-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-gradient-to-br from-[#4b8bff] to-[#6f63f5] text-[15px] font-bold text-white shadow-[0_4px_12px_rgb(79_120_245/0.32)]">
            知
          </div>
          <div className="leading-tight">
            <div className="text-[15px] font-semibold tracking-[0.2px]">知记</div>
            <div className="text-[11px] text-ink-3">Personal Knowledge</div>
          </div>
          <button
            className="ml-auto rounded-md p-1 text-ink-3 hover:bg-[#f3f5f9] lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="关闭导航"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="mt-3 flex flex-col gap-0.5">
          <NavSection>工作台</NavSection>
          {NAV.map((item) => (
            <NavItem
              key={item.key}
              href={item.href}
              icon={<item.icon size={16} strokeWidth={1.9} />}
              label={item.label}
              active={active === item.key && !(item.key === 'library')}
              count={item.countKey ? counts?.[item.countKey] : undefined}
            />
          ))}

          <NavSection>知识库</NavSection>
          <NavItem href="/library" icon={<LayoutGrid size={16} strokeWidth={1.9} />} label="全部文档" active={active === 'library'} count={counts?.documents} />
          <NavItem href="/library?filter=starred" icon={<Star size={16} strokeWidth={1.9} />} label="收藏" active={active === 'starred'} />

          <NavSection>系统</NavSection>
          <NavItem href="/sync" icon={<RefreshCw size={16} strokeWidth={1.9} />} label="同步设置" active={active === 'sync'} />
          <NavItem href="/settings" icon={<Settings2 size={16} strokeWidth={1.9} />} label="偏好设置" active={active === 'settings'} />
        </nav>

        {/* 侧边摘要 */}
        <div className="mt-5 border-t border-line pt-4">
          <div className="px-2.5 pb-2 text-[11px] tracking-[0.5px] text-ink-3">我的记录</div>
          {[
            { href: '/library', icon: <LayoutGrid size={14} />, label: '文档', value: counts?.documents, tone: 'text-brand' },
            { href: '/notes', icon: <PenLine size={14} />, label: '笔记', value: counts?.notes, tone: 'text-ok' },
            { href: '/todos', icon: <CheckSquare size={14} />, label: '待办', value: counts?.todos, tone: 'text-plum' },
          ].map((s) => (
            <a
              key={s.label}
              href={s.href}
              className="flex items-center justify-between rounded-[9px] px-2.5 py-2 text-[13px] text-ink-2 transition-colors hover:bg-[#f6f8fb]"
            >
              <span className="flex items-center gap-2">
                <span className="text-ink-3">{s.icon}</span>
                {s.label}
              </span>
              <span className={`font-numeric text-[13px] ${s.tone}`}>{s.value ?? '–'}</span>
            </a>
          ))}
          {overview && (
            <div className="mx-2.5 mt-3 rounded-[10px] bg-[#f9fafc] px-3 py-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-3">
                <span>本地存储</span>
                <span className="tabular-nums">
                  {fmtBytes(overview.storage.usedBytes)} / {fmtBytes(overview.storage.quotaBytes)}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[#e8ecf3]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#4b8bff] to-[#6f63f5] transition-[width] duration-500"
                  style={{ width: `${Math.min(100, (overview.storage.usedBytes / overview.storage.quotaBytes) * 100).toFixed(1)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="mt-auto flex items-center gap-2.5 border-t border-line px-2 pt-4">
          <div className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[#e8ecf3] text-[12px] font-semibold text-ink-2">
            {(settings?.nickname ?? '张')[0]}
          </div>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[12.5px] font-semibold">{settings?.nickname ?? '…'}</div>
            <div className="text-[11px] text-ink-3">本地存储 · 已保存</div>
          </div>
        </div>
      </aside>

      {/* ---------- 主区域 ---------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-line/80 bg-bg/85 backdrop-blur-md">
          <div className="mx-auto flex items-center gap-3 px-5 py-3 lg:px-9" style={{ maxWidth }}>
            <button
              ref={menuBtnRef}
              className="rounded-lg border border-line bg-white p-1.5 text-ink-2 lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="打开导航"
              aria-expanded={mobileOpen}
              aria-controls="app-drawer"
            >
              <Menu size={16} />
            </button>
            <GlobalSearch />
            <div className="ml-auto flex items-center gap-2">
              <span className="hidden items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11.5px] text-ink-3 xl:flex">
                <Command size={12} /> K
                <span className="text-[#c6cdd8]">/</span>
                <span>快速搜索</span>
              </span>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full flex-1 px-5 pb-20 pt-6 lg:px-9 lg:pt-7" style={{ maxWidth }}>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4 max-sm:items-start">
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] font-[650] leading-snug tracking-[0.2px]">{title}</h1>
              {subtitle && <div className="mt-1 text-[13px] text-ink-3">{subtitle}</div>}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          </div>
          {children}
        </main>
      </div>
    </div>
  )
}

function NavSection({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1.5 pt-3.5 text-[11px] tracking-[0.5px] text-ink-3">{children}</div>
}

function NavItem({
  href,
  icon,
  label,
  active,
  count,
}: {
  href: string
  icon: ReactNode
  label: string
  active: boolean
  count?: number
}) {
  return (
    <a
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`group relative flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13.5px] transition-colors ${
        active ? 'bg-brand-soft font-semibold text-brand' : 'text-ink-2 hover:bg-[#f4f6fa] hover:text-ink'
      }`}
    >
      <span className={active ? 'text-brand' : 'text-ink-3 group-hover:text-ink-2'}>{icon}</span>
      <span className="flex-1">{label}</span>
      {count !== undefined && (
        <span
          className={`rounded-full px-1.5 py-px text-[11px] tabular-nums ${
            active ? 'bg-[#d9e5ff] text-brand' : 'bg-[#f0f2f6] text-ink-2'
          }`}
        >
          {count}
        </span>
      )}
    </a>
  )
}

/* ---------- 页面通用的“新建”下拉 ---------- */

export function NewMenu({
  onNewTodo,
  onNewNote,
  onUpload,
}: {
  onNewTodo?: () => void
  onNewNote?: () => void
  onUpload?: () => void
}) {
  return (
    <NewMenuInner onNewTodo={onNewTodo} onNewNote={onNewNote} onUpload={onUpload} />
  )
}

function NewMenuInner({ onNewTodo, onNewNote, onUpload }: { onNewTodo?: () => void; onNewNote?: () => void; onUpload?: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const items = [
    onNewTodo && { icon: <CheckSquare size={15} />, label: '新建待办', hint: 'T', run: onNewTodo },
    onNewNote && { icon: <PenLine size={15} />, label: '写笔记', hint: 'N', run: onNewNote },
    onUpload && { icon: <FileUp size={15} />, label: '上传文档', hint: '', run: onUpload },
  ].filter(Boolean) as { icon: ReactNode; label: string; hint: string; run: () => void }[]

  return (
    <div ref={ref} className="relative">
      <button className="btn btn-primary gap-1.5" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu">
        <span className="text-[15px] leading-none">＋</span> 新建
      </button>
      {open && (
        <div
          role="menu"
          className="rise-in absolute right-0 top-[calc(100%+8px)] z-40 w-44 rounded-xl border border-line bg-white p-1.5 shadow-pop"
        >
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              onClick={() => {
                setOpen(false)
                it.run()
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-ink-2 transition-colors hover:bg-[#f5f7fb] hover:text-brand"
            >
              <span className="text-brand">{it.icon}</span>
              <span className="flex-1">{it.label}</span>
              {it.hint && <kbd className="rounded border border-line px-1 text-[10px] text-ink-3">{it.hint}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** 空状态里常用的“首次引导”卡片 */
export function OnboardingCard({ icon, title, desc, action, onAction }: { icon?: ReactNode; title: string; desc: string; action: string; onAction: () => void }) {
  return (
    <div className="card flex items-center gap-4 p-5">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
        {icon ?? <Sparkles size={18} />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium">{title}</div>
        <div className="text-xs text-ink-3">{desc}</div>
      </div>
      <button className="btn btn-ghost shrink-0 !py-2" onClick={onAction}>
        {action} <ArrowRight size={13} />
      </button>
    </div>
  )
}

