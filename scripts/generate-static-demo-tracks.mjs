import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const DEMO_TRACK_RECIPES = [
  {
    filename: 'dem-mua-sai-gon.wav',
    title: 'Đêm Mưa Sài Gòn',
    artist: 'NgheNhacChung Acoustic',
    durationSec: 15,
    chordsHz: [
      [220.0, 261.63, 329.63, 392.0],
      [146.83, 220.0, 261.63, 349.23],
      [196.0, 246.94, 293.66, 349.23],
      [130.81, 196.0, 246.94, 329.63],
    ],
    melodyHz: [440.0, 523.25, 659.25, 587.33, 523.25, 493.88, 392.0, 523.25],
    tempoNoteSec: 0.45,
  },
  {
    filename: 'lofi-chieu-cuoi-tuan.wav',
    title: 'Lofi Chiều Cuối Tuần',
    artist: 'Sài Gòn Chill Beats',
    durationSec: 14,
    chordsHz: [
      [174.61, 220.0, 261.63, 329.63],
      [164.81, 246.94, 293.66, 392.0],
      [146.83, 220.0, 261.63, 349.23],
      [130.81, 196.0, 246.94, 329.63],
    ],
    melodyHz: [523.25, 659.25, 587.33, 493.88, 440.0, 523.25, 392.0, 329.63],
    tempoNoteSec: 0.5,
  },
  {
    filename: 'song-bien-hoang-hon.wav',
    title: 'Sóng Biển Hoàng Hôn',
    artist: 'Acoustic Du Mục',
    durationSec: 16,
    chordsHz: [
      [130.81, 196.0, 246.94, 329.63],
      [196.0, 246.94, 293.66, 392.0],
      [220.0, 261.63, 329.63, 392.0],
      [174.61, 220.0, 261.63, 329.63],
    ],
    melodyHz: [392.0, 493.88, 523.25, 659.25, 587.33, 493.88, 440.0, 523.25],
    tempoNoteSec: 0.55,
  },
];

function synthesizeStereoWav(recipe, sampleRate = 22050) {
  const numChannels = 2;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const totalSamples = Math.floor(recipe.durationSec * sampleRate);
  const dataByteLength = totalSamples * blockAlign;

  const buffer = Buffer.alloc(44 + dataByteLength);

  // RIFF WAVE header (44 bytes)
  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataByteLength, 4);
  buffer.write('WAVE', 8, 4, 'ascii');
  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataByteLength, 40);

  const chordDurationSec = recipe.tempoNoteSec * 4;
  const twoPi = Math.PI * 2;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;

    let masterEnv = 1.0;
    if (t < 0.25) {
      masterEnv = t / 0.25;
    } else if (t > recipe.durationSec - 0.6) {
      masterEnv = Math.max(0, (recipe.durationSec - t) / 0.6);
    }

    const chordIdx = Math.floor(t / chordDurationSec) % recipe.chordsHz.length;
    const chordLocalT = t % chordDurationSec;
    const chord = recipe.chordsHz[chordIdx];

    const chordEnv = Math.min(1, chordLocalT / 0.04) * Math.exp(-chordLocalT * 0.75);
    let padL = 0;
    let padR = 0;
    for (let c = 0; c < chord.length; c++) {
      const freq = chord[c];
      const tone = Math.sin(twoPi * freq * t) * 0.8 + Math.sin(twoPi * freq * 2 * t) * 0.2;
      const pan = c / (chord.length - 1);
      padL += tone * (0.75 - 0.3 * pan);
      padR += tone * (0.45 + 0.3 * pan);
    }
    padL = (padL / chord.length) * chordEnv * 0.48;
    padR = (padR / chord.length) * chordEnv * 0.48;

    const noteIdx = Math.floor(t / recipe.tempoNoteSec) % recipe.melodyHz.length;
    const noteLocalT = t % recipe.tempoNoteSec;
    const noteFreq = recipe.melodyHz[noteIdx];
    const pluckEnv = Math.min(1, noteLocalT / 0.012) * Math.exp(-noteLocalT * 3.8);
    const pluck =
      (Math.sin(twoPi * noteFreq * t) + 0.3 * Math.sin(twoPi * noteFreq * 2 * t)) *
      pluckEnv *
      0.32;

    const panOsc = 0.5 + 0.25 * Math.sin(twoPi * 0.35 * t);
    const leftVal = Math.max(-0.98, Math.min(0.98, (padL + pluck * panOsc) * masterEnv));
    const rightVal = Math.max(-0.98, Math.min(0.98, (padR + pluck * (1 - panOsc)) * masterEnv));

    const offset = 44 + i * 4;
    buffer.writeInt16LE(Math.round(leftVal * 32767), offset);
    buffer.writeInt16LE(Math.round(rightVal * 32767), offset + 2);
  }

  return buffer;
}

export function generateStaticDemoTracks(
  outDir = path.join(projectRoot, 'dist', 'client', 'demo-tracks')
) {
  fs.mkdirSync(outDir, { recursive: true });
  const generated = [];

  for (const recipe of DEMO_TRACK_RECIPES) {
    const filePath = path.join(outDir, recipe.filename);
    const wavBuffer = synthesizeStereoWav(recipe);
    fs.writeFileSync(filePath, wavBuffer);
    generated.push({ filename: recipe.filename, bytes: wavBuffer.byteLength, path: filePath });
  }

  return generated;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const targetDir = process.argv[2]
    ? path.resolve(process.cwd(), process.argv[2])
    : path.join(projectRoot, 'dist', 'client', 'demo-tracks');
  const files = generateStaticDemoTracks(targetDir);
  console.log(
    `[demo-tracks] Generated ${files.length} static stereo WAV files in ${path.relative(projectRoot, targetDir)}:`
  );
  for (const item of files) {
    console.log(`  - ${item.filename} (${Math.round(item.bytes / 1024)} KB)`);
  }
}
