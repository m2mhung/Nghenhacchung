/** Copies text and tells the truth about it: false means nothing reached the clipboard. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard here (plain http, in-app browser) or no permission: try the older way.
  }
  const helper = document.createElement('textarea');
  helper.value = text;
  helper.readOnly = true;
  helper.style.cssText = 'position:fixed;opacity:0';
  document.body.append(helper);
  helper.select();
  try {
    return document.execCommand?.('copy') === true;
  } catch {
    return false;
  } finally {
    helper.remove();
  }
}
