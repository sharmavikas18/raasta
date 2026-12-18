'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export default function CreateJourneyForm({ aiAvailable }: { aiAvailable: boolean }) {
  const router = useRouter();
  const [manual, setManual] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const intent = String(data.get('intent') ?? '').trim();
    const steps = String(data.get('steps') ?? '').split('\n').map(step => step.trim()).filter(Boolean);
    const localDeadline = String(data.get('deadline') ?? '');
    setBusy(true);
    setError('');
    try {
      const body = manual ? { intent, steps, deadline: localDeadline ? new Date(localDeadline).toISOString() : null } : { intent };
      const response = await fetch('/api/journeys', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save this journey.');
      router.push(`/journeys/${data.journeyId}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save this journey.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account-sheet journey-create">
      <h1>Build a journey</h1>
      <form className="raasta-form" onSubmit={submit}>
        <label>{manual ? 'Your goal' : 'Describe your goal'}<textarea name="intent" rows={2} maxLength={manual ? 250 : 2000} placeholder="e.g. Submit my scholarship application" required /></label>
        {manual && <>
          <label>Steps in order<textarea name="steps" rows={5} placeholder={'Request an income certificate\nCollect my transcripts\nSubmit the application'} required /></label>
          <p>Put one step on each line. Each step unlocks the next.</p>
          <label>Deadline (optional)<input type="datetime-local" name="deadline" /></label>
        </>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="sketch-button" type="submit" disabled={busy}>{busy ? 'Building…' : 'Build journey'}</button>
        {aiAvailable && <button type="button" className="scribble-control" onClick={() => { setManual(!manual); setError(''); }}>
          {manual ? 'Suggest steps with AI' : 'Enter my own steps'}
        </button>}
      </form>
    </div>
  );
}
