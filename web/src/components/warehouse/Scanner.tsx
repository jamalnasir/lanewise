"use client";

import { Camera, CameraOff, ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
type DetectorClass = new (options?: { formats?: string[] }) => Detector;

/**
 * Where scans come in. Handheld and ring scanners type the code and press Enter, so a focused
 * text box is all they need (it also takes a typed SKU). Phones and tablets whose browser can
 * read barcodes (Chrome on Android and desktop) get a camera button as well.
 */
export function Scanner({
  onScan,
  busy,
  placeholder = "Scan a barcode or type a SKU",
}: {
  onScan: (code: string) => Promise<void> | void;
  busy?: boolean;
  placeholder?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [value, setValue] = useState("");
  const [camera, setCamera] = useState(false);
  const [canCamera, setCanCamera] = useState(false);
  const [cameraError, setCameraError] = useState("");

  useEffect(() => {
    // After mounting: whether this browser reads barcodes is only known in the browser.
    const id = requestAnimationFrame(() => setCanCamera("BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);

  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let last = "";
    let lastAt = 0;
    const Detector = (window as unknown as { BarcodeDetector: DetectorClass }).BarcodeDetector;
    const detector = new Detector();
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!video.current || stopped) return;
        video.current.srcObject = stream;
        await video.current.play();
        while (!stopped) {
          const codes = await detector.detect(video.current).catch(() => []);
          const code = codes[0]?.rawValue;
          // The same code is held in view for a while: count it once per 1.5 s.
          if (code && (code !== last || Date.now() - lastAt > 1500)) {
            last = code;
            lastAt = Date.now();
            await onScan(code);
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setCameraError("The camera isn't available: allow it in the browser, or use a scanner.");
        setCamera(false);
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [camera, onScan]);

  return (
    <div className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const code = value.trim();
          if (!code) return;
          setValue("");
          await onScan(code);
          input.current?.focus();
        }}
      >
        <div className="relative flex-1">
          <ScanLine size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-brand" />
          <input
            ref={input}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={placeholder}
            aria-label="Scan"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={busy}
            className="h-12 w-full rounded-2xl border border-line-strong bg-white pr-3 pl-11 font-mono text-[15px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
          />
        </div>
        {canCamera && (
          <button
            type="button"
            onClick={() => {
              setCameraError("");
              setCamera((c) => !c);
            }}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-line-strong bg-white hover:bg-panel"
            aria-label={camera ? "Stop the camera" : "Scan with the camera"}
          >
            {camera ? <CameraOff size={18} /> : <Camera size={18} />}
          </button>
        )}
      </form>
      {camera && <video ref={video} muted playsInline className="aspect-video w-full rounded-2xl bg-ink object-cover" />}
      {cameraError && <p className="text-[12px] text-warn">{cameraError}</p>}
    </div>
  );
}
