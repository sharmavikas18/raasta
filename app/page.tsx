import Link from 'next/link';
import { CONFERENCE_NODES, SCHOLARSHIP_NODES } from '@/lib/mock/demoData';
import { Icon } from '@/components/ui/Icon';

const examples = [
  {
    title: 'Apply for a scholarship',
    icon: 'file',
    tasks: SCHOLARSHIP_NODES.slice(0, 3),
    next: 'Get the income certificate before you start the application.',
  },
  {
    title: 'Attend a conference in Delhi',
    icon: 'calendar',
    tasks: [CONFERENCE_NODES[0], CONFERENCE_NODES[2], CONFERENCE_NODES[4]],
    next: 'Confirm the venue and a step-free entrance before you travel.',
  },
] as const;

export default function LandingPage() {
  return (
    <div className="raasta-landing">
      <section className="landing-hero">
        <div className="landing-intro">
          <h1>Big plans.<br /><span>Clear next steps.</span></h1>
          <p>Raasta turns a goal or a notice into a plan you can follow. See what needs to happen first, what could block you, and when it&apos;s due.</p>
          <div className="hero-actions">
            <Link href="/signup" className="sketch-button">Create a free account →</Link>
            <Link href="/login" className="scribble-control">Log in</Link>
          </div>
        </div>
        <aside className="landing-note" aria-label="Example of how Raasta works">
          <Icon name="pin" size={23} />
          <h2>What comes first?</h2>
          <p>Applying for a scholarship</p>
          <ul><li>Check eligibility</li><li>Request income certificate</li><li>Submit the application</li></ul>
          <strong>Next up: Request your certificate.</strong>
        </aside>
      </section>
      <section className="landing-examples" aria-labelledby="example-heading">
        <h2 id="example-heading">See a journey in action</h2>
        <p>These sample plans show how Raasta connects steps and surfaces a next action.</p>
        <div className="landing-example-grid">
          {examples.map(example => (
            <article key={example.title} className="landing-example">
              <Icon name={example.icon} size={22} />
              <h3>{example.title}</h3>
              <ol>{example.tasks.map(task => <li key={task.id}>{task.title}</li>)}</ol>
              <p>{example.next}</p>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
