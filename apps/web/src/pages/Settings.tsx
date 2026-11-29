import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Clock, Database, FolderOpen, Gauge, Keyboard, Monitor, Moon, Sun, User } from 'lucide-react'
import { getThemePref, setThemePref, type ThemePref } from '@/lib/theme'
import { AppShell } from '@/components/AppShell'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtBytes } from '@/lib/format'
import { useInvalidate, useOverview, useSettings } from '@/lib/queries'

export function SettingsPage({ navigate }: { navigate: (to: string) => void }) {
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
      title="偏好设置"
      subtitle="称呼、存储配额与数据位置。所有设置都保存在本地。"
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
            <Sun size={15} className="text-brand" /> 外观
          </h2>
          <AppearancePicker />
          <div className="mt-4 border-t border-dashed border-line pt-4">
            <h2 className="card-title flex items-center gap-2">
              <User size={15} className="text-brand" /> 个人信息
            </h2>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="field-label">称呼（用于首页问候）</label>
              <input className="input" maxLength={20} value={nickname} onChange={(e) => setNickname(e.target.value)} />
              <p className="mt-1.5 text-[11.5px] text-ink-3">例如「张先生」；首页会根据当前时间显示「早上好 / 下午好 / 晚上好」。</p>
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
                {quotaInvalid ? '请输入 1 到 1000 之间的整数（GB）' : '只用于知识库的存储进度条展示，不会限制上传。'}
              </p>
            </div>
          </div>
        </section>

        <section className="card p-6">
          <h2 className="card-title mb-4 flex items-center gap-2">
            <Database size={15} className="text-brand" /> 数据
          </h2>
          <div className="flex flex-col gap-3">
            <Row icon={<FolderOpen size={14} />} label="数据目录" value={settings.data?.dataDir ?? '…'} mono />
            <Row
              icon={<Gauge size={14} />}
              label="当前使用"
              value={overview ? `${fmtBytes(overview.storage.usedBytes)}（${overview.storage.docCount} 个文件）` : '…'}
            />
            <Row icon={<Clock size={14} />} label="备份" value="在「同步设置 → 备份与恢复」查看命令" />
          </div>
          <button className="btn btn-ghost mt-4" onClick={() => navigate('/sync')}>
            打开同步设置
          </button>
        </section>

        <section className="card p-6">
          <h2 className="card-title mb-3 flex items-center gap-2">
            <Keyboard size={15} className="text-brand" /> 快捷键
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              ['⌘ K / Ctrl K', '全局搜索'],
              ['T', '新建待办（首页）'],
              ['N', '新建笔记 / 待办'],
              ['⌘ S / Ctrl S', '保存笔记'],
              ['Esc', '关闭弹层 / 搜索'],
              ['↑ ↓ Enter', '搜索中移动与打开'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between rounded-lg bg-sunken px-3 py-2 text-[12.5px]">
                <span className="text-ink-2">{v}</span>
                <kbd className="rounded border border-line bg-card px-1.5 py-0.5 text-[11px] text-ink-2">{k}</kbd>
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
