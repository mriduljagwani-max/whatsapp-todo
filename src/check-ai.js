// Quick test that the AI connection works, using a made-up message. Nothing from WhatsApp is used.
import { config, validateConfig } from './config.js'
import { checkOllama, extractTodos } from './extract.js'

validateConfig()
if (config.provider === 'ollama') await checkOllama()

const now = Math.floor(Date.now() / 1000)
try {
  const r = await extractTodos({
    jid: 'test',
    closedTodos: [],
    chat: { name: 'Test chat', isGroup: false },
    messages: [{ ts: now, fromMe: false, sender: 'Test Client', text: `${config.myName}, please send me the updated model by tomorrow 5pm` }],
    lastProcessedTs: 0,
    openTodos: [],
  })
  const t = r.new_todos[0]
  console.log(`✅ AI is working (${config.provider}, ${config.model}).`)
  console.log(t ? `   Test todo found: "${t.task}"${t.due ? ` due ${t.due}` : ''}` : '   (It answered, but found no todo in the test message — that is OK.)')
} catch (e) {
  const msg = String(e.message || e)
  console.error(`❌ Could not reach the AI (${config.provider}): ${msg.slice(0, 300)}`)
  if (/API key|API_KEY|401|403|PERMISSION/i.test(msg)) console.error('   → Check that the key in .env is pasted correctly, with no spaces.')
  else if (/404|not found/i.test(msg)) console.error(`   → The model "${config.model}" was not found. Put a current model name after MODEL= in .env.`)
  else if (/429|quota|RESOURCE_EXHAUSTED/i.test(msg)) console.error('   → Free-tier limit reached. Wait a minute and try again.')
  else console.error('   → Your network may be blocking this service. If it is a company block, that is one for your IT team.')
  process.exit(1)
}
