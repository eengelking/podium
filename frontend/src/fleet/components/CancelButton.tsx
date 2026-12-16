// The safe answer of a question drawn in place (#1411): a Cancel that has the focus when the question opens, so that Enter or a stray key never takes the dangerous answer. It is a component of its own, so that a question that
// replaces the buttons of the one before it mounts a new Cancel, which takes the focus; a plain `autoFocus` attribute does that for a button React drew new, and not for one it reused.
import { useEffect, useRef } from "react";

export function CancelButton({ onClick }: { onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <button ref={ref} type="button" className="btn" onClick={onClick}>
      Cancel
    </button>
  );
}
