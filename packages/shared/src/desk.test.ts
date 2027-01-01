import { expect, test } from "vitest";
import { keepClientId } from "./desk";

test("the same message again keeps its ID, another one gets a new one", () => {
  let n = 0;
  const make = () => `id-${++n}`;
  const body = { kind: "COMPLAINT", student_id: 4, message: "The bus is late" };
  const first = keepClientId(undefined, body, make);
  expect(first.client_id).toBe("id-1");
  expect(keepClientId(first, { ...body }, make)).toEqual(first);
  expect(keepClientId(first, { ...body, message: "The bus is late again" }, make).client_id).toBe("id-2");
  expect(keepClientId(first, { ...body, student_id: null }, make).client_id).toBe("id-3");
});
