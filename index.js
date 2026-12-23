/**
 * Feishu channel for Kotodama Maestro.
 *
 * Thin runtime entry point that forwards to the compiled TypeScript output in `./dist/index.js`.
 *
 * @module kotodama-maestro
 */

export { apply, Config, inject, name } from './dist/index.js';
