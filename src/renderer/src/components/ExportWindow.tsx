// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// The export window (phase Ç3b, decision 9): one window for a video, its
// sound alone and a still frame, made of the building blocks (ui/) with its
// words in t(). Presets YouTube 1080p, YouTube 4K and Shorts / Reels set the
// size, rate, quality and loudness; any change after makes it Custom. The
// range is the in and out points (I / O on the timeline; export/marks.ts),
// else two cut marks, else the whole film. Choices this computer cannot
// encode are closed, the reason on their tip (encoder.ts). It replaced
// Ç3a's still-frame dialog and the old Export settings dialog.
//
// DENEME-4, worker W: the outputs are ticks (video, sound alone, this frame:
// one or more, made one after another into the same folder under the same
// name, export/outputs.ts); the settings on the left, each output's under
// its own tick; on the right what will be written, the check's one line
// (Preflight.tsx) and what stops the export, red and first.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Button, Checkbox, Dialog, Field, Icon, NumberField, Segmented, Select, Toggle, Tooltip, useT, type IconName, type SegmentOption, type SelectOption } from '../ui'
import { PreflightList } from './Preflight'
import { type ExportSettings, stillSize, type StillSize } from '../export/exporter'
import { EXPORT_FORMATS, formatOf, safeFileName, type ExportContainer } from '../export/formats'
import { chosenOutputs, outputPaths, runOutputs, type OutputKind } from '../export/outputs'
import { api } from '../platform'
import {
  CUSTOM_MBPS_MAX,
  CUSTOM_MBPS_MIN,
  customMbpsAtStart,
  initialExportDefaults,
  isUpscaling,
  minimumVideoBitrate,
  normalizeByDefault,
  outSize,
  QUALITY_HIGH_FACTOR,
  QUALITY_MAXIMUM,
  QUALITY_STANDARD,
  recommendedBitrate,
  resolutionChoices,
  scaleForLines,
  sourceVideoFps,
  sourceVideoSize,
  videoBitrateOf,
  youtubePresetHolds
} from '../export/quality'
import { codecLabel, exportVideoCodec, fpsLabel, hardwareFailed, probeEncoder, videoChoice, type EncoderPref, type EncoderVerdict, type VideoChoice } from '../export/encoder'
import { decide, encoderLine, keptTimes, needsCpuAnswer, type EncoderDecision } from '../export/encoder-race'
import { codeFilmsEnlarged, hdrShown } from '../export/preflight'
import { exportMarks, markedRange, setExportMark, subscribeExportMarks } from '../export/marks'
import { saveStillFrame } from '../export/still-save'
import { sizeLabel } from '../export/verify'
import { fmtNum, fmtTime, localNum } from '../ui/format'
import { FRAME_RATES } from '../timeline/rates'
import { projectDuration, type ShortSegment } from '../types'
import { useStore } from '../state/store'
import { codeFilms } from '../media/codefilm'
import { codecCaps } from '../export/codec-caps'
import { pickExportFormat, type CodecCaps, type CodecReason } from '../export/codec-pick'
import { GIF_LARGE_BYTES, GIF_LONG_SEC, GIF_RATE_DEFAULT, GIF_RATES, GIF_WIDTH_DEFAULT, gifEstimate, gifSize, gifWidths } from '../export/gif'
import './export/export.css'
import { CoverPick, NamePlace, useCoverOn, useExportPlace } from './export/ExportPlace'
import { cleanStem, stemProblem } from '../../../shared/export-place'
import { stemOf } from '../export/outputs'
import { confirmDialog } from '../ui/confirm'
import { notify, t as say } from '../ui'

export type ExportKind = 'video' | 'sound' | 'frame'
export type ExportPreset = 'yt1080' | 'yt4k' | 'shorts' | 'custom'

interface Request {
  kind: ExportKind
  segments?: ShortSegment[]
  stamp: number
}

let request: Request | null = null
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const fn of [...listeners]) fn()
}
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Opens the window (Export, File → This frame, the camera button, a Short's
 *  export): on its video, sound or frame part. */
export function openExportWindow(kind: ExportKind = 'video', segments?: ShortSegment[]): void {
  const ex = useStore.getState().exportStatus
  if (ex && !ex.done) return // one export at a time
  request = { kind, segments, stamp: Date.now() }
  emit()
}

export function closeExportWindow(): void {
  request = null
  emit()
}

const PRESET_KEY = 'snipp-export-preset'
const YOUTUBE_KEY = 'snipp-export-youtube'
/** The last bitrate typed by hand (Mb/s; 0: a quality choice). */
const MBPS_KEY = 'snipp-export-mbps'
const TARGET_KEY = 'snipp-export-target'
const RESOLUTION_KEY = 'snipp-export-resolution'
const FPS_KEY = 'snipp-export-fps'
const QUALITY_KEY = 'snipp-export-quality'
const VIDEO_FORMAT_KEY = 'snipp-export-video-format'
const SOUND_FORMAT_KEY = 'snipp-export-sound-format'
const VIDEO_NORMALIZE_KEY = 'snipp-export-video-normalize'
const SOUND_NORMALIZE_KEY = 'snipp-export-sound-normalize'
const ENCODER_KEY = 'snipp-export-encoder'
const VIDEO_CODEC_KEY = 'snipp-export-video-codec'
const remembered = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const remember = (key: string, v: string): void => {
  try {
    localStorage.setItem(key, v)
  } catch {
    /* not kept */
  }
}
const rememberedChoice = <T extends string>(key: string, choices: readonly T[], fallback: T): T => {
  const value = remembered(key)
  return choices.includes(value as T) ? value as T : fallback
}
const rememberedNumber = (key: string, fallback: number, choices?: readonly number[]): number => {
  const value = remembered(key)
  const number = value === null ? NaN : Number(value)
  if (!Number.isFinite(number)) return fallback
  return choices && !choices.some((choice) => Math.abs(choice - number) < 1e-9) ? fallback : number
}
const rememberedQualityFactor = (): number => {
  // Keep profiles that saved the prior 0.04 Standard target on Standard (now 0.08).
  if (remembered(QUALITY_KEY) === '0.04') return QUALITY_STANDARD
  return rememberedNumber(QUALITY_KEY, QUALITY_HIGH_FACTOR, [QUALITY_STANDARD, QUALITY_HIGH_FACTOR, QUALITY_MAXIMUM])
}
const rememberedFlag = (key: string, fallback: boolean): boolean => {
  const value = remembered(key)
  return value === '1' ? true : value === '0' ? false : fallback
}

/** A video or its sound alone: `path`, its file already chosen (several
 *  outputs in one run); resolves true when the file is in place. */
type OnVideo = (s: ExportSettings, path?: string) => Promise<boolean> | void

export function ExportWindow({ onVideo, onSegments }: { onVideo: OnVideo; onSegments: (segments: ShortSegment[], s: ExportSettings) => void }): JSX.Element | null {
  const req = useSyncExternalStore(subscribe, () => request, () => request)
  if (!req) return null
  return <ExportBody key={req.stamp} req={req} onVideo={onVideo} onSegments={onSegments} />
}

function ExportBody({ req, onVideo, onSegments }: { req: Request; onVideo: OnVideo; onSegments: (segments: ShortSegment[], s: ExportSettings) => void }): JSX.Element {
  const tr = useT()
  const project = useStore((s) => s.project)
  const cutMarks = useStore((s) => s.cutMarks)
  const playhead = useStore((s) => s.currentTime)
  const marks = useSyncExternalStore(subscribeExportMarks, exportMarks, exportMarks)
  const segments = req.segments ?? null
  const forSegments = !!segments?.length
  const dur = projectDuration(project)
  const { width: pw, height: ph } = project.settings
  const shortsMode = project.mode === 'shorts'
  const vertical = ph > pw
  const shortsOk = forSegments || shortsMode || vertical

  // ---- what: the outputs, ticked (DENEME-4, worker W) ---------------------------
  // One or more of video, sound alone and this frame; a Shorts batch is one
  // kind at a time (each run asks its own folder).
  const firstKind: ExportKind = forSegments && req.kind === 'frame' ? 'video' : req.kind
  const [out, setOut] = useState<Record<OutputKind, boolean>>({ video: firstKind === 'video', gif: false, sound: firstKind === 'sound', frame: firstKind === 'frame' })
  const tick = (k: OutputKind, on: boolean): void => setOut((o) => (forSegments ? { video: k === 'video' ? on : !on, gif: false, sound: k === 'sound' ? on : !on, frame: false } : { ...o, [k]: on }))
  const outs = chosenOutputs(out)
  const moving = out.video || out.sound || out.gif

  // ---- the preset that sets the rest ------------------------------------------
  // When a video is loaded, initialize resolution and FPS from project
  // settings (ignoring stale localStorage FPS / upscaling presets). Only empty
  // projects fall back to yt1080 / localStorage defaults.
  const hasVideo = project.assets.some((a) => a.kind === 'video' && !a.missing)
  const sourceFps = useMemo(() => sourceVideoFps(project), [project])
  const ytHolds = { yt1080: youtubePresetHolds(1080, pw, ph), yt4k: youtubePresetHolds(2160, pw, ph) }
  const settingsOf = (p: ExportPreset): { target: 'shorts' | 'landscape'; scale: number; youtube: boolean } => {
    if (p === 'shorts') {
      const t = shortsMode || forSegments ? 'shorts' : 'landscape'
      const [bw, bh] = t === 'shorts' ? [1080, 1920] : [pw, ph]
      return { target: t, scale: scaleForLines(bw, bh, 1080), youtube: false }
    }
    if (p === 'custom') return { target: shortsMode ? 'shorts' : 'landscape', scale: 1, youtube: remembered(YOUTUBE_KEY) !== '0' }
    return { target: 'landscape', scale: scaleForLines(pw, ph, p === 'yt4k' ? 2160 : 1080), youtube: true }
  }
  const initialDefaults = useMemo(() => {
    const keptTargetRaw = remembered(TARGET_KEY)
    const keptScaleRaw = remembered(RESOLUTION_KEY)
    const keptFpsRaw = remembered(FPS_KEY)
    const keptScaleNum = keptScaleRaw === null ? NaN : Number(keptScaleRaw)
    const keptFpsNum = keptFpsRaw === null ? NaN : Number(keptFpsRaw)
    return initialExportDefaults({
      hasVideo,
      forSegments,
      shortsMode,
      vertical,
      width: pw,
      height: ph,
      projectFps: project.settings.fps,
      sourceFps,
      keptPreset: remembered(PRESET_KEY),
      keptTarget: keptTargetRaw === 'shorts' || keptTargetRaw === 'landscape' ? keptTargetRaw : null,
      keptScale: Number.isFinite(keptScaleNum) ? keptScaleNum : null,
      keptFps: Number.isFinite(keptFpsNum) && keptFpsNum > 0 ? keptFpsNum : null,
      keptYoutube: remembered(YOUTUBE_KEY),
      keptMbps: remembered(MBPS_KEY)
    })
    // Compute initial defaults once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (initialDefaults.resetStoredFps) remember(FPS_KEY, String(initialDefaults.fps))
  }, [initialDefaults])
  const [preset, setPreset] = useState<ExportPreset>(initialDefaults.preset)
  const [target, setTarget] = useState<'shorts' | 'landscape'>(initialDefaults.target)
  const [resolutionScale, setResolutionScale] = useState(initialDefaults.resolutionScale)
  const [fps, setFps] = useState(initialDefaults.fps)
  const rateChoices = useMemo(() => {
    const rates = [...FRAME_RATES]
    for (const extra of [project.settings.fps, sourceFps, fps]) {
      if (extra !== null && Number.isFinite(extra) && extra > 0 && !rates.some((r) => Math.abs(r - extra) < 1e-6)) {
        rates.push(extra)
      }
    }
    return rates.sort((a, b) => a - b)
  }, [project.settings.fps, sourceFps, fps])
  const [bitrateFactor, setBitrateFactor] = useState(rememberedQualityFactor)
  // (The last one typed comes back with the Custom preset: KLISTE-PLAN.md, item 5.)
  const [customMbps, setCustomMbps] = useState(initialDefaults.customMbps)
  const [videoFormat, setVideoFormat] = useState<ExportContainer>(() => rememberedChoice(VIDEO_FORMAT_KEY, EXPORT_FORMATS.filter((format) => !format.audioOnly).map((format) => format.id), 'mp4'))
  const [soundFormat, setSoundFormat] = useState<ExportContainer>(() => rememberedChoice(SOUND_FORMAT_KEY, EXPORT_FORMATS.filter((format) => format.audioOnly).map((format) => format.id), 'm4a'))
  // Normalize: its own tick for the video and for the sound alone (phase Ç3
  // patch, S-4: on by default only under a YouTube preset, not carried into
  // Sound only).
  const [videoNormalize, setVideoNormalize] = useState(() => rememberedFlag(VIDEO_NORMALIZE_KEY, normalizeByDefault('video', initialDefaults.preset)))
  const [soundNormalize, setSoundNormalize] = useState(() => rememberedFlag(SOUND_NORMALIZE_KEY, false))
  const [youtube, setYoutube] = useState(() => rememberedFlag(YOUTUBE_KEY, initialDefaults.youtube))
  // The encoder (cila E): Automatic (the faster of the two on this computer,
  // measured once: export/encoder-race.ts), the graphics card, or the CPU (the
  // way out of a graphics card's encoder that misbehaves).
  const [encoderPref, setEncoderPref] = useState<EncoderPref>(() => rememberedChoice(ENCODER_KEY, ['auto', 'hardware', 'software'], 'auto'))
  // An MP4's codec: H.264 (plays everywhere, the default) or H.265 (the
  // graphics card's encoder: smaller files, not always faster: encoder.ts).
  const [videoCodec, setVideoCodec] = useState<'avc' | 'hevc'>(() => rememberedChoice(VIDEO_CODEC_KEY, ['avc', 'hevc'], 'avc'))
  // These are profile preferences, not project settings. Save on every change
  // so closing the dialog or switching projects does not discard the choices.
  useEffect(() => {
    remember(PRESET_KEY, preset)
    remember(MBPS_KEY, String(customMbps))
    remember(TARGET_KEY, target)
    remember(RESOLUTION_KEY, String(resolutionScale))
    remember(FPS_KEY, String(fps))
    remember(QUALITY_KEY, String(bitrateFactor))
    remember(VIDEO_FORMAT_KEY, videoFormat)
    remember(SOUND_FORMAT_KEY, soundFormat)
    remember(VIDEO_NORMALIZE_KEY, videoNormalize ? '1' : '0')
    remember(SOUND_NORMALIZE_KEY, soundNormalize ? '1' : '0')
    remember(YOUTUBE_KEY, youtube ? '1' : '0')
    remember(ENCODER_KEY, encoderPref)
    remember(VIDEO_CODEC_KEY, videoCodec)
  }, [preset, customMbps, target, resolutionScale, fps, bitrateFactor, videoFormat, soundFormat, videoNormalize, soundNormalize, youtube, encoderPref, videoCodec])
  const vFmt = formatOf(videoFormat)
  const sFmt = formatOf(soundFormat)
  // A container this computer cannot encode moves, and the window says why
  // (phase 10b.1: no AAC → WebM / MP3, no H.264 → WebM). With both encoders
  // (Windows, a Mac) nothing moves.
  const [caps, setCaps] = useState<CodecCaps | null>(null)
  useEffect(() => {
    let live = true
    void codecCaps().then((c) => live && setCaps(c))
    return () => {
      live = false
    }
  }, [])
  const [codecMoved, setCodecMoved] = useState<CodecReason[]>([])
  useEffect(() => {
    if (!caps) return
    const moved: CodecReason[] = []
    if (out.video) {
      const pick = pickExportFormat(videoFormat, caps)
      if (pick.container !== videoFormat) {
        setVideoFormat(pick.container)
        moved.push(...pick.reasons)
      }
    }
    if (out.sound) {
      const pick = pickExportFormat(soundFormat, caps)
      if (pick.container !== soundFormat) {
        setSoundFormat(pick.container)
        moved.push(...pick.reasons)
      }
    }
    if (moved.length) setCodecMoved((was) => [...new Set([...was, ...moved])])
  }, [caps, videoFormat, soundFormat, out.video, out.sound])

  const applyPreset = (p: ExportPreset): void => {
    setPreset(p)
    if (p === 'custom') return
    const s = settingsOf(p)
    setVideoFormat('mp4')
    setTarget(s.target)
    setResolutionScale(s.scale)
    setFps(sourceFps ?? project.settings.fps)
    setBitrateFactor(QUALITY_HIGH_FACTOR)
    setCustomMbps(0)
    setVideoNormalize(normalizeByDefault('video', p))
    setYoutube(s.youtube)
  }
  /** A field changed by hand: the preset no longer holds. */
  const custom = (): void => setPreset('custom')

  // ---- the frame's size and the encoder's answers ----------------------------
  const shorts = forSegments || (shortsMode && target === 'shorts')
  const baseW = shorts ? 1080 : pw
  const baseH = shorts ? 1920 : ph
  const sizes = resolutionChoices(baseW, baseH)
  useEffect(() => {
    if (!sizes.some((o) => Math.abs(o.scale - resolutionScale) < 1e-9)) setResolutionScale(1)
  }, [sizes, resolutionScale])
  const [outW, outH] = outSize(baseW, baseH, resolutionScale)
  // The GIF (KOLAY-PLAN.md, item 1): its width (none wider than the frame)
  // and frame rate; the range is the window's.
  const gifChoices = gifWidths(baseW)
  const [gifWidthAsked, setGifWidth] = useState(GIF_WIDTH_DEFAULT)
  const gifWidth = gifChoices.includes(gifWidthAsked) ? gifWidthAsked : gifChoices.filter((w) => w <= gifWidthAsked).pop() ?? gifChoices[0]
  const [gifFps, setGifFps] = useState(GIF_RATE_DEFAULT)
  const gif = gifSize(baseW, baseH, gifWidth)
  const codec = exportVideoCodec(videoFormat, videoCodec)
  const bitrateFor = (w: number, h: number, f: number): number => (customMbps > 0 ? customMbps * 1_000_000 : videoBitrateOf(w, h, f, bitrateFactor))
  const choiceOf = (w: number, h: number, f: number): VideoChoice => videoChoice(codec, w, h, f, bitrateFor(w, h, f), encoderPref)
  const keyOf = (c: VideoChoice): string => `${c.codec}|${c.width}x${c.height}|${c.fps}|${c.bitrate}${c.software ? '|sw' : ''}`
  const [verdicts, setVerdicts] = useState<Record<string, EncoderVerdict>>({})
  const sizesKey = sizes.map((o) => `${o.w}x${o.h}`).join(',')
  const ratesKey = rateChoices.map((f) => f.toFixed(4)).join(',')
  useEffect(() => {
    if (!out.video) return
    let live = true
    const choices = [
      videoChoice(codec, outW, outH, fps, bitrateFor(outW, outH, fps), encoderPref),
      ...sizes.flatMap((o) => rateChoices.map((f) => choiceOf(o.w, o.h, f)))
    ]
    const seen = new Set<string>()
    const queue = choices.filter((c) => {
      const key = keyOf(c)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    let index = 0
    let timer = 0
    const next = (): void => {
      if (!live || index >= queue.length) return
      const c = queue[index++]
      void probeEncoder(c).then((v) => {
        if (!live) return
        setVerdicts((prev) => (prev[keyOf(c)] ? prev : { ...prev, [keyOf(c)]: v }))
        timer = window.setTimeout(next, 24)
      })
    }
    // Let the dialog paint before asking the browser about every offered
    // encoder combination. The selected setting is checked first; remaining
    // choices are filled in gradually so opening Export stays responsive.
    timer = window.setTimeout(next, 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // (sizesKey and ratesKey stand for sizes and rateChoices; choiceOf reads codec and the quality.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizesKey, ratesKey, codec, bitrateFactor, customMbps, out.video, encoderPref, outW, outH, fps])
  const verdictOf = (w: number, h: number, f: number): EncoderVerdict | undefined => verdicts[keyOf(choiceOf(w, h, f))]
  const refusedText = (w: number, h: number, f: number): string =>
    tr(codec === 'hevc' ? 'export.encoder.refusedHevc' : 'export.encoder.refused', { codec: codecLabel(codec), size: `${w} × ${h}`, fps: localNum(fpsLabel(f)), mbps: fmtNum(bitrateFor(w, h, f) / 1e6, 1, true) })
  const [webmVerdict, setWebmVerdict] = useState<EncoderVerdict | undefined>()
  useEffect(() => {
    if (!out.video) return
    let live = true
    void probeEncoder(videoChoice('vp9', outW, outH, fps, videoBitrateOf(outW, outH, fps, bitrateFactor), encoderPref)).then((v) => live && setWebmVerdict(v))
    return () => {
      live = false
    }
  }, [outW, outH, fps, bitrateFactor, out.video, encoderPref])
  // Whether H.265 is there at this size (said beside it in the Codec field).
  const [hevcVerdict, setHevcVerdict] = useState<EncoderVerdict | undefined>()
  useEffect(() => {
    if (!out.video || videoFormat !== 'mp4') return
    let live = true
    void probeEncoder(videoChoice('hevc', outW, outH, fps, bitrateFor(outW, outH, fps), encoderPref)).then((v) => live && setHevcVerdict(v))
    return () => {
      live = false
    }
    // (bitrateFor reads bitrateFactor and customMbps.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outW, outH, fps, bitrateFactor, customMbps, out.video, encoderPref, videoFormat])
  const current = verdictOf(outW, outH, fps)
  // Which encoder this export will use, and why: on Automatic, the faster
  // one in this computer's earlier exports of the same choice (the first two
  // exports time one each). The same decision the exporter makes.
  const [decision, setDecision] = useState<EncoderDecision | undefined>()
  useEffect(() => {
    setDecision(undefined)
    if (!out.video || !current?.ok) return
    const c = videoChoice(codec, outW, outH, fps, bitrateFor(outW, outH, fps), encoderPref)
    const times = keptTimes(c)
    if (!needsCpuAnswer(encoderPref, current, times)) {
      setDecision(decide(c, encoderPref, current, times, hardwareFailed(c)))
      return
    }
    let live = true
    void probeEncoder(videoChoice(codec, outW, outH, fps, bitrateFor(outW, outH, fps), 'software'))
      .then((v) => v.ok, () => false)
      .then((cpu) => live && setDecision(decide(c, encoderPref, current, times, hardwareFailed(c), cpu)))
    return () => {
      live = false
    }
    // (bitrateFor reads bitrateFactor and customMbps.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, codec, outW, outH, fps, bitrateFactor, customMbps, encoderPref, out.video])
  const noteOf = (v: EncoderVerdict | undefined): string => (!v ? '' : !v.ok ? ` (${tr('export.encoder.closed')})` : v.hw === 'prefer-software' ? ` (${tr('export.encoder.slow')})` : '')

  // ---- the range ----------------------------------------------------------
  const marked = markedRange(marks, dur) ?? (cutMarks.length >= 2 ? ([Math.min(...cutMarks), Math.max(...cutMarks)] as [number, number]) : null)
  const [rangeMode, setRangeMode] = useState<'all' | 'inout'>(marked && !forSegments ? 'inout' : 'all')
  const [inPoint, setInPoint] = useState(marked?.[0] ?? 0)
  const [outPoint, setOutPoint] = useState(marked?.[1] ?? dur)
  const setIn = (v: number): void => {
    const a = Math.max(0, Math.min(v, dur))
    setInPoint(a)
    setExportMark('in', a)
    if (outPoint <= a) setOutPoint(dur)
  }
  const setOutP = (v: number): void => {
    const b = Math.max(0, Math.min(v, dur))
    setOutPoint(b)
    setExportMark('out', b)
    if (inPoint >= b) setInPoint(0)
  }
  const ranged = !forSegments && rangeMode === 'inout' && outPoint > inPoint
  const seconds = forSegments ? segments!.reduce((n, s) => n + (s.end - s.start), 0) : ranged ? outPoint - inPoint : dur

  // ---- what is said before it starts -----------------------------------------
  const enlarged = out.video ? codeFilmsEnlarged(project, outH) : []
  // (Phase 5e: a code clip found unstable or in error is said before the export.)
  const doubtful = !moving ? [] : project.assets.filter((a) => a.kind === 'code' && Object.values(project.clips).some((c) => c.assetId === a.id)).map((a) => ({ name: a.name, v: codeFilms.verdict(a.id)?.verdict })).filter((x) => x.v === 'unstable' || x.v === 'error')
  const hdr = useMemo(() => (!moving ? [] : hdrShown(project, ranged ? [inPoint, outPoint] : undefined)), [project, moving, ranged, inPoint, outPoint])
  const soloed = project.tracks.some((t) => t.solo)
  const vBitrate = bitrateFor(outW, outH, fps)
  const sourceSize = useMemo(() => sourceVideoSize(project), [project])
  const upscaling = out.video && isUpscaling(outW, outH, sourceSize, shorts)
  const minCustomBitrate = minimumVideoBitrate(outW, outH, fps)
  const recBitrate = recommendedBitrate(outW, outH, fps)
  const lowBitrateWarn = out.video && customMbps > 0 && customMbps * 1_000_000 < minCustomBitrate
  const audioBytes = (f: typeof vFmt): number => ((f.audioBitrate || 48_000 * 2 * 16) / 8) * seconds
  const gifBytes = gifEstimate(gif.w, gif.h, gifFps, seconds)
  const gifLong = out.gif && (seconds > GIF_LONG_SEC || gifBytes > GIF_LARGE_BYTES)
  const estBytes = (out.video ? (vBitrate / 8) * seconds + audioBytes(vFmt) : 0) + (out.sound ? audioBytes(sFmt) : 0) + (out.gif ? gifBytes : 0)
  // R28 (Ç3a, a known limit): said beside "hardware" at 2160 lines over 30 fps.
  const levelNote = out.video && codec === 'avc' && current?.ok && current.hw === 'prefer-hardware' && Math.min(outW, outH) >= 2160 && fps > 30

  // ---- the still --------------------------------------------------------------
  const [stillSz, setStillSz] = useState<StillSize>('project')
  const [stillFormat, setStillFormat] = useState<'png' | 'jpeg'>('png')
  const [stillTexts, setStillTexts] = useState(true)
  const own = stillSize(project, { size: 'project', shorts: shortsMode })
  const big = stillSize(project, { size: '4k', shorts: shortsMode })
  const still = stillSz === '4k' ? big : own

  // ---- the files, and what stops them ----------------------------------------
  const stillExt = stillFormat === 'jpeg' ? 'jpg' : 'png'
  const extOf = (k: OutputKind): string => (k === 'video' ? vFmt.ext : k === 'gif' ? 'gif' : k === 'sound' ? sFmt.ext : stillExt)
  // REF-AB item 11: the name is typed in the window (its default, as before:
  // the project's name; a frame alone, with its moment: still-save.ts), the
  // place is the last export folder, the cover a frame beside the video.
  const defaultStem = outs.length === 1 && outs[0] === 'frame' ? cleanStem(`${safeFileName(project.name, 'frame')}-${playhead.toFixed(2)}s`) : cleanStem(safeFileName(project.name))
  const [typedStem, setTypedStem] = useState<string | null>(null)
  const stem = typedStem ?? defaultStem
  const where = useExportPlace()
  const [coverOn, setCoverOn] = useCoverOn()
  const [coverAt, setCoverAt] = useState(playhead)
  const cover = coverOn && out.video && !forSegments
  const coverName = (s: string): string => `${s}-${say('refp.export.cover.suffix')}.png`
  const fileOf = (k: OutputKind): string => `${stem}.${extOf(k)}`
  // (An empty timeline has nothing to export: the button is off and the line
  // above says why. It said "All clear" and failed after the save dialog:
  // phase 11b, U3.)
  const blockers: { id: string; text: string }[] = [
    ...(outs.length === 0 ? [{ id: 'none', text: tr('w4.export.blocked.none') }] : []),
    ...(!forSegments && stemProblem(stem) !== null ? [{ id: 'name', text: tr(stemProblem(stem) === 'empty' ? 'refp.export.name.empty' : 'refp.export.name.bad') }] : []),
    ...(moving && !forSegments && dur <= 0 ? [{ id: 'empty', text: tr('err.timelineEmpty') }] : []),
    ...(out.video && current?.ok === false ? [{ id: 'encoder', text: tr('w4.export.blocked.encoder', { why: refusedText(outW, outH, fps) }) }] : [])
  ]
  const blocked = blockers.length > 0

  const settingsFor = (k: 'video' | 'sound' | 'gif'): ExportSettings =>
    k === 'gif'
      ? { resolutionScale: gif.w / baseW, fps: gifFps, bitrateFactor, target: forSegments ? 'shorts' : target, container: 'gif', gifWidth: gif.w, range: ranged ? [inPoint, outPoint] : undefined }
      : {
    resolutionScale,
    fps,
    bitrateFactor,
    target: forSegments ? 'shorts' : target,
    container: k === 'sound' ? soundFormat : videoFormat,
    normalize: k === 'sound' ? soundNormalize : videoNormalize,
    ...(k === 'video' && !forSegments && youtube ? { youtube: true } : {}),
    ...(k === 'video' && encoderPref !== 'auto' ? { encoder: encoderPref } : {}),
    ...(k === 'video' && videoFormat === 'mp4' && videoCodec === 'hevc' ? { videoCodec: 'hevc' as const } : {}),
    videoBitrate: k === 'video' && customMbps > 0 ? customMbps * 1_000_000 : undefined,
    range: ranged ? [inPoint, outPoint] : undefined
  }
  const stillChoice = { size: stillSz, format: stillFormat, captions: stillTexts }
  const keepChoices = (): void => {
    if (out.video) {
      remember(PRESET_KEY, preset)
      remember(MBPS_KEY, String(customMbps))
    }
  }
  const time = playhead
  /** The outputs (and the cover) into their approved paths, in order. */
  const runInto = (paths: (string | undefined)[], coverPath?: string): void => {
    void runOutputs([
      ...outs.map((k, i) => ({
        kind: k,
        run: async () => (k === 'frame' ? saveStillFrame(stillChoice, { path: paths[i], time }) : (await onVideo(settingsFor(k), paths[i])) !== false)
      })),
      // (The cover last: a PNG of its moment beside the video.)
      ...(coverPath ? [{ kind: 'frame' as const, run: () => saveStillFrame({ size: 'project', format: 'png', captions: true }, { path: coverPath, time: coverAt }) }] : [])
    ])
  }
  const start = (): void => {
    if (forSegments) {
      closeExportWindow()
      keepChoices()
      onSegments(segments!, settingsFor(out.sound ? 'sound' : 'video'))
      return
    }
    // The desktop app: the name and place of the window (REF-AB item 11).
    if (api?.exportPlace) {
      void startInPlace()
      return
    }
    // (The browser build: each output downloaded, one after another.)
    closeExportWindow()
    keepChoices()
    runInto(outs.map(() => undefined))
  }

  /** Named in the window, written into the place: the folder must be one the
   *  user chose (the main process checks); a file already there is asked
   *  about first. No place yet (the first export): the save window, once,
   *  and its folder is the place from then on. */
  const startInPlace = async (): Promise<void> => {
    const exts = outs.map(extOf)
    if (!where.place) {
      const k0 = outs[0]
      const f0 = k0 === 'frame' ? null : formatOf(settingsFor(k0).container)
      const chosen = await api!.chooseSavePath({ defaultName: fileOf(k0), filterName: f0?.filter ?? (stillFormat === 'jpeg' ? 'JPEG image' : 'PNG image'), extensions: [extOf(k0)] })
      if (!chosen) return
      const dir = chosen.replace(/[\\/][^\\/]*$/, '')
      where.set(dir)
      // The save window made the chosen file writable (and asked about one
      // of that name). The other outputs and the cover, beside it under its
      // name, are asked for as in a known place: a file already there is
      // said first, once (22 Nov, K1: they were written over unasked).
      const nameOf = (p: string): string => p.replace(/^.*[\\/]/, '')
      const others = [...outputPaths(chosen, exts).slice(1).map(nameOf), ...(cover ? [coverName(nameOf(stemOf(chosen)))] : [])]
      const more = await approveAsking(dir, others)
      if (!more) return
      closeExportWindow()
      keepChoices()
      runInto([chosen, ...more.slice(0, outs.length - 1)], cover ? more[outs.length - 1] : undefined)
      return
    }
    const paths = await approveAsking(where.place, [...outs.map(fileOf), ...(cover ? [coverName(stem)] : [])])
    if (!paths) return
    closeExportWindow()
    keepChoices()
    runInto(paths.slice(0, outs.length), cover ? paths[outs.length] : undefined)
  }

  /** `files` in the chosen folder made writable: the ones already there are
   *  named in one question first. Null: the user said no, or the main
   *  process refused (said). */
  const approveAsking = async (dir: string, files: string[]): Promise<string[] | null> => {
    if (files.length === 0) return []
    const xp = api!.exportPlace
    let r = await xp.approve(dir, files)
    if (!r.ok && r.exists?.length) {
      const yes = await confirmDialog({ title: say('refp.export.replace.title'), message: say('refp.export.replace.ask', { names: r.exists.join(', ') }), note: dir, confirm: say('refp.export.replace.ok'), danger: true })
      if (!yes) return null
      r = await xp.approve(dir, files, true)
    }
    if (!r.ok || !r.paths) {
      notify({ text: say('refp.export.refused', { why: r.error ?? '' }), kind: 'error' })
      return null
    }
    return r.paths
  }

  // ---- the parts --------------------------------------------------------------
  const presets: SegmentOption<ExportPreset>[] = [
    { value: 'yt1080', label: tr('export.preset.yt1080'), hint: ytHolds.yt1080 ? tr('export.preset.yt1080.hint') : tr('export.preset.yt.closed', { w: pw, h: ph, out: '1920 × 1080' }), disabled: !out.video || forSegments || !ytHolds.yt1080 },
    { value: 'yt4k', label: tr('export.preset.yt4k'), hint: ytHolds.yt4k ? tr('export.preset.yt4k.hint') : tr('export.preset.yt.closed', { w: pw, h: ph, out: '3840 × 2160' }), disabled: !out.video || forSegments || !ytHolds.yt4k },
    { value: 'shorts', label: tr('export.preset.shorts'), hint: shortsOk ? tr('export.preset.shorts.hint') : tr('export.preset.shorts.closed'), disabled: !out.video || !shortsOk },
    { value: 'custom', label: tr('export.preset.custom'), hint: tr('export.preset.custom.hint'), disabled: !out.video }
  ]
  const sizeName = (o: { scale: number; w: number; h: number }): string => {
    const short = Math.min(baseW, baseH)
    const lines = Math.min(o.w, o.h)
    const what =
      Math.abs(o.scale - 1) < 1e-9 ? tr('export.size.project') : lines === 720 ? tr('export.size.hd') : o.scale < 1 && lines < 1080 ? tr('export.size.fast') : lines === 1440 ? tr(short > 1440 ? 'export.size.qhdDown' : 'export.size.qhd') : lines === 2160 ? tr(short < 2160 ? 'export.size.uhdUp' : 'export.size.uhd') : tr('export.size.fast')
    return `${o.w} × ${o.h} (${what})`
  }
  const sizeOptions: SelectOption[] = sizes.map((o) => {
    const v = verdictOf(o.w, o.h, fps)
    return { value: String(o.scale), label: sizeName(o) + noteOf(v), disabled: v?.ok === false, hint: v && !v.ok ? refusedText(o.w, o.h, fps) : Math.min(o.w, o.h) === 1440 ? tr('export.size.qhdHint') : undefined }
  })
  const fpsOptions: SelectOption[] = rateChoices.map((f) => {
    const v = verdictOf(outW, outH, f)
    const isProject = Math.abs(f - project.settings.fps) < 1e-6
    const isSource = sourceFps !== null && Math.abs(f - sourceFps) < 1e-6
    const labelKey = isProject ? 'export.fps.project' : isSource ? 'export.fps.source' : 'export.fps.option'
    return { value: String(f), label: tr(labelKey, { fps: localNum(fpsLabel(f)) }) + noteOf(v), disabled: v?.ok === false, hint: v && !v.ok ? refusedText(outW, outH, f) : undefined }
  })
  const videoFormats: SelectOption[] = EXPORT_FORMATS.filter((f) => !f.audioOnly).map((f) => ({
    value: f.id,
    label: (f.id === 'mp4' ? 'MP4' : f.label) + (f.id === 'webm' && webmVerdict?.ok && webmVerdict.hw === 'prefer-software' ? ` (${tr('export.encoder.slow')})` : ''),
    hint: f.id === 'webm' && webmVerdict?.ok && webmVerdict.hw === 'prefer-software' ? tr('export.encoder.software') : undefined
  }))
  const codecOptions: SelectOption[] = [
    { value: 'avc', label: tr('export.codec.h264') },
    {
      value: 'hevc',
      label: tr('export.codec.h265') + (hevcVerdict && !hevcVerdict.ok ? ` (${tr('export.encoder.closed')})` : hevcVerdict?.hw === 'prefer-software' ? ` (${tr('export.encoder.slow')})` : ''),
      hint: tr('export.codec.h265Hint')
    }
  ]
  const soundFormats: SelectOption[] = EXPORT_FORMATS.filter((f) => f.audioOnly).map((f) => ({ value: f.id, label: f.short }))
  const qualityOptions: SelectOption[] = [
    { value: String(QUALITY_STANDARD), label: tr('export.quality.standard') },
    { value: String(QUALITY_HIGH_FACTOR), label: tr('export.quality.high') },
    { value: String(QUALITY_MAXIMUM), label: tr('export.quality.max') },
    { value: 'custom', label: tr('export.quality.custom') }
  ]
  const startLabel =
    outs.length > 1
      ? tr('w4.export.start.many', { n: outs.length })
      : forSegments
        ? tr('export.start.segments', { n: segments!.length })
        : outs[0] === 'frame'
          ? tr('export.start.frame')
          : outs[0] === 'gif'
            ? tr('kolay.gif.start')
          : outs[0] === 'sound'
            ? tr('export.start.sound')
            : tr('export.start.video')
  const audioLine = (f: typeof vFmt): string => tr('export.summary.audio', { codec: f.audioCodec, rate: f.audioBitrate ? `${Math.round(f.audioBitrate / 1000)} kbps` : tr('export.summary.stereo') })

  return (
    <Dialog
      open
      title={forSegments ? tr('export.title.segments', { n: segments!.length }) : tr('export.title')}
      onClose={closeExportWindow}
      width="lg"
      className="xw-dialog"
      testid="dialog.export"
      actions={
        <>
          <Button variant="secondary" testid="export.cancel" onClick={closeExportWindow}>
            {tr('export.cancel')}
          </Button>
          <Button variant="primary" testid="export.start" disabled={blocked} onClick={start}>
            {startLabel}
          </Button>
        </>
      }
    >
      <div className="xw">
        {forSegments && <p className="xw-hint">{tr('export.segments.hint')}</p>}
        {!forSegments && api && <NamePlace stem={stem} onStem={setTypedStem} place={where.place} onChoose={() => void where.choose()} />}
        <div className="xw-presets">
          <Segmented<ExportPreset> label={tr('export.preset')} testid="export.preset" value={preset} onChange={applyPreset} options={presets} />
        </div>
        <div className="xw-cols">
          {/* ---- left: the settings, each output's under its own tick ---- */}
          <div className="xw-settings">
            <div className="xw-head">{tr('export.kind')}</div>
            <div className={out.video ? 'xw-out is-on' : 'xw-out'}>
              <OutHead icon="film" about={tr('export.out.video.about')} on={out.video}>
                <Checkbox testid="export.out.video" label={tr('export.kind.video')} checked={out.video} onChange={(v) => tick('video', v)} />
              </OutHead>
              {out.video && (
                <div className="xw-out-body">
                  <div className="xw-grid">
                    <Field label={tr('export.format')}>
                      <Select testid="export.format" size="sm" value={videoFormat} options={videoFormats} onChange={(v) => { setVideoFormat(v as ExportContainer); custom() }} />
                    </Field>
                    {videoFormat === 'mp4' && (
                      <Field label={tr('export.codec')}>
                        <Select testid="export.codec" size="sm" value={videoCodec} options={codecOptions} onChange={(v) => setVideoCodec(v === 'hevc' ? 'hevc' : 'avc')} />
                      </Field>
                    )}
                    {shortsMode && !forSegments && (
                      <Field label={tr('export.target')}>
                        <Select testid="export.target" size="sm" value={target} options={[{ value: 'shorts', label: tr('export.target.shorts') }, { value: 'landscape', label: tr('export.target.landscape') }]} onChange={(v) => { setTarget(v as 'shorts' | 'landscape'); custom() }} />
                      </Field>
                    )}
                    <Field label={tr('export.resolution')}>
                      <Select testid="export.resolution" size="sm" value={String(resolutionScale)} options={sizeOptions} onChange={(v) => { setResolutionScale(Number(v)); custom() }} />
                    </Field>
                    <Field label={tr('export.fps')}>
                      <Select testid="export.fps" size="sm" value={String(fps)} options={fpsOptions} onChange={(v) => { setFps(Number(v)); custom() }} />
                    </Field>
                    <Field label={tr('export.quality')} more={tr('export.quality.webcodecsNote')}>
                      <Select
                        testid="export.quality"
                        size="sm"
                        value={customMbps > 0 ? 'custom' : String(bitrateFactor)}
                        options={qualityOptions}
                        onChange={(v) => {
                          if (v === 'custom') setCustomMbps(customMbpsAtStart('custom', remembered(MBPS_KEY)) || Math.round((recBitrate / 1e6) * 100) / 100)
                          else {
                            setCustomMbps(0)
                            setBitrateFactor(Number(v))
                          }
                          custom()
                        }}
                      />
                    </Field>
                    {customMbps > 0 && (
                      <Field label={tr('export.mbps')} hint={tr('export.mbps.recommended', { mbps: fmtNum(recBitrate / 1e6, 1, true) })}>
                        <NumberField className="export-bitrate" testid="export.mbps" size="sm" value={customMbps} min={CUSTOM_MBPS_MIN} max={CUSTOM_MBPS_MAX} step={0.01} decimals={2} unit="Mb/s" onChange={(v) => setCustomMbps(v)} />
                      </Field>
                    )}
                    {/* Last: how it is made, after what it is. */}
                    <Field label={tr('export.encoderPref')} more={tr('export.encoderPref.more')}>
                      <Select
                        testid="export.encoder-pref"
                        size="sm"
                        value={encoderPref}
                        options={[
                          { value: 'auto', label: tr('export.encoderPref.auto') },
                          { value: 'hardware', label: tr('export.encoderPref.hardware') },
                          { value: 'software', label: tr('export.encoderPref.software') }
                        ]}
                        onChange={(v) => setEncoderPref(v === 'hardware' || v === 'software' ? v : 'auto')}
                      />
                    </Field>
                  </div>
                  <div className="xw-checks">
                    <Checkbox testid="export.normalize" label={tr('export.normalize')} checked={videoNormalize} onChange={(v) => { setVideoNormalize(v); custom() }} />
                    {!forSegments && (
                      <Checkbox
                        testid="export.youtube"
                        label={tr('export.youtube')}
                        checked={youtube}
                        onChange={(v) => {
                          setYoutube(v)
                          remember(YOUTUBE_KEY, v ? '1' : '0')
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
            {!forSegments && (
              <div className={out.gif ? 'xw-out is-on' : 'xw-out'}>
                <OutHead icon="image" about={tr('export.out.gif.about')} on={out.gif}>
                  <Checkbox testid="export.out.gif" label={tr('kolay.gif.out')} checked={out.gif} onChange={(v) => tick('gif', v)} />
                </OutHead>
                {out.gif && (
                  <div className="xw-out-body">
                    <div className="xw-grid">
                      <Field label={tr('kolay.gif.width')}>
                        <Select testid="export.gif.width" size="sm" value={String(gifWidth)} options={gifChoices.map((w) => ({ value: String(w), label: tr('kolay.gif.width.option', { w, h: gifSize(baseW, baseH, w).h }) }))} onChange={(v) => setGifWidth(Number(v))} />
                      </Field>
                      <Field label={tr('kolay.gif.fps')}>
                        <Select testid="export.gif.fps" size="sm" value={String(gifFps)} options={GIF_RATES.map((f) => ({ value: String(f), label: tr('kolay.gif.fps.option', { fps: f }) }))} onChange={(v) => setGifFps(Number(v))} />
                      </Field>
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className={out.sound ? 'xw-out is-on' : 'xw-out'}>
              <OutHead icon="volume-2" about={tr('export.out.sound.about')} on={out.sound}>
                <Checkbox testid="export.out.sound" label={tr('export.kind.sound')} checked={out.sound} onChange={(v) => tick('sound', v)} />
              </OutHead>
              {out.sound && (
                <div className="xw-out-body">
                  <div className="xw-grid">
                    <Field label={tr('export.format')}>
                      <Select testid="export.sound-format" size="sm" value={soundFormat} options={soundFormats} onChange={(v) => setSoundFormat(v as ExportContainer)} />
                    </Field>
                  </div>
                  <div className="xw-checks">
                    <Checkbox testid="export.sound-normalize" label={tr('export.normalize')} checked={soundNormalize} onChange={setSoundNormalize} />
                  </div>
                </div>
              )}
            </div>
            {forSegments ? (
              <p className="xw-hint">{tr('w4.export.out.segmentsOne')}</p>
            ) : (
              <div className={out.frame ? 'xw-out is-on' : 'xw-out'}>
                <OutHead icon="camera" about={tr('export.out.frame.about')} on={out.frame}>
                  <Checkbox testid="export.out.frame" label={tr('export.kind.frame')} checked={out.frame} onChange={(v) => tick('frame', v)} />
                </OutHead>
                {out.frame && (
                  <div className="xw-out-body">
                    <Field label={tr('still.size')} hint={shortsMode ? tr('still.shorts') : undefined}>
                      <Segmented<StillSize>
                        label={tr('still.size')}
                        testid="still.size"
                        value={stillSz}
                        onChange={setStillSz}
                        options={[
                          { value: 'project', label: tr('still.size.project', { w: own.w, h: own.h }) },
                          { value: '4k', label: tr('still.size.uhd', { w: big.w, h: big.h }) }
                        ]}
                      />
                    </Field>
                    <Field label={tr('still.format')}>
                      <Segmented<'png' | 'jpeg'> label={tr('still.format')} testid="still.format" value={stillFormat} onChange={setStillFormat} options={[{ value: 'png', label: tr('still.format.png') }, { value: 'jpeg', label: tr('still.format.jpeg') }]} />
                    </Field>
                    <Toggle label={tr('still.captions')} checked={stillTexts} onChange={setStillTexts} testid="still.captions" />
                  </div>
                )}
              </div>
            )}
            {moving && !forSegments && (
              <>
                <Field label={tr('export.range')} hint={rangeMode === 'inout' ? tr('export.range.hint') : undefined}>
                  <Segmented<'all' | 'inout'> label={tr('export.range')} testid="export.range" value={rangeMode} onChange={setRangeMode} options={[{ value: 'all', label: tr('export.range.all') }, { value: 'inout', label: tr('export.range.inout') }]} />
                </Field>
                {rangeMode === 'inout' && (
                  <div className="xw-range">
                    <Field label={tr('export.range.in')}>
                      <NumberField testid="export.range.in" size="sm" value={+inPoint.toFixed(2)} min={0} max={dur} step={0.01} decimals={2} unit="s" onChange={setIn} />
                    </Field>
                    <Button size="sm" variant="secondary" testid="export.range.in-playhead" onClick={() => setIn(playhead)}>
                      {tr('export.range.playhead')}
                    </Button>
                    <Field label={tr('export.range.out')}>
                      <NumberField testid="export.range.out" size="sm" value={+outPoint.toFixed(2)} min={0} max={dur} step={0.01} decimals={2} unit="s" onChange={setOutP} />
                    </Field>
                    <Button size="sm" variant="secondary" testid="export.range.out-playhead" onClick={() => setOutP(playhead)}>
                      {tr('export.range.playhead')}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>

          {/* ---- right: what will be written, and what to look at first ---- */}
          <aside className="xw-side">
            {out.video && !forSegments && <CoverPick on={coverOn} onOn={setCoverOn} at={coverAt} onAt={setCoverAt} size={{ w: outW, h: outH }} />}
            {blockers.map((b) => (
              <p key={b.id} className="xw-blocked" role="alert" data-testid={b.id === 'empty' ? 'export.empty' : `export.blocked.${b.id}`}>
                <Icon name="circle-x" size={14} />
                <span>{b.text}</span>
              </p>
            ))}
            {outs.length > 0 && (
              <div className="xw-summary" data-testid="export.summary">
                <div className="xw-head">{tr('w4.export.files')}</div>
                {outs.map((k) => (
                  <div key={k} className="xw-file" data-testid={`export.file.${k}`}>
                    <span className="xw-file-name">
                      <Icon name={OUT_ICONS[k]} size={14} />
                      <span>{fileOf(k)}</span>
                    </span>
                    {k === 'video' && (
                      <>
                        <Chips text={tr('export.summary.video', { codec: codecLabel(codec), w: outW, h: outH, fps: localNum(fpsLabel(fps)), mbps: fmtNum(vBitrate / 1e6, 1, true) })} />
                        <Chips text={audioLine(vFmt)} icon="volume-2" />
                        <span className="xw-enc">
                          <Icon name={(decision?.hw ?? current?.hw) === 'prefer-hardware' ? 'gpu' : 'cpu'} size={14} />
                          <EncoderLine current={current} decision={decision} refused={refusedText(outW, outH, fps)} levelNote={!!levelNote} />
                        </span>
                      </>
                    )}
                    {k === 'gif' && <Chips text={tr('kolay.gif.line', { w: gif.w, h: gif.h, fps: gifFps })} />}
                    {k === 'sound' && <Chips text={audioLine(sFmt)} />}
                    {k === 'frame' && <Chips text={tr('w4.export.frameLine', { w: still.w, h: still.h, format: stillFormat === 'jpeg' ? 'JPEG' : 'PNG', time: fmtNum(playhead, 2, true) })} />}
                  </div>
                ))}
                {cover && (
                  <div className="xw-file" data-testid="export.file.cover">
                    <span className="xw-file-name">
                      <Icon name="image" size={14} />
                      <span>{coverName(stem)}</span>
                    </span>
                    <Chips text={tr('refp.export.cover.file', { w: own.w, h: own.h, time: fmtNum(coverAt, 2, true) })} />
                  </div>
                )}
                {outs.length > 1 && <span className="xw-file-note">{tr('w4.export.files.same')}</span>}
                {moving && (
                  <span className="xw-total" data-testid="export.size">
                    <Icon name="hard-drive" size={13} />
                    {tr('export.summary.size', { len: fmtTime(Math.max(0, seconds)), size: localNum(sizeLabel(estBytes)) })}
                  </span>
                )}
              </div>
            )}
            {moving && !forSegments && <PreflightList onGo={closeExportWindow} />}
            {codecMoved.length > 0 && moving && (
              <p className="xw-hint is-warn" data-testid="export.codec-moved">
                {codecMoved.map((r) => tr(r === 'noAac' ? 'export.codec.noAac' : 'export.codec.noAvc')).join(' ')}
              </p>
            )}
            {gifLong && (
              <p className="xw-hint is-warn" data-testid="export.gif.long">
                {tr('kolay.gif.long', { size: localNum(sizeLabel(gifBytes)) })}
              </p>
            )}
            {soloed && moving && (
              <p className="xw-hint is-warn" data-testid="export.solo">
                {tr('export.solo')}
              </p>
            )}
            {upscaling && sourceSize && (
              <p className="xw-hint is-warn" data-testid="export.upscale-warn">
                {tr('export.upscaleWarn', { sw: sourceSize.width, sh: sourceSize.height })}
              </p>
            )}
            {lowBitrateWarn && (
              <p className="xw-hint is-warn" data-testid="export.low-bitrate-warn">
                {tr('export.mbps.lowWarn', { min: fmtNum(minCustomBitrate / 1e6, 1, true), rec: fmtNum(recBitrate / 1e6, 1, true) })}
              </p>
            )}
            {enlarged.map((f) => (
              <p key={f.name} className="xw-hint" data-testid="export.codefilm-upscaled">
                {tr('export.codeFilm.upscaled', { name: f.name, w: f.w, h: f.h, ow: outW, oh: outH })}
              </p>
            ))}
            {doubtful.map((f) => (
              <p key={`v-${f.name}`} className="xw-hint is-warn" data-testid="export.codefilm-verdict">
                {tr(f.v === 'error' ? 'export.codeFilm.error' : 'export.codeFilm.unstable', { name: f.name })}
              </p>
            ))}
            {hdr.length > 0 && (
              <p className="xw-hint is-warn" data-testid="export.hdr">
                {tr('export.hdr', { names: hdr.map((n) => `"${n}"`).join(', ') })}
              </p>
            )}
          </aside>
        </div>
      </div>
    </Dialog>
  )
}

/** Each output's icon, in the window and its list of files. */
const OUT_ICONS: Record<OutputKind, IconName> = { video: 'film', gif: 'image', sound: 'volume-2', frame: 'camera' }

/** A file's line ("Video: H.264 · 1920 × 1080 · 30 fps") as small chips,
 *  without the name before the colon (the file's icon and name say it). */
function Chips({ text, icon }: { text: string; icon?: IconName }): JSX.Element {
  const parts = text.replace(/^[^:·]{1,20}:\s*/, '').split(' · ').filter(Boolean)
  return (
    <span className="xw-chips">
      {icon && <Icon name={icon} size={12} className="xw-chips-icon" />}
      {parts.map((x, i) => (
        <span key={i} className="xw-chip">
          {x}
        </span>
      ))}
    </span>
  )
}

/** An output's head: its tick, what it is (said while it is off), its icon. */
function OutHead({ icon, about, on, children }: { icon: IconName; about: string; on: boolean; children: JSX.Element }): JSX.Element {
  return (
    <div className="xw-out-head">
      {children}
      {!on && <span className="xw-out-about">{about}</span>}
      <Icon name={icon} size={15} className="xw-out-icon" />
    </div>
  )
}

/** Which encoder makes the video and why: "Encoder: CPU (software), the
 *  faster one in your exports here: 8.1 vs 10.6 ms a frame" (or the graphics card, or chosen, or
 *  refused), its tip when there is something to know about it. */
function EncoderLine({ current, decision, refused, levelNote }: { current: EncoderVerdict | undefined; decision: EncoderDecision | undefined; refused: string; levelNote: boolean }): JSX.Element {
  const tr = useT()
  const said = decision ? encoderLine(decision) : null
  const text = !current ? tr('export.encoder.checking') : !current.ok ? refused : said ? tr(said.key, said.params) : tr('export.encoder.checking')
  const line = (
    <span data-testid="export.encoder" className={current?.ok === false ? 'xw-refused' : undefined} tabIndex={levelNote ? 0 : undefined}>
      {text}
    </span>
  )
  return levelNote ? <Tooltip content={tr('export.encoder.level51')}>{line}</Tooltip> : line
}
