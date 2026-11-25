// SPDX-License-Identifier: GPL-3.0-or-later
// Render the checked-in Movara SVG mark into the platform icon formats used
// by electron-builder and project-file associations.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { ICO_SIZES, writeIco } from './icons.mjs'
import { ICNS_TYPES, writeIcns } from './icons-posix.mjs'

const APP = fileURLToPath(new URL('../..', import.meta.url))
const build = (name) => join(APP, 'build', name)
const sharp = createRequire(import.meta.url)('sharp')
const mark = readFileSync(build('movara-icon.svg'), 'utf8')
const markShapes = mark.match(/<g id="clip-panels"[^>]*>[\s\S]*?<\/g>\s*<g id="playhead"[^>]*>[\s\S]*?<\/g>/)?.[0]
if (!markShapes) throw new Error('build/movara-icon.svg must contain clip-panels and playhead groups')
const source = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect x="4" y="4" width="248" height="248" rx="56" fill="#181A1B"/>${markShapes}</svg>`)

const pngAt = (size) => sharp(source).resize(size, size, { fit: 'contain' }).png({ compressionLevel: 9 }).toBuffer()

const icon256 = await pngAt(256)
const icon1024 = await pngAt(1024)
writeFileSync(build('icon.png'), icon256)
writeFileSync(build('snipp-file.png'), icon256)
writeFileSync(build('icon-1024.png'), icon1024)

const ico = await Promise.all(ICO_SIZES.map(async (size) => ({ w: size, h: size, bpp: 32, data: await pngAt(size) })))
writeFileSync(build('icon.ico'), writeIco(ico))
writeFileSync(build('snipp-file.ico'), writeIco(ico))

const icns = await Promise.all(ICNS_TYPES.map(async ([type, size]) => [type, await pngAt(size)]))
writeFileSync(build('icon.icns'), writeIcns(icns))
writeFileSync(build('snipp-file.icns'), writeIcns(icns))

console.log('Rendered Movara PNG, ICO, and ICNS icons from build/movara-icon.svg')
