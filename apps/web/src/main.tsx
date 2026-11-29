import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './styles/tokens.css'
import { initTheme } from './lib/theme'
import { App } from './App'
import { ToastProvider } from './components/Toast'

initTheme()

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      // 回到标签页 / 从别的窗口操作后回来时重新取数：本地单机应用，数据随时可能被
      // 另一个标签页、快捷入口或定时任务改动，陈旧列表比多一次本机请求代价更大。
      refetchOnWindowFocus: true,
      staleTime: 5_000,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
)
