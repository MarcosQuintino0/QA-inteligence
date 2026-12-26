/* Gathers the evidence of exactly one attempt. A proof that does not match its result is left out. */
import { isDeepStrictEqual } from 'node:util'

import {
  type AttemptView,
  type CaseResult,
  type CaseView,
  type Outcome,
  Refusal,
} from '../../missions/model.js'
import type { Proof } from '../model.js'
import { protect } from '../protect.js'
import type { DeliveryDesk } from './model.js'

export type Vault = NonNullable<DeliveryDesk['proofs']>

export interface Execution {
  result: CaseResult
  /** Absent when this execution was not recorded. */
  proof: Proof | undefined
}
export interface GatheredCase {
  view: CaseView
  status: Outcome
  /** Written by the reviewer, outside of the plan. */
  extra: boolean
  executions: Execution[]
  /** The stored evidence does not match its record, so it supports nothing. */
  tampered: boolean
  /** The rules do not back what the case expected, so its difference is not a failure. */
  unsupported: boolean
}
export interface Material {
  attempt: AttemptView
  cases: GatheredCase[]
}

const outcomes = ['passed', 'failed'] as const

/** Executions of different attempts never mix, even with the same case and round. */
function matches(attempt: AttemptView, result: CaseResult, proof: Proof): boolean {
  return (
    proof.state === 'complete' &&
    proof.attempt === attempt.id &&
    proof.version === attempt.version &&
    proof.generation === attempt.generation &&
    proof.caseId === result.caseId &&
    proof.role === result.role &&
    proof.round === result.round &&
    proof.evidenceDigest === result.digest
  )
}

function gather(attempt: AttemptView, view: CaseView, extra: boolean, proofs: Proof[]) {
  const executions = view.results.map((result) => ({
    result,
    proof: proofs.find((proof) => matches(attempt, result, proof)),
  }))
  // The mission checks the digest of every result and writes this sentence when one differs.
  const changed = `A evidência de ${view.spec.id} não confere`
  const tampered =
    attempt.limits.some((limit) => limit.startsWith(changed)) ||
    executions.some(
      ({ result, proof }) =>
        proof !== undefined && protect(proof.observed) !== protect(result.evidence.observed),
    )
  const unsupported = view.results.some(({ evidence }) => evidence.unsupported === true)
  const status =
    tampered || unsupported ? undefined : outcomes.find((outcome) => outcome === view.status)
  return { view, extra, executions, tampered, unsupported, status: status ?? ('unknown' as const) }
}

/** The vault, or a refusal when the capability is off. */
export function vaultOf(desk: DeliveryDesk): Vault {
  if (!desk.proofs) throw new Refusal('As provas não estão ligadas neste painel.')
  return desk.proofs
}

/** Everything that supports the delivery of an attempt. */
export function materialOf(desk: DeliveryDesk, id: string): Material | undefined {
  const attempt = desk.attempt(id)
  if (!attempt || !desk.proofs) return undefined
  const proofs = desk.proofs.of(id)
  return {
    attempt,
    cases: [
      ...attempt.cases.map((view) => gather(attempt, view, false, proofs)),
      ...(attempt.reviewCases ?? []).map((view) => gather(attempt, view, true, proofs)),
    ],
  }
}

/** The material of an attempt that must exist. */
export function needMaterial(desk: DeliveryDesk, id: string): Material {
  vaultOf(desk)
  const material = materialOf(desk, id)
  if (!material) throw new Refusal('Não encontrei essa investigação.')
  return material
}

/** Same rule, steps and checks. The reviewer numbers its cases again in every attempt. */
export function sameTest(one: GatheredCase, other: GatheredCase): boolean {
  const [left, right] = [one.view.spec, other.view.spec]
  if (left.rule !== right.rule) return false
  if (left.program === undefined && right.program === undefined) return left.id === right.id
  return isDeepStrictEqual(left.program, right.program)
}

/**
 * Failures that do not answer the ticket: the ones that only the reviewer found and, in a retest,
 * the ones that had not failed before. A reviewer that repeats a planned failure adds nothing.
 */
export function additionalFailures(material: Material, origin: Material | undefined): string[] {
  const failed = material.cases.filter((item) => item.status === 'failed')
  const planned = failed.filter((item) => !item.extra)
  // Nobody knows whether a case with altered evidence had failed, so it is not a new finding.
  const before = origin?.cases.filter((item) => item.status === 'failed' || item.tampered)
  return failed
    .filter((item) =>
      item.extra
        ? !planned.some((other) => sameTest(item, other))
        : before !== undefined && !before.some((other) => other.view.spec.id === item.view.spec.id),
    )
    .map((item) => item.view.spec.id)
}

/** Cases of the reviewer that ended without a conclusion: neither a failure nor an approval. */
export const openReviews = ({ cases }: Material): string[] =>
  cases.filter((item) => item.extra && item.status === 'unknown').map(({ view }) => view.spec.id)

/**
 * Whether the rules back every check of the case. The engine cautions about each check of a
 * program that they do not back, even when another check of the same case proves a defect.
 */
export const backed = (item: GatheredCase): boolean =>
  item.view.spec.program === undefined ||
  item.executions.every(({ result }) => result.evidence.caution === undefined)

/** Executions that support the status of the case. */
export const supporting = ({ status, executions }: GatheredCase) =>
  executions.filter(({ result }) => result.status === status)

/**
 * Whether two or more executions, each one with its own data, reached the same conclusion and
 * none disagreed. A case that the rules do not back has no conclusion to confirm.
 */
export function confirmed({ attempt }: Material, item: GatheredCase): boolean {
  return (
    attempt.status === 'ended' &&
    item.status !== 'unknown' &&
    item.executions.length > 1 &&
    supporting(item).length === item.executions.length &&
    new Set(item.executions.map(({ result }) => result.evidence.subject)).size > 1
  )
}
