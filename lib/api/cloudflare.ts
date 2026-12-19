import { DomainError } from '@/lib/domain/errors';

export const cloudflareSelected = process.env.RAASTA_AI_PROVIDER === 'cloudflare';

export async function generateCloudflareText(system: string, prompt: string, maxTokens: number, schema?: object): Promise<string> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_WORKERS_AI_TOKEN;
  if (!accountId || !token) {
    throw new DomainError('SERVICE_UNAVAILABLE', 'Raasta AI is unavailable.');
  }

  const startedAt = Date.now();
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        response_format: schema ? { type: 'json_schema', json_schema: schema } : { type: 'json_object' },
        max_tokens: maxTokens,
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(45_000),
    },
  ).catch(() => {
    console.warn(JSON.stringify({ event: 'workers_ai_fetch_failed', elapsedMs: Date.now() - startedAt }));
    throw new DomainError('SERVICE_UNAVAILABLE', 'Raasta AI is temporarily unavailable.');
  });
  if (!response.ok) {
    await response.body?.cancel();
    console.warn(JSON.stringify({ event: 'workers_ai_request_failed', status: response.status }));
    throw new DomainError('SERVICE_UNAVAILABLE', 'Raasta AI is temporarily unavailable.');
  }

  const result = await response.json();
  const output = result.result?.response;
  if (typeof output === 'string' && output.trim()) return output;
  if (output && typeof output === 'object' && !Array.isArray(output)) return JSON.stringify(output);
  console.warn(JSON.stringify({ event: 'workers_ai_invalid_response', elapsedMs: Date.now() - startedAt }));
  throw new Error('Workers AI returned no text.');
}
