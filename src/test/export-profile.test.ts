// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// The export speed profile (export/profile.ts): stages add up, nothing is
// done without a profile, and the summary's per-frame numbers.
import assert from 'node:assert/strict'
import test from 'node:test'
import { EXPORT_STAGES, frameDone, newExportProfile, summarize, timed } from '../renderer/src/export/profile'

test('a new profile starts at zero in every stage', () => {
  const p = newExportProfile()
  assert.equal(p.flush, false)
  assert.equal(p.frames, 0)
  for (const s of EXPORT_STAGES) assert.equal(p.ms[s], 0)
  assert.equal(newExportProfile(true).flush, true)
})

test('timed adds the time to its stage and returns the value', async () => {
  const p = newExportProfile()
  const v = await timed(p, 'decode', async () => {
    await new Promise((r) => setTimeout(r, 15))
    return 7
  })
  assert.equal(v, 7)
  assert.ok(p.ms.decode >= 10, `decode ${p.ms.decode}`)
  assert.equal(p.ms.draw, 0)
})

test('timed counts the time of a stage that throws', async () => {
  const p = newExportProfile()
  await assert.rejects(
    timed(p, 'encode', async () => {
      await new Promise((r) => setTimeout(r, 10))
      throw new Error('encoder')
    }),
    /encoder/
  )
  assert.ok(p.ms.encode >= 5)
})

test('without a profile timed only runs the work', async () => {
  assert.equal(await timed(undefined, 'draw', () => 3), 3)
  frameDone(undefined, 10)
})

test('frameDone counts frames and keeps the slowest', () => {
  const p = newExportProfile()
  frameDone(p, 4)
  frameDone(p, 12)
  frameDone(p, 6)
  assert.equal(p.frames, 3)
  assert.equal(p.worstFrameMs, 12)
})

test('summarize: frames a second, per-frame stages, shares, the rest', () => {
  const p = newExportProfile()
  p.frames = 100
  p.ms.decode = 500
  p.ms.draw = 300
  p.ms.encode = 1000
  p.ms.setup = 200
  const s = summarize(p, 4000)
  assert.equal(s.fps, 25)
  assert.equal(s.perFrameMs.decode, 5)
  assert.equal(s.perFrameMs.encode, 10)
  assert.equal(s.share.encode, 0.25)
  assert.equal(s.otherMs, 2000)
  assert.equal(summarize(newExportProfile(), 0).fps, 0)
})
