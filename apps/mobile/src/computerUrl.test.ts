import { expect, test } from "vitest";
import { computerUrl } from "./computerUrl";

test("the address of the computer can be typed in many ways", () => {
  for (const typed of ["192.168.1.5", " 192.168.1.5 ", "192.168.1.5:8900", "http://192.168.1.5:8900/", "HTTP://192.168.1.5"])
    expect(computerUrl(typed), typed).toBe("http://192.168.1.5:8900");
  expect(computerUrl("192.168.1.5:9000")).toBe("http://192.168.1.5:9000");
  for (const typed of ["", "192.168.1.5/admin", "my computer", "192.168.1.5:"]) expect(computerUrl(typed), typed).toBeNull();
});
