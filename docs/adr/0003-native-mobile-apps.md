# ADR 0003: Native mobile and tablet apps (Swift and Kotlin)

- Status: Accepted
- Date: 2026-12-01

## Decision
iOS/iPadOS in Swift + SwiftUI. Android phones and tablets in Kotlin + Jetpack Compose. Tablets get adaptive layouts (NavigationSplitView, window size classes) for packing stations and warehouses. Both apps are offline-first (SwiftData/Core Data, Room), use native barcode scanning (Vision, ML Kit) and print labels over Bluetooth/AirPrint/ZPL. API clients are generated from OpenAPI.

## Consequences
- The best camera, scanner, printer and offline performance on each platform.
- Two codebases. Shared API contracts and a shared design system limit the drift.
