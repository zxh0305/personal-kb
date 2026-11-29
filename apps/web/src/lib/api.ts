import type { ApiResult, ErrorCode } from '@zhiji/shared'

export class ApiClientError extends Error {
  code: ErrorCode | 'NETWORK'
  status: number
  details?: unknown

  constructor(code: ErrorCode | 'NETWORK', message: string, status = 0, details?: unknown) {
    super(message)
    this.code = code
    this.status = status
    this.details = details
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiClientError('NETWORK', '无法连接到本地服务，请确认后端已启动')
  }

  if (res.status === 204) return undefined as T

  const text = await res.text()
  let payload: ApiResult<T> | null = null
  try {
    payload = text ? (JSON.parse(text) as ApiResult<T>) : null
  } catch {
    throw new ApiClientError('INTERNAL', `响应格式异常（${res.status}）`, res.status)
  }

  if (!payload || !payload.ok) {
    const err = payload && !payload.ok ? payload.error : null
    throw new ApiClientError(err?.code ?? 'INTERNAL', err?.message ?? `请求失败（${res.status}）`, res.status, err?.details)
  }
  return payload.data
}

/** 上传文件（multipart），不走 JSON 封装 */
export async function upload<T>(path: string, form: FormData, onProgress?: (pct: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api${path}`)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onerror = () => reject(new ApiClientError('NETWORK', '上传失败：无法连接本地服务'))
    xhr.onload = () => {
      let payload: ApiResult<T> | null = null
      try {
        payload = JSON.parse(xhr.responseText) as ApiResult<T>
      } catch {
        reject(new ApiClientError('INTERNAL', '上传响应解析失败', xhr.status))
        return
      }
      if (payload && payload.ok) resolve(payload.data)
      else {
        const err = payload && !payload.ok ? payload.error : null
        reject(new ApiClientError(err?.code ?? 'INTERNAL', err?.message ?? '上传失败', xhr.status))
      }
    }
    xhr.send(form)
  })
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
}
