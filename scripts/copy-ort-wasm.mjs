import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const fromTransformers = createRequire(require.resolve('@huggingface/transformers'));
const runtime = dirname(fromTransformers.resolve('onnxruntime-web'));
const assets = (await readdir(runtime)).filter((name) => /^ort-wasm.*\.(wasm|mjs)$/.test(name));

if (!assets.some((name) => name.endsWith('.wasm')) || !assets.some((name) => name.endsWith('.mjs'))) {
  throw new Error(`ONNX Runtime Web WASM assets are missing from ${runtime}`);
}

const destinations = ['public/assets/ort'];
if (await stat('dist/client').then((entry) => entry.isDirectory(), () => false)) {
  destinations.push('dist/client/assets/ort');
}
for (const target of destinations) {
  await mkdir(target, { recursive: true });
  await Promise.all(assets.map((name) => copyFile(join(runtime, name), join(target, name))));
}
console.log(`Copied ${assets.length} ONNX Runtime Web files to ${destinations.join(', ')}.`);
