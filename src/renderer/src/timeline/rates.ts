// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// Frame rates (phase Ç3a, decision 4; report R14).
//
// The project and the export offer 23.976, 24, 25, 29.97, 30, 50, 59.94 and
// 60. An NTSC rate is kept as its exact value (30000 / 1001 = 29.97002997…,
// the same number every time it is written and read) and frame times are
// worked out as exact fractions (frame i of 29.97 is at i × 1001 / 30000 s),
// so a 30-minute export has no drift and each frame sits on its tick (the
// file's time base is 1/30000 and r_frame_rate 30000/1001: measured, see
// FAZC3A-PLAN.md). Pure: no DOM.

/** The rates offered, in order. */
export const FRAME_RATES: readonly number[] = [24000 / 1001, 24, 25, 30000 / 1001, 30, 50, 60000 / 1001, 60]

/** The NTSC family: n × 1000 / 1001. */
const NTSC_BASES = [24, 30, 48, 60, 120]

/** A rate as an exact fraction { num, den }: 30 → 30/1, 29.97… → 30000/1001,
 *  anything else to a thousandth. */
export function rationalFps(fps: number): { num: number; den: number } {
  const whole = Math.round(fps)
  if (Math.abs(fps - whole) < 1e-9) return { num: whole, den: 1 }
  for (const n of NTSC_BASES) if (Math.abs(fps - (n * 1000) / 1001) < 1e-6) return { num: n * 1000, den: 1001 }
  return { num: Math.round(fps * 1000), den: 1000 }
}

/** A rate snapped to the one it means: 29.97 (or 29.970029…) → 30000/1001,
 *  23.976 → 24000/1001, 59.94 → 60000/1001, 30.0000001 → 30; others as
 *  they are. */
export function snapFps(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return fps
  const whole = Math.round(fps)
  if (Math.abs(fps - whole) < 1e-6) return whole
  for (const n of NTSC_BASES) if (Math.abs(fps - (n * 1000) / 1001) < 0.002) return (n * 1000) / 1001
  return fps
}

/** The time of frame `i` (seconds from 0): exact for NTSC rates. */
export function frameTime(i: number, fps: number): number {
  const { num, den } = rationalFps(fps)
  return (i * den) / num
}

/** The rate as people write it: 29.97, 23.976, 25. */
export function fpsLabel(fps: number): string {
  return Number.isInteger(fps) ? String(fps) : (Math.round(fps * 1000) / 1000).toString()
}

/**
 * The listed rate a source's measured rate is (nearest in FRAME_RATES within
 * 0.5 %, keeping 23.976 / 29.97 / 59.94 distinct from 24 / 30 / 60 because
 * NTSC pairs sit 0.1 % apart and nearest wins), or null (a variable or
 * unusual rate: the project keeps its own).
 */
export function listedRate(measured: number | undefined): number | null {
  if (!measured || !Number.isFinite(measured) || measured <= 0) return null
  let best: number | null = null
  for (const r of FRAME_RATES) {
    if (Math.abs(measured - r) / r < 0.005 && (best === null || Math.abs(measured - r) < Math.abs(measured - best))) best = r
  }
  return best
}

/**
 * The source frame rate a measured rate represents: a listed standard rate
 * first, or a steady whole integer rate (e.g. 23, 48, 120 fps) within 0.5 %
 * of its integer value; else null (variable rates keep the project rate).
 */
export function detectedRate(measured: number | undefined): number | null {
  const listed = listedRate(measured)
  if (listed !== null) return listed
  if (!measured || !Number.isFinite(measured) || measured <= 0) return null
  const whole = Math.round(measured)
  if (whole >= 12 && whole <= 240 && Math.abs(measured - whole) / whole < 0.005) return whole
  return null
}

function isProjectEmptyForFirstVideo(
  project: { clips: Record<string, unknown>; assets: readonly { kind: string }[]; captions?: readonly unknown[]; templates?: readonly unknown[]; unknownTemplates?: readonly unknown[] }
): boolean {
  if (Object.keys(project.clips).length > 0) return false
  if (project.assets.length > 0) return false
  if ((project.captions?.length ?? 0) > 0 || (project.templates?.length ?? 0) > 0 || (project.unknownTemplates?.length ?? 0) > 0) return false
  return true
}

/**
 * The rate an empty project takes when its first video comes in (decision
 * 4): that video's detected rate (listed or steady whole fps); null otherwise.
 * Empty means nothing at all (phase Ç3 patch, G-2): no clip, no file in the
 * project (a video, a sound, a picture, a code film), no subtitle line, no
 * title or template. A rate picked by hand in a project that has anything stays.
 */
export function firstVideoRate(
  project: { clips: Record<string, unknown>; assets: readonly { kind: string }[]; captions?: readonly unknown[]; templates?: readonly unknown[]; unknownTemplates?: readonly unknown[] },
  added: readonly { kind: string; fps?: number; missing?: boolean }[]
): number | null {
  if (!isProjectEmptyForFirstVideo(project)) return null
  const first = added.find((a) => a.kind === 'video' && !a.missing)
  return first ? detectedRate(first.fps) : null
}

/**
 * The frame size an empty project takes when its first video comes in: that
 * video's width and height (even-aligned, positive), else null.
 */
export function firstVideoSize(
  project: { clips: Record<string, unknown>; assets: readonly { kind: string }[]; captions?: readonly unknown[]; templates?: readonly unknown[]; unknownTemplates?: readonly unknown[] },
  added: readonly { kind: string; width?: number; height?: number; missing?: boolean }[]
): { width: number; height: number } | null {
  if (!isProjectEmptyForFirstVideo(project)) return null
  const first = added.find((a) => a.kind === 'video' && !a.missing)
  if (!first || !first.width || !first.height || !Number.isFinite(first.width) || !Number.isFinite(first.height)) return null
  const width = Math.round(first.width / 2) * 2
  const height = Math.round(first.height / 2) * 2
  return width > 0 && height > 0 ? { width, height } : null
}
