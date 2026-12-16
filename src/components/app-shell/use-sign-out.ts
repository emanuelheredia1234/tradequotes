"use client";

import { useState } from "react";
import { hardNavigate } from "@/components/ui/hard-navigate";
import { useToast } from "@/components/ui/toast";
import { ApiError, api, errorText } from "@/lib/client/api";

/** Ends the session and leaves the dashboard. Shared by the menu and the account page. */
export function useSignOut(): { signingOut: boolean; signOut: () => Promise<void> } {
  const toast = useToast();
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch (err) {
      // A 401 means the session was already gone, which is the outcome asked for.
      if (!(err instanceof ApiError && err.status === 401)) {
        setSigningOut(false);
        toast.error(errorText(err));
        return;
      }
    }
    hardNavigate("/login");
  }

  return { signingOut, signOut };
}
