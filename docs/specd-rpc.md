# `specd` JSON-RPC transport

`specd` keeps one `WorkflowWorkspace` open for a repository and serves it over a
local IPC endpoint. It uses a Unix-domain socket on macOS/Linux and a Windows
named pipe on Windows. It does not use stdio, TCP, SQLite, or worker threads.

Build the repository, then start the standalone daemon:

```sh
nub run build
node dist/specd-main.js /path/to/repository
```

The process prints one JSON `ready` record with its endpoint after indexing. The
daemon watches repository files and also accepts explicit client notifications.
The TypeScript API is `SpecdClient.connect(root)` from `src/specd-client.ts`.
Pass `--no-watch` before the root when an embedding client owns file notifications.

## Framing and negotiation

Each JSON-RPC 2.0 message is one UTF-8 JSON object or batch array terminated by LF. CRLF is
accepted. Frames may arrive split across socket reads or several frames may
share one read. The 16 MiB frame cap includes the LF terminator; CRLF counts
both bytes. An oversized frame closes the connection. An unterminated final
frame is a parse error. Responses echo the
request `id`, including explicit `null`; a request with no `id` is a
notification and receives no response.

Batch arrays are processed in order and return one response array containing
only requests that had an `id`. Invalid elements receive an `-32600` response
with `id: null`. An empty batch receives one `-32600` response object, and a
batch containing only notifications produces no response frame. Batches are
limited to 1024 elements. To keep per-request oversized-result fallbacks within
the frame cap, the sum of JSON-serialized response IDs is limited to the frame
size minus 256 bytes per batch element; an over-budget batch receives one
`-32600` response with a null ID.

For a single request, a JSON-serialized ID may use at most 16 MiB minus 256
bytes. A larger ID is rejected before method dispatch with one `-32600`
response whose ID is null. This reserve keeps bounded error responses within
the frame cap; oversized method errors or results are replaced with a concise
`-32603` response that echoes an ID within the limit. Finite numeric IDs are
measured after JSON serialization, so their compact wire form remains small.

Every request carries the `protocolVersion` extension with value `1`. Each
connection first calls `initialize` with `{ "protocolVersion": 1 }`. The server
rejects a missing or unsupported version with JSON-RPC error `-32002`. Successful
responses include the negotiated protocol version and a `workspaceVersion`
extension; `result` is `{ "workspaceVersion": n, "data": ... }`. The client
exposes the most recently received workspace version as
`SpecdClient.workspaceVersion`.

`initialize.data.methods` and `initialize.data.notifications` advertise the
capabilities on that connection. A matching protocol number is not sufficient
when an older v1 daemon lacks editor RPCs: the VS Code adapter rejects that
connection before sending editor notifications or requests. It leaves the
running daemon untouched, warns the user to close or upgrade it, and retries
on a later editor request. The adapter does not shut down a daemon it did not
start.

## Methods

| Method       | Parameters                                                      | Result                                                                                                                                                                                    |
| ------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`      | none                                                            | Reconciles source contents and `workflow/spec.index` from disk, then returns current check diagnostics.                                                                                            |
| `references` | optional `sourcePath`, `target`                                 | Matching references from the current workspace snapshot.                                                                                                                                  |
| `graph`      | none                                                            | The current workflow nodes and edges.                                                                                                                                                     |
| `definition` | `{ "path": "...", "position": { "line": 0, "character": 0 } }`  | The declaration range resolved at a zero-based UTF-16 cursor position, or `null` when no definition resolves.                                                                             |
| `status`     | `{ "target": "@task.Epic.T1" }` or `{ "target": "@epic.Epic" }` | Tagged task readiness/status or Epic status/progress from the same checked snapshot.                                                                                                      |
| `health`     | none                                                            | Daemon readiness, root, protocol version, whether filesystem watching is active, workspace counts/version, and process memory. This is operational health, separate from domain `status`. |
| `shutdown`   | none                                                            | Acknowledges shutdown, drains active requests up to the configured deadline, then closes the daemon.                                                                                      |

`shutdown` is for a daemon owner. Other clients should close only their own
connection. The VS Code adapter sends shutdown only over its existing
connection after the health response matches the PID of the child process it
owns; it closes the client without reconnecting when that child has exited or
the endpoint now belongs to a different process.

Clients may send the notifications `files/created`, `files/changed`, and
`files/deleted`, each with `{ "paths": ["root/relative.posix.path"] }`. Paths
are root-relative POSIX paths; the daemon rereads them from disk. Notifications
and subsequent requests are serialized per connection, so a later read observes
earlier file notifications. The client API has matching
`notifyFilesCreated`, `notifyFilesChanged`, and `notifyFilesDeleted` methods.

The CLI reuses an already-running `specd` for `workflow check`, and only
when initialization and health confirm the expected protocol, canonical root,
and active filesystem watching. It does not start the daemon. A daemon started
with `--no-watch` is for clients that own file notifications; CLI checks fall
back to the full one-shot check when that daemon is present.

Single CLI `query list`, `query show`, `query next`, and equivalent single stdin
requests use the optional `query/execute` capability. Its parameters are one
version-1 `WorkflowQueryRequest` with the daemon's canonical root. Its result is
the existing version-1 workflow result envelope, with the usual workspace
version attached by the RPC transport. Older daemons without this advertised
capability, incompatible connections, and failed requests use the one-shot
application service. The CLI does not start or stop a daemon for these reads.

Query projection reconciles source bytes and `workflow/spec.index` exactly once inside
the workspace's serialized barrier, capturing one immutable checked handle and
its matching version. That handle includes incremental semantic diagnostics,
so invalidating updates cannot be admitted using a stale success result.
Queries require no watcher because the reconciliation is mandatory. The same
query projection and CLI renderers preserve filters, ordering, readiness,
trees, progress, diagnostics, and errors. `query.batch` daemon reuse is deferred;
batch requests retain their existing one-shot, one-snapshot behavior.

Each `check` request reconciles the source inventory and source file contents
from disk before returning. Unchanged source files are compared by content and
are not reparsed; `workflow/spec.index` is reread explicitly because it is not a source
candidate. This barrier keeps checks current even when a filesystem event has
not reached the watcher yet.

Standard JSON-RPC errors are used for parse errors (`-32700`), invalid requests
(`-32600`), unknown methods (`-32601`), invalid parameters (`-32602`), and
internal failures (`-32603`). Daemon-specific errors use `-32000` for lifecycle
state, `-32001` for an already-owned endpoint, `-32002` for protocol version
mismatch, and `-32004` for an unresolved status target.

## Endpoint ownership and platform notes

The endpoint key hashes the canonical `realpath` of the repository, so symlink
aliases share one daemon. Unix sockets live in a private mode-0700 per-user
directory under the system temporary directory, with a conservative 103-byte
path limit. Every Unix starter, including packaged extension children, holds the
same per-endpoint loopback TCP reservation from before stale-socket cleanup
through daemon shutdown. The reservation binds exclusively to `127.0.0.1` on a
deterministic port in 49152–65535, scanning up to 256 candidates. The SHA-256
reservation key combines the current OS user identity with the canonical
repository root. An occupied reservation reports its key so a starter can
distinguish its own daemon from another endpoint using the same port; an
unidentified listener fails closed. The operating system releases the
reservation if its process exits, so recovery does not depend on deleting a
stale lock file or socket pathname. This is local coordination, not an
authentication boundary. Startup removes only a same-user socket whose inode
remains unchanged across the liveness probe. Shutdown likewise removes only the
socket inode created by that server.

Windows uses flat, root-hashed named-pipe paths for both the RPC endpoint and a
separate lifetime startup reservation. The reservation prevents two daemon
starts for the same root from racing; pipe names provide endpoint uniqueness,
not an authentication guarantee, and this slice does not claim a Windows ACL
policy. The Unix reservation uses only Node's TCP server and is verified on
macOS in this implementation; Linux and Windows runtime behavior still need
verification.
