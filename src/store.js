// Persistence: chat buffers (recent messages per chat) and the todo list.
// Everything is plain JSON on disk so you can inspect or delete it any time.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { config } from './config.js'

const STATE_FILE = path.join(config.dataDir, 'chats.json')
const TODOS_FILE = path.join(config.dataDir, 'todos.json')

fs.mkdirSync(config.dataDir, { recursive: true })

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

// On Windows, antivirus or search indexing can lock a file for a moment right after it's written.
// Retry briefly instead of crashing, and fall back to writing in place.
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES'])
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
function retrying(fn) {
  for (let i = 0; i < 10; i++) {
    try {
      return fn()
    } catch (e) {
      if (!LOCKED.has(e.code) || i === 9) throw e
      sleepSync(40 * (i + 1))
    }
  }
}

function writeJson(file, data) {
  const text = JSON.stringify(data, null, 2)
  const tmp = file + '.tmp'
  try {
    retrying(() => fs.writeFileSync(tmp, text))
    retrying(() => fs.renameSync(tmp, file))
  } catch {
    retrying(() => fs.writeFileSync(file, text)) // last resort
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
  }
}

// ── Chat buffers ─────────────────────────────────────────

const chats = readJson(STATE_FILE, {})

export function getChat(jid) {
  return chats[jid]
}

export function upsertChat(jid, fields) {
  chats[jid] = {
    name: jid,
    isGroup: false,
    history: [],
    lastProcessedTs: 0,
    firstPendingAt: null,
    lastMessageAt: null,
    ...chats[jid],
    ...fields,
  }
  return chats[jid]
}

// ── Message archive ──────────────────────────────────────
// Every message from WATCHED chats is kept for ARCHIVE_DAYS (default 30) in data/archive/,
// so catch-up can re-read past days without re-linking WhatsApp. Unwatched chats are never stored.

const ARCHIVE_DIR = path.join(config.dataDir, 'archive')
const archiveIds = new Map()
const archiveFile = (jid) => path.join(ARCHIVE_DIR, jid.replace(/[^a-zA-Z0-9]/g, '_') + '.jsonl')

function readArchiveLines(jid) {
  try {
    return fs
      .readFileSync(archiveFile(jid), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

function archiveIdSet(jid) {
  if (!archiveIds.has(jid)) archiveIds.set(jid, new Set(readArchiveLines(jid).map((m) => m.id)))
  return archiveIds.get(jid)
}

export const archiveHas = (jid, id) => archiveIdSet(jid).has(id)

function archiveAdd(jid, msg) {
  const ids = archiveIdSet(jid)
  if (ids.has(msg.id)) return
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true })
  retrying(() => fs.appendFileSync(archiveFile(jid), JSON.stringify(msg) + '\n'))
  ids.add(msg.id)
}

export function archiveRead(jid, sinceTs = 0) {
  return readArchiveLines(jid)
    .filter((m) => m.ts >= sinceTs)
    .sort((a, b) => a.ts - b.ts)
}

export function archivedChats() {
  return Object.entries(chats)
    .filter(([jid]) => fs.existsSync(archiveFile(jid)))
    .map(([jid, c]) => ({ jid, chat: { name: c.name, isGroup: c.isGroup, phone: c.phone, isSelf: c.isSelf } }))
}

// Messages saved before the archive existed (recent context in chats.json) are copied into it once.
export function seedArchive() {
  for (const [jid, c] of Object.entries(chats)) for (const m of c.history || []) archiveAdd(jid, m)
}

export function pruneArchive() {
  const cutoff = Date.now() / 1000 - config.archiveDays * 86400
  if (!fs.existsSync(ARCHIVE_DIR)) return
  for (const jid of Object.keys(chats)) {
    const file = archiveFile(jid)
    if (!fs.existsSync(file)) continue
    const keep = readArchiveLines(jid).filter((m) => m.ts >= cutoff)
    fs.writeFileSync(file, keep.map((m) => JSON.stringify(m)).join('\n') + (keep.length ? '\n' : ''))
    archiveIds.delete(jid)
  }
}

export function addMessage(jid, msg) {
  archiveAdd(jid, msg)
  const chat = upsertChat(jid, {})
  if (chat.history.some((m) => m.id === msg.id)) return false
  chat.history.push(msg)
  chat.history.sort((a, b) => a.ts - b.ts)
  // Keep only what we need for context (plus slack), so message text doesn't pile up on disk.
  const keep = Math.max(config.contextMessages * 2, 50)
  if (chat.history.length > keep) chat.history = chat.history.slice(-keep)
  const now = Date.now()
  chat.lastMessageAt = now
  if (!chat.firstPendingAt) chat.firstPendingAt = now
  saveChats()
  return true
}

export function chatsReadyToProcess() {
  const now = Date.now()
  return Object.entries(chats)
    .filter(([, c]) => c.firstPendingAt)
    .filter(
      ([, c]) =>
        now - c.lastMessageAt >= config.quietSeconds * 1000 ||
        now - c.firstPendingAt >= config.maxWaitMinutes * 60 * 1000,
    )
    .map(([jid]) => jid)
}

export function markProcessed(jid, upToTs) {
  const chat = chats[jid]
  if (!chat) return
  chat.lastProcessedTs = Math.max(chat.lastProcessedTs, upToTs)
  const stillPending = chat.history.some((m) => m.ts > chat.lastProcessedTs)
  chat.firstPendingAt = stillPending ? Date.now() : null
  saveChats()
}

let saveTimer = null
export function saveChats() {
  if (saveTimer) return
  saveTimer = setTimeout(flushChats, 1500)
}
function flushChats() {
  clearTimeout(saveTimer)
  saveTimer = null
  writeJson(STATE_FILE, chats)
}
process.on('exit', () => {
  if (saveTimer) flushChats()
})

// ── Todos ────────────────────────────────────────────────
// Always read-modify-write from disk so `npm run done` and the listener don't clobber each other.

export function loadTodos() {
  return readJson(TODOS_FILE, [])
}

function saveTodos(todos) {
  writeJson(TODOS_FILE, todos)
  renderMarkdown(todos)
}

export function addTodos(newOnes) {
  const todos = loadTodos()
  const added = newOnes.map((t) => ({
    id: crypto.randomBytes(3).toString('hex'),
    status: 'open',
    createdAt: new Date().toISOString(),
    ...t,
  }))
  saveTodos([...todos, ...added])
  return added
}

export function updateTodo(id, fields) {
  const todos = loadTodos()
  const t = todos.find((x) => x.id === id || x.id.startsWith(id))
  if (!t) return null
  Object.assign(t, fields)
  saveTodos(todos)
  return t
}

// What the AI needs to keep the list tidy: every open todo (this chat's first) and recently closed ones.
export function todoContext(jid) {
  const all = loadTodos()
  const open = all
    .filter((t) => t.status === 'open')
    .sort((a, b) => (b.chatId === jid) - (a.chatId === jid) || (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, 60)
  const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString()
  const closed = all
    .filter((t) => (t.status === 'done' || t.status === 'dismissed') && (t.doneAt || t.createdAt || '') > monthAgo)
    .sort((a, b) => (b.chatId === jid) - (a.chatId === jid) || (b.doneAt || '').localeCompare(a.doneAt || ''))
    .slice(0, 30)
  return { openTodos: open, closedTodos: closed }
}

export function openTodosForChat(jid) {
  return loadTodos().filter((t) => t.status === 'open' && t.chatId === jid)
}

function renderMarkdown(todos) {
  const open = todos
    .filter((t) => t.status === 'open')
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))
  const done = todos
    .filter((t) => t.status === 'done')
    .sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''))
    .slice(0, 20)

  const line = (t) => {
    const due = t.due ? ` — **due ${t.due}**` : ''
    const pri = t.priority === 'high' ? '🔴 ' : ''
    return (
      `- [${t.status === 'done' ? 'x' : ' '}] ${pri}${t.task}${due}  \n` +
      `  _${t.chatName}${t.requestedBy ? ` · from ${t.requestedBy}` : ''} · id \`${t.id}\`_` +
      (t.evidence ? `  \n  > ${t.evidence}` : '')
    )
  }

  const md = [
    '# My WhatsApp todos',
    '',
    `_Updated ${new Date().toLocaleString('en-IN', { timeZone: config.timeZone })}. Mark one done with \`npm run done -- <id>\`._`,
    '',
    `## Open (${open.length})`,
    '',
    open.length ? open.map(line).join('\n\n') : '_Nothing open 🎉_',
    '',
    '## Recently done',
    '',
    done.length ? done.map(line).join('\n\n') : '_None yet_',
    '',
  ].join('\n')
  try {
    retrying(() => fs.writeFileSync(config.todosMd, md))
  } catch {} // TODOS.md is only a convenience copy
}

// ── Your own notes (per deal / chat and per person) ───────────────────────

const NOTES_FILE = path.join(config.dataDir, 'notes.json')

export function loadNotes() {
  const n = readJson(NOTES_FILE, {})
  return { deals: n.deals || {}, people: n.people || {} }
}

export function saveNote(kind, key, text) {
  const n = loadNotes()
  const bucket = kind === 'person' ? n.people : n.deals
  if (text && text.trim()) bucket[key] = { text: text.slice(0, 20000), updatedAt: new Date().toISOString() }
  else delete bucket[key]
  writeJson(NOTES_FILE, n)
  return n
}

/** Names of tracked chats (no message text), for the dashboard's Deals view. */
export function chatDirectory() {
  return Object.fromEntries(Object.entries(chats).map(([jid, c]) => [jid, { name: c.name, isGroup: !!c.isGroup, isSelf: !!c.isSelf }]))
}
