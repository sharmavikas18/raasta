export interface DeliveryEmail {
  from: string;
  to: string[];
  subject: string;
  text: string;
}

export function emailDeliveryConfig() {
  const provider = process.env.RAASTA_EMAIL_PROVIDER === 'brevo' ? 'brevo' : 'resend';
  const apiKey = provider === 'brevo' ? process.env.BREVO_API_KEY : process.env.RESEND_API_KEY;
  const from = process.env.RAASTA_EMAIL_FROM;
  if (!apiKey || !from) return null;
  return {
    provider,
    apiKey,
    from,
    endpoint: process.env.NODE_ENV !== 'production' && process.env.RAASTA_TEST_IDENTITIES === 'true' && process.env.RAASTA_TEST_EMAIL_ENDPOINT
      ? process.env.RAASTA_TEST_EMAIL_ENDPOINT
      : provider === 'brevo' ? 'https://api.brevo.com/v3/smtp/email' : 'https://api.resend.com/emails',
  };
}

export type EmailDelivery = NonNullable<ReturnType<typeof emailDeliveryConfig>>;

export async function deliverEmail(delivery: EmailDelivery, email: DeliveryEmail, key?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let body: object = email;
  if (delivery.provider === 'brevo') {
    headers['api-key'] = delivery.apiKey;
    const to = email.to.map((address) => ({ email: address }));
    const escaped = email.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    body = {
      sender: { name: 'Raasta', email: email.from },
      subject: email.subject,
      textContent: email.text,
      htmlContent: `<html><body><p>${escaped.replace(/\n/g, '<br>')}</p></body></html>`,
      ...(key ? { messageVersions: [{ to }], headers: { idempotencyKey: key } } : { to }),
    };
  } else {
    headers.Authorization = `Bearer ${delivery.apiKey}`;
    if (key) headers['Idempotency-Key'] = key;
  }

  const response = await fetch(delivery.endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  if (key && delivery.provider === 'brevo' && response.status === 400) {
    const result = await response.json().catch(() => null);
    return { accepted: result?.code === 'duplicate_parameter', status: response.status };
  }
  await response.body?.cancel();
  return { accepted: response.ok, status: response.status };
}

export async function sendVerificationLink(delivery: EmailDelivery, to: string, url: string): Promise<void> {
  const result = await deliverEmail(delivery, {
    from: delivery.from, to: [to], subject: 'Verify your Raasta email',
    text: `Confirm your email to receive Raasta deadline reminders:\n\n${url}\n\nIf you did not request reminders, you can ignore this email.`,
  });
  if (!result.accepted) throw new Error(`Email verification delivery failed (HTTP ${result.status}).`);
}
