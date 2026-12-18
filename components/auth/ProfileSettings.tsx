'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AccessibilityProfile } from '@/components/accessibility/AccessibilityProfile';
import { authClient } from '@/lib/auth-client';
import type { User } from '@/types/domain';

export default function ProfileSettings({ initialUser, email }: { initialUser: User; email: string }) {
  const router = useRouter();
  const [user, setUser] = useState(initialUser);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function update(updates: object) {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/profile', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updates),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save your profile.');
      setUser(result.user);
      setNotice('Profile saved.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  }

  async function signOut() {
    setError('');
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error();
      router.replace('/');
      router.refresh();
    } catch {
      setError('Could not log out. Try again.');
    }
  }

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void update({ name: new FormData(event.currentTarget).get('name') });
  }

  return (
    <div className="max-w-3xl mx-auto space-y-8 py-4 profile-page">
      <h1>My profile</h1>
      <div className="rounded-2xl border p-6 space-y-4">
        <p>{email}</p>
        <form className="raasta-form" onSubmit={saveName}>
          <label>Display name<input name="name" defaultValue={user.name} maxLength={80} required /></label>
          <button type="submit" className="sketch-button" disabled={saving}>Save profile</button>
        </form>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      <AccessibilityProfile preferences={user.accessibilityPreferences}
        isSaving={saving} onToggle={(constraintType, enabled) => void update({ constraintType, enabled })} />
      <div className="hero-actions">
        <Link href="/journeys/new" className="sketch-button">Create a journey →</Link>
        <button type="button" className="scribble-control" onClick={signOut}>Log out</button>
      </div>
    </div>
  );
}
