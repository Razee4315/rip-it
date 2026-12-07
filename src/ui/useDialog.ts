import { useEffect } from "react";

const FOCUSABLE =
	'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export type DialogOptions = {
	/**
	 * When true (e.g. desktop live Sandbox drawer), keep the rest of the canvas interactive
	 * instead of marking sibling subtrees inert and trapping Tab focus.
	 */
	modeless?: boolean;
};

/**
 * Preserves the original trigger element outside any modal stack so chained dialogs
 * (e.g. Pause -> Settings -> Pause -> Resume) restore focus accurately when the stack empties.
 */
let stackOpener: HTMLElement | null = null;

function isInsideDialog(el: Element | null): boolean {
	return Boolean(el?.closest('[role="dialog"]'));
}

function getTopDialog(): HTMLElement | null {
	const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
	return dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
}

function getFocusable(container: HTMLElement): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
		(el) => el.getClientRects().length > 0 && !el.closest("[inert]"),
	);
}

/** Keep keyboard focus and pointer interaction inside the active modal dialog stack. */
export function useDialog(key: string | null, options?: DialogOptions) {
	const modeless = options?.modeless ?? false;

	useEffect(() => {
		if (!key) return;
		const dialog = getTopDialog();
		if (!dialog) return;

		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		// Capture the very first non-dialog element that opened the modal stack.
		if (!stackOpener && previous && !isInsideDialog(previous)) {
			stackOpener = previous;
		}

		// Ensure the dialog container itself can always safely receive fallback focus.
		const hadTabIndex = dialog.hasAttribute("tabindex");
		if (!hadTabIndex) {
			dialog.tabIndex = -1;
		}

		// Mark sibling subtrees inert for true modal dialogs (skip for modeless side drawers).
		const inert: [HTMLElement, boolean][] = [];
		if (!modeless) {
			let child: HTMLElement = dialog;
			while (child.parentElement && !child.classList.contains("app")) {
				for (const sibling of child.parentElement.children) {
					if (sibling !== child && sibling instanceof HTMLElement) {
						inert.push([sibling, sibling.inert]);
						sibling.inert = true;
					}
				}
				child = child.parentElement;
			}
		}

		// Move focus into the dialog without scrolling the clipped game layer.
		// Prefer an explicit [data-autofocus] primary CTA when present.
		const preferred = dialog.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)");
		const initialTarget = preferred ?? getFocusable(dialog)[0] ?? dialog;
		initialTarget.focus({ preventScroll: true });

		const onKey = (e: KeyboardEvent) => {
			if (modeless || e.key !== "Tab") return;
			const items = getFocusable(dialog);
			if (items.length === 0) {
				e.preventDefault();
				dialog.focus({ preventScroll: true });
				return;
			}
			const first = items[0];
			const last = items[items.length - 1];
			const active = document.activeElement;
			if (!dialog.contains(active)) {
				e.preventDefault();
				(e.shiftKey ? last : first).focus({ preventScroll: true });
			} else if (e.shiftKey && (active === first || active === dialog)) {
				e.preventDefault();
				last.focus({ preventScroll: true });
			} else if (!e.shiftKey && active === last) {
				e.preventDefault();
				first.focus({ preventScroll: true });
			}
		};

		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("keydown", onKey);
			for (const [el, value] of inert) {
				el.inert = value;
			}
			if (!hadTabIndex) {
				dialog.removeAttribute("tabindex");
			}

			// If another dialog is still mounted (chained/stacked modal transition),
			// leave stackOpener intact so focus restores only when the full stack closes.
			const nextDialog = getTopDialog();
			if (nextDialog) {
				return;
			}

			const restoreTarget = stackOpener?.isConnected
				? stackOpener
				: previous?.isConnected
					? previous
					: null;
			stackOpener = null;
			restoreTarget?.focus({ preventScroll: true });
		};
	}, [key, modeless]);
}
