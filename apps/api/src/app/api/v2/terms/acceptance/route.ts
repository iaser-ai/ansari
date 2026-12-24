import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { getClientId } from '@/lib/attribution';
import { ACCOUNT_GONE_DETAIL, requireUser } from '@/lib/auth/require-user';
import { getAcceptance, recordAcceptance } from '@/lib/db/terms-acceptances';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { CURRENT_TERMS } from '@/lib/terms/version';

// Agreement to the current terms (#484). It is recorded, not enforced: no
// other route reads it, and none refuses a person who has not agreed.

function acceptanceAnswer(acceptedAt: Date | null): NextResponse {
  return NextResponse.json({
    current_version: CURRENT_TERMS.version,
    accepted: acceptedAt !== null,
    accepted_at: acceptedAt?.toISOString() ?? null,
  });
}

// GET /api/v2/terms/acceptance - Has the caller agreed to the current terms?
export const GET = withReporting(PLACES.termsAcceptanceGet, async function GET(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const acceptance = await getAcceptance(authResult.user.id, CURRENT_TERMS.version);
    return acceptanceAnswer(acceptance?.acceptedAt ?? null);
  } catch (error) {
    return failureAnswer(
      PLACES.termsAcceptanceGet,
      { error, logAs: 'Get terms acceptance error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getTermsAcceptance
    );
  }
});

const acceptSchema = z.object({ version: z.string() });

/** The version the client displayed, or null when the body does not name one. */
async function displayedVersion(request: NextRequest): Promise<string | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  const parsed = acceptSchema.safeParse(body);
  return parsed.success ? parsed.data.version : null;
}

// POST /api/v2/terms/acceptance - Record the caller's agreement to the current terms
export const POST = withReporting(PLACES.termsAcceptancePost, async function POST(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    // A check that the person was shown these terms, never the value stored.
    const displayed = await displayedVersion(request);
    if (displayed === null) {
      return createErrorResponse('Invalid terms version', 422);
    }
    if (displayed !== CURRENT_TERMS.version) {
      return createErrorResponse('The terms have changed', 409);
    }

    const acceptedAt = await recordAcceptance({
      userId: authResult.user.id,
      version: CURRENT_TERMS.version,
      client: getClientId(request),
    });
    if (!acceptedAt) {
      // The account was deleted while this ran: the answer requireUser gives one already gone.
      return createErrorResponse(ACCOUNT_GONE_DETAIL, 401);
    }
    return acceptanceAnswer(acceptedAt);
  } catch (error) {
    return failureAnswer(
      PLACES.termsAcceptancePost,
      { error, logAs: 'Record terms acceptance error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.recordTermsAcceptance
    );
  }
});
