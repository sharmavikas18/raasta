import CreateJourneyForm from '@/components/journey/CreateJourneyForm';
import { IS_MOCK_AI } from '@/lib/api/bedrock';

export default function NewJourneyPage() {
  return <CreateJourneyForm aiAvailable={!IS_MOCK_AI} />;
}
