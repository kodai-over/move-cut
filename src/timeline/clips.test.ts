import { describe, expect, it } from 'vitest'
import { addClip, clipsFromIntervals, mergeOverlaps, splitClip, trimClip, type EditClip } from './clips'

const limits = { duration: 60, minSec: 0.5, keyframes: null }
const clip = (id: number, start: number, end: number, keep = true): EditClip => ({ id, start, end, keep })

describe('clipsFromIntervals', () => {
  it('番号を振って、すべて「残す」にする', () => {
    expect(clipsFromIntervals([{ start: 1, end: 2 }, { start: 5, end: 8 }])).toEqual([clip(0, 1, 2), clip(1, 5, 8)])
  })
})

describe('mergeOverlaps', () => {
  it('重なったクリップを1つにまとめ、どちらかが残すなら残す', () => {
    expect(mergeOverlaps([clip(0, 0, 5, false), clip(1, 4, 9, true)])).toEqual([clip(0, 0, 9, true)])
  })

  it('接しているだけのクリップはまとめない', () => {
    expect(mergeOverlaps([clip(0, 0, 5), clip(1, 5, 9)])).toHaveLength(2)
  })

  it('指定したクリップの番号を残す', () => {
    expect(mergeOverlaps([clip(0, 0, 5), clip(1, 4, 9)], 1)[0].id).toBe(1)
  })

  it('開始順に並べ直す', () => {
    expect(mergeOverlaps([clip(1, 10, 12), clip(0, 1, 2)]).map((c) => c.id)).toEqual([0, 1])
  })
})

describe('trimClip', () => {
  const clips = [clip(0, 2, 5), clip(1, 10, 14), clip(2, 20, 25)]

  it('終わりを伸ばす・縮める', () => {
    expect(trimClip(clips, 1, 'end', 16, limits)[1]).toEqual(clip(1, 10, 16))
    expect(trimClip(clips, 1, 'end', 12, limits)[1]).toEqual(clip(1, 10, 12))
  })

  it('最短の長さより短くしない', () => {
    expect(trimClip(clips, 1, 'end', 3, limits)[1]).toEqual(clip(1, 10, 10.5))
    expect(trimClip(clips, 1, 'start', 20, limits)[1]).toEqual(clip(1, 13.5, 14))
  })

  it('動画の範囲に収める', () => {
    expect(trimClip(clips, 2, 'end', 99, limits)[2].end).toBe(60)
    expect(trimClip(clips, 0, 'start', -3, limits)[0].start).toBe(0)
  })

  it('伸ばして他のクリップと重なったら合体する', () => {
    const result = trimClip(clips, 1, 'end', 21, limits)
    expect(result).toEqual([clip(0, 2, 5), clip(1, 10, 25)])
  })

  it('開始を伸ばして前のクリップと重なったら合体し、動かしたクリップの番号を残す', () => {
    const result = trimClip(clips, 1, 'start', 4, limits)
    expect(result).toEqual([clip(1, 2, 14), clip(2, 20, 25)])
  })

  it('開始位置を最も近いキーフレームに吸着させる', () => {
    const kf = { ...limits, keyframes: [0, 9, 11, 13] }
    expect(trimClip(clips, 1, 'start', 10.8, kf)[1].start).toBe(11)
    expect(trimClip(clips, 1, 'start', 9.4, kf)[1].start).toBe(9)
  })

  it('吸着すると短すぎるときは手前のキーフレームにする', () => {
    const kf = { ...limits, keyframes: [0, 9, 13, 14] }
    expect(trimClip(clips, 1, 'start', 13.9, kf)[1].start).toBe(13)
  })

  it('対象がなければそのまま返す', () => {
    expect(trimClip(clips, 9, 'end', 30, limits)).toEqual(clips)
  })
})

describe('splitClip', () => {
  const clips = [clip(0, 2, 5), clip(1, 10, 14, false), clip(2, 20, 25)]

  it('指定した時刻で2つに分け、後ろに新しい番号を付けて残す／捨てるを引き継ぐ', () => {
    expect(splitClip(clips, 1, 12, limits)).toEqual([clip(0, 2, 5), clip(1, 10, 12, false), clip(3, 12, 14, false), clip(2, 20, 25)])
  })

  it('切る位置を最も近いキーフレームに吸着させる', () => {
    const kf = { ...limits, keyframes: [0, 11, 13] }
    expect(splitClip(clips, 1, 11.4, kf)?.[1]).toEqual(clip(1, 10, 11, false))
  })

  it('どちらかが最短の長さに満たなければ分けない', () => {
    expect(splitClip(clips, 1, 10.2, limits)).toBeNull()
    expect(splitClip(clips, 1, 13.8, limits)).toBeNull()
  })

  it('対象がなければ分けない', () => {
    expect(splitClip(clips, 9, 12, limits)).toBeNull()
  })
})

describe('addClip', () => {
  it('空の配列に新しい「残す」クリップを追加する', () => {
    const res = addClip([], 10, 15, limits)
    expect(res).toEqual({ clips: [clip(0, 10, 15, true)], addedId: 0 })
  })

  it('逆方向（後ろから前）に動かした範囲も正しく正規化して追加する', () => {
    const res = addClip([], 20, 12, limits)
    expect(res).toEqual({ clips: [clip(0, 12, 20, true)], addedId: 0 })
  })

  it('最短の長さに満たない場合は null を返す', () => {
    expect(addClip([], 10, 10.3, limits)).toBeNull()
  })

  it('開始位置をキーフレームに吸着し、重なる既存クリップと合体する', () => {
    const kf = { ...limits, keyframes: [0, 5, 10, 15] }
    const res = addClip([clip(0, 2, 6, false)], 5.3, 12, kf)
    expect(res).toEqual({ clips: [clip(1, 2, 12, true)], addedId: 1 })
  })
})
