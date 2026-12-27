# Architecture

For contributors. How shared threads work for a user is described in
[Shared threads](threads.md).

```mermaid
flowchart LR
  Web["Web app"] <-- "REST, WebSocket" --> Routes

  subgraph Server ["Porta Server (packages/proxy)"]
    Routes --> Hub --> Directory["Environments"]
    Hub --> Push
    Directory --> Local["Adapters"]
  end

  subgraph Host ["Another machine"]
    Remote["Adapters"]
  end

  Remote -- "authenticated WebSocket" --> Directory
  Local --> Agents["Antigravity, Codex, Claude Code"]
  Remote --> More["Agents there"]
  Push -- "encrypted" --> Services["Push services of the browsers"]
```

These are parts of one program, not services. `src/index.ts` starts either the
server or, on another machine, only the adapters.

| Part         | In `packages/proxy/src`       | Does                                                                                |
| ------------ | ----------------------------- | ----------------------------------------------------------------------------------- |
| Contract     | `contract/`                   | The types that all other parts and the web app share. Types only, with a version.   |
| Adapters     | `adapters/<agent>/`           | Find and operate the sessions of one kind of agent. Translate its events.           |
| Environments | `environments/`               | Make agents on other machines look like local ones.                                 |
| Hub          | `hub/`                        | Owns the threads: order, participants, who gets to read what, and whose turn it is. |
| Routes       | `routes/`, `thread-socket.ts` | Deliver threads to clients and take requests from them.                             |
| Push         | `push/`                       | Sends a notification to every browser that does not show the news already.          |

`ws.ts` and `routes/conversations.ts` serve a chat with Antigravity alone. They use
the Antigravity adapter's translation, but not the hub. Notifications about such a chat
come from `push/chat-follower.ts`. It follows a chat after each message and answer that
Porta passes on. Chats that are at work already, it finds when the server starts and
when the first browser subscribes. It stops once the agent rests, and nothing waits for
the user or goes on in the background.

## Rules

- **An adapter knows nothing about threads**, and the hub knows nothing about any
  particular agent. If the hub needs to know what an agent can do, that is a
  capability.
- **Provider formats stay inside an adapter.** The web app renders only items of the
  contract.
- **The hub is the only writer.** Every change is a numbered event. It is on disk
  before a client hears about it, so a client that reconnects asks for everything
  after the last number it has.
- **Events that belong together are one line** in the thread's `events.jsonl`, so a
  crash keeps all of them or none. Porta never rewrites a file that it cannot read.
- **Porta sends a prompt once.** After a lost connection or a restart, an adapter
  looks up how the turn ended (`recoverRun`). What an agent may already have
  received is not sent to it again. Only the user can ask again.
- **A message names its readers** (`audience`). An agent gets no message that does
  not name it.
- **An agent may be offered a turn that nobody asked for** (`Run.optional`). When it
  has nothing to add, it answers `[pass]`, and the thread gets no message. When
  several agents could have one, each first gets a turn in which it only says how much
  it wants to speak (`Run.bid`). Who goes first is worked out from these turns, and
  not stored.
- **A thread stores a picture once**, under a name made from its content. Messages
  hold only this name. `hub/images.ts` decides which pictures go along with a prompt.
- **An adapter never guesses.** If it cannot tell whether a message arrived or how a
  turn ended, the run is `interrupted`, not `failed`. After `connection_lost`, the hub
  asks again as soon as it can read the agent's session.
- **An approval is not a message.** It has its own endpoint, which only the user's
  client calls. Text in a thread cannot answer one.
- **A turn that the user did not ask for runs with the access level `ask`**, whatever
  the user has chosen. While agents join in by themselves, a message of the user
  without recipients asks any of them (`Message.toAnybody`). Whoever answers it has
  the chosen level, unless another agent has said something since. An agent without
  the capability `accessLevels` decides by its own settings instead, and the web app
  says so. When another Codex window answers for Porta, the settings of that window
  apply, so Porta asks the user first.
- **A session has one original.** Porta never copies it to get around another client
  that has it open. The adapter lets that client answer, or reports `session_busy`,
  and the hub tries again. When two clients went on after the same message,
  `readSession` names the turns that the agent does not know (`beside`), and the hub
  hands them over with the next prompt.
- **A native session ID is only unique together with its machine and agent.** Use a
  `SessionRef`.
- **Porta stores nothing about a notification.** While one waits for another try, only
  the running server knows it. Each time, Porta looks up who wants it, who has the
  chat in front, and whether it is still news. The page itself answers whether
  somebody has it in front, because the connection of a sleeping phone still looks
  open.

`hub/addressing.ts` and `hub/listeners.ts` also run in the browser, because the web app
tells the user beforehand what the hub is going to do. So does `hub/run-outcome.ts`,
which says how a turn went. Keep Node out of them and of what they import.

## Contract version

The web app, the server and the other machines are updated at different times. They
compare `CONTRACT_VERSION` and refuse to work with a different one, instead of
misreading data. Raise it when an older reader would misunderstand a change. A new
optional field does not need a new version.

## Adding an agent

1. Implement `AgentAdapter` from `adapters/types.ts` in a new folder.
2. Write a fake of the agent's program that speaks its real protocol, and run
   `describeAdapterContract` from `testing/adapter-contract.ts` against it. This
   suite covers what every adapter must do, such as streaming, cancelling, approvals
   and recovery.
3. Add the adapter to `local-agents.ts`.

## Tests

A test must not reach the agents of the person who runs it. Antigravity may be running
on that computer, and Porta would find it. A test that starts the whole server
replaces `discovery.getInstances`, as `__tests__/server.test.ts` does.
