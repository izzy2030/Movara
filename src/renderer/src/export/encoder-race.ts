// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// Which encoder is faster on this computer: the graphics card's or the CPU's,
// learned from the person's own exports.
//
// The export window's Encoder field on Automatic used to mean "the graphics
// card first". That is not always the faster one: on a Radeon RX 580 with a
// 12-core Ryzen, the CPU's H.264 encoder exported 1080p at 124 fps against
// the card's 94 (scripts/perf/export-bench.mjs). A short synthetic test
// encode did not tell: alone it called the card faster (117 against 80 fps),
// the opposite of the real exports, and beside the export window's own
// questions to the encoders it measured the card at 20 fps. So the exports
// themselves are timed instead.
//
// What is timed: the encoder's part of each frame (the canvas handed to it
// and its queue waited on: export/profile.ts `encode`), after the first
// WARM_FRAMES, in single-window exports of at least MIN_FRAMES. That part
// does not depend on how much the project draws, so two different exports
// compare. On Automatic, for a choice (codec, size, rate, bitrate) on this
// computer (its graphics card and browser version): the first export times
// the graphics card, the next the CPU (when the CPU takes it), and from then
// on the faster one is used, its time kept up to date by each export. The
// CPU is taken only when clearly faster (SOFTWARE_MARGIN): the card leaves
// the CPU to draw the frames. An encoder chosen in the field is timed too.
// Times are kept for 30 days; a new driver or browser version learns again.
//
// What was decided, and why, is said in the export window (encoderLine) and
// on the export's progress card (encoderSummary).
import type { StringKey } from '../ui/strings'
import { hardwareFailed, type EncoderPref, type EncoderVerdict, type HwPref, type VideoChoice } from './encoder'

/** One encoder's time a frame (ms) in the last exports of a choice. */
export interface EncoderSample {
  /** The last exports' times (ms a frame), newest last; at most KEEP_RUNS. */
  ms: number[]
  /** When the last was timed (ms since 1970). */
  at: number
}

export interface EncoderTimes {
  hw?: EncoderSample
  sw?: EncoderSample
}

export type EncoderReason =
  /** Automatic: both timed in exports here, this one faster. */
  | 'faster'
  /** Automatic: this export times the graphics card (nothing timed yet). */
  | 'learnHw'
  /** Automatic: this export times the CPU (the card's time is known). */
  | 'learnSw'
  /** Chosen in the Encoder field. */
  | 'chosen'
  /** Automatic: only the graphics card takes the choice. */
  | 'onlyOption'
  /** The graphics card does not take this choice. */
  | 'hwRefused'
  /** The graphics card's encoder failed on this choice earlier in the session. */
  | 'hwFailed'

export interface EncoderDecision {
  hw: HwPref
  reason: EncoderReason
  /** The times known (ms a frame), for the words. */
  hwMs?: number
  swMs?: number
}

/** The CPU is taken only when it is this much faster than the card. */
export const SOFTWARE_MARGIN = 1.1
/** How long a time is kept. */
export const TIME_MAX_AGE_MS = 30 * 24 * 3600 * 1000
/** Exports shorter than this many frames are not timed (too few to tell). */
export const MIN_FRAMES = 90
/** The first frames of an export (the encoder starting) are not counted. */
export const WARM_FRAMES = 15
/** How many exports' times are kept per encoder (their median is used). */
export const KEEP_RUNS = 3
const STORE_KEY = 'snipp-encoder-times'
const MAX_KEPT = 60

/** What times are kept under: the choice (its bitrate to the Mb/s) on this computer. */
export function timesKey(c: VideoChoice, device: string): string {
  return `${c.codec}|${c.width}x${c.height}|${Math.round(c.fps * 100) / 100}|${Math.round(c.bitrate / 1e6)}|${device}`
}

/** The middle of an encoder's kept times (ms a frame). */
export function typicalMs(s: EncoderSample | undefined): number | undefined {
  if (!s || !s.ms.length) return undefined
  const sorted = [...s.ms].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const sampleOk = (s: unknown, now: number): s is EncoderSample => {
  const v = s as EncoderSample | undefined
  return !!v && Array.isArray(v.ms) && v.ms.length > 0 && v.ms.every((x) => typeof x === 'number' && x > 0 && Number.isFinite(x)) && typeof v.at === 'number' && v.at <= now && now - v.at < TIME_MAX_AGE_MS
}

/** The kept times, without those too old or unreadable. */
export function readTimes(raw: string | null, now: number): Record<string, EncoderTimes> {
  if (!raw) return {}
  try {
    const all = JSON.parse(raw) as Record<string, EncoderTimes>
    const out: Record<string, EncoderTimes> = {}
    for (const [k, v] of Object.entries(all ?? {})) {
      const t: EncoderTimes = {}
      if (sampleOk(v?.hw, now)) t.hw = v.hw
      if (sampleOk(v?.sw, now)) t.sw = v.sw
      if (t.hw || t.sw) out[k] = t
    }
    return out
  } catch {
    return {}
  }
}

/** The times with one export's more (the oldest choices left out past MAX_KEPT). */
export function withTime(all: Record<string, EncoderTimes>, key: string, hw: HwPref, ms: number, now: number): Record<string, EncoderTimes> {
  const side = hw === 'prefer-hardware' ? 'hw' : 'sw'
  const was = all[key]?.[side]
  const sample: EncoderSample = { ms: [...(was?.ms ?? []), Math.round(ms * 100) / 100].slice(-KEEP_RUNS), at: now }
  const next = { ...all, [key]: { ...all[key], [side]: sample } }
  const latest = (t: EncoderTimes): number => Math.max(t.hw?.at ?? 0, t.sw?.at ?? 0)
  const keys = Object.keys(next).sort((a, b) => latest(next[b]) - latest(next[a]))
  return Object.fromEntries(keys.slice(0, MAX_KEPT).map((k) => [k, next[k]]))
}

/**
 * What is decided, given the Encoder field, the browser's answer for the
 * choice, the times known, and whether the CPU's encoder takes the choice
 * (asked only when it matters: undefined is "not asked", treated as yes).
 */
export function decide(c: VideoChoice, pref: EncoderPref, verdict: EncoderVerdict, times: EncoderTimes | undefined, failedBefore = false, cpuTakes?: boolean): EncoderDecision {
  const hwMs = typicalMs(times?.hw)
  const swMs = typicalMs(times?.sw)
  const known = { ...(hwMs !== undefined ? { hwMs } : {}), ...(swMs !== undefined ? { swMs } : {}) }
  if (pref === 'software' || c.software) return { hw: 'prefer-software', reason: 'chosen', ...known }
  if (verdict.hw === 'prefer-software') return { hw: 'prefer-software', reason: failedBefore ? 'hwFailed' : 'hwRefused', ...known }
  if (pref === 'hardware') return { hw: 'prefer-hardware', reason: 'chosen', ...known }
  if (cpuTakes === false) return { hw: 'prefer-hardware', reason: 'onlyOption', ...known }
  if (hwMs === undefined) return { hw: 'prefer-hardware', reason: 'learnHw', ...known }
  if (swMs === undefined) return { hw: 'prefer-software', reason: 'learnSw', ...known }
  return { hw: swMs * SOFTWARE_MARGIN < hwMs ? 'prefer-software' : 'prefer-hardware', reason: 'faster', ...known }
}

/** Whether the CPU's encoder needs asking for this decision (timing it next). */
export function needsCpuAnswer(pref: EncoderPref, verdict: EncoderVerdict, times: EncoderTimes | undefined): boolean {
  return pref === 'auto' && verdict.hw === 'prefer-hardware' && typicalMs(times?.hw) !== undefined && typicalMs(times?.sw) === undefined
}

const msText = (n: number | undefined): string => (n === undefined ? '?' : n >= 10 ? String(Math.round(n)) : n.toFixed(1))

/** The export window's line, as the key of its sentence and its numbers. */
export function encoderLine(d: EncoderDecision): { key: StringKey; params?: Record<string, string> } {
  const card = d.hw === 'prefer-hardware'
  const params = { hw: msText(d.hwMs), sw: msText(d.swMs) }
  switch (d.reason) {
    case 'faster':
      return { key: card ? 'export.encoder.hwFaster' : 'export.encoder.swFaster', params }
    case 'learnHw':
      return { key: 'export.encoder.learnHw' }
    case 'learnSw':
      return { key: 'export.encoder.learnSw', params }
    case 'chosen':
      return { key: card ? 'export.encoder.hwChosen' : 'export.encoder.softwareChosen' }
    case 'onlyOption':
      return { key: 'export.encoder.hwOnly' }
    case 'hwRefused':
      return { key: 'export.encoder.software' }
    case 'hwFailed':
      return { key: 'export.encoder.swAfterFail' }
  }
}

/** The encoder on the export's progress card (English; ui/errors.ts says it in Turkish). */
export function encoderSummary(d: EncoderDecision): string {
  const name = d.hw === 'prefer-hardware' ? 'graphics card encoder' : 'CPU encoder'
  switch (d.reason) {
    case 'faster': {
      const [a, b] = d.hw === 'prefer-hardware' ? [d.hwMs, d.swMs] : [d.swMs, d.hwMs]
      return `${name} (faster in your exports here: ${msText(a)} vs ${msText(b)} ms a frame)`
    }
    case 'learnHw':
      return `${name} (timed in this export, to compare with the CPU)`
    case 'learnSw':
      return `${name} (timed in this export, to compare with the graphics card)`
    case 'chosen':
      return `${name} (chosen)`
    case 'hwRefused':
      return `${name} (the graphics card does not take this)`
    case 'hwFailed':
      return `${name} (the graphics card failed earlier)`
    case 'onlyOption':
      return name
  }
}

// ---- this computer, and the kept times ---------------------------------------

let deviceName: string | null = null
/** This computer as far as the encoders go: its graphics card and browser version. */
export function deviceId(): string {
  if (deviceName) return deviceName
  let gpu = 'unknown'
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2')
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info')
    if (gl && dbg) gpu = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    /* unknown */
  }
  const chrome = /Chrome\/(\d+)/.exec(typeof navigator === 'undefined' ? '' : navigator.userAgent)?.[1] ?? '?'
  deviceName = `${gpu}|chrome ${chrome}`
  return deviceName
}

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The encoders' times kept for this choice on this computer. */
export function keptTimes(c: VideoChoice, now = Date.now()): EncoderTimes | undefined {
  return readTimes(storage()?.getItem(STORE_KEY) ?? null, now)[timesKey(c, deviceId())]
}

/** One export's encoder time (ms a frame), kept for this choice on this computer. */
export function recordEncoderTime(c: VideoChoice, hw: HwPref, msPerFrame: number, now = Date.now()): void {
  const s = storage()
  if (!s || !(msPerFrame > 0) || !Number.isFinite(msPerFrame)) return
  try {
    s.setItem(STORE_KEY, JSON.stringify(withTime(readTimes(s.getItem(STORE_KEY), now), timesKey(c, deviceId()), hw, msPerFrame, now)))
  } catch {
    /* full or closed: learned again */
  }
}

/** The encoder an export of this choice uses, and why. `cpuTakes` asks the
 *  CPU's encoder only when Automatic would time it next. */
export async function chooseEncoder(c: VideoChoice, pref: EncoderPref, verdict: EncoderVerdict, cpuTakes: () => Promise<boolean>): Promise<EncoderDecision> {
  const times = pref === 'auto' ? keptTimes(c) : undefined
  const cpu = needsCpuAnswer(pref, verdict, times) ? await cpuTakes().catch(() => false) : undefined
  return decide(c, pref, verdict, times, hardwareFailed(c), cpu)
}
