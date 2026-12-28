# Contributing to Cord

Thanks for taking a look. Cord is an early project, so bug reports and ideas are the most useful help right now.

## Report a bug

[Open an issue](https://github.com/huiyingbing/Cord/issues/new) and include:

- your Cord version (Settings › About) and macOS version
- the agent you were using, Codex or Claude Code
- what you did, what you expected and what happened instead

Issues are public, so please remove personal details and private conversations from screenshots and logs.

## Suggest an idea

Open an issue and describe what you’re trying to get done. A real example helps more than a feature name.

## Change the code

Please open an issue before you start, so we can agree on the approach.

Pull requests aren’t merged directly. This repository is published from a separate development copy, so anything merged here would be overwritten by the next update. If your change is a good fit, it’ll be added to the development copy, included in the next release and credited to you in the release notes.

To run Cord locally, follow [Getting started](README.md#getting-started). Before you share a change:

- add or update a test when behavior changes
- run `npm test`, which checks types, translations and behavior, and opens the app briefly
- add any new interface text to both `en.json` and `zh.json` in `app/renderer/src/i18n`

Tests never contact Codex or Claude Code. They replay recordings kept in `engines/*/fixtures`, made from sessions in Chinese with account details removed. A further set of acceptance tests isn’t in this repository yet.

By contributing, you agree that your work is licensed under the [Apache License 2.0](LICENSE).
