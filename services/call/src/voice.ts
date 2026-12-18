// Line's voice on the browser line: ElevenLabs text to speech over plain HTTP, streamed as MP3.
// On a phone line Twilio does this itself; here the phone page plays what this returns.

/** The audio of `text`. Throws when ElevenLabs refuses, so the page can fall back to the browser's voice. */
export async function speech(env: NodeJS.ProcessEnv, text: string): Promise<ReadableStream<Uint8Array>> {
  const voice = env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL"; // "Sarah", one of ElevenLabs' default voices
  const api = (env.ELEVENLABS_API_URL ?? "https://api.elevenlabs.io").replace(/\/+$/, "");
  const res = await fetch(`${api}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY!, "Content-Type": "application/json" },
    // The fast model: the first sound comes back in about a quarter of a second, and it reads "$55" as money.
    body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok || !res.body) throw new Error(`ElevenLabs answered ${res.status}`);
  return res.body;
}
