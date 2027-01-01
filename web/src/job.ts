// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// State of the page and what each button does. Follows Job.swift of the Mac app.
import type { Corners, Track } from './core';
import type { Ask, Tell } from './engine';
import { Player } from './player';

export type State =
    | { name: 'idle' }
    | { name: 'working'; text: string; value: number }
    | { name: 'corners' }
    | { name: 'review'; player: Player }
    | { name: 'done'; file: File; url: string; silent: boolean }
    | { name: 'failed'; text: string };
export interface Question { title: string; text: string; answers: { label: string; run?: () => void }[] }

const same = (a: Corners, b: Corners) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The corners as top left, top right, bottom right, bottom left. */
function ordered(c: Corners): Corners {
    const p = [0, 1, 2, 3].map(i => ({ x: c[2 * i], y: c[2 * i + 1] }));
    const x = p.reduce((s, q) => s + q.x, 0) / 4, y = p.reduce((s, q) => s + q.y, 0) / 4;
    p.sort((a, b) => Math.atan2(a.y - y, a.x - x) - Math.atan2(b.y - y, b.x - x));
    let k = 0;
    for (let i = 1; i < 4; i++) if (p[i].x + p[i].y < p[k].x + p[k].y) k = i;
    return [0, 1, 2, 3].flatMap(i => { const q = p[(k + i) % 4]; return [q.x, q.y]; });
}
function isConvex(c: Corners): boolean {
    const at = (i: number) => ({ x: c[2 * (i % 4)], y: c[2 * (i % 4) + 1] });
    return [0, 1, 2, 3].every(i => {
        const a = at(i), b = at(i + 1), d = at(i + 2);
        return (b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x) > 0;
    });
}

export class Job {
    state: State = { name: 'idle' };
    file: File | null = null;
    picture: ImageBitmap | null = null;      // the first frame
    corners: Corners = [];                   // in pixels of the first frame
    onchange = () => {};
    onquestion = (_: Question) => {};

    private engine: Worker | null = null;
    private past: Corners[] = [];
    private future: Corners[] = [];
    private entry: Corners = [];             // corners when the editor was opened
    private tracks: Track[] = [];            // one per applied correction
    private undone: Track[] = [];
    private made: { track: Track; file: File; url: string; silent: boolean } | null = null;
    private kept: Track | null = null;       // downloaded
    private lastKey: { corner: number; time: number } | null = null;
    private finish: (t: Tell) => void = () => {};
    private awake: WakeLockSentinel | null = null;

    // MARK: What is possible at the moment

    get track(): Track | null { return this.tracks.at(-1) ?? null; }
    get isBusy() { return this.state.name === 'working'; }
    get unsaved() { return this.track !== null && this.track !== this.kept; }
    get canUndo() { return this.state.name === 'corners' ? this.past.length > 0 : this.state.name === 'review' && this.tracks.length > 1; }
    get canRedo() { return this.state.name === 'corners' ? this.future.length > 0 : this.state.name === 'review' && this.undone.length > 0; }
    get canReset() { return this.state.name === 'corners' && !same(this.corners, this.entry); }
    get hasHistory() { return this.tracks.length > 1 || this.undone.length > 0; }
    get cornersAreUsable() { return this.corners.length === 8 && isConvex(ordered(this.corners)); }
    get canApply() { return this.state.name === 'corners' && this.cornersAreUsable && (this.track !== null || this.canReset); }
    get lost() { return 1 - (this.track?.followed ?? 1); }

    private show(state: State) {
        if (this.state.name === 'review' && (state.name !== 'review' || state.player !== this.state.player)) this.state.player.close();
        this.state = state;
        this.onchange();
    }

    // MARK: Engine

    /** Loads the code, so that the page also works without a connection later. */
    prepare() {
        if (this.engine) return;
        this.engine = new Worker(new URL('./engine.ts', import.meta.url), { type: 'module' });
        this.engine.onmessage = (e: MessageEvent<Tell>) => this.hear(e.data);
        this.engine.onerror = () => this.hear({ type: 'broken' });
    }
    private hear(t: Tell) {
        if (t.type === 'broken') {   // the next video loads it again
            this.engine?.terminate();
            this.engine = null;
            this.finish({ type: 'failed', text: 'A part of the page could not be loaded. Check the connection and try again.' });
        } else if (t.type === 'progress') {
            if (this.isBusy) this.show({ name: 'working', text: t.text, value: t.value });
        } else if (t.type === 'first') {
            this.picture ??= t.picture;
        } else this.finish(t);
    }
    private async run(text: string, ask: Ask): Promise<Tell> {
        this.show({ name: 'working', text, value: 0 });
        this.awake ??= await navigator.wakeLock?.request('screen').catch(() => null) ?? null;
        if (!this.engine && ask.type !== 'open') {   // a new engine does not know the video
            const answer = await this.ask({ type: 'open', file: this.file! });
            if (answer.type !== 'opened') return answer;
        }
        return this.ask(ask);
    }
    private async ask(ask: Ask): Promise<Tell> {
        this.prepare();
        const answer = await new Promise<Tell>(done => { this.finish = done; this.engine!.postMessage(ask); });
        this.finish = () => {};
        return answer;
    }
    private rest() { void this.awake?.release(); this.awake = null; }
    cancel() { this.engine?.postMessage({ type: 'cancel' } satisfies Ask); }

    // MARK: Opening and closing

    open(file: File) {
        if (this.isBusy) return;
        if (this.unsaved) {
            this.onquestion({
                title: 'Open another video without saving this one?',
                text: 'The straightened video has not been downloaded. The original stays as it is.',
                answers: [{ label: 'Open without saving', run: () => this.begin(file) }, { label: 'Keep this one' }],
            });
        } else void this.begin(file);
    }
    private async begin(file: File) {
        this.reset();
        this.file = file;
        const answer = await this.run('Opening the video', { type: 'open', file });
        if (answer.type === 'opened') await this.follow(null);
        else this.end(answer, null, '');
    }
    close() {
        if (this.isBusy) return;
        if (this.unsaved) {
            this.onquestion({
                title: 'Close without saving?',
                text: 'The straightened video has not been downloaded. The original stays as it is.',
                answers: [{ label: 'Close without saving', run: () => this.reset() }, { label: 'Keep' }],
            });
        } else this.reset();
    }
    private reset() {
        this.tracks = []; this.undone = []; this.past = []; this.future = []; this.corners = []; this.entry = [];
        if (this.made) URL.revokeObjectURL(this.made.url);
        this.picture?.close();
        this.file = null; this.picture = null; this.made = null; this.kept = null; this.lastKey = null;
        this.show({ name: 'idle' });
    }
    /** After a cancel or an error: back to the screen before, if there is one. */
    private end(answer: Tell, back: (() => void) | null, problem: string) {
        this.rest();
        if (answer.type === 'failed') {
            const { text } = answer;
            if (!back) { this.reset(); this.show({ name: 'failed', text }); return; }
            back();
            this.onquestion({ title: problem, text, answers: [{ label: 'OK' }] });
        } else if (back) back(); else this.reset();
    }

    private async follow(seed: Corners | null, back: (() => void) | null = null) {
        const answer = await this.run('Finding the screen', { type: 'follow', seed });
        if (answer.type !== 'followed') { this.end(answer, back, 'The corners could not be applied'); return; }
        this.rest();
        if (answer.track) {
            this.tracks.push(answer.track);
            this.undone = [];
            this.review(null);
        } else this.edit();
    }

    // MARK: Review

    private review(from: { frame: number; playing: boolean } | null) {
        try {
            const player = new Player(this.file!, this.track!, from);
            player.onerror = text => {
                this.reset();
                this.show({ name: 'failed', text: `${text} Try another browser, or an MP4 video.` });
            };
            this.show({ name: 'review', player });
        } catch (error) {
            this.show({ name: 'failed', text: (error as Error).message });
        }
    }

    // MARK: Corners

    private position: { frame: number; playing: boolean } | null = null;   // in the review, before the editor or the export
    edit() {
        if (!this.picture) return;
        this.position = this.state.name === 'review' ? { frame: this.state.player.frame, playing: false } : null;
        const { width: w, height: h } = this.picture;
        this.corners = this.track ? [...this.track.corners.subarray(0, 8)]
            : [0.2 * w, 0.2 * h, 0.8 * w, 0.2 * h, 0.8 * w, 0.8 * h, 0.2 * w, 0.8 * h];
        this.entry = this.corners; this.past = []; this.future = []; this.lastKey = null;
        this.show({ name: 'corners' });
    }
    /** Call this before a change. A quick run of arrow keys on one corner is a single step. */
    record(before: Corners, key: number | null = null) {
        const time = performance.now(), run = key !== null && this.lastKey?.corner === key && time - this.lastKey.time < 1000;
        this.lastKey = key === null ? null : { corner: key, time };
        if (run) return;
        this.past.push(before);
        this.future = [];
    }
    move(corners: Corners) { this.corners = corners; this.onchange(); }
    resetCorners() {
        if (!this.canReset) return;
        this.record(this.corners);
        this.move(this.entry);
    }
    applyCorners() {
        if (!this.canApply) return;
        if (!this.canReset) { this.cancelEdit(); return; }
        void this.follow(ordered(this.corners), () => this.show({ name: 'corners' }));
    }
    cancelEdit() {
        if (this.state.name !== 'corners') return;
        if (this.track) this.review(this.position); else this.reset();
    }

    // MARK: Undo

    undo() {
        if (!this.canUndo) return;
        this.lastKey = null;
        if (this.state.name === 'review') {
            const { frame, playing } = this.state.player;
            this.undone.push(this.tracks.pop()!);
            this.review({ frame, playing });
        } else {
            this.future.push(this.corners);
            this.move(this.past.pop()!);
        }
    }
    redo() {
        if (!this.canRedo) return;
        this.lastKey = null;
        if (this.state.name === 'review') {
            const { frame, playing } = this.state.player;
            this.tracks.push(this.undone.pop()!);
            this.review({ frame, playing });
        } else {
            this.past.push(this.corners);
            this.move(this.future.pop()!);
        }
    }

    // MARK: Saving

    async create() {
        if (this.state.name !== 'review' || !this.track) return;
        this.position = { frame: this.state.player.frame, playing: false };
        const track = this.track;
        if (this.made?.track !== track) {
            const answer = await this.run('Creating the video', { type: 'save', track });
            if (answer.type !== 'saved') { this.end(answer, () => this.review(this.position), 'The video could not be created'); return; }
            this.rest();
            if (this.made) URL.revokeObjectURL(this.made.url);
            const name = `${this.file!.name.replace(/\.[^.]*$/, '')} flat.mp4`;
            const file = new File([answer.file], name, { type: 'video/mp4' });
            this.made = { track, file, url: URL.createObjectURL(file), silent: answer.silent };
        }
        const { file, url, silent } = this.made;
        this.show({ name: 'done', file, url, silent });
    }
    /** The person has the result. */
    keep() { this.kept = this.track; }
    backToReview() { if (this.state.name === 'done') this.review(this.position); }
}
