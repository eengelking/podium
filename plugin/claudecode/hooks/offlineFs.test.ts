import { describe, test, expect } from 'claude-code/testing'
import type { HostIO } from '../../core/machineHost.ts'
import { hostOfflineFs } from './offlineFs.ts'

// The files of the brain's offline copy in Claude Code (#1432): the folder and each file are made for their user only, a file is moved into place whole, and where the host has no
// `mkdir`, `chmod`, `mv` or `rm` what is left still works. OpenCode's twin is `opencode/offlineFs.test.ts`.

function host(missing: string[] = []) {
  const files = new Map<string, string>()
  const ran: string[] = []
  const io: HostIO = {
    read: async (p) => {
      if (!files.has(p)) throw new Error('ENOENT')
      return files.get(p)!
    },
    write: async (p, t) => void files.set(p, t),
    run: async (argv) => {
      ran.push(argv.join(' '))
      if (missing.includes(argv[0]!)) throw new Error('not found')
      if (argv[0] === 'mv') {
        files.set(argv[3]!, files.get(argv[2]!)!)
        files.delete(argv[2]!)
      }
      if (argv[0] === 'rm') files.delete(argv[2]!)
      return ''
    },
  }
  return { files, ran, fs: hostOfflineFs(io, () => 'r1') }
}

describe('the offline files in Claude Code', () => {
  test('make the folder once for its user only, write a file whole to a temporary name, make it 0600 and move it into place', async () => {
    const h = host()
    await h.fs.write('/home/me/.podium/brain/copy-ed.json', 'one')
    await h.fs.write('/home/me/.podium/brain/copy-ed.json', 'two')
    expect(h.ran.filter((c) => c.startsWith('mkdir') || c.startsWith('chmod 700'))).toEqual(['mkdir -p -m 700 /home/me/.podium/brain', 'chmod 700 /home/me/.podium/brain'])
    expect(h.ran).toContain('chmod 600 /home/me/.podium/brain/copy-ed.json.r1.tmp')
    expect([...h.files.keys()]).toEqual(['/home/me/.podium/brain/copy-ed.json'])
    expect(await h.fs.read('/home/me/.podium/brain/copy-ed.json')).toBe('two')
    expect(await h.fs.read('/home/me/.podium/brain/none.json')).toBeNull()
  })

  test('write the file itself where there is no mv, and remove it, or empty it where there is no rm', async () => {
    const h = host(['mv'])
    await h.fs.write('/p/brain/a.json', 'x')
    expect([...h.files.keys()]).toEqual(['/p/brain/a.json'])
    await h.fs.remove('/p/brain/a.json')
    expect(h.files.has('/p/brain/a.json')).toBe(false)
    const bare = host(['mkdir', 'chmod', 'mv', 'rm'])
    await bare.fs.write('/p/brain/a.json', 'x')
    expect(await bare.fs.read('/p/brain/a.json')).toBe('x')
    await bare.fs.remove('/p/brain/a.json')
    expect(await bare.fs.read('/p/brain/a.json')).toBe('')
    await bare.fs.remove('/p/brain/none.json')
    expect(bare.files.has('/p/brain/none.json')).toBe(false)
  })
})
