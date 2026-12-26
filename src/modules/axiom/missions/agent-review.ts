/*
 * Independent review by a real agent. It writes its own cases before seeing any result, the
 * engine runs them and repeats the chosen ones, and only then the reviewer reads everything.
 */
import { reviewCasesOf } from './agent-cases.js'
import type { AgentAnswers } from './agent-model.js'
import { scopeOf, sourcesOf } from './agent-prompts.js'
import { observationOf } from './agent-steps.js'
import { AgentStop, askAgent } from './agent-turn.js'
import type { CaseSpec, CaseView, ReviewState, Role } from './model.js'
import { type Attempt, patchAttempt } from './store-attempts.js'
import { type CaseRow, casesOf, resultsOf, saveCase } from './store-records.js'
import { Unsettled } from './tools.js'
import { agentName } from './worker-advice.js'
import { type Job, log, type Ports } from './worker-context.js'
import { reviewCase } from './worker-review.js'
import { execute, type Execution, recordResult, specsOf } from './worker-run.js'
import { advance, type Commit } from './worker-steps.js'

const MAX_REPEATED = 3

/** Without evidence the case is recorded as unknown, so it is never tried without end. */
const withoutAnswer = (note: string): Execution => ({
  evidence: {
    subject: 'Sem venda conferida',
    expected: 'Leitura do laboratório',
    observed: 'Sem leitura',
    matches: false,
    timeline: [],
    inconclusive: note,
  },
})

async function runOwn(ports: Ports, job: Job, attempt: Attempt, item: CaseView): Promise<Commit> {
  const { spec } = item
  const round = item.results.length + 1
  const row = { caseId: spec.id, salt: 0 }
  const run = { row, role: 'reviewer' as const, round, spec }
  const execution = await execute(ports, job, attempt, run).catch((error: unknown) => {
    if (error instanceof Unsettled) return withoutAnswer('A simultaneidade se perdeu na retomada.')
    throw error
  })
  const usable = 'note' in execution ? withoutAnswer(execution.note) : execution
  const about = { caseId: spec.id, role: 'reviewer' as const, agent: 'Revisor', round }
  return () => {
    recordResult(ports, attempt, usable, about)
  }
}

/** Every failure, or else up to three approved cases, with the critical ones first. */
function chooseRepeated(cases: CaseRow[], specs: Map<string, CaseSpec>): CaseRow[] {
  const failed = cases.filter((row) => row.status === 'failed')
  if (failed.length > 0) return failed
  const passed = cases.filter((row) => row.status === 'passed')
  const critical = (row: CaseRow) => specs.get(row.caseId)?.priority === 'critical'
  return [...passed.filter(critical), ...passed.filter((row) => !critical(row))].slice(
    0,
    MAX_REPEATED,
  )
}

/** Case of an executor as the reviewer sees it: records only, without the executor's opinion. */
function repeatedCases(ports: Ports, attempt: Attempt) {
  const specs = specsOf(ports, attempt)
  const results = resultsOf(ports.store, attempt.id)
  return casesOf(ports.store, attempt.id)
    .filter((row) => row.review > 1)
    .flatMap((row) => {
      const spec = specs.get(row.caseId)
      const own = results.filter((result) => result.caseId === row.caseId)
      return spec ? [observationOf(spec, row.status, own)] : []
    })
}

/**
 * How the review ends, from the records alone. A failure that only the reviewer reproduced is a
 * divergence even without the final opinion, and no opinion dismisses it.
 */
function reviewState(ports: Ports, id: string, heard: boolean): ReviewState {
  const cases = casesOf(ports.store, id)
  const own = reviewCasesOf(ports.store, id)
  const proved = cases.some((row) => row.status === 'failed')
  const missed = !proved && own.some((item) => item.status === 'failed')
  if (missed || cases.some((row) => row.review === 3)) return 'diverged'
  const open = !proved && own.some((item) => item.status !== 'passed')
  const confirmed = heard && !open && cases.some((row) => row.review === 2)
  return confirmed ? 'confirmed' : 'pending'
}

function applyJudgement(ports: Ports, attempt: Attempt, judged: AgentAnswers['judge']): void {
  for (const row of casesOf(ports.store, attempt.id).filter((entry) => entry.review === 2)) {
    const decision = judged.decisions.find((entry) => entry.caseId === row.caseId)
    if (!decision || decision.agrees) continue
    const note = `O revisor não concordou: ${decision.reason}`
    saveCase(ports.store, attempt.id, { ...row, review: 3, status: 'unknown', note })
  }
}

function closeWith(ports: Ports, attempt: Attempt, review: ReviewState): void {
  patchAttempt(ports.store, attempt.id, { review })
  advance(ports, attempt.id, 'review')
}

async function judge(ports: Ports, job: Job, attempt: Attempt, role: Role): Promise<Commit> {
  const own = reviewCasesOf(ports.store, attempt.id)
  const observacoes = [
    ...repeatedCases(ports, attempt),
    ...own.map((item) => observationOf(item.spec, item.status, item.results)),
  ]
  const ids = observacoes.map((item) => item.caseId)
  const judged = await askAgent(ports, job, attempt, {
    role,
    task: 'judge',
    scope: scopeOf(ports, attempt, ids),
    context: { ...sourcesOf(ports, attempt, role), observacoes },
  })
  return () => {
    applyJudgement(ports, attempt, judged)
    log(ports, attempt, agentName(role), 'Parecer da revisão recebido.')
    closeWith(ports, attempt, reviewState(ports, attempt.id, true))
  }
}

async function nextStep(ports: Ports, job: Job, attempt: Attempt, role: Role): Promise<Commit> {
  await askAgent(ports, job, attempt, {
    role,
    task: 'challenge',
    scope: scopeOf(ports, attempt),
    context: sourcesOf(ports, attempt, role),
  })
  const waiting = reviewCasesOf(ports.store, attempt.id).find(
    (item) => item.status === 'pending' || item.status === 'analysis',
  )
  if (waiting) return runOwn(ports, job, attempt, waiting)
  const cases = casesOf(ports.store, attempt.id)
  const repeated = cases.find((row) => row.review === 1)
  if (repeated) return reviewCase(ports, job, attempt, repeated)
  const chosen = chooseRepeated(cases, specsOf(ports, attempt))
  if (chosen.length > 0 && !cases.some((row) => row.review > 1))
    return () => {
      for (const row of chosen) saveCase(ports.store, attempt.id, { ...row, review: 1 })
    }
  return judge(ports, job, attempt, role)
}

/** One step of the real review. Without a valid answer the review is never confirmed. */
export async function agentReviewStep(ports: Ports, job: Job, attempt: Attempt): Promise<Commit> {
  const role = attempt.team.roles.find((entry) => entry.kind === 'reviewer')
  if (!role) return () => closeWith(ports, attempt, 'none')
  try {
    return await nextStep(ports, job, attempt, role)
  } catch (error) {
    if (!(error instanceof AgentStop)) throw error
    const { message } = error
    return () => {
      log(ports, attempt, 'Motor', `A revisão ficou sem parecer. ${message}`)
      closeWith(ports, attempt, reviewState(ports, attempt.id, false))
    }
  }
}
