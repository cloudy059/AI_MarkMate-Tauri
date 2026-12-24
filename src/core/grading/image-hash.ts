import type { ScreenImage } from '@/core/screenshot'

/** dHash 感知哈希（64bit），用于同题检测防重复提交 */
export async function dHash(img: ScreenImage): Promise<string> {
  const small = await img.resize({ width: 9, height: 8 })
  const { data } = await small.pixels() // RGBA
  const luma = (i: number): number => {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    return 0.299 * r + 0.587 * g + 0.114 * b
  }
  let bits = ''
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = luma((row * 9 + col) * 4)
      const right = luma((row * 9 + col + 1) * 4)
      bits += left > right ? '1' : '0'
    }
  }
  return bits
}

export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return 64
  let d = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++
  return d
}

/** 判定两截图是否为同一题（汉明距离 ≤ 6）。
 * 阈值需收紧：答题区域含题干/边框等静态内容时，不同学生的页面距离也可能较小，
 * 阈值过宽会把已翻页误判为同题；同一页面重复截屏的噪声通常 ≤ 4，6 已留余量。 */
export function isSameQuestion(hashA: string | undefined, hashB: string | undefined): boolean {
  if (!hashA || !hashB) return false
  return hammingDistance(hashA, hashB) <= 6
}

/** 答题区域指纹：16×16 dHash + 32×32 灰度图，避免不同学生同版式页面被粗哈希误判为同题 */
export interface AnswerSignature {
  hash: string
  luma: number[]
}

export async function answerSignature(img: ScreenImage): Promise<AnswerSignature> {
  const hashImg = await img.resize({ width: 17, height: 16 })
  const { data: hd } = await hashImg.pixels()
  const hLuma = (i: number): number =>
    0.299 * hd[i] + 0.587 * hd[i + 1] + 0.114 * hd[i + 2]
  let bits = ''
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 16; col++) {
      const i = (row * 17 + col) * 4
      bits += hLuma(i) > hLuma(i + 4) ? '1' : '0'
    }
  }

  const small = await img.resize({ width: 32, height: 32 })
  const { data: sd } = await small.pixels()
  const luma: number[] = []
  for (let i = 0; i < sd.length; i += 4) {
    luma.push((0.299 * sd[i] + 0.587 * sd[i + 1] + 0.114 * sd[i + 2]) / 255)
  }
  return { hash: bits, luma }
}

/** 两张答题区是否仍未翻页：需同时满足哈希极近与灰度差极小，降低误报 */
export function isSameAnswer(a: AnswerSignature | undefined, b: AnswerSignature | undefined): boolean {
  if (!a || !b) return false
  const hashRate = hammingDistance(a.hash, b.hash) / a.hash.length
  if (hashRate > 0.04) return false
  if (a.luma.length !== b.luma.length) return false
  let diff = 0
  for (let i = 0; i < a.luma.length; i++) diff += Math.abs(a.luma[i] - b.luma[i])
  return diff / a.luma.length <= 0.025
}

/** 画面墨迹占比（暗像素比例）：用于空白卷检测 */
export async function inkRatio(img: ScreenImage): Promise<number> {
  const small = await img.resize({ width: 64, height: 64 })
  const { data } = await small.pixels() // RGBA
  let ink = 0
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    if (luma < 128) ink++
  }
  return ink / (data.length / 4)
}

/** 墨迹占比低于此值视为空白卷：仅几乎纯白的画面才提示（阈值过高会把作答稀疏的真实卷误报为空白） */
export const BLANK_INK_RATIO = 0.002
