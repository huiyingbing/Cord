<p align="center">
  <img src="build/icon.png" width="88" alt="">
</p>
<h1 align="center">Cord</h1>
<p align="center">A local Mac app for getting multi-step work done with Codex and Claude Code.</p>

![A Workspace in Cord, with its work items, recent activity and an open agent session](.github/assets/summary.png)

Real work rarely fits in one chat. Cord splits a goal into work items, gives each one its own agent session, and keeps the decisions, files and progress in one Workspace.

## Features

- **Plan with Assistant.** Describe what you want to get done. Assistant asks what’s missing, then proposes work items with an agent, dates and dependencies.
- **Two agents, one project.** Choose Codex or Claude Code for each work item, along with the model and approval mode. Switch partway through and the new agent picks up the conversation.
- **Shared context.** Requirements and decisions go into Workspace notes that every agent reads, so you don’t have to repeat yourself.
- **See what agents do.** Longer jobs show their steps as they get done, and each reply lists the files it changed, down to the exact edits.
- **Five views.** Follow progress in Summary, Board, Timeline, Calendar or List, with reminders before work is due.
- **You stay in control.** Agents ask before sensitive actions, based on the approval mode you choose. Only you can mark work as done.
- **English and Simplified Chinese.**

| Plan with Assistant | See the schedule |
|---|---|
| ![Assistant breaking a goal into work items](.github/assets/assistant.png) | ![Work items on a timeline](.github/assets/timeline.png) |

## Getting started

You need:

- An Apple silicon Mac with macOS 27 or later
- Node.js
- [Codex](https://openai.com/codex/) or [Claude Code](https://claude.com/product/claude-code), installed and signed in

```bash
npm install
npm run dev
```

To build a `.dmg` in `release/`, run `npm run package`. The build isn’t notarized.

## Privacy

Conversations, notes and settings are stored on your Mac. Cord has no server of its own. What you send goes to OpenAI or Anthropic through their own command-line tools, under your existing account. Cord doesn’t collect passwords or copy sign-in credentials.

## Architecture

| Path | Purpose |
|---|---|
| `app/main`, `app/preload` | Electron main process and the typed bridge to the interface |
| `app/renderer` | React interface |
| `core` | SQLite storage, run coordination, handoffs, reminders, search and backups |
| `engines` | Adapters for Codex (`codex app-server`) and Claude Code (`claude -p`) |
| `contracts` | Types and Zod schemas shared by all of the above |

The renderer is sandboxed with no Node access, and every call it makes is validated. Agents write back through a token-protected MCP server that listens only on `127.0.0.1`.

## Status

Cord is an early version built for personal use. Data formats may change between releases, and the automated tests aren’t in this repository yet.

## License

No open-source license is included at this time.

Cord is not affiliated with, endorsed by or sponsored by OpenAI or Anthropic. Codex, Claude and their logos are trademarks of their respective owners.
