import { afterEach, describe, expect, it, vi } from "vitest";
import { httpTools, ToolsError, Unreachable } from "./client";
import { demoTools } from "./demo";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const reply = (status: number, body: string, type = "application/json") =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers: { "Content-Type": type } })));

describe("httpTools", () => {
  it("is unreachable when nothing answers, or something other than the service does", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(httpTools.lookup({ query: "bike shop" })).rejects.toBeInstanceOf(Unreachable);
    reply(502, "", "text/plain"); // Vite's proxy with no tools service behind it
    await expect(httpTools.lookup({ query: "bike shop" })).rejects.toBeInstanceOf(Unreachable);
  });

  it("passes the service's own errors on, and checks its answers", async () => {
    reply(503, JSON.stringify({ error: { code: "not_configured", message: "MONID_API_KEY is not set" } }));
    await expect(httpTools.startScout({ requestId: crypto.randomUUID(), question: "q", onBehalfOf: "A", targets: [{ placeId: "p" }] })).rejects.toEqual(
      new ToolsError({ code: "not_configured", message: "MONID_API_KEY is not set" }),
    );
    reply(200, JSON.stringify({ calls: [{ status: "ringing", transcript: [] }] }));
    await expect(httpTools.pollScout(["01JH7Q2KX9MDF4ZB1N8RW3TCVF"])).rejects.toThrow();
  });

  it("sends polls and stops to the documented routes", async () => {
    reply(200, JSON.stringify({ callId: "01JH7Q2KX9MDF4ZB1N8RW3TCVF", stopping: true }));
    await httpTools.stopScout("01JH7Q2KX9MDF4ZB1N8RW3TCVF");
    expect(vi.mocked(fetch).mock.calls[0]).toEqual(["/api/tools/scout/stop", { method: "POST", body: '{"callId":"01JH7Q2KX9MDF4ZB1N8RW3TCVF"}' }]);
    reply(200, JSON.stringify({ calls: [] }));
    await httpTools.pollScout(["01JH7Q2KX9MDF4ZB1N8RW3TCVF", "01JH7Q2KX9MDF4ZB1N8RW3TCVG"]);
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe("/api/tools/scout?calls=01JH7Q2KX9MDF4ZB1N8RW3TCVF,01JH7Q2KX9MDF4ZB1N8RW3TCVG");
  });
});

describe("demo tools", () => {
  it("label everything as demo data and move calls dialing → live → done", async () => {
    vi.useFakeTimers();
    const demo = demoTools("stock-check");
    expect(demo.demo).toBe(true);
    const { businesses, receipt } = await demo.lookup({ query: "bike shop" });
    expect(receipt).toEqual({ source: "Demo data", tool: "demo", costUsd: 0 });
    expect(businesses.every((b) => /^\+1512555010\d$/.test(b.phone!))).toBe(true); // 555 numbers only

    const request = { requestId: crypto.randomUUID(), question: "Do you have it?", onBehalfOf: "Alex", targets: businesses.map((b) => ({ placeId: b.placeId! })) };
    const { calls } = await demo.startScout(request);
    expect(calls.map((c) => c.status)).toEqual(["dialing", "dialing", "dialing", "dialing", "failed"]);
    const ids = calls.flatMap((c) => (c.callId ? [c.callId] : []));
    vi.advanceTimersByTime(2000);
    expect((await demo.pollScout(ids)).calls.map((c) => c.status)).toEqual(["live", "dialing", "live", "dialing"]);
    expect(await demo.stopScout(ids[1]!)).toEqual({ callId: ids[1], stopping: true });
    vi.advanceTimersByTime(10_000);
    const done = (await demo.pollScout(ids)).calls;
    expect(done.map((c) => [c.status, c.outcome])).toEqual([["done", "completed"], ["failed", "stopped"], ["done", "completed"], ["done", "no-answer"]]);
    expect(done[0]!.transcript[0]).toEqual({ speaker: "line", text: expect.stringContaining("on behalf of Alex") });
    expect(done.every((c) => c.receipt?.source === "Demo data")).toBe(true);
  });
});
