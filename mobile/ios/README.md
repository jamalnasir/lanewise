# iOS / iPadOS app (Phase 2)

Swift + SwiftUI, one target for iPhone and iPad (`NavigationSplitView` on iPad).

- API client: generated from `contracts/openapi/openapi.json` with `openapi-generator` (`swift5` generator, async/await).
- Offline: SwiftData. Scanning: VisionKit `DataScannerViewController`. Maps: MapKit.
- Design tokens mirror `web/src/app/globals.css` (colors, radii, type scale). Font: Geist, bundled.
