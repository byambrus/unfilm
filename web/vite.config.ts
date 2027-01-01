// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** The browser blocks everything that is not listed here, also connections from this page to other servers. */
export const policy = [
    "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "connect-src 'self'", "style-src 'self'",
    "font-src 'self'", "img-src 'self' blob: data:", "media-src 'self' blob:", "base-uri 'none'", "form-action 'none'",
].join('; ');

/** The licenses of the open-source software made by others, as a file beside the page. */
const licenses: Plugin = {
    name: 'licenses',
    generateBundle() {
        const text = (name: string) => readFileSync(new URL(`./node_modules/${name}/LICENSE`, import.meta.url), 'utf8').trim();
        const parts = [
            ['Mediabunny reads and writes the videos. Unchanged. Source code: https://github.com/Vanilagy/mediabunny', text('mediabunny')],
            ['Recursive is the typeface. Source: https://github.com/arrowtype/recursive', text('@fontsource-variable/recursive')],
            ['The tracking code contains parts of the Swift standard library and of wasi-libc.',
                'https://github.com/swiftlang/swift/blob/main/LICENSE.txt\nhttps://github.com/WebAssembly/wasi-libc/blob/main/LICENSE'],
        ];
        this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: parts.map(p => p.join('\n\n')).join(`\n\n${'='.repeat(80)}\n\n`) + '\n' });
    },
};

export default defineConfig({
    plugins: [licenses],
    worker: { format: 'es' },
    build: { target: 'es2022', assetsInlineLimit: 0 },
    preview: { headers: { 'Content-Security-Policy': policy } },
});
