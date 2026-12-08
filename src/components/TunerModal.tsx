import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Instrument } from '../types';
import {
  createPitchStabilizer,
  detectPitch,
  TUNINGS,
  type PitchStabilizer,
  type TunerAnalysis,
} from '../lib/tuner';
import { createTunerWorkletUrl, TUNER_BUFFER_SIZE } from '../lib/tunerWorklet';
import { MicIcon, TuningForkIcon, XIcon } from './Icons';

export interface TunerModalProps {
  isOpen: boolean;
  onClose: () => void;
  instrument: Instrument;
  onInstrumentChange: (instrument: Instrument) => void;
  theme?: 'dark' | 'light';
}

type MicState = 'idle' | 'requesting' | 'listening' | 'error';

const HOLD_MS = 1200;
const MAX_DISPLAY_CENTS = 50;

export const TunerModal: React.FC<TunerModalProps> = ({
  isOpen,
  onClose,
  instrument,
  onInstrumentChange,
  theme = 'dark',
}) => {
  const isDark = theme === 'dark';
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [micState, setMicState] = useState<MicState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lockedString, setLockedString] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<TunerAnalysis | null>(null);

  // Refs for audio lifecycle and animation loop
  const instrumentRef = useRef<Instrument>(instrument);
  const lockedStringRef = useRef<number | null>(lockedString);
  instrumentRef.current = instrument;
  lockedStringRef.current = lockedString;

  const stopAudioRef = useRef<(() => void) | null>(null);
  const stabilizerRef = useRef<PitchStabilizer | null>(null);

  // Reset locked string when switching instrument
  useEffect(() => {
    setLockedString(null);
    setAnalysis(null);
    stabilizerRef.current?.reset();
  }, [instrument]);

  // Reset stabilizer when locking/unlocking a specific string
  useEffect(() => {
    stabilizerRef.current?.reset();
  }, [lockedString]);

  const startListening = useCallback(async () => {
    stopAudioRef.current?.();
    stopAudioRef.current = null;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setMicState('error');
      setErrorMessage('Twoja przeglądarka nie obsługuje dostępu do mikrofonu.');
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtx) {
      setMicState('error');
      setErrorMessage('Brak obsługi Web Audio API w tej przeglądarce.');
      return;
    }

    setMicState('requesting');
    setErrorMessage(null);

    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let workletNode: AudioWorkletNode | null = null;
    let silentGain: GainNode | null = null;

    const cleanup = () => {
      cancelled = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (workletNode) {
        workletNode.port.onmessage = null;
        workletNode.disconnect();
        workletNode = null;
      }
      if (silentGain) {
        silentGain.disconnect();
        silentGain = null;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        stream = null;
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
      }
      stabilizerRef.current = null;
    };

    stopAudioRef.current = cleanup;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      if (cancelled) {
        cleanup();
        return;
      }

      audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const stabilizer = createPitchStabilizer(5);
      stabilizerRef.current = stabilizer;

      let lastFrameAt = performance.now();
      let lastDetectedAt = 0;

      const processWindow = (windowBuffer: Float32Array, sampleRate: number) => {
        if (cancelled) return;
        const now = performance.now();
        const dt = now - lastFrameAt;
        lastFrameAt = now;

        const result = detectPitch(windowBuffer, sampleRate);
        if (result) {
          lastDetectedAt = now;
          const stabilized = stabilizer.push(
            result,
            instrumentRef.current,
            lockedStringRef.current,
            dt
          );
          setAnalysis(stabilized);
        } else if (lastDetectedAt > 0 && now - lastDetectedAt > HOLD_MS) {
          stabilizer.reset();
          lastDetectedAt = 0;
          setAnalysis(null);
        }
      };

      let usingWorklet = false;
      if (audioCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        const workletUrl = createTunerWorkletUrl();
        try {
          await audioCtx.audioWorklet.addModule(workletUrl);
          if (cancelled) {
            cleanup();
            return;
          }
          workletNode = new AudioWorkletNode(audioCtx, 'tuner-ring-processor');
          silentGain = audioCtx.createGain();
          silentGain.gain.value = 0;

          workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
            if (!audioCtx) return;
            processWindow(event.data, audioCtx.sampleRate);
          };

          source.connect(workletNode);
          workletNode.connect(silentGain);
          silentGain.connect(audioCtx.destination);
          usingWorklet = true;
        } catch {
          // Fallback to AnalyserNode if AudioWorklet is blocked (e.g. non-secure context)
          usingWorklet = false;
        } finally {
          URL.revokeObjectURL(workletUrl);
        }
      }

      setMicState('listening');

      if (!usingWorklet) {
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = TUNER_BUFFER_SIZE;
        source.connect(analyser);

        const buffer = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (cancelled || !audioCtx) return;
          analyser.getFloatTimeDomainData(buffer);
          processWindow(buffer, audioCtx.sampleRate);
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      }
    } catch (err) {
      cleanup();
      if (cancelled) return;

      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMessage('Brak zgody na użycie mikrofonu. Zezwól na dostęp w ustawieniach przeglądarki.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setErrorMessage('Nie znaleziono mikrofonu w urządzeniu.');
      } else {
        setErrorMessage('Nie udało się uruchomić mikrofonu.');
      }
      setMicState('error');
    }
  }, []);

  // Sync open/close state with native dialog & microphone lifecycle
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      startListening();
    } else {
      stopAudioRef.current?.();
      stopAudioRef.current = null;
      setMicState('idle');
      setAnalysis(null);
      if (dialog.open) {
        dialog.close();
      }
    }

    return () => {
      stopAudioRef.current?.();
      stopAudioRef.current = null;
    };
  }, [isOpen, startListening]);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialogRef.current) {
      onClose();
    }
  };

  const handleDialogClose = () => {
    if (isOpen) {
      onClose();
    }
  };

  const strings = TUNINGS[instrument];
  const clampedCents = analysis
    ? Math.max(-MAX_DISPLAY_CENTS, Math.min(MAX_DISPLAY_CENTS, analysis.cents))
    : 0;
  // Convert [-50, +50] cents to [0%, 100%] position on meter
  const meterPercent = ((clampedCents + MAX_DISPLAY_CENTS) / (2 * MAX_DISPLAY_CENTS)) * 100;

  const statusColor = !analysis
    ? isDark
      ? 'text-neutral-400'
      : 'text-neutral-500'
    : analysis.status === 'in-tune'
      ? 'text-emerald-400'
      : analysis.status === 'flat'
        ? 'text-amber-400'
        : 'text-rose-400';

  const indicatorDotClass = !analysis
    ? 'bg-neutral-500'
    : analysis.status === 'in-tune'
      ? 'bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.85)]'
      : analysis.status === 'flat'
        ? 'bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.7)]'
        : 'bg-rose-400 shadow-[0_0_10px_rgba(251,113,133,0.7)]';

  const formattedCents = analysis
    ? `${analysis.cents > 0 ? '+' : ''}${Math.round(analysis.cents)} ct`
    : '—';

  return (
    <dialog
      ref={dialogRef}
      onClick={handleBackdropClick}
      onClose={handleDialogClose}
      aria-label="Stroik gitarowy"
      className="m-auto p-0 bg-transparent rounded-2xl max-w-sm w-[calc(100%-2rem)] border-0 shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-xs outline-none"
    >
      <div
        className={`rounded-2xl border p-5 flex flex-col gap-4 ${
          isDark
            ? 'bg-neutral-900 border-neutral-800 text-neutral-100'
            : 'bg-white border-neutral-200 text-neutral-900'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TuningForkIcon className="w-5 h-5 text-amber-500" />
            <h2 className="text-lg font-bold tracking-tight">Stroik</h2>
          </div>

          <div className="flex items-center gap-2">
            <div
              className={`flex items-center rounded-lg border p-0.5 text-xs font-medium ${
                isDark
                  ? 'bg-neutral-950 border-neutral-800'
                  : 'bg-neutral-100 border-neutral-300'
              }`}
            >
              <button
                type="button"
                onClick={() => onInstrumentChange('guitar')}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  instrument === 'guitar'
                    ? 'bg-amber-500 text-neutral-950 font-semibold'
                    : isDark
                      ? 'text-neutral-400 hover:text-neutral-200'
                      : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                Gitara
              </button>
              <button
                type="button"
                onClick={() => onInstrumentChange('ukulele')}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  instrument === 'ukulele'
                    ? 'bg-amber-500 text-neutral-950 font-semibold'
                    : isDark
                      ? 'text-neutral-400 hover:text-neutral-200'
                      : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                Ukulele
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Zamknij stroik"
              className={`p-2 rounded-lg transition cursor-pointer min-w-[40px] min-h-[40px] flex items-center justify-center ${
                isDark
                  ? 'text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800'
                  : 'text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100'
              }`}
            >
              <XIcon className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Error state */}
        {micState === 'error' && errorMessage ? (
          <div
            className={`rounded-xl border p-4 flex flex-col items-center gap-3 text-center ${
              isDark
                ? 'bg-rose-950/30 border-rose-900/50 text-rose-200'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <MicIcon className="w-7 h-7 text-rose-500" />
            <p className="text-sm">{errorMessage}</p>
            <button
              type="button"
              onClick={startListening}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 text-sm font-semibold transition cursor-pointer min-h-[44px]"
            >
              Spróbuj ponownie
            </button>
          </div>
        ) : (
          <>
            {/* Note & Frequency Readout */}
            <div
              className={`rounded-xl border p-4 flex flex-col items-center gap-2 ${
                isDark
                  ? 'bg-neutral-950/70 border-neutral-800'
                  : 'bg-neutral-50 border-neutral-200'
              }`}
            >
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-neutral-500">
                <span
                  className={`inline-block w-2 h-2 rounded-full ${
                    micState === 'listening'
                      ? analysis
                        ? 'bg-emerald-400'
                        : 'bg-amber-500 animate-pulse'
                      : 'bg-neutral-500'
                  }`}
                />
                <span>
                  {analysis
                    ? `Struna ${analysis.targetString.stringNumber}`
                    : lockedString !== null
                      ? `Zablokowana struna ${lockedString}`
                      : 'Tryb automatyczny'}
                </span>
              </div>

              <div className={`text-5xl font-extrabold tracking-tight tabular-nums ${statusColor}`}>
                {analysis
                  ? analysis.targetString.note
                  : lockedString !== null
                    ? strings.find((s) => s.stringNumber === lockedString)?.note ?? '—'
                    : '—'}
              </div>

              <div className="flex items-center gap-3 text-xs tabular-nums text-neutral-500">
                <span>{analysis ? `${analysis.frequency.toFixed(1)} Hz` : '0.0 Hz'}</span>
                <span>•</span>
                <span>{formattedCents}</span>
              </div>

              {/* Tuning Meter (-50 to +50 cents) */}
              <div className="w-full mt-2">
                <div className="flex justify-between text-[11px] font-medium text-neutral-500 mb-1.5 px-0.5">
                  <span>Za nisko</span>
                  <span className="text-emerald-500 font-semibold">0</span>
                  <span>Za wysoko</span>
                </div>
                <div
                  className={`relative h-5 rounded-full overflow-hidden border ${
                    isDark
                      ? 'bg-neutral-900 border-neutral-800'
                      : 'bg-neutral-200 border-neutral-300'
                  }`}
                >
                  {/* Center in-tune zone (±5 cents = 10% width centered at 50%) */}
                  <div
                    className="absolute top-0 bottom-0 left-[45%] w-[10%] bg-emerald-500/20 border-x border-emerald-500/40"
                    aria-hidden="true"
                  />
                  {/* Center tick */}
                  <div
                    className="absolute top-0 bottom-0 left-1/2 -translate-x-px w-0.5 bg-emerald-500/60"
                    aria-hidden="true"
                  />
                  {/* Moving needle / dot */}
                  {analysis && (
                    <div
                      className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full transition-[left] duration-75 ${indicatorDotClass}`}
                      style={{ left: `${meterPercent}%` }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              </div>
            </div>

            {/* String Selector (optional manual lock) */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs text-neutral-500">
                <span>Struny ({instrument === 'guitar' ? 'E A D G B E' : 'G C E A'})</span>
                {lockedString !== null && (
                  <button
                    type="button"
                    onClick={() => setLockedString(null)}
                    className="text-amber-500 hover:text-amber-400 font-medium cursor-pointer"
                  >
                    Auto
                  </button>
                )}
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {strings.map((s) => {
                  const isLocked = lockedString === s.stringNumber;
                  const isDetected =
                    lockedString === null && analysis?.targetString.stringNumber === s.stringNumber;
                  const isInTuneDetected = isDetected && analysis?.status === 'in-tune';

                  return (
                    <button
                      key={s.stringNumber}
                      type="button"
                      onClick={() =>
                        setLockedString((prev) => (prev === s.stringNumber ? null : s.stringNumber))
                      }
                      className={`min-h-[44px] rounded-lg border text-xs font-semibold flex flex-col items-center justify-center transition cursor-pointer ${
                        isLocked
                          ? 'bg-amber-500 text-neutral-950 border-amber-400'
                          : isInTuneDetected
                            ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/50'
                            : isDetected
                              ? 'bg-amber-500/20 text-amber-400 border-amber-500/50'
                              : isDark
                                ? 'bg-neutral-800/70 border-neutral-800 text-neutral-300 hover:bg-neutral-800'
                                : 'bg-neutral-100 border-neutral-200 text-neutral-700 hover:bg-neutral-200'
                      }`}
                      title={`Struna ${s.stringNumber}: ${s.note} (${s.frequency.toFixed(1)} Hz)`}
                    >
                      <span className="text-[10px] opacity-70">{s.stringNumber}</span>
                      <span>{s.note}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
};
