/*
 * What the approved rules of the synthetic product require after the steps of a case. It depends
 * on the closed language of steps and checks, never on a ticket, a version or a known defect.
 */
import type { CaseProgram, ProgramCheck, ProgramStep } from './agent-model.js'
import type { Evidence } from './model.js'
import { money } from './money.js'

export type CheckValue = ProgramCheck['expected']

/** One check after it was read in the laboratory. */
export interface CheckReading {
  label: string
  expected: string
  observed: string
  /** Whether the rules accept each value. Undefined means that they say nothing about it. */
  expectedAllowed: boolean | undefined
  observedAllowed: boolean | undefined
}

/** One sale as the rules want it at the end of the steps. */
interface Required {
  cents: number
  installments: number
  date: string
  note: string
  cancelled: boolean
  receipts: number
}

/** Fold the letter case, which the product must ignore. */
export const folded = (value: string) => value.toLocaleLowerCase('pt-BR')

function requiredOf(steps: readonly ProgramStep[], sale: string): Required {
  const state = { cents: 0, installments: 1, date: '', note: '', cancelled: false, receipts: 0 }
  for (const step of steps.filter((entry) => entry.sale === sale)) {
    if (step.action === 'create-sale') {
      const { cents, installments, date } = step
      Object.assign(state, { cents, installments, date })
    } else if (step.action === 'edit-note') state.note = step.note
    else if (step.action === 'send-receipt') state.receipts += 1
    else state.cancelled = true
  }
  return state
}

/** The rules name what the history registers, but not the exact words of each line. */
function historyOf(state: Required, text: string): boolean | undefined {
  const wanted = folded(text)
  const registered = ['cancelamento', 'solicitação de estorno']
  if (wanted.length >= 5 && registered.some((name) => name.includes(wanted))) return state.cancelled
  const value = folded(money(state.cents))
  const isValue = wanted === value || wanted === value.replace('r$ ', '')
  return state.cancelled && isValue ? true : undefined
}

type Fixed = Exclude<ProgramCheck, { check: 'installments' }>

/** The only value that the rules accept, or undefined when they do not define one. */
function valueOf(check: Fixed, state: Required, id: string): CheckValue | undefined {
  switch (check.check) {
    case 'refund-count':
    case 'credit-count':
      return state.cancelled ? 1 : 0
    case 'refund-total':
      return state.cancelled ? state.cents : 0
    case 'balance':
      return state.cancelled ? 0 : state.cents
    case 'receipt-count':
      return state.receipts
    case 'sale-state':
      return state.cancelled ? 'cancelled' : 'paid'
    case 'note':
      return state.note
    case 'in-period':
      return check.from <= state.date && state.date <= check.to
    case 'found-by-search':
      return [state.note, id].some((entry) => folded(entry).includes(folded(check.text)))
    case 'history-contains':
      return historyOf(state, check.text)
  }
}

/** Build the judge of the values of one check. `id` is the number that the sale received. */
export function referenceOf(steps: readonly ProgramStep[], check: ProgramCheck, id = '') {
  const state = requiredOf(steps, check.sale)
  return (value: CheckValue): boolean | undefined => {
    if (check.check === 'installments')
      // The rule asks for the sum. It does not tell which installment takes the remainder.
      return (
        Array.isArray(value) &&
        value.length === state.installments &&
        value.reduce((sum, cents) => sum + cents, 0) === state.cents
      )
    const required = valueOf(check, state, id)
    return required === undefined ? undefined : value === required
  }
}

const differs = (reading: CheckReading) => reading.expected !== reading.observed

/** A difference proves a defect only when the rules accept one side and refuse the other. */
const provesDefect = (reading: CheckReading) =>
  differs(reading) && reading.expectedAllowed === true && reading.observedAllowed === false

const isWeak = (reading: CheckReading) =>
  differs(reading) ? !provesDefect(reading) : reading.expectedAllowed === false

function weakness({ label, expected, expectedAllowed }: CheckReading): string {
  if (expectedAllowed === false)
    return `${label}: o esperado "${expected}" não é o que as regras pedem.`
  if (expectedAllowed) return `${label}: as regras também aceitam o valor obtido.`
  return `${label}: as regras não definem esse resultado.`
}

/** Tell whether the comparison supports a conclusion, and which checks do not. */
export function supportOf(readings: CheckReading[]): Pick<Evidence, 'caution' | 'unsupported'> {
  const weak = readings.filter(isWeak)
  if (weak.length === 0) return {}
  const caution = `Verificação que não sustenta conclusão. ${weak.map(weakness).join(' ')}`
  return readings.some(provesDefect) ? { caution } : { caution, unsupported: true }
}

type CheckName = ProgramCheck['check']

/** What a sentence of a rule is about. The first match wins: the others are only its context. */
const subjects: readonly (readonly [RegExp, readonly CheckName[]])[] = [
  [/busca/i, ['found-by-search']],
  [/histórico/i, ['history-contains']],
  [/saldo|extrato/i, ['balance', 'credit-count']],
  [/comprovante/i, ['receipt-count']],
  [/parcelas/i, ['installments']],
  [/período|\bdatas?\b/i, ['in-period']],
  [/estorno/i, ['refund-count', 'refund-total']],
  [/observação|salvo/i, ['note']],
]

/** Whether the sale went through the event that the sentence describes. */
function happened(sentence: string, state: Required): boolean {
  if (/estorno|cancel|crédito/i.test(sentence)) return state.cancelled
  return !/editar|edição/i.test(sentence) || state.note !== ''
}

/**
 * Whether a case really checks what a rule or criterion says. An absence, such as no refund for
 * a sale that was never cancelled, does not.
 */
export function verifies({ steps, checks }: CaseProgram, sentence: string): boolean {
  const names = subjects.find(([pattern]) => pattern.test(sentence))?.[1] ?? []
  return checks.some((check) => {
    const { expected } = check
    const absence = expected === false || (expected === 0 && check.check !== 'balance')
    return (
      names.includes(check.check) &&
      !absence &&
      happened(sentence, requiredOf(steps, check.sale)) &&
      referenceOf(steps, check)(expected) === true
    )
  })
}
