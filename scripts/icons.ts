/** Draws the app icons and iOS launch images from one shape. Run: npm run icons */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'

mkdirSync('public/icons', { recursive: true })
mkdirSync('public/splash', { recursive: true })
/** The mark: reviews with growing gaps between them. */
const mark = (size: number, scale: number) => {
  const unit = (size * scale) / 100
  const origin = (size - 100 * unit) / 2
  const bars = [[0, 34], [17, 50], [43, 72], [86, 100]].map(([x, h]) =>
    `<rect x="${origin + x! * unit}" y="${origin + (100 - h!) * unit}" width="${14 * unit}" height="${h! * unit}" rx="${4 * unit}" fill="#eeede8"/>`)
  return bars.join('')
}
const svg = (size: number, scale: number, radius = 0) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="#1f1f1d"/>${mark(size, scale)}</svg>`)

await sharp(svg(512, 0.52, 104)).png().toFile('public/icons/icon-512.png')
await sharp(svg(512, 0.52, 104)).resize(192).png().toFile('public/icons/icon-192.png')
await sharp(svg(512, 0.62, 96)).resize(32).png().toFile('public/icons/icon-32.png')
await sharp(svg(512, 0.44)).png().toFile('public/icons/maskable-512.png')
await sharp(svg(180, 0.52)).flatten({ background: '#1f1f1d' }).png().toFile('public/icons/apple-touch-icon.png')

/** width, height, pixel ratio in CSS pixels: iPhone and iPad sizes, portrait. */
const screens = [[375, 667, 2], [414, 896, 2], [375, 812, 3], [414, 896, 3], [390, 844, 3], [393, 852, 3], [402, 874, 3], [420, 912, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3], [744, 1133, 2], [810, 1080, 2], [820, 1180, 2], [834, 1194, 2], [834, 1210, 2], [1024, 1366, 2], [1032, 1376, 2]] as const
const links: string[] = []
for (const [w, h, r] of screens) {
  const [W, H] = [w * r, h * r]
  const name = `/splash/${W}x${H}.png`
  const logo = Math.round(Math.min(W, H) * 0.26)
  await sharp({ create: { width: W, height: H, channels: 3, background: '#141413' } })
    .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${logo}" height="${logo}">${mark(logo, 0.9)}</svg>`) }])
    .png({ palette: true }).toFile(`public${name}`)
  links.push(`    <link rel="apple-touch-startup-image" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait)" href="${name}" />`)
}
const html = readFileSync('index.html', 'utf8')
writeFileSync('index.html', html.replace(/ {4}<!-- splash -->\n(?: {4}<link rel="apple-touch-startup-image".*\n)*/, `    <!-- splash -->\n${links.join('\n')}\n`))
console.log(`Icons and ${screens.length} launch images written.`)
