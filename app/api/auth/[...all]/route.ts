import { getAuth } from '@/lib/auth';
import { routeErrorResponse } from '@/lib/api/routeError';

async function handle(request: Request) {
  try {
    return await (await getAuth()).handler(request);
  } catch (error) {
    return routeErrorResponse(error, 'Raasta could not process the account request.');
  }
}

export { handle as GET, handle as POST };
