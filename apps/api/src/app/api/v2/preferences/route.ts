import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { ACCOUNT_GONE_DETAIL, requireUser } from '@/lib/auth/require-user';
import { getPreferences, setPreferences } from '@/lib/db/preferences';
import { readJsonBody } from '@/lib/json-body';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

// GET /api/v2/preferences - Get all user preferences
export const GET = withReporting(PLACES.preferencesGet, async function GET(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const prefs = await getPreferences(user.id);

    // Convert to key-value object
    const prefsObject: Record<string, string> = {};
    for (const pref of prefs) {
      prefsObject[pref.key] = pref.value;
    }

    return NextResponse.json(prefsObject);
  } catch (error) {
    return failureAnswer(
      PLACES.preferencesGet,
      { error, logAs: 'Get preferences error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getPreferences
    );
  }
});

const updatePreferencesSchema = z.record(z.string(), z.string());

// PUT /api/v2/preferences - Update user preferences
export const PUT = withReporting(PLACES.preferencesPut, async function PUT(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;

    const read = await readJsonBody(request, PLACES.preferencesPut);
    if ('invalid' in read) return read.invalid;
    const parseResult = updatePreferencesSchema.safeParse(read.body);
    if (!parseResult.success) {
      return createErrorResponse('Invalid preferences format', 422);
    }

    const prefsToUpdate: Record<string, string> = parseResult.data;

    // All of them or none; returns the updated preferences
    const prefs = await setPreferences(user.id, prefsToUpdate);
    if (!prefs) {
      // The account was deleted while this ran: the answer requireUser gives one already gone.
      return createErrorResponse(ACCOUNT_GONE_DETAIL, 401);
    }
    const prefsObject: Record<string, string> = {};
    for (const pref of prefs) {
      prefsObject[pref.key] = pref.value;
    }

    return NextResponse.json(prefsObject);
  } catch (error) {
    return failureAnswer(
      PLACES.preferencesPut,
      { error, logAs: 'Update preferences error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.updatePreferences
    );
  }
});
