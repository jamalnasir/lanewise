"use client";

import { Check, Copy } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { LANGS, type Lang, type Samples } from "./samples";

const KEY = "lw_docs_lang";
const EVENT = "lw-docs-lang";

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(EVENT, cb);
  };
}

/** The reader's language, shared by every sample on the page and remembered between visits. */
function useLang(): [Lang | null, (l: Lang) => void] {
  const lang = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(KEY) as Lang | null,
    () => null,
  );
  const set = (l: Lang) => {
    localStorage.setItem(KEY, l);
    window.dispatchEvent(new Event(EVENT));
  };
  return [lang, set];
}

/** One sample in several languages, with tabs and a copy button. */
export function CodeTabs({ samples, scroll = false }: { samples: Samples; scroll?: boolean }) {
  const [chosen, setLang] = useLang();
  const [copied, setCopied] = useState(false);
  const available = LANGS.filter((l) => samples[l.id]);
  const current = available.find((l) => l.id === chosen) ?? available[0]!;
  const code = samples[current.id]!;
  return (
    <div className="my-4 overflow-hidden rounded-2xl bg-ink text-white">
      <div className="flex items-center gap-2 border-b border-white/10 pr-2 pl-2">
        <div role="tablist" aria-label="Language" className="flex min-w-0 flex-1 overflow-x-auto">
          {available.map((l) => (
            <button
              key={l.id}
              type="button"
              role="tab"
              aria-selected={l.id === current.id}
              onClick={() => setLang(l.id)}
              className={`relative h-10 shrink-0 px-3 text-[12px] font-medium transition ${
                l.id === current.id ? "text-white" : "text-white/50 hover:text-white/80"
              }`}
            >
              {l.label}
              {l.id === current.id && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-lime" />}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(code).catch(() => undefined);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-white/60 hover:bg-white/10 hover:text-white"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className={`overflow-x-auto p-4 font-mono text-[12.5px] leading-[1.65] ${scroll ? "max-h-[460px] overflow-y-auto" : ""}`}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
