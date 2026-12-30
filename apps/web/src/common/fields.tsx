import { Eye, EyeOff, Languages } from "lucide-react";
import { useId, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { setLanguage } from "@/i18n";
import { cn } from "@/lib/utils";

type FieldProps = ComponentProps<"input"> & { label: string; help?: string };

/** `error`: what the server said about this field. */
export function Field({ label, help, error, ...input }: FieldProps & { error?: string }) {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id} className="text-[15px] font-semibold">
        {label}
      </Label>
      <Input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={[help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined}
        {...input}
      />
      {help && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

/** For more than one line of text */
export function AreaField({ label, help, error, className, ...area }: ComponentProps<"textarea"> & { label: string; help?: string; error?: string }) {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id} className="text-[15px] font-semibold">
        {label}
      </Label>
      <textarea
        id={id}
        rows={3}
        aria-invalid={error ? true : undefined}
        aria-describedby={[help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined}
        className={cn("w-full rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive", className)}
        {...area}
      />
      {help && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

export function FieldError({ id, children }: { id: string; children: string }) {
  return <p id={id} className="text-sm font-medium text-destructive">{children}</p>;
}

export function SelectField({ label, error, ...select }: Omit<ComponentProps<"select">, "size"> & { label: string; error?: string }) {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id} className="text-[15px] font-semibold">
        {label}
      </Label>
      <NativeSelect id={id} className="w-full" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} {...select} />
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

/** One of several answers. A plain radio button, so the arrow keys work, with as much text as it needs. */
export function Choice({ children, ...input }: Omit<ComponentProps<"input">, "type">) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-input p-3 has-checked:border-black has-checked:ring-1 has-checked:ring-black has-disabled:cursor-not-allowed has-disabled:border-border has-disabled:text-muted-foreground">
      <input type="radio" className="mt-0.5 size-5 shrink-0 cursor-[inherit] accent-primary" {...input} />
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </label>
  );
}

export function PasswordField({ label, help, ...input }: FieldProps) {
  const id = useId();
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-[15px] font-semibold">
        {label}
      </Label>
      <div className="relative">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          className="pr-12"
          aria-describedby={help ? `${id}-help` : undefined}
          autoCapitalize="none"
          spellCheck={false}
          {...input}
        />
        <button
          type="button"
          onClick={() => setShown(!shown)}
          aria-label={shown ? t("login.hide") : t("login.show")}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground"
        >
          <Icon className="size-5" aria-hidden />
        </button>
      </div>
      {help && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

export function CodeField(props: Omit<ComponentProps<"input">, "type">) {
  const { t } = useTranslation();
  return (
    <Field
      label={t("login.code")}
      name="code"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      required
      autoFocus
      {...props}
    />
  );
}

export function LanguageButton({ className, variant = "outline" }: Pick<ComponentProps<typeof Button>, "className" | "variant">) {
  const { t, i18n } = useTranslation();
  return (
    <Button variant={variant} className={className} onClick={() => setLanguage(i18n.language === "hi" ? "en" : "hi")}>
      <Languages aria-hidden /> {t("app.language")}
    </Button>
  );
}
