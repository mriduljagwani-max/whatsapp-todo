// Local dashboard at http://127.0.0.1:4321 — only reachable from this laptop.
// Started automatically by 3-Start / 4-Catch-Up, or on its own with Open-Dashboard.bat.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { exec } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import crypto from 'node:crypto'
import { chatDirectory, loadNotes, loadTodos, saveNote, todoContext, updateTodo } from './store.js'
import { closeInTodoist } from './notify.js'
import { extractTodos } from './extract.js'
import { applyResult } from './pipeline.js'

const HTML = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dashboard.html')
const port = Number(process.env.DASHBOARD_PORT || 4321)
export const dashboardUrl = `http://127.0.0.1:${port}`

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

async function handle(req, res) {
  const url = new URL(req.url, dashboardUrl)

  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, fs.readFileSync(HTML, 'utf8'), 'text/html; charset=utf-8')
  }

  if (req.method === 'GET' && url.pathname === '/api/todos') {
    return send(res, 200, {
      todos: loadTodos().filter((t) => t.status !== 'superseded'),
      notes: loadNotes(),
      chats: chatDirectory(),
      myName: config.myName,
      timeZone: config.timeZone,
      serverTime: new Date().toISOString(),
    })
  }

  // Everything below changes data: require the dashboard's own header (other websites can't send it).
  if (req.method === 'POST' && req.headers['x-dashboard'] !== '1') return send(res, 403, { error: 'forbidden' })
  const readBody = async () => {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 200_000) throw new Error('too large')
    }
    return JSON.parse(body || '{}')
  }

  // Your notes on a deal/chat or a person
  if (req.method === 'POST' && url.pathname === '/api/notes') {
    const { kind, key, text } = await readBody()
    if (!['deal', 'person'].includes(kind) || !key) return send(res, 400, { error: 'bad note' })
    return send(res, 200, saveNote(kind, String(key), String(text || '')))
  }

  // Paste meeting notes (e.g. a Zoom AI summary): pull out your action items
  if (req.method === 'POST' && url.pathname === '/api/meeting') {
    const { title, date, text } = await readBody()
    if (!text || String(text).trim().length < 20) return send(res, 400, { error: 'Paste the meeting notes first.' })
    const name = String(title || '').trim() || 'Meeting'
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : new Date().toISOString().slice(0, 10)
    const ts = Math.floor(new Date(`${day}T12:00:00`).getTime() / 1000)
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)
    const jid = `meeting:${day}:${slug}`
    const chat = { name: `Meeting: ${name}`, isGroup: true, isMeeting: true }
    const id = 'mtg-' + crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 16)
    const messages = [{ id, ts, fromMe: false, sender: 'Meeting notes', text: String(text).slice(0, 30000) }]
    const { openTodos, closedTodos } = todoContext(jid)
    let result
    try {
      result = await extractTodos({ jid, chat, messages, lastProcessedTs: ts - 1, openTodos, closedTodos })
    } catch (e) {
      return send(res, 502, { error: `The AI couldn't read these notes right now: ${String(e.message).slice(0, 160)}` })
    }
    const added = await applyResult({ jid, chat, result, openTodos, messages, notifyPhone: false })
    return send(res, 200, { added: added.length, updated: result.updates.length, tasks: added.map((t) => t.task) })
  }


  const m = url.pathname.match(/^\/api\/todos\/([a-f0-9]+)$/)
  if (req.method === 'POST' && m) {
    const body = await readBody()
    // Your note on a task
    if ('note' in body) {
      const t = updateTodo(m[1], { note: String(body.note || '').slice(0, 10000) || null })
      return t ? send(res, 200, t) : send(res, 404, { error: 'not found' })
    }
    const { status } = body
    if (!['open', 'done', 'dismissed'].includes(status)) return send(res, 400, { error: 'bad status' })
    const fields = { status, doneAt: status === 'open' ? null : new Date().toISOString(), doneBy: status === 'open' ? null : 'dashboard' }
    if (status === 'dismissed') fields.closedReason = 'Not a task'
    if (status === 'open') fields.closedReason = null
    const t = updateTodo(m[1], fields)
    if (!t) return send(res, 404, { error: 'not found' })
    if (status !== 'open') await closeInTodoist(t.todoistId)
    return send(res, 200, t)
  }

  send(res, 404, { error: 'not found' })
}

/** Starts the dashboard. Resolves to true if this process serves it, false if something already does. */
export function startDashboard() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) =>
      handle(req, res).catch((e) => send(res, 500, { error: e.message })),
    )
    server.once('error', (e) => {
      if (e.code === 'EADDRINUSE') resolve(false)
      else {
        console.error('Dashboard error:', e.message)
        resolve(false)
      }
    })
    server.listen(port, '127.0.0.1', () => resolve(true))
  })
}

/** Opens the dashboard in your default browser. Resolves once the browser has been asked to open it. */
export function openInBrowser() {
  const cmd = process.platform === 'win32' ? `start "" "${dashboardUrl}"` : process.platform === 'darwin' ? `open ${dashboardUrl}` : `xdg-open ${dashboardUrl}`
  return new Promise((resolve) => exec(cmd, () => setTimeout(resolve, 1500)))
}

// Run directly (Open-Dashboard.bat): serve if nothing else is, then open the browser.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const serving = await startDashboard()
  console.log(`\nOpening ${dashboardUrl} in your browser…`)
  console.log('If nothing opens, type that address into Edge or Chrome (and bookmark it).\n')
  await openInBrowser()
  if (serving) {
    console.log('Keep this window open while you use the dashboard. (When WhatsApp Todo is running, it serves the dashboard too.)')
  } else {
    console.log('WhatsApp Todo is already serving the dashboard. This window will close in a few seconds.')
    setTimeout(() => process.exit(0), 4000)
  }
}
