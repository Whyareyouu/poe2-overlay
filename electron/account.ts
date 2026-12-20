import { app, safeStorage, shell } from "electron";
import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  rmSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { parseHero, type Account } from "../src/dashboard/profile";

const client = process.env.POE_CLIENT_ID?.trim();
const contact = process.env.POE_CONTACT?.trim();
const redirect = "http://127.0.0.1:8080/callback";
const oauth = "https://www.pathofexile.com/oauth/";
const api = "https://api.pathofexile.com/character/poe2";
const nonce = () => randomBytes(32).toString("base64url");

// Public desktop client. Only the system browser handles user credentials.
function authorize(clientId: string, verifier: string) {
  const state = nonce();
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    scope: "account:characters",
    state,
    redirect_uri: redirect,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      if (!req.url?.startsWith("/callback?")) {
        res.writeHead(400).end();
        return;
      }
      const url = new URL(req.url, redirect);
      if (
        req.method !== "GET" ||
        req.headers.host !== "127.0.0.1:8080" ||
        url.pathname !== "/callback" ||
        url.searchParams.get("state") !== state
      ) {
        res.writeHead(400).end();
        return;
      }
      const code = url.searchParams.get("code");
      res
        .writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "close",
        })
        .end("Вернитесь в Wraeclast Lens.");
      finish(code || undefined);
    });
    const timer = setTimeout(() => finish(), 150000);
    function finish(code?: string) {
      clearTimeout(timer);
      server.close();
      if (code) resolve(code);
      else
        reject(
          Error(
            "Вход отменён или время ожидания истекло. Проверьте доступность порта 8080.",
          ),
        );
    }
    server.once("error", () => finish());
    server.listen(8080, "127.0.0.1", () => {
      void shell
        .openExternal(oauth + "authorize?" + query)
        .catch(() => finish());
    });
  });
}
type Session = { access: string; refresh?: string; expires: number };
let blockedUntil = 0;
async function request(url: string, options: RequestInit) {
  if (Date.now() < blockedUntil)
    throw Error("Лимит запросов PoE. Повторите позже.");
  const response = await fetch(url, {
    ...options,
    headers: {
      "User-Agent":
        "OAuth " +
        client +
        "/" +
        app.getVersion() +
        " (contact: " +
        contact +
        ") Wraeclast Lens",
      ...options.headers,
    },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 429)
    blockedUntil =
      Date.now() + 1000 * (Number(response.headers.get("retry-after")) || 60);
  if (!response.ok)
    throw Error(
      response.status === 429
        ? "Лимит запросов PoE. Повторите позже."
        : "Ошибка PoE " + response.status + ". Проверьте привязку аккаунта.",
    );
  return response.json();
}
export class PoeAccount {
  private file = join(app.getPath("userData"), "poe-session.bin");
  private busy = false;
  private names: string[] = [];
  private async exchange(fields: Record<string, string>): Promise<Session> {
    const result = await request(oauth + "token", {
      method: "POST",
      body: new URLSearchParams({ client_id: client!, ...fields }),
    });
    if (!result.access_token || !result.expires_in)
      throw Error("PoE не выдал токен доступа.");
    const session = {
      access: result.access_token,
      refresh: result.refresh_token ?? fields.refresh_token,
      expires: Date.now() + result.expires_in * 1000,
    };
    writeFileSync(
      this.file + ".tmp",
      safeStorage.encryptString(JSON.stringify(session)),
    );
    renameSync(this.file + ".tmp", this.file);
    return session;
  }
  async run(action: unknown, name?: unknown): Promise<Account> {
    const empty = {
      configured: !!client && !!contact,
      linked: false,
      names: [],
    };
    if (this.busy) throw Error("Дождитесь ответа PoE.");
    if (action === "disconnect") {
      rmSync(this.file, { force: true });
      this.names = [];
      return empty;
    }
    if (!client || !contact || (!existsSync(this.file) && action !== "connect"))
      return empty;
    if (!safeStorage.isEncryptionAvailable())
      throw Error("Шифрование Windows недоступно.");
    this.busy = true;
    try {
      let session: Session;
      if (action === "connect") {
        const verifier = nonce();
        const code = await authorize(client, verifier);
        session = await this.exchange({
          grant_type: "authorization_code",
          scope: "account:characters",
          code,
          redirect_uri: redirect,
          code_verifier: verifier,
        });
        this.names = [];
      } else {
        session = JSON.parse(
          safeStorage.decryptString(readFileSync(this.file)),
        );
        if (session.expires < Date.now() + 30000) {
          if (!session.refresh)
            throw Error("Срок доступа истёк. Привяжите аккаунт повторно.");
          session = await this.exchange({
            grant_type: "refresh_token",
            refresh_token: session.refresh,
          });
        }
      }
      const headers = { Authorization: "Bearer " + session.access };
      if (action === "list" || action === "connect") {
        const { characters } = await request(api, { headers });
        this.names = characters
          .filter((v: { deleted?: boolean }) => !v.deleted)
          .map((v: { name: string }) => v.name);
        if (!this.names.includes(String(name)))
          name =
            characters.find(
              (v: { current?: boolean; deleted?: boolean }) =>
                v.current && !v.deleted,
            )?.name ?? this.names[0];
      }
      if (!this.names.length) return { ...empty, linked: true };
      if (typeof name !== "string" || !this.names.includes(name))
        throw Error("Персонаж не найден.");
      const hero = parseHero(
        await request(api + "/" + encodeURIComponent(name), { headers }),
      );
      return { configured: true, linked: true, names: this.names, hero };
    } finally {
      this.busy = false;
    }
  }
}
