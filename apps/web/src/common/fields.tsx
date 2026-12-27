import { Eye, EyeOff, Languages } from "lucide-react";
import { useId, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setLanguage } from "@/i18n";

type FieldProps = ComponentProps<"input"> & { label: string; help?: string };

export function Field({ label, help, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-[15px] font-semibold">
        {label}
      </Label>
      <Input id={id} aria-describedby={help ? `${id}-help` : undefined} {...input} />
      {help && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
    </div>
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
