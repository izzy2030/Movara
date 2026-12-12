// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
import { useEffect, useRef, useState } from 'react'
import type { EditorState } from '../state/editor-state'
import { api } from '../platform'
import { useStore } from '../state/store'
import { cancelExportJob, etaFromSamples, exportJobRunning, fmtLeft, type ExportKind } from '../export/job'
import { fmtClock } from '../export/renders'
import { Button, Icon, Tooltip, localizeMessage, useT, type IconName, type StringKey } from '../ui'

function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1e3))} KB`
}

/** Each kind of export: what it says while it runs and when it is done, its icon
 *  (phase 3c.4: the words of export/job.ts's EXPORT_TITLES in t(), Lucide icons). */
const KINDS: Record<ExportKind, { running: StringKey; done: StringKey; icon: IconName }> = {
  video: { running: 'win.export.video.running', done: 'win.export.video.done', icon: 'film' },
  sound: { running: 'win.export.sound.running', done: 'win.export.sound.done', icon: 'volume-2' },
  shorts: { running: 'win.export.shorts.running', done: 'win.export.shorts.done', icon: 'smartphone' },
  frame: { running: 'win.export.frame.running', done: 'win.export.frame.done', icon: 'camera' },
  srt: { running: 'win.export.srt.running', done: 'win.export.srt.done', icon: 'captions' },
  voiceset: { running: 'win.export.voiceset.running', done: 'win.export.voiceset.done', icon: 'captions' }
}

/**
 * The one export window: every export (the video, the sound, the Shorts, a
 * frame, the subtitles) shows here. While it runs: what it is doing now, a real percentage, the time
 * left and Cancel. At the end: where it went, Open folder, Play, Close.
 *
 * It used to be a card above the inspector's tabs (out of sight in the
 * Studio, and with no Cancel), while a frame or an SRT was saved with no
 * word at all.
 *
 * Its colour is its state: blue while it runs, green when done, red when it
 * failed, grey when cancelled (the stripe, the icon, the bar). The settings
 * are small chips, the encoder its own line, a note a warning line.
 * Closed, or left behind by a project opening, it fades out.
 */
export function ExportProgress(): JSX.Element | null {
  const live = useStore((s) => s.exportStatus)
  // The last card shown stays a moment after the job is cleared, fading out.
  const [shown, setShown] = useState<Job | null>(live)
  useEffect(() => {
    if (live) {
      setShown(live)
      return
    }
    const id = window.setTimeout(() => setShown(null), LEAVE_MS)
    return () => window.clearTimeout(id)
  }, [live])
  const job = live ?? shown
  if (!job) return null
  return <ExportCard job={job} leaving={!live} key={job.startedAt ?? 0} />
}

type Job = NonNullable<EditorState['exportStatus']>
/** How long the card takes to fade out (windows.css, .export-window.leaving). */
const LEAVE_MS = 220

const close = (): void => useStore.getState().setExportStatus(null)

function ExportCard({ job, leaving }: { job: Job; leaving: boolean }): JSX.Element {
  const t = useT()
  const [now, setNow] = useState(() => performance.now())
  const samples = useRef<[number, number][]>([])
  const running = !job.done
  useEffect(() => {
    if (!running || leaving) return
    const id = window.setInterval(() => setNow(performance.now()), 500)
    return () => window.clearInterval(id)
  }, [running, leaving])
  if (running) {
    const sec = (performance.now() - (job.startedAt ?? 0)) / 1000
    const last = samples.current[samples.current.length - 1]
    if (!last || job.progress !== last[1]) samples.current.push([sec, job.progress])
    if (samples.current.length > 400) samples.current.splice(0, samples.current.length - 400)
  }
  // Esc closes a finished window (never a running one: Cancel is a button).
  useEffect(() => {
    if (!job.done || leaving) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [job.done, leaving])

  const kind = job.kind ?? 'video'
  const words = KINDS[kind]
  // A finished job's time is fixed; a running one's counts up.
  const elapsed = job.startedAt ? Math.max(0, ((job.done ? job.endedAt ?? now : now) - job.startedAt) / 1000) : 0
  const pct = Math.max(0, Math.min(100, Math.floor(job.progress * 100)))
  const eta = running ? etaFromSamples([...samples.current, [elapsed, job.progress]]) : null
  const state = job.error ? 'failed' : job.cancelled ? 'cancelled' : job.done ? 'done' : 'running'
  const cancelling = running && (!!job.cancelling || !exportJobRunning())
  const title = state === 'failed' ? t('win.export.failed') : state === 'cancelled' ? t('win.export.cancelled') : state === 'done' ? t(words.done) : t(words.running)
  const icon: IconName = state === 'failed' ? 'triangle-exclamation-point' : state === 'cancelled' ? 'square' : state === 'done' ? 'circle-check' : words.icon
  const where = job.path ?? job.folder ?? job.target ?? ''
  // "1920 × 1080 · 30 fps · MP4 (H.264) · High": a chip each.
  const settings = job.detail ? localizeMessage(job.detail).split(' · ').filter(Boolean) : []
  if (job.lanes && job.lanes > 1) settings.push(t('renders.lanes.many', { n: job.lanes }))
  // "CPU encoder (faster in your exports here: …)": the name, then why.
  const encoder = job.encoder ? localizeMessage(job.encoder) : ''
  const [encName, encWhy] = /^(.*?) \((.*)\)$/.exec(encoder)?.slice(1) ?? [encoder, '']

  return (
    <div
      className={`export-window ${state}${leaving ? ' leaving' : ''}`}
      role={running ? 'progressbar' : 'status'}
      aria-live="polite"
      aria-label={running ? t('win.export.runningPct', { what: t(words.running), pct }) : title}
      aria-valuenow={running ? pct : undefined}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="ep-head">
        <span className="ep-icon" aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
        <div className="ep-words">
          <div className="ep-title">{title}</div>
          {where && (
            <Tooltip content={where}>
              <div className="ep-target">{where}</div>
            </Tooltip>
          )}
        </div>
        {running && <span className="ep-pct">{t('win.export.pct', { pct })}</span>}
      </div>
      {running && (
        <div className="ep-run">
          <div className="ep-step">
            <span className="ep-dot" aria-hidden="true" />
            <span className="ep-step-text">{localizeMessage(job.label)}</span>
          </div>
          <div className="ep-bar">
            <div style={{ width: `${pct}%` }} />
          </div>
          <div className="ep-times">
            <span className="ep-time" data-testid="export.elapsed">
              <Icon name="clock" size={12} />
              {t('win.export.soFar', { t: fmtLeft(elapsed) })}
            </span>
            {eta !== null ? (
              <span className="ep-time ep-eta">{t('win.export.eta', { left: fmtLeft(eta), at: fmtClock(Date.now() + eta * 1000, Date.now()) })}</span>
            ) : !cancelling && pct < 99 ? (
              <span className="ep-time ep-left">{t('win.export.working')}</span>
            ) : null}
          </div>
        </div>
      )}
      {job.error && <div className="ep-error">{localizeMessage(job.error)}</div>}
      {job.done && !job.error && !job.cancelled && (
        <div className="ep-facts">
          <span className="ep-fact ep-fact-time" data-testid="export.elapsed">
            <Icon name="clock" size={12} />
            {t('win.export.took', { t: fmtLeft(elapsed) })}
          </span>
          {job.bytes ? (
            <span className="ep-fact ep-fact-size" data-testid="export.done.size">
              <Icon name="hard-drive" size={12} />
              {fmtBytes(job.bytes)}
            </span>
          ) : null}
        </div>
      )}
      {!job.error && (settings.length > 0 || encoder) && (
        <div className="ep-about">
          {settings.length > 0 && (
            <div className="ep-chips ep-fact-detail">
              {settings.map((x, i) => (
                <span className="ep-chip" key={i}>
                  {x}
                </span>
              ))}
            </div>
          )}
          {encoder && (
            <div className={`ep-encoder ${job.encoderHw ? 'hw' : 'sw'}`} data-testid="export.card.encoder">
              <Icon name={job.encoderHw ? 'gpu' : 'cpu'} size={14} />
              <span>
                <b>{encName.charAt(0).toLocaleUpperCase() + encName.slice(1)}</b>
                {encWhy && <span className="ep-why"> · {encWhy}</span>}
              </span>
            </div>
          )}
        </div>
      )}
      {job.notes?.map((n, i) => (
        <div className="ep-note" key={i}>
          <Icon name="triangle-exclamation-point" size={13} />
          <span>{localizeMessage(n)}</span>
        </div>
      ))}
      <div className="ep-actions">
        {running ? (
          <Tooltip content={t('win.export.cancel.hint')}>
            <Button variant="danger" size="sm" icon={cancelling ? undefined : 'x'} onClick={cancelExportJob} disabled={cancelling || leaving}>
              {cancelling ? t('renders.cancelling') : t('win.cancel')}
            </Button>
          </Tooltip>
        ) : (
          <>
            {api && (job.path || job.folder) && !job.error && !job.cancelled && (
              <Tooltip content={t('win.export.folder.hint')}>
                <Button variant="secondary" size="sm" icon="folder-open" onClick={() => void api!.revealOutput(job.folder ?? job.path!)}>
                  {t('win.export.folder')}
                </Button>
              </Tooltip>
            )}
            {api && job.path && !job.error && !job.cancelled && (kind === 'video' || kind === 'sound') && (
              <Tooltip content={t('win.export.play.hint')}>
                <Button size="sm" icon="play" onClick={() => void api!.openOutput(job.path!)}>
                  {t('win.export.play')}
                </Button>
              </Tooltip>
            )}
            <Tooltip content={t('win.closeEsc')}>
              <Button variant="ghost" size="sm" className="ep-close" onClick={close} disabled={leaving}>
                {t('win.close')}
              </Button>
            </Tooltip>
          </>
        )}
      </div>
    </div>
  )
}
