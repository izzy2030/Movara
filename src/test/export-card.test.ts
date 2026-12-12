// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// The export card (components/ExportProgress.tsx): what the job gives it
// apart (the settings, the encoder, the lanes, the notes), and that a
// finished card goes when another project opens while a running one stays.
import './dom-stub'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runExportJob } from '../renderer/src/export/run-job'
import { useStore } from '../renderer/src/state/store'

test('the settings, the encoder and the lanes come apart, not run together', async () => {
  await runExportJob('video', { detail: '1920 × 1080 · 30 fps · MP4 (H.264) · High', target: 'x.mp4' }, async (_signal, _progress, plan) => {
    plan({ encoder: 'CPU encoder (chosen)', encoderHw: false })
    plan({ workers: 3 })
    const st = useStore.getState().exportStatus
    assert.equal(st?.detail, '1920 × 1080 · 30 fps · MP4 (H.264) · High')
    assert.equal(st?.encoder, 'CPU encoder (chosen)')
    assert.equal(st?.encoderHw, false)
    assert.equal(st?.lanes, 3)
    return { path: 'x.mp4' }
  })
  const done = useStore.getState().exportStatus
  assert.equal(done?.done, true)
  assert.equal(done?.encoder, 'CPU encoder (chosen)', 'still said when done')
  assert.equal(done?.detail, '1920 × 1080 · 30 fps · MP4 (H.264) · High')
})

test('a finished card goes when a new project or another project opens; a running one stays', () => {
  const s = useStore.getState()
  s.setExportStatus({ progress: 1, label: 'Done', done: true, path: 'x.mp4' })
  s.newProject()
  assert.equal(useStore.getState().exportStatus, null, 'New project')
  s.setExportStatus({ progress: 1, label: 'Failed', done: true, error: 'no' })
  s.loadProject(structuredClone(useStore.getState().project))
  assert.equal(useStore.getState().exportStatus, null, 'Open project')
  // Still writing its file, with its Cancel: it stays.
  s.setExportStatus({ progress: 0.4, label: 'Drawing frame 1 of 2' })
  s.newProject()
  assert.equal(useStore.getState().exportStatus?.progress, 0.4)
  s.setExportStatus(null)
})

test('the card fades out when it goes, and its colour is its state', () => {
  const css = readFileSync(join(__dirname, '../../src/renderer/src/components/windows.css'), 'utf8')
  const card = readFileSync(join(__dirname, '../../src/renderer/src/components/ExportProgress.tsx'), 'utf8')
  assert.match(css, /\.export-window\.leaving \{[^}]*opacity: 0/)
  for (const st of ['done', 'failed', 'cancelled']) assert.match(css, new RegExp(`\\.export-window\\.${st} \\{ --tone:`), st)
  assert.match(card, /const LEAVE_MS = 220/)
  assert.match(css, /transition: opacity 220ms/, 'the same time as LEAVE_MS')
})
