<p align="center">
  <img src="build/icon.png" width="88" alt="">
</p>
<h1 align="center">Cord</h1>
<p align="center">
  <b>Plan with your assistant. Deliver with your experts.</b><br>
  You set the goal. An assistant that remembers you helps plan the project, and you work through it with Codex and Claude Code, each doing what it does best.
</p>

![Planning a wedding in Cord: Assistant asks a few questions and sets up three work items, Codex compares hotel quotes, Claude Code writes the invitation and decor plan for the chosen hotel, and shared notes show who decided what](.github/assets/demo.gif)

Codex and Claude Code are good at different things, and each has its own usage limits, so it makes sense to use both. But then one project ends up in two places, and it takes time to figure out what’s finished, what was decided and where the files are.

Cord keeps it in one. Assistant turns your goal into work items and suggests an agent for each, based on what it does well and how much usage you have left. If one runs out, switch to the other and pick up where you left off.

## From goal to done

### 1. Tell Assistant what you want to get done

Describe the goal in your own words. Assistant asks about anything that’s missing, breaks the work down, and suggests an agent for each part. You can change the plan before you create the project.

It also remembers you. Below, it keeps lilies out of the decor because it already knows that Sam is allergic. Its memory is a note you can read and edit, and both agents use it too.

![Assistant asks when the plans are due and what the budget is, then drafts three work items and keeps lilies out because of Sam’s allergy](.github/assets/assistant.png)

### 2. See the whole project

The plan becomes a project you can manage visually, as you would in Jira. Set the dates, switch between a summary, board, timeline, calendar and list, and see what’s due and how far along each part is.

![The wedding on a timeline, with a bar for each work item colored by status](.github/assets/timeline.png)

### 3. Pick the right agent for each job

Choose Codex or Claude Code for Assistant and for every work item, based on what each does well. Each work item has its own chat, and when one builds on another, the context comes along. Below, Codex has already helped choose the hotel, and Claude Code writes the invitation for it. It leaves lilies out of the decor, too.

Switch whenever you like, and the conversation carries over.

![A board showing which agent handles each work item, next to a chat where Claude Code has written the invitation and decor plan for the hotel chosen with Codex](.github/assets/handoff.png)

### 4. Pick up where you left off

Come back a week later and you don’t have to search two apps. You can see where each work item stands, what was decided, and which agent wrote it down. Assistant also suggests what to do next.

![Progress for every work item, above shared notes signed by Codex and Claude Code](.github/assets/notes.png)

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
