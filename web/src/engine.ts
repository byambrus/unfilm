// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Worker that reads, follows and saves a video. Nothing here sends data anywhere.
import {
    BlobSource, BufferTarget, Conversion, ConversionCanceledError, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec,
    Input, type InputVideoTrack, MATROSKA, MP4, Mp4OutputFormat, Output, QTFF, Quality, StreamTarget, type Target,
    VideoSample, VideoSampleSink, VideoSampleSource, WEBM,
} from 'mediabunny';
import { Core, type Corners, loadModule, type Track } from './core';
import type { Answer, Task } from './helper';
import { Warp } from './warp';

export type Ask =
    | { type: 'open'; file: File }
    | { type: 'follow'; seed: Corners | null }
    | { type: 'save'; track: Track }
    | { type: 'cancel' };
export type Tell =
    | { type: 'progress'; text: string; value: number }
    | { type: 'first'; picture: ImageBitmap }
    | { type: 'opened' }
    | { type: 'followed'; track: Track | null }
    | { type: 'saved'; file: Blob; silent: boolean }   // silent: the sound of the original could not be kept
    | { type: 'cancelled' }
    | { type: 'failed'; text: string }
    | { type: 'broken' };   // a part of this worker could not be loaded

const scope = self as unknown as DedicatedWorkerGlobalScope;
const tell = (t: Tell, move: Transferable[] = []) => scope.postMessage(t, move);
class Cancelled extends Error {}

const module = loadModule();
const core = module.then(Core.start);
core.catch(() => {});   // reported when a video is opened

let clip: Clip | null = null;
let cancelled = false;
let stop = () => {};

scope.onmessage = async (e: MessageEvent<Ask>) => {
    const ask = e.data;
    if (ask.type === 'cancel') { cancelled = true; stop(); return; }
    cancelled = false;
    try {
        if (ask.type === 'open') {
            clip = null;
            clip = await Clip.open(ask.file);
            tell({ type: 'opened' });
        } else if (ask.type === 'follow') {
            tell({ type: 'followed', track: await follow(clip!, ask.seed) });
        } else {
            tell({ type: 'saved', ...await save(clip!, ask.track) });
        }
    } catch (error) {
        if (cancelled || error instanceof Cancelled || error instanceof ConversionCanceledError) tell({ type: 'cancelled' });
        else tell({ type: 'failed', text: error instanceof Error && error.message ? error.message : String(error) });
    }
};

// MARK: Reading

class Clip {
    private constructor(readonly input: Input, readonly video: InputVideoTrack, readonly width: number, readonly height: number,
        readonly length: number, readonly rate: number) {}

    static async open(file: File): Promise<Clip> {
        const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });
        if (!await input.canRead()) throw new Error('This file cannot be read. Choose an MP4, MOV, WebM or MKV video.');
        const video = await input.getPrimaryVideoTrack();
        if (!video) throw new Error('This file has no video track.');
        if (!await video.canDecode()) {
            const codec = await video.getCodec() === 'hevc' ? 'HEVC, the usual format of iPhone videos' : 'the format of this video';
            throw new Error(`This browser cannot read ${codec}. Try Chrome, Edge or Safari on another device.`);
        }
        const { averagePacketRate } = await video.computePacketStats(200);
        return new Clip(input, video, await video.getDisplayWidth(), await video.getDisplayHeight(),
            await video.computeDuration(), averagePacketRate);
    }

    /** Every frame, at most 60 per second. The caller closes the samples. */
    async *frames(): AsyncGenerator<{ sample: VideoSample; time: number; n: number }> {
        let n = 0, slot = -1;
        for await (const sample of new VideoSampleSink(this.video).samples(0)) {
            const time = Math.max(0, sample.timestamp), s = Math.floor(time * 60 + 0.01);
            if (this.rate > 65 && s === slot) { sample.close(); continue; }
            slot = s;
            yield { sample, time, n: n++ };
        }
    }
}

/** Hands out frames to workers. */
class Helpers {
    private readonly idle: Worker[] = [];
    private readonly waiting: ((w: Worker) => void)[] = [];
    readonly count = Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));

    constructor(module: Promise<WebAssembly.Module>) {
        for (let i = 0; i < this.count; i++) {
            const w = new Worker(new URL('./helper.ts', import.meta.url), { type: 'module' });
            w.onerror = () => tell({ type: 'broken' });
            module.then(m => w.postMessage(m), () => {});
            this.idle.push(w);
        }
    }
    async run(sample: VideoSample, width: number, height: number, corners: Float64Array | null): Promise<Float32Array> {
        const frame = sample.toVideoFrame(), { rotation, flip } = sample;
        sample.close();
        const w = this.idle.pop() ?? await new Promise<Worker>(use => this.waiting.push(use));
        const answer = await new Promise<Answer>(done => {
            w.onmessage = (e: MessageEvent<Answer>) => done(e.data);
            w.postMessage({ frame, rotation, flip, width, height, corners } satisfies Task, [frame]);
        });
        const next = this.waiting.shift();
        if (next) next(w); else this.idle.push(w);
        if ('error' in answer) throw new Error(answer.error);
        return answer.result;
    }
}
// Started with the page, so that a video can also be opened without a connection
const helpers = new Helpers(module);

/** Lets the helpers work on all frames and uses their results in the order of the frames. */
async function everyFrame(c: Clip, before: (s: VideoSample, n: number, time: number) => Float64Array | null | Promise<null>,
    use: (result: Float32Array) => void, progress: (share: number) => void) {
    const queue: Promise<Float32Array>[] = [];
    for await (const { sample, n, time } of c.frames()) {
        if (cancelled) { sample.close(); throw new Cancelled(); }
        const work = helpers.run(sample, c.width, c.height, await before(sample, n, time));
        work.catch(() => {});   // awaited below, unless an earlier frame fails first
        queue.push(work);
        if (queue.length > helpers.count) use(await queue.shift()!);
        progress(Math.min(1, time / c.length));
    }
    for (const work of queue) use(await work);
}

function reporter() {
    let last = -1;
    return (text: string, value: number) => {
        if (Math.abs(value - last) < 0.005) return;
        last = value;
        tell({ type: 'progress', text, value });
    };
}

// MARK: Following

/** Follows the screen at reduced size, then measures at full size. `seed`: corners in the first frame. */
async function follow(c: Clip, seed: Corners | null): Promise<Track | null> {
    const swift = await core, report = reporter(), times: number[] = [];
    swift.begin(c.width, c.height, seed);
    await everyFrame(c, async (sample, n, time) => {
        times.push(time);
        if (n === 0) {
            const paper = new OffscreenCanvas(c.width, c.height);
            sample.draw(paper.getContext('2d', { alpha: false })!, 0, 0, c.width, c.height);
            const picture = paper.transferToImageBitmap();
            tell({ type: 'first', picture }, [picture]);
        }
        return null;
    }, small => swift.follow(small), v => report('Following the screen', 0.75 * v));
    if (!times.length) throw new Error('The video has no frames.');
    const rough = swift.endFollowing(times.length);
    if (!rough) return null;
    await everyFrame(c, (_, n) => rough.slice(8 * n, 8 * n + 8), edges => swift.addEdges(edges),
        v => report('Measuring the edges', 0.75 + 0.24 * v));
    if (cancelled) throw new Cancelled();
    return swift.solve(Float64Array.from(times));
}

// MARK: Saving

/** Writes to the private storage of the browser, so that long videos do not fill the memory. */
async function storage(): Promise<{ target: Target; result: () => Promise<Blob>; discard: () => Promise<void> }> {
    try {
        const folder = await navigator.storage.getDirectory(), name = `unfilm-${crypto.randomUUID()}.mp4`;
        await removeLeftovers(folder);
        void navigator.locks.request(name, () => new Promise(() => {}));   // until this page is closed
        const handle = await folder.getFileHandle(name, { create: true }), file = await handle.createSyncAccessHandle();
        const target = new StreamTarget(new WritableStream({
            write: ({ data, position }) => {
                if (file.write(data, { at: position }) < data.length) throw new Error('There is not enough free space for the video.');
            },
            close: () => { file.flush(); file.close(); },
            abort: () => file.close(),
        }), { chunked: true });
        return { target, result: () => handle.getFile(), discard: () => folder.removeEntry(name).catch(() => {}) };
    } catch {   // for example in a private window
        const target = new BufferTarget();
        return { target, result: async () => new Blob([target.buffer!], { type: 'video/mp4' }), discard: async () => {} };
    }
}
/** Results of pages that are closed. */
async function removeLeftovers(folder: FileSystemDirectoryHandle) {
    const open = new Set((await navigator.locks.query()).held?.map(l => l.name));
    for await (const name of folder.keys()) {
        if (name.startsWith('unfilm-') && !open.has(name)) await folder.removeEntry(name).catch(() => {});
    }
}

async function save(c: Clip, track: Track): Promise<{ file: Blob; silent: boolean }> {
    const { width, height } = track, report = reporter(), text = 'Creating the video';
    const quality = new Quality({ bitrate: Math.max(4e6, Math.round(width * height * Math.min(60, c.rate) * 0.15)) });
    const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'av1', 'vp9'], { width, height, quality });
    if (!codec) throw new Error('This browser cannot create videos of this size. Try Chrome, Edge or Safari.');
    const warp = new Warp(new OffscreenCanvas(width, height));
    if (Math.max(c.width, c.height) > warp.largest) throw new Error('This video is too large for the graphics card.');
    const upright = new OffscreenCanvas(c.width, c.height), paper = upright.getContext('2d', { alpha: false })!;
    const place = await storage(), output = new Output({ format: new Mp4OutputFormat(), target: place.target });
    try {
        const picture = new VideoSampleSource({
            codec, quality,
            onEncodedPacket: (_, meta) => {
                // The values are those of the original, which is BT.709. Canvas pictures are labelled sRGB, and some players
                // would show them darker.
                const config = meta?.decoderConfig;
                if (config?.colorSpace) config.colorSpace = { ...config.colorSpace, transfer: 'bt709' };
            },
        });
        output.addVideoTrack(picture);
        const sound = await c.input.getPrimaryAudioTrack();
        const start = Math.max(0, Math.min(track.times[0], await sound?.getFirstTimestamp() ?? Infinity));
        // AAC is copied as it is
        const other = !sound || await sound.getCodec() === 'aac' ? null : await getFirstEncodableAudioCodec(['aac', 'opus']);
        const copy = sound && await Conversion.init({
            input: c.input, output, composable: true, showWarnings: false, trim: { start },
            video: { discard: true },
            audio: s => s.id !== sound.id ? { discard: true } : other ? { codec: other } : {},
        });
        stop = () => void copy?.cancel();
        await output.start();
        await Promise.all([copy?.execute(), (async () => {
            for await (const { sample, time, n } of c.frames()) {
                if (cancelled) { sample.close(); throw new Cancelled(); }
                const { duration } = sample;
                sample.draw(paper, 0, 0, c.width, c.height);
                sample.close();
                warp.draw(upright, track, n);
                const straight = new VideoSample(warp.canvas, { timestamp: time - start, duration });
                await picture.add(straight);
                straight.close();
                report(text, Math.min(0.99, time / c.length));
            }
            picture.close();
        })()]);
        if (cancelled) throw new Cancelled();
        await output.finalize();
        return { file: await place.result(), silent: !!sound && !copy!.utilizedTracks.length };
    } catch (error) {
        stop();
        await output.cancel().catch(() => {});
        await place.discard();
        throw error;
    } finally {
        stop = () => {};
        warp.close();
    }
}
