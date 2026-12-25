---
title: "Admin log"
description: "Read who made each change in Admin, and where it came from."
group: "Getting started"
order: 13
---

# Admin log

Who made each change (a person, or the admin secret), with the address each came from. It records:

- unlocks and failed unlocks,
- new people, rotations and revocations,
- group changes, including a group renamed (`group_renamed`), a group deleted, which archives it, as one entry (`group_deleted`) and an archived channel unarchived (`channel_unarchived`),
- the permanent delete of an archived channel: the request (`channel_delete_requested`), each Admin's answer (`channel_delete_approved` or `channel_delete_refused`), the request taken back (`channel_delete_cancelled`), lapsed after 7 days (`channel_delete_expired`, by Podium) and the delete itself (`channel_deleted`),
- an Admin's read of a project's memory log or of one of its memories' logs (`project_memory_read`), with who read it and whether as a maintainer or as an Admin who is not a member, never any text, and an Admin's search of a project's memories (`project_memory_search`), which holds the words searched for only for the Admin who searched: every other Admin reads the line without them,
- changes to a memory project: made, renamed or deleted, a repository name added, moved or removed, a group assigned or taken off, a maintainer appointed or ended,
- reporters removed,
- changes to the feature flags, the wall settings and model prices,
- changes to the Activity history policy, history the Admin deleted, and each purge that removed something (counts and
  sizes only),
- certificates issued and revoked, and TLS changes (a CA rotated or retired, the serving certificate),
- recordings stopped or deleted, and changes to the recording limits,
- changes to the messaging and Chat limits and to links (pause, resume, remove),
- reporters ignored or forgotten, and people deleted or restored,
- each time an Admin reads a person's content (a conversation, a group channel, a held message or an agent's reason, an agent's text or live feed, an activity record), with who and whose and never the text (`chat_admin_read`). A read of a group channel asked for while orchestrator messaging is off is refused and logged too (`chat_admin_read_refused`). For a group channel the entry also names the members who were told, or says that no one could be told, and an Admin's search of group channels they are not in says "searched" (never the words),
- Chat pins: a message pinned or unpinned (`chat_pinned`, `chat_unpinned`), and an Admin's removal of someone else's pin (`chat_admin_unpinned`), which names whose pin it was and how many of their sessions were told, never the text.

It never holds a token or the secret. Entries are kept for 90 days (set `RETAIN_ADMIN_LOG_MS` to change that), and the
newest 100 are kept however old they are. The page says how long entries are kept.

<!-- nav:start -->
---

Previous: [Reporting](12-reporting.md) · Up: [Admin](README.md) · Next: [About](14-about.md)
<!-- nav:end -->
