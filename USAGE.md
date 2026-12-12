# Static SEO Optimizer V1
保守壓縮 HTML、移除 generator meta、檢查 Title、Description、Canonical、Open Graph、JSON-LD。警告僅報告，不自動修正。保留 CSS、JS、圖片、Sitemap、GA4。
1. Staatic Retain Files/Directories 保留 .github/、CNAME、.nojekyll。
2. 將 examples/seo.yml 複製至網站的 .github/workflows/seo.yml，修改 site-url。
3. GitHub Settings > Pages > Source 選 GitHub Actions。
4. 手動 Run workflow，檢查 Summary 及網站互動。
目前使用 main，正式使用建議將 workflow 與 optimizer checkout 一起固定至經測試的版本。測試站應避免被索引。正式網域須重新設定 Staatic Destination URL。

## V1.1
移除完全相同的單值 Open Graph / Twitter metadata、generator、RSD 與 WLW discovery links。不同內容的社群 metadata 保留並警告；多圖 Open Graph 保留。404 頁面允許缺少 canonical。Emoji loader 僅統計，不移除；CSS、JS、REST API links、shortlink 與圖片保留。報告分類統計全部警告，列出前 100 個例子。

## V1.1.1
單值社群 metadata 若 head 存在一致、非空且無額外屬性的值，移除 body 對應的純社群 meta，分別統計相同及衝突項目。保留 head 衝突、額外屬性、圖片群組與其他 SEO 宣告。

## V1.2
Lightning CSS and Terser optimize external .css and .js files only when output is smaller. JS compression and mangling are disabled; inline scripts/styles are unchanged by the new asset pass. Skip minified names, tracking/jquery names, sourceMappingURL files, and all CSS/JS if any HTML integrity attribute is found. On minifier error copy original bytes and report warning. Preserve paths; no bundling or unused-code removal. OPTIMIZE_CSS=false / OPTIMIZE_JS=false disable respective asset passes when set in the Node process environment. These are not yet reusable workflow inputs. Test browser interactions before production deployment.

## V1.2.1
Supersedes the V1.2 global SRI guard: resolve static HTML integrity URLs against the page and base href. External HTTP(S) origins are counted and left untouched; same-origin files inside the deployment prefix are protected individually. Missing, ambiguous or unresolved references retain the global fallback. Reports include external/local/unresolved counts and unique protected files. Dynamic runtime integrity references are not analyzed.

## V1.3
Sharp optimizes same-format images without resizing or renaming. JPEG quality 85 (lossy); PNG, WebP and AVIF use lossless encoding. GIF/SVG, files below 10 KiB, animated/multipage, non-sRGB/non-8-bit, metadata/profile/orientation and integrity-protected files are preserved. Output dimensions, format and alpha are checked; only smaller outputs are accepted. Failures retain original bytes. OPTIMIZE_IMAGES=false disables the image pass in the Node environment (not yet a workflow input). Reports include per-format counts, bytes and skip reasons. Review JPEG visual quality before production.

## V1.3.1
Reusable workflow inputs: image-mode (safe/default, balanced, aggressive), optimize-images, optimize-css, optimize-js, deploy-pages (boolean, default true). Safe retains V1.3 encoding policy; balanced JPEG 82/WebP 82/AVIF 60 with lossless PNG; aggressive JPEG 75/WebP 75/AVIF 45 and PNG palette up to 256 colors (lossy). All existing metadata, size, SRI and fallback checks remain. Invalid modes fail before processing. deploy-pages: false builds and uploads a Pages artifact without deploying. Existing callers need no changes. Review lossy image quality before production; no automatic perceptual quality metric. Source files are never overwritten.

## V1.4
Offline technical SEO audit of generated dist: root sitemap*.xml and robots Sitemap directives, recursive local XML sitemap indexes, URL scope/existence/duplicates, noindex and canonical mismatch, static HTML href/src references and anchor IDs. check-sitemap and check-links default true. Issues are advisory and separate from optimizer warnings; full JSON artifact seo-audit is outside deployed site. External URLs are counted but never fetched. Extensionless HTML and directory indexes are treated as potential local routes, not verified HTTP responses. XML parsing is tolerant, not XSD validation. No JS-generated links, srcset, CSS URLs, HTTP redirects/status, robots disallow evaluation or compressed sitemap support. Existing callers need no changes.

## V1.5
Lighthouse mobile lab comparison of raw website and optimized dist homepage via local HTTP server preserving site-url path prefix. lighthouse-check defaults true; lighthouse-runs defaults 3 (1–5). Reports uploaded as lighthouse-report artifact with JSON, HTML and median summary. Audit failures are advisory and do not block deployment. No public report upload. Absolute production URLs and external resources may hit live hosts; local server is not production CDN and scores are not field CWV. Manual no-deploy runs supported.

## V1.5.1
Deep diagnostics retain Lighthouse audit details and network/domain data in diagnostics.json. lighthouse-pages: auto selects homepage and up to two heuristic listing/article paths; or comma-separated relative paths (max 5, empty path means homepage). lighthouse-modes: mobile,desktop (default both). Existing lighthouse-runs default 3 per page/device/version. Reports include per-group medians, successful counts and failed runs. Missing audits are explicitly listed in JSON. Navigation-only unused code estimates are not deletion instructions. Local simulation limitations remain; diagnostics may contain URLs and DOM snippets. No site modifications.

## V1.5.2
Lighthouse serves website/ and dist/ independently, rewriting deployment-prefix absolute and protocol-relative URLs in text responses only. Source files and deployment artifacts are unchanged. resource-isolation.json records per-run local/external counts, live-site leaks, missing resources, served file paths and SHA-256 hashes before/after response rewriting. Runs with detected live-site leaks, missing local resources or unavailable network audit are excluded from medians. Third-party traffic remains live. Other site aliases, dynamically constructed URLs, browser execution errors and SRI changes are not fully covered; inspect full reports. Lighthouse remains nonblocking for deployment.

## V1.5.3
Local GET/POST /cdn-cgi/rum receives HTTP 204 without forwarding telemetry. Verification accepts only the recorded mock endpoint with observed 204; all other resource checks remain unchanged. Mocked requests are counted separately. summary.json rawRows and diagnostics.json retain metrics and diagnostics for isolation-invalid runs with valid=false; medians use verified rows only. Runtime failures may have no metrics. Production files are unchanged.

## V1.6
lcp-mode: audit (default), safe (apply), off. Static first-section heuristics, single candidate only; local raster URLs validated; existing high priority/preloads, base/CSP, integrity uncertainty, picture, slider and ambiguous candidates skipped. Responsive width srcset requires sizes and all local files. Inline background-image URL only; external CSS and slider backgrounds not inferred. Safe adds one preload and image fetchpriority, changes explicit lazy to eager. Audit records candidates without changing HTML. lcp-report.json is included in seo-audit artifact. No actual viewport measurement; validate with Lighthouse and browser before deployment.

## V1.6.1
Candidate-level priority, exact Bricks ID and initial Splide/Swiper slide detection (explicit JSON configuration, start zero, one slide per view), linked local CSS and inline style parsing via PostCSS. Only simple URL backgrounds and simple width media conditions are supported; ambiguous rules and conflicting existing preloads are skipped. Existing high priority on unrelated images no longer blocks the entire page. No slider JS or lazy loader changes. Static heuristics do not reproduce the full CSS cascade or runtime viewport; validate in Lighthouse and browser. Audit remains default.

## V1.6.2
Safe mode restores validated Bricks SVG-placeholder data-src/data-srcset/data-sizes for the single LCP candidate, removes bricks-lazy-hidden only on its ancestor chain within the first section, and adds a fixed-height initial Splide CSS fallback for explicit uniform pixel heights. Audit reports proposed changes only. Autoplay is diagnosed but unchanged pending runtime validation. Render safety report includes median LCP phases and CLS; Safe deployment requires Lighthouse and blocks on failed isolation or incomplete CLS data, after CLS >0.1 or increase >0.02. This is a sampled lab gate, not a visual regression guarantee. Audit deployment behavior unchanged.

## V1.6.3
render-experiment: preload (default), reveal, first-paint, autoplay. Cumulative experimental variants; non-preload deployment blocked. First-paint excludes autoHeight and responsive autoHeight. Autoplay experiment sets Splide autoplay to pause, not timed resume. Optional render-probe uses separate Playwright homepage sessions, samples visibility and geometry for 15 seconds, records layout shift sources and LCP entries. Probe is not Lighthouse throttling or isolation verified. Candidate scoring is experimental; preload retains ambiguity skip. Compare separate runs with identical source and settings. Full Lighthouse remains unchanged.

## V1.6.3.1 compatibility hotfix (npm version 1.6.4)
Pin Ubuntu 24.04; optional Chromium installation and launch smoke test may fail without stopping Lighthouse. Probe availability and final status are reported separately. experiment.json records source and optimizer commits, run ID, modes and requested probe. Compare identical commits and settings across experiments. No change to deployment gates.

## V1.6.4 testing profiles
Fast skips Lighthouse and probe; Quick tests homepage mobile once per version; Standard tests homepage mobile and desktop three times per version; Full auto-selects up to three pages and tests both devices three times per version. Probe is optional except Fast where disabled. Custom preserves legacy inputs. Safe deployment requires Full or equivalent custom coverage, and existing CLS and isolation gates. npm download and Playwright browser caches are repository scoped; browser dependencies and launch checks still run. Compare experiments with identical profiles and commits.

## V1.6.5 Slider diagnostics
A preload is the baseline; B reveal adds lazy restoration and ranking (two changes); C first-paint adds responsive explicit-height CSS only to A; D autoplay disables root and explicit breakpoint autoplay options only relative to A. C/D retain conservative A candidate selection and do not apply B reveal. C supports explicit pixel heights with autoHeight left intact, but is experimental and may shift layout; unknown geometry is skipped. Probe uses CDP approximate mobile/desktop throttling, 100ms sampled slide transitions, LCP candidates and layout shifts; not equivalent to Lighthouse simulation. All experimental deployment blocks remain. Re-run A for matching optimizer commit and probe settings.

## V1.6.6 Render dependency diagnostics
Optional homepage probe records resource timing, repeated URL entries (not proof of repeated network transfer), long tasks, navigation events, sampled slider descendant geometry and computed style changes, background changes and up to 18 JPEG screenshots per probe. Screenshots and sampling may perturb probe timing; Lighthouse remains separate. Probe CLS uses session windows; requested probes must pass absolute 0.1 and delta 0.02 when LH_ENFORCE_CLS is enabled. Missing requested probes fail that gate. Fast and non-requested probes remain unchanged. Full data in lighthouse-report/render-probe.json and per-page screenshots; probe-safety.json records results. No new production CSS transformations.

## V1.7.0 Critical CSS Audit
Read-only audit runs with existing homepage Render Probe. CDP rule usage, matched selectors (including inherited/pseudo rules), viewport geometry snapshots at DOMContentLoaded and settled, stylesheet metadata, heuristic imports/font-face scans, network and navigation timing, font status and CDP screenshots. See lighthouse-report/critical-css-audit.json. Coverage is cumulative and measured in text offsets, not transferred bytes; matched selectors are not cascade winners. No CSS extraction or deferral. Existing Lighthouse and Probe CLS gates remain. Audit failures are diagnostic, not deployment approval. Sampling and screenshots can perturb probe timings.

## V1.7.1 candidate extraction
Standard A with probe enabled exports per-sheet mobile/desktop and identical-source unions under lighthouse-report/critical-css. No HTML changes or CSS deferral. Leaf coverage excludes enclosing grouping ranges; early DOM snapshot is best effort, not guaranteed pre-FCP. Stable CDP object handles replace positional mapping. Conservative retention of custom-property rules, font faces and keyframes; simple URL rebasing only. Candidate files are not deployable, original sheet order and cross-sheet dependencies remain required. See extraction-report.json. Existing safety gates unchanged.

## V1.7.1.1 Extraction Reliability
Candidate-only. Require all three snapshots complete (retry up to three times), compare CDP and captured HTTP body against rewritten dist, select used OR matched leaf rules, validate selector ranges and candidate syntax, validate local URL paths against dist and configured SITE_URL prefix. Missing HTTP bodies or incomplete snapshots exclude candidates. External URLs are unverified. Keyframes/font faces/custom properties remain conservatively retained; dependency report is diagnostic, not a full cross-sheet graph. No deployment eligibility.

## V1.7.2 Critical CSS Inline Experiment
Automatically runs only for non-deploy preload runs with render probe and both device modes and homepage. Standard adds six Lighthouse runs (18 total). Copies dist to a temporary directory, inserts eligible candidate CSS immediately before its original link, keeps all original CSS, removes temporary directory after testing. Only Font Awesome 6, Brands and Swiper are allowed; requires identical named layer, complete dual-device extraction and zero reported risks. 16 KiB budget includes markup. Reports inline-safety.json and paired screenshots; compares visible geometry, computed styles, pseudo styles, resources, pixels and both CLS gates. No deployment eligibility. Dynamic content and screenshot timing can cause false failures; layer check is conservative and not a complete cascade proof. No CSS defer.

## V1.7.2.1 Inline Safety Reliability
Report schema 2: exact GA HTTPS beacon endpoint and resource-type classification; only ERR_ABORTED on allowlisted beacon is ignored. Other errors remain blocking, including baseline errors. Compare local successful response URLs, loaded font faces, FCP/DCL/load/settled screenshots, and attempt to pause/reset exposed slider instances for settled capture. Stages may occur after their named event; timing and active slide IDs are recorded. Compare original stylesheet attributes/order and full dist file-content manifest before/after. No deployment or defer changes. Standard remains 18 Lighthouse runs. Package SemVer is 1.7.2-hotfix.1.

## V1.7.2.2 Render Capture Reliability
Schema 3 adds throttled CDP PNG screencast, event-aligned frames within 250ms, fail-closed missing/overflow gate, A/A repeat capture per device, geometry details and red pixel masks. Existing matching external request failures are reported separately; new failures and local failures remain blocking. GTM /a normalization is for reporting only. Screencast frames are compositor samples, not guaranteed at every event; no frame means inconclusive/fail, not a substituted late screenshot. Standard retains 18 Lighthouse runs. No defer or deployment.

## V1.7.3 Brands defer experiment
Standard non-deploy preload/probe runs only. Three inline candidates remain required; only Brands link converts to preload/onload with noscript fallback in temporary clone. Report schema 4 and defer-safety.json. A/A and CLS gates retained. Frame state samples and FCP-to-application window are diagnostic, not proof of absence of FOUC. CSP meta rejected; production HTTP CSP not tested. No deployment.

### V1.7.3.1 Critical Path Optimization
Standard A uses Brands defer-only (no inline CSS), retains candidate eligibility and 16 KiB budget, 18 Lighthouse runs, A/A and CLS checks. Additional visual-only 5000 ms request delay and JavaScript-disabled fallback checks do not add Lighthouse runs. Schema 5 reports local CSP headers, CSS/JS response-end ranking (not causal attribution), sampled slider initialization and benefit gate (at least 5% FCP or LCP improvement, neither regresses more than 2%, both devices). Capture window extended to 700 ms; frame tolerance unchanged. No deployment; production CSP and causal JS tracing remain unverified.

## V1.7.4 Font Optimization Audit
Read-only inventory of dist CSS/font files, settled viewport computed font families and pseudo-elements, accessible CSSOM faces, font resource timing, font events/layout shifts, script attributes and resource timing. Reports font-optimization.json and javascript-critical-path.json. No font changes or new defer targets. Existing Standard non-deploy 18-run Brands experiment retained. Computed family is not glyph attribution; preload candidates are intentionally ineligible pending evidence; shift correlation is not causation. External CSSOM may be inaccessible.
