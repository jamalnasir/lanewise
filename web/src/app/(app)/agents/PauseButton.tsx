"use client";

import { Pause, Play } from "lucide-react";
import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { pauseAgentsAction } from "./actions";

/** The master switch. While paused, neither the 15-minute runs nor Run now do anything. */
export function PauseButton({ paused }: { paused: boolean }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant={paused ? "primary" : "dark"}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await pauseAgentsAction(!paused);
          toast(r.ok ? r.message : "Couldn't change that", r.ok ? undefined : r.error);
        })
      }
    >
      {paused ? <Play size={16} /> : <Pause size={16} />}
      {paused ? "Resume all agents" : "Pause all agents"}
    </Button>
  );
}
