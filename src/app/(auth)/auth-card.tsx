import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

/** The single card every sign-in screen is built from: title, one line of context, the form, then a way onward. */
export function AuthCard({ title, description, children, footer }: { title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <Card className="animate-rise p-6 sm:p-8">
      <h1 className="text-2xl font-extrabold tracking-tight text-ink">{title}</h1>
      {description ? <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{description}</p> : null}
      <div className="mt-6">{children}</div>
      {footer ? <p className="mt-6 border-t border-line pt-5 text-center text-[15px] text-muted">{footer}</p> : null}
    </Card>
  );
}

// Ink text with a brand underline: the brand orange itself is too light for small text on white.
export const authLinkClass = "font-semibold text-ink underline decoration-brand decoration-2 underline-offset-4 hover:decoration-ink";

/** For a link that stands alone rather than inside a sentence: tall enough to tap. */
export const standaloneLinkClass = "inline-flex min-h-11 items-center px-1";
