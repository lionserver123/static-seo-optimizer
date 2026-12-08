# Static SEO Optimizer V1
保守壓縮 HTML、移除 generator meta、檢查 Title、Description、Canonical、Open Graph、JSON-LD。警告僅報告，不自動修正。保留 CSS、JS、圖片、Sitemap、GA4。
1. Staatic Retain Files/Directories 保留 .github/、CNAME、.nojekyll。
2. 將 examples/seo.yml 複製至網站的 .github/workflows/seo.yml，修改 site-url。
3. GitHub Settings > Pages > Source 選 GitHub Actions。
4. 手動 Run workflow，檢查 Summary 及網站互動。
目前使用 main，正式使用建議將 workflow 與 optimizer checkout 一起固定至經測試的版本。測試站應避免被索引。正式網域須重新設定 Staatic Destination URL。
