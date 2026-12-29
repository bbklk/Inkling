import serifFile from '@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2?url'
import sansFile from '@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2?url'
import { CARD_H, CARD_W } from './Card'

// Saving the card: the drawing on screen is copied, given its two faces of type as data, and
// painted once onto a canvas in this browser. Nothing is sent anywhere.

let faces: Promise<string> | null = null

async function asData(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:font/woff2;base64,${btoa(binary)}`
}

/** The two faces of type as a style sheet that needs nothing from outside the image. */
function typeFaces(): Promise<string> {
  faces ??= Promise.all([asData(serifFile), asData(sansFile)]).then(
    ([serif, sans]) =>
      `@font-face{font-family:"Instrument Serif";font-weight:400;src:url(${serif}) format("woff2")}` +
      `@font-face{font-family:"Instrument Sans Variable";font-weight:400 700;src:url(${sans}) format("woff2")}`,
  )
  faces.catch(() => {
    faces = null
  })
  return faces
}

/** The card's front as a PNG, `scale` times its drawn size of 1200 by 1500. */
export async function cardImage(front: SVGSVGElement, scale = 1): Promise<Blob> {
  const copy = front.cloneNode(true) as SVGSVGElement
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  copy.setAttribute('width', String(CARD_W))
  copy.setAttribute('height', String(CARD_H))
  // What the page hides or moves for a moment has no place in the picture.
  for (const el of copy.querySelectorAll('[class], [style]')) {
    el.removeAttribute('class')
    el.removeAttribute('style')
  }
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style')
  style.textContent = await typeFaces()
  copy.insertBefore(style, copy.firstChild)
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`

  const picture = new Image()
  picture.decoding = 'sync'
  await new Promise<void>((resolve, reject) => {
    picture.onload = () => resolve()
    picture.onerror = () => reject(new Error('The card could not be drawn as an image.'))
    picture.src = source
  })
  const canvas = document.createElement('canvas')
  canvas.width = CARD_W * scale
  canvas.height = CARD_H * scale
  const ink = canvas.getContext('2d')
  if (!ink) throw new Error('This browser cannot draw the image.')
  // Some browsers have not read the faces of type the first time an image is painted: paint, wait a beat, paint again.
  ink.drawImage(picture, 0, 0, canvas.width, canvas.height)
  await new Promise((resolve) => setTimeout(resolve, 80))
  ink.clearRect(0, 0, canvas.width, canvas.height)
  ink.drawImage(picture, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The image could not be made.'))), 'image/png'))
}

/** Hands a file to the browser to save. */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** A file name from the reader's name and the card's name: letters, digits and dashes only. */
export const fileName = (username: string, name: string): string =>
  `inkling-${`${username}-${name}`.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}.png`
