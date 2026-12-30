import { cn } from "@/lib/utils";

/** A student's code, in two groups of four as people read it out. Copying gives the eight signs without a gap. */
export function CodeSigns({ code, className }: { code: string; className?: string }) {
  return (
    <span className={cn("font-mono text-2xl leading-none font-bold tracking-[0.12em] whitespace-nowrap", className)}>
      <span aria-hidden>{code.slice(0, 4)}<span className="ml-[0.4em]">{code.slice(4)}</span></span>
      {/* Sign by sign: it is not a word */}
      <span className="sr-only select-none">{[...code].join(" ")}</span>
    </span>
  );
}
