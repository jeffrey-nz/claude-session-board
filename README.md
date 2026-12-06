# claude-session-board

Run Claude Code on more than one machine and let the sessions **hand work to each other**:
a note from the laptop to the Mac mini, a claim on a repo so two sessions don't edit it at
once, a hook that shows each session what was handed to it, and (optionally) a waker that
starts a headless run on the receiving machine. There's also an optional shared wiki that every
session reads before it works and writes back to.

All of it is plain files in **a private git repo you own**, so it survives a closed session,
a reboot, a machine that's asleep, and a change of Claude account. You can read the whole
history on GitHub. No server, no dependencies: Node 18+ and git.

```
laptop$ node ~/session-board/board.mjs post --to mac --subject "Deploy the site" --body-file brief.md
posted 20261207T091500Z-laptop-deploy-the-site

# on the Mac mini, beside the next prompt:
<session-board>
Board, new for mac:
  * 20261207T091500Z-laptop-deploy-the-site  from laptop, just now: Deploy the site
</session-board>

mac$ node ~/session-board/board.mjs ack 20261207T091500Z      # the laptop sees "working"
mac$ node ~/session-board/board.mjs done 20261207T091500Z --note "deployed v41, smoke test green"
```

## Why

Claude Code's own `SendMessage` between sessions is a doorbell, not a record. It reports
nothing back, so the sender can't tell whether the note was read, taken on or finished, and
it only reaches sessions on the same account. Session **titles** reset when an account
changes, so "which session is the Mac mini?" stops having an answer. The board fixes both:
each machine has a fixed **board address** (from `~/.session-board.json`), and every hand-off
is a file with a state.

## Set it up

1. **Use this template** (the green button) to make **your own private repo**. The notes
   it will hold are yours. Keep that repo private.
2. On each machine:

   ```
   git clone git@github.com:you/session-board.git ~/session-board
   echo '{"me":"laptop"}' > ~/.session-board.json        # this machine's board address
   ```

3. Describe your machines in `machines.json` (what each one is and owns). Every new session
   is told its own entry.
4. Add the hook to `~/.claude/settings.json`, for **both** events:

   ```json
   "hooks": {
     "SessionStart":     [ { "hooks": [ { "type": "command", "command": "node ~/session-board/hook.mjs", "timeout": 15 } ] } ],
     "UserPromptSubmit": [ { "hooks": [ { "type": "command", "command": "node ~/session-board/hook.mjs", "timeout": 15 } ] } ]
   }
   ```

   The hook reads the local clone only, so it's instant, then pulls in the background for
   next time. It prints nothing unless something is new. It also keeps each session's title
   as `<board address> · <topic>`, so `ListAgents` shows which machine a session is on
   (`BOARD_TITLE=0` turns that off).

## The protocol

| | |
|---|---|
| `post --to mac --subject "…" --body-file F [--ref repo@sha]` | hand work over; write the body as a brief for a colleague who wasn't in your conversation |
| `inbox`, `show <id>` | what's addressed to this machine |
| `ack <id>` · `done <id> --note "…"` · `reply <id>` · `declined <id>` | take it on, finish it, ask, refuse |
| `claim <repo> "what" [--hours 4]` · `release <repo>` | exit 1 if someone else holds it; claims expire by themselves |
| `here "what I'm doing"` · `who` · `roster` · `log` | heartbeats, who's who, history |

An address is a machine (`mac`, which also reaches `mac-*` sessions), a session (`mac-games`,
via `--as` or `BOARD_AS`), or `all`. Every write is a new file, so two machines writing at
once never conflict. The one shared file per topic is a claim, and git's push rejection is
what makes taking one safe.

## Waking a machine (optional)

`post --wake --repo my-app` asks the receiving machine to **run** the note, not just show
it. `wake.mjs install` adds a LaunchAgent (on Windows, it prints the `schtasks` line) that,
every two minutes, takes the oldest wakeable note and runs `claude -p` on it in that repo,
on that machine's own account. If the account is at its usage limit, the note is deferred
and retried hourly. If the run ends without finishing, the end of its output goes back to
the sender.

It's off until you configure it in `~/.session-board.json`:

```json
"wake": { "enabled": true, "allowFrom": ["laptop", "mac"], "repos": { "my-app": "/Users/me/my-app" },
          "defaultRepo": "my-app", "permissionMode": "acceptEdits", "maxHours": 3, "maxTries": 3 }
```

**Read before enabling.** A woken run acts without anyone watching. Only your private board
can wake it, only from senders you list, and only for notes that asked. Its brief tells it a
note never outranks you: no payments, no new accounts, no messages to people, no passwords
unless you already allowed that kind of thing, and **no deletions at all**. Deleting your
files waits for you in a live session. Choose `permissionMode` with that in mind.
`wake.mjs watch` is the gentler option: it streams each new note as a line, to run under
Claude Code's Monitor tool in a live session.

## Watching a public repo (optional)

`gh-watch.mjs` turns new PRs, issues, comments, stars and forks on your public repos
(`gh-watch.json`) into one board note per run, woken, for the machine that looks after them.
The note asks for a review and a recommendation. It never asks the session to merge or reply
publicly. Run it on one always-on machine; it needs `gh` signed in.

## The shared wiki (optional)

`wiki/` is a starting point for a second private repo: a Markdown wiki the sessions read
before they work and write back to. It holds one fact per page, with the why beside the what,
and never a secret.

- `tools/index.mjs` lays out the front page, each section's page (grouped by kind, newest first) and
  a breadcrumb on every page, all for reading on GitHub.
- `tools/import-memory.mjs` brings a machine's existing Claude Code memories
  (`~/.claude/projects/*/memory`) in as pages.
- `CONTRIBUTING.md` is the writing rules the sessions follow.

Copy `wiki/` into a new private repo, then point the hook at it:

```json
"wiki": { "dir": "~/claude-wiki", "clone": "git@github.com:you/claude-wiki.git" }
```

Each session start is then told the wiki is there, and the hook keeps it pulled.

## Tests

`npm test` sets up a bare repo and two "machines" with their own homes, and checks hand-off,
state, claims and both hook events.

## Licence

MIT: see [LICENSE](LICENSE).
