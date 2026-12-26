import { redact } from '../../../../context/safety.js'
import type { LabReader, Sale } from '../../missions/model.js'
import type { Query, SaleRecords } from './model.js'

/** Shown instead of a text that looks private. */
export const hiddenText = '[texto ocultado]'

const privateText = [
  /[a-z][\w+.-]*:\/\//i,
  /[^\s@]+@[^\s@]+\.[^\s@]+/,
  /\b(?:senha|chave|credencial|segredo|token)\b\s*[:=]/i,
  // Card and document numbers, with or without separators.
  /(?:\d[ .-]?){12,}\d/,
  /\b\d{3}\.?\d{3}\.?\d{3}-\d{2}\b/,
  // A long run that mixes letters and digits is more likely a key than a word.
  /(?=[\w+/=-]*\d)(?=[\w+/=-]*[a-z])[\w+/=-]{24,}/i,
]

/** Text of a test, or a mask when any part of it looks like a credential or personal data. */
export function publicText(text: string): string {
  const risky = redact(text) !== text || privateText.some((pattern) => pattern.test(text))
  return risky ? hiddenText : text.slice(0, 1000)
}

const entry = ({ id, cents, time }: { id: string; cents: number; time: string }) => ({
  id,
  cents,
  time,
})

/** Copy the records of a sale, field by field. */
export function recordsOf(reader: LabReader, sale: Sale): SaleRecords {
  const movements = reader.movements(sale.id)
  return {
    sale: sale.id,
    payment: sale.payment,
    state: sale.state,
    cents: sale.cents,
    balance: movements.reduce((total, movement) => total + movement.cents, 0),
    date: sale.date,
    installments: sale.installments.map((item) => item.cents),
    note: publicText(sale.note),
    refunds: reader.refunds(sale.payment).map(entry),
    movements: movements.map(entry),
    history: reader.history(sale.id).map(({ time, text }) => ({ time, text: publicText(text) })),
    receipts: reader.receipts(sale.id).map(({ id, time }) => ({ id, time })),
  }
}

/** The same reader, which also remembers each different search and period. */
export function watchReader(reader: LabReader): { reader: LabReader; queries: Query[] } {
  const queries: Query[] = []
  const seen = new Set<string>()
  const remember = (query: Query) => {
    const key = JSON.stringify(query)
    if (seen.has(key)) return
    seen.add(key)
    queries.push(query)
  }
  const watched: LabReader = {
    sale: (id) => reader.sale(id),
    refunds: (payment) => reader.refunds(payment),
    movements: (sale) => reader.movements(sale),
    history: (sale) => reader.history(sale),
    receipts: (sale) => reader.receipts(sale),
    search(text) {
      remember({ kind: 'search', text })
      return reader.search(text)
    },
    salesBetween(from, to) {
      remember({ kind: 'period', from, to })
      return reader.salesBetween(from, to)
    },
  }
  return { reader: watched, queries }
}
