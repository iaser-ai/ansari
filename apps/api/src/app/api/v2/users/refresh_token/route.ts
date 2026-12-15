import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { LEGACY_DETAIL, mintJwt, unavailableResponse } from '@/lib/auth-service/legacy';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

// Legacy refresh over apps/auth (spec 300, plan phase 8): the refresh_token is
// the Better Auth session token. It is exchanged for a fresh JWT and returned
// unchanged, so concurrent refreshes with one token all succeed (issue #34),
// and any refresh slides the session forward once a day (30 days, 1 day).
// `status: 'success'` matches login and register: the legacy web app discards
// any refresh answer without it and signs the person out (issue #480).

const refreshSchema = z.object({
  refresh_token: z.string().min(1, 'Refresh token is required'),
});

export const POST = withReporting(PLACES.usersRefreshTokenPost, async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parseResult = refreshSchema.safeParse(body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const { refresh_token } = parseResult.data;
    const accessToken = await mintJwt(refresh_token);
    if (!accessToken) return createErrorResponse(LEGACY_DETAIL.invalidRefreshToken, 401);

    return NextResponse.json({
      status: 'success',
      access_token: accessToken,
      refresh_token,
      token_type: 'bearer',
    });
  } catch (error) {
    if (error instanceof AuthServiceUnavailableError) {
      return unavailableResponse({
        error,
        logAs: 'Token refresh: apps/auth unavailable',
        fields: { status: error.status },
      });
    }
    return failureAnswer(
      PLACES.usersRefreshTokenPost,
      { error, logAs: 'Token refresh error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.tokenRefresh
    );
  }
});
