// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
import './dom-stub'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ALL_FORMATS, FilePathSource, Input } from 'mediabunny'
import { MEDIA_EXTENSIONS, MIME } from '../main/media-types'
import { pruneRemuxCache, remuxCachePath, remuxedMp4ForTs } from '../main/ts-remux'
import { fastRemuxTsToMp4 } from '../main/ts-fast-remux'
import { kindOfName } from '../renderer/src/media/import'

// Minimal 0.2s 64x64 H.264 + AAC MPEG Transport Stream generated via ffmpeg -f mpegts.
const TINY_TS_BASE64 =
  'R0AREABC8CUAAcEAAP8B/wAB/IAUSBIBBkZGbXBlZwlTZXJ2aWNlMDF3fEPK////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '//////////////////////////////////9HQAAQAACwDQABwQAAAAHwACqxBLL/////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '/////////////////////////////////////////////////////////////////////0dQABAAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9E' +
  'uZv/////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////R0EA' +
  'MAdQAAB7DH4AAAAB4AAAgMAKMQAJB0ERAAfYYQAAAAEJ8AAAAAFnZAAKrNlEJsBEAAADAAQAAAMA8DxIllgAAAABaOvjyyLAAAABBgX//6rc' +
  'Rem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIzIDA0ODBjYjAgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQg' +
  'MjAwMy0yMDI1IC0gaHR0cDovL3d3dy5HAQARdmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9j' +
  'az0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3Jh' +
  'bmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkekcBABJvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9t' +
  'YV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0yIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50' +
  'ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0RwEAEz0x' +
  'IGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MjUgc2NlbmVj' +
  'dXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0w' +
  'IHFwbWF4PTY5IHFwc3RlcD00IGlHAQA0dgD/////////////////////////////////////////////////////////////////////////' +
  '//////////////////////////////////////////////////////////////////////////////////9wX3JhdGlvPTEuNDAgYXE9MTox' +
  'LjAwAIAAAAFliIQAM//+3zL4FNaFDnRCM2R0vMJcdjcWv4MChiHwPreQlj+QgUdBADWQAP//////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////AAAB4AAAgMAKMQAJZQERAAfv0QAAAAEJ8AAAAAFBmiRsQr/+OI3AR0EANpIA////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '/////////////////////////////////////////////////////////////////////////////////wAAAeAAAIDACjEACTYhEQAJB0EA' +
  'AAABCfAAAAABQZ5CeIV/DDlHQAARAACwDQABwQAAAAHwACqxBLL/////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '/////////////////////////////////////////////////////////0dQABEAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9EuZv/////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////R0EAN5cQAACMoH4A' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////AAAB4AAAgIAFIQAJHrEAAAAB' +
  'CfAAAAABAZ5hdEJ/DkhHQQA4kgD/////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '////AAAB4AAAgMAKMQAJTZERAAk2IQAAAAEJ8AAAAAEBnmNqQn8OSUdBADmKAP//////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////AAAB4AAAgMAKMQAJfHERAAlNkQAAAAEJ8AAAAAFBmmVJqEFomUwIT//98a2BR0EBMAFAAAABwAO2gIAF' +
  'IQAH9u3/8VBAEP/83ABMYXZjNjMuNy4xMDAAAoixRncOdc9554z4+JdySSRIc8kXIkQEDYKREFolImC9VvwvwvrOiVi5VrStaU1qpnUY1G2o' +
  'zptKbSm0prU2dRjUZzM6a1FaitTWpsZmMzGZnTWorUVokpkpkpmMyUS0S1FaJKJKZKZKJKJKJESUSVz/8VBACf/8AUKQ2ghxRHAbJ8WhgIff' +
  'rWuP+jrzxrjX+p9HAQERuCH3hdAmWELP4IwRgjBGAiwCKE2Eu/whVh1+DiQIEKEFBBQQaqJzM1tlR2bIuP/xUEANH/wBOPitBFG+pEOjNg6O' +
  'oaXaXFySQtDai6XV3VYAFQpUrC7Yxz7WrSBFYdFmpMM37+8I+Phtl8Ri8Jl8R5PCZfEdvCZfEUHm8RT+IFIjIUqIDCSgIiAAIlwqLgQvJUAi' +
  'LhXg//FQQAp//AEKOIiWMe60ev7H/sXd2lqjnzsVdCDumaqZIkcBARKrYXRQg5xZQN/oFcGzZHY2IltiywlmJBnXEKFAKwBsJACdiwBYFSCo' +
  'AnaICwEhYBHg//FQQAp//AEMOIiWIfa0ev+H8/4GujWy6TAQTDsVKiopsHnnO9VweoRoYb9++67fdv30QgKYEF6m14BChQFFQZJBcVCtwLAC' +
  'AGdQFALoSsEgAi7/8VBACp/8AQw4iJYx7rR6/sv/rZ0u3XhbNYXvTCx2wKWqsCIolpvRrHranXhq1aoNSFVYRwEBEysFV6xKKlUwoIAqBcsi' +
  'FgizhUAZwsFBVYWCYEheYUOA//FQQAp//AEEOIiWIfaIQ6ofn/xfX/d01NWcuML7aVAqPBtUBWwl551n33j4a1HXPXMmmlNAsSzDYLPYCEq2' +
  'AsC4jC4kC4AkARCgCgAVCQCYBAf/8VBACr/8AQ44iJYx7ohDqh4/g/zepq5bDhvihkUB2SxSSq2IN1EkBumIQwbtoLgjGMU0rNkSMyy5IIrh' +
  'EjuBICtlAKlHAQEUEUkKgCQAQLLATVAkAEwUHP/xUEAMf/wBPDiYlkRQv2BVO33hc1EEkkuLSRwLISoStjNSyynPsjCoA1iI6IIsFfz+ziDE' +
  'YfYAUQ9sAYHn4AC0Pf0Z1INDMNpFAcBtzS0Mz/DazxQB8m2EtCYChEVUA0qEXP/xUEANf/wBNjihZKFmwO+2az8URwuwSWuSQ54iIlIbEng9' +
  'zigpNNNUqqcUsIZoEmijrD7v/CfcfDfvDkzO+5/g3vDkbUcBATWRAP//////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////' +
  '/////////////////////////////90H8LxPIKRGMIywMK4MWFgY3mYkoMLxMaTFhlgY1nkjKFMLAqDg'

test('kindOfName recognizes .ts case-insensitively as video', () => {
  assert.equal(kindOfName('broadcast.ts'), 'video')
  assert.equal(kindOfName('CAPTURE.TS'), 'video')
  assert.equal(kindOfName('component.tsx'), null)
  assert.equal(kindOfName('notes.txt'), null)
})

test('media-types registers .ts in MEDIA_EXTENSIONS and video/mp2t in MIME', () => {
  assert.equal(MEDIA_EXTENSIONS.has('.ts'), true)
  assert.equal(MIME['.ts'], 'video/mp2t')
})

test('remuxedMp4ForTs remuxes MPEG-TS to normalized-timestamp MP4 and caches concurrently', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'movara-ts-'))
  try {
    const tsPath = path.join(dir, 'clip.ts')
    const cacheDir = path.join(dir, 'cache')
    writeFileSync(tsPath, Buffer.from(TINY_TS_BASE64, 'base64'))
    const st = statSync(tsPath)

    const [a, b] = await Promise.all([
      remuxedMp4ForTs(tsPath, st.size, st.mtimeMs, cacheDir),
      remuxedMp4ForTs(tsPath, st.size, st.mtimeMs, cacheDir)
    ])
    assert.ok(a && b)
    assert.equal(a, b)
    assert.equal(a, remuxCachePath(tsPath, st.size, st.mtimeMs, cacheDir))

    const input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(a) })
    try {
      const firstTs = await input.getFirstTimestamp()
      const duration = await input.computeDuration()
      const vt = await input.getPrimaryVideoTrack()
      const at = await input.getPrimaryAudioTrack()
      assert.equal(firstTs, 0)
      assert.ok(duration > 0.15 && duration < 0.5, `unexpected duration ${duration}`)
      assert.equal(vt?.displayWidth, 64)
      assert.equal(vt?.displayHeight, 64)
      assert.ok(at !== null)
    } finally {
      input.dispose()
    }

    // Second lookup hits the cached MP4 directly.
    const hit = await remuxedMp4ForTs(tsPath, st.size, st.mtimeMs, cacheDir)
    assert.equal(hit, a)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remuxedMp4ForTs returns null for corrupt .ts without leaving temp files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'movara-ts-bad-'))
  try {
    const badPath = path.join(dir, 'bad.ts')
    const cacheDir = path.join(dir, 'cache')
    writeFileSync(badPath, Buffer.from('not a valid transport stream'))
    const st = statSync(badPath)

    const result = await remuxedMp4ForTs(badPath, st.size, st.mtimeMs, cacheDir)
    assert.equal(result, null)
    assert.deepEqual(readdirSync(cacheDir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pruneRemuxCache removes oldest entries while preserving keepPath', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'movara-ts-prune-'))
  try {
    const f1 = path.join(dir, 'old.mp4')
    const f2 = path.join(dir, 'mid.mp4')
    const f3 = path.join(dir, 'keep.mp4')
    writeFileSync(f1, Buffer.alloc(100, 1))
    writeFileSync(f2, Buffer.alloc(100, 2))
    writeFileSync(f3, Buffer.alloc(100, 3))
    utimesSync(f1, new Date(1000), new Date(1000))
    utimesSync(f2, new Date(2000), new Date(2000))
    utimesSync(f3, new Date(3000), new Date(3000))

    await pruneRemuxCache(dir, f3, 200)
    assert.deepEqual(readdirSync(dir).sort(), ['keep.mp4', 'mid.mp4'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function shiftTsPts(src: Buffer, deltaTicks: number): Buffer {
  const buf = Buffer.from(src)
  const decodePts = (o: number): number =>
    (buf[o] & 0x0e) * 536870912 + buf[o + 1] * 4194304 + (buf[o + 2] & 0xfe) * 16384 + buf[o + 3] * 128 + (buf[o + 4] >> 1)
  const encodePts = (o: number, pts: number, prefix: number): void => {
    buf[o] = (prefix << 4) | ((Math.floor(pts / 1073741824) & 0x07) << 1) | 1
    buf[o + 1] = Math.floor(pts / 4194304) & 0xff
    buf[o + 2] = ((Math.floor(pts / 32768) & 0x7f) << 1) | 1
    buf[o + 3] = Math.floor(pts / 128) & 0xff
    buf[o + 4] = ((pts & 0x7f) << 1) | 1
  }
  for (let p = 0; p + 188 <= buf.length; p += 188) {
    const pusi = (buf[p + 1] & 0x40) !== 0
    const pid = ((buf[p + 1] & 0x1f) << 8) | buf[p + 2]
    if (!pusi || pid === 0 || pid === 0x1000) continue
    const afc = (buf[p + 3] >> 4) & 3
    let off = p + 4
    if (afc === 2 || afc === 3) off += 1 + buf[off]
    if (off + 14 <= p + 188 && buf[off] === 0 && buf[off + 1] === 0 && buf[off + 2] === 1) {
      const flags = buf[off + 7] >> 6
      if (flags === 2 || flags === 3) {
        encodePts(off + 9, decodePts(off + 9) + deltaTicks, flags)
        if (flags === 3 && off + 19 <= p + 188) {
          encodePts(off + 14, decodePts(off + 14) + deltaTicks, 1)
        }
      }
    }
  }
  return buf
}

test('fastRemuxTsToMp4 normalizes large non-zero PTS offsets and reports monotonic progress', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'movara-ts-fast-'))
  try {
    const tsPath = path.join(dir, 'offset.ts')
    const outPath = path.join(dir, 'offset.mp4')
    const cacheDir = path.join(dir, 'cache')
    // Shift timestamps by +100 seconds (9,000,000 ticks at 90 kHz) and repeat 200x (~750 KB, ~60s).
    const base = Buffer.from(TINY_TS_BASE64, 'base64')
    const parts: Buffer[] = []
    for (let i = 0; i < 200; i++) {
      parts.push(shiftTsPts(base, 9_000_000 + i * 27_000))
    }
    writeFileSync(tsPath, Buffer.concat(parts))
    const st = statSync(tsPath)

    const progress: number[] = []
    const mode = await fastRemuxTsToMp4(tsPath, outPath, st.size, (f) => progress.push(f))
    assert.equal(mode, 'ok')
    assert.ok(progress.length >= 1)
    assert.equal(progress[progress.length - 1], 1)
    for (let i = 1; i < progress.length; i++) {
      assert.ok(progress[i] >= progress[i - 1], `progress went backwards: ${progress[i - 1]} -> ${progress[i]}`)
    }

    const input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(outPath) })
    try {
      assert.equal(await input.getFirstTimestamp(), 0)
      const dur = await input.computeDuration()
      assert.ok(dur > 55 && dur < 65, `unexpected duration ${dur}`)
      assert.ok((await input.getPrimaryVideoTrack()) !== null)
      assert.ok((await input.getPrimaryAudioTrack()) !== null)
    } finally {
      input.dispose()
    }

    const cachedProgress: number[] = []
    const cached = await remuxedMp4ForTs(tsPath, st.size, st.mtimeMs, cacheDir, (f) => cachedProgress.push(f))
    assert.ok(cached)
    assert.equal(cachedProgress[cachedProgress.length - 1], 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remuxedMp4ForTs pins session files against cache pruning and resyncs mid-stream glitches', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'movara-ts-pin-'))
  try {
    const base = Buffer.from(TINY_TS_BASE64, 'base64')
    const ts1 = path.join(dir, 'one.ts')
    const ts2 = path.join(dir, 'two.ts')
    const cacheDir = path.join(dir, 'cache')

    // Inject a 7-byte sync glitch mid-stream (after initial metadata/GOP) to verify fastRemuxTsToMp4 resyncs instead of falling back.
    const glitch = Buffer.concat([
      shiftTsPts(base, 1000),
      shiftTsPts(base, 28000),
      Buffer.from('GLITCH!'),
      shiftTsPts(base, 55000)
    ])
    writeFileSync(ts1, glitch)
    writeFileSync(ts2, shiftTsPts(base, 2000))
    const st1 = statSync(ts1)
    const st2 = statSync(ts2)

    const p1 = await remuxedMp4ForTs(ts1, st1.size, st1.mtimeMs, cacheDir)
    const p2 = await remuxedMp4ForTs(ts2, st2.size, st2.mtimeMs, cacheDir)
    assert.ok(p1 && p2)

    // Even with a 1-byte limit, session-pinned MP4s must stay on disk so timeline drops never re-remux.
    await pruneRemuxCache(cacheDir, p2, 1)
    assert.equal(statSync(p1).isFile(), true)
    assert.equal(statSync(p2).isFile(), true)

    const outDirect = path.join(dir, 'direct.mp4')
    assert.equal(await fastRemuxTsToMp4(ts1, outDirect, st1.size), 'ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
