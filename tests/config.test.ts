import { test, expect } from "vitest";
import { validate } from "../electron/config";
import { defaults } from "../src/model";
test("settings handle valid user and reject invalid values", () => {
  expect(
    validate({ ...defaults, scale: 1.5, opacity: 0.8, currency: "Divine", craft: "Alt+C" }),
  ).toMatchObject({ scale: 1.5, currency: "Divine", craft: "Alt+C" });
  // Backward compatibility: older config files without `craft` merge defaults cleanly.
  const { craft: _omitted, ...legacy } = defaults;
  expect(validate({ ...defaults, ...legacy })).toMatchObject({
    craft: defaults.craft,
  });
  for (const setting of [
    { floor: -1 },
    { opacity: 2 },
    { scale: NaN },
    { currency: "Bitcoin" },
    { startup: "yes" },
    { craft: "A".repeat(45) },
  ]) {
    expect(() =>
      validate({ ...defaults, ...setting } as typeof defaults),
    ).toThrow();
  }
});
