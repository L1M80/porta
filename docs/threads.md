# Shared threads

A shared thread is one conversation with several participants: you, and any of
the agents on your machine. All messages are in one place, with the name of who
wrote them. You can open the thread on every device, and closing the browser does
not stop an agent.

- [What you need](#what-you-need)
- [Talk to one agent](#talk-to-one-agent)
- [Invite another agent](#invite-another-agent)
- [Choose who answers](#choose-who-answers)
- [Let agents answer each other](#let-agents-answer-each-other)
- [Attach pictures](#attach-pictures)
- [Permissions](#permissions)
- [When something stops](#when-something-stops)
- [Where Porta keeps threads](#where-porta-keeps-threads)

## What you need

Porta can use these agents on its own machine:

| Agent       | What has to be there                          |
| ----------- | --------------------------------------------- |
| Antigravity | Antigravity has to be running.                |
| Codex       | The `codex` command. Run it once to sign in.  |
| Claude Code | The `claude` command. Run it once to sign in. |

At first, Porta offers only Antigravity. To use the others, name all the agents that
you want in `.env`, and restart Porta:

```bash
PORTA_AGENTS=antigravity,codex,claude-code
```

Whoever can open your Porta can then use these agents as well. Porta starts `codex`
and `claude` under your account, so they use your sign-in and your plan.

If an agent cannot be used, **Settings → Machines** says why. Only a missing
sign-in of Claude Code first shows when you write to it. If Porta does not find a
command, set `PORTA_CODEX_COMMAND` or `PORTA_CLAUDE_COMMAND` to its full path.

## Talk to one agent

Start a new chat, choose the agent and the project folder, and write. As long as
there is only one agent, it gets exactly what you write.

The sidebar also lists the sessions that you have had with Codex and Claude Code
in a terminal or an editor. Open one to go on with it in Porta. What you do in the
other client later shows up in the thread as well. The search also finds older
sessions, by title, project and text.

Two clients cannot write to one session at the same time. If the session is in use
in the other one, Porta sends nothing and offers **Continue in a copy**. A window
of Claude Code that was already open does not show what happens in Porta until you
resume the session there.

A chat with Antigravity becomes a shared thread when you choose **Invite** at the
top of the chat. Plan mode is only available in the chat itself. To get back to
it, open the list of participants at the top of the thread and choose **Open its
own chat**.

## Invite another agent

Choose **Invite** at the top of a thread. You decide:

- **Earlier messages to share**: none, all, or the ones you tick. An agent never
  sees an earlier message that you did not share with it. You can share more of
  them later with the **Share with …** button on each message.
- **Session**: a new one, or one that the agent already has. What such a session
  contains so far does not appear in the thread. An agent that has left the thread
  comes back under its old name when you choose the session it had there. A new
  session starts in any Antigravity that runs. The setting **Language Server Target**
  does not change that.
- **Folder**: where the agent works.
- **Access**: what it may do without asking you. See [Permissions](#permissions).
- **Model**: its name as the agent itself writes it. Leave it empty to use the
  agent's default.

From then on, each agent reads every new message in the thread, no matter who
wrote it, the next time it is asked something. What you write to an agent in its own
client, such as a terminal, an editor or Antigravity itself, is an exception: the
others read that, and the answer to it, only after you choose **Share with …** on
these messages.

## Choose who answers

With more than one agent, you choose below the message field who answers. You can
also mention an agent, such as `@codex`, or reply to one of its messages. Right
after an invitation, Porta suggests the new agent.

If you choose nobody, your message stays in the thread as a note. The agents read
it before their next answer.

## Let agents answer each other

At first, agents answer only when you ask them. Choose **Let them discuss** to
change that in a thread. There are two ways:

- **They answer when another agent speaks to them.** An agent does that by
  mentioning or quoting the other one. The discussion ends at the limit you set.
- **They also join in by themselves.** Each agent reads what is new, and says
  something when it can add to it. Otherwise it stays silent, and the thread shows
  at most what it did, such as a command. This goes on until you stop it. An agent
  that stays silent uses some of its quota as well, because it has to read along.

You also set the limits:

- **Turns**: how many answers the agents may give without you, from 1 to 50.
- **Token budget**: no further turn starts after this many tokens. This is
  optional. Antigravity does not report its tokens, so Porta only guesses them
  from the length of question and answer. Rely on the limit of turns there.

When agents join in by themselves, both count again from each of your messages.

One agent answers at a time. You can pause, resume or stop the discussion, and you
can write at any time. If you stop an agent while it works, the discussion pauses
as well. It also pauses when an agent fails to answer another one. When agents join
in by themselves, the others go on without it until you write again. If you remove
all agents but one, the discussion ends.

## Attach pictures

A message can have up to five pictures: PNG, JPEG, GIF, WebP or SVG. Porta makes
large ones smaller, and turns an SVG into pixels, because agents cannot read it.
Together, the pictures of a message can have 2.5 MB. A GIF stays as it is, so it
can have 1 MB at most.

An agent gets the pictures of all messages that it reads. If they are more than
20, or more than 2.5 MB together, those of the message it answers come first, and
then the newest. Its answer says how many were left out.

When a session, or a chat with Antigravity, becomes a thread, Porta copies its
pictures too. If it has many, only the newest fit. The other messages say that a
picture is missing.

## Permissions

Each agent in a thread has one of two access levels:

- **Ask before changing anything**: the agent can read files and run commands that
  only read. It asks you for the rest.
- **Edit project files without asking**: it can also change files in its folder.
  Codex can then write to the system's folder for temporary files as well.

Porta has no level that allows everything. What you have allowed or forbidden in
the settings of an agent itself stays that way.

Antigravity has no such levels. Its own settings decide when it asks you.

An agent loads the instructions and settings that it finds in the project folder.
Porta does not ask whether you trust a folder, so choose only folders that you
trust.

Whoever can open your Porta can use your agents. Protect it as soon as other
devices can reach it, with an [access token](../README.md#lan-access) or with
[Cloudflare Access](../README.md#remote-access-with-cloudflare).

A request appears on all your devices, apart from the messages. Only you can
answer it. Nothing that an agent writes counts as permission. When Codex or Claude
Code answers another agent, or joins in by itself, it always has the level **Ask
before changing anything**, whatever you have chosen.

An agent should not go on where you cannot see or stop it. Claude Code therefore
works without some of its tools in Porta: background commands, reminders, separate
copies of your project, and messages to its other sessions. What Codex leaves
running, such as a development server, ends together with its answer.

A picture from another website appears as a link. Otherwise a message could make
your browser send something to that website.

## When something stops

- **You close the browser.** The agents go on.
- **Your message does not reach Porta.** It stays in this browser, also after you
  close the page. You can send it again, edit it or discard it. If the browser has
  no room for its pictures, you have to attach them again after you close the page.
- **An agent does not confirm that it stopped.** Porta says so. The agent may still
  be working, so look at what it did before you ask again.
- **An agent drops out.** Porta says so, and the others can go on. A discussion
  pauses until you resume it, unless the agents join in by themselves. Look at what
  the agent did before you ask it again. When it is back and you open the thread,
  Porta asks how its turn ended and adds the answer.
- **Porta restarts.** All threads are still there. Porta looks up every turn that
  was running in the agent's own session, and adds the answer or says that there
  is none. If the agent cannot be asked yet, Porta says so and asks it later. A
  discussion that was going on stays paused until you resume it.

Porta never sends a message to an agent a second time by itself. Choose **Ask
again** if you want that.

## Where Porta keeps threads

Threads and their pictures are in `~/.porta` on the machine that runs the server.
Only your user account can read them. To use another folder, set `PORTA_DATA_DIR` to
its full path. Only one Porta server can use a folder at a time.

If Porta cannot read a thread, the list shows it as **Unreadable thread**. Porta does
not change or delete such a thread. Open it to see which file you can repair, or
which folder you can move away.

The agents keep their own sessions, and deleting a thread does not delete those.
