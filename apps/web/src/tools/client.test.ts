import { afterEach, describe, expect, it, vi } from "vitest";
import { httpTools, orDemo, sameRequestOnRetry, ToolsError, Unreachable } from "./client";
import { DEMO_REPLY_MS, demoTools } from "./demo";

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

  it("sends texts, letters and emails to the documented routes", async () => {
    const requestId = crypto.randomUUID();
    const address = { name: "Sam", line1: "1 Main St", city: "Austin", state: "TX", zip: "78701" };
    const letter = { to: address, from: address, html: "<p>Hi</p>" };
    const email = { to: "billing@example.com", subject: "s", text: "t" };
    const receipt = { source: "x", tool: "y", costUsd: 0 };
    const answers: [() => Promise<unknown>, string, unknown, object][] = [
      [() => httpTools.pollSms("+15125550100"), "/api/tools/sms?with=%2B15125550100", undefined, { messages: [], receipt }],
      [() => httpTools.sendSms({ requestId, to: "+15125550100", text: "Hi" }), "/api/tools/sms", { requestId, to: "+15125550100", text: "Hi" }, { message: { id: "m", direction: "out", text: "Hi" }, receipt }],
      [() => httpTools.previewLetter(letter), "/api/tools/letter/preview", letter, { proofUrl: "https://proof.example/l.pdf", receipt }],
      [() => httpTools.sendLetter({ ...letter, requestId }), "/api/tools/letter/send", { ...letter, requestId }, { letterId: "01JH7Q2KX9MDF4ZB1N8RW3TCVP", status: "scheduled", receipt }],
      [() => httpTools.previewEmail(email), "/api/tools/email/preview", email, { from: "line@agentmail.to", ...email }],
      [() => httpTools.sendEmail({ ...email, requestId }), "/api/tools/email/send", { ...email, requestId }, { messageId: "m1", receipt }],
    ];
    for (const [send, path, body, answer] of answers) {
      reply(200, JSON.stringify(answer));
      expect(await send()).toEqual(answer);
      const [url, init] = vi.mocked(fetch).mock.calls[0]!;
      expect([url, init?.body === undefined ? undefined : JSON.parse(String(init.body))]).toEqual([path, body]);
    }
  });
});

describe("retries of billed requests", () => {
  it("repeat the same request id only after no answer, or while the first is still starting", () => {
    expect(sameRequestOnRetry(new Unreachable("down"))).toBe(true);
    expect(sameRequestOnRetry(new ToolsError({ code: "rate_limited", message: "repeat it", retryAfterSec: 1 }))).toBe(true);
    expect(sameRequestOnRetry(new ToolsError({ code: "provider_error", message: "Lob refused" }))).toBe(false);
    expect(sameRequestOnRetry(new ToolsError({ code: "insufficient_funds", message: "low" }))).toBe(false);
  });
});

describe("orDemo", () => {
  const down = { ...httpTools, lookup: async () => Promise.reject(new Unreachable("down")) };

  it("switches to the stand-in only when nothing answers and one is given", async () => {
    const standIn = demoTools("stock-check");
    const onDemo = vi.fn();
    const { receipt } = await orDemo(down, async () => standIn, onDemo, (t) => t.lookup({ query: "bike shop" }));
    expect(onDemo).toHaveBeenCalledWith(standIn);
    expect(receipt.source).toBe("Demo data");
    await expect(orDemo(down, undefined, onDemo, (t) => t.lookup({ query: "q" }))).rejects.toBeInstanceOf(Unreachable); // production
    const failing = { ...httpTools, lookup: async () => Promise.reject(new ToolsError({ code: "timeout", message: "slow" })) };
    await expect(orDemo(failing, async () => standIn, onDemo, (t) => t.lookup({ query: "q" }))).rejects.toBeInstanceOf(ToolsError);
    expect(onDemo).toHaveBeenCalledTimes(1);
  });
});

describe("demo tools", () => {
  it("answer texts with the script after a pause, preview letters and emails, and never send them", async () => {
    vi.useFakeTimers();
    const demo = demoTools("internet-bill");
    const { message } = await demo.sendSms({ requestId: crypto.randomUUID(), to: "+12125550147", text: "Hi, this is an AI assistant." });
    expect(message).toMatchObject({ direction: "out", status: "demo, not sent" });
    expect((await demo.pollSms("+12125550147")).messages).toHaveLength(1);
    vi.advanceTimersByTime(DEMO_REPLY_MS);
    const { messages, receipt } = await demo.pollSms("+12125550147");
    expect(messages.map((m) => m.direction)).toEqual(["out", "in"]);
    expect(messages[1]!.text).toMatch(/\$65\/mo/);
    expect(receipt.source).toBe("Demo data");

    const address = { name: "Sam", line1: "1 Main St", city: "Austin", state: "TX", zip: "78701" };
    const letter = { to: address, from: address, html: "<p>Confirmation BW-48213-K</p>" };
    const proof = await demo.previewLetter(letter);
    expect(decodeURIComponent(proof.proofUrl)).toContain("Confirmation BW-48213-K");
    expect((await demo.previewEmail({ to: "a@b.example", subject: "s", text: "t" })).from).toMatch(/^Demo inbox/);
    await expect(demo.sendLetter({ ...letter, requestId: crypto.randomUUID() })).rejects.toThrow("Demo data: nothing is sent");
    await expect(demo.sendEmail({ to: "a@b.example", subject: "s", text: "t", requestId: crypto.randomUUID() })).rejects.toThrow(/nothing is sent/);
  });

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
