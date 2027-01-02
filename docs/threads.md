# Shared threads

A shared thread is one conversation with several participants: you, and any of
the agents on your machines. All messages are in one place, with the name of who
wrote them. You can open the thread on every device, and closing the browser does
not stop an agent.

- [What you need](#what-you-need)
- [Add a project folder](#add-a-project-folder)
- [Talk to one agent](#talk-to-one-agent)
- [Inspect activity](#inspect-activity)
- [Begin with several agents](#begin-with-several-agents)
- [Invite another agent](#invite-another-agent)
- [Choose who answers](#choose-who-answers)
- [Assign a Driver](#assign-a-driver)
- [Coordinate tasks](#coordinate-tasks)
- [Keep or hand off a result](#keep-or-hand-off-a-result)
- [Follow up while an agent works](#follow-up-while-an-agent-works)
- [Let agents answer each other](#let-agents-answer-each-other)
- [Work toward a goal](#work-toward-a-goal)
- [Attach pictures](#attach-pictures)
- [Permissions](#permissions)
- [When something stops](#when-something-stops)
- [Agents on other machines](#agents-on-other-machines)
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

## Add a project folder

Choose **Add project** in the sidebar. Browse the folders on the machine running
Porta, or enter a full path such as `~/work/my-app`. Choose **Add project** to
save the folder and open a new chat there. Codex and Claude Code do not need an
open workspace. Antigravity may need the folder open in a window.

The folder stays in the sidebar on all your devices, even with no chats. Use
**+** beside it to start another thread in that exact folder. **… → Remove
project** forgets the shortcut without deleting any files or chats.

To delete a thread, choose **… → Delete** beside it in the sidebar and
confirm. The agents keep their own sessions.

## Talk to one agent

Start a new chat, choose the agent and the project folder, and write. Choose the
model and effort in the message field. On a phone, change [permissions](#permissions)
at the top: use the lock in a new chat or **Participants and settings** in a
thread. On a computer the message field also has the permissions.
With one agent, ordinary messages go through as written.
When you stop and continue, Porta also asks it to check what it has already done.

Messages display TeX math inline with `$p(R,P)$` or `\(p(R,P)\)`, and on
its own line with `$$…$$` or `\[…\]`. Use backticks to show the notation
itself. Copying a message keeps the original text.

The sidebar also lists the sessions that you have had with Codex and Claude Code
in a terminal or an editor. Open one to go on with it in Porta. What you do in the
other client later shows up in the thread as well. The search also finds older
sessions, by title, project and text.

The session can stay open in the other client. Porta goes on with the same session
and never makes a copy:

- **Codex** answers in the window that has the session open, and Porta shows the
  answer. It can take ten seconds to begin. The settings of that window apply, and
  only there can you stop Codex or give it a permission. If you have stopped Codex
  in that window, your message waits until you go on there or close the window.
- **Claude Code** answers in Porta, as soon as it is done in the other window. That
  window does not show it until you resume the session there. If you write there
  before that, Claude does not know in that window what was said in Porta, and a
  later resume brings back only one of the two sides. In Porta, it knows both. For
  that, Porta adds the other side to your next message. In that message, and in
  every thread that has had more than one agent, Claude only sees the names of the
  files that you mention with `@`, and has to open them itself.

A chat with Antigravity becomes a shared thread when you choose **Invite** at the
top of the chat. Plan mode is only available in the chat itself. To get back to
it, open the list of participants at the top of the thread and choose **Open its
own chat**.

## Inspect activity

Select the step count under an answer or a live status to see that turn in
**Work → Activity**. Switch turns at the top. Commands, file changes, tool
calls and plans stay here. Questions, approvals, errors and stop controls
stay in the conversation.

The **Work** button opens and closes this panel independently of the thread
list. To resize either side panel, drag the edge next to the conversation or
focus it and use the left and right arrow keys. Porta remembers each width,
your selected Work tab across threads, and whether Work was open on a wide
screen. Double-click an edge or press Enter to restore its default. On a phone
the panels slide over the conversation instead.

## Begin with several agents

Choose **Invite** at the top of a new chat to add an agent before you write. You can
add as many as you like, each with its own folder, model, effort and permissions. All
of them answer your first message unless you address it to someone in particular.
An existing session keeps its earlier messages to itself, as with an invitation
below. If you reload the page, a draft keeps its recipients, but you must choose
elevated permissions again.

## Choose effort per agent

In **Participants and settings**, use **Effort** beside each participant's
model. You can also choose it when starting a thread or inviting an agent.
The choice applies to that participant's next turns, not a turn in progress.
Choose **Default** to remove the override. Switching models resets it.

The list comes from the selected model. If you continued a session and Porta
does not know its model, choose one first. Models with no adjustable levels
have no effort selector. Antigravity's thinking variants appear under one
model, with their original level shown next to **Default**. These settings
use native options, not instructions added to the conversation.

## Invite another agent

Choose **Invite**, pick an agent, and confirm **Invite**. The agent joins the
thread you are looking at. It starts a fresh session of its own and can read
earlier messages from this thread, including messages you have not scrolled
back to. Conversations imported from an agent's own client stay private.

Porta suggests the workspace used by the other agents on that machine. If
there is no matching workspace, choose one. You can also change the
[access level](#permissions), model and [effort](#choose-effort-per-agent)
before inviting the agent.

Open **Session and history** only if you want different defaults:

- **Session** lets the agent continue a conversation it already knows. That
  conversation is not copied into this thread. Choose a session under
  **From this thread** to bring back an agent that left.
- **Earlier messages to share** defaults to **This thread only**. You can
  share nothing, pick individual messages, or explicitly include private
  messages as well. You can share more later with **Share with …**.

From then on, each agent reads every new message in the thread, no matter who
wrote it, the next time it is asked something. What you write to an agent in its own
client, such as a terminal, an editor or Antigravity itself, is an exception: the
others read that, and the answer to it, only after you choose **Share with …** on
these messages.

## Choose who answers

With more than one agent, the message field says who answers, and you can choose
another one, or everyone. Type `@` to see the agents in the thread, even when
writing the first message. Keep typing a name or handle to narrow the list.
Tap a suggestion, or use ↑ and ↓ then Tab or Enter on a computer. This inserts
the handle without sending. Esc closes the list. You can mention several
agents, for example `@codex @claude`.

If you reply to a message, its author answers. Right after an invitation,
Porta suggests the new agent unless you have assigned a Driver.

If you choose **Nobody**, your message stays in the thread as a note. The agents read
it before their next answer. While agents
[join in by themselves](#let-agents-answer-each-other), there is **Whoever wants to**
instead. Porta remembers **Volunteers** or either **Everyone** option on this device for the
same thread and participants, even when discussion is off. **Whoever wants to**
is remembered only for open discussions. A Driver or an agent at work does
not replace your choice. Mentions and replies can still address just one
agent for one message.

- **Volunteers** asks available agents once for a confidence score. Every
  agent that bids above zero gets a turn, highest first. Ties follow recipient
  order. Each speaker reads the previous answers and can pass if the point
  has been covered. Voting ends as soon as everyone responds, or after
  60 seconds. A zero, missing or late bid means no turn in that round. Scores that
  arrive after the vote was stopped are marked **not counted**. If nobody
  volunteers, nobody answers. This works even with discussion off and does
  not start another round of bids. With [discussion](#let-agents-answer-each-other)
  enabled, a speaker can still ask a teammate by `@handle`. A later speaker
  reads the mention on their turn. Otherwise the named agent can answer
  after the round, without another vote.
- **Everyone** asks for an answer from each agent. This is also the usual
  order for the first message in a new group. Available agents bid together
  once, using the same confidence scores as in an open discussion. The highest
  score goes first. Ties follow recipient order. A low score never excludes
  anyone. After 15 seconds Porta stops waiting for a vote; a missing vote
  goes last. A follow-up to an agent at work does not wait for a vote.
- **Everyone (parallel)** starts independent answers without bids. Use it for
  separate opinions. Multiple explicit mentions also skip the vote.

With **Everyone**, the next agent can read the first speaker's public update or final answer.
If the speaker delegates to a subagent, needs approval or stays silent for
eight seconds, the next agent can start without waiting for a message.
The first agent keeps working. With **Volunteers**, the next agent always
waits for the previous turn to end. Drafts and tool details are not passed along.
Porta never requires a subagent. You can still [send a correction](#follow-up-while-an-agent-works)
to the agent at work.

## Assign a Driver

When you start with several agents, or in **Participants and settings**, choose
one **Driver** to do the work by default. The other agents become **Reviewers**.
Unless assigned as a task's Driver, they are asked not to make changes,
even if you ask one of them directly. If you choose **Auto** for a Reviewer,
it keeps automatic approval review. Otherwise
Porta uses the agent's restricted level where available. With Auto or an agent
that controls its own permissions, review only is an instruction, not a file
lock. The Driver still needs the [permissions](#permissions) for the job.

Speaking first does not change who can edit. After the first message, Porta
suggests the Driver unless you reply, mention someone or choose a recipient.
Choose **No Driver** for independent agents again. Change assignments between
turns. You do not have to start a discussion or set a goal to assign roles.

## Coordinate tasks

Open **Work → Tasks** to follow the team's work or add tasks yourself. A
parent groups subtasks; **Depends on** sets the order. Finish the children
before marking their parent done.

**New task** suggests the thread Driver when one is set. You can choose
another Driver and a separate Reviewer for each task. Picking the current
Reviewer as Driver swaps the two roles on that task only. Check the message
and send it to start work or request review. Tasks added by hand never
start agents automatically. An agent's plan can run automatically only
as part of a [goal in an active discussion](#work-toward-a-goal).
Each agent keeps its own model, effort and permission settings.

Porta reserves the task when the message is sent, including while it waits
in the queue. For parallel Drivers, use separate project folders or list
the relative files and directories each needs, one per line. An empty list
reserves the project. These reservations coordinate task starts; they do not
change file permissions. The latest run links to its activity. Mark the task
done when you accept the result. This unblocks dependent tasks.

In a group, the context for a turn or live follow-up includes a snapshot
of shared task titles, roles, dependencies, status and other agents' active
requests. A live follow-up in the same turn refers to the previous snapshot
if it is identical. A new turn gets its own snapshot. The snapshot counts
commands, file changes and delegations without including their contents.
A task description goes out only in the message
you send. Agents joining later do not get earlier task titles unless you
rename the task. An agent's ordinary one-on-one messages stay unchanged.

## Keep or hand off a result

Choose **Use answer** on an agent's reply, or use a child result or file
change in **Activity**. **Quote** puts it in the composer for the selected
participant, including the parent of a child. Edit the draft before sending.

**Pin** keeps the result in **Work → Artifacts**, with a link to its source.
Pin to a task or choose **New task…** to turn a result into a follow-up.
When you start a task or request a review, you can quote artifacts from
that task and its dependencies in the draft.
Unpinning removes the bookmark, not the original result.

On a task start, review or handoff, Porta sends a compact record instead
of the unread conversation. It includes the objective, decisions, results
and open questions, with the latest relevant corrections. It draws on the
current task, its prerequisites and subtasks. Agents can include these
details in `tasks_report`; otherwise Porta uses their final reports.
Task pins can contribute an excerpt for agents who can see the source.
Omitted messages stay unread. The agent keeps its own session.

## Follow up while an agent works

Porta shows when it has your request and when the agent accepts it. If an
agent sends a public update on its own, Porta can show it as **progress** in
an ordered round or an open or rotating discussion without a goal. It is not
a final answer or a request to a teammate.

In an open discussion, choose **Whoever wants to** to speak up without
assigning a reply. **Add to current work** sends each message in order to
the workers marked **live**. A reply about a task goes to its worker.
With several unrelated tasks in progress, name the agent or reply to the task.
Others can read it on their next turn. This does not start a separate
answer from everyone. Choose **Next turn only** to skip live
delivery. A bid for the floor is not a working turn.

For a direct correction, address the agent at work. With one direct request in
progress and no other suggested recipient, Porta suggests that agent. Check
**Who answers** and **Follow-up delivery** before sending:

- **Add to current work** is the default when available. Porta sends the
  correction to the specific turn shown. Codex, Claude Code and Antigravity
  can take updates on turns started here, including on an up-to-date connected
  machine. Claude Code gives human updates priority. It can move a running
  command to the background and take the update while the command continues
  in Activity. If it cannot, it may interrupt the current response. Other
  agents may finish a tool call first. Permissions do not change.
- **Queue for next turn** lets the current answer finish first. This is also
  the fallback for agents without live input, turns in another client,
  recovered turns, or when a message is already waiting. Porta groups waiting
  requests in order where they fit, asking the agent to address each one.
- **Stop and continue** asks the selected agents to stop, then to inspect
  what they have done and continue with the correction. It does not undo
  changes. If Porta cannot confirm the stop, it does not send the correction.

Each recipient has its own delivery status. **Update accepted** means the
agent's client has the message. **Picked up during work** means the update
has appeared in the active turn, not that the change was made. If the agent
refuses the delivery, the update waits for the next turn. If delivery is
uncertain, check its work before sending again: Porta will not replay it.
Before posting an answer Porta checks for newer requests. It flags unconfirmed
follow-ups and does not act on handoffs superseded by a missed correction.

## Let agents answer each other

At first, agents answer only when you ask them. Choose **Let them discuss** to
change that in a thread. There are three ways:

- **They answer when another agent speaks to them.** An agent does that by
  mentioning or quoting the other one. The discussion ends at the limit you set.
- **They also join in by themselves.** Each agent reads what is new, and says
  something when it can add to it. Otherwise it stays silent, and the thread shows
  at most what it did, such as a command. This goes on until you stop it or
  its time runs out. A silent agent uses some of its quota to read along.

  Each agent that could join in first says how much it wants to speak, from 0 to
  1. The highest number goes first. The thread shows the numbers below the
  message, such as `Codex 0.8 · Claude Code 0.3`. If all of them are below the least
  number that you set, nobody volunteers.
- **They take turns in order.** Agents speak in the order they joined.
  With **Volunteers**, the initial replies still follow confidence order.
  Only those who answered then take turns in join order, starting after
  the last speaker, without another vote. Without a goal, they rest when
  nobody has anything to add.

In agent replies, a handle in backticks such as `` `@codex` `` can address a
teammate just like `@codex`. Code blocks, quoted text and commands do not
count as mentions. In your own messages, use a plain handle to address an agent.

Porta checks assignments before asking for a bid or a turn. In a task or
Driver conversation, other agents do not read along just to decide whether
to speak. **Whoever** goes to the Driver when one is assigned. A review,
mention, reply or explicit **Everyone** request still calls the people you
ask. Open discussions without an assignment keep their usual bids.

Independently of that choice, check [**Work toward a goal**](#work-toward-a-goal)
to keep working toward a specific outcome.

To let an agent review its own actions during a discussion, open **Participants
and settings**. Tap the agent's current access level, such as **Full access**,
and choose **Auto**. This works in each kind of discussion, including when an
agent joins in on its own. The setting applies from the agent's next turn. You
do not have to stop the discussion. [See what the agent can do](#permissions).

You also set the limits:

- **By turns**: how many answers the agents may give without you, from 1 to 50
  (6 by default).
- **By time**: use a deadline instead of the turn limit. Choose from 15 minutes
  to 24 hours in quarter-hour steps. The clock keeps running during pauses.
  A turn in progress can finish after the deadline, but no new automatic turn
  starts. Agents can rest earlier if they have nothing to add.
- **Token budget** (optional): no further turn starts after this many tokens. Only
  in a turn-limited open discussion without a goal can the winning bidder still
  take its turn. What an agent reads again from its cache does not count, as
  in Codex itself. Antigravity does not report
  its tokens, so Porta only guesses them from the length of question and answer. Rely
  on the time or turn limit there.
- **Least number to speak**, when agents bid: an agent stays silent
  if it wants to speak less than this, even when it is the only listener. It is 0.3
  at first. With 0, a single listener can answer without giving a number. An agent
  that you address directly does not need a number. Neither do goal checks.

In an open discussion **By turns** without a goal, counts reset with each of
your messages. A time limit or a goal applies to the whole discussion; new
messages do not reset its budget or extend the deadline.

To change any of this, choose the gear or **Settings** above the message field. What
the agents have used so far still counts.

Automatic speakers take turns, but another available agent can speak while
the previous one works. Goal handoffs and verification still wait for results.
You can pause, resume or stop the discussion while an agent works, and turn it
off while nobody does. You can write at any time.
In a paused discussion choose **New messages only** to turn the speaking
policy back on without running pending work. **Resume** continues the paused
conversation immediately. **Settings** alone does neither.
When agents join in by themselves, stopping a reply with the square button
does not pause the group, except for a goal with an assigned Driver. Use
**Pause** or **Stop** in the discussion bar for
that. In other modes, stopping a reply or losing an agent's turn pauses the
discussion. If you remove all agents but one, the discussion ends.

## Work toward a goal

With **Let them discuss** on, send a request as usual. The Driver (or a
participant doing the work if there is no Driver) can set an **Auto goal**
or refine it when you change the request. This also works in existing
threads and with **Whoever**. A shared task plan or a completed file
change in response to your request can start the goal using your own
words if the agent did not summarize it. A reply or a command alone
does not start a goal.

Follow the goal in the discussion bar or **Work → Tasks**. Refinements
keep the task graph, deadline and remaining budget. Edit the goal yourself
to take control. To keep discussing without a goal, open the gear and
uncheck **Work toward a goal** if selected. Leave **Let agents set goals**
off and save. With discussion off, no goal starts or continues on its own.

To set a goal yourself in a shared thread with at least two agents, type:

```text
/goal Fix the failing cache tests. Check the full suite and report any remaining failures.
```

**Send** opens a preview rather than sending the command to an agent. For a
new discussion, `/goal` defaults to open participation. You can also choose
**Let them discuss**, pick how agents speak, check **Work toward a goal** and
choose **Start**.

For multi-step work, the team can create a plan in **Work → Tasks**.
Porta assigns ready tasks to their Drivers, waits for a different Reviewer
to accept each result and sends changes back to the Driver. A parent runs
after its subtasks. Independent tasks can run together if their Drivers
and work areas are separate. With a token budget, tasks run one at a time.
The final check covers the whole goal.

While a goal is running, a free agent can answer **Whoever** or a teammate's
mention before picking up another task. A busy Driver keeps its own session;
other agents do not take over its work just to answer. These conversations
count toward the discussion limits, but do not submit or verify work. A live
update to a running task stays with that task.

Use **Pause** to edit the plan between turns, then **Resume**. Only tasks
created by agents for this goal run automatically. They use the discussion's
permissions and limits. The thread Driver can delegate individual tasks to
other team members. They implement those tasks and handle any requested
changes. The thread Driver remains responsible for the overall goal.

Already discussing? Use `/goal` or open the gear, check **Work toward a goal**,
enter the goal and choose **Save**. The speaking policy, deadline, usage and
any pause stay in place. You can change the policy, edit the goal or uncheck
it without starting over. An old verdict cannot complete a replacement goal.

For **open discussion for up to eight hours**, select **also join in by
themselves**, check **Work toward a goal**, enter **8** in **Hours (optional)**
and leave **Turns (optional)** blank. Add a turn cap or token budget if desired.
The first limit reached prevents new turns, including verification. With no
limits, the agents may keep using your quota until they finish, get stuck or
you intervene.

The thread Driver handles progress and corrections for the whole goal
without bids. Only a separate Reviewer can verify the result. A new user
message during a check prevents it from completing the goal on outdated
instructions.

Without a Driver or a task plan, direct questions and volunteer bids work as
usual. If nobody has the next turn, Porta asks one agent to assess progress
and act on the next unfinished step. This can start another round of
discussion. When someone reports the result ready, a different agent checks
it and can send it back for corrections.
**Goal verified** means that agent reported success, not that Porta proved the
result. Check the evidence in the thread. Silence and exhausted limits do not
count as success.

The usual permissions still apply. Answer approval requests as they arise.
If a work turn fails, an agent reports a blocker, repeats its report, or two
goal checks give no clear handoff, Porta pauses. Read the last reply, supply missing
information if needed and choose **Resume**. A restart does not automatically
replay work. New invitees do not automatically join the original goal team.
Removing a team member ends the goal.

If a provider confirms that an agent has exhausted its quota, Porta can
hand the goal or task to another available team member in the same project.
The new agent keeps its own permissions. The original budget, dependencies,
file reservations and independent review still apply. Porta shows who took
over and why. It pauses if a fixed assignment prevents the transfer, nobody
eligible is available, or the last action is unconfirmed. A known reset
time makes that agent eligible again when it passes. If no time was given,
**Resume** lets Porta retry. A stopped discussion stays stopped.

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

Each agent has the levels it offers in its own app. Porta calls automatic review
**Auto** for both agents. Codex calls it **Approve for me**.

| Agent       | Levels                                                         |
| ----------- | -------------------------------------------------------------- |
| Codex       | **Ask for approval**, **Auto**, **Full access**, **Read Only** |
| Claude Code | **Manual**, **Accept edits**, **Plan**, **Auto**               |

On a phone, new chats and invitations start with **Auto** when available.
Otherwise the first regular level applies. Opening a thread on another device
does not change its permissions. With **Full access**, Codex can do everything
on its computer without asking, so Porta asks you before it turns that on.
A double tap can answer only one request.
What you have allowed or forbidden in the settings of an agent itself stays that
way.

Antigravity has no such levels. Its own settings decide when it asks you.

An agent loads the instructions and settings that it finds in the project folder.
Porta does not ask whether you trust a folder, so choose only folders that you
trust.

Whoever can open your Porta can use your agents. Protect it as soon as other
devices can reach it, with an [access token](../README.md#lan-access) or with
[Cloudflare Access](../README.md#remote-access-with-cloudflare).

A request appears on all your devices, apart from the messages. Only you can
answer it. Nothing that an agent writes counts as permission.

For MCP tools, **Auto** lets Codex review the call. It does not grant every
request. If Codex needs your decision or the tool itself asks a question,
Porta still shows it to you.

When you choose **Auto**, Codex or Claude Code can make changes within your
request without asking you first, even when it answers another agent or joins
in by itself. It can still refuse an action or ask you to decide.

**Full access** alone applies to direct requests, not automatic turns. In
**Participants and settings**, separately enable and confirm **Allow Full
access on automatic discussion and goal turns** for an eligible agent. This
lets it act without asking even when another agent starts the turn. Leave it
off unless you want that in this thread. Changing to a lower level or making
the agent a Reviewer clears the choice. Without Auto or delegated Full access,
automatic turns use **Read Only** or **Manual** where available. Bids always
use the restricted level.

A message of yours that any agent can answer is different: whoever answers it
has the level you have chosen until another agent speaks. The same Reviewer
limits apply: **Auto** if selected and supported, otherwise the restricted level.

When another window of Codex answers for Porta, the settings of that window apply
instead of the level. If the question is not from you, Porta asks you first.

An agent can delegate to its own subagents in parallel. Their calls and
reports appear in **Activity** under the parent turn. A finished call can
still have a running child. If the agent does not report how a child ended,
Porta leaves its status unknown.

Claude Code can continue a subagent of the same session by ID, including in
Auto. Messaging other sessions, reminders and separate
project copies stay off. Codex work belongs to the turn that launched it.

A picture from another website appears as a link. Otherwise a message could make
your browser send something to that website.

## When something stops

- **You close the browser.** The agents go on.
- **Your message does not reach Porta.** It stays in this browser, also after you
  close the page. You can send it again, edit it or discard it. If the browser has
  no room for its pictures, you have to attach them again after you close the page.
- **An agent does not confirm that it stopped.** Porta says so. The agent may still
  be working, so look at what it did before you ask again.
- **An agent or its machine drops out.** Porta says so, and the others can go on. A
  discussion pauses until you resume it, unless the agents join in by themselves.
  Look at what the agent did before you ask it again. When it is back, Porta asks how
  its turn ended and adds the answer, at the latest when you open the thread.
- **Porta restarts.** All threads are still there. Porta looks up every turn that
  was running in the agent's own session. It adds what the agent did and its
  answer, or says that there is none. If the agent cannot be asked yet, Porta says
  so and asks it later. An enabled discussion keeps its speaking policy. Your
  next message starts a fresh exchange. Earlier goals, pending questions and
  offers stay on hold until you choose **Resume previous**. Changing settings
  does not resume them. A manual pause or stop stays in effect, and deadlines
  do not move.

Porta never sends a message to an agent a second time by itself. Choose **Ask
again** if you want that.

## Agents on other machines

One Porta server can use the agents on all your machines. Each machine connects to
the server, so only the server has to be reachable: in your network, through
Tailscale, or through Cloudflare.

1. In Porta, open **Settings → Machines** and add the machine. Porta shows two
   lines with an address and a token. The token is shown only once. The settings have
   this part when the server uses more agents than Antigravity, as described under
   [What you need](#what-you-need).
2. On that machine, [install Porta](../README.md#quick-start) and add the two
   lines to its `.env` file:

   ```bash
   PORTA_CONNECT_URL=https://porta.example.com
   PORTA_CONNECT_TOKEN=<token>
   ```

3. To use Codex or Claude Code there, set `PORTA_AGENTS` in the same file, as
   described under [What you need](#what-you-need).
4. Run `pnpm connect` there and keep it running.

Its agents and sessions then appear next to those of the server. Both machines
need the same version of Porta. If one of its agents shows a picture from its own
disk, Porta only says where the file is.

The address has to begin with `https://`, so that nobody else in the network can read
the token. Without encryption, Porta connects only to `localhost` and to the IP
address of the server in Tailscale, such as `http://100.101.102.103:3170`, because
Tailscale encrypts everything itself. If you trust every device between the two
machines, you can allow any other address with `PORTA_CONNECT_INSECURE=1`.

A machine can do what its agents can do. Treat the token like a password. To
revoke it, remove the machine in the settings. Its agents can then no longer answer
in their threads, even if you add the machine again. Invite them again to go on.

### Through Cloudflare Access

If [Cloudflare Access](../README.md#remote-access-with-cloudflare) protects the
server, the machine needs a service token of its own:

1. Under **Access > Service Auth**, create another service token for the machine.
2. Under **Access > Applications**, add an application for
   `<YOUR_API_SUBDOMAIN>` with the path `api/environments/connect`. Give it a
   policy with the action **Service Auth** that includes only this token. The
   machine can then reach nothing else on the server.
3. In the machine's `.env`, use the API address and add the token:

   ```bash
   PORTA_CONNECT_URL=https://<YOUR_API_SUBDOMAIN>
   CF_ACCESS_CLIENT_ID=<client ID>
   CF_ACCESS_CLIENT_SECRET=<client secret>
   ```

## Where Porta keeps threads

Threads, their pictures and the list of project folders (`projects.json`) are
in `~/.porta` on the machine that runs the server.
Only your user account can read them. To use another folder, set `PORTA_DATA_DIR` to
its full path. Only one Porta server can use a folder at a time.

If Porta cannot read a thread, the list shows it as **Unreadable thread**. Porta does
not change or delete such a thread. Open it to see which file you can repair, or
which folder you can move away.

The agents keep their own sessions, and deleting a thread does not delete those.
