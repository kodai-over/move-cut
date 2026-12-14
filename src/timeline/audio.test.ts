import { describe, expect, it } from 'vitest'
import { buildAudioWaveform } from './audio'

describe('buildAudioWaveform', () => {
  it('空データや不正パラメータでは空配列を返す', () => {
    expect(buildAudioWaveform(new Int8Array(0), 4000, 10)).toEqual([])
    expect(buildAudioWaveform(new Int8Array([10, 20]), 0, 10)).toEqual([])
    expect(buildAudioWaveform(new Int8Array([10, 20]), 4000, 0)).toEqual([])
  })

  it('区間ごとの最大振幅を取り、全体最大で0〜1に正規化する', () => {
    // sampleRate=20, fps=10 -> 1区間=2サンプル
    const pcm = new Int8Array([0, 32, -64, 16, 0, 0])
    const peaks = buildAudioWaveform(pcm, 20, 10)
    expect(peaks).toHaveLength(3)
    expect(peaks[0].time).toBeCloseTo(0)
    expect(peaks[0].level).toBeCloseTo(0.5)
    expect(peaks[1].time).toBeCloseTo(0.1)
    expect(peaks[1].level).toBeCloseTo(1)
    expect(peaks[2].time).toBeCloseTo(0.2)
    expect(peaks[2].level).toBeCloseTo(0)
  })

  it('ほぼ無音の入力ではノイズを1に引き伸ばさない', () => {
    const pcm = new Int8Array([0, 1, -1, 0])
    const peaks = buildAudioWaveform(pcm, 20, 10)
    expect(peaks.every((p) => p.level < 0.02)).toBe(true)
  })
})
