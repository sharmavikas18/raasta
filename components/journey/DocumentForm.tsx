'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { DocumentExtractionResult } from '@/lib/api/validation';

async function jsonRequest(path: string, method: string, data: object) {
  const response = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The notice could not be processed.');
  return result;
}

export default function DocumentForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ id: string; extraction: DocumentExtractionResult }>();
  const [deadline, setDeadline] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (review) {
        const current = await jsonRequest(`/api/documents/${review.id}`, 'PATCH', {
          deadline: deadline ? new Date(deadline).toISOString() : null,
        });
        setReview(current);
        const journey = await jsonRequest(`/api/documents/${review.id}`, 'POST', { confirmed: true });
        router.push(`/journeys/${journey.journeyId}`);
        return;
      }

      const file = form.get('pdf');
      const documentText = String(form.get('text') ?? '').trim();
      let s3Key: string | undefined;
      let fileName: string | undefined;
      if (file instanceof File && file.size > 0) {
        fileName = file.name;
        const target = await jsonRequest('/api/documents/upload-url', 'POST', {
          fileName, size: file.size, contentType: file.type,
        });
        const upload = await fetch(target.uploadUrl, {
          method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: file,
        });
        if (!upload.ok) throw new Error('Your PDF could not be uploaded.');
        s3Key = target.key;
      } else if (!documentText) {
        throw new Error('Choose a PDF or paste the notice text.');
      }

      const result = await jsonRequest('/api/documents', 'POST', { s3Key, fileName, documentText, draft: true });
      const date = result.extraction.deadline ? new Date(result.extraction.deadline) : null;
      setDeadline(date ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
      setReview(result);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The notice could not be processed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="raasta-form">
      {review ? <>
        <h2>{review.extraction.title}</h2>
        {review.extraction.deadlineSource && <blockquote>{review.extraction.deadlineSource.excerpt}</blockquote>}
        <label>Confirm or correct the deadline<input type="datetime-local" value={deadline} onChange={event => setDeadline(event.target.value)} /></label>
        {review.extraction.uncertainties.length > 0 && <ul className="list-disc pl-5">
          {review.extraction.uncertainties.map((item, index) => <li key={index}>{item}</li>)}
        </ul>}
      </> : <>
        <label>Upload a PDF<input type="file" accept="application/pdf,.pdf" name="pdf" /></label>
        <label>Or paste the notice text<textarea name="text" rows={6} maxLength={75000} /></label>
      </>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <button type="submit" className="sketch-button" disabled={busy}>
        {busy ? 'Working…' : review ? 'Confirm and create journey' : 'Analyze notice'}
      </button>
    </form>
  );
}
