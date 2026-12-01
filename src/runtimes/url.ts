export function resolveAssetUrl(relativePath: string): string {
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
    return chrome.runtime.getURL(relativePath);
  }
  return new URL(relativePath, window.location.href).href;
}
