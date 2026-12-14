// モノラル8bit PCMからタイムライン表示用の音量ピーク列を作る。UI・ブラウザAPIに依存しない

export interface AudioPeak {
  /** 時刻（秒） */
  time: number
  /** 正規化した音量（0〜1） */
  level: number
}

/** ほぼ無音の動画でノイズを最大値まで引き伸ばさないための下限（フルスケール比） */
const SILENCE_FLOOR = 0.02

/**
 * 符号付き8bit PCM（-128〜127）を fps ごとの区間ピークに集約し、0〜1 に正規化して返す。
 * 無音のみの入力はそのまま小さな値（ほぼ0）で返す
 */
export function buildAudioWaveform(pcm: Int8Array, sampleRate: number, fps: number): AudioPeak[] {
  if (pcm.length === 0 || sampleRate <= 0 || fps <= 0) return []
  const bucketSize = Math.max(1, Math.round(sampleRate / fps))
  const count = Math.ceil(pcm.length / bucketSize)
  const raw: number[] = new Array(count)
  let maxPeak = 0

  for (let i = 0; i < count; i++) {
    const start = i * bucketSize
    const end = Math.min(pcm.length, start + bucketSize)
    let peak = 0
    for (let j = start; j < end; j++) {
      const amp = Math.abs(pcm[j]) / 128
      if (amp > peak) peak = amp
    }
    raw[i] = peak
    if (peak > maxPeak) maxPeak = peak
  }

  const scale = maxPeak >= SILENCE_FLOOR ? 1 / maxPeak : 1
  return raw.map((v, i) => ({
    time: i / fps,
    level: Math.min(1, v * scale),
  }))
}
