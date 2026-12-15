import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { LEGACY_DETAIL, requestPasswordReset, tooManyRequestsResponse } from '@/lib/auth-service/legacy';
import { limitLegacyRoute } from '@/lib/auth-service/limits';
import { createErrorResponse } from '@/lib/error-response';
import { report } from '@/lib/report';
import { failureAnswer } from '@/lib/report/answers';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

// Legacy reset request over apps/auth (spec 300, plan phase 8). apps/auth
// sends the legacy-shaped link, and answers every email alike, with one rate
// budget for known and unknown addresses. An apps/auth outage is a 503 (the
// same for every address); any other failure still answers success, as today,
// so the route never tells whether an address exists.

const requestSchema = z.object({
  email: z.string().email('Invalid email format'),
});

export const POST = withReporting(PLACES.requestPasswordResetPost, async function POST(request: NextRequest) {
  const limited = limitLegacyRoute(request, 'request_password_reset');
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return createErrorResponse('Invalid request body', 422);
  }

  const parseResult = requestSchema.safeParse(body);
  if (!parseResult.success) {
    const errors = parseResult.error.issues.map((i) => i.message);
    return createErrorResponse(errors.join(', '), 422);
  }

  try {
    const result = await requestPasswordReset(parseResult.data.email);
    if (result.kind === 'rate_limited') return tooManyRequestsResponse(result.retryAfter);
  } catch (error) {
    // An outage is the same for every address, so the 503 tells nothing about
    // which exist; the layer never lets a dead apps/auth look like success.
    if (error instanceof AuthServiceUnavailableError) {
      return failureAnswer(
        PLACES.authService,
        { error, logAs: 'Request password reset: apps/auth unavailable', fields: { status: error.status } },
        { shape: 'detail', status: 503 },
        LEGACY_DETAIL.unavailable
      );
    }
    report(PLACES.requestPasswordResetPost, error, { logAs: 'Request password reset error:' });
  }
  return NextResponse.json({ status: 'success' });
});
