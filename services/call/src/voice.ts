// Line's voice: ElevenLabs text to speech over plain HTTP, streamed. MP3 for the browser line's phone page,
// raw μ-law 8 kHz for the SignalWire line (signalwire.ts). On Twilio, ConversationRelay does this itself.

export const elevenLabsApi = (env: NodeJS.ProcessEnv) => (env.ELEVENLABS_API_URL ?? "https://api.elevenlabs.io").replace(/\/+$/, "");

/** The audio of `text`. Throws when ElevenLabs refuses, so the page can fall back to the browser's voice. */
export async function speech(
  env: NodeJS.ProcessEnv,
  text: string,
  { format = "mp3_44100_128", signal }: { format?: "mp3_44100_128" | "ulaw_8000"; signal?: AbortSignal } = {},
): Promise<ReadableStream<Uint8Array>> {
  const voice = env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL"; // "Sarah", one of ElevenLabs' default voices
  const res = await fetch(`${elevenLabsApi(env)}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=${format}`, {
    method: "POST",
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY!, "Content-Type": "application/json" },
    // The fast model: the first sound comes back in about a quarter of a second, and it reads "$55" as money.
    body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!res.ok || !res.body) throw new Error(`ElevenLabs answered ${res.status}`);
  return res.body;
}
