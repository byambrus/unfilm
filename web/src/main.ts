// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Connects the page with the state in job.ts.
import { CornerEditor } from './corners';
import { Job, type Question } from './job';
import { margin, type Player } from './player';

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const job = new Job();
const editor = new CornerEditor($('.editor'), job);
const file = $<HTMLInputElement>('#file');
const views = ['idle', 'working', 'corners', 'review', 'done', 'failed'] as const;

const missing = !('VideoDecoder' in window) || !('VideoEncoder' in window) || !('requestVideoFrameCallback' in HTMLVideoElement.prototype);
if (missing) job.state = { name: 'failed', text: 'This browser is too old for Unfilm. Use a current version of Chrome, Edge, Safari or Firefox.' };
else window.addEventListener('load', () => job.prepare());

// MARK: Buttons

const actions: Record<string, () => void> = {
    choose: () => { if (!missing) file.click(); },
    cancel: () => job.cancel(),
    undo: () => job.undo(),
    redo: () => job.redo(),
    reset: () => job.resetCorners(),
    cancelEdit: () => job.cancelEdit(),
    apply: () => job.applyCorners(),
    back: () => player()?.step(-1),
    next: () => player()?.step(1),
    toggle: () => player()?.toggle(),
    close: () => job.close(),
    edit: () => job.edit(),
    create: () => void job.create(),
    review: () => job.backToReview(),
};
const player = () => job.state.name === 'review' ? job.state.player : null;
document.addEventListener('click', e => {
    const name = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
    if (name) actions[name]();
});
file.onchange = () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (chosen) job.open(chosen);
};
$('#download').onclick = () => { job.keep(); };
$('#share').onclick = async () => {
    if (job.state.name !== 'done') return;
    // the promise fails if the person closes the menu
    await navigator.share({ files: [job.state.file] }).then(() => job.keep(), () => {});
};
$<HTMLInputElement>('#position').oninput = e => player()?.scrub(Number((e.target as HTMLInputElement).value));
for (const input of document.querySelectorAll<HTMLInputElement>('#lines, [name=view]')) input.onchange = () => render();

// MARK: Drop

let inside = 0;   // the pointer enters a child before it leaves the parent
const hovering = (on: boolean) => $('#screen').classList.toggle('ready', on);
window.addEventListener('dragenter', () => { inside++; if (!job.isBusy && !missing) hovering(true); });
window.addEventListener('dragleave', () => { if (--inside <= 0) { inside = 0; hovering(false); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
    e.preventDefault();
    inside = 0;
    hovering(false);
    const dropped = e.dataTransfer?.files[0];
    if (dropped && !missing) job.open(dropped);
});

// MARK: Keys

const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
window.addEventListener('keydown', e => {
    if ($<HTMLDialogElement>('#question').open) return;
    const target = e.target as HTMLElement, { name } = job.state, command = e.metaKey || e.ctrlKey;
    const use = (action: () => void) => { e.preventDefault(); action(); };
    if (command) {
        const key = e.key.toLowerCase();
        if (key === 'z') use(() => e.shiftKey ? job.redo() : job.undo());
        else if (key === 'y') use(() => job.redo());
        else if (key === 'o' && !job.isBusy) use(actions.choose);
        else if (key === 's' && name === 'review') use(actions.create);
        return;
    }
    if (e.key === 'Escape') {
        if (name === 'working') use(actions.cancel);
        else if (name === 'corners') use(actions.cancelEdit);
        else if (name === 'review') use(actions.close);
        else if (name === 'done') use(actions.review);
        return;
    }
    const arrow = arrows[e.key];
    if (name === 'corners') {
        if (arrow) use(() => editor.nudge(arrow[0] * (e.shiftKey ? 10 : 1), arrow[1] * (e.shiftKey ? 10 : 1)));
        else if (e.key === 'Enter' && !target.matches('button:not(.corner)')) use(actions.apply);
    } else if (name === 'review' && !target.matches('input[type=radio]')) {
        if (arrow?.[0]) use(arrow[0] < 0 ? actions.back : actions.next);
        else if (e.key === ' ' && !target.matches('button, input[type=checkbox]')) use(actions.toggle);
    }
});

window.addEventListener('beforeunload', e => { if (job.isBusy || job.unsaved) e.preventDefault(); });

// MARK: Showing the state

const hint = matchMedia('(pointer: coarse)').matches ? 'The enlarged view shows the exact place of the point.'
    : 'Arrow keys move the last point by 1 pixel, with Shift by 10.';
let shown = '';
function render() {
    const { state } = job, { name } = state;
    if (name !== shown) {
        for (const v of views) $(`#${v}`).hidden = v !== name;
        document.body.dataset.state = name;
        if (shown && name !== 'idle') scrollTo(0, 0);
        if (name === 'corners') editor.forget();
        const result = $<HTMLVideoElement>('#result');
        if (name !== 'done') { result.removeAttribute('src'); result.load(); }
        else if (state.name === 'done') result.src = `${state.url}#t=0.001`;   // Safari on iPhone shows a picture only for a chosen time
        if (name === 'working' || shown === 'working') $('#screen').focus({ preventScroll: true });
        shown = name;
    }
    for (const e of document.querySelectorAll('.name')) e.textContent = state.name === 'done' ? state.file.name : job.file?.name ?? '';
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-do=undo]')) b.disabled = !job.canUndo;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-do=redo]')) b.disabled = !job.canRedo;
    for (const b of document.querySelectorAll<HTMLElement>('.history')) b.hidden = !job.hasHistory;

    if (state.name === 'working') {
        $('#step').textContent = state.value > 0 ? `${state.text}, ${Math.round(state.value * 100)}%` : state.text;
        $<HTMLProgressElement>('#progress').value = state.value;
    } else if (state.name === 'corners') {
        $('#corners-title').textContent = job.track ? 'Drag the points to the corners of the picture'
            : 'No screen was found. Drag the four points to its corners';
        const text = $('#corners-text');
        text.textContent = job.cornersAreUsable ? hint
            : 'The points overlap or form a dent. Spread them out around the picture.';
        text.classList.toggle('warning', !job.cornersAreUsable);
        $<HTMLButtonElement>('[data-do=reset]').disabled = !job.canReset;
        $<HTMLButtonElement>('[data-do=apply]').disabled = !job.canApply;
        editor.draw();
    } else if (state.name === 'review') {
        showReview(state.player);
    } else if (state.name === 'done') {
        const link = $<HTMLAnchorElement>('#download');
        link.href = state.url;
        link.download = state.file.name;
        $('#silent').hidden = !state.silent;
        $('#share').hidden = !(matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [state.file] }));
    } else if (state.name === 'failed') {
        $('#problem').textContent = state.text;
    }
}

let current: Player | null = null;
function showReview(p: Player) {
    if (p !== current) {
        current = p;
        $('.crop').prepend(p.canvas);
        p.onchange = () => showPosition(p);
        showPosition(p);
    }
    const check = $<HTMLInputElement>('[name=view][value=check]').checked, text = $('#review-text');
    $('.lines').style.visibility = check ? '' : 'hidden';
    const warn = job.lost > 0.03;
    text.textContent = warn ? `The screen could not be followed in ${Math.round(job.lost * 100)}% of the frames. Check those parts.`
        : check ? 'The red line is the crop edge. Everything outside it is cut off.' : 'This is the picture of the new video.';
    text.classList.toggle('warning', warn);
    fit();
}
function showPosition(p: Player) {
    const position = $<HTMLInputElement>('#position');
    position.max = String(p.count - 1);
    position.value = String(p.frame);
    $('#where').textContent = `Frame ${p.frame + 1} of ${p.count}, ${p.seconds.toFixed(2)} s`;
    const button = $('#review [data-do=toggle]');
    button.setAttribute('aria-label', p.playing ? 'Pause' : 'Play');
    button.querySelector('use')!.setAttribute('href', p.playing ? '#i-pause' : '#i-play');
}
/** Sizes the preview. The red line lies just outside the crop, so it covers nothing that is kept. */
function fit() {
    const box = $('.picture'), crop = $('.crop'), edge = $('.edge');
    if (!current || job.state.name !== 'review' || !box.clientWidth) return;
    const check = $<HTMLInputElement>('[name=view][value=check]').checked, full = 1 + 2 * margin, share = check ? full : 1;
    const w = current.canvas.width / full, h = current.canvas.height / full;
    const k = Math.min(box.clientWidth / (w * share), box.clientHeight / (h * share));
    Object.assign(crop.style, { width: `${w * share * k}px`, height: `${h * share * k}px` });
    Object.assign(current.canvas.style, { width: `${w * full * k}px`, height: `${h * full * k}px` });
    Object.assign(edge.style, { width: `${w * k}px`, height: `${h * k}px` });
    edge.hidden = !check || !$<HTMLInputElement>('#lines').checked;
}
new ResizeObserver(fit).observe($('.picture'));

job.onchange = render;
job.onquestion = ({ title, text, answers }: Question) => {
    const box = $<HTMLDialogElement>('#question');
    box.querySelector('h2')!.textContent = title;
    box.querySelector('p')!.textContent = text;
    box.querySelector('.row')!.replaceChildren(...answers.map(({ label, run }, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.className = i === answers.length - 1 ? 'main' : '';
        b.autofocus = i === answers.length - 1;
        b.onclick = () => { box.close(); run?.(); };
        return b;
    }));
    box.showModal();
};
render();

// MARK: Example

const demo = $<HTMLVideoElement>('#demo');
if (matchMedia('(prefers-reduced-motion: reduce)').matches) demo.pause();
// It rests while it is out of sight, also while the page works on a video
else new IntersectionObserver(([e]) => { if (e.isIntersecting) demo.play().catch(() => {}); else demo.pause(); }).observe(demo);
