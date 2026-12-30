---
title: "Name of the topic"
description: "One sentence, under 160 characters, that says what this folder holds and who reads it."
group: Project internals
entries: list
---

# Name of the topic

This section holds <what: every decision, every gotcha, the spec>. It is for <who>. Each entry is its own page in this
folder, so a new one is a new file and no other page changes.

How to read it, in a few lines: what the order means, how to find one entry, what the status values are.

## Entries

<!-- entries:start -->
The list below is built from each entry's frontmatter. Do not edit it by hand.
<!-- entries:end -->

## Add an entry

Copy `docs/templates/<entry template>.md` into this folder, name the file `<short-slug>.md` (with the number first in a folder that numbers its entries) and fill in its
frontmatter. Then run `node scripts/build-doc-indexes.mjs` to rebuild the list above.

Copy this file to `README.md` in the topic's folder. `entries` is `list`, `table` or `by-area`: it says how the generated list is
drawn. A page in the folder ends with the `<!-- nav:start -->` and `<!-- nav:end -->` markers so its previous / up / next footer is
generated too.
