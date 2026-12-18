# Raasta

Raasta turns a goal or scholarship notice into a plan with prerequisites, a readiness estimate, and a next action. The landing page shows public examples. Users can create an account, set accessibility preferences, and build private journeys from their own tasks.

## Run locally

Use Node.js 24 or later.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. Create a local account and build a manual journey. The fixed AI responses are reserved for test identities. SQLite stores journeys, profiles, notices, and reminder delivery state in `.raasta/raasta.sqlite`. Set `RAASTA_DATABASE_PATH` to use a different path. Mount this path on a persistent volume for production and include it in backups. Serve the app and run its background endpoint against the same local database on one host. Independent instances with separate or ephemeral disks will have separate state. On Vercel, attach a Turso database and set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` through the integration. The backend requires hosted storage on Vercel and initializes its SQLite schema on demand. Use separate databases for Preview and Production.

```sh
npm test
# Against a running local server with no test identity override
node tests/accountFlows.mjs

RAASTA_TEST_IDENTITIES=true npm run dev
# In another terminal, against the demo server
node tests/e2eHttpIntegration.mjs
```

Stop the dev server before running `npm run test:production-flows`. That suite starts its own server, database, and fake email provider and checks persistence across a restart. It uses no AWS resources or real email.

## Production configuration

### Accounts

Set `BETTER_AUTH_SECRET` to a stable random secret of at least 32 characters and use HTTPS. Use `RAASTA_ORIGIN` or `BETTER_AUTH_URL` for the public account origin. Account tables and rate limits use the same deployment database as the journey engine. A deployment without AI credentials should leave mock mode enabled and users can still build their own plans. Email/password accounts sign in immediately. If email delivery is configured, the dashboard reminder control sends a verification link before any reminder is eligible.

For service integrations and the live smoke test, you can optionally run Raasta behind a trusted identity gateway that forwards verified identities to the backend. Set `RAASTA_ORIGIN` to the external app origin, for example `https://raasta.example.com`, and `RAASTA_GATEWAY_SECRET` to a random secret of at least 32 characters. At the gateway, strip any inbound copies of the following headers, then inject them from the authenticated session and server configuration.

| Header | Value |
| --- | --- |
| `x-raasta-subject` | Stable, unique identity subject. Prefix it with the issuer if the gateway supports multiple identity providers. |
| `x-raasta-verified-email` | Email from the verified identity claim. Omit it when the identity provider has not verified the address. |
| `x-raasta-gateway-secret` | The same secret as `RAASTA_GATEWAY_SECRET`, supplied by the gateway. |

Keep the application upstream private and treat the shared gateway secret as a credential. The app derives its account ID from the authenticated subject, so the same account sees its saved plans on any device after gateway sign-in. Serve the production app over HTTPS. `RAASTA_TEST_IDENTITIES` is for tests only.

### Private PDFs and AI

On Vercel, connect a private Blob store, with `BLOB_STORE_ID` and project OIDC authentication. The app issues a time-bound signed PUT URL for a single object and checks ownership, size, type, and PDF signature before interpretation. For Cloudflare Workers AI, set `RAASTA_AI_PROVIDER=cloudflare`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_WORKERS_AI_TOKEN` using the Workers AI API token template scoped to the account. Keep the Cloudflare account on Workers Free. Raasta extracts text on the server from PDFs with a text layer and sends it to Workers AI. PDFs without selectable text can still be uploaded, and their contents can be pasted into the notice form for analysis. The extraction limit is 100 pages and 75,000 characters.

For the Vercel AI Gateway adapter, set `RAASTA_AI_PROVIDER=gateway` after enabling AI Gateway access for the Vercel team. The optional `RAASTA_GATEWAY_MODEL` overrides the PDF-capable model. The SDK uses the project OIDC token on Vercel. Browser and API requests still work for manual journeys if no AI provider is enabled.

For AWS instead, set `MOCK_AI=false`, `AWS_REGION`, `RAASTA_DOCUMENTS_BUCKET`, and `BEDROCK_DOCUMENT_MODEL_ID`. Choose a Bedrock Converse model that supports PDF input in Converse in the selected region. Set `BEDROCK_MODEL_ID` to a Claude model available to the deployment for goal and pasted-text interpretation. Use a private, dedicated S3 bucket in the selected region with public access blocked. Enable S3 CORS for PUT from `RAASTA_ORIGIN` and allow the browser's `Content-Type` header and any AWS headers in the signed request.

The app issues five-minute presigned URLs for one object and the nominated byte length, up to 10 MB. Before analysis it checks account ownership, object size, content type, and PDF signature. The server reads an internal copy with no browser upload URL and sends its bytes to Bedrock. The app role needs `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` below `private/`, plus model invocation permission. Keep bucket versioning off for this dedicated document bucket or configure a lifecycle to permanently remove noncurrent versions created by writes and deletes.

### Delivery and cleanup

On Vercel, set `CRON_SECRET` to a separate random secret of at least 32 characters. The Vercel schedule calls the job route every 15 minutes. On a self-hosted deployment set `RAASTA_JOB_SECRET` instead and run `npm run jobs` as a supervised process alongside the app. Set `RAASTA_INTERNAL_URL` if the upstream is not `http://127.0.0.1:3000`. A host scheduler can also call `POST /api/internal/jobs` once a minute with `Authorization: Bearer <RAASTA_JOB_SECRET>`. Allow the internal scheduler to reach this endpoint independently of interactive gateway sign-in. Monitor the response counts and the server's structured `notice_analysis_failed`, `reminder_delivery_deferred`, `reminder_delivery_rejected`, and `notice_purge_failed` events.

For Brevo reminders and verification emails, set `RAASTA_EMAIL_PROVIDER=brevo`, `BREVO_API_KEY`, and `RAASTA_EMAIL_FROM` to the sender email address verified in Brevo. Use the plain address without a display name. Brevo deduplicates uncertain sends within its 30-minute window. Raasta stops retrying when the key is about to expire to prevent duplicate reminders. For Resend, set `RESEND_API_KEY` and set `RAASTA_EMAIL_FROM` to an address on a verified sending domain. A reminder is eligible within 24 hours when the journey is active, the owner confirmed its deadline, and the account with a verified email opted in. A changed deadline, completed journey, or opt-out makes the previous reminder ineligible. Transient delivery failures retry with the same provider idempotency key. The same job also removes deleted PDFs once the upload URL has expired, and abandons unused upload reservations after one day.

## API workflows

The browser asks the user to review a notice before creating a journey. Integrations can use the same endpoints.

| Method and path | Behavior |
| --- | --- |
| `POST /api/documents/upload-url` | Request a private PDF upload URL with `fileName`, `contentType`, and `size`. |
| `POST /api/documents` | Analyze `s3Key` or `documentText`. Pass `draft: true` to stop at review. Requests without `draft` still receive a journey with an unconfirmed deadline. |
| `GET /api/documents/:id` | Read the extraction, including the deadline excerpt and PDF page when available, eligibility, documents, and uncertainties. |
| `PATCH /api/documents/:id` | Correct extraction fields before publishing. Pass a deadline with an explicit ISO 8601 time and offset, or `null`. |
| `POST /api/documents/:id` | Publish or confirm with `{ "confirmed": true }`. Repeated requests return the same journey. |
| `PATCH /api/journeys/:id` | Edit the goal title or set a deadline with `deadlineConfirmed: true`. Pass a null deadline to remove it. |
| `PATCH /api/profile` | Set `{ "notificationPreferences": { "deadlineReminders": true } }` to opt a verified account into email delivery. |
| `DELETE /api/documents/:id` or `DELETE /api/journeys/:id` | Remove the notice and its linked plan or delete a goal-only journey. The background job purges the private PDF. |

## Live smoke test

Use a dedicated preview deployment with its own database and no real customer accounts. Provide `RAASTA_SMOKE_URL` for that deployment, `RAASTA_SMOKE_EMAIL` for the authorized test inbox, `RAASTA_GATEWAY_SECRET` and the job secret in the shell environment. For a Vercel-protected preview, supply `RAASTA_SMOKE_VERCEL_BYPASS` as an automation bypass secret for that project. Run `npm run test:live`. It uploads a generated scholarship PDF, checks the extracted cutoff with its time zone, confirms the draft, opts its synthetic test account into email, checks that a duplicate worker run does not send twice, and removes the test notice. The provider accepting a send and the email arriving in the inbox are separate checks.

## Build

```sh
npm run build
npm start
```

Webpack is also available via `npm run build -- --webpack`.
