"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** A dark code sample with its language and a copy button. */
export function CodeBlock({ code, lang, wrap = false }: { code: string; lang: string; wrap?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group my-4 overflow-hidden rounded-2xl bg-ink text-white">
      <div className="flex h-9 items-center justify-between border-b border-white/10 px-4">
        <span className="font-mono text-[11px] tracking-wide text-white/50 uppercase">{lang}</span>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(code).catch(() => undefined);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-white/60 hover:bg-white/10 hover:text-white"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className={`overflow-x-auto p-4 font-mono text-[12.5px] leading-[1.65] ${wrap ? "break-all whitespace-pre-wrap" : ""}`}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
