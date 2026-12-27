// The secret-pattern check (SPEC 13.2, #1393). It is the reporter's own: one copy, in plugin/core/diffRedact.ts, so the
// server refuses what the reporter refuses.
export { secretPatternNames } from '../../../plugin/core/diffRedact.js';
// What is sent from Podium is redacted by the rules the reporter applies to its own Activity entries (#1818), and by no second list.
export { redact } from '../../../plugin/core/failures.js';
