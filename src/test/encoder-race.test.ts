// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// The faster encoder on this computer (export/encoder-race.ts), learned from
// the exports themselves: what is decided for each Encoder choice as the
// times come in, what is kept and for how long, and how the choice is said.
import './dom-stub'
import assert from 'node:assert/strict'
import test from 'node:test'
import { videoChoice } from '../renderer/src/export/encoder'
import {
  decide,
  encoderLine,
  encoderSummary,
  KEEP_RUNS,
  needsCpuAnswer,
  readTimes,
  SOFTWARE_MARGIN,
  TIME_MAX_AGE_MS,
  timesKey,
  typicalMs,
  withTime,
  type EncoderDecision,
  type EncoderTimes
} from '../renderer/src/export/encoder-race'
import { localizeMessage } from '../renderer/src/ui/errors'
import { setLang, t } from '../renderer/src/ui/strings'

const c1080 = videoChoice('avc', 1920, 1080, 30, 8e6)
const hwOk = { ok: true, hw: 'prefer-hardware' as const }
const swOnly = { ok: true, hw: 'prefer-software' as const }
const times = (hw?: number, sw?: number): EncoderTimes => ({
  ...(hw !== undefined ? { hw: { ms: [hw], at: 1000 } } : {}),
  ...(sw !== undefined ? { sw: { ms: [sw], at: 1000 } } : {})
})
const pick = (d: EncoderDecision): string[] => [d.hw, d.reason]

test('Automatic times the graphics card, then the CPU, then takes the faster', () => {
  assert.deepEqual(pick(decide(c1080, 'auto', hwOk, undefined)), ['prefer-hardware', 'learnHw'])
  assert.deepEqual(pick(decide(c1080, 'auto', hwOk, times(10.6))), ['prefer-software', 'learnSw'])
  // The RX 580 + Ryzen 9 3900X at 1080p: about 10.6 against 8.1 ms a frame.
  const third = decide(c1080, 'auto', hwOk, times(10.6, 8.1))
  assert.deepEqual([...pick(third), third.hwMs, third.swMs], ['prefer-software', 'faster', 10.6, 8.1])
  // The CPU is taken only when clearly faster.
  assert.equal(decide(c1080, 'auto', hwOk, times(10, 10 / SOFTWARE_MARGIN + 0.01)).hw, 'prefer-hardware')
  assert.equal(decide(c1080, 'auto', hwOk, times(10, 10)).hw, 'prefer-hardware')
  assert.equal(decide(c1080, 'auto', hwOk, times(5, 9)).hw, 'prefer-hardware')
})

test('a choice the user made, or the browser forces, is not second-guessed', () => {
  assert.deepEqual(pick(decide(c1080, 'hardware', hwOk, times(10, 5))), ['prefer-hardware', 'chosen'])
  assert.deepEqual(pick(decide(c1080, 'software', hwOk, times(5, 10))), ['prefer-software', 'chosen'])
  assert.deepEqual(pick(decide(c1080, 'auto', swOnly, times(5, 10))), ['prefer-software', 'hwRefused'])
  assert.deepEqual(pick(decide(c1080, 'auto', swOnly, undefined, true)), ['prefer-software', 'hwFailed'])
  // The CPU encoder refuses: the graphics card, nothing to learn.
  assert.deepEqual(pick(decide(c1080, 'auto', hwOk, times(10), false, false)), ['prefer-hardware', 'onlyOption'])
})

test('the CPU encoder is asked only when the next export would time it', () => {
  assert.equal(needsCpuAnswer('auto', hwOk, times(10)), true)
  assert.equal(needsCpuAnswer('auto', hwOk, undefined), false)
  assert.equal(needsCpuAnswer('auto', hwOk, times(10, 8)), false)
  assert.equal(needsCpuAnswer('hardware', hwOk, times(10)), false)
  assert.equal(needsCpuAnswer('auto', swOnly, times(10)), false)
})

test('times are kept per choice and computer, the last few, for a month', () => {
  const key = timesKey(c1080, 'AMD Radeon RX 580|143')
  assert.equal(key, 'avc|1920x1080|30|8|AMD Radeon RX 580|143')
  assert.notEqual(timesKey(videoChoice('avc', 1920, 1080, 60, 8e6), 'x'), timesKey(c1080, 'x'))
  let all: Record<string, EncoderTimes> = {}
  for (const ms of [12, 9, 10, 30]) all = withTime(all, key, 'prefer-hardware', ms, 5000)
  const kept = readTimes(JSON.stringify(all), 6000)[key]
  assert.equal(kept.hw?.ms.length, KEEP_RUNS)
  assert.deepEqual(kept.hw?.ms, [9, 10, 30])
  // The middle one, so one slow export does not decide.
  assert.equal(typicalMs(kept.hw), 10)
  assert.equal(kept.sw, undefined)
  all = withTime(all, key, 'prefer-software', 8.123, 5000)
  assert.deepEqual(readTimes(JSON.stringify(all), 6000)[key].sw?.ms, [8.12])
  // Old or broken ones are dropped.
  assert.deepEqual(readTimes(JSON.stringify(all), 5000 + TIME_MAX_AGE_MS), {})
  assert.deepEqual(readTimes('not json', 0), {})
  assert.deepEqual(readTimes(JSON.stringify({ k: { hw: { ms: [-1], at: 1 } } }), 10), {})
  assert.deepEqual(readTimes(null, 0), {})
})

test('the export window says which encoder and why', () => {
  const say = (d: EncoderDecision): string => {
    const l = encoderLine(d)
    return t(l.key, l.params)
  }
  assert.equal(say(decide(c1080, 'auto', hwOk, times(10.6, 8.1))), 'Encoder: CPU (software), the faster one in your exports here (8.1 vs 11 ms a frame)')
  assert.equal(say(decide(c1080, 'auto', hwOk, times(7.25, 12))), 'Encoder: graphics card (hardware), the faster one in your exports here (7.3 vs 12 ms a frame)')
  assert.equal(say(decide(c1080, 'auto', hwOk, undefined)), 'Encoder: graphics card (hardware), timed in this export; the next one times the CPU, then the faster is used')
  assert.equal(say(decide(c1080, 'auto', hwOk, times(10.6))), 'Encoder: CPU (software), timed in this export to compare with the graphics card (11 ms a frame)')
  assert.equal(say(decide(c1080, 'hardware', hwOk, undefined)), 'Encoder: graphics card (hardware), chosen')
  assert.equal(say(decide(c1080, 'software', swOnly, undefined)), 'Encoder: CPU (software), chosen')
  assert.equal(say(decide(c1080, 'auto', swOnly, undefined)), 'Encoder: CPU (software), the graphics card does not take this')
  assert.equal(say(decide(c1080, 'auto', hwOk, times(10), false, false)), 'Encoder: graphics card (hardware), the CPU encoder does not take this')
  // (The export check's regular expression still finds hardware or software.)
  for (const d of [decide(c1080, 'auto', hwOk, times(9, 12)), decide(c1080, 'auto', hwOk, undefined)]) assert.match(say(d), /Encoder: .*\((hardware|software)\)/)
})

test('the progress card says it too, in English and Turkish', () => {
  const sw = encoderSummary(decide(c1080, 'auto', hwOk, times(10.6, 8.1)))
  assert.equal(sw, 'CPU encoder (faster in your exports here: 8.1 vs 11 ms a frame)')
  assert.equal(encoderSummary(decide(c1080, 'auto', hwOk, undefined)), 'graphics card encoder (timed in this export, to compare with the CPU)')
  assert.equal(encoderSummary(decide(c1080, 'auto', hwOk, times(10))), 'CPU encoder (timed in this export, to compare with the graphics card)')
  assert.equal(encoderSummary(decide(c1080, 'hardware', hwOk, undefined)), 'graphics card encoder (chosen)')
  setLang('tr')
  try {
    assert.equal(localizeMessage(`MP4 · 1920 × 1080 · ${sw}`), 'MP4 · 1920 × 1080 · işlemci kodlayıcısı (buradaki dışa aktarmalarınızda daha hızlı: kare başına 8,1 - 11 ms)')
    assert.equal(localizeMessage('graphics card encoder (timed in this export, to compare with the CPU)'), 'ekran kartı kodlayıcısı (işlemciyle karşılaştırmak için bu dışa aktarmada ölçülüyor)')
    assert.equal(localizeMessage('CPU encoder (timed in this export, to compare with the graphics card)'), 'işlemci kodlayıcısı (ekran kartıyla karşılaştırmak için bu dışa aktarmada ölçülüyor)')
    assert.equal(localizeMessage('graphics card encoder (chosen)'), 'ekran kartı kodlayıcısı (seçildi)')
    assert.equal(localizeMessage('graphics card encoder'), 'ekran kartı kodlayıcısı')
  } finally {
    setLang('en')
  }
})
