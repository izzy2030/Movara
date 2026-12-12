// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// npm run perf:export [-- --no-build] [--runs=3] [--only=<regex>] [--seconds=<n>]
//
// Where an export's time goes on this PC: the step before deciding how to
// make exports faster on Windows (AMD, NVIDIA, Intel alike). Unlike
// scripts/perf/run.mjs it needs no test material: it makes its own clips with
// ffmpeg into <testdata>\export-bench (testsrc2 with film grain, 2 s GOP
// H.264, so decoding and encoding are about as hard as camera footage).
//
// Projects:
//   1080p.plain    one 1080p30 clip, exported at 1080p30
//   4k.plain       one 2160p30 clip, exported at 2160p30
//   1080p.layered  two cuts of a 1080p clip with a dissolve, a 1080p
//                  picture-in-picture, a still over both and a subtitle
//                  every two seconds: a heavier composite
//
// Ways each is exported (the median of --runs, after one warm-up):
//   hw        the graphics card's encoder (Encoder: Graphics card), no flush:
//             the true speed
//   hw.flush  the same, waiting for the GPU after each frame's draw, so the
//             draw's real cost shows apart from the encoder's (a little slower)
//   sw        the software encoder
//   hevc      an H.265 MP4 (the graphics card's encoder; some cards offer
//             hardware H.264 only up to 1080p)
//   auto      Encoder: Automatic, the faster of the two on this PC
//             (export/encoder-race.ts; the row's notes say which and why)
//   parallel  the parallel export (workers 'auto'): only fps, its lanes are
//             other processes
//
// Each row: frames a second, and per frame the milliseconds in decode, draw,
// flush, encode, sound (export/profile.ts says what each holds), plus the
// export's setup and finish. Written to <testdata>\export-bench.json.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { APP_DIR, launchApp } from '../e2e/app.mjs'
import { ffmpegBin, TESTDATA } from '../e2e/media.mjs'
import { editorAlone, ready } from '../e2e/lib.mjs'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const opt = (name, dflt) => {
  const a = argv.find((x) => x.startsWith(name + '='))
  return a ? a.slice(name.length + 1) : dflt
}
const RUNS = Math.max(1, Number(opt('--runs', 3)))
const ONLY = opt('--only', null) ? new RegExp(opt('--only')) : null
const SECONDS = Number(opt('--seconds', 0)) || null
const DIR = join(TESTDATA, 'export-bench')
const OUT = join(TESTDATA, 'export-bench.json')
const STAGES = ['decode', 'draw', 'flush', 'encode', 'sound', 'setup', 'finish']
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
/** The harness's calls never settle when the app quits: this one does. */
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer in ${ms / 1000} s`)), ms))])

// ---- the build ------------------------------------------------------------
function newest(dir) {
  let t = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) t = Math.max(t, e.isDirectory() ? newest(join(dir, e.name)) : statSync(join(dir, e.name)).mtimeMs)
  return t
}
if (!flag('--no-build')) {
  const built = join(APP_DIR, 'out', 'main', 'index.js')
  if (!existsSync(built) || newest(join(APP_DIR, 'src')) > statSync(built).mtimeMs) {
    console.log('Building (npm run build)…')
    const r = spawnSync('npm run build', { cwd: APP_DIR, stdio: 'inherit', shell: true })
    if (r.status !== 0) process.exit(r.status ?? 1)
  }
}

// ---- the clips --------------------------------------------------------------
function ff(args) {
  const r = spawnSync(ffmpegBin('ffmpeg'), ['-v', 'error', '-y', ...args], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + args.join(' ') + '\n' + r.stderr)
}
function clip(name, w, h, seconds, pattern = 'testsrc2') {
  const file = join(DIR, name)
  if (existsSync(file)) return file
  console.log(`Making ${name} (${w}×${h}, ${seconds} s)…`)
  ff([
    '-f', 'lavfi', '-i', `${pattern}=size=${w}x${h}:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=48000:duration=${seconds}`,
    '-vf', 'noise=alls=12:allf=t+u', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', '60',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', file
  ])
  return file
}
mkdirSync(DIR, { recursive: true })
const media = {
  a1080: { file: clip('a-1080p30.mp4', 1920, 1080, 40), w: 1920, h: 1080, d: 40 },
  b1080: { file: clip('b-1080p30.mp4', 1920, 1080, 40, 'smptehdbars'), w: 1920, h: 1080, d: 40 },
  a2160: { file: clip('a-2160p30.mp4', 3840, 2160, 20), w: 3840, h: 2160, d: 20 }
}
const still = join(DIR, 'still.png')
if (!existsSync(still)) ff(['-f', 'lavfi', '-i', 'color=c=0xdf8a2f:s=480x270', '-frames:v', '1', still])

// ---- this PC ----------------------------------------------------------------
function gpuNames() {
  if (process.platform !== 'win32') return []
  const r = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name + " (driver " + $_.DriverVersion + ")" }) -join "|"'], { encoding: 'utf8', windowsHide: true })
  return r.stdout.trim().split('|').filter(Boolean)
}
const machine = { cpu: cpus()[0]?.model.trim(), threads: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30), gpus: gpuNames(), platform: `${process.platform} ${process.arch}` }

// ---- the exports --------------------------------------------------------------
const spec = { media, still, runs: RUNS, only: ONLY?.source ?? null, seconds: SECONDS }
const app = await launchApp({ agent: false, ...(flag('--keep-profile') ? { profile: join(DIR, 'profile') } : {}) })
const c = app.cdp
let result
try {
  await ready(c)
  await editorAlone(c)
  await c.sleep(1500)
  const info = await c.run(async (spec) => {
    const S = window.__store
    const ex = await window.__exporter()
    const only = spec.only ? new RegExp(spec.only) : null
    const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
    const STAGES = ['decode', 'draw', 'flush', 'encode', 'sound', 'setup', 'finish']

    // What the renderer's GPU is (WebGL's unmasked names).
    let renderer = 'unknown'
    try {
      const gl = new OffscreenCanvas(1, 1).getContext('webgl2')
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info')
      if (gl && dbg) renderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
    } catch { /* unknown */ }

    const A = {}
    for (const [id, m] of Object.entries(spec.media)) {
      const reg = await window.api.testRegisterMedia(m.file)
      if (!reg) throw new Error('cannot register ' + m.file)
      A[id] = { id, kind: 'video', name: reg.name, path: reg.path, url: reg.url, size: reg.size, duration: m.d, width: m.w, height: m.h, hasAudio: true, fps: 30 }
    }
    {
      const reg = await window.api.testRegisterMedia(spec.still)
      if (!reg) throw new Error('cannot register ' + spec.still)
      A.still = { id: 'still', kind: 'image', name: reg.name, path: reg.path, url: reg.url, size: reg.size, duration: 5, width: 480, height: 270, hasAudio: false }
    }

    const capStyle = { fontFamily: 'Arial', fontSize: 64, fontWeight: 800, color: '#ffffff', outlineColor: '#000000', outlineWidth: 6, bgColor: '#000000', bgOpacity: 0, posY: 0.86, maxLineChars: 32, uppercase: false, popup: { enabled: true, duration: 0.2, intensity: 1, style: 'pop' }, wordsPerCue: 0, pauseThreshold: 0 }
    const base = (name, w, h) => ({ version: 1, name, settings: { width: w, height: h, fps: 30 }, mode: 'frame', tracks: [], clips: {}, assets: [], captions: [], captionStyle: capStyle, transcription: { model: 'english', language: 'auto' }, snap: { enabled: true, distance: 12, snapEdges: true, snapCenters: true } })
    const put = (p, track, clips) => { p.tracks.push(track); for (const k of clips) { p.clips[k.id] = k; track.clipIds.push(k.id) } }
    const T = (x, y, s) => ({ x, y, scale: s, rotation: 0 })

    const plain = (name, asset) => {
      const a = A[asset]
      const p = base(name, a.width, a.height)
      p.assets = [a]
      put(p, { id: 'V1', kind: 'video', name: 'V1', clipIds: [] }, [{ id: 'v', assetId: asset, trackId: 'V1', start: 0, inPoint: 0, duration: a.duration, transform: T(a.width / 2, a.height / 2, 1), volume: 1 }])
      put(p, { id: 'A1', kind: 'audio', name: 'A1', clipIds: [] }, [])
      return p
    }
    const layered = () => {
      const p = base('1080p.layered', 1920, 1080)
      p.assets = [A.a1080, A.b1080, A.still]
      // (tracks[0] is the top layer.)
      put(p, { id: 'V3', kind: 'video', name: 'V3', clipIds: [] }, [{ id: 's', assetId: 'still', trackId: 'V3', start: 0, inPoint: 0, duration: 40, transform: T(260, 160, 0.6), volume: 1 }])
      put(p, { id: 'V2', kind: 'video', name: 'V2', clipIds: [] }, [{ id: 'pip', assetId: 'b1080', trackId: 'V2', start: 0, inPoint: 0, duration: 40, transform: T(1500, 300, 0.35), volume: 0 }])
      put(p, { id: 'V1', kind: 'video', name: 'V1', clipIds: [] }, [
        { id: 'c1', assetId: 'a1080', trackId: 'V1', start: 0, inPoint: 0, duration: 10, transform: T(960, 540, 1), volume: 1, transitionOut: { type: 'mix', duration: 1 } },
        { id: 'c2', assetId: 'a1080', trackId: 'V1', start: 10, inPoint: 20, duration: 20, transform: T(960, 540, 1), volume: 1 }
      ])
      put(p, { id: 'A1', kind: 'audio', name: 'A1', clipIds: [] }, [])
      p.captions = Array.from({ length: 15 }, (_, i) => ({ id: 'cap' + i, start: i * 2, end: i * 2 + 1.8, text: `Subtitle line number ${i + 1} on the picture` }))
      return p
    }
    // Ranges across the dissolve for the layered one (5–25 s).
    const projects = [
      { name: '1080p.plain', p: plain('1080p.plain', 'a1080'), range: [0, spec.seconds ?? 20] },
      { name: '4k.plain', p: plain('4k.plain', 'a2160'), range: [0, spec.seconds ?? 10] },
      { name: '1080p.layered', p: layered(), range: [5, 5 + (spec.seconds ?? 20)] }
    ]
    const ways = [
      { way: 'hw', encoder: 'hardware', flush: false },
      { way: 'hw.flush', encoder: 'hardware', flush: true },
      { way: 'sw', encoder: 'software', flush: false },
      { way: 'hevc', encoder: 'hardware', flush: false, videoCodec: 'hevc' },
      { way: 'auto', encoder: 'auto', flush: false },
      { way: 'parallel', encoder: 'auto', flush: false, workers: 'auto' }
    ]

    const exportOnce = async (job, way) => {
      S.getState().loadProject(structuredClone(job.p))
      await new Promise((r) => setTimeout(r, 100))
      await ex.preloadImagesForExport(S.getState().project)
      const profile = way.workers ? undefined : { flush: way.flush, ms: Object.fromEntries(STAGES.map((s) => [s, 0])), frames: 0, worstFrameMs: 0 }
      let plan = null
      const t0 = performance.now()
      const bytes = await ex.exportProjectMp4(S.getState().project, {
        onProgress() {},
        onPlan(pl) { plan = { workers: pl.workers, why: pl.why } },
        profile,
        settings: { container: 'mp4', resolutionScale: 1, fps: 30, bitrateFactor: 0.12, target: 'landscape', normalize: false, range: job.range, encoder: way.encoder, ...(way.videoCodec ? { videoCodec: way.videoCodec } : {}), ...(way.workers ? { workers: way.workers } : {}) }
      })
      const wall = performance.now() - t0
      return { wall, profile, plan, bytes: bytes.length }
    }

    window.__bench = { projects, ways, exportOnce, median, STAGES }
    return { renderer, userAgent: navigator.userAgent, jobs: projects.flatMap((j) => ways.map((w) => ({ job: j.name, way: w.way, frames: Math.round((j.range[1] - j.range[0]) * 30) }))) }
  }, spec)
  const alive = () => app.proc ? app.proc.exitCode === null : true
  const rows = []
  for (const { job, way, frames } of info.jobs) {
    const name = `${job}.${way}`
    if (ONLY && !ONLY.test(name)) continue
    process.stdout.write(`${name}: `)
    const runs = []
    let error = null
    for (let i = 0; i <= RUNS && !error; i++) {
      try {
        const r = await withTimeout(c.run(async (job, way) => {
          const B = window.__bench
          return B.exportOnce(B.projects.find((p) => p.name === job), B.ways.find((w) => w.way === way))
        }, job, way), 10 * 60_000, name)
        if (i > 0) runs.push(r) // run 0 is the warm-up
        process.stdout.write(i === 0 ? 'warm-up ' : `${(frames / (r.wall / 1000)).toFixed(1)} fps `)
      } catch (err) {
        error = (err instanceof Error ? err.message : String(err)) + (alive() ? '' : ' (the app has quit)')
      }
    }
    console.log(error ? `FAILED: ${error}` : '')
    if (error) { rows.push({ name, error }); if (!alive()) break; continue }
    const walls = runs.map((x) => x.wall)
    const mid = runs.find((r) => r.wall === median(walls))
    const row = { name, frames, fps: +(frames / (mid.wall / 1000)).toFixed(2), runsFps: runs.map((r) => +(frames / (r.wall / 1000)).toFixed(2)), wallMs: +mid.wall.toFixed(0), sizeMb: +(mid.bytes / 2 ** 20).toFixed(1), plan: mid.plan }
    if (mid.profile) {
      const n = Math.max(1, mid.profile.frames)
      row.encoder = mid.profile.encoder
      row.perFrameMs = Object.fromEntries(STAGES.map((s) => [s, +(mid.profile.ms[s] / (['setup', 'finish'].includes(s) ? 1 : n)).toFixed(2)]))
      row.worstFrameMs = +mid.profile.worstFrameMs.toFixed(1)
    }
    rows.push(row)
  }
  result = { renderer: info.renderer, userAgent: info.userAgent, rows }
} finally {
  await app.close()
}

// ---- the report -----------------------------------------------------------------
const report = { at: new Date().toISOString(), machine, renderer: result.renderer, chromium: /Chrome\/([\d.]+)/.exec(result.userAgent)?.[1], runs: RUNS, rows: result.rows }
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n')

console.log(`\n${machine.cpu} · ${machine.threads} threads · ${machine.memoryGb} GB`)
for (const g of machine.gpus) console.log(`GPU: ${g}`)
console.log(`Chromium ${report.chromium} draws with: ${result.renderer}\n`)
const pad = (s, n) => String(s).padEnd(n)
const num = (v) => (v === undefined ? '' : v.toFixed(1))
console.log(pad('export', 24) + pad('fps', 8) + pad('decode', 8) + pad('draw', 8) + pad('flush', 8) + pad('encode', 8) + pad('sound', 8) + pad('setup', 9) + pad('finish', 9) + 'notes')
console.log(pad('', 24) + pad('', 8) + 'ms per frame' + ' '.repeat(28) + 'ms (once)')
for (const r of result.rows) {
  if (r.error) { console.log(pad(r.name, 24) + 'FAILED: ' + r.error); continue }
  const f = r.perFrameMs ?? {}
  const notes = [r.encoder ? `${r.encoder.hw.replace('prefer-', '')} ${r.encoder.codec}${r.name.endsWith('.auto') && r.encoder.why ? ` (${r.encoder.why})` : ''}` : '', r.plan && r.plan.workers > 1 ? `${r.plan.workers} lanes` : r.plan && r.name.endsWith('parallel') ? `1 lane: ${r.plan.why}` : '', `worst ${r.worstFrameMs ?? '-'} ms`].filter(Boolean).join(' · ')
  console.log(pad(r.name, 24) + pad(r.fps.toFixed(1), 8) + pad(num(f.decode), 8) + pad(num(f.draw), 8) + pad(num(f.flush), 8) + pad(num(f.encode), 8) + pad(num(f.sound), 8) + pad(f.setup === undefined ? '' : Math.round(f.setup), 9) + pad(f.finish === undefined ? '' : Math.round(f.finish), 9) + notes)
}
console.log(`\nWritten to ${OUT}`)
