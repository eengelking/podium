// The question before the Brain switch changes (#1403, SPEC 13.9, mockup/podium-admin-memories.html "settings"). The switch is one flag, on Admin > Settings > Feature flags and on Admin > Memories > Memory settings, and
// both ask the same thing. `on` is the flag's state now: turning it on says what stays off until a person acts, and turning it off says what stops at once and what an Admin can still do.
import { ConfirmDialog } from "./ProjectDialogs";

export function BrainConfirm({ on, onYes, onClose }: { on: boolean; onYes: () => void; onClose: () => void }) {
  return on ? (
    <ConfirmDialog id="brain-confirm" title="Turn the brain off?" words="Every agent call and every sync stops at once. Stored memories are kept, and you can still read, delete and purge them here." yes="Turn off" danger onYes={onYes} onClose={onClose} />
  ) : (
    <ConfirmDialog id="brain-confirm" title="Turn the brain on?" words="No agent keeps or finds a memory until its person turns a mode on in My reporters." yes="Turn on" onYes={onYes} onClose={onClose} />
  );
}
