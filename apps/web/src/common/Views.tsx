import { Link } from "react-router";

/** The parts of one page side by side, each with an address of its own */
export function Views({ label, of, now }: { label: string; of: { view: string; text: string }[]; now: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {of.map(({ view, text }) => (
        <Link
          key={view} to={`?view=${view}`} aria-current={view === now ? "page" : undefined}
          className="flex min-h-11 items-center rounded-lg border px-4 font-semibold aria-[current=page]:border-black aria-[current=page]:bg-black aria-[current=page]:text-white"
        >
          {text}
        </Link>
      ))}
    </nav>
  );
}
