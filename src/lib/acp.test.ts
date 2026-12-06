import { describe, expect, it, vi } from "vitest";
import { AcpError, createAcpClient } from "./acp";

/** Lets the promise chain behind a request handler run. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createAcpClient", () => {
  it("writes a request and resolves with its response", async () => {
    const writes: string[] = [];
    const client = createAcpClient((line) => writes.push(line));

    const answer = client.request("session/new", { cwd: "/work" });
    expect(JSON.parse(writes[0] ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "session/new",
      params: { cwd: "/work" },
    });

    client.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sessionId: "s1" } }));
    await expect(answer).resolves.toEqual({ sessionId: "s1" });
  });

  it("rejects a request with the JSON-RPC error", async () => {
    const client = createAcpClient(() => undefined);
    const answer = client.request("session/prompt");

    client.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "no", data: { detail: true } },
      }),
    );

    await expect(answer).rejects.toBeInstanceOf(AcpError);
    await expect(answer).rejects.toMatchObject({ code: -32000, message: "no" });
  });

  it("routes a notification to its handler", () => {
    const client = createAcpClient(() => undefined);
    const handler = vi.fn();
    client.onNotification(handler);

    client.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s1" },
      }),
    );

    expect(handler).toHaveBeenCalledWith("session/update", { sessionId: "s1" });
  });

  it("answers a request from the agent", async () => {
    const writes: string[] = [];
    const client = createAcpClient((line) => writes.push(line));
    client.onRequest(async (method, params, id) => ({ method, params, id }));

    client.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "session/request_permission",
        params: { sessionId: "s1" },
      }),
    );
    await tick();

    expect(JSON.parse(writes[0] ?? "")).toMatchObject({
      jsonrpc: "2.0",
      id: 7,
      result: { method: "session/request_permission", id: 7 },
    });
  });

  it("answers an unsupported request with an error instead of hanging", async () => {
    const writes: string[] = [];
    const client = createAcpClient((line) => writes.push(line));

    client.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 8, method: "terminal/create", params: {} }),
    );
    await tick();

    expect(JSON.parse(writes[0] ?? "")).toMatchObject({
      id: 8,
      error: { code: -32603 },
    });
  });

  it("rejects every pending request when the process ends", async () => {
    const client = createAcpClient(() => undefined);
    const answer = client.request("session/new");

    client.rejectAll("the process exited");

    await expect(answer).rejects.toThrow("the process exited");
  });
});
