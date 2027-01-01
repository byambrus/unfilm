// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Gives the browser test the simulated clip of ../../tests/Scene.swift.
private let picture = UnsafeMutablePointer<UInt8>.allocate(capacity: W * H * 4)

/// Frame `t`, `W` x `H` pixels, grey, so the order of the colours does not matter.
@_expose(wasm, "film") @_cdecl("uf_film")
func filmForJS(_ t: Int32) -> UnsafeMutablePointer<UInt8> { film(Int(t), picture); return picture }

/// Brightness of the screen itself at `u`, `v` (0 to 1).
@_expose(wasm, "scene") @_cdecl("uf_scene")
func sceneForJS(_ u: Double, _ v: Double, _ t: Int32) -> Double { scene(u, v, Int(t)) }
