/*
 * Recording of one execution of Mercado Demo. The page of the product sends the operations of the
 * case with real clicks. The recording never decides whether an operation happens: it happens
 * once, with or without the browser.
 */
import { mkdir, readdir } from 'node:fs/promises'

import { openBrowser } from '../failure-lab/runner.js'
import type { LabOperation, LabReader, LabReceipt } from '../missions/model.js'
import { Batch } from './capture/gate.js'
import type {
  CaptureOptions,
  CaptureReport,
  CaptureResult,
  CaptureStep,
  Query,
  SaleRecords,
  StepKind,
} from './capture/model.js'
import { recordsOf, watchReader } from './capture/records.js'
import {
  fitsPage,
  hidesQuery,
  hidesText,
  labelOf,
  queryLabel,
  showQuery,
  showResult,
  showSale,
  showWrite,
} from './capture/scenes.js'
import { ProductServer } from './capture/server.js'
import { type Caption, keepJson, type RunTag, Stage, viewport, within } from './capture/stage.js'

/** Readings that the page repeats at the end, at most. */
const maxReadings = 4

interface CaptureSession {
  /** Give it to the scenario, so that the page can repeat its searches. */
  readonly reader: LabReader
  /** Send one step through the page. `send` runs exactly once and its error is passed on. */
  perform(operations: LabOperation[], send: () => Promise<LabReceipt[]>): Promise<LabReceipt[]>
  /** Show the sales of operations that had already happened, without sending anything. */
  revisit(receipts: LabReceipt[]): Promise<void>
  /** Close the page, the server and the video. A second call gives the same report. */
  finish(result?: CaptureResult): Promise<CaptureReport>
}

/** Execution identified only by data of the engine, never by the text of a ticket. */
function tagOf({ caseId, version, base, role, round, purpose }: CaptureOptions): RunTag {
  const who = role === 'reviewer' ? 'Revisor' : 'Executor'
  const repeats = purpose === 'reproduction'
  return {
    run: repeats ? `Repetição · execução ${round} · dados novos` : `Execução ${round}`,
    repeats,
    about: `Teste ${caseId} · versão ${version} · base ${base} · ${who}`,
  }
}

/** First caption, already in the first frame of the video. */
const openingOf = ({ caseId, purpose }: CaptureOptions): Caption =>
  purpose === 'reproduction'
    ? {
        text: `Repetição do teste ${caseId} depois de uma falha`,
        detail: 'Outra execução, com dados criados agora. Não é a gravação da primeira falha.',
      }
    : { text: `Início do teste ${caseId} no sistema de vendas` }

class Capture implements CaptureSession {
  readonly reader: LabReader
  private readonly queries: Query[]
  private readonly tag: RunTag
  /** Simultaneous cancellations that the page sent, for the last caption. */
  private readonly together: string[] = []
  private readonly started = new Date().toISOString()
  private readonly deadline: number
  private readonly steps: CaptureStep[] = []
  private readonly gaps = new Set<string>()
  private readonly sales = new Set<string>()
  private readonly server: ProductServer
  private stage: Stage | undefined
  private media: CaptureReport['media'] = []
  private report: Promise<CaptureReport> | undefined

  constructor(private readonly options: CaptureOptions) {
    const watched = watchReader(options.reader)
    this.reader = watched.reader
    this.queries = watched.queries
    this.tag = tagOf(options)
    this.deadline = Date.now() + (options.limitMs ?? 150_000)
    this.server = new ProductServer(options.reader, options.version)
  }

  /** Open the page. A failure leaves the session usable, without images. */
  async open(): Promise<void> {
    try {
      const { folder } = this.options
      await mkdir(folder, { recursive: true, mode: 0o700 })
      if ((await readdir(folder)).length > 0) throw new Error('The capture folder is not empty')
      await this.server.start()
      const stage = await this.launch()
      this.stage = stage
      if (this.options.video === false) this.gaps.add('O vídeo está desligado nas preferências.')
      await within(this.begin(stage), this.stepLimit(), this.options.signal)
    } catch {
      this.gaps.add('Nenhuma tela foi gravada, porque o navegador não abriu. O teste continuou.')
      await this.leave()
    }
  }
  private async launch(): Promise<Stage> {
    const opening = (this.options.openBrowser ?? openBrowser)()
    try {
      const browser = await within(opening, 45_000, this.options.signal)
      return await Stage.open(browser, this.server, this.options)
    } catch (error) {
      // A browser that opens too late must not stay behind.
      opening.then((browser) => browser.close()).catch(() => undefined)
      throw error
    }
  }
  private async begin(stage: Stage): Promise<void> {
    await stage.visit('/vendas')
    await stage.caption(this.tag, openingOf(this.options))
    if (this.options.video !== false && !(await stage.record()))
      this.gaps.add('O vídeo não foi gravado neste computador. As imagens foram mantidas.')
    await stage.read(1500)
  }

  async perform(
    operations: LabOperation[],
    send: () => Promise<LabReceipt[]>,
  ): Promise<LabReceipt[]> {
    if (this.report) return send()
    const batch = new Batch(operations, send)
    const [first] = operations
    const step = this.step(first?.kind ?? 'review', labelOf(operations))
    const known = first && first.kind !== 'create-sale' ? first.sale : undefined
    this.fill(step, 'before', known)
    if (hidesText(operations)) this.gaps.add('Um texto do teste foi ocultado na gravação.')
    if (fitsPage(operations)) await this.film(step, batch, known)
    else this.gaps.add('Uma ação não cabe em um clique da tela e foi feita sem imagem.')
    try {
      const receipts = await batch.settle()
      for (const receipt of receipts) this.sales.add(receipt.sale)
      this.fill(step, 'after', known ?? receipts[0]?.sale)
      return receipts
    } catch (error) {
      this.fill(step, 'after', known)
      throw error
    } finally {
      this.server.open(undefined)
      this.end(step)
    }
  }

  /** Let the page send a batch. The caller settles it, whatever happens here. */
  private async film(step: CaptureStep, batch: Batch, known: string | undefined): Promise<void> {
    this.server.open(batch)
    const read = async () => {
      const receipts = await batch.settle().catch(() => [])
      return this.records(known ?? receipts[0]?.sale)
    }
    step.shown = await this.show((stage) =>
      showWrite({ stage, tag: this.tag, step: step.index }, batch, read),
    )
    const { length } = batch.operations
    if (step.shown && length > 1)
      this.together.push(`${length} cancelamentos enviados ao mesmo tempo`)
  }

  async revisit(receipts: LabReceipt[]): Promise<void> {
    if (this.report) return
    for (const sale of new Set(receipts.map((receipt) => receipt.sale))) {
      this.sales.add(sale)
      await this.review(sale, `Conferir a venda ${sale}, sem reenviar a ação`)
    }
  }

  finish(result?: CaptureResult): Promise<CaptureReport> {
    this.report ??= this.conclude(result)
    return this.report
  }

  private async review(sale: string, label: string): Promise<void> {
    const step = this.step('review', label)
    this.fill(step, 'after', sale)
    const { after } = step
    if (after)
      step.shown = await this.show((stage) =>
        showSale({ stage, tag: this.tag, step: step.index }, after),
      )
    this.end(step)
  }
  private async repeat(query: Query): Promise<void> {
    if (hidesQuery(query)) {
      this.gaps.add('Uma busca do teste foi ocultada na gravação.')
      return
    }
    const step = this.step(query.kind, queryLabel(query))
    step.shown = await this.show((stage) =>
      showQuery({ stage, tag: this.tag, step: step.index }, query),
    )
    this.end(step)
  }

  private async conclude(result: CaptureResult | undefined): Promise<CaptureReport> {
    // With a single sale, the last page already shows it.
    if (this.sales.size > 1 && this.queries.length === 0)
      for (const sale of [...this.sales].slice(-maxReadings))
        await this.review(sale, `Conferir a venda ${sale}`)
    for (const query of this.queries.slice(0, maxReadings)) await this.repeat(query)
    if (this.queries.length > maxReadings)
      this.gaps.add(`Só as primeiras ${maxReadings} buscas do teste aparecem na tela.`)
    const step = Math.max(this.steps.length, 1)
    const together = [...new Set(this.together)].join(' e ')
    if (result)
      await this.show((stage) => showResult({ stage, tag: this.tag, step }, result, together))
    await this.leave()
    return this.write()
  }
  private async write(): Promise<CaptureReport> {
    const { started, steps } = this
    const shown = steps.length > 0 && steps.every((step) => step.shown)
    const filmed = this.media.some((item) => item.kind === 'video')
    const visible = filmed && shown ? 'recorded' : 'partial'
    const report: CaptureReport = {
      status: this.media.length > 0 ? visible : 'unavailable',
      gaps: [...this.gaps],
      started,
      ended: new Date().toISOString(),
      viewport,
      steps,
      media: this.media,
    }
    const { version, base, caseId, role, round, purpose, folder } = this.options
    const about = { schema: 1, caseId, role, round, purpose, version, base }
    const trace = await keepJson(folder, 'trace.json', { ...about, ...report }).catch(() => {
      report.gaps.push('O registro dos passos não foi gravado em arquivo.')
      return undefined
    })
    return trace ? { ...report, media: [...report.media, trace] } : report
  }

  /** Run a scene. After the first failure the page is closed, so nothing can click later. */
  private async show(scene: (stage: Stage) => Promise<void>): Promise<boolean> {
    const { stage } = this
    if (!stage) return false
    try {
      await within(scene(stage), this.stepLimit(), this.options.signal)
      return true
    } catch {
      this.gaps.add(this.interruption())
      await this.leave()
      return false
    }
  }
  private interruption(): string {
    const reason =
      Date.now() >= this.deadline ? 'atingiu o tempo limite' : 'foi interrompida pela tela'
    return `A gravação ${reason}. O teste continuou sem imagem a partir desse ponto.`
  }
  private stepLimit(): number {
    const patience = (this.options.patienceMs ?? 8000) * 5
    return Math.max(0, Math.min(patience, this.deadline - Date.now()))
  }
  /** Close the page and the server, keeping what was already recorded. */
  private async leave(): Promise<void> {
    const { stage } = this
    this.stage = undefined
    if (stage) {
      const filming = stage.position() !== undefined
      const kept = await stage.close().catch(() => false)
      if (filming && !kept) this.gaps.add('O vídeo ficou incompleto e foi descartado.')
      this.media = stage.media
    }
    this.server.close()
  }

  private step(kind: StepKind, label: string): CaptureStep {
    const started = new Date().toISOString()
    const videoMs = this.stage?.position()
    const step: CaptureStep = {
      index: this.steps.length + 1,
      kind,
      label,
      shown: false,
      started,
      ended: started,
      ...(videoMs !== undefined && { videoMs }),
      exchanges: [],
    }
    this.server.drain()
    this.steps.push(step)
    return step
  }
  private end(step: CaptureStep): void {
    step.ended = new Date().toISOString()
    step.exchanges = this.server.drain()
  }
  private fill(step: CaptureStep, side: 'before' | 'after', sale: string | undefined): void {
    const records = this.records(sale)
    if (records) step[side] = records
  }
  /** Read a sale. The recording must not fail a test that already gave its result. */
  private records(id: string | undefined): SaleRecords | undefined {
    if (id === undefined) return undefined
    try {
      const sale = this.options.reader.sale(id)
      return sale && recordsOf(this.options.reader, sale)
    } catch {
      this.gaps.add('Os registros de uma venda não puderam ser lidos para a gravação.')
      return undefined
    }
  }
}

/** Start recording one execution. It never throws: `finish` tells what could not be recorded. */
export async function beginCapture(options: CaptureOptions): Promise<CaptureSession> {
  const capture = new Capture(options)
  await capture.open()
  return capture
}
