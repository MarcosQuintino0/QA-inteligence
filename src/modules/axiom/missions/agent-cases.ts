/* Cases written by real agents: how the engine numbers them and what the reviewer's showed. */
import type { AgentCase } from './agent-model.js'
import { turnsOf } from './agent-store.js'
import type { CaseResult, CaseSpec, CaseView, Outcome } from './model.js'
import type { Store } from './store.js'
import { resultsOf } from './store-records.js'

const originOf = (basis: string) =>
  basis.startsWith('aceite-')
    ? `Critério de aceite ${basis.slice('aceite-'.length)}`
    : `Regra ${basis}`

/** Number the cases of an agent. Titles and reasons stay as the agent wrote them. */
export const specOf = (item: AgentCase, id: string, author: string): CaseSpec => ({
  id,
  title: item.title,
  origin: originOf(item.basis),
  priority: item.priority,
  rule: item.basis,
  author,
  reason: item.reason,
  program: { steps: item.steps, checks: item.checks },
})

/** Such as `CT-06`, or `RV-01` for the reviewer. */
export const caseId = (prefix: 'CT' | 'RV', index: number) =>
  `${prefix}-${String(index + 1).padStart(2, '0')}`

/** Conclusion of one case of the reviewer. A failure needs a reproduction. */
function statusOf(results: CaseResult[]): Outcome | 'pending' | 'analysis' {
  const [first, second] = results.map((result) => result.status)
  if (first === undefined) return 'pending'
  if (first !== 'failed') return first
  if (second === undefined) return 'analysis'
  return second === 'failed' ? 'failed' : 'unknown'
}

/** Cases that the reviewer wrote, with what the laboratory returned. */
export function reviewCasesOf(store: Store, attempt: string): CaseView[] {
  const accepted = turnsOf(store, attempt).find((turn) => turn.answer?.task === 'challenge')
  if (accepted?.answer?.task !== 'challenge') return []
  const results = resultsOf(store, attempt)
  return accepted.answer.cases.map((item, index) => {
    const spec = specOf(item, caseId('RV', index), 'Revisor')
    const own = results.filter((result) => result.caseId === spec.id)
    const status = statusOf(own)
    const reason = own.at(-1)?.evidence.inconclusive ?? 'Não se repetiu.'
    return { spec, status, results: own, note: status === 'unknown' ? reason : '' }
  })
}
