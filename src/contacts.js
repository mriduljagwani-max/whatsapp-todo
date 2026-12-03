// Your phone's saved contact names (synced from WhatsApp), used to decide which chats to watch.
// Stored locally in data/contacts.json; never sent anywhere.
import fs from 'node:fs'
import path from 'node:path'
import { jidNormalizedUser } from '@whiskeysockets/baileys'
import { config } from './config.js'

const FILE = path.join(config.dataDir, 'contacts.json')

let names = {} // normalized jid (phone@s.whatsapp.net or id@lid) → saved name
try {
  names = JSON.parse(fs.readFileSync(FILE, 'utf8'))
} catch {}

let saveTimer
function save() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    fs.mkdirSync(config.dataDir, { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(names, null, 2))
  }, 1000)
}

const norm = (jid) => {
  try {
    return jid ? jidNormalizedUser(jid) : ''
  } catch {
    return ''
  }
}

export const contactCount = () => new Set(Object.values(names)).size

export function upsertContacts(list) {
  let changed = false
  for (const c of list) {
    if (!c?.name) continue // only saved names count; ignore profile names / photo updates
    for (const jid of [c.id, c.lid, c.phoneNumber]) {
      const k = norm(jid)
      if (k && names[k] !== c.name) {
        names[k] = c.name
        changed = true
      }
    }
  }
  if (changed) save()
}

// Look up a saved name using any of the ids WhatsApp gives us for a person.
// `lidToPn` resolves privacy ids (@lid) to phone numbers when we only know the phone-number form.
export async function savedName(ids, lidToPn) {
  for (const id of ids.filter(Boolean)) {
    const n = names[norm(id)]
    if (n) return n
  }
  for (const id of ids.filter((x) => x?.endsWith('@lid'))) {
    try {
      const pn = await lidToPn?.(id)
      const n = pn && names[norm(pn)]
      if (n) return n
    } catch {}
  }
  return null
}

// Whole-word, case-insensitive: "MD" matches "Rohan Shah MD" / "Rohan (MD)" but not "Ahmed";
// "VP" matches "Neha VP" but not "AVP" (list AVP separately).
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const patterns = config.watchContacts.map(
  (t) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(t).replace(/\s+/g, '\\s+')}(?=$|[^\\p{L}\\p{N}])`, 'iu'),
)

export function nameMatches(name) {
  if (!name) return false
  return patterns.some((re) => re.test(name))
}

export function matchingContactNames() {
  return [...new Set(Object.values(names).filter(nameMatches))].sort()
}
