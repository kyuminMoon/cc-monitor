export type MainInfo = {
  model: string
  effort?: string
  steps: number
  outTokens: number
}

export type AdvisorInfo = {
  configured?: string
  calls: number
  lastAt?: number
  lastBy?: string
}

export type AgentStatus = 'running' | 'done' | 'stopped'

export type AgentRow = {
  id: string
  type: string
  description: string
  model: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  steps: number
  outTokens: number
  advisorCalls: number
  tools: number
  action?: string
  actionAt?: number
  // The agent that spawned this one; absent for the main session's own subagents.
  parentId?: string
}

export type LeadPhase = 'idle' | 'thinking' | 'tool' | 'dispatch' | 'waiting'

export type LiveInfo = {
  phase: LeadPhase
  action?: string
  since: number
}

export type Tick = { frame: number; now: number }

export type FamilyUsage = Record<string, { requests: number; outTokens: number }>

export type LogRow = {
  at: number
  who: string
  model: string
  text: string
}

declare module 'claude-code' {
  interface PluginState {
    'model-routing': {
      main: Shaped<MainInfo>
      advisor: Shaped<AdvisorInfo>
      agents: Shaped<AgentRow[]>
      log: Shaped<LogRow[]>
      usage: Shaped<FamilyUsage>
      live: Shaped<LiveInfo>
      tick: Shaped<Tick>
    }
  }
}
