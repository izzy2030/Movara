// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
import './dom-stub'
import assert from 'node:assert/strict'
import test from 'node:test'
import { hardwareAccelerationFor } from '../renderer/src/export/encoder'
import {
  initialExportDefaults,
  isUpscaling,
  KEY_FRAME_INTERVAL,
  minimumVideoBitrate,
  QUALITY_HIGH_FACTOR,
  QUALITY_STANDARD,
  recommendedBitrate,
  sourceVideoFps,
  sourceVideoSize,
  videoBitrateOf
} from '../renderer/src/export/quality'
import { useStore } from '../renderer/src/state/store'
import { firstVideoSize } from '../renderer/src/timeline/rates'
import type { Asset } from '../renderer/src/types'

const videoAsset = (id: string, width: number, height: number, fps: number): Asset => ({
  id,
  kind: 'video',
  name: `${id}.mp4`,
  url: `file:///${id}.mp4`,
  size: 1024,
  duration: 10,
  width,
  height,
  fps,
  hasAudio: true
})

test('addAssets adopts first video resolution and FPS on an empty project in one undo step', () => {
  const s = useStore.getState
  s().newProject('16:9')
  assert.deepEqual(s().project.settings, { width: 1920, height: 1080, fps: 60 })

  const before = s().past.length
  s().addAssets([videoAsset('v720', 1280, 720, 30)])
  assert.deepEqual(s().project.settings, { width: 1280, height: 720, fps: 30 })
  assert.equal(s().past.length, before + 1)

  s().undo()
  assert.deepEqual(s().project.settings, { width: 1920, height: 1080, fps: 60 })
  assert.equal(s().project.assets.length, 0)

  s().redo()
  // Second video does not overwrite project resolution or FPS.
  s().addAssets([videoAsset('v1080', 1920, 1080, 25)])
  assert.deepEqual(s().project.settings, { width: 1280, height: 720, fps: 30 })

  // Non-empty projects keep their resolution.
  assert.equal(firstVideoSize({ clips: { c: {} }, assets: [] }, [videoAsset('x', 1280, 720, 30)]), null)
})

test('initialExportDefaults uses project resolution and FPS when a video is loaded and resets stale 25fps', () => {
  const loaded = initialExportDefaults({
    hasVideo: true,
    forSegments: false,
    shortsMode: false,
    vertical: false,
    width: 1280,
    height: 720,
    projectFps: 30,
    keptPreset: 'yt4k',
    keptTarget: null,
    keptScale: 1.5,
    keptFps: 25,
    keptYoutube: '1',
    keptMbps: '1.7'
  })
  assert.equal(loaded.preset, 'custom')
  assert.equal(loaded.resolutionScale, 1)
  assert.equal(loaded.fps, 30)
  assert.equal(loaded.customMbps, 0)
  assert.equal(loaded.resetStoredFps, true)

  // Saved non-upscaling resolution (e.g. 720p chosen on a 1080p project) is preserved.
  const kept720On1080 = initialExportDefaults({
    hasVideo: true,
    forSegments: false,
    shortsMode: false,
    vertical: false,
    width: 1920,
    height: 1080,
    projectFps: 30,
    keptPreset: 'custom',
    keptTarget: 'landscape',
    keptScale: 720 / 1080,
    keptFps: 30,
    keptYoutube: '0',
    keptMbps: '2.5'
  })
  assert.equal(kept720On1080.preset, 'custom')
  assert.ok(Math.abs(kept720On1080.resolutionScale - 720 / 1080) < 1e-9)
  assert.equal(kept720On1080.customMbps, 2.5)

  // Stale 1080p-relative 720p scale (0.6667) does not shrink a 720p project.
  const on720Project = initialExportDefaults({
    hasVideo: true,
    forSegments: false,
    shortsMode: false,
    vertical: false,
    width: 1280,
    height: 720,
    projectFps: 30,
    keptPreset: 'custom',
    keptTarget: 'landscape',
    keptScale: 720 / 1080,
    keptFps: 30,
    keptYoutube: '0',
    keptMbps: '2.5'
  })
  assert.equal(on720Project.resolutionScale, 1)

  const empty = initialExportDefaults({
    hasVideo: false,
    forSegments: false,
    shortsMode: false,
    vertical: false,
    width: 1920,
    height: 1080,
    projectFps: 60,
    keptPreset: null,
    keptTarget: null,
    keptScale: null,
    keptFps: 25,
    keptYoutube: null,
    keptMbps: null
  })
  assert.equal(empty.preset, 'yt1080')
  assert.equal(empty.resolutionScale, 1)
  assert.equal(empty.fps, 25)
  assert.equal(empty.resetStoredFps, false)

  const emptyFresh = initialExportDefaults({
    hasVideo: false,
    forSegments: false,
    shortsMode: false,
    vertical: false,
    width: 1920,
    height: 1080,
    projectFps: 60,
    keptPreset: null,
    keptTarget: null,
    keptScale: null,
    keptFps: null,
    keptYoutube: null,
    keptMbps: null
  })
  assert.equal(emptyFresh.preset, 'yt1080')
  assert.equal(emptyFresh.fps, 60)
})

test('upscaling detection and bitrate floors/recommendations match 720p30 and 1080p30 targets', () => {
  const project = {
    tracks: [{ kind: 'video', hidden: false, clipIds: ['c1'] }],
    clips: { c1: { assetId: 'v720', disabled: false } },
    assets: [videoAsset('v720', 1280, 720, 30)]
  }
  const src = sourceVideoSize(project)
  assert.deepEqual(src, { width: 1280, height: 720 })
  assert.equal(isUpscaling(1280, 720, src), false)
  assert.equal(isUpscaling(1920, 1080, src), true)

  assert.equal(QUALITY_STANDARD, 0.08)
  assert.equal(KEY_FRAME_INTERVAL, 4)
  assert.equal(minimumVideoBitrate(1280, 720, 30), 2_000_000)
  assert.equal(minimumVideoBitrate(1920, 1080, 30), 4_000_000)
  assert.ok(videoBitrateOf(1280, 720, 30, QUALITY_STANDARD) >= 2_000_000)
  assert.equal(recommendedBitrate(1280, 720, 30), videoBitrateOf(1280, 720, 30, QUALITY_HIGH_FACTOR))
  assert.equal(recommendedBitrate(1280, 720, 30), 5_000_000)
  assert.equal(recommendedBitrate(1920, 1080, 30), 8_000_000)
})

test('hardwareAccelerationFor maps checkbox preference to WebCodecs hardwareAcceleration', () => {
  assert.equal(hardwareAccelerationFor('auto'), 'prefer-hardware')
  assert.equal(hardwareAccelerationFor('software'), 'prefer-software')
})

test('sourceVideoFps detects active clip FPS (including 23fps / jittered 23.976fps) and overrides stale projectFps on export', () => {
  const NTSC_FILM = 24000 / 1001
  // Active visible clip wins over hidden/disabled/bin clips; minor jitter snaps to 23.976.
  const project = {
    tracks: [
      { kind: 'video', hidden: true, clipIds: ['cHidden'] },
      { kind: 'video', hidden: false, clipIds: ['cDisabled', 'cMain'] }
    ],
    clips: {
      cHidden: { assetId: 'v60', disabled: false },
      cDisabled: { assetId: 'v60', disabled: true },
      cMain: { assetId: 'v23', disabled: false }
    },
    assets: [videoAsset('v60', 1920, 1080, 60), videoAsset('v23', 1920, 1080, 23.95)]
  }
  assert.equal(sourceVideoFps(project), NTSC_FILM)

  // Falls back to bin assets when timeline has no active video clips; whole 23 fps is preserved.
  const binOnly = {
    tracks: [{ kind: 'video', hidden: false, clipIds: [] }],
    clips: {},
    assets: [videoAsset('v23whole', 1280, 720, 23)]
  }
  assert.equal(sourceVideoFps(binOnly), 23)

  // initialExportDefaults adopts detected sourceFps even when project settings were left at 30fps.
  const exported = initialExportDefaults({
    hasVideo: true,
    forSegments: false,
    shortsMode: false,
    vertical: false,
    width: 1920,
    height: 1080,
    projectFps: 30,
    sourceFps: sourceVideoFps(binOnly),
    keptPreset: 'custom',
    keptTarget: 'landscape',
    keptScale: 1,
    keptFps: 30,
    keptYoutube: '0',
    keptMbps: null
  })
  assert.equal(exported.fps, 23)
  assert.equal(exported.resetStoredFps, true)
})
