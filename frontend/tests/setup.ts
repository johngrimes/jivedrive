/**
 * Vitest setup: fill jsdom gaps for browser APIs the components call.
 * jsdom does no layout, so `scrollIntoView` (used by RowActionsMenu to
 * bring an opened menu on screen) is absent; a no-op stands in. Native
 * modal dialogs are absent too; minimal stand-ins follow.
 */
Element.prototype.scrollIntoView = () => {};

/*
 * jsdom 30 has no modal dialog support: `showModal` stands in by setting
 * `open`, and `close` removes it and fires the native `close` event.
 */
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new Event("close"));
};
