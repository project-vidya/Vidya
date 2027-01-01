# Push notifications

Android registration and a durable demo delivery worker are in work on the `notification-push` branch. Migration 0041 is reserved for this feature.

The phone still polls the inbox. The notification on the lock screen will tell the person there is a new message and open the inbox. The app shows the message after sign-in.

The demo worker will test the queue and recipient eligibility using an explicit development configuration and synthetic tokens. Live Firebase HTTP v1 delivery, configuration of a Firebase project and a device test with the app closed are pending. The Android build needs a matching Firebase configuration to get a real token. iOS will need its own push setup.
