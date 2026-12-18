import { NextResponse } from 'next/server';
import { domainErrorStatus, isDomainError } from '@/lib/domain/errors';

/** Convert known domain failures into stable API responses without leaking internals. */
export function routeErrorResponse(error: unknown, fallback: string): NextResponse {
  if (isDomainError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: domainErrorStatus(error) }
    );
  }

  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: 'Invalid JSON request.' }, { status: 400 });
  }
  console.error(JSON.stringify({ event: 'request_failed', route: fallback }));
  return NextResponse.json({ error: fallback }, { status: 500 });
}
