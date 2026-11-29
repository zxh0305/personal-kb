import { Modal } from './Modal'

/**
 * 应用内确认弹窗：替代 window.confirm。
 * 内嵌浏览器 / 部分移动 WebView 不渲染原生 confirm()，点击「确定」会永远等不到结果，
 * 导致删除这类破坏性操作看起来“点了没反应”。
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '删除',
  busy,
  onCancel,
  onConfirm,
  children,
}: {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
  children?: React.ReactNode
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      busy={busy}
      width={400}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            className="btn btn-primary !bg-danger !shadow-none hover:!bg-[#c2413d]"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-ink-2">{message}</p>
      {children}
    </Modal>
  )
}
