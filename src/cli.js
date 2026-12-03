// npm run todos            → list open todos
// npm run done -- <id>     → mark one done (also closes it in Todoist if synced)
import { config } from './config.js'
import { loadTodos, updateTodo } from './store.js'
import { closeInTodoist } from './notify.js'

const [cmd, arg] = process.argv.slice(2)

if (cmd === 'done') {
  if (!arg) {
    console.log('Usage: npm run done -- <id>')
    process.exit(1)
  }
  const t = updateTodo(arg, { status: 'done', doneAt: new Date().toISOString(), doneBy: 'manual' })
  if (!t) {
    console.log(`No todo with id "${arg}".`)
    process.exit(1)
  }
  await closeInTodoist(t.todoistId)
  console.log(`✓ Done: ${t.task}`)
} else {
  const open = loadTodos()
    .filter((t) => t.status === 'open')
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))
  if (!open.length) {
    console.log('Nothing open 🎉')
  } else {
    console.log(`\n${open.length} open todo(s):\n`)
    for (const t of open) {
      const pri = t.priority === 'high' ? '🔴 ' : '   '
      console.log(`${pri}[${t.id}] ${t.task}${t.due ? `  (due ${t.due})` : ''}`)
      console.log(`         ${t.chatName}${t.requestedBy ? ` · from ${t.requestedBy}` : ''}`)
    }
    console.log(`\nFull list: ${config.todosMd}`)
  }
}
