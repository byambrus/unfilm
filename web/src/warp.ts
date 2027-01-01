// Copyright (C) 2026 Mark Ambrus
// SPDX-License-Identifier: GPL-3.0-only

// Straightens a frame on the graphics card. The same calculation as `warp` in Core.swift.
import type { Track } from './core';

const everywhere = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;

const straighten = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D frame;
uniform vec2 size;      // of the result
uniform mat3 matrix;    // unit square to frame
uniform vec4 bend;
uniform vec2 trim;      // removes the blurred border
uniform float margin;   // adds surroundings
out vec4 color;

vec4 weights(float t) {   // Catmull-Rom
    return vec4(((-0.5 * t + 1.0) * t - 0.5) * t, (1.5 * t - 2.5) * t * t + 1.0,
                ((-1.5 * t + 2.0) * t + 0.5) * t, (0.5 * t - 0.5) * t * t);
}
void main() {
    vec2 at = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size;
    vec2 p = trim + (1.0 - 2.0 * trim) * (at * (1.0 + 2.0 * margin) - margin);
    vec2 bow = 4.0 * p.yx * (1.0 - p.yx);
    p += bow * vec2(bend.y * p.x - bend.w * (1.0 - p.x), bend.z * p.y - bend.x * (1.0 - p.y));
    vec3 h = matrix * vec3(p, 1.0);
    vec2 s = h.xy / h.z;
    ivec2 last = textureSize(frame, 0) - 1;
    if (h.z <= 0.0 || any(lessThanEqual(s, vec2(-0.5))) || any(greaterThanEqual(s, vec2(last) + 0.5))) {
        color = vec4(vec3(70.0 / 255.0), 1.0);   // the camera did not film this place
        return;
    }
    vec2 base = floor(s);
    vec4 x = weights(s.x - base.x), y = weights(s.y - base.y);
    vec3 sum = vec3(0.0);
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
        sum += x[i] * y[j] * texelFetch(frame, clamp(ivec2(base) + ivec2(i - 1, j - 1), ivec2(0), last), 0).rgb;
    }
    color = vec4(clamp(sum, 0.0, 1.0), 1.0);
}`;

export class Warp {
    private readonly gl: WebGL2RenderingContext;
    private readonly place: (name: string) => WebGLUniformLocation | null;

    constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
        const gl = canvas.getContext('webgl2', {
            alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance',
        }) as WebGL2RenderingContext | null;
        if (!gl) throw new Error('This browser cannot use the graphics card (WebGL 2), which Unfilm needs.');
        this.gl = gl;
        const program = gl.createProgram();
        for (const [type, text] of [[gl.VERTEX_SHADER, everywhere], [gl.FRAGMENT_SHADER, straighten]] as const) {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, text);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`The graphics card refused the program. ${gl.getProgramInfoLog(program) ?? ''}`);
        }
        gl.useProgram(program);
        this.place = name => gl.getUniformLocation(program, name);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) {
            gl.texParameteri(gl.TEXTURE_2D, key, value);
        }
    }
    get largest(): number { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE); }

    /** Draws frame `n`, whose upright picture is `source`, in the size of the canvas. */
    draw(source: TexImageSource, track: Track, n: number, margin = 0) {
        const { gl, canvas } = this, r = Math.sqrt(track.width / track.height);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.uniform2f(this.place('size'), canvas.width, canvas.height);
        gl.uniformMatrix3fv(this.place('matrix'), true, track.matrix.subarray(9 * n, 9 * n + 9));
        gl.uniform4fv(this.place('bend'), track.bend);
        gl.uniform2f(this.place('trim'), track.trim / r, track.trim * r);
        gl.uniform1f(this.place('margin'), margin);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    close() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
