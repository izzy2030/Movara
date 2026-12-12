// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// H.265 for MP4 exports (export/encoder.ts): its level, codec string and
// encoder configuration, which codec a container and choice give, and the
// sentence when the computer does not encode it.
import assert from 'node:assert/strict'
import test from 'node:test'
import { codecLabel, encoderConfig, exportVideoCodec, hevcLevel, probeEncoder, refusal, videoChoice, videoCodecString } from '../renderer/src/export/encoder'

test('H.265 level: the lowest that holds the size, the rate and the bitrate', () => {
  assert.equal(hevcLevel(1280, 720, 30, 5e6), 93)
  assert.equal(hevcLevel(1920, 1080, 30, 8e6), 120)
  assert.equal(hevcLevel(1920, 1080, 60, 12e6), 123)
  // A high bitrate needs a higher level than the size alone.
  assert.equal(hevcLevel(1920, 1080, 30, 30e6), 153)
  assert.equal(hevcLevel(3840, 2160, 30, 20e6), 150)
  assert.equal(hevcLevel(3840, 2160, 30, 45e6), 156)
  assert.equal(hevcLevel(3840, 2160, 60, 40e6), 153)
  // Portrait: the same picture size, sides within √(8 × MaxLumaPs).
  assert.equal(hevcLevel(2160, 3840, 30, 20e6), 150)
  assert.equal(hevcLevel(7680, 4320, 30, 50e6), 180)
  // Past every level: the highest.
  assert.equal(hevcLevel(7680, 4320, 120, 1e9), 186)
})

test('H.265 codec string: hvc1, Main profile, Main tier, its level', () => {
  assert.equal(videoCodecString(videoChoice('hevc', 1920, 1080, 30, 8e6)), 'hvc1.1.6.L120.B0')
  assert.equal(videoCodecString(videoChoice('hevc', 3840, 2160, 30, 20e6)), 'hvc1.1.6.L150.B0')
  // H.264 and VP9 unchanged.
  assert.match(videoCodecString(videoChoice('avc', 1920, 1080, 30, 8e6)), /^avc1\.6400/)
  assert.match(videoCodecString(videoChoice('vp9', 1920, 1080, 30, 8e6)), /^vp09\./)
})

test('H.265 encoder configuration: the hevc format (not Annex B), no avc entry', () => {
  const cfg = encoderConfig(videoChoice('hevc', 3840, 2160, 30, 20e6), 'prefer-hardware') as VideoEncoderConfig & { hevc?: { format: string } }
  assert.equal(cfg.codec, 'hvc1.1.6.L150.B0')
  assert.deepEqual(cfg.hevc, { format: 'hevc' })
  assert.equal(cfg.avc, undefined)
  assert.equal(cfg.hardwareAcceleration, 'prefer-hardware')
  assert.equal(cfg.width, 3840)
})

test('the codec of an export: WebM is VP9, MP4 is H.264 unless H.265 is asked', () => {
  assert.equal(exportVideoCodec('mp4'), 'avc')
  assert.equal(exportVideoCodec('mp4', 'avc'), 'avc')
  assert.equal(exportVideoCodec('mp4', 'hevc'), 'hevc')
  assert.equal(exportVideoCodec('webm', 'hevc'), 'vp9')
  assert.equal(exportVideoCodec('webm'), 'vp9')
})

test('codec names and the refusal for H.265', () => {
  assert.equal(codecLabel('avc'), 'H.264')
  assert.equal(codecLabel('hevc'), 'H.265')
  assert.equal(codecLabel('vp9'), 'VP9')
  const why = refusal(videoChoice('hevc', 3840, 2160, 30, 20e6))
  assert.match(why, /does not encode H\.265 at 3840 × 2160/)
  assert.match(why, /choose H\.264/)
  assert.match(refusal(videoChoice('avc', 1920, 1080, 30, 8e6)), /does not take H\.264/)
})

test('H.265 is asked of the hardware encoder first, then the software one', async () => {
  const asked: string[] = []
  const v = await probeEncoder(videoChoice('hevc', 3840, 2160, 30, 20e6), async (cfg) => {
    asked.push(`${cfg.codec}|${cfg.hardwareAcceleration}`)
    return { supported: cfg.hardwareAcceleration === 'prefer-hardware' }
  })
  assert.deepEqual(v, { ok: true, hw: 'prefer-hardware' })
  assert.deepEqual(asked, ['hvc1.1.6.L150.B0|prefer-hardware'])
  const none = await probeEncoder(videoChoice('hevc', 3840, 2160, 30, 20e6), async () => ({ supported: false }))
  assert.equal(none.ok, false)
  assert.match(none.why ?? '', /H\.265/)
})
