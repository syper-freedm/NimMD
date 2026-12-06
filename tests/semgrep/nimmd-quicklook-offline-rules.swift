import WebKit

func badWithoutOfflineRules(bounds: CGRect) -> WKWebView {
  // ruleid: nimmd-quicklook-offline-rules
  let cfg = WKWebViewConfiguration()
  cfg.websiteDataStore = .nonPersistent()
  let webView = WKWebView(frame: bounds, configuration: cfg)
  return webView
}

func goodWithOfflineRules(bounds: CGRect, rules: WKContentRuleList) -> WKWebView {
  // ok: nimmd-quicklook-offline-rules
  let cfg = WKWebViewConfiguration()
  cfg.websiteDataStore = .nonPersistent()
  cfg.userContentController.add(rules)
  let webView = WKWebView(frame: bounds, configuration: cfg)
  return webView
}
