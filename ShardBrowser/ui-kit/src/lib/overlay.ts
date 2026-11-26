/** Native dialogs make body portals inert and paint above their z-index. */
export function getOverlayContainer(): HTMLElement {
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]')
  return dialogs[dialogs.length - 1]
    ?? document.getElementById('portal-root')
    ?? document.body
}
