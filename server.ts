import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { google } from "googleapis";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import * as Traceloop from "@traceloop/node-server-sdk";
import PDFDocument from "pdfkit";
import * as cheerio from "cheerio";
import mammoth from "mammoth";

dotenv.config();

// Initialize Traceloop for Observability
if (process.env.GEMINI_API_KEY) {
  Traceloop.initialize({
    appName: "career-scout",
    disableBatch: true,
  });
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || "",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const DEFAULT_RESUMES = {
  director: {
    name: "Director — Default Profile",
    text: "M. Paul Ponder | Director / Executive Technology, Architecture & AI Leadership. Strategic technology leader with 20+ years experience. Director of Engineering & Architecture at PlayOn. Built and managed architecture and engineering teams, advanced enterprise AI strategy and agentic AI platforms, led M&A integration, cybersecurity strategy, and multimillion-dollar platform modernizations. Principal Architect at HealthEquity leading SAFe transformation. Focus: Enterprise AI Platform leadership, Cybersecurity & Architecture strategy, PE/M&A transformation, organizational transformation, and people/delivery leadership.",
  },
  ic: {
    name: "IC — Default Profile",
    text: "M. Paul Ponder | Principal Architect / Individual Contributor. Deep technical expert in scalable, secure enterprise systems, AI Platforms, Agentic AI, and LLM strategy. 20+ years experience including 16 years as Principal Application Architect at ADP and 7 years as Principal Architect at HealthEquity. Specialist in ArchiMate, UML, BPM, complex domain modeling, Zero Trust, and monolith decomposition. Focus: Deep technical architecture, hands-on AI platform design, and complex enterprise system modeling.",
  },
};

function safeParseJson<T>(rawText: string, fallback: T): T {
  const cleaned = (rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) return fallback;
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt to extract the outermost JSON array or object if wrapped in stray text
    const firstBracket = cleaned.indexOf("[");
    const lastBracket = cleaned.lastIndexOf("]");
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");

    const useArray =
      firstBracket !== -1 &&
      lastBracket > firstBracket &&
      (firstBrace === -1 || firstBracket < firstBrace);

    if (useArray) {
      return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1)) as T;
    }
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error(`Invalid JSON returned by model: ${cleaned.slice(0, 140)}`);
  }
}

async function generateWithRetry(
  params: Parameters<typeof ai.models.generateContent>[0],
  maxRetries = 2,
  fallbackModel?: string,
  timeoutMs = 55000
) {
  let lastError: any;
  const modelsToTry =
    fallbackModel && fallbackModel !== params.model
      ? [params.model, fallbackModel]
      : [params.model];

  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
    const activeModel = modelsToTry[mIdx];
    const attemptsForModel = mIdx === 0 ? maxRetries + 1 : 2;

    // Gemini 3 models do not support XHIGH; cap fallback thinkingConfig to LOW for fast, reliable recovery.
    const requestParams: Parameters<typeof ai.models.generateContent>[0] =
      mIdx > 0 && params.config?.thinkingConfig
        ? {
            ...params,
            model: activeModel,
            config: {
              ...params.config,
              thinkingConfig: {
                ...params.config.thinkingConfig,
                thinkingLevel: ThinkingLevel.LOW,
              },
            },
          }
        : { ...params, model: activeModel };

    for (let attempt = 0; attempt < attemptsForModel; attempt++) {
      const startedAt = Date.now();
      try {
        const result = await Promise.race([
          ai.models.generateContent(requestParams),
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new Error(
                    `AI_TIMEOUT: Model request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
                  )
                ),
              timeoutMs
            )
          ),
        ]);
        console.log(`[Gemini] ${activeModel} succeeded in ${Date.now() - startedAt}ms (attempt ${attempt + 1})`);
        return result;
      } catch (err: any) {
        lastError = err;
        const elapsed = Date.now() - startedAt;
        const msg = String(err?.message || err || "");
        const status = err?.status || err?.code;
        console.warn(`[Gemini] ${activeModel} error after ${elapsed}ms (attempt ${attempt + 1}): ${msg.slice(0, 220)}`);
        const isTransient =
          status === 503 ||
          status === 429 ||
          status === 500 ||
          status === 502 ||
          status === 504 ||
          /503|429|500|502|504|UNAVAILABLE|RESOURCE_EXHAUSTED|INTERNAL|AI_TIMEOUT|high demand|temporarily|fetch failed|ECONNRESET/i.test(msg);

        if (!isTransient) {
          throw err;
        }
        // If a model's quota is exhausted and a fallback model is available, fail over immediately instead of burning retries.
        const isQuotaExhausted =
          (status === 429 || /429|RESOURCE_EXHAUSTED/i.test(msg)) &&
          /exceeded your current quota|quota/i.test(msg);
        if (isQuotaExhausted && mIdx < modelsToTry.length - 1) {
          break;
        }
        if (attempt < attemptsForModel - 1) {
          const delayMs = 1200 * (attempt + 1) + Math.floor(Math.random() * 400);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    if (mIdx < modelsToTry.length - 1) {
      console.warn(`[Gemini] Falling back from ${activeModel} to ${modelsToTry[mIdx + 1]}`);
    }
  }
  throw lastError;
}

function formatGeminiError(err: any, fallbackMessage: string): string {
  const raw = String(err?.message || "");
  if (/NOT_FOUND|404/i.test(raw)) {
    return "The requested AI model was not found (404). Please retry after reloading.";
  }
  if (/PERMISSION_DENIED|API_KEY_INVALID|403/i.test(raw)) {
    return "Gemini API key error. Please verify GEMINI_API_KEY in Settings > Secrets.";
  }
  if (/AI_TIMEOUT/i.test(raw)) {
    return "AI analysis timed out under load. Please click Reanalyze Jobs to retry.";
  }
  if (/503|UNAVAILABLE|high demand/i.test(raw)) {
    return "The AI model is temporarily experiencing high demand (503). Please wait a few seconds and click Reanalyze Jobs.";
  }
  if (/429|RESOURCE_EXHAUSTED/i.test(raw)) {
    return "AI rate limit or quota reached (429). Please wait a moment and click Reanalyze Jobs.";
  }
  return raw || fallbackMessage;
}

interface CompanyLookupInput {
  company: string;
  locationHint?: string;
  urlHint?: string;
}

interface CompanyInfoResult {
  companyAddress: string;
  companyWebsite: string;
}

const companyInfoCache = new Map<string, CompanyInfoResult>();

function normalizeCompanyCacheKey(company: string): string {
  return String(company || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function sanitizeCompanyAddress(raw: any): string {
  const val = String(raw || "").trim().replace(/\s+/g, " ");
  if (!val || /^(n\/a|none|unknown|not available|unavailable|undisclosed|confidential|-)$/i.test(val)) {
    return "";
  }
  return val;
}

function sanitizeCompanyWebsite(raw: any): string {
  let val = String(raw || "").trim().replace(/[),.;]+$/, "");
  if (!val || /^(n\/a|none|unknown|not available|unavailable|undisclosed|confidential|-)$/i.test(val)) {
    return "";
  }
  if (!/^https?:\/\//i.test(val)) {
    if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(val)) {
      val = `https://${val}`;
    } else {
      return "";
    }
  }
  try {
    const u = new URL(val);
    const host = u.hostname.toLowerCase();
    const blockedHosts = [
      "linkedin.com",
      "indeed.com",
      "glassdoor.com",
      "ziprecruiter.com",
      "monster.com",
      "dice.com",
      "simplyhired.com",
      "careerbuilder.com",
      "greenhouse.io",
      "lever.co",
      "myworkdayjobs.com",
      "icims.com",
      "smartrecruiters.com",
      "ashbyhq.com",
      "bamboohr.com",
      "google.com",
    ];
    if (blockedHosts.some((b) => host === b || host.endsWith(`.${b}`))) {
      return "";
    }
    // Keep clean root homepage URL (strip query strings / tracking params)
    return `${u.protocol}//${u.hostname}${u.pathname && u.pathname !== "/" && u.pathname.length <= 24 ? u.pathname.replace(/\/+$/, "") : ""}`;
  } catch {
    return "";
  }
}

function isPlaceholderCompanyName(company: string): boolean {
  const cleaned = String(company || "").trim().toLowerCase();
  if (!cleaned || cleaned.length < 2) return true;
  return /^(linkedin job posting|linkedin|enterprise employer|unknown|confidential|confidential company|stealth|stealth startup|n\/a|none|company|employer|not specified|undisclosed|job posting)$/.test(
    cleaned
  );
}

async function lookupCompaniesInfo(
  inputs: CompanyLookupInput[],
  options: { forceRefresh?: boolean } = {}
): Promise<Record<string, CompanyInfoResult>> {
  const results: Record<string, CompanyInfoResult> = {};
  if (!process.env.GEMINI_API_KEY || !Array.isArray(inputs) || inputs.length === 0) {
    return results;
  }

  const dedupedToFetch: Array<CompanyLookupInput & { key: string }> = [];
  const seenKeys = new Set<string>();

  for (const item of inputs) {
    const company = String(item.company || "").trim();
    const key = normalizeCompanyCacheKey(company);
    if (!key) continue;

    if (isPlaceholderCompanyName(company)) {
      results[key] = { companyAddress: "", companyWebsite: "" };
      continue;
    }

    if (!options.forceRefresh && companyInfoCache.has(key)) {
      results[key] = companyInfoCache.get(key)!;
      continue;
    }

    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      dedupedToFetch.push({
        company,
        locationHint: item.locationHint,
        urlHint: item.urlHint,
        key,
      });
    }
  }

  if (dedupedToFetch.length === 0) {
    return results;
  }

  const BATCH_SIZE = 5;
  for (let i = 0; i < dedupedToFetch.length; i += BATCH_SIZE) {
    const chunk = dedupedToFetch.slice(i, i + BATCH_SIZE);
    const listText = chunk
      .map(
        (c, idx) =>
          `${idx + 1}. Company: "${c.company}"${c.locationHint ? ` (Job Location Context: ${c.locationHint})` : ""}${c.urlHint ? ` (Posting URL Context: ${c.urlHint})` : ""}`
      )
      .join("\n");

    const prompt = `Provide the official corporate headquarters address and official company website for each company below.

COMPANIES:
${listText}

RULES:
- "companyAddress": Full corporate headquarters street address including street, city, state/region, and postal code (e.g., "8283 Greensboro Dr, McLean, VA 22102"). If only city/state headquarters is known, provide that (e.g., "Atlanta, GA"). Never write "Unknown" or "N/A" — use "" only if genuinely unfindable.
- "companyWebsite": Official corporate homepage URL starting with "https://" (e.g., "https://www.boozallen.com"). NEVER return job boards or ATS links (no linkedin.com, indeed.com, glassdoor.com, greenhouse.io, myworkdayjobs.com, google.com). Use "" only if genuinely unfindable.
- Do not guess or fabricate addresses or domains for obscure/unrecognized companies; return "" when uncertain.`;

    let parsed: any[] = [];
    try {
      const response = await generateWithRetry(
        {
          model: "gemini-4-hydrogen",
          contents: prompt,
          config: {
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.LOW,
            },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  idx: { type: Type.INTEGER, description: "1-based index matching the numbered company list" },
                  companyAddress: { type: Type.STRING, description: "Official corporate headquarters address (Street, City, State ZIP) or empty string" },
                  companyWebsite: { type: Type.STRING, description: "Official corporate homepage URL starting with https:// or empty string" },
                },
                required: ["idx", "companyAddress", "companyWebsite"],
              },
            },
          },
        },
        1,
        "gemini-3.5-flash-lite",
        60000
      );
      const candidate = safeParseJson<any[]>(response.text || "[]", []);
      if (Array.isArray(candidate)) {
        parsed = candidate;
      }
    } catch (err: any) {
      console.warn(
        `[CompanyLookup] Lookup skipped for [${chunk.map((c) => c.company).join(", ")}]:`,
        err?.message || err
      );
    }

    chunk.forEach((c, idx) => {
      const match =
        parsed.find((p: any) => Number(p?.idx ?? p?.index) === idx + 1) ||
        parsed[idx];
      const info: CompanyInfoResult = {
        companyAddress: sanitizeCompanyAddress(match?.companyAddress ?? match?.address),
        companyWebsite: sanitizeCompanyWebsite(match?.companyWebsite ?? match?.website),
      };
      results[c.key] = info;
      if (info.companyAddress || info.companyWebsite) {
        companyInfoCache.set(c.key, info);
      }
    });
  }

  return results;
}

async function extractDriveFileText(file: any, accessToken: string): Promise<string> {
  const mimeType = file.mimeType || "";
  const headers = { Authorization: `Bearer ${accessToken}` };

  if (mimeType === "application/vnd.google-apps.document") {
    const resp = await fetch(
      `https://www.googleapis.com/drive/v3/files/${file.id}/export?mimeType=text/plain`,
      { headers }
    );
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Failed to export Google Doc ${file.name} (${resp.status}): ${errText.slice(0, 200)}`);
    }
    return (await resp.text()).trim();
  }

  if (mimeType.startsWith("application/vnd.google-apps.")) {
    const resp = await fetch(
      `https://www.googleapis.com/drive/v3/files/${file.id}/export?mimeType=text/plain`,
      { headers }
    );
    if (resp.ok) return (await resp.text()).trim();
  }

  const mediaResp = await fetch(
    `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`,
    { headers }
  );
  if (!mediaResp.ok) {
    const errText = await mediaResp.text();
    throw new Error(`Failed to download file ${file.name} (${mediaResp.status}): ${errText.slice(0, 200)}`);
  }

  const arrayBuffer = await mediaResp.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (
    mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    file.name.toLowerCase().endsWith(".docx")
  ) {
    const result = await mammoth.extractRawText({ buffer });
    return (result.value || "").trim();
  }

  if (mimeType === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    if (!process.env.GEMINI_API_KEY) {
      throw new Error("GEMINI_API_KEY is required to read PDF resumes");
    }
    const base64Pdf = buffer.toString("base64");
    const response = await generateWithRetry(
      {
        model: "gemini-4-hydrogen",
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: "application/pdf",
                data: base64Pdf,
              },
            },
            {
              text: "Extract the complete text of this resume accurately, preserving headings, roles, companies, dates, achievements, and technical skills. Return plain text only.",
            },
          ],
        },
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
        },
      },
      1,
      "gemini-3.5-flash-lite",
      60000
    );
    return (response.text || "").trim();
  }

  return buffer.toString("utf8").trim();
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  // Never cache API responses and never emit HTTP 403/502/503/504 from /api/*
  // because the reverse proxy intercepts those status codes and replaces JSON with HTML error pages.
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    const origStatus = res.status.bind(res);
    res.status = ((code: number) => {
      if (code === 403) return origStatus(401);
      if (code === 502 || code === 503 || code === 504) return origStatus(500);
      return origStatus(code);
    }) as typeof res.status;
    next();
  });

  // Google Auth Client for Sheets
  const getGoogleAuth = async () => {
    const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!serviceAccountJson) return { auth: null, email: null };

    try {
      let jsonString = serviceAccountJson;
      if (!serviceAccountJson.trim().startsWith("{")) {
        try {
          jsonString = Buffer.from(serviceAccountJson, "base64").toString("utf8");
        } catch (e) {
          console.error("Failed to decode base64 service account JSON:", e);
        }
      }
      const credentials = JSON.parse(jsonString);
      const auth = new google.auth.GoogleAuth({
        credentials,
        scopes: ["https://www.googleapis.com/auth/spreadsheets"],
      });
      return { auth, email: credentials.client_email };
    } catch (error) {
      console.error("Error initializing Google Auth:", error);
      return { auth: null, email: null };
    }
  };

  // API Route to fetch & parse resumes from the user's Google Drive "Current Resume" folder
  app.get("/api/resumes", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Google Drive sign-in required", needsReauth: true });
    }
    const accessToken = authHeader.slice(7).trim();
    const requestedFolderId = typeof req.query.folderId === "string" ? req.query.folderId.trim() : "";

    try {
      // 0. Verify granted OAuth scopes on the access token so granular consent omissions are caught clearly
      try {
        const tokenInfoResp = await fetch(
          `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
        );
        if (tokenInfoResp.ok) {
          const tokenInfo = safeParseJson<any>(await tokenInfoResp.text(), {});
          const grantedScopes = String(tokenInfo.scope || "")
            .split(/\s+/)
            .filter(Boolean);
          const hasDriveReadAccess = grantedScopes.some(
            (s) =>
              s === "https://www.googleapis.com/auth/drive.readonly" ||
              s === "https://www.googleapis.com/auth/drive"
          );
          if (grantedScopes.length > 0 && !hasDriveReadAccess) {
            return res.status(401).json({
              error:
                'Google Drive read permission was not granted. Click "Sign in with Google" and make sure to check "See and download all your Google Drive files".',
              needsReauth: true,
              missingScope: "drive.readonly",
            });
          }
        }
      } catch (tokenErr) {
        console.warn("Token scope check skipped:", tokenErr);
      }

      let folder: { id: string; name: string } | undefined;

      // 1a. If user explicitly picked a folder from the candidate picker, load it directly
      if (requestedFolderId) {
        const directResp = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(requestedFolderId)}?fields=id,name,mimeType,shortcutDetails&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (directResp.ok) {
          const directData = safeParseJson<any>(await directResp.text(), {});
          const targetId =
            directData.mimeType === "application/vnd.google-apps.shortcut" &&
            directData.shortcutDetails?.targetId
              ? directData.shortcutDetails.targetId
              : directData.id;
          if (targetId) {
            folder = { id: targetId, name: directData.name || "Selected Folder" };
          }
        }
      }

      // 1b. Search for "Current Resume" (exact match first)
      if (!folder) {
        const exactFolderQuery = encodeURIComponent(
          "name = 'Current Resume' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
        );
        const folderResp = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${exactFolderQuery}&fields=files(id,name)&corpora=allDrives&includeItemsFromAllDrives=true&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );

        const folderRaw = await folderResp.text();
        if (!folderResp.ok) {
          const parsedErr = safeParseJson<any>(folderRaw, {});
          const apiMessage = parsedErr?.error?.message || folderRaw.slice(0, 300);
          const needsReauth = folderResp.status === 401 || folderResp.status === 403;
          const friendlyError =
            folderResp.status === 403
              ? `Google Drive access was denied (403): ${apiMessage}. Please click "Sign in with Google" and check ALL Google Drive permission boxes.`
              : folderResp.status === 401
                ? "Your Google Drive sign-in session expired. Please click Sign in with Google again."
                : `Google Drive API error (${folderResp.status}): ${apiMessage}`;
          return res.status(needsReauth ? 401 : 500).json({
            error: friendlyError,
            upstreamStatus: folderResp.status,
            needsReauth,
          });
        }

        const folderData = safeParseJson<any>(folderRaw, {});
        folder = folderData.files?.[0];
      }

      // 1c. Broader case-insensitive search for folders/shortcuts containing "resume"
      let candidateFolders: Array<{ id: string; name: string }> = [];
      if (!folder) {
        const resumeFoldersQuery = encodeURIComponent(
          "name contains 'Resume' and (mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/vnd.google-apps.shortcut') and trashed = false"
        );
        const resumeFoldersResp = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${resumeFoldersQuery}&fields=files(id,name,mimeType,shortcutDetails)&pageSize=100&corpora=allDrives&includeItemsFromAllDrives=true&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );

        if (resumeFoldersResp.ok) {
          const resumeFoldersData = safeParseJson<any>(await resumeFoldersResp.text(), {});
          const rawMatches = (resumeFoldersData.files || [])
            .filter(
              (f: any) =>
                f.mimeType === "application/vnd.google-apps.folder" ||
                f.shortcutDetails?.targetMimeType === "application/vnd.google-apps.folder"
            )
            .map((f: any) => ({
              id:
                f.mimeType === "application/vnd.google-apps.shortcut" && f.shortcutDetails?.targetId
                  ? f.shortcutDetails.targetId
                  : f.id,
              name: String(f.name || "").trim(),
            }));

          candidateFolders = rawMatches;

          folder =
            rawMatches.find((f: any) => f.name.toLowerCase() === "current resume") ||
            rawMatches.find((f: any) => f.name.toLowerCase() === "current resumes") ||
            rawMatches.find(
              (f: any) =>
                f.name.toLowerCase().includes("current") && f.name.toLowerCase().includes("resume")
            );
        }
      }

      if (!folder) {
        return res.status(404).json({
          error:
            candidateFolders.length > 0
              ? 'Could not find an exact "Current Resume" folder, but found matching folders below—click one to sync it.'
              : 'Could not find a folder named "Current Resume" in your Google Drive. Make sure you signed in with the Google account that owns that folder and granted Drive read permission.',
          candidateFolders: candidateFolders.slice(0, 10),
        });
      }

      // 2. List files inside the matched resume folder
      const filesQuery = encodeURIComponent(`'${folder.id}' in parents and trashed = false`);
      const filesResp = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${filesQuery}&fields=files(id,name,mimeType,modifiedTime,webViewLink,shortcutDetails)&corpora=allDrives&includeItemsFromAllDrives=true&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );

      const filesRaw = await filesResp.text();
      if (!filesResp.ok) {
        const parsedErr = safeParseJson<any>(filesRaw, {});
        const apiMessage = parsedErr?.error?.message || filesRaw.slice(0, 300);
        const needsReauth = filesResp.status === 401 || filesResp.status === 403;
        return res.status(needsReauth ? 401 : 500).json({
          error: needsReauth
            ? `Google Drive permission error (${filesResp.status}): ${apiMessage}. Please reconnect Google Drive.`
            : `Failed to list files in Current Resume (${filesResp.status}): ${apiMessage}`,
          upstreamStatus: filesResp.status,
          needsReauth,
        });
      }

      const filesData = safeParseJson<any>(filesRaw, {});
      const rawFiles = (filesData.files || []).filter(
        (f: any) => f.mimeType !== "application/vnd.google-apps.folder"
      );

      if (rawFiles.length === 0) {
        return res.status(404).json({
          error: 'The "Current Resume" folder exists, but no resume files were found inside it.',
        });
      }

      // 3. Extract text for each resume file
      const parsedFiles = await Promise.all(
        rawFiles.map(async (f: any) => {
          let targetFile = f;
          if (f.mimeType === "application/vnd.google-apps.shortcut" && f.shortcutDetails?.targetId) {
            targetFile = {
              ...f,
              id: f.shortcutDetails.targetId,
              mimeType: f.shortcutDetails.targetMimeType || f.mimeType,
            };
          }
          const text = await extractDriveFileText(targetFile, accessToken);
          return {
            id: f.id,
            name: f.name,
            mimeType: targetFile.mimeType,
            modifiedTime: f.modifiedTime,
            webViewLink: f.webViewLink,
            text,
          };
        })
      );

      // 4. Identify Director (Dr) vs Individual Contributor (20261103)
      const isIcName = (name: string) =>
        /20261103|\bic\b|individual|contributor|principal/i.test(name);
      const isDrName = (name: string) =>
        /(\bdr\b|\(dr\)|_dr|-dr|director)/i.test(name) && !isIcName(name);

      let director = parsedFiles.find((f) => isDrName(f.name));
      let ic = parsedFiles.find((f) => isIcName(f.name));

      // Pair remaining file if there are 2 files and one matched unambiguously
      if (parsedFiles.length === 2) {
        if (director && !ic) ic = parsedFiles.find((f) => f.id !== director!.id);
        if (ic && !director) director = parsedFiles.find((f) => f.id !== ic!.id);
      }

      res.json({
        folderId: folder.id,
        folderName: folder.name,
        files: parsedFiles.map((f) => ({
          id: f.id,
          name: f.name,
          modifiedTime: f.modifiedTime,
          webViewLink: f.webViewLink,
          charCount: f.text.length,
          preview: f.text.slice(0, 260),
        })),
        director: director
          ? { id: director.id, name: director.name, modifiedTime: director.modifiedTime, text: director.text }
          : null,
        ic: ic
          ? { id: ic.id, name: ic.name, modifiedTime: ic.modifiedTime, text: ic.text }
          : null,
      });
    } catch (error: any) {
      console.error("Error reading Current Resumes from Drive:", error);
      res.status(500).json({ error: error?.message || "Failed to read resumes from Google Drive" });
    }
  });

  // API Route for Job Search
  app.get("/api/jobs", async (req, res) => {
    const apiKey = process.env.SERP_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: "SERP_API_KEY is not configured" });
    }

    const defaultQuery = '(Director OR VP OR Chief OR Principal OR "Head of") (Architect OR Architecture OR AI)';
    const query = (req.query.q as string) || defaultQuery;
    const location = (req.query.location as string) || "Georgia, United States";
    const includeRemote = req.query.includeRemote !== "false";

    const numResults = parseInt(req.query.numResults as string) || 20;
    const tbs = (req.query.tbs as string) || "qdr:w";
    const pagesToFetch = Math.min(Math.max(Math.ceil(numResults / 10), 1), 10);

    try {
      const warnings: string[] = [];

      const fetchSerpPage = async (loc: string, workFromHome: boolean, nextPageToken?: string, tbsOverride?: string) => {
        const params = new URLSearchParams({
          engine: "google_jobs",
          q: query,
          location: loc,
          api_key: apiKey,
        });
        const effectiveTbs = tbsOverride ?? tbs;
        if (effectiveTbs) {
          params.set("tbs", effectiveTbs);
        }
        if (workFromHome) {
          params.set("ltype", "1");
        }
        if (nextPageToken) {
          params.set("next_page_token", nextPageToken);
        }

        const resp = await fetch(`https://serpapi.com/search.json?${params.toString()}`, {
          signal: AbortSignal.timeout(20000),
        });
        const data = await resp.json();
        return data;
      };

      const fetchRegionPages = async (loc: string, workFromHome: boolean, maxPages: number) => {
        const collected: any[] = [];
        let nextPageToken: string | undefined;

        for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
          let data: any;
          try {
            data = await fetchSerpPage(loc, workFromHome, nextPageToken);
            // Retry once on transient SerpApi "couldn't get valid results" errors, dropping ,sbd:1 if present
            if (data?.error && !data?.jobs_results?.length) {
              const fallbackTbs = tbs.includes(",sbd:1") ? tbs.replace(",sbd:1", "") : tbs;
              await new Promise((r) => setTimeout(r, 800));
              const retryData = await fetchSerpPage(loc, workFromHome, nextPageToken, fallbackTbs);
              if (retryData?.jobs_results?.length || !retryData?.error) {
                data = retryData;
              }
            }
          } catch (fetchErr: any) {
            warnings.push(`${loc} (page ${pageNum}): ${fetchErr?.message || "request failed"}`);
            break;
          }

          if (data?.error) {
            const errMsg = String(data.error);
            if (!/hasn't returned any results/i.test(errMsg)) {
              console.warn(`[SerpApi] ${loc} (wfh=${workFromHome}, page=${pageNum}) warning: ${errMsg}`);
              warnings.push(`${loc} (page ${pageNum}): ${errMsg}`);
            }
            break;
          }

          const jobsOnPage = data?.jobs_results || [];
          if (jobsOnPage.length === 0) break;
          collected.push(...jobsOnPage);

          nextPageToken = data?.serpapi_pagination?.next_page_token;
          if (!nextPageToken) break;
        }
        return collected;
      };

      const regionPromises: Promise<any[]>[] = [fetchRegionPages(location, false, pagesToFetch)];

      // Also pull US-wide Remote roles so remote enterprise roles (e.g. Cargill, Home Depot Remote)
      // that aren't geo-tagged exclusively to Georgia are captured.
      if (includeRemote && location.trim().toLowerCase() !== "united states") {
        const remotePages = Math.min(pagesToFetch, 2);
        regionPromises.push(fetchRegionPages("United States", true, remotePages));
      }

      const regionResults = await Promise.all(regionPromises);
      const combinedResults = regionResults.flat();

      // Filter out duplicates, HireVector, and Construction overlap
      const seenIds = new Set<string>();
      const filteredJobs = combinedResults.filter((job: any) => {
        const via = (job.via || "").toLowerCase();
        if (via.includes("hirevector")) return false;

        const title = (job.title || "").toLowerCase();
        const desc = (job.description || "").toLowerCase();
        if (title.includes("construction") || desc.includes("construction")) return false;

        const normKey = `${(job.title || "").toLowerCase().replace(/[^a-z0-9]/g, "")}_${(job.company_name || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`;
        const key = job.job_id || normKey;
        if (seenIds.has(key) || seenIds.has(normKey)) return false;
        seenIds.add(key);
        seenIds.add(normKey);
        return true;
      });

      res.json({
        jobs: filteredJobs,
        meta: {
          rawCount: combinedResults.length,
          filteredCount: filteredJobs.length,
          warnings,
        },
      });
    } catch (error) {
      console.error("Error fetching jobs:", error);
      res.status(500).json({ error: "Failed to fetch jobs" });
    }
  });

  // Server-side Batch Job Analysis via Gemini
  app.post("/api/analyze-jobs", async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
    }

    const { batch, resumes, thinkingLevel } = req.body || {};
    if (!Array.isArray(batch) || batch.length === 0) {
      return res.json([]);
    }

    type ValidThinkingLevel = "LOW" | "MEDIUM" | "HIGH" | "XHIGH";
    const VALID_THINKING_LEVELS: ValidThinkingLevel[] = ["LOW", "MEDIUM", "HIGH", "XHIGH"];
    const requestedLevel = String(thinkingLevel || "LOW").toUpperCase() as ValidThinkingLevel;
    const normalizedLevel: ValidThinkingLevel = VALID_THINKING_LEVELS.includes(requestedLevel)
      ? requestedLevel
      : "LOW";
    const thinkingLevelEnum: ThinkingLevel =
      normalizedLevel === "MEDIUM"
        ? ThinkingLevel.MEDIUM
        : normalizedLevel === "HIGH"
          ? ThinkingLevel.HIGH
          : normalizedLevel === "XHIGH"
            ? ("XHIGH" as ThinkingLevel)
            : ThinkingLevel.LOW;
    const timeoutMs =
      normalizedLevel === "XHIGH" ? 120000 : normalizedLevel === "HIGH" ? 90000 : 55000;

    const directorResume = resumes?.director?.text
      ? `[${resumes.director.name}]\n${resumes.director.text.slice(0, 6000)}`
      : DEFAULT_RESUMES.director.text;
    const icResume = resumes?.ic?.text
      ? `[${resumes.ic.name}]\n${resumes.ic.text.slice(0, 6000)}`
      : DEFAULT_RESUMES.ic.text;

    try {
      const response = await generateWithRetry(
        {
          model: "gemini-4-hydrogen",
          contents: `Perform a Semantic Gap Analysis for these ${batch.length} jobs against Michael's two current resumes.

MY TWO RESUMES:
1. Director Resume — fitType = "Director":
${directorResume}

2. Individual Contributor Resume — fitType = "IC":
${icResume}

SCORING & RECOMMENDATION CRITERIA:
a) Role Alignment & Ownership (CRITICAL):
   - HIGHEST FIT (85-100):
     * Enterprise or Product Technology Leadership ("Director"): Director, Senior Director, Head of, VP, or Chief roles owning AI Platforms, Enterprise/Data/Cloud Architecture, AI Transformation, Cybersecurity Strategy & Architecture, or Private Equity/M&A technology transformation & advisory (e.g., "Director, AI Platform", "Senior Director, Technology – Cybersecurity Strategy, Architecture & AI Transformation", "Head of AI & Data Architecture", "Chief Architect", "Director, PEPI — Data, Cloud & AI Architecture").
     * Principal / Staff+ Technical Architecture ("IC"): Principal AI Architect, Principal Technical Architect, or Staff+/Distinguished Architect roles focused on AI Platforms, Agentic AI, LLM strategy, Cloud/Data Architecture, and hands-on system design.
   - PENALIZE / DOWNRANK:
     * Non-Software / Facilities / Physical or Operational Security-Only Roles (e.g., Security Director at facilities/building-services companies without enterprise software, cloud, data, or AI platform architecture ownership): Score <= 55, even if the title includes "AI" and "Security". Contrast with enterprise Technology Cybersecurity Strategy + Architecture + AI Transformation leadership, which IS a strong match.
     * Construction / Civil / Building Architecture: Score 0.
b) Location (STRICT — check BOTH location field AND full description):
   - MUST be Remote (US/Anywhere), near Cumming, GA (30040), North GA hubs (Alpharetta, Roswell, Johns Creek, Suwanee, Duluth, Dunwoody, Sandy Springs, Norcross, Peachtree Corners, Marietta), or Hybrid near MARTA / Atlanta.
   - Carefully inspect the description for true base location! If the role is based on-site or hybrid in another state (such as Michigan, Illinois, Texas, California, New York, etc.) and does NOT explicitly offer full Remote or Georgia/Atlanta placement, score: 0.
   - If Remote, headquarters location does not matter.
c) Employment Type & Job Type Classification:
   - Full-time, Contract, Consulting, Fractional, and Short-Term engagements are ALL welcome. Do NOT penalize non-permanent, contract, or consulting roles.
   - Classify "jobType" strictly as one of: "Full Time", "Part Time", or "Consulting" (use "Consulting" for contract, C2C, W2 contract, temporary, fractional, freelance, advisory, or consulting roles; "Part Time" for part-time; "Full Time" otherwise).
d) Compensation: Target >= $190,000/year (or ~$95+/hr equivalent for contract/consulting) when disclosed (do not penalize if undisclosed).
e) Availability: If "closed" or "filled", score: 0.
f) Resume Recommendation ("fitType"):
   - Choose "Director" for people leadership, executive/strategy, governance, PE advisory leadership, or platform leadership roles (Director, Senior Director, Head of, VP, Chief).
   - Choose "IC" for hands-on Individual Contributor technical architecture roles (Principal Architect, Staff+ Architect, AI Technical Architect).
   - Choose "N/A" only if score is 0.
g) Company Info ("companyAddress" & "companyWebsite"):
   - Provide the employer's official corporate headquarters address (e.g. "8283 Greensboro Dr, McLean, VA 22102" or "Atlanta, GA") and official corporate homepage URL (https://..., never a job board like linkedin.com/indeed.com). Return "" if unknown.

JOBS TO ANALYZE:
${batch
  .map(
    (j: any, i: number) => `
JOB_INDEX: ${i + 1}
Title: ${j.title}
Company: ${j.company_name}
Location: ${j.location}
Schedule: ${j.detected_extensions?.schedule_type || "Unspecified"}
Description: ${(j.description || "No description").substring(0, 2000)}
`
  )
  .join("\n")}

Output a JSON array with exactly ${batch.length} analysis objects (one per job_index from 1 to ${batch.length}).`,
          config: {
            thinkingConfig: {
              thinkingLevel: thinkingLevelEnum,
            },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  job_index: { type: Type.INTEGER, description: "1-based index matching JOB_INDEX" },
                  score: { type: Type.NUMBER },
                  summary: { type: Type.STRING, description: "2-3 sentence fit/gap analysis referencing the recommended resume" },
                  fitType: { type: Type.STRING, description: 'Must be "Director", "IC", or "N/A"' },
                  jobType: { type: Type.STRING, description: 'Must be "Full Time", "Part Time", or "Consulting"' },
                  compensation: { type: Type.STRING, description: "Extracted salary or hourly compensation if disclosed in posting (e.g. '$190k-$220k', '$150/hr', or blank if undisclosed)" },
                  companyAddress: { type: Type.STRING, description: "Official corporate headquarters address (Street, City, State ZIP or City, State) or empty string if unknown" },
                  companyWebsite: { type: Type.STRING, description: "Official company homepage URL (https://...) or empty string if unknown; never a job board URL" },
                },
                required: ["job_index", "score", "summary", "fitType", "jobType", "compensation", "companyAddress", "companyWebsite"],
              },
            },
          },
        },
        2,
        "gemini-3.5-flash-lite",
        timeoutMs
      );

      const results = safeParseJson<any[]>(response.text || "[]", []);
      const mapped = batch.map((job: any, idx: number) => {
        const match =
          results.find((r: any) => Number(r.job_index) === idx + 1) ||
          results[idx];
        const compKey = normalizeCompanyCacheKey(job.company_name || "");
        const cachedCompInfo = compKey ? companyInfoCache.get(compKey) : undefined;

        if (!match) {
          return {
            job_id: job.job_id,
            analysis: {
              score: 0,
              summary: "Model omitted this listing from its batch response. Click Reanalyze to retry.",
              fitType: "N/A",
              jobType: "Full Time",
              compensation: "",
              companyAddress: cachedCompInfo?.companyAddress || "",
              companyWebsite: cachedCompInfo?.companyWebsite || "",
              failed: true,
              error: "Missing analysis item in model response",
            },
          };
        }

        const companyAddress =
          sanitizeCompanyAddress(match.companyAddress) || cachedCompInfo?.companyAddress || "";
        const companyWebsite =
          sanitizeCompanyWebsite(match.companyWebsite) || cachedCompInfo?.companyWebsite || "";
        if (compKey && (companyAddress || companyWebsite)) {
          companyInfoCache.set(compKey, { companyAddress, companyWebsite });
        }

        const clampedScore = Math.max(0, Math.min(100, Math.round(Number(match.score) || 0)));
        return {
          job_id: job.job_id,
          analysis: {
            score: clampedScore,
            summary: String(match.summary || "").trim() || "No summary returned.",
            fitType: match.fitType || (clampedScore === 0 ? "N/A" : "Director"),
            jobType: match.jobType || "Full Time",
            compensation: match.compensation || "",
            companyAddress,
            companyWebsite,
            thinkingLevel: normalizedLevel,
          },
        };
      });

      res.json(mapped);
    } catch (error: any) {
      console.error("Server batch analysis error:", error);
      res.status(500).json({ error: formatGeminiError(error, "Failed to analyze jobs") });
    }
  });

  // Server-side Manual URL Extraction & Analysis via Gemini
  app.post("/api/ingest-analyze", async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
    }

    const { url, pageTitle, content, query, location, includeRemote, timeRange, searchDepth, resumes } = req.body || {};
    const directorResume = resumes?.director?.text
      ? `[${resumes.director.name}]\n${resumes.director.text.slice(0, 4000)}`
      : DEFAULT_RESUMES.director.text;
    const icResume = resumes?.ic?.text
      ? `[${resumes.ic.name}]\n${resumes.ic.text.slice(0, 4000)}`
      : DEFAULT_RESUMES.ic.text;

    try {
      const response = await generateWithRetry(
        {
          model: "gemini-3.5-flash-lite",
        contents: `Extract job details, classify Job Type, analyze why this job might have been missed by the current search setup, and produce a concrete self-improvement recommendation (for query, location/remote settings, filters, or scoring prompt) if any improvement would help catch roles like this automatically.

URL: ${url}
Page Title: ${pageTitle}
Content Snippet: ${(content || "").substring(0, 5000)}

Current Search Config:
- Query: "${query}"
- Location: "${location}"
- Include US Remote: ${includeRemote !== false ? "Yes" : "No"}
- Time Range: ${timeRange || "qdr:w"}
- Depth: ${searchDepth || 20}

Resumes:
1. Director: ${directorResume}
2. IC (Individual Contributor): ${icResume}

Preferences:
- Roles: Enterprise AI Platform / Architecture / Cybersecurity Strategy & Transformation Leadership / PE Advisory ("Director") or Principal AI/Technical Architect ("IC").
- Employment: Full Time, Part Time, or Consulting / Short-term gigs are all welcome.
- Locations: Remote (US) or Georgia (Atlanta / North GA).`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              company: { type: Type.STRING, description: "Actual hiring employer name only, or empty string if not clearly identified in the page/URL (never write 'LinkedIn Job Posting', 'Enterprise Employer', or 'Unknown')" },
              location: { type: Type.STRING },
              description: { type: Type.STRING },
              jobType: { type: Type.STRING, description: 'Must be "Full Time", "Part Time", or "Consulting"' },
              missedReason: { type: Type.STRING },
              promptRecommendation: {
                type: Type.STRING,
                description: "Actionable, copy-pasteable improvement to search query, filters, or scoring prompt (or state clearly if no change is needed because it was an aggregator/indexing delay).",
              },
              score: { type: Type.NUMBER },
              fitType: { type: Type.STRING, description: 'Either "Director" or "IC"' },
              compensation: { type: Type.STRING, description: "Extracted salary or hourly compensation if disclosed in posting (e.g. '$190k-$220k', '$150/hr'), or empty string if undisclosed" },
              companyAddress: { type: Type.STRING, description: "Company headquarters street address if known or disclosed in posting, else empty string" },
              companyWebsite: { type: Type.STRING, description: "Official company homepage URL (https://...) if known or disclosed, never a job board URL" },
            },
            required: ["title", "company", "location", "description", "jobType", "missedReason", "promptRecommendation", "score", "fitType", "compensation"],
          },
        },
      });

      const parsed = safeParseJson<Record<string, any>>(response.text || "{}", {});
      const cleanCompany = isPlaceholderCompanyName(parsed.company) ? "" : String(parsed.company || "").trim();
      const rawComp = String(parsed.compensation || "").trim();
      const cleanCompensation =
        !rawComp || /^(n\/a|none|unknown|undisclosed|not disclosed|not specified|unspecified|unlisted|competitive|-)$/i.test(rawComp)
          ? ""
          : rawComp;

      let companyAddress = cleanCompany ? sanitizeCompanyAddress(parsed.companyAddress) : "";
      let companyWebsite = cleanCompany ? sanitizeCompanyWebsite(parsed.companyWebsite) : "";

      if (cleanCompany && (!companyAddress || !companyWebsite)) {
        const lookupMap = await lookupCompaniesInfo([
          {
            company: cleanCompany,
            locationHint: parsed.location || "",
            urlHint: url || "",
          },
        ]).catch(() => ({} as Record<string, CompanyInfoResult>));
        const info = lookupMap[normalizeCompanyCacheKey(cleanCompany)];
        if (info) {
          if (!companyAddress && info.companyAddress) companyAddress = info.companyAddress;
          if (!companyWebsite && info.companyWebsite) companyWebsite = info.companyWebsite;
        }
      }

      res.json({
        ...parsed,
        company: cleanCompany,
        compensation: cleanCompensation,
        companyAddress,
        companyWebsite,
      });
    } catch (error: any) {
      console.error("Server ingest analysis error:", error);
      res.status(500).json({ error: formatGeminiError(error, "Failed to analyze ingested job") });
    }
  });

  // API Route to Scrape a Job URL (Resilient against anti-bot walls and SPA shells)
  app.post("/api/scrape", async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: "URL is required" });

    try {
      let html = "";
      let title = "";
      let content = "";

      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.5",
          },
          signal: AbortSignal.timeout(6000),
        });

        if (response.ok) {
          html = await response.text();
          const $ = cheerio.load(html);
          $("script, style, nav, footer, header").remove();
          title = $("title").text().trim();
          content = $("body").text().replace(/\s+/g, " ").trim();
        }
      } catch (fetchErr) {
        console.warn("Direct fetch/scrape blocked or timed out, using URL/title fallback:", fetchErr);
      }

      // If scrape failed, was blocked, or content is an SPA shell (< 300 chars or login/captcha wall)
      if (!content || content.length < 300 || /access denied|cloudflare|captcha|please enable javascript|login|sign in|security check/i.test(content)) {
        let hintCompany = "";
        let hintRole = "";
        try {
          const u = new URL(url);
          if (u.hostname.includes("boozallen")) hintCompany = "Booz Allen Hamilton";
          const searchParams = u.searchParams;
          if (searchParams.get("jobId")) hintRole = `Job ID ${searchParams.get("jobId")}`;
          if (searchParams.get("currentJobId")) hintRole = `LinkedIn Job ID ${searchParams.get("currentJobId")}`;
          if (searchParams.get("keywords")) hintRole = `Keywords: ${searchParams.get("keywords")}`;
        } catch {}

        content = `[URL Ingestion Fallback] Target URL: ${url}.${hintCompany ? ` Inferred Company: ${hintCompany}.` : " Company could not be scraped from this page—return empty string \"\" for company unless clearly present in the URL/title."} Inferred Role/Context: ${hintRole || "Leadership / Architecture Role"}. Return empty string "" for compensation if not disclosed. Do not invent placeholder company names.`;
      }

      res.json({ title: title || "Job Posting", content, rawHtml: html });
    } catch (error: any) {
      console.error("Scrape error:", error);
      res.json({ title: "Job Posting", content: `URL: ${url}. Please analyze based on URL context.`, rawHtml: "" });
    }
  });

  // API Route to generate and download PDF directly
  app.post("/api/export-pdf", async (req, res) => {
    const { jobs } = req.body;
    
    try {
      const doc = new PDFDocument();
      const filename = `JobSearch_${new Date().toISOString().split('T')[0]}.pdf`;

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename=${filename}`);

      doc.pipe(res);

      doc.fontSize(20).text("Personalized Job Search Results", { align: "center" });
      doc.fontSize(10).text(`Generated on: ${new Date().toLocaleString()}`, { align: "center" });
      doc.moveDown();

      jobs.forEach((job: any, index: number) => {
        const score = job.analysis?.score || 0;
        doc.fontSize(14).fillColor(score > 80 ? "#10b981" : "#4f46e5").text(`${index + 1}. ${job.title} @ ${job.company_name}`);
        doc.fontSize(10).fillColor("#666666").text(`Score: ${score} | Recommended Resume: ${job.analysis?.fitType || "N/A"}`);
        doc.fontSize(10).fillColor("#000000").text(`Location: ${job.location}`);
        doc.moveDown(0.5);
        doc.fontSize(11).fillColor("#333333").text(job.analysis?.summary || "No summary available.", { oblique: true });
        doc.moveDown(0.5);
        
        const link = `https://www.google.com/search?q=${encodeURIComponent(job.title + " " + job.company_name)}`;
        doc.fontSize(10).fillColor("#4f46e5").text("View Job Posting", {
          link: link,
          underline: true
        });
        doc.moveDown();
        doc.moveTo(doc.x, doc.y).lineTo(550, doc.y).stroke("#eeeeee");
        doc.moveDown();
      });

      doc.end();
    } catch (error) {
      console.error("Direct PDF Error:", error);
      res.status(500).json({ error: "Failed to generate PDF for download" });
    }
  });

  const colIndexToLetter = (index: number): string => {
    let n = index;
    let letter = "";
    while (n >= 0) {
      letter = String.fromCharCode((n % 26) + 65) + letter;
      n = Math.floor(n / 26) - 1;
    }
    return letter;
  };

  const quoteSheetTitle = (title: string): string => `'${title.replace(/'/g, "''")}'`;

  const resolveSheetTitle = async (
    sheets: ReturnType<typeof google.sheets>,
    spreadsheetId: string,
    preferredName: string,
    aliases: string[] = []
  ): Promise<{ title: string | null; availableTitles: string[] }> => {
    const meta = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: "sheets.properties.title",
    });
    const availableTitles = (meta.data.sheets || [])
      .map((s) => s.properties?.title)
      .filter((t): t is string => Boolean(t));

    if (availableTitles.includes(preferredName)) {
      return { title: preferredName, availableTitles };
    }

    const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
    const targetNorms = [preferredName, ...aliases].map(normalize);
    const matched = availableTitles.find((t) => targetNorms.includes(normalize(t)));
    if (matched) {
      return { title: matched, availableTitles };
    }

    const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const targetCompacts = [preferredName, ...aliases].map(compact);
    const compactMatched = availableTitles.find((t) => targetCompacts.includes(compact(t)));
    if (compactMatched) {
      return { title: compactMatched, availableTitles };
    }

    return { title: null, availableTitles };
  };

  const getCell = (row: any[], colIdx: number | undefined): string => {
    if (typeof colIdx !== "number" || colIdx < 0) return "";
    return row[colIdx] !== undefined && row[colIdx] !== null ? String(row[colIdx]) : "";
  };

  const buildLedgerColMap = (headerRow: string[] = []): Record<string, number | undefined> => {
    if (!headerRow || headerRow.length === 0) {
      return {
        timestamp: 0,
        company: 1,
        role: 2,
        score: 3,
        compensation: 4, // Col E
        jobType: 5,      // Col F
        status: 6,       // Col G
        reviewed: 7,     // Col H
        fitType: 8,      // Col I
        link: 9,         // Col J
        summary: 10,     // Col K
        reviewNotes: 11, // Col L
        missedReason: 12,// Col M
        companyAddress: 13, // Col N
        companyWebsite: 14, // Col O
      };
    }

    const map: Record<string, number | undefined> = {};

    headerRow.forEach((rawHeader, idx) => {
      const h = (rawHeader || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!h) return;
      if (h === "date" || h === "timestamp" || h === "dateadded" || h === "datelogged") map.timestamp = idx;
      else if (h === "company" || h === "companyname" || h === "employer") map.company = idx;
      else if (h === "role" || h === "title" || h === "jobtitle" || h === "position") map.role = idx;
      else if (h === "score" || h === "fitscore" || h === "matchscore") map.score = idx;
      else if (h === "compensation" || h === "salary" || h === "pay" || h === "comp") map.compensation = idx;
      else if (h === "jobtype" || h === "employmenttype" || h === "type") map.jobType = idx;
      else if (h === "status") map.status = idx;
      else if (h === "reviewed" || h === "reviewedflag") map.reviewed = idx;
      else if (h === "resume" || h === "fittype" || h === "recommendedresume" || h === "track") map.fitType = idx;
      else if (h === "link" || h === "url" || h === "joblink" || h === "postinglink") map.link = idx;
      else if (h === "summary" || h === "description" || h === "analysis" || h === "fitsummary") map.summary = idx;
      else if (h === "reviewnotes" || h === "reviewnote") map.reviewNotes = idx;
      else if (h === "missedreason" || h === "whymissed" || h === "missed") map.missedReason = idx;
      else if (h === "companyaddress" || h === "address" || h === "hqaddress" || h === "headquarters" || h === "officeaddress" || h === "companyhq") map.companyAddress = idx;
      else if (h === "companywebsite" || h === "website" || h === "companyurl" || h === "companyweb" || h === "homepage") map.companyWebsite = idx;
    });

    return map;
  };

  // API Route to fetch existing ledger entries from both "Prospects" and "Rejected Jobs" sheets
  app.get("/api/ledger", async (req, res) => {
    const { auth } = await getGoogleAuth();
    if (!auth) return res.status(503).json({ error: "Google Auth not configured" });

    const sheets = google.sheets({ version: "v4", auth });
    const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;
    if (!spreadsheetId) return res.status(400).json({ error: "GOOGLE_SPREADSHEET_ID not configured" });

    try {
      const parseSheetRows = (rows: any[][], sourceSheet: string) => {
        if (!rows || rows.length === 0) return [];
        const colMap = buildLedgerColMap(rows[0] || []);
        return rows
          .slice(1)
          .map((row, idx) => {
            const company = getCell(row, colMap.company);
            const role = getCell(row, colMap.role);
            const reviewedRaw = getCell(row, colMap.reviewed).trim().toUpperCase();
            const statusVal = getCell(row, colMap.status) || (sourceSheet === "Rejected Jobs" ? "Rejected" : "");
            return {
              rowNumber: idx + 2,
              sourceSheet,
              timestamp: getCell(row, colMap.timestamp),
              company,
              role,
              score: parseInt(getCell(row, colMap.score)) || 0,
              compensation: getCell(row, colMap.compensation),
              jobType: getCell(row, colMap.jobType),
              status: statusVal,
              reviewed: reviewedRaw === "TRUE" || reviewedRaw === "YES" || reviewedRaw === "1",
              fitType: getCell(row, colMap.fitType),
              link: getCell(row, colMap.link),
              summary: getCell(row, colMap.summary),
              reviewNotes: getCell(row, colMap.reviewNotes),
              missedReason: getCell(row, colMap.missedReason),
              companyAddress: getCell(row, colMap.companyAddress),
              companyWebsite: getCell(row, colMap.companyWebsite),
              hash: `${company.toLowerCase().replace(/[^a-z0-9]/g, "")}_${role.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
            };
          })
          .filter((item) => item.company || item.role);
      };

      const [prospectsResolved, rejectedResolved] = await Promise.all([
        resolveSheetTitle(sheets, spreadsheetId, "Prospects", ["Sheet1"]),
        resolveSheetTitle(sheets, spreadsheetId, "Rejected Jobs", ["Rejected", "Rejected Job"]),
      ]);

      const prospectsSheet = prospectsResolved.title || prospectsResolved.availableTitles[0] || null;
      const rejectedSheet = rejectedResolved.title;

      const [prospectsResp, rejectedResp] = await Promise.all([
        prospectsSheet
          ? sheets.spreadsheets.values
              .get({ spreadsheetId, range: `${quoteSheetTitle(prospectsSheet)}!A:Z` })
              .catch(() => ({ data: { values: [] } }))
          : Promise.resolve({ data: { values: [] } }),
        rejectedSheet
          ? sheets.spreadsheets.values
              .get({ spreadsheetId, range: `${quoteSheetTitle(rejectedSheet)}!A:Z` })
              .catch(() => ({ data: { values: [] } }))
          : Promise.resolve({ data: { values: [] } }),
      ]);

      const prospectsData = parseSheetRows(prospectsResp.data.values || [], "Prospects");
      const rejectedData = parseSheetRows(rejectedResp.data.values || [], "Rejected Jobs");

      res.json([...prospectsData, ...rejectedData]);
    } catch (error: any) {
      console.error("Error fetching ledger:", error);
      res.status(error.code || 500).json({ error: error?.message || "Failed to fetch ledger entries" });
    }
  });

  // API Route to Append to Prospects (or Rejected Jobs if rejected/score <= 60 and not manually Applied)
  app.post("/api/ledger", async (req, res) => {
    const { auth } = await getGoogleAuth();
    if (!auth) return res.status(503).json({ error: "Google Auth not configured" });

    const sheets = google.sheets({ version: "v4", auth });
    const {
      company,
      role,
      score,
      compensation,
      jobType,
      link,
      summary,
      resume,
      status,
      reviewed,
      reviewNotes,
      missedReason,
      companyAddress: incomingAddress,
      companyWebsite: incomingWebsite,
    } = req.body;
    const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;

    if (!spreadsheetId) return res.status(400).json({ error: "GOOGLE_SPREADSHEET_ID not configured" });

    const normalizedStatus = String(status || "").trim().toLowerCase();
    const numericScore = typeof score === "number" ? score : Number(score);
    const hasNumericScore = score !== undefined && score !== null && score !== "" && score !== "N/A" && !Number.isNaN(numericScore);

    // Manually ingested "Applied" jobs always stay in Prospects even if score <= 60
    const isRejected =
      normalizedStatus === "passed" ||
      normalizedStatus === "rejected" ||
      (normalizedStatus !== "applied" && hasNumericScore && numericScore <= 60);

    try {
      const resolved = isRejected
        ? await resolveSheetTitle(sheets, spreadsheetId, "Rejected Jobs", ["Rejected", "Rejected Job"])
        : await resolveSheetTitle(sheets, spreadsheetId, "Prospects", ["Sheet1"]);

      let targetSheetTitle = resolved.title;

      // Auto-create "Rejected Jobs" tab if it does not yet exist; fall back to first tab for Prospects
      if (!targetSheetTitle) {
        if (isRejected) {
          targetSheetTitle = "Rejected Jobs";
          await sheets.spreadsheets.batchUpdate({
            spreadsheetId,
            requestBody: {
              requests: [{ addSheet: { properties: { title: targetSheetTitle } } }],
            },
          });
          await sheets.spreadsheets.values.update({
            spreadsheetId,
            range: `${quoteSheetTitle(targetSheetTitle)}!A1:K1`,
            valueInputOption: "USER_ENTERED",
            requestBody: {
              values: [["Date", "Company", "Role", "Score", "Compensation", "Job Type", "Resume", "Link", "Summary", "Company Address", "Company Website"]],
            },
          });
        } else {
          targetSheetTitle = resolved.availableTitles[0] || "Prospects";
        }
      }

      const quotedSheet = quoteSheetTitle(targetSheetTitle);

      // --- DUPLICATE CHECK START ---
      const currentSheet = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${quotedSheet}!A:Z`,
      });
      const rows = currentSheet.data.values || [];
      const colMap = buildLedgerColMap(rows[0] || []);

      const normalizedIncomingLink = (link || "").trim().toLowerCase().replace(/\/$/, "");
      const cleanIncomingCompany = (company || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
      const cleanIncomingRole = (role || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");

      const isDuplicate = rows.slice(1).some((row) => {
        const existingLink = getCell(row, colMap.link).trim().toLowerCase().replace(/\/$/, "");
        const existingCompany = getCell(row, colMap.company).trim().toLowerCase().replace(/[^a-z0-9]/g, "");
        const existingRole = getCell(row, colMap.role).trim().toLowerCase().replace(/[^a-z0-9]/g, "");

        const linkMatch = Boolean(normalizedIncomingLink) && existingLink === normalizedIncomingLink;
        const roleMatch = Boolean(cleanIncomingCompany || cleanIncomingRole) && existingCompany === cleanIncomingCompany && existingRole === cleanIncomingRole;

        return linkMatch || roleMatch;
      });

      if (isDuplicate) {
        return res.json({ success: true, sheet: targetSheetTitle, message: "Already exists in sheet" });
      }
      // --- DUPLICATE CHECK END ---

      let finalCompanyAddress = sanitizeCompanyAddress(incomingAddress);
      let finalCompanyWebsite = sanitizeCompanyWebsite(incomingWebsite);

      if (
        company &&
        (colMap.companyAddress !== undefined || colMap.companyWebsite !== undefined) &&
        ((colMap.companyAddress !== undefined && !finalCompanyAddress) ||
          (colMap.companyWebsite !== undefined && !finalCompanyWebsite))
      ) {
        const lookupMap = await lookupCompaniesInfo([{ company, urlHint: link || "" }]).catch(
          () => ({} as Record<string, CompanyInfoResult>)
        );
        const info = lookupMap[normalizeCompanyCacheKey(company)];
        if (info) {
          if (!finalCompanyAddress && info.companyAddress) finalCompanyAddress = info.companyAddress;
          if (!finalCompanyWebsite && info.companyWebsite) finalCompanyWebsite = info.companyWebsite;
        }
      }

      const validColIndices = Object.values(colMap).filter((v): v is number => typeof v === "number");
      const maxColIdx = validColIndices.length > 0 ? Math.max(...validColIndices) : Math.max((rows[0]?.length || 1) - 1, 0);
      const newRow: any[] = new Array(maxColIdx + 1).fill("");

      if (colMap.timestamp !== undefined) newRow[colMap.timestamp] = new Date().toLocaleDateString();
      if (colMap.company !== undefined) newRow[colMap.company] = company || "";
      if (colMap.role !== undefined) newRow[colMap.role] = role || "";
      if (colMap.score !== undefined) newRow[colMap.score] = score ?? "N/A";
      if (colMap.compensation !== undefined) newRow[colMap.compensation] = compensation || "";
      if (colMap.jobType !== undefined) newRow[colMap.jobType] = jobType || "Full Time";
      if (colMap.status !== undefined) newRow[colMap.status] = status || (isRejected ? "Rejected" : "Needs Review");
      if (colMap.reviewed !== undefined) newRow[colMap.reviewed] = reviewed === true ? true : false;
      if (colMap.fitType !== undefined) newRow[colMap.fitType] = resume || "";
      if (colMap.link !== undefined) newRow[colMap.link] = link || "";
      if (colMap.summary !== undefined) newRow[colMap.summary] = summary || "";
      if (colMap.reviewNotes !== undefined) newRow[colMap.reviewNotes] = reviewNotes || "";
      if (colMap.missedReason !== undefined) newRow[colMap.missedReason] = missedReason || "";
      if (colMap.companyAddress !== undefined) newRow[colMap.companyAddress] = finalCompanyAddress;
      if (colMap.companyWebsite !== undefined) newRow[colMap.companyWebsite] = finalCompanyWebsite;

      const lastColLetter = colIndexToLetter(maxColIdx);
      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${quotedSheet}!A:${lastColLetter}`,
        valueInputOption: "USER_ENTERED",
        requestBody: {
          values: [newRow],
        },
      });
      res.json({
        success: true,
        sheet: targetSheetTitle,
        companyAddress: finalCompanyAddress,
        companyWebsite: finalCompanyWebsite,
      });
    } catch (error: any) {
      console.error("Error appending to ledger:", error);
      res.status(error.code || 500).json({ error: error?.message || "Failed to update ledger" });
    }
  });

  // API Route to backfill or refresh Company Address & Company Website on existing Google Sheet rows
  // Supports:
  //   1) Bulk backfill missing (force: false)
  //   2) Bulk refresh all (force: true — picks up recruiter -> actual employer edits in the sheet)
  //   3) Single-row update/re-lookup (rowNumber + sourceSheet + optional companyOverride)
  app.post("/api/ledger/populate-company-info", async (req, res) => {
    const { auth } = await getGoogleAuth();
    if (!auth) return res.status(503).json({ error: "Google Auth not configured" });
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
    }

    const sheets = google.sheets({ version: "v4", auth });
    const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;
    if (!spreadsheetId) return res.status(400).json({ error: "GOOGLE_SPREADSHEET_ID not configured" });

    const { force = false, rowNumber, sourceSheet, companyOverride } = req.body || {};

    try {
      // --- Mode A: Single-row company update / re-lookup ---
      if (rowNumber && Number(rowNumber) >= 2) {
        const targetIsRejected = String(sourceSheet || "").trim().toLowerCase().includes("reject");
        const resolved = targetIsRejected
          ? await resolveSheetTitle(sheets, spreadsheetId, "Rejected Jobs", ["Rejected", "Rejected Job"])
          : await resolveSheetTitle(sheets, spreadsheetId, "Prospects", ["Sheet1"]);
        const targetSheetTitle = resolved.title || resolved.availableTitles[0];
        if (!targetSheetTitle) {
          return res.status(404).json({ error: "Target spreadsheet tab not found" });
        }

        const quotedSheet = quoteSheetTitle(targetSheetTitle);
        const sheetResp = await sheets.spreadsheets.values.get({
          spreadsheetId,
          range: `${quotedSheet}!A:Z`,
        });
        const rows = sheetResp.data.values || [];
        const colMap = buildLedgerColMap(rows[0] || []);

        if (colMap.companyAddress === undefined && colMap.companyWebsite === undefined) {
          return res.status(400).json({
            error: `Sheet "${targetSheetTitle}" does not have "Company Address" or "Company Website" columns.`,
          });
        }

        const rowIdx = Number(rowNumber) - 1;
        const targetRow = rows[rowIdx];
        if (!targetRow) {
          return res.status(404).json({ error: `Row ${rowNumber} not found in "${targetSheetTitle}".` });
        }

        const existingCompany = getCell(targetRow, colMap.company).trim();
        const finalCompany = String(companyOverride || "").trim() || existingCompany;
        if (!finalCompany) {
          return res.status(400).json({ error: "Company name is required to look up address and website." });
        }

        const linkHint = getCell(targetRow, colMap.link);
        const lookupMap = await lookupCompaniesInfo(
          [{ company: finalCompany, urlHint: linkHint }],
          { forceRefresh: true }
        );
        const info = lookupMap[normalizeCompanyCacheKey(finalCompany)] || {
          companyAddress: "",
          companyWebsite: "",
        };

        const updates: Array<{ range: string; values: any[][] }> = [];
        if (companyOverride && String(companyOverride).trim() && colMap.company !== undefined) {
          updates.push({
            range: `${quotedSheet}!${colIndexToLetter(colMap.company)}${rowNumber}`,
            values: [[finalCompany]],
          });
        }
        if (colMap.companyAddress !== undefined) {
          updates.push({
            range: `${quotedSheet}!${colIndexToLetter(colMap.companyAddress)}${rowNumber}`,
            values: [[info.companyAddress]],
          });
        }
        if (colMap.companyWebsite !== undefined) {
          updates.push({
            range: `${quotedSheet}!${colIndexToLetter(colMap.companyWebsite)}${rowNumber}`,
            values: [[info.companyWebsite]],
          });
        }

        if (updates.length > 0) {
          await sheets.spreadsheets.values.batchUpdate({
            spreadsheetId,
            requestBody: {
              valueInputOption: "USER_ENTERED",
              data: updates,
            },
          });
        }

        return res.json({
          success: true,
          mode: "single",
          sheet: targetSheetTitle,
          rowNumber: Number(rowNumber),
          company: finalCompany,
          companyAddress: info.companyAddress,
          companyWebsite: info.companyWebsite,
          updatedCount: 1,
        });
      }

      // --- Mode B: Bulk backfill / refresh across Prospects & Rejected Jobs ---
      const [prospectsResolved, rejectedResolved] = await Promise.all([
        resolveSheetTitle(sheets, spreadsheetId, "Prospects", ["Sheet1"]),
        resolveSheetTitle(sheets, spreadsheetId, "Rejected Jobs", ["Rejected", "Rejected Job"]),
      ]);

      const sheetsToScan = [
        prospectsResolved.title || prospectsResolved.availableTitles[0],
        rejectedResolved.title,
      ].filter((t, idx, arr): t is string => Boolean(t) && arr.indexOf(t) === idx);

      interface PendingRowUpdate {
        sheetTitle: string;
        rowNumber: number;
        company: string;
        companyKey: string;
        linkHint: string;
        addressCol?: number;
        websiteCol?: number;
        existingAddress: string;
        existingWebsite: string;
      }

      const pendingRows: PendingRowUpdate[] = [];
      const sheetSummaries: Array<{
        sheet: string;
        hasAddressCol: boolean;
        hasWebsiteCol: boolean;
        totalRows: number;
        targetedRows: number;
      }> = [];

      for (const sheetTitle of sheetsToScan) {
        const quotedSheet = quoteSheetTitle(sheetTitle);
        const resp = await sheets.spreadsheets.values
          .get({ spreadsheetId, range: `${quotedSheet}!A:Z` })
          .catch(() => ({ data: { values: [] } }));
        const rows = resp.data.values || [];
        if (rows.length <= 1) {
          sheetSummaries.push({
            sheet: sheetTitle,
            hasAddressCol: false,
            hasWebsiteCol: false,
            totalRows: 0,
            targetedRows: 0,
          });
          continue;
        }

        const colMap = buildLedgerColMap(rows[0] || []);
        const hasAddressCol = colMap.companyAddress !== undefined;
        const hasWebsiteCol = colMap.companyWebsite !== undefined;

        if (!hasAddressCol && !hasWebsiteCol) {
          sheetSummaries.push({
            sheet: sheetTitle,
            hasAddressCol: false,
            hasWebsiteCol: false,
            totalRows: rows.length - 1,
            targetedRows: 0,
          });
          continue;
        }

        let targetedForSheet = 0;
        for (let i = 1; i < rows.length; i++) {
          const row = rows[i] || [];
          const company = getCell(row, colMap.company).trim();
          if (!company) continue;

          const existingAddress = hasAddressCol ? getCell(row, colMap.companyAddress).trim() : "";
          const existingWebsite = hasWebsiteCol ? getCell(row, colMap.companyWebsite).trim() : "";

          const needsAddress = hasAddressCol && (force || !existingAddress);
          const needsWebsite = hasWebsiteCol && (force || !existingWebsite);

          if (needsAddress || needsWebsite) {
            targetedForSheet++;
            pendingRows.push({
              sheetTitle,
              rowNumber: i + 1,
              company,
              companyKey: normalizeCompanyCacheKey(company),
              linkHint: getCell(row, colMap.link),
              addressCol: colMap.companyAddress,
              websiteCol: colMap.companyWebsite,
              existingAddress,
              existingWebsite,
            });
          }
        }

        sheetSummaries.push({
          sheet: sheetTitle,
          hasAddressCol,
          hasWebsiteCol,
          totalRows: rows.length - 1,
          targetedRows: targetedForSheet,
        });
      }

      if (pendingRows.length === 0) {
        return res.json({
          success: true,
          mode: force ? "refresh-all" : "backfill-missing",
          updatedRows: 0,
          uniqueCompaniesLookedUp: 0,
          sheetSummaries,
          message: "All rows with Company Address / Company Website columns are already populated.",
        });
      }

      const lookupMap = await lookupCompaniesInfo(
        pendingRows.map((p) => ({ company: p.company, urlHint: p.linkHint })),
        { forceRefresh: Boolean(force) }
      );

      const cellUpdates: Array<{ range: string; values: any[][] }> = [];
      let updatedRows = 0;

      for (const item of pendingRows) {
        const info = lookupMap[item.companyKey];
        if (!info) continue;

        const quotedSheet = quoteSheetTitle(item.sheetTitle);
        let rowChanged = false;

        if (item.addressCol !== undefined && (force || !item.existingAddress) && info.companyAddress) {
          cellUpdates.push({
            range: `${quotedSheet}!${colIndexToLetter(item.addressCol)}${item.rowNumber}`,
            values: [[info.companyAddress]],
          });
          rowChanged = true;
        }
        if (item.websiteCol !== undefined && (force || !item.existingWebsite) && info.companyWebsite) {
          cellUpdates.push({
            range: `${quotedSheet}!${colIndexToLetter(item.websiteCol)}${item.rowNumber}`,
            values: [[info.companyWebsite]],
          });
          rowChanged = true;
        }
        if (rowChanged) updatedRows++;
      }

      if (cellUpdates.length > 0) {
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: "USER_ENTERED",
            data: cellUpdates,
          },
        });
      }

      res.json({
        success: true,
        mode: force ? "refresh-all" : "backfill-missing",
        updatedRows,
        targetedRows: pendingRows.length,
        uniqueCompaniesLookedUp: Object.keys(lookupMap).length,
        sheetSummaries,
      });
    } catch (error: any) {
      console.error("Error populating company info:", error);
      res.status(error.code || 500).json({
        error: formatGeminiError(error, error?.message || "Failed to populate company info"),
      });
    }
  });

  // API Route to append a Scout Run Log entry to the "Log" sheet
  app.post("/api/log-scout", async (req, res) => {
    const { auth } = await getGoogleAuth();
    if (!auth) return res.status(503).json({ error: "Google Auth not configured" });

    const sheets = google.sheets({ version: "v4", auth });
    const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;
    if (!spreadsheetId) return res.status(400).json({ error: "GOOGLE_SPREADSHEET_ID not configured" });

    const { query, location, period, sort, depth, rawCount, filteredCount, analyzedCount, rejectedCount, reportedCount } = req.body || {};

    try {
      const resolved = await resolveSheetTitle(sheets, spreadsheetId, "Log", ["Logs", "Scout Log", "Scout Logs", "Run Log"]);
      let logSheetTitle = resolved.title;

      if (!logSheetTitle) {
        logSheetTitle = "Log";
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: {
            requests: [{ addSheet: { properties: { title: logSheetTitle } } }],
          },
        });
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${quoteSheetTitle(logSheetTitle)}!A1:K1`,
          valueInputOption: "USER_ENTERED",
          requestBody: {
            values: [["Timestamp", "Query", "Location", "Period", "Sort", "Depth", "Raw", "Filtered", "Analyzed", "Rejected", "Reported"]],
          },
        });
      }

      const quotedLogSheet = quoteSheetTitle(logSheetTitle);
      const headerResp = await sheets.spreadsheets.values
        .get({ spreadsheetId, range: `${quotedLogSheet}!1:1` })
        .catch(() => ({ data: { values: [] } }));
      const headerRow = (headerResp.data.values || [])[0] || [];

      const periodLabel = period === "qdr:d" ? "Today" : period === "qdr:w" ? "1 Week" : period === "qdr:m" ? "1 Month" : period || "";
      const timestampStr = new Date().toLocaleString("en-US", {
        timeZone: "America/New_York",
        dateStyle: "short",
        timeStyle: "short",
      }) + " ET";
      const summaryLine = `Period = ${periodLabel}; Sort = ${sort || ""}; Depth = ${depth || ""}; ${analyzedCount || 0} Jobs Analyzed; ${rejectedCount || 0} rejected; ${reportedCount || 0} reported`;

      let newRow: any[];
      let endColLetter = "K";

      if (headerRow.length > 0) {
        const logMap: Record<string, number | undefined> = {};
        headerRow.forEach((rawHeader, idx) => {
          const h = (rawHeader || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
          if (!h) return;
          if (h === "date" || h === "timestamp" || h === "time" || h === "lastrun" || h === "runat" || h === "rundate") logMap.timestamp = idx;
          else if (h === "query" || h === "search" || h === "keywords") logMap.query = idx;
          else if (h === "location") logMap.location = idx;
          else if (h === "period" || h === "timerange" || h === "range" || h === "timeframe") logMap.period = idx;
          else if (h === "sort" || h === "sortby") logMap.sort = idx;
          else if (h === "depth" || h === "searchdepth") logMap.depth = idx;
          else if (h === "raw" || h === "rawcount" || h === "listings" || h === "returned") logMap.rawCount = idx;
          else if (h === "filtered" || h === "filteredcount") logMap.filteredCount = idx;
          else if (h === "analyzed" || h === "analyzedcount" || h === "jobsanalyzed") logMap.analyzedCount = idx;
          else if (h === "rejected" || h === "rejectedcount") logMap.rejectedCount = idx;
          else if (h === "reported" || h === "reportedcount" || h === "synced" || h === "prospects" || h === "added") logMap.reportedCount = idx;
          else if (h === "summary" || h === "details" || h === "results" || h === "log" || h === "notes") logMap.summary = idx;
        });

        const mappedIndices = Object.values(logMap).filter((v): v is number => typeof v === "number");
        if (mappedIndices.length > 0) {
          const maxIdx = Math.max(...mappedIndices);
          newRow = new Array(maxIdx + 1).fill("");
          if (logMap.timestamp !== undefined) newRow[logMap.timestamp] = timestampStr;
          if (logMap.query !== undefined) newRow[logMap.query] = query || "";
          if (logMap.location !== undefined) newRow[logMap.location] = location || "";
          if (logMap.period !== undefined) newRow[logMap.period] = periodLabel;
          if (logMap.sort !== undefined) newRow[logMap.sort] = sort || "";
          if (logMap.depth !== undefined) newRow[logMap.depth] = depth || "";
          if (logMap.rawCount !== undefined) newRow[logMap.rawCount] = rawCount ?? 0;
          if (logMap.filteredCount !== undefined) newRow[logMap.filteredCount] = filteredCount ?? 0;
          if (logMap.analyzedCount !== undefined) newRow[logMap.analyzedCount] = analyzedCount ?? 0;
          if (logMap.rejectedCount !== undefined) newRow[logMap.rejectedCount] = rejectedCount ?? 0;
          if (logMap.reportedCount !== undefined) newRow[logMap.reportedCount] = reportedCount ?? 0;
          if (logMap.summary !== undefined) newRow[logMap.summary] = summaryLine;
          endColLetter = colIndexToLetter(maxIdx);
        } else {
          newRow = [
            timestampStr,
            query || "",
            location || "",
            periodLabel,
            sort || "",
            depth || "",
            rawCount || 0,
            filteredCount || 0,
            analyzedCount || 0,
            rejectedCount || 0,
            reportedCount || 0,
          ];
        }
      } else {
        newRow = [
          timestampStr,
          query || "",
          location || "",
          periodLabel,
          sort || "",
          depth || "",
          rawCount || 0,
          filteredCount || 0,
          analyzedCount || 0,
          rejectedCount || 0,
          reportedCount || 0,
        ];
      }

      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${quotedLogSheet}!A:${endColLetter}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [newRow] },
      });

      res.json({ success: true, sheet: logSheetTitle });
    } catch (err: any) {
      console.error("Error logging scout run to Log sheet:", err);
      res.json({ success: false, warning: err?.message || "Failed to append to Log sheet" });
    }
  });

  // Self-Improvement Review for Unreviewed Passed or Manual Applied Jobs
  app.post("/api/ledger/analyze-unreviewed", async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
    }

    const { auth } = await getGoogleAuth();
    if (!auth) return res.status(503).json({ error: "Google Auth not configured" });

    const sheets = google.sheets({ version: "v4", auth });
    const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;
    if (!spreadsheetId) return res.status(400).json({ error: "GOOGLE_SPREADSHEET_ID not configured" });

    const { mode = "passed", query, location, includeRemote, searchDepth, timeRange } = req.body || {};

    try {
      const prospectsResolved = await resolveSheetTitle(sheets, spreadsheetId, "Prospects", ["Sheet1"]);
      const prospectsSheetTitle = prospectsResolved.title || prospectsResolved.availableTitles[0] || "Prospects";
      const quotedProspectsSheet = quoteSheetTitle(prospectsSheetTitle);

      const response = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${quotedProspectsSheet}!A:Z`,
      });

      const rows = response.data.values || [];
      const colMap = buildLedgerColMap(rows[0] || []);

      const entries = rows
        .slice(1)
        .map((row, idx) => {
          const company = getCell(row, colMap.company);
          const role = getCell(row, colMap.role);
          const reviewedRaw = getCell(row, colMap.reviewed).trim().toUpperCase();
          return {
            rowNumber: idx + 2,
            timestamp: getCell(row, colMap.timestamp),
            company,
            role,
            score: parseInt(getCell(row, colMap.score)) || 0,
            compensation: getCell(row, colMap.compensation),
            jobType: getCell(row, colMap.jobType),
            status: getCell(row, colMap.status),
            reviewed: reviewedRaw === "TRUE" || reviewedRaw === "YES" || reviewedRaw === "1",
            fitType: getCell(row, colMap.fitType),
            link: getCell(row, colMap.link),
            summary: getCell(row, colMap.summary),
            reviewNotes: getCell(row, colMap.reviewNotes),
            missedReason: getCell(row, colMap.missedReason),
          };
        })
        .filter((item) => item.company || item.role);

      const candidates = entries.filter((item) => {
        if (item.reviewed) return false;
        const st = item.status.trim().toLowerCase();
        if (mode === "passed") {
          return st === "passed";
        }
        // mode === "applied" (manual jobs not caught by scout)
        const isManual =
          item.fitType.toLowerCase().includes("manual") ||
          Boolean(item.missedReason) ||
          (Boolean(item.link) && !item.link.includes("google.com/search"));
        return st === "applied" && isManual;
      });

      if (candidates.length === 0) {
        return res.json({
          reviewedCount: 0,
          mode,
          results: [],
          aggregateRecommendation: "",
          message:
            mode === "passed"
              ? "All Passed jobs already have Reviewed = TRUE."
              : "All manually ingested Applied jobs already have Reviewed = TRUE.",
        });
      }

      // Softly try to scrape direct links for richer context (ignore errors if blocked)
      const enriched = await Promise.all(
        candidates.map(async (item) => {
          let scrapedSnippet = "";
          if (item.link && item.link.startsWith("http") && !item.link.includes("google.com/search")) {
            try {
              const resp = await fetch(item.link, {
                headers: {
                  "User-Agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                },
                signal: AbortSignal.timeout(6000),
              });
              if (resp.ok) {
                const html = await resp.text();
                const $ = cheerio.load(html);
                $("script, style, nav, footer, header").remove();
                scrapedSnippet = $("body").text().replace(/\s+/g, " ").trim().slice(0, 2500);
              }
            } catch {
              // Fallback to ledger summary/missedReason silently
            }
          }
          return { ...item, scrapedSnippet };
        })
      );

      const promptContext =
        mode === "passed"
          ? `These jobs were caught and scored high by Scout, yet Michael marked them as "Passed".
IMPORTANT: Check "User Review Notes" for each job first—Michael may have already written why he passed on the job in the Review Notes column of the spreadsheet. When User Review Notes are present, treat Michael's note as the authoritative ground-truth reason he passed, and base your root-cause analysis and concrete search/filter/scoring prompt recommendations directly on his note plus the posting details. When User Review Notes are empty, infer the likely pass reason from the posting (e.g., wrong industry/domain, out-of-state base location, scope mismatch, etc.).
Recommend concrete adjustments to the search query, filters, or scoring prompt so future runs avoid false positives—OR state clearly if no change is needed.`
          : `These jobs were manually applied to by Michael because Scout missed them.
Check "User Review Notes" and "Existing Missed Reason" if present, and analyze why the current search configuration missed each posting (e.g., query terms, location/remote settings, time window, depth, or dynamic ATS page). Recommend concrete adjustments to the search query, filters, or scoring prompt so similar roles ARE caught automatically.`;

      const aiResp = await generateWithRetry(
        {
          model: "gemini-3.5-flash-lite",
        contents: `You are performing a self-improvement review on Michael's CareerScout pipeline. Do NOT rewrite code—produce clear, actionable recommendations that Michael can copy and paste.

MODE: ${mode === "passed" ? "Passed Jobs Review" : "Manual Applied Jobs Review"}
${promptContext}

CURRENT SEARCH & PROMPT CONFIG:
- Query: "${query || '(Director OR VP OR Chief OR Principal OR "Head of") (Architect OR Architecture OR AI)'}"
- Location: "${location || "Georgia, United States"}"
- Include US Remote: ${includeRemote !== false ? "Yes" : "No"}
- Time Range: ${timeRange || "qdr:w"}
- Depth: ${searchDepth || 20}
- Excluded keywords: "construction", via "hirevector"
- Target tracks: "Director" (Enterprise AI Platform, Architecture, Cybersecurity Strategy & Transformation, PE Advisory) and "IC" (Principal/Staff+ AI & Technical Architecture)

JOBS TO REVIEW:
${enriched
  .map(
    (j, i) => `
#${i + 1} (Row ${j.rowNumber}):
Company: ${j.company}
Role: ${j.role}
Score: ${j.score}
Job Type: ${j.jobType || "Unspecified"}
Status: ${j.status}
Resume: ${j.fitType}
Link: ${j.link}
Logged Summary: ${j.summary}
User Review Notes (why passed / user context): ${j.reviewNotes || "None"}
Existing Missed Reason: ${j.missedReason || "None"}
Scraped Posting Snippet: ${j.scrapedSnippet || "Unavailable (use title/company/summary/user notes)"}
`
  )
  .join("\n")}

Return a JSON object with:
1. "items": array with one item per job (matching exact rowNumber), each containing:
   - "rowNumber": number
   - "reviewNote": concise 1-3 sentence AI analysis & rule/adjustment note (do not repeat raw boilerplate; incorporate Michael's user note if provided).
   - "recommendation": concise action item (or "No prompt change needed").
2. "aggregateRecommendation": a single well-structured, copy-pasteable recommendation block summarizing what (if anything) to adjust in the search query, filters, or analysis prompt based on these postings and Michael's notes.`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rowNumber: { type: Type.NUMBER },
                    reviewNote: { type: Type.STRING },
                    recommendation: { type: Type.STRING },
                  },
                  required: ["rowNumber", "reviewNote", "recommendation"],
                },
              },
              aggregateRecommendation: { type: Type.STRING },
            },
            required: ["items", "aggregateRecommendation"],
          },
        },
      });

      const parsed = safeParseJson<{ items: any[]; aggregateRecommendation: string }>(
        aiResp.text || "{}",
        { items: [], aggregateRecommendation: "" }
      );

      // Update Reviewed = TRUE and Review Notes in Google Sheets, preserving any user-entered note
      const reviewedColLetter = colMap.reviewed !== undefined ? colIndexToLetter(colMap.reviewed) : null;
      const notesColLetter = colMap.reviewNotes !== undefined ? colIndexToLetter(colMap.reviewNotes) : null;

      const batchData: Array<{ range: string; values: any[][] }> = [];
      const resultRows = enriched.map((cand) => {
        const match = parsed.items.find((it) => it.rowNumber === cand.rowNumber);
        const existingUserNote = (cand.reviewNotes || "").trim();
        const aiNote = match?.reviewNote || "Reviewed — see aggregate recommendation.";
        const rec = match?.recommendation || "No change specified.";

        const combinedSheetNote = existingUserNote
          ? existingUserNote.includes(aiNote)
            ? existingUserNote
            : `Passed Reason: ${existingUserNote}\nAI Review: ${aiNote}`
          : aiNote;

        if (reviewedColLetter) {
          batchData.push({
            range: `${quotedProspectsSheet}!${reviewedColLetter}${cand.rowNumber}`,
            values: [[true]],
          });
        }
        if (notesColLetter) {
          batchData.push({
            range: `${quotedProspectsSheet}!${notesColLetter}${cand.rowNumber}`,
            values: [[combinedSheetNote]],
          });
        }

        return {
          rowNumber: cand.rowNumber,
          company: cand.company,
          role: cand.role,
          status: cand.status,
          score: cand.score,
          userNote: existingUserNote,
          reviewNote: aiNote,
          recommendation: rec,
        };
      });

      if (batchData.length > 0) {
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: "USER_ENTERED",
            data: batchData,
          },
        });
      }

      res.json({
        reviewedCount: resultRows.length,
        mode,
        results: resultRows,
        aggregateRecommendation: parsed.aggregateRecommendation,
      });
    } catch (error: any) {
      console.error("Analyze unreviewed error:", error);
      res.status(500).json({ error: formatGeminiError(error, "Failed to analyze unreviewed ledger entries") });
    }
  });

  // Helper to strip em dashes, en dashes, and double-hyphens cleanly
  const sanitizeCoverLetterText = (text: string): string => {
    return (text || "")
      .replace(/(\d)\s*[–—]\s*(\d)/g, "$1-$2")
      .replace(/\s*[—–]\s*/g, ", ")
      .replace(/\s*--\s*/g, ", ")
      .replace(/[—–]/g, ", ")
      .replace(/,\s*,+/g, ",")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  };

  // Generate 1-page, human-readable, bullet-prioritized Cover Letter via Gemini
  app.post("/api/generate-cover-letter", async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
    }

    const { company, role, location, description, summary, link, fitType, resumes } = req.body || {};
    if (!company && !role) {
      return res.status(400).json({ error: "Company and role are required to generate a cover letter" });
    }

    // Select resume track matching chosen submission track (Director vs IC)
    const normalizedFit = String(fitType || "").toLowerCase();
    const useIc = /\bic\b|principal|staff|20261103/i.test(normalizedFit);
    const trackUsed: "Director" | "IC" = useIc ? "IC" : "Director";
    const selectedResume = useIc
      ? resumes?.ic?.text
        ? resumes.ic
        : DEFAULT_RESUMES.ic
      : resumes?.director?.text
        ? resumes.director
        : DEFAULT_RESUMES.director;

    // Enrich with scraped posting text if description is minimal and link is a direct URL
    let enrichedDescription = (description || "").trim();
    if (enrichedDescription.length < 250 && link && typeof link === "string" && link.startsWith("http") && !link.includes("google.com/search")) {
      try {
        const resp = await fetch(link, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          },
          signal: AbortSignal.timeout(3500),
        });
        if (resp.ok) {
          const html = await resp.text();
          const $ = cheerio.load(html);
          $("script, style, nav, footer, header").remove();
          const scraped = $("body").text().replace(/\s+/g, " ").trim();
          if (scraped.length > enrichedDescription.length) {
            enrichedDescription = scraped.slice(0, 5000);
          }
        }
      } catch {
        // Fallback silently to summary/description
      }
    }

    const todayFormatted = new Date().toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });

    try {
      const response = await generateWithRetry(
        {
          model: "gemini-3.5-flash-lite",
        contents: `Write a tailored cover letter for Michael Paul Ponder applying to the role below, grounded strictly in the selected resume.

HARD REQUIREMENTS (ALL MANDATORY):
1. ONE PAGE MAXIMUM: Keep the entire letter concise (target 240 to 310 words total, including greeting and signature) so it fits effortlessly on a single US Letter page.
2. NO EM DASHES OR EN DASHES: NEVER use "—", "–", or "--" anywhere in your output. Use commas, parentheses, colons, or periods instead.
3. PRIORITIZE BULLETS: Use this clean structure:
   - Date (${todayFormatted}) and greeting ("Dear Hiring Team," or "Dear ${company} Hiring Team,")
   - Brief 2-sentence opening paragraph stating interest in the ${role} role at ${company} and high-level fit.
   - Short lead-in sentence followed by 3 or 4 crisp bullet points (start each bullet with "• ") highlighting specific, relevant outcomes from the chosen resume.
   - Brief 2-sentence closing paragraph expressing enthusiasm to discuss how Michael can help, followed by:
     Sincerely,
     Michael Paul Ponder
4. HUMAN READABLE & NOT OVERLY TECHNICAL: Use clear, confident, natural executive/professional language tailored to business and leadership decision-makers. Emphasize business outcomes, team/architecture leadership, delivery, and measurable impact rather than dense acronym soup or low-level technical jargon.
5. GROUNDED IN SELECTED RESUME (${trackUsed} Track): Only cite experience, roles, and accomplishments present in the selected resume below. Do not invent facts or companies.

TARGET JOB:
- Company: ${company || "Target Company"}
- Role: ${role || "Target Role"}
- Location: ${location || "Unspecified"}
- Fit Summary: ${summary || "None"}
- Job Description / Context:
${(enrichedDescription || summary || "No additional description provided.").slice(0, 5000)}

SELECTED RESUME (${trackUsed} — ${selectedResume.name}):
${selectedResume.text.slice(0, 8000)}

Return ONLY the plain-text cover letter ready for review and submission (no markdown fences, no commentary).`,
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
        },
      });

      const rawLetter = response.text || "";
      const coverLetterText = sanitizeCoverLetterText(rawLetter);
      const wordCount = coverLetterText.split(/\s+/).filter(Boolean).length;

      res.json({
        coverLetterText,
        trackUsed,
        resumeName: selectedResume.name,
        company: company || "",
        role: role || "",
        wordCount,
      });
    } catch (error: any) {
      console.error("Cover letter generation error:", error);
      res.status(500).json({ error: formatGeminiError(error, "Failed to generate cover letter") });
    }
  });

  // Download Cover Letter as a strictly single-page US Letter PDF
  app.post("/api/cover-letter/pdf", async (req, res) => {
    const { company, role, coverLetterText } = req.body || {};
    if (!coverLetterText || typeof coverLetterText !== "string") {
      return res.status(400).json({ error: "Cover letter text is required" });
    }

    try {
      const cleanText = sanitizeCoverLetterText(coverLetterText);
      const safeFileSlug = `${company || "Company"}_${role || "Cover_Letter"}`
        .replace(/[^a-zA-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60);
      const filename = `Cover_Letter_${safeFileSlug}.pdf`;

      const doc = new PDFDocument({
        size: "LETTER",
        margins: { top: 48, bottom: 48, left: 56, right: 56 },
        autoFirstPage: true,
      });

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      doc.pipe(res);

      const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const lines = cleanText.split(/\r?\n/);

      // Auto-fit font size so the entire cover letter strictly stays on 1 page
      const maxBodyHeight = doc.page.height - doc.page.margins.top - doc.page.margins.bottom - 58;
      let chosenFontSize = 10.5;
      let chosenLineGap = 3;

      for (const candidate of [
        { size: 10.5, gap: 3, paraSpace: 8 },
        { size: 10, gap: 2.5, paraSpace: 6 },
        { size: 9.5, gap: 2, paraSpace: 5 },
        { size: 9, gap: 1.5, paraSpace: 4 },
      ]) {
        let totalH = 0;
        doc.font("Helvetica").fontSize(candidate.size);
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) {
            totalH += candidate.paraSpace;
            continue;
          }
          const isBullet = /^([•\-*])\s+/.test(line);
          const textToMeasure = isBullet ? line.replace(/^([•\-*])\s+/, "") : line;
          const widthToUse = isBullet ? contentWidth - 18 : contentWidth;
          totalH += doc.heightOfString(textToMeasure, { width: widthToUse, lineGap: candidate.gap }) + 2;
        }
        chosenFontSize = candidate.size;
        chosenLineGap = candidate.gap;
        if (totalH <= maxBodyHeight) break;
      }

      // Header
      doc.font("Helvetica-Bold").fontSize(15).fillColor("#0f172a").text("Michael Paul Ponder", { align: "left" });
      if (role || company) {
        doc
          .font("Helvetica")
          .fontSize(9)
          .fillColor("#475569")
          .text([role, company].filter(Boolean).join(" | "));
      }
      doc.moveDown(0.4);
      doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.width - doc.page.margins.right, doc.y).strokeColor("#cbd5e1").lineWidth(0.75).stroke();
      doc.moveDown(0.75);

      // Body (strictly single-page rendering)
      doc.font("Helvetica").fontSize(chosenFontSize).fillColor("#1e293b");
      const maxBottomY = doc.page.height - doc.page.margins.bottom;

      for (const rawLine of lines) {
        if (doc.y >= maxBottomY - chosenFontSize) break;
        const line = rawLine.trim();
        if (!line) {
          doc.moveDown(0.45);
          continue;
        }

        const bulletMatch = line.match(/^([•\-*])\s+(.*)$/);
        if (bulletMatch) {
          const bulletBody = bulletMatch[2];
          const startY = doc.y;
          doc.text("•", doc.page.margins.left + 6, startY, { lineBreak: false });
          doc.text(bulletBody, doc.page.margins.left + 20, startY, {
            width: contentWidth - 20,
            lineGap: chosenLineGap,
          });
          doc.x = doc.page.margins.left;
          doc.moveDown(0.2);
        } else {
          doc.text(line, doc.page.margins.left, doc.y, {
            width: contentWidth,
            lineGap: chosenLineGap,
          });
          doc.moveDown(0.15);
        }
      }

      doc.end();
    } catch (error) {
      console.error("Cover letter PDF error:", error);
      res.status(500).json({ error: "Failed to generate cover letter PDF" });
    }
  });

  // Save Cover Letter as a formatted Google Doc in user's Google Drive
  app.post("/api/cover-letter/save-drive", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Google Drive sign-in required", needsReauth: true });
    }
    const accessToken = authHeader.slice(7).trim();
    const { company, role, coverLetterText } = req.body || {};

    if (!coverLetterText || typeof coverLetterText !== "string") {
      return res.status(400).json({ error: "Cover letter text is required" });
    }

    try {
      const cleanText = sanitizeCoverLetterText(coverLetterText);
      const escapeHtml = (s: string) =>
        s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

      // Convert plain text with bullet lines into clean HTML for Google Docs import
      const htmlParts: string[] = [];
      let inList = false;
      for (const rawLine of cleanText.split(/\r?\n/)) {
        const line = rawLine.trim();
        const bulletMatch = line.match(/^([•\-*])\s+(.*)$/);
        if (bulletMatch) {
          if (!inList) {
            htmlParts.push('<ul style="margin: 8px 0 12px 20px; padding-left: 16px;">');
            inList = true;
          }
          htmlParts.push(`<li style="margin-bottom: 6px; line-height: 1.45;">${escapeHtml(bulletMatch[2])}</li>`);
        } else {
          if (inList) {
            htmlParts.push("</ul>");
            inList = false;
          }
          if (line) {
            htmlParts.push(`<p style="margin: 0 0 10px 0; line-height: 1.45;">${escapeHtml(line)}</p>`);
          }
        }
      }
      if (inList) htmlParts.push("</ul>");

      const htmlDoc = `<!DOCTYPE html><html><body style="font-family: Arial, sans-serif; font-size: 11pt; color: #1e293b;">${htmlParts.join("")}</body></html>`;

      // Optionally find/create an app-owned "Cover Letters" folder using drive.file
      let parentFolderId: string | null = null;
      try {
        const folderQuery = encodeURIComponent(
          "name = 'Cover Letters' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
        );
        const searchResp = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${folderQuery}&fields=files(id,name)`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (searchResp.status === 401 || searchResp.status === 403) {
          const errText = await searchResp.text();
          return res.status(searchResp.status).json({
            error: "Google Drive write permission is required. Please sign in to Google Drive again to grant save access.",
            details: errText.slice(0, 200),
            needsReauth: true,
          });
        }
        if (searchResp.ok) {
          const searchData = safeParseJson<any>(await searchResp.text(), {});
          if (searchData.files?.[0]?.id) {
            parentFolderId = searchData.files[0].id;
          } else {
            const createFolderResp = await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                name: "Cover Letters",
                mimeType: "application/vnd.google-apps.folder",
              }),
            });
            if (createFolderResp.ok) {
              const createdFolder = safeParseJson<any>(await createFolderResp.text(), {});
              parentFolderId = createdFolder.id || null;
            }
          }
        }
      } catch {
        // Fallback silently to Drive root if folder lookup/creation fails
      }

      const docTitle = `Cover Letter - ${company || "Company"} - ${role || "Role"}`;
      const metadata: Record<string, any> = {
        name: docTitle,
        mimeType: "application/vnd.google-apps.document",
      };
      if (parentFolderId) {
        metadata.parents = [parentFolderId];
      }

      const boundary = `careerscout_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const multipartBody = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(metadata),
        `--${boundary}`,
        "Content-Type: text/html; charset=UTF-8",
        "",
        htmlDoc,
        `--${boundary}--`,
      ].join("\r\n");

      const uploadResp = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        }
      );

      const uploadRaw = await uploadResp.text();
      if (!uploadResp.ok) {
        const needsReauth = uploadResp.status === 401 || uploadResp.status === 403;
        return res.status(uploadResp.status).json({
          error: needsReauth
            ? "Google Drive save permission is missing or expired. Please reconnect Google Drive."
            : `Failed to save cover letter to Google Drive (${uploadResp.status}): ${uploadRaw.slice(0, 200)}`,
          needsReauth,
        });
      }

      const created = safeParseJson<any>(uploadRaw, {});
      res.json({
        id: created.id,
        name: created.name || docTitle,
        webViewLink: created.webViewLink || (created.id ? `https://docs.google.com/document/d/${created.id}/edit` : ""),
        folderName: parentFolderId ? "Cover Letters" : "My Drive",
      });
    } catch (error: any) {
      console.error("Save cover letter to Drive error:", error);
      res.status(500).json({ error: error?.message || "Failed to save cover letter to Google Drive" });
    }
  });

  // Ensure unmatched /api/* routes and API errors always return JSON, never index.html
  app.use("/api", (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith("/api")) {
      console.error("Unhandled API error:", err);
      return res.status(err?.status || 500).json({ error: err?.message || "Internal server error" });
    }
    return next(err);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
