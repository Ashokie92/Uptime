# Uptime Desk

Uptime Desk checks public websites continuously, emails owners about incidents, and reports availability and response time by URL. Each monitor has a date-filtered Excel download.

## Run locally

On Windows with Node.js 24, run these PowerShell commands from the repository directory. PostgreSQL, the worker, and the local email inbox start automatically.

```powershell
npm.cmd ci
npm.cmd run local
```

Open `http://localhost:3000` while the command is running. For a new local demo account, choose **Register**, enter your email, and verify with `000000`. Returning users enter their email and select **Open this verification email** on the code screen. The link opens the email for that request in the local inbox. Use **Add website** in the dashboard after signing in. Monitor history persists in `.uptime-local/`. Press `Ctrl+C` in the terminal to stop the local services. Run `npm.cmd run build` after changing the web source to update the production build used by the launcher.

### Docker Compose

With Docker and the Compose plugin installed, run this from the repository directory.

```sh
docker compose up --build
```

Open the app at `http://localhost:3000` and Mailpit at `http://localhost:8025`. Register or sign in by email and enter the 6-digit code from Mailpit. Add a website in the dashboard. Local Compose uses demo credentials, binds the web and Mailpit ports to loopback, and keeps PostgreSQL on its internal network.

To run against an existing local PostgreSQL and SMTP service, use Node.js 24 and copy `.env.example` to `.env`. Set `DATABASE_URL` and `SMTP_HOST` to reachable addresses. Use a database dedicated to this application. PowerShell users can use `npm.cmd` wherever the examples use `npm`.

```sh
npm ci
node --env-file=.env --import tsx scripts/migrate.ts
node --env-file=.env --import tsx scripts/worker.ts
```

In a second terminal, start the development server with `npm run dev`. Use exactly the browser origin configured in `APP_ORIGIN`.

## How it works

The Next.js application serves the entry form, dashboard and authenticated API. A separate Node.js worker claims PostgreSQL check and email jobs using expiring leases. Check results, incident transitions and pending alerts commit together. A worker that loses its lease cannot commit stale results. Missed checks remain visible as a coverage gap, and a restarted worker resumes with one current check.

- **Website checks.** Uptime Desk uses HTTP GET and follows up to five redirects. It evaluates the final status when headers arrive and discards the body. Every destination must be public, and the connection uses an IP from the validated DNS result. TLS certificate checks stay enabled.
- **Access.** Register and sign in by email, then add websites from the dashboard. Email codes are single-use, expire after 10 minutes, and allow five attempts. Resending replaces the prior code for that request. The Windows launcher uses `000000` for new local demo registrations only. Existing accounts always use an emailed code. Notification recipients still confirm by link. A pending change to the alert address leaves the previously verified address active until the new address is confirmed.
- **Incidents.** The first check establishes an initial Up or Down state. Subsequent status changes require two consecutive opposite results. An incident requires two failures even on a new Down monitor. A pause closes an open incident with the reason **Monitoring paused**. An open incident survives gaps in worker activity. If verification occurs while an incident is still open, the worker can send its one downtime alert.
- **Daily email.** The worker sends a website status snapshot at 9:00 a.m. India time by default. In **Email reports**, the account owner can add multiple recipients to a website or create a project, assign websites to it, and add project-wide recipients. New recipients confirm by email before they receive reports or downtime and recovery alerts. A recipient gets one daily email per account, covering only the websites they are subscribed to. Addresses that apply through more than one route receive one copy of an incident alert.
- **Reports.** Uptime uses completed checks, and coverage compares completed schedule slots to expected slots, excluding pauses. Reports use the browser’s selected time zone and a half-open date range. The Excel workbook uses date and number cell types. Editing a normalized URL creates a monitor with fresh history and keeps the previous results in **Archived URLs**. Use **Delete** to remove a monitor and its history.
- **Email retries.** Email jobs use exponential backoff. Permanently failed incident deliveries appear in the dashboard after six failed attempts. Each incident and event creates one logical alert per recipient. SMTP can deliver a duplicate if a process exits after SMTP accepts a message and before that acceptance is recorded. The worker uses the same Message-ID on retries.
- **Retention.** The worker removes check history after 90 days and closed incidents 90 days after closure. It retains open incidents through an ongoing outage and removes all monitor data on deletion.

## Deploy from GitHub to Render

[`render.yaml`](render.yaml) defines a paid web service, an always-running worker, and a PostgreSQL 18 database in Singapore. The database is reachable through Render's private network. Both services apply migrations before starting. Review the plans and storage pricing when creating the Blueprint. [Render pricing](https://render.com/pricing)

1. Push the source and deployment files to a GitHub repository on `main`. The [GitHub Actions workflow](.github/workflows/ci.yml) builds and tests the application and smoke-tests the containers. The local database, mail inbox state, and environment files are excluded by `.gitignore`.
2. Connect that repository to Render. Choose **New → Blueprint**, select the repository's `main` branch, and use the root `render.yaml`. [Render Blueprint setup](https://render.com/docs/infrastructure-as-code)
3. Set `APP_ORIGIN` to the web service's public HTTPS origin, such as `https://uptime-desk-web.onrender.com` if that is the hostname Render assigns. If you use a custom domain or Render assigns a suffix, use the exact public origin. The worker inherits it from the web service. Render generates one `ACCOUNT_CODE_SECRET` shared by the two services.
4. Provide `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, and a verified sender address in `SMTP_FROM` in Render. The worker defaults to SMTP port 587 with STARTTLS. [Render SMTP rules](https://render.com/articles/can-i-send-email-over-smtp-from-render)
5. After the first deploy, open `/api/health` and check that both `database` and `worker` are `true`. Register or sign in with an email address you can check, confirm an OTP arrives, then add a public website and check its dashboard status.

For the first push from a local repository on `main`, set your Git commit identity if prompted and use the URL of the empty GitHub repository you selected.

```sh
git add .
git commit -m "Prepare Uptime Desk for deployment"
git remote add origin https://github.com/OWNER/REPOSITORY.git
git push -u origin main
```

After setup, pushes to `main` deploy after the GitHub checks pass. Render uses `/api/ready` to check the web process and database while the worker is restarting. Keep using `/api/health` to check the complete monitoring stack. [Render deploy settings](https://render.com/docs/deploys)

## Deploy and operate on other hosts

Build the `web` and `worker` targets in [Dockerfile](Dockerfile). Use a current PostgreSQL 18 instance, a persistent database volume or managed database, and an authenticated SMTP provider. Run the worker image once with `node --import tsx scripts/migrate.ts` before starting web and worker services. Deploy the web service behind an HTTPS reverse proxy and set `APP_ORIGIN` to that public HTTPS origin. Configure the proxy to apply HSTS. Use `SMTP_REQUIRE_TLS=true` for SMTP submission with STARTTLS or use implicit TLS on port 465. Set secrets through the deployment environment and keep PostgreSQL, worker processes and test mail services private. If using `TRUST_PROXY=true`, expose the web app only through a proxy that overwrites `X-Real-IP` with the actual client address. By default, public rate limits are shared at the service level and also enforced per email.

- `GET /api/health` checks database connectivity and a recent worker heartbeat. It returns 503 when either is unavailable.
- Structured worker logs include counts for overdue checks, permanently failed emails, and queued alerts. `GET /api/metrics` exposes those counts with `Authorization: Bearer <OPS_TOKEN>` when the token is configured.
- Set `DAILY_REPORT_TIME_ZONE` and `DAILY_REPORT_HOUR` in the web and worker environments to change the daily schedule. The worker queues the current day's report when it is running at or after the scheduled hour.
- Set the same private `ACCOUNT_CODE_SECRET` in the web and worker environments. Use a randomly generated secret of at least 32 characters in deployed environments. The local Windows launcher generates its own secret automatically.
- The default concurrency of 100 covers the 500-monitor target at 60-second intervals and the default 10-second timeout in principle. Confirm throughput on the deployment and scale the number of workers if checks use longer timeouts or an elevated number of checks is overdue.
- Back up using PostgreSQL’s `pg_dump --format=custom --file=uptime.dump` with your database connection configured for the CLI. Restore using `pg_restore --exit-on-error --no-owner --dbname=<empty_database> uptime.dump`. Stop application processes during a restore, point the application at the restored database, rerun migrations, and verify health and the dashboard before resuming traffic.

## Verify

```sh
npm ci
npm run verify
```

The integration test starts a disposable PostgreSQL instance, a fake SMTP server, a controllable website on loopback, the production Next.js build, and the worker. Every test email stays in the fake SMTP server. The local-target setting is test-only and is rejected at production startup. See [Acceptance results](Acceptance.md) for the verification status.

<details>
<summary>Original build brief</summary>

Build prompt: website status monitoring tool
Dec 3, 2026 · @Ashok
Check these choices first
The prompt below merges your two plans, and these are the choices I made where they differed or said nothing. Change any of them in the prompt before you paste it into your coding agent.
Topic
Choice in the prompt
Private dashboard
Passwordless email sign-in link
Alert safety
First check runs at once; alert emails start after the address is verified
Tech stack
TypeScript, Next.js, a Node worker, PostgreSQL, Docker Compose
Editing a monitor
URL is fixed, so histories never mix; other settings are editable
Data retention
90 days
Capacity target
500 active monitors at 60-second intervals
Limits and deletion
20 monitors per user; users can delete a monitor and its data
The prompt
Copy the whole block into your coding agent, in an empty repository.
# ROLE
You are a senior full-stack engineer. Build a production-ready website status monitoring tool in this repository. Deliver working, tested code, not a plan, mockup or stubs.

# GOAL
Users enter an email address and a website URL. The tool checks the URL every 60 seconds in the background, emails them when it goes down and recovers, shows graphs per URL, and exports an Excel report for one URL at a time.

# HOW TO WORK
- First write a short plan and list any assumptions, then continue without waiting unless a requirement is contradictory.
- Build in the phases listed below. Run tests at the end of each phase and fix failures before moving on.
- Where this spec is silent, choose the simplest secure option and record it in the README.
- Never claim something works unless you ran it. Report anything you could not verify.

# STACK
- TypeScript (strict), current stable versions, pinned with a lockfile.
- Next.js for UI and API; a separate long-running Node worker for checks and email.
- PostgreSQL with versioned migrations. Use it for scheduling and queues; no extra broker.
- ExcelJS for .xlsx; a maintained React chart library.
- SMTP configured by environment variables; Mailpit for local development.
- Docker Compose runs web, worker, database and Mailpit with one command.

# FUNCTIONAL REQUIREMENTS

## 1. First screen and access
- Two required fields: Email address, and Domain name or website URL. Button: "Start monitoring".
- Accept `example.com` and `https://example.com/checkout`. Add https:// when no scheme is given. Normalize the URL and reject duplicates for the same user.
- Validate on client and server with clear inline errors.
- On submit, save the monitor, run the first check immediately and show the result. An unreachable site is still saved and monitored.
- Dashboard is private, using passwordless sign-in links sent by email (single use, 15-minute expiry). Users see only their own monitors and data.
- Send no alerts to an address until its owner has verified it through the link. Show an "email not verified" notice until then. Before verification, show only that first check result.
- Responses must not reveal whether an email is already registered.

## 2. Monitor management
- Add, pause, resume, edit and delete monitors. Maximum 20 per user.
- The URL cannot be edited; a new URL is a new monitor. Interval, timeout and alert email are editable. A new alert email must be verified.
- Defaults: 60 s interval, 10 s timeout. Allowed: interval 60-3600 s, timeout 1-30 s.
- Delete asks for confirmation and removes the monitor's data.

## 3. Checks
- HTTP GET. Follow at most 5 redirects. Success means the final status is 2xx within the total timeout. Limit how much of the body is read.
- Save timestamp (UTC), result, HTTP status, response time and failure reason (DNS, TLS, connection, timeout, HTTP status, redirect limit, blocked target).
- Checks continue when the browser is closed.
- Workers claim due checks atomically (for example FOR UPDATE SKIP LOCKED) with a lease, so concurrent workers never run the same check and a crashed worker's work is picked up.
- After downtime, do not replay missed checks. Schedule the next one.

## 4. States and incidents
- States: Pending, Up, Down, Unknown, Paused.
- Pending until the first result, which sets Up or Down. After that, Up/Down changes only after 2 consecutive opposite results. Also show the latest individual result.
- Open an incident after 2 consecutive failures, including when the first two checks ever fail. A single failure creates no incident.
- Close it after 2 consecutive successes.
- Incident start = time of the first failure in the pair. Recovery = time of the first success in the pair. Duration = recovery minus start.
- Unknown: no completed check for 2 intervals (plus the timeout as grace). Compute this when reading data, so it works even if the worker is stopped.
- A gap or pause resets the consecutive counters. An open incident stays open through Unknown. Pausing closes it as "monitoring paused" and sends no recovery email.
- Incident and counter state survive restarts.

## 5. Email alerts
- One email when an incident opens and one when it recovers. Include URL, failure reason and start time; recovery also includes duration.
- In ONE database transaction, save the check result, the incident transition and a pending notification (outbox pattern).
- Retry failed deliveries with exponential backoff. Enforce a unique key on (incident, event type). Document the small duplicate risk if a process dies after SMTP accepts a message but before it is recorded.
- Record permanently failed deliveries and show them in the dashboard.

## 6. Dashboard
- List: URL, state, last check time, 24 h and 7 d uptime, and check coverage. Show open incidents and Unknown monitors first.
- Detail view per URL with a date range selector (24 h, 7 d, 30 d, custom):
  - availability timeline showing up, down, unknown and paused periods
  - response-time graph (aggregate long ranges on the server, keeping peaks visible)
  - recent checks, paginated
  - incident history: start, end, duration, failure reason
- Uptime = successful checks / completed checks. Coverage = completed checks / expected checks, excluding paused time. With no data, show "No data", never 100%.
- Refresh automatically. Handle loading, empty and error states. Responsive and keyboard accessible; never rely on color alone.

## 7. Excel export
- "Download Excel" button on each URL's detail view. It uses the selected date range and contains only that monitor's data.
- Sheet "Summary": URL, report period, time zone, uptime %, check coverage.
- Sheet "Checks": timestamp, result, HTTP status, response time (ms), failure reason.
- Sheet "Incidents": start, recovery (blank if open), duration, failure reason. Include incidents that overlap the range.
- Use real date and number cells, frozen headers and readable widths. Show times in the viewer's time zone and label it.
- Prevent spreadsheet formula injection. Stream large files.

# SECURITY
- Monitor only public http/https targets on ports 80 and 443. Reject credentials in URLs.
- Block SSRF: reject loopback, private, link-local, multicast, reserved and cloud metadata addresses (IPv4, IPv6, IPv4-mapped). Resolve DNS, validate every address, connect to the validated IP, and repeat on every redirect.
- Verify TLS certificates.
- Check ownership on every API route, including export.
- Rate-limit sign-up, sign-in email and monitor creation. Add CSRF protection, secure cookies and security headers.
- Hash sign-in tokens. Keep secrets in environment variables; provide .env.example. Do not log tokens.

# OPERATIONS
- Capacity target: 500 active monitors at 60 s. Bound worker concurrency; add database indexes for due checks and time-range queries.
- Keep checks and incidents for 90 days, with an automatic cleanup job.
- Structured logs, health endpoints, worker heartbeat, and metrics for overdue checks and failed deliveries.
- Graceful shutdown. Production Dockerfiles. Document deployment, backup and restore.

# BUILD PHASES
1. Schema, check engine with SSRF protection, entry form, first check.
2. Background scheduling, states and incidents.
3. Sign-in, email verification, outbox and alerts.
4. Dashboard and graphs.
5. Excel export.
6. Hardening, deployment and documentation.

# TESTS
- Unit: URL normalization, blocked addresses, state transitions, uptime and coverage.
- Integration: redirects, timeouts, DNS and TLS failures, concurrent workers, worker restart, email retries, access control, Excel contents.
- End to end: a controllable local test site. Allow it only through a test-only setting that the app refuses to start with in production.

# ACCEPTANCE CRITERIA
- A new monitor shows its first result within 90 s under normal load.
- Add two URLs and close the browser. Take one down, then restore it. Exactly one downtime and one recovery email are sent.
- A single failed check creates no incident and no email.
- Graphs, incidents and the Excel report for each URL contain only that URL's data.
- Stopping the worker turns monitors Unknown after the threshold. Restarting it keeps incident state and sends no repeat alerts.
- Attempts to monitor localhost, private IPs or a public URL redirecting to them are blocked.
- A fresh clone starts with the documented commands.

# OUT OF SCOPE
Public status pages, Slack or webhook alerts, multi-region checks, teams and billing.

# FINAL DELIVERABLES
Source code, migrations, tests, Docker setup, .env.example, README (setup, architecture, decisions, deployment), and a report mapping each acceptance criterion to the test that proves it, with actual results.

</details>
