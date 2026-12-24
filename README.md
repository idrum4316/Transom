# transom

A graphical git client that runs on your server and opens in your browser.
Start it in a repository on a headless machine and you get a commit graph,
diffs, staging and committing, branches, stashes and a command palette — the
things you would otherwise reach for a desktop client to do.

It is a single binary. The Go server shells out to the `git` already on the
machine, and the React frontend is compiled in.

## Build

Needs Go 1.25+ and Node 22+ to build; only `git` (2.23+) to run.

```sh
make build        # frontend, then ./transom with it embedded
make test         # Go and frontend tests
```

To build for another platform, use one of the cross-build targets. Each
scopes `GOOS`/`GOARCH` to the `go build` it runs, so the rest of the build
still runs natively:

```sh
make build                 # ./transom for this machine (./transom.exe on Windows)
make build-linux           # ./transom-linux-amd64
make build-linux-arm64     # ./transom-linux-arm64
make build-windows         # ./transom-windows-amd64.exe
make build-windows-arm64   # ./transom-windows-arm64.exe
make build-all             # all four of them
```

Note that `GOOS=linux GOARCH=arm64 make build` does not work: the exported
`GOARCH` reaches the `types` prerequisite too, whose test binary then
cannot run on this machine.

## Run

```sh
cd ~/src/my-project
transom
```

```
transom v0.1.0
  repository  /home/you/src/my-project
  listening   http://127.0.0.1:7420/?token=3f9c…
  from afar   ssh -L 7420:127.0.0.1:7420 <this-host>, then open the URL above
```

transom listens on localhost only. From your own machine, forward the port over
SSH and open the printed URL. The token in it is exchanged for a cookie on the
first visit, so bookmark the plain `http://localhost:7420/` afterwards.

You can also name repositories to open, and any repository you open is
remembered for next time:

```sh
transom ~/src/api ~/src/web
```

More repositories can be opened from the repository menu in the top left,
which completes directory names on the server as you type.

### Flags

| Flag | Default | |
| --- | --- | --- |
| `-addr` | `127.0.0.1:7420` | Address to listen on. |
| `-token` | saved token | Require this access token instead of the saved one. |
| `-print-token` | | Print the access token and exit. |
| `-no-auth` | off | Do not require a token. |
| `-allow-host` | | With `-no-auth`: extra host names to accept. |
| `-state-dir` | user config dir | Where the token and repository list are kept. |

### Access and safety

Anyone who can use transom can run git as you: push, reset, discard changes.
So by default every request needs the access token. It is generated on first
run and stored, readable only by you, in `~/.config/transom/state.json`.

To reach transom without a tunnel, listen on another interface
(`-addr 0.0.0.0:7420`). Traffic is plain HTTP, so do this only on a network
you trust, or put a TLS-terminating proxy in front.

`-no-auth` drops the token. It is meant for a machine only you can log in to;
requests whose `Host` is not localhost or an IP address are then refused, to
keep web pages from reaching the API through DNS rebinding.

In both modes, writes are accepted only from transom's own pages.

## What it does

- **History** — commit graph with one colour per branch, carried through the
  sidebar, ref labels and diff view. Follow all branches, local branches or
  the current branch, hide or add single branches and tags with the eye
  beside them in the sidebar, search by message,
  author, hash or file path, and page through long histories. Repositories
  with more than 50 branches start out on local branches; the choice is
  remembered per repository. When the graph is still too wide, the lanes
  that do not fit share its last column, drawn in grey.
- **Commit details** — message, author, parents, changed files with line
  counts. Cherry-pick, revert, branch, tag, check out or reset from a commit.
- **Compare** — any two branches, tags or commits: the commits only one of them
  has and the files that differ, either since they diverged (as a pull request
  shows it) or directly. Pick the two on the Compare screen, or right-click a
  branch, tag or commit. In the history, Ctrl-click (⌘-click) a second commit
  to compare it with the selected one, or Shift-click (or Shift with the arrow
  keys) to see what a range of commits changed together.
- **Diffs** — side by side or unified, with syntax highlighting, whitespace
  changes hidden on request and the rest of the file one click away.
- **Working copy** — stage, unstage and discard files, review each change,
  commit or amend. Stage, unstage or discard a single hunk with the buttons in
  its header, or single lines: click their line numbers (shift-click or drag
  for a range), then use the hunk's button. Merges, rebases and cherry-picks
  that stop on conflicts can be continued or aborted.
- **Branches, tags, stashes, remotes** — in the sidebar; right-click for
  actions, double-click a branch to check it out. Local branches that share a
  prefix, such as `feature/`, fold into a group. Add a remote with the plus
  beside the Remotes heading; right-click one to fetch, edit or remove it.
- **Command palette** — `Ctrl K` / `⌘K`. Type to find branches, commands and
  commits; start with `>`, `@` or `#` to narrow to one kind.
- **Themes** — gray, dark and light, from the palette.

The view keeps itself current, so commits and edits made in a terminal show
up within a couple of seconds without reloading.

Not there yet: interactive rebase, submodule management, and pull requests (the
mockups show a tab for them; that needs a forge integration and is left out).

## Developing

```sh
make dev            # API on :7420, Vite with hot reload on http://localhost:5173
make dev REPO=~/src/some-repo
make demo           # sample repository in /tmp/transom-demo
```

```
main.go                 flags, startup
internal/git/           git command wrappers and output parsers
internal/server/        JSON API, authentication, embedded asset serving
web/                    React + TypeScript frontend (Vite, Tailwind, TanStack Query)
web/src/lib/graph.ts    commit graph layout
web/embed.go            embeds web/dist into the binary
scripts/demo-repo.sh    builds the sample repository
```

The API is small and lives under `/api`: `status`, `refs`, `log`,
`commits/{rev}`, `compare`, `diff`, `submodules`, and one `POST /api/repos/{repo}/{action}`
per operation. `internal/server/server.go` lists them all. `log` follows the
refs its `scope` (`all`, `local`, `current`, or `auto` to pick by size), `hide`
and `show` parameters name, and `commits/{rev}/in-graph` takes the same ones to
say whether a commit is in that history. `compare` takes `from`, `to` and a
`mode` (`merge-base`, `direct` or `range`); the `base` it answers with, given
to `diff` along with `commit`, gets each file's diff. Fetch, pull and push
answer `202 Accepted` with a job straight away instead of waiting for git;
`GET …/jobs/{id}` reports its progress and result, and `DELETE …/jobs/{id}`
cancels it (see `internal/server/jobs.go`).

`GET …/events` is a stream of server-sent events, one each time a
repository's `refsHash` or `worktreeHash` (both also in `status`) moves. One
watcher per repository runs `git status` every couple of seconds while any tab
follows it, however many do; the client reloads only what a changed hash
covers, and falls back to polling while the stream is down (see
`internal/server/feed.go` and `web/src/feed.ts`). Each visible tab holds one
stream open. Over plain HTTP/1.1 browsers allow only about six connections
per host, so tabs close their stream while hidden; with six or more visible
windows on one server, further requests queue behind the streams.
