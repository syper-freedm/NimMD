import WebKit

func testQuickLookCspAndIsolation(
  webView: WKWebView,
  configuration: WKWebViewConfiguration,
  prefs: WKPreferences,
  pageURL: URL
) {
  // ruleid: nimmd-quicklook-csp-weak
  let s1 = "default-src 'none'; script-src 'unsafe-inline'"
  // ruleid: nimmd-quicklook-csp-weak
  let s2 = "default-src 'none'; script-src *"
  // ruleid: nimmd-quicklook-csp-weak
  let s3 = "default-src 'none'; script-src https://example.com"
  // ruleid: nimmd-quicklook-csp-weak, nimmd-tauri-csp-off
  let s4 = "default-src 'none'; script-src 'unsafe-eval'"

  // ruleid: nimmd-quicklook-csp-weak
  let d1 = "default-src *"
  // ruleid: nimmd-quicklook-csp-weak
  let d2 = "default-src https:"

  // ruleid: nimmd-quicklook-csp-weak
  let r1 = #"{"trigger":{"url-filter":"^https://"},"action":{"type":"block"}}"#

  // ruleid: nimmd-quicklook-csp-weak
  webView.loadHTMLString("<p>test</p>", baseURL: nil)
  // ruleid: nimmd-quicklook-csp-weak
  webView.loadFileURL(pageURL, allowingReadAccessTo: pageURL)

  // ruleid: nimmd-quicklook-csp-weak
  configuration.websiteDataStore = .default()
  // ruleid: nimmd-quicklook-csp-weak
  configuration.websiteDataStore = WKWebsiteDataStore.default()
  // ruleid: nimmd-quicklook-csp-weak
  prefs.javaScriptCanOpenWindowsAutomatically = true

  // ruleid: nimmd-quicklook-csp-weak
  configuration.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
  // ruleid: nimmd-quicklook-csp-weak
  configuration.setValue(true, forKey: "allowUniversalAccessFromFileURLs")

  // ok: nimmd-quicklook-csp-weak
  let okPolicy = """
    default-src 'none'; script-src nimmd-preview://bundle 'sha256-abc';
    style-src nimmd-preview://bundle 'unsafe-inline'; font-src nimmd-preview://bundle;
    img-src nimmd-asset: data:; base-uri 'none'; form-action 'none'
    """
  // ok: nimmd-quicklook-csp-weak
  let okRule = #"""
    {"trigger":{"url-filter":"^nimmd-preview://"},"action":{"type":"ignore-previous-rules"}}
    """#
  // ok: nimmd-quicklook-csp-weak
  configuration.websiteDataStore = .nonPersistent()
  // ok: nimmd-quicklook-csp-weak
  webView.load(URLRequest(url: pageURL))
  _ = (s1, s2, s3, s4, d1, d2, r1, okPolicy, okRule)
}
