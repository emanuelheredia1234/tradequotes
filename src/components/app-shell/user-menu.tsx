"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronsUpDown, LogOut, UserRound } from "lucide-react";
import { Spinner } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useSignOut } from "./use-sign-out";

function initials(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return email.slice(0, 1).toUpperCase();
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

interface Props {
  name: string;
  email: string;
  /** "row" shows name and email beside the avatar (sidebar); "avatar" is the compact button for the top bar. */
  variant: "row" | "avatar";
}

export function UserMenu({ name, email, variant }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { signingOut, signOut } = useSignOut();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Keyboard users continue from the button that opened the menu, not from the top of the page.
      trigger.current?.focus();
    }
    // Tabbing past the last item closes the menu instead of leaving it open over the page.
    function onFocusIn(event: FocusEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open]);

  const avatar = (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ink text-[13px] font-bold tracking-wide text-white" aria-hidden="true">
      {initials(name, email)}
    </span>
  );
  const itemClass = "flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium text-ink hover:bg-sunken";

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={variant === "avatar" ? "Account menu" : undefined}
        className={cn(
          "flex items-center rounded-(--radius-control) transition-colors",
          variant === "row" ? "w-full gap-3 p-2 text-left hover:bg-sunken" : "size-11 justify-center rounded-full hover:bg-ink/10",
        )}
      >
        {avatar}
        {variant === "row" ? (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink">{name || "Your account"}</span>
              <span className="block truncate text-xs text-muted">{email}</span>
            </span>
            <ChevronsUpDown className="size-4 shrink-0 text-faint" aria-hidden="true" />
          </>
        ) : null}
      </button>

      {open ? (
        <div
          id={menuId}
          className={cn(
            "absolute z-40 w-60 animate-fade rounded-(--radius-card) border border-line bg-surface p-1.5 shadow-pop",
            variant === "row" ? "bottom-full left-0 mb-2" : "right-0 top-full mt-2",
          )}
        >
          {variant === "avatar" ? (
            <div className="border-b border-line px-3 pb-2.5 pt-1.5">
              <p className="truncate text-sm font-semibold text-ink">{name || "Your account"}</p>
              <p className="truncate text-xs text-muted">{email}</p>
            </div>
          ) : null}
          <ul className={cn(variant === "avatar" && "mt-1.5")}>
            <li>
              <Link href="/app/settings/account" onClick={() => setOpen(false)} className={itemClass}>
                <UserRound className="size-[18px] text-muted" aria-hidden="true" />
                Account
              </Link>
            </li>
            <li>
              <button type="button" onClick={signOut} disabled={signingOut} className={cn(itemClass, "disabled:opacity-60")}>
                {signingOut ? <Spinner className="size-[18px] text-muted" /> : <LogOut className="size-[18px] text-muted" aria-hidden="true" />}
                Sign out
              </button>
            </li>
          </ul>
        </div>
      ) : null}
    </div>
  );
}
