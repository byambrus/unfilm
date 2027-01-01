// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// The Swift code of the Mac app, compiled to WebAssembly. core/Bridge.swift is the other side of this file.
import url from '../build/core.wasm?url';

/** x, y, x, y, ... from top left, clockwise. Whole numbers are pixel centres. */
export type Corners = number[];

/** What following a clip yields. */
export interface Track {
    width: number;              // of the result
    height: number;
    bend: number[];             // outward bow of the four sides
    trim: number;
    followed: number;           // share of the frames in which the screen was seen
    times: Float64Array;        // start of every frame in seconds
    corners: Float64Array;      // 8 numbers per frame
    matrix: Float64Array;       // 9 numbers per frame: unit square to frame, row by row
}

interface Exports {
    memory: WebAssembly.Memory;
    _initialize(): void;
    corners(): number;
    points(count: number): number;
    pixels(w: number, h: number): number;
    shrink(): number;
    smallWidth(w: number, h: number): number;
    smallHeight(w: number, h: number): number;
    measure(): number;
    begin(w: number, h: number, seeded: number): void;
    nextSmall(): number;
    follow(): void;
    endFollowing(): number;
    addEdges(): void;
    solve(): number;
}

export const loadModule = () => WebAssembly.compileStreaming(fetch(url));

/** Swift expects an operating system. The code uses only random numbers and, if it stops with an error, a text output. */
function system(memory: () => WebAssembly.Memory): WebAssembly.ModuleImports {
    const noFile = 8;
    const noText = (count: number, size: number) => {
        const v = new DataView(memory().buffer);
        v.setUint32(count, 0, true);
        v.setUint32(size, 0, true);
        return 0;
    };
    return {
        args_get: () => 0, args_sizes_get: noText, environ_get: () => 0, environ_sizes_get: noText,
        random_get: (at: number, count: number) => {
            crypto.getRandomValues(new Uint8Array(memory().buffer, at, count));
            return 0;
        },
        fd_write: (_file: number, parts: number, count: number, written: number) => {
            const v = new DataView(memory().buffer);
            let text = '', size = 0;
            for (let i = 0; i < count; i++) {
                const at = v.getUint32(parts + 8 * i, true), length = v.getUint32(parts + 8 * i + 4, true);
                text += new TextDecoder().decode(new Uint8Array(memory().buffer, at, length));
                size += length;
            }
            if (text.trim()) console.error(text);
            v.setUint32(written, size, true);
            return 0;
        },
        proc_exit: (code: number) => { throw new Error(`The tracking code stopped (${code}).`); },
        fd_close: () => noFile, fd_fdstat_get: () => noFile, fd_prestat_get: () => noFile, fd_prestat_dir_name: () => noFile,
        fd_read: () => noFile, fd_seek: () => noFile, path_open: () => noFile,
    };
}

export class Core {
    private constructor(private readonly x: Exports) {}

    static async start(module: WebAssembly.Module): Promise<Core> {
        let x: Exports;
        const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: system(() => x.memory) });
        x = instance.exports as unknown as Exports;
        x._initialize();
        return new Core(x);
    }

    // The memory can move whenever Swift allocates, so views are made right before use.
    private floats(at: number, count: number) { return new Float32Array(this.x.memory.buffer, at, count); }
    private doubles(at: number, count: number) { return new Float64Array(this.x.memory.buffer, at, count); }
    private setCorners(c: ArrayLike<number>) { const at = this.x.corners(); this.doubles(at, 8).set(c); }

    /** The reduced grey picture of an RGBA frame. */
    shrink(rgba: Uint8ClampedArray, w: number, h: number): Float32Array<ArrayBuffer> {
        this.setPixels(rgba, w, h);
        const at = this.x.shrink();
        return this.floats(at, this.x.smallWidth(w, h) * this.x.smallHeight(w, h)).slice();
    }
    /** The edges of an RGBA frame near `corners`. */
    measure(rgba: Uint8ClampedArray, w: number, h: number, corners: ArrayLike<number>): Float32Array<ArrayBuffer> {
        this.setPixels(rgba, w, h);
        this.setCorners(corners);
        const count = this.x.measure();
        return this.floats(this.x.points(count), count).slice();
    }
    private setPixels(rgba: Uint8ClampedArray, w: number, h: number) {
        const at = this.x.pixels(w, h);
        new Uint8Array(this.x.memory.buffer, at, rgba.length).set(rgba);
    }

    begin(w: number, h: number, seed: Corners | null) {
        if (seed) this.setCorners(seed);
        this.x.begin(w, h, seed ? 1 : 0);
    }
    follow(small: Float32Array) {
        const at = this.x.nextSmall();
        this.floats(at, small.length).set(small);
        this.x.follow();
    }
    /** The rough corners of all frames, 8 numbers each, or null if no screen was found. */
    endFollowing(frames: number): Float64Array | null {
        const at = this.x.endFollowing();
        return at ? this.doubles(at, 8 * frames).slice() : null;
    }
    addEdges(edges: Float32Array) {
        const at = this.x.points(edges.length);
        this.floats(at, edges.length).set(edges);
        this.x.addEdges();
    }
    solve(times: Float64Array): Track | null {
        const at = this.x.solve(), n = times.length;
        if (!at) return null;
        const v = this.doubles(at, 8 + 17 * n);
        const corners = new Float64Array(8 * n), matrix = new Float64Array(9 * n);
        for (let i = 0; i < n; i++) {
            corners.set(v.subarray(8 + 17 * i, 16 + 17 * i), 8 * i);
            matrix.set(v.subarray(16 + 17 * i, 25 + 17 * i), 9 * i);
        }
        return { width: v[0], height: v[1], bend: [...v.subarray(2, 6)], trim: v[6], followed: v[7], times, corners, matrix };
    }
}
