import { LogOut, Menu, X, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { NavLink } from "react-router";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { LanguageButton } from "./fields";
import { OfflineBar } from "./states";

export type NavItem = { to: string; text: string; icon: LucideIcon; count?: number; /** Pages below it belong to it too */ deep?: boolean };

export function Shell({ title, subtitle, items, onLogout, children }: {
  title: string;
  subtitle: string;
  items: NavItem[];
  onLogout: () => void;
  children: ReactNode;
}) {
  useEffect(() => { document.title = title; }, [title]);
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[17rem_1fr]">
      <header className="sticky top-0 z-30 flex items-center gap-3 bg-black px-4 py-3 text-white md:hidden">
        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white hover:text-black"
          aria-label={open ? t("app.close") : t("app.menu")}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? <X aria-hidden /> : <Menu aria-hidden />}
        </Button>
        <span className="truncate font-semibold">{title}</span>
      </header>
      <aside
        className={cn(
          "flex-col gap-1 bg-black p-4 text-white md:sticky md:top-0 md:flex md:h-dvh md:overflow-y-auto",
          open ? "fixed inset-x-0 top-16 bottom-0 z-20 flex overflow-y-auto" : "hidden",
        )}
      >
        <div className="mb-4 hidden items-center gap-3 px-2 pt-2 md:flex">
          <img src="/icon.svg" alt="" className="size-11" />
          <div className="min-w-0">
            <p className="leading-tight font-bold">{title}</p>
            <p className="text-sm text-[#c3cbd5]">{subtitle}</p>
          </div>
        </div>
        <nav className="grid gap-1">
          {items.map(({ to, text, icon: Icon, count, deep }) => (
            <NavLink
              key={to}
              to={to}
              end={!deep}
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                cn(
                  "flex min-h-12 items-center gap-3 rounded-lg px-3 font-medium transition-colors",
                  isActive ? "bg-primary text-white" : "hover:bg-[#23272e]",
                )
              }
            >
              <Icon className="size-5 shrink-0" aria-hidden />
              <span className="flex-1">{text}</span>
              {!!count && <span className="rounded-full bg-white px-2 text-sm font-bold text-black">{count}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto grid gap-2 pt-6">
          <LanguageButton className="w-full" />
          <Button variant="outline" className="w-full" onClick={onLogout}>
            <LogOut aria-hidden /> {t("app.logout")}
          </Button>
        </div>
      </aside>
      <div className="min-w-0">
        <OfflineBar />
        <main className="mx-auto grid max-w-7xl gap-5 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}

/** Login pages: black and saffron beside a plain white form. */
export function Front({ headline, sub, children }: { headline: string; sub: string; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <section className="flex flex-col justify-between gap-10 bg-black p-6 text-white lg:p-14">
        <img src="/icon.svg" alt="" className="size-14 lg:size-20" />
        <div>
          <h1 className="max-w-lg text-3xl leading-tight font-bold tracking-tight lg:text-5xl lg:leading-[1.1]">{headline}</h1>
          <p className="mt-3 text-lg text-[#c3cbd5]">{sub}</p>
        </div>
        <div className="hidden h-2 w-32 rounded-full bg-primary lg:block" />
      </section>
      <section className="flex flex-col p-6 lg:p-14">
        <OfflineBar />
        <LanguageButton className="self-end" />
        <div className="mx-auto my-auto grid w-full max-w-md gap-6 py-8">{children}</div>
      </section>
    </div>
  );
}
