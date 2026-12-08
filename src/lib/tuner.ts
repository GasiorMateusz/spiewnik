import type { Instrument } from '../types';

export interface TuningString {
  /** 1-based string number (1 = highest pitch / thinnest string) */
  stringNumber: number;
  /** Standard note label, e.g. 'E2', 'A2', 'B3' */
  note: string;
  /** Target fundamental frequency in Hz */
  frequency: number;
}

export type TuningStatus = 'in-tune' | 'flat' | 'sharp';

export interface PitchDetectionResult {
  frequency: number;
  clarity: number;
}

export interface TunerAnalysis {
  frequency: number;
  clarity: number;
  targetString: TuningString;
  /** Signed offset in cents: negative = flat (too low), positive = sharp (too high) */
  cents: number;
  status: TuningStatus;
}

export const IN_TUNE_CENTS_THRESHOLD = 5;
export const IN_TUNE_HYSTERESIS_CENTS = 7;

export const TUNINGS: Record<Instrument, readonly TuningString[]> = {
  guitar: [
    { stringNumber: 6, note: 'E2', frequency: 82.41 },
    { stringNumber: 5, note: 'A2', frequency: 110.0 },
    { stringNumber: 4, note: 'D3', frequency: 146.83 },
    { stringNumber: 3, note: 'G3', frequency: 196.0 },
    { stringNumber: 2, note: 'B3', frequency: 246.94 },
    { stringNumber: 1, note: 'E4', frequency: 329.63 },
  ],
  ukulele: [
    { stringNumber: 4, note: 'G4', frequency: 392.0 },
    { stringNumber: 3, note: 'C4', frequency: 261.63 },
    { stringNumber: 2, note: 'E4', frequency: 329.63 },
    { stringNumber: 1, note: 'A4', frequency: 440.0 },
  ],
};

export interface DetectPitchOptions {
  minRms?: number;
  minClarity?: number;
  minFrequency?: number;
  maxFrequency?: number;
  /** MPM key-maximum threshold relative to global peak (default 0.92) */
  cutoff?: number;
}

/**
 * Computes Root Mean Square (RMS) amplitude of an audio buffer.
 */
export function computeRms(buffer: Float32Array): number {
  if (buffer.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const sample = buffer[i];
    sum += sample * sample;
  }
  return Math.sqrt(sum / buffer.length);
}

/**
 * Detects fundamental pitch in Hz using the McLeod Pitch Method (NSDF + parabolic interpolation).
 * Returns null for silence, noise, or out-of-range frequencies.
 */
export function detectPitch(
  buffer: Float32Array,
  sampleRate: number,
  options: DetectPitchOptions = {}
): PitchDetectionResult | null {
  const {
    minRms = 0.01,
    minClarity = 0.8,
    minFrequency = 55,
    maxFrequency = 1000,
    cutoff = 0.92,
  } = options;

  if (buffer.length < 64 || sampleRate <= 0) {
    return null;
  }

  // Remove DC offset so microphone bias does not skew NSDF or RMS gating
  let mean = 0;
  for (let i = 0; i < buffer.length; i++) {
    mean += buffer[i];
  }
  mean /= buffer.length;

  let signal = buffer;
  if (Math.abs(mean) > 1e-6) {
    const centered = new Float32Array(buffer.length);
    for (let i = 0; i < buffer.length; i++) {
      centered[i] = buffer[i] - mean;
    }
    signal = centered;
  }

  if (computeRms(signal) < minRms) {
    return null;
  }

  const maxLag = Math.min(Math.floor(signal.length / 2), Math.ceil(sampleRate / minFrequency));
  const minLag = Math.max(2, Math.floor(sampleRate / maxFrequency));

  if (maxLag <= minLag + 2) {
    return null;
  }

  const nsdf = new Float32Array(maxLag + 1);
  for (let tau = 0; tau <= maxLag; tau++) {
    let acf = 0;
    let divisor = 0;
    const limit = signal.length - tau;
    for (let i = 0; i < limit; i++) {
      const a = signal[i];
      const b = signal[i + tau];
      acf += a * b;
      divisor += a * a + b * b;
    }
    nsdf[tau] = divisor > 0 ? (2 * acf) / divisor : 0;
  }

  // Collect key maxima (highest peak in each positive lobe after the initial tau=0 lobe)
  const keyMaxima: Array<{ tau: number; value: number }> = [];
  let inPositiveLobe = false;
  let passedFirstZeroCrossing = false;
  let currentMaxTau = 0;
  let currentMaxVal = -Infinity;

  for (let tau = 1; tau <= maxLag; tau++) {
    const val = nsdf[tau];

    if (!passedFirstZeroCrossing) {
      if (val <= 0) {
        passedFirstZeroCrossing = true;
      }
      continue;
    }

    if (val > 0) {
      if (!inPositiveLobe) {
        inPositiveLobe = true;
        currentMaxTau = tau;
        currentMaxVal = val;
      } else if (val > currentMaxVal) {
        currentMaxTau = tau;
        currentMaxVal = val;
      }
    } else if (inPositiveLobe) {
      keyMaxima.push({ tau: currentMaxTau, value: currentMaxVal });
      inPositiveLobe = false;
    }
  }

  if (inPositiveLobe) {
    keyMaxima.push({ tau: currentMaxTau, value: currentMaxVal });
  }

  if (keyMaxima.length === 0) {
    return null;
  }

  let globalMax = -Infinity;
  for (const peak of keyMaxima) {
    if (peak.value > globalMax) {
      globalMax = peak.value;
    }
  }

  if (globalMax < minClarity) {
    return null;
  }

  const threshold = globalMax * cutoff;
  const chosen = keyMaxima.find((peak) => peak.value >= threshold);
  if (!chosen || chosen.tau < minLag) {
    return null;
  }

  // Parabolic interpolation around chosen.tau for sub-sample precision
  let refinedTau = chosen.tau;
  if (chosen.tau > 0 && chosen.tau < maxLag) {
    const y0 = nsdf[chosen.tau - 1];
    const y1 = nsdf[chosen.tau];
    const y2 = nsdf[chosen.tau + 1];
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) > 1e-12) {
      const delta = (y0 - y2) / denom;
      if (Math.abs(delta) < 1) {
        refinedTau += delta;
      }
    }
  }

  const frequency = sampleRate / refinedTau;
  if (!Number.isFinite(frequency) || frequency < minFrequency || frequency > maxFrequency) {
    return null;
  }

  return {
    frequency,
    clarity: Math.min(1, Math.max(0, chosen.value)),
  };
}

/**
 * Computes signed offset in cents between a measured frequency and a target frequency.
 */
export function centsBetween(frequency: number, targetFrequency: number): number {
  return 1200 * Math.log2(frequency / targetFrequency);
}

/**
 * Classifies cents deviation into a tuning status with optional hysteresis
 * to prevent rapid flickering at the ±5 cent boundary.
 */
export function classifyTuningStatus(
  cents: number,
  previousStatus: TuningStatus | null = null
): TuningStatus {
  const threshold =
    previousStatus === 'in-tune' ? IN_TUNE_HYSTERESIS_CENTS : IN_TUNE_CENTS_THRESHOLD;
  if (cents < -threshold) return 'flat';
  if (cents > threshold) return 'sharp';
  return 'in-tune';
}

/**
 * Finds the closest string in an instrument's tuning for a given frequency,
 * or evaluates against a locked target string if provided.
 */
export function analyzePitch(
  frequency: number,
  clarity: number,
  instrument: Instrument,
  lockedStringNumber: number | null = null
): TunerAnalysis {
  const strings = TUNINGS[instrument];
  let targetString = strings[0];

  if (lockedStringNumber !== null) {
    const locked = strings.find((s) => s.stringNumber === lockedStringNumber);
    if (locked) {
      targetString = locked;
    }
  } else {
    let minAbsCents = Infinity;
    for (const s of strings) {
      const absCents = Math.abs(centsBetween(frequency, s.frequency));
      if (absCents < minAbsCents) {
        minAbsCents = absCents;
        targetString = s;
      }
    }
  }

  const cents = centsBetween(frequency, targetString.frequency);
  const status = classifyTuningStatus(cents);

  return {
    frequency,
    clarity,
    targetString,
    cents,
    status,
  };
}

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export interface PitchStabilizer {
  push: (
    result: PitchDetectionResult,
    instrument: Instrument,
    lockedStringNumber: number | null,
    dtMs?: number
  ) => TunerAnalysis;
  reset: () => void;
}

/**
 * Stabilizes live pitch readings using a median filter (rejects transient/octave spikes),
 * exponential cents smoothing, and hysteresis-backed status classification.
 */
export function createPitchStabilizer(windowSize = 5): PitchStabilizer {
  let freqWindow: number[] = [];
  let smoothedCents: number | null = null;
  let lastStatus: TuningStatus | null = null;
  let lastStringNumber: number | null = null;

  const reset = () => {
    freqWindow = [];
    smoothedCents = null;
    lastStatus = null;
    lastStringNumber = null;
  };

  const push = (
    result: PitchDetectionResult,
    instrument: Instrument,
    lockedStringNumber: number | null,
    dtMs = 21
  ): TunerAnalysis => {
    if (freqWindow.length > 0) {
      const currentMedian = medianOf(freqWindow);
      if (Math.abs(result.frequency - currentMedian) / currentMedian > 0.12) {
        freqWindow = [];
        smoothedCents = null;
        lastStatus = null;
      }
    }

    freqWindow.push(result.frequency);
    if (freqWindow.length > windowSize) {
      freqWindow.shift();
    }

    const medianFreq = medianOf(freqWindow);
    const base = analyzePitch(medianFreq, result.clarity, instrument, lockedStringNumber);

    if (lastStringNumber !== null && lastStringNumber !== base.targetString.stringNumber) {
      smoothedCents = null;
      lastStatus = null;
    }
    lastStringNumber = base.targetString.stringNumber;

    const clampedDt = Math.min(80, Math.max(8, dtMs));
    const alpha = 1 - Math.exp(-clampedDt / 120);
    smoothedCents =
      smoothedCents === null ? base.cents : smoothedCents + (base.cents - smoothedCents) * alpha;

    const status = classifyTuningStatus(smoothedCents, lastStatus);
    lastStatus = status;

    return {
      ...base,
      cents: smoothedCents,
      status,
    };
  };

  return { push, reset };
}
