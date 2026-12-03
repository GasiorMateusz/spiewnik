import { useEffect, useRef, useState } from 'react';

interface FaceDetectorInstance {
  detect: (image: HTMLVideoElement) => Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
}

interface FaceDetectorConstructor {
  new (options?: { fastMode?: boolean; maxDetectedFaces?: number }): FaceDetectorInstance;
}

export interface UseLookingAtScreenResult {
  isSupported: boolean;
  isActive: boolean;
  isLooking: boolean;
  error: string | null;
}

const POLL_INTERVAL_MS = 350;
const MISS_THRESHOLD = 2;

export function isFaceDetectorSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'FaceDetector' in window &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

/**
 * Detects whether a face is visible in front of the screen via webcam + browser FaceDetector API.
 * Runs 100% locally/offline when supported by the browser.
 * ponytail: uses FaceDetector presence (not eye-gaze vectors) with 350ms polling; swap for MediaPipe FaceLandmarker if cross-browser gaze is needed.
 */
export function useLookingAtScreen(enabled: boolean): UseLookingAtScreenResult {
  const [isSupported, setIsSupported] = useState<boolean>(() => isFaceDetectorSupported());
  const [isActive, setIsActive] = useState<boolean>(false);
  const [isLooking, setIsLooking] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const missCountRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled) {
      setIsActive(false);
      setIsLooking(false);
      setError(null);
      missCountRef.current = 0;
      return;
    }

    if (!isFaceDetectorSupported()) {
      setIsSupported(false);
      setError('Przeglądarka nie obsługuje FaceDetector API.');
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let video: HTMLVideoElement | null = null;
    let timerId: ReturnType<typeof setInterval> | null = null;
    let detecting = false;

    const cleanup = () => {
      cancelled = true;
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      if (video) {
        video.pause();
        video.srcObject = null;
        video = null;
      }
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
        stream = null;
      }
      setIsActive(false);
      setIsLooking(false);
      missCountRef.current = 0;
    };

    const start = async () => {
      try {
        const FaceDetectorCtor = (window as unknown as { FaceDetector: FaceDetectorConstructor }).FaceDetector;
        const detector = new FaceDetectorCtor({ fastMode: true, maxDetectedFaces: 1 });

        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } },
          audio: false,
        });

        if (cancelled) {
          mediaStream.getTracks().forEach((track) => track.stop());
          return;
        }

        stream = mediaStream;
        video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = mediaStream;
        await video.play();

        if (cancelled) {
          cleanup();
          return;
        }

        setError(null);
        setIsActive(true);

        timerId = setInterval(async () => {
          if (cancelled || detecting || !video || video.readyState < 2) return;
          detecting = true;
          try {
            const faces = await detector.detect(video);
            if (cancelled) return;
            if (faces.length > 0) {
              missCountRef.current = 0;
              setIsLooking(true);
            } else {
              missCountRef.current += 1;
              if (missCountRef.current >= MISS_THRESHOLD) {
                setIsLooking(false);
              }
            }
          } catch (err: unknown) {
            if (cancelled) return;
            if (err instanceof DOMException && err.name === 'NotSupportedError') {
              setIsSupported(false);
              setError('FaceDetector nie jest obsługiwany na tym urządzeniu.');
            } else {
              setError('Błąd wykrywania twarzy.');
            }
            cleanup();
          } finally {
            detecting = false;
          }
        }, POLL_INTERVAL_MS);
      } catch (err: unknown) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setError('Brak uprawnień do kamery.');
        } else if (name === 'NotFoundError') {
          setError('Nie znaleziono kamery.');
        } else if (name === 'NotSupportedError') {
          setIsSupported(false);
          setError('FaceDetector nie jest obsługiwany na tym urządzeniu.');
        } else {
          setError('Nie udało się uruchomić kamery.');
        }
        cleanup();
      }
    };

    start();

    return cleanup;
  }, [enabled]);

  return { isSupported, isActive, isLooking, error };
}
