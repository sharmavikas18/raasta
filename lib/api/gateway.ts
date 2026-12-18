import { generateText } from 'ai';

export const gatewaySelected = process.env.RAASTA_AI_PROVIDER === 'gateway';

export async function generateRaastaText(
  system: string,
  prompt: string,
  maxOutputTokens: number,
  pdf?: Uint8Array
): Promise<string> {
  const { text } = await generateText({
    model: process.env.RAASTA_GATEWAY_MODEL || 'google/gemini-2.5-flash-lite',
    system,
    messages: [{
      role: 'user',
      content: pdf
        ? [{ type: 'file', data: pdf, mediaType: 'application/pdf' }, { type: 'text', text: prompt }]
        : prompt,
    }],
    maxOutputTokens,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(45_000),
  });
  return text;
}
