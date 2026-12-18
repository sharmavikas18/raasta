import { emailDeliveryConfig } from '@/lib/api/email';
import { journeyStore } from '@/lib/domain/journeyStore';
import PersonalDashboard from '@/components/journey/PersonalDashboard';
import { requireWorkspaceSession } from '@/lib/workspace-session';

export default async function DashboardPage() {
  const { user } = await requireWorkspaceSession();
  await journeyStore.ensureAccount(`account_${user.id}`, user.emailVerified ? user.email : null, user.name);
  const profile = await journeyStore.getUser(`account_${user.id}`);
  return <PersonalDashboard name={profile.name.trim().split(/\s+/)[0]}
    emailRemindersAvailable={Boolean(emailDeliveryConfig())}
    emailRemindersEnabled={profile.notificationPreferences.deadlineReminders}
    emailVerified={user.emailVerified} />;
}
