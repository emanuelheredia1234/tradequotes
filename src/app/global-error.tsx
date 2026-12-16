"use client";

/**
 * Last-resort page when the root layout itself fails. It renders its own
 * document without the app's stylesheet, so its few styles are inline.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", background: "#f7f5f0", color: "#0c1524" }}>
        <title>Something went wrong</title>
        <main style={{ minHeight: "100dvh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "24px", textAlign: "center" }}>
          <h1 style={{ fontSize: 24, margin: 0 }}>Something went wrong on our side</h1>
          <p style={{ maxWidth: 420, color: "#5b6676", lineHeight: 1.5 }}>Please try again. If it keeps happening, wait a minute and reload the page.</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ marginTop: 16, height: 44, padding: "0 20px", borderRadius: 12, border: 0, background: "#c4460e", color: "#fff", fontSize: 15, fontWeight: 600, cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
