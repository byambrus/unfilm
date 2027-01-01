// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

/// WebAssembly has one thread and no Dispatch. The web version divides the frames between workers instead.
enum DispatchQueue {
    static func concurrentPerform(iterations: Int, execute work: (Int) -> Void) {
        for i in 0..<iterations { work(i) }
    }
}
