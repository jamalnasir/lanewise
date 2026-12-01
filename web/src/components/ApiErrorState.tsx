import { ServerCrash } from "lucide-react";

export function ApiErrorState({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div className="flex flex-col items-center justify-center rounded-3xl bg-panel px-8 py-20 text-center">
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-bad shadow-card">
        <ServerCrash size={22} />
      </span>
      <p className="text-[18px] font-medium">Data could not load</p>
      <p className="mt-1 max-w-md text-[14.5px] text-muted">{message}</p>
      <pre className="mt-5 rounded-xl bg-white px-4 py-3 text-left font-mono text-[12.5px] text-ink-2 shadow-card">
        cd backend{"\n"}uv run python -m app.scripts.seed{"\n"}uv run uvicorn app.entrypoints.api:app --reload
      </pre>
    </div>
  );
}
