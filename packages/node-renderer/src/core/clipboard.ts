export async function copyCodeToClipboard(
  getText: () => string,
  setCopied: (copied: boolean) => void,
): Promise<void> {
  try {
    await navigator.clipboard?.writeText(getText());
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  } catch {
    // Clipboard may be unavailable in non-HTTPS or test environments.
  }
}
