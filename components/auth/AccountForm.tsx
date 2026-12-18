'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';

export default function AccountForm({ signup = false }: { signup?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const email = String(values.get('email')).trim();
    const password = String(values.get('password'));
    const name = String(values.get('name') ?? '').trim();
    if (signup && !name) {
      setError('Enter the name you want to use in Raasta.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const { error } = signup
        ? await authClient.signUp.email({ name, email, password })
        : await authClient.signIn.email({ email, password });
      if (error) {
        setError(error.message || 'The account request could not be completed.');
        return;
      }
      router.replace(signup ? '/profile' : '/dashboard');
      router.refresh();
    } catch {
      setError('Raasta could not connect. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account-sheet">
      <h1>{signup ? 'Create your account' : 'Log in to Raasta'}</h1>
      <form className="raasta-form" onSubmit={submit}>
        {signup && <label>Your name<input name="name" autoComplete="name" maxLength={80} required /></label>}
        <label>Email<input type="email" name="email" autoComplete="email" maxLength={254} required /></label>
        <label>Password<input type="password" name="password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={signup ? 12 : undefined} maxLength={128} aria-describedby={signup ? 'password-help' : undefined} required /></label>
        {signup && <p id="password-help">Use at least 12 characters.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="sketch-button" type="submit" disabled={busy}>{busy ? 'Working…' : signup ? 'Create account' : 'Log in'}</button>
      </form>
      <p className="account-switch">{signup ? 'Already have an account?' : 'New to Raasta?'} <Link href={signup ? '/login' : '/signup'}>{signup ? 'Log in' : 'Create an account'}</Link></p>
    </div>
  );
}
