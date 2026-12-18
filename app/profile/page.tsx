import { journeyStore } from '@/lib/domain/journeyStore';
import { requireWorkspaceSession } from '@/lib/workspace-session';
import ProfileSettings from '@/components/auth/ProfileSettings';

export default async function ProfilePage() {
  const { user } = await requireWorkspaceSession();
  const id = `account_${user.id}`;
  await journeyStore.ensureAccount(id, user.emailVerified ? user.email : null, user.name);
  return <ProfileSettings initialUser={await journeyStore.getUser(id)} email={user.email} />;
}
