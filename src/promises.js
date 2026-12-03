// Your own promises in chats that are NOT on your work list ("I'll check and revert", "kal tak bhej dunga").
// Only your own promise-like messages trigger anything. For context, the AI also sees the last few messages
// before it, which are kept in memory only (never written to disk). IGNORE_CHATS still applies.
import { config } from './config.js'
import { extractTodos } from './extract.js'
import { applyResult } from './pipeline.js'
import { todoContext } from './store.js'

const EN =
  /\b(i'?ll|i will|i shall|let me|lemme|i'?m going to|i am going to|will (check|send|share|revert|get back|confirm|look|update|do|call|ping|follow|review|try|find|ask|arrange|set up|book|fix|prepare|draft)|on it|will do|get back to you|revert (by|shortly|soon|tomorrow|today|in)|check(ing)? (and|&) (revert|confirm|get back|update|let you know)|checking (with|on|this|it))\b/i
const HI =
  /\b((karta|karti) (hu|hoon|hun)|kar (dunga|dungi|deta|deti|lunga|lungi)|(bhejta|bhejti) (hu|hoon|hun)|bhej (dunga|dungi|deta|deti)|(dekhta|dekhti) (hu|hoon|hun)|dekh (lunga|lungi|leta|leti)|(batata|batati) (hu|hoon|hun)|bata (dunga|dungi|deta|deti)|(check|confirm|verify) kar(ke|ta|ti|unga|ungi|ke batata|ke bataunga)|(puchta|puchti) (hu|hoon|hun)|puch (lunga|lungi|ke batata))\b/i

export const looksLikePromise = (text) => EN.test(text) || HI.test(text)

const recent = new Map() // jid → last few items, memory only
const queued = new Map() // jid → { chat, items, timer }
let chain = Promise.resolve()

/** Remember a message from a non-work chat briefly, so a promise has context. */
export function rememberContext(jid, item) {
  const arr = recent.get(jid) || []
  arr.push(item)
  recent.set(jid, arr.slice(-6))
}

/** Your promise in a non-work chat: process it about a minute later (so follow-up messages are included). */
export function queuePromise(jid, chat, item) {
  const q = queued.get(jid) || { chat, items: [], promiseIds: new Set() }
  clearTimeout(q.timer)
  q.items = mergeItems([...(recent.get(jid) || []), ...q.items, item])
  q.promiseIds.add(item.id)
  q.timer = setTimeout(() => {
    queued.delete(jid)
    chain = chain.then(() => processPromise(jid, q)).catch(() => {})
  }, (config.promiseDelaySeconds ?? 60) * 1000)
  queued.set(jid, q)
  console.log(`  · ${chat.name}: your promise noticed, checking it shortly`)
}

function mergeItems(items) {
  const byId = new Map(items.map((m) => [m.id, m]))
  return [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-8)
}

/** Shared by live mode and catch-up. Only the promise messages are marked [NEW]. */
export async function processPromise(jid, { chat, items, promiseIds }) {
  const firstPromise = items.find((m) => promiseIds.has(m.id))
  if (!firstPromise) return []
  const lastProcessedTs = firstPromise.ts - 1
  // Messages after the first promise that aren't yours are context only.
  const msgs = items.map((m) => (m.ts > lastProcessedTs && !promiseIds.has(m.id) && !m.fromMe ? { ...m, ts: lastProcessedTs } : m))
  const { openTodos, closedTodos } = todoContext(jid)
  try {
    const result = await extractTodos({ jid, chat: { ...chat, promiseOnly: true }, messages: msgs, lastProcessedTs, openTodos, closedTodos })
    result.updates = result.updates.filter((u) => u.action === 'done') // in non-work chats, only let you close your own promises
    return await applyResult({ jid, chat, result, openTodos, messages: msgs })
  } catch (e) {
    console.error(`  AI error on your promise in "${chat.name}": ${String(e.message).slice(0, 120)}`)
    return []
  }
}
