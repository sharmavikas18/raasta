import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getRaastaSession } from '@/lib/auth';

export async function requireWorkspaceSession() {
  const session = await getRaastaSession(await headers());
  if (!session) redirect('/login');
  return session;
}
