// 編集画面の設定（下から出るシート）：すべて残す／捨てる、AI動き検出と調整、CSV、別の動画
import type { SegmentParams } from '../config'
import { Icon } from './icons'
import { ParamSliders } from './ParamSliders'

interface Props {
  params: SegmentParams
  onChangeParams: (params: SegmentParams) => void
  onResetParams: () => void
  onSetAll: (keep: boolean) => void
  onRunAiCurrent: () => void
  onRunAiAll: () => void
  hasAiResult: boolean
  multiSource: boolean
  aiRunning: boolean
  onExportCsv: () => void
  /** 再生位置にある動画のAI解析が終わっていれば true（CSV はその動画のもの） */
  canExportCsv: boolean
  onBack: () => void
  onClose: () => void
}

export function SettingsSheet({
  params,
  onChangeParams,
  onResetParams,
  onSetAll,
  onRunAiCurrent,
  onRunAiAll,
  hasAiResult,
  multiSource,
  aiRunning,
  onExportCsv,
  canExportCsv,
  onBack,
  onClose,
}: Props) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label="設定" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div className="sheet-row">
            <button type="button" className="chip" onClick={() => onSetAll(true)}>
              すべて残す
            </button>
            <button type="button" className="chip" onClick={() => onSetAll(false)}>
              すべて捨てる
            </button>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="閉じる" title="閉じる">
            <Icon name="close" />
          </button>
        </div>
        <div className="sheet-row">
          <button
            type="button"
            className="chip"
            disabled={aiRunning}
            onClick={() => {
              onClose()
              onRunAiCurrent()
            }}
            title="いま表示している動画の動きをAIで自動検出する"
          >
            この動画をAI検出
          </button>
          {multiSource && (
            <button
              type="button"
              className="chip"
              disabled={aiRunning}
              onClick={() => {
                onClose()
                onRunAiAll()
              }}
              title="選んだすべての動画の動きをAIで自動検出する"
            >
              全動画をAI検出
            </button>
          )}
        </div>
        {hasAiResult && <ParamSliders params={params} onChange={onChangeParams} onReset={onResetParams} />}
        <div className="sheet-row">
          <button type="button" className="chip" onClick={onBack}>
            別の動画を選ぶ
          </button>
          <button
            type="button"
            className="chip quiet"
            onClick={onExportCsv}
            disabled={!canExportCsv}
            title="再生位置にある動画の解析結果のCSV（デバッグ用）"
          >
            CSV
          </button>
        </div>
      </div>
    </div>
  )
}
