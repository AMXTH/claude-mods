import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Detail, IdeaRow, Priority, Status, Undo } from '../types'

/*
 * Ideas: the receiving end of Idea Deck.
 * Reads ideas/index.json from the ideas repo, lists what isn't archived, most pressing first,
 * and hands each idea to Claude to review, discuss or build. Talks to GitHub through the
 * `gh` command (signed in on Claude's cloud machines), or a token from the mod's settings.
 */

const PANE = 'ideas'
const rows = atom({ plugin: 'ideas', key: 'rows' } as const, [], { shape: 'rows-1' })
const open = atom({ plugin: 'ideas', key: 'open' } as const, null)
const details = atom({ plugin: 'ideas', key: 'details' } as const, {}, { shape: 'details-1' })
const note = atom({ plugin: 'ideas', key: 'note' } as const, '')
const loading = atom({ plugin: 'ideas', key: 'loading' } as const, false)
const undo = atom({ plugin: 'ideas', key: 'undo' } as const, null)

export const ORDER: Priority[] = ['immediate', 'secondary', 'distant']
export const GLYPH: Record<Priority, string> = { immediate: '🔥', secondary: '♨️', distant: '🔭' }
const HEAD: Record<Priority, string> = { immediate: 'Immediate', secondary: 'Stewing', distant: 'Distant' }
const STATUS_MARK: Record<Status, string> = { new: '', discussing: ' · discussing', building: ' · building', archived: ' · archived' }

// ---------- pure helpers (tested) ----------

type IndexEntry = { folder: string; title?: string; pitch?: string; minutes?: number; sentAt?: number; priority?: string; status?: string }
const asPriority = (p?: string): Priority => (ORDER.includes(p as Priority) ? (p as Priority) : 'secondary')
const asStatus = (s?: string): Status => (['new', 'discussing', 'building', 'archived'].includes(s ?? '') ? (s as Status) : 'new')

/** The index as rows, archived ones left out, most pressing first and newest first within each. */
export function toRows(index: IndexEntry[]): IdeaRow[] {
  return index
    .map((e) => ({ folder: e.folder, title: e.title || 'Untitled idea', pitch: e.pitch ?? '', minutes: e.minutes ?? 0, sentAt: e.sentAt ?? 0, priority: asPriority(e.priority), status: asStatus(e.status) }))
    .filter((r) => r.status !== 'archived')
    .sort((a, b) => ORDER.indexOf(a.priority) - ORDER.indexOf(b.priority) || b.sentAt - a.sentAt)
}

/** Sets (or adds) one header field in idea.md, leaving the rest as written. */
export function setHeader(md: string, field: 'status' | 'priority', value: string): string {
  const head = md.match(/^---\n[\s\S]*?\n---/)
  if (!head) return `---\n${field}: ${value}\n---\n\n${md}`
  const line = new RegExp(`\\n${field}:.*`)
  let h = head[0]
  if (line.test(h)) h = h.replace(line, `\n${field}: ${value}`)
  else if (field === 'priority' && /\nstatus:.*/.test(h)) h = h.replace(/(\nstatus:.*)/, `$1\npriority: ${value}`)
  else h = h.replace(/\n---$/, `\n${field}: ${value}\n---`)
  return h + md.slice(head[0].length)
}

/** The parts of idea.md the pane shows. */
export function readDetail(md: string): Detail {
  const section = (name: string) => {
    const m = md.match(new RegExp(`\\n## ${name}\\n([\\s\\S]*?)(?=\\n## |\\nFull transcript|$)`))
    return m ? (m[1] ?? '').trim() : ''
  }
  const list = (name: string) => section(name).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim())
  const images = md.match(/\nimages: \[(.*)\]/)
  return {
    summary: section('Summary').replace(/^—$/, ''),
    features: list('Key features'),
    questions: list('Open questions'),
    photos: images ? (images[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean).length : 0,
  }
}

const where = (repo: string, r: IdeaRow) => `the GitHub repo ${repo}, folder ideas/${r.folder}/`
const readAll = (repo: string, r: IdeaRow) =>
  `Read everything in ${where(repo, r)} first: idea.md (the tidied brief), transcript.md (what I actually said, word for word), and every image in images/ (NN.jpg is my marked-up photo, NN-orig.jpg the original). Use the gh CLI or clone the repo; look at each image, don't skip them.`

/** What each button asks Claude. */
export function promptFor(kind: 'review' | 'discuss' | 'build', repo: string, r: IdeaRow): string {
  const head = `“${r.title}” — ${r.pitch || 'no pitch yet'} (${GLYPH[r.priority]} ${r.priority}, ${r.minutes} min of talking)`
  if (kind === 'review')
    return [`Review my idea ${head}.`, readAll(repo, r), 'Then give it back to me short: what you understand the app to be, what is strong, what is fuzzy or missing, and the three questions you would ask before building. Don\'t build anything.'].join('\n\n')
  if (kind === 'discuss')
    return [`Let's talk through my idea ${head}.`, readAll(repo, r), 'Use the chop-it-up skill: chop it up with me until we are on the same page. Ask one thing at a time. No brief and no code yet.'].join('\n\n')
  return [
    `Let's build my idea ${head}.`,
    readAll(repo, r),
    'Use the app-dev-harness skill for how we build it (dev notes, tokens, shipping to my Android phone), and the tactile-gadget-ui skill for the look and feel.',
    'Before any brief, chop it up with me (chop-it-up skill) so we agree on what we are making. Then the brief, then the build.',
  ].join('\n\n')
}

// ---------- GitHub ----------

type Opts = { repo?: string; github_token?: string }
type Engine = EngineInterface

class NotFound extends Error {}
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)))

/** Asks the cloud session to attach the repo (Claude's own session tools); false where there are none. */
async function attachRepo($: Engine, repo: string): Promise<boolean> {
  const [owner, name] = repo.split('/')
  if (!owner || !name) return false
  try {
    const res = await $.mcp.call('claude-code-remote', 'add_repo', { owner, repo: name, access: 'push' })
    return !res.isError
  } catch {
    return false
  }
}

async function gh($: Engine, o: Opts, method: string, path: string, body?: unknown): Promise<any> {
  const repo = o.repo || 'AMXTH/ideas'
  if (o.github_token) {
    const res = await $.http.fetch(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: { Authorization: `Bearer ${o.github_token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (res.status === 404) throw new NotFound(path)
    if (!res.ok) throw new Error(`GitHub ${res.status}`)
    return res.text ? JSON.parse(res.text) : null
  }
  const argv = ['gh', 'api', '-X', method, `repos/${repo}${path}`, ...(body === undefined ? [] : ['--input', '-'])]
  const run = () => $.process.run(argv, { stdin: body === undefined ? undefined : JSON.stringify(body), timeoutMs: 30000 })
  let r = await run()
  // A cloud session only reaches repos attached to it: attach the ideas repo, once, and try again.
  if (r.exitCode !== 0 && /not enabled for this session/.test(r.stdout + r.stderr) && (await attachRepo($, repo))) r = await run()
  if (r.exitCode !== 0) {
    if (/Not Found|HTTP 404/.test(r.stdout + r.stderr)) throw new NotFound(path)
    if (/empty/i.test(r.stdout + r.stderr)) throw new NotFound(path)
    throw new Error((r.stderr || r.stdout).trim().split('\n')[0] || `gh exited ${r.exitCode}`)
  }
  return r.stdout.trim() ? JSON.parse(r.stdout) : null
}

async function getFile($: Engine, o: Opts, path: string): Promise<{ text: string; sha: string } | null> {
  try { const f = await gh($, o, 'GET', `/contents/${path}`); return { text: unb64(f.content), sha: f.sha } }
  catch (e) { if (e instanceof NotFound) return null; throw e }
}
const putFile = ($: Engine, o: Opts, path: string, text: string, sha: string, message: string) =>
  gh($, o, 'PUT', `/contents/${path}`, { message, content: b64(text), sha })

async function refresh($: Engine, o: Opts) {
  await update($, loading, () => true)
  try {
    const f = await getFile($, o, 'ideas/index.json')
    const list = toRows(f ? JSON.parse(f.text) : [])
    await update($, rows, () => list)
    await update($, note, () => (list.length ? '' : 'No open ideas. Send one from Idea Deck.'))
  } catch (e) {
    await update($, note, () => `Couldn't read ${o.repo || 'AMXTH/ideas'}: ${String((e as Error).message ?? e)}`)
  } finally {
    await update($, loading, () => false)
  }
}

/** Writes one header field to idea.md and the same field to the idea's index entry. */
async function setField($: Engine, o: Opts, r: IdeaRow, field: 'status' | 'priority', value: string) {
  const mdPath = `ideas/${r.folder}/idea.md`
  const md = await getFile($, o, mdPath)
  if (md) await putFile($, o, mdPath, setHeader(md.text, field, value), md.sha, `${field === 'status' ? 'Status' : 'Priority'}: ${r.title} → ${value}`)
  const idx = await getFile($, o, 'ideas/index.json')
  if (idx) {
    const list: IndexEntry[] = JSON.parse(idx.text)
    const next = list.map((e) => (e.folder === r.folder ? { ...e, [field]: value } : e))
    await putFile($, o, 'ideas/index.json', JSON.stringify(next, null, 2) + '\n', idx.sha, `Index: ${r.title} ${field} → ${value}`)
  }
}

const repoOf = (o: Opts) => o.repo || 'AMXTH/ideas'

function patchRow($: Engine, folder: string, p: Partial<IdeaRow>) {
  return update($, rows, (l) => toRows(l.map((r) => (r.folder === folder ? { ...r, ...p } : r))))
}

async function act($: Engine, o: Opts, r: IdeaRow, kind: 'review' | 'discuss' | 'build') {
  const status: Status | null = kind === 'discuss' ? 'discussing' : kind === 'build' ? 'building' : null
  if (status && r.status !== status) {
    await patchRow($, r.folder, { status })
    void setField($, o, r, 'status', status).catch((e) => $.ui.toast(`Couldn't mark it ${status}: ${String(e?.message ?? e)}`))
  }
  await $.prompt.submit({ text: promptFor(kind, repoOf(o), r) })
}

async function archive($: Engine, o: Opts, r: IdeaRow) {
  await update($, rows, (l) => l.filter((x) => x.folder !== r.folder))
  await update($, undo, () => ({ folder: r.folder, title: r.title, status: r.status }))
  await update($, open, (x) => (x === r.folder ? null : x))
  try { await setField($, o, r, 'status', 'archived') }
  catch (e) { await update($, undo, () => null); await refresh($, o); $.ui.toast(`Couldn't archive it: ${String((e as Error).message ?? e)}`) }
}

async function unarchive($: Engine, o: Opts, u: NonNullable<Undo>) {
  await update($, undo, () => null)
  const row: IdeaRow = { folder: u.folder, title: u.title, pitch: '', minutes: 0, sentAt: 0, priority: 'secondary', status: u.status }
  await setField($, o, row, 'status', u.status).catch((e) => $.ui.toast(`Couldn't undo: ${String(e?.message ?? e)}`))
  await refresh($, o)
}

async function turn($: Engine, o: Opts, r: IdeaRow) {
  const to = ORDER[(ORDER.indexOf(r.priority) + ORDER.length - 1) % ORDER.length] ?? 'secondary' // 🔭 → ♨️ → 🔥 → 🔭
  await patchRow($, r.folder, { priority: to })
  try { await setField($, o, r, 'priority', to) }
  catch (e) { await patchRow($, r.folder, { priority: r.priority }); $.ui.toast(`Couldn't change priority: ${String((e as Error).message ?? e)}`) }
}

async function toggle($: Engine, o: Opts, r: IdeaRow) {
  const now = await read($, open)
  await update($, open, () => (now === r.folder ? null : r.folder))
  if (now === r.folder) return
  const have = (await read($, details))[r.folder]
  if (have) return
  try {
    const md = await getFile($, o, `ideas/${r.folder}/idea.md`)
    const d = md ? readDetail(md.text) : { summary: '', features: [], questions: [], photos: 0 }
    await update($, details, (m) => ({ ...m, [r.folder]: d }))
  } catch (e) {
    $.ui.toast(`Couldn't load the idea: ${String((e as Error).message ?? e)}`)
  }
}

// ---------- the mod ----------

export const register: Register = (on, options) => {
  const o = (options ?? {}) as Opts


  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'ideas', description: 'Show your Idea Deck ideas, most pressing first' })
    void $.ui.open({ id: PANE, title: 'Ideas' })
    void refresh($, o)
    return started
  })

  on('command.run', { command: 'ideas' }, async ($) => {
    await $.ui.open({ id: PANE, title: 'Ideas' })
    await refresh($, o)
    return { text: 'Ideas pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, rows)
    const openId = await read($, open)
    const ds = await read($, details)
    const msg = await read($, note)
    const busy = await read($, loading)
    const u = await read($, undo)

    const group = (p: Priority) => list.filter((r) => r.priority === p)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <Text bold>{list.length} open</Text>
          <Text dimColor>{repoOf(o)}</Text>
          <Button key="refresh" label={busy ? '…' : '↻'} dimColor onPress={() => refresh($, o)} />
        </Box>
        {msg !== '' && <Text dimColor>{msg}</Text>}
        {u && (
          <Box flexDirection="row" gap={1}>
            <Text dimColor>Archived “{u.title}”</Text>
            <Button key="undo" label="Undo" onPress={() => unarchive($, o, u)} />
          </Box>
        )}
        {ORDER.filter((p) => group(p).length).map((p) => (
          <Box flexDirection="column">
            <Text bold>{GLYPH[p]} {HEAD[p]}</Text>
            {group(p).map((r) => {
              const isOpen = openId === r.folder
              const d = ds[r.folder]
              return (
                <Box flexDirection="column" paddingLeft={1}>
                  <Box flexDirection="row" gap={1}>
                    <Button key={`pri:${r.folder}`} label={GLYPH[r.priority]} plain onPress={() => turn($, o, r)} />
                    <Button key={`row:${r.folder}`} plain onPress={() => toggle($, o, r)}>
                      {isOpen ? '▾ ' : '▸ '}{r.title} <Text dimColor>{r.minutes}m{STATUS_MARK[r.status]}</Text>
                    </Button>
                  </Box>
                  {isOpen && (
                    <Box flexDirection="column" paddingLeft={2} gap={1}>
                      {r.pitch !== '' && <Text italic>{r.pitch}</Text>}
                      {!d && <Text dimColor>Loading…</Text>}
                      {d && d.summary !== '' && <Text>{d.summary}</Text>}
                      {d && d.features.length > 0 && <Text dimColor>{d.features.slice(0, 5).map((f) => `• ${f}`).join('\n')}</Text>}
                      {d && d.photos > 0 && <Text dimColor>{d.photos} photo{d.photos > 1 ? 's' : ''}</Text>}
                      <Box flexDirection="row" gap={1} flexWrap="wrap">
                        <Button key={`review:${r.folder}`} label="Review" onPress={() => act($, o, r, 'review')} />
                        <Button key={`discuss:${r.folder}`} label="Discuss" onPress={() => act($, o, r, 'discuss')} />
                        <Button key={`build:${r.folder}`} label="Build" variant="primary" onPress={() => act($, o, r, 'build')} />
                        <Button key={`archive:${r.folder}`} label="Archive" dimColor onPress={() => archive($, o, r)} />
                      </Box>
                    </Box>
                  )}
                </Box>
              )
            })}
          </Box>
        ))}
      </Box>
    )
  })
}
