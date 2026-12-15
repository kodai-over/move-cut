// 編集画面：上にプレビュー、すぐ下にタイムライン（コマの帯・音量／動き波形・区間の帯）。
// 動画を選んだら待ち時間なしで開き、トリムボタンをトグルしている間に再生・スクロールした範囲をクリップとして追加する。
// コマの帯・キーフレーム・音量波形は裏で読み込み、AIによる動き検出はボタンからオンデマンドで実行する
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Interval } from '../analysis/segment'
import type { MotionSample } from '../analysis/types'
import { toCsv } from '../analysis/motion'
import { excludedIntervals, segmentMotion } from '../analysis/segment'
import { PREVIEW, SEGMENT_DEFAULTS, TIMELINE, type SegmentParams } from '../config'
import type { NumberedClip } from '../export/batch'
import type { AudioPeak } from '../timeline/audio'
import { addClip, clipsFromIntervals, splitClip, trimClip, type ClipEdge, type EditClip } from '../timeline/clips'
import { globalClipId, locate, shiftIntervals, shiftTimes, sourceOffsets, splitClipId } from '../timeline/sources'
import type { FilmstripFrame } from '../video/analyzeVideo'
import { extractFilmstrip } from '../video/filmstrip'
import type { AnalyzingProgress, SourceAnalysis, SourceVideo } from '../App'
import { baseName, downloadText } from './browser'
import { ExportScreen } from './ExportScreen'
import { Icon } from './icons'
import { formatDuration } from './labels'
import { ParamSliders } from './ParamSliders'
import { Preview } from './Preview'
import { SettingsSheet } from './SettingsSheet'
import { Timeline, type PendingRange, type TimelineTool } from './Timeline'
import { useClipExporter } from './useClipExporter'

interface Props {
  sources: SourceVideo[]
  analyses: SourceAnalysis[]
  /** 裏でAI解析中の進み具合（なければ null） */
  analyzing: AnalyzingProgress | null
  params: SegmentParams
  onChangeParams: (params: SegmentParams) => void
  /** 指定した動画のAI動き検出を実行する（1本終わるごとに onSourceDone を呼ぶ） */
  onRunAi: (indices: number[], onSourceDone?: (index: number) => void) => void
  /** 実行中のAI動き検出を中止する */
  onCancelAi: () => void
  onBack: () => void
}

export function EditScreen({
  sources,
  analyses,
  analyzing,
  params,
  onChangeParams,
  onRunAi,
  onCancelAi,
  onBack,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  /** 再生位置（全体の時刻） */
  const [currentTime, setCurrentTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  /** プレビューに読み込んでいる動画 */
  const [active, setActive] = useState(0)
  /** 動画を切り替えたあと、読み込めたらシークする動画内の時刻と、続けて再生するか */
  const switchRef = useRef<{ local: number; play: boolean } | null>(null)
  /** 最後にシークを頼んだ動画内の時刻（初回の再生準備中に続けてシークされた場合も最新を使う） */
  const pendingSeekRef = useRef(0)
  /** クリップだけを再生中なら、そのクリップの番号（終わりで止める） */
  const [playingClipId, setPlayingClipId] = useState<number | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  /** トリムトグルON中：選択を始めた動画と動画内の開始時刻 */
  const [marking, setMarking] = useState<{ source: number; anchor: number } | null>(null)
  /** 書き出し画面を開いたときの残すクリップ（開いている間に解析が終わっても変えない。分けて保存している途中で回がやり直しにならないように） */
  const [exportSnapshot, setExportSnapshot] = useState<{ chosen: NumberedClip[]; pendingCount: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** タイムラインの道具（選択／カット） */
  const [tool, setTool] = useState<TimelineTool>('select')
  /** 再生中になぞり始めたら、なぞり終えたときに再生を続ける */
  const resumeAfterScrubRef = useRef(false)
  /** シークの準備（無音の一瞬の再生）が終わったら再生する */
  const playAfterWarmUpRef = useRef(false)
  const [busy, setBusy] = useState(false)
  /** 動画ごとのキーフレームの時刻（読めなかったら null。吸着させない） */
  const [keyframes, setKeyframes] = useState<ReadonlyMap<number, number[] | null>>(new Map())
  /** 動画ごとの音量波形 */
  const [audioBySource, setAudioBySource] = useState<ReadonlyMap<number, AudioPeak[]>>(new Map())
  /** 動画ごとのコマの帯（裏で軽量に抽出する） */
  const [filmstrips, setFilmstrips] = useState<FilmstripFrame[][]>(() => sources.map(() => []))
  /** シークのために無音で一瞬再生している間（再生中の扱いにしない） */
  const warmingUpRef = useRef(false)
  /** シーク完了を待っている次のシーク先（連続シークでデコードを潰さないよう最新だけ保留する） */
  const queuedSeekRef = useRef<{ time: number; fast: boolean } | null>(null)
  /** タイムラインのなぞり操作中か（裏のコマ抽出を一時停止し、デコーダをプレビューに専念させる） */
  const scrubbingRef = useRef(false)
  /** 再生中か（裏のコマ抽出のポーズ判定用） */
  const playingRef = useRef(false)
  /** AI検出中か（裏のコマ抽出を一時停止し、AI検出とデコーダが競合しないようにする） */
  const analyzingRef = useRef(false)
  useEffect(() => {
    analyzingRef.current = analyzing !== null
  }, [analyzing])
  /** 書き出し画面で書き出したファイル（編集に戻っても、変えていないクリップは書き出し直さない） */
  const exportCacheRef = useRef<ReadonlyMap<string, File>>(new Map())
  /** 手で追加・編集したクリップ（動画ごと）。AI検出を実行した動画はここから外し、AIの提案をそのまま見せる */
  const [manualClips, setManualClips] = useState<ReadonlyMap<number, EditClip[]>>(() => new Map())

  const durations = useMemo(() => sources.map((s) => s.duration), [sources])
  const offsets = useMemo(() => sourceOffsets(durations), [durations])
  const total = durations.reduce((a, b) => a + b, 0)
  const last = sources.length - 1
  const results = useMemo(() => analyses.map((a) => (a.status === 'done' ? a.result : null)), [analyses])
  const hasAiResult = results.some((r) => r !== null)

  // AI解析が終わっている動画の提案クリップ（解析はやり直さず、パラメータ変更時はここだけ再計算する）
  const segments = useMemo(
    () => results.map((r) => (r ? segmentMotion(r.samples, r.duration, params, 'idea') : null)),
    [results, params],
  )
  const aiClips = useMemo(
    () => segments.map((s) => (s ? clipsFromIntervals(s.clips) : [])),
    [segments],
  )
  /** 動画ごとのクリップ（手動編集があればそれを優先、なければAIの提案、どちらもなければ空） */
  const sourceClips = useMemo(
    () => sources.map((_, i) => manualClips.get(i) ?? aiClips[i]),
    [sources, manualClips, aiClips],
  )

  const updateSourceClips = (updates: ReadonlyMap<number, EditClip[]>) => {
    setManualClips((prev) => new Map([...prev, ...updates]))
  }

  // 動画ごとのコマの帯を裏で順に抽出する（AI解析とは独立してすぐ表示するため）
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      for (let i = 0; i < sources.length; i++) {
        if (controller.signal.aborted) return
        try {
          await extractFilmstrip(sources[i].url, {
            signal: controller.signal,
            shouldPause: () => scrubbingRef.current || playingRef.current || analyzingRef.current,
            onUpdate: (frames) => {
              if (controller.signal.aborted) return
              setFilmstrips((prev) => prev.map((f, j) => (j === i ? frames : f)))
            },
          })
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return
          console.warn('コマの帯を作れませんでした', e)
        }
      }
    })()
    return () => controller.abort()
  }, [sources])

  // 表示に使うコマの帯（裏抽出とAI結果のうち、枚数が多い方を使う）
  const effectiveFilmstrips = useMemo(
    () =>
      sources.map((_, i) => {
        const bg = filmstrips[i] ?? []
        const ai = results[i]?.filmstrip ?? []
        return ai.length > bg.length ? ai : bg
      }),
    [sources, filmstrips, results],
  )

  // タイムラインに出すもの（全体の時刻）
  const timeline = useMemo(() => {
    const samples: MotionSample[] = []
    const audioPeaks: AudioPeak[] = []
    const filmstrip: FilmstripFrame[] = []
    const excluded: Interval[] = []
    const pending: PendingRange[] = []
    sources.forEach((_, i) => {
      const offset = offsets[i]
      filmstrip.push(...shiftTimes(effectiveFilmstrips[i], offset))
      const audio = audioBySource.get(i)
      if (audio) audioPeaks.push(...shiftTimes(audio.filter((p) => p.time <= durations[i]), offset))
      const r = results[i]
      if (!r) {
        const a = analyses[i]
        if (a.status === 'running') {
          pending.push({ start: offset, end: offset + durations[i], label: 'AI検出中…' })
        } else if (a.status === 'error') {
          pending.push({ start: offset, end: offset + durations[i], label: 'AI検出できませんでした', title: a.message })
        }
        return
      }
      samples.push(...shiftTimes(r.samples, offset))
      excluded.push(...shiftIntervals(excludedIntervals(r.samples), offset))
    })
    return { samples, audioPeaks, filmstrip, excluded, pending }
  }, [sources, results, analyses, effectiveFilmstrips, audioBySource, offsets, durations])

  const freezes = useMemo(
    () => segments.flatMap((s, i) => shiftIntervals(s?.freezes ?? [], offsets[i])),
    [segments, offsets],
  )
  const frameAspect = sources[0]?.aspect ?? 1
  const clips = useMemo(
    () =>
      sourceClips.flatMap((list, i) =>
        shiftIntervals(list, offsets[i]).map((c) => ({ ...c, id: globalClipId(i, c.id) })),
      ),
    [sourceClips, offsets],
  )
  const keyframeTicks = useMemo(
    () => [...keyframes].flatMap(([i, times]) => (times ? times.map((t) => t + offsets[i]) : [])).sort((a, b) => a - b),
    [keyframes, offsets],
  )

  /** クリップ配列から書き出し対象のリストを作る */
  const buildChosen = (bySource: readonly EditClip[][]): NumberedClip[] =>
    bySource.flatMap((list, source) =>
      list.flatMap((c, i) => (c.keep ? [{ source, number: i + 1, clip: { start: c.start, end: c.end } }] : [])),
    )

  const chosen: NumberedClip[] = useMemo(() => buildChosen(sourceClips), [sourceClips])

  // トリムトグルON中の仮選択範囲（全体の時刻。選択を始めた動画の範囲に収める）
  const markingRange = useMemo<Interval | null>(() => {
    if (!marking) return null
    const offset = offsets[marking.source]
    const dur = durations[marking.source]
    const localNow = Math.max(0, Math.min(dur, currentTime - offset))
    return {
      start: offset + Math.min(marking.anchor, localNow),
      end: offset + Math.max(marking.anchor, localNow),
    }
  }, [marking, offsets, durations, currentTime])

  // ffmpeg.wasm は1つだけ使い回し、キーフレーム・音量波形の読み取りと書き出しを順番に実行する
  const files = useMemo(() => sources.map((s) => s.file), [sources])
  const exporter = useClipExporter(files)

  // 編集画面を開いたらすぐ、動画ごとにキーフレームと音量波形を裏で読む。読み終えたら ffmpeg.wasm を終了してメモリを空ける
  const nextKeyframeSource = sources.findIndex((_, i) => !keyframes.has(i))
  const nextAudioSource = nextKeyframeSource < 0 ? sources.findIndex((_, i) => !audioBySource.has(i)) : -1
  useEffect(() => {
    if (busy) return
    if (nextKeyframeSource >= 0) {
      const i = nextKeyframeSource
      const state = { cancelled: false }
      exporter
        .run((ex) => ex.keyframeTimes(i))
        .then((times) => !state.cancelled && setKeyframes((prev) => new Map(prev).set(i, times)))
        .catch((e) => {
          if (state.cancelled) return
          // 読めなくても編集・保存はできるので、吸着させないだけにする
          console.warn('キーフレームを読めませんでした', e)
          setKeyframes((prev) => new Map(prev).set(i, null))
        })
      return () => {
        state.cancelled = true
      }
    }
    if (nextAudioSource >= 0) {
      const i = nextAudioSource
      const state = { cancelled: false }
      exporter
        .run((ex) => ex.audioWaveform(i))
        .then((peaks) => !state.cancelled && setAudioBySource((prev) => new Map(prev).set(i, peaks)))
        .catch((e) => {
          if (state.cancelled) return
          console.warn('音量波形を読めませんでした', e)
          setAudioBySource((prev) => new Map(prev).set(i, []))
        })
      return () => {
        state.cancelled = true
      }
    }
    exporter.release()
  }, [exporter, nextKeyframeSource, nextAudioSource, busy])

  // 再生中は毎フレーム再生位置を読む（タイムラインを滑らかに流すため。timeupdate は間隔が粗い）。
  // クリップだけを再生しているときは、終わりで止める
  const playingClip = playingClipId === null ? null : (clips.find((c) => c.id === playingClipId) ?? null)
  const playingClipEnd = playingClip?.end ?? null
  const activeOffset = offsets[active] ?? 0
  useEffect(() => {
    if (!playing) return
    const el = videoRef.current
    if (!el) return
    const frame = { id: 0 }
    const tick = () => {
      const time = activeOffset + el.currentTime
      if (playingClipEnd !== null && time >= playingClipEnd) {
        queuedSeekRef.current = null
        el.pause()
        el.currentTime = playingClipEnd - activeOffset
        setCurrentTime(playingClipEnd)
        setPlayingClipId(null)
        return
      }
      setCurrentTime(time)
      frame.id = requestAnimationFrame(tick)
    }
    frame.id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame.id)
  }, [playing, playingClipEnd, activeOffset])

  /** トリムトグルで選択中の範囲をクリップとして確定し、確定後のクリップ配列を返す */
  const commitMarking = (overrideEndLocal?: number, select = true): EditClip[][] => {
    if (!marking) return sourceClips
    const s = marking.source
    const dur = durations[s]
    const endLocal = overrideEndLocal ?? Math.max(0, Math.min(dur, currentTime - offsets[s]))
    const limits = { duration: dur, minSec: TIMELINE.minClipSec, keyframes: keyframes.get(s) ?? null }
    const res = addClip(sourceClips[s], marking.anchor, endLocal, limits)
    setMarking(null)
    if (!res) return sourceClips
    const nextAll = sourceClips.map((list, i) => (i === s ? res.clips : list))
    updateSourceClips(new Map([[s, res.clips]]))
    if (select) setSelectedId(globalClipId(s, res.addedId))
    return nextAll
  }

  /** トリムトグルを切り替える（ONで選択開始、OFFで範囲をクリップ確定） */
  const toggleMarking = () => {
    if (marking) {
      commitMarking()
      return
    }
    setTool('select')
    setSelectedId(null)
    setPlayingClipId(null)
    const local = Math.max(0, Math.min(durations[active], currentTime - offsets[active]))
    setMarking({ source: active, anchor: local })
  }

  /** プレビューを index 本目の動画に切り替え、読み込めたら local へシークする（play なら続けて再生する） */
  const switchTo = (index: number, local: number, play: boolean) => {
    queuedSeekRef.current = null
    switchRef.current = { local, play }
    // 読み込み直す間に毎フレームの読み取りが新しい動画の先頭の時刻を書き込まないよう、先に止める
    videoRef.current?.pause()
    setActive(index)
  }

  /** fast ならキーフレーム優先の高速シーク（Safari の fastSeek）、そうでなければ正確な位置へシークする */
  const applySeek = (el: HTMLVideoElement, time: number, fast: boolean) => {
    if (fast && typeof el.fastSeek === 'function') el.fastSeek(time)
    else el.currentTime = time
  }

  /** 動画だけをシークする（再生位置の状態は変えない）。time は動画内の時刻 */
  const seekVideo = (time: number, fast = false) => {
    const el = videoRef.current
    if (!el) return
    pendingSeekRef.current = time
    if (el.played.length > 0 || !el.paused) {
      // 高速シーク中（なぞり中）はデコード進行中の上書きを避け、完了後に最新位置を適用する。
      // 確定シーク（fast === false）は古い高速シークを待たず即座に正確な位置へ合わせる
      if (fast && el.seeking) {
        queuedSeekRef.current = { time, fast: true }
        return
      }
      queuedSeekRef.current = null
      applySeek(el, time, fast)
      return
    }
    // iOS Safari は一度も再生していない動画だと、シークしても表示中のコマが更新されない。
    // 無音のまま一瞬再生して止め、描画できる状態にしてからシークする
    if (warmingUpRef.current) return
    const wasMuted = el.muted
    el.muted = true
    // この再生で play イベントが出ても再生中にしない（再生位置が 0 に戻って見えるため）
    warmingUpRef.current = true
    el.play()
      .then(() => el.pause())
      .catch(() => {
        // 再生できない環境でも、シークだけは試みる
      })
      .finally(() => {
        warmingUpRef.current = false
        el.muted = wasMuted
        queuedSeekRef.current = null
        applySeek(el, pendingSeekRef.current, false)
        // 準備の間に再生を頼まれていたら（なぞり終えたときなど）、ここで再生する
        if (playAfterWarmUpRef.current) {
          playAfterWarmUpRef.current = false
          void el.play().catch(() => {})
        }
      })
  }

  /** シーク完了時に保留中の最新シーク先を消化する */
  const onSeeked = () => {
    const queued = queuedSeekRef.current
    if (!queued) return
    queuedSeekRef.current = null
    const el = videoRef.current
    if (el) applySeek(el, queued.time, queued.fast)
  }

  /** 全体の時刻へシークする（別の動画なら切り替える） */
  const seek = (time: number, fast = false) => {
    setCurrentTime(time)
    const { index, local } = locate(time, offsets, durations)
    if (index !== active) switchTo(index, local, false)
    else seekVideo(local, fast)
  }

  // 動画を読み込めたら、切り替えたときに頼まれた位置へシークする（書き出し画面から戻ったときは再生位置に戻す）
  const onLoaded = () => {
    const el = videoRef.current
    if (!el) return
    queuedSeekRef.current = null
    const request = switchRef.current
    switchRef.current = null
    const local = request?.local ?? currentTime - activeOffset
    if (request?.play) {
      el.currentTime = local
      // 再生中に次の動画へ切り替えたときは続けて再生する（断られたら止まったままにする）
      void el.play().catch(() => {})
    } else if (local > 0) {
      seekVideo(local)
    }
  }

  // 動画の終わりまで再生したら、次の動画を続けて再生する
  const onEnded = () => {
    // クリップだけを再生していたら、クリップの終わり（＝動画の終わり）で止める
    if (playingClipId !== null) {
      setPlayingClipId(null)
      setCurrentTime(offsets[active] + durations[active])
      return
    }
    // トリムトグルON中に動画の終わりに達したら、そこまでを確定して次の動画の先頭から続ける
    if (marking && marking.source === active) {
      const continueNext = active < last
      commitMarking(durations[active], !continueNext)
      if (continueNext) {
        setSelectedId(null)
        setMarking({ source: active + 1, anchor: 0 })
      }
    }
    if (active >= last) return
    setCurrentTime(offsets[active + 1])
    switchTo(active + 1, 0, true)
  }

  const setPlayingIfReal = (next: boolean) => {
    if (!warmingUpRef.current) {
      playingRef.current = next
      setPlaying(next)
    }
  }

  const stop = () => {
    queuedSeekRef.current = null
    playingRef.current = false
    setPlaying(false)
    videoRef.current?.pause()
    setPlayingClipId(null)
  }

  /** タイムラインをなぞった：再生中ならいったん止めて高速シークし、なぞり終えたら正確な位置へ合わせて再生を続ける */
  const scrub = (time: number) => {
    scrubbingRef.current = true
    if (playing) {
      resumeAfterScrubRef.current = true
      stop()
    }
    seek(time, true)
  }
  const scrubEnd = () => {
    const wasScrubbing = scrubbingRef.current
    scrubbingRef.current = false
    const shouldResume = resumeAfterScrubRef.current
    resumeAfterScrubRef.current = false
    // 停止したまま終わるときは正確な位置へ最終シークする。再生を再開するときは再デコード待ちを省いてすぐ再生する
    if (wasScrubbing && !shouldResume && !switchRef.current) {
      seekVideo(pendingSeekRef.current, false)
    }
    if (!shouldResume) return
    // 別の動画へ切り替えて読み込み中なら、読み込めたら再生する
    if (switchRef.current) {
      switchRef.current.play = true
      return
    }
    // シークの準備の最中なら、終わってから再生する（準備の一時停止で止められないように）
    if (warmingUpRef.current) {
      playAfterWarmUpRef.current = true
      return
    }
    const queued = queuedSeekRef.current
    queuedSeekRef.current = null
    const el = videoRef.current
    if (!el) return
    // 素早いスクロールの末尾が保留されていたら、再生前に最新位置へ高速シークしてから再開する
    if (queued) applySeek(el, queued.time, true)
    void el.play().catch(() => {})
  }

  const togglePlay = () => {
    const el = videoRef.current
    if (!el) return
    scrubbingRef.current = false
    resumeAfterScrubRef.current = false
    queuedSeekRef.current = null
    if (!el.paused) {
      stop()
      return
    }
    setPlayingClipId(null)
    // 最後まで再生し終えていたら、先頭から再生し直す
    if ((active === last && el.ended) || currentTime >= total - PREVIEW.restartNearEndSec) {
      setCurrentTime(0)
      if (active !== 0) {
        switchTo(0, 0, true)
        return
      }
      el.currentTime = 0
    }
    void el.play().catch(() => {})
  }

  const playClip = (id: number) => {
    scrubbingRef.current = false
    resumeAfterScrubRef.current = false
    queuedSeekRef.current = null
    if (marking) commitMarking()
    const el = videoRef.current
    const clip = clips.find((c) => c.id === id)
    if (!el || !clip) return
    const { source } = splitClipId(id)
    setSelectedId(id)
    setCurrentTime(clip.start)
    setPlayingClipId(id)
    const local = clip.start - offsets[source]
    if (source !== active) {
      switchTo(source, local, true)
      return
    }
    el.currentTime = local
    void el.play().catch(() => {
      // 再生できなくても、シーク位置の表示は試みる
    })
  }

  // カットツール：タップした位置でクリップを2つに分ける（切る位置はキーフレームに吸着）
  // 分けられなかったら false を返す（帯を揺らして知らせる）
  const cutClip = (id: number, time: number): boolean => {
    const { source, localId } = splitClipId(id)
    // キーフレームをまだ読んでいない動画は、切る位置を吸着できず書き出しとずれるので分けない（読めなかった動画は吸着なしで分ける）
    if (!keyframes.has(source)) return false
    const limits = { duration: durations[source], minSec: TIMELINE.minClipSec, keyframes: keyframes.get(source) ?? null }
    const next = splitClip(sourceClips[source], localId, time - offsets[source], limits)
    if (!next) return false
    updateSourceClips(new Map([[source, next]]))
    return true
  }

  // キーボード：スペースで再生・停止、A で選択ツール、B でカットツール、M でトリム選択トグル
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    keyHandlerRef.current = (e) => {
      if (exportSnapshot || settingsOpen || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return
      if (e.key === ' ') {
        e.preventDefault()
        togglePlay()
      } else if (e.key === 'a' || e.key === 'A') setTool('select')
      else if (e.key === 'b' || e.key === 'B') {
        if (marking) commitMarking()
        setTool('blade')
      } else if (e.key === 'm' || e.key === 'M') {
        toggleMarking()
      }
    }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleKeep = (id: number) => {
    const { source, localId } = splitClipId(id)
    const list = sourceClips[source]
    updateSourceClips(new Map([[source, list.map((c) => (c.id === localId ? { ...c, keep: !c.keep } : c))]]))
  }

  const setAll = (keep: boolean) =>
    updateSourceClips(
      new Map(sourceClips.flatMap((list, i) => (list.length > 0 ? [[i, list.map((c) => ({ ...c, keep }))] as const] : []))),
    )

  // つまみのドラッグ。動かし始めたときのクリップを元に毎回計算する（縮め戻せば合体も元に戻る）
  const trimRef = useRef<{ source: number; snapshot: EditClip[]; localId: number; edge: ClipEdge; time: number } | null>(
    null,
  )
  const trimStart = (id: number, edge: ClipEdge) => {
    stop()
    scrubbingRef.current = true
    const { source, localId } = splitClipId(id)
    const clip = sourceClips[source]?.find((c) => c.id === localId)
    if (!clip) {
      scrubbingRef.current = false
      return
    }
    trimRef.current = { source, snapshot: sourceClips[source], localId, edge, time: edge === 'start' ? clip.start : clip.end }
  }
  const trim = (time: number) => {
    const t = trimRef.current
    if (!t) return
    const limits = { duration: durations[t.source], minSec: TIMELINE.minClipSec, keyframes: keyframes.get(t.source) ?? null }
    const next = trimClip(t.snapshot, t.localId, t.edge, time - offsets[t.source], limits)
    const moved = next.find((c) => c.id === t.localId)
    if (!moved) return
    updateSourceClips(new Map([[t.source, next]]))
    // 動かしている端のコマをプレビューに出す（タイムラインは動かさない）
    const edgeTime = t.edge === 'start' ? moved.start : moved.end
    if (edgeTime !== t.time) {
      t.time = edgeTime
      if (t.source === active) seekVideo(edgeTime, true)
      else switchTo(t.source, edgeTime, false)
    }
  }
  const trimEnd = () => {
    const t = trimRef.current
    trimRef.current = null
    scrubbingRef.current = false
    // 離したら、動かした端に再生位置を合わせ、正確な位置へ最終シークする
    if (t) {
      setCurrentTime(offsets[t.source] + t.time)
      if (t.source === active && !switchRef.current) seekVideo(t.time, false)
    }
  }

  // スライダーはAIの提案を作り直す。AI解析済みの動画に手動変更があれば確かめてから捨てる
  const changeParams = (next: SegmentParams) => {
    const same = (Object.keys(next) as (keyof SegmentParams)[]).every((k) => next[k] === params[k])
    if (same) return
    const hasManualOnAi = results.some((r, i) => r !== null && manualClips.has(i))
    if (hasManualOnAi && !window.confirm('手で調整した内容が消えます。AIの提案を作り直しますか？')) return
    setManualClips((prev) => {
      const cleaned = new Map(prev)
      results.forEach((r, i) => {
        if (r !== null) cleaned.delete(i)
      })
      return cleaned
    })
    setSelectedId(null)
    setMarking(null)
    onChangeParams(next)
  }

  /** AI解析が完了した動画の手動クリップ上書きを解除し、AIの提案を反映させる */
  const clearManualForAi = (index: number) => {
    setManualClips((prev) => {
      if (!prev.has(index)) return prev
      const next = new Map(prev)
      next.delete(index)
      return next
    })
  }

  const hasValidMarking = markingRange !== null && markingRange.end - markingRange.start >= TIMELINE.minClipSec

  // AI動き検出：いま表示している動画だけ検出する（中止・エラー時に手動クリップを消さないよう、完了時に置き換える）
  const runAiCurrent = () => {
    const hasExisting = sourceClips[active].length > 0 || (marking?.source === active && hasValidMarking)
    if (hasExisting && !window.confirm('この動画のクリップをAIの検出結果で置き換えますか？')) return
    setMarking(null)
    onRunAi([active], clearManualForAi)
  }

  // AI動き検出：選んだ全動画をまとめて裏で検出する（設定シートから）
  const runAiAll = () => {
    const hasAnyClips = sourceClips.some((list) => list.length > 0) || hasValidMarking
    if (hasAnyClips && !window.confirm('現在のクリップをAIの検出結果で置き換えますか？')) return
    setMarking(null)
    onRunAi(
      sources.map((_, i) => i),
      clearManualForAi,
    )
  }

  // CSV は再生位置にある動画のもの
  const activeResult = results[active]
  const exportCsv = () => {
    if (!activeResult) return
    downloadText(toCsv(activeResult.samples), `${baseName(sources[active].file.name)}_motion.csv`, 'text/csv')
  }

  const pendingAiCount = analyzing ? analyzing.total - analyzing.step : 0

  if (exportSnapshot) {
    return (
      <ExportScreen
        sources={sources}
        filmstrips={effectiveFilmstrips}
        chosen={exportSnapshot.chosen}
        pendingCount={exportSnapshot.pendingCount}
        exporter={exporter}
        cacheRef={exportCacheRef}
        busy={busy}
        onBusyChange={setBusy}
        onBack={() => setExportSnapshot(null)}
      />
    )
  }

  const chosenSec = chosen.reduce((s, c) => s + (c.clip.end - c.clip.start), 0)

  return (
    <section className="editor">
      <div className="editor-main">
        <Preview
          videoRef={videoRef}
          src={sources[active].url}
          currentTime={currentTime}
          duration={total}
          playing={playing}
          onTogglePlay={togglePlay}
          onPlayingChange={setPlayingIfReal}
          onLoaded={onLoaded}
          onSeeked={onSeeked}
          onEnded={onEnded}
        >
        <div className="bar overlay">
          <button type="button" className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="設定" title="設定">
            <Icon name="sliders" />
          </button>
          {analyzing ? (
            <button
              type="button"
              className="analyzing-pill"
              onClick={onCancelAi}
              title="タップでAI検出を中止する"
            >
              AI検出中 {analyzing.total > 1 ? `${analyzing.step + 1}/${analyzing.total}・` : ''}
              {Math.floor(analyzing.progress * 100)}% ×
            </button>
          ) : (
            <button
              type="button"
              className="text-button ai-button"
              onClick={runAiCurrent}
              title="いま表示している動画の動きをAIで自動検出する"
            >
              <Icon name="sparkle" />
              AI検出
            </button>
          )}
          <button
            type="button"
            className="text-button"
            onClick={() => {
              const latest = marking ? commitMarking() : sourceClips
              const latestChosen = buildChosen(latest)
              if (latestChosen.length === 0) return
              scrubbingRef.current = false
              resumeAfterScrubRef.current = false
              stop()
              setExportSnapshot({ chosen: latestChosen, pendingCount: pendingAiCount })
            }}
            disabled={chosen.length === 0 && !hasValidMarking}
            title={
              chosen.length > 0
                ? `残す${chosen.length}本を書き出す`
                : hasValidMarking
                  ? '選択中の範囲を書き出す'
                  : '残すクリップがありません'
            }
          >
            <Icon name="export" />
            書き出す
          </button>
        </div>

        <button
          type="button"
          className={`mark-button${marking ? ' active' : ''}`}
          onClick={toggleMarking}
          aria-pressed={marking !== null}
          title={
            marking
              ? '選択終了（M）：いま選択している範囲をクリップとして確定する'
              : '選択開始（M）：ONのあいだ再生・スクロールした範囲をクリップにする'
          }
        >
          {marking && markingRange ? (
            <>
              <span className="mark-dot" aria-hidden="true" />
              選択中 {formatDuration(markingRange.end - markingRange.start)}
            </>
          ) : (
            <>
              <Icon name="mark" />
              選択
            </>
          )}
        </button>

        <div className="tools" role="group" aria-label="道具">
          <button
            type="button"
            className={`icon-button${tool === 'select' ? ' active' : ''}`}
            onClick={() => setTool('select')}
            aria-pressed={tool === 'select'}
            aria-label="選択"
            title="選択（A）：帯のタップで再生、ダブルタップで残す／捨てる、両端のつまみで伸縮"
          >
            <Icon name="pointer" />
          </button>
          <button
            type="button"
            className={`icon-button${tool === 'blade' ? ' active' : ''}`}
            onClick={() => {
              if (marking) commitMarking()
              setTool('blade')
            }}
            aria-pressed={tool === 'blade'}
            aria-label="カット"
            title="カット（B）：帯をタップした位置で2つに分ける"
          >
            <Icon name="scissors" />
          </button>
        </div>
        </Preview>

        <aside className="side-panel" aria-label="クリップと操作パネル">
          <div className="side-head">
            <div className="side-summary">
              <strong>クリップ</strong>
              <span>
                {chosen.length}本・{formatDuration(chosenSec)}
              </span>
            </div>
            <div className="side-actions">
              <button type="button" className="chip small" onClick={() => setAll(true)} disabled={clips.length === 0}>
                全残す
              </button>
              <button type="button" className="chip small" onClick={() => setAll(false)} disabled={clips.length === 0}>
                全捨てる
              </button>
            </div>
          </div>

          <div className="side-list">
            {clips.length === 0 ? (
              <p className="side-empty">「選択」または「AI検出」でクリップを追加します</p>
            ) : (
              sourceClips.flatMap((list, source) =>
                list.map((localClip, localIndex) => {
                  const id = globalClipId(source, localClip.id)
                  const start = localClip.start + offsets[source]
                  const end = localClip.end + offsets[source]
                  const label = sources.length > 1 ? `${source + 1}-${localIndex + 1}` : String(localIndex + 1)
                  return (
                    <div key={id} className={`side-clip${localClip.keep ? ' keep' : ''}${id === selectedId ? ' selected' : ''}`}>
                      <button type="button" className="side-clip-jump" onClick={() => playClip(id)}>
                        <span className="side-clip-num">{label}</span>
                        <span className="side-clip-range">
                          {formatDuration(start)}〜{formatDuration(end)}
                        </span>
                        <span className="side-clip-len">{formatDuration(end - start)}</span>
                      </button>
                      <button
                        type="button"
                        className={`side-clip-keep${localClip.keep ? ' active' : ''}`}
                        onClick={() => toggleKeep(id)}
                        aria-pressed={localClip.keep}
                        title={localClip.keep ? '捨てるに切り替え' : '残すに切り替え'}
                      >
                        {localClip.keep ? '残す' : '捨てる'}
                      </button>
                    </div>
                  )
                }),
              )
            )}
          </div>

          <div className="side-footer">
            <div className="side-ai-row">
              <button type="button" className="chip small" disabled={analyzing !== null} onClick={runAiCurrent}>
                この動画をAI検出
              </button>
              {sources.length > 1 && (
                <button type="button" className="chip small" disabled={analyzing !== null} onClick={runAiAll}>
                  全動画をAI検出
                </button>
              )}
            </div>
            {hasAiResult && (
              <ParamSliders params={params} onChange={changeParams} onReset={() => changeParams(SEGMENT_DEFAULTS.idea)} />
            )}
            <div className="side-ai-row">
              <button type="button" className="chip small" onClick={onBack}>
                別の動画を選ぶ
              </button>
              <button type="button" className="chip small quiet" onClick={exportCsv} disabled={activeResult === null}>
                CSV
              </button>
            </div>
          </div>
        </aside>
      </div>

      <Timeline
        duration={total}
        samples={timeline.samples}
        audioPeaks={timeline.audioPeaks}
        filmstrip={timeline.filmstrip}
        frameAspect={frameAspect}
        clips={clips}
        markingRange={markingRange}
        freezes={freezes}
        excluded={timeline.excluded}
        pending={timeline.pending}
        boundaries={offsets.slice(1)}
        startThreshold={params.startThreshold}
        endThreshold={params.endThreshold}
        keyframes={keyframeTicks}
        currentTime={currentTime}
        selectedId={selectedId}
        onScrub={scrub}
        onTapClip={playClip}
        onDoubleTapClip={toggleKeep}
        onTapEmpty={() => {
          // 選んでいるクリップがあれば、まず選ぶのをやめるだけにする（つまみを消すつもりのタップで再生しない）
          if (selectedId !== null) setSelectedId(null)
          else togglePlay()
        }}
        onScrubEnd={scrubEnd}
        tool={tool}
        onCutClip={cutClip}
        onTrimStart={trimStart}
        onTrim={trim}
        onTrimEnd={trimEnd}
      />

      {settingsOpen && (
        <SettingsSheet
          params={params}
          onChangeParams={changeParams}
          onResetParams={() => changeParams(SEGMENT_DEFAULTS.idea)}
          onSetAll={setAll}
          onRunAiCurrent={runAiCurrent}
          onRunAiAll={runAiAll}
          hasAiResult={hasAiResult}
          multiSource={sources.length > 1}
          aiRunning={analyzing !== null}
          onExportCsv={exportCsv}
          canExportCsv={activeResult !== null}
          onBack={onBack}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </section>
  )
}
