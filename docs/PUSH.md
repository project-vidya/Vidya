# Push notifications

Android registration and the demo delivery worker are in review on `notification-push` (draft PR #48). The queue uses migration `0041_push.sql`. The branch includes the library and admissions changes from main.

The phone still polls the inbox and schedules driver reminders separately. Inbox alerts use generic text on the lock screen and open the inbox after sign-in. A driver reminder still opens the trip. The phone waits for the notification permission prompt before registering. Signing out while the prompt is open cancels that registration.

For a demo, build the Android app with `PUSH_DEMO=1` and no Firebase configuration. Use the API's `push-demo --once` command in development to process one queued job. The worker checks eligibility and simulates delivery with a synthetic token. It sends nothing to a provider.

The app configuration changed, so testing registration requires a new Android build. Live Firebase HTTP v1 delivery, configuration of a Firebase project and a device test with the app closed are pending. The Android build needs a matching Firebase configuration to get a real token. iOS will need its own push setup.
