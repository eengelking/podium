---
title: "Introduction"
description: "What Podium is, what it shows for each Claude Code or OpenCode session, what it will not do, and which page to read next."
group: Getting started
---

# Introduction

Podium is a live fleet console for Claude Code and OpenCode. Every session on your machine, or your whole team's, shows up in one browser tab.

For each session it shows the model, effort and plan, the agents it launched, what they cost, how full their context windows are, why anything failed, and which git branch it works in. It is for someone who runs several Claude Code or OpenCode sessions or agents at once and wants to see what they are doing and costing without watching each terminal.

## What Podium does

- Shows each session within about two seconds of its first prompt, and removes it when it ends, with no refresh.
- Estimates cost from token counts and a price table. The table starts as Anthropic's list prices and you can change any price in Admin > Model prices. It is never a bill.
- Groups the wall by person when a whole team reports to one server.
- Lets you talk with your orchestrators in Chat, and lets them message each other, once messaging is turned on.
- Keeps memories for you and for each project, which Claude Code and OpenCode sessions can load and search. It is off until the Admin and you turn it on.

## What Podium does not do

Podium watches. What it can send into a session is limited, and each part is off until it is turned on:

- an answer to a session that waits on its person (a question, a plan, a tool's permission prompt, a message, `/clear` or `/compact`), once the server's Admin and the session's owner have both turned that on;
- a message from another of the person's orchestrators, once the Admin's Orchestrator messaging switch and the reporter's `peers` option are on;
- the person's memories, once the Admin's Brain switch, the reporter's `brain` option and the person's mode for that machine are on.

It never types into a terminal and never changes a session's permission rules.

## How it fits together

Podium has two parts, and you run both yourself:

- The **server** stores what sessions report and serves the console you open in a browser. See [Running the server](SERVER.md).
- The **reporter**, `podium-reporter`, runs inside Claude Code (as a plugin, the mod) or OpenCode (as a plugin) and sends the data. See [Reporter](REPORTER.md).

## Where to go

| If you want to | Read |
|---|---|
| Set Podium up and read the console | [User guide](user-guide/README.md) |
| Run the server for yourself or a team | [Running the server](SERVER.md) |
| Install and configure the reporter (Claude Code or OpenCode) | [Reporter](REPORTER.md) |
| Let your own orchestrators message each other | [Messaging](MESSAGING.md) |
| Give your sessions a project's memories | [Get your project's memories](user-guide/13-get-your-projects-memories.md) |
| Record a session and play it back | [Session recording and replay](REPLAY.md) |
| Show Podium to other people | [Demo](DEMO.md) |
| Look up what Podium must do | [Specification](spec/README.md) |
| Learn how it was built, and why | [Architecture](architecture/README.md) and [Decisions](decisions/README.md) |
| Find the fix for a sharp edge | [Gotchas](gotchas/README.md) |
| Join the community | [Community](COMMUNITY.md) |
