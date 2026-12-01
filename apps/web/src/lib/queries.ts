import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { setAppTimeZone } from '@zhiji/shared'
import { api } from '@/lib/api'
import type { Counts, OverviewDto, Settings } from '@zhiji/shared'

/**
 * 首页聚合（也承载侧栏计数）。所有写操作后调用 invalidateAll()，
 * 这样“首页数字 = 各模块真实数据”这件事只有一个失效入口，避免各页面自己记刷新。
 */
export function useOverview() {
  const query = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.get<OverviewDto>('/overview'),
    staleTime: 15_000,
  })
  // 以服务端时区为准做日期格式化，避免前后端对“今天”理解不一致
  const tz = query.data?.timeZone
  useEffect(() => {
    if (tz) setAppTimeZone(tz)
  }, [tz])
  return query
}

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<Settings>('/settings'),
    staleTime: 5 * 60_000,
  })
}

export function useCounts(): { counts: Counts | undefined; isLoading: boolean } {
  const { data, isLoading } = useOverview()
  return { counts: data?.counts, isLoading }
}

/** 写操作后的统一失效入口 */
export function useInvalidate() {
  const qc = useQueryClient()
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['overview'] }),
      qc.invalidateQueries({ queryKey: ['todos'] }),
      qc.invalidateQueries({ queryKey: ['todo-lists'] }),
      qc.invalidateQueries({ queryKey: ['notes'] }),
      qc.invalidateQueries({ queryKey: ['note-folders'] }),
      qc.invalidateQueries({ queryKey: ['docs'] }),
      qc.invalidateQueries({ queryKey: ['doc-categories'] }),
      qc.invalidateQueries({ queryKey: ['doc'] }),
      qc.invalidateQueries({ queryKey: ['doc-versions'] }),
      qc.invalidateQueries({ queryKey: ['doc-trash'] }),
      qc.invalidateQueries({ queryKey: ['note-trash'] }),
      qc.invalidateQueries({ queryKey: ['todo-trash'] }),
      qc.invalidateQueries({ queryKey: ['search'] }),
    ])
}
