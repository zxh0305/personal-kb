/** 主题：跟随系统 / 浅色 / 深色。存 localStorage，全站即时生效。 */
export type ThemePref = 'system' | 'light' | 'dark'
const KEY = 'zhiji-theme'

export function getThemePref(): ThemePref {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

function apply(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
}

export function setThemePref(pref: ThemePref) {
  localStorage.setItem(KEY, pref)
  apply(pref)
}

/** 启动时调用：应用保存的偏好并跟随系统变化 */
export function initTheme() {
  apply(getThemePref())
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => apply(getThemePref()))
}
