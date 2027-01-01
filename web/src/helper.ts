// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Worker for single frames. Several of them run side by side.
import { VideoSample, type Rotation } from 'mediabunny';
import { Core } from './core';

export interface Task {
    frame: VideoFrame;
    rotation: Rotation;
    flip: boolean;
    width: number;              // of the upright picture
    height: number;
    corners: Float64Array | null;   // measure the edges here, or null to only reduce the picture
}
export type Answer = { result: Float32Array<ArrayBuffer> } | { error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let core: Promise<Core>;
let paper: OffscreenCanvasRenderingContext2D | null = null;

scope.onmessage = async (e: MessageEvent<WebAssembly.Module | Task>) => {
    if (e.data instanceof WebAssembly.Module) { core = Core.start(e.data); return; }
    const t = e.data;
    try {
        const c = await core;
        if (paper?.canvas.width !== t.width || paper.canvas.height !== t.height) {
            paper = new OffscreenCanvas(t.width, t.height).getContext('2d', { willReadFrequently: true, alpha: false });
        }
        if (!paper) throw new Error('There is not enough memory for this video.');
        const sample = new VideoSample(t.frame, { rotation: t.rotation, flip: t.flip });
        sample.draw(paper, 0, 0, t.width, t.height);
        sample.close();
        const { data } = paper.getImageData(0, 0, t.width, t.height);
        const result = t.corners ? c.measure(data, t.width, t.height, t.corners) : c.shrink(data, t.width, t.height);
        scope.postMessage({ result } satisfies Answer, [result.buffer]);
    } catch (error) {
        t.frame.close();
        scope.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies Answer);
    }
};
