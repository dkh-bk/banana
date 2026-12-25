import { test, expect } from "@playwright/test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { routes, renderPage, pageEtag } from "../routes/static.js";

async function getPage(ifNoneMatch?: string) {
  const route = routes.find((r) => r.method === "GET" && r.match === "/");
  if (!route) throw new Error("no / route");
  let status = 0;
  let headers: Record<string, string> = {};
  let body = "";
  const res = {
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      headers = h ?? {};
      return this;
    },
    end(chunk?: unknown) {
      if (chunk != null) body = String(chunk);
      return this;
    },
  } as unknown as ServerResponse;
  const req = { headers: ifNoneMatch ? { "if-none-match": ifNoneMatch } : {} } as unknown as IncomingMessage;
  await route.handle(req, res, new URL("http://localhost/"));
  return { status, headers, body };
}

test("page injects the default agent name and fills the static text", async () => {
  const { status, headers, body } = await getPage();
  expect(status).toBe(200);
  expect(body).toContain('<script>window.AGENT={"name":"Monkey","logo":null}</script>');
  expect(body).toContain('placeholder="Ask Monkey"');
  expect(body).toContain("Monkey closes the Claude CLI");
  expect(body).toContain("when Monkey finishes a reply");
  expect(body.indexOf("window.AGENT=")).toBeLessThan(body.indexOf("/js/core.js"));
  expect((await getPage(headers.etag)).status).toBe(304);
  expect(pageEtag("v", { name: "Monkey", logo: null })).not.toBe(pageEtag("v", { name: "Kiwi", logo: null }));
});

test("custom agent name is escaped in the page", () => {
  const html = '<head><meta charset="utf-8"></head><textarea placeholder="Ask __AGENT_NAME__"></textarea><p>__AGENT_NAME__</p>';
  const out = renderPage(html, { name: '<b>&"', logo: null });
  expect(out).toContain('<script>window.AGENT={"name":"\\u003cb>&\\"","logo":null}</script>');
  expect(out).toContain('placeholder="Ask &lt;b&gt;&amp;&quot;"');
  expect(out).not.toContain("<b>");
});

test("local agent logo route is 404 when AGENT_LOGO is unset", async () => {
  const route = routes.find((r) => r.method === "GET" && r.match === "/agent-logo");
  if (!route) throw new Error("no /agent-logo route");
  let status = 0;
  const res = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    end() {
      return this;
    },
  } as unknown as ServerResponse;
  await route.handle({ headers: {} } as unknown as IncomingMessage, res, new URL("http://localhost/agent-logo"));
  expect(status).toBe(404);
});
