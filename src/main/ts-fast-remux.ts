// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// Fast single-pass synchronous MPEG-TS demuxer feeding mediabunny's Mp4OutputFormat.
// Reads large sequential chunks from disk (avoiding 64 KiB random-offset async reads
// and per-188-byte-packet Promise overhead) so large .ts files on mechanical drives
// remux at sequential disk speed instead of stalling for minutes.
import {
  ALL_FORMATS,
  CustomSource,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  FilePathTarget,
  Input,
  Mp4OutputFormat,
  Output,
  type AudioCodec,
  type InputAudioTrack,
  type InputVideoTrack,
  type VideoCodec
} from 'mediabunny'
import { promises as fs } from 'node:fs'

const TIMESCALE = 90000
const TS_PACKET_SIZE = 188
const READ_CHUNK_BYTES = 8 * 1024 * 1024
const REORDER_WINDOW = 16

const AAC_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]
const MPEG1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
const MPEG2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
const MP3_SAMPLE_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12050, 8000]
}

interface PendingVideo {
  data: Uint8Array
  ptsSec: number
  isKey: boolean
}

interface PendingAudio {
  data: Uint8Array
  ptsSec: number
  durationSec: number
}

interface PesMark {
  offset: number
  ptsSec: number | null
  randomAccess: boolean
}

class GrowBuffer {
  buf: Buffer
  len = 0
  constructor(initial = 65536) {
    this.buf = Buffer.allocUnsafe(initial)
  }
  append(src: Buffer, start: number, end: number): void {
    const add = end - start
    if (add <= 0) return
    if (this.len + add > this.buf.length) {
      let nextCap = Math.max(this.buf.length * 2, this.len + add)
      const next = Buffer.allocUnsafe(nextCap)
      this.buf.copy(next, 0, 0, this.len)
      this.buf = next
    }
    src.copy(this.buf, this.len, start, end)
    this.len += add
  }
  consume(bytes: number): void {
    if (bytes <= 0) return
    if (bytes >= this.len) {
      this.len = 0
      return
    }
    this.buf.copy(this.buf, 0, bytes, this.len)
    this.len -= bytes
  }
}

function readExpGolomb(buf: Buffer, byteOffset: number, byteEnd: number): number {
  let bitPos = 0
  const totalBits = (byteEnd - byteOffset) * 8
  const readBit = (): number => {
    if (bitPos >= totalBits) return 0
    const b = buf[byteOffset + (bitPos >> 3)]
    const bit = (b >> (7 - (bitPos & 7))) & 1
    bitPos++
    return bit
  }
  let zeros = 0
  while (bitPos < totalBits && readBit() === 0) zeros++
  let val = 0
  for (let i = 0; i < zeros; i++) val = (val << 1) | readBit()
  return (1 << zeros) - 1 + val
}

function parsePesPacket(pes: Buffer, len: number): { ptsSec: number | null; payloadStart: number; payloadEnd: number } | null {
  if (len < 9 || pes[0] !== 0x00 || pes[1] !== 0x00 || pes[2] !== 0x01) return null
  const streamId = pes[3]
  if (
    streamId === 0xbc || streamId === 0xbe || streamId === 0xbf ||
    streamId === 0xf0 || streamId === 0xf1 || streamId === 0xff ||
    streamId === 0xf2 || streamId === 0xf8
  ) {
    return null
  }
  const pesPacketLen = (pes[4] << 8) | pes[5]
  const ptsDtsFlags = (pes[7] >> 6) & 0x03
  const headerDataLen = pes[8]
  const payloadStart = 9 + headerDataLen
  if (payloadStart > len) return null
  let ptsSec: number | null = null
  if ((ptsDtsFlags === 2 || ptsDtsFlags === 3) && len >= 14) {
    const pts =
      ((pes[9] & 0x0e) * 536870912) +
      (pes[10] * 4194304) +
      ((pes[11] & 0xfe) * 16384) +
      (pes[12] * 128) +
      (pes[13] >> 1)
    ptsSec = pts / TIMESCALE
  }
  const payloadEnd = pesPacketLen > 0 ? Math.min(len, 6 + pesPacketLen) : len
  if (payloadEnd < payloadStart) return null
  return { ptsSec, payloadStart, payloadEnd }
}

function parseAdtsHeader(buf: Buffer, off: number, len: number): { frameLen: number; headerLen: number; sampleRate: number } | null {
  if (off + 7 > len) return null
  if (buf[off] !== 0xff || (buf[off + 1] & 0xf6) !== 0xf0) return null
  const protectionAbsent = buf[off + 1] & 0x01
  const sfIdx = (buf[off + 2] >> 2) & 0x0f
  const sampleRate = AAC_SAMPLE_RATES[sfIdx]
  if (!sampleRate) return null
  const frameLen = ((buf[off + 3] & 0x03) << 11) | (buf[off + 4] << 3) | (buf[off + 5] >> 5)
  const headerLen = protectionAbsent ? 7 : 9
  if (frameLen < headerLen) return null
  return { frameLen, headerLen, sampleRate }
}

function parseMp3Header(buf: Buffer, off: number, len: number): { frameLen: number; samplesPerFrame: number; sampleRate: number } | null {
  if (off + 4 > len) return null
  if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) return null
  const versionBits = (buf[off + 1] >> 3) & 0x03
  const layerBits = (buf[off + 1] >> 1) & 0x03
  if (versionBits === 1 || layerBits !== 1) return null // Layer III only
  const bitrateIdx = (buf[off + 2] >> 4) & 0x0f
  const srIdx = (buf[off + 2] >> 2) & 0x03
  const padding = (buf[off + 2] >> 1) & 0x01
  const rates = MP3_SAMPLE_RATES[versionBits]
  if (!rates || srIdx >= 3) return null
  const sampleRate = rates[srIdx]
  const kbps = versionBits === 3 ? MPEG1_BITRATES[bitrateIdx] : MPEG2_BITRATES[bitrateIdx]
  if (!kbps) return null
  const samplesPerFrame = versionBits === 3 ? 1152 : 576
  const frameLen = Math.floor((samplesPerFrame / 8) * (kbps * 1000) / sampleRate) + padding
  if (frameLen < 4) return null
  return { frameLen, samplesPerFrame, sampleRate }
}

/** Creates a fast CustomSource reading large sequential windows for mediabunny Input. */
export function createBufferedFileSource(fh: fs.FileHandle, fileSize: number, windowBytes = READ_CHUNK_BYTES): CustomSource {
  let winStart = 0
  let winBuf = Buffer.alloc(0)
  return new CustomSource({
    getSize: () => fileSize,
    read: async (start, end) => {
      if (start >= winStart && end <= winStart + winBuf.length) {
        return winBuf.subarray(start - winStart, end - winStart)
      }
      const needed = Math.min(Math.max(windowBytes, end - start), fileSize - start)
      const buf = Buffer.allocUnsafe(needed)
      let got = 0
      while (got < needed) {
        const res = await fh.read(buf, got, needed - got, start + got)
        if (res.bytesRead === 0) break
        got += res.bytesRead
      }
      winStart = start
      winBuf = buf.subarray(0, got)
      return winBuf.subarray(0, Math.min(end - start, got))
    },
    maxCacheSize: 16 * 1024 * 1024,
    prefetchProfile: 'fileSystem'
  })
}

class VideoEsParser {
  es = new GrowBuffer(256 * 1024)
  marks: PesMark[] = []
  scanPos = 0
  packetStartPos: number | null = null
  frameStartFound = false
  lastFirstMb = 0
  hasKeyNal = false
  hasParameterSet = false
  readonly codec: 'avc' | 'hevc'

  constructor(codec: 'avc' | 'hevc') {
    this.codec = codec
  }

  pushPes(data: Buffer, start: number, end: number, ptsSec: number | null, randomAccess: boolean): PendingVideo[] {
    if (end <= start) return []
    const esStart = this.es.len
    this.marks.push({ offset: esStart, ptsSec, randomAccess })
    this.es.append(data, start, end)
    return this.extract(false)
  }

  flush(): PendingVideo[] {
    return this.extract(true)
  }

  private markAt(pos: number): PesMark | null {
    let best: PesMark | null = null
    for (let i = 0; i < this.marks.length; i++) {
      if (this.marks[i].offset <= pos) best = this.marks[i]
      else break
    }
    return best
  }

  private compact(upTo: number): void {
    if (upTo <= 0) return
    this.es.consume(upTo)
    this.scanPos = Math.max(0, this.scanPos - upTo)
    if (this.packetStartPos !== null) this.packetStartPos -= upTo
    let keepFrom = 0
    for (let i = 0; i < this.marks.length; i++) {
      if (this.marks[i].offset <= upTo) keepFrom = i
      this.marks[i].offset -= upTo
    }
    if (keepFrom > 0) this.marks.splice(0, keepFrom)
    if (this.marks.length > 0 && this.marks[0].offset < 0) this.marks[0].offset = 0
  }

  private extract(atEnd: boolean): PendingVideo[] {
    const out: PendingVideo[] = []
    const buf = this.es.buf
    const len = this.es.len
    const nalHdrSize = this.codec === 'avc' ? 1 : 2
    const peekNeed = nalHdrSize + (this.codec === 'avc' ? 6 : 1)

    let i = this.scanPos
    while (i < len) {
      const zeroIdx = buf.indexOf(0, i)
      if (zeroIdx === -1 || zeroIdx >= len) {
        i = len
        break
      }
      i = zeroIdx
      if (i + 3 >= len) break
      let scLen = 0
      if (buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 1) scLen = 4
      else if (buf[i + 1] === 0 && buf[i + 2] === 1) scLen = 3
      if (scLen === 0) {
        i++
        continue
      }
      const nalStart = i + scLen
      if (nalStart + peekNeed > len) {
        if (!atEnd) break
        if (nalStart + nalHdrSize > len) break
      }
      const startCodePos = i
      if (this.packetStartPos === null) this.packetStartPos = startCodePos

      const b0 = buf[nalStart]
      let isSlice = false
      let isAuStart = false
      let isKeyNal = false
      let startsNewPic = false
      let skipLayer = false

      if (this.codec === 'avc') {
        const nalType = b0 & 0x1f
        isSlice = nalType === 1 || nalType === 2 || nalType === 5
        isAuStart = nalType === 6 || nalType === 7 || nalType === 8 || nalType === 9
        isKeyNal = nalType === 5
        if (nalType === 7 || nalType === 8) this.hasParameterSet = true
        if (isSlice) {
          const payloadStart = nalStart + 1
          if (payloadStart < len) {
            const firstMb = readExpGolomb(buf, payloadStart, Math.min(len, payloadStart + 6))
            startsNewPic = !this.frameStartFound || firstMb <= this.lastFirstMb
            this.lastFirstMb = firstMb
          }
        }
      } else {
        const nalType = (b0 >> 1) & 0x3f
        const b1 = nalStart + 1 < len ? buf[nalStart + 1] : 0
        const layerId = ((b0 & 1) << 5) | (b1 >> 3)
        if (layerId > 0) {
          skipLayer = true
        } else {
          isSlice = nalType <= 9 || (nalType >= 16 && nalType <= 21)
          isAuStart = (nalType >= 32 && nalType <= 37) || nalType === 39 || (nalType >= 41 && nalType <= 44) || (nalType >= 48 && nalType <= 55)
          isKeyNal = nalType >= 16 && nalType <= 21
          if (nalType === 32 || nalType === 33 || nalType === 34) this.hasParameterSet = true
          if (isSlice && nalStart + 2 < len) {
            startsNewPic = (buf[nalStart + 2] >> 7) === 1
          }
        }
      }

      if (!skipLayer) {
        const boundary =
          (isSlice && startsNewPic && this.frameStartFound) ||
          (isAuStart && this.frameStartFound)

        if (boundary && this.packetStartPos !== null && startCodePos > this.packetStartPos) {
          const mark = this.markAt(this.packetStartPos)
          if (mark && mark.ptsSec !== null) {
            const frame = new Uint8Array(startCodePos - this.packetStartPos)
            buf.copy(frame, 0, this.packetStartPos, startCodePos)
            out.push({
              data: frame,
              ptsSec: mark.ptsSec,
              isKey: this.hasKeyNal || mark.randomAccess
            })
          }
          this.packetStartPos = startCodePos
          this.frameStartFound = false
          this.hasKeyNal = false
        }
        if (isSlice) this.frameStartFound = true
        if (isKeyNal) this.hasKeyNal = true
      }

      i += scLen
    }

    this.scanPos = i
    if (atEnd && this.packetStartPos !== null && len > this.packetStartPos) {
      const mark = this.markAt(this.packetStartPos)
      if (mark && mark.ptsSec !== null) {
        const frame = new Uint8Array(len - this.packetStartPos)
        buf.copy(frame, 0, this.packetStartPos, len)
        out.push({
          data: frame,
          ptsSec: mark.ptsSec,
          isKey: this.hasKeyNal || mark.randomAccess
        })
      }
      this.packetStartPos = len
    }

    if (this.packetStartPos !== null && this.packetStartPos > 256 * 1024) {
      this.compact(this.packetStartPos)
    } else if (atEnd) {
      this.compact(len)
    }

    return out
  }
}

class AudioEsParser {
  es = new GrowBuffer(65536)
  marks: PesMark[] = []
  lastMark: PesMark | null = null
  nextPtsSec: number | null = null
  readonly codec: 'aac' | 'mp3'

  constructor(codec: 'aac' | 'mp3') {
    this.codec = codec
  }

  pushPes(data: Buffer, start: number, end: number, ptsSec: number | null): PendingAudio[] {
    if (end <= start) return []
    this.marks.push({ offset: this.es.len, ptsSec, randomAccess: true })
    this.es.append(data, start, end)
    return this.extract(false)
  }

  flush(): PendingAudio[] {
    return this.extract(true)
  }

  private markAt(pos: number): PesMark | null {
    let best: PesMark | null = null
    for (let i = 0; i < this.marks.length; i++) {
      if (this.marks[i].offset <= pos) best = this.marks[i]
      else break
    }
    return best
  }

  private extract(atEnd: boolean): PendingAudio[] {
    const out: PendingAudio[] = []
    const buf = this.es.buf
    const len = this.es.len
    let pos = 0

    while (pos < len) {
      if (this.codec === 'aac') {
        if (buf[pos] !== 0xff) { pos++; continue }
        const h = parseAdtsHeader(buf, pos, len)
        if (!h) {
          if (!atEnd && pos + 7 > len) break
          pos++
          continue
        }
        if (pos + h.frameLen > len) {
          if (!atEnd) break
          // Partial frame at EOF
          pos = len
          break
        }
        const mark = this.markAt(pos)
        const durationSec = 1024 / h.sampleRate
        let ptsSec: number | null = null
        if (mark && mark !== this.lastMark) {
          ptsSec = mark.ptsSec
          this.lastMark = mark
        } else {
          ptsSec = this.nextPtsSec
        }
        if (ptsSec !== null) {
          this.nextPtsSec = ptsSec + durationSec
          const frame = new Uint8Array(h.frameLen)
          buf.copy(frame, 0, pos, pos + h.frameLen)
          out.push({ data: frame, ptsSec, durationSec })
        }
        pos += h.frameLen
      } else {
        if (buf[pos] !== 0xff) { pos++; continue }
        const h = parseMp3Header(buf, pos, len)
        if (!h) {
          if (!atEnd && pos + 4 > len) break
          pos++
          continue
        }
        if (pos + h.frameLen > len) {
          if (!atEnd) break
          pos = len
          break
        }
        const mark = this.markAt(pos)
        const durationSec = h.samplesPerFrame / h.sampleRate
        let ptsSec: number | null = null
        if (mark && mark !== this.lastMark) {
          ptsSec = mark.ptsSec
          this.lastMark = mark
        } else {
          ptsSec = this.nextPtsSec
        }
        if (ptsSec !== null) {
          this.nextPtsSec = ptsSec + durationSec
          const frame = new Uint8Array(h.frameLen)
          buf.copy(frame, 0, pos, pos + h.frameLen)
          out.push({ data: frame, ptsSec, durationSec })
        }
        pos += h.frameLen
      }
    }

    if (pos > 0) {
      this.es.consume(pos)
      let keepFrom = 0
      for (let i = 0; i < this.marks.length; i++) {
        if (this.marks[i].offset <= pos) keepFrom = i
        this.marks[i].offset -= pos
      }
      if (keepFrom > 0) this.marks.splice(0, keepFrom)
      if (this.marks.length > 0 && this.marks[0].offset < 0) this.marks[0].offset = 0
    }
    return out
  }
}

export async function fastRemuxTsToMp4(
  filePath: string,
  outTmpPath: string,
  fileSize: number,
  onProgress?: (fraction: number) => void
): Promise<'ok' | 'fallback'> {
  let fh: fs.FileHandle | null = null
  let input: Input | null = null
  let output: Output | null = null
  try {
    fh = await fs.open(filePath, 'r')
    input = new Input({ formats: ALL_FORMATS, source: createBufferedFileSource(fh, fileSize) })
    const tracks = await input.getTracks()
    if (tracks.length === 0) return 'fallback'

    let videoInfo: {
      pid: number
      codec: 'avc' | 'hevc'
      decoderConfig: NonNullable<Awaited<ReturnType<InputVideoTrack['getDecoderConfig']>>>
    } | null = null
    const audioInfos: {
      pid: number
      codec: 'aac' | 'mp3'
      decoderConfig: NonNullable<Awaited<ReturnType<InputAudioTrack['getDecoderConfig']>>>
    }[] = []

    for (const tr of tracks) {
      const codec = await tr.getCodec()
      if (!codec) continue
      if (tr.isVideoTrack()) {
        if (videoInfo) continue
        if (codec !== 'avc' && codec !== 'hevc') return 'fallback'
        const cfg = await tr.getDecoderConfig()
        if (!cfg) return 'fallback'
        videoInfo = { pid: tr.id, codec, decoderConfig: cfg }
      } else if (tr.isAudioTrack()) {
        if (codec !== 'aac' && codec !== 'mp3') return 'fallback'
        const cfg = await tr.getDecoderConfig()
        if (!cfg) return 'fallback'
        audioInfos.push({ pid: tr.id, codec, decoderConfig: cfg })
      }
    }
    input.dispose()
    input = null

    if (!videoInfo && audioInfos.length === 0) return 'fallback'

    // Detect TS packet offset & stride from head
    const head = Buffer.allocUnsafe(Math.min(2048, fileSize))
    const headRead = await fh.read(head, 0, head.length, 0)
    if (headRead.bytesRead < TS_PACKET_SIZE + 1) return 'fallback'
    let packetOffset = 0
    let packetStride = TS_PACKET_SIZE
    const findStride = (): boolean => {
      for (let s = 0; s + TS_PACKET_SIZE + 16 < headRead.bytesRead; s++) {
        if (head[s] === 0x47 && head[s + TS_PACKET_SIZE] === 0x47) {
          packetOffset = 0
          packetStride = TS_PACKET_SIZE
          return true
        }
        if (s + TS_PACKET_SIZE + 16 < headRead.bytesRead && head[s] === 0x47 && head[s + TS_PACKET_SIZE + 16] === 0x47) {
          packetOffset = 0
          packetStride = TS_PACKET_SIZE + 16
          return true
        }
        if (s >= 4 && s + TS_PACKET_SIZE + 4 < headRead.bytesRead && head[s] === 0x47 && head[s + TS_PACKET_SIZE + 4] === 0x47) {
          packetOffset = 4
          packetStride = TS_PACKET_SIZE + 4
          return true
        }
      }
      return false
    }
    if (!findStride()) return 'fallback'

    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new FilePathTarget(outTmpPath)
    })
    const videoSource = videoInfo ? new EncodedVideoPacketSource(videoInfo.codec as VideoCodec) : null
    if (videoSource) output.addVideoTrack(videoSource)

    interface AudioRuntime {
      pid: number
      decoderConfig: NonNullable<Awaited<ReturnType<InputAudioTrack['getDecoderConfig']>>>
      source: EncodedAudioPacketSource
      parser: AudioEsParser
      pes: GrowBuffer
      pesActive: boolean
      pre: PendingAudio[]
      sentMeta: boolean
      lastTs: number
    }
    const audioRuntimes: AudioRuntime[] = []
    const audioByPid = new Map<number, AudioRuntime>()
    for (const info of audioInfos) {
      const source = new EncodedAudioPacketSource(info.codec as AudioCodec)
      output.addAudioTrack(source)
      const rt: AudioRuntime = {
        pid: info.pid,
        decoderConfig: info.decoderConfig,
        source,
        parser: new AudioEsParser(info.codec),
        pes: new GrowBuffer(16384),
        pesActive: false,
        pre: [],
        sentMeta: false,
        lastTs: 0
      }
      audioRuntimes.push(rt)
      audioByPid.set(info.pid, rt)
    }
    await output.start()

    const vParser = videoInfo ? new VideoEsParser(videoInfo.codec) : null
    const vPes = new GrowBuffer(65536)
    let vPesActive = false

    // Timestamp baseline + B-frame reorder buffer for accurate video durations
    let basePtsSec: number | null = null
    let seenVideoKey = !videoInfo
    const preVideo: PendingVideo[] = []
    let sentVideoMeta = false
    let lastVideoDuration = 1 / 30
    let maxVideoTs = 0
    let maxVideoTsBeforeLastKey: number | null = null

    const decodeQueue: PendingVideo[] = []
    const presQueue: PendingVideo[] = []
    const reorderBuf: PendingVideo[] = []

    const emitVideo = async (frame: PendingVideo, durationSec: number): Promise<void> => {
      if (!videoSource || !videoInfo) return
      let ts = frame.ptsSec - (basePtsSec ?? 0)
      if (ts < 0) return
      if (!sentVideoMeta) {
        sentVideoMeta = true
        maxVideoTs = ts
        await videoSource.add(new EncodedPacket(frame.data, frame.isKey ? 'key' : 'delta', ts, Math.max(0, durationSec)), {
          decoderConfig: videoInfo.decoderConfig
        })
      } else {
        if (frame.isKey) maxVideoTsBeforeLastKey = maxVideoTs
        if (maxVideoTsBeforeLastKey !== null && ts < maxVideoTsBeforeLastKey) {
          ts = maxVideoTsBeforeLastKey
        }
        maxVideoTs = Math.max(maxVideoTs, ts)
        await videoSource.add(new EncodedPacket(frame.data, frame.isKey ? 'key' : 'delta', ts, Math.max(0, durationSec)))
      }
    }

    const pushVideoToReorder = async (frame: PendingVideo, flushAll = false): Promise<void> => {
      decodeQueue.push(frame)
      reorderBuf.push(frame)
      if (reorderBuf.length > REORDER_WINDOW) {
        let minIdx = 0
        for (let i = 1; i < reorderBuf.length; i++) {
          if (reorderBuf[i].ptsSec < reorderBuf[minIdx].ptsSec) minIdx = i
        }
        presQueue.push(reorderBuf[minIdx])
        reorderBuf.splice(minIdx, 1)
      }
      while (decodeQueue.length > 0) {
        const cur = decodeQueue[0]
        const pIdx = presQueue.indexOf(cur)
        if (pIdx === -1 || (!flushAll && pIdx > presQueue.length - 2)) break
        let dur: number
        if (pIdx < presQueue.length - 1) {
          dur = Math.max(0, presQueue[pIdx + 1].ptsSec - cur.ptsSec)
          if (dur > 0) lastVideoDuration = dur
        } else {
          dur = lastVideoDuration
        }
        decodeQueue.shift()
        await emitVideo(cur, dur)
        while (presQueue.length > 0 && !decodeQueue.includes(presQueue[0])) {
          presQueue.shift()
        }
      }
    }

    const emitAudio = async (rt: AudioRuntime, frame: PendingAudio): Promise<void> => {
      let ts = frame.ptsSec - (basePtsSec ?? 0)
      if (ts < 0) return
      if (rt.sentMeta && ts < rt.lastTs) {
        // Clamp minor PES jitter so IsobmffMuxer doesn't reject the whole stream.
        ts = rt.lastTs
      }
      rt.lastTs = ts
      const pkt = new EncodedPacket(frame.data, 'key', ts, frame.durationSec)
      if (!rt.sentMeta) {
        rt.sentMeta = true
        await rt.source.add(pkt, { decoderConfig: rt.decoderConfig })
      } else {
        await rt.source.add(pkt)
      }
    }

    const tryStartOrFlush = async (force = false): Promise<void> => {
      if (basePtsSec !== null) return
      if (!force) {
        if (!seenVideoKey) return
        if (videoInfo && preVideo.length < REORDER_WINDOW) return
        if (audioRuntimes.some((rt) => rt.pre.length === 0)) return
      }
      let minPts = Infinity
      for (const vf of preVideo) if (vf.ptsSec < minPts) minPts = vf.ptsSec
      for (const rt of audioRuntimes) {
        for (const af of rt.pre) if (af.ptsSec < minPts) minPts = af.ptsSec
      }
      if (!Number.isFinite(minPts)) return
      basePtsSec = minPts
      for (const vf of preVideo) await pushVideoToReorder(vf)
      preVideo.length = 0
      for (const rt of audioRuntimes) {
        for (const af of rt.pre) await emitAudio(rt, af)
        rt.pre.length = 0
      }
    }

    const handleVideoFrames = async (frames: PendingVideo[]): Promise<void> => {
      for (const f of frames) {
        if (!seenVideoKey) {
          if (!f.isKey) continue
          seenVideoKey = true
        }
        if (basePtsSec === null) {
          preVideo.push(f)
          await tryStartOrFlush()
        } else {
          await pushVideoToReorder(f)
        }
      }
    }

    const handleAudioFrames = async (rt: AudioRuntime, frames: PendingAudio[]): Promise<void> => {
      for (const f of frames) {
        if (basePtsSec === null) {
          rt.pre.push(f)
          await tryStartOrFlush()
        } else {
          await emitAudio(rt, f)
        }
      }
    }

    const flushVideoPes = async (): Promise<void> => {
      if (!vPesActive || !vParser || vPes.len === 0) { vPes.len = 0; vPesActive = false; return }
      const parsed = parsePesPacket(vPes.buf, vPes.len)
      vPes.len = 0
      vPesActive = false
      if (!parsed) return
      const frames = vParser.pushPes(vPes.buf, parsed.payloadStart, parsed.payloadEnd, parsed.ptsSec, vPesRandomAccess)
      if (frames.length > 0) await handleVideoFrames(frames)
    }

    const flushAudioPes = async (rt: AudioRuntime): Promise<void> => {
      if (!rt.pesActive || rt.pes.len === 0) { rt.pes.len = 0; rt.pesActive = false; return }
      const parsed = parsePesPacket(rt.pes.buf, rt.pes.len)
      rt.pes.len = 0
      rt.pesActive = false
      if (!parsed) return
      const frames = rt.parser.pushPes(rt.pes.buf, parsed.payloadStart, parsed.payloadEnd, parsed.ptsSec)
      if (frames.length > 0) await handleAudioFrames(rt, frames)
    }

    let vPesRandomAccess = false
    const readBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES + packetStride)
    let remLen = 0
    let fileOff = 0
    let lastReportedPct = -1

    const vPid = videoInfo?.pid ?? -1

    while (fileOff < fileSize) {
      const toRead = Math.min(READ_CHUNK_BYTES, fileSize - fileOff)
      const res = await fh.read(readBuf, remLen, toRead, fileOff)
      if (res.bytesRead === 0) break
      fileOff += res.bytesRead
      const total = remLen + res.bytesRead
      let pos = 0

      while (pos + packetStride <= total) {
        const pktStart = pos + packetOffset
        if (readBuf[pktStart] !== 0x47) {
          // Resync on dropped/corrupt TS bytes instead of aborting the fast pass.
          let synced = -1
          for (let scan = pos + 1; scan + packetStride + packetOffset + packetStride <= total; scan++) {
            if (readBuf[scan + packetOffset] === 0x47 && readBuf[scan + packetStride + packetOffset] === 0x47) {
              synced = scan
              break
            }
          }
          if (synced === -1) break
          pos = synced
          continue
        }
        const b1 = readBuf[pktStart + 1]
        const pid = ((b1 & 0x1f) << 8) | readBuf[pktStart + 2]
        const audioRt = audioByPid.get(pid)
        if (pid === vPid || audioRt) {
          const pusi = (b1 & 0x40) !== 0
          const afc = (readBuf[pktStart + 3] >> 4) & 0x03
          let payloadOff = pktStart + 4
          let rai = false
          if ((afc & 0x02) !== 0) {
            const afLen = readBuf[payloadOff]
            if (pusi && afLen > 0 && payloadOff + 1 < pktStart + TS_PACKET_SIZE) {
              rai = (readBuf[payloadOff + 1] & 0x40) !== 0
            }
            payloadOff += 1 + afLen
          }
          const payloadEnd = pktStart + TS_PACKET_SIZE
          const hasPayload = (afc & 0x01) !== 0 && payloadOff < payloadEnd

          if (pid === vPid) {
            if (pusi) {
              await flushVideoPes()
              vPesActive = true
              vPesRandomAccess = rai
            }
            if (vPesActive && hasPayload) vPes.append(readBuf, payloadOff, payloadEnd)
          } else if (audioRt) {
            if (pusi) {
              await flushAudioPes(audioRt)
              audioRt.pesActive = true
            }
            if (audioRt.pesActive && hasPayload) audioRt.pes.append(readBuf, payloadOff, payloadEnd)
          }
        }
        pos += packetStride
      }

      remLen = total - pos
      if (remLen > 0) readBuf.copy(readBuf, 0, pos, total)

      if (onProgress && fileSize > 0) {
        const pct = Math.min(99, Math.floor((fileOff / fileSize) * 100))
        if (pct !== lastReportedPct) {
          lastReportedPct = pct
          onProgress(pct / 100)
        }
      }
    }

    await flushVideoPes()
    for (const rt of audioRuntimes) await flushAudioPes(rt)
    if (vParser) {
      const tailV = vParser.flush()
      if (tailV.length > 0) await handleVideoFrames(tailV)
    }
    for (const rt of audioRuntimes) {
      const tailA = rt.parser.flush()
      if (tailA.length > 0) await handleAudioFrames(rt, tailA)
    }

    // If the file is shorter than REORDER_WINDOW frames or lacked audio, flush baseline now.
    if (basePtsSec === null) {
      const anyAudio = audioRuntimes.some((rt) => rt.pre.length > 0)
      if ((videoInfo && !seenVideoKey) || (preVideo.length === 0 && !anyAudio)) {
        await output.cancel().catch(() => {})
        return 'fallback'
      }
      await tryStartOrFlush(true)
    }

    // Flush reorder buffer & decodeQueue
    if (reorderBuf.length > 0) {
      reorderBuf.sort((a, b) => a.ptsSec - b.ptsSec)
      presQueue.push(...reorderBuf)
      reorderBuf.length = 0
    }
    while (decodeQueue.length > 0) {
      const cur = decodeQueue[0]
      const pIdx = presQueue.indexOf(cur)
      let dur = lastVideoDuration
      if (pIdx !== -1 && pIdx < presQueue.length - 1) {
        dur = Math.max(0, presQueue[pIdx + 1].ptsSec - cur.ptsSec)
        if (dur > 0) lastVideoDuration = dur
      }
      decodeQueue.shift()
      await emitVideo(cur, dur)
      while (presQueue.length > 0 && !decodeQueue.includes(presQueue[0])) {
        presQueue.shift()
      }
    }

    videoSource?.close()
    for (const rt of audioRuntimes) rt.source.close()
    await output.finalize()
    onProgress?.(1)
    return 'ok'
  } catch {
    await output?.cancel().catch(() => {})
    return 'fallback'
  } finally {
    input?.dispose()
    await fh?.close().catch(() => {})
  }
}
