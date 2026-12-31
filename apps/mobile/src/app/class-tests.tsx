import { useLocalSearchParams } from "expo-router";
import { ClassTestList, ClassTestMarks } from "@/ClassTests";

/** The class tests of a section (`section`), or one of them (`id`). */
export default function ClassTests() {
  const { id, section } = useLocalSearchParams<{ id?: string; section?: string }>();
  if (id) return <ClassTestMarks key={id} id={Number(id)} />;
  return <ClassTestList key={section} section={Number(section)} />;
}
