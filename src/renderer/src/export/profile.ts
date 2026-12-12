// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// Where a single-window export's time goes (scripts/perf/export-bench.mjs).
//
// Handed in as ExportOptions.profile, only by the benchmark: an export
// without one does no extra work. Each frame's time is split into
//
//   decode   the footage's decoders advanced to the frame, code films' frames
//            read, big stills made smaller (frameDrawer's first half)
//   draw     renderFrame: the layers, effects, captions put on the canvas.
//            The canvas queues this work for the GPU, so without `flush` most
//            of the GPU's part is paid later, inside `encode`.
//   flush    only with `flush`: a one-pixel read that waits for the GPU to
//            finish the frame, so `draw` + `flush` is the whole composite.
//            The read itself costs a little; leave it off for true speed.
//   encode   the frame handed to the encoder (a VideoFrame made from the
//            canvas, the encoder's queue waited on)
//   sound    the sound's windows mixed and encoded between frames
//
// and the export's own `setup` (before the first frame: the file, the sound's
// preparation) and `finish` (the file finalized and read back to verify).

export type ExportStage = 'decode' | 'draw' | 'flush' | 'encode' | 'sound' | 'setup' | 'finish'

export const EXPORT_STAGES: readonly ExportStage[] = ['decode', 'draw', 'flush', 'encode', 'sound', 'setup', 'finish']

export interface ExportProfile {
  /** Wait for the GPU after each frame's draw (see above). */
  flush: boolean
  /** Milliseconds spent in each stage, summed over the export. */
  ms: Record<ExportStage, number>
  /** Frames drawn. */
  frames: number
  /** The slowest frame's decode + draw + flush + encode (ms). */
  worstFrameMs: number
  /** The encoder actually used ('prefer-hardware' or 'prefer-software', and its codec string). */
  encoder?: { hw: string; codec: string; why?: string }
}

export function newExportProfile(flush = false): ExportProfile {
  const ms = Object.fromEntries(EXPORT_STAGES.map((s) => [s, 0])) as Record<ExportStage, number>
  return { flush, ms, frames: 0, worstFrameMs: 0 }
}

/** Adds the time `fn` takes to `stage` (nothing when there is no profile). */
export async function timed<T>(profile: ExportProfile | undefined, stage: ExportStage, fn: () => Promise<T> | T): Promise<T> {
  if (!profile) return fn()
  const t0 = performance.now()
  try {
    return await fn()
  } finally {
    profile.ms[stage] += performance.now() - t0
  }
}

/** One frame done: counts it and keeps the slowest. */
export function frameDone(profile: ExportProfile | undefined, frameMs: number): void {
  if (!profile) return
  profile.frames++
  if (frameMs > profile.worstFrameMs) profile.worstFrameMs = frameMs
}

/** Per-frame averages (ms) and each stage's share of the whole, for a report. */
export function summarize(profile: ExportProfile, wallMs: number): {
  fps: number
  perFrameMs: Record<ExportStage, number>
  share: Record<ExportStage, number>
  otherMs: number
} {
  const n = Math.max(1, profile.frames)
  const perFrameMs = {} as Record<ExportStage, number>
  const share = {} as Record<ExportStage, number>
  let counted = 0
  for (const s of EXPORT_STAGES) {
    perFrameMs[s] = +(profile.ms[s] / n).toFixed(3)
    share[s] = wallMs > 0 ? +(profile.ms[s] / wallMs).toFixed(4) : 0
    counted += profile.ms[s]
  }
  return { fps: wallMs > 0 ? +(profile.frames / (wallMs / 1000)).toFixed(2) : 0, perFrameMs, share, otherMs: +Math.max(0, wallMs - counted).toFixed(1) }
}
