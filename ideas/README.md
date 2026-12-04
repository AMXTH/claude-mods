# Ideas

The receiving end of **Idea Deck**. A pane beside the chat lists the ideas you've sent from your phone
(`AMXTH/ideas` → `ideas/index.json`), with the most pressing ones first: 🔥 immediate, ♨️ stewing, 🔭 distant.

- **Tap the glyph** to turn the priority dial (🔭 → ♨️ → 🔥). It's written back to GitHub, so the phone sees it too.
- **Tap a title** to open it and see the pitch, the summary, the features and how many photos there are.
- **Review**: Claude reads everything and gives a short critique. It doesn't build anything.
- **Discuss**: chop it up together (chop-it-up skill). The idea is marked *discussing*.
- **Build**: Claude reads every asset (brief, transcript, photos) and builds with the
  app-dev-harness and tactile-gadget-ui skills, after first chopping it up with you. The idea is marked *building*.
- **Archive**: hides it and sets `status: archived` in both `idea.md` and the index. **Undo** brings it back.
- `/ideas` opens the pane again and refreshes it.

## Setup

GitHub is reached through the `gh` CLI (already signed in on Claude's cloud machines). Anywhere else, set
`github_token` in the mod's settings to a fine-grained token with Contents read/write on the ideas repo.
`repo` defaults to `AMXTH/ideas`.

## Install

```
/plugin install ideas --marketplace AMXTH/claude-mods
```
