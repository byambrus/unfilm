// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Runs in the browser of the test: films the simulated scene and compares a result with it.
import {
    ALL_FORMATS, AudioSample, AudioSampleSource, BlobSource, BufferTarget, getFirstEncodableAudioCodec, Input, Mp4OutputFormat, Output,
    Quality, VideoSample, VideoSampleSink, VideoSampleSource,
} from 'mediabunny';
import url from '../build/film.wasm?url';

const W = 1280, H = 720, count = 48, rate = 30;
interface Film { memory: WebAssembly.Memory; _initialize(): void; film(t: number): number; scene(u: number, v: number, t: number): number }

const ready = (async () => {
    const module = await WebAssembly.compileStreaming(fetch(url));
    // There are no files (error 8) and no environment variables. Swift needs random numbers for its hash tables.
    const system: Record<string, (...values: number[]) => number> = Object.fromEntries(WebAssembly.Module.imports(module).map(i => [i.name, () => 8]));
    system.environ_get = () => 0;
    system.environ_sizes_get = (count, size) => { new Uint32Array(film.memory.buffer, count, 1)[0] = new Uint32Array(film.memory.buffer, size, 1)[0] = 0; return 0; };
    system.random_get = (at, size) => { crypto.getRandomValues(new Uint8Array(film.memory.buffer, at, size)); return 0; };
    const film = (await WebAssembly.instantiate(module, { wasi_snapshot_preview1: system })).exports as unknown as Film;
    film._initialize();
    return film;
})();

let pictures: Promise<ImageBitmap[]> | null = null;
async function filmAll() {
    const film = await ready, all: ImageBitmap[] = [];
    for (let t = 0; t < count; t++) {
        const at = film.film(t);
        all.push(await createImageBitmap(new ImageData(new Uint8ClampedArray(film.memory.buffer, at, W * H * 4).slice(), W, H)));
    }
    return all;
}

/** A clip with a tone. `turned`: as a phone saves it that was held upright, with a note to turn it back. */
async function make(turned: boolean): Promise<Blob> {
    pictures ??= filmAll();
    const target = new BufferTarget(), output = new Output({ format: new Mp4OutputFormat(), target });
    const video = new VideoSampleSource({ codec: 'avc', quality: new Quality({ bitrate: 20e6 }) });
    const audio = new AudioSampleSource({ codec: (await getFirstEncodableAudioCodec(['aac', 'opus']))!, quality: new Quality({ bitrate: 128e3 }) });
    output.addVideoTrack(video, { rotation: turned ? 90 : 0 });
    output.addAudioTrack(audio);
    await output.start();
    const tone = Float32Array.from({ length: count / rate * 48000 }, (_, i) => 0.3 * Math.sin(i * 2 * Math.PI * 440 / 48000));
    const sound = new AudioSample({ data: tone, format: 'f32', numberOfChannels: 1, sampleRate: 48000, timestamp: 0 });
    await audio.add(sound);
    sound.close();
    audio.close();
    const paper = new OffscreenCanvas(turned ? H : W, turned ? W : H), g = paper.getContext('2d')!;
    if (turned) { g.translate(0, W); g.rotate(-Math.PI / 2); }
    for (const [t, p] of (await pictures).entries()) {
        g.drawImage(p, 0, 0);
        const sample = new VideoSample(paper, { timestamp: t / rate, duration: 1 / rate });
        await video.add(sample);
        sample.close();
    }
    await output.finalize();
    return new Blob([target.buffer!], { type: 'video/mp4' });
}

/** What the result looks like, and its average difference from the simulated screen (of 255). */
async function judge(blob: Blob) {
    const film = await ready, input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const video = (await input.getPrimaryVideoTrack())!, width = await video.getDisplayWidth(), height = await video.getDisplayHeight();
    const g = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    let frames = 0, off = 0, n = 0;
    for await (const sample of new VideoSampleSink(video).samples()) {
        sample.draw(g, 0, 0);
        sample.close();
        const { data } = g.getImageData(0, 0, width, height);
        for (let y = 6; y < height - 6; y += 11) for (let x = 6; x < width - 6; x += 11) {
            off += Math.abs(data[(y * width + x) * 4 + 1] - film.scene((x + 0.5) / width, (y + 0.5) / height, frames));
            n++;
        }
        frames++;
    }
    return { width, height, frames, off: off / n, seconds: await video.computeDuration(), sound: !!await input.getPrimaryAudioTrack(),
        codec: await video.getCodec(), transfer: (await video.getColorSpace()).transfer };
}

const encode = async (b: Blob) => {
    let text = '';
    for (const v of new Uint8Array(await b.arrayBuffer())) text += String.fromCharCode(v);
    return btoa(text);
};
Object.assign(window, {
    make: async (turned: boolean) => encode(await make(turned)),
    judge: (data: string) => judge(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))])),
});
