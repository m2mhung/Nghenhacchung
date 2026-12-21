import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const git = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf8' })
const root = git.status === 0 ? dirname(resolve(cwd, git.stdout.trim())) : cwd
const runtime = join(root, '.agentgrid/runtime/rust')
const portable = join(runtime, 'cargo/bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')
const cargo = process.env.CARGO || (existsSync(portable) ? portable : 'cargo')
const target = join(cwd, 'rust/voice-dsp/target')
const env = { ...process.env, CARGO_TARGET_DIR: target }
if (cargo === portable) {
  env.CARGO_HOME = join(runtime, 'cargo')
  env.RUSTUP_HOME = join(runtime, 'rustup')
  env.PATH = dirname(portable) + (process.platform === 'win32' ? ';' : ':') + process.env.PATH
}
const triple = 'wasm32-unknown-unknown'
const build = spawnSync(cargo, ['build', '--manifest-path', 'rust/voice-dsp/Cargo.toml',
  '--target', triple, '--release'], { cwd, env, stdio: 'inherit' })
if (build.error) throw build.error
assert.equal(build.status, 0)

const bytes = readFileSync(join(target, triple, 'release/nnc_voice_dsp.wasm'))
assert.equal(bytes.readUInt32BE(), 0x0061736d)
assert(bytes.length < 65536)
const { module, instance } = await WebAssembly.instantiate(bytes, {})
assert.deepEqual(WebAssembly.Module.imports(module), [])
const dsp = instance.exports
assert(dsp.memory instanceof WebAssembly.Memory && dsp.memory.buffer instanceof ArrayBuffer)
const meters = ['input_rms', 'output_rms', 'noise_floor_db', 'gain_db', 'reduction_db']
dsp.dsp_init(48000)
dsp.dsp_reset()
dsp.dsp_set_enabled(1)
dsp.dsp_set_params(1, 0.125)
const input = new Float32Array(dsp.memory.buffer, dsp.dsp_get_input_ptr(), 128)
const output = new Float32Array(dsp.memory.buffer, dsp.dsp_get_output_ptr(), 128)
input[0] = 0.2
assert.equal(dsp.dsp_process_block(128), 128)
assert(output.every(Number.isFinite) && output.some(x => x !== 0))
for (const meter of meters) assert(Number.isFinite(dsp['dsp_get_' + meter]()))
const dest = join(cwd, 'public/assets/voice-dsp.wasm')
mkdirSync(dirname(dest), { recursive: true })
writeFileSync(dest, bytes)
console.log('Verified 12 exports, private memory, zero imports, 128 frames,', bytes.length, 'bytes')
