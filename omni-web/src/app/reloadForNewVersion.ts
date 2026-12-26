const KEY = 'fonex_omni_reloaded_at';

/**
 * After a deployment the files of the old version are gone, and a tab that was open cannot fetch its next screen.
 * Reading the page again brings the new version. Once a minute at most: a server that is down must not make a circle.
 */
export function reloadForNewVersion(reload: () => void = () => window.location.reload()): void {
  if (Date.now() - Number(window.sessionStorage.getItem(KEY)) < 60_000) return;
  window.sessionStorage.setItem(KEY, String(Date.now()));
  reload();
}
