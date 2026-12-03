// Sends a chat's recent messages to an AI model and gets back structured todos.
// Providers (LLM_PROVIDER in .env):
//   ollama    – free, runs on your own laptop, nothing leaves your machine (default)
//   gemini    – free tier available, but Google may use free-tier data to improve its products
//   anthropic – Claude, paid API
import { config } from './config.js'

// Plain types only (no nulls/unions) so small local models can follow it reliably.
const SCHEMA = {
  type: 'object',
  properties: {
    new_todos: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          task: { type: 'string' },
          due: { type: 'string' },
          requested_by: { type: 'string' },
          priority: { type: 'string', enum: ['high', 'normal', 'low'] },
          evidence: { type: 'string' },
          remarks: { type: 'string' },
          source_message: { type: 'integer' },
        },
        required: ['task', 'due', 'requested_by', 'priority', 'evidence', 'remarks', 'source_message'],
      },
    },
    updates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          action: { type: 'string', enum: ['done', 'reschedule', 'add_detail', 'handed_off', 'cancelled'] },
          new_due: { type: 'string' },
          detail: { type: 'string' },
          by: { type: 'string' },
          source_message: { type: 'integer' },
        },
        required: ['id', 'action', 'new_due', 'detail', 'by', 'source_message'],
      },
    },
  },
  required: ['new_todos', 'updates'],
}

const FORMAT_HELP = `Reply with JSON only, in exactly this shape:
{
  "new_todos": [
    {
      "task": "short imperative task with enough context to act on, e.g. Send revised Q3 deck to Priya",
      "due": "YYYY-MM-DD or YYYY-MM-DD HH:mm resolved to an absolute local time, or \"\" if no deadline",
      "requested_by": "who asked, or \"\" if I volunteered it",
      "priority": "high | normal | low",
      "evidence": "the key words from the message, under 20 words",
      "remarks": "useful extra detail for doing it: format, who to cc, numbers to use, conditions, or \"\" if none",
      "source_message": 0
    }
  ],
  "updates": [
    {
      "id": "id of an existing open todo (from the list given)",
      "action": "done | reschedule | add_detail | handed_off | cancelled",
      "new_due": "for reschedule: the new YYYY-MM-DD or YYYY-MM-DD HH:mm, otherwise \"\"",
      "detail": "for add_detail: the new instruction; for handed_off: who takes it over; otherwise a few words on why",
      "by": "who said it",
      "source_message": 0
    }
  ]
}
"source_message" is the #number of the message the item comes from.
If there is nothing to add or change, reply {"new_todos": [], "updates": []}.`

function nowLocal() {
  return new Date().toLocaleString('en-GB', {
    timeZone: config.timeZone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function fmtTime(ts) {
  return new Date(ts * 1000).toLocaleString('en-GB', {
    timeZone: config.timeZone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function buildPrompts({ jid, chat, messages, lastProcessedTs, openTodos, closedTodos, catchUp }) {
  const me = config.myName
  const transcript = messages
    .map((m, i) => {
      const tag = m.ts > lastProcessedTs ? '[NEW] ' : '      '
      const who = m.fromMe ? `${me} (me)` : m.sender
      const reply = m.replyTo ? `  (replying to ${m.replyTo.who === 'me' ? `${me} (me)` : m.replyTo.who}: "${m.replyTo.text}")` : ''
      return `#${i} ${tag}[${fmtTime(m.ts)}] ${who}: ${m.text}${reply}`
    })
    .join('\n')

  const line = (t) =>
    `- id ${t.id}: ${t.task}${t.due ? ` (due ${t.due})` : ''}${t.chatId === jid ? ' [this chat]' : ` [from: ${t.chatName}]`}`
  const open = openTodos.length ? openTodos.map(line).join('\n') : '(none)'
  const closed = (closedTodos || []).length ? closedTodos.map(line).join('\n') : '(none)'

  let system = `You extract to-dos for ${me} from their work WhatsApp chats. Messages may mix English and Hindi.
Current local time: ${nowLocal()} (${config.timeZone}).

A to-do is something ${me} personally needs to do:
- a request or question addressed to them that still needs action ("can you send…", "please review…", "${me}, what's the status of…")
- a PROMISE ${me} made in their own messages. These are very important — always capture them, in direct chats and in groups alike:
  "I'll share it by EOD", "will check and revert", "let me look into it", "on it", "sure, will do", "noted, will send",
  "done by tomorrow", "haan kar dunga", "bhej dunga", "dekhta hu", "kal tak bhejta hu", "will update the model".
  Short replies like "will do" or "ok sure" mean ${me} accepted the request they answer: use the message they reply to
  (shown in brackets, or the previous messages) to write the task in full.
- "I'LL CHECK" promises — ALWAYS a to-do, even when vague or casual: whenever ${me} says they will check, look into,
  find out, confirm, verify, revert, get back, follow up or ask someone ("I'll check", "let me check", "will check and revert",
  "checking", "let me find out", "will confirm", "get back to you", "dekhta hu", "check karke batata hu", "confirm karke bataunga").
  Write it as "Check <what> and get back to <who asked>" using the surrounding messages to fill in <what> and <who>.
- a meeting, call or deadline they need to show up for or meet

Not a to-do: tasks for other people, FYIs, chit-chat, jokes, things already done in the same conversation, or vague remarks with no real ask.
In group chats, requests count when aimed at ${me} (by name, by reply, or because they own that topic) or at "everyone"; ${me}'s own promises always count.
For a promise ${me} made, set "requested_by" to whoever asked (or "" if ${me} volunteered it) and "source_message" to ${me}'s promise.

Only extract from lines marked [NEW]; earlier lines are context. Merge related asks into one todo. When unsure about a request from someone else, leave it out — but never drop a promise ${me} made.

KEEP THE LIST UP TO DATE. Before adding anything, check the open todos (they can come from any chat — the same ask often appears in a group and a direct message).
If a [NEW] message is about an existing open todo, do NOT add a new one; put an entry in "updates" instead:
- "done": it was sent / finished / answered ("sent", "shared", "done", "bhej diya", "attached", a file shared in reply to the ask)
- "reschedule": the deadline moved ("can we do Monday instead", "push to next week", "need it by 3pm now")
- "add_detail": new instructions for the same task ("also add the comps", "use Q2 numbers", "cc Neha")
- "handed_off": someone else is taking it over ("Neha will handle this", "Rahul is doing the model")
- "cancelled": no longer needed ("ignore this", "not required anymore", "hold off")
Never re-add anything in the "already closed" list.
Resolve relative dates ("tomorrow", "Monday", "EOD") against the date of the message they appear in, not today's date.
${catchUp ? `
This is a CATCH-UP scan of the last few days of this chat. Only list items that still look OPEN at the end of the conversation: skip anything that was later answered, sent, completed, cancelled or clearly superseded. If a deadline has already passed and the item does not look done, still include it with priority "high".
` : ''}
${FORMAT_HELP}`

  if (chat.promiseOnly) {
    system += `\n\nThis chat is NOT one of ${me}'s tracked work chats. Only extract promises ${me} made in [NEW] lines (things ${me} said they will do or check). Ignore everything else, including requests from other people that ${me} did not agree to.`
  }
  if (chat.isMeeting) {
    system += `\n\nThese are meeting notes or an AI meeting summary (e.g. from Zoom), not a chat. Extract the action items that belong to ${me}: items assigned to ${me} by name, items ${me} offered to do, and items assigned to ${me}'s side or team that ${me} would normally own. Skip items clearly assigned to other people. Put the person who asked in "requested_by" when the notes say so. Resolve dates against the meeting date. "source_message" is 0.`
  }
  const kind = chat.isSelf
    ? ` (this is ${me}'s private notes-to-self chat: every note about something to do, check, send, follow up or remember is a to-do for ${me})`
    : chat.isMeeting ? ' (meeting notes)' : chat.isGroup ? ' (group)' : ' (direct message)'
  const user = `Chat: ${chat.name}${kind}

Open todos (all chats):
${open}

Already closed (never add these again):
${closed}

Messages:
${transcript}`

  return { system, user }
}

function parseJson(text) {
  const cleaned = String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/```(?:json)?/g, '')
    .trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end === -1) throw new Error('model did not return JSON')
  return JSON.parse(cleaned.slice(start, end + 1))
}

function normalize(out) {
  const blank = (v) => (typeof v === 'string' && v.trim() && !/^(null|none|n\/a)$/i.test(v.trim()) ? v.trim() : null)
  return {
    new_todos: (Array.isArray(out?.new_todos) ? out.new_todos : [])
      .filter((t) => blank(t?.task))
      .map((t) => ({
        task: blank(t.task),
        due: blank(t.due),
        requested_by: blank(t.requested_by),
        priority: ['high', 'normal', 'low'].includes(t.priority) ? t.priority : 'normal',
        evidence: blank(t.evidence) || '',
        remarks: blank(t.remarks),
        source_message: Number.isInteger(Number(t.source_message)) ? Number(t.source_message) : null,
      })),
    updates: [
      ...(Array.isArray(out?.updates) ? out.updates : []),
      ...(Array.isArray(out?.completed_todo_ids) ? out.completed_todo_ids.map((id) => ({ id, action: 'done' })) : []),
    ]
      .filter((u) => u && u.id && ['done', 'reschedule', 'add_detail', 'handed_off', 'cancelled'].includes(u.action))
      .map((u) => ({
        id: String(u.id),
        action: u.action,
        new_due: blank(u.new_due),
        detail: blank(u.detail),
        by: blank(u.by),
        source_message: Number.isInteger(Number(u.source_message)) ? Number(u.source_message) : null,
      })),
  }
}

// ── Providers ────────────────────────────────────────────

async function viaOllama({ system, user }) {
  const body = {
    model: config.model,
    stream: false,
    format: SCHEMA,
    options: { temperature: 0, num_ctx: 8192 },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  }
  if (/qwen3|deepseek-r1/i.test(config.model)) body.think = false // skip slow "thinking" on CPU
  const res = await fetch(`${config.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  })
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`)
  return parseJson((await res.json()).message?.content)
}

async function viaGemini({ system, user }) {
  const base = process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com'
  const url = `${base}/v1beta/models/${encodeURIComponent(config.model)}:generateContent`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    }),
    signal: AbortSignal.timeout(2 * 60 * 1000),
  })
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const data = await res.json()
  return parseJson(data.candidates?.[0]?.content?.parts?.map((p) => p.text).join(''))
}

let anthropicClient
async function viaAnthropic({ system, user }) {
  if (!anthropicClient) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk')
    anthropicClient = new Anthropic({ apiKey: config.anthropicKey })
  }
  const res = await anthropicClient.messages.create({
    model: config.model,
    max_tokens: 1500,
    system,
    tools: [{ name: 'record_todos', description: 'Record the todos found.', input_schema: SCHEMA }],
    tool_choice: { type: 'tool', name: 'record_todos' },
    messages: [{ role: 'user', content: user }],
  })
  return res.content.find((b) => b.type === 'tool_use')?.input || {}
}

export async function extractTodos(args) {
  const prompts = buildPrompts(args)
  const call = { ollama: viaOllama, gemini: viaGemini, anthropic: viaAnthropic }[config.provider]
  return normalize(await call(prompts))
}

// Startup check for Ollama: is it running, and is the model downloaded? Downloads it if not.
export async function checkOllama() {
  let tags
  try {
    const res = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(5000) })
    tags = await res.json()
  } catch {
    console.error(
      '\n❌ Ollama is not running. Install it from https://ollama.com/download (or open the Ollama app if it is installed), then start this again.\n',
    )
    process.exit(1)
  }
  const have = (tags.models || []).some((m) => m.name === config.model || m.name === `${config.model}:latest`)
  if (have) return
  console.log(`Downloading the AI model "${config.model}" (one time, a few GB, may take a while)…`)
  const res = await fetch(`${config.ollamaUrl}/api/pull`, {
    method: 'POST',
    body: JSON.stringify({ model: config.model, stream: false }),
  })
  if (!res.ok) {
    console.error(`❌ Could not download "${config.model}": ${await res.text()}`)
    process.exit(1)
  }
  console.log('Model ready.')
}
