# Claude Duet: how its channels map to projects

Findings from a read-only look at one account in December 2026. Claude Duet is an app on top of Claude's project system, not a separate store. What follows says which parts were seen directly and which were inferred.

## Observed

- **Duet sessions carry an app label.** Cloud sessions started by Duet are tagged `config:app:com.anthropic.aibo`. "aibo" appears to be Duet's internal name. These sessions come back in the same session list as any other cloud session. (Seen in the usage dashboard's collector code, which classifies them.)
- **A Duet channel is a project channel.** Duet sessions that belong to a channel carry a `chan_...` id, the same id format as a regular project, and the same origin (`claude-in-hearth`) that project threads use. Message and thread ids inside a Duet thread begin with the channel's id, as they do in a project.
- **Channels name themselves like projects but are not in the Projects list.** One account had four channels holding Duet sessions. The main one is simply named "Claude". The others were named for a topic.
- **Inside a channel there are two kinds of session:** thread sessions (flagged as threads) and non-thread sessions, probably the channel's own chat or coordinator.
- **Routines are separate.** About 70% of Duet's sessions had no channel at all and an origin of `scheduled_trigger`. Those are scheduled runs Duet started.
- **Duet loads no repository CLAUDE.md or AGENTS.md at start.** On the `ccs` runtime a Duet session starts with an empty working folder and clones repositories to `/home/claude/<repo>`, outside it, so a repository's CLAUDE.md or AGENTS.md is not loaded; it reads one only by opening the file. A user CLAUDE.md is not loaded there either. In a sandbox, Duet's own chat ran the account's start-up hook and did load the user-level CLAUDE.md that hook writes. (Seen in the sessions' own transcripts; the evidence is in [observed memory](./observed-memory.md#ii-claude-duet).)
- **Threads carry a task record.** A Duet thread updates a task with a title, priority, next step, state, who is blocking, and timestamped steps, and links to it as `aibo://task/<id>`. Nothing like this exists in an ordinary project thread.

## Inferred (not confirmed)

- A Duet channel is a project: one channel id with sessions, threads and routines under it. Duet runs them in a separate app space, so they do not show in the Projects list.
- The task records probably live in Duet itself, not in the project. Where they are stored was not seen.

## Not checked

- Whether a Duet channel has its own project memory folder, files or chat history beyond session metadata. The tools used could reach session metadata and logs only.
- How Duet creates a channel. The start of a Duet thread's log was not read.

## Seen since, in the sessions' own records

The real-data audit of 2026-12-21 ([notes](./audits/2026-12-21-real-data-audit.md)) read the main thread of Duet's sessions, which the first look could not reach. Observed: Duet sessions and Duet's own chat were handed a project-instructions block and a project-memory block, read and wrote the project's memory and project files, and carry Instructions for Claude in their recorded prompt; Duet's own chat also carries the account memory section. So a Duet channel does have project memory and files of its own, as a project with a coordinator does.

## Documented since

Anthropic's [memory help article](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context) has a section titled "One memory across chat, Claude Duet, and Claude Cowork". It says "Claude Duet also uses and adds to your memory, so what Claude knows about you is there from your first message", and "It also keeps some working notes that don't appear in Settings."

## What this means for the memory map

The map shows Duet with two stores: the account memory it shares with chat and with Cowork in the cloud, and its own working notes. Where the working notes are kept is not documented. Whether a channel also has its own project memory, as a project with a coordinator does, is still open.
