# WorldCall

WorldCall is a starter web app for browser-to-browser voice calls, with an optional, separately configured ordinary-phone calling integration.

## What works in this starter
- Create an account and receive an automatically generated 8-digit WorldCall ID.
- Log in using that ID and password.
- Call another online WorldCall user with browser microphone audio.
- Incoming-call prompt, mute, hang up.
- Responsive layout for laptop and phone browsers.

## Important limitations
- This is a prototype, not a deployed public service. The account store is in server memory and resets whenever the server restarts.
- WebRTC uses a public STUN server only. Some networks need a TURN relay for reliable calls.
- Ordinary mobile/landline calling is NOT active until a telecom provider is configured. It costs money, requires a provider-issued phone number and compliant account setup. A parent/guardian or other authorized adult should own and configure that provider account and review any charges.
- Do not use this prototype for emergency calls. It does not support emergency services.
- Before public launch, add a persistent database, secure authentication, rate limits, abuse reporting/blocking, privacy policy, HTTPS, TURN, and security review.

## Run locally
1. Install Node.js 18 or newer.
2. In this folder run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:3000`.

For a two-device test, both devices must reach the same hosted server. `localhost` on the phone is the phone itself, not the laptop. Use HTTPS hosting for microphone access on phones and browsers.

## Enable ordinary phone calls (adult-managed setup)
This project includes a Twilio Programmable Voice integration point. It is intentionally disabled until configured.
1. An authorized adult creates and funds a provider account and obtains a voice-capable number.
2. Configure a TwiML Voice Application with its Voice URL set to `https://YOUR-HTTPS-DOMAIN/voice/outbound`.
3. Copy `.env.example` to `.env` and fill the provider credentials and app/number values from the provider console.
4. Keep `.env` private. Never commit it to Git or send it in chat.
5. Deploy the server to HTTPS and check `/api/config` reports `pstnReady: true`.
6. Check local calling rules, destination permissions, caller-ID verification and rates before placing any call.

The provider integration is a starting point and must be reviewed and tested by the adult account owner before use.

## Collaboration features added
- WorldBoard shared touch/mouse drawing canvas.
- Live hand raising.
- Quick polls with up to four options.
- Shared focus timer (30 seconds to 60 minutes).

These collaboration events are relayed live to the other online participant. The current prototype does not yet persist accounts, poll history, board contents, or meeting history across server restarts. Poll results are a lightweight prototype and are not suitable for formal voting.

## Latest room-experience batch
- Four room theme choices and four stage background presets (saved locally per account on that device).
- Personal status message (local profile preference; not yet synced to contacts).
- Copyable friend-invite link that pre-fills the sender's WorldCall ID after sign-in.
- Rejoin-last-person shortcut (starts a fresh call; it does not reconnect to an ended session).
- Focus mode hides side panels and the feature strip.
- Low-data preference caps outgoing shared-video bitrate/framerate when supported by the browser. It applies to screen/camera sharing, not the audio call.

These settings are device-local. They do not yet represent persistent cloud profiles or synced meeting-room state.
