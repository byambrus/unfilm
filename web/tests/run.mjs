// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Sends simulated clips through the built page in Chrome. Before: bash web/build.sh, bash web/tests/build.sh, pnpm build.
// BROWSER=webkit (the engine of Safari) or BROWSER=firefox uses another browser that Playwright has installed. The clips still
// come from Chrome.
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright-core';
import { createServer, preview } from 'vite';

const root = new URL('..', import.meta.url).pathname;
const limit = 60_000;
let failures = 0;
const check = (ok, text) => { console.log(ok ? `  ok    ${text}` : `  FAIL  ${text}`); if (!ok) failures++; };

// The server sees every request, also those of workers inside workers, which Playwright does not report
const seen = [];
const watch = {
    name: 'watch',
    configurePreviewServer: server => void server.middlewares.use((q, answer, next) => {
        const broken = /broken=1/.test(q.headers.cookie) && /helper-/.test(q.url);
        seen.push({ url: q.url, time: Date.now(), offline: /offline=1/.test(q.headers.cookie), text: `${q.method} ${q.url}`, sends: q.method !== 'GET' || !!q.headers['content-length'] || !!q.headers['transfer-encoding'] });
        if (broken) { answer.statusCode = 503; answer.end(); } else next();
    }),
};
const site = await preview({ root, preview: { port: 0 }, plugins: [watch], logLevel: 'error' });
const lab = await createServer({ root: `${root}tests`, configFile: false, server: { port: 0, fs: { allow: [root] } }, logLevel: 'error' });
await lab.listen();
const address = site.resolvedUrls.local[0], origin = new URL(address).origin;
const chrome = await chromium.launch({ channel: 'chrome' }), other = { firefox, webkit }[process.env.BROWSER];
const browser = other ? await other.launch() : chrome;

const workshop = await chrome.newPage();
workshop.on('pageerror', e => check(false, `the workshop has no errors (${e.message})`));
await workshop.goto(lab.resolvedUrls.local[0] + 'lab.html');
await workshop.waitForFunction('window.make');
const clips = { plain: null, turned: null };
for (const name of ['plain', 'turned']) clips[name] = Buffer.from(await workshop.evaluate(t => window.make(t), name === 'turned'), 'base64');

/** Opens the page. Everything it sends or reports is written down. */
async function open(name, cookies = []) {
    const context = await browser.newContext({ acceptDownloads: true }), page = await context.newPage(), log = { foreign: [], errors: [] };
    context.on('request', r => {
        if (r.url().startsWith('blob:') || r.url().startsWith('data:')) return;
        if (new URL(r.url()).origin !== origin) log.foreign.push(r.url());
    });
    // Chrome loads the icon of the tab whenever it likes, also after the connection is gone
    page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/icon.svg')) log.errors.push(`${m.text()} ${m.location().url}`); });
    page.on('pageerror', e => log.errors.push(e.message));
    await context.addCookies(cookies);
    await page.goto(address, { waitUntil: 'load' });
    return {
        page, log,
        drop: () => page.setInputFiles('#file', { name: `${name}.mp4`, mimeType: 'video/mp4', buffer: clips[name] }),
        until: state => page.waitForFunction(s => document.body.dataset.state === s || document.body.dataset.state === 'failed', state, { timeout: limit })
            .then(() => page.evaluate(() => document.body.dataset.state === 'failed' ? document.querySelector('#problem').textContent : document.body.dataset.state)),
        async save() {
            const now = await page.evaluate(() => `${document.body.dataset.state} ${document.querySelector('#problem').textContent}`);
            if (now !== 'review ') throw new Error(`The page left the check: ${now}`);
            await page.click('[data-do=create]');
            await this.until('done');
            const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
            const bytes = await readFile(await file.path());
            return { name: file.suggestedFilename(), ...await workshop.evaluate(d => window.judge(d), bytes.toString('base64')) };
        },
        close: () => context.close(),
    };
}
function judge(name, r) {
    check(r.name === `${name}.mp4`.replace('.mp4', ' flat.mp4'), `the file is called "${r.name}"`);
    check(r.frames === 48, `no frame is lost (${r.frames})`);
    check(Math.abs(r.seconds - 1.6) < 0.1, `the length is kept (${r.seconds.toFixed(2)} s)`);
    check(r.sound, 'the sound is kept');
    check(Math.abs(r.width / r.height - 1.6) < 0.02, `the shape of the screen is right (${r.width} x ${r.height}, ${(r.width / r.height).toFixed(3)})`);
    check(r.off < 10, `the picture matches the original screen (average difference ${r.off.toFixed(1)} of 255)`);
    check(r.transfer === 'bt709', `the colours are labelled BT.709 (${r.transfer})`);
}

async function whole() {
    const t = await open('plain', [{ name: 'offline', value: '1', url: address }]), lines = [];
    // Wait for the last parts of the code. From then on, the page needs no connection.
    for (;;) {
        const mine = seen.filter(r => r.offline);
        if (mine.some(r => /helper-/.test(r.url)) && mine.some(r => /\.wasm/.test(r.url)) && Date.now() - mine.at(-1).time > 2000) break;
        await t.page.waitForTimeout(100);
    }
    await t.page.context().setOffline(true);
    await t.drop();
    const state = await t.until('review');
    const plays = await t.page.waitForFunction(() => parseInt(document.querySelector('#where').textContent.slice(6)) > 5, null, { timeout: 10_000 }).then(() => true, () => false);
    lines.push(() => check(state === 'review', `the screen is found without a connection (${state})`), () => check(plays, 'the preview plays by itself'));
    const r = await t.save();
    lines.push(() => judge('plain', r), () => check(!t.log.foreign.length, `no other server is contacted ${t.log.foreign}`),
        () => check(!t.log.errors.length, `no errors ${t.log.errors}`));
    await t.close();
    return ['A clip, from the file to the result, offline', lines];
}
async function turned() {
    const t = await open('turned'), lines = [];
    await t.drop();
    const state = await t.until('review');
    lines.push(() => check(state === 'review', `the screen is found (${state})`));
    const r = await t.save();
    lines.push(() => judge('turned', r));
    await t.close();
    return ['A clip that the phone saved turned by 90 degrees', lines];
}
async function corrected() {
    const t = await open('plain'), { page } = t, lines = [], say = (ok, text) => lines.push(() => check(ok, text));
    const [list] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'open-source software' }).click()]);
    await list.waitForLoadState();
    const same = await page.$$eval('a[href]:not(.brand)', links => links.filter(a => a.target !== '_blank').map(a => a.textContent));
    say(/Mozilla Public License/.test(await list.textContent('body')) && !same.length, `links open in a new tab ${same}`);
    await list.close();
    await page.locator('#demo').scrollIntoViewIfNeeded();
    const plays = await page.waitForFunction(() => { const v = document.querySelector('#demo'); return v.loop && v.currentTime > 0.3; }, null, { timeout: 10_000 }).then(() => true, () => false);
    say(plays, 'the example video plays by itself');
    await t.drop();
    await t.until('review');
    const button = name => page.locator(`[data-state] section:not([hidden]) [data-do=${name}]`);
    await button('edit').click();
    say(await button('apply').isEnabled() && await button('undo').isDisabled(), 'the corner editor opens');
    const corner = page.getByLabel('Top left corner'), at = () => corner.evaluate(e => e.style.translate);
    const first = await at();
    const box = await corner.boundingBox();
    await page.mouse.move(box.x + 22, box.y + 22);
    await page.mouse.down();
    await page.mouse.move(box.x + 62, box.y + 52, { steps: 4 });
    await page.mouse.up();
    const dragged = await at();
    say(dragged !== first && await page.locator('.lens').isVisible(), 'a corner follows the pointer and the lens is shown');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Shift+ArrowUp');
    say(await at() !== dragged, 'arrow keys move the corner');
    await page.keyboard.press('ControlOrMeta+z');
    say(await at() === dragged, 'undo takes back a run of arrow keys');
    await button('apply').click();
    await t.until('review');
    say(await button('undo').isEnabled(), 'the correction is applied and can be undone');
    await page.keyboard.press('ControlOrMeta+z');
    say(await button('undo').isDisabled() && await button('redo').isEnabled(), 'undo leads back to the first result');
    await page.keyboard.press('Escape');
    say(await page.locator('#question').isVisible(), 'closing without saving asks first');
    await page.getByRole('button', { name: 'Close without saving' }).click();
    say(await page.evaluate(() => document.body.dataset.state) === 'idle', 'then the page is ready for the next video');
    await page.setInputFiles('#file', { name: 'text.mp4', mimeType: 'video/mp4', buffer: Buffer.from('This is not a video.') });
    say(/cannot be read/.test(await t.until('failed')), 'a file that is no video gets a clear answer');
    say(!t.log.errors.length, `no errors ${t.log.errors}`);
    await t.close();
    return ['Corners placed by hand', lines];
}

async function interrupted() {
    const t = await open('plain', [{ name: 'broken', value: '1', url: address }]), lines = [];
    await t.drop();
    const first = await t.until('review');
    lines.push(() => check(/could not be loaded/.test(first), `a part that does not load is reported (${first})`));
    await t.page.context().clearCookies();
    await t.drop();
    const second = await t.until('review');
    lines.push(() => check(second === 'review', `the next try loads it (${second})`));
    await t.page.click('[data-do=create]');
    await t.page.click('[data-do=cancel]');
    const third = await t.until('review');
    lines.push(() => check(third === 'review', `cancelling leads back to the check (${third})`));
    await t.close();
    return ['A broken connection, and cancelling', lines];
}

const results = await Promise.allSettled([whole(), turned(), corrected(), interrupted()]);
for (const r of results) {
    if (r.status === 'rejected') { check(false, `no error (${r.reason})`); continue; }
    const [title, lines] = r.value;
    console.log(title);
    for (const line of lines) line();
}
console.log('All requests of these runs');
const sent = seen.filter(r => r.sends).map(r => r.text);
check(seen.some(r => /helper-/.test(r.url)) && !sent.length, `${seen.length} files are loaded and nothing is sent ${sent}`);
console.log(failures ? `${failures} failed` : 'All passed');
await browser.close();
await chrome.close();
await site.close();
await lab.close();
process.exit(failures ? 1 : 0);
