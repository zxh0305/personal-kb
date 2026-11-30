import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Check, Copy, Database, FolderOpen, Gauge, Keyboard, Monitor, Moon, Sun, Trash2, User } from 'lucide-react'
import { getThemePref, setThemePref, type ThemePref } from '@/lib/theme'
import { AppShell } from '@/components/AppShell'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtBytes } from '@/lib/format'
import { useInvalidate, useOverview, useSettings } from '@/lib/queries'
import { Link } from '@/lib/router'

/**
 * 设置：一个页面装完外观、个人信息、AI 模型、数据与备份、回收站、快捷键。
 * 原来的「同步设置」页合并进来（它只是一段说明 + 一个备份命令）。
 */
export function SettingsPage(_: { navigate: (to: string) => void }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const settings = useSettings()
  const { data: overview } = useOverview()

  const [nickname, setNickname] = useState('')
  const [quota, setQuota] = useState('')

  useEffect(() => {
    if (settings.data) {
      setNickname(settings.data.nickname)
      setQuota(String(settings.data.storageQuotaGb))
    }
  }, [settings.data])

  const dirty = settings.data && (nickname.trim() !== settings.data.nickname || quota !== String(settings.data.storageQuotaGb))
  const quotaNum = Number(quota)
  const quotaInvalid = !Number.isFinite(quotaNum) || quotaNum < 1 || quotaNum > 1000

  const save = useMutation({
    mutationFn: () => api.patch('/settings', { nickname: nickname.trim(), storageQuotaGb: Number(quota) }),
    onSuccess: () => {
      toast.success('设置已保存')
      invalidate()
      settings.refetch()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <AppShell
      active="settings"
      title="设置"
      subtitle="外观、称呼、AI 模型、数据备份都在这里。所有设置只保存在本机。"
      actions={
        <button className="btn btn-primary" disabled={!dirty || !nickname.trim() || quotaInvalid || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? '保存中…' : dirty ? (quotaInvalid ? '配额无效' : '保存修改') : '已保存'}
        </button>
      }
      maxWidth={880}
    >
      <div className="flex flex-col gap-5">
        <section className="card p-6">
          <h2 className="card-title mb-4 flex items-center gap-2">
            <Sun size={15} className="text-brand" /> 外观与个人信息
          </h2>
          <AppearancePicker />
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="field-label">称呼（用于首页问候）</label>
              <input className="input" maxLength={20} value={nickname} onChange={(e) => setNickname(e.target.value)} />
            </div>
            <div>
              <label className="field-label flex items-center gap-1">
                <Gauge size={12} /> 存储配额（GB）
              </label>
              <input
                className={`input ${quotaInvalid ? '!border-danger' : ''}`}
                type="number"
                min={1}
                max={1000}
                value={quota}
                aria-invalid={quotaInvalid}
                onChange={(e) => setQuota(e.target.value)}
              />
              <p className={`mt-1.5 text-[11.5px] ${quotaInvalid ? 'text-danger' : 'text-ink-3'}`}>
                {quotaInvalid ? '请输入 1 到 1000 之间的整数' : '只用于存储进度条展示，不会限制上传'}
              </p>
            </div>
          </div>
        </section>

        <section className="card p-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="card-title flex items-center gap-2">
              <Database size={15} className="text-brand" /> AI 模型
            </h2>
            <Link to="/insights" className="link-more">
              打开 AI 洞察 →
            </Link>
          </div>
          <p className="text-[12.5px] leading-relaxed text-ink-3">
            AI 洞察用的是你自己的大模型账号（默认 DeepSeek）。API Key 与模型设置在「AI 洞察」页右上角「模型设置」里，不在这里重复。
          </p>
        </section>

        <section className="card p-6">
          <h2 className="card-title mb-4 flex items-center gap-2">
            <FolderOpen size={15} className="text-brand" /> 数据与备份
          </h2>
          <div className="flex flex-col gap-3">
            <Row icon={<FolderOpen size={14} />} label="数据目录" value={settings.data?.dataDir ?? '…'} mono />
            <Row
              icon={<Gauge size={14} />}
              label="已使用"
              value={overview ? `${fmtBytes(overview.storage.usedBytes)}（${overview.storage.docCount} 个文档）` : '…'}
            />
          </div>
          <p className="mt-4 text-[12.5px] leading-relaxed text-ink-2">
            所有数据都在上面这个目录里（一个 SQLite 文件 + 文档文件夹）。整个复制走就是完整备份；也可以用命令打包：
          </p>
          <CodeBlock lines={['pnpm backup', '# 产物：backups/zhiji-YYYYmmdd-HHMMSS.tar.gz', '# 恢复：停掉服务 → 解压覆盖 data/ → 重新启动']} />
          <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
            想在手机上看？以 <code className="rounded bg-raise px-1 py-0.5">HOST=0.0.0.0 pnpm start</code> 启动后，同一 Wi-Fi 下访问{' '}
            <code className="rounded bg-raise px-1 py-0.5">http://电脑IP:8787</code>。注意此时没有登录保护，只在可信网络使用。
          </p>
        </section>

        <section className="card p-6">
          <div className="flex items-center justify-between">
            <h2 className="card-title flex items-center gap-2">
              <Trash2 size={15} className="text-brand" /> 回收站
            </h2>
            <Link to="/trash" className="link-more">
              打开回收站 →
            </Link>
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-3">删除的文档与笔记会保留在回收站，可随时恢复或彻底删除。</p>
        </section>

        <section className="card p-6">
          <h2 className="card-title mb-3 flex items-center gap-2">
            <Keyboard size={15} className="text-brand" /> 快捷键
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              ['⌘ K', '全局搜索；输入「t 内容」直接建待办，「n 标题」直接建笔记'],
              ['T', '新建待办'],
              ['N', '新建笔记'],
              ['⌘ S', '保存（笔记 / 文档编辑器）'],
              ['Esc', '关闭弹层 / 退出播放'],
              ['g 然后 t / n / l', '跳到待办 / 笔记 / 知识库'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 rounded-lg bg-sunken px-3 py-2 text-[12.5px]">
                <span className="text-ink-2">{v}</span>
                <kbd className="shrink-0 rounded border border-line bg-card px-1.5 py-0.5 text-[11px] text-ink-2">{k}</kbd>
              </div>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  )
}

/** 外观：跟随系统 / 浅色 / 深色（即刻生效，无需保存） */
function AppearancePicker() {
  const [pref, setPref] = useState<ThemePref>(() => getThemePref())
  const options = [
    { key: 'system', label: '跟随系统', icon: Monitor },
    { key: 'light', label: '浅色', icon: Sun },
    { key: 'dark', label: '深色', icon: Moon },
  ] as const
  return (
    <div className="flex rounded-[10px] border border-line p-0.5" role="radiogroup" aria-label="外观">
      {options.map((o) => (
        <button
          key={o.key}
          role="radio"
          aria-checked={pref === o.key}
          onClick={() => {
            setPref(o.key)
            setThemePref(o.key)
          }}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-[12.5px] transition-colors ${
            pref === o.key ? 'bg-raise font-medium text-ink' : 'text-ink-3 hover:text-ink-2'
          }`}
        >
          <o.icon size={14} />
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Row({ icon, label, value, mono }: { icon: React.ReactNode; label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-dashed border-line pb-2.5 text-[12.5px] last:border-0">
      <span className="flex shrink-0 items-center gap-1.5 text-ink-3">
        {icon}
        {label}
      </span>
      <span className={`min-w-0 break-all text-right text-ink ${mono ? 'font-mono text-[11.5px]' : ''}`}>{value}</span>
    </div>
  )
}

function CodeBlock({ lines }: { lines: string[] }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="relative mt-2 overflow-hidden rounded-xl bg-[#1e2431]">
      <pre className="overflow-x-auto scrollbar-thin px-4 py-3.5 text-[12px] leading-relaxed text-[#d6deeb]">
        {lines.map((l, i) => (
          <div key={i}>
            <span className="mr-3 select-none text-[#5c6a85]">{l.startsWith('#') ? ' ' : '$'}</span>
            {l}
          </div>
        ))}
      </pre>
      <button
        className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-md bg-card/10 px-2 py-1 text-[11px] text-white/80 hover:bg-card/20"
        onClick={() => {
          navigator.clipboard.writeText('pnpm backup').then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
      >
        {copied ? <Check size={11} /> : <Copy size={11} />}
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  )
}
