import { expect, test } from 'claude-code/testing'

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))

const INDEX = [
  { folder: '2026-12-01-far', title: 'Far thing', pitch: 'someday', minutes: 2, sentAt: 3, priority: 'distant' },
  { folder: '2026-12-02-hot', title: 'Hot thing', pitch: 'now', minutes: 4, sentAt: 1, priority: 'immediate' },
  { folder: '2026-12-03-old', title: 'Old thing', pitch: 'done', minutes: 1, sentAt: 5, priority: 'immediate', status: 'archived' },
  { folder: '2026-12-04-mid', title: 'Mid thing', pitch: 'stewing', minutes: 3, sentAt: 2, priority: 'secondary' },
]
const MD = '---\ntitle: "Hot thing"\nstatus: new\npriority: immediate\nimages: [images/01.jpg]\n---\n\n## Summary\nA hot idea.\n\n## Key features\n- one\n- two\n'

/** A fake `gh api`: serves the files, records every write. */
function fakeGitHub(on: any, refused = () => false) {
  const files: Record<string, string> = { 'ideas/index.json': JSON.stringify(INDEX), 'ideas/2026-12-02-hot/idea.md': MD }
  const writes: { path: string; text: string }[] = []
  on('process.run', (_: unknown, e: any) => {
    if (refused()) return { value: { exitCode: 1, stdout: '', stderr: 'gh: GitHub access to this repository is not enabled for this session. (HTTP 403)' } }
    const argv: string[] = e.argv
    const method = argv[3]
    const path = argv[4].replace(/^repos\/[^/]+\/[^/]+\/contents\//, '')
    if (method === 'GET') {
      if (!(path in files)) return { value: { exitCode: 1, stdout: '', stderr: 'HTTP 404: Not Found' } }
      return { value: { exitCode: 0, stdout: JSON.stringify({ content: b64(files[path]!), sha: 'abc' }), stderr: '' } }
    }
    const body = JSON.parse(e.init.stdin)
    const text = new TextDecoder().decode(Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0)))
    files[path] = text
    writes.push({ path, text })
    return { value: { exitCode: 0, stdout: '{}', stderr: '' } }
  })
  return writes
}

function engine(on: any) {
  on('ui.toast', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'ideas' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
}

const pane = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'ideas',
    component: 'Pane',
    requestId: 'ideas',
    surface,
    props: { title: 'Ideas', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

test('lists open ideas, most pressing first, archived left out', async ($, on) => {
  engine(on)
  fakeGitHub(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'ideas' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount(pane(surface))
    expect((await ui.find({ type: 'Text', text: /open$/ }))?.text).toBe('3 open')
    expect(await ui.find({ key: 'row:2026-12-02-hot' })).toBeDefined()
    expect(await ui.find({ key: 'row:2026-12-03-old' })).toBeUndefined()
    const heads = [/Immediate/, /Stewing/, /Distant/]
    for (const h of heads) expect(await ui.find({ type: 'Text', text: h })).toBeDefined()
    await ui.unmount()
  }
})

test('Build sends a prompt naming the skills and marks the idea building', async ($, on) => {
  engine(on)
  const writes = fakeGitHub(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: any) => { sent.push(e.text); return { text: e.text } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'ideas' })

  const ui = await $.ui.mount(pane('desktop'))
  await ui.press({ key: 'row:2026-12-02-hot' })
  expect((await ui.find({ type: 'Text', text: /A hot idea/ }))?.text).toBe('A hot idea.')
  await ui.press({ key: 'build:2026-12-02-hot' })

  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('ideas/2026-12-02-hot/')
  expect(sent[0]).toContain('app-dev-harness')
  expect(sent[0]).toContain('tactile-gadget-ui')
  expect(writes.find((w) => w.path.endsWith('idea.md'))?.text).toContain('status: building')
  await ui.unmount()
})

test('Archive takes it off the list and writes status archived; Undo brings it back', async ($, on) => {
  engine(on)
  const writes = fakeGitHub(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'ideas' })

  const ui = await $.ui.mount(pane('desktop'))
  await ui.press({ key: 'row:2026-12-04-mid' })
  await ui.press({ key: 'archive:2026-12-04-mid' })
  expect(await ui.find({ key: 'row:2026-12-04-mid' })).toBeUndefined()
  const idx = writes.filter((w) => w.path === 'ideas/index.json').at(-1)!
  expect(JSON.parse(idx.text).find((e: any) => e.folder === '2026-12-04-mid').status).toBe('archived')

  await ui.press({ key: 'undo' })
  expect(await ui.find({ key: 'row:2026-12-04-mid' })).toBeDefined()
  await ui.unmount()
})

test('the priority glyph turns the dial and writes it back', async ($, on) => {
  engine(on)
  const writes = fakeGitHub(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'ideas' })
  const ui = await $.ui.mount(pane('desktop'))
  await ui.press({ key: 'pri:2026-12-01-far' }) // distant → secondary
  const idx = writes.filter((w) => w.path === 'ideas/index.json').at(-1)!
  expect(JSON.parse(idx.text).find((e: any) => e.folder === '2026-12-01-far').priority).toBe('secondary')
  await ui.unmount()
})

test('in a session without the ideas repo, the pane asks for it and then lists', async ($, on) => {
  engine(on)
  let attached = false
  const asked: any[] = []
  // Until the repo is attached, gh is refused the way a cloud session refuses it.
  fakeGitHub(on, () => !attached)
  on('mcp.call', (_: unknown, e: any) => { asked.push(e); attached = true; return { value: { content: [{ type: 'text', text: '{"status":"appended"}' }], isError: false } } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'ideas' })

  expect(asked[0]?.server).toBe('claude-code-remote')
  expect(asked[0]?.tool).toBe('add_repo')
  expect(asked[0]?.args).toEqual({ owner: 'AMXTH', repo: 'ideas', access: 'push' })
  const ui = await $.ui.mount(pane('desktop'))
  expect((await ui.find({ type: 'Text', text: /open$/ }))?.text).toBe('3 open')
  await ui.unmount()
})
