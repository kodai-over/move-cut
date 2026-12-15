// プレビュー動画。シークバーは出さず（タイムラインで操作する）、タップで再生／停止、長押しの間だけ2倍速で再生する
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { PREVIEW } from '../config'
import { formatDuration } from './labels'

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>
  src: string
  currentTime: number
  duration: number
  playing: boolean
  onTogglePlay: () => void
  onPlayingChange: (playing: boolean) => void
  /** 動画を読み込めた（書き出し画面から戻ったときなどに、再生位置を戻すのに使う） */
  onLoaded: () => void
  /** シークが完了した（連続シークのキュー消化に使う） */
  onSeeked?: () => void
  /** 動画の終わりまで再生した（次の動画へ続けるのに使う） */
  onEnded: () => void
  /** 動画の上に重ねる操作（戻る・設定・書き出しなど） */
  children?: ReactNode
}

/** 音程補正のON/OFFを切り替える（iOS Safariは倍速時に音程補正を切ると切替ラグが減る） */
function setPreservesPitch(el: HTMLVideoElement, enabled: boolean) {
  const v = el as HTMLVideoElement & { webkitPreservesPitch?: boolean }
  v.preservesPitch = enabled
  if ('webkitPreservesPitch' in v) v.webkitPreservesPitch = enabled
}

export function Preview({ videoRef, src, currentTime, duration, playing, onTogglePlay, onPlayingChange, onLoaded, onSeeked, onEnded, children }: Props) {
  const [fastSrc, setFastSrc] = useState<string | null>(null)
  const fast = fastSrc === src
  const pressRef = useRef<{ pointerId: number; timer: number; long: boolean; wasPlaying: boolean; wasMuted: boolean } | null>(null)
  const video = () => videoRef.current

  useEffect(() => {
    return () => {
      if (pressRef.current) window.clearTimeout(pressRef.current.timer)
    }
  }, [])

  // 動画が切り替わったら倍速状態と音程補正をリセットする
  useEffect(() => {
    if (pressRef.current) {
      window.clearTimeout(pressRef.current.timer)
      pressRef.current = null
    }
    const el = videoRef.current
    if (el) {
      el.playbackRate = 1
      setPreservesPitch(el, true)
    }
  }, [src, videoRef])

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || pressRef.current) return
    const press = { pointerId: e.pointerId, timer: 0, long: false, wasPlaying: playing, wasMuted: videoRef.current?.muted ?? false }
    press.timer = window.setTimeout(() => {
      const el = video()
      if (!el || pressRef.current !== press) return
      press.long = true
      setPreservesPitch(el, false)
      el.playbackRate = PREVIEW.fastRate
      setFastSrc(src)
      // すでに再生中なら速度変更だけで即時反映される。停止中（またはウォームアップ中）は再生を始める
      if (el.paused || !press.wasPlaying) {
        // タイマーの中の play() は操作によるものとみなされず断られることがあるので、そのときは無音で再生する
        void el.play().catch(() => {
          el.muted = true
          return el.play().catch(() => {})
        })
      }
    }, PREVIEW.longPressMs)
    pressRef.current = press
  }

  const endPress = (e: React.PointerEvent, cancelled: boolean) => {
    const press = pressRef.current
    if (!press || press.pointerId !== e.pointerId) return
    pressRef.current = null
    window.clearTimeout(press.timer)
    if (press.long) {
      const el = video()
      if (el) {
        el.playbackRate = 1
        setPreservesPitch(el, true)
        el.muted = press.wasMuted
        // 止まっていたときに長押ししたなら、離したら止める（再生中なら等速で再生を続ける）
        if (!press.wasPlaying) el.pause()
      }
      setFastSrc(null)
    } else if (!cancelled) {
      onTogglePlay()
    }
  }

  return (
    <div className="preview">
      <div
        className="preview-surface"
        onPointerDown={onPointerDown}
        onPointerUp={(e) => endPress(e, false)}
        onPointerCancel={(e) => endPress(e, true)}
        onPointerLeave={(e) => endPress(e, true)}
        onContextMenu={(e) => e.preventDefault()}
        title="タップで再生／停止、長押しで2倍速"
      >
        <video
          ref={videoRef}
          src={src}
          playsInline
          preload="auto"
          onPlay={() => onPlayingChange(true)}
          onPause={() => onPlayingChange(false)}
          onLoadedMetadata={onLoaded}
          onSeeked={onSeeked}
          onEnded={onEnded}
        />
        {!playing && !fast && (
          <svg className="preview-play" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        )}
        {fast && <span className="preview-fast">{PREVIEW.fastRate}×</span>}
      </div>
      <span className="preview-time">
        {formatDuration(currentTime)}
        <span> / {formatDuration(duration)}</span>
      </span>
      {children}
    </div>
  )
}
