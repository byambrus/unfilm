// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Runs the tracking tests, ../../tests/main.swift, as WebAssembly.
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';

const wasi = new WASI({ version: 'preview1', args: ['tests'], returnOnExit: true });
const { instance } = await WebAssembly.instantiate(await readFile(new URL('../build/tests.wasm', import.meta.url)), wasi.getImportObject());
process.exitCode = wasi.start(instance);
