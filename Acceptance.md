# Uptime Desk verification

Verification ran on Windows with Node.js 24.18.1, Next.js 16.5.0, and an isolated PostgreSQL 19.0 instance. Strict TypeScript checking, the optimized Next.js build, and all six tests passed.

The npm audit reported zero runtime advisories with the patched UUID version pinned for ExcelJS. The automated suite verified the entry and sign-in pages through HTTP. Visual checks are pending because the browser connector was unavailable and the desktop browser stayed minimized.

The Windows launcher was also verified live at `http://localhost:3000`. Health reported the database and worker ready. A test submission checked a public website successfully, delivered the verification link to the local inbox on port 8025, and loaded the verified dashboard and its graph data.

The daily email integration passed with a local SMTP fixture. It checked the 9:00 a.m. India time cutoff, deduplication across overlapping scopes and scheduler runs, confirmation without a dashboard session, delivery to verified project and website recipients, outage and recovery alerts, and recipient removal.

The registration and sign-in integration passed with a local SMTP fixture. It verified email-only account creation, OTP sign-in, no email for an unknown sign-in address, five-attempt lockout, expiry, resend, single-use codes, dashboard access, and OTP verification for the first website.

| Acceptance criterion | Verification and result |
| --- | --- |
| A new monitor shows a first result within 90 seconds | **Passed.** The end-to-end test submitted the entry form’s API request, received the first successful check in the response, and asserted the 90-second limit. |
| Monitoring continues without an open browser. One URL goes down and recovers while a second stays up | **Passed.** Two URLs were registered. The worker probed the test sites independently of the web requests. The SMTP fixture received exactly one downtime message and one recovery message for the affected URL. A temporary SMTP failure exercised the alert retry. |
| An isolated failed check creates no incident or email | **Passed.** The end-to-end test queried the incidents table and SMTP fixture before the second failure. Both were empty. |
| Graph data, incident history, and Excel export are scoped to the selected URL | **Passed.** The detail API returned the affected URL’s two failures and one incident. ExcelJS reopened the streamed file and verified its three sheets, URL, date and number types, frozen header, time zone conversion, and incident count. A second account received 404 from the detail, export, and delete routes for the first account’s monitor. |
| A stopped worker makes the monitor Unknown. Restart preserves the incident and avoids repeat alerts | **Passed.** The test stopped the worker, aged the last completed check past the threshold, and confirmed Unknown with an open incident. After restart it confirmed that two successes recovered the incident without sending a second downtime email. It also verified exclusive concurrent claims and recovery from an expired lease. |
| Loopback, private IPs, and redirects to blocked targets are rejected | **Passed.** Unit tests covered private and reserved IPv4 and IPv6, mapped addresses, and mixed DNS results. The integration test covered a blocked redirect, an untrusted TLS certificate, timeout, and redirect limit. Production startup rejects the test-only local target setting. |
| A fresh checkout starts with the documented Compose command | **Unverified.** Docker is unavailable on the verification host. The test suite did successfully apply migrations to a fresh database and start the production web build, the worker, and a local SMTP fixture. The Compose database image uses PostgreSQL 18. |

The worker finished a batch of **500 due checks in 2.4 seconds** against a responsive local target. This measures local scheduling, check execution, and persistence. The suite advances due times via the test database to exercise consecutive scheduled checks without waiting for the default 60-second interval. Mail was tested with a local SMTP server.

```sh
npm run typecheck
npm run build
npm test
npm audit --omit=dev
```

The integration scenario lives in [tests/application.test.ts](tests/application.test.ts). Normalization, address validation, state transitions, and metric calculations have focused coverage in [tests/model.test.ts](tests/model.test.ts).
