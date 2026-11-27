import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Check, Copy, Database, HardDrive, RefreshCw, ShieldCheck, Smartphone, Terminal } from 'lucide-react'
import { AppShell } from '@/components/AppShell'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtBytes } from '@/lib/format'
import { useInvalidate, useOverview, useSettings } from '@/lib/queries'

const TABS = [
  { key: 'local', label: '本地存储', icon: HardDrive },
  { key: 'git', label: 'Git 版本快照', icon: RefreshCw },
  { key: 'mobile', label: '手机与多设备', icon: Smartphone },
  { key: 'backup', label: '备份与恢复', icon: ShieldCheck },
] as const

export function SyncPage({ navigate }: { navigate: (to: string) => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('local')
  const { data: overview } = useOverview()
  const { data: settings } = useSettings()

  return (
    <AppShell
      active="sync"
      title="同步设置"
      subtitle="知记 V1 是本地单机应用；这里说明数据存在哪、怎么备份、怎么带到其它设备。"
      actions={
        <button className="btn btn-ghost" onClick={() => navigate('/settings')}>
          偏好设置
        </button>
      }
    >
      <div className="grid items-start gap-5 lg:grid-cols-[220px_1fr]">
        <nav className="card p-2 lg:sticky lg:top-[72px]">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13.5px] transition-colors ${
                tab === t.key ? 'bg-brand-soft font-semibold text-brand' : 'text-ink-2 hover:bg-[#f6f8fb]'
              }`}
            >
              <t.icon size={15} strokeWidth={1.9} />
              {t.label}
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-col gap-4">
          {tab === 'local' && (
            <>
              <section className="card p-6">
                <h2 className="card-title mb-1">数据都在你自己的电脑上</h2>
                <p className="mb-4 text-[13px] leading-relaxed text-ink-2">
                  知记没有服务器，也不需要账号。待办、笔记、文档元数据全部存在一个 SQLite 文件里，上传的文件放在同目录的{' '}
                  <code className="rounded bg-[#f1f4f9] px-1.5 py-0.5 text-[12px]">docs/</code> 文件夹。拷贝这一个目录，就拷走了全部数据。
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <InfoTile icon={<Database size={16} />} label="数据库" value={settings?.dataDir ? `${settings.dataDir}/kb.db` : '…'} mono />
                  <InfoTile icon={<HardDrive size={16} />} label="文件目录" value={settings?.dataDir ? `${settings.dataDir}/docs/` : '…'} mono />
                  <InfoTile icon={<HardDrive size={16} />} label="已使用" value={overview ? `${fmtBytes(overview.storage.usedBytes)} / ${fmtBytes(overview.storage.quotaBytes)}` : '…'} />
                  <InfoTile icon={<RefreshCw size={16} />} label="最近写入" value="每次修改立即落盘（WAL 模式）" />
                </div>
              </section>
              <section className="card p-6">
                <h2 className="card-title mb-2">为什么不做云同步（V1）</h2>
                <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-relaxed text-ink-2">
                  <li>云同步需要处理冲突合并，是另一套架构；在单人使用场景里，备份 + 手动迁移的收益更高。</li>
                  <li>当前版本所有写请求只接受本机来源，避免网页探测本地服务。</li>
                  <li>后续版本会在“Git 版本快照”这一页提供真正的多设备方案。</li>
                </ul>
              </section>
            </>
          )}

          {tab === 'git' && (
            <section className="card p-6">
              <h2 className="card-title mb-2">用 Git 给知识库留快照</h2>
              <p className="mb-4 text-[13px] leading-relaxed text-ink-2">
                数据库是二进制文件，不适合逐行 diff，但可以整文件提交，用来回滚。上传的文档也一并纳入版本管理。
              </p>
              <CodeBlock
                lines={[
                  'cd ' + (settings?.dataDir ?? '<数据目录>'),
                  'git init',
                  `printf 'kb.db-wal\\nkb.db-shm\\n.trash/\\n*.part\\n*.tmp\\n' > .gitignore`,
                  'git add -A && git commit -m "snapshot $(date +%F_%H%M)"',
                ]}
              />
              <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
                建议写一个定时任务（launchd / cron）每天提交一次；需要恢复时 <code className="rounded bg-[#f1f4f9] px-1 py-0.5">git checkout &lt;commit&gt; -- kb.db docs/</code> 即可。
              </p>
            </section>
          )}

          {tab === 'mobile' && (
            <section className="card p-6">
              <h2 className="card-title mb-2">手机访问</h2>
              <p className="mb-4 text-[13px] leading-relaxed text-ink-2">
                服务默认只监听 <code className="rounded bg-[#f1f4f9] px-1.5 py-0.5 text-[12px]">127.0.0.1</code>。若要在同一 Wi-Fi 下用手机打开，需要以
                <code className="mx-1 rounded bg-[#f1f4f9] px-1.5 py-0.5 text-[12px]">HOST=0.0.0.0</code> 启动：
              </p>
              <CodeBlock
                lines={[
                  'pnpm build',
                  'HOST=0.0.0.0 PORT=8787 pnpm start',
                  '# 然后在手机浏览器打开 http://<电脑局域网 IP>:8787',
                ]}
              />
              <div className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[12.5px] leading-relaxed text-[#8a6100]">
                注意：开放到局域网后，「只接受本机写请求」的限制会对你家里的其它设备生效。V1 暂不提供登录，请只在可信网络中这样使用。
              </div>
            </section>
          )}

          {tab === 'backup' && (
            <BackupPanel dataDir={settings?.dataDir} />
          )}
        </div>
      </div>
    </AppShell>
  )
}

function InfoTile({ icon, label, value, mono }: { icon: React.ReactNode; label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-[#f0f3f9] bg-[#f9fafc] px-4 py-3">
      <div className="mb-1 flex items-center gap-1.5 text-[11.5px] text-ink-3">
        <span className="text-brand">{icon}</span>
        {label}
      </div>
      <div className={`break-all text-[12.5px] text-ink ${mono ? 'font-mono text-[11.5px]' : ''}`}>{value}</div>
    </div>
  )
}

function CodeBlock({ lines }: { lines: string[] }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  return (
    <div className="relative overflow-hidden rounded-xl bg-[#1e2431]">
      <pre className="overflow-x-auto scrollbar-thin px-4 py-3.5 text-[12px] leading-relaxed text-[#d6deeb]">
        {lines.map((l, i) => (
          <div key={i}>
            <span className="mr-3 select-none text-[#5c6a85]">$</span>
            {l}
          </div>
        ))}
      </pre>
      <button
        className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] text-white/80 hover:bg-white/20"
        onClick={() => {
          navigator.clipboard.writeText(lines.join('\n')).then(() => {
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

function BackupPanel({ dataDir }: { dataDir?: string }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [quota, setQuota] = useState<number | ''>('')
  const settings = useSettings()
  const [nickname, setNickname] = useState('')

  useEffect(() => {
    if (settings.data) setNickname(settings.data.nickname)
  }, [settings.data])

  const saveNickname = useMutation({
    mutationFn: () => api.patch('/settings', { nickname: nickname.trim() }),
    onSuccess: () => {
      toast.success('昵称已更新')
      invalidate()
      settings.refetch()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
      <section className="card p-6">
        <h2 className="card-title mb-2">命令行备份</h2>
        <p className="mb-4 text-[13px] leading-relaxed text-ink-2">在项目目录执行下面的命令，会把数据库和上传文件一起压缩到 <code className="rounded bg-[#f1f4f9] px-1.5 py-0.5 text-[12px]">backups/</code>：</p>
        <CodeBlock lines={['pnpm backup', '# 产物：backups/zhiji-YYYYmmdd-HHMMSS.tar.gz']} />
        <div className="mt-3 flex items-center gap-2 text-[12px] text-ink-3">
          <Terminal size={13} />
          恢复：停掉服务 → 解压覆盖 <code className="rounded bg-[#f1f4f9] px-1 py-0.5">{dataDir ?? 'data'}/</code> → 重新启动
        </div>
      </section>

      <section className="card p-6">
        <h2 className="card-title mb-4">个人信息</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="field-label">称呼</label>
            <div className="flex gap-2">
              <input className="input" value={nickname} maxLength={20} onChange={(e) => setNickname(e.target.value)} />
              <button className="btn btn-primary shrink-0" disabled={!nickname.trim() || nickname === settings.data?.nickname} onClick={() => saveNickname.mutate()}>
                保存
              </button>
            </div>
          </div>
          <div>
            <label className="field-label">存储配额（GB，仅用于进度展示）</label>
            <div className="flex gap-2">
              <input
                className="input"
                type="number"
                min={1}
                max={1000}
                value={quota === '' ? (settings.data?.storageQuotaGb ?? '') : quota}
                onChange={(e) => setQuota(e.target.value === '' ? '' : Number(e.target.value))}
              />
              <button
                className="btn btn-ghost shrink-0"
                disabled={quota === '' || quota === settings.data?.storageQuotaGb}
                onClick={() =>
                  api
                    .patch('/settings', { storageQuotaGb: Number(quota) })
                    .then(() => {
                      toast.success('配额已更新')
                      invalidate()
                      settings.refetch()
                      setQuota('')
                    })
                    .catch((e: Error) => toast.error(e.message))
                }
              >
                更新
              </button>
            </div>
          </div>
        </div>
      </section>
    </>
  )
}
