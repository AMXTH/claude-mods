# claude-mods

My Claude mods, kept here so they never have to be rebuilt.

| Mod | What it does |
| --- | --- |
| [ideas](ideas/) | A pane listing open ideas from Idea Deck (AMXTH/ideas), most pressing first, with Review / Discuss / Build / Archive |

## Install

At a Claude Code terminal prompt:

```
/plugin install ideas --marketplace AMXTH/claude-mods
```

From a shell: `claude plugin install ideas --marketplace AMXTH/claude-mods`

In the desktop app: + next to the prompt box → Plugins → Add marketplace `AMXTH/claude-mods` → Add plugin.

The repo is private, so the machine needs a GitHub credential (`gh auth login`, then `gh auth setup-git`).

In a cloud session, ask Claude to copy `ideas/` into the session's mods folder.
