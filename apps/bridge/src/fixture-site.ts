/**
 * A small sign-in site on localhost for the bridge's tests: a home page, a sign-in form, an
 * optional code step and CAPTCHA, and a JSON API that needs the session cookie. For site
 * capabilities: `/items` loads its list from the API in the page (to record), and `/catalog` is
 * a server-rendered list (to extract).
 */
import { randomBytes } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type FixtureOptions = {
  email: string;
  password: string;
  /** Asks for this code after the password. */
  code?: string;
  /** Shows a CAPTCHA widget on the sign-in page and refuses every submitted form. */
  captcha?: boolean;
};

export type FixtureSite = {
  url: string;
  /** Password submissions so far (to prove sign-ins aren't retried). */
  attempts: number;
  /** Ends every session, as if they expired. */
  expireSessions(): void;
  close(): Promise<void>;
};

const ITEMS = [{ name: "First" }, { name: "Second" }];

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return new URLSearchParams(raw);
}

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export async function startFixtureSite(opts: FixtureOptions): Promise<FixtureSite> {
  const sessions = new Map<string, string>();
  const pending = new Map<string, string>();
  const state = { attempts: 0 };

  const signInPage = (error?: string) =>
    page(
      "Sign in · Fixture",
      `<h1>Sign in</h1>
      ${error ? `<p role="alert">${error}</p>` : ""}
      <form method="post" action="/login">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="username" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
        ${opts.captcha ? `<div class="g-recaptcha" style="width:304px;height:78px;border:1px solid #ccc">I'm not a robot</div>` : ""}
        <button type="submit">Sign in</button>
      </form>
      <a href="/signup">Create an account</a>`,
    );

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    const sid = cookie(req, "sid");
    const user = sid ? sessions.get(sid) : undefined;
    const html = (status: number, body: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(body);
    };
    const redirect = (to: string, headers: Record<string, string> = {}) => {
      res.writeHead(302, { location: to, ...headers });
      res.end();
    };

    if (req.method === "GET" && url.pathname === "/") {
      return html(
        200,
        user
          ? page(
              "Home · Fixture",
              `<h1>Welcome, ${user}</h1><nav><a href="/logout">Sign out</a></nav>`,
            )
          : page("Home · Fixture", `<h1>Fixture</h1><nav><a href="/login">Log in</a></nav>`),
      );
    }
    if (req.method === "GET" && url.pathname === "/login") return html(200, signInPage());
    if (req.method === "POST" && url.pathname === "/login") {
      const body = await form(req);
      state.attempts++;
      // The widget is only for show: a CAPTCHA page never lets an automated submit through.
      if (opts.captcha) return html(200, signInPage("Please complete the CAPTCHA"));
      if (body.get("email") !== opts.email || body.get("password") !== opts.password) {
        return html(200, signInPage("Wrong email or password"));
      }
      const token = randomBytes(12).toString("hex");
      if (opts.code) {
        pending.set(token, opts.email);
        return redirect("/verify", { "set-cookie": `pending=${token}; HttpOnly; Path=/` });
      }
      sessions.set(token, opts.email);
      return redirect("/", { "set-cookie": `sid=${token}; HttpOnly; Path=/; Max-Age=86400` });
    }
    if (req.method === "GET" && url.pathname === "/verify") {
      return html(
        200,
        page(
          "Verify · Fixture",
          `<h1>Enter the verification code</h1>
          <form method="post" action="/verify">
            <label for="code">Verification code</label>
            <input id="code" name="code" autocomplete="one-time-code" inputmode="numeric">
            <button type="submit">Verify</button>
          </form>`,
        ),
      );
    }
    if (req.method === "POST" && url.pathname === "/verify") {
      const body = await form(req);
      const p = cookie(req, "pending");
      const email = p ? pending.get(p) : undefined;
      if (!email || body.get("code") !== opts.code) return redirect("/verify");
      const token = randomBytes(12).toString("hex");
      sessions.set(token, email);
      return redirect("/", { "set-cookie": `sid=${token}; HttpOnly; Path=/; Max-Age=86400` });
    }
    if (url.pathname === "/logout") {
      if (sid) sessions.delete(sid);
      return redirect("/", { "set-cookie": "sid=; Path=/; Max-Age=0" });
    }
    if (url.pathname === "/api/me") {
      if (!user) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "signed out" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ email: user, signedIn: true, links: ["Sign out"] }));
    }
    if (url.pathname === "/api/items") {
      if (!user) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end("[]");
      }
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(ITEMS.filter((i) => i.name.toLowerCase().includes(q))));
    }
    if (req.method === "GET" && url.pathname === "/items") {
      if (!user) return redirect("/login");
      return html(
        200,
        page(
          "Items · Fixture",
          `<h1>Items</h1><ul id="list"></ul>
          <script>
            fetch("/api/items?q=", { headers: { accept: "application/json" } })
              .then((r) => r.json())
              .then((items) => {
                document.getElementById("list").innerHTML = items
                  .map((i) => "<li>" + i.name + "</li>")
                  .join("");
              });
          </script>`,
        ),
      );
    }
    if (req.method === "GET" && url.pathname === "/catalog") {
      if (!user) return redirect("/login");
      return html(
        200,
        page(
          "Catalog · Fixture",
          `<h1>Catalog</h1><ul>${ITEMS.map(
            (i, n) =>
              `<li class="product"><h2>${i.name}</h2><a href="/catalog/${n + 1}">Open</a></li>`,
          ).join("")}</ul>`,
        ),
      );
    }
    html(404, page("Not found", "<h1>Not found</h1>"));
  };

  const server = createServer((req, res) => {
    handler(req, res).catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://localhost:${port}`,
    get attempts() {
      return state.attempts;
    },
    expireSessions() {
      sessions.clear();
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
