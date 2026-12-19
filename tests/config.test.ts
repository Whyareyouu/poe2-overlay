import { test, expect } from "vitest";
import { validate } from "../electron/config";
import { defaults } from "../src/model";
test("settings handle valid user and reject invalid values", () => {
  expect(
    validate({ ...defaults, scale: 1.5, opacity: 0.8, currency: "Divine" }),
  ).toMatchObject({ scale: 1.5, currency: "Divine" });
  for (const setting of [
    { floor: -1 },
    { opacity: 2 },
    { scale: NaN },
    { seconds: 601 },
    { currency: "Bitcoin" },
    { startup: "yes" },
  ]) {
    expect(() =>
      validate({ ...defaults, ...setting } as typeof defaults),
    ).toThrow();
  }
});
