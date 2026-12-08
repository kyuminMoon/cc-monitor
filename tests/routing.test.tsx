import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'model-routing',
  component: 'Pane',
  requestId: 'model-routing',
  props: {
    title: 'Model routing',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

function usage(model: string) {
  return { input_tokens: 10, output_tokens: 1500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model }
}

// Reads a streamed turn.step to its end, as the engine would.
async function step($: any, input: Record<string, unknown>) {
  const stream = $.turn.step(input)
  for await (const _ of stream) {
    // chunks are not needed here
  }
  return stream.result
}

test('main model, advisor consults, subagents and the log reach the pane', async ($: any, on: any) => {
  // Stand-ins for the engine beneath the mod.
  on('command.register', () => ({ value: { command: 'routing' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('settings.read', () => ({ value: { advisorModel: 'opus' } }))
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'ag1' }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer }))
  on('tool.call', () => ({ result: {} }))
  on('turn.step', async function* (_: unknown, e: any) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      serverToolUses: e.agentId ? undefined : [{ id: 'adv1', name: 'advisor', input: {}, startedAt: 1, endedAt: 2 }],
      stopReason: 'end_turn',
      usage: usage(e.agentId ? 'claude-haiku-5-5' : 'claude-sonnet-5-5'),
    }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // Main loop request on Sonnet that consulted the advisor.
  await step($, { turnId: 't1', index: 0, model: 'claude-sonnet-5-5', effort: 'high', messageCount: 3 })

  // A Haiku subagent starts, makes a request and a tool call, then finishes.
  await $.agent.spawn({
    tool_use_id: 'tu1',
    prompt: 'map the repo',
    description: 'map the repo',
    subagentType: 'model-routing:search',
    parentModel: 'claude-sonnet-5-5',
    background: false,
    fork: false,
  })
  await step($, { turnId: 't2', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'ag1' })
  await $.tool.call({ tool: 'Grep', pattern: 'useAuth', agentId: 'ag1' })
  await $.turn.complete({ turnId: 't2', answer: 'done', durationMs: 900, isAborted: false, agentId: 'ag1', reason: 'completed' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /sonnet 5\.5 · lead/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /1 req · out 1\.5k$/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /PLANS · / }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /1 calls/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /advisor \[(advising|on call)\]/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /✓ done · 1 tools/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /Grep "useAuth"/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /consulted by main/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('an empty session draws placeholders', async ($: any) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: 'implements a slice' }))?.text).toBe('implements a slice')
  expect((await ui.find({ type: 'Text', text: /○ idle/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /no requests yet/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('started with --advisor (no advisorModel setting): a consult marks the advisor active', async ($: any, on: any) => {
  on('command.register', () => ({ value: { command: 'routing' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('settings.read', () => ({ value: {} }))
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('turn.step', async function* (_: unknown, e: any) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      serverToolUses: [{ id: 'adv1', name: 'advisor', input: {}, startedAt: 1, endedAt: 2 }],
      stopReason: 'end_turn',
      usage: usage('claude-sonnet-5-5'),
    }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await step($, { turnId: 't1', index: 0, model: 'claude-sonnet-5-5', messageCount: 3 })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /1 calls/ }))?.text).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /no consults yet/ })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /1 calls/ }))?.text).toBeTruthy()
  await ui.unmount()
})

function composeInput(model: string, tools: string[]) {
  return {
    model,
    promptModel: model,
    surfaces: ['terminal'],
    tools,
    outputStyle: { name: 'default', isKeepingCodingInstructions: true },
    traits: [],
    sections: [{ id: 'intro', text: 'intro', scope: 'shared' }],
  }
}

test('the delegation rule goes to an Opus lead, not to other models, and can be turned off', async ($: any, on: any) => {
  on('prompt.compose', (_: unknown, e: any) => ({ sections: e.sections }))
  const stored: Record<string, unknown> = {}
  on('store.get', (_: unknown, e: any) => ({ value: stored[e.key] }))
  on('store.set', (_: unknown, e: any) => ((stored[e.key] = e.value), { value: { isSet: true } }))

  const opus = await $.prompt.compose(composeInput('claude-opus-5-5', ['Agent', 'Read']))
  expect(opus.sections.map((x: any) => x.id)).toContain('model-routing:delegation')

  const sonnet = await $.prompt.compose(composeInput('claude-sonnet-5-5', ['Agent', 'Read']))
  expect(sonnet.sections.map((x: any) => x.id)).not.toContain('model-routing:delegation')

  const noAgentTool = await $.prompt.compose(composeInput('claude-opus-5-5', ['Read']))
  expect(noAgentTool.sections.map((x: any) => x.id)).not.toContain('model-routing:delegation')

  stored.delegate = false
  const off = await $.prompt.compose(composeInput('claude-opus-5-5', ['Agent', 'Read']))
  expect(off.sections.map((x: any) => x.id)).not.toContain('model-routing:delegation')
})

test('a Sonnet build run fills the build lane and the token split', async ($: any, on: any) => {
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'b1' }))
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer }))
  on('turn.step', async function* (_: unknown, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usage(e.model) }
  })

  await step($, { turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  await $.agent.spawn({
    tool_use_id: 'tu1', prompt: 'add the endpoint', description: 'add login endpoint',
    subagentType: 'model-routing:build', parentModel: 'claude-opus-5-5', background: false, fork: false,
  })
  await step($, { turnId: 't2', index: 0, model: 'claude-sonnet-5-5', messageCount: 1, agentId: 'b1' })
  await $.turn.complete({ turnId: 't2', answer: 'done', durationMs: 900, isAborted: false, agentId: 'b1', reason: 'completed' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /opus 5\.5 · lead/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /✓ done · 0 tools/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /sonnet 50%/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /opus 50%/ }))?.text).toBeTruthy()
  // Log rows name the agent without its plugin prefix.
  expect((await ui.find({ type: 'Text', text: /build +started · add login endpoint/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('/routing demo starts every lane and keeps their reports out of the chat', async ($: any, on: any) => {
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const spawned: string[] = []
  on('agent.spawn', (_: unknown, e: any) => {
    const type = e.subagentType ?? e.subagent_type
    spawned.push(type)
    const lane = type.split(':')[1]
    return { model: lane === 'build' ? 'claude-sonnet-5-5' : 'claude-haiku-5-5', agentId: `demo-${lane}` }
  })
  on('agent.report', () => ({ text: 'delivered' }))
  on('store.set', () => ({ value: { isSet: true } }))

  const out = await $.command.run({ command: 'routing', args: 'demo', origin: { kind: 'user' }, presentation: {} })
  expect(spawned).toEqual(['model-routing:search', 'model-routing:grep', 'model-routing:build', 'model-routing:audit'])
  expect(out.text).toContain('Demo started: search, grep, build, audit')

  const report = await $.agent.report({
    agentId: 'demo-search', subagentType: 'model-routing:search', provider: { plugin: 'model-routing', tier: 'user' },
    status: 'completed', text: 'src/ holds the app\nmore lines',
  })
  expect(report.consumed).toBeTruthy()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /search +→ src\/ holds the app/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /\/routing .*help$/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('a report from an ordinary subagent is delivered as usual', async ($: any, on: any) => {
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'real1' }))
  on('agent.report', () => ({ text: 'delivered' }))
  await $.agent.spawn({ prompt: 'find x', description: 'find x', subagentType: 'model-routing:search' })
  const report = await $.agent.report({
    agentId: 'real1', subagentType: 'model-routing:search', provider: { plugin: 'model-routing', tier: 'user' },
    status: 'completed', text: 'found',
  })
  expect(report.text).toBe('delivered')
})

test('/routing status and help answer in text', async ($: any, on: any) => {
  on('turn.step', async function* (_: unknown, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usage(e.model) }
  })
  await step($, { turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  const status = await $.command.run({ command: 'routing', args: 'status', origin: { kind: 'user' }, presentation: {} })
  expect(status.text).toContain('lead: opus 5.5 · 1 req')
  expect(status.text).toContain('opus 1.5k (100%, 1 req)')
  const help = await $.command.run({ command: 'routing', args: 'help', origin: { kind: 'user' }, presentation: {} })
  expect(help.text).toContain('/routing demo')
})

test('session start registers the four helper agents with their models', async ($: any, on: any) => {
  const registered: Array<{ name: string; model: string; isolation?: string }> = []
  on('agent.register', (_: unknown, e: any) => (registered.push({ name: e.name, model: e.model, isolation: e.isolation }), { value: { agent: `model-routing:${e.name}` } }))
  on('command.register', () => ({ value: { command: 'routing' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('settings.read', () => ({ value: {} }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(registered).toEqual([
    { name: 'build', model: 'sonnet', isolation: undefined },
    { name: 'search', model: 'haiku', isolation: undefined },
    { name: 'grep', model: 'haiku', isolation: undefined },
    { name: 'audit', model: 'haiku', isolation: 'worktree' },
  ])
})

test('the lead line meets the fork and the join in the centre column', async ($: any) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const trunk = (await ui.find({ type: 'Text', text: /delegate to subagents/ }))?.text ?? ''
  const fork = (await ui.find({ type: 'Text', text: /┌/ }))?.text ?? ''
  const join = (await ui.find({ type: 'Text', text: /└/ }))?.text ?? ''
  const mid = fork.search(/[┴┼]/)
  expect(mid).toBeGreaterThan(0)
  expect(trunk[mid]).toMatch(/[│●]/)
  expect(join[mid]).toMatch(/[┬┼]/)
  expect(fork.length).toBe(join.length)
  await ui.unmount()
})

test('an agent a subagent spawns hangs under it: Sonnet hands a lookup to Haiku', async ($: any, on: any) => {
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  let n = 0
  on('agent.spawn', (_: unknown, e: any) => ({ model: (e.subagentType ?? '').includes('build') ? 'claude-sonnet-5-5' : 'claude-haiku-5-5', agentId: `k${++n}` }))
  on('tool.call', () => ({ result: {} }))
  await $.agent.spawn({ prompt: 'x', description: 'add endpoint', subagentType: 'model-routing:build' })
  await $.agent.spawn({ prompt: 'x', description: 'find uses', subagentType: 'model-routing:grep', parentAgentId: 'k1' })
  await $.tool.call({ tool: 'Grep', pattern: 'session', agentId: 'k2' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // grep is not a column of its own: it is drawn under build, with its action.
  expect((await ui.find({ type: 'Text', text: /grep haiku 5\.5/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /▸ Grep "session"/ }))?.text).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^grep$/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /subagents \[2\/2\]/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('a wide or fullscreen pane draws the advisor column at the left', async ($: any) => {
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 110, placement: 'full' }, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /CLAUDE CODE MODEL ROUTING/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: 'reads the whole' }))?.text).toBe('reads the whole')
  expect((await ui.find({ type: 'Text', text: /┄┄┄►/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /show \(Esc\)/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('oh-my-claudecode agents land in the box of their model, and Haiku can run without Sonnet', async ($: any, on: any) => {
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  const models: Record<string, string> = {
    'oh-my-claudecode:explore': 'claude-haiku-5-5',
    'oh-my-claudecode:architect': 'claude-opus-5-5',
  }
  let n = 0
  on('agent.spawn', (_: unknown, e: any) => {
    const type = e.subagentType ?? e.subagent_type
    return { model: models[type] ?? 'claude-sonnet-5-5', agentId: `omc${++n}` }
  })
  on('tool.call', () => ({ result: {} }))
  await $.agent.spawn({ prompt: 'find auth', description: 'find auth', subagentType: 'oh-my-claudecode:explore' })
  await $.agent.spawn({ prompt: 'review', description: 'review design', subagentType: 'oh-my-claudecode:architect' })
  await $.tool.call({ tool: 'Grep', pattern: 'login', agentId: 'omc1' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // explore runs in a Haiku box with its current action; the Sonnet box stays idle.
  expect((await ui.find({ type: 'Text', text: /explore$/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /▸ Grep "login"/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /^○ idle$/ }))?.text).toBeTruthy()
  // the Opus helper shows under the lead.
  expect((await ui.find({ type: 'Text', text: /^architect$/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /^opus 5\.5$/ }))?.text).toBeTruthy()
  // Unused Haiku boxes keep this plugin's placeholders.
  expect((await ui.find({ type: 'Text', text: 'implements a slice' }))?.text).toBe('implements a slice')
  expect((await ui.find({ type: 'Text', text: /haiku \[swarming 1\]/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /sonnet \[idle\]/ }))?.text).toBeTruthy()
  await ui.unmount()

  await $.agent.spawn({ prompt: 'do it', description: 'implement fix', subagentType: 'oh-my-claudecode:executor' })
  const ui2 = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui2.find({ type: 'Text', text: /executor$/ }))?.text).toBeTruthy()
  expect((await ui2.find({ type: 'Text', text: /sonnet \[building 1\]/ }))?.text).toBeTruthy()
  await ui2.unmount()
})

test('/routing hide, show, toggle and full close and open the pane and remember it', async ($: any, on: any) => {
  const stored: Record<string, unknown> = {}
  on('store.get', (_: unknown, e: any) => ({ value: stored[e.key] }))
  on('store.set', (_: unknown, e: any) => ((stored[e.key] = e.value), { value: { isSet: true } }))
  let isOpen = false
  let placement: string | undefined
  on('ui.open', (_: unknown, e: any) => ((isOpen = true), (placement = e.placement), { value: { isPlaced: true } }))
  on('ui.close', () => ((isOpen = false), { value: null }))
  on('ui.panes', () => ({ value: isOpen ? [{ id: 'model-routing', title: 'Model routing', isShown: true, isFocused: false }] : [] }))
  on('command.register', () => ({ value: { command: 'routing' } }))
  on('settings.read', () => ({ value: {} }))
  on('clock.every', () => ({ value: { cancel: () => undefined } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  const run = (args: string) => $.command.run({ command: 'routing', args, origin: { kind: 'user' }, presentation: {} })

  expect((await run('hide')).text).toContain('hidden')
  expect(isOpen).toBe(false)
  expect(stored.hidden).toBe(true)

  // A new session does not open a hidden pane.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(isOpen).toBe(false)

  expect((await run('toggle')).text).toContain('shown')
  expect(isOpen).toBe(true)
  expect(stored.hidden).toBe(false)

  expect((await run('toggle')).text).toContain('hidden')
  expect(isOpen).toBe(false)

  expect((await run('show')).text).toContain('shown')
  expect(isOpen).toBe(true)
  expect(placement).toBeUndefined()

  expect((await run('full')).text).toContain('fullscreen')
  expect(placement).toBe('full')
  expect((await run('nonsense')).text).toContain('Unknown option')
})

test('the lead does not stay "dispatching" once the Agent call has returned', async ($: any, on: any) => {
  let now = 1_765_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('tool.call', () => ({ result: { isError: true } }))
  await $.tool.call({ tool: 'Agent', subagent_type: 'model-routing:audit', description: 'review' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /lead \[idle\]/ }))?.text).toBeTruthy()
  await ui.unmount()
})
