// WhatsApp → Claude → todos. READ-ONLY: this program never sends anything on WhatsApp.
import fs from 'node:fs'
import path from 'node:path'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import QRCode from 'qrcode'
import { exec } from 'node:child_process'
import makeWASocket, {
  ALL_WA_PATCH_NAMES,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys'

import { config, validateConfig } from './config.js'
import {
  addMessage,
  archivedChats,
  archiveHas,
  archiveRead,
  chatsReadyToProcess,
  getChat,
  loadTodos,
  markProcessed,
  openTodosForChat,
  pruneArchive,
  seedArchive,
  todoContext,
  updateTodo,
  upsertChat,
} from './store.js'
import { contactCount, matchingContactNames, upsertContacts } from './contacts.js'
import { classify, forgetGroup, nameOfJid } from './watch.js'
import { checkOllama, extractTodos } from './extract.js'
import { applyResult, isSkippableJid, quotedOf, textOf, tsOf } from './pipeline.js'
import { pushToPhone } from './notify.js'
import { dashboardUrl, startDashboard } from './dashboard.js'
import { looksLikePromise, processPromise, queuePromise, rememberContext } from './promises.js'

validateConfig()

// Only one copy may run: two copies on the same WhatsApp link keep kicking each other off (error 440).
const LOCK = path.join(config.dataDir, 'running.pid')
function otherCopyRunning() {
  try {
    const pid = Number(fs.readFileSync(LOCK, 'utf8'))
    if (!pid || pid === process.pid) return false
    process.kill(pid, 0) // throws if that process is gone
    return true
  } catch {
    return false
  }
}
if (!config.discover) {
  if (otherCopyRunning()) {
    console.log('\nWhatsApp Todo is already running in another window (check your taskbar).')
    console.log('Close that window first if you want to start this one instead. This window will now close.\n')
    process.exit(3)
  }
  fs.mkdirSync(config.dataDir, { recursive: true })
  fs.writeFileSync(LOCK, String(process.pid))
  process.on('exit', () => {
    try {
      if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.rmSync(LOCK)
    } catch {}
  })
}
if (config.provider === 'ollama' && !config.discover) await checkOllama()
if (!config.discover) {
  const where = config.provider === 'ollama' ? 'on this laptop, nothing leaves your machine' : config.provider
  console.log(`AI model: ${config.model} (${where})`)
  if (await startDashboard()) console.log(`Dashboard: ${dashboardUrl}  (or double-click Open-Dashboard.bat)`)
}

const startedAt = Math.floor(Date.now() / 1000)
const seenInDiscover = new Set()
let sock
let contactsReported = false
const qrImage = path.join(config.root, 'qr.png')
let qrOpened = false
let closesInARow = 0

// ── Helpers ──────────────────────────────────────────────

function reportContacts() {
  const matched = matchingContactNames()
  console.log(`\n📇 ${contactCount()} saved contacts synced. ${matched.length} match WATCH_CONTACTS:`)
  if (matched.length) console.log('   ' + matched.join('\n   '))
  else console.log('   (none yet. Check WATCH_CONTACTS in .env, or wait for the contact sync to finish)')
  console.log()
}

// If you linked before contact matching existed, WhatsApp won't resend your contacts on its own.
// Clearing the app-state version markers makes the next sync a full one. Your login is untouched.
function prepareContactResync() {
  if (contactCount() > 0 || !fs.existsSync(config.authDir)) return false
  let cleared = 0
  for (const f of fs.readdirSync(config.authDir)) {
    if (f.startsWith('app-state-sync-version-')) {
      fs.rmSync(path.join(config.authDir, f))
      cleared++
    }
  }
  return cleared > 0 || fs.readdirSync(config.authDir).includes('creds.json')
}

// ── Incoming messages ────────────────────────────────────

// One message as the AI sees it, including what it was replying to (so "will do" has context).
async function toItem(m, senderName) {
  const item = { id: m.key.id, ts: tsOf(m), fromMe: !!m.key.fromMe, sender: senderName, text: textOf(m.message).slice(0, 2000) }
  const q = quotedOf(m.message)
  if (q) item.replyTo = { who: (await nameOfJid(sock, q.participant)) || 'them', text: q.text }
  return item
}

const knownNames = new Map() // memory only

async function onMessage(msg) {
  const jid = msg.key.remoteJid
  if (isSkippableJid(jid)) return

  const ts = tsOf(msg)
  // Live messages, plus ones that arrived while this laptop was off (WhatsApp delivers those on reconnect).
  if (ts < startedAt - config.offlineDays * 86400) return

  const text = textOf(msg.message)
  if (!text) return

  const { chat, senderName, watched, reason } = await classify(sock, msg)

  if (config.discover) {
    if (!seenInDiscover.has(jid)) {
      seenInDiscover.add(jid)
      const kind = chat.isGroup ? 'Group' : 'Chat '
      console.log(`${watched ? '✅ WATCH' : '·  skip '}  ${kind} "${chat.name}"  — ${reason}`)
    }
    return
  }

  // Non-work chats: nothing is stored. Only YOUR promise-like messages are checked (with a little context).
  if (!watched) {
    if (!config.promisesEverywhere || reason === 'IGNORE_CHATS' || chat.isSelf) return
    // Direct chats with unsaved numbers: use the name the other person goes by, once we've seen it
    if (!chat.isGroup) {
      if (!msg.key.fromMe && msg.pushName) knownNames.set(jid, msg.pushName)
      if (/^\d+$/.test(chat.name) && knownNames.has(jid)) chat.name = knownNames.get(jid)
    }
    const item = await toItem(msg, senderName)
    rememberContext(jid, item)
    if (msg.key.fromMe && looksLikePromise(item.text)) queuePromise(jid, chat, item)
    return
  }
  if (archiveHas(jid, msg.key.id)) return // already seen before
  upsertChat(jid, chat)

  const added = addMessage(jid, await toItem(msg, senderName))
  if (added) console.log(`  · ${chat.name}: ${ts < startedAt - 60 ? 'missed message picked up' : 'message queued'} (${reason})`)
}

// ── Processing loop ──────────────────────────────────────

let busy = false

async function processReadyChats() {
  if (busy || config.discover || catchUpRunning) return
  busy = true
  try {
    for (const jid of chatsReadyToProcess()) {
      const chat = getChat(jid)
      const messages = chat.history.slice(-config.contextMessages)
      const newest = messages.at(-1)?.ts || 0
      if (!messages.some((m) => m.ts > chat.lastProcessedTs)) {
        markProcessed(jid, newest)
        continue
      }

      const { openTodos, closedTodos } = todoContext(jid)
      let result
      try {
        result = await extractTodos({ jid, chat, messages, lastProcessedTs: chat.lastProcessedTs, openTodos, closedTodos })
      } catch (e) {
        console.error(`  AI error on "${chat.name}": ${e.message} (will retry)`)
        continue
      }

      await applyResult({ jid, chat, result, openTodos, messages })

      markProcessed(jid, newest)
    }
  } finally {
    busy = false
  }
}

// ── Catch-up scan (4-Catch-Up.bat) ───────────────────────
// Two ways to look back over the last CATCH_UP_DAYS:
//   --from-archive : re-read the messages this tool has already saved (quick, no QR code)
//   (default)      : link WhatsApp afresh so it sends recent history again, then read that
// Either way it checks each work chat once, then keeps running live.

let catchUpRunning = false
let catchUpDone = !config.backfill
const fromArchive = config.backfill && config.backfillFromArchive
const backlog = new Map() // jid → Map(messageId → raw WhatsApp message)
let historyFirstAt = 0
let historyLastAt = 0
let openAt = 0
const cutoff = Math.floor(Date.now() / 1000) - config.backfillDays * 86400
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

if (config.backfill && !fromArchive && fs.existsSync(config.authDir)) {
  fs.rmSync(config.authDir, { recursive: true, force: true })
  console.log(
    'Catch-up mode: linking WhatsApp afresh so it sends your recent messages again.\n' +
      'Afterwards you can remove the older "Desktop" entry on your phone under Linked devices.\n',
  )
}

function collectHistory({ messages = [], contacts = [] }) {
  if (contacts.length) upsertContacts(contacts)
  if (catchUpDone || catchUpRunning || fromArchive) return
  for (const m of messages) {
    const jid = m.key?.remoteJid
    if (isSkippableJid(jid) || !m.message || tsOf(m) < cutoff || !textOf(m.message)) continue
    if (!backlog.has(jid)) backlog.set(jid, new Map())
    backlog.get(jid).set(m.key.id, m)
  }
  historyFirstAt ||= Date.now()
  historyLastAt = Date.now()
  const total = [...backlog.values()].reduce((a, b) => a + b.size, 0)
  process.stdout.write(`\r  Receiving recent messages… ${total} from the last ${config.backfillDays} days`)
}

function maybeStartCatchUp() {
  if (catchUpDone || catchUpRunning || fromArchive || !openAt) return
  const now = Date.now()
  const historyFinished = historyFirstAt && now - historyLastAt > Number(process.env.CATCH_UP_QUIET_SECONDS || 90) * 1000
  const noHistoryCame = !historyFirstAt && now - openAt > 120_000
  if (historyFinished || noHistoryCame) runCatchUp().catch(catchUpFailed)
}

async function extractWithRetry(args) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await extractTodos(args)
    } catch (e) {
      if (attempt >= 4 || !/429|quota|RESOURCE_EXHAUSTED|503|overloaded|UNAVAILABLE/i.test(e.message)) throw e
      const wait = 20_000 * attempt
      console.log(`(AI busy/rate-limited, waiting ${wait / 1000}s…) `)
      await sleep(wait)
    }
  }
}

// From freshly linked history: keep only work chats, turn raw messages into items.
const promiseJobs = []
async function prepareFromHistory() {
  const list = []
  for (const [jid, byId] of backlog) {
    const msgs = [...byId.values()].sort((a, b) => tsOf(a) - tsOf(b))
    const sample = [...msgs].reverse().find((m) => !m.key.fromMe) || msgs.at(-1)
    let cls
    try {
      cls = await classify(sock, sample)
    } catch {
      continue
    }
    if (!cls.watched) {
      // Non-work chat: only look at your own promises (plus the few messages before each, for context)
      if (!config.promisesEverywhere || cls.reason === 'IGNORE_CHATS') continue
      const promiseIdx = msgs.map((m, i) => (m.key.fromMe && looksLikePromise(textOf(m.message)) ? i : -1)).filter((i) => i >= 0)
      for (const i of promiseIdx) {
        const window = msgs.slice(Math.max(0, i - 5), i + 1)
        const items = []
        for (const m of window) items.push(await toItem(m, (await classify(sock, m)).senderName))
        promiseJobs.push({ jid, job: { chat: cls.chat, items, promiseIds: new Set([msgs[i].key.id]) } })
      }
      continue
    }
    upsertChat(jid, cls.chat)
    const items = []
    for (const m of msgs.slice(-config.backfillMessages)) {
      const { senderName } = await classify(sock, m)
      items.push(await toItem(m, senderName))
    }
    for (const it of items) addMessage(jid, it) // saved to the archive and kept as context for live mode
    list.push({ jid, chat: getChat(jid), items })
  }
  backlog.clear()
  return list
}

// From the local archive: everything already saved from work chats.
function prepareFromArchive() {
  return archivedChats()
    .map(({ jid }) => ({ jid, chat: getChat(jid), items: archiveRead(jid, cutoff).slice(-config.backfillMessages) }))
    .filter((c) => c.items.length)
}

// If catch-up ever fails part-way, say so and carry on watching live instead of getting stuck.
function catchUpFailed(e) {
  console.error(`\n⚠️  Catch-up stopped early: ${e.message}`)
  console.error('   Live watching continues. Run 4-Catch-Up.bat again (option 1 is quick) to finish the rest.\n')
  catchUpDone = true
  catchUpRunning = false
}

async function runCatchUp() {
  catchUpRunning = true
  const list = fromArchive ? prepareFromArchive() : await prepareFromHistory()
  console.log('\n')
  if (!list.length) {
    console.log(
      fromArchive
        ? `⚠️  No saved messages from work chats in the last ${config.backfillDays} days yet. Use option 2 (re-link) this time; after that the quick option works.`
        : `⚠️  WhatsApp didn't send any past messages from your work chats in the last ${config.backfillDays} days.`,
    )
  } else {
    console.log(`🔎 Catch-up${fromArchive ? ' from saved messages' : ''}: checking ${list.length} work chat(s) from the last ${config.backfillDays} days…\n`)
  }

  // Todos found by older versions lack sender/time details. Set them aside; this scan re-finds them properly.
  let rebuilt = 0
  if (!fromArchive) for (const t of loadTodos()) {
    if (t.status === 'open' && !t.sentAt) {
      updateTodo(t.id, { status: 'superseded' })
      rebuilt++
    }
  }
  if (rebuilt) console.log(`  (Rebuilding ${rebuilt} older todo(s) with full details.)\n`)

  const found = []
  // Most recently active chats first
  list.sort((a, b) => (b.items.at(-1)?.ts || 0) - (a.items.at(-1)?.ts || 0))
  for (const { jid, chat, items } of list) {
    // Read the whole period in overlapping chunks, oldest first. Each chunk sees all open and closed todos,
    // so later messages can update earlier ones and nothing is duplicated.
    const CHUNK = 60
    const OVERLAP = 15
    const chunks = Math.max(1, Math.ceil((items.length - OVERLAP) / (CHUNK - OVERLAP)))
    process.stdout.write(`  • ${chat.name} (${items.length} messages${chunks > 1 ? `, ${chunks} parts` : ''})… `)
    const chatFound = []
    let failed = false
    for (let start = 0, prevEnd = -1; prevEnd < items.length - 1; start += CHUNK - OVERLAP) {
      const end = Math.min(start + CHUNK, items.length)
      const slice = items.slice(start, end)
      const lastSeenTs = prevEnd >= 0 ? items[prevEnd].ts : 0
      const { openTodos, closedTodos } = todoContext(jid)
      try {
        const result = await extractWithRetry({ jid, chat, messages: slice, lastProcessedTs: lastSeenTs, openTodos, closedTodos, catchUp: true })
        chatFound.push(...(await applyResult({ jid, chat, result, openTodos, messages: slice, notifyPhone: false })))
      } catch (e) {
        failed = true
        console.log(`part skipped (${String(e.message).slice(0, 100)}) `)
      }
      prevEnd = end - 1
      if (config.provider === 'gemini') await sleep(4000) // stay inside the free-tier rate limit
    }
    const stillOpen = chatFound.filter((t) => openTodosForChat(jid).some((o) => o.id === t.id))
    if (!failed || stillOpen.length) console.log(stillOpen.length ? `${stillOpen.length} new open todo(s)` : 'nothing new')
    found.push(...stillOpen)
    markProcessed(jid, items.at(-1)?.ts || 0)
  }

  if (promiseJobs.length) {
    console.log(`\n  Checking ${promiseJobs.length} promise(s) you made in other chats…`)
    for (const { jid, job } of promiseJobs) {
      const added = await processPromise(jid, job)
      found.push(...added)
      if (config.provider === 'gemini') await sleep(4000)
    }
    promiseJobs.length = 0
  }

  if (found.length) await pushToPhone(found)
  console.log(
    `\n✅ Catch-up done: ${found.length} new open todo(s). Open the dashboard to see everything.\n` +
      `   Now watching for new messages — keep this window open.\n`,
  )
  catchUpDone = true
  catchUpRunning = false
}

if (config.backfill && !fromArchive) setInterval(maybeStartCatchUp, 5000)
if (fromArchive) setTimeout(() => runCatchUp().catch(catchUpFailed), 500)
if (!config.discover) {
  seedArchive()
  pruneArchive()
}

// ── WhatsApp connection ──────────────────────────────────

let needContactResync = prepareContactResync()

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir)
  const { version } = await fetchLatestBaileysVersion()

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: Browsers.macOS('Desktop'),
    markOnlineOnConnect: false, // so your phone still gets notifications
    // Must stay false: "full history" changes how the device identifies itself and WhatsApp refuses the link (error 428).
    // The normal recent-history sync on linking is what catch-up reads.
    syncFullHistory: false,
  })

  // Hard guarantee: this bot cannot send messages.
  sock.sendMessage = async () => {
    throw new Error('whatsapp-todo is read-only; sending is disabled')
  }

  sock.ev.on('creds.update', saveCreds)
  sock.ev.on('contacts.upsert', upsertContacts)
  sock.ev.on('contacts.update', upsertContacts)
  sock.ev.on('messaging-history.set', collectHistory)
  sock.ev.on('group-participants.update', ({ id }) => forgetGroup(id))
  sock.ev.on('groups.update', (updates) => {
    for (const u of updates) {
      forgetGroup(u.id)
      if (u.id && u.subject && getChat(u.id)) upsertChat(u.id, { name: u.subject })
    }
  })

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('\nScan this with WhatsApp → Settings → Linked devices → Link a device:\n')
      qrcode.generate(qr, { small: true })
      // Also save it as an image, since some Windows terminals draw the QR badly.
      QRCode.toFile(qrImage, qr, { width: 420, margin: 2 })
        .then(() => {
          console.log(`(The QR is also saved as qr.png in this folder. It refreshes every ~20 seconds.)`)
          if (!qrOpened && process.platform === 'win32') {
            qrOpened = true
            exec(`start "" "${qrImage}"`)
          }
        })
        .catch(() => {})
    }
    if (connection === 'open') {
      fs.rmSync(qrImage, { force: true })
      openAt ||= Date.now()
      closesInARow = 0
      console.log(
        config.discover
          ? '\n✅ Connected (discover mode). Each chat that gets a message prints here with WATCH or skip. Ctrl+C to stop.'
          : !catchUpDone && !fromArchive
            ? `\n✅ Connected. Collecting your messages from the last ${config.backfillDays} days — this can take a few minutes…`
            : '\n✅ Connected. Todos go to TODOS.md.',
      )
      // Give the contact sync time to arrive, force it if it didn't, then show what matched.
      setTimeout(async () => {
        if (needContactResync && contactCount() === 0) {
          console.log('Fetching your saved contacts from WhatsApp…')
          try {
            await sock.resyncAppState(ALL_WA_PATCH_NAMES, true)
          } catch (e) {
            console.error('Contact sync failed:', e.message, '— delete the auth/ folder and link again if this keeps happening.')
          }
        }
        needContactResync = false
        if (!contactsReported) {
          contactsReported = true
          reportContacts()
        }
      }, 30_000)
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === DisconnectReason.loggedOut) {
        console.error('❌ Logged out from your phone. Deleting saved session — run again to re-scan the QR.')
        fs.rmSync(config.authDir, { recursive: true, force: true })
        process.exit(1)
      }
      if (code === DisconnectReason.connectionReplaced) {
        console.log('⚠️  Another copy of WhatsApp Todo (or another linked session using this login) took over. Stopping this one.')
        process.exit(3)
      }
      closesInARow++
      console.log(`Connection closed (${code ?? 'unknown'}), reconnecting in 5s…`)
      if (closesInARow === 6)
        console.log('   Still not connecting. Check your internet, close any other WhatsApp Todo window, then start again.')
      setTimeout(connect, 5000)
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return
    for (const m of messages) {
      try {
        await onMessage(m)
      } catch (e) {
        console.error('Message handling error:', e.message)
      }
    }
  })
}

setInterval(processReadyChats, 30_000)
process.on('SIGINT', () => {
  console.log('\nStopped. Unprocessed messages are saved and will be handled next run.')
  process.exit(0)
})

connect()
