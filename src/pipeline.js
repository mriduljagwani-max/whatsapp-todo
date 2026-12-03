// Shared helpers for live mode and the catch-up scan.
import { normalizeMessageContent } from '@whiskeysockets/baileys'
import { addTodos, loadTodos, updateTodo } from './store.js'
import { closeInTodoist, pushToPhone, pushToTodoist } from './notify.js'

// If this message is a reply, return what it replied to: { participant, text }.
export function quotedOf(message) {
  const m = normalizeMessageContent(message)
  const ctx =
    m?.extendedTextMessage?.contextInfo ||
    m?.imageMessage?.contextInfo ||
    m?.videoMessage?.contextInfo ||
    m?.documentMessage?.contextInfo
  if (!ctx?.quotedMessage) return null
  const text = textOf(ctx.quotedMessage)
  return text ? { participant: ctx.participant || null, text: text.slice(0, 400) } : null
}

export function textOf(message) {
  const m = normalizeMessageContent(message)
  if (!m) return null
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    (m.documentMessage?.fileName ? `[shared a document: ${m.documentMessage.fileName}]` : null) ||
    m.pollCreationMessageV3?.name ||
    m.pollCreationMessage?.name ||
    null
  )
}

// WhatsApp timestamps can be numbers or 64-bit "Long" objects (common in history).
export function tsOf(msg) {
  const t = msg?.messageTimestamp
  if (typeof t === 'number') return t
  if (t && typeof t.toNumber === 'function') return t.toNumber()
  return Number(t || 0)
}

export const isSkippableJid = (jid) =>
  !jid || jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast')

const ACTION_TEXT = {
  done: 'Marked done',
  reschedule: 'Deadline moved',
  add_detail: 'Detail added',
  handed_off: 'Handed off',
  cancelled: 'Cancelled',
}

// Apply what the conversation says about existing todos. Every change is logged on the todo.
async function applyUpdates(updates, openTodos, messages, chat) {
  for (const u of updates) {
    const t = openTodos.find((x) => x.id === u.id)
    if (!t) continue
    const src = Number.isInteger(u.source_message) ? messages[u.source_message] : null
    const entry = {
      at: src ? new Date(src.ts * 1000).toISOString() : new Date().toISOString(),
      action: u.action,
      by: src ? (src.fromMe ? 'You' : src.sender) : u.by || null,
      in: chat.name,
      detail: u.detail || null,
    }
    const fields = { history: [...(t.history || []), entry] }
    if (u.action === 'done') Object.assign(fields, { status: 'done', doneAt: new Date().toISOString(), doneBy: 'auto' })
    if (u.action === 'cancelled' || u.action === 'handed_off')
      Object.assign(fields, { status: 'dismissed', doneAt: new Date().toISOString(), doneBy: 'auto', closedReason: u.action === 'handed_off' ? `Handed to ${u.detail || 'someone else'}` : 'Cancelled' })
    if (u.action === 'reschedule') {
      if (!u.new_due || u.new_due === t.due) continue
      entry.from = t.due || null
      entry.to = u.new_due
      fields.due = u.new_due
    }
    if (u.action === 'add_detail') {
      if (!u.detail) continue
      fields.remarks = t.remarks ? `${t.remarks}; ${u.detail}` : u.detail
    }
    updateTodo(t.id, fields)
    if (fields.status && fields.status !== 'open') await closeInTodoist(t.todoistId)
    const extra = u.action === 'reschedule' ? ` → ${u.new_due}` : u.detail ? ` (${u.detail})` : ''
    console.log(`  ↻ ${ACTION_TEXT[u.action]}: ${t.task}${extra}`)
  }
}

// Save what the AI found: update existing todos, add new ones, sync to Todoist / phone.
export async function applyResult({ jid, chat, result, openTodos, messages = [], notifyPhone = true }) {
  await applyUpdates(result.updates || [], openTodos, messages, chat)
  if (!result.new_todos.length) return []

  // Safety net against duplicates: never create a task twice from the same message,
  // and never add one whose wording matches a task that's already open.
  const existing = loadTodos().filter((t) => t.status !== 'superseded')
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const fresh = result.new_todos.filter((t) => {
    const src = Number.isInteger(t.source_message) ? messages[t.source_message] : null
    if (src && existing.some((e) => e.sourceId === src.id && e.chatId === jid)) return false
    return !existing.some((e) => e.status === 'open' && norm(e.task) === norm(t.task))
  })
  if (!fresh.length) return []
  const added = addTodos(
    fresh.map((t) => {
      // The message that created this task: who sent it and when
      const src = Number.isInteger(t.source_message) ? messages[t.source_message] : null
      return {
        task: t.task,
        due: t.due || null,
        requestedBy: t.requested_by || null,
        sentBy: chat.isMeeting ? t.requested_by || 'Meeting' : src ? (src.fromMe ? 'You' : src.sender) : t.requested_by || null,
        sentAt: src ? new Date(src.ts * 1000).toISOString() : new Date().toISOString(),
        priority: t.priority || 'normal',
        evidence: t.evidence || '',
        remarks: t.remarks || null,
        chatId: jid,
        chatName: chat.name,
        isGroup: !!chat.isGroup,
        sourceId: src?.id || null,
      }
    }),
  )
  for (const t of added) {
    console.log(`  ☐ NEW TODO: ${t.task}${t.due ? ` (due ${t.due})` : ''} — ${t.chatName}`)
    const todoistId = await pushToTodoist(t)
    if (todoistId) updateTodo(t.id, { todoistId })
  }
  if (notifyPhone) await pushToPhone(added)
  return added
}
