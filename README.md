# whatsapp-todo

**Why I built this:** I work in investment banking, and most of our deal work runs on WhatsApp, not email. Clients, seniors and counterparties drop quick asks into busy group chats: "can you send the updated model", "share the deck by EOD". Those small tasks are easy to miss, and missing one can have a big impact on a live deal. So I built a to-do list that builds itself from my chats and keeps itself up to date.

whatsapp-todo watches your work WhatsApp chats in real time and uses an AI model (free and local with Ollama, or Gemini / Claude) to pull out the things **you** need to do: requests made to you, promises you made ("will send by EOD"), and deadlines. Todos show up on a local dashboard that refreshes itself every 15 seconds, and in `TODOS.md`, with optional Todoist sync and push notifications to your phone.

It is **read-only**. It never sends messages, reacts, or marks anything as read, so your phone keeps showing chats as unread and you still get normal notifications.

```
WhatsApp (linked device) ─▶ filter to work chats ─▶ wait until chat goes quiet
        ─▶ local AI extracts todos ─▶ TODOS.md  (+ Todoist, + phone push)
```

## ⚠️ Read this first

This uses [Baileys](https://github.com/WhiskeySockets/Baileys), an **unofficial** WhatsApp client. It links to your account the same way WhatsApp Web does. Automating a personal account is against WhatsApp's Terms of Service and **can get your number banned**. Read-only use is much lower risk than sending, and this tool cannot send, but the risk is not zero.

- Try it on a secondary number for a few days first if you can.
- With the default `LLM_PROVIDER=ollama`, the AI runs on your laptop and **no chat content leaves your machine**. If you switch to `gemini` or `anthropic`, messages from the chats you choose are sent to that company's API.
- The `auth/` folder is a live login to your WhatsApp. Keep it private and never commit it. Delete it (or remove the device under *Linked devices* on your phone) to unlink.

## Setup (≈5 minutes)

You need **Node.js 20.6+** (https://nodejs.org) and **Ollama** (https://ollama.com/download). Both are free (or skip Ollama and use a free Gemini key, see below). On Windows, just double-click `1-Setup.bat` and follow `START-HERE.txt`; the commands below are for Mac/Linux.

```bash
cd whatsapp-todo
npm install
ollama pull qwen3:4b
cp .env.example .env        # then open .env and check MY_NAME and WATCH_CONTACTS
```

**1. Choose who counts as work**

Chats are picked by the names you've **saved in your phone's contacts**:

```
WATCH_CONTACTS=Acme,Client,Analyst,Associate,AVP,VP,SVP,Director,MD,Partner,Principal
IGNORE_CHATS=Family
```

- **Direct chat:** watched if that person's saved name contains one of these words, e.g. "Neha AVP Acme" or "Sameer Client".
- **Group:** watched if *any member's* saved name contains one of these words.
- Matching is by whole word and ignores case. "MD" matches "Rohan Shah MD" but not "Ahmed". "VP" and "AVP" are separate words, so list both if you want both.
- `WATCH_CHATS` (by chat or group name) and `IGNORE_CHATS` work alongside this.

**2. Check what it picks up**

```bash
npm run discover
```

Scan the QR code with your phone (*WhatsApp → Settings → Linked devices → Link a device*). About 30 seconds after connecting, it lists **every saved contact that matches**. Read through it. If someone personal sneaks in (say, a friend saved as "Rahul MD"), rename them on your phone or add the chat to `IGNORE_CHATS`. As messages arrive, each chat prints `✅ WATCH` or `skip` with the reason. Nothing is stored or sent in this mode. Press `Ctrl+C` when you're happy.

**3. Run it**

```bash
npm start
```

It reuses the session from step 1, so no new QR scan is needed. Leave it running.

## Using it

| What | How |
|---|---|
| See open todos | `npm run todos`, or open `TODOS.md` |
| Mark one done | `npm run done -- <id>` (the 6-character id shown next to each todo) |
| Auto-complete | If you later write "sent it" or "done" in the same chat, the AI closes the matching todo |

**Phone notifications (free):** install the [ntfy](https://ntfy.sh) app, subscribe to a long, random topic name such as `my-todos-8f3k2q`, and put the same name in `NTFY_TOPIC`. Anyone who knows the topic name can read it, so make it hard to guess.

**Todoist:** put your API token (*Todoist → Settings → Integrations → Developer*) in `TODOIST_API_TOKEN`. Tasks get a `whatsapp` label, the deadline and a link back to the chat. `npm run done` also closes them in Todoist.

## How it decides

- A chat is analysed once it has been **quiet for 2 minutes** (so a back-and-forth is read as one conversation), or after **10 minutes** at most. You can change both in `.env`.
- The AI sees the last 25 messages for context but only extracts from the new ones, and it is told about todos it already found so it doesn't duplicate them.
- In groups it only picks up asks aimed at you (by name, by reply, or to everyone).
- The default model is `qwen3:4b` via Ollama, which works with 8 GB RAM. With 16 GB or more, `MODEL=qwen3:8b` is more accurate (run `ollama pull qwen3:8b` first). On a CPU-only laptop, each chat takes roughly 20–60 seconds to analyse, which is fine because it runs in the background.
- Other options: `LLM_PROVIDER=gemini` (free key from https://aistudio.google.com/apikey, faster, but Google may use free-tier data to improve its products) or `LLM_PROVIDER=anthropic` (Claude, paid, most accurate).

## Keeping it running

It only sees messages while it's running. Messages that arrive while it's off are not picked up later. Options:

- **Laptop:** run `npm start` in a terminal you leave open, or use [pm2](https://pm2.keymetrics.io): `npm i -g pm2 && pm2 start npm --name wa-todo -- start`.
- **Always-on:** a small cloud VM or a Raspberry Pi. Copy the folder including `auth/` and `.env`, then run it with pm2.

Your phone needs to come online at least every couple of weeks, or WhatsApp unlinks the device.

## Troubleshooting

- **QR keeps reappearing / "logged out":** delete the `auth/` folder and scan again.
- **A chat isn't being picked up:** run `npm run discover` and look at the reason it prints. If the person isn't saved with a matching word, either rename them on your phone or add the chat name to `WATCH_CHATS`. After renaming, restart so the new name syncs. Group membership is re-checked every 6 hours, and immediately when someone joins or leaves.
- **"0 saved contacts synced":** stop it, delete `data/contacts.json`, and start again. It forces a fresh contact sync. If that still shows 0, delete the `auth/` folder and re-link.
- **Too many junk todos:** try a bigger model (`qwen3:8b`), or narrow `WATCH_CHATS`. **Missing obvious ones:** make sure `MY_NAME` matches what people call you.
- **Voice notes and images without captions** are skipped, since there's no text to read.

## Files

```
src/index.js    WhatsApp connection + processing loop
src/watch.js    which chats to watch (contact / group-member matching)
src/contacts.js your saved contact names, kept locally
src/extract.js  AI prompt + providers (Ollama / Gemini / Claude)
src/store.js    JSON storage + TODOS.md rendering
src/notify.js   Todoist + ntfy
src/cli.js      npm run todos / done
src/pipeline.js batching chats and running extraction
src/promises.js catching your own "I'll check / will send" promises
src/dashboard.* local dashboard at http://127.0.0.1:4321
src/check-ai.js quick test that the AI provider works
src/config.js   reads settings from .env
*.bat           double-click launchers for Windows (see START-HERE.txt)
auth/           your WhatsApp session (created on first run, keep private)
data/           recent messages from watched chats + todos.json
```

## License

MIT. See [LICENSE](LICENSE).
