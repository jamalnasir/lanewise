"use client";

import { Camera, Trash2 } from "lucide-react";
import { useRef, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";

import { deleteDriverPhotoAction, uploadDriverPhotoAction } from "@/app/(app)/drivers/actions";
import { deleteVehiclePhotoAction, uploadVehiclePhotoAction } from "@/app/(app)/vehicles/actions";

/** Upload, replace or remove the vehicle's photo; it then shows wherever this truck is pictured. */
export function VehiclePhotoEditor({
  id,
  code,
  hasPhoto,
  compact,
  className,
  of = "vehicle",
}: {
  id: string;
  code: string;
  hasPhoto: boolean;
  compact?: boolean;
  className?: string;
  /** Whose photo: a vehicle's picture or a driver's headshot. */
  of?: "vehicle" | "driver";
}) {
  const uploadAction = of === "driver" ? uploadDriverPhotoAction : uploadVehiclePhotoAction;
  const deleteAction = of === "driver" ? deleteDriverPhotoAction : deleteVehiclePhotoAction;
  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();

  const upload = (file: File) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return toast("Use a JPEG, PNG or WebP photo");
    if (file.size > 8 * 1024 * 1024) return toast("The photo must be 8 MB or smaller");
    const form = new FormData();
    form.set("photo", file);
    start(async () => {
      const r = await uploadAction(id, form);
      toast(r.ok ? `Photo saved for ${code}` : "Couldn't save the photo", r.ok ? "It shows wherever they appear: loads, tracking and the overview." : r.error);
    });
  };

  return (
    // z-[2]: above a card's full-card link, so the buttons stay clickable.
    <div className={className ?? "absolute top-3 right-3 z-[2] flex items-center gap-1.5"}>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) upload(f);
        }}
      />
      <button
        type="button"
        disabled={pending}
        onClick={() => input.current?.click()}
        aria-label={`${hasPhoto ? "Replace" : "Upload"} the photo of ${code}`}
        title={hasPhoto ? "Replace photo" : "Upload photo"}
        className={
          compact
            ? "flex h-8 items-center gap-1.5 rounded-full bg-white/90 px-2.5 text-[12px] font-medium shadow-card backdrop-blur hover:bg-white disabled:opacity-60"
            : "flex h-8 items-center gap-1.5 rounded-full bg-white/90 px-3 text-[12px] font-medium shadow-card backdrop-blur hover:bg-white disabled:opacity-60"
        }
      >
        <Camera size={14} /> {pending ? "Saving…" : compact ? (hasPhoto ? "" : "Photo") : hasPhoto ? "Replace photo" : "Upload photo"}
      </button>
      {hasPhoto && (
        <button
          type="button"
          disabled={pending}
          aria-label={`Remove the photo of ${code}`}
          title="Remove photo"
          onClick={() =>
            confirm(`Remove the photo of ${code}?`) &&
            start(async () => {
              const r = await deleteAction(id);
              toast(r.ok ? "Photo removed" : "Couldn't remove it", r.ok ? undefined : r.error);
            })
          }
          className="flex size-8 items-center justify-center rounded-full bg-white/90 text-muted shadow-card hover:bg-white hover:text-bad disabled:opacity-60"
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}
