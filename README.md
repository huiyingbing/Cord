<p align="center">
  <img src="build/icon.png" width="88" alt="">
</p>
<h1 align="center">Cord</h1>
<p align="center">
  Plan a project with an assistant that remembers you.<br>
  Get it done with Codex and Claude Code in one place.
</p>

![A project in Cord: work items on the left, progress in the middle, and a chat with Codex on the right](.github/assets/overview.png)

If you use both Codex and Claude Code, a single project often ends up in two places. Each agent did part of the work, and it takes time to figure out what’s finished, what was decided and where the files are.

Cord keeps it all together. Assistant turns your goal into work items, you choose the agent for each one, and everything they do ends up in the same plan, notes and history.

## From goal to done

### 1. Tell Assistant what you want to get done

Describe the goal in your own words. Assistant asks about anything that’s missing, breaks the work down, and suggests an agent and a due date for each part.

It also remembers you. Below, it already knows that Dana prefers one-page proposals. Its memory is a note you can read and edit, and both agents use it too.

![Assistant recalls a preference, asks two questions, and suggests a plan with six work items split between Codex and Claude Code](.github/assets/assistant.png)

### 2. See the whole project

The plan becomes a project you can manage visually, as you would in Jira. Switch between a summary, board, timeline, calendar and list, and see what’s due and what depends on what.

![The project on a timeline, with a bar for each work item and its dependencies](.github/assets/timeline.png)

### 3. Put both agents on the same project

Each work item has its own chat with Codex or Claude Code. When one builds on another, the context comes along. Below, Codex has compared the venues, and Claude Code starts the proposal with those results and files.

You can also hand a work item to the other agent partway through, and it picks up the conversation.

![A board showing which agent handles each work item, next to a chat where Assistant briefs Claude Code on what Codex found](.github/assets/handoff.png)

### 4. Pick up where you left off

Come back a week later and you don’t have to search two apps. You can see where each work item stands, what was decided, and which agent wrote it down. Assistant also suggests what to do next.

![Progress for every work item, above shared notes signed by Assistant, Codex and Claude Code](.github/assets/notes.png)

## Your agents, your setup

Cord runs the official Codex and Claude Code tools on your Mac, under your own accounts. Your plugins, skills and MCP servers work here too, along with each agent’s own approval modes. You can check your usage for both at any time.

The app is available in English and Simplified Chinese.

## Getting started

You need an Apple silicon Mac with macOS 27 or later, Node.js 22.12 or later, and [Codex](https://openai.com/codex/) or [Claude Code](https://claude.com/product/claude-code), installed and signed in. You can start with one and add the other later.

```bash
git clone https://github.com/huiyingbing/Cord.git
cd Cord
npm install
npm run dev
```

To build a `.dmg` in `release/`, run `npm run package`. The build isn’t notarized.

## Privacy

Conversations, notes and settings stay on your Mac, and Cord has no server of its own. What you send goes to OpenAI or Anthropic through their own command-line tools, under your existing account. Cord doesn’t collect passwords or copy sign-in credentials.

## Architecture

Cord is built with Electron, React, TypeScript and SQLite.

| Path | Purpose |
|---|---|
| `app/main`, `app/preload` | Electron main process and the typed bridge to the interface |
| `app/renderer` | React interface |
| `core` | Storage, run coordination, handoffs, reminders, search and backups |
| `engines` | Adapters for Codex (`codex app-server`) and Claude Code (`claude -p`) |
| `contracts` | Types and Zod schemas shared by all of the above |

The interface is sandboxed with no Node access, and every call it makes is validated. Agents write back through a token-protected MCP server that listens only on `127.0.0.1`.

## Status

Cord is an early version built for personal use. Data formats may change between releases, and the automated tests aren’t in this repository yet.

## License

No open-source license is included at this time.

Cord is not affiliated with, endorsed by or sponsored by OpenAI, Anthropic or Atlassian. Codex, Claude, Jira and their logos are trademarks of their respective owners.
