import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

const control =
  "block w-full rounded-(--radius-control) border border-line-strong bg-surface px-3.5 text-ink placeholder:text-faint transition-[border-color,box-shadow] duration-150 hover:border-ink/35 focus:border-(--brand) focus:outline-none focus:ring-4 focus:ring-(--brand)/15 disabled:bg-sunken disabled:text-muted aria-invalid:border-danger aria-invalid:ring-danger/15";

interface FieldProps {
  label: ReactNode;
  /** Id of the control this label is for. */
  htmlFor: string;
  hint?: ReactNode;
  error?: string | null;
  /** Shows "optional" beside the label; required fields show nothing extra. */
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

/** Label above the control, optional hint below, error message announced to screen readers. */
export function Field({ label, htmlFor, hint, error, optional, className, children }: FieldProps) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={htmlFor} className="flex items-baseline justify-between gap-3 text-sm font-semibold text-ink">
        <span>{label}</span>
        {optional ? <span className="text-xs font-medium text-faint">Optional</span> : null}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${htmlFor}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string | undefined, invalid: boolean | undefined): string | undefined {
  if (!id) return undefined;
  return invalid ? `${id}-error` : `${id}-hint`;
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean };

export function Input({ className, invalid, id, ...rest }: InputProps) {
  return <input id={id} className={cn(control, "h-12", className)} aria-invalid={invalid || undefined} aria-describedby={describedBy(id, invalid)} {...rest} />;
}

type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean };

export function Textarea({ className, invalid, id, rows, ...rest }: TextareaProps) {
  return (
    <textarea
      id={id}
      rows={rows ?? 4}
      className={cn(control, "py-3 leading-relaxed", className)}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy(id, invalid)}
      {...rest}
    />
  );
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean };

export function Select({ className, invalid, id, children, ...rest }: SelectProps) {
  return (
    <div className="relative">
      <select id={id} className={cn(control, "h-12 appearance-none pr-10", className)} aria-invalid={invalid || undefined} aria-describedby={describedBy(id, invalid)} {...rest}>
        {children}
      </select>
      <svg className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

interface ToggleProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
  description?: ReactNode;
}

export function Checkbox({ label, description, className, id, ...rest }: ToggleProps) {
  return (
    <label htmlFor={id} className={cn("flex cursor-pointer items-start gap-3", className)}>
      <input id={id} type="checkbox" className="mt-0.5 size-5 shrink-0 rounded-md border-line-strong accent-(--brand)" {...rest} />
      <span className="text-[15px] leading-snug">
        <span className="font-medium text-ink">{label}</span>
        {description ? <span className="mt-0.5 block text-sm text-muted">{description}</span> : null}
      </span>
    </label>
  );
}

/** On/off switch built on a checkbox, so it works without JavaScript and with a keyboard. */
export function Switch({ label, description, className, id, ...rest }: ToggleProps) {
  return (
    <label htmlFor={id} className={cn("flex cursor-pointer items-start justify-between gap-4", className)}>
      <span className="text-[15px] leading-snug">
        <span className="font-medium text-ink">{label}</span>
        {description ? <span className="mt-0.5 block text-sm text-muted">{description}</span> : null}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input id={id} type="checkbox" role="switch" className="peer sr-only" {...rest} />
        <span className="h-7 w-12 rounded-full bg-line-strong transition-colors peer-checked:bg-(--brand) peer-focus-visible:ring-4 peer-focus-visible:ring-(--brand)/25" />
        <span className="pointer-events-none absolute left-1 top-1 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5" />
      </span>
    </label>
  );
}
