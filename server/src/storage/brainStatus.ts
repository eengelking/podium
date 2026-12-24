// What a reporter says of its brain (#1693), as the report parser reads it and the store keeps it. The types live once in the report contract, which imports nothing of Node: the console's build reaches this
// through `protocol.ts`.
export { BRAIN_OUTBOX_KINDS, type BrainReporterStatus } from '../../../plugin/core/protocol.js';
