// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SnippStudio contributors
// Magnetic primary rows: scope, linked clips, and project history.
import './dom-stub'
import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultProject, type Clip, type Project } from '../renderer/src/types'
import { useStore } from '../renderer/src/state/store'
import { parseProjectFile, serializeProject } from '../renderer/src/media/projectio'

const S = useStore.getState
const transform = { x: 960, y: 540, scale: 1, rotation: 0 }

function project(): Project {
  const p = defaultProject()
  p.tracks = [
    { id: 'V2', kind: 'video', name: 'V2', clipIds: [] },
    { id: 'V1', kind: 'video', name: 'V1', clipIds: [], autoPack: true },
    { id: 'A1', kind: 'audio', name: 'A1', clipIds: [], autoPack: true },
    { id: 'A2', kind: 'audio', name: 'A2', clipIds: [] }
  ]
  p.assets = [
    { id: 'v', kind: 'video', name: 'v.mp4', url: 'media://v', size: 1, duration: 60, width: 1920, height: 1080, hasAudio: true } as never,
    { id: 'a', kind: 'audio', name: 'a.wav', url: 'media://a', size: 1, duration: 60, width: 0, height: 0, hasAudio: true } as never
  ]
  p.captions = []
  return p
}

function put(p: Project, id: string, assetId: string, trackId: string, start: number, duration: number, extra: Partial<Clip> = {}): void {
  p.clips[id] = { id, assetId, trackId, start, inPoint: 0, duration, transform, volume: 1, ...extra }
  p.tracks.find((track) => track.id === trackId)!.clipIds.push(id)
}

function three(trackId: string, prefix: string, assetId: string, p = project()): Project {
  put(p, `${prefix}1`, assetId, trackId, 0, 3)
  put(p, `${prefix}2`, assetId, trackId, 3, 3)
  put(p, `${prefix}3`, assetId, trackId, 6, 3)
  return p
}

function open(p: Project, linkAV = false): void {
  S().loadProject(p)
  useStore.setState({ linkAV, selectedClipIds: [] })
}

test('delete on V1 and A1 closes only the selected primary row; V2, A2, and captions stay put', () => {
  const p = three('V1', 'v', 'v')
  put(p, 'o', 'v', 'V2', 3, 2)
  put(p, 'a1', 'a', 'A1', 0, 3)
  put(p, 'a2', 'a', 'A1', 3, 3)
  put(p, 'a3', 'a', 'A1', 6, 3)
  put(p, 'music', 'a', 'A2', 3, 8)
  p.captions = [{ id: 'caption', start: 3, end: 5, text: 'stay' }]
  open(p)
  S().deleteClips(['v2'], true)
  assert.equal(S().project.clips.v3.start, 3)
  assert.equal(S().project.clips.o.start, 3)
  assert.equal(S().project.clips.music.start, 3)
  assert.equal(S().project.captions[0].start, 3)
  assert.equal(S().project.captions[0].end, 5)

  S().deleteClips(['a2'], true)
  assert.equal(S().project.clips.a3.start, 3)
  assert.equal(S().project.clips.music.start, 3)
})

test('split then delete a section closes V1 and A1; undo and redo restore the full arrangement', () => {
  const p = project()
  put(p, 'v1', 'v', 'V1', 0, 6)
  put(p, 'v2', 'v', 'V1', 6, 4)
  put(p, 'a1', 'a', 'A1', 0, 6)
  put(p, 'a2', 'a', 'A1', 6, 4)
  open(p)
  useStore.setState({ currentTime: 3, selectedClipIds: ['v1'] })
  S().splitAtPlayhead()
  const right = S().project.tracks.find((track) => track.id === 'V1')!.clipIds
    .map((id) => S().project.clips[id]).find((clip) => clip.start === 3)!
  S().deleteClips([right.id], true)
  assert.equal(S().project.clips.v2.start, 3)
  assert.equal(S().project.clips.a2.start, 6, 'unlinked audio is not globally rippled')
  S().undo()
  assert.equal(S().project.clips.v2.start, 6)
  assert.equal(S().project.clips[right.id].duration, 3)
  S().redo()
  assert.equal(S().project.clips[right.id], undefined)
  assert.equal(S().project.clips.v2.start, 3)
})

test('end trims pull following clips left when shortened and push them right when extended', () => {
  const p = project()
  put(p, 'v1', 'v', 'V1', 0, 5)
  put(p, 'v2', 'v', 'V1', 5, 5)
  open(p)
  S().trimClipEnd('v1', -2)
  assert.equal(S().project.clips.v2.start, 3)
  S().trimClipEnd('v1', 2)
  assert.equal(S().project.clips.v1.duration, 5)
  assert.equal(S().project.clips.v2.start, 5)
})

test('head trim keeps the selected source content and closes the gap on the primary row', () => {
  const p = three('V1', 'v', 'v')
  open(p)
  S().setClipHead('v2', 5, { start: 3, inPoint: 0, duration: 3 })
  assert.equal(S().project.clips.v2.start, 3)
  assert.equal(S().project.clips.v2.inPoint, 2)
  assert.equal(S().project.clips.v2.duration, 1)
  assert.equal(S().project.clips.v3.start, 4)
})

test('enabling the paired magnet gathers V1 and A1 without gathering V2 or A2', () => {
  const p = project()
  p.tracks.find((track) => track.id === 'V1')!.autoPack = false
  p.tracks.find((track) => track.id === 'A1')!.autoPack = false
  put(p, 'v1', 'v', 'V1', 4, 2)
  put(p, 'v2', 'v', 'V1', 9, 2)
  put(p, 'a1', 'a', 'A1', 7, 2)
  put(p, 'a2', 'a', 'A1', 12, 2)
  put(p, 'overlay', 'v', 'V2', 8, 2)
  put(p, 'bed', 'a', 'A2', 10, 2)
  open(p)
  S().setMainMagnet(true)
  assert.equal(S().project.clips.v1.start, 0)
  assert.equal(S().project.clips.v2.start, 2)
  assert.equal(S().project.clips.a1.start, 0)
  assert.equal(S().project.clips.a2.start, 2)
  assert.equal(S().project.clips.overlay.start, 8)
  assert.equal(S().project.clips.bed.start, 10)
  S().undo()
  assert.equal(S().project.clips.v1.start, 4)
  assert.equal(S().project.clips.a1.start, 7)
  assert.equal(S().project.tracks.find((track) => track.id === 'V1')!.autoPack, false)
})

test('single video track mode routes dropped video to V1 and leaves normal placement available when off', () => {
  open(project())
  S().setSingleVideoTrack(true)
  const single = S().addClipsAt(['v'], 'V2', 5)
  assert.equal(single.clipIds.length, 1)
  assert.equal(S().project.clips[single.clipIds[0]].trackId, 'V1')

  S().setSingleVideoTrack(false)
  const normal = S().addClipsAt(['v'], 'V2', 12)
  assert.equal(normal.clipIds.length, 1)
  assert.equal(S().project.clips[normal.clipIds[0]].trackId, 'V2')
})

test('dragging a clip on a magnetic primary row keeps the row packed', () => {
  const p = three('V1', 'v', 'v')
  open(p)
  S().moveClip('v3', 1)
  const clips = S().project.tracks.find((track) => track.id === 'V1')!.clipIds.map((id) => S().project.clips[id])
  assert.equal(clips[0].start, 0)
  assert.equal(clips[1].start, clips[0].start + clips[0].duration)
  assert.equal(clips[2].start, clips[1].start + clips[1].duration)
})

test('turning magnetic mode off preserves gaps; turning it back on is one undoable operation', () => {
  const p = three('V1', 'v', 'v')
  open(p)
  S().setMainMagnet(false)
  S().deleteClips(['v2'], false)
  assert.equal(S().project.clips.v3.start, 6)
  S().undo()
  assert.equal(S().project.clips.v2.start, 3)
  assert.equal(S().project.tracks.find((track) => track.id === 'V1')!.autoPack, false)
  S().redo()
  assert.equal(S().project.clips.v3.start, 6)
})

test('linked video and audio delete together and their respective primary rows close', () => {
  const p = project()
  put(p, 'v1', 'v', 'V1', 0, 3, { linkId: 'pair-1' })
  put(p, 'v2', 'v', 'V1', 3, 3, { linkId: 'pair-2' })
  put(p, 'v3', 'v', 'V1', 6, 3)
  put(p, 'a1', 'a', 'A1', 0, 3, { linkId: 'pair-1' })
  put(p, 'a2', 'a', 'A1', 3, 3, { linkId: 'pair-2' })
  put(p, 'a3', 'a', 'A1', 6, 3)
  open(p, true)
  S().deleteClips(['v2'], true)
  assert.equal(S().project.clips.v2, undefined)
  assert.equal(S().project.clips.a2, undefined)
  assert.equal(S().project.clips.v3.start, 3)
  assert.equal(S().project.clips.a3.start, 3)
})

test('a linked partner on A2 is deleted, but its following secondary audio does not ripple', () => {
  const p = project()
  put(p, 'v1', 'v', 'V1', 0, 3, { linkId: 'pair-1' })
  put(p, 'v2', 'v', 'V1', 3, 3)
  put(p, 'a1', 'a', 'A2', 0, 3, { linkId: 'pair-1' })
  put(p, 'a2', 'a', 'A2', 3, 3)
  open(p, true)
  S().deleteClips(['v1'], true)
  assert.equal(S().project.clips.a1, undefined)
  assert.equal(S().project.clips.v2.start, 0)
  assert.equal(S().project.clips.a2.start, 3)
})

test('project save and reopen preserves magnetic flags and packed positions', () => {
  const p = three('V1', 'v', 'v')
  open(p)
  S().deleteClips(['v2'], false)
  const reopened = parseProjectFile(serializeProject(S().project))
  assert.equal(reopened.tracks.find((track) => track.id === 'V1')!.autoPack, true)
  assert.equal(reopened.tracks.find((track) => track.id === 'A1')!.autoPack, true)
  assert.equal(reopened.clips.v3.start, 3)
})
