// 動画からタイムライン用のコマの帯（サムネイル列）だけを軽量に取り出す（AI解析は行わない）
import { TIMELINE } from '../config'
import type { FilmstripFrame } from './analyzeVideo'
import { createVideoElement, loadVideoInfo, prepareForFrameCapture, seekTo } from './videoFile'

export interface FilmstripOptions {
  signal?: AbortSignal
  /** 途中経過をまとめて通知する（先頭から順にタイムラインへ表示するため） */
  onUpdate?: (frames: FilmstripFrame[]) => void
  /** true を返している間は抽出を一時停止する（プレビューのシーク・再生とデコーダが競合しないように） */
  shouldPause?: () => boolean
}

const PAUSE_POLL_MS = 120

/** shouldPause() が解除されるまで待つ（中断されたらすぐ抜ける） */
async function waitWhilePaused(shouldPause: (() => boolean) | undefined, signal?: AbortSignal): Promise<void> {
  while (shouldPause?.()) {
    if (signal?.aborted) throw new DOMException('中止しました', 'AbortError')
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        window.clearTimeout(timer)
        resolve()
      }
      const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, PAUSE_POLL_MS)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}

/** 動画1本から TIMELINE.filmstripIntervalSec ごとに縮小コマを取り出す */
export async function extractFilmstrip(url: string, opts: FilmstripOptions = {}): Promise<FilmstripFrame[]> {
  const video = createVideoElement(url)
  const thumb = document.createElement('canvas')
  let detach: (() => void) | null = null
  try {
    const info = await loadVideoInfo(video)
    if (opts.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
    const aspect = info.height > 0 ? info.width / info.height : 1
    thumb.height = TIMELINE.filmstripHeight
    thumb.width = Math.max(1, Math.round(aspect * TIMELINE.filmstripHeight))
    const ctx = thumb.getContext('2d')
    if (!ctx) return []

    await waitWhilePaused(opts.shouldPause, opts.signal)
    if (opts.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
    detach = await prepareForFrameCapture(video)
    if (opts.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
    const frames: FilmstripFrame[] = []
    const step = TIMELINE.filmstripIntervalSec
    for (let t = 0; t < info.duration; t += step) {
      if (opts.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
      await waitWhilePaused(opts.shouldPause, opts.signal)
      if (opts.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
      await seekTo(video, t, { signal: opts.signal, resumeOnWake: true })
      if (opts.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
      ctx.drawImage(video, 0, 0, thumb.width, thumb.height)
      frames.push({ time: t, url: thumb.toDataURL('image/jpeg', TIMELINE.filmstripQuality) })
      if (frames.length % TIMELINE.filmstripBatchSize === 0) {
        opts.onUpdate?.([...frames])
      }
    }
    opts.onUpdate?.([...frames])
    return frames
  } finally {
    detach?.()
    video.removeAttribute('src')
    video.load()
    thumb.width = 0
    thumb.height = 0
  }
}
