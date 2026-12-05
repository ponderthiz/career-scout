# CareerScout (Elite Job Search)

**CareerScout** is an AI-powered job search, evaluation, and application-tracking web application built for executive and principal-level leadership roles in AI Platforms, Enterprise/Cloud/Data Architecture, Cybersecurity Strategy, and Engineering.

It combines automated multi-source job discovery, dual-track resume evaluation (**Director** vs. **Individual Contributor**), company intelligence enrichment, tailored single-page cover letter generation, and two-way synchronization with **Google Sheets** and **Google Drive**.

---

## What the Website Does

CareerScout organizes the entire job search workflow into a unified web interface:

- **Scout Jobs**: Searches live job listings via SerpApi (Google Jobs) with customizable boolean queries, location targeting, US Remote toggle, posting recency filters, and search depth. Results are automatically batch-scored against your current resumes and synced to your ledger.
- **Ingest & Log**: Paste any external job posting URL to scrape, analyze, score, and log roles found outside automated searches. If a posting hides the company name or compensation, an interactive modal prompts you to fill in the missing details and automatically pulls the company's official website and headquarters address before logging.
- **Opportunity Ledger**: A live, filterable view backed by Google Sheets (`Prospects`, `Rejected Job`, and `Log` tabs) tracking status (`Needs Review`, `Applied`, `Passed`, `Rejected`), fit score, recommended resume track, job type, compensation, company headquarters address, and corporate website. Includes one-click bulk company enrichment and per-card **Update Company Info** overrides (ideal when a listing was posted by a recruiting firm and you later learn the actual hiring employer).
- **Google Drive Resume Sync**: Connects via Google OAuth to read your latest **Director** and **IC** resumes directly from your Google Drive (`Current Resume` folder, with interactive folder selection if your folder uses a different name).
- **Cover Letter Studio**: Generates crisp, single-page, bullet-prioritized executive cover letters tailored to a specific job and resume track, with live editing, US Letter PDF download, and direct export to your Google Drive `Cover Letters` folder.
- **Executive PDF Briefings**: Export filtered Scout results into a formatted PDF report for offline review.

---

## AI Agents Powering the Job Search

CareerScout uses a coordinated set of specialized server-side AI agents powered by the `@google/genai` SDK. Each agent is scoped to a specific stage of the job-hunting pipeline with structured JSON schemas, retry/timeout handling, and automatic fallback resilience:

| Agent | Primary Model | Fallback | Role in the Pipeline |
| :--- | :--- | :--- | :--- |
| **Job Scout & Semantic Gap Analysis Agent** (`/api/analyze-jobs`) | `gemini-4-hydrogen` (selectable thinking: `LOW`, `MEDIUM`, `HIGH`, `XHIGH`) | `gemini-3.5-flash-lite` | Performs batch and single-role semantic gap analysis against both the **Director** and **IC** resumes. Scores role alignment (`0–100`), enforces strict remote/location eligibility, classifies employment type (`Full Time`, `Part Time`, `Consulting`), extracts compensation, recommends the best resume track, and identifies corporate headquarters address & website. Users can select bulk thinking depth (default `LOW`) or reanalyze individual listings with deeper reasoning (`HIGH` / `XHIGH`). |
| **Manual Ingest & Extraction Agent** (`/api/ingest-analyze`) | `gemini-3.5-flash-lite` | — | Works alongside the Cheerio web scraper (`/api/scrape`) to parse pasted job posting URLs, extract clean structured metadata without placeholder values, score fit against both resumes, and flag missing company or compensation fields for user confirmation. |
| **Company Intelligence & Backfill Agent** (`/api/ledger/populate-company-info`) | `gemini-4-hydrogen` (`LOW`) | `gemini-3.5-flash-lite` | Resolves official corporate headquarters addresses and homepages (filtering out job boards and aggregator URLs), caches results in memory, backfills existing ledger rows in bulk, and re-enriches rows when a recruiter name is replaced with the true hiring company. |
| **Resume Document Parsing Agent** (`/api/resumes`) | `gemini-4-hydrogen` (`LOW`) | `gemini-3.5-flash-lite` | Reads `.docx` (via `mammoth`), Google Docs, and `.pdf` resumes from Google Drive. Uses multimodal Gemini document understanding to extract clean text from PDF resumes so all downstream scoring and cover letters stay grounded in your latest documents. |
| **Self-Improvement & Pipeline Review Agent** (`/api/ledger/analyze-unreviewed`) | `gemini-3.5-flash-lite` | — | Audits unreviewed **Passed** jobs (false positives) and manually **Applied** jobs (missed opportunities) in the Google Sheet. Incorporates your handwritten `Review Notes`, scrapes posting snippets, writes root-cause notes back to the spreadsheet, and produces copy-pasteable recommendations to improve search queries, filters, and scoring prompts. |
| **Executive Cover Letter Agent** (`/api/generate-cover-letter`) | `gemini-3.5-flash-lite` (`LOW`) | — | Drafts strictly single-page (`240–310` words), human-readable, bullet-prioritized cover letters grounded exclusively in the selected resume track (`Director` or `IC`), enriched with scraped job posting context and sanitized for clean executive typography. |

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons, Motion
- **Backend**: Node.js, Express, `tsx` (unified dev/production server serving `/api/*` routes and the SPA)
- **AI SDK**: `@google/genai` (`gemini-4-hydrogen` & `gemini-3.5-flash-lite`)
- **Integrations**:
  - **SerpApi** — Google Jobs search aggregation
  - **Google Sheets API (`googleapis`)** — Persistent multi-tab job ledger and run logging via Service Account
  - **Google Drive API + Firebase Auth** — Client-side OAuth sign-in for reading resumes and saving cover letters
  - **Cheerio / Mammoth / PDFKit** — Job posting scraping, `.docx` parsing, and PDF generation

---

## Project Structure

```text
├── server.ts                     # Express backend, AI agents, SerpApi, Google Sheets & Drive routes
├── src/
│   ├── App.tsx                   # Main CareerScout application UI (Scout, Ingest, Ledger, Cover Letters)
│   ├── lib/
│   │   └── firebaseAuth.ts       # Firebase Auth & Google Drive OAuth helper (in-memory token handling)
│   ├── main.tsx                  # React entry point
│   └── index.css                 # Tailwind CSS v4 styles and theme tokens
├── components/                   # Reusable UI components
├── index.html                    # HTML entry point and metadata
├── metadata.json                 # App metadata and capabilities
├── .env.example                  # Required environment variable template
└── package.json                  # Dependencies and npm scripts
```

---

## Getting Started

### Prerequisites

- **Node.js** 20+
- A **Gemini API Key** (`GEMINI_API_KEY`)
- A **SerpApi Key** (`SERP_API_KEY`) for automated job scouting
- A **Google Cloud Service Account** with Google Sheets access (for the ledger)
- A **Google Drive** account with a `Current Resume` folder (and optional `Cover Letters` folder) for resume sync and cover letter saving

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and populate your credentials:

```bash
cp .env.example .env
```

| Variable | Description |
| :--- | :--- |
| `GEMINI_API_KEY` | Required. Server-side Gemini API key used by all AI agents. |
| `SERP_API_KEY` | Required for Scout Jobs. API key from [serpapi.com](https://serpapi.com/). |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Base64-encoded JSON key for the Google Service Account used to read/write the Google Sheet ledger. |
| `GOOGLE_SPREADSHEET_ID` | Target Google Sheet ID containing `Prospects`, `Rejected Job`, and `Log` tabs. |
| `APP_URL` | Public URL where the app is hosted (optional for local development). |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | Firebase Web App settings used for Google Drive OAuth sign-in. Overrides local `firebase-applet-config.json` (which is gitignored). |

> **Security Note**: Never commit `.env`, `firebase-applet-config.json`, or raw service account credentials to Git. Both `.env*` and `firebase-applet-config.json` are excluded in `.gitignore`, while `.env.example` is tracked as a safe template.

### 3. Run Locally

Start the full-stack development server (Express API + Vite frontend on port `3000`):

```bash
npm run dev
```

Open `http://localhost:3000` in your browser.

### 4. Build & Type-Check

```bash
# TypeScript type-check
npm run lint

# Production frontend bundle
npm run build

# Start production server
npm start
```

---

## API Overview

| Method & Endpoint | Description |
| :--- | :--- |
| `GET /api/resumes` | Syncs and extracts text from your Google Drive `Current Resume` folder (supports `?folderId=`). |
| `GET /api/jobs` | Queries SerpApi Google Jobs with filters and deduplication. |
| `POST /api/analyze-jobs` | Runs batch or single-job semantic gap analysis using `gemini-4-hydrogen` with selectable thinking level. |
| `POST /api/scrape` | Scrapes a job posting URL for title, company, location, compensation, and description. |
| `POST /api/ingest-analyze` | Analyzes a manually pasted job URL against both resumes. |
| `GET /api/ledger` & `POST /api/ledger` | Reads from and syncs opportunities to the Google Sheets ledger. |
| `POST /api/ledger/populate-company-info` | Backfills, refreshes, or overrides company headquarters address & website in the ledger. |
| `POST /api/ledger/analyze-unreviewed` | Runs the Self-Improvement Review Agent on unreviewed Passed or Applied rows. |
| `POST /api/log-scout` | Logs each Scout run summary to the `Log` sheet tab. |
| `POST /api/generate-cover-letter` | Generates a tailored 1-page cover letter for a role and resume track. |
| `POST /api/cover-letter/pdf` | Renders a cover letter as a single-page US Letter PDF. |
| `POST /api/cover-letter/save-drive` | Uploads a cover letter PDF directly to Google Drive (`Cover Letters`). |
| `POST /api/export-pdf` | Exports filtered Scout job cards as a formatted PDF report. |
