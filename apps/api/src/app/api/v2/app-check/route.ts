import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { config } from '@/lib/config';
import { readJsonBody } from '@/lib/json-body';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

const requestSchema = z.object({
  platform: z.string().min(1),
  native_application_version: z.string(),
  native_build_version: z.string(),
});

export const POST = withReporting(PLACES.appCheckPost, async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const read = await readJsonBody(request, PLACES.appCheckPost);
    if ('invalid' in read) return read.invalid;
    const parseResult = requestSchema.safeParse(read.body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message).join(', ');
      return NextResponse.json({ detail: errors }, { status: 400 });
    }

    const { platform, native_build_version } = parseResult.data;
    const { maintenanceMode, ios, android } = config.appVersion;

    // Web platform only checks maintenance mode
    if (platform.toLowerCase() === 'web') {
      return NextResponse.json({
        maintenance_mode: maintenanceMode,
        update_available: false,
        force_update_required: false,
      });
    }

    // Mobile platforms: validate build version is an integer
    const buildVersion = parseInt(native_build_version, 10);
    if (isNaN(buildVersion)) {
      return NextResponse.json(
        { detail: 'Invalid native_build_version: must be a valid integer' },
        { status: 400 }
      );
    }

    let updateAvailable = false;
    let forceUpdateRequired = false;

    if (platform.toLowerCase() === 'ios') {
      if (buildVersion < ios.minimumBuild) {
        forceUpdateRequired = true;
      }
      if (buildVersion < ios.latestBuild) {
        updateAvailable = true;
      }
    } else if (platform.toLowerCase() === 'android') {
      if (buildVersion < android.minimumBuild) {
        forceUpdateRequired = true;
      }
      if (buildVersion < android.latestBuild) {
        updateAvailable = true;
      }
    } else {
      return NextResponse.json(
        { detail: "Invalid platform: must be 'web', 'ios', or 'android'" },
        { status: 400 }
      );
    }

    return NextResponse.json({
      maintenance_mode: maintenanceMode,
      update_available: updateAvailable,
      force_update_required: forceUpdateRequired,
    });
  } catch (error) {
    return failureAnswer(
      PLACES.appCheckPost,
      { error, logAs: '[app-check] error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.internalServerError
    );
  }
});
