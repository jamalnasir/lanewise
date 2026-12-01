import { Lock, ServerCrash } from "lucide-react";
import { unstable_rethrow } from "next/navigation";

import { ApiError } from "@/lib/api";

/**
 * Error panel for pages whose data failed to load. Pages catch API errors and render this;
 * Next.js redirects (e.g. "session ended, go to sign-in") thrown by the API client would be
 * caught too, so they are re-thrown here and still take effect.
 */
export function ApiErrorState({ error }: { error: unknown }) {
  unstable_rethrow(error);
  const status = error instanceof ApiError ? error.status : -1;
  const message = error instanceof Error ? error.message : "Something went wrong.";
  const forbidden = status === 403;
  return (
    <div className="flex flex-col items-center justify-center rounded-3xl bg-panel px-8 py-20 text-center">
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-bad shadow-card">
        {forbidden ? <Lock size={22} /> : <ServerCrash size={22} />}
      </span>
      <p className="text-[18px] font-medium">{forbidden ? "You don't have access to this" : "Data could not load"}</p>
      <p className="mt-1 max-w-md text-[14.5px] text-muted">
        {forbidden ? "Ask a workspace admin if you need it." : message}
      </p>
      {status === 0 && (
        <pre className="mt-5 rounded-xl bg-white px-4 py-3 text-left font-mono text-[12.5px] text-ink-2 shadow-card">
          cd backend{"\n"}uv run alembic -n control upgrade head{"\n"}uv run python -m app.scripts.seed{"\n"}uv run
          uvicorn app.entrypoints.api:app --reload
        </pre>
      )}
    </div>
  );
}
