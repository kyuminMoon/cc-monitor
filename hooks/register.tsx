import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { AdvisorInfo, AgentRow, FamilyUsage, LeadPhase, LiveInfo, LogRow, MainInfo, Tick } from '../types'

const PANE = 'model-routing'
const TITLE = 'Model routing'
const LOG_LIMIT = 60
// The lanes of the flow, as this plugin's agents/ folder declares them.
const BUILD = { name: 'build', role: 'implements a slice', model: 'sonnet' } as const
const LANES = [
  { name: 'search', role: 'maps the repo', model: 'haiku' },
  { name: 'grep', role: 'finds call sites', model: 'haiku' },
  { name: 'audit', role: 'checks the diff', model: 'haiku' },
] as const

// model-routing:search -> search
function laneOf(type: string | undefined): string {
  const t = String(type || 'agent')
  return t.slice(t.lastIndexOf(':') + 1)
}

// Bump a tag when that value's fields change: an older stored value is then
// read as the initial one instead of a shape the new code does not expect.
const mainAtom = atom(
  { plugin: 'model-routing', key: 'main' } as const,
  { model: '', steps: 0, outTokens: 0 },
  { shape: 'main-1' },
)
const advisorAtom = atom(
  { plugin: 'model-routing', key: 'advisor' } as const,
  { calls: 0 },
  { shape: 'advisor-1' },
)
const agentsAtom = atom(
  { plugin: 'model-routing', key: 'agents' } as const,
  [],
  { shape: 'agents-2' },
)
const liveAtom = atom(
  { plugin: 'model-routing', key: 'live' } as const,
  { phase: 'idle', since: 0 } as LiveInfo,
  { shape: 'live-1' },
)
const tickAtom = atom(
  { plugin: 'model-routing', key: 'tick' } as const,
  { frame: 0, now: 0 } as Tick,
  { shape: 'tick-1' },
)

// Redraws the pane a few times a second while anything is active, so the
// spinners, moving connectors and elapsed times are live. Idle: no redraws.
const TICK_MS = 300
const RECENT_MS = 4000
let ticker: Timer | undefined

async function tickOnce($: EngineInterface) {
  const live = await read($, liveAtom)
  const agents = (await read($, agentsAtom)) ?? []
  const now = await $.clock.now()
  const isActive =
    live.phase !== 'idle' ||
    agents.some(a => a.status === 'running' || (a.endedAt !== undefined && now - a.endedAt < RECENT_MS))
  if (isActive) await update($, tickAtom, t => ({ frame: t.frame + 1, now }))
}

async function setLead($: EngineInterface, phase: LeadPhase, action?: string) {
  const now = await $.clock.now()
  await update($, liveAtom, l => ({ phase, action, since: l.phase === phase && l.action === action ? l.since : now }))
}
const usageAtom = atom(
  { plugin: 'model-routing', key: 'usage' } as const,
  {} as FamilyUsage,
  { shape: 'usage-1' },
)
const logAtom = atom(
  { plugin: 'model-routing', key: 'log' } as const,
  [],
  { shape: 'log-1' },
)

// Persisted across sessions in $.store; on unless /routing delegate off.
const DELEGATE_KEY = 'delegate'
// Persisted across sessions: true after /routing hide, so the pane stays closed until /routing show.
const HIDDEN_KEY = 'hidden'
const DELEGATION = `# Model routing (model-routing plugin)

You are the lead, on the strongest model. Think first, then delegate. Spend your own tokens on planning, integration and verification, not on routine work.

1. Plan: read just enough to form a plan before touching code. Split the work into independent slices, each with a clear file scope and a way to verify it.
2. Dispatch with the Agent tool:
   - Where is X, how is this module laid out: model-routing:search (Haiku).
   - Every usage of a symbol before you change it: model-routing:grep (Haiku).
   - Implementation slices you have already designed: model-routing:build (Sonnet). Give each one the goal, the files, the constraints and how to verify. Run independent slices in parallel.
   - Review of the finished diff before you report: model-routing:audit (Haiku).
3. Do the work yourself only for a single small edit, or for work that needs judgment across the whole design.
4. Integrate: read what each subagent returned, resolve conflicts, run the checks, then report to the user.`

// /routing demo: one small read-only task per agent, so every lane of the pane lights up.
const DEMO_PREFIX = 'demo · '
const DEMO_TASKS = [
  { agent: 'search', prompt: 'Demo run for the model-routing pane. Describe the top-level layout of the current directory in at most 5 lines. Read only; do not edit anything.' },
  { agent: 'grep', prompt: 'Demo run for the model-routing pane. Count how many files under the current directory contain the text TODO and give up to 3 file:line examples. Read only; do not edit anything.' },
  { agent: 'build', prompt: 'Demo run for the model-routing pane. DRY RUN: do not create, edit or delete any file. Name one small improvement you could make in the current directory and the file it would touch, in at most 2 lines.' },
  { agent: 'audit', prompt: 'Demo run for the model-routing pane. Run git status --short and git diff --stat and say in at most 3 lines whether there are uncommitted changes. Do not edit anything.' },
] as const

const HELP = [
  '/routing                  open the pane (same as show)',
  '/routing show             open the pane and open it at every session start again',
  '/routing hide             close the pane and keep it closed, new sessions included',
  '/routing toggle           hide when open, show when hidden',
  '/routing full             show it fullscreen; Esc puts it back at the side',
  '/routing demo             run one small read-only task on build, search, grep and audit',
  '/routing status           print the routing summary',
  '/routing clear            reset counters, agents and log',
  '/routing delegate on|off  turn the Opus-lead delegation rule on or off (next new conversation)',
].join('\n')

// The lead's helpers, registered on every load so a reload brings them too.
const AGENT_SPECS = [
  {
    name: 'build',
    description: 'Implements one well-scoped slice of a plan (given goal, files, constraints and how to verify). Use for routine implementation the lead has already designed.',
    prompt: 'You implement exactly the slice you were given. For a broad lookup (where something lives, every call site of a symbol) hand it to the model-routing:search or model-routing:grep agent with the Agent tool rather than reading widely yourself. Stay inside the named files unless the change truly requires another; if so, say which and why. Follow the existing code style. Run the verification you were given (tests, build, lint) and report: files changed, what you did, the verification result. If the slice is ambiguous or blocked, stop and report the question instead of guessing.',
    model: 'sonnet',
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'Agent'],
    effort: 'medium',
  },
  {
    name: 'search',
    description: 'Read-only repo mapping. Use to find where things live (modules, entry points, config) before editing. Returns file paths, not opinions.',
    prompt: 'Map the part of the repository the task is about. Return a short list of relevant files with one line each on what they hold, plus file:line for key symbols. Do not edit files. Do not speculate beyond what you read.',
    model: 'haiku',
    tools: ['Read', 'Grep', 'Glob'],
    effort: 'low',
  },
  {
    name: 'grep',
    description: 'Finds every call site or usage of a symbol, string or pattern. Use before renaming, changing a signature or removing code.',
    prompt: 'Find all usages of what you were asked about. Return each as file:line with the matching line, grouped by file, and a total count. Note anything that looks dynamic (string-built names, reflection) that a text search could miss. Do not edit files.',
    model: 'haiku',
    tools: ['Read', 'Grep', 'Glob'],
    effort: 'low',
  },
  {
    name: 'audit',
    description: 'Checks the current diff for bugs before sign-off. Use after changes are made and before declaring the task done.',
    prompt: 'Review the uncommitted diff (git diff and git diff --cached). Report only concrete problems: logic errors, missed call sites, broken error handling, tests that no longer match. Give each as file:line with one sentence on the failure. If you find nothing, say so. Do not edit files.',
    model: 'haiku',
    tools: ['Read', 'Grep', 'Glob', 'Bash'],
    effort: 'low',
    isolation: 'worktree' as const,
  },
]
let agentsRegistered = false

async function ensureAgents($: EngineInterface) {
  if (agentsRegistered) return
  for (const spec of AGENT_SPECS) await $.agent.register(spec)
  agentsRegistered = true
}

const FAMILY_COLORS: { opus: string; sonnet: string; haiku: string; fable: string; [family: string]: string } = {
  opus: '#c4a7e7',
  sonnet: '#e8956a',
  haiku: '#7aa2f7',
  fable: '#9ece6a',
}

function familyOf(model: string): string {
  const m = model.toLowerCase()
  for (const family of Object.keys(FAMILY_COLORS)) {
    if (m.includes(family)) return family
  }
  return ''
}

function colorOf(model: string): string {
  return FAMILY_COLORS[familyOf(model)] ?? 'text'
}

// claude-sonnet-5-5 -> sonnet 5.5, claude-haiku-4-5-20251001 -> haiku 4.5
function shortModel(model: string): string {
  if (!model) return '?'
  const bare = model.replace(/^claude-/, '').replace(/\[.*\]$/, '')
  const m = bare.match(/^([a-z]+)-(\d+)-(\d+)/)
  return m ? `${m[1]} ${m[2]}.${m[3]}` : bare
}

function clock(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function kTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

function oneLine(text: unknown, max: number): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function baseName(path: unknown): string {
  const s = String(path ?? '')
  return s.slice(s.lastIndexOf('/') + 1)
}

// A short description of a tool call for the session log.
function describeCall(tool: string, input: Record<string, unknown>): string {
  switch (tool) {
    case 'Bash':
      return `Bash ${oneLine(input.command, 40)}`
    case 'Read':
    case 'Edit':
    case 'Write':
      return `${tool} ${baseName(input.file_path)}`
    case 'Grep':
      return `Grep "${oneLine(input.pattern, 30)}"`
    case 'Glob':
      return `Glob ${oneLine(input.pattern, 30)}`
    case 'Agent':
      return `Agent → ${oneLine(input.subagent_type ?? 'general-purpose', 24)}`
    default:
      return tool.startsWith('mcp__') ? tool.split('__').slice(1).join(':') : tool
  }
}

async function addLog($: EngineInterface, row: Omit<LogRow, 'at'>) {
  const at = await $.clock.now()
  await update($, logAtom, list => [...(list ?? []), { ...row, at }].slice(-LOG_LIMIT))
}

async function whoIs($: EngineInterface, agentId: string | undefined, fallbackModel: string) {
  if (!agentId) {
    const main: MainInfo | undefined = await read($, mainAtom)
    return { who: 'main', model: main?.model || fallbackModel }
  }
  const agents = (await read($, agentsAtom)) ?? []
  const row = agents.find(a => a.id === agentId)
  return { who: row?.type ?? 'agent', model: row?.model ?? fallbackModel }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'routing',
      description: 'Model-routing pane: /routing [show|hide|toggle|full|demo|status|clear|delegate on|off|help]',
      argumentHint: '[show|hide|toggle|full|demo|status|clear|delegate on|off|help]',
    })
    try {
      const configured = await $.settings.read({ key: 'advisorModel' })
      if (typeof configured === 'string' && configured) {
        await update($, advisorAtom, a => ({ ...(a ?? { calls: 0 }), configured }))
      }
    } catch {
      // No advisor setting readable (e.g. started with --advisor): the header follows the consults seen.
    }
    try {
      await ensureAgents($)
    } catch {
      // The session may not be bound yet: the first turn registers them.
    }
    let isHidden = false
    try {
      isHidden = (await $.store.get(HIDDEN_KEY)) === true
    } catch {
      // Unreadable store: open as by default.
    }
    if (!isHidden) void $.ui.open({ id: PANE, title: TITLE })
    ticker?.cancel()
    ticker = $.clock.every(TICK_MS, () => {
      void tickOnce($).catch(() => undefined)
    })

    return next(e)
  })

  on('command.run', { command: 'routing' }, async ($, e) => {
    const args = e.args.trim().split(/\s+/)
    if (args[0] === 'delegate') {
      if (args[1] === 'on' || args[1] === 'off') {
        await $.store.set(DELEGATE_KEY, args[1] === 'on')
        return { text: `Delegation rule ${args[1]}. It applies from the next new conversation (/clear or a new session).` }
      }
      const isOn = (await $.store.get(DELEGATE_KEY)) !== false
      return { text: `Delegation rule is ${isOn ? 'on' : 'off'}. Use /routing delegate on|off.` }
    }
    const hide = async () => {
      await $.store.set(HIDDEN_KEY, true)
      await $.ui.close({ id: PANE })
      return { text: 'Model-routing pane hidden. /routing show brings it back.' }
    }
    const show = async () => {
      await $.store.set(HIDDEN_KEY, false)
      const opened = await $.ui.open({ id: PANE, title: TITLE })
      return {
        text: opened.isPlaced
          ? 'Model-routing pane shown. /routing hide closes it.'
          : 'Model-routing pane is waiting for room: widen the terminal (about 144 columns) or use the fullscreen layout.',
      }
    }
    if (args[0] === 'full') {
      // The same pane, seated fullscreen. Escape returns it to its side seat.
      await $.store.set(HIDDEN_KEY, false)
      await $.ui.open({ id: PANE, title: TITLE, placement: 'full' })
      return { text: 'Model-routing pane fullscreen. Esc puts it back at the side; /routing hide closes it.' }
    }
    if (args[0] === 'hide') return hide()
    if (args[0] === 'show' || args[0] === '') return show()
    if (args[0] === 'toggle') {
      const isUp = (await $.ui.panes()).some(pane => pane.id === PANE && pane.isShown)
      return isUp ? hide() : show()
    }
    if (args[0] === 'help') {
      return { text: HELP }
    }
    if (args[0] === 'status') {
      const main = await read($, mainAtom)
      const advisor = await read($, advisorAtom)
      const agents = (await read($, agentsAtom)) ?? []
      const usage = (await read($, usageAtom)) ?? {}
      const total = Object.values(usage).reduce((n, u) => n + u.outTokens, 0)
      const split = Object.entries(usage)
        .map(([f, u]) => `${f} ${kTokens(u.outTokens)} (${total ? Math.round((u.outTokens / total) * 100) : 0}%, ${u.requests} req)`)
        .join(' · ')
      const running = agents.filter(a => a.status === 'running')
      const lines = [
        `lead: ${main?.model ? shortModel(main.model) : 'no request yet'} · ${main?.steps ?? 0} req`,
        `output tokens: ${split || 'none yet'}`,
        `subagents: ${running.length} running, ${agents.length - running.length} finished`,
        ...agents.slice(-6).map(a => `  ${a.status === 'running' ? '◐' : a.status === 'done' ? '✓' : '■'} ${laneOf(a.type)} · ${shortModel(a.model)} · ${a.steps} req · ${a.description}`),
        `advisor calls: ${advisor?.calls ?? 0}`,
      ]
      return { text: lines.join('\n') }
    }
    if (args[0] === 'demo') {
      await show()
      const started: string[] = []
      const refused: string[] = []
      for (const task of DEMO_TASKS) {
        try {
          const r = await $.agent.spawn({
            prompt: task.prompt,
            description: `${DEMO_PREFIX}${task.agent}`,
            subagentType: `model-routing:${task.agent}`,
          })
          if (r.deny === undefined) started.push(task.agent)
          else refused.push(`${task.agent} (${oneLine(r.deny, 80)})`)
        } catch (err) {
          refused.push(`${task.agent} (${oneLine(err instanceof Error ? err.message : err, 80)})`)
        }
      }
      return {
        text: [
          `Demo started: ${started.join(', ') || 'none'}. Watch the pane; results land in its session log, not in the chat.`,
          refused.length ? `Not started: ${refused.join('; ')}` : '',
        ].filter(Boolean).join('\n'),
      }
    }
    if (args[0] === 'clear') {
      await update($, mainAtom, m => ({ model: m?.model ?? '', effort: m?.effort, steps: 0, outTokens: 0 }))
      await update($, advisorAtom, a => ({ configured: a?.configured, calls: 0 }))
      await update($, agentsAtom, () => [])
      await update($, logAtom, () => [])
      await update($, usageAtom, () => ({}))
      return { text: 'Model-routing pane cleared.' }
    }
    return { text: `Unknown option "${args.join(' ')}".\n${HELP}` }
  })

  // The lead on an Opus model plans and delegates: add the rule to its system prompt.
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    try {
      const isLead = familyOf(e.model) === 'opus' && e.tools.includes('Agent')
      if (isLead && (await $.store.get(DELEGATE_KEY)) !== false) {
        return { sections: [...result.sections, { id: 'model-routing:delegation', text: DELEGATION, scope: 'session' as const }] }
      }
    } catch {
      // Without the store the prompt goes out as the engine composed it.
    }
    return result
  })

  // A subagent is about to start: record its type and the model it resolved to.
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    try {
    if (result.deny === undefined && result.agentId) {
      const id = result.agentId
      const startedAt = await $.clock.now()
      const spawnedAs = e.subagentType || String((e as unknown as Record<string, unknown>).subagent_type ?? '')
      const type = e.fork ? 'fork' : spawnedAs || 'agent'
      const row: AgentRow = {
        id,
        type,
        description: oneLine(e.description, 40),
        model: result.model,
        status: 'running',
        startedAt,
        steps: 0,
        outTokens: 0,
        advisorCalls: 0,
        tools: 0,
        ...(e.parentAgentId ? { parentId: e.parentAgentId } : {}),
      }
      await update($, agentsAtom, list => [...(list ?? []).filter(a => a.id !== id), row].slice(-30))
      await addLog($, { who: type, model: result.model, text: `started · ${row.description}` })
    }

    } catch {
      // A monitor never changes what the run does: bookkeeping errors are dropped.
    }
    return result
  })

  // A demo run reports to the pane's log instead of waking the lead.
  on('agent.report', async ($, e, next) => {
    try {
      const row = ((await read($, agentsAtom)) ?? []).find(a => a.id === e.agentId)
      if (row?.description.startsWith(DEMO_PREFIX)) {
        const first = e.text.split('\n').map(l => l.trim()).find(Boolean) ?? e.status
        await addLog($, { who: row.type, model: row.model, text: `→ ${oneLine(first, 120)}` })
        return { consumed: 'model-routing demo: shown in the pane' }
      }
    } catch {
      // Unknown agent or unreadable state: deliver as usual.
    }
    return next(e)
  })

  // A resumed subagent runs again.
  on('turn.start', async ($, e, next) => {
    const result = await next(e)
    try {
    const id = e.agentId
    if (id) {
      await update($, agentsAtom, list =>
        (list ?? []).map(a => (a.id === id && a.status !== 'running' ? { ...a, status: 'running' as const, endedAt: undefined } : a)),
      )
    } else {
      await setLead($, 'thinking')
      if (!agentsRegistered) await ensureAgents($).catch(() => undefined)
    }

    } catch {
      // A monitor never changes what the run does: bookkeeping errors are dropped.
    }
    return result
  })

  // Every model request: which model answered, and whether it consulted the advisor.
  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) {
      try {
        await setLead($, 'thinking')
      } catch {
        // Display only.
      }
    }
    const res = yield* next(e)
    try {
    const model = res.usage?.model ?? e.model
    const outTokens = res.usage?.output_tokens ?? 0
    const advisorCalls = (res.serverToolUses ?? []).filter(u => u.name === 'advisor').length
    const effort = typeof e.effort === 'string' ? e.effort : undefined
    const id = e.agentId
    const family = familyOf(model) || 'other'
    await update($, usageAtom, u => ({
      ...u,
      [family]: { requests: (u[family]?.requests ?? 0) + 1, outTokens: (u[family]?.outTokens ?? 0) + outTokens },
    }))

    if (!id) {
      await update($, mainAtom, m => ({
        model,
        effort: effort ?? m?.effort,
        steps: (m?.steps ?? 0) + 1,
        outTokens: (m?.outTokens ?? 0) + outTokens,
      }))
    } else {
      const now = await $.clock.now()
      await update($, agentsAtom, list => {
        const rows = list ?? []
        const known = rows.some(a => a.id === id)
        const base: AgentRow[] = known
          ? rows
          : [
              ...rows,
              {
                id,
                type: 'agent',
                description: '',
                model,
                status: 'running',
                startedAt: now,
                steps: 0,
                outTokens: 0,
                advisorCalls: 0,
                tools: 0,
              },
            ]
        return base.map(a =>
          a.id === id
            ? {
                ...a,
                model,
                steps: a.steps + 1,
                outTokens: a.outTokens + outTokens,
                advisorCalls: a.advisorCalls + advisorCalls,
              }
            : a,
        )
      })
    }

    if (advisorCalls > 0) {
      const now = await $.clock.now()
      const { who } = await whoIs($, id, model)
      await update($, advisorAtom, (a: AdvisorInfo | undefined) => ({
        configured: a?.configured,
        calls: (a?.calls ?? 0) + advisorCalls,
        lastAt: now,
        lastBy: who,
      }))
      await addLog($, {
        who: 'advisor',
        model: (await read($, advisorAtom))?.configured ?? 'opus',
        text: `consulted by ${who} (${shortModel(model)})`,
      })
    }

    } catch {
      // A monitor never changes what the run does: bookkeeping errors are dropped.
    }
    return res
  })

  // A subagent's run ended.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    try {
    const id = e.agentId
    if (id) {
      const endedAt = await $.clock.now()
      const status = e.isAborted ? 'stopped' : 'done'
      let ended: AgentRow | undefined
      await update($, agentsAtom, list =>
        (list ?? []).map(a => {
          if (a.id !== id) return a
          ended = { ...a, status, endedAt }
          return ended
        }),
      )
      const live = await read($, liveAtom)
      const stillRunning = ((await read($, agentsAtom)) ?? []).some(a => a.status === 'running')
      if (live.phase === 'waiting' && !stillRunning) await setLead($, 'idle')
      if (ended) {
        const secs = Math.max(0, Math.round((endedAt - ended.startedAt) / 1000))
        await addLog($, { who: ended.type, model: ended.model, text: `${status} · ${secs}s · ${ended.tools} tools` })
      }
    } else {
      const running = ((await read($, agentsAtom)) ?? []).some(a => a.status === 'running')
      await setLead($, running ? 'waiting' : 'idle', running ? 'waiting for subagents' : undefined)
    }

    } catch {
      // A monitor never changes what the run does: bookkeeping errors are dropped.
    }
    return result
  })

  // Tool calls go to the session log, attributed to main or the subagent that made them.
  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    // The engine's own hand-back at a subagent's end is not work worth a line.
    if (tool === 'SubagentHandback') return next(e)
    let before: LiveInfo | undefined
    let text = ''
    try {
      text = describeCall(tool, e as unknown as Record<string, unknown>)
      const { who, model } = await whoIs($, e.agentId, '')
      await addLog($, { who, model, text })
      const id = e.agentId
      if (id) {
        const now = await $.clock.now()
        await update($, agentsAtom, list =>
          (list ?? []).map(a => (a.id === id ? { ...a, action: text, actionAt: now, tools: a.tools + 1 } : a)),
        )
      } else {
        before = await read($, liveAtom)
        await setLead($, tool === 'Agent' ? 'dispatch' : 'tool', text)
      }
    } catch {
      // Logging never blocks a tool call.
    }

    const result = await next(e)
    // Back to what the lead was doing before the call, unless something newer
    // took over meanwhile. A spawn from /routing demo, or a refused one, would
    // otherwise leave the lead "dispatching" for good.
    if (before) {
      try {
        const prev = before
        const nowLive = await read($, liveAtom)
        if (nowLive.action === text) {
          const ts = await $.clock.now()
          await update($, liveAtom, () => ({ phase: prev.phase === 'idle' ? 'idle' : 'thinking', since: ts }))
        }
      } catch {
        // State unreadable: leave it.
      }
    }
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const main = await read($, mainAtom)
    const advisor = await read($, advisorAtom)
    const agents = (await read($, agentsAtom)) ?? []
    const log = (await read($, logAtom)) ?? []
    const usage = (await read($, usageAtom)) ?? {}
    const live = await read($, liveAtom)
    const tick = await read($, tickAtom)
    let isDelegating = true
    try {
      isDelegating = (await $.store.get(DELEGATE_KEY)) !== false
    } catch {
      // The store is unreadable: the rule defaults to on, as in prompt.compose.
    }
    const now = Math.max(tick.now, live.since, ...agents.map(a => a.actionAt ?? a.endedAt ?? a.startedAt))
    const frame = tick.frame
    const width = Math.max(44, e.props.bodyColumns ?? 80)
    const isFull = e.props.placement === 'full'
    // Wide enough for the advisor column at the left, as in a fullscreen pane.
    const isWide = width >= 84

    const SPIN = ['◐', '◓', '◑', '◒']
    const spin = SPIN[frame % SPIN.length]
    const secs = (from: number, to = now) => `${Math.max(0, Math.round((to - from) / 1000))}s`
    // An indeterminate bar: a block sweeps across while the work runs. It is not a percentage.
    const sweep = (cells: number) => {
      const pos = frame % (cells + 3)
      return Array.from({ length: cells }, (_, i) => (i >= pos - 3 && i < pos ? '█' : '░')).join('')
    }
    const isRecent = (a: AgentRow) => a.endedAt !== undefined && now - a.endedAt < RECENT_MS
    const isRunning = (a: AgentRow) => a.status === 'running'
    const mainColor = main?.model ? colorOf(main.model) : FAMILY_COLORS.opus
    const mainName = main?.model ? shortModel(main.model) : 'lead'
    const advisorName = advisor?.configured ? shortModel(advisor.configured) : 'opus'
    const calls = advisor?.calls ?? 0
    const isAdvising = advisor?.lastAt !== undefined && now - advisor.lastAt < RECENT_MS
    const hasAdvisor = calls > 0 || advisor?.configured !== undefined
    const LEAD_LABEL: Record<LeadPhase, string> = {
      idle: 'idle',
      thinking: 'thinking',
      tool: 'working',
      dispatch: 'dispatching',
      waiting: 'waiting',
    }
    const leadActive = live.phase !== 'idle'
    // The latest model seen per family, for the header and the legend.
    const familyName = (f: string) => {
      const seen = [...agents].reverse().find(a => familyOf(a.model) === f)?.model ?? (familyOf(main?.model ?? '') === f ? main?.model : undefined)
      return seen ? shortModel(seen) : f
    }

    // The tree: the main session's subagents are the columns; an agent a subagent
    // spawned hangs under it (a Sonnet build handing a lookup to Haiku).
    const ids = new Set(agents.map(a => a.id))
    const childrenOf = (id: string) => agents.filter(a => a.parentId === id)
    const isBusy = (a: AgentRow): boolean => isRunning(a) || childrenOf(a.id).some(isRunning)
    const tops = agents.filter(a => !a.parentId || !ids.has(a.parentId))
    const ordered = [
      ...tops.filter(isBusy),
      ...tops.filter(a => !isBusy(a)).sort((x, y) => (y.endedAt ?? y.startedAt) - (x.endedAt ?? x.startedAt)),
    ]

    const sideWidth = isWide ? 22 : 0
    const flowRoom = width - sideWidth - (isWide ? 1 : 0)
    const maxCols = Math.max(3, Math.min(6, Math.floor((flowRoom + 1) / 19)))
    const shown = ordered.slice(0, maxCols)
    const hiddenCount = ordered.length - shown.length
    type Slot = { kind: 'agent'; a: AgentRow } | { kind: 'idle'; name: string; model: string; role: string }
    const placeholders = [BUILD, ...LANES].filter(l => !agents.some(a => laneOf(a.type) === l.name))
    const slots: Slot[] = [
      ...shown.map(a => ({ kind: 'agent' as const, a })),
      ...placeholders.slice(0, Math.max(0, 3 - shown.length)).map(l => ({ kind: 'idle' as const, name: l.name, model: l.model, role: l.role })),
    ]
    const n = slots.length
    // Cards keep a card's width, as in a diagram, and the grid sits centred.
    const colWidth = Math.max(14, Math.min(24, Math.floor((flowRoom - (n - 1)) / n)))
    const gridWidth = n * colWidth + (n - 1)
    const flowWidth = flowRoom
    const gridLeft = Math.max(0, Math.floor((flowWidth - gridWidth) / 2))
    const mid = gridLeft + Math.floor(gridWidth / 2)
    const centres = slots.map((_, i) => gridLeft + i * (colWidth + 1) + Math.floor(colWidth / 2))
    const slotColor = (slot: Slot) => (slot.kind === 'agent' ? colorOf(slot.a.model) : FAMILY_COLORS[slot.model] ?? FAMILY_COLORS.haiku)
    const slotBusy = (slot: Slot) => slot.kind === 'agent' && isBusy(slot.a)
    const slotBack = (slot: Slot) => slot.kind === 'agent' && !isBusy(slot.a) && (isRecent(slot.a) || childrenOf(slot.a.id).some(isRecent))

    // Draw a row of cells, merging neighbours of one style into one Text.
    type Cell = { ch: string; color?: string; dim?: boolean; bold?: boolean }
    const cellRow = (cells: Cell[]) => {
      const runs: Cell[] = []
      for (const c of cells) {
        const last = runs[runs.length - 1]
        if (last && last.color === c.color && last.dim === c.dim && last.bold === c.bold) last.ch += c.ch
        else runs.push({ ...c })
      }
      return (
        <Text>
          {runs.map(r => (
            <Text color={r.color} dimColor={r.dim} bold={r.bold}>{r.ch}</Text>
          ))}
        </Text>
      )
    }
    const blank = (w: number): Cell[] => Array.from({ length: w }, () => ({ ch: ' ', dim: true }))
    // The fork under the lead (isJoin false) or the join above the return box.
    // A branch lights up in its column's colour; a dot runs out along a busy
    // branch, and back in along one whose agent just finished.
    const branches = (isJoin: boolean) => {
      const lit = slots.map(slot => (isJoin ? slotBack(slot) : slotBusy(slot)))
      const cells = blank(flowWidth)
      const first = centres[0] ?? mid
      const last = centres[n - 1] ?? mid
      for (let x = first; x <= last; x++) {
        // The nearest lit column whose branch passes over x.
        let owner = -1
        centres.forEach((c, i) => {
          if (!lit[i]) return
          const passes = x <= mid ? c <= x : c >= x
          if (passes && (owner < 0 || Math.abs(c - x) < Math.abs((centres[owner] ?? 0) - x))) owner = i
        })
        const os = slots[owner]
        cells[x] = { ch: '─', ...(os ? { color: slotColor(os) } : { dim: true }) }
      }
      centres.forEach((c, i) => {
        const cell = cells[c]
        if (cell) cell.ch = i === 0 ? (isJoin ? '└' : '┌') : i === n - 1 ? (isJoin ? '┘' : '┐') : isJoin ? '┴' : '┬'
      })
      const atMid = cells[mid]
      if (atMid) {
        const onCentre = centres.includes(mid)
        atMid.ch = onCentre ? '┼' : isJoin ? '┬' : '┴'
        if (lit.some(Boolean)) {
          atMid.color = mainColor
          atMid.dim = false
        }
      }
      centres.forEach((c, i) => {
        const span = Math.abs(c - mid) - 1
        const os = slots[i]
        if (!lit[i] || span < 1 || !os) return
        const step = frame % span
        const dir = c < mid ? -1 : 1
        const x = isJoin ? c - dir * (1 + step) : mid + dir * (1 + step)
        cells[x] = { ch: '●', color: slotColor(os), bold: true }
      })
      return cellRow(cells)
    }
    const arrows = (glyph: string, isJoin: boolean) => {
      const cells = blank(flowWidth)
      slots.forEach((slot, i) => {
        const c = centres[i] ?? 0
        const lit = isJoin ? slotBack(slot) : slotBusy(slot)
        cells[c] = { ch: glyph, ...(lit ? { color: slotColor(slot) } : { dim: true }) }
      })
      return cellRow(cells)
    }
    // The lead's line: '│', or a dot pulsing down it while work goes out.
    const textCells = (text: string, style: Omit<Cell, 'ch'>): Cell[] => text.split('').map(ch => ({ ch, ...style }))
    const trunk = (isOn: boolean, glyph: string, label: Cell[] = []) => {
      const cells = blank(flowWidth)
      cells[mid] = isOn ? { ch: frame % 2 ? glyph : '●', color: mainColor, bold: true } : { ch: glyph, dim: true }
      label.forEach((c, i) => {
        const at = mid + 3 + i
        if (at < flowWidth) cells[at] = c
      })
      return cellRow(cells)
    }
    const boxWidth = (want: number) => Math.min(want, flowWidth)

    const card = (slot: Slot) => {
      const color = slotColor(slot)
      if (slot.kind === 'idle') {
        return (
          <Box flexDirection="column" alignItems="center" width={colWidth} borderStyle="round" borderColor={color} borderDimColor>
            <Text dimColor bold wrap="truncate-end">{slot.name}</Text>
            <Text color={color} dimColor>{slot.model}</Text>
            <Text dimColor>{'╌'.repeat(Math.max(4, colWidth - 9))}</Text>
            <Text dimColor wrap="truncate-end">{slot.role}</Text>
            <Text dimColor>○ idle</Text>
          </Box>
        )
      }
      const a = slot.a
      const active = isRunning(a)
      const fresh = isRecent(a)
      const barCells = Math.max(4, colWidth - 9)
      return (
        <Box flexDirection="column" alignItems="center" width={colWidth} borderStyle={active ? 'bold' : 'round'} borderColor={color} borderDimColor={!active && !fresh}>
          <Text bold wrap="truncate-end">{laneOf(a.type)}</Text>
          <Text color={color} wrap="truncate-end">{shortModel(a.model)}</Text>
          {active ? (
            <Text>
              <Text color={color}>{sweep(barCells)}</Text>
              <Text dimColor> {secs(a.startedAt).padStart(4)}</Text>
            </Text>
          ) : (
            <Text>
              {a.status === 'done' ? <Text color={color}>{'━'.repeat(barCells)}</Text> : <Text dimColor>{'╌'.repeat(barCells)}</Text>}
              <Text dimColor> {secs(a.startedAt, a.endedAt).padStart(4)}</Text>
            </Text>
          )}
          <Text dimColor={!active} wrap="truncate-end">{active && a.action ? `▸ ${a.action}` : a.description || laneOf(a.type)}</Text>
          <Text color={active ? color : fresh ? color : undefined} dimColor={!active && !fresh} wrap="truncate-end">
            {active ? `${spin} running · ${a.tools} tools` : a.status === 'done' ? `✓ done · ${a.tools} tools` : '■ stopped'}
          </Text>
        </Box>
      )
    }
    // What a column's agent handed down, under its card.
    const kids = (slot: Slot) => {
      if (slot.kind !== 'agent') return null
      const all = childrenOf(slot.a.id)
      if (!all.length) return null
      const list = [...all.filter(isRunning), ...all.filter(k => !isRunning(k)).reverse()].slice(0, 2)
      const lit = all.some(isRunning)
      const color = colorOf((list[0] ?? all[0])?.model ?? '')
      return (
        <Box flexDirection="column" alignItems="center" width={colWidth}>
          <Text color={lit ? color : undefined} dimColor={!lit}>{lit && frame % 2 === 0 ? '●' : '│'}</Text>
          <Text color={lit ? color : undefined} dimColor={!lit}>▼</Text>
          {list.map(k => {
            const kOn = isRunning(k)
            return (
              <Box flexDirection="column" alignItems="center" width={colWidth - 2} borderStyle={kOn ? 'bold' : 'round'} borderColor={colorOf(k.model)} borderDimColor={!kOn && !isRecent(k)}>
                <Text wrap="truncate-end">
                  <Text bold>{kOn ? `${spin} ` : ''}{laneOf(k.type)}</Text>
                  <Text color={colorOf(k.model)}> {shortModel(k.model)}</Text>
                </Text>
                <Text dimColor={!kOn} wrap="truncate-end">{kOn ? `▸ ${k.action ?? 'starting'}` : k.status === 'done' ? `✓ ${secs(k.startedAt, k.endedAt)} · ${k.tools} tools` : '■ stopped'}</Text>
              </Box>
            )
          })}
          {all.length > list.length ? <Text dimColor>+{all.length - list.length} more</Text> : null}
        </Box>
      )
    }

    // Output-token share per model family.
    const totalOut = Object.values(usage).reduce((x, u) => x + u.outTokens, 0)
    const families = ['opus', 'sonnet', 'haiku', 'fable', 'other'].filter(f => usage[f])
    const pct = (f: string) => Math.round(((usage[f]?.outTokens ?? 0) / (totalOut || 1)) * 100)

    const sonnetBusy = agents.filter(a => isRunning(a) && familyOf(a.model) === 'sonnet').length
    const haikuBusy = agents.filter(a => isRunning(a) && familyOf(a.model) === 'haiku').length
    const running = agents.filter(isRunning).length
    const batch = agents.filter(a => isRunning(a) || isRecent(a)).length
    const anyBusy = slots.some(slotBusy) || live.phase === 'dispatch'
    const anyBack = slots.some(slotBack)
    const branchFamilies = ['opus', 'sonnet', 'haiku', 'fable'].filter(f => slots.some(s => (s.kind === 'agent' ? familyOf(s.a.model) : s.model) === f))

    const tag = (label: string, value: string, color: string, isActive: boolean) => (
      <Text>
        <Text dimColor>{label} </Text>
        <Text color={color} bold={isActive} dimColor={!isActive}>[{value}]</Text>
      </Text>
    )
    const legend = (color: string, text: string) => (
      <Text>
        <Text color={color}>■ </Text>
        <Text dimColor>{text}</Text>
      </Text>
    )

    const leadW = boxWidth(Math.max(30, Math.min(44, flowWidth - 10)))
    const returnW = boxWidth(Math.max(26, Math.min(32, flowWidth - 16)))
    const leadLeft = Math.max(1, mid - Math.floor(leadW / 2))
    const returnLeft = Math.max(0, mid - Math.floor(returnW / 2))
    // From the advisor column to the lead box; a dot runs along it while it advises.
    const advisorArrow: Cell[] = Array.from({ length: leadLeft }, (_, i) => {
      if (i === leadLeft - 1) return { ch: ' ' }
      if (i === leadLeft - 2) return isAdvising ? { ch: '►', color: FAMILY_COLORS.opus } : { ch: '►', dim: true }
      const dot = isAdvising && i === frame % Math.max(1, leadLeft - 2)
      return dot ? { ch: '●', color: FAMILY_COLORS.opus, bold: true } : isAdvising ? { ch: '┄', color: FAMILY_COLORS.opus } : { ch: '┄', dim: true }
    })

    const advisorColumn = (
      <Box flexDirection="column" width={sideWidth} paddingX={1} borderStyle={isAdvising ? 'bold' : 'round'} borderColor={FAMILY_COLORS.opus} borderDimColor={!isAdvising}>
        <Text bold color={FAMILY_COLORS.opus}>{advisorName.toUpperCase()}</Text>
        <Text dimColor={!hasAdvisor}>advisor · {!hasAdvisor ? 'off' : isAdvising ? 'advising' : 'on call'}</Text>
        <Text color={isAdvising ? FAMILY_COLORS.opus : undefined} bold={isAdvising} dimColor={!isAdvising} inverse={isAdvising}>
          {isAdvising ? '◆' : '◇'} consult{isAdvising && advisor?.lastBy ? ` · ${laneOf(advisor.lastBy)}` : ''}
        </Text>
        <Text> </Text>
        <Text dimColor>reads the whole</Text>
        <Text dimColor>session, every</Text>
        <Text dimColor>tool call and</Text>
        <Text dimColor>every result</Text>
        <Text> </Text>
        <Text>
          <Text dimColor>calls</Text>
          <Text color={FAMILY_COLORS.opus}>{String(calls).padStart(sideWidth - 9)}</Text>
        </Text>
        <Text dimColor wrap="truncate-end">
          last {advisor?.lastAt !== undefined ? `${secs(advisor.lastAt)} ago` : '—'}
        </Text>
        <Text dimColor wrap="truncate-end">by {advisor?.lastBy ? laneOf(advisor.lastBy) : '—'}</Text>
        <Text> </Text>
        <Text dimColor>never writes</Text>
        <Text dimColor>code itself.</Text>
        <Text dimColor>the lead applies</Text>
        <Text dimColor>the advice.</Text>
        {!hasAdvisor ? <Text dimColor>/advisor opus</Text> : null}
        <Text> </Text>
        <Text bold>output tokens</Text>
        {families.length === 0 ? <Text dimColor>no requests yet</Text> : null}
        {families.map(f => (
          <Text>
            <Text color={FAMILY_COLORS[f] ?? 'text'}>{f.padEnd(7)}</Text>
            <Text dimColor>{`${pct(f)}%`.padStart(4)} </Text>
            <Text color={FAMILY_COLORS[f] ?? 'text'}>{'█'.repeat(Math.max(0, Math.round((pct(f) / 100) * (sideWidth - 16))))}</Text>
          </Text>
        ))}
      </Box>
    )

    const flow = (
      <Box flexDirection="column" width={flowWidth}>
        <Box width={flowWidth}>
          <Box flexDirection="column" width={leadLeft} paddingTop={2}>
            {isWide ? cellRow(advisorArrow) : <Text> </Text>}
          </Box>
          <Box flexDirection="column" alignItems="center" width={leadW} borderStyle={leadActive ? 'bold' : 'round'} borderColor={mainColor} borderDimColor={!leadActive}>
            <Text bold color={mainColor}>
              {main?.model ? mainName.replace(/^\w/, c => c.toUpperCase()) : 'Lead'} · main session
            </Text>
            <Text color={leadActive ? mainColor : undefined} dimColor={!leadActive} wrap="truncate-end">
              {leadActive ? `${spin} ` : ''}
              {LEAD_LABEL[live.phase]}
              {leadActive ? ` · ${secs(live.since)}` : ' · plan → dispatch → verify'}
            </Text>
            <Text dimColor={!leadActive} wrap="truncate-end">{leadActive ? `▸ ${live.action ?? 'reading and planning'}` : ' '}</Text>
            <Text dimColor>
              {main?.effort ? `effort ${main.effort} · ` : ''}
              {main?.steps ?? 0} req · out {kTokens(main?.outTokens ?? 0)}
            </Text>
          </Box>
        </Box>
        {trunk(anyBusy, '│')}
        {trunk(anyBusy, '│')}
        {trunk(anyBusy, '│', [
          ...textCells(`delegate to subagents${hiddenCount > 0 ? ` (+${hiddenCount})` : ''}`, anyBusy ? {} : { dim: true }),
          ...branchFamilies.flatMap(f => [...textCells(' · ', { dim: true }), ...textCells(familyName(f), { color: FAMILY_COLORS[f] ?? 'text' })]),
        ])}
        {branches(false)}
        {arrows('▼', false)}
        <Box columnGap={1} width={flowWidth} paddingLeft={gridLeft} alignItems="flex-start">
          {slots.map(slot => (
            <Box flexDirection="column" width={colWidth}>
              {card(slot)}
              {kids(slot)}
            </Box>
          ))}
        </Box>
        {arrows('│', true)}
        {branches(true)}
        {trunk(anyBack, '▼', anyBack ? textCells('results', {}) : [])}
        <Box width={flowWidth} paddingLeft={returnLeft}>
          <Box flexDirection="column" alignItems="center" width={returnW} borderStyle={anyBack || live.phase === 'waiting' ? 'bold' : 'round'} borderColor={mainColor} borderDimColor={!anyBack && live.phase !== 'waiting'}>
            <Text bold color={mainColor}>back to {main?.model ? `${mainName} · ` : ''}lead</Text>
            <Text dimColor={!anyBack}>integrate + verify</Text>
          </Box>
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" width={width}>
        <Box justifyContent="center" width={width}>
          <Text bold wrap="truncate-end">
            {isWide ? <Text>CLAUDE CODE MODEL ROUTING   </Text> : null}
            <Text color={FAMILY_COLORS.opus}>{familyName('opus').toUpperCase()}</Text>
            <Text dimColor> PLANS · </Text>
            <Text color={FAMILY_COLORS.sonnet}>{familyName('sonnet').toUpperCase()}</Text>
            <Text dimColor> BUILDS · </Text>
            <Text color={FAMILY_COLORS.haiku}>{familyName('haiku').toUpperCase()}</Text>
            <Text dimColor> SWARMS</Text>
          </Text>
        </Box>
        <Text dimColor>{'─'.repeat(width)}</Text>
        <Box columnGap={3} width={width} flexWrap="wrap" justifyContent="center">
          {legend(mainColor, main?.model ? `${mainName} · lead` : 'lead')}
          {legend(FAMILY_COLORS.sonnet, `${familyName('sonnet')} · build`)}
          {legend(FAMILY_COLORS.haiku, `${familyName('haiku')} · swarm`)}
          {legend(FAMILY_COLORS.opus, `${advisorName} · advisor`)}
        </Box>
        {!isWide ? (
          <Box columnGap={2} width={width} flexWrap="wrap">
            <Text color={isAdvising ? FAMILY_COLORS.opus : undefined} bold={isAdvising} dimColor={!isAdvising}>
              {isAdvising ? '◆' : '◇'} advisor {hasAdvisor ? `${advisorName} · ${calls} calls${isAdvising ? ' · advising' : ''}` : 'off'}
            </Text>
            <Text>
              <Text dimColor>tokens </Text>
              {families.length === 0 ? <Text dimColor>no requests yet</Text> : null}
              {families.map((f, i) => (
                <Text>
                  {i ? <Text dimColor> · </Text> : null}
                  <Text color={FAMILY_COLORS[f] ?? 'text'}>{f}</Text>
                  <Text dimColor> {pct(f)}%</Text>
                </Text>
              ))}
            </Text>
          </Box>
        ) : null}
        <Text> </Text>

        {isWide ? (
          <Box width={width} columnGap={1} alignItems="flex-start">
            {advisorColumn}
            {flow}
          </Box>
        ) : (
          flow
        )}

        <Box flexDirection="column" width={width} paddingX={1} borderStyle="round" borderDimColor>
          <Text dimColor>session log</Text>
          {log.length === 0 && <Text dimColor>waiting for activity…</Text>}
          {log.slice(isFull ? -8 : -5).map(row => {
            const isNew = now - row.at < RECENT_MS
            return (
              <Text wrap="truncate-end">
                <Text dimColor>{clock(row.at)}  </Text>
                <Text color={row.model ? colorOf(row.model) : 'text'} bold>{laneOf(row.who).padEnd(10).slice(0, 10)}</Text>
                <Text dimColor={!isNew}>{row.text}</Text>
              </Text>
            )
          })}
        </Box>

        <Box width={width} columnGap={2} flexWrap="wrap">
          {tag(familyOf(main?.model ?? '') || 'lead', LEAD_LABEL[live.phase], mainColor, leadActive)}
          {tag('sonnet', sonnetBusy ? `building ${sonnetBusy}` : 'idle', FAMILY_COLORS.sonnet, sonnetBusy > 0)}
          {tag('haiku', haikuBusy ? `swarming ${haikuBusy}` : 'idle', FAMILY_COLORS.haiku, haikuBusy > 0)}
          {tag('subagents', batch ? `${running}/${batch}` : 'idle', 'text', running > 0)}
          {hasAdvisor ? tag('advisor', isAdvising ? 'advising' : 'on call', FAMILY_COLORS.opus, isAdvising) : null}
          {tag('delegate', isDelegating ? 'on' : 'off', 'text', false)}
        </Box>
        <Box justifyContent="flex-end" width={width}>
          <Text dimColor>/routing {isFull ? 'show (Esc) · hide' : 'full · hide'} · help</Text>
        </Box>
      </Box>
    )
  })
}
