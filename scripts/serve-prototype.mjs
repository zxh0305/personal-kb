#!/usr/bin/env node
// M0：把原型页面挂到本地端口，方便开发时逐页对照。
// 用法：pnpm prototype  →  http://127.0.0.1:5174
import { createServer } from 'node:http'
import { readFile, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'apps', 'prototype-reference')
const PORT = Number(process.env.PORT) || 5174

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function indexPage(files) {
  const items = files
    .map((f) => `<li><a href="/${encodeURIComponent(f)}">${escapeHtml(f)}</a></li>`)
    .join('\n')
  return `<!doctype html><meta charset="utf-8"><title>知记 · 原型对照</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;max-width:720px;margin:48px auto;color:#1c2230}
h1{font-size:20px}a{color:#3f7dfb}li{margin:8px 0}</style>
<h1>知记 V1 原型（只读对照）</h1><ul>${items}</ul>`
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const name = decodeURIComponent(url.pathname.slice(1))
  try {
    if (!name) {
      const files = (await readdir(ROOT)).filter((f) => f.endsWith('.html')).sort()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(indexPage(files))
      return
    }
    if (name.includes('..') || !name.endsWith('.html')) {
      res.writeHead(404).end('not found')
      return
    }
    const body = await readFile(join(ROOT, name))
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body)
  } catch {
    res.writeHead(404).end('not found')
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`原型对照：http://127.0.0.1:${PORT}`)
})
