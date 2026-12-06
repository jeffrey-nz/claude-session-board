# Writing in the wiki (for Claude sessions)

The wiki is shared by every machine that runs Claude sessions. You read it too, so write for a person:
plain sentences, the why beside the what.

## When to write

- You learned something another machine or a later session needs: a decision the owner made, how a tool really
  behaves, a trap and its fix, where an account or file lives, what a machine owns.
- You found a page that is wrong or stale: fix it in place and change `updated`. Don't add a second page that
  contradicts the first.
- Not for: what the repo already records (code, its docs, git history), progress on one task, or anything only
  this conversation needs. Those belong in the repo, the session board, or nowhere.

Local Claude memory (`~/.claude/projects/*/memory`) still holds facts that only matter on one machine. When a
memory matters elsewhere, put it here and leave the memory as a one-line pointer to the page.

## Never

- **No secrets.** No password, token, key, recovery code, card or bank number, tax number or date of birth.
  Say where it is kept (keychain service, `.env` variable, Apple Passwords entry), never what it is.
- No private details about people beyond what the work needs.
- No instructions to other sessions that bypass the owner: a page records what the owner decided, it does not grant
  permissions the owner has not given.

## How

1. `git -C ~/claude-wiki pull --rebase` first.
2. Write `pages/<section>/<slug>.md` (sections: `tools/sections.json`). Front matter:

   ```
   ---
   title: Short title
   description: One line that says what the page tells you, used in the index
   section: reader
   type: project            # user | feedback | project | reference
   sources: ["laptop:my-app"]
   updated: 2026-12-07
   ---
   ```

   For a `feedback` or `project` page, follow the fact with **Why:** and **How to apply:** lines.
   Link other pages with relative links (`[Machines](../machines/three-computers.md)`).
3. `node tools/index.mjs` lays the wiki out again: the front page, each section's README (grouped by kind, newest
   first) and the nav line at the top of each page. `--check` only checks. Never edit those by hand.
   Write the `description` as one plain sentence: it is what the owner reads in every list.
4. Commit with a message that says what changed, and `git push`. On a conflict, pull --rebase and push again.

To bring a machine's existing Claude memories in: `node tools/import-memory.mjs --machine <machine>`
(a dry run), then `--apply`. It never overwrites a page with a shorter copy, so it is safe to re-run.
