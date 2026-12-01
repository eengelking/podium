The container no longer sets `PODIUM_BUILD`. The image holds the commit of a development build in `server/build.json`, as a
stand-alone build does. `podiumctl build` needs no change.
