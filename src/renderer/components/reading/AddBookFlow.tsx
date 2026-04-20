import React from 'react'
import { useReadingStore, type AddBookFlowState } from '../../stores/readingStore'
import { CircleNotch, CheckCircle, Warning, FileText, Sparkle, BookOpen, PaperPlaneTilt } from '@phosphor-icons/react'

const STAGE_LABELS: Record<AddBookFlowState['stage'], string> = {
  idle: 'Idle',
  picking: 'Picking an EPUB…',
  form: 'Book details',
  converting: 'Converting EPUB to markdown',
  splitting: 'Splitting into chapters',
  split_complete: 'Chapters ready',
  annotating: 'Pre-annotating with Claude',
  ready: 'Ready',
  failed: 'Failed',
}

export function AddBookFlow() {
  const add = useReadingStore((s) => s.addBook)
  const cancel = useReadingStore((s) => s.cancelAddBook)
  const setField = useReadingStore((s) => s.setAddBookField)
  const submit = useReadingStore((s) => s.submitAddBook)

  const isForm = add.stage === 'form'
  const isRunning = ['converting', 'splitting', 'split_complete', 'annotating'].includes(add.stage)
  const isReady = add.stage === 'ready'
  const isFailed = add.stage === 'failed'

  return (
    <div className="addbook-root" role="dialog" aria-modal="true">
      <div className="addbook-card">
        <h2 className="addbook-title">Add a book</h2>

        {add.stage === 'picking' && (
          <div className="addbook-body">
            <div className="addbook-inline">
              <CircleNotch size={16} className="addbook-spinner" /> Opening file picker…
            </div>
          </div>
        )}

        {isForm && (
          <>
            <div className="addbook-body">
              <div className="addbook-field">
                <div className="addbook-label">EPUB</div>
                <div className="addbook-path">{add.epubPath}</div>
              </div>
              <FormField
                label="Title"
                placeholder="The Bitcoin Standard"
                value={add.titleDraft}
                onChange={(v) => setField('titleDraft', v)}
              />
              <FormField
                label="Author"
                placeholder="Saifedean Ammous"
                value={add.authorDraft}
                onChange={(v) => setField('authorDraft', v)}
              />
              <FormField
                label="Slug"
                placeholder="bitcoin-standard-ammous"
                value={add.slugDraft}
                onChange={(v) => setField('slugDraft', v.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                hint="lowercase letters, numbers, and dashes only"
              />
            </div>
            <div className="addbook-actions">
              <button className="addbook-btn addbook-btn-secondary" onClick={cancel}>Cancel</button>
              <button
                className="addbook-btn addbook-btn-primary"
                onClick={() => void submit()}
                disabled={!add.titleDraft || !add.authorDraft || !add.slugDraft}
              >
                <PaperPlaneTilt size={12} weight="fill" style={{ marginRight: 6 }} />
                Start ingest
              </button>
            </div>
          </>
        )}

        {isRunning && <LoadingAnimation stage={add.stage} current={add.current} total={add.total} message={add.message} />}

        {isReady && (
          <div className="addbook-body addbook-success">
            <CheckCircle size={28} weight="duotone" style={{ color: '#5A9E6A' }} />
            <div style={{ marginTop: 12, fontSize: 14 }}>{add.message || 'Ready.'}</div>
          </div>
        )}

        {isFailed && (
          <div className="addbook-body addbook-error">
            <Warning size={28} weight="duotone" style={{ color: '#B53E3E' }} />
            <div style={{ marginTop: 12, fontSize: 13 }}>{add.error ?? 'Something went wrong.'}</div>
            <div className="addbook-actions" style={{ marginTop: 20 }}>
              <button className="addbook-btn addbook-btn-secondary" onClick={cancel}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function FormField({ label, value, placeholder, onChange, hint }: {
  label: string
  value: string
  placeholder: string
  onChange: (v: string) => void
  hint?: string
}) {
  return (
    <div className="addbook-field">
      <label className="addbook-label">{label}</label>
      <input
        className="addbook-input"
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      {hint && <div className="addbook-hint">{hint}</div>}
    </div>
  )
}

function LoadingAnimation({ stage, current, total, message }: {
  stage: AddBookFlowState['stage']
  current: number
  total: number
  message: string
}) {
  const stageIndex: Record<string, number> = {
    converting: 0,
    splitting: 1,
    split_complete: 1,
    annotating: 2,
  }
  const currentStageIdx = stageIndex[stage] ?? 0
  const annotatePct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0

  // Tick every 500ms so elapsed + ETA stay live.
  const [, setNow] = React.useState(0)
  React.useEffect(() => {
    const id = window.setInterval(() => setNow((n) => n + 1), 500)
    return () => window.clearInterval(id)
  }, [])

  const startedAt = useReadingStore((s) => s.addBook.startedAt)
  const annotateStartedAt = useReadingStore((s) => s.addBook.annotateStartedAt)
  const elapsed = startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0

  // ETA only makes sense once annotating is underway and at least one
  // chapter has finished. Extrapolate linearly from chapters-per-second.
  let eta: number | null = null
  if (stage === 'annotating' && annotateStartedAt && current > 0 && total > 0) {
    const annElapsed = (Date.now() - annotateStartedAt) / 1000
    const perChapter = annElapsed / current
    const remaining = total - current
    eta = Math.max(0, Math.round(perChapter * remaining))
  }

  return (
    <div className="addbook-body">
      <div className="addbook-stages">
        <StagePip active={currentStageIdx >= 0} done={currentStageIdx > 0} Icon={FileText} label="Convert" />
        <div className={`addbook-stage-line ${currentStageIdx > 0 ? 'is-done' : ''}`} />
        <StagePip active={currentStageIdx >= 1} done={currentStageIdx > 1} Icon={BookOpen} label="Split" />
        <div className={`addbook-stage-line ${currentStageIdx > 1 ? 'is-done' : ''}`} />
        <StagePip active={currentStageIdx >= 2} done={stage === 'ready'} Icon={Sparkle} label="Annotate" />
      </div>

      <div className="addbook-status">
        {STAGE_LABELS[stage]}
        {stage === 'annotating' && total > 0 && (
          <span className="addbook-status-count"> · {current}/{total} chapters</span>
        )}
      </div>

      {stage === 'annotating' && total > 0 && (
        <div className="addbook-bar">
          <div className="addbook-bar-fill" style={{ width: `${annotatePct}%` }} />
        </div>
      )}
      {(stage === 'converting' || stage === 'splitting') && (
        <div className="addbook-bar addbook-bar-indeterminate">
          <div className="addbook-bar-fill-indeterminate" />
        </div>
      )}

      <div className="addbook-timing">
        <span>elapsed {formatDuration(elapsed)}</span>
        {eta != null && <span className="addbook-eta">· ~{formatDuration(eta)} remaining</span>}
      </div>

      {message && <div className="addbook-message">{message}</div>}
    </div>
  )
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`
  const h = Math.floor(m / 60)
  const mm = m % 60
  return mm ? `${h}h ${mm}m` : `${h}h`
}

function StagePip({ active, done, Icon, label }: {
  active: boolean
  done: boolean
  Icon: typeof FileText
  label: string
}) {
  const cls = done ? 'is-done' : active ? 'is-active' : ''
  return (
    <div className={`addbook-stage-pip ${cls}`}>
      <div className="addbook-stage-bubble">
        {done ? <CheckCircle size={18} weight="fill" /> : <Icon size={18} weight="duotone" />}
      </div>
      <div className="addbook-stage-label">{label}</div>
    </div>
  )
}
