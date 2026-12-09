"use client";

import clsx from "clsx";
import { Building2, Check, ChevronsUpDown, LogOut, Settings, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

import { signOutAction, switchWorkspaceAction } from "@/app/actions/session";
import { Avatar } from "@/components/ui";
import { BRAND } from "@/lib/config";
import { roleLabel } from "@/lib/roles";

export type ProfileMenuProps = {
  user: { name: string; email: string };
  role: string;
  workspace: { id: string; name: string };
  workspaces: { id: string; name: string; role: string }[];
};

export function ProfileMenu({ user, role, workspace, workspaces }: ProfileMenuProps) {
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const item = "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] hover:bg-panel";

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Your profile: ${user.name}, ${roleLabel(role)}`}
        className={clsx(
          "flex w-full cursor-pointer items-center gap-3 rounded-2xl p-1 pr-2 text-left hover:bg-white/70 focus-visible:outline-2 focus-visible:outline-brand",
          open && "bg-white/70",
        )}
      >
        <span className="shrink-0 rounded-full ring-2 ring-white">
          <Avatar name={user.name} size={40} />
        </span>
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-[13px] font-medium">{user.name}</span>
          <span className="block truncate text-[11.5px] text-muted">{roleLabel(role)}</span>
        </span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute bottom-0 left-full z-50 ml-3 w-[300px] rounded-2xl bg-white p-2 shadow-pop animate-[menu-in_.15s_ease-out]"
        >
          <div className="flex items-center gap-3 px-3 pt-2 pb-3">
            <Avatar name={user.name} size={42} />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[14px] font-medium">{user.name}</p>
              <p className="truncate text-[12px] text-muted">
                {roleLabel(role)} · {workspace.name}
              </p>
            </div>
          </div>

          <div className="border-t border-line pt-1.5">
            <button className={item} onClick={() => setSwitching((s) => !s)} role="menuitem">
              <Building2 size={17} className="text-ink-2" />
              <span className="flex-1">Workspace</span>
              <span className="max-w-[120px] truncate text-[12px] text-muted">{workspace.name}</span>
              <ChevronsUpDown size={14} className="text-faint" />
            </button>
            {switching && (
              <div className="mx-2 mb-1.5 rounded-xl bg-panel p-1">
                {workspaces.map((w) => (
                  <button
                    key={w.id}
                    disabled={pending || w.id === workspace.id}
                    onClick={() => start(() => switchWorkspaceAction(w.id))}
                    className={clsx(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px]",
                      w.id === workspace.id ? "font-medium" : "hover:bg-white",
                    )}
                  >
                    <span className="flex-1 truncate">{w.name}</span>
                    <span className="text-[11.5px] text-muted">{roleLabel(w.role)}</span>
                    {w.id === workspace.id && <Check size={14} className="text-brand" />}
                  </button>
                ))}
                {workspaces.length === 1 && (
                  <p className="px-2.5 py-1.5 text-[12px] text-muted">You belong to one workspace.</p>
                )}
              </div>
            )}
            <Link href="/settings/organization" className={item} role="menuitem" onClick={() => setOpen(false)}>
              <Settings size={17} className="text-ink-2" /> Workspace settings
            </Link>
            <Link href="/settings/team" className={item} role="menuitem" onClick={() => setOpen(false)}>
              <Users size={17} className="text-ink-2" /> Team & roles
            </Link>
            <Link href="/settings/security" className={item} role="menuitem" onClick={() => setOpen(false)}>
              <ShieldCheck size={17} className="text-ink-2" /> Security & sessions
            </Link>
          </div>

          <div className="mt-1.5 border-t border-line pt-1.5">
            <button
              className={clsx(item, "text-bad")}
              role="menuitem"
              disabled={pending}
              onClick={() => start(() => signOutAction())}
            >
              <LogOut size={17} /> {pending ? "Signing out…" : "Sign out"}
            </button>
            <p className="px-3 pt-1 pb-1.5 text-[11.5px] text-faint">
              {BRAND.name} · {user.email}
            </p>
          </div>
        </div>
      )}
      <style>{`@keyframes menu-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}`}</style>
    </div>
  );
}
