---
title: "Remove it"
description: "Remove Podium, its data and the mod from your machine."
group: "Getting started"
order: 11
---

# Remove it

To take Podium off your machine, run these commands, then remove the mod.

```sh
podiumctl disable                 # if you enabled start on boot
podiumctl rm --purge --yes        # removes the container, its data volume and the image
```

If `podiumctl` runs a database for you (`--db postgres` or `--db mariadb`), `rm --purge --yes` also removes its container, the
volume of each database `podiumctl` ran here, the network `podium-net` and the password folder `~/.podium/db/`, and says so
first. Plain `podiumctl rm` removes the containers and keeps every volume. Take a [backup](12-back-up-and-restore.md) first if
you may want the data back. `podiumctl` never removes a container or volume of those names that it did not make itself.

Then remove the mod with `claude plugin uninstall podium-reporter@eengelking-marketplace`, and delete `~/.podium` if you
want the saved config and token gone too.

If you installed the OpenCode reporter from Git, run `opencode plugin list` to see its name, then `opencode plugin remove <name>` and
`opencode service restart`. If you unzipped it, delete `~/.config/opencode/plugins/podium` and restart the service.

<!-- nav:start -->
---

Previous: [What leaves a session](10-what-leaves-a-session.md) · Up: [User guide](README.md) · Next: [Back up and restore](12-back-up-and-restore.md)
<!-- nav:end -->
