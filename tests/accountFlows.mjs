import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = process.env.BASE_URL || 'http://localhost:3000';
const password = `Local-test-${randomUUID()}`;

async function request(path, { method = 'GET', body, cookie, expected = 200 } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  assert.equal(response.status, expected, `${method} ${path} returned ${response.status}: ${raw.slice(0, 220)}`);
  return {
    data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw,
    cookie: response.headers.getSetCookie().map(line => line.split(';')[0]).join('; '),
    location: response.headers.get('location'),
  };
}

async function register(name) {
  const email = `raasta-${randomUUID()}@example.com`;
  const response = await request('/api/auth/sign-up/email', { method: 'POST', body: { name, email, password } });
  assert.match(response.cookie, /session_token=/);
  return { email, cookie: response.cookie };
}

assert.match((await request('/')).data, /See a journey in action/);
assert.equal((await request('/journeys/new', { expected: 307 })).location, '/login');
await request('/api/journeys', { expected: 401 });

const first = await register('Avery');
const second = await register('Blair');
assert.deepEqual((await request('/api/journeys', first)).data.journeys, []);
assert.equal((await request('/api/profile', first)).data.user.name, 'Avery');
await request('/api/profile', { ...first, method: 'PATCH', body: { name: 'Avery Plan' } });
assert.equal((await request('/api/profile', first)).data.user.name, 'Avery Plan');
assert.equal((await request('/api/profile', second)).data.user.name, 'Blair');

const journey = await request('/api/journeys', {
  ...first, method: 'POST', body: { intent: 'Prepare a personal portfolio', steps: ['Choose my work', 'Publish the portfolio'], deadline: null },
});
assert.equal(journey.data.detail.journey.title, 'Prepare a personal portfolio');
assert.equal(journey.data.detail.nodes.length, 2);
assert.equal(journey.data.detail.dependencies.length, 1);
const id = journey.data.journeyId;
await request(`/api/journeys/${id}`, { ...second, expected: 403 });
await request(`/api/journeys/${id}`, { expected: 401 });
assert.deepEqual((await request('/api/journeys', second)).data.journeys, []);
const [step] = journey.data.detail.nodes;
await request(`/api/nodes/${step.id}`, { ...first, method: 'PATCH', body: { journeyId: id, status: 'COMPLETED' } });
const saved = await request(`/api/journeys/${id}`, first);
assert.equal(saved.data.nextAction.title, 'Publish the portfolio');

await request('/api/auth/sign-out', { ...first, method: 'POST', body: {} });
await request('/api/journeys', { ...first, expected: 401 });
const returned = await request('/api/auth/sign-in/email', { method: 'POST', body: { email: first.email, password } });
assert.equal((await request('/api/journeys', returned)).data.journeys[0].id, id);
console.log('Passed landing, signup, profile isolation, journey dependencies, task progress, logout, and login.');
