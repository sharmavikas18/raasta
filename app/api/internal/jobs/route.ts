import { routeErrorResponse } from '@/lib/api/routeError';
import { validSecret } from '@/lib/api/identity';
import { runReminderJobs } from '@/lib/domain/reminders';

export const maxDuration = 300;

export async function POST(request: Request) {
  const token = request.headers.get('authorization');
  const secrets = [process.env.RAASTA_JOB_SECRET, process.env.CRON_SECRET];
  if (!secrets.some((secret) => secret && secret.length >= 32 && validSecret(token, `Bearer ${secret}`))) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  try {
    return Response.json(await runReminderJobs());
  } catch (error) {
    return routeErrorResponse(error, 'Could not run background jobs.');
  }
}
