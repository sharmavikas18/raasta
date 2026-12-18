import { DomainError } from '@/lib/domain/errors';

export const cloudflareSelected = process.env.RAASTA_AI_PROVIDER === 'cloudflare';

export async function generateCloudflareText(system: string, prompt: string, maxTokens: number): Promise<string> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_WORKERS_AI_TOKEN;
  if (!accountId || !token) {
    throw new DomainError('SERVICE_UNAVAILABLE', 'Raasta AI is unavailable.');
  }

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        max_tokens: maxTokens,
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(45_000),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    console.warn(JSON.stringify({ event: 'workers_ai_request_failed', status: response.status }));
    throw new DomainError('SERVICE_UNAVAILABLE', 'Raasta AI is temporarily unavailable.');
  }

  const result = await response.json();
  const text = result.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('Workers AI returned no text.');
  return text;
}
