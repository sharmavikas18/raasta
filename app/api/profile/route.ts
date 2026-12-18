import { getAuth, getRaastaSession } from '@/lib/auth';
import { emailDeliveryConfig } from '@/lib/api/email';
import { requireUser } from '@/lib/api/identity';
import { routeErrorResponse } from '@/lib/api/routeError';
import { journeyStore } from '@/lib/domain/journeyStore';
import { transaction } from '@/lib/storage/database';
import type { ConstraintType, User } from '@/types/domain';

const constraints = new Set<ConstraintType>(['STEP_FREE', 'VISUAL_ASSISTANCE', 'HEARING_COMMUNICATION', 'REDUCED_WALKING']);
const preferenceKeys = ['deadlineReminders', 'journeyChanges', 'newInsights'] as const;

export async function GET(request: Request) {
  try {
    return Response.json({ user: await journeyStore.getUser(await requireUser(request)) });
  } catch (error) {
    return routeErrorResponse(error, 'Failed to fetch profile.');
  }
}

export async function PATCH(request: Request) {
  try {
    const userId = await requireUser(request);
    const { constraintType, enabled, notificationPreferences, preferredLanguage, name } = await request.json() ?? {};
    if (constraintType !== undefined && (!constraints.has(constraintType) || typeof enabled !== 'boolean')) {
      return Response.json({ error: 'Provide a supported accessibility preference and boolean state.' }, { status: 400 });
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.trim().length > 80)) {
      return Response.json({ error: 'Enter a display name between 1 and 80 characters.' }, { status: 400 });
    }
    if (preferredLanguage !== undefined && (typeof preferredLanguage !== 'string' || !/^[a-zA-Z-]{2,35}$/.test(preferredLanguage))) {
      return Response.json({ error: 'Provide a valid language tag.' }, { status: 400 });
    }
    if (notificationPreferences !== undefined && (!notificationPreferences || typeof notificationPreferences !== 'object' ||
      Array.isArray(notificationPreferences) || preferenceKeys.some((key) =>
        key in notificationPreferences && typeof notificationPreferences[key] !== 'boolean'))) {
      return Response.json({ error: 'Notification preferences must be boolean values.' }, { status: 400 });
    }

    const remindByEmail = notificationPreferences?.deadlineReminders === true && emailDeliveryConfig();
    const session = remindByEmail ? await getRaastaSession(request.headers) : null;
    const verificationPending = Boolean(session && !session.user.emailVerified);
    if (session && verificationPending) {
      await (await getAuth()).api.sendVerificationEmail({
        headers: request.headers,
        body: { email: session.user.email, callbackURL: '/dashboard' },
      });
    }

    const user = await transaction(async () => {
      const current = await journeyStore.getUser(userId);
      const updates: Partial<User> = {};
      if (typeof name === 'string') updates.name = name.trim();
      if (preferredLanguage !== undefined) updates.preferredLanguage = preferredLanguage;
      if (constraintType !== undefined) {
        updates.accessibilityPreferences = [
          ...current.accessibilityPreferences.filter((preference) => preference.constraintType !== constraintType),
          { constraintType, enabled, source: 'VERIFIED_USER', updatedAt: new Date().toISOString() },
        ];
      }
      if (notificationPreferences !== undefined) {
        updates.notificationPreferences = { ...current.notificationPreferences };
        for (const key of preferenceKeys) {
          if (key in notificationPreferences) updates.notificationPreferences[key] = notificationPreferences[key];
        }
      }
      const updated = await journeyStore.updateUser(userId, updates);
      if (constraintType !== undefined) {
        for (const journey of await journeyStore.getJourneys(userId)) {
          if (journey.status === 'ACTIVE') await journeyStore.adaptAccessibility(journey.id, userId);
        }
      }
      return updated;
    });
    return Response.json({ user, verificationPending });
  } catch (error) {
    return routeErrorResponse(error, 'Failed to update profile.');
  }
}
