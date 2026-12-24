// When the search reads a conversation into its index (#1036): a search that arrives while another is still reading the same conversation waits for that read, so it never answers from a part that holds no
// message yet; and a write to one Direct Message reads only that one again, while a sweep reads every one held.
import { describe, expect, it } from 'vitest';
import type { MessageRow } from '../fleet/peerTypes.js';
import type { ChannelMessage, PeerStoreApi } from '../storage/types.js';
import { ChatSearch, watchPeerStore, type ChatSearchStores } from './chatSearch.js';

const message = { id: 'grp_1', authorKind: 'person', authorRef: 'ed', authorName: 'ed', authorId: 1, text: 'hello world', createdAt: 1000, updatedAt: 1000, editedAt: null, deletedAt: null, issue: null, milestone: null, mentions: [] } as unknown as ChannelMessage;

describe('ChatSearch loading a conversation', () => {
  it('makes a second search of the same conversation wait for the read in progress', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const stores = {
      chat: {
        group: { page: async () => (await gate, { messages: [message], older: null }), replyCounts: async () => ({}), getMessage: async () => message },
        pins: { isPinnedMany: async () => [] },
      },
      direct: {},
      people: { getPerson: async () => ({ revokedAt: null }) },
    } as unknown as ChatSearchStores;
    const search = new ChatSearch(stores);
    const reader = { personId: 1, admin: false };
    const first = search.searchMyGroup(reader, { query: 'hello' });
    // Let the first search begin reading the conversation.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    const second = search.searchMyGroup(reader, { query: 'hello' });
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok && a.page.total).toBe(1);
    expect(b.ok && b.page.total).toBe(1);
  });
});

describe('ChatSearch keeping Direct Messages up', () => {
  const row = (id: string, from: string, to: string, text: string): MessageRow => ({ id, ownerId: 1, fromSession: from, toSession: to, author: 'agent', authorId: null, fromName: from, text, sentAt: 1000, editedAt: null, deletedAt: null }) as unknown as MessageRow;

  /** Ed (person 1) owns two Direct Messages, a|b and c|d. Every read of a conversation is counted by its pair. */
  function world() {
    const rows = [row('m1', 'a', 'b', 'retry one'), row('m2', 'c', 'd', 'retry two')];
    const reads: Record<string, number> = {};
    const raw = {
      ownerConversations: async () => [
        { ownerId: 1, a: { sessionId: 'a' }, b: { sessionId: 'b' } },
        { ownerId: 1, a: { sessionId: 'c' }, b: { sessionId: 'd' } },
      ],
      page: async (_owner: number, a: string, b: string) => {
        reads[`${a}|${b}`] = (reads[`${a}|${b}`] ?? 0) + 1;
        return { messages: rows.filter((r) => [r.fromSession, r.toSession].sort().join('|') === `${a}|${b}`), older: null };
      },
      message: async (id: string) => rows.find((r) => r.id === id) ?? null,
      send: async () => ({ ok: true, id: 'm3', state: 'sent', paused: false }),
      // Ed writes into the conversation between a and b: the row is from the other agent of it, to the one written to.
      sendFromPerson: async () => row('m4', 'b', 'a', 'retry from Ed'),
      sendAcross: async () => row('m5', 'b', 'a', 'retry across'),
      editMessage: async (id: string) => ({ ok: true, message: { ...rows.find((r) => r.id === id)!, text: 'retry edited', editedAt: 2000 } }),
      deleteMessage: async (id: string) => ({ ok: true, message: { ...rows.find((r) => r.id === id)!, text: '', deletedAt: 2000 } }),
      replyCounts: async () => ({}),
      deleteConversation: async () => 1,
      purgeHidden: async () => 0,
    };
    const peers = { messages: raw, retain: async () => ({ messages: 0, requests: 0 }), deleted: async () => undefined } as unknown as PeerStoreApi;
    // The search reads the raw store, and the server writes through the watched one, as in the fleet.
    const stores = { chat: { pins: { isPinnedMany: async () => [] } }, direct: raw, people: { getPerson: async () => ({ revokedAt: null }) } } as unknown as ChatSearchStores;
    const search = new ChatSearch(stores);
    const find = async () => {
      const out = await search.searchDirect({ personId: 1, admin: false }, { query: 'retry' });
      expect(out.ok).toBe(true);
    };
    return { peers: watchPeerStore(peers, search), reads, find };
  }

  it('reads only the Direct Message a write touched again, never the others held', async () => {
    const w = world();
    await w.find();
    expect(w.reads).toEqual({ 'a|b': 1, 'c|d': 1 });
    const m = w.peers.messages;
    const writes: (() => Promise<unknown>)[] = [
      () => m.editMessage('m1', { author: 1, text: 'retry edited', now: 2000 }),
      () => m.deleteMessage('m1', { author: 1, now: 2000 }),
      () => m.send('a', 'b', 'retry three'),
      () => m.sendFromPerson({} as never),
      () => m.sendAcross({} as never),
      () => m.deleteConversation(1, 'b', 'a'),
    ];
    let expected = 1;
    for (const write of writes) {
      await write();
      await w.find();
      expected += 1;
      expect(w.reads).toEqual({ 'a|b': expected, 'c|d': 1 });
    }
  });

  it('reads every Direct Message held again after a sweep', async () => {
    const w = world();
    await w.find();
    await w.peers.messages.purgeHidden(0, 0);
    await w.find();
    expect(w.reads).toEqual({ 'a|b': 2, 'c|d': 2 });
    await w.peers.retain();
    await w.find();
    expect(w.reads).toEqual({ 'a|b': 3, 'c|d': 3 });
  });
});
