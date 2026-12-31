import { useTranslation } from "react-i18next";
import { SelectField } from "@/common/fields";
import { NativeSelectOption } from "@/components/ui/native-select";

type Year = { id: number; name: string; current: boolean; closed: boolean };

/** The school year on top of a page. An earlier one carries "only looking" in its name. Picking the current one gives `undefined`. */
export function YearChoice({ years, value, onChange }: { years: Year[]; value: number; onChange: (year?: number) => void }) {
  const { t } = useTranslation();
  const label = (y: Year) => (y.closed ? t("gradebookPanel.onlyLooking", { year: y.name }) : y.name);
  return (
    <div className="max-w-xs">
      <SelectField label={t("gradebookPanel.year")} value={value} onChange={(e) => onChange(years.find((y) => y.id === Number(e.target.value) && !y.current)?.id)}>
        {years.map((y) => <NativeSelectOption key={y.id} value={y.id}>{label(y)}</NativeSelectOption>)}
      </SelectField>
    </div>
  );
}
