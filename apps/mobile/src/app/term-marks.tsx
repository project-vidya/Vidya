import { useLocalSearchParams } from "expo-router";
import { SheetPage, TermMarks } from "@/TermMarks";

/** Term exam marks of a section (`section`), or one sheet of it (`exam` and `subject`). */
export default function TermMarksPage() {
  const { section, exam, subject } = useLocalSearchParams<{ section: string; exam?: string; subject?: string }>();
  if (exam && subject) return <SheetPage key={`${exam}-${subject}`} exam={Number(exam)} section={Number(section)} subject={Number(subject)} />;
  return <TermMarks key={section} section={Number(section)} />;
}
