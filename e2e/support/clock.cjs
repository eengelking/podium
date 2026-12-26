// Time for the suite that does not follow the wall clock (#1580). The containers' clock stops while the machine sleeps and is then set forward in one step (up to
// minutes on a Mac), so a deadline read from `Date` can pass at once. `performance.now()` counts elapsed time and is never set.

/** `Date` as it is, except that "now" is when `clock` started plus the time that has passed since, so the difference of two readings is the time between them. */
const steadyDate = (RealDate, clock) => {
  const start = RealDate.now() - clock.now();
  const now = () => Math.round(start + clock.now());
  return new Proxy(RealDate, {
    get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
    construct: (target, args, as) => Reflect.construct(target, args.length ? args : [now()], as),
    apply: () => new RealDate(now()).toString(),
  });
};

/**
 * Says in the run's log when the wall clock was set, and by how much. The suite's own waits do not follow it, but the server's times do (a lease, a sign-in that goes
 * idle), so a failure at that moment is read with this line beside it. Returns the check, which runs once a second.
 */
const watchClock = (say, wall = () => Date.now(), elapsed = () => performance.now()) => {
  let last = wall() - elapsed();
  const check = () => {
    const at = wall() - elapsed();
    const moved = at - last;
    last = at;
    if (Math.abs(moved) >= 1000) say(`e2e: the clock was set ${(Math.abs(moved) / 1000).toFixed(1)} s ${moved > 0 ? 'forward' : 'back'} at ${new Date(wall()).toISOString()} (did the machine sleep?): what the server times by it may have ended early`);
  };
  setInterval(check, 1000).unref();
  return check;
};

module.exports = { steadyDate, watchClock };
