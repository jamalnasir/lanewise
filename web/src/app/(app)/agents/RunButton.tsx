"use client";

import { RefreshCw } from "lucide-react";
import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { runAgentsAction } from "./actions";

export function RunButton({ agent, label = "Run agents now", size }: { agent?: string; label?: string; size?: "sm" }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant={size ? "outline" : "primary"}
      size={size}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await runAgentsAction(agent);
          toast(r.ok ? r.message : "Couldn't run the agents", r.ok ? undefined : r.error);
        })
      }
    >
      <RefreshCw size={size ? 14 : 16} className={pending ? "animate-spin" : undefined} />
      {pending ? "Running…" : label}
    </Button>
  );
}
