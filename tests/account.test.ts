import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  open: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "test", getVersion: () => "0.1.0" },
  safeStorage: {
    isEncryptionAvailable: () => true,
    decryptString: () =>
      JSON.stringify({ access: "old", refresh: "test-refresh", expires: 0 }),
    encryptString: () => Buffer.from("protected"),
  },
  shell: { openExternal: mock.open },
}));
vi.mock("node:fs", () => ({
  existsSync: () => true,
  readFileSync: () => Buffer.from("protected"),
  writeFileSync: mock.save,
  renameSync: vi.fn(),
  rmSync: mock.remove,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});
it("does not start a sign-in without a registered PoE client", async () => {
  vi.stubEnv("POE_CLIENT_ID", "");
  const { PoeAccount } = await import("../electron/account");
  expect(await new PoeAccount().run("connect")).toEqual({
    configured: false,
    linked: false,
    names: [],
  });
  expect(mock.open).not.toHaveBeenCalled();
});
it("refreshes privately, uses the current PoE 2 character, and removes local credentials", async () => {
  vi.stubEnv("POE_CLIENT_ID", "test-client");
  vi.stubEnv("POE_CONTACT", "test@example.org");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ access_token: "new-token", expires_in: 3600 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        characters: [
          { name: "Other" },
          { name: "Deleted", deleted: true },
          { name: "Hero", current: true },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        character: { name: "Hero", level: 42, class: "Ranger" },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const { PoeAccount } = await import("../electron/account");
  const account = new PoeAccount();
  const result = await account.run("list");
  expect(result.names).toEqual(["Other", "Hero"]);
  expect(result.hero?.level).toBe(42);
  expect(JSON.stringify(result)).not.toContain("new-token");
  expect(fetch.mock.calls[0][1].body.get("grant_type")).toBe("refresh_token");
  expect(fetch.mock.calls[2][0]).toBe(
    "https://api.pathofexile.com/character/poe2/Hero",
  );
  expect(fetch.mock.calls[2][1].headers.Authorization).toBe("Bearer new-token");
  expect(mock.save).toHaveBeenCalledWith(
    expect.any(String),
    Buffer.from("protected"),
  );
  expect((await account.run("disconnect")).linked).toBe(false);
  expect(mock.remove).toHaveBeenCalledOnce();
});
