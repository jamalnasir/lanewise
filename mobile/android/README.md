# Android phone + tablet app (Phase 2)

Kotlin + Jetpack Compose, adaptive layouts via window size classes.

- API client: generated from `contracts/openapi/openapi.json` (`kotlin` generator, Retrofit + kotlinx.serialization).
- Offline: Room. Scanning: CameraX + ML Kit Barcode. Maps: Google Maps Compose.
- Design tokens mirror `web/src/app/globals.css`. Font: Geist, bundled.
