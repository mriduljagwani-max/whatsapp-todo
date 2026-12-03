// Optional outputs: Todoist tasks and ntfy phone push.
import { config } from './config.js'

const TODOIST = 'https://api.todoist.com/api/v1'

export async function pushToTodoist(todo) {
  if (!config.todoistToken) return null
  const body = {
    content: todo.task,
    description: `From WhatsApp · ${todo.chatName}${todo.requestedBy ? ` · ${todo.requestedBy}` : ''}\n> ${todo.evidence || ''}`,
    priority: todo.priority === 'high' ? 4 : todo.priority === 'low' ? 1 : 2,
    labels: ['whatsapp'],
  }
  if (todo.due) body.due_string = todo.due
  if (config.todoistProjectId) body.project_id = config.todoistProjectId

  const res = await fetch(`${TODOIST}/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.todoistToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    console.error(`  Todoist error ${res.status}: ${await res.text()}`)
    return null
  }
  return (await res.json()).id
}

export async function closeInTodoist(todoistId) {
  if (!config.todoistToken || !todoistId) return
  const res = await fetch(`${TODOIST}/tasks/${todoistId}/close`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.todoistToken}` },
  })
  if (!res.ok) console.error(`  Todoist close error ${res.status}`)
}

export async function pushToPhone(todos) {
  if (!config.ntfyTopic || !todos.length) return
  const title = todos.length === 1 ? 'New todo from WhatsApp' : `${todos.length} new todos from WhatsApp`
  const text = todos
    .map((t) => `• ${t.task}${t.due ? ` (due ${t.due})` : ''} — ${t.chatName}`)
    .join('\n')
  try {
    await fetch(`https://ntfy.sh/${encodeURIComponent(config.ntfyTopic)}`, {
      method: 'POST',
      headers: {
        Title: title,
        Tags: 'memo',
        Priority: todos.some((t) => t.priority === 'high') ? 'high' : 'default',
      },
      body: text,
    })
  } catch (e) {
    console.error('  ntfy error:', e.message)
  }
}
