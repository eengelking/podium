import { describe, test, expect } from 'claude-code/testing'
import { listManaged, type LocalEnv } from './brainSyncEngineLocal.ts'

// The order of the names the local side lists (#1409, SPEC 13.5): by UTF-16 code unit, the same on every machine and locale, so that a sync reads and writes in one order everywhere. Every name is made up for the test.

describe('listing the managed files of a folder', () => {
  test('the names are in code-unit order: capitals before lower case, and a name that is a prefix first', async () => {
    const env = {
      root: '/m',
      fs: { stat: async () => ({ kind: 'dir' }), list: async () => ['b.md', 'a.md', 'Z.md', 'ab.md', 'a-b.md', 'é.md', 'skip.txt'] },
      format: { isManaged: (n: string) => n.endsWith('.md') },
    } as unknown as LocalEnv
    const r = await listManaged(env)
    expect(r.names).toEqual(['Z.md', 'a-b.md', 'a.md', 'ab.md', 'b.md', 'é.md'])
  })
})
