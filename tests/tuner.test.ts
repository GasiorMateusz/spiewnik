/**
 * Unit tests for microphone-based guitar & ukulele tuner DSP and string analysis.
 */
import { TestRunner, assert } from './helpers/test_framework.ts';
import {
  analyzePitch,
  centsBetween,
  classifyTuningStatus,
  computeRms,
  createPitchStabilizer,
  detectPitch,
  TUNINGS,
} from '../src/lib/tuner.ts';

function generateSine(frequency: number, sampleRate: number, length: number, amplitude = 0.5): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  }
  return buf;
}

function generateGuitarLikeWave(frequency: number, sampleRate: number, length: number): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = (2 * Math.PI * frequency * i) / sampleRate;
    // Fundamental + strong 2nd & 3rd harmonics (common on acoustic guitar low strings)
    buf[i] = 0.45 * Math.sin(t) + 0.35 * Math.sin(2 * t) + 0.2 * Math.sin(3 * t);
  }
  return buf;
}

export async function runTunerTests(runner: TestRunner) {
  runner.setTier('Tuner — Pitch Detection & String Analysis');

  const sampleRate = 48000;
  const fftSize = 4096;

  await runner.test('computeRms returns 0 for silence and expected RMS for sine', () => {
    const silence = new Float32Array(1024);
    assert(computeRms(silence) === 0, 'Silence RMS should be 0');

    const sine = generateSine(110, sampleRate, 4096, 0.5);
    const rms = computeRms(sine);
    // RMS of A*sin(x) is A/sqrt(2) ≈ 0.3535
    assert(Math.abs(rms - 0.5 / Math.SQRT2) < 0.01, `Expected ~0.3535, got ${rms}`);
  });

  await runner.test('detectPitch returns null for silence or very quiet noise', () => {
    const silence = new Float32Array(fftSize);
    assert(detectPitch(silence, sampleRate) === null, 'Silence should return null');

    const quiet = generateSine(110, sampleRate, fftSize, 0.002);
    assert(detectPitch(quiet, sampleRate) === null, 'Below minRms should return null');
  });

  await runner.test('detectPitch accurately detects all 6 standard guitar string frequencies', () => {
    for (const s of TUNINGS.guitar) {
      const wave = generateSine(s.frequency, sampleRate, fftSize);
      const result = detectPitch(wave, sampleRate);
      assert(result !== null, `Should detect ${s.note} (${s.frequency} Hz)`);
      const centsErr = Math.abs(centsBetween(result!.frequency, s.frequency));
      assert(
        centsErr < 2,
        `Expected ${s.note} within 2 cents, got ${result!.frequency.toFixed(2)} Hz (${centsErr.toFixed(2)} ct)`
      );
      assert(result!.clarity > 0.9, `Expected high clarity for pure sine, got ${result!.clarity}`);
    }
  });

  await runner.test('detectPitch resists octave-up errors on harmonic-rich low E2 (82.41 Hz)', () => {
    const wave = generateGuitarLikeWave(82.41, sampleRate, fftSize);
    const result = detectPitch(wave, sampleRate);
    assert(result !== null, 'Should detect harmonic-rich E2');
    const centsErr = Math.abs(centsBetween(result!.frequency, 82.41));
    assert(
      centsErr < 3,
      `Should detect fundamental 82.41 Hz (not 164.8 Hz), got ${result!.frequency.toFixed(2)} Hz`
    );
  });

  await runner.test('analyzePitch identifies flat, sharp, and in-tune states', () => {
    // Exact A2 (110 Hz) -> in-tune
    const inTune = analyzePitch(110.2, 0.98, 'guitar');
    assert(inTune.targetString.note === 'A2', 'Target should be A2');
    assert(inTune.status === 'in-tune', `Expected in-tune, got ${inTune.status}`);

    // Flat E2 (80.0 Hz, ~51 cents flat) -> flat -> tighten
    const flat = analyzePitch(80.0, 0.95, 'guitar');
    assert(flat.targetString.note === 'E2', 'Target should be E2');
    assert(flat.status === 'flat', `Expected flat, got ${flat.status}`);
    assert(flat.cents < -5, `Expected negative cents, got ${flat.cents}`);

    // Sharp G3 (200.0 Hz, ~35 cents sharp) -> sharp -> loosen
    const sharp = analyzePitch(200.0, 0.95, 'guitar');
    assert(sharp.targetString.note === 'G3', 'Target should be G3');
    assert(sharp.status === 'sharp', `Expected sharp, got ${sharp.status}`);
    assert(sharp.cents > 5, `Expected positive cents, got ${sharp.cents}`);
  });

  await runner.test('analyzePitch respects lockedStringNumber', () => {
    // 135 Hz is closer to D3 (146.83 Hz) than A2 (110 Hz), but if locked to string 5 (A2),
    // it must evaluate against A2 as sharp.
    const locked = analyzePitch(135.0, 0.95, 'guitar', 5);
    assert(locked.targetString.stringNumber === 5, 'Should lock to string 5');
    assert(locked.targetString.note === 'A2', 'Target note should be A2');
    assert(locked.status === 'sharp', '135 Hz is sharp relative to A2');
  });

  await runner.test('analyzePitch supports ukulele tuning', () => {
    const ukeA4 = analyzePitch(440.0, 0.99, 'ukulele');
    assert(ukeA4.targetString.note === 'A4', 'Should match ukulele A4');
    assert(ukeA4.status === 'in-tune', '440 Hz should be in-tune for A4');

    const ukeC4 = analyzePitch(258.0, 0.95, 'ukulele');
    assert(ukeC4.targetString.note === 'C4', 'Should match ukulele C4');
    assert(ukeC4.status === 'flat', '258 Hz should be flat for C4 (261.63 Hz)');
  });

  await runner.test('detectPitch removes DC offset before RMS and NSDF calculation', () => {
    const dcSilence = new Float32Array(fftSize).fill(0.15);
    assert(detectPitch(dcSilence, sampleRate) === null, 'DC-biased silence should return null');

    const wave = generateGuitarLikeWave(82.41, sampleRate, fftSize);
    for (let i = 0; i < wave.length; i++) {
      wave[i] += 0.12;
    }
    const result = detectPitch(wave, sampleRate);
    assert(result !== null, 'Should detect DC-biased E2');
    const centsErr = Math.abs(centsBetween(result!.frequency, 82.41));
    assert(centsErr < 3, `Expected <3 cents error with DC offset, got ${centsErr.toFixed(2)} ct`);
  });

  await runner.test('classifyTuningStatus applies hysteresis around in-tune threshold', () => {
    assert(classifyTuningStatus(4.5, null) === 'in-tune', 'Within ±5 ct enters in-tune');
    assert(classifyTuningStatus(6.0, 'flat') === 'sharp', 'Outside ±5 ct from flat is sharp');
    assert(classifyTuningStatus(6.0, 'in-tune') === 'in-tune', 'Hysteresis holds in-tune up to ±7 ct');
    assert(classifyTuningStatus(7.5, 'in-tune') === 'sharp', 'Above +7 ct exits in-tune to sharp');
    assert(classifyTuningStatus(-7.5, 'in-tune') === 'flat', 'Below -7 ct exits in-tune to flat');
  });

  await runner.test('createPitchStabilizer rejects transient spikes and syncs status with smoothed cents', () => {
    const stabilizer = createPitchStabilizer(5);
    const r1 = stabilizer.push({ frequency: 110.0, clarity: 0.96 }, 'guitar', null, 21);
    const r2 = stabilizer.push({ frequency: 110.1, clarity: 0.96 }, 'guitar', null, 21);
    // Single-frame sharp transient spike (~118 Hz, +121 cents) should be ignored by median
    const r3 = stabilizer.push({ frequency: 118.0, clarity: 0.90 }, 'guitar', null, 21);
    assert(r1.status === 'in-tune' && r2.status === 'in-tune', 'Initial frames should be in-tune');
    assert(
      r3.targetString.note === 'A2' && r3.status === 'in-tune',
      `Single-frame spike should not break A2 in-tune state (got ${r3.targetString.note} ${r3.status})`
    );
    assert(
      Math.abs(r3.cents) <= 5,
      `Smoothed cents should remain near 0 after single spike, got ${r3.cents.toFixed(2)}`
    );
  });
}
