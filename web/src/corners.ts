// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// The first frame with four points to drag and a lens beside the pointer.
import type { Corners } from './core';
import type { Job } from './job';

const lensSize = 200;
const names = ['Top left corner', 'Top right corner', 'Bottom right corner', 'Bottom left corner'];

export class CornerEditor {
    private readonly canvas: HTMLCanvasElement;
    private readonly outline: SVGPolygonElement;
    private readonly handles: HTMLButtonElement[];
    private readonly lens: HTMLCanvasElement;
    private k = 1;               // view points per image pixel
    private ox = 0;              // position of the image
    private oy = 0;
    private selected: number | null = null;   // moved by the arrow keys
    private zoomed: number | null = null;
    private cursor: { x: number; y: number } | null = null;   // null after an arrow key
    private drag: { i: number; x: number; y: number; before: Corners } | null = null;
    private shown: ImageBitmap | null = null;

    constructor(private readonly view: HTMLElement, private readonly job: Job) {
        this.canvas = view.querySelector('canvas.photo')!;
        this.outline = view.querySelector('polygon')!;
        this.lens = view.querySelector('canvas.lens')!;
        this.handles = names.map((name, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'corner';
            b.setAttribute('aria-label', name);
            b.onfocus = () => { this.selected = i; this.draw(); };
            b.onpointerdown = e => this.grab(e, i);
            b.onpointermove = e => this.pull(e);
            b.onpointerup = b.onpointercancel = () => this.drop();
            view.append(b);
            return b;
        });
        view.addEventListener('pointermove', e => this.hover(e));
        view.addEventListener('pointerleave', () => { if (!this.drag) { this.zoomed = null; this.draw(); } });
        new ResizeObserver(() => this.draw()).observe(view);
    }

    private at(i: number) { const c = this.job.corners; return { x: c[2 * i], y: c[2 * i + 1] }; }
    private place(i: number) { const p = this.at(i); return { x: this.ox + (p.x + 0.5) * this.k, y: this.oy + (p.y + 0.5) * this.k }; }
    private point(e: PointerEvent) { const r = this.view.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

    private grab(e: PointerEvent, i: number) {
        if (e.button !== 0) return;
        this.handles[i].setPointerCapture(e.pointerId);
        this.handles[i].focus({ preventScroll: true });
        const p = this.point(e);
        this.drag = { i, ...p, before: this.job.corners };
        this.zoomed = i; this.cursor = p;
        this.draw();
    }
    private pull(e: PointerEvent) {
        if (!this.drag) return;
        const { i, x, y, before } = this.drag, p = this.point(e), next = [...before];
        next[2 * i] += (p.x - x) / this.k;
        next[2 * i + 1] += (p.y - y) / this.k;
        this.cursor = p;
        this.job.move(next);
    }
    private drop() {
        if (!this.drag) return;
        const { before } = this.drag;
        this.drag = null;
        if (this.job.corners.some((v, i) => v !== before[i])) this.job.record(before);
        this.job.move(this.job.corners);
    }
    private hover(e: PointerEvent) {
        if (this.drag || e.pointerType === 'touch') return;
        const p = this.point(e);
        let best = 36;
        this.zoomed = null;
        for (let i = 0; i < 4; i++) {
            const c = this.place(i), d = Math.hypot(c.x - p.x, c.y - p.y);
            if (d < best) { best = d; this.zoomed = i; }
        }
        this.cursor = p;
        this.draw();
    }
    nudge(dx: number, dy: number) {
        const i = this.selected;
        if (i === null || this.drag) return;
        this.job.record(this.job.corners, i);
        const next = [...this.job.corners];
        next[2 * i] += dx;
        next[2 * i + 1] += dy;
        this.zoomed = i; this.cursor = null;
        this.job.move(next);
    }
    forget() { this.selected = this.zoomed = this.drag = null; }

    draw() {
        const { picture, corners } = this.job, { clientWidth: W, clientHeight: H } = this.view;
        if (this.job.state.name !== 'corners' || !picture || corners.length !== 8 || !W || !H) return;
        // room for corners outside the frame
        this.k = Math.min(W / (picture.width * 1.15), H / (picture.height * 1.15));
        const w = picture.width * this.k, h = picture.height * this.k;
        this.ox = (W - w) / 2; this.oy = (H - h) / 2;
        if (this.shown !== picture) {
            this.shown = picture;
            this.canvas.width = picture.width; this.canvas.height = picture.height;
            this.canvas.getContext('2d')!.drawImage(picture, 0, 0);
        }
        Object.assign(this.canvas.style, { width: `${w}px`, height: `${h}px`, left: `${this.ox}px`, top: `${this.oy}px` });
        const p = [0, 1, 2, 3].map(i => this.place(i));
        this.outline.setAttribute('points', p.map(q => `${q.x},${q.y}`).join(' '));
        this.handles.forEach((b, i) => {
            b.style.translate = `${p[i].x}px ${p[i].y}px`;
            b.classList.toggle('selected', this.selected === i);
        });
        this.drawLens(W, H);
    }
    private drawLens(W: number, H: number) {
        const i = this.zoomed, { lens } = this, picture = this.job.picture!;
        lens.hidden = i === null;
        if (i === null) return;
        const at = this.cursor ?? this.place(i), half = lensSize / 2, gap = this.drag && matchMedia('(pointer: coarse)').matches ? 48 : 28;
        const right = at.x + gap + lensSize <= W;
        lens.style.left = `${right ? at.x + gap : Math.max(0, at.x - gap - lensSize)}px`;
        lens.style.top = `${Math.min(Math.max(at.y, half), Math.max(half, H - half)) - half}px`;
        const ratio = devicePixelRatio || 1, side = Math.round(lensSize * ratio);
        if (lens.width !== side) lens.width = lens.height = side;
        const g = lens.getContext('2d')!, c = this.at(i);
        const z = Math.max(4 * Math.min(2, 1920 / Math.max(picture.width, picture.height)), 4 * this.k);   // points per image pixel
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.fillStyle = '#000';
        g.fillRect(0, 0, side, side);
        g.setTransform(ratio * z, 0, 0, ratio * z, ratio * half - (c.x + 0.5) * ratio * z, ratio * half - (c.y + 0.5) * ratio * z);
        g.imageSmoothingEnabled = false;
        g.drawImage(picture, 0, 0);
        g.setTransform(ratio, 0, 0, ratio, ratio * half, ratio * half);
        const before = this.at((i + 3) % 4), after = this.at((i + 1) % 4);
        g.lineWidth = 1;
        g.strokeStyle = '#ffd60a';
        g.beginPath();
        g.moveTo((before.x - c.x) * z, (before.y - c.y) * z);
        g.lineTo(0, 0);
        g.lineTo((after.x - c.x) * z, (after.y - c.y) * z);
        g.stroke();
        g.strokeStyle = '#ff4d4f';
        g.beginPath();
        g.arc(0, 0, 7, 0, 2 * Math.PI);
        g.stroke();
    }
}
