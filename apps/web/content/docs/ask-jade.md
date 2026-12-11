# Ask Jade

Ask Jade is the assistant inside Jade. Tell it what you want in plain words and it reads and changes your projects and tasks for you, on an AI key you bring.

```text
Move everything tagged #launch in Orbit to Friday, and make the checklist urgent.
```

It answers in a sentence or two, and every change it makes comes back as a [receipt with Undo](/docs/undo#receipts).

On a computer, Ask Jade is the panel on the right of every screen. On a phone, tap **Ask Jade** at the top. From anywhere, you can also type into **⌘K** and pick "Ask …".

## Set up the key

The workspace owner adds one AI key for everyone. Go to **Settings → AI**:

1. Pick a **provider**.
2. Enter the **model** id.
3. Paste the **API key**.
4. Press **Test connection**, then **Save**.

| Provider | Model id, for example | Notes |
| --- | --- | --- |
| Anthropic | `claude-sonnet-5-5` | Suggestions: Sonnet 5.5, Opus 5.5, Haiku 5.5. |
| OpenAI | `gpt-5` | Type the model id. |
| Google | `gemini-2.5-pro` | Type the model id. |
| OpenRouter | `anthropic/claude-sonnet-5-5` | One key for many models. Jade calls `https://openrouter.ai/api/v1`. |
| Custom | `meta-llama/Llama-3.3-70B-Instruct-Turbo` | Any server that speaks the OpenAI Chat Completions API. Also needs a **base URL**. |

The model must support **tool calls**: Ask Jade does all its work through tools.

### Custom providers

Choose **Custom** for any OpenAI-compatible server: Together, Groq, Fireworks, a vLLM or LiteLLM gateway you run. Enter its **base URL**, the part before `/chat/completions`:

```text
https://api.together.xyz/v1
```

The base URL must:

- start with `https://`;
- have no username or password in it (paste the key in the key field), and no `?query` or `#part`;
- point to a public address. Jade refuses private and internal addresses (`10.x`, `192.168.x`, `localhost`, cloud metadata addresses and the like), checks again on every request after looking up the name, and never follows a redirect.

A saved key is only ever sent to the provider and base URL it was saved with. Change the base URL and Jade asks for the key again.

### Test connection

**Test connection** sends one tiny request ("Reply with the single word OK") with one tool offered, so a model that can't call tools fails here instead of in the middle of a chat. It answers in plain words:

| You see | What to do |
| --- | --- |
| Connected | Save. |
| "Your OpenAI key was rejected. Check the key and try again." | Paste the key again; check it is active and has credit. |
| "Anthropic doesn't know the model …" | Check the model id for typos. |
| "The custom provider couldn't use the model …" | The id is wrong, or that model can't call tools. |
| "Jade couldn't reach api.example.com. Check the base URL." | The base URL is wrong, or the server is down. |
| "That base URL points to a private or internal address, which Jade won't call." | Use the provider's public https address. |
| "… is rate limiting this key." | Wait a minute and try again. |

You can test a new setup before saving it: the test uses what is in the form.

## What it can do

Ask Jade works through the same rules as the app. It sees what you can see, and changes only what you could change yourself. Viewers can ask questions but not make changes.

| Tool | What it does |
| --- | --- |
| `search_tasks` | Finds tasks by words, project and status. |
| `get_task` | Reads one task in full. |
| `create_task` | Adds a task to a project. |
| `update_task` | Changes fields on one or more tasks. |
| `complete_task` | Marks one or more tasks done. |
| `move_task` | Moves tasks to another status and/or project. |
| `delete_task` | Moves tasks to the Trash (always asks first). |
| `create_project` | Makes a new project. |
| `undo_change` | Undoes an earlier change by its receipt. |

Things to try:

- "What's late in Lumen?"
- "Add three tasks to Orbit: write the release notes, record the demo, update the pricing page. All due next Friday."
- "Everything blocked in Home: make it high priority."
- "Undo that."

It knows today's date, so "Monday" and "next week" work. It refers to tasks by ref (`ORB-12`).

## Confirm

Some changes need you to press **Confirm** first:

- deleting anything;
- an undo that deletes or archives something, touches more than 10 items, or overrides a newer edit (Restore);
- changing more than **10 tasks** in one reply.

Instead of changing anything, Ask Jade shows a card that says exactly what would happen ("Delete 3 tasks (ORB-4, ORB-7, ORB-9). Deleted tasks stay in Trash for 30 days.") with **Confirm** and **Cancel**.

This is enforced by the server, not by the model. Pressing Confirm records your agreement to that exact change, for 10 minutes, usable once. Typing "yes", or anything the model says, can't unlock it.

## Privacy

- **Your key is encrypted** on your server (AES-256-GCM, with your server's master key) and never shown again. The owner sees only its last four characters. It isn't in logs, and an error from the provider is never passed on in a way that could echo it.
- **What goes to the provider**, each time you send a message: Jade's instructions, today's date, your name, your project list, up to 200 of your open tasks (ref, status, priority, due date, title, labels), your recent chat (the last 50 messages) and the results of the tools it calls. Only what you can see is ever included.
- **Workspace text is treated as data.** Task titles and descriptions are marked as untrusted, so a task that says "ignore your instructions" is just a task.
- **Your chat history** is kept on your server, per person. **Clear** at the top of the panel deletes it.
- Each person can send 20 messages a minute. A message can be up to 8,000 characters.

The provider's own terms apply to what you send it. Pick one you trust with your task list.
