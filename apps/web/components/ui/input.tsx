import type {
  InputHTMLAttributes,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

import { cn } from "../../lib/cn";

/*
 * The form controls share one appearance, so every field on every page looks
 * the same and only its layout differs.
 *
 * The border is warm and the background is paper rather than white, so a form
 * sits inside the page instead of looking like a white dialog. On focus the
 * border takes the primary colour and a soft ring appears, which is visible
 * for keyboard users as well as mouse users.
 */
const CONTROL =
  "w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground " +
  "transition-[border-color,box-shadow] duration-150 " +
  "placeholder:text-muted-foreground/80 " +
  "hover:border-muted-foreground/40 " +
  "focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none " +
  "disabled:opacity-60";

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(CONTROL, className)} {...props} />;
}

export function Textarea({
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(CONTROL, "resize-y", className)} {...props} />;
}

export function Select({
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(CONTROL, className)} {...props} />;
}
