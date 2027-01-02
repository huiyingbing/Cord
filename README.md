<p align="center">
  <img src="build/icon.png" width="88" alt="">
</p>
<h1 align="center">Cord</h1>
<p align="center">
  <b>Plan with your assistant. Deliver with your experts.</b><br>
  You set the goal. An assistant that remembers you helps plan the project, and you work through it with your AI agents, each doing what it does best.
</p>
<p align="center">
  <a href="https://github.com/huiyingbing/Cord/actions/workflows/test.yml"><img src="https://github.com/huiyingbing/Cord/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
</p>

![Planning a wedding in Cord: Assistant asks a few questions and sets up three work items, one agent compares hotel quotes, another writes the invitation and decor plan to match the chosen hotel, shared notes show who recorded what, and asking Assistant or searching brings back an earlier decision](.github/assets/demo.gif)

Different AI agents are good at different things, and each has its own usage limits, so it makes sense to use more than one. But then one project ends up spread across several apps, and it takes time to figure out what’s finished, what was decided and where the files are.

Cord keeps it in one place. Assistant turns your goal into a Workspace of work items and suggests an agent for each, based on what it does well and how much usage you have left. If one runs out, switch to another and pick up where you left off.

Cord currently works with Codex and Claude Code. Support for more agents is planned.

## From goal to done

Click a picture to see it full size.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>1. Tell Assistant your goal</b><br>
      <a href=".github/assets/assistant.png"><img src=".github/assets/assistant.png" alt="Assistant drafts three work items for the wedding and keeps lilies out because of Sam’s allergy"></a><br>
      Assistant asks about anything that’s missing, then suggests work items and an agent for each. It remembers you, too: Sam is allergic, so no lilies.
    </td>
    <td width="50%" valign="top">
      <b>2. See the whole project</b><br>
      <a href=".github/assets/timeline.png"><img src=".github/assets/timeline.png" alt="The wedding on a timeline, with a bar for each work item colored by status"></a><br>
      Manage the plan visually, as you would in Jira. Switch views to see what’s in progress, what’s done and what’s due, and let Assistant suggest what to do next.
    </td>
  </tr>
</table>
<table>
  <tr>
    <td width="50%" valign="top">
      <b>3. Pick the right agent for each job</b><br>
      <a href=".github/assets/handoff.png"><img src=".github/assets/handoff.png" alt="A board showing which agent handles each work item, next to a chat where one agent suggests a look to match the hotel chosen with another and writes the invitation and decor plan"></a><br>
      Choose the agent that does each job best. They all work from the same notes, so the one writing your invitations already knows which hotel you picked.
    </td>
    <td width="50%" valign="top">
      <b>4. Pick up where you left off</b><br>
      <a href=".github/assets/recall.png"><img src=".github/assets/recall.png" alt="Assistant lists what’s still due across two Workspaces and explains why the couple didn’t choose The Grandview"></a><br>
      Ask what’s due or why you chose something. Assistant looks it up across your Workspaces and past chats. You can also search, and the chat opens right at the message.
    </td>
  </tr>
</table>

## Your agents, your setup

Cord runs each agent’s official tool on your Mac, under your own account. Your plugins, skills and MCP servers work here too, along with each agent’s own approval modes. You can check your usage for each one at any time.

The app is available in English and Simplified Chinese.

## Getting started

You need an Apple silicon Mac with macOS 27 or later, Node.js 22.12 or later, and at least one supported agent, installed and signed in: [Codex](https://openai.com/codex/) or [Claude Code](https://claude.com/product/claude-code). You can start with one and add more later.

To check for Node.js, run `node -v` in Terminal. If it isn’t found or the version is older than 22.12, install the LTS version from [nodejs.org](https://nodejs.org/en/download), then open a new Terminal window.

```bash
git clone https://github.com/huiyingbing/Cord.git
cd Cord
npm install
npm run dev
```

To build a `.dmg` in `release/`, run `npm run package`. The build isn’t notarized.

## Privacy and permissions

**What stays on your Mac.** Conversations, notes, settings and a usage log. Cord has no server and collects no analytics. It doesn’t encrypt this data itself. You can export your data or clear the usage log in Settings › Data & privacy.

**What goes to your agents’ providers.** Your chats are sent to the providers of the agents you use (such as Codex and Claude Code). Each turn also includes your custom instructions and memory. In a work item it includes that Workspace’s notes; in the main conversation, Assistant looks up notes, work items and earlier conversations from any Workspace when it needs them. Anything an agent reads from your files is sent too. Cord may send a short request of its own to summarize progress or update a reminder. Everything goes through each agent’s official tool under your own account, so that provider’s privacy terms apply. Your name and photo in Cord aren’t sent.

**What agents can do.** Depending on the approval mode, an agent can edit and delete files, run commands and go online. Cord follows each agent’s own rules and adds no limits, so an agent may read files outside the Workspace folder. If you’re unsure, choose a mode that asks you first, and keep a backup of important files. Commands can keep running after an agent finishes its turn. They’re listed in the chat, where you can stop them, and quitting Cord ends them.

**Sign-in.** You sign in through each agent’s official tool. Cord never asks for your password or copies your credentials.

## Architecture

Cord is built with Electron, React, TypeScript and SQLite.

| Path | Purpose |
|---|---|
| `app/main`, `app/preload` | Electron main process and the typed bridge to the interface |
| `app/renderer` | React interface |
| `core` | Storage, run coordination, handoffs, reminders, search and backups |
| `engines` | One adapter per agent: Codex (`codex app-server`) and Claude Code (`claude -p`) |
| `contracts` | Types and Zod schemas shared by all of the above |

The interface is sandboxed with no Node access, and every call it makes is validated. Agents look things up in Cord and write back through a token-protected MCP server that listens only on `127.0.0.1`.

Tests sit next to the code they cover, with real-window tests in `e2e`. Run them all with `npm test`.

## Status

Cord is an early version built for personal use. Data formats may change between releases.

Found a bug or have an idea? See [Contributing](CONTRIBUTING.md).

## License

Cord is licensed under the [Apache License 2.0](LICENSE). The license doesn’t cover the Codex and Claude logos.

Cord is not affiliated with, endorsed by or sponsored by OpenAI, Anthropic or Atlassian. Codex, Claude, Jira and their logos are trademarks of their respective owners.
