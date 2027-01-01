// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Plays the original video and shows every frame straightened, as in the result.
import type { Track } from './core';
import { Warp } from './warp';

export const margin = 0.05;   // share of the picture shown beyond each edge
const full = 1 + 2 * margin;

/** Number of the frame that is shown at `s` seconds. */
function frameAt(times: Float64Array, s: number): number {
    let lo = 0, hi = times.length - 1;
    while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (times[m] < s) lo = m + 1; else hi = m;
    }
    return lo > 0 && s - times[lo - 1] < times[lo] - s ? lo - 1 : lo;
}

export class Player {
    frame = 0;
    onchange = () => {};
    onerror = (_: string) => {};
    readonly canvas = document.createElement('canvas');
    private readonly video = document.createElement('video');
    private readonly warp: Warp;
    private readonly url: string;
    private seeking = false;
    private wanted: number | null = null;   // latest position asked for during a seek
    private closed = false;

    constructor(file: File, readonly track: Track, from: { frame: number; playing: boolean } | null) {
        const { width: w, height: h } = track, k = Math.min(1, 2048 / (Math.max(w, h) * full));
        this.canvas.width = Math.max(64, Math.round(w * full * k));
        this.canvas.height = Math.max(64, Math.round(h * full * k));
        this.warp = new Warp(this.canvas);
        // Some browsers refuse a MOV file because of its type, although they can play it.
        this.url = URL.createObjectURL(/webm|matroska/.test(file.type) ? file : file.slice(0, file.size, 'video/mp4'));
        const v = this.video;
        v.playsInline = true;
        v.preload = 'auto';
        v.src = this.url;
        v.onplay = v.onpause = () => this.onchange();
        v.onerror = () => { if (!this.closed) this.onerror('This browser cannot play this video.'); };
        v.onseeked = () => this.arrived();
        v.onloadedmetadata = () => void this.start(from);
        this.watch();
    }
    get playing() { return !this.video.paused && !this.video.ended; }
    get count() { return this.track.times.length; }
    get seconds() { return this.track.times[this.frame]; }

    private watch() {
        this.video.requestVideoFrameCallback((_, { mediaTime }) => {
            if (this.closed) return;
            const n = frameAt(this.track.times, mediaTime);
            this.warp.draw(this.video, this.track, n, margin);
            if (this.wanted === null && n !== this.frame) { this.frame = n; this.onchange(); }
            this.watch();
        });
    }
    /** Plays in any case, because Safari on iPhone has no picture before. */
    private async start(from: { frame: number; playing: boolean } | null) {
        const v = this.video, rest = from !== null && !from.playing;
        if (from) this.go(from.frame);
        v.muted = rest;
        await v.play().catch(error => {
            // long after the last click, some browsers only play without sound
            if (this.closed || error.name !== 'NotAllowedError') return;
            v.muted = true;
            return v.play().catch(() => {});
        });
        if (this.closed) return;
        if (rest) this.scrub(from.frame);
        this.onchange();
    }
    private pause() { this.video.pause(); this.video.muted = false; }
    toggle() {
        if (this.playing) { this.pause(); return; }
        if (this.frame >= this.count - 1) this.go(0);
        this.video.muted = false;
        this.video.play().catch(() => this.onchange());
    }
    step(n: number) { this.scrub((this.wanted ?? this.frame) + n); }
    scrub(n: number) { this.pause(); this.go(n); }

    private go(n: number) {
        this.frame = this.wanted = Math.min(Math.max(n, 0), this.count - 1);
        this.onchange();
        if (!this.seeking) this.seek();
    }
    private seek() {
        const n = this.wanted!, { times } = this.track;
        this.seeking = true;
        // a quarter into the frame, so that rounding cannot select the previous one
        const length = n + 1 < times.length ? times[n + 1] - times[n] : n > 0 ? times[n] - times[n - 1] : 0;
        this.video.currentTime = times[n] + length / 4;
        this.target = n;
    }
    private target = 0;
    private arrived() {
        if (!this.seeking) return;
        this.seeking = false;
        if (this.wanted === this.target) this.wanted = null; else if (this.wanted !== null) this.seek();
    }
    close() {
        this.closed = true;
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();
        URL.revokeObjectURL(this.url);
        this.warp.close();
        this.canvas.remove();
    }
}
