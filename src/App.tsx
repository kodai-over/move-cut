// 画面遷移：動画選択 → 編集（待ち時間ゼロで即編集画面へ）。
// AIによる動き検出は編集画面からオンデマンドで実行し、裏で解析して終わったら区間を反映する
import { useEffect, useRef, useState } from 'react'
import { SEGMENT_DEFAULTS, type SegmentParams } from './config'
import { compareFileNames } from './timeline/sources'
import { analyzeVideo, type AnalysisResult } from './video/analyzeVideo'
import { UserFacingError } from './video/videoFile'
import { keepScreenAwake } from './ui/browser'
import { SelectScreen, type LoadedVideo } from './ui/SelectScreen'
import { EditScreen } from './ui/EditScreen'
import { UpdateBanner } from './ui/UpdateBanner'

export interface SelectedVideo {
  file: File
  url: string
}

/** 編集する動画（長さ・縦横比は選択時にメタデータから読む） */
export interface SourceVideo extends SelectedVideo {
  duration: number
  aspect: number
}

/** 動画ごとのAI解析の状態 */
export type SourceAnalysis =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; result: AnalysisResult }
  | { status: 'error'; message: string }

/** 裏でAI解析中の進み具合 */
export interface AnalyzingProgress {
  /** いま解析している動画の番号（0始まり） */
  index: number
  /** 現在の動画の進み具合（0〜1） */
  progress: number
  /** 今回の実行で何本目か（0始まり） */
  step: number
  /** 今回の実行で対象の動画本数 */
  total: number
}

type Screen = { screen: 'select'; error?: string } | { screen: 'edit' }

function App() {
  const [state, setState] = useState<Screen>({ screen: 'select' })
  const [videos, setVideos] = useState<SelectedVideo[]>([])
  /** 選んだばかりの動画を、読み込めしだい編集画面で開く */
  const [autoStart, setAutoStart] = useState(false)
  const [sources, setSources] = useState<SourceVideo[]>([])
  const [analyses, setAnalyses] = useState<SourceAnalysis[]>([])
  const [analyzing, setAnalyzing] = useState<AnalyzingProgress | null>(null)
  // AI区間検出のパラメータ。動画を選び直すたびに初期値に戻す
  const [params, setParams] = useState<SegmentParams>(SEGMENT_DEFAULTS.idea)
  const abortRef = useRef<AbortController | null>(null)

  // 選んだ動画の Object URL を差し替え時・終了時に解放する
  useEffect(() => {
    return () => videos.forEach((v) => URL.revokeObjectURL(v.url))
  }, [videos])

  // 画面を切り替えたら先頭から表示する（スクロール位置が前の画面のまま残らないように）
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [state.screen])

  const selectFiles = (files: File[]) => {
    abortRef.current?.abort()
    // 撮った順（ファイル名の連番）に並べる
    const sorted = [...files].sort((a, b) => compareFileNames(a.name, b.name))
    setVideos(sorted.map((file) => ({ file, url: URL.createObjectURL(file) })))
    setAutoStart(files.length > 0)
    setState({ screen: 'select' })
  }

  /** 動画を選んだらAI解析を待たずにすぐ編集画面を開く */
  const openEditor = (loaded: LoadedVideo[]) => {
    setAutoStart(false)
    abortRef.current?.abort()
    abortRef.current = null
    setAnalyzing(null)
    const list: SourceVideo[] = loaded.map(({ video, info }) => ({
      ...video,
      duration: info.duration,
      aspect: info.height > 0 ? info.width / info.height : 1,
    }))
    setSources(list)
    setAnalyses(list.map(() => ({ status: 'idle' })))
    setParams(SEGMENT_DEFAULTS.idea)
    setState({ screen: 'edit' })
  }

  /** 指定した動画のAI動き検出を裏で実行する */
  const runAiAnalysis = async (indices: number[], onSourceDone?: (index: number) => void) => {
    const targets = indices.filter((i) => i >= 0 && i < sources.length)
    if (targets.length === 0) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const release = await keepScreenAwake()
    try {
      for (let step = 0; step < targets.length; step++) {
        const i = targets[step]
        if (controller.signal.aborted) return
        setAnalyses((prev) => prev.map((a, j) => (j === i ? { status: 'running' } : a)))
        setAnalyzing({ index: i, progress: 0, step, total: targets.length })
        let next: SourceAnalysis
        try {
          const result = await analyzeVideo(sources[i].url, {
            signal: controller.signal,
            skipFilmstrip: true,
            onProgress: (progress) => {
              if (controller.signal.aborted || abortRef.current !== controller) return
              setAnalyzing({ index: i, progress, step, total: targets.length })
            },
          })
          next = { status: 'done', result }
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') {
            if (abortRef.current === controller) {
              setAnalyses((prev) => prev.map((a, j) => (j === i && a.status === 'running' ? { status: 'idle' } : a)))
            }
            return
          }
          console.error(e)
          const message = e instanceof UserFacingError ? e.message : '解析中に予期しないエラーが起きました。'
          next = { status: 'error', message }
        }
        if (controller.signal.aborted || abortRef.current !== controller) return
        setAnalyses((prev) => prev.map((a, j) => (j === i ? next : a)))
        if (next.status === 'done') onSourceDone?.(i)
      }
    } finally {
      release()
      if (abortRef.current === controller) {
        abortRef.current = null
        setAnalyzing(null)
      }
    }
  }

  const cancelAiAnalysis = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setAnalyzing(null)
    setAnalyses((prev) => prev.map((a) => (a.status === 'running' ? { status: 'idle' } : a)))
  }

  const backToSelect = () => {
    cancelAiAnalysis()
    setState({ screen: 'select' })
  }

  return (
    <main className={`app ${state.screen}`}>
      {state.screen === 'select' && <UpdateBanner canUpdate />}
      {state.screen === 'select' && (
        <SelectScreen
          videos={videos}
          error={state.error}
          autoStart={autoStart}
          onSelectFiles={selectFiles}
          onStart={openEditor}
          onDecline={() => setAutoStart(false)}
        />
      )}
      {state.screen === 'edit' && (
        <EditScreen
          sources={sources}
          analyses={analyses}
          analyzing={analyzing}
          params={params}
          onChangeParams={setParams}
          onRunAi={(indices, onSourceDone) => void runAiAnalysis(indices, onSourceDone)}
          onCancelAi={cancelAiAnalysis}
          onBack={backToSelect}
        />
      )}
    </main>
  )
}

export default App
