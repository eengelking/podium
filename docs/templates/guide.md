---
title: "Short name of the task or topic"
description: "One sentence, under 160 characters, that says what the reader can do after reading this page."
group: Getting started
---

# Short name of the task or topic

This page covers <what, in one sentence>. It is for <who: the role or situation of the reader>, who already
<what the page assumes they know or have done>. For <the nearby thing it does not cover>, see
[that page](OTHER.md).

Contents:

- [Before you start](#before-you-start)
- [First task](#first-task)
- [Second task](#second-task)
- [Troubleshooting](#troubleshooting)

Leave out the contents list when the page is under about 100 lines.

## Before you start

What the reader needs in place: a version, a token, a running server. One short list.

## First task

Say what the step achieves, then give the steps as a numbered list. One action per step.

1. Run the command:

   ```sh
   podiumctl start
   ```

2. Open `http://127.0.0.1:4317/`. You should see the wall with no sessions on it yet.

Say what the reader should see when a step worked.

> **Warning:** Use a callout like this only for a step that loses data or exposes something. One or two per page.

## Second task

Options and settings go in a table, one row each, with the default in its own column:

| Setting | Default | What it does |
|---|---|---|
| `PORT` | `4317` | The port the server listens on. |

## Troubleshooting

Link to [docs/gotchas/](gotchas/README.md) for known problems. List here only what is specific to this page.

## Where to go next

- [The page that comes after this one](OTHER.md) says what it covers in one line.
