// Decides which chats to watch.
//   Direct chat → watched if the person's SAVED contact name matches WATCH_CONTACTS
//   Group chat  → watched if ANY member's saved contact name matches WATCH_CONTACTS
//   Either      → also watched if the chat name matches WATCH_CHATS; never if it matches IGNORE_CHATS
import { isJidGroup, isPnUser, jidNormalizedUser } from '@whiskeysockets/baileys'
import { config } from './config.js'
import { nameMatches, savedName } from './contacts.js'

const GROUP_CACHE_MS = 6 * 60 * 60 * 1000
const groupCache = new Map() // jid → { at, subject, matchedMembers: string[] }

export const phoneOf = (jid) => (jid && isPnUser(jid) ? jid.split('@')[0].split(':')[0] : '')

function textMatches(patterns, chat) {
  const hay = `${chat.name} ${chat.phone || ''}`.toLowerCase()
  const digits = (chat.phone || '').replace(/\D/g, '')
  return patterns.some((p) => {
    const pd = p.replace(/\D/g, '')
    return hay.includes(p.toLowerCase()) || (pd.length >= 6 && digits.includes(pd))
  })
}

export function forgetGroup(jid) {
  groupCache.delete(jid)
}

async function groupInfo(sock, jid) {
  const cached = groupCache.get(jid)
  if (cached && Date.now() - cached.at < GROUP_CACHE_MS) return cached
  const lidToPn = (lid) => sock.signalRepository?.lidMapping?.getPNForLID(lid)
  let subject = cached?.subject || jid
  let matchedMembers = []
  try {
    const meta = await sock.groupMetadata(jid)
    subject = meta.subject || subject
    for (const p of meta.participants || []) {
      const n = await savedName([p.id, p.phoneNumber, p.lid], lidToPn)
      if (nameMatches(n)) matchedMembers.push(n)
    }
  } catch (e) {
    if (cached) return cached // keep last known answer if WhatsApp is slow
  }
  const info = { at: Date.now(), subject, matchedMembers }
  groupCache.set(jid, info)
  return info
}

const norm = (j) => {
  try {
    return j ? jidNormalizedUser(j) : ''
  } catch {
    return ''
  }
}

// Your own "Message yourself" chat: notes to self are always watched.
export function isSelfChat(sock, jid) {
  const mine = [sock.user?.id, sock.user?.lid].map(norm).filter(Boolean)
  return mine.includes(norm(jid))
}

/** Display name for any person id (saved name, else phone), or 'me' if it's you. */
export async function nameOfJid(sock, jid) {
  if (!jid) return null
  if (isSelfChat(sock, jid)) return 'me'
  const lidToPn = (lid) => sock.signalRepository?.lidMapping?.getPNForLID(lid)
  return (await savedName([jid], lidToPn)) || phoneOf(jid) || null
}

/**
 * Work out who this chat/sender is and whether we watch it.
 * Returns { chat: {name, isGroup, phone}, senderName, watched, reason }
 */
export async function classify(sock, msg) {
  const jid = msg.key.remoteJid
  const isGroup = !!isJidGroup(jid)
  const lidToPn = (lid) => sock.signalRepository?.lidMapping?.getPNForLID(lid)

  // Who sent this message (saved name first, then their WhatsApp profile name)
  const senderIds = isGroup ? [msg.key.participant, msg.key.participantAlt] : [jid, msg.key.remoteJidAlt]
  const senderSaved = msg.key.fromMe ? null : await savedName(senderIds, lidToPn)
  const senderPhone = phoneOf(senderIds[1]) || phoneOf(senderIds[0])
  const senderName = msg.key.fromMe ? 'me' : senderSaved || msg.pushName || senderPhone || 'someone'

  let chat, watched, reason
  if (!isGroup && isSelfChat(sock, jid)) {
    return { chat: { name: 'Notes to self', isGroup: false, phone: '', isSelf: true }, senderName: 'me', watched: true, reason: 'your notes to yourself' }
  }
  if (isGroup) {
    const g = await groupInfo(sock, jid)
    chat = { name: g.subject, isGroup: true, phone: '' }
    if (nameMatches(senderSaved)) {
      watched = true
      reason = `sender "${senderSaved}"`
    } else if (g.matchedMembers.length) {
      watched = true
      reason = `member${g.matchedMembers.length > 1 ? 's' : ''} ${g.matchedMembers.slice(0, 3).map((n) => `"${n}"`).join(', ')}${g.matchedMembers.length > 3 ? ` +${g.matchedMembers.length - 3}` : ''}`
    }
  } else {
    const saved = await savedName([jid, msg.key.remoteJidAlt], lidToPn)
    const phone = phoneOf(msg.key.remoteJidAlt) || phoneOf(jid)
    chat = { name: saved || (!msg.key.fromMe && msg.pushName) || phone || jid, isGroup: false, phone, saved }
    if (nameMatches(saved)) {
      watched = true
      reason = `contact "${saved}"`
    }
  }

  if (!watched && config.watchChats.length && textMatches(config.watchChats, chat)) {
    watched = true
    reason = 'WATCH_CHATS'
  }
  if (config.ignoreChats.length && textMatches(config.ignoreChats, chat)) {
    watched = false
    reason = 'IGNORE_CHATS'
  }
  // Nothing configured at all → watch everything (config.js warns about this)
  if (!config.watchContacts.length && !config.watchChats.length && reason !== 'IGNORE_CHATS') {
    watched = true
    reason = 'no filters set'
  }

  return { chat, senderName, watched: !!watched, reason: reason || 'no matching contact' }
}
