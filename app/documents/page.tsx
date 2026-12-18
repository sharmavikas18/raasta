import Link from 'next/link';
import DocumentForm from '@/components/journey/DocumentForm';
import { IS_MOCK_AI } from '@/lib/api/bedrock';

export default function DocumentsPage() {
  return (
    <div className="account-sheet journey-create">
      <h1>Analyze a notice</h1>
      {IS_MOCK_AI ? <p>Document analysis is unavailable right now. <Link href="/journeys/new" className="underline">Build a journey from your own steps</Link>.</p>
        : <DocumentForm />}
    </div>
  );
}
