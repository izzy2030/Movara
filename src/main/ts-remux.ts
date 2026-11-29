// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// Stream-copy remuxing for MPEG Transport Stream (.ts) inputs.
// Chromium's <video> element cannot decode video/mp2t natively, and raw TS
// packet timestamps typically start at an arbitrary non-zero PCR/PTS offset.
// Remuxing once into a disk-cached MP4 (without re-encoding) makes both
// HTMLVideoElement playback and timestamp-0 probing/exporting work seamlessly
// while keeping the user's original .ts file untouched on disk.
import { ALL_FORMATS, Conversion, FilePathSource, FilePathTarget, Input, Mp4OutputFormat, Output } from 'mediabunny'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { renameWithRetry, tempPathFor } from './safe-write'

export const TS_REMUX_DIR = 'ts-remux'
export const TS_REMUX_MAX_BYTES = 2 * 1024 * 1024 * 1024

const inFlight = new Map<string, Promise<string | null>>()
let pruning = false

/** Deterministic cache path for a remuxed `.ts` source file (keyed by path, size, mtime). */
export function remuxCachePath(filePath: string, size: number, mtimeMs: number, cacheDir: string): string {
  const hash = createHash('sha1')
    .update(`${filePath}|${size}|${Math.round(mtimeMs)}|mp4-v1`)
    .digest('hex')
  return path.join(cacheDir, `${hash}.mp4`)
}

/**
 * Returns a cached `.mp4` stream-copy of an MPEG-TS file, remuxing it on first
 * access. Returns `null` if remuxing is unsupported or fails so callers can
 * fall back to serving the raw `.ts` stream.
 */
export async function remuxedMp4ForTs(
  filePath: string,
  size: number,
  mtimeMs: number,
  cacheDir: string
): Promise<string | null> {
  const dest = remuxCachePath(filePath, size, mtimeMs, cacheDir)
  const existing = await fs.stat(dest).catch(() => null)
  if (existing?.isFile() && existing.size > 0) {
    const now = new Date()
    void fs.utimes(dest, now, now).catch(() => {})
    return dest
  }

  let pending = inFlight.get(dest)
  if (!pending) {
    pending = buildRemux(filePath, dest, cacheDir).finally(() => {
      inFlight.delete(dest)
    })
    inFlight.set(dest, pending)
  }
  return pending
}

async function buildRemux(filePath: string, dest: string, cacheDir: string): Promise<string | null> {
  await fs.mkdir(cacheDir, { recursive: true })
  const tmp = tempPathFor(dest)
  let input: Input | null = null
  try {
    input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(filePath) })
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new FilePathTarget(tmp)
    })
    const conv = await Conversion.init({ input, output })
    if (!conv.isValid) return null
    await conv.execute()
    // Dispose before renaming/pruning so source & output handles are closed.
    input.dispose()
    input = null
    const st = await fs.stat(tmp).catch(() => null)
    if (!st?.isFile() || st.size === 0) return null
    await renameWithRetry(tmp, dest)
    void pruneRemuxCache(cacheDir, dest)
    return dest
  } catch {
    return null
  } finally {
    input?.dispose()
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

/** Trims cached `.ts` remuxes back under `maxBytes`, oldest access first. */
export async function pruneRemuxCache(
  cacheDir: string,
  keepPath?: string,
  maxBytes: number = TS_REMUX_MAX_BYTES
): Promise<void> {
  if (pruning) return
  pruning = true
  try {
    const names = await fs.readdir(cacheDir).catch(() => [] as string[])
    const files: { full: string; size: number; mtime: number }[] = []
    let total = 0
    for (const name of names) {
      if (!name.endsWith('.mp4')) continue
      const full = path.join(cacheDir, name)
      const st = await fs.stat(full).catch(() => null)
      if (!st?.isFile()) continue
      files.push({ full, size: st.size, mtime: st.mtimeMs })
      total += st.size
    }
    if (total <= maxBytes) return
    files.sort((a, b) => a.mtime - b.mtime)
    for (const f of files) {
      if (total <= maxBytes) break
      if (keepPath && f.full === keepPath) continue
      await fs.rm(f.full, { force: true }).catch(() => {})
      total -= f.size
    }
  } finally {
    pruning = false
  }
}
