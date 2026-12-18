import { query } from '@/lib/storage/database';

export async function takeProviderSlot(userId: string, action: 'ai' | 'pdf-upload'): Promise<boolean> {
  const day = Math.floor(Date.now() / 86_400_000);
  const limit = action === 'ai' ? 12 : 8;
  const rows = await query(
    `INSERT INTO provider_usage (user_id, action, day, count) VALUES (?, ?, ?, 1)
     ON CONFLICT (user_id, action, day) DO UPDATE SET count = count + 1 WHERE count < ?
     RETURNING count`,
    userId, action, day, limit
  );
  return rows.length > 0;
}
