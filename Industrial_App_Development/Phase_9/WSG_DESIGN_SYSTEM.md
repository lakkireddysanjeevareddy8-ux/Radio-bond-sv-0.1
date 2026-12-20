# WSG-01 Original Navy & Teal Design System Specification

**Primary Tokens:** `app/src/utils/theme.ts`  
**Accessibility & Theme Resolution:** `app/src/utils/accessibility.ts`

---

## 1. Color Palette Architecture

WSG-01 uses an original healthcare-hardware aesthetic anchored in **Deep Navy** and **Teal**, reserving **Red** strictly for active emergencies / critical faults and **Amber** strictly for warnings / limited monitoring:

| Token | Light Mode Hex | Dark Mode Hex | Role |
| :--- | :--- | :--- | :--- |
| `navy` / `navyElevated` | `#0F172A` / `#1E293B` | `#060D1A` / `#0F172A` | Authoritative headers & contrast anchors |
| `background` | `#F4F7FA` | `#060D1A` | Screen canvas |
| `surface` / `surfaceAlt` | `#FFFFFF` / `#EEF3F8` | `#0F172A` / `#1E293B` | Elevations & nested rows |
| `primary` / `primaryText` | `#0F766E` / `#115E59` | `#14B8A6` / `#99F6E4` | Primary interactive CTAs & focus |
| `safe` / `safeSoft` | `#0D9488` / `#CCFBF1` | `#14B8A6` / `#042F2E` | Verified operational monitoring |
| `warning` / `warningSoft` | `#D97706` / `#FEF3C7` | `#F59E0B` / `#451A03` | Limited protection, stale data, low battery |
| `emergency` / `emergencySoft` | `#DC2626` / `#FEE2E2` | `#EF4444` / `#450A0A` | Active emergencies & critical sensor failures |
| `offline` / `offlineSoft` | `#64748B` / `#E2E8F0` | `#94A3B8` / `#1E293B` | Unconnected / unverified state |

---

## 2. Spacing, Touch Targets, Radii & Typography

- **Minimum Interactive Target:** `TOUCH_TARGET = 48` dp (exceeds Material `48dp` & WCAG `2.2 AA` `24x24` CSS px minimum target size).
- **Spacing Scale:** `xs: 4`, `sm: 8`, `md: 16`, `lg: 24`, `xl: 32`, `xxl: 48`.
- **Radii:** `sm: 4`, `md: 8`, `lg: 16`, `xl: 24`, `full: 9999`.
- **Typography Scale:** `display: 32px`, `h2: 24px`, `h3: 20px`, `body1: 16px`, `body2: 14px`, `label: 13px`, `caption: 12px` with dynamic scaling bounded safely via `getAccessibleFontScale()`.
