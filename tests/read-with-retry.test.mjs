import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/integrations/read-with-retry.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { readWithRetry } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const url = "/api/integrations/models?service=intent";

test("a transient gateway failure is retried once as a GET", async t => {
  let attempt = 0;
  t.mock.method(globalThis, "fetch", async (requestUrl, options) => {
    assert.equal(requestUrl, url);
    assert.equal(options.method, undefined);
    attempt++;
    return new Response(null, { status: attempt === 1 ? 504 : 200 });
  });
  const response = await readWithRetry(url, new AbortController().signal);
  assert.equal(response.status, 200);
  assert.equal(attempt, 2);
});

test("a permanent error is returned without retrying", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  const response = await readWithRetry(url, new AbortController().signal);
  assert.equal(response.status, 403);
  assert.equal(fetch.mock.callCount(), 1);
});

test("a second gateway failure is returned to the panel", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 502 }));
  const response = await readWithRetry(url, new AbortController().signal);
  assert.equal(response.status, 502);
  assert.equal(fetch.mock.callCount(), 2);
});

test("closing a panel suppresses a pending retry", async t => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    controller.abort();
    throw new Error("request aborted");
  });
  await assert.rejects(readWithRetry(url, controller.signal));
  assert.equal(fetch.mock.callCount(), 1);
});
