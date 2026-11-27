import { useEffect, useState } from 'react'

/** 响应媒体查询（SSR 安全；首帧按 false 渲染再校正） */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** 是否通过键盘操作（聚焦态才显示焦点环，避免鼠标点击时出现描边） */
export function useKeyboardNav(): boolean {
  const [nav, setNav] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setNav(e.key === 'Tab')
    const onMouse = () => setNav(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onMouse)
    }
  }, [])
  return nav
}
