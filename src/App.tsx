import * as React from "react";
import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Search, Briefcase, MapPin, Building2, ExternalLink, Loader2, AlertCircle, ChevronRight, Filter, Target, Sparkles, Database, FileText, Share2, Download, RefreshCw, LogOut, CheckCircle2, FolderOpen, Globe, Copy, Check, ClipboardCheck, ArrowLeft, Clock, Pencil, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { User } from "firebase/auth";
import { initAuth, googleSignIn, getAccessToken, logout } from "./lib/firebaseAuth";

interface ResumeDoc {
  id?: string;
  name: string;
  modifiedTime?: string;
  text: string;
}

interface ResumeContext {
  director: ResumeDoc;
  ic: ResumeDoc;
  syncedFromDrive: boolean;
  folderName?: string;
  files?: Array<{ id: string; name: string; modifiedTime?: string; charCount: number }>;
}

const DEFAULT_RESUMES: ResumeContext = {
  director: {
    name: "Director — Default Profile",
    text: "M. Paul Ponder | Director / Executive Technology, Architecture & AI Leadership. Strategic technology leader with 20+ years experience. Director of Engineering & Architecture at PlayOn. Built and managed architecture and engineering teams, advanced enterprise AI strategy and agentic AI platforms, led M&A integration, cybersecurity strategy, and multimillion-dollar platform modernizations. Principal Architect at HealthEquity leading SAFe transformation.",
  },
  ic: {
    name: "IC — Default Profile",
    text: "M. Paul Ponder | Principal Architect / Individual Contributor. Deep technical expert in scalable, secure enterprise systems, AI Platforms, Agentic AI, and LLM strategy. 20+ years experience including 16 years as Principal Application Architect at ADP and 7 years as Principal Architect at HealthEquity. Specialist in ArchiMate, UML, BPM, complex domain modeling, Zero Trust, and monolith decomposition.",
  },
  syncedFromDrive: false,
};

type ThinkingLevelOption = "LOW" | "MEDIUM" | "HIGH" | "XHIGH";

const THINKING_LEVEL_OPTIONS: { value: ThinkingLevelOption; label: string }[] = [
  { value: "LOW", label: "Low (Fast)" },
  { value: "MEDIUM", label: "Medium" },
  { value: "HIGH", label: "High (Deep)" },
  { value: "XHIGH", label: "XHigh (Max)" },
];

interface Job {
  title: string;
  company_name: string;
  location: string;
  description: string;
  via: string;
  thumbnail?: string;
  job_id: string;
  detected_extensions?: {
    posted_at?: string;
    schedule_type?: string;
    work_from_home?: boolean;
  };
  analysis?: {
    score: number;
    summary: string;
    fitType: string;
    jobType?: string;
    compensation?: string;
    companyAddress?: string;
    companyWebsite?: string;
    thinkingLevel?: ThinkingLevelOption;
    failed?: boolean;
    error?: string;
  };
  isSynced?: boolean;
}

interface LedgerEntry {
  rowNumber?: number;
  sourceSheet?: string;
  timestamp: string;
  company: string;
  role: string;
  score: number;
  compensation?: string;
  jobType?: string;
  summary: string;
  fitType: string;
  link: string;
  status: string;
  reviewed?: boolean;
  reviewNotes?: string;
  missedReason: string;
  companyAddress?: string;
  companyWebsite?: string;
  hash: string;
}

interface ReviewReport {
  mode: "passed" | "applied";
  reviewedCount: number;
  message?: string;
  aggregateRecommendation: string;
  results: Array<{
    rowNumber?: number;
    company: string;
    role: string;
    status: string;
    score: number;
    userNote?: string;
    reviewNote: string;
    recommendation: string;
  }>;
}

interface CoverLetterDraft {
  jobKey: string;
  company: string;
  role: string;
  location?: string;
  description?: string;
  summary?: string;
  link?: string;
  trackUsed: "Director" | "IC";
  resumeName: string;
  coverLetterText: string;
  wordCount: number;
}

export default function App() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [reanalyzingJobId, setReanalyzingJobId] = useState<string | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [ingestSuccess, setIngestSuccess] = useState<string | null>(null);
  const [syncedLinks, setSyncedLinks] = useState<Set<string>>(new Set());
  const [initialSyncedLinks, setInitialSyncedLinks] = useState<Set<string>>(new Set());
  const [syncedKeys, setSyncedKeys] = useState<Set<string>>(new Set());
  const [initialSyncedKeys, setInitialSyncedKeys] = useState<Set<string>>(new Set());
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [view, setView] = useState<'scout' | 'ledger' | 'cover-letter'>('scout');
  const [previousView, setPreviousView] = useState<'scout' | 'ledger'>('scout');
  const [ledgerFilter, setLedgerFilter] = useState<'All' | 'Needs Review' | 'Applied' | 'Passed' | 'Rejected'>('All');
  const [loadingNeedsReview, setLoadingNeedsReview] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [query, setQuery] = useState('(Director OR VP OR Chief OR Principal OR "Head of") (Architect OR Architecture OR AI)');
  const [location, setLocation] = useState("Georgia, United States");
  const [includeRemote, setIncludeRemote] = useState(true);
  const [ingestUrl, setIngestUrl] = useState("");
  const [ingesting, setIngesting] = useState(false);
  const [searchDepth, setSearchDepth] = useState(20);
  const [timeRange, setTimeRange] = useState("qdr:w"); // Default to week
  const [sortByDate, setSortByDate] = useState(true); // Default to sort by date
  const [batchThinkingLevel, setBatchThinkingLevel] = useState<ThinkingLevelOption>("LOW");
  const [cardThinkingLevels, setCardThinkingLevels] = useState<Record<string, ThinkingLevelOption>>({});
  const [needsDriveAuth, setNeedsDriveAuth] = useState(true);
  const [driveNeedsConsent, setDriveNeedsConsent] = useState(false);
  const [driveUser, setDriveUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [syncingResumes, setSyncingResumes] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [driveCandidateFolders, setDriveCandidateFolders] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedDriveFolderId, setSelectedDriveFolderId] = useState<string | null>(null);
  const [resumeContext, setResumeContext] = useState<ResumeContext>(DEFAULT_RESUMES);
  const [analyzingPassed, setAnalyzingPassed] = useState(false);
  const [analyzingApplied, setAnalyzingApplied] = useState(false);
  const [populatingCompanyInfo, setPopulatingCompanyInfo] = useState<"missing" | "all" | null>(null);
  const [companyInfoNotice, setCompanyInfoNotice] = useState<string | null>(null);
  const [editingCompanyRowKey, setEditingCompanyRowKey] = useState<string | null>(null);
  const [editingCompanyName, setEditingCompanyName] = useState("");
  const [updatingCompanyRowKey, setUpdatingCompanyRowKey] = useState<string | null>(null);
  const [pendingManualIngest, setPendingManualIngest] = useState<{
    url: string;
    extracted: {
      title: string;
      company: string;
      location?: string;
      description: string;
      jobType: string;
      missedReason: string;
      promptRecommendation: string;
      score: number;
      fitType: string;
      compensation: string;
      companyAddress: string;
      companyWebsite: string;
    };
    missingCompany: boolean;
    missingCompensation: boolean;
    titleInput: string;
    companyInput: string;
    compensationInput: string;
  } | null>(null);
  const [submittingManualIngest, setSubmittingManualIngest] = useState(false);
  const [manualReviewReport, setManualReviewReport] = useState<ReviewReport | null>(null);
  const [passedReviewReport, setPassedReviewReport] = useState<ReviewReport | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [scoutStats, setScoutStats] = useState<{ rawCount: number; afterServerFilter: number; afterDedup: number } | null>(null);
  const [lastScoutRun, setLastScoutRun] = useState<{
    timestamp: string;
    query: string;
    location: string;
    period: string;
    sort: string;
    depth: number;
    analyzedCount: number;
    rejectedCount: number;
    reportedCount: number;
  } | null>(null);
  const [coverLetterDraft, setCoverLetterDraft] = useState<CoverLetterDraft | null>(null);
  const [generatingCoverLetterKey, setGeneratingCoverLetterKey] = useState<string | null>(null);
  const [pendingCoverLetterJob, setPendingCoverLetterJob] = useState<{
    jobKey: string;
    company: string;
    role: string;
    location?: string;
    description?: string;
    summary?: string;
    link?: string;
    fitType?: string;
    trackLabel: "Director" | "IC";
  } | null>(null);
  const [coverLetterElapsedSec, setCoverLetterElapsedSec] = useState(0);
  const [downloadingCoverLetterPdf, setDownloadingCoverLetterPdf] = useState(false);
  const [savingCoverLetterDrive, setSavingCoverLetterDrive] = useState(false);
  const [coverLetterSuccess, setCoverLetterSuccess] = useState<{ message: string; driveLink?: string; folderName?: string } | null>(null);
  const [coverLetterError, setCoverLetterError] = useState<string | null>(null);
  const [coverLetterNeedsReauth, setCoverLetterNeedsReauth] = useState(false);
  const coverLetterAbortRef = useRef<AbortController | null>(null);
  const hasFetched = useRef(false);

  const normalizeJobKey = (title: string, company: string, link?: string) => {
    // If it's a specific link (like LinkedIn), normalize it
    if (link && !link.includes("google.com/search")) {
      try {
        const url = new URL(link);
        return url.origin + url.pathname.replace(/\/$/, "").toLowerCase();
      } catch (e) {
        return link.trim().toLowerCase().replace(/\/$/, "");
      }
    }
    // Deep normalization for Company + Role to catch "Google" vs "Google, Inc."
    const cleanTitle = title.toLowerCase().replace(/[^a-z0-9]/g, "");
    const cleanCompany = company.toLowerCase().replace(/[^a-z0-9]/g, "");
    return `${cleanCompany}_${cleanTitle}`;
  };

  const fetchJson = async (url: string, init?: RequestInit, retries = 5): Promise<{ ok: boolean; status: number; data: any }> => {
    const method = (init?.method || "GET").toUpperCase();
    const requestUrl =
      method === "GET" && retries < 5
        ? `${url}${url.includes("?") ? "&" : "?"}_ts=${Date.now()}`
        : url;

    const headers = new Headers(init?.headers || {});
    if (!headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }

    const resp = await fetch(requestUrl, {
      ...init,
      headers,
      cache: "no-store",
    });
    const rawText = await resp.text();
    try {
      const data = rawText ? JSON.parse(rawText) : {};
      return { ok: resp.ok, status: resp.status, data };
    } catch {
      const isHtmlFallback = /^\s*<(?:!doctype|html)\b/i.test(rawText);
      const isWarmupPage = /<title>\s*Starting Server/i.test(rawText);
      const isTransientStatus = resp.status === 502 || resp.status === 503 || resp.status === 504;
      if ((isWarmupPage || isTransientStatus || isHtmlFallback) && retries > 0) {
        const delayMs = isWarmupPage ? 2000 : 1200;
        await new Promise(r => setTimeout(r, delayMs));
        return fetchJson(url, init, retries - 1);
      }
      if (isHtmlFallback) {
        const titleMatch = rawText.match(/<title>([^<]+)<\/title>/i);
        const pageLabel = titleMatch?.[1]?.trim();
        if (isWarmupPage) {
          throw new Error(`The app server is still starting up. Please wait a few seconds and try again.`);
        }
        throw new Error(
          `The server returned an HTML page${pageLabel ? ` ("${pageLabel}")` : ""} instead of JSON (${resp.status}) for ${url}. Please refresh and try again.`
        );
      }
      throw new Error(`Unexpected non-JSON response (${resp.status}) from ${url}: ${rawText.slice(0, 120)}`);
    }
  };

  const syncDriveResumes = async (tokenOverride?: string, folderIdOverride?: string | null) => {
    const token = tokenOverride || (await getAccessToken());
    if (!token) {
      setNeedsDriveAuth(true);
      return;
    }

    const activeFolderId = folderIdOverride !== undefined ? folderIdOverride : selectedDriveFolderId;
    const endpoint = activeFolderId
      ? `/api/resumes?folderId=${encodeURIComponent(activeFolderId)}`
      : "/api/resumes";

    setSyncingResumes(true);
    setDriveError(null);
    try {
      const { ok, status, data } = await fetchJson(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!ok) {
        if (status === 401 || data?.needsReauth) {
          setNeedsDriveAuth(true);
          setDriveNeedsConsent(true);
        }
        if (Array.isArray(data?.candidateFolders) && data.candidateFolders.length > 0) {
          setDriveCandidateFolders(data.candidateFolders);
        } else {
          setDriveCandidateFolders([]);
        }
        setDriveError(data?.error || "Failed to load resumes from Google Drive");
        return;
      }

      setDriveNeedsConsent(false);
      setDriveCandidateFolders([]);
      if (data.folderId) {
        setSelectedDriveFolderId(data.folderId);
      }
      setResumeContext({
        director: data.director || DEFAULT_RESUMES.director,
        ic: data.ic || DEFAULT_RESUMES.ic,
        syncedFromDrive: Boolean(data.director || data.ic),
        folderName: data.folderName,
        files: data.files || [],
      });
    } catch (err) {
      console.error("Drive resume sync error:", err);
      setDriveError(err instanceof Error ? err.message : "Failed to sync Drive resumes");
    } finally {
      setSyncingResumes(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (isSigningIn) return;
    setIsSigningIn(true);
    setDriveError(null);
    setDriveCandidateFolders([]);
    try {
      const result = await googleSignIn(true);
      if (result) {
        setDriveUser(result.user);
        setNeedsDriveAuth(false);
        await syncDriveResumes(result.accessToken);
      }
    } catch (err) {
      console.error("Google Drive sign-in failed:", err);
      setDriveError(err instanceof Error ? err.message : "Google Sign-In failed");
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleGoogleLogout = async () => {
    await logout();
    setDriveUser(null);
    setNeedsDriveAuth(true);
    setSelectedDriveFolderId(null);
    setDriveCandidateFolders([]);
    setResumeContext(DEFAULT_RESUMES);
    setDriveError(null);
  };

  const batchAnalyzeJobs = async (
    batch: Job[],
    thinkingLevel: ThinkingLevelOption = batchThinkingLevel
  ): Promise<{ job_id: string; analysis: Job['analysis'] }[]> => {
    try {
      const { ok, data } = await fetchJson("/api/analyze-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          batch,
          thinkingLevel,
          resumes: {
            director: resumeContext.director,
            ic: resumeContext.ic,
          },
        }),
      });

      if (!ok) {
        throw new Error(data?.error || "Server analysis failed");
      }

      if (!Array.isArray(data)) {
        throw new Error("Unexpected response format from analysis server");
      }

      return data;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Server analysis failed";
      console.error("Batch analysis error:", err);
      return batch.map(j => ({
        job_id: j.job_id,
        analysis: {
          score: 0,
          summary: errMsg,
          fitType: "N/A",
          failed: true,
          error: errMsg,
        },
      }));
    }
  };

  const analyzeJobList = async (
    targetJobs: Job[],
    thinkingLevel: ThinkingLevelOption = batchThinkingLevel
  ) => {
    const BATCH_SIZE = thinkingLevel === "XHIGH" ? 1 : thinkingLevel === "HIGH" ? 2 : 3;
    let succeededCount = 0;
    let failedCount = 0;
    let rejectedCount = 0;
    let reportedCount = 0;
    let lastErrorMsg: string | null = null;

    for (let i = 0; i < targetJobs.length; i += BATCH_SIZE) {
      const batch = targetJobs.slice(i, i + BATCH_SIZE);
      const batchResults = await batchAnalyzeJobs(batch, thinkingLevel);

      for (const job of batch) {
        const res = batchResults.find(r => r.job_id === job.job_id);
        const analysis = res?.analysis || {
          score: 0,
          summary: "Analysis did not return a result for this listing. Click Reanalyze to retry.",
          fitType: "N/A",
          failed: true,
          error: "Missing analysis result",
        };

        setJobs(prev => prev.map(j => (j.job_id === job.job_id ? { ...j, analysis } : j)));

        if (analysis.failed) {
          failedCount++;
          lastErrorMsg = analysis.error || analysis.summary || "Job analysis failed.";
        } else {
          succeededCount++;
          if (analysis.score <= 60) {
            rejectedCount++;
          } else {
            reportedCount++;
          }
          await syncToLedger({ ...job, analysis });
        }
      }
    }

    if (failedCount > 0) {
      setAnalysisError(
        `${failedCount} job${failedCount === 1 ? "" : "s"} could not be analyzed (${lastErrorMsg || "temporary AI error"}). Failed jobs were NOT logged to your Google Sheet—click "Retry Failed" or "Reanalyze Jobs" to try again.`
      );
    } else {
      setAnalysisError(null);
    }

    return { succeededCount, failedCount, rejectedCount, reportedCount };
  };

  const handleReanalyzeJobs = async (onlyFailed = false) => {
    if (loading || analyzing || jobs.length === 0) return;

    const targets = onlyFailed
      ? jobs.filter(j => !j.analysis || j.analysis.failed)
      : jobs;

    if (targets.length === 0) return;

    if (view !== "scout") {
      setView("scout");
    }

    setAnalyzing(true);
    setAnalysisError(null);
    setLedgerError(null);

    const targetIds = new Set(targets.map(j => j.job_id));
    setJobs(prev =>
      prev.map(j => (targetIds.has(j.job_id) ? { ...j, analysis: undefined } : j))
    );

    try {
      const { succeededCount, rejectedCount, reportedCount } = await analyzeJobList(
        targets,
        batchThinkingLevel
      );

      setLastScoutRun(prev =>
        prev
          ? {
              ...prev,
              timestamp: new Date().toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" }) + " Eastern US",
              analyzedCount: onlyFailed ? prev.analyzedCount + succeededCount : succeededCount,
              rejectedCount: onlyFailed ? prev.rejectedCount + rejectedCount : rejectedCount,
              reportedCount: onlyFailed ? prev.reportedCount + reportedCount : reportedCount,
            }
          : {
              timestamp: new Date().toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" }) + " Eastern US",
              query,
              location,
              period: timeRange,
              sort: sortByDate ? "Newest" : "Relevant",
              depth: searchDepth,
              analyzedCount: succeededCount,
              rejectedCount,
              reportedCount,
            }
      );
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : "Failed to reanalyze jobs");
    } finally {
      setAnalyzing(false);
    }
  };

  const handleReanalyzeSingleJob = async (job: Job, levelOverride?: ThinkingLevelOption) => {
    if (analyzing || reanalyzingJobId) return;
    const selectedLevel = levelOverride ?? cardThinkingLevels[job.job_id] ?? "HIGH";
    setReanalyzingJobId(job.job_id);
    setAnalysisError(null);
    setJobs(prev => prev.map(j => (j.job_id === job.job_id ? { ...j, analysis: undefined } : j)));

    try {
      const batchResults = await batchAnalyzeJobs([job], selectedLevel);
      const res = batchResults.find(r => r.job_id === job.job_id) || batchResults[0];
      const analysis = res?.analysis || {
        score: 0,
        summary: "Analysis failed. Please try again.",
        fitType: "N/A",
        failed: true,
        error: "Missing analysis result",
      };

      setJobs(prev => prev.map(j => (j.job_id === job.job_id ? { ...j, analysis } : j)));
      if (analysis.failed) {
        setAnalysisError(analysis.error || analysis.summary || "Failed to reanalyze job");
      } else {
        await syncToLedger({ ...job, analysis });
      }
    } finally {
      setReanalyzingJobId(null);
    }
  };

  const downloadPdf = async () => {
    if (jobs.length === 0 || downloading) return;
    setDownloading(true);
    setLedgerError(null);
    try {
      const response = await fetch("/api/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs: jobs.filter(j => j.analysis && j.analysis.score > 0) }),
      });
      
      if (!response.ok) throw new Error("Failed to generate PDF");

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Michael_Career_Scout_${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err) {
      console.error("Download error:", err);
      setLedgerError("Failed to download PDF. Please try again.");
    } finally {
      setDownloading(false);
    }
  };

  const copyToClipboard = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 2000);
    } catch (err) {
      console.error("Clipboard copy failed:", err);
    }
  };

  const refreshLedger = async () => {
    try {
      const ledgerResponse = await fetch("/api/ledger");
      if (ledgerResponse.ok) {
        const ledgerData: LedgerEntry[] = await ledgerResponse.json();
        setLedger(ledgerData);
      }
    } catch (e) {
      console.warn("Ledger refresh failed", e);
    }
  };

  const handlePullNeedsReview = async () => {
    setLoadingNeedsReview(true);
    setLedgerError(null);
    try {
      await refreshLedger();
      setLedgerFilter("Needs Review");
      setView("ledger");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      console.error("Failed to pull Needs Review jobs:", err);
      setLedgerError("Failed to refresh Needs Review jobs from Google Sheet.");
    } finally {
      setLoadingNeedsReview(false);
    }
  };

  useEffect(() => {
    if (!generatingCoverLetterKey) {
      setCoverLetterElapsedSec(0);
      return;
    }
    setCoverLetterElapsedSec(0);
    const id = window.setInterval(() => {
      setCoverLetterElapsedSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [generatingCoverLetterKey]);

  const handleCancelCoverLetter = () => {
    if (coverLetterAbortRef.current) {
      coverLetterAbortRef.current.abort();
      coverLetterAbortRef.current = null;
    }
    setGeneratingCoverLetterKey(null);
    setCoverLetterError("Cover letter generation cancelled.");
  };

  const handleGenerateCoverLetter = async (
    jobInput: {
      jobKey: string;
      company: string;
      role: string;
      location?: string;
      description?: string;
      summary?: string;
      link?: string;
      fitType?: string;
    },
    overrideTrack?: "Director" | "IC"
  ) => {
    if (coverLetterAbortRef.current) {
      coverLetterAbortRef.current.abort();
    }
    const controller = new AbortController();
    coverLetterAbortRef.current = controller;

    const chosenTrackRaw = String(overrideTrack || jobInput.fitType || "Director").toLowerCase();
    const trackLabel: "Director" | "IC" = /\bic\b|principal|staff|20261103/i.test(chosenTrackRaw) ? "IC" : "Director";

    setGeneratingCoverLetterKey(jobInput.jobKey);
    setPendingCoverLetterJob({ ...jobInput, trackLabel });
    setCoverLetterError(null);
    setCoverLetterSuccess(null);
    setCoverLetterNeedsReauth(false);
    if (view !== "cover-letter") {
      setPreviousView(view);
    }
    setView("cover-letter");
    window.scrollTo({ top: 0, behavior: "smooth" });

    try {
      const { ok, data } = await fetchJson("/api/generate-cover-letter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          company: jobInput.company,
          role: jobInput.role,
          location: jobInput.location,
          description: jobInput.description,
          summary: jobInput.summary,
          link: jobInput.link,
          fitType: overrideTrack || jobInput.fitType || "Director",
          resumes: {
            director: resumeContext.director,
            ic: resumeContext.ic,
          },
        }),
      });

      if (!ok) {
        throw new Error(data.error || "Failed to generate cover letter");
      }

      setCoverLetterDraft({
        jobKey: jobInput.jobKey,
        company: jobInput.company,
        role: jobInput.role,
        location: jobInput.location,
        description: jobInput.description,
        summary: jobInput.summary,
        link: jobInput.link,
        trackUsed: data.trackUsed || trackLabel,
        resumeName: data.resumeName || (trackLabel === "IC" ? resumeContext.ic.name : resumeContext.director.name),
        coverLetterText: data.coverLetterText || "",
        wordCount: data.wordCount || 0,
      });
    } catch (err: any) {
      if (err?.name === "AbortError") {
        return;
      }
      console.error("Cover letter generation error:", err);
      const msg = err instanceof Error ? err.message : "Failed to generate cover letter";
      setCoverLetterError(msg);
    } finally {
      if (coverLetterAbortRef.current === controller) {
        coverLetterAbortRef.current = null;
      }
      setGeneratingCoverLetterKey(null);
    }
  };

  const handleDownloadCoverLetterPdf = async () => {
    if (!coverLetterDraft || downloadingCoverLetterPdf) return;
    setDownloadingCoverLetterPdf(true);
    setCoverLetterError(null);
    try {
      const response = await fetch("/api/cover-letter/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: coverLetterDraft.company,
          role: coverLetterDraft.role,
          coverLetterText: coverLetterDraft.coverLetterText,
        }),
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || "Failed to generate cover letter PDF");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safeSlug = `${coverLetterDraft.company}_${coverLetterDraft.role}`
        .replace(/[^a-zA-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60);
      a.href = url;
      a.download = `Cover_Letter_${safeSlug}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err) {
      console.error("Download cover letter PDF error:", err);
      setCoverLetterError(err instanceof Error ? err.message : "Failed to download PDF");
    } finally {
      setDownloadingCoverLetterPdf(false);
    }
  };

  const handleDownloadCoverLetterTxt = () => {
    if (!coverLetterDraft) return;
    const cleanText = coverLetterDraft.coverLetterText
      .replace(/(\d)\s*[–—]\s*(\d)/g, "$1-$2")
      .replace(/\s*[—–]\s*/g, ", ");
    const blob = new Blob([cleanText], { type: "text/plain;charset=utf-8" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeSlug = `${coverLetterDraft.company}_${coverLetterDraft.role}`
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60);
    a.href = url;
    a.download = `Cover_Letter_${safeSlug}.txt`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    a.remove();
  };

  const handleSaveCoverLetterToDrive = async (forceReauth = false) => {
    if (!coverLetterDraft || savingCoverLetterDrive) return;
    setSavingCoverLetterDrive(true);
    setCoverLetterError(null);
    setCoverLetterSuccess(null);
    setCoverLetterNeedsReauth(false);

    try {
      let token = forceReauth ? null : await getAccessToken();
      if (!token) {
        const result = await googleSignIn();
        if (!result) {
          // User closed or cancelled the sign-in popup
          return;
        }
        if (!result.accessToken) {
          throw new Error("Please sign in to Google Drive to save your cover letter.");
        }
        setDriveUser(result.user);
        setNeedsDriveAuth(false);
        token = result.accessToken;
      }

      const { ok, status, data } = await fetchJson("/api/cover-letter/save-drive", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          company: coverLetterDraft.company,
          role: coverLetterDraft.role,
          coverLetterText: coverLetterDraft.coverLetterText,
        }),
      });

      if (!ok) {
        if (status === 401 || status === 403 || data.needsReauth) {
          setCoverLetterNeedsReauth(true);
        }
        throw new Error(data.error || "Failed to save cover letter to Google Drive");
      }

      setCoverLetterSuccess({
        message: `Saved "${data.name}" to your Google Drive (${data.folderName || "Cover Letters"}).`,
        driveLink: data.webViewLink,
        folderName: data.folderName,
      });
    } catch (err) {
      console.error("Save cover letter to Drive error:", err);
      setCoverLetterError(err instanceof Error ? err.message : "Failed to save cover letter to Google Drive");
    } finally {
      setSavingCoverLetterDrive(false);
    }
  };

  const handleAnalyzeUnreviewed = async (mode: "passed" | "applied") => {
    const setBusy = mode === "passed" ? setAnalyzingPassed : setAnalyzingApplied;
    setBusy(true);
    setLedgerError(null);
    try {
      const { ok, data } = await fetchJson("/api/ledger/analyze-unreviewed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          query,
          location,
          includeRemote,
          searchDepth,
          timeRange,
        }),
      });
      if (!ok) {
        throw new Error(data.error || `Failed to analyze unreviewed ${mode} jobs`);
      }
      if (mode === "passed") {
        setPassedReviewReport(data);
      } else {
        setManualReviewReport(data);
      }
      await refreshLedger();
    } catch (err) {
      console.error("Analyze unreviewed error:", err);
      setLedgerError(err instanceof Error ? err.message : "Failed to run self-improvement review");
    } finally {
      setBusy(false);
    }
  };

  const isMissingCompanyValue = (val?: string) => {
    const cleaned = String(val || "").trim().toLowerCase();
    if (!cleaned || cleaned.length < 2) return true;
    return /^(linkedin job posting|linkedin|enterprise employer|unknown|confidential|confidential company|stealth|stealth startup|n\/a|none|company|employer|not specified|undisclosed|job posting)$/.test(
      cleaned
    );
  };

  const isMissingCompensationValue = (val?: string) => {
    const cleaned = String(val || "").trim().toLowerCase();
    if (!cleaned) return true;
    return /^(n\/a|none|unknown|undisclosed|not disclosed|not specified|unspecified|unlisted|competitive|-)$/.test(
      cleaned
    );
  };

  const commitManualIngest = async (
    targetUrl: string,
    payload: {
      title: string;
      company: string;
      description: string;
      jobType: string;
      missedReason: string;
      promptRecommendation: string;
      score: number;
      fitType: string;
      compensation: string;
      companyAddress: string;
      companyWebsite: string;
    }
  ) => {
    const { ok: ledgerOk, data: ledgerData } = await fetchJson("/api/ledger", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        company: payload.company,
        role: payload.title,
        score: payload.score,
        compensation: payload.compensation || "",
        jobType: payload.jobType || "Full Time",
        link: targetUrl,
        summary: payload.description,
        resume: payload.fitType ? `Manual (${payload.fitType})` : "Manual Ingest",
        status: "Applied",
        reviewed: true,
        reviewNotes: payload.promptRecommendation || payload.missedReason || "",
        missedReason: payload.missedReason,
        companyAddress: payload.companyAddress || "",
        companyWebsite: payload.companyWebsite || "",
      }),
    });

    if (!ledgerOk) {
      throw new Error(ledgerData?.error || "Failed to sync manual application to ledger");
    }

    const resolvedWebsite = ledgerData?.companyWebsite || payload.companyWebsite || "";
    const resolvedComp = payload.compensation ? ` · ${payload.compensation}` : "";
    const websiteSuffix = resolvedWebsite ? ` · Website: ${resolvedWebsite}` : "";

    setIngestUrl("");
    setIngestSuccess(
      `"${payload.title} at ${payload.company}" (${payload.jobType || "Full Time"} · ${payload.fitType || "Manual"}${resolvedComp}) logged as "Applied" with Reviewed = TRUE${websiteSuffix}.`
    );

    // Show recommendation directly below "Ingest & Log"
    setManualReviewReport({
      mode: "applied",
      reviewedCount: 1,
      aggregateRecommendation: payload.promptRecommendation || payload.missedReason || "No prompt change needed.",
      results: [
        {
          company: payload.company,
          role: payload.title,
          status: "Applied",
          score: payload.score,
          reviewNote: payload.missedReason,
          recommendation: payload.promptRecommendation || "No change needed.",
        },
      ],
    });

    // Update local set to prevent duplicate showing in search lists
    const jobKey = normalizeJobKey(payload.title, payload.company, targetUrl);
    setSyncedLinks(prev => new Set([...prev, targetUrl.toLowerCase()]));
    setSyncedKeys(prev => new Set([...prev, jobKey]));
    await refreshLedger();
  };

  const handleIngestApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ingestUrl || ingesting) return;
    setIngesting(true);
    setLedgerError(null);
    setIngestSuccess(null);

    try {
      // 1. Scrape the URL
      const { ok: scrapeOk, data: scraped } = await fetchJson("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: ingestUrl }),
      });

      if (!scrapeOk) {
        throw new Error(scraped?.error || "Failed to scrape job page");
      }

      const { title: pageTitle, content } = scraped;

      // 2. Extract Data & Analyze "Why Missed" + Self-Improvement Recommendation
      const { ok: analyzeOk, data: extracted } = await fetchJson("/api/ingest-analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: ingestUrl,
          pageTitle,
          content,
          query,
          location,
          includeRemote,
          timeRange,
          searchDepth,
          resumes: {
            director: resumeContext.director,
            ic: resumeContext.ic,
          },
        }),
      });

      if (!analyzeOk) {
        throw new Error(extracted.error || "Failed to analyze ingested job");
      }

      const missingCompany = isMissingCompanyValue(extracted.company);
      const missingCompensation = isMissingCompensationValue(extracted.compensation);
      const normalizedExtracted = {
        title: String(extracted.title || pageTitle || "Job Posting").trim(),
        company: missingCompany ? "" : String(extracted.company || "").trim(),
        location: String(extracted.location || "").trim(),
        description: String(extracted.description || "").trim(),
        jobType: String(extracted.jobType || "Full Time").trim(),
        missedReason: String(extracted.missedReason || "").trim(),
        promptRecommendation: String(extracted.promptRecommendation || "").trim(),
        score: Number(extracted.score) || 0,
        fitType: String(extracted.fitType || "").trim(),
        compensation: missingCompensation ? "" : String(extracted.compensation || "").trim(),
        companyAddress: missingCompany ? "" : String(extracted.companyAddress || "").trim(),
        companyWebsite: missingCompany ? "" : String(extracted.companyWebsite || "").trim(),
      };

      // If either Company or Compensation didn't come back, prompt the user before logging to the sheet
      if (missingCompany || missingCompensation) {
        setPendingManualIngest({
          url: ingestUrl,
          extracted: normalizedExtracted,
          missingCompany,
          missingCompensation,
          titleInput: normalizedExtracted.title,
          companyInput: normalizedExtracted.company,
          compensationInput: normalizedExtracted.compensation,
        });
        return;
      }

      // 3. Both company and compensation came back — sync directly to Ledger
      await commitManualIngest(ingestUrl, normalizedExtracted);
    } catch (err) {
      console.error("Ingest error:", err);
      setLedgerError(err instanceof Error ? err.message : "Failed to manually ingest job");
    } finally {
      setIngesting(false);
    }
  };

  const handleConfirmManualIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingManualIngest || submittingManualIngest) return;

    const finalCompany = pendingManualIngest.companyInput.trim();
    const finalTitle = pendingManualIngest.titleInput.trim() || pendingManualIngest.extracted.title;
    const finalCompensation = pendingManualIngest.compensationInput.trim();

    if (!finalCompany) {
      setLedgerError("Please enter the company name before saving.");
      return;
    }

    setSubmittingManualIngest(true);
    setLedgerError(null);

    try {
      // If the company name was entered or changed, clear address/website so POST /api/ledger
      // pulls the official Company Website & Headquarters Address for the newly provided company.
      const companyChanged =
        finalCompany.toLowerCase() !== pendingManualIngest.extracted.company.trim().toLowerCase();

      await commitManualIngest(pendingManualIngest.url, {
        ...pendingManualIngest.extracted,
        title: finalTitle,
        company: finalCompany,
        compensation: finalCompensation,
        companyAddress: companyChanged ? "" : pendingManualIngest.extracted.companyAddress,
        companyWebsite: companyChanged ? "" : pendingManualIngest.extracted.companyWebsite,
      });

      setPendingManualIngest(null);
    } catch (err) {
      console.error("Manual ingest confirmation error:", err);
      setLedgerError(err instanceof Error ? err.message : "Failed to save manual application");
    } finally {
      setSubmittingManualIngest(false);
    }
  };

  const syncToLedger = async (job: Job) => {
    if (!job.analysis || job.analysis.failed) return;

    const isRejected = job.analysis.score <= 60;
    const jobLink = `https://www.google.com/search?q=${encodeURIComponent(job.title + " " + job.company_name)}`;
    const jobKey = normalizeJobKey(job.title, job.company_name, jobLink);

    // Double-check against state before calling API
    if (syncedLinks.has(jobLink.toLowerCase()) || syncedKeys.has(jobKey)) {
      setJobs(prev => prev.map(j => j.job_id === job.job_id ? { ...j, isSynced: true } : j));
      return;
    }

    try {
      const response = await fetch("/api/ledger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: job.company_name,
          role: job.title,
          score: job.analysis.score,
          compensation: job.analysis.compensation || "",
          jobType: job.analysis.jobType || "Full Time",
          link: jobLink,
          summary: job.analysis.summary,
          resume: job.analysis.fitType,
          status: isRejected ? "Rejected" : "Needs Review",
          reviewed: false,
          companyAddress: job.analysis.companyAddress || "",
          companyWebsite: job.analysis.companyWebsite || "",
        }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setLedgerError(data.error || "Failed to sync to ledger");
      } else {
        const saved = await response.json().catch(() => ({}));
        // Update local state to show it's synced and update the ledger history view
        const newEntry: LedgerEntry = {
          sourceSheet: isRejected ? "Rejected Jobs" : "Prospects",
          timestamp: new Date().toISOString(),
          company: job.company_name,
          role: job.title,
          score: job.analysis.score,
          compensation: job.analysis.compensation || "",
          jobType: job.analysis.jobType || "Full Time",
          summary: job.analysis.summary,
          fitType: job.analysis.fitType,
          link: jobLink,
          status: isRejected ? "Rejected" : "Needs Review",
          reviewed: false,
          reviewNotes: '',
          missedReason: '',
          companyAddress: saved.companyAddress || job.analysis.companyAddress || '',
          companyWebsite: saved.companyWebsite || job.analysis.companyWebsite || '',
          hash: jobKey
        };

        setLedger(prev => [newEntry, ...prev]);
        setJobs(prev => prev.map(j => j.job_id === job.job_id ? { ...j, isSynced: true } : j));
        setSyncedLinks(prev => new Set([...prev, jobLink.toLowerCase()]));
        setSyncedKeys(prev => new Set([...prev, jobKey]));
      }
    } catch (err) {
      console.error("Ledger sync error:", err);
      setLedgerError("Network error while syncing to ledger");
    }
  };

  const handlePopulateCompanyInfo = async (force: boolean) => {
    if (populatingCompanyInfo) return;
    setPopulatingCompanyInfo(force ? "all" : "missing");
    setLedgerError(null);
    setCompanyInfoNotice(null);

    try {
      const { ok, data } = await fetchJson("/api/ledger/populate-company-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });

      if (!ok) {
        throw new Error(data?.error || "Failed to populate company info");
      }

      if (data.updatedRows > 0) {
        setCompanyInfoNotice(
          force
            ? `Refreshed Company Address & Website for ${data.updatedRows} row${data.updatedRows === 1 ? "" : "s"} (${data.uniqueCompaniesLookedUp || 0} companies verified).`
            : `Populated Company Address & Website for ${data.updatedRows} row${data.updatedRows === 1 ? "" : "s"} (${data.uniqueCompaniesLookedUp || 0} companies looked up).`
        );
      } else {
        setCompanyInfoNotice(
          data.message || "All rows with Company Address & Website columns are already populated."
        );
      }
      await refreshLedger();
    } catch (err) {
      console.error("Populate company info error:", err);
      setLedgerError(err instanceof Error ? err.message : "Failed to populate company info");
    } finally {
      setPopulatingCompanyInfo(null);
    }
  };

  const handleUpdateSingleRowCompany = async (entry: LedgerEntry, newCompanyName?: string) => {
    if (!entry.rowNumber) {
      setLedgerError("Refresh the ledger first to update this row's company info.");
      return;
    }
    const rowKey = `${entry.sourceSheet || "Prospects"}_${entry.rowNumber}`;
    if (updatingCompanyRowKey) return;

    setUpdatingCompanyRowKey(rowKey);
    setLedgerError(null);
    setCompanyInfoNotice(null);

    try {
      const { ok, data } = await fetchJson("/api/ledger/populate-company-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rowNumber: entry.rowNumber,
          sourceSheet: entry.sourceSheet || "Prospects",
          companyOverride: newCompanyName?.trim() || undefined,
        }),
      });

      if (!ok) {
        throw new Error(data?.error || "Failed to update company info");
      }

      setEditingCompanyRowKey(null);
      setEditingCompanyName("");
      setCompanyInfoNotice(
        `Updated "${data.company}" on ${data.sheet} (row ${data.rowNumber}): ${data.companyAddress || "Address not found"} · ${data.companyWebsite || "Website not found"}`
      );
      await refreshLedger();
    } catch (err) {
      console.error("Single-row company update error:", err);
      setLedgerError(err instanceof Error ? err.message : "Failed to update company info");
    } finally {
      setUpdatingCompanyRowKey(null);
    }
  };

  const fetchJobs = async () => {
    if (loading || analyzing) return;
    setLoading(true);
    setAnalyzing(true);
    setError(null);
    setAnalysisError(null);
    setLedgerError(null);
    setScoutStats(null);
    try {
      // 1. Fetch fresh ledger data for deduplication (crucial to use local variables, not state, to avoid race conditions)
      let freshLinks = syncedLinks;
      let freshKeys = syncedKeys;

      try {
        const ledgerResponse = await fetch("/api/ledger");
        if (ledgerResponse.ok) {
          const ledgerData: LedgerEntry[] = await ledgerResponse.json();
          setLedger(ledgerData);

          const links = new Set<string>();
          const keys = new Set<string>();
          ledgerData.forEach(item => {
            if (item.link) links.add(item.link.trim().toLowerCase().replace(/\/$/, ""));
            if (item.hash) keys.add(item.hash);
          });

          setSyncedLinks(links);
          setInitialSyncedLinks(links);
          setSyncedKeys(keys);
          setInitialSyncedKeys(keys);

          // Use these local sets for dedup in THIS function execution
          freshLinks = links;
          freshKeys = keys;
        }
      } catch (e) {
        console.warn("Ledger fetch failed, continuing with cached/empty deduplication", e);
      }

      // 2. Fetch jobs from SerpApi with filters (including US-wide Remote when enabled)
      const tbs = `${timeRange}${sortByDate ? ',sbd:1' : ''}`;
      const response = await fetch(`/api/jobs?q=${encodeURIComponent(query)}&location=${encodeURIComponent(location)}&numResults=${searchDepth}&tbs=${tbs}&includeRemote=${includeRemote}`);
      if (!response.ok) {
        const data = await response.json();
        if (response.status === 500 && data.error?.includes("SERP_API_KEY")) {
          throw new Error("SERP_API_KEY is missing. Please add it to your Secrets.");
        }
        throw new Error(data.error || "Failed to fetch jobs");
      }
      const payload = await response.json();
      const rawJobsResponse: Job[] = Array.isArray(payload) ? payload : (payload.jobs || []);
      const meta = Array.isArray(payload)
        ? { rawCount: rawJobsResponse.length, filteredCount: rawJobsResponse.length, warnings: [] as string[] }
        : (payload.meta || { rawCount: rawJobsResponse.length, filteredCount: rawJobsResponse.length, warnings: [] as string[] });

      if (meta.rawCount === 0 && Array.isArray(meta.warnings) && meta.warnings.length > 0) {
        setError(`Job search returned no listings (${meta.warnings[0]}). Try switching Sort to "Relevant", broadening Period, or retrying in a moment.`);
      }

      // 3. Deduplicate incoming jobs locally before processing
      const uniqueRawJobs: Job[] = [];
      const localSeenKeys = new Set<string>();

      for (const job of rawJobsResponse) {
        const jobLink = `https://www.google.com/search?q=${encodeURIComponent(job.title + " " + job.company_name)}`;
        const jobKey = normalizeJobKey(job.title, job.company_name, jobLink);

        // Skip if duplicated in this immediate search, or already in global state
        if (!localSeenKeys.has(jobKey) && !freshLinks.has(jobLink.toLowerCase()) && !freshKeys.has(jobKey)) {
          uniqueRawJobs.push(job);
          localSeenKeys.add(jobKey);
        }
      }

      setScoutStats({
        rawCount: meta.rawCount,
        afterServerFilter: meta.filteredCount,
        afterDedup: uniqueRawJobs.length,
      });

      if (uniqueRawJobs.length === 0) {
        setJobs([]);
        const emptyLogPayload = {
          query,
          location,
          period: timeRange,
          sort: sortByDate ? 'Newest' : 'Relevant',
          depth: searchDepth,
          rawCount: meta.rawCount,
          filteredCount: meta.filteredCount,
          analyzedCount: 0,
          rejectedCount: 0,
          reportedCount: 0,
        };
        setLastScoutRun({
          timestamp: new Date().toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) + " Eastern US",
          ...emptyLogPayload,
        });
        fetch("/api/log-scout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(emptyLogPayload),
        }).catch(e => console.warn("Failed to log scout run to Google Sheet Log", e));

        setLoading(false);
        setAnalyzing(false);
        return;
      }

      // 4. Show unique raw jobs immediately
      setJobs(uniqueRawJobs);
      setLoading(false);

      // 5. Analyze jobs in reliable batches (never syncing failed analyses to Google Sheets)
      const { succeededCount, rejectedCount, reportedCount } = await analyzeJobList(uniqueRawJobs, batchThinkingLevel);

      const logPayload = {
        query,
        location,
        period: timeRange,
        sort: sortByDate ? 'Newest' : 'Relevant',
        depth: searchDepth,
        rawCount: meta.rawCount,
        filteredCount: meta.filteredCount,
        analyzedCount: succeededCount,
        rejectedCount,
        reportedCount,
      };

      setLastScoutRun({
        timestamp: new Date().toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) + " Eastern US",
        ...logPayload,
      });

      fetch("/api/log-scout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(logPayload),
      }).catch(e => console.warn("Failed to log scout run to Google Sheet Log", e));
    } catch (err) {
      setError(err instanceof Error ? err.message : "An unexpected error occurred");
    } finally {
      setLoading(false);
      setAnalyzing(false);
    }
  };

  useEffect(() => {
    // Initialize Firebase Auth listener for Google Drive access
    const unsubscribe = initAuth(
      (user, token) => {
        setDriveUser(user);
        setNeedsDriveAuth(false);
        syncDriveResumes(token);
      },
      () => {
        setNeedsDriveAuth(true);
      }
    );

    // Autorun disabled per user request.
    // Only fetch ledger links on mount to prepare for deduplication.
    const prefetchLedger = async () => {
      try {
        const ledgerResponse = await fetch("/api/ledger");
        if (ledgerResponse.ok) {
          const ledgerData: LedgerEntry[] = await ledgerResponse.json();
          setLedger(ledgerData);

          const links = new Set<string>();
          const keys = new Set<string>();

          ledgerData.forEach(item => {
            if (item.link) links.add(item.link.trim().toLowerCase().replace(/\/$/, ""));
            if (item.hash) keys.add(item.hash);
          });

          setSyncedLinks(links);
          setInitialSyncedLinks(links);
          setSyncedKeys(keys);
          setInitialSyncedKeys(keys);
        }
      } catch (e) {
        console.warn("Initial ledger fetch failed", e);
      }
    };
    prefetchLedger();

    return () => unsubscribe();
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setJobs([]);
    fetchJobs();
  };

  return (
    <div className="min-h-screen bg-background font-sans text-foreground selection:bg-primary/10">
      {/* Header */}
      <header className="sticky top-0 z-50 border-b border-border bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-primary/80 text-white shadow-lg shadow-primary/20">
              <Target className="h-5 w-5" />
            </div>
            <span className="text-xl font-bold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-primary to-primary/70">CareerScout</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {analyzing && (
              <div className="flex items-center gap-2 text-xs font-medium text-neutral-500 animate-pulse">
                <Sparkles className="h-3 w-3" /> Analyzing matches...
              </div>
            )}
            <Button
              variant={view === 'ledger' && ledgerFilter === 'Needs Review' ? 'default' : 'outline'}
              size="sm"
              onClick={handlePullNeedsReview}
              disabled={loadingNeedsReview}
              className="gap-2 border-primary/25"
              title="Pull up all jobs currently in Needs Review status on your Google Sheet"
            >
              {loadingNeedsReview ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clock className="h-4 w-4" />}
              Needs Review
              {ledger.filter(l => l.status?.trim().toLowerCase() === "needs review").length > 0 && (
                <Badge variant="secondary" className="ml-0.5 h-5 px-1.5 text-[10px]">
                  {ledger.filter(l => l.status?.trim().toLowerCase() === "needs review").length}
                </Badge>
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleAnalyzeUnreviewed("passed")}
              disabled={analyzingPassed}
              className="hidden sm:flex gap-2 border-amber-300/60 hover:bg-amber-50 text-amber-800"
              title="Review unreviewed Passed jobs in your Google Sheet and generate prompt/query improvement recommendations"
            >
              {analyzingPassed ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
              Analyze Passed
              {ledger.filter(l => !l.reviewed && l.status?.trim().toLowerCase() === "passed").length > 0 && (
                <Badge variant="secondary" className="ml-0.5 h-5 px-1.5 text-[10px] bg-amber-100 text-amber-900">
                  {ledger.filter(l => !l.reviewed && l.status?.trim().toLowerCase() === "passed").length}
                </Badge>
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleReanalyzeJobs(false)}
              disabled={analyzing || loading || jobs.length === 0}
              className="hidden sm:flex gap-2 border-primary/25 hover:bg-primary/5 text-primary"
              title="Re-run AI gap analysis on all currently loaded scout jobs without re-running SerpApi search"
            >
              {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Reanalyze Jobs
            </Button>
            <Button 
              variant="outline" 
              size="sm" 
              onClick={downloadPdf} 
              disabled={downloading || jobs.length === 0}
              className="hidden sm:flex gap-2 border-accent/20 hover:bg-accent/5 text-accent"
            >
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              Download PDF
            </Button>
            <Button 
              variant={view === 'ledger' && ledgerFilter !== 'Needs Review' ? 'default' : 'outline'} 
              size="sm" 
              onClick={() => {
                if (view === 'ledger') {
                  setView('scout');
                } else {
                  setLedgerFilter('All');
                  setView('ledger');
                }
              }}
              className="gap-2"
            >
              <Database className="h-4 w-4" /> {view === 'ledger' ? 'Scout' : 'Ledger'}
            </Button>
            <Button
              variant={view === 'cover-letter' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setView('cover-letter')}
              className="gap-2"
            >
              <FileText className="h-4 w-4" /> Cover Letter
              {coverLetterDraft && (
                <span className="h-2 w-2 rounded-full bg-accent" />
              )}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Hero & Search */}
        <section className="mb-12">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8">
            <div className="max-w-2xl">
              <motion.h1 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-4xl font-extrabold tracking-tight sm:text-5xl text-primary"
              >
                Michael's <span className="text-accent italic">Elite</span> Scout
              </motion.h1>
              <p className="mt-4 text-lg text-muted-foreground">
                AI-powered semantic matching for leadership roles in Architecture and Engineering.
              </p>
            </div>
          </div>

          <motion.form 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            onSubmit={handleSearch}
            className="flex flex-col gap-3 sm:flex-row sm:items-center bg-white p-2 rounded-2xl border border-border shadow-xl shadow-primary/5 mb-6"
          >
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input 
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Job title or keywords"
                className="pl-10 h-12 border-none focus-visible:ring-0 shadow-none bg-transparent"
              />
            </div>
            <div className="h-6 w-px bg-border hidden sm:block" />
            <div className="relative w-full sm:w-48">
              <MapPin className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input 
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Location"
                className="pl-10 h-12 border-none focus-visible:ring-0 shadow-none bg-transparent"
              />
            </div>
            <div className="h-6 w-px bg-border hidden sm:block" />
            <div className="relative w-full sm:w-32 px-2">
              <div className="flex flex-col">
                <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-1">Period</label>
                <select 
                  value={timeRange}
                  onChange={(e) => setTimeRange(e.target.value)}
                  className="bg-transparent text-sm font-medium focus:outline-none cursor-pointer p-1"
                >
                  <option value="qdr:d">Today</option>
                  <option value="qdr:w">1 Week</option>
                  <option value="qdr:m">1 Month</option>
                </select>
              </div>
            </div>
            <div className="h-6 w-px bg-border hidden sm:block" />
            <div className="relative w-full sm:w-32 px-2">
              <div className="flex flex-col">
                <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-1">Sort</label>
                <select 
                  value={sortByDate ? 'date' : 'relevance'}
                  onChange={(e) => setSortByDate(e.target.value === 'date')}
                  className="bg-transparent text-sm font-medium focus:outline-none cursor-pointer p-1"
                >
                  <option value="date">Newest</option>
                  <option value="relevance">Relevant</option>
                </select>
              </div>
            </div>
            <div className="h-6 w-px bg-border hidden sm:block" />
            <div className="relative w-full sm:w-20 px-2">
              <div className="flex flex-col">
                <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-1">Depth</label>
                <select 
                  value={searchDepth}
                  onChange={(e) => setSearchDepth(parseInt(e.target.value))}
                  className="bg-transparent text-sm font-medium focus:outline-none cursor-pointer p-1"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                </select>
              </div>
            </div>
            <div className="h-6 w-px bg-border hidden sm:block" />
            <div className="relative w-full sm:w-32 px-2">
              <div className="flex flex-col">
                <label
                  className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-1"
                  title="Gemini 4 Hydrogen reasoning depth for bulk job analysis"
                >
                  Thinking
                </label>
                <select
                  value={batchThinkingLevel}
                  onChange={(e) => setBatchThinkingLevel(e.target.value as ThinkingLevelOption)}
                  className="bg-transparent text-sm font-medium focus:outline-none cursor-pointer p-1"
                  aria-label="Hydrogen Thinking Level"
                >
                  {THINKING_LEVEL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="h-6 w-px bg-border hidden sm:block" />
            <button
              type="button"
              onClick={() => setIncludeRemote(prev => !prev)}
              className={cn(
                "flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap",
                includeRemote ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground"
              )}
              title="Also pull national US Remote roles alongside Georgia search"
            >
              <Globe className="h-3.5 w-3.5" />
              {includeRemote ? "+ US Remote" : "Local Only"}
            </button>
            <Button type="submit" disabled={loading} className="h-12 px-8 bg-primary hover:bg-primary/90 text-white rounded-xl shadow-lg shadow-primary/20 transition-all active:scale-95">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Scout Jobs"}
            </Button>
          </motion.form>

          {/* Quick Apply / Manually Ingest */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
            className="flex flex-col gap-4 p-4 rounded-2xl bg-accent/5 border border-accent/20"
          >
            <div className="flex flex-col sm:flex-row gap-4">
              <div className="flex-1">
                <h3 className="text-sm font-bold text-accent mb-1 flex items-center gap-2">
                  <Share2 className="h-4 w-4" /> Already Applied?
                </h3>
                <p className="text-xs text-muted-foreground">Paste any job link to automatically capture details, populate Job Type, log it with Reviewed = TRUE, and generate self-improvement recommendations below.</p>
              </div>
              <div className="flex-1 flex gap-2">
                <Input 
                  value={ingestUrl}
                  onChange={(e) => setIngestUrl(e.target.value)}
                  placeholder="https://www.linkedin.com/jobs/..." 
                  className="bg-white border-accent/20 h-10"
                />
                <Button 
                  onClick={handleIngestApply} 
                  disabled={ingesting || !ingestUrl}
                  size="sm"
                  className="bg-accent hover:bg-accent/90 text-white h-10 px-6 whitespace-nowrap"
                >
                  {ingesting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Ingest & Log"}
                </Button>
              </div>
            </div>

            {/* Unreviewed Manual Applied Check */}
            {ledger.filter(l => !l.reviewed && l.status?.trim().toLowerCase() === "applied" && (l.fitType?.toLowerCase().includes("manual") || Boolean(l.missedReason) || (Boolean(l.link) && !l.link.includes("google.com/search")))).length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-accent/15">
                <span className="text-xs text-muted-foreground">
                  <strong className="text-foreground">
                    {ledger.filter(l => !l.reviewed && l.status?.trim().toLowerCase() === "applied" && (l.fitType?.toLowerCase().includes("manual") || Boolean(l.missedReason) || (Boolean(l.link) && !l.link.includes("google.com/search")))).length}
                  </strong>{" "}
                  manual Applied job(s) in your Sheet do not have <code className="text-[11px]">Reviewed = TRUE</code> yet.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleAnalyzeUnreviewed("applied")}
                  disabled={analyzingApplied}
                  className="h-8 text-xs gap-1.5 border-accent/30 text-accent hover:bg-accent/10 bg-white"
                >
                  {analyzingApplied ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  Review Unreviewed Applied
                </Button>
              </div>
            )}

            {/* Self-Improvement Recommendations posted below Ingest & Log */}
            {manualReviewReport && (
              <div className="pt-3 border-t border-accent/20 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-accent" />
                    <span className="text-xs font-bold uppercase tracking-wider text-accent">
                      Self-Improvement Recommendations ({manualReviewReport.reviewedCount} Reviewed)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {manualReviewReport.aggregateRecommendation && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => copyToClipboard(manualReviewReport.aggregateRecommendation, "manual-agg")}
                        className="h-7 text-xs gap-1.5 bg-white"
                      >
                        {copiedKey === "manual-agg" ? <Check className="h-3 w-3 text-accent" /> : <Copy className="h-3 w-3" />}
                        {copiedKey === "manual-agg" ? "Copied" : "Copy Recommendation"}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setManualReviewReport(null)}
                      className="h-7 text-xs text-muted-foreground"
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>

                {manualReviewReport.message ? (
                  <p className="text-xs text-muted-foreground">{manualReviewReport.message}</p>
                ) : (
                  <>
                    <div className="p-3 rounded-xl bg-white border border-accent/20 text-xs text-foreground leading-relaxed whitespace-pre-wrap">
                      {manualReviewReport.aggregateRecommendation}
                    </div>
                    {manualReviewReport.results.length > 0 && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {manualReviewReport.results.map((item, idx) => (
                          <div key={idx} className="p-2.5 rounded-lg bg-white/80 border border-border/60 text-xs space-y-1">
                            <div className="font-bold text-primary">{item.role} @ {item.company}</div>
                            {item.userNote && (
                              <div className="text-foreground/90 bg-muted/50 px-2 py-1 rounded border border-border/50">
                                <span className="font-bold uppercase tracking-wider text-[10px] mr-1">Your Note:</span>
                                {item.userNote}
                              </div>
                            )}
                            <div className="text-muted-foreground">{item.reviewNote}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </motion.div>
        </section>

        {/* Content */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-4">
          {/* Sidebar Filters & Drive Resumes (Desktop) */}
          <aside className="space-y-6">
            {/* Google Drive Resumes Card */}
            <Card className="border-border shadow-none bg-white/70 backdrop-blur-sm">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <FolderOpen className="h-4 w-4 text-primary" /> Current Resume
                  </span>
                  {resumeContext.syncedFromDrive && (
                    <Badge variant="outline" className="text-[10px] border-accent/40 text-accent bg-accent/5">
                      Synced
                    </Badge>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {needsDriveAuth ? (
                  <div className="space-y-3">
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Connect Google Drive to load your live <strong>Director</strong> and <strong>IC</strong> resumes from your <em>Current Resume</em> folder.
                    </p>
                    <button
                      type="button"
                      onClick={handleGoogleSignIn}
                      disabled={isSigningIn}
                      className="gsi-material-button w-full"
                    >
                      <div className="gsi-material-button-state"></div>
                      <div className="gsi-material-button-content-wrapper">
                        <div className="gsi-material-button-icon">
                          <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: "block" }}>
                            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                            <path fill="none" d="M0 0h48v48H0z"></path>
                          </svg>
                        </div>
                        <span className="gsi-material-button-contents">
                          {isSigningIn ? "Connecting..." : "Sign in with Google"}
                        </span>
                      </div>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {driveUser?.email && (
                      <div className="text-[11px] text-muted-foreground truncate">
                        Connected: <span className="font-medium text-foreground">{driveUser.email}</span>
                      </div>
                    )}
                    <div className="space-y-2">
                      <div className="p-2.5 rounded-lg bg-muted/40 border border-border/60">
                        <div className="flex items-center justify-between gap-2 mb-0.5">
                          <span className="text-[11px] font-bold text-primary">Director</span>
                          <CheckCircle2 className="h-3.5 w-3.5 text-accent shrink-0" />
                        </div>
                        <p className="text-[11px] text-muted-foreground truncate" title={resumeContext.director.name}>
                          {resumeContext.director.name}
                        </p>
                      </div>
                      <div className="p-2.5 rounded-lg bg-muted/40 border border-border/60">
                        <div className="flex items-center justify-between gap-2 mb-0.5">
                          <span className="text-[11px] font-bold text-primary">IC</span>
                          <CheckCircle2 className="h-3.5 w-3.5 text-accent shrink-0" />
                        </div>
                        <p className="text-[11px] text-muted-foreground truncate" title={resumeContext.ic.name}>
                          {resumeContext.ic.name}
                        </p>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => syncDriveResumes()}
                        disabled={syncingResumes}
                        className="flex-1 text-xs h-8 gap-1.5"
                      >
                        <RefreshCw className={cn("h-3 w-3", syncingResumes && "animate-spin")} />
                        {syncingResumes ? "Syncing..." : "Refresh"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleGoogleLogout}
                        className="text-xs h-8 px-2.5 text-muted-foreground"
                        title="Sign out"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
                {driveError && (
                  <div className="space-y-2">
                    <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg p-2">
                      {driveError}
                    </p>
                    {driveCandidateFolders.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-muted-foreground">
                          Select your resume folder:
                        </p>
                        <div className="flex flex-col gap-1">
                          {driveCandidateFolders.map((folder) => (
                            <Button
                              key={folder.id}
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={syncingResumes}
                              onClick={() => syncDriveResumes(undefined, folder.id)}
                              className="justify-start text-xs h-7 gap-1.5 truncate"
                            >
                              <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
                              <span className="truncate">{folder.name}</span>
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="hidden lg:block border-border shadow-none bg-white/40 backdrop-blur-sm">
              <CardHeader className="pb-4">
                <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                  <Filter className="h-4 w-4" /> Preferences
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="space-y-3">
                  <label className="text-xs font-bold text-muted-foreground/60 uppercase">Active Resume Tracks</label>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground font-medium">Director</span>
                      <Badge className="bg-primary hover:bg-primary shadow-sm">Leadership</Badge>
                    </div>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground font-medium">IC</span>
                      <Badge variant="secondary" className="bg-secondary text-primary border-none">Principal IC</Badge>
                    </div>
                  </div>
                </div>
                <div className="space-y-3">
                  <label className="text-xs font-bold text-muted-foreground/60 uppercase">Commute</label>
                  <div className="text-sm text-muted-foreground space-y-2">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-1.5 rounded-full bg-accent" />
                      <span>Remote (US)</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-1.5 rounded-full bg-accent" />
                      <span>North GA Hubs</span>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1 pl-3">
                      {["Alpharetta", "Roswell", "Cumming", "Norcross", "Suwanee", "Duluth", "Dunwoody", "Sandy Springs", "Peachtree Corners"].map(city => (
                        <span key={city} className="text-[10px] bg-muted px-1.5 py-0.5 rounded text-muted-foreground/80">{city}</span>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-1.5 rounded-full bg-accent" />
                      <span>MARTA Accessible</span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </aside>

          {/* Job List */}
          <div className="lg:col-span-3">
            {passedReviewReport && (
              <Card className="mb-6 shadow-sm border-l-4 border-amber-500 bg-amber-50/50">
                <CardContent className="pt-6 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ClipboardCheck className="h-5 w-5 text-amber-700" />
                      <span className="text-sm font-bold uppercase tracking-wider text-amber-900">
                        Analyze Passed — Self-Improvement Review ({passedReviewReport.reviewedCount} Updated in Sheet)
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {passedReviewReport.aggregateRecommendation && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => copyToClipboard(passedReviewReport.aggregateRecommendation, "passed-agg")}
                          className="h-8 text-xs gap-1.5 bg-white"
                        >
                          {copiedKey === "passed-agg" ? <Check className="h-3.5 w-3.5 text-accent" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedKey === "passed-agg" ? "Copied" : "Copy Recommendation"}
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => setPassedReviewReport(null)} className="text-neutral-500">
                        Dismiss
                      </Button>
                    </div>
                  </div>

                  {passedReviewReport.message ? (
                    <p className="text-sm text-amber-900">{passedReviewReport.message}</p>
                  ) : (
                    <>
                      <div className="p-3.5 rounded-xl bg-white border border-amber-200 text-xs text-foreground leading-relaxed whitespace-pre-wrap">
                        {passedReviewReport.aggregateRecommendation}
                      </div>
                      <div className="space-y-2">
                        {passedReviewReport.results.map((item, idx) => (
                          <div key={idx} className="p-3 rounded-lg bg-white/90 border border-amber-200/70 text-xs space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-primary">{item.role} @ {item.company}</span>
                              <Badge variant="outline" className="text-[10px] border-accent/40 text-accent bg-accent/5">
                                Reviewed = TRUE
                              </Badge>
                            </div>
                            {item.userNote && (
                              <p className="text-foreground/90 bg-amber-100/60 px-2.5 py-1.5 rounded border border-amber-200">
                                <span className="font-bold uppercase tracking-wider text-[10px] mr-1.5 text-amber-950">Your Pass Reason:</span>
                                {item.userNote}
                              </p>
                            )}
                            <p className="text-muted-foreground">{item.reviewNote}</p>
                            <p className="text-amber-900 font-medium">Recommendation: {item.recommendation}</p>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            )}
            {ingestSuccess && (
              <Card className="mb-6 shadow-sm border-l-4 border-accent bg-accent/5">
                <CardContent className="flex items-start gap-4 pt-6">
                  <CheckCircle2 className="h-5 w-5 text-accent shrink-0 mt-0.5" />
                  <p className="text-sm text-foreground font-medium flex-1">{ingestSuccess}</p>
                  <Button variant="ghost" size="sm" onClick={() => setIngestSuccess(null)} className="text-neutral-500">Dismiss</Button>
                </CardContent>
              </Card>
            )}
            {ledgerError && (
              <Card className="mb-6 shadow-lg border-l-4 border-red-400 bg-red-50 border-l-red-500">
                <CardContent className="flex items-start gap-4 pt-6">
                  <AlertCircle className="h-6 w-6 text-red-600 shrink-0 mt-0.5" />
                  <div className="space-y-2 flex-1">
                    <p className="text-sm font-bold uppercase tracking-wider text-red-900">
                      Ledger Sync Issue
                    </p>
                    <p className="text-sm text-neutral-700 leading-relaxed font-medium">
                      {ledgerError}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setLedgerError(null)} className="text-neutral-500 hover:bg-black/5">Dismiss</Button>
                </CardContent>
              </Card>
            )}

            {error && (
              <Card className="mb-6 border-red-100 bg-red-50">
                <CardContent className="flex items-center gap-3 pt-6">
                  <AlertCircle className="h-5 w-5 text-red-600" />
                  <p className="text-sm text-red-800">{error}</p>
                  <Button variant="link" onClick={fetchJobs} className="ml-auto text-red-800 underline">Retry</Button>
                </CardContent>
              </Card>
            )}

            {view === 'cover-letter' ? (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setView(previousView)}
                    className="gap-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    {previousView === 'ledger' ? 'Back to Ledger' : 'Back to Scout'}
                  </Button>
                  {coverLetterDraft && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="text-xs font-semibold border-primary/25 text-primary bg-primary/5">
                        Resume: {coverLetterDraft.trackUsed} ({coverLetterDraft.resumeName})
                      </Badge>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={generatingCoverLetterKey === coverLetterDraft.jobKey}
                        onClick={() =>
                          handleGenerateCoverLetter(
                            {
                              jobKey: coverLetterDraft.jobKey,
                              company: coverLetterDraft.company,
                              role: coverLetterDraft.role,
                              location: coverLetterDraft.location,
                              description: coverLetterDraft.description,
                              summary: coverLetterDraft.summary,
                              link: coverLetterDraft.link,
                            },
                            coverLetterDraft.trackUsed === "Director" ? "IC" : "Director"
                          )
                        }
                        className="h-8 text-xs gap-1.5"
                      >
                        {generatingCoverLetterKey === coverLetterDraft.jobKey ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Switch to {coverLetterDraft.trackUsed === "Director" ? "IC" : "Director"} Resume
                      </Button>
                    </div>
                  )}
                </div>

                {generatingCoverLetterKey ? (
                  <Card className="p-10 border-border bg-white shadow-sm">
                    <div className="flex flex-col items-center text-center max-w-md mx-auto space-y-4">
                      <div className="h-12 w-12 rounded-2xl bg-primary/10 flex items-center justify-center">
                        <Loader2 className="h-6 w-6 animate-spin text-primary" />
                      </div>
                      <div className="space-y-1">
                        <h3 className="text-lg font-bold text-primary">
                          Drafting Cover Letter ({coverLetterElapsedSec}s)
                        </h3>
                        {pendingCoverLetterJob && (
                          <p className="text-sm font-medium text-foreground">
                            {pendingCoverLetterJob.role} @ {pendingCoverLetterJob.company}
                          </p>
                        )}
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          Tailoring a 1-page, bulleted letter from your{" "}
                          <strong>{pendingCoverLetterJob?.trackLabel || "Director"}</strong> resume. This model typically takes 15 to 35 seconds.
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleCancelCoverLetter}
                        className="text-xs"
                      >
                        Cancel
                      </Button>
                    </div>
                  </Card>
                ) : !coverLetterDraft ? (
                  <Card className="p-12 text-center border-dashed border-border/70 bg-muted/10">
                    <FileText className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
                    <h3 className="text-lg font-bold text-primary mb-1">
                      {coverLetterError ? "Cover Letter Generation Interrupted" : "No Cover Letter Generated Yet"}
                    </h3>
                    {coverLetterError ? (
                      <p className="text-sm text-red-700 max-w-md mx-auto mb-5">{coverLetterError}</p>
                    ) : (
                      <p className="text-sm text-muted-foreground max-w-md mx-auto mb-5">
                        Click <strong>Generate Cover Letter</strong> on any job card in Scout or Needs Review to create a tailored, single-page letter.
                      </p>
                    )}
                    <div className="flex flex-wrap justify-center gap-3">
                      {coverLetterError && pendingCoverLetterJob && (
                        <Button
                          size="sm"
                          onClick={() => handleGenerateCoverLetter(pendingCoverLetterJob, pendingCoverLetterJob.trackLabel)}
                        >
                          Retry Generation
                        </Button>
                      )}
                      <Button variant="outline" size="sm" onClick={() => setView('scout')}>
                        Go to Scout
                      </Button>
                      <Button variant="outline" size="sm" onClick={handlePullNeedsReview}>
                        Pull Up Needs Review
                      </Button>
                    </div>
                  </Card>
                ) : (
                  <Card className="border-border bg-white shadow-sm overflow-hidden">
                    <CardHeader className="border-b border-border/60 bg-muted/20 pb-4">
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                          <CardTitle className="text-xl font-bold text-primary">
                            {coverLetterDraft.role}
                          </CardTitle>
                          <CardDescription className="text-sm font-medium text-foreground/80 mt-0.5">
                            {coverLetterDraft.company}
                            {coverLetterDraft.location ? ` · ${coverLetterDraft.location}` : ""}
                          </CardDescription>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => handleSaveCoverLetterToDrive(false)}
                            disabled={savingCoverLetterDrive}
                            className="gap-1.5 bg-primary hover:bg-primary/90 text-white"
                          >
                            {savingCoverLetterDrive ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <FolderOpen className="h-3.5 w-3.5" />
                            )}
                            Save to Google Drive
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleDownloadCoverLetterPdf}
                            disabled={downloadingCoverLetterPdf}
                            className="gap-1.5 border-accent/30 text-accent hover:bg-accent/5"
                          >
                            {downloadingCoverLetterPdf ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            Download PDF
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleDownloadCoverLetterTxt}
                            className="gap-1.5"
                          >
                            <Download className="h-3.5 w-3.5" />
                            TXT
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => copyToClipboard(coverLetterDraft.coverLetterText, "cover-letter-text")}
                            className="gap-1.5"
                          >
                            {copiedKey === "cover-letter-text" ? (
                              <Check className="h-3.5 w-3.5 text-accent" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedKey === "cover-letter-text" ? "Copied" : "Copy"}
                          </Button>
                        </div>
                      </div>

                      {coverLetterSuccess && (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-accent/10 border border-accent/25 text-xs text-foreground">
                          <div className="flex items-center gap-2 font-medium">
                            <CheckCircle2 className="h-4 w-4 text-accent shrink-0" />
                            <span>{coverLetterSuccess.message}</span>
                          </div>
                          {coverLetterSuccess.driveLink && (
                            <a
                              href={coverLetterSuccess.driveLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-bold text-primary hover:underline flex items-center gap-1"
                            >
                              Open in Google Drive <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      )}

                      {coverLetterError && (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
                          <div className="flex items-center gap-2 font-medium">
                            <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
                            <span>{coverLetterError}</span>
                          </div>
                          {(coverLetterNeedsReauth || needsDriveAuth) && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => handleSaveCoverLetterToDrive(true)}
                              disabled={savingCoverLetterDrive}
                              className="h-7 text-xs bg-white border-red-300 text-red-900 hover:bg-red-100"
                            >
                              Reconnect & Save to Drive
                            </Button>
                          )}
                        </div>
                      )}
                    </CardHeader>

                    <CardContent className="p-6 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            <strong className="text-foreground">
                              {coverLetterDraft.coverLetterText.split(/\s+/).filter(Boolean).length}
                            </strong>{" "}
                            words (single-page target)
                          </span>
                          <span>·</span>
                          <span className={cn(
                            "font-medium",
                            /[—–]/.test(coverLetterDraft.coverLetterText) ? "text-amber-700" : "text-accent"
                          )}>
                            {/[—–]/.test(coverLetterDraft.coverLetterText)
                              ? "Em/en dash detected (auto-cleaned on export)"
                              : "0 em dashes"}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={generatingCoverLetterKey === coverLetterDraft.jobKey}
                          onClick={() =>
                            handleGenerateCoverLetter(
                              {
                                jobKey: coverLetterDraft.jobKey,
                                company: coverLetterDraft.company,
                                role: coverLetterDraft.role,
                                location: coverLetterDraft.location,
                                description: coverLetterDraft.description,
                                summary: coverLetterDraft.summary,
                                link: coverLetterDraft.link,
                              },
                              coverLetterDraft.trackUsed
                            )
                          }
                          className="h-7 text-xs gap-1"
                        >
                          {generatingCoverLetterKey === coverLetterDraft.jobKey ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          Regenerate
                        </Button>
                      </div>

                      <textarea
                        value={coverLetterDraft.coverLetterText}
                        onChange={(e) => {
                          const text = e.target.value;
                          setCoverLetterDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  coverLetterText: text,
                                  wordCount: text.split(/\s+/).filter(Boolean).length,
                                }
                              : prev
                          );
                        }}
                        rows={18}
                        className="w-full rounded-xl border border-border bg-neutral-50/50 p-6 text-sm leading-relaxed text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 font-sans resize-y"
                      />
                    </CardContent>
                  </Card>
                )}
              </div>
            ) : view === 'ledger' ? (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-2">
                  <div>
                    <h2 className="text-2xl font-bold text-primary">
                      {ledgerFilter === 'Needs Review' ? 'Needs Review Jobs' : 'Ledger History'}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {ledgerFilter === 'Needs Review'
                        ? 'Jobs currently marked "Needs Review" in your Google Sheet so you can pick up where you left off.'
                        : 'Comprehensive record of all analyzed and logged applications.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handlePopulateCompanyInfo(false)}
                      disabled={Boolean(populatingCompanyInfo)}
                      className="gap-1.5 border-primary/25 hover:bg-primary/5 text-primary"
                      title="Look up and fill missing Company Address and Company Website cells across the spreadsheet"
                    >
                      {populatingCompanyInfo === "missing" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Building2 className="h-3.5 w-3.5" />
                      )}
                      Populate Company Info
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handlePopulateCompanyInfo(true)}
                      disabled={Boolean(populatingCompanyInfo)}
                      className="gap-1.5 border-accent/35 hover:bg-accent/5 text-accent"
                      title="Re-lookup Company Address & Website for all rows using the current Company column (use after changing a recruiter to the actual employer)"
                    >
                      {populatingCompanyInfo === "all" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Refresh All Companies
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleAnalyzeUnreviewed("passed")}
                      disabled={analyzingPassed}
                      className="gap-1.5 border-amber-300/60 hover:bg-amber-50 text-amber-800"
                    >
                      {analyzingPassed ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardCheck className="h-3.5 w-3.5" />}
                      Analyze Passed
                    </Button>
                    <Badge variant="outline" className="w-fit border-primary/20 text-primary font-bold">
                      {ledgerFilter === 'All'
                        ? `${ledger.length} ENTRIES`
                        : `${ledger.filter(l => (l.status || 'Needs Review').trim().toLowerCase() === ledgerFilter.toLowerCase()).length} ${ledgerFilter.toUpperCase()}`}
                    </Badge>
                  </div>
                </div>

                {companyInfoNotice && (
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-accent/10 border border-accent/25 text-xs text-foreground">
                    <div className="flex items-center gap-2 font-medium">
                      <CheckCircle2 className="h-4 w-4 text-accent shrink-0" />
                      <span>{companyInfoNotice}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCompanyInfoNotice(null)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label="Dismiss notice"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {/* Status Filter Bar */}
                <div className="flex flex-wrap items-center gap-2">
                  {(['All', 'Needs Review', 'Applied', 'Passed', 'Rejected'] as const).map((statusOption) => {
                    const count =
                      statusOption === 'All'
                        ? ledger.length
                        : statusOption === 'Rejected'
                        ? ledger.filter(l => {
                            const st = (l.status || '').trim().toLowerCase();
                            return st === 'passed' || st === 'rejected' || l.score <= 60 || l.sourceSheet === 'Rejected Jobs';
                          }).length
                        : ledger.filter(l => (l.status || 'Needs Review').trim().toLowerCase() === statusOption.toLowerCase()).length;
                    const active = ledgerFilter === statusOption;
                    return (
                      <Button
                        key={statusOption}
                        type="button"
                        variant={active ? 'default' : 'outline'}
                        size="sm"
                        onClick={() => setLedgerFilter(statusOption)}
                        className="h-8 text-xs gap-1.5"
                      >
                        {statusOption}
                        <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full", active ? "bg-white/20 text-white" : "bg-muted text-muted-foreground")}>
                          {count}
                        </span>
                      </Button>
                    );
                  })}
                </div>
                
                {ledger.filter(l => ledgerFilter === 'All' || (l.status || 'Needs Review').trim().toLowerCase() === ledgerFilter.toLowerCase()).length === 0 ? (
                  <div className="text-center py-20 bg-muted/20 rounded-2xl border border-dashed border-border/50">
                    <Database className="h-10 w-10 text-muted-foreground/30 mx-auto mb-4" />
                    <p className="text-muted-foreground">
                      {ledgerFilter === 'All'
                        ? 'Your ledger is currently empty. Run a scout to populate it.'
                        : `No jobs found with status "${ledgerFilter}" in your Google Sheet.`}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {[...ledger]
                      .filter(l => {
                        if (ledgerFilter === 'All') return true;
                        const st = (l.status || '').trim().toLowerCase();
                        if (ledgerFilter === 'Rejected') {
                          return st === 'passed' || st === 'rejected' || l.score <= 60 || l.sourceSheet === 'Rejected Jobs';
                        }
                        return st === ledgerFilter.toLowerCase();
                      })
                      .sort((a, b) => {
                        if (ledgerFilter === 'Needs Review' && b.score !== a.score) {
                          return (b.score || 0) - (a.score || 0);
                        }
                        const dateA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
                        const dateB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
                        return dateB - dateA;
                      })
                      .map((entry, idx) => {
                        const rowKey = `${entry.sourceSheet || "Prospects"}_${entry.rowNumber || entry.hash || idx}`;
                        const isEditingCompany = editingCompanyRowKey === rowKey;
                        const isUpdatingCompany = updatingCompanyRowKey === rowKey;
                        return (
                        <Card key={rowKey} className="group overflow-hidden border-border transition-all hover:border-primary/30 bg-white shadow-sm">
                          <div className="flex flex-col md:flex-row">
                            <div className={cn(
                              "w-full md:w-32 p-6 flex flex-col items-center justify-center text-center border-b md:border-b-0 md:border-r border-border/50",
                              entry.score > 80 ? 'bg-accent/5' : entry.score > 60 ? 'bg-primary/5' : 'bg-muted/10'
                            )}>
                              <div className={cn(
                                "text-3xl font-black tracking-tighter mb-0",
                                entry.score > 80 ? 'text-accent' : 'text-primary'
                              )}>
                                {entry.score}
                              </div>
                              <div className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground/60">Fit</div>
                            </div>
                            <div className="flex-1 p-6">
                              <div className="flex justify-between items-start gap-3 mb-2">
                                <div className="min-w-0 flex-1">
                                  <h3 className="font-bold text-lg leading-tight">{entry.role}</h3>
                                  <p className="text-sm text-primary font-medium">{entry.company}</p>
                                  {(entry.companyAddress || entry.companyWebsite) && (
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-muted-foreground">
                                      {entry.companyAddress && (
                                        <span className="flex items-center gap-1">
                                          <MapPin className="h-3.5 w-3.5 text-primary/50 shrink-0" />
                                          {entry.companyAddress}
                                        </span>
                                      )}
                                      {entry.companyWebsite && (
                                        <a
                                          href={entry.companyWebsite}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="flex items-center gap-1 text-accent hover:underline font-medium"
                                        >
                                          <Globe className="h-3.5 w-3.5 shrink-0" />
                                          {entry.companyWebsite.replace(/^https?:\/\/(www\.)?/i, "")}
                                        </a>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <div className="text-right shrink-0">
                                  <div className="flex items-center justify-end gap-1.5">
                                    {entry.reviewed && (
                                      <Badge variant="outline" className="text-[10px] border-accent/40 text-accent bg-accent/5">
                                        Reviewed
                                      </Badge>
                                    )}
                                    <Badge variant={entry.status === 'Applied' ? 'default' : 'outline'} className={cn(
                                      "text-[10px] font-bold uppercase tracking-widest",
                                      entry.status === 'Applied' && "bg-accent hover:bg-accent border-none"
                                    )}>
                                      {entry.status || 'Needs Review'}
                                    </Badge>
                                  </div>
                                  <p className="text-[10px] text-muted-foreground mt-1 uppercase font-medium">
                                    {entry.timestamp ? new Date(entry.timestamp).toLocaleDateString() : 'Unknown Date'}
                                  </p>
                                </div>
                              </div>

                              {isEditingCompany && (
                                <div className="mb-3 p-3 rounded-xl bg-muted/40 border border-border flex flex-col sm:flex-row sm:items-center gap-2">
                                  <div className="flex-1">
                                    <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                                      Actual Employer Name (replaces recruiter & refreshes Address + Website)
                                    </label>
                                    <Input
                                      value={editingCompanyName}
                                      onChange={(e) => setEditingCompanyName(e.target.value)}
                                      placeholder="Enter actual company name..."
                                      className="h-8 text-xs bg-white"
                                      disabled={isUpdatingCompany}
                                    />
                                  </div>
                                  <div className="flex items-center gap-1.5 sm:self-end">
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={isUpdatingCompany || !editingCompanyName.trim()}
                                      onClick={() => handleUpdateSingleRowCompany(entry, editingCompanyName)}
                                      className="h-8 text-xs gap-1.5"
                                    >
                                      {isUpdatingCompany ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <RefreshCw className="h-3.5 w-3.5" />
                                      )}
                                      Save & Lookup
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      disabled={isUpdatingCompany}
                                      onClick={() => {
                                        setEditingCompanyRowKey(null);
                                        setEditingCompanyName("");
                                      }}
                                      className="h-8 px-2 text-xs"
                                    >
                                      Cancel
                                    </Button>
                                  </div>
                                </div>
                              )}

                              <p className="text-xs text-muted-foreground line-clamp-2 italic border-l-2 border-primary/10 pl-3 mb-3">"{entry.summary}"</p>
                              {entry.missedReason && (
                                <div className="bg-amber-50/50 p-2 rounded-lg border border-amber-100 mb-3">
                                  <p className="text-[10px] text-amber-700 leading-relaxed font-medium">
                                    <span className="font-bold uppercase tracking-widest mr-1">Missed Check:</span>
                                    {entry.missedReason}
                                  </p>
                                </div>
                              )}
                              {entry.reviewNotes && (
                                <div className="bg-primary/5 p-2 rounded-lg border border-primary/15 mb-3">
                                  <p className="text-[10px] text-primary leading-relaxed font-medium">
                                    <span className="font-bold uppercase tracking-widest mr-1">Review Notes:</span>
                                    {entry.reviewNotes}
                                  </p>
                                </div>
                              )}
                              <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
                                <div className="flex items-center gap-2">
                                  {entry.compensation && (
                                    <Badge variant="outline" className="text-[10px] font-bold border-accent/30 text-accent bg-accent/5">
                                      {entry.compensation}
                                    </Badge>
                                  )}
                                  {entry.fitType && (
                                    <Badge variant="secondary" className="text-[10px] font-bold uppercase bg-muted border-none">
                                      {entry.fitType}
                                    </Badge>
                                  )}
                                  {entry.jobType && (
                                    <Badge variant="outline" className="text-[10px] font-semibold">
                                      {entry.jobType}
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  {entry.rowNumber && (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      disabled={Boolean(updatingCompanyRowKey) || Boolean(populatingCompanyInfo)}
                                      onClick={() => {
                                        if (isEditingCompany) {
                                          setEditingCompanyRowKey(null);
                                          setEditingCompanyName("");
                                        } else {
                                          setEditingCompanyRowKey(rowKey);
                                          setEditingCompanyName(entry.company || "");
                                        }
                                      }}
                                      className="h-8 text-xs gap-1.5"
                                      title="Change recruiter to actual company and re-lookup Company Address & Website"
                                    >
                                      {isUpdatingCompany ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Pencil className="h-3.5 w-3.5" />
                                      )}
                                      Update Company Info
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={generatingCoverLetterKey === (entry.hash || `${entry.company}_${entry.role}`)}
                                    onClick={() =>
                                      handleGenerateCoverLetter({
                                        jobKey: entry.hash || `${entry.company}_${entry.role}`,
                                        company: entry.company,
                                        role: entry.role,
                                        summary: entry.summary,
                                        link: entry.link,
                                        fitType: entry.fitType,
                                      })
                                    }
                                    className="h-8 text-xs gap-1.5 border-primary/25 text-primary hover:bg-primary/5"
                                  >
                                    {generatingCoverLetterKey === (entry.hash || `${entry.company}_${entry.role}`) ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <FileText className="h-3.5 w-3.5" />
                                    )}
                                    Generate Cover Letter
                                  </Button>
                                  <a 
                                    href={entry.link} 
                                    target="_blank" 
                                    rel="noopener noreferrer"
                                    className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                                  >
                                    View Job <ExternalLink className="h-3 w-3" />
                                  </a>
                                </div>
                              </div>
                            </div>
                          </div>
                        </Card>
                        );
                      })
                    }
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-6">
                {lastScoutRun && (
                  <Card className="border-border bg-gradient-to-r from-primary/5 via-white to-accent/5 p-4 sm:p-5 shadow-sm">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="p-2 rounded-xl bg-primary/10 text-primary mt-0.5">
                          <Clock className="h-5 w-5" />
                        </div>
                        <div>
                          <h3 className="text-sm font-bold text-primary">Last Scout Run: {lastScoutRun.timestamp}</h3>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Period = {lastScoutRun.period === 'qdr:d' ? 'Today' : lastScoutRun.period === 'qdr:w' ? '1 Week' : '1 Month'}; Sort = {lastScoutRun.sort}; Depth = {lastScoutRun.depth}; Query = "{lastScoutRun.query.slice(0, 35)}..."
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="text-xs font-bold border-primary/20 text-primary bg-white">
                          {lastScoutRun.analyzedCount} Jobs Analyzed
                        </Badge>
                        <Badge variant="outline" className="text-xs font-bold border-red-300 text-red-800 bg-red-50">
                          {lastScoutRun.rejectedCount} Rejected
                        </Badge>
                        <Badge variant="outline" className="text-xs font-bold border-accent/30 text-accent bg-accent/5">
                          {lastScoutRun.reportedCount} Reported / Synced
                        </Badge>
                      </div>
                    </div>
                  </Card>
                )}

                {analysisError && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    <div className="flex items-center gap-2 font-medium">
                      <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                      <span>{analysisError}</span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleReanalyzeJobs(true)}
                      disabled={analyzing || loading}
                      className="h-7 text-xs gap-1.5 bg-white border-amber-300 text-amber-900 hover:bg-amber-100"
                    >
                      {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                      Retry Failed Jobs
                    </Button>
                  </div>
                )}

                {scoutStats && !loading && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-muted/30 border border-border/60 text-xs text-muted-foreground">
                    <span>
                      Google Jobs returned <strong className="text-foreground">{scoutStats.rawCount}</strong> listings ({searchDepth} depth/region) →{" "}
                      <strong className="text-foreground">{scoutStats.afterServerFilter}</strong> after duplicates/construction/HireVector filters →{" "}
                      <strong className="text-foreground">{scoutStats.afterDedup}</strong> new (not already in your Google Sheet).
                    </span>
                    {jobs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground bg-white border border-border rounded-md px-2 h-7">
                          <span className="uppercase tracking-wider text-[10px]">Hydrogen:</span>
                          <select
                            value={batchThinkingLevel}
                            onChange={(e) => setBatchThinkingLevel(e.target.value as ThinkingLevelOption)}
                            disabled={analyzing || loading}
                            className="bg-transparent text-xs font-semibold text-foreground focus:outline-none cursor-pointer"
                            aria-label="Batch Hydrogen Thinking Level"
                          >
                            {THINKING_LEVEL_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        {jobs.some(j => !j.analysis || j.analysis.failed) && !analyzing && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleReanalyzeJobs(true)}
                            disabled={analyzing || loading}
                            className="h-7 text-xs gap-1.5 border-amber-300 text-amber-800 bg-amber-50/70 hover:bg-amber-100"
                          >
                            <RefreshCw className="h-3 w-3" />
                            Retry Failed ({jobs.filter(j => !j.analysis || j.analysis.failed).length})
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleReanalyzeJobs(false)}
                          disabled={analyzing || loading}
                          className="h-7 text-xs gap-1.5 border-primary/25 text-primary bg-white hover:bg-primary/5"
                        >
                          {analyzing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                          Reanalyze Jobs ({jobs.length})
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {(jobs.length === 0 || jobs.every(job => {
                  const jobLink = `https://www.google.com/search?q=${encodeURIComponent(job.title + " " + job.company_name)}`;
                  const jobKey = normalizeJobKey(job.title, job.company_name, jobLink);
                  return initialSyncedLinks.has(jobLink.toLowerCase()) || initialSyncedKeys.has(jobKey);
                })) && !loading && !error && (
                  <div className="flex flex-col items-center justify-center py-20 text-center bg-muted/10 rounded-3xl border border-dashed border-border/50">
                    <div className="mb-4 rounded-full bg-neutral-100 p-4">
                      <Search className="h-8 w-8 text-neutral-400" />
                    </div>
                    <h3 className="text-lg font-semibold">Ready to Scout</h3>
                    <p className="text-neutral-500 max-w-xs mx-auto mb-4">Michael, select your search depth and hit "Scout Jobs" to find your next elite leadership match.</p>
                    {ledger.length > 0 && (
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {ledger.filter(l => l.status?.trim().toLowerCase() === "needs review").length > 0 && (
                          <Button variant="default" size="sm" onClick={handlePullNeedsReview} disabled={loadingNeedsReview} className="gap-1.5">
                            <Clock className="h-3.5 w-3.5" />
                            Pull Up {ledger.filter(l => l.status?.trim().toLowerCase() === "needs review").length} Needs Review
                          </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={() => { setLedgerFilter('All'); setView('ledger'); }}>
                          View {ledger.length} Synced Jobs
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {loading ? (
                   Array.from({ length: 3 }).map((_, i) => (
                    <Card key={i} className="overflow-hidden border-border bg-white shadow-sm">
                      <div className="flex flex-col md:flex-row">
                        <div className="w-full md:w-32 p-6 flex items-center justify-center bg-neutral-50 border-b md:border-b-0 md:border-r border-neutral-100">
                          <Skeleton className="h-10 w-10 rounded-full" />
                        </div>
                        <div className="flex-1 p-6 space-y-3">
                          <Skeleton className="h-6 w-1/3" />
                          <Skeleton className="h-4 w-1/4" />
                          <Skeleton className="h-20 w-full" />
                        </div>
                      </div>
                    </Card>
                  ))
                ) : jobs.length > 0 ? (
                  <AnimatePresence mode="popLayout">
                    {[...jobs]
                      .filter(job => {
                        const jobLink = `https://www.google.com/search?q=${encodeURIComponent(job.title + " " + job.company_name)}`;
                        const jobKey = normalizeJobKey(job.title, job.company_name, jobLink);
                        
                        // 1. Hide if it was ALREADY in the ledger BEFORE this search started
                        // This prevents "flickering" or items disappearing as they sync.
                        if (initialSyncedLinks.has(jobLink.toLowerCase()) || initialSyncedKeys.has(jobKey)) return false;

                      // 2. Client-side location filter
                      const loc = job.location.toLowerCase();
                      const desc = (job.description || "").toLowerCase();
                      const title = job.title.toLowerCase();
                      const isRemote =
                        loc.includes("remote") ||
                        loc.includes("anywhere") ||
                        title.includes("remote") ||
                        desc.includes("work from home") ||
                        desc.includes("remote ok") ||
                        desc.includes("fully remote") ||
                        desc.includes("100% remote") ||
                        Boolean(job.detected_extensions?.work_from_home);

                      // Construction filter
                      if (title.includes("construction") || desc.includes("construction")) return false;

                      // Improved GA check: look for "georgia", " ga", or ", ga" in location OR description
                      const gaKeywords = [
                        "georgia", " ga ", ", ga", "atlanta", "cumming", "ga based", 
                        "alpharetta", "roswell", "suwanee", "norcross", "johns creek", 
                        "milton", "duluth", "dunwoody", "sandy springs", "peachtree corners", 
                        "marietta", "smyrna", "decatur", "lawrenceville", "buford"
                      ];
                      const containsGA = gaKeywords.some(kw => loc.includes(kw) || desc.includes(kw));
                      
                      if (!isRemote && !containsGA) return false;
                      
                      return true;
                    })
                    .sort((a, b) => {
                      const scoreA = a.analysis?.score ?? -1;
                      const scoreB = b.analysis?.score ?? -1;
                      if (scoreA !== scoreB) return scoreB - scoreA;
                      return 0;
                    })
                    .map((job, index) => {
                      const jobLink = `https://www.google.com/search?q=${encodeURIComponent(job.title + " " + job.company_name)}`.trim().toLowerCase();
                      return (
                        <motion.div
                          key={job.job_id || index}
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, scale: 0.95 }}
                          transition={{ duration: 0.2 }}
                        >
                      <Card className="group overflow-hidden border-border transition-all hover:border-primary/30 hover:shadow-xl hover:shadow-primary/5 bg-white">
                        <div className="flex flex-col md:flex-row">
                          {/* Analysis Sidebar */}
                          <div className={cn(
                            "w-full md:w-48 p-6 flex flex-col items-center justify-center text-center border-b md:border-b-0 md:border-r border-border/50 transition-colors",
                            job.analysis?.failed
                              ? 'bg-amber-50/70'
                              : job.analysis
                                ? (job.analysis.score > 80 ? 'bg-accent/10' : job.analysis.score > 60 ? 'bg-primary/5' : 'bg-muted/30')
                                : 'bg-muted/30'
                          )}>
                            {job.analysis?.failed ? (
                              <div className="flex flex-col items-center gap-2">
                                <AlertCircle className="h-6 w-6 text-amber-600" />
                                <span className="text-[10px] font-bold text-amber-800 uppercase tracking-widest">Analysis Failed</span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={analyzing || reanalyzingJobId === job.job_id}
                                  onClick={() => handleReanalyzeSingleJob(job)}
                                  className="mt-1 h-7 text-[11px] gap-1 bg-white border-amber-300 text-amber-900 hover:bg-amber-100"
                                >
                                  <RefreshCw className="h-3 w-3" /> Retry
                                </Button>
                              </div>
                            ) : job.analysis ? (
                              <>
                                <div className={cn(
                                  "text-4xl font-black tracking-tighter mb-1",
                                  job.analysis.score > 80 ? 'text-accent' : 'text-primary'
                                )}>
                                  {job.analysis.score}
                                </div>
                                <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/60 mb-4">Fit Score</div>
                                <Badge variant="outline" className="text-[10px] uppercase tracking-tighter bg-white font-bold border-primary/20 text-primary">
                                  {job.analysis.fitType}
                                </Badge>
                                {job.analysis.thinkingLevel && (
                                  <div className="mt-2 text-[10px] font-medium text-muted-foreground tracking-wide">
                                    Hydrogen · {job.analysis.thinkingLevel}
                                  </div>
                                )}
                                {job.isSynced && (
                                  <div className="mt-2.5 flex items-center gap-1 text-[10px] font-bold text-accent uppercase tracking-wider">
                                    <Database className="h-3 w-3" /> Synced
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="flex flex-col items-center gap-2">
                                <Loader2 className="h-6 w-6 animate-spin text-primary/30" />
                                <span className="text-[10px] font-bold text-muted-foreground/40 uppercase tracking-widest">Analyzing</span>
                              </div>
                            )}
                          </div>

                          {/* Content */}
                          <div className="flex-1 p-6">
                            <div className="flex flex-col md:flex-row justify-between items-start gap-4 mb-4">
                              <div>
                                <CardTitle className="text-xl font-bold mb-1 group-hover:text-primary transition-colors">
                                  {job.title}
                                </CardTitle>
                                <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                                  <span className="flex items-center gap-1 font-semibold text-foreground">
                                    <Building2 className="h-4 w-4 text-primary/60" /> {job.company_name}
                                  </span>
                                  <span className="flex items-center gap-1">
                                    <MapPin className="h-4 w-4 text-primary/60" /> {job.location}
                                  </span>
                                </div>
                                {(job.analysis?.companyAddress || job.analysis?.companyWebsite) && (
                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-muted-foreground">
                                    {job.analysis?.companyAddress && (
                                      <span className="flex items-center gap-1">
                                        <Building2 className="h-3.5 w-3.5 text-primary/40 shrink-0" />
                                        {job.analysis.companyAddress}
                                      </span>
                                    )}
                                    {job.analysis?.companyWebsite && (
                                      <a
                                        href={job.analysis.companyWebsite}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="flex items-center gap-1 text-accent hover:underline font-medium"
                                      >
                                        <Globe className="h-3.5 w-3.5 shrink-0" />
                                        {job.analysis.companyWebsite.replace(/^https?:\/\/(www\.)?/i, "")}
                                      </a>
                                    )}
                                  </div>
                                )}
                              </div>
                              {job.thumbnail && (
                                <img 
                                  src={job.thumbnail} 
                                  alt={job.company_name} 
                                  className="h-12 w-12 rounded-xl object-contain border border-border p-1.5 bg-white shadow-sm"
                                  referrerPolicy="no-referrer"
                                />
                              )}
                            </div>

                            {job.analysis && (
                              <div className={cn(
                                "mb-4 p-4 rounded-xl border text-sm leading-relaxed relative overflow-hidden",
                                job.analysis.failed
                                  ? "bg-amber-50/60 border-amber-200 text-amber-900 not-italic"
                                  : "bg-muted/30 border-border/50 italic text-foreground/80"
                              )}>
                                <div className={cn("absolute left-0 top-0 bottom-0 w-1", job.analysis.failed ? "bg-amber-400" : "bg-primary/20")} />
                                {job.analysis.failed ? job.analysis.summary : `"${job.analysis.summary}"`}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-4 mt-6 pt-4 border-t border-border/50">
                              <div className="flex flex-wrap gap-2">
                                {job.analysis?.compensation && (
                                  <Badge variant="outline" className="text-[10px] font-bold border-accent/30 text-accent bg-accent/5">
                                    {job.analysis.compensation}
                                  </Badge>
                                )}
                                {job.analysis?.jobType && !job.analysis?.failed && (
                                  <Badge variant="outline" className="text-[10px] font-bold border-primary/20 text-primary">
                                    {job.analysis.jobType}
                                  </Badge>
                                )}
                                {job.detected_extensions?.schedule_type && (
                                  <Badge variant="secondary" className="bg-secondary/50 text-primary text-[10px] font-bold border-none">
                                    {job.detected_extensions.schedule_type}
                                  </Badge>
                                )}
                                <Badge variant="secondary" className="bg-muted text-muted-foreground text-[10px] font-bold border-none">
                                  {job.via}
                                </Badge>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <div className="flex items-center rounded-md border border-border bg-white overflow-hidden h-8">
                                  <select
                                    value={cardThinkingLevels[job.job_id] ?? "HIGH"}
                                    onChange={(e) =>
                                      setCardThinkingLevels((prev) => ({
                                        ...prev,
                                        [job.job_id]: e.target.value as ThinkingLevelOption,
                                      }))
                                    }
                                    disabled={analyzing || reanalyzingJobId === job.job_id}
                                    className="h-full bg-muted/30 px-2 text-xs font-medium text-foreground focus:outline-none cursor-pointer border-r border-border"
                                    title="Select Gemini 4 Hydrogen thinking level for reanalyzing this job"
                                    aria-label="Job Reanalysis Thinking Level"
                                  >
                                    {THINKING_LEVEL_OPTIONS.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.value === "LOW"
                                          ? "Low"
                                          : opt.value === "MEDIUM"
                                            ? "Medium"
                                            : opt.value === "HIGH"
                                              ? "High"
                                              : "XHigh"}
                                      </option>
                                    ))}
                                  </select>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={analyzing || reanalyzingJobId === job.job_id}
                                    onClick={() => handleReanalyzeSingleJob(job)}
                                    className="h-8 rounded-none px-2.5 text-xs gap-1.5 hover:bg-primary/5"
                                    title={`Re-run Hydrogen (${cardThinkingLevels[job.job_id] ?? "HIGH"}) analysis for this job`}
                                  >
                                    {reanalyzingJobId === job.job_id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <RefreshCw className="h-3.5 w-3.5" />
                                    )}
                                    Reanalyze
                                  </Button>
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={generatingCoverLetterKey === job.job_id}
                                  onClick={() =>
                                    handleGenerateCoverLetter({
                                      jobKey: job.job_id,
                                      company: job.company_name,
                                      role: job.title,
                                      location: job.location,
                                      description: job.description,
                                      summary: job.analysis?.summary,
                                      link: jobLink,
                                      fitType: job.analysis?.fitType,
                                    })
                                  }
                                  className="h-8 text-xs gap-1.5 border-primary/25 text-primary hover:bg-primary/5"
                                >
                                  {generatingCoverLetterKey === job.job_id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <FileText className="h-3.5 w-3.5" />
                                  )}
                                  Generate Cover Letter
                                </Button>
                                <a 
                                  href={jobLink} 
                                  target="_blank" 
                                  rel="noopener noreferrer"
                                  className={cn(
                                    buttonVariants({ variant: "ghost", size: "sm" }), 
                                    "gap-1 text-xs font-bold uppercase tracking-wider hover:bg-primary hover:text-white transition-all rounded-lg"
                                  )}
                                >
                                  Details <ChevronRight className="h-4 w-4" />
                                </a>
                              </div>
                            </div>
                          </div>
                        </div>
                      </Card>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            ) : null}
          </div>
        )}
      </div>
    </div>
  </main>

      {/* Missing Company / Compensation Modal for Manual Ingest & Log */}
      {pendingManualIngest && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-ingest-modal-title"
        >
          <Card className="w-full max-w-lg border-border bg-white shadow-2xl">
            <CardHeader className="pb-3 border-b border-border/60">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle id="manual-ingest-modal-title" className="text-lg font-bold text-primary flex items-center gap-2">
                    <Building2 className="h-5 w-5 text-accent" />
                    Complete Missing Job Details
                  </CardTitle>
                  <CardDescription className="text-xs mt-1">
                    {pendingManualIngest.missingCompany && pendingManualIngest.missingCompensation
                      ? "Company name and compensation weren't found on the job page. Enter them below before logging."
                      : pendingManualIngest.missingCompany
                        ? "The employer name wasn't found on the job page. Enter it below so we can pull the company website and address."
                        : "Compensation wasn't listed on the job page. Add it below if you know it, or leave blank to log as undisclosed."}
                  </CardDescription>
                </div>
                <button
                  type="button"
                  onClick={() => !submittingManualIngest && setPendingManualIngest(null)}
                  disabled={submittingManualIngest}
                  className="text-muted-foreground hover:text-foreground p-1 rounded-md"
                  aria-label="Close modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </CardHeader>
            <form onSubmit={handleConfirmManualIngest}>
              <CardContent className="space-y-4 pt-4">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">
                    Role Title
                  </label>
                  <Input
                    value={pendingManualIngest.titleInput}
                    onChange={(e) =>
                      setPendingManualIngest((prev) =>
                        prev ? { ...prev, titleInput: e.target.value } : null
                      )
                    }
                    placeholder="e.g. Director of AI Architecture"
                    disabled={submittingManualIngest}
                    className="h-9 text-sm"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-foreground">
                      Company Name <span className="text-red-500">*</span>
                    </label>
                    {pendingManualIngest.missingCompany && (
                      <span className="text-[11px] font-semibold text-amber-700">
                        Not found in posting
                      </span>
                    )}
                  </div>
                  <Input
                    value={pendingManualIngest.companyInput}
                    onChange={(e) =>
                      setPendingManualIngest((prev) =>
                        prev ? { ...prev, companyInput: e.target.value } : null
                      )
                    }
                    placeholder="e.g. Booz Allen Hamilton"
                    autoFocus={pendingManualIngest.missingCompany}
                    required
                    disabled={submittingManualIngest}
                    className={cn(
                      "h-9 text-sm",
                      pendingManualIngest.missingCompany && !pendingManualIngest.companyInput.trim()
                        ? "border-amber-400 focus-visible:ring-amber-400"
                        : ""
                    )}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-foreground">
                      Compensation
                    </label>
                    {pendingManualIngest.missingCompensation && (
                      <span className="text-[11px] font-semibold text-amber-700">
                        Not disclosed in posting
                      </span>
                    )}
                  </div>
                  <Input
                    value={pendingManualIngest.compensationInput}
                    onChange={(e) =>
                      setPendingManualIngest((prev) =>
                        prev ? { ...prev, compensationInput: e.target.value } : null
                      )
                    }
                    placeholder="e.g. $210k - $240k or $150/hr (leave blank if undisclosed)"
                    autoFocus={!pendingManualIngest.missingCompany && pendingManualIngest.missingCompensation}
                    disabled={submittingManualIngest}
                    className={cn(
                      "h-9 text-sm",
                      pendingManualIngest.missingCompensation && !pendingManualIngest.compensationInput.trim()
                        ? "border-amber-400 focus-visible:ring-amber-400"
                        : ""
                    )}
                  />
                </div>

                <div className="flex items-start gap-2 rounded-xl bg-muted/40 border border-border/60 p-3 text-xs text-muted-foreground">
                  <Globe className="h-4 w-4 text-accent shrink-0 mt-0.5" />
                  <span>
                    When you save, we&apos;ll automatically pull the official{" "}
                    <strong className="text-foreground">Company Website</strong> and{" "}
                    <strong className="text-foreground">Company Address</strong> for{" "}
                    <strong className="text-foreground">
                      {pendingManualIngest.companyInput.trim() || "this company"}
                    </strong>{" "}
                    and log the application to your Google Sheet.
                  </span>
                </div>
              </CardContent>
              <CardFooter className="flex items-center justify-end gap-2 pt-3 border-t border-border/60">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submittingManualIngest}
                  onClick={() => setPendingManualIngest(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={submittingManualIngest || !pendingManualIngest.companyInput.trim()}
                  className="bg-accent hover:bg-accent/90 text-white gap-1.5"
                >
                  {submittingManualIngest ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Looking up website & saving...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Save & Log Application
                    </>
                  )}
                </Button>
              </CardFooter>
            </form>
          </Card>
        </div>
      )}

      {/* Footer */}
      <footer className="mt-20 border-t border-neutral-200 bg-white py-12">
        <div className="mx-auto max-w-7xl px-4 text-center sm:px-6 lg:px-8">
          <p className="text-sm text-neutral-500">
            &copy; {new Date().getFullYear()} CareerScout. Personalized for Michael Paul Ponder.
          </p>
        </div>
      </footer>
    </div>
  );
}
