/**
 * Loads `path` as a new document instead of a client-side transition.
 *
 * For the moments the signed-in identity changes (sign in, sign out, first
 * business created). The router would keep layouts and cached pages rendered
 * for the previous state, and after a sign-out the Back button could show the
 * dashboard again; a fresh document cannot.
 */
export function hardNavigate(path: string): void {
  window.location.assign(path);
}
