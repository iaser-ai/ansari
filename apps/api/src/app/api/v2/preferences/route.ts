import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { requireUser } from '@/lib/auth/require-user';
import { getPreferences, setPreference } from '@/lib/db/preferences';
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

    const body = await request.json();
    const parseResult = updatePreferencesSchema.safeParse(body);
    if (!parseResult.success) {
      return createErrorResponse('Invalid preferences format', 422);
    }

    const prefsToUpdate: Record<string, string> = parseResult.data;

    // Update each preference
    for (const [key, value] of Object.entries(prefsToUpdate)) {
      await setPreference(user.id, key, value as string);
    }

    // Return updated preferences
    const prefs = await getPreferences(user.id);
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
