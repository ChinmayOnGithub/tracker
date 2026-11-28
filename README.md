# Tracker – Personal Life Operating System

Tracker is a production-grade, personal operating system built to manage daily life, routines, habits, fitness, scheduling, and personal records in one unified interface.

---

## 1. Architecture Overview

Tracker conforms to a **Domain-Driven modular boundary design**:
* **Infrastructure Layer (`lib/`)**: Shared database clients (`db.ts`), authentication sessions (`session.ts`), environments validation (`env.ts`), loggers (`logger.ts`), and global constants (`constants.ts`).
* **Design System (`design-system/`)**: Centralized design tokens and custom primitive components (`Button`, `Card`, `Input`, `Modal`, `EmptyState`, `Skeleton`).
* **Domain Modules (`modules/`)**: Fully encapsulated modules with strict internal borders:
  * `core/`: Fundamental routing layout and dashboard composition hosts.
  * `sync/`: Sync channels (e.g. Google Calendar integration).
  * `life/`: Domain managers (e.g. Habits, Workout).

All major design parameters are documented in the [System Architecture handbook](file:///d:/github_projeccts/tracker/docs/02-architecture/System Architecture.md).

---

## 2. Local Setup & Installation

### Prerequisites
* [Bun Runtime](https://bun.sh) (v1.x)
* [PostgreSQL](https://www.postgresql.org) database instance

### 1. Install Dependencies
```bash
bun install
```

### 2. Configure Environment Variables
Create a `.env` file at the root of the project:
```env
# Database Credentials
DATABASE_URL="postgresql://username:password@localhost:5432/tracker?schema=public"
DIRECT_URL="postgresql://username:password@localhost:5432/tracker?schema=public"

# Auth & Passcode
AUTH_SECRET="your-32-character-session-salt-key-string"

# Google Calendar OAuth Credentials
GOOGLE_CLIENT_ID="your-google-client-id"
GOOGLE_CLIENT_SECRET="your-google-client-secret"
GOOGLE_OAUTH_ENCRYPTION_KEY="your-oauth-encryption-key-for-refresh-tokens"
```

### 3. Deploy Database Migrations
```bash
bunx prisma migrate deploy
```

### 4. Seed Development Database
```bash
bunx prisma db seed
```

### 5. Launch Development Server
```bash
bun run dev
```
Open `http://localhost:3000` to view the dashboard.

---

## 3. Mobile App (Expo & React Native)

The native mobile client lives in [`m/`](file:///d:/github_projeccts/tracker/m) and is built with **Expo SDK 57**, **Expo Router**, and **React Native 0.86**. It provides 100% feature parity with the web interface, utilizing an offline-first **SQLite cache & mutation outbox** architecture that syncs with canonical server domain services (`WorkSessionService`, `ActivityService`, `AuthService`).

### Key Mobile Capabilities
* **Work Hours Tracker**: Live ticking stopwatch, pause/resume preserving elapsed segments, office vs. WFH mode toggle, manual duration logging, and 7-day Monday–Sunday matrix with weekend comp-off recognition.
* **Calendar Integration**: Full calendar view with weekly work summary banner, animated completion progress bars, and Google Calendar event sync.
* **Today Dashboard & Tasks**: Interactive task checklist cycling (`Cleared` ➔ `Done` ➔ `Canceled` ➔ `Postponed`), daily coding, weight logging, journal reflection, and leave balance widgets.
* **Design & Tokens**: Minimalist, clear modern UI with semantic design tokens, minimum 48px touch targets, and Lucide icons.

---

### Mobile Prerequisites
* [Node.js](https://nodejs.org/) (v20+) or [Bun Runtime](https://bun.sh) (v1.x)
* **Testing Device / Emulator**:
  * **Android**: Android Studio emulator or physical Android phone with USB debugging / [Expo Go](https://play.google.com/store/apps/details?id=host.exp.exponent).
  * **iOS**: Xcode simulator (macOS) or physical iPhone with [Expo Go](https://apps.apple.com/app/expo-go/id982107779).
* **EAS CLI** (Optional, for building standalone APKs): `npm install -g eas-cli`

---

### Running Mobile App Locally

1. **Navigate to the mobile directory**:
   ```bash
   cd m
   ```

2. **Install dependencies**:
   ```bash
   npm install
   # or
   bun install
   ```

3. **Configure Environment Variables**:
   Create or edit `.env` in `m/`:
   ```env
   # Set to your PC's local Wi-Fi IPv4 address (found via `ipconfig`)
   EXPO_PUBLIC_API_URL=http://192.168.1.5:3000

   # For Android Studio Emulator on the same PC:
   # EXPO_PUBLIC_API_URL=http://10.0.2.2:3000

   # For Production:
   # EXPO_PUBLIC_API_URL=https://tracker.chinmaypatil.com
   ```

---

### Testing on Your Phone with Expo Go

1. **Ensure Backend is Running** (in root project folder):
   ```bash
   bun run dev
   ```
   *(Verify your phone and computer are connected to the same Wi-Fi network)*

2. **Launch the Expo Dev Server**:
   ```bash
   cd m
   npx expo start -c
   ```
   * *If your phone is on cellular data or a different network, run with tunnel mode:*
     ```bash
     npx expo start --tunnel -c
     ```

3. **Open the App on Your Phone**:
   * **Android**: Open the **Expo Go** app on your phone ➔ Tap **"Scan QR code"** ➔ Point camera at the terminal QR code.
   * **iOS**: Open the native **Camera** app ➔ Scan the terminal QR code ➔ Tap the prompt to open in **Expo Go**.

---

### Building the Mobile App

#### 1. Test Production Bundle Export (Fast Local Verification)
Verify that all assets, routes, and TypeScript bundles compile for production without errors:
```bash
cd m
npx expo export -p android --no-bytecode
```

#### 2. Build Standalone Installable Android APK (`preview` profile)
Generate a standalone `.apk` file you can download and install on your phone without Expo Go:
```bash
cd m
npx eas-cli login
npx eas-cli build --platform android --profile preview
```
*EAS Build will compile the native Android binary in the cloud and output a direct download link and QR code for the `.apk` file.*

#### 3. Build Production Release (`production` profile)
Generate an optimized production release bundle for the Google Play Store pointing to your production server:
```bash
cd m
npx eas-cli build --platform android --profile production
```
*EAS Build will compile the native Android binary in the cloud and output a direct download link and QR code for the `.apk` file.*

#### 3. Build Production Release (`production` profile)
Generate an optimized production release bundle for the Google Play Store pointing to your production server:
```bash
cd m
eas build --platform android --profile production
```

---

### Mobile Testing & Quality Assurance

All mobile tests run via **Bun**:
```bash
cd m
npm run test        # Runs all 127+ unit and integration tests
npm run typecheck   # Validates strict TypeScript compilation (0 errors)
npm run lint        # Runs ESLint code style and hook rules
```

---

## 4. Activity vs Task Logic

The application models tasks and habits based on the following business rules:

1. **Activities (Habits)**: Created as recurring templates (`ActivityTemplate`). Evaluated automatically on any given day (e.g. today) to generate daily timeline occurrences.
2. **Tasks (Occurrences)**: Every evaluated daily activity template translates to a trackable todo **Task** on the dashboard. Users can also add individual, one-off tasks manually.
3. **Cycling Checklist States**: Clicks on any task checkbox cycle its state directly in the database:
   - Non-Daily Activities: `Cleared (Active)` ➔ `Done` ➔ `Canceled (Skipped)` ➔ `Postponed` ➔ `Cleared`
   - Daily Activities: `Cleared (Active)` ➔ `Done` ➔ `Canceled (Skipped)` ➔ `Cleared` (postpone is disabled for daily items to avoid redundancy).
4. **Postpone Next-Day Scheduling**: Marking a task postponed schedules it to automatically move and appear on the next day's timeline. Performing any other action (Done/Canceled) clears the postponed schedule, reverting the task to its standard recurrence rule.

---

## 5. Web Development Commands

* **Compile Check**: `bunx tsc --noEmit`
* **Run Unit Tests**: `bun test`
* **Build Project**: `bun run build`

Unit tests are automatically executed and must pass on every production build run.
For more details, see [docs/05-engineering/Testing.md](file:///d:/github_projeccts/tracker/docs/05-engineering/Testing.md).
