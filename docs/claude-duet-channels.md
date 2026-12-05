# Claude Duet: how its channels map to projects

Findings from a read-only look at one account in December 2026. Claude Duet is an app on top of Claude's project system, not a separate store. What follows says which parts were seen directly and which were inferred.

## Observed

- **Duet sessions carry an app label.** Cloud sessions started by Duet are tagged `config:app:com.anthropic.aibo`. "aibo" appears to be Duet's internal name. These sessions come back in the same session list as any other cloud session. (Seen in the usage dashboard's collector code, which classifies them.)
- **A Duet channel is a project channel.** Duet sessions that belong to a channel carry a `chan_...` id, the same id format as a regular project, and the same origin (`claude-in-hearth`) that project threads use. Message and thread ids inside a Duet thread begin with the channel's id, as they do in a project.
- **Channels name themselves like projects but are not in the Projects list.** One account had four channels holding Duet sessions. The main one is simply named "Claude". The others were named for a topic.
- **Inside a channel there are two kinds of session:** thread sessions (flagged as threads) and non-thread sessions, probably the channel's own chat or coordinator.
- **Routines are separate.** About 70% of Duet's sessions had no channel at all and an origin of `scheduled_trigger`. Those are scheduled runs Duet started.
- **Threads carry a task record.** A Duet thread updates a task with a title, priority, next step, state, who is blocking, and timestamped steps, and links to it as `aibo://task/<id>`. Nothing like this exists in an ordinary project thread.

## Inferred (not confirmed)

- A Duet channel is a project: one channel id with sessions, threads and routines under it. Duet runs them in a separate app space, so they do not show in the Projects list.
- The task records probably live in Duet itself, not in the project. Where they are stored was not seen.

## Not checked

- Whether a Duet channel has its own project memory folder, files or chat history beyond session metadata. The tools used could reach session metadata and logs only.
- How Duet creates a channel. The start of a Duet thread's log was not read.

## What this means for the memory map

Duet adds no new memory store that was visible. Its channels would use the same stores as a project's cloud sessions. Whether a channel's own project memory exists, and whether it is separate from the user's account memory, is open.
