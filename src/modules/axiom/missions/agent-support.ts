/* Conclusions that the evidence of a real investigation does not support become unknown. */
import { verifies } from './agent-reference.js'
import type { Attempt } from './store-attempts.js'
import { type CaseRow, casesOf, resultsOf, saveCase } from './store-records.js'
import { ticketSpec } from './views.js'
import { log, type Ports } from './worker-context.js'
import { specsOf } from './worker-run.js'

/** Concluded cases whose own checks contradict the rules, or go beyond them. */
export function unsupportedCases(ports: Ports, attempt: Attempt): CaseRow[] {
  const weak = resultsOf(ports.store, attempt.id).filter((result) => result.evidence.unsupported)
  return casesOf(ports.store, attempt.id).flatMap((row) => {
    const found = weak.find(
      (result) => result.caseId === row.caseId && result.status === row.status,
    )
    if (!found || row.status === 'unknown') return []
    return [{ ...row, status: 'unknown', note: found.evidence.caution ?? '' }]
  })
}

/** Text of an approved rule or acceptance criterion cited by a case. */
function sentenceOf(ports: Ports, attempt: Attempt, basis: string): string {
  const { criteria } = ticketSpec(ports, attempt.ticketNumber)
  const rule = ports.catalog.rules(attempt.ticketNumber).find((entry) => entry.id === basis)
  return rule?.text ?? criteria[Number(basis.replace('aceite-', '')) - 1] ?? ''
}

/**
 * Cases that cite something that no case of the attempt checked. One case may explore freely, as
 * long as another one checks what both cite.
 */
export function unverifiedCases(ports: Ports, attempt: Attempt): CaseRow[] {
  const specs = specsOf(ports, attempt)
  const rows = casesOf(ports.store, attempt.id)
  const programs = rows.flatMap((row) => specs.get(row.caseId)?.program ?? [])
  return rows.flatMap((row) => {
    const basis = specs.get(row.caseId)?.rule ?? ''
    const sentence = sentenceOf(ports, attempt, basis)
    if (programs.some((program) => verifies(program, sentence))) return []
    const note = `Passou, mas nenhum caso verificou o que ${basis} pede. Isso não sustenta aprovação.`
    return [{ ...row, status: 'unknown', note }]
  })
}

/** Record the cases that lost their conclusion, with the reason. */
export function lowerCases(ports: Ports, attempt: Attempt, rows: CaseRow[]): void {
  for (const row of rows) {
    saveCase(ports.store, attempt.id, row)
    log(ports, attempt, 'Motor', `${row.caseId} ficou sem conclusão. ${row.note}`)
  }
}
