// The hard rule of the Chat page (#1034): the text of a direct message (`peer_messages`) is never returned together with a channel's, and no
// group-facing or agent-facing route can return one. The rule is held three ways: the handlers are in separate files and each side's files do not
// name the other side's store; every Chat route is in the table below (a new route fails here until someone says which audience it serves); and
// chatRoutes.test.ts seeds a direct message and reads every other route for it.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string): string => readFileSync(join(here, f), 'utf8');
/** Source without comments, so a file may say in words what it must not do. */
const code = (f: string): string => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Every Chat route, by the file that registers it and who reads its answer. `dm` may return a conversation's text; nothing else may. */
const ROUTES: { file: string; method: string; path: string; audience: 'dm' | 'channel' | 'agent' | 'counts' | 'gchannel' | 'convo' }[] = [
  // Pins (#1036): each audience pins, unpins and lists in its own file, through the shared `chatPins.ts`, which reads no audience's store.
  { file: 'chatGroupChannelRoutes.ts', method: 'put', path: '/chat/group-channels/:id/messages/:messageId/pin', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'delete', path: '/chat/group-channels/:id/messages/:messageId/pin', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'get', path: '/chat/group-channels/:id/pins', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'get', path: '/chat/group-channels/:id/pins/strip', audience: 'gchannel' },
  { file: 'chatChannelRoutes.ts', method: 'put', path: '/chat/channels/:channel/messages/:id/pin', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'delete', path: '/chat/channels/:channel/messages/:id/pin', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'get', path: '/chat/channels/:channel/pins', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'get', path: '/chat/channels/:channel/pins/strip', audience: 'channel' },
  { file: 'chatDmRoutes.ts', method: 'put', path: '/chat/dm/:a/:b/messages/:id/pin', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'delete', path: '/chat/dm/:a/:b/messages/:id/pin', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'get', path: '/chat/dm/:a/:b/pins', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'get', path: '/chat/dm/:a/:b/pins/strip', audience: 'dm' },
  { file: 'chatConversationRoutes.ts', method: 'put', path: '/chat/conversations/:id/messages/:messageId/pin', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'delete', path: '/chat/conversations/:id/messages/:messageId/pin', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'get', path: '/chat/conversations/:id/pins', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'get', path: '/chat/conversations/:id/pins/strip', audience: 'convo' },
  // Search (#1036): one route for each audience, in that audience's file, so no answer holds the text of two. The group channels' ping keeps an Admin's search live and answers ids only.
  { file: 'chatChannelRoutes.ts', method: 'post', path: '/chat/search/public', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'post', path: '/chat/search/my-group', audience: 'channel' },
  { file: 'chatDmRoutes.ts', method: 'post', path: '/chat/search/dm', audience: 'dm' },
  { file: 'chatConversationRoutes.ts', method: 'post', path: '/chat/search/conversations', audience: 'convo' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/search/group-channels', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/search/group-channels/reading', audience: 'gchannel' },
  // The notices of a pin removed (#1036): ids, names and words, never a message's text.
  { file: 'chatRoutes.ts', method: 'get', path: '/chat/pin-notices', audience: 'counts' },
  { file: 'chatRoutes.ts', method: 'post', path: '/chat/pin-notices/:id/acknowledge', audience: 'counts' },
  // A conversation of people and agents (#1278): its own audience, its members only, and an Admin while an agent is in it.
  { file: 'chatConversationRoutes.ts', method: 'get', path: '/chat/people', audience: 'counts' },
  { file: 'chatConversationRoutes.ts', method: 'post', path: '/chat/conversations', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'get', path: '/chat/conversations/:id/messages', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'get', path: '/chat/conversations/:id/messages/:messageId/thread', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'post', path: '/chat/conversations/:id/reading', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'post', path: '/chat/conversations/:id/messages', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'patch', path: '/chat/conversations/:id/messages/:messageId', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'delete', path: '/chat/conversations/:id/messages/:messageId', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'post', path: '/chat/conversations/:id/members', audience: 'convo' },
  { file: 'chatConversationRoutes.ts', method: 'delete', path: '/chat/conversations/:id/members/me', audience: 'convo' },
  // A group channel (#1489, DECISIONS 88): its own audience, current members only, addressed by id. There is no route that clears one.
  { file: 'chatGroupChannelRoutes.ts', method: 'get', path: '/chat/group-channels', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'get', path: '/chat/group-channels/:id/messages', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'get', path: '/chat/group-channels/:id/messages/:messageId/thread', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/group-channels/:id/messages/:messageId/thread/read', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/group-channels/:id/read', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/group-channels/:id/reading', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'get', path: '/chat/group-channels/:id/reads', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/group-channels/:id/messages', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'patch', path: '/chat/group-channels/:id/messages/:messageId', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'delete', path: '/chat/group-channels/:id/messages/:messageId', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'post', path: '/chat/group-channels/:id/agents', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'delete', path: '/chat/group-channels/:id/agents/:sessionId', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'put', path: '/chat/group-channels/:id/pause', audience: 'gchannel' },
  { file: 'chatGroupChannelRoutes.ts', method: 'put', path: '/chat/group-channels/:id/disconnect', audience: 'gchannel' },
  { file: 'chatRoutes.ts', method: 'get', path: '/chat', audience: 'counts' },
  { file: 'chatRoutes.ts', method: 'post', path: '/chat/read', audience: 'counts' },
  { file: 'chatChannelRoutes.ts', method: 'post', path: '/chat/channels', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'patch', path: '/chat/channels/:channel', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'delete', path: '/chat/channels/:channel', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'get', path: '/chat/channels/:channel/messages', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'get', path: '/chat/channels/:channel/messages/:id/thread', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'post', path: '/chat/channels/:channel/messages', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'post', path: '/chat/channels/:channel/reading', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'patch', path: '/chat/channels/:channel/messages/:id', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'delete', path: '/chat/channels/:channel/messages/:id', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'put', path: '/chat/channels/:channel/pause', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'put', path: '/chat/channels/:channel/disconnect', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'delete', path: '/chat/channels/:channel/messages', audience: 'channel' },
  { file: 'chatChannelRoutes.ts', method: 'get', path: '/chat/addresses', audience: 'channel' },
  { file: 'chatDmRoutes.ts', method: 'get', path: '/chat/direct-targets', audience: 'counts' },
  // What was concluded because an agent ended (#1283): names and times, never text.
  { file: 'chatDmRoutes.ts', method: 'get', path: '/chat/concluded', audience: 'counts' },
  { file: 'chatDmRoutes.ts', method: 'delete', path: '/chat/concluded/:id', audience: 'counts' },
  { file: 'chatDmRoutes.ts', method: 'get', path: '/chat/dm/:a/:b/messages', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'get', path: '/chat/dm/:a/:b/messages/:id/thread', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'post', path: '/chat/dm/:a/:b/messages', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'patch', path: '/chat/dm/:a/:b/messages/:id', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'delete', path: '/chat/dm/:a/:b/messages/:id', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'post', path: '/chat/dm/:a/:b/reading', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'put', path: '/chat/dm/:a/:b/link', audience: 'dm' },
  { file: 'chatDmRoutes.ts', method: 'delete', path: '/chat/dm/:a/:b', audience: 'dm' },
  { file: 'chatAgentRoutes.ts', method: 'get', path: '/sessions/:id/chat/channels', audience: 'agent' },
  { file: 'chatAgentRoutes.ts', method: 'post', path: '/sessions/:id/chat/channels/:channel/messages', audience: 'agent' },
  { file: 'chatAgentRoutes.ts', method: 'get', path: '/sessions/:id/chat/channels/:channel/messages', audience: 'agent' },
  // An agent's answer in a conversation it is in (#1299): it writes one message as the agent and returns an id, never any text.
  { file: 'chatAgentRoutes.ts', method: 'post', path: '/sessions/:id/chat/conversations/:conversation/messages', audience: 'agent' },
];

const REGISTER = /\b(?:browser|router)\.(get|post|put|delete|patch)\(\s*'([^']+)'/g;
const registered = (f: string): { method: string; path: string }[] => [...code(f).matchAll(REGISTER)].map((m) => ({ method: m[1]!, path: m[2]! }));

describe('Chat keeps a direct message\'s text apart from a channel\'s (#1034)', () => {
  it('has every route in the table, and nothing in the table that is not registered', () => {
    for (const file of ['chatRoutes.ts', 'chatChannelRoutes.ts', 'chatDmRoutes.ts', 'chatAgentRoutes.ts', 'chatGroupChannelRoutes.ts', 'chatConversationRoutes.ts']) {
      const want = ROUTES.filter((r) => r.file === file).map((r) => `${r.method} ${r.path}`).sort();
      expect(registered(file).map((r) => `${r.method} ${r.path}`).sort(), file).toEqual(want);
    }
  });

  it('registers no Chat route anywhere else', () => {
    for (const file of ['peerRoutes.ts', 'respondRoutes.ts', 'routes.ts']) expect(code(file), file).not.toMatch(/['"`][^'"`]*\/chat\b/);
  });

  it('keeps the channel, agent and shared files from reading or writing a direct message', () => {
    // The live directory (`peers.messages.live`) is memory and holds no text; every other member of `peers.messages` reads a conversation.
    const direct = /peer_messages|sendFromPerson|ownerConversations|\.conversation\(|\.conversations\(|deleteConversation|hideConversation|showConversation|purgeHidden|\bMessageRow\b|peers\.messages(?!\.live\b)/;
    for (const file of ['chatChannels.ts', 'chatPublic.ts', 'chatChannelRoutes.ts', 'chatAgentRoutes.ts', 'chatCore.ts', 'chatMentions.ts', 'chatTypes.ts', 'chatPins.ts']) {
      expect(code(file), file).not.toMatch(direct);
    }
  });

  it('keeps the pins to ids: the shared pin service names no audience\'s store and reads a message only through the place its audience hands it (#1036)', () => {
    const anyAudience = /\.public\.|\.group\.|\.channels\.|\.conversations?\b|\.groupChannels\b|group_messages|public_messages|peer_messages|peers\.messages|\.getMessage\(|core\.store\.(?!pins\b)/;
    expect(code('chatPins.ts')).not.toMatch(anyAudience);
    expect(code('chatPins.ts')).toMatch(/core\.store\.pins\b/);
  });

  it('keeps the direct-message files from reading or writing a channel', () => {
    const channel = /\.group\.|\.public\.|group_messages|public_messages|ChannelChat|ChannelStoreApi|ChannelMessage\b|readState\.(?:bump|post)/;
    for (const file of ['chatDirect.ts', 'chatDmRoutes.ts']) expect(code(file), file).not.toMatch(channel);
  });

  it('keeps a public channel to the public audience: its routes name no group or conversation store, and a channel route resolves its name before any store (#1035)', () => {
    // A public channel is read by everyone signed in, so nothing that serves one may name a group's or a conversation's store, and every route that takes a channel
    // goes through `resolve`, which answers only General, My group or a channel that exists.
    const group = /\.group\.|group_messages|ownerConversations|peer_messages/;
    for (const file of ['chatPublic.ts', 'chatAgentRoutes.ts']) expect(code(file), file).not.toMatch(group);
    for (const file of ['chatChannelRoutes.ts', 'chatAgentRoutes.ts']) expect(code(file), file).toMatch(/\.resolve\(/);
    expect(code('chatChannelRoutes.ts') + code('chatAgentRoutes.ts')).not.toMatch(/\bchannelOf\(/);
  });

  it('keeps a group channel to its own path: its files name no other audience\'s store, no other audience\'s files name its store, and nothing clears it (#1489)', () => {
    // The group channel files read `groupChannels` and nothing else of the store's audiences.
    const others = /\.public\.|\.group\.|\.channels\.|\.conversations?\b|group_messages|public_messages|peer_messages|peers\.messages(?!\.live\b)|sendFromPerson|ownerConversations|\bisPublicChannel\b/;
    for (const file of ['chatGroupChannels.ts', 'chatGroupChannelRoutes.ts']) expect(code(file), file).not.toMatch(others);
    // And the files that serve every other audience do not name the group channels' store, tables or address.
    const theirs = /groupChannels|gchannel|\bgch:/;
    for (const file of ['chatChannels.ts', 'chatPublic.ts', 'chatDirect.ts', 'chatConversations.ts', 'chatChannelRoutes.ts', 'chatDmRoutes.ts', 'chatConversationRoutes.ts', 'chatCore.ts', 'chatMentions.ts', 'chatPins.ts']) expect(code(file), file).not.toMatch(theirs);
    // Only the agent routes name it, to dispatch a `gch:` address before any name is looked up; and the overview and the read marker are the only other places.
    expect(code('chatAgentRoutes.ts')).toMatch(/startsWith\('gch:'\)/);
    // No route clears a group channel: the only delete that ends in `/messages` is the one of a single message, by id.
    expect(ROUTES.filter((r) => r.audience === 'gchannel' && r.method === 'delete').map((r) => r.path).sort()).toEqual(['/chat/group-channels/:id/agents/:sessionId', '/chat/group-channels/:id/messages/:messageId', '/chat/group-channels/:id/messages/:messageId/pin']);
    expect(code('chatGroupChannels.ts')).not.toMatch(/\bclear\(|\bpurge\(/);
  });

  it('answers a conversation\'s text from no route but the direct-message ones', () => {
    // A page of the conversation, its thread (#1608), and its Pinned list and strip (#1036), which show its pinned messages.
    const textRoutes = ROUTES.filter((r) => r.audience === 'dm' && r.method === 'get');
    expect(textRoutes.map((r) => r.path).sort()).toEqual(['/chat/dm/:a/:b/messages', '/chat/dm/:a/:b/messages/:id/thread', '/chat/dm/:a/:b/pins', '/chat/dm/:a/:b/pins/strip']);
    for (const r of ROUTES.filter((x) => x.audience !== 'dm')) expect(r.path, `${r.method} ${r.path}`).not.toContain('/dm/');
  });

  it('searches each audience from its own file and route only, so no search answers the text of two audiences (#1036)', () => {
    // Each file calls the search of its own audiences and no other's; nothing else calls a search at all.
    const want: Record<string, string[]> = {
      'chatChannelRoutes.ts': ['searchMyGroup', 'searchPublic'],
      'chatDmRoutes.ts': ['searchDirect'],
      'chatConversationRoutes.ts': ['searchConversations'],
      'chatGroupChannelRoutes.ts': ['searchGroupChannels'],
      'chatRoutes.ts': [],
      'chatAgentRoutes.ts': [],
    };
    for (const [file, calls] of Object.entries(want)) expect([...new Set([...code(file).matchAll(/chatSearch\.(search\w+)\(/g)].map((m) => m[1]))].sort(), file).toEqual(calls);
    // A Direct Message's text comes back from no search but the Direct Messages' own.
    expect(ROUTES.filter((r) => r.path.startsWith('/chat/search/') && r.path.includes('dm')).map((r) => `${r.file} ${r.path}`)).toEqual(['chatDmRoutes.ts /chat/search/dm']);
  });

  it('answers an Admin a conversation\'s text from no route that does not check for a person\'s Chat (#1051)', () => {
    // Every file outside Chat and the storage adapter that reads a stored conversation's text must refuse an Admin a person's Chat (isPersonChat), because
    // only Chat records an Admin's read and tells the people in it. A new route that reads `peer_messages` fails here until it does the same.
    const reader = /\bmessages\.(?:conversation|message|page)\(/;
    const walk = (dir: string): string[] => readdirSync(join(here, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'storage' ? [] : walk(join(dir, e.name))) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [join(dir, e.name)] : []));
    const readers = ['.', '../admin'].flatMap(walk).filter((f) => !/(^|\/)chat[A-Za-z]*\.ts$/.test(f) && reader.test(code(f)));
    expect(readers.length).toBeGreaterThan(0);
    for (const f of readers) expect(code(f), f).toMatch(/\bisPersonChat\(/);
  });
});
