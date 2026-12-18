export function emailDeliveryConfig() {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RAASTA_EMAIL_FROM;
  if (!apiKey || !from) return null;
  return {
    apiKey,
    from,
    endpoint: process.env.NODE_ENV !== 'production' && process.env.RAASTA_TEST_IDENTITIES === 'true' && process.env.RAASTA_TEST_EMAIL_ENDPOINT
      ? process.env.RAASTA_TEST_EMAIL_ENDPOINT
      : 'https://api.resend.com/emails',
  };
}

export async function sendVerificationLink(
  delivery: NonNullable<ReturnType<typeof emailDeliveryConfig>>,
  to: string,
  url: string
): Promise<void> {
  const response = await fetch(delivery.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${delivery.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: delivery.from, to: [to], subject: 'Verify your Raasta email',
      text: `Confirm your email to receive Raasta deadline reminders:\n\n${url}\n\nIf you did not request reminders, you can ignore this email.`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Email verification delivery failed (HTTP ${response.status}).`);
}
