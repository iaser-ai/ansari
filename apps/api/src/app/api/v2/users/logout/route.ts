import { NextRequest, NextResponse } from 'next/server';
import { ACCOUNT_GONE_DETAIL, requireUser, bearerToken } from '@/lib/auth/require-user';
import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { revokeSessions, unavailableResponse } from '@/lib/auth-service/legacy';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

// Legacy logout over apps/auth (spec 300, plan phase 8; G-3): the legacy client
// sends only its JWT, and logout ends EVERY session of the user, as today, at
// apps/auth's account endpoint, asked with that JWT. A token whose session has
// already ended is refused there, and here with the legacy 401. A JWT already
// issued stays valid until its exp (15 minutes, the accepted window).

export const POST = withReporting(PLACES.usersLogoutPost, async function POST(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) return authResult.error;

    const jwt = bearerToken(request.headers.get('Authorization')) as string;
    if (!(await revokeSessions(jwt))) return createErrorResponse(ACCOUNT_GONE_DETAIL, 401);
    return NextResponse.json({ message: 'Successfully logged out' });
  } catch (error) {
    if (error instanceof AuthServiceUnavailableError) {
      return unavailableResponse({
        error,
        logAs: 'Logout: apps/auth unavailable',
        fields: { status: error.status },
      });
    }
    return failureAnswer(
      PLACES.usersLogoutPost,
      { error, logAs: 'Logout error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.logout
    );
  }
});
