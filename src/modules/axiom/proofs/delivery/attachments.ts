/* The files that a person may select, always from the proofs of the attempt under review. */
import { isRecord } from '../../../../context/safety.js'
import type { Proof, ProofMedia } from '../model.js'
import { protect } from '../protect.js'
import {
  type Execution,
  type GatheredCase,
  type Material,
  supporting,
  type Vault,
} from './material.js'
import type { DeliveryAttachment } from './model.js'
import { safeJson } from './privacy.js'

export interface Attachment extends Omit<DeliveryAttachment, 'selected'> {
  /** Name inside the package. */
  path: string
  title: string
  /** SHA-256 of the original in the vault. Empty for what is written at the export. */
  original: string
  /** Suggested before a person chooses. */
  suggested: boolean
  read: (vault: Vault) => Buffer
}

const kinds = { screenshot: 'image', video: 'video', trace: 'trace' } as const
const files = {
  screenshot: ['imagem', 'png'],
  video: ['video', 'webm'],
  trace: ['captura', 'json'],
} as const
const unavailable: Readonly<Record<Exclude<ProofMedia['state'], 'available'>, string>> = {
  expired: 'O prazo de guarda terminou.',
  removed: 'O arquivo foi apagado.',
  damaged: 'O arquivo foi alterado e não será usado.',
}

/** The bytes were read now and did not match what the person had reviewed. */
export class Unavailable extends Error {}

const marks: Readonly<Record<ProofMedia['mime'], string>> = {
  'image/png': '89504e47',
  'video/webm': '1a45dfa3',
  'application/json': '',
}

function readMedia(vault: Vault, attempt: string, media: ProofMedia): Buffer {
  const opened = vault.open(attempt, media.id)
  if (opened.state !== 'available') throw new Unavailable(opened.reason)
  const { body } = opened
  if (!body.toString('hex', 0, 4).startsWith(marks[media.mime]))
    throw new Unavailable('O conteúdo de um anexo não corresponde ao tipo dele.')
  if (media.kind !== 'trace') return body
  const trace: unknown = JSON.parse(body.toString('utf8'))
  if (!isRecord(trace)) throw new Unavailable('Registro de captura inválido.')
  // The raw trace also contains API and step data. Each has its own explicit selection.
  const { schema, caseId, role, round, purpose, version, base, status, started, ended, viewport } =
    trace
  return Buffer.from(
    safeJson({
      schema,
      caseId,
      role,
      round,
      purpose,
      version,
      base,
      status,
      started,
      ended,
      viewport,
    }),
  )
}

interface Place {
  proof: Proof
  /** Folder in the package. */
  folder: string
  title: string
  /** Suggest every picture, or only the one that shows the result. */
  pictures: 'all' | 'result'
  suggested: boolean
}

function mediaOf({ proof, folder, title, pictures, suggested }: Place): Attachment[] {
  const screens = proof.media.filter((media) => media.kind === 'screenshot')
  const result = screens.toSorted((left, right) => left.step - right.step).at(-1)
  const counts = new Map<string, number>()
  return proof.media.map((media) => {
    const [name, extension] = files[media.kind]
    const number = (counts.get(name) ?? 0) + 1
    counts.set(name, number)
    return {
      id: media.id,
      caseId: proof.caseId,
      label: `${title}: ${protect(media.label)}`,
      title: protect(media.label),
      kind: kinds[media.kind],
      bytes: media.bytes,
      available: media.state === 'available',
      note: media.state === 'available' ? '' : unavailable[media.state],
      path: `${folder}/${name}-${String(number).padStart(2, '0')}.${extension}`,
      original: media.sha256,
      suggested:
        suggested && (media.kind !== 'screenshot' || pictures === 'all' || media === result),
      read: (vault) => readMedia(vault, proof.attempt, media),
    }
  })
}

function written(place: Place, kind: 'steps' | 'api', value: unknown): Attachment {
  const { proof, folder, title } = place
  const body = Buffer.from(safeJson(value))
  const [label, name] =
    kind === 'steps'
      ? ['Passos, com os registros antes e depois', 'passos']
      : ['Chamadas da API local', 'chamadas-api']
  return {
    id: `${proof.id}-${kind}`,
    caseId: proof.caseId,
    label: `${title}: ${label}`,
    title: label,
    kind,
    bytes: body.length,
    available: true,
    note: '',
    path: `${folder}/${name}.json`,
    original: '',
    suggested: true,
    read: () => body,
  }
}

function stepsOf(proof: Proof) {
  return proof.steps.map(({ exchanges: _exchanges, ...step }) => step)
}

function executionFiles(item: GatheredCase, { proof, result }: Execution): Attachment[] {
  if (!proof || item.tampered) return []
  const role = result.role === 'reviewer' ? 'revisor' : 'executor'
  // A difference that came back is only a failure when the case ends as one.
  const again = item.status === 'failed' ? ' (reprodução da falha)' : ' (repetição do teste)'
  const place: Place = {
    proof,
    folder: `casos/${proof.caseId}/${role}-${result.round}`,
    title: `${proof.caseId}, ${result.agent}, execução ${result.round}${proof.reproduces && again}`,
    // The first failure is shown step by step. Repetitions and approvals show the result.
    pictures: item.status === 'failed' && supporting(item)[0]?.result === result ? 'all' : 'result',
    // Every repetition of a failure matters. One execution is enough to show that a case passed.
    suggested: item.status === 'failed' || supporting(item).at(-1)?.result === result,
  }
  const calls = proof.steps.flatMap((step) =>
    step.exchanges.map((exchange) => ({ passo: step.index, ...exchange })),
  )
  return [
    ...mediaOf(place),
    written(place, 'steps', { preparacao: proof.preparation, passos: stepsOf(proof) }),
    ...(calls.length > 0 ? [written(place, 'api', calls)] : []),
  ]
}

/** Every attachment of the attempt, in the order of the cases and executions. */
export const attachmentsOf = ({ cases }: Material): Attachment[] =>
  cases.flatMap((item) => item.executions.flatMap((entry) => executionFiles(item, entry)))
