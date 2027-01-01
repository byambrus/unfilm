// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

#if os(WASI)
import WASILibc
#else
import Foundation   // for the tests
#endif

/// A straight edge. `n` points from the brighter to the darker side, `r` is the distance from the origin along `n`.
private struct EdgeLine {
    var n: Pt, r: Double, votes: Float
    var filled: [Int32] = []   // number of edge pixels up to each position along the line, in steps of 2 px
    var along: Pt { Pt(x: -n.y, y: n.x) }
    /// Share of the stretch a-b that shows an edge.
    func cover(_ a: Pt, _ b: Pt, _ reach: Double) -> Double {
        let s = (a.x * along.x + a.y * along.y + reach) / 2, t = (b.x * along.x + b.y * along.y + reach) / 2
        let lo = max(0, min(filled.count - 1, Int(min(s, t)))), hi = max(0, min(filled.count - 1, Int(max(s, t))))
        return Double(filled[hi] - filled[lo]) / max(1, abs(t - s))
    }
}

/// Four sided shapes made of long straight edges. The browser has no rectangle detector, so this one takes the place of the
/// one from Apple that the Mac app uses. Leaves out small shapes and narrow strips, such as a bright dock.
func rectangleCandidates(_ full: Gray) -> [Quad] {
    let g = full.half(), w = g.w, h = g.h, reach = hypot(Double(w), Double(h)), bins = 180, rows = Int(2 * reach / 1.5) + 2
    // edge pixels: strongest along their own gradient
    var gx = [Float](repeating: 0, count: w * h), gy = gx, mag = gx
    for y in 1..<(h - 1) { for x in 1..<(w - 1) {
        let p = g.d + y * w + x
        let a = p[1 - w] - p[-1 - w] + 2 * (p[1] - p[-1]) + p[1 + w] - p[w - 1]
        let b = p[w - 1] - p[-1 - w] + 2 * (p[w] - p[-w]) + p[w + 1] - p[1 - w]
        let i = y * w + x
        gx[i] = a; gy[i] = b; mag[i] = (a * a + b * b).squareRoot() / 4
    } }
    var edges: [(x: Double, y: Double, bin: Int, m: Float)] = []
    for y in 2..<(h - 2) { for x in 2..<(w - 2) {
        let i = y * w + x, m = mag[i]
        if m < 4 { continue }
        let flat = abs(gx[i]) > abs(gy[i]), d = flat ? 1 : w
        if m < mag[i - d] || m <= mag[i + d] { continue }
        // downhill, from bright to dark
        let angle = atan2(Double(-gy[i]), Double(-gx[i])) / (2 * .pi) * Double(bins)
        let den = mag[i - d] - 2 * m + mag[i + d], off = den < 0 ? Double(0.5 * (mag[i - d] - mag[i + d]) / den) : 0
        edges.append((Double(x) + (flat ? off : 0), Double(y) + (flat ? 0 : off), (Int(angle.rounded()) + 2 * bins) % bins, min(m, 20)))
    } }
    let turn = (0..<bins).map { Pt(x: cos(Double($0) * 2 * .pi / Double(bins)), y: sin(Double($0) * 2 * .pi / Double(bins))) }
    var votes = [Float](repeating: 0, count: bins * rows)
    for e in edges { for o in -3...3 {
        let k = (e.bin + o + bins) % bins
        votes[k * rows + Int((e.x * turn[k].x + e.y * turn[k].y + reach) / 1.5)] += e.m.squareRoot()
    } }
    // the strongest lines that face up, right, down and left
    var lines = [[EdgeLine]](repeating: [], count: 4)
    for side in 0..<4 {
        let middle = (side * bins / 4 + bins * 3 / 4) % bins
        var peaks: [(Float, Int, Int)] = []
        for o in (-bins / 8)...(bins / 8) {
            let k = (middle + o + bins) % bins
            for r in 1..<(rows - 1) {
                let v = votes[k * rows + r]
                if v > 40, v >= votes[k * rows + r - 1], v > votes[k * rows + r + 1] { peaks.append((v, k, r)) }
            }
        }
        peaks.sort { $0.0 > $1.0 }
        for (v, k, r) in peaks where lines[side].count < 9 {
            let n = turn[k], d = (Double(r) + 0.5) * 1.5 - reach
            // the same edge at a slightly different angle has nearly the same distance at the centre of the picture
            let c = Pt(x: Double(w) / 2, y: Double(h) / 2), at = d - n.x * c.x - n.y * c.y
            let twin = lines[side].contains { l in
                abs(l.r - l.n.x * c.x - l.n.y * c.y - at) < 4 && l.n.x * n.x + l.n.y * n.y > 0.985
            }
            if !twin { lines[side].append(EdgeLine(n: n, r: d, votes: v)) }
        }
        for i in lines[side].indices {
            var l = lines[side][i]
            // fit to its own pixels, because the vote grid is coarse
            for tol in [2.5, 1.5] {
                var s = 0.0, sa = 0.0, sr = 0.0, saa = 0.0, sar = 0.0
                for e in edges {
                    let q = Pt(x: e.x, y: e.y), r = q.x * l.n.x + q.y * l.n.y - l.r
                    guard abs(r) < tol, turn[e.bin].x * l.n.x + turn[e.bin].y * l.n.y > 0.97 else { continue }
                    let a = q.x * l.along.x + q.y * l.along.y, m = Double(e.m)
                    s += m; sa += m * a; sr += m * r; saa += m * a * a; sar += m * a * r
                }
                let den = s * saa - sa * sa
                guard den > 1e-6 else { break }
                let k = (s * sar - sa * sr) / den, c = (sr - k * sa) / s, z = hypot(1, k)
                l.n = (l.n - l.along * k) * (1 / z); l.r = (l.r + c) / z
            }
            var hit = [Int32](repeating: 0, count: Int(reach) + 2)
            for e in edges {
                guard abs(e.x * l.n.x + e.y * l.n.y - l.r) < 1.5, turn[e.bin].x * l.n.x + turn[e.bin].y * l.n.y > 0.97 else { continue }
                hit[min(hit.count - 1, max(0, Int((e.x * l.along.x + e.y * l.along.y + reach) / 2)))] = 1
            }
            var sum: Int32 = 0
            l.filled = hit.map { sum += $0; return sum }
            lines[side][i] = l
        }
    }
    func meet(_ a: EdgeLine, _ b: EdgeLine) -> Pt? {
        let den = cross(a.n, b.n)
        return abs(den) < 0.3 ? nil : Pt(x: (a.r * b.n.y - b.r * a.n.y) / den, y: (b.r * a.n.x - a.r * b.n.x) / den)
    }
    var found: [(Double, Quad)] = []
    let size = Double(w * h), room = 0.25 * reach
    for t in lines[0] { for r in lines[1] {
        guard let b = meet(t, r) else { continue }
        for d in lines[2] {
            guard let c = meet(r, d), c.y > b.y + 10 else { continue }
            for l in lines[3] {
                guard let e = meet(d, l), let a = meet(l, t) else { continue }
                let q = Quad(p: [a, b, c, e])
                guard q.isConvex, q.area > 0.06 * size, q.area < 1.5 * size,
                      q.p.allSatisfy({ $0.x > -room && $0.y > -room && $0.x < Double(w) + room && $0.y < Double(h) + room }) else { continue }
                let across = (dist(a, b) + dist(c, e)) / 2, down = (dist(b, c) + dist(e, a)) / 2
                guard min(across, down) > max(0.4 * max(across, down), 0.25 * Double(min(w, h))) else { continue }
                let s = [t.cover(a, b, reach), r.cover(b, c, reach), d.cover(c, e, reach), l.cover(e, a, reach)]
                found.append(((s.reduce(0, +) / 4 + s.min()!) * pow(q.area / size, 0.25), q))
            }
        }
    } }
    found.sort { $0.0 > $1.0 }
    var out: [Quad] = []
    for (_, q) in found where out.count < 12 && !out.contains(where: { $0.maxDistance(q) < 4 }) { out.append(q) }
    return out.map { $0.scaled(2, 2) }
}

/// How far the sides are from a right angle once the perspective is undone, as a cosine. Assumes a typical phone camera.
func skew(_ q: Quad, w: Int, h: Int) -> Double {
    let c = Pt(x: Double(w - 1) / 2, y: Double(h - 1) / 2), f = 0.83 * Double(max(w, h))
    let unit = [Pt(x: 0, y: 0), Pt(x: 1, y: 0), Pt(x: 1, y: 1), Pt(x: 0, y: 1)]
    guard let m = Homography.fit(unit, q.map { ($0 - c) * (1 / f) }.p)?.m else { return 1 }
    let a = SIMD3(m[0], m[3], m[6]), b = SIMD3(m[1], m[4], m[7])
    return abs((a * b).sum()) / ((a * a).sum() * (b * b).sum()).squareRoot()
}

/// Detection in one frame. A screen is a rectangle, so right angles count. The lit regions come first, because the straight
/// edges also include windows inside the screen, and those can score higher than a screen with a dark side.
func detectScreen(_ g: Gray) -> Found? {
    func likely(_ q: Quad) -> Double {
        let k = skew(q, w: g.w, h: g.h) / 0.05
        return exp(-k * k / 2)
    }
    let lit = brightCandidates(g), first = bestScreen(g, lit, likely: likely)
    if let f = first, skew(f.quad, w: g.w, h: g.h) < 0.02 { return f }
    return bestScreen(g, rectangleCandidates(g) + lit, likely: likely)
}
