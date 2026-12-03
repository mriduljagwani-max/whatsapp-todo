import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const list = (v) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

const num = (v, d) => (v && !Number.isNaN(Number(v)) ? Number(v) : d)

const provider = (process.env.LLM_PROVIDER || 'ollama').toLowerCase().trim()
const DEFAULT_MODELS = { ollama: 'qwen3:4b', gemini: 'gemini-3.5-flash-lite', anthropic: 'claude-haiku-5-5' }

export const config = {
  root: ROOT,
  authDir: path.join(ROOT, 'auth'),
  dataDir: path.join(ROOT, 'data'),
  todosMd: path.join(ROOT, 'TODOS.md'),

  provider,
  model: process.env.MODEL || process.env.CLAUDE_MODEL || DEFAULT_MODELS[provider],
  ollamaUrl: (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
  geminiKey: process.env.GEMINI_API_KEY || '',
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',

  myName: process.env.MY_NAME || 'the user',
  timeZone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,

  watchContacts: list(process.env.WATCH_CONTACTS),
  watchChats: list(process.env.WATCH_CHATS),
  ignoreChats: list(process.env.IGNORE_CHATS),

  quietSeconds: num(process.env.QUIET_SECONDS, 120),
  maxWaitMinutes: num(process.env.MAX_WAIT_MINUTES, 10),
  contextMessages: num(process.env.CONTEXT_MESSAGES, 25),

  todoistToken: process.env.TODOIST_API_TOKEN || '',
  todoistProjectId: process.env.TODOIST_PROJECT_ID || '',
  ntfyTopic: process.env.NTFY_TOPIC || '',

  discover: process.env.DISCOVER === '1' || process.argv.includes('--discover'),
  backfill: process.argv.includes('--catch-up'),
  backfillFromArchive: process.argv.includes('--from-archive'),
  archiveDays: num(process.env.ARCHIVE_DAYS, 30),
  // Messages that arrived while the laptop was off are still processed if they're at most this old
  offlineDays: num(process.env.OFFLINE_DAYS, 3),
  // Catch promises you make in ANY chat (not just work contacts). Set to "no" to turn off.
  promisesEverywhere: (process.env.CATCH_PROMISES_EVERYWHERE || 'yes').toLowerCase() !== 'no',
  promiseDelaySeconds: num(process.env.PROMISE_DELAY_SECONDS, 60),
  backfillDays: num(process.env.CATCH_UP_DAYS, 7),
  backfillMessages: num(process.env.CATCH_UP_MESSAGES_PER_CHAT, 400),
}

export function validateConfig() {
  if (!DEFAULT_MODELS[config.provider]) {
    console.error(`LLM_PROVIDER must be ollama, gemini or anthropic (got "${config.provider}").`)
    process.exit(1)
  }
  if (!config.discover) {
    if (config.provider === 'gemini' && !config.geminiKey) {
      console.error('LLM_PROVIDER=gemini needs GEMINI_API_KEY in .env (free from https://aistudio.google.com/apikey).')
      process.exit(1)
    }
    if (config.provider === 'anthropic' && !config.anthropicKey) {
      console.error('LLM_PROVIDER=anthropic needs ANTHROPIC_API_KEY in .env.')
      process.exit(1)
    }
  }
  if (!config.watchChats.length && !config.watchContacts.length && !config.discover) {
    console.warn(
      '⚠️  WATCH_CONTACTS and WATCH_CHATS are both empty, so EVERY chat (including personal ones) will be analysed.\n' +
        '   Set WATCH_CONTACTS in .env (e.g. WATCH_CONTACTS=Acme,Client).\n',
    )
  }
}
