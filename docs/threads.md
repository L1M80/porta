# Shared threads

A shared thread is one conversation with several participants: you, and one or more
sessions of Antigravity, for example with different models. All messages are in one
place, with the name of who wrote them. You can open the thread on every device, and
closing the browser does not stop an agent.

- [Start a thread](#start-a-thread)
- [Invite another agent](#invite-another-agent)
- [Choose who answers](#choose-who-answers)
- [Attach pictures](#attach-pictures)
- [Permissions](#permissions)
- [When something stops](#when-something-stops)
- [Where Porta keeps threads](#where-porta-keeps-threads)

## Start a thread

A chat with Antigravity becomes a shared thread when you choose **Invite** at the
top of the chat. Antigravity goes on with the same conversation there. As long as it
is the only agent, it gets exactly what you write.

What you write to it in Antigravity itself later shows up in the thread as well. While
it is still working there, Porta sends nothing and says so.

Plan mode is only available in the chat itself. To get back to it, open the list of
participants at the top of the thread and choose **Open its own chat**.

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
- **Model**: its name as Antigravity writes it. Leave it empty to use the default.

From then on, each agent reads every new message in the thread, no matter who
wrote it, the next time it is asked something. What you write to an agent in
Antigravity itself is an exception: the others read that, and the answer to it, only
after you choose **Share with …** on these messages.

## Choose who answers

With more than one agent, you choose below the message field who answers. You can
also mention an agent, such as `@antigravity-2`, or reply to one of its messages.
Right after an invitation, Porta suggests the new agent.

An agent answers only when you ask it, even if another agent mentions it. If you
choose nobody, your message stays in the thread as a note. The agents read it before
their next answer.

## Attach pictures

A message can have up to five pictures: PNG, JPEG, GIF, WebP or SVG. Porta makes
large ones smaller, and turns an SVG into pixels, because agents cannot read it.
Together, the pictures of a message can have 2.5 MB. A GIF stays as it is, so it
can have 1 MB at most.

An agent gets the pictures of all messages that it reads. If they are more than
20, or more than 2.5 MB together, those of the message it answers come first, and
then the newest. Its answer says how many were left out.

When a chat becomes a thread, Porta copies its pictures too. If it has many, only the
newest fit. The other messages say that a picture is missing.

## Permissions

The settings of Antigravity decide when it asks you for a permission. Porta does not
change them.

An agent loads the instructions and settings that it finds in the project folder.
Porta does not ask whether you trust a folder, so choose only folders that you
trust.

Whoever can open your Porta can use your agents. Protect it as soon as other
devices can reach it, with an [access token](../README.md#lan-access) or with
[Cloudflare Access](../README.md#remote-access-with-cloudflare).

A request appears on all your devices, apart from the messages. Only you can
answer it. Nothing that an agent writes counts as permission.

A picture from another website appears as a link. Otherwise a message could make
your browser send something to that website.

## When something stops

- **You close the browser.** The agents go on.
- **Your message does not reach Porta.** It stays in this browser, also after you
  close the page. You can send it again, edit it or discard it. If the browser has
  no room for its pictures, you have to attach them again after you close the page.
- **An agent does not confirm that it stopped.** Porta says so. The agent may still
  be working, so look at what it did before you ask again.
- **An agent drops out.** Porta says so, and the others go on. Look at what the agent
  did before you ask it again. When it is back and you open the thread, Porta asks how
  its turn ended and adds the answer.
- **Porta restarts.** All threads are still there. Porta looks up every turn that
  was running in the agent's own session, and adds the answer or says that there
  is none. If the agent cannot be asked yet, Porta says so and asks it later.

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
