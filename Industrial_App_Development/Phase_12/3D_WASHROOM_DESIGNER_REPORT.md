# WSG-01 Phase 12 — 3D Washroom Designer Report

- **Files:** `app/src/types/bathroom.ts`, `app/src/screens/BathroomDesignerScreen.tsx`, `app/src/components/Bathroom3DCanvas.tsx`, `app/src/screens/SmartSenseWizardScreen.tsx`
- **Supported Inputs:** Room `length`/`width`/`height`, `door` (wall, position, swing, material, open/closed), `window`, `toilet`, `basin`, `mirror`, `shower`, and `device` mounting wall/height/yaw/pitch.
- **Coverage Truthfulness:** `RadarCoverageReport` includes `coverageIsEstimated` and `physicallyTested` flags so estimated radar coverage cones are never presented as physically measured 3D room maps.
