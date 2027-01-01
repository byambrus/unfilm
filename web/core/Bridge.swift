// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// What JavaScript can call. One copy of the module follows the clip, the others help with single frames.
// src/core.ts is the other side of this file.
import WASILibc

/// Memory that JavaScript reads or writes. It stays in place until a larger piece is needed.
private struct Shared<T> {
    var p = UnsafeMutablePointer<T>.allocate(capacity: 1), capacity = 1
    mutating func room(_ n: Int) -> UnsafeMutablePointer<T> {
        if n > capacity { p.deallocate(); p = .allocate(capacity: n); capacity = n }
        return p
    }
    mutating func put(_ v: [T]) -> UnsafeMutablePointer<T> {
        let q = room(v.count)
        for i in v.indices { q[i] = v[i] }
        return q
    }
}

private var width = 0, height = 0          // of the video
private var pixels = Shared<UInt8>()       // one upright frame, RGBA
private var corners = Shared<Double>()     // four corners: x, y, x, y, ...
private var points = Shared<Float>()       // measured edges of one frame
private var numbers = Shared<Double>()     // results

private func quad(_ p: UnsafeMutablePointer<Double>) -> Quad { Quad(p: (0..<4).map { Pt(x: p[2 * $0], y: p[2 * $0 + 1]) }) }
private func flat(_ q: Quad) -> [Double] { q.p.flatMap { [$0.x, $0.y] } }

@_expose(wasm, "corners") @_cdecl("uf_corners")
func cornersForJS() -> UnsafeMutablePointer<Double> { corners.room(8) }

@_expose(wasm, "points") @_cdecl("uf_points")
func pointsForJS(_ count: Int32) -> UnsafeMutablePointer<Float> { points.room(Int(count)) }

// MARK: Single frames

@_expose(wasm, "pixels") @_cdecl("uf_pixels")
func pixelsForJS(_ w: Int32, _ h: Int32) -> UnsafeMutablePointer<UInt8> {
    width = Int(w); height = Int(h)
    return pixels.room(width * height * 4)
}

private var small: Gray?

/// The reduced grey picture of the frame. Its size is `smallWidth` x `smallHeight`.
@_expose(wasm, "shrink") @_cdecl("uf_shrink")
func shrink() -> UnsafeMutablePointer<Float> {
    for i in stride(from: 0, to: width * height * 4, by: 4) { swap(&pixels.p[i], &pixels.p[i + 2]) }   // RGBA to BGRA
    small = Gray.fromBGRA(pixels.p, width, height, width * 4)
    return small!.d
}
@_expose(wasm, "smallWidth") @_cdecl("uf_small_width")
func smallWidth(_ w: Int32, _ h: Int32) -> Int32 { Int32(Gray.analysisSize(Int(w), Int(h)).0) }
@_expose(wasm, "smallHeight") @_cdecl("uf_small_height")
func smallHeight(_ w: Int32, _ h: Int32) -> Int32 { Int32(Gray.analysisSize(Int(w), Int(h)).1) }

/// Measures the edges near `corners`. Returns how many numbers are in `points`.
/// Brightness weighs red and blue equally there, so RGBA is as good as BGRA.
@_expose(wasm, "measure") @_cdecl("uf_measure")
func measure() -> Int32 {
    let frame = Frame(p: UnsafePointer(pixels.p), w: width, h: height, stride: width * 4)
    let s = EdgeRefiner(guess: [quad(corners.p)], w: width, h: height).measure(frame, at: 0)
    var v: [Float] = [s.blur]
    func write(_ l: [SIMD3<Float>]) {
        v.append(Float(l.count))
        for q in l { v += [q.x, q.y, q.z] }
    }
    for i in 0..<4 {
        write(s.side[i])
        v.append(Float(s.other[i].count))
        for l in s.other[i] { write(l) }
    }
    _ = points.put(v)
    return Int32(v.count)
}

// MARK: The whole clip

private var tracker: ScreenTracker?, refiner: EdgeRefiner?, seed: Quad?, incoming: Gray?

/// With `seeded`, `corners` holds the corners in the first frame.
@_expose(wasm, "begin") @_cdecl("uf_begin")
func begin(_ w: Int32, _ h: Int32, _ seeded: Int32) {
    width = Int(w); height = Int(h)
    let (gw, gh) = Gray.analysisSize(width, height)
    seed = seeded == 0 ? nil : quad(corners.p)
    refiner = nil
    tracker = ScreenTracker(seed: seed?.scaled(Double(gw) / Double(width), Double(gh) / Double(height)), detect: detectScreen)
}
/// Where JavaScript puts the next reduced picture.
@_expose(wasm, "nextSmall") @_cdecl("uf_next_small")
func nextSmall() -> UnsafeMutablePointer<Float> {
    let (gw, gh) = Gray.analysisSize(width, height)
    incoming = Gray(w: gw, h: gh)
    return incoming!.d
}
@_expose(wasm, "follow") @_cdecl("uf_follow")
func follow() { if let g = incoming { tracker?.add(g); incoming = nil } }

/// The rough corners of every frame, or null if no screen was found.
@_expose(wasm, "endFollowing") @_cdecl("uf_end_following")
func endFollowing() -> UnsafeMutablePointer<Double>? {
    guard let t = tracker, let track = t.finish() else { return nil }
    let (gw, gh) = Gray.analysisSize(width, height)
    let guess = track.map { $0.scaled(Double(width) / Double(gw), Double(height) / Double(gh)) }
    refiner = EdgeRefiner(guess: guess, w: width, h: height)
    return numbers.put(guess.flatMap(flat))
}

/// Takes the edges of the next frame from `points`, in the format that `measure` writes.
@_expose(wasm, "addEdges") @_cdecl("uf_add_edges")
func addEdges() {
    var s = EdgeSet(), i = 1
    func count() -> Int { i += 1; return Int(points.p[i - 1]) }
    func read() -> [SIMD3<Float>] {
        (0..<count()).map { _ in
            i += 3
            return SIMD3(points.p[i - 3], points.p[i - 2], points.p[i - 1])
        }
    }
    s.blur = points.p[0]
    for k in 0..<4 {
        s.side[k] = read()
        s.other[k] = (0..<count()).map { _ in read() }
    }
    refiner?.add(s)
}

/// Width and height of the result, the four bends, trim, the share of frames in which the screen was followed.
/// Then for every frame: eight corner coordinates and the 3 x 3 matrix from the unit square to the frame.
@_expose(wasm, "solve") @_cdecl("uf_solve")
func solve() -> UnsafeMutablePointer<Double>? {
    guard let t = tracker, let e = refiner?.finish() else { return nil }
    let quads = seed.map { honour($0, e.quads, tol: max(1.5, 2.5 * Double(max(width, height)) / 1920)) } ?? e.quads
    let (w, h) = outputSize(quads, aspect: estimateAspect(quads, w: width, h: height, focal: e.model?.f))
    let unit = [Pt(x: 0, y: 0), Pt(x: 1, y: 0), Pt(x: 1, y: 1), Pt(x: 0, y: 1)]
    var v = [Double(w), Double(h)] + e.bend.e + [e.trim, Double(t.trackedFrames) / Double(max(1, t.frameCount))]
    for q in quads { v += flat(q) + (Homography.fit(unit, q.p)?.m ?? [0, 0, 0, 0, 0, 0, 0, 0, 1]) }
    tracker = nil; refiner = nil
    return numbers.put(v)
}
