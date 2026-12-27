/**
 * dsh-git-badge — client half.
 *
 * Every surface rides an UPSTREAM seat. No patch, no manual step.
 *
 * Surfaces:
 *  - sidebar.session.row.trailing: the session row's token as a single glyph in
 *    the row's trailing icon strip, after the time label, from the node half's
 *    `rowToken`. Upstream hides the strip while the row is hovered.
 *  - sidebar.session.row.hover: the hover card that explains the token and
 *    names the checkout, rendered inside the card upstream ALREADY shows for a
 *    session row rather than in a tooltip nested inside it.
 *  - conversation.input.left: chip — status mark + branch + a
 *    worktree's name + in-progress operation token + sync/dirty suffix + the
 *    PR/CI token, with a HOVER CARD carrying the breakdown the chip has no room
 *    for (file detail, recent commits, stash, PR state, and the conversation's own
 *    checkout when the badge followed a worktree).
 *
 * The chip's hover card and count tooltip are plugin-owned controls. They copy
 * the host's markup, CSS, and behavior under this plugin's prefix instead of
 * loading a Harness client package as a module. The card's extra fields are
 * fetched only once a pointer rests on the chip, so the everyday badge pays for
 * none of them.
 */
window.__ModuleLoader__.load({
	id: "dsh-git-badge",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react_jsx_runtime = require("react/jsx-runtime");
		let react = require("react");
		let react_dom = require("react-dom");

		const createPortal = react_dom !== null && react_dom !== void 0 && typeof react_dom.createPortal === "function"
			? react_dom.createPortal
			: (node) => node;
		const HOVER_GRACE_MS = 200;
		const HOVER_FADE_MS = 100;
		const HOVER_GAP = 8;
		const HOVER_MAX_HEIGHT = 420;
		const HOVER_PREVIEW_INSET = 24;
		const FOCUSABLE_SELECTOR = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
		const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

		const HOVER_CSS = `
.dsh-git-badge-tooltip {
  display: inline-flex;
  align-items: safe center;
  gap: 8px;
  position: fixed;
  z-index: 100;
  width: max-content;
  box-sizing: border-box;
  max-width: min(50vw, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  overflow: auto;
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--dsw-alias-tooltip-bg);
  color: var(--dsw-alias-tooltip-label);
  font-size: 13px;
  line-height: 20px;
  white-space: pre-line;
  overflow-wrap: break-word;
  pointer-events: none;
  animation: dsh-git-badge-tooltip-in 150ms ease;
}
.dsh-git-badge-tooltip[data-portal] { z-index: 1100; }
.dsh-git-badge-tooltip > * { min-width: 0; }
@keyframes dsh-git-badge-tooltip-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .dsh-git-badge-tooltip { animation: none; } }
.dsh-git-badge-hovercard {
  position: fixed;
  z-index: 100;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45);
  opacity: 1;
  transition: opacity 100ms linear;
}
.dsh-git-badge-hovercard[data-closing] { opacity: 0; pointer-events: none; }
@starting-style { .dsh-git-badge-hovercard { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .dsh-git-badge-hovercard { transition: none; } }
.dsh-git-badge-glyph-button {
  appearance: none;
  background: none;
  border: 0;
  padding: 0;
  margin: 0;
  color: inherit;
  font: inherit;
  line-height: inherit;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  flex: none;
  cursor: pointer;
}
.dsh-git-badge-glyph-button:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
`;

		/** Host controls ignore touch and mouse pseudo-hover on no-hover devices. */
		const pointerCanHover = (event) => {
			if (event === void 0) return true;
			if (event.pointerType === "touch") return false;
			if (event.pointerType === "mouse" && typeof window.matchMedia === "function" && !window.matchMedia("(any-hover: hover)").matches) return false;
			return true;
		};

		/** Only keyboard focus pins the card open; a mouse click does not. */
		const isKeyboardFocus = (event) => {
			const target = event === void 0 ? void 0 : event.target;
			if (target === void 0 || target === null || typeof target.matches !== "function") return true;
			try {
				return target.matches(":focus-visible");
			} catch {
				return true;
			}
		};

		/** Install the plugin-owned hover stylesheet once per apply. */
		function installHoverStyles() {
			if (typeof document === "undefined") return () => {};
			const style = document.createElement("style");
			style.dataset.dshGitBadge = "hover";
			style.textContent = HOVER_CSS;
			document.head.appendChild(style);
			return () => style.remove();
		}

		/** Focusable descendants that are visible and not hidden from assistive tech. */
		function focusableIn(root) {
			if (root === null || root === void 0) return [];
			return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) =>
				element.getClientRects().length > 0 &&
				element.closest('[aria-hidden="true"], [inert], [hidden]') === null
			);
		}

		/** The next tab stop after an element, excluding one subtree. */
		function nextFocusableAfter(element, exclude) {
			if (typeof document === "undefined") return void 0;
			const all = Array.from(document.querySelectorAll(FOCUSABLE_SELECTOR)).filter((candidate) =>
				candidate.getClientRects().length > 0 &&
				candidate.closest('[aria-hidden="true"], [inert], [hidden]') === null &&
				(exclude === void 0 || exclude === null || !exclude.contains(candidate))
			);
			const index = all.indexOf(element);
			return index === -1 ? void 0 : all[index + 1];
		}

		/**
		 * Plugin-owned tooltip. The host Tooltip primitive is not a public
		 * extension point, so this copies the bits this plugin needs: an
		 * uncontrolled hover/focus bubble, portaled to the body, positioned above
		 * the anchor and clamped to the viewport. Pointer events stay off the
		 * bubble, so the count names stay readable without blocking the chip.
		 */
		function Tooltip({ label, side = "top", portal = true, maxWidth, delayMs = 0, children }) {
			const [open, setOpen] = react.useState(false);
			const [box, setBox] = react.useState(null);
			const wrapperRef = react.useRef(null);
			const bubbleRef = react.useRef(null);
			const timerRef = react.useRef(null);
			const triggersRef = react.useRef({ hover: false, focus: false });
			const clearTimer = () => {
				if (timerRef.current === null) return;
				clearTimeout(timerRef.current);
				timerRef.current = null;
			};
			react.useEffect(() => () => clearTimer(), []);
			const onPointerEnter = (event) => {
				if (!pointerCanHover(event)) return;
				triggersRef.current.hover = true;
				clearTimer();
				if (delayMs > 0) {
					timerRef.current = setTimeout(() => {
						timerRef.current = null;
						setOpen(true);
					}, delayMs);
				} else {
					setOpen(true);
				}
			};
			const onPointerLeave = () => {
				triggersRef.current.hover = false;
				clearTimer();
				if (!triggersRef.current.focus) setOpen(false);
			};
			const onFocus = () => {
				triggersRef.current.focus = true;
				clearTimer();
				setOpen(true);
			};
			const onBlur = () => {
				triggersRef.current.focus = false;
				clearTimer();
				if (!triggersRef.current.hover) setOpen(false);
			};
			react.useLayoutEffect(() => {
				if (!open) {
					setBox(null);
					return;
				}
				const wrapper = wrapperRef.current;
				const bubble = bubbleRef.current;
				if (wrapper === null || bubble === null) return;
				const place = () => {
					const anchor = wrapper.getBoundingClientRect();
					const rect = bubble.getBoundingClientRect();
					let placement = side === "bottom" ? "bottom" : "top";
					let top = placement === "top" ? anchor.top - HOVER_GAP - rect.height : anchor.bottom + HOVER_GAP;
					if (placement === "top" && top < 12) {
						placement = "bottom";
						top = anchor.bottom + HOVER_GAP;
					} else if (placement === "bottom" && top + rect.height > window.innerHeight - 12) {
						placement = "top";
						top = anchor.top - HOVER_GAP - rect.height;
					}
					const left = clamp(anchor.left + anchor.width / 2 - rect.width / 2, 12, Math.max(12, window.innerWidth - rect.width - 12));
					top = clamp(top, 12, Math.max(12, window.innerHeight - rect.height - 12));
					setBox((previous) => previous !== null && previous.left === left && previous.top === top && previous.side === placement
						? previous
						: { left, top, side: placement });
				};
				place();
				const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
				if (observer !== null) observer.observe(bubble);
				window.addEventListener("resize", place);
				window.addEventListener("scroll", place, true);
				return () => {
					if (observer !== null) observer.disconnect();
					window.removeEventListener("resize", place);
					window.removeEventListener("scroll", place, true);
				};
			}, [open, side, maxWidth]);
			const content = open ? react_jsx_runtime.jsx("span", {
				ref: bubbleRef,
				role: "tooltip",
				className: "dsh-git-badge-tooltip",
				"data-portal": portal ? "" : void 0,
				"data-side": box === null ? side : box.side,
				style: {
					left: box === null ? 0 : box.left,
					top: box === null ? 0 : box.top,
					visibility: box === null ? "hidden" : "visible",
					maxWidth: maxWidth === void 0 ? void 0 : "min(" + maxWidth + "px, calc(100vw - 24px))"
				},
				children: typeof label === "function" ? label() : label
			}) : null;
			const bubble = content !== null && portal && typeof document !== "undefined"
				? createPortal(content, document.body)
				: content;
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsx("span", {
					ref: wrapperRef,
					style: { display: "inline-flex", alignItems: "center", minWidth: 0 },
					onPointerEnter,
					onPointerLeave,
					onFocus,
					onBlur,
					children
				}),
				bubble
			] });
		}

		/**
		 * Plugin-owned hover card. The preview keeps the host card surface and the
		 * composer-safe portal, lets the pointer rest on the content, sizes to the
		 * hidden width anchor, and tracks resize and scroll. Focus and Escape make
		 * the card's action button reachable by keyboard.
		 */
		function HoverCard({ anchor, content, openDelayMs = 600, variant = "preview", widthAnchorRef, portal = true }) {
			const [phase, setPhase] = react.useState("closed");
			const [box, setBox] = react.useState(null);
			const wrapperRef = react.useRef(null);
			const cardRef = react.useRef(null);
			const openTimerRef = react.useRef(null);
			const closeTimerRef = react.useRef(null);
			const hoveredRef = react.useRef(false);
			const focusedRef = react.useRef(false);
			const lastTriggerRef = react.useRef(null);
			const suppressFocusOpenRef = react.useRef(false);
			const open = phase !== "closed";
			const closing = phase === "closing";
			const clearOpenTimer = () => {
				if (openTimerRef.current === null) return;
				clearTimeout(openTimerRef.current);
				openTimerRef.current = null;
			};
			const clearCloseTimer = () => {
				if (closeTimerRef.current === null) return;
				clearTimeout(closeTimerRef.current);
				closeTimerRef.current = null;
			};
			const openNow = () => {
				clearOpenTimer();
				clearCloseTimer();
				setPhase((current) => current === "open" ? current : "open");
			};
			const close = () => {
				clearOpenTimer();
				clearCloseTimer();
				setPhase((current) => current === "closed" ? current : "closing");
			};
			const dismiss = () => {
				clearOpenTimer();
				clearCloseTimer();
				setPhase("closed");
			};
			const restoreFocus = () => {
				if (typeof document === "undefined") return;
				const trigger = lastTriggerRef.current;
				if (trigger !== null && trigger !== void 0 && document.contains(trigger) && typeof trigger.focus === "function") {
					trigger.focus();
					return;
				}
				const focusables = focusableIn(wrapperRef.current);
				if (focusables.length > 0) focusables[0].focus();
			};
			react.useEffect(() => () => {
				clearOpenTimer();
				clearCloseTimer();
			}, []);
			react.useEffect(() => {
				if (phase !== "closing") return;
				const timer = setTimeout(() => setPhase("closed"), HOVER_FADE_MS);
				return () => clearTimeout(timer);
			}, [phase]);
			react.useEffect(() => {
				if (!open || typeof document === "undefined") return;
				const onKeyDown = (event) => {
					if (event.key !== "Escape") return;
					const active = document.activeElement;
					const inside = (wrapperRef.current !== null && wrapperRef.current.contains(active)) ||
						(cardRef.current !== null && cardRef.current.contains(active));
					dismiss();
					if (inside) {
						suppressFocusOpenRef.current = true;
						restoreFocus();
						setTimeout(() => { suppressFocusOpenRef.current = false; }, 0);
					}
				};
				document.addEventListener("keydown", onKeyDown);
				return () => document.removeEventListener("keydown", onKeyDown);
			}, [phase]);
			const onPointerEnter = (event) => {
				if (!pointerCanHover(event)) return;
				hoveredRef.current = true;
				clearCloseTimer();
				if (phase !== "closed") {
					if (phase !== "open") setPhase("open");
					return;
				}
				clearOpenTimer();
				if (openDelayMs > 0) {
					openTimerRef.current = setTimeout(() => {
						openTimerRef.current = null;
						setPhase("open");
					}, openDelayMs);
				} else {
					setPhase("open");
				}
			};
			const onPointerLeave = () => {
				hoveredRef.current = false;
				clearOpenTimer();
				clearCloseTimer();
				if (!open || focusedRef.current) return;
				closeTimerRef.current = setTimeout(() => {
					closeTimerRef.current = null;
					if (!hoveredRef.current && !focusedRef.current) close();
				}, HOVER_GRACE_MS);
			};
			const focusIn = (event) => {
				const target = event === void 0 ? void 0 : event.target;
				if (target !== void 0 && wrapperRef.current !== null && wrapperRef.current.contains(target)) lastTriggerRef.current = target;
				const keyboard = isKeyboardFocus(event);
				focusedRef.current = keyboard;
				clearOpenTimer();
				clearCloseTimer();
				if (suppressFocusOpenRef.current) {
					suppressFocusOpenRef.current = false;
					return;
				}
				if (!keyboard) {
					if (!hoveredRef.current) close();
					return;
				}
				setPhase((current) => current === "open" ? current : "open");
			};
			const focusOut = (event) => {
				const next = event === void 0 ? void 0 : event.relatedTarget;
				if (next !== void 0 && next !== null && ((wrapperRef.current !== null && wrapperRef.current.contains(next)) || (cardRef.current !== null && cardRef.current.contains(next)))) return;
				focusedRef.current = false;
				if (!hoveredRef.current) close();
			};
			const onClick = (event) => {
				const target = event === void 0 ? void 0 : event.target;
				if (target !== void 0 && target !== null && typeof target.closest === "function" && target.closest("a[href]") !== null) return;
				openNow();
			};
			const onWrapperKeyDown = (event) => {
				if (event.key !== "Tab" || event.shiftKey || !open) return;
				const focusables = focusableIn(wrapperRef.current);
				if (focusables.length === 0 || focusables[focusables.length - 1] !== document.activeElement) return;
				const cardFocusables = focusableIn(cardRef.current);
				if (cardFocusables.length === 0) return;
				event.preventDefault();
				cardFocusables[0].focus();
			};
			const onCardKeyDown = (event) => {
				if (event.key !== "Tab") return;
				const cardFocusables = focusableIn(cardRef.current);
				if (cardFocusables.length === 0) return;
				const active = document.activeElement;
				if (!event.shiftKey && cardFocusables[cardFocusables.length - 1] === active) {
					const anchorFocusables = focusableIn(wrapperRef.current);
					const lastAnchor = anchorFocusables[anchorFocusables.length - 1];
					const next = lastAnchor === void 0 ? void 0 : nextFocusableAfter(lastAnchor, cardRef.current);
					if (next !== void 0) {
						event.preventDefault();
						dismiss();
						next.focus();
					}
					return;
				}
				if (event.shiftKey && cardFocusables[0] === active) {
					const anchorFocusables = focusableIn(wrapperRef.current);
					const lastAnchor = anchorFocusables[anchorFocusables.length - 1];
					if (lastAnchor !== void 0) {
						event.preventDefault();
						lastAnchor.focus();
					}
				}
			};
			react.useLayoutEffect(() => {
				if (phase === "closed") {
					setBox(null);
					return;
				}
				const wrapper = wrapperRef.current;
				const card = cardRef.current;
				if (wrapper === null || card === null) return;
				const place = () => {
					if (wrapper.closest("[inert], [hidden]") !== null) {
						dismiss();
						return;
					}
					const anchorRect = wrapper.getBoundingClientRect();
					const bounds = widthAnchorRef !== void 0 && widthAnchorRef !== null && widthAnchorRef.current !== null
						? widthAnchorRef.current.getBoundingClientRect()
						: anchorRect;
					const width = Math.max(0, Math.min(bounds.width - HOVER_PREVIEW_INSET * 2, window.innerWidth - 16));
					const height = card.offsetHeight;
					const topMargin = 8;
					const belowTop = Math.max(topMargin, anchorRect.bottom + HOVER_GAP);
					const above = Math.max(0, anchorRect.top - HOVER_GAP - topMargin);
					const below = Math.max(0, window.innerHeight - belowTop - 8);
					const onTop = above >= Math.min(HOVER_MAX_HEIGHT, below);
					const maxHeight = Math.min(HOVER_MAX_HEIGHT, onTop ? above : below);
					const top = onTop
						? Math.max(topMargin, anchorRect.top - Math.min(height, maxHeight) - HOVER_GAP)
						: belowTop;
					const left = Math.max(8, Math.min(bounds.left + HOVER_PREVIEW_INSET, window.innerWidth - width - 8));
					setBox((previous) => previous !== null && previous.left === left && previous.top === top && previous.width === width && previous.maxHeight === maxHeight
						? previous
						: { left, top, width, maxHeight });
				};
				place();
				const visibilityObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(place);
				if (visibilityObserver !== null) {
					for (let ancestor = wrapper.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
						visibilityObserver.observe(ancestor, { attributes: true, attributeFilter: ["inert", "hidden"] });
					}
				}
				const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
				if (resizeObserver !== null) {
					for (const element of [card, wrapper, widthAnchorRef === void 0 || widthAnchorRef === null ? null : widthAnchorRef.current]) {
						if (element !== null && element !== void 0) resizeObserver.observe(element);
					}
				}
				window.addEventListener("resize", place);
				window.addEventListener("scroll", place, true);
				return () => {
					if (visibilityObserver !== null) visibilityObserver.disconnect();
					if (resizeObserver !== null) resizeObserver.disconnect();
					window.removeEventListener("resize", place);
					window.removeEventListener("scroll", place, true);
				};
			}, [phase, widthAnchorRef, box === null]);
			const card = open ? react_jsx_runtime.jsx("div", {
				ref: cardRef,
				className: "dsh-git-badge-hovercard",
				"data-closing": closing ? "" : void 0,
				"data-variant": variant,
				style: {
					left: box === null ? 0 : box.left,
					top: box === null ? 0 : box.top,
					width: box === null ? "min(360px, calc(100vw - 32px))" : box.width,
					maxHeight: box === null ? void 0 : box.maxHeight,
					visibility: box === null ? "hidden" : "visible"
				},
				onPointerEnter,
				onPointerLeave,
				onFocus: focusIn,
				onBlur: focusOut,
				onKeyDown: onCardKeyDown,
				children: content
			}) : null;
			const portalCard = card !== null && portal && typeof document !== "undefined"
				? createPortal(card, document.body)
				: card;
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsx("span", {
					ref: wrapperRef,
					style: { display: "inline-flex", alignItems: "center", position: "relative", flex: "none", maxWidth: "100%" },
					onPointerEnter,
					onPointerLeave,
					onFocus: focusIn,
					onBlur: focusOut,
					onClick,
					onKeyDown: onWrapperKeyDown,
					children: anchor
				}),
				portalCard
			] });
		}

		/**
		 * Setup/health strings. They start the badge's locale table. The dictionary
		 * lives under its own namespace, so it cannot collide with the settings
		 * page's table.
		 */
		const BADGE_NS = "dsh-git-badge-ui";
		const SETUP_MESSAGES = {
			en: {
				"setup.action": "setup",
				"setup.chip": "set up git",
				"setup.label": "setup",
				"setup.what": "finish the git setup",
				"setup.hint": "use /gh setup to fix this",
				"setup.aria": "git action: setup",
				"setup.why.not-repository": "this folder is not a git repository yet",
				"setup.why.git-unavailable": "git is unavailable",
				"setup.why.identity-missing": "git needs {missing} before a commit",
				"setup.why.no-remote": "this repository has no remote",
				"setup.why.gh-missing": "the GitHub CLI is not installed",
				"setup.why.gh-signed-out": "the GitHub CLI is not logged in",
				"command.description": "git/gh actions for this checkout — push, publish, pull, pr, commit, checks, setup, secrets"
			},
			zh: {
				"setup.action": "配置",
				"setup.chip": "配置 Git",
				"setup.label": "配置",
				"setup.what": "完成 Git 配置",
				"setup.hint": "运行 /gh setup 来修复",
				"setup.aria": "Git 操作：配置",
				"setup.why.not-repository": "此文件夹还不是 Git 仓库",
				"setup.why.git-unavailable": "Git 不可用",
				"setup.why.identity-missing": "提交前需要设置 {missing}",
				"setup.why.no-remote": "此仓库没有远程仓库",
				"setup.why.gh-missing": "未安装 GitHub CLI",
				"setup.why.gh-signed-out": "GitHub CLI 未登录",
				"command.description": "此工作区的 Git/GitHub 操作：推送、发布、拉取、PR、提交、检查、配置、敏感信息"
			}
		};

		/**
		 * Badge UI strings. It extends the setup table above with the labels, reasons,
		 * state words and click-to-act results; the default English table is also the
		 * fallback when no locale service is present.
		 */
		const UI_MESSAGES = {
			en: {
				...SETUP_MESSAGES.en,
				"token.setup": "setup",
				"token.resume": "resume",
				"token.resolve": "resolve",
				"token.sync": "sync",
				"token.pull": "pull",
				"token.update": "update",
				"token.push": "push",
				"token.publish": "publish",
				"token.merge": "merge",
				"token.commit": "commit",
				"token.review": "review",
				"token.fixCI": "fix CI",
				"token.inSync": "in sync",
											"token.secret": "secret",
											"action.aria": "git action: {action}",
											"hover.trigger": "Show Git details for {action}",
				"label.nextStep": "next step",
				"label.publish": "publish",
				"label.changes": "changes",
				"label.operation": "operation",
				"label.worktree": "worktree",
				"label.worktrees": "worktrees",
				"label.ownCheckout": "own checkout",
				"label.stash": "stash",
				"label.state": "state",
				"label.base": "base",
				"label.checkout": "checkout",
				"label.pullRequest": "pull request",
				"label.branch": "branch",
				"label.secrets": "secrets",
				"file.staged": "{n} staged",
				"file.unstaged": "{n} unstaged",
				"file.unmerged": "{n} unmerged",
				"file.untracked": "{n} untracked",
				"file.untrackedCollapsed": "{n} untracked (collapsed)",
				"file.clean": "clean",
				"file.label.staged": "staged",
				"file.label.unstaged": "unstaged",
				"file.label.untracked": "untracked",
				"file.noChanged": "no changed files",
				"file.more": "… and {n} more",
				"file.stashCount": "{n} stashed",
				"worktree.linked": "linked worktree",
				"worktree.linkedNamed": "linked worktree {name}",
				"worktrees.more": "{n} linked · this session stays in the workspace checkout",
				"worktree.onBranch": "{name} on {branch}",
				"operation.merge": "merge",
				"operation.squash": "squash",
				"operation.cherryPick": "cherry-pick",
				"operation.revert": "revert",
				"operation.bisect": "bisect",
				"operation.rebase": "rebase",
				"operation.sequencer": "sequencer",
				"pr.passing": "checks passing",
				"pr.pending": "checks running",
				"pr.failing": "checks failing",
				"pr.none": "no checks",
				"pr.draft": "draft",
				"pr.notOpen": "not open",
				"pr.tokenLabel": "pull request {n}, {state}{draft}",
				"pr.draftSuffix": ", draft",
				"pr.opensNewTab": ", opens on GitHub in a new tab",
				"review.approved": "approved",
				"review.changesRequested": "changes requested",
				"review.required": "review required",
				"review.commented": "commented",
				"review.pending": "pending",
				"pr.state.blockedDraft": "blocked: draft",
				"pr.state.blockedReview": "blocked: review required",
				"pr.state.blockedChecks": "blocked: checks failing",
				"pr.state.blocked": "blocked",
				"pr.state.ready": "ready to merge",
				"pr.state.baseBranch": "base branch · pull requests merge into this",
				"pr.state.noPullRequest": "no pull request",
				"branch.compare": "Compare {branch} with {base} on GitHub",
				"branch.compareCounts": ", {ahead} ahead and {behind} behind {base}",
				"lineage.base": "{ahead} ahead, {behind} behind {base}",
				"time.seconds": "{n}s ago",
				"time.minutes": "{n}m ago",
				"time.hours": "{n}h ago",
				"time.days": "{n}d ago",
				"time.weeks": "{n}w ago",
				"time.months": "{n}mo ago",
				"time.years": "{n}y ago",
				"clean.title": "Remove untracked files?",
				"clean.description": "Untracked files have no reflog and no stash entry — once removed they cannot be recovered. The agent will show the exact list (`git clean -n`) and ask again before removing anything.",
				"clean.acknowledge": "I understand untracked files cannot be recovered",
				"clean.cancel": "Cancel",
				"clean.confirm": "Continue",
				"action.why.operation-paused": "a {op} is paused mid-operation",
				"action.why.operation-unmerged.one": "1 unmerged file blocking the paused {op}",
				"action.why.operation-unmerged.other": "{n} unmerged files blocking the paused {op}",
				"action.why.unmerged.one": "1 unmerged file to resolve",
				"action.why.unmerged.other": "{n} unmerged files to resolve",
				"action.why.sync-diverged": "{ahead} ahead, {behind} behind — diverged",
				"action.why.behind": "{n} behind {upstream}",
				"action.why.no-upstream": "no upstream configured",
				"action.why.no-remote": "this work exists only on this computer",
				"action.why.unborn": "no commits yet — add a file to save",
				"action.why.publish-other": "{n} ahead of {upstream} (tracks a different branch)",
				"action.why.ahead": "{n} ahead of {upstream}",
				"action.why.pr-conflict": "pull request {n} conflicts with its base",
				"action.why.pr-changes": "changes requested on pull request {n}",
				"action.why.pr-review": "pull request {n} needs a review",
				"action.why.pr-behind": "pull request {n} is behind its base",
				"action.why.pr-merge": "pull request {n} is ready to merge",
				"action.why.commit": "work to commit: {changes}",
				"action.why.checks": "checks failing on #{n}",
				"action.why.pr-view": "open pull request #{n}",
				"action.why.pr-create": "branch is pushed and has no pull request",
				"action.why.clean.one": "1 untracked file",
				"action.why.clean.other": "{n} untracked files",
				"action.why.secrets.one": "1 possible secret in pending changes",
				"action.why.secrets.other": "{n} possible secrets in pending changes",
				"action.what.operation-resume": "resume the paused {op}",
				"action.what.unmerged": "resolve the unmerged files (with you)",
				"action.what.sync": "rebase your commits onto upstream and push (asks before any force)",
				"action.what.pull": "update this branch from upstream",
				"action.what.publish-first": "publish {branch} for the first time",
				"action.what.publish-github": "publish the repository to GitHub",
				"action.what.unborn": "add a file, then commit it",
				"action.what.publish-own": "publish {branch} under its own name and set its upstream",
				"action.what.push": "push local commits to the remote",
				"action.what.pr-conflict": "resolve the conflict on pull request {n}",
				"action.what.pr-changes": "address the review on pull request {n}",
				"action.what.pr-review": "get pull request {n} reviewed",
				"action.what.pr-behind": "update pull request {n} from its base",
				"action.what.pr-merge": "merge pull request {n} (squash)",
				"action.what.commit-staged": "commit the staged changes",
				"action.what.commit-working": "stage and commit the working changes",
				"action.what.checks": "watch the CI checks on pull request {n}",
				"action.what.pr-view": "show pull request {n} on GitHub",
				"action.what.pr-create": "open a pull request for this branch",
				"action.what.clean": "remove untracked files — lists them and asks first",
				"action.what.secrets": "review possible secrets",
				"secret.rule.private-key": "private key",
				"secret.rule.github-token": "GitHub token",
				"secret.rule.aws-access-key": "AWS access key",
				"secret.rule.stripe-secret-key": "Stripe secret key",
				"secret.rule.slack-token": "Slack token",
				"secret.rule.google-api-key": "Google API key",
				"secret.rule.npm-token": "npm token",
				"secret.rule.npm-auth-token": "npm auth token",
				"secret.rule.env-file": ".env file",
				"secret.rule.key-file": "key file",
				"secret.rule.credentials-file": "credentials file",
				"row.why.in-sync": "clean and matching the remote",
				"row.why.no-remote": "this work exists only on this computer",
				"row.why.unmerged.one": "1 commit not merged",
				"row.why.unmerged.other": "{n} commits not merged",
				"action.send": "Send /gh {args} to the agent",
				"action.sending": "Sending…",
				"action.sent": "Sent to the agent",
				"action.running": "Agent is running…",
				"action.done": "Agent finished",
				"action.failed": "Could not send",
			},
			zh: {
				...SETUP_MESSAGES.zh,
				"token.setup": "配置",
				"token.resume": "继续",
				"token.resolve": "解决",
				"token.sync": "同步",
				"token.pull": "拉取",
				"token.update": "更新",
				"token.push": "推送",
				"token.publish": "发布",
				"token.merge": "合并",
				"token.commit": "提交",
				"token.review": "审查",
				"token.fixCI": "修复 CI",
				"token.inSync": "已同步",
											"token.secret": "敏感信息",
											"action.aria": "Git 操作：{action}",
											"hover.trigger": "显示 Git 详情：{action}",
				"label.nextStep": "下一步",
				"label.publish": "发布",
				"label.changes": "改动",
				"label.operation": "操作",
				"label.worktree": "工作树",
				"label.worktrees": "工作树",
				"label.ownCheckout": "本工作区",
				"label.stash": "贮藏",
				"label.state": "状态",
				"label.base": "基础分支",
				"label.checkout": "工作区",
				"label.pullRequest": "拉取请求",
				"label.branch": "分支",
				"label.secrets": "敏感信息",
				"file.staged": "{n} 个已暂存",
				"file.unstaged": "{n} 个未暂存",
				"file.unmerged": "{n} 个未合并",
				"file.untracked": "{n} 个未跟踪",
				"file.untrackedCollapsed": "{n} 个未跟踪（已折叠）",
				"file.clean": "干净",
				"file.label.staged": "已暂存",
				"file.label.unstaged": "未暂存",
				"file.label.untracked": "未跟踪",
				"file.noChanged": "没有改动文件",
				"file.more": "…还有 {n} 个",
				"file.stashCount": "已贮藏 {n} 个",
				"worktree.linked": "链接工作树",
				"worktree.linkedNamed": "链接工作树 {name}",
				"worktrees.more": "{n} 个链接工作树 · 本会话仍使用工作区检出",
				"worktree.onBranch": "{name}（分支 {branch}）",
				"operation.merge": "合并",
				"operation.squash": "压缩",
				"operation.cherryPick": "拣选",
				"operation.revert": "回退",
				"operation.bisect": "二分",
				"operation.rebase": "变基",
				"operation.sequencer": "序列操作",
				"pr.passing": "检查通过",
				"pr.pending": "检查运行中",
				"pr.failing": "检查失败",
				"pr.none": "无检查",
				"pr.draft": "草稿",
				"pr.notOpen": "未打开",
				"pr.tokenLabel": "拉取请求 {n}，{state}{draft}",
				"pr.draftSuffix": "，草稿",
				"pr.opensNewTab": "，在新标签页中打开 GitHub",
				"review.approved": "已通过",
				"review.changesRequested": "要求修改",
				"review.required": "需要审查",
				"review.commented": "已评论",
				"review.pending": "待审查",
				"pr.state.blockedDraft": "阻塞：草稿",
				"pr.state.blockedReview": "阻塞：需要审查",
				"pr.state.blockedChecks": "阻塞：检查失败",
				"pr.state.blocked": "阻塞",
				"pr.state.ready": "可以合并",
				"pr.state.baseBranch": "基础分支 · 拉取请求合并到此",
				"pr.state.noPullRequest": "没有拉取请求",
				"branch.compare": "在 GitHub 上比较 {branch} 与 {base}",
				"branch.compareCounts": "，领先 {ahead}，落后 {behind}（{base}）",
				"lineage.base": "领先 {ahead}，落后 {behind}（{base}）",
				"time.seconds": "{n} 秒前",
				"time.minutes": "{n} 分钟前",
				"time.hours": "{n} 小时前",
				"time.days": "{n} 天前",
				"time.weeks": "{n} 周前",
				"time.months": "{n} 个月前",
				"time.years": "{n} 年前",
				"clean.title": "删除未跟踪文件？",
				"clean.description": "未跟踪文件没有 reflog，也没有贮藏记录。删除后无法恢复。助手会在删除前显示精确列表（`git clean -n`）并再次询问。",
				"clean.acknowledge": "我明白未跟踪文件无法恢复",
				"clean.cancel": "取消",
				"clean.confirm": "继续",
				"action.why.operation-paused": "有一个 {op} 操作处于暂停状态",
				"action.why.operation-unmerged.one": "{n} 个未合并文件阻止了暂停的 {op}",
				"action.why.operation-unmerged.other": "{n} 个未合并文件阻止了暂停的 {op}",
				"action.why.unmerged.one": "{n} 个未合并文件待解决",
				"action.why.unmerged.other": "{n} 个未合并文件待解决",
				"action.why.sync-diverged": "领先 {ahead}，落后 {behind}，已分叉",
				"action.why.behind": "落后 {upstream} {n} 个提交",
				"action.why.no-upstream": "未配置上游分支",
				"action.why.no-remote": "这些工作只保存在这台电脑上",
				"action.why.unborn": "还没有提交 — 添加文件后保存",
				"action.why.publish-other": "领先 {upstream} {n} 个提交（跟踪其他分支）",
				"action.why.ahead": "领先 {upstream} {n} 个提交",
				"action.why.pr-conflict": "拉取请求 {n} 与其基础分支冲突",
				"action.why.pr-changes": "拉取请求 {n} 要求修改",
				"action.why.pr-review": "拉取请求 {n} 需要审查",
				"action.why.pr-behind": "拉取请求 {n} 落后于基础分支",
				"action.why.pr-merge": "拉取请求 {n} 可以合并",
				"action.why.commit": "有改动待提交：{changes}",
				"action.why.checks": "#{n} 的检查失败",
				"action.why.pr-view": "打开拉取请求 #{n}",
				"action.why.pr-create": "分支已推送，还没有拉取请求",
				"action.why.clean.one": "{n} 个未跟踪文件",
				"action.why.clean.other": "{n} 个未跟踪文件",
				"action.why.secrets.one": "待提交改动中有 1 个可能的敏感信息",
				"action.why.secrets.other": "待提交改动中有 {n} 个可能的敏感信息",
				"action.what.operation-resume": "继续暂停的 {op}",
				"action.what.unmerged": "与你一起解决未合并的文件",
				"action.what.sync": "把你的提交变基到上游并推送（强制推送前会询问）",
				"action.what.pull": "从上游更新此分支",
				"action.what.publish-first": "首次发布 {branch}",
				"action.what.publish-github": "将仓库发布到 GitHub",
				"action.what.unborn": "添加文件，然后提交",
				"action.what.publish-own": "以 {branch} 为名发布并设置上游",
				"action.what.push": "把本地提交推送到远程",
				"action.what.pr-conflict": "解决拉取请求 {n} 的冲突",
				"action.what.pr-changes": "处理拉取请求 {n} 的审查意见",
				"action.what.pr-review": "请人审查拉取请求 {n}",
				"action.what.pr-behind": "用基础分支更新拉取请求 {n}",
				"action.what.pr-merge": "合并拉取请求 {n}（压缩合并）",
				"action.what.commit-staged": "提交已暂存的改动",
				"action.what.commit-working": "暂存并提交工作区的改动",
				"action.what.checks": "查看拉取请求 {n} 的 CI 检查",
				"action.what.pr-view": "在 GitHub 上查看拉取请求 {n}",
				"action.what.pr-create": "为此分支创建拉取请求",
				"action.what.clean": "删除未跟踪文件（会先列出文件并询问）",
				"action.what.secrets": "检查可能的敏感信息",
				"secret.rule.private-key": "私钥",
				"secret.rule.github-token": "GitHub 令牌",
				"secret.rule.aws-access-key": "AWS 访问密钥",
				"secret.rule.stripe-secret-key": "Stripe 密钥",
				"secret.rule.slack-token": "Slack 令牌",
				"secret.rule.google-api-key": "Google API 密钥",
				"secret.rule.npm-token": "npm 令牌",
				"secret.rule.npm-auth-token": "npm 认证令牌",
				"secret.rule.env-file": ".env 文件",
				"secret.rule.key-file": "密钥文件",
				"secret.rule.credentials-file": "凭据文件",
				"row.why.in-sync": "工作区干净并与远程一致",
				"row.why.no-remote": "这些工作只保存在这台电脑上",
				"row.why.unmerged.one": "{n} 个提交尚未合并",
				"row.why.unmerged.other": "{n} 个提交尚未合并",
				"action.send": "发送 /gh {args} 给助手",
				"action.sending": "发送中…",
				"action.sent": "已发送给助手",
				"action.running": "助手正在运行…",
				"action.done": "助手已完成",
				"action.failed": "无法发送",
			}
		};

		function formatMessage(template, params) {
			if (typeof params !== "object" || params === null) return template;
			return template.replace(/\{(\w+)\}/gu, (match, name) => (name in params ? String(params[name]) : match));
		}

		let translate = (key, params) => formatMessage(UI_MESSAGES.en[key] ?? key, params);
		const t = (key, params) => translate(key, params);
		/** Set while the sessions service is available: sends a /gh message to the agent. */
		let sendGhAction = void 0;

		/** Every setup issue on a response, empty when the checkout is healthy. */
		function setupIssues(info) {
			return Array.isArray(info?.setup?.issues) ? info.setup.issues : [];
		}

		/** The localized reason for one issue. Unknown codes fall back to the code. */
		function setupIssueReason(issue) {
			if (issue === void 0 || issue === null) return void 0;
			const key = "setup.why." + String(issue.code);
			let reason = t(key);
			if (reason === key) reason = String(issue.code);
			if (issue.code === "identity-missing") {
				const missing = Array.isArray(issue.missing) && issue.missing.length > 0 ? issue.missing.join(", ") : "user.name, user.email";
				reason = t(key, { missing });
			}
			return reason;
		}

		/** The blocking issue wins; otherwise the first setup issue is the reason. */
		function setupReason(info) {
			const issues = setupIssues(info);
			return setupIssueReason(issues.find((issue) => issue.blocking === true) ?? issues[0]);
		}

		/** The card's setup row: every issue except no-remote, then the /gh setup hint. */
		function setupCardValue(info) {
			// `no-remote` has its own publish row with the warning and the action.
			const issues = setupIssues(info)
				.filter((issue) => issue.code !== "no-remote")
				.map(setupIssueReason)
				.filter((reason) => typeof reason === "string" && reason !== "");
			if (issues.length === 0) return void 0;
			issues.push(t("setup.hint"));
			return issues.join(" \u00B7 ");
		}

		function secretRuleLabel(rule) {
			const key = "secret.rule." + rule;
			const label = t(key);
			return label === key ? rule : label;
		}

		function secretFindingsNode(info) {
			const list = Array.isArray(info?.secrets) ? info.secrets : [];
			if (list.length === 0) return void 0;
			const total = typeof info.secretTotal === "number" ? info.secretTotal : list.length;
			const children = list.map((finding, index) => react_jsx_runtime.jsx("span", {
				key: finding.path + ":" + finding.rule + ":" + index,
				children: finding.path + " — " + secretRuleLabel(finding.rule)
			}));
			if (total > list.length) children.push(react_jsx_runtime.jsx("span", {
				key: "more",
				style: { color: "var(--dsw-alias-label-tertiary, #9ea7ad)" },
				children: t("file.more", { n: total - list.length })
			}));
			return react_jsx_runtime.jsx("span", {
				style: { display: "flex", flexDirection: "column", gap: "2px" },
				children
			});
		}

		const TOKEN_KEYS = {
			setup: "token.setup",
			resume: "token.resume",
			resolve: "token.resolve",
			sync: "token.sync",
			pull: "token.pull",
			update: "token.update",
			push: "token.push",
			publish: "token.publish",
			merge: "token.merge",
			commit: "token.commit",
			review: "token.review",
			"fix CI": "token.fixCI",
			"in sync": "token.inSync",
			secret: "token.secret"
		};

		function actionLabel(token) {
			const key = TOKEN_KEYS[token];
			return key === void 0 ? token : t(key);
		}

		function actionAria(token) {
			return t("action.aria", { action: actionLabel(token) });
		}

		const OPERATION_KEYS = {
			merge: "operation.merge",
			squash: "operation.squash",
			"cherry-pick": "operation.cherryPick",
			revert: "operation.revert",
			bisect: "operation.bisect",
			rebase: "operation.rebase",
			sequencer: "operation.sequencer"
		};

		function operationLabel(op) {
			const key = OPERATION_KEYS[op];
			if (key === void 0) return String(op);
			const text = t(key);
			return text === key ? String(op) : text;
		}

		const PR_STATE_KEYS = { passing: "pr.passing", pending: "pr.pending", failing: "pr.failing", none: "pr.none" };
		const REVIEW_KEYS = {
			APPROVED: "review.approved",
			CHANGES_REQUESTED: "review.changesRequested",
			REVIEW_REQUIRED: "review.required",
			COMMENTED: "review.commented",
			PENDING: "review.pending"
		};

		function reviewLabel(review) {
			const key = REVIEW_KEYS[String(review).toUpperCase()];
			if (key !== void 0) return t(key);
			return String(review).toLowerCase().replace(/_/g, " ");
		}

		/** Translate a server-provided i18n key and params, localizing the operation name. */
		function localizedMessage(key, params) {
			if (typeof key !== "string") return void 0;
			const args = { ...(params ?? {}) };
			if (args.op !== void 0) args.op = operationLabel(String(args.op));
			const text = t(key, args);
			return text === key ? void 0 : text;
		}

		function localizedReason(key, params, info) {
			if (key === "action.why.commit") return localizedMessage(key, { ...(params ?? {}), changes: formatFileBreakdown(info) });
			return localizedMessage(key, params);
		}

		function actionWhy(action, info) {
			if (action === void 0 || action === null) return void 0;
			if (action.args === "setup") return setupReason(info);
			return localizedReason(action.whyKey, action.whyParams, info) ?? action.why;
		}

		/** The sentence the next-step row and the picker show for an action. */
		function actionWhat(action) {
			if (action === void 0 || action === null) return void 0;
			if (action.args === "setup") return t("setup.what");
			return localizedMessage(action.whatKey, action.whatParams) ?? action.what;
		}

		/** The visible status key for one click-to-act send. */
		function nextStepStatusKey(state, running, wasRunning) {
			if (state === "sending") return "action.sending";
			if (state === "failed") return "action.failed";
			if (state === "sent") return running ? "action.running" : (wasRunning ? "action.done" : "action.sent");
			return void 0;
		}

		/**
		 * The next-step action: send the /gh invocation as a conversation message.
		 * The click keeps the agent's approval flow. The status line is the visible
		 * result of the send; the transcript and the badge carry the rest.
		 */
		function NextStepAction({ action, sessionId, useSessions, warning }) {
			const [state, setState] = react.useState("idle");
			const wasRunning = react.useRef(false);
			const running = useSessionRunning(useSessions, sessionId);
			if (running) wasRunning.current = true;
			react.useEffect(() => {
				setState("idle");
				wasRunning.current = false;
			}, [action.args]);
			const canSend = typeof sendGhAction === "function" && typeof sessionId === "string";
			const statusKey = nextStepStatusKey(state, running, wasRunning.current);
			const statusText = statusKey === void 0 ? null : t(statusKey);
			const command = "\u25B8 /gh " + action.args;
			const explanation = actionWhat(action) ?? "";
			const send = async () => {
				if (!canSend || state === "sending" || state === "sent") return;
				setState("sending");
				let result;
				try {
					result = await sendGhAction(sessionId, action.args);
				} catch {
					result = { ok: false };
				}
				setState(result !== void 0 && result !== null && result.ok === true ? "sent" : "failed");
			};
			const stack = { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "3px", minWidth: 0 };
			const commandStyle = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace", fontSize: "11px", lineHeight: "18px" };
			const explanationNode = explanation === "" ? null : react_jsx_runtime.jsx("span", {
				style: { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", fontSize: "11px", lineHeight: "16px", overflowWrap: "anywhere" },
				children: explanation
			});
			const warningNode = warning === void 0 || warning === null || warning === "" ? null : react_jsx_runtime.jsx("span", {
				style: { color: "var(--dsw-alias-state-warn-primary, #d29922)", fontSize: "11px", lineHeight: "16px", overflowWrap: "anywhere" },
				children: warning
			});
			const statusNode = statusText === null ? null : react_jsx_runtime.jsx("span", {
				role: "status",
				style: {
					color: statusKey === "action.failed"
						? "var(--dsw-alias-label-error, #d13438)"
						: statusKey === "action.sending" || statusKey === "action.running"
							? "var(--dsw-alias-state-business-primary, #3b82f6)"
							: "var(--dsw-alias-label-tertiary, #9ea7ad)",
					fontSize: "11px",
					lineHeight: "16px"
				},
				children: statusText
			});
			if (!canSend) {
				return react_jsx_runtime.jsxs("span", {
					style: stack,
					children: [
						warningNode,
						react_jsx_runtime.jsx("span", { style: commandStyle, children: command }),
						explanationNode
					]
				});
			}
			const disabled = state === "sending" || state === "sent";
			return react_jsx_runtime.jsxs("span", {
				style: stack,
				children: [
					warningNode,
					react_jsx_runtime.jsx("button", {
						type: "button",
						disabled,
						"aria-label": t("action.send", { args: action.args }),
						onClick: send,
						style: { ...ACTION_BUTTON, opacity: disabled ? 0.65 : 1, cursor: disabled ? "default" : "pointer" },
						children: react_jsx_runtime.jsx("span", { style: commandStyle, children: command })
					}),
					explanationNode,
					statusNode
				]
			});
		}

		/** The card row that carries the click-to-act action. */
		function nextStepRow(info, sessionId, useSessions) {
			const action = info?.next;
			if (action === void 0 || action === null) return void 0;
			return cardRow(t("label.nextStep"), react_jsx_runtime.jsx(NextStepAction, { action, sessionId, useSessions }));
		}

		/** The server's standing publish action, when this checkout has no remote. */
		function publishAction(info) {
			const actions = Array.isArray(info?.actions) ? info.actions : [];
			return actions.find((action) => action !== null && typeof action === "object" && action.args === "publish");
		}

		/** The publish warning, with its click-to-act button, for both cards. */
		function publishRow(info, sessionId, useSessions) {
			const action = publishAction(info);
			if (action === void 0) return void 0;
			return cardRow(t("label.publish"), react_jsx_runtime.jsx(NextStepAction, {
				action,
				sessionId,
				useSessions,
				warning: actionWhy(action, info)
			}));
		}

		/**
		 * Module-level git-status cache. Entries are invalidated by SSE events,
		 * never by age — and BOUNDED, because a long-lived tab opens and closes
		 * many sessions and nothing else removes an entry. When the cap is
		 * exceeded the oldest-INSERTED key is evicted (Map order is insertion,
		 * not use); an evicted surface simply refetches, which the in-flight map
		 * collapses like any other request.
		 */
		const GIT_CACHE = new Map();
		/** The cache's entry bound — each surface is one key, plus lazy detail keys. */
		const GIT_CACHE_LIMIT = 64;
		/** In-flight fetches per cacheKey: bursts collapse into one request. */
		const GIT_INFLIGHT = new Map();
		/** Slow safety-net poll: refreshes even if the SSE stream is silently dead. */
		const FALLBACK_POLL_MS = 60000;

		/**
		 * A request target names WHO is asking, never a filesystem path — the node
		 * half resolves the directory itself, so a surface never needs to know
		 * one. Every surface here targets its conversation (`session`). The query
		 * string doubles as the cache key.
		 *
		 * The two optional additions, each an explicit request:
		 *   - `detail=1` — recent commits and stash for the chip's hover card;
		 *   - `pr=1` — the branch's GitHub PR/CI state, which both the chip and
		 *     the row token need (the leading glyph and the hover card share this
		 *     exact key, so they cost one request between them).
		 */
		function targetQuery(target, options) {
			if (target === void 0 || target.id === void 0) return void 0;
			const param = target.kind === "workspace" ? "workspace" : "session";
			let query = param + "=" + encodeURIComponent(target.id);
			if (options?.pr === true) query += "&pr=1";
			if (options?.detail === true) query += "&detail=1";
			return query;
		}

		//#region SSE change feed (one EventSource per page, ref-counted)
		const eventListeners = new Set();
		let eventSource = null;

		function subscribeGitEvents(onChange) {
			eventListeners.add(onChange);
			if (eventSource === null) {
				eventSource = new EventSource("/api/git-badge/events");
				// NAMED frames: the node half writes `event: change`, and onmessage
				// never fires for a named event
				eventSource.addEventListener("change", (message) => {
					let payload;
					try {
						payload = JSON.parse(message.data);
					} catch {
						return;
					}
					// The server names the workspace it watched, so a subscriber that
					// asked by id matches without ever knowing a path. Each
					// subscriber refetches itself, and the per-key in-flight map
					// collapses the resulting burst into one request.
					for (const fn of [...eventListeners]) {
						try {
							fn(payload);
						} catch {
							/* one bad subscriber must not starve the rest */
						}
					}
				});
			}
			return () => {
				eventListeners.delete(onChange);
				if (eventListeners.size === 0 && eventSource !== null) {
					eventSource.close();
					eventSource = null;
				}
			};
		}
		//#endregion

		/**
		 * Shared git-status hook. Fetches once on mount and then only when the
		 * node half's watcher reports a change for this target (SSE), plus a slow
		 * safety-net poll in case the stream dies silently. Returns undefined
		 * while loading and for non-git workspaces.
		 *
		 * `options.detail` / `options.pr` ask the node half for the chip's extras
		 * (see targetQuery). `options.enabled: false` holds the fetch back
		 * entirely — that is what makes the hover card's extra fields LAZY: the
		 * chip renders without them and only starts paying for a `log -10` plus a
		 * stash list once a pointer actually rests on it. The hook is still called
		 * unconditionally (hooks may not be conditional); the GATE is inside.
		 */
		function useGitStatus(target, options) {
			const enabled = options?.enabled !== false;
			const cacheKey = targetQuery(target, options);
			const hit = cacheKey === void 0 ? void 0 : GIT_CACHE.get(cacheKey);
			// state carries the key it belongs to: switching conversations changes
			// the key, and showing the previous session's badge until the new fetch
			// lands would be wrong
			const [state, setState] = react.useState({ key: cacheKey, data: hit === void 0 ? void 0 : hit.data });
			react.useEffect(() => {
				if (cacheKey === void 0 || !enabled) return;
				let alive = true;
				// The workspace this target resolved to, taken from the response (the
				// server echoes it). THIS is what events are matched against: an event
				// carries a workspace id, and a session-targeted chip has only a
				// session id, so comparing the two directly never matches.
				let resolvedWorkspace;
				// Re-seed from cache when the key changes (switching conversations):
				// render the last-known badge immediately instead of blanking until the
				// fetch lands, and take the workspace id from it so events still match.
				const cached = GIT_CACHE.get(cacheKey);
				if (cached !== void 0) {
					if (typeof cached.data?.workspace === "string") resolvedWorkspace = cached.data.workspace;
					setState({ key: cacheKey, data: cached.data });
				}
				const apply = (data) => {
					// A degraded response (git timeout/failure) must never clobber a
					// good cached badge — keep the last-known state until a real
					// event or the fallback poll succeeds.
					if (data !== null && data.error !== void 0 && GIT_CACHE.has(cacheKey)) return;
					if (data !== null && typeof data.workspace === "string") resolvedWorkspace = data.workspace;
					GIT_CACHE.set(cacheKey, { data });
					if (GIT_CACHE.size > GIT_CACHE_LIMIT) {
						GIT_CACHE.delete(GIT_CACHE.keys().next().value);
					}
					if (alive) setState({ key: cacheKey, data });
				};
				const load = () => {
					// dedupe: an in-flight fetch for this key serves all callers
					let pending = GIT_INFLIGHT.get(cacheKey);
					if (pending === void 0) {
						pending = fetch("/api/git-badge?" + cacheKey)
							.then((r) => r.json())
							.finally(() => GIT_INFLIGHT.delete(cacheKey));
						GIT_INFLIGHT.set(cacheKey, pending);
					}
					pending.then(apply).catch(() => {});
				};
				load();
				const unsubscribe = subscribeGitEvents((payload) => {
					// An event with no workspace id (no watcher record for that path)
					// cannot be attributed, and neither can one arriving before we have
					// resolved our own target — refetch rather than guess, since a
					// missed refresh is the bug this guards and an extra request is cheap
					// (the in-flight map collapses bursts).
					if (payload.workspace === void 0 || resolvedWorkspace === void 0 || payload.workspace === resolvedWorkspace) load();
				});
				const fallback = setInterval(load, FALLBACK_POLL_MS);
				return () => {
					alive = false;
					unsubscribe();
					clearInterval(fallback);
				};
			}, [cacheKey, enabled]);
			return state.key === cacheKey ? state.data : void 0;
		}

		/**
		 * The actions BOTH surfaces render — the server's list, verbatim.
		 *
		 * This half used to re-derive pull/push/commit/pr from the raw counts,
		 * which meant two implementations of the same conditions drifting apart:
		 * the card once promoted a client-only extra into its action row, and
		 * `/gh pr` was offered on the default branch. The node half owns the
		 * rules and the ranking now; the client adds presentation only — the risk
		 * gate for `clean`, and the labels.
		 */
		function ghSkillActions(info) {
			if (info === void 0 || info === null) return [];
			if (info.git !== true && setupIssues(info).length === 0) return [];
			return Array.isArray(info.actions) ? info.actions : [];
		}

		/**
		 * The risk gate the menu shows for `/gh clean`, in the host's own
		 * confirmation shape (RiskConfirmation: title, description, an acknowledge
		 * checkbox, two button labels). Confirm stays disabled until the box is
		 * ticked — that is the "are you sure?", before the invocation is even sent.
		 * The agent then re-establishes the exact list with `git clean -n` and asks
		 * again: two gates, because this one names the risk and that one names the
		 * files.
		 */
		function cleanGate() {
			return {
				title: t("clean.title"),
				description: t("clean.description"),
				acknowledgeLabel: t("clean.acknowledge"),
				cancelLabel: t("clean.cancel"),
				confirmLabel: t("clean.confirm")
			};
		}

		/**
		 * Base/dirty suffix — INPUT CHIP ONLY. The sidebar row shows status alone;
		 * the chip is the surface that carries the numbers. Rule set:
		 *  - dirty files render as ✎n (pencil = worktree files, distinct from
		 *    the ↑/↓ commit axis)
		 *  - while dirty, BOTH counts render including zeros (↑0 ↓2 ✎3),
		 *    so every number is positionally attributable
		 *  - clean workspaces stay quiet: arrows only when nonzero, no ✎ at 0
		 *  - no base known: arrows omitted entirely
		 */
		/** The base branch's name, for the arrows and the card's base row. */
		function baseNameFor(info) {
			return typeof info?.mainBranch === "string" && info.mainBranch !== "" ? info.mainBranch : "main";
		}

		/**
		 * The BASE ahead/behind arrows and the base's name (" ↑4 ↓0 main"), the
		 * branch's standing against the branch it will merge into. Naming the base
		 * stops the arrows from reading as the git-native upstream count. The
		 * branch's own remote sync is not a number here: the action glyph (`push`,
		 * `pull`) carries the actionable part.
		 */
		function formatBaseSync(info) {
			const hasBase = info.mainAhead !== void 0 || info.mainBehind !== void 0;
			const files = (info.changedFiles || 0) + (info.untrackedFiles || 0);
			if (!hasBase || (files === 0 && !(info.mainAhead > 0) && !(info.mainBehind > 0))) return "";
			return " \u2191" + (info.mainAhead || 0) + " \u2193" + (info.mainBehind || 0) + " " + baseNameFor(info);
		}

		/** The ✎n file count (" ✎3"), or "". */
		function formatFileCount(info) {
			const files = (info.changedFiles || 0) + (info.untrackedFiles || 0);
			return files > 0 ? " \u270E" + files : "";
		}

		/**
		 * PR / CI token — INPUT CHIP ONLY, and absent entirely when the node half
		 * has nothing to say (no `gh`, no GitHub remote, no PR for the branch), so
		 * a machine without `gh` sees precisely the chip it saw before.
		 *
		 * The state glyph is not the only channel: the token carries an accessible
		 * name spelling the state out, the same rule the status mark follows.
		 */
		const PR_STATE_GLYPH = { passing: "\u2713", pending: "\u2026", failing: "\u2717", none: "" };
		/** The PR's state label, defaulting to "no checks". */
		function prStateLabel(pr) {
			const key = PR_STATE_KEYS[pr.state] ?? PR_STATE_KEYS.none;
			return t(key);
		}

		/**
		 * The CI state -> colour, for the token's STATE GLYPH only. The number and
		 * the link keep the chip's own muted colour, so the token still reads as one
		 * row and only the state shouts. These are the same app state tokens the
		 * action glyph uses.
		 */
		const PR_STATE_COLOUR = {
			passing: "var(--dsw-alias-state-success-primary, #30a46c)",
			pending: "var(--dsw-alias-state-warn-primary, #d29922)",
			failing: "var(--dsw-alias-state-error-primary, #e5484d)"
		};

		/** The PR token's parts, so its plain text and its coloured form cannot drift. */
		function prTokenParts(info) {
			const pr = info.pr;
			if (pr === void 0 || pr === null || pr.number === void 0) return null;
			const state = PR_STATE_GLYPH[pr.state] === void 0 ? "none" : pr.state;
			return {
				number: " PR#" + pr.number,
				glyph: PR_STATE_GLYPH[state],
				colour: PR_STATE_COLOUR[state] ?? META_STYLE.color,
				draft: pr.draft === true ? " " + t("pr.draft") : ""
			};
		}

		/** The token's accessible name: "pull request 142, checks failing, draft". */
		function prTokenLabel(info) {
			const pr = info.pr;
			if (pr === void 0 || pr === null || pr.number === void 0) return void 0;
			const state = prStateLabel(pr);
			return t("pr.tokenLabel", { n: pr.number, state, draft: pr.draft === true ? t("pr.draftSuffix") : "" });
		}

		/**
		 * The PR's web URL, or undefined — the token is a LINK only when the node
		 * half vouched for a URL, and is plain text otherwise (no `gh`, no GitHub
		 * remote, an unauthenticated `gh`: the token still appears, it just does not
		 * pretend to be clickable, so there is no dead link to discover).
		 *
		 * The protocol is re-checked HERE even though the node half already dropped
		 * a non-http(s) value: an `href` is the one place a payload string becomes
		 * executable, so the element that creates it verifies its own input rather
		 * than trusting an upstream guard to stay in place. The shell's own markdown
		 * renderer guards its links the same way.
		 */
		function prLinkUrl(info) {
			const pr = info.pr;
			if (pr === void 0 || pr === null || typeof pr.url !== "string") return void 0;
			try {
				const { protocol } = new URL(pr.url);
				return protocol === "http:" || protocol === "https:" ? pr.url : void 0;
			} catch {
				return void 0;
			}
		}

		/**
		 * In-progress operation token — INPUT CHIP ONLY (the row shows the status
		 * tree alone). A paused rebase or cherry-pick whose conflicts are all
		 * already staged has no unmerged files, so the three-state summary cannot
		 * distinguish it from ordinary dirty work; this says which
		 * history-rewriting operation git is waiting on.
		 */
		/** ` ⚔rebase` when an operation is paused, else "". */
		function formatOperationToken(info) {
			if (info.operation === void 0 || info.operation === null) return "";
			return " \u2694" + operationLabel(info.operation);
		}

		/**
		 * NOTE: a worktree's NAME is deliberately NOT part of the chip's text. It is
		 * long, it competes with the branch for the same glance, and the full-colour
		 * tree beside the branch (chipWorktreeMark) already says THAT the checkout is
		 * a linked worktree. WHICH tree it is belongs to the hover card's `worktree`
		 * row — see worktreeDetail. (The old append-unless-redundant rule lived here;
		 * it is gone with the name.)
		 */

		const META_STYLE = {
			color: "var(--dsw-alias-label-tertiary, #9ea7ad)",
			fontSize: "12px",
			lineHeight: "20px",
			flex: "none",
			whiteSpace: "nowrap"
		};

		/**
		 * Session-row badge — the ACTION, and nothing else:
		 *   Session title…                                        merge
		 *
		 * An experiment in what a sidebar row is FOR. It used to carry the chip's mark
		 * plus a PR token; it now answers exactly one question — does this conversation
		 * need me? — in one word, and says nothing otherwise. The chip keeps the mark,
		 * the branch, the counts and the PR/CI token, because that is the surface for
		 * "where am I, and what is the state".
		 *
		 * Consequences, all deliberate: the row no longer shows local status (clean /
		 * dirty / ahead / behind) at a glance, no longer carries the worktree's tree
		 * SHAPE, and a silent row cannot distinguish "nothing to do" from "no PR" or
		 * "no gh". Those answers live in the hover line below, which also names the
		 * pull request the action refers to.
		 *
		 * Targets the row's `sessionId`: the node half resolves the session to the
		 * checkout it is working in. `workspaceId` arrives in the owner share and is
		 * deliberately unused — the flat and search lists render without one, which is
		 * what keeps badges off them.
		 *
		 * `pr: true` is what makes an action possible at all (`merge` especially). It
		 * costs one forge read per (repository, branch) per TTL, and the detail line
		 * below reuses THIS request rather than issuing its own.
		 */
		/**
		 * Severity -> colour. The NODE half decides the severity
		 * (`error` | `warn` | `success` | `business`) and every surface paints from
		 * that one field, so the chip and the row cannot disagree about how loud a
		 * state is. Colour here means SEVERITY — how much this needs you — rather
		 * than identity: a broken build and a conflict are the loud ones, a requested
		 * review is a nudge, `merge` is the all-clear, and routine work is the quiet
		 * blue end of the same ramp rather than outside it. The WORD remains the
		 * channel (colour only reinforces it), and the tokens are the app's own, so
		 * both themes work.
		 */
		const SEVERITY_FILL = {
			error: "var(--dsw-alias-state-error-primary, #e5484d)",
			warn: "var(--dsw-alias-state-warn-primary, #d29922)",
			success: "var(--dsw-alias-state-success-primary, #30a46c)",
			business: "var(--dsw-alias-state-business-primary, #3b82f6)"
		};

		/**
		 * Action -> TEXT glyph. The SHAPE channel for the tokens whose icon is a
		 * character. The drawn tokens (see DRAWN_ICONS) deliberately have
		 * NO entry here: a leftover text fallback would be a second, unreachable
		 * rendering of the same icon — and for `merge` it was exactly the check mark
		 * the drawn Octicon replaced.
		 *
		 * A missing entry degrades to the bare word.
		 */
		const ACTION_GLYPH = {
			resume: "\u23F5",
			resolve: "!",
			"fix CI": "\u2717",
			review: "\u25C6",
			commit: "\u271A",
			setup: "\u2699"
		};

		/**
		 * The icons DRAWN rather than typed, each with its own grid and render size.
		 *
		 * `↑ ↓ ⇄ ↻` are hairline strokes in the shell's font, and no weight or size
		 * makes them as solid as the filled glyphs; these four are paths on a 12x12
		 * grid, painted with `currentColor`, so each arrow matches the text's weight
		 * and centres on it. `in sync` is drawn for the same reason: the idle disc
		 * must be exactly round, not a font's idea of a circle.
		 *
		 * `merge` is Remix Icon's `git-merge-line` (24x24), vendored VERBATIM rather
		 * than redrawn, and rendered at 16px to fill the row's trailing icon strip.
		 * Unicode has no merge glyph at all, so every tool draws this shape family.
		 * Its ink is inset (about 16 of its 24 units), so at 16px it puts down
		 * ~10.7px — the arrows' weight, which a 12px render would miss.
		 *
		 * The remaining tokens stay text.
		 */
		const DRAWN_ICONS = {
			push: { size: 12, viewBox: "0 0 12 12", shapes: [{ d: "M6 1 L10.6 6.6 H7.5 V11 H4.5 V6.6 H1.4 Z" }] },
			// The first publish uses the push arrow: the direction is the same.
			publish: { size: 12, viewBox: "0 0 12 12", shapes: [{ d: "M6 1 L10.6 6.6 H7.5 V11 H4.5 V6.6 H1.4 Z" }] },
			pull: { size: 12, viewBox: "0 0 12 12", shapes: [{ d: "M6 11 L1.4 5.4 H4.5 V1 H7.5 V5.4 H10.6 Z" }] },
			sync: {
				size: 12,
				viewBox: "0 0 12 12",
				shapes: [
					{ d: "M1.5 3.4 H8.4 V2 L11 4 L8.4 6 V4.6 H1.5 Z" },
					{ d: "M10.5 8.6 H3.6 V10 L1 8 L3.6 6 V7.4 H10.5 Z" }
				]
			},
			update: {
				size: 12,
				viewBox: "0 0 12 12",
				shapes: [
					{ d: "M6 1.9 A4.1 4.1 0 1 1 1.9 6", stroke: true },
					{ d: "M4.3 0.4 L8.3 1.9 L4.3 3.4 Z" }
				]
			},
			"in sync": { size: 12, viewBox: "0 0 12 12", shapes: [{ circle: true }] },
			secret: {
				size: 14,
				viewBox: "0 0 14 14",
				shapes: [
					{ d: "M4 4.5 A2.5 2.5 0 1 1 4 9.5 A2.5 2.5 0 1 1 4 4.5", stroke: true },
					{ d: "M6.5 7 H12.5", stroke: true },
					{ d: "M10.6 7 V9.4", stroke: true },
					{ d: "M12.5 7 V8.8", stroke: true }
				]
			},
			// Remix Icon `git-merge-line` (24x24), vendored verbatim from
			// https://github.com/Remix-Design/RemixIcon/blob/master/icons/Development/git-merge-line.svg
			// EXP-1: this is an experiment. Swapping back to GitHub's Octicon
			// `git-merge` is this one entry — a 16x16 grid, same shape family.
			merge: {
				size: 16,
				viewBox: "0 0 24 24",
				shapes: [{ d: "M7.10508 8.78991C7.45179 10.0635 8.61653 11 10 11H14C16.4703 11 18.5222 12.7915 18.9274 15.1461C20.1303 15.5367 21 16.6668 21 18C21 19.6569 19.6569 21 18 21C16.3431 21 15 19.6569 15 18C15 16.7334 15.7849 15.6501 16.8949 15.2101C16.5482 13.9365 15.3835 13 14 13H10C8.87439 13 7.83566 12.6281 7 12.0004V15.1707C8.16519 15.5825 9 16.6938 9 18C9 19.6569 7.65685 21 6 21C4.34315 21 3 19.6569 3 18C3 16.6938 3.83481 15.5825 5 15.1707V8.82929C3.83481 8.41746 3 7.30622 3 6C3 4.34315 4.34315 3 6 3C7.65685 3 9 4.34315 9 6C9 7.26661 8.21506 8.34988 7.10508 8.78991ZM6 7C6.55228 7 7 6.55228 7 6C7 5.44772 6.55228 5 6 5C5.44772 5 5 5.44772 5 6C5 6.55228 5.44772 7 6 7ZM6 19C6.55228 19 7 18.5523 7 18C7 17.4477 6.55228 17 6 17C5.44772 17 5 17.4477 5 18C5 18.5523 5.44772 19 6 19ZM18 19C18.5523 19 19 18.5523 19 18C19 17.4477 18.5523 17 18 17C17.4477 17 17 17.4477 17 18C17 18.5523 17.4477 19 18 19Z" }]
			}
		};

		/**
		 * The icon NODE: a drawn shape for the drawn tokens, a text glyph for the
		 * rest. The parent span carries the accessible name, so the drawing is
		 * decoration (`aria-hidden`).
		 */
		function actionGlyphNode(token) {
			const icon = DRAWN_ICONS[token];
			if (icon === void 0) return ACTION_GLYPH[token] ?? token;
			return react_jsx_runtime.jsx("svg", {
				viewBox: icon.viewBox,
				width: icon.size,
				height: icon.size,
				"aria-hidden": true,
				focusable: "false",
				style: { display: "block", flex: "none", color: "inherit" },
				children: icon.shapes.map((shape, index) => shape.circle === true
					? react_jsx_runtime.jsx("circle", {
						cx: shape.cx ?? 6,
						cy: shape.cy ?? 6,
						r: shape.r ?? 5,
						fill: "currentColor"
					}, "shape-" + index)
					: react_jsx_runtime.jsx("path", shape.stroke === true
						? { d: shape.d, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }
						: { d: shape.d, fill: "currentColor" }, "shape-" + index))
			});
		}

		/**
		 * The icon's own type style, for the TEXT glyphs only. A drawn arrow is a
		 * fixed 12px box, so size and weight do not apply to it; the six text glyphs
		 * sit one pixel larger than the surrounding 12px text.
		 */
		const GLYPH_TEXT = { fontSize: "13px" };

		/**
		 * The row's own run state, from the shell's standard kit.
		 *
		 * The renderer that assembles slots hands EVERY entry the sessions store as
		 * a selector hook (`useSessions`) — the same kit that supplies
		 * `useWorkspaces` — which is how a row can tell an idle session from one
		 * mid-turn without the row slot having to carry it. A shell that does not
		 * seed that kit leaves the prop undefined: then we cannot know, and the
		 * glyph behaves exactly as it did before rather than guessing "idle".
		 *
		 * One helper and one call site, so the hook order is identical on every path.
		 */
		function useSessionRunning(useSessions, sessionId) {
			const select = typeof useSessions === "function" ? useSessions : () => void 0;
			return select((state) => state?.byId?.[sessionId]?.running) === true;
		}

		/**
		 * Report the idle gate ONCE, the way the boot diagnostics report the
		 * hover controls. Whether the shell actually handed a slot the
		 * sessions store is invisible from anywhere else, and a gate that silently
		 * never fires is indistinguishable from a gate that never needed to.
		 */
		let idleGateReported = false;
		function reportIdleGate(present) {
			if (idleGateReported) return;
			idleGateReported = true;
			console.info(
				"[dsh-git-badge] session-row idle gate = " +
					(present
						? "on (the standard kit supplies useSessions)."
						: "off (no useSessions prop) — the token cannot tell a running turn, so it shows as before.")
			);
		}

		/**
		 * The row's token glyph — the row's compact signal, on upstream's own
		 * `sidebar.session.row.trailing` seat. No patch and no seam.
		 *
		 * The trailing strip is the per-row seat that stays mounted in every
		 * non-blank state, after the time label and before the pin marker. It is
		 * hidden by CSS while the row is hovered, so the glyph needs no logic to
		 * yield to the row's own hover card. Upstream's leading cell stays its own:
		 * it keeps the status dot in every state.
		 *
		 * It asks for PR state too (`pr: true`), the SAME query the row card uses,
		 * so the glyph shows the same PR tokens (`merge`, `review`, `fix CI`) as
		 * the card — not only the local ones. The matching query string means the
		 * glyph and the card share one cache entry and one in-flight read. The
		 * price is one forge read per row per TTL.
		 *
		 * Geometry: the strip is `flex:none` and the row has `gap:0`, so a word
		 * would overflow into the time label. Only one glyph is drawn, and no
		 * wrapper changes the strip's box.
		 *
		 * The glyph is NOT `aria-hidden`: with no word beside it, it is the
		 * accessible name. With nothing to say the strip renders NOTHING: no token
		 * means no action, so there is no icon and no colour to explain.
		 *
		 * It carries NO hover of its own. The row is already a HoverCard anchor,
		 * and the explanation rides the row's own card (SessionGitDetail) — so
		 * hovering the session line shows the card while the strip hides.
		 */
		function RowTokenGlyph({ sessionId, useSessions }) {
			const running = useSessionRunning(useSessions, sessionId);
			const info = useGitStatus(sessionId === void 0 ? void 0 : { kind: "session", id: sessionId }, { pr: true, enabled: !running });
			reportIdleGate(typeof useSessions === "function");
			if (running) return null;
			if (sessionId === void 0 || info === void 0) return null;
			if (info.git !== true && setupIssues(info).length === 0) return null;
			const token = info.rowToken;
			if (typeof token === "string" && token !== "") {
				const colour = SEVERITY_FILL[info.rowSeverity];
				return react_jsx_runtime.jsx("span", {
					role: "img",
					"aria-label": actionAria(token),
					style: { ...META_STYLE, ...(colour === void 0 ? {} : { color: colour }), ...GLYPH_TEXT, display: "inline-flex", alignItems: "center" },
					children: actionGlyphNode(token)
				});
			}
			return null;
		}


		const CARD_CONTAINER = {
			display: "flex",
			flexDirection: "column",
			gap: "4px",
			fontSize: "12px",
			lineHeight: "18px",
			// Auto-width: the card fits its widest row instead of a guessed
			// constant, capped at 600px. The Tooltip's maxWidth must stay >= the
			// cap or IT becomes the clamp.
			width: "max-content",
			maxWidth: "600px"
		};
		const CARD_ROW = { display: "flex", gap: "8px", alignItems: "baseline" };
		const CARD_LABEL = { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", flex: "none", minWidth: "62px" };
		const CARD_VALUE = { minWidth: 0, overflowWrap: "anywhere", whiteSpace: "normal" };
		// The chip card's HEADER: the action sentence as a heading, not a labelled
		// row. `fontWeight` is also the hook the suite uses to find it.
		const CHIP_HEADER = { display: "flex", alignItems: "baseline", gap: "6px", fontWeight: 600 };
		// A section rule between the checkout rows and the branch rows. The label
		// makes the split explicit instead of leaving `state`/`base` to look like
		// more checkout detail.
		const CARD_DIVIDER = {
			marginTop: "4px",
			paddingTop: "6px",
			borderTop: ".5px solid var(--dsw-alias-border-l4, #e4e8eb)",
			color: "var(--dsw-alias-label-tertiary, #9ea7ad)",
			fontSize: "10px",
			lineHeight: "14px",
			letterSpacing: ".08em",
			textTransform: "uppercase"
		};

		/** One label/value row — the shape every hover body shares. */
		function cardRow(label, value) {
			return react_jsx_runtime.jsxs("div", {
				style: CARD_ROW,
				children: [
					react_jsx_runtime.jsx("span", { style: CARD_LABEL, children: label }),
					react_jsx_runtime.jsx("span", { style: CARD_VALUE, children: value })
				]
			}, label);
		}

		/** Push one label/value row unless the value is empty. */
		function addRow(rows, label, value) {
			if (value === void 0 || value === null || value === "") return;
			rows.push(cardRow(label, value));
		}

		/**
		 * The action SENTENCE as a raw value. SHARED by the session-row card
		 * (actionRow wraps it in the card label/value shape) and the chip card
		 * (actionHeader wraps it in a heading), so the two cannot describe the icon
		 * differently. Returns undefined when the checkout has no token.
		 *
		 * The glyph is DECORATION here: the word follows it, so `aria-hidden` keeps
		 * the accessible name the bare action.
		 */
		function actionRow(info) {
			const token = info?.rowToken;
			if (typeof token !== "string" || token === "") return void 0;
			const serverWhy = typeof info.rowTokenWhy === "string" && info.rowTokenWhy !== "" ? info.rowTokenWhy : void 0;
			const why = token === "setup"
				? (setupReason(info) ?? serverWhy)
				: (localizedReason(info.rowWhyKey, info.rowWhyParams, info) ?? serverWhy);
			const colour = SEVERITY_FILL[info.rowSeverity];
			const value = [];
			if (DRAWN_ICONS[token] !== void 0 || ACTION_GLYPH[token] !== void 0) {
				value.push(react_jsx_runtime.jsx("span", {
					"aria-hidden": true,
					style: { color: colour === void 0 ? META_STYLE.color : colour, fontWeight: 700, display: "inline-flex", alignItems: "center" },
					children: actionGlyphNode(token)
				}, "action-glyph"));
				value.push(" ");
			}
			value.push(actionLabel(token) + (why === void 0 ? "" : " \u2014 " + why));
			return value;
		}

		/**
		 * The chip card's HEADER: the same sentence actionRow produces, rendered as a
		 * heading so the checkout's verdict leads the card instead of sitting in a
		 * labelled row. It calls actionRow, so the two surfaces cannot drift.
		 */
		function actionHeader(info) {
			const value = actionRow(info);
			if (value === void 0) return void 0;
			return react_jsx_runtime.jsx("div", { style: CHIP_HEADER, children: value }, "action-header");
		}

		/**
		 * Session-row hover card — everything the action glyph cannot say: what the
		 * action means and why, which checkout the row's status describes, and which
		 * pull request it refers to. It renders through the upstream
		 * sidebar.session.row.hover seat, inside the card upstream already opens for
		 * a row.
		 *
		 * LABEL/VALUE ROWS, the shape the chip card uses. The `action` row comes from
		 * the shared actionRow() helper, so the two cards cannot describe the icon
		 * differently; `checkout` and `pull request` follow.
		 *
		 * This matters MORE now that the row shows only a glyph: `merge` with no way
		 * to see merge WHAT would be a nag rather than a hint, so the card renders
		 * whenever there is something to name — the row's action, a worktree, a pull
		 * request, or any combination.
		 *
		 * It makes no request of its own: the same `{ pr: true }` query as the
		 * leading glyph resolves to the same cache key, so a card that mounts for
		 * every row still costs one fetch per row, and a cold cache is served by
		 * the glyph's own in-flight request.
		 *
		 * Only a WORKTREE's checkout is spelled out. For a main checkout the branch is
		 * the ordinary case and repeating it on every session's card would be noise;
		 * a tree, by contrast, is exactly what the row's own title cannot tell you.
		 */
		function SessionGitDetail({ sessionId, useSessions }) {
			const info = useGitStatus(sessionId === void 0 ? void 0 : { kind: "session", id: sessionId }, { pr: true });
			if (info === void 0) return null;
			if (info.git !== true && setupIssues(info).length === 0) return null;
			const rows = [];
			const add = (label, value) => addRow(rows, label, value);
			// The HEADER, the shape the chip card leads with: the same sentence from
			// the same actionRow, so the two cards cannot describe the icon
			// differently, and the sentence gains the 62px label column's width.
			const header = actionHeader(info);
			if (header !== void 0) rows.push(header);
			const next = nextStepRow(info, sessionId, useSessions);
			if (next !== void 0) rows.push(next);
			const publish = publishRow(info, sessionId, useSessions);
			if (publish !== void 0) rows.push(publish);
			add(t("label.secrets"), secretFindingsNode(info));
			add(t("setup.label"), setupCardValue(info));
			if (info.git === true) {
				if (info.isWorktree === true) {
					// WHICH tree, not just that there is one: the row's glyph cannot say
					// it, and the branch is ordinary for a main checkout.
					const name = typeof info.worktreeName === "string" ? info.worktreeName : "";
					add(t("label.checkout"), name === "" ? String(info.branch) : t("worktree.onBranch", { name, branch: info.branch }));
				}
				// The dirty breakdown, so a higher-ranked token cannot hide uncommitted
				// work. formatFileBreakdown says "clean" when there is none; a clean row
				// keeps its short card.
				if (hasFileChanges(info)) add(t("label.changes"), formatFileBreakdown(info));
				add(t("label.pullRequest"), formatPrDetail(info.pr));
			}
			if (rows.length === 0) return null;
			// The row's hover card is upstream's FIXED-WIDTH box: HoverCard.module.css
			// pins `.card` to 244px. `width: max-content` (CARD_CONTAINER) would
			// overflow it, so the stack FILLS the box instead and the value cells wrap
			// inside it. The chip card is different — its Tooltip sizes to the content,
			// so it keeps max-content.
			return react_jsx_runtime.jsx("div", {
				style: { ...CARD_CONTAINER, width: "100%", maxWidth: "100%" },
				children: rows
			});
		}

		/**
		 * The chip's `✎n` is one number for four different things; the card splits
		 * it, so "ready to commit" is distinguishable from "not staged yet". The
		 * collapsed caveat is the node half's own honesty flag: when the untracked
		 * walk blew its budget the count is a DIRECTORY count, and saying so beats
		 * presenting an under-count as exact.
		 */
		function formatFileBreakdown(info) {
			const parts = [];
			if ((info.stagedFiles || 0) > 0) parts.push(t("file.staged", { n: info.stagedFiles }));
			if ((info.unstagedFiles || 0) > 0) parts.push(t("file.unstaged", { n: info.unstagedFiles }));
			if ((info.unmergedFiles || 0) > 0) parts.push(t("file.unmerged", { n: info.unmergedFiles }));
			const untracked = info.untrackedFiles || 0;
			if (untracked > 0) {
				parts.push(t(info.untrackedMode === "collapsed" ? "file.untrackedCollapsed" : "file.untracked", { n: untracked }));
			}
			return parts.length === 0 ? t("file.clean") : parts.join(" \u00B7 ");
		}

		/** Whether there is any file-level change to show. Never compare against translated text. */
		function hasFileChanges(info) {
			return (info?.stagedFiles || 0) + (info?.unstagedFiles || 0) + (info?.unmergedFiles || 0) + (info?.untrackedFiles || 0) > 0;
		}

		/** The PR's full state as text, for the card: "#142 · checks failing · draft · review approved". */
		function formatPrDetail(pr) {
			if (pr === void 0 || pr === null || pr.number === void 0) return void 0;
			const state = prStateLabel(pr);
			const bits = ["#" + pr.number, state];
			if (pr.draft === true) bits.push(t("pr.draft"));
			if (pr.review !== void 0) bits.push(reviewLabel(pr.review));
			if (pr.open === false) bits.push(t("pr.notOpen"));
			return bits.join(" \u00B7 ");
		}

		/**
		 * The `checkout` row: the directory the CONVERSATION itself names, present
		 * only when the badge is describing a FOLLOWED worktree instead. The chip's
		 * branch and counts are the tree's in that case, so without this row the
		 * checkout's own state is nowhere on screen. Branch, then files (or "clean"),
		 * then sync counts only when they are nonzero — the chip's own rule.
		 */
		function formatCheckoutDetail(checkout) {
			if (checkout === void 0 || checkout === null || typeof checkout.branch !== "string") return void 0;
			const files = (checkout.changedFiles || 0) + (checkout.untrackedFiles || 0);
			const bits = [checkout.branch, files > 0 ? "\u270E" + files : t("file.clean")];
			if ((checkout.ahead || 0) > 0 || (checkout.behind || 0) > 0) {
				bits.push("\u2191" + (checkout.ahead || 0) + " \u2193" + (checkout.behind || 0));
			}
			return bits.join(" \u00B7 ");
		}

		/**
		 * The `worktree` row: WHICH linked worktree the badge is describing. The chip
		 * names only the branch (see the note above formatOperationToken), so the
		 * card is the one place a tree is identified — the tree beside the branch
		 * can only say *that* the checkout is a worktree, never which.
		 */
		function worktreeDetail(info) {
			if (info === void 0 || info === null || info.isWorktree !== true) return void 0;
			const name = typeof info.worktreeName === "string" ? info.worktreeName : "";
			if (name === "") return void 0;
			return name;
		}

		/**
		 * The `worktrees` row: how many LINKED worktrees this repository has while
		 * the badge describes the workspace checkout.
		 *
		 * It names the gap the card can otherwise not show. A session that has not
		 * entered a worktree is indistinguishable from one whose working directory
		 * never changed, so the count says what is available. The node half computes
		 * it under `detail=1` only, so nothing at rest pays for it.
		 */
		function linkedWorktreesDetail(info) {
			const linked = info?.linkedWorktrees;
			if (typeof linked !== "number" || linked <= 0) return void 0;
			return t("worktrees.more", { n: linked });
		}

		/**
		 * ONE commit line, shared by the branch hover and the PR token's hover so
		 * the two cannot drift apart again: a fixed-width monospace hash cell, so
		 * every description starts on the same column and the list reads as a
		 * table, then `subject · age`. `sign` belongs to the branch hover — "+"
		 * (only on this branch) or "−" (only on main); the PR list passes none,
		 * because all of its commits are `base..HEAD`.
		 *
		 * The cell needs `display: inline-block` for `minWidth` to mean anything: an
		 * inline span ignores it, which is exactly how the PR list came to render a
		 * hash with NO gap at all — it reused the card's label style, whose
		 * `minWidth` and `flex` only do anything inside a flex row.
		 */
		function CommitLine({ commit, sign = "" }) {
			return react_jsx_runtime.jsxs("span", {
				style: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
				children: [
					react_jsx_runtime.jsx("span", {
						style: {
							color: "var(--dsw-alias-label-tertiary, #9ea7ad)",
							fontFamily: "monospace",
							display: "inline-block",
							minWidth: "68px",
							flex: "none"
						},
						children: sign + commit.hash
					}),
					commit.subject + (commit.when === "" ? "" : "  \u00B7 " + shortWhen(commit.when))
				]
			});
		}

		/**
		 * The ✎n count's own hover body — the changed-file lists and NOTHING
		 * else: the full card stays on the status mark, and this tooltip answers
		 * the one question the count poses ("what are these?"). One stacked
		 * column with sub-headers: UNSTAGED (tracked, edited — valid regardless
		 * of the collapsed untracked retry) then UNTRACKED. Reads the same lazy
		 * detail payload the mark's card uses. The wrapper is always mounted (see
		 * withTooltip) and the label degrades while the names are in flight: the
		 * COUNTS are already in the base response, so it restates the breakdown
		 * rather than claiming an empty list. "no changed files" is reserved for a
		 * landed payload that genuinely has no names.
		 */
		function CountNames({ info, pending = false }) {
			const sections = [
				{
					label: t("file.label.staged"),
					names: info?.stagedNames,
					total: info?.stagedNamesTotal
				},
				{
					label: t("file.label.unstaged"),
					names: info?.unstagedNames,
					total: info?.unstagedNamesTotal
				},
				{
					label: t("file.label.untracked"),
					names: info?.untrackedNames,
					total: info?.untrackedNamesTotal
				}
			].filter((section) => Array.isArray(section.names) && section.names.length > 0);
			if (sections.length === 0) {
				// `pending`: the names have not been fetched yet, but the COUNTS have —
				// restate those rather than the false "no changed files".
				if (pending) {
					return react_jsx_runtime.jsx("span", { style: CARD_CONTAINER, children: formatFileBreakdown(info) });
				}
				return react_jsx_runtime.jsx("span", { style: CARD_CONTAINER, children: t("file.noChanged") });
			}
			return react_jsx_runtime.jsxs("div", { style: CARD_CONTAINER, children:
				sections.map((section) => react_jsx_runtime.jsxs("div", { style: CARD_ROW, children: [
					react_jsx_runtime.jsx("span", { style: CARD_LABEL, children: section.label }),
					react_jsx_runtime.jsx("span", {
						style: { ...CARD_VALUE, display: "flex", flexDirection: "column", gap: "2px" },
						children: [
							...section.names.map((name) => react_jsx_runtime.jsx("span", { children: name }, section.label + name)),
							(typeof section.total === "number" && section.total > section.names.length
								? t("file.more", { n: section.total - section.names.length })
								: null)
						]
					})
				] }, section.label))
			});
		}

		/**
		 * Compress git's relative age to its shortest honest form: 43 seconds
		 * ago -> 43s ago, 2 hours ago -> 2h ago, weeks -> w, months -> mo (to
		 * stay distinct from minutes), years -> y.
		 */
		function shortWhen(when) {
			const text = String(when);
			const patterns = [
				[/(\d+) seconds? ago/u, "time.seconds"],
				[/(\d+) minutes? ago/u, "time.minutes"],
				[/(\d+) hours? ago/u, "time.hours"],
				[/(\d+) days? ago/u, "time.days"],
				[/(\d+) weeks? ago/u, "time.weeks"],
				[/(\d+) months? ago/u, "time.months"],
				[/(\d+) years? ago/u, "time.years"]
			];
			for (const [pattern, key] of patterns) {
				const match = pattern.exec(text);
				if (match !== null) return t(key, { n: match[1] });
			}
			return text;
		}

		/**
		 * The branch LINEAGE rows, for the chip's one card. The state row always
		 * renders (the pull-request verdict, or the base-branch note); the base row
		 * follows when the counts are known; then the branch's last 10 commits
		 * (WHAT THIS BRANCH HAS, full stop — no base-relative filtering, which
		 * empties on every push or merge). The pull request has no row here — the
		 * chip's own PR token already carries number, CI state and the link.
		 */
		function lineageRows(info) {
			const rows = [];
			const add = (label, value) => addRow(rows, label, value);
			// The STATE row always renders. The old upstream and sync rows spoke
			// about the push axis (the branch's own remote), which the state row
			// subsumes: the merge verdict is the fact that matters. The base counts
			// stay a SEPARATE row below, so a reader never reconstructs either.
			const pr = info?.pr;
			const stateParts = [];
			if (pr !== void 0 && pr !== null && pr.number !== void 0) {
				if (pr.draft === true) stateParts.push(t("pr.state.blockedDraft"));
				else if (pr.mergeState === "BLOCKED") {
					stateParts.push(pr.review === "REVIEW_REQUIRED" ? t("pr.state.blockedReview")
						: pr.state === "failing" ? t("pr.state.blockedChecks")
						: t("pr.state.blocked"));
				} else if (pr.state === "failing") stateParts.push(t("pr.state.blockedChecks"));
				else if (pr.mergeState === "CLEAN" || (pr.state === "passing" && pr.review === "APPROVED")) stateParts.push(t("pr.state.ready"));
				else if (pr.review === "REVIEW_REQUIRED") stateParts.push(t("pr.state.blockedReview"));
			} else if (info?.defaultBranch === true) {
				// The default branch is the BASE, not a branch with a missing PR:
				// pull requests merge INTO it and none is ever opened FROM it, so
				// "no pull request" here reads as a nag for something that cannot
				// exist. The node half computes `defaultBranch` for exactly this
				// suppression (see the comment where it is set in lib/index.js);
				// until now only the action rules consulted it, not this row.
				stateParts.push(t("pr.state.baseBranch"));
			} else {
				stateParts.push(t("pr.state.noPullRequest"));
			}
			// The state row states the PR verdict and nothing else.
			add(t("label.state"), stateParts.join(" \u00B7 "));
			// The counts are this branch's standing against its BASE, so on the base
			// itself they are self-referential ("N ahead, M behind main" while ON
			// main) and the divergence they would state is already the chip's own
			// \u2191a \u2193b token. Suppress them on the default branch, with or without a
			// PR. A SEPARATE row from state: whether the PR can merge and how far the
			// branch is from its base are two facts, so neither hides the other.
			if (info?.defaultBranch !== true && (info?.mainAhead !== void 0 || info?.mainBehind !== void 0)) {
				add(t("label.base"), t("lineage.base", { ahead: info.mainAhead || 0, behind: info.mainBehind || 0, base: baseNameFor(info) }));
			}
			const commits = info?.branchCommits;
			if (Array.isArray(commits) && commits.length > 0) {
				// Full-width block, not the label/value two-column row: commit lines
				// use the card's whole width, and each line is nowrap with CSS
				// ellipsis so long subjects clip at the edge instead of pushing the
				// card out. `when` is compressed the way git log users shorten it:
				// 43 seconds ago -> 43s ago.
				rows.push(
					react_jsx_runtime.jsxs("div", {
						style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
						children:
							commits.map((commit) => react_jsx_runtime.jsx(CommitLine, {
								commit,
								sign: commit.sign === "+" ? "+" : commit.sign === "\u2212" ? "\u2212" : ""
							}, commit.hash))
					}, "branch-commits")
				);
			}
			// NO pull-request row: the chip's own PR token (number, CI state, link)
			// carries it — a second rendering two pixels away is pure duplication.
			return rows;
		}

		// The host's plugin-card chrome, reproduced inline: its CSS module is not
		// exported to plugins, so these values mirror PluginCard.module.css so our
		// card sits in the same list as its siblings.
		const CARD_BASE = {
			border: ".5px solid var(--dsw-alias-border-l4, #e4e8eb)",
			borderRadius: "16px",
			listStyle: "none",
			transition: "border-color .16s, background .16s"
		};
		const CARD_CLOSED = { ...CARD_BASE, background: "var(--dsw-alias-bg-layer-3, #ffffff)" };
		const CARD_OPEN = {
			...CARD_BASE,
			background: "var(--dsw-alias-bg-layer-2, #f7f8f9)",
			borderColor: "var(--dsw-alias-label-dimmed, #b8bfc4)"
		};
		const CARD_HEADER = {
			appearance: "none",
			width: "100%",
			font: "inherit",
			color: "inherit",
			textAlign: "left",
			cursor: "pointer",
			background: "none",
			border: 0,
			borderRadius: "12px",
			display: "flex",
			alignItems: "center",
			gap: "12px",
			padding: "14px 16px"
		};
		const CARD_NAME = { color: "var(--dsw-alias-label-primary, #1f2328)", fontSize: "15px", fontWeight: "600", lineHeight: "1.4" };
		const CARD_DESCRIPTION = { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", fontSize: "13px", lineHeight: "1.5" };

		const CARD_BUTTON = {
			cursor: "pointer",
			color: "inherit",
			background: "none",
			border: "1px solid var(--dsw-alias-border-secondary, #d0d7de)",
			borderRadius: "4px",
			fontSize: "11px",
			lineHeight: "18px",
			padding: "0 6px",
			flex: "none"
		};

		/** The next-step action is a real button; it looks clickable inside both cards. */
		const ACTION_BUTTON = {
			cursor: "pointer",
			color: "inherit",
			font: "inherit",
			textAlign: "left",
			background: "var(--dsw-alias-bg-layer-2, #f7f8f9)",
			border: ".5px solid var(--dsw-alias-border-secondary, #d0d7de)",
			borderRadius: "6px",
			padding: "2px 8px",
			lineHeight: "18px",
			whiteSpace: "normal",
			minWidth: 0,
			maxWidth: "100%"
		};

		/**
		 * The checkout's verdict rows, for the chip's one card — INPUT CHIP ONLY.
		 * Pure presentation over fields the status response already carries, plus
		 * the `detail=1` additions (recent commits, stash) when they have arrived.
		 * Everything is spelled out in text, so no fact here depends on a colour or
		 * a glyph.
		 */
		function statusRows(info, detail, sessionId, useSessions) {
			// the detail payload is a superset of the plain one, so it wins when it
			// has landed; until then the card still shows the base facts
			const data = detail === void 0 ? info : detail;
			const rows = [];
			const add = (label, value) => addRow(rows, label, value);
			// The ACTION header, first: the SAME sentence the session-row card renders,
			// from the same helper, so the chip card explains the icon the row shows.
			// It is a heading, not a labelled row, so the verdict leads the card.
			const header = actionHeader(data);
			if (header !== void 0) rows.push(header);
			// The "next step" row — the SERVER's ranked suggestion, and nothing else.
			// The client's extras never promote themselves into this line. The row is
			// clickable when the session sender is available: the click sends the /gh
			// invocation as a message, so the agent keeps its approval flow.
			if (data.next !== void 0) {
				const next = nextStepRow(data, sessionId, useSessions);
				if (next !== void 0) rows.push(next);
			}
			const publish = publishRow(data, sessionId, useSessions);
			if (publish !== void 0) rows.push(publish);
			add(t("label.secrets"), secretFindingsNode(data));
			// Setup health is shown for a repository and for a folder that is not a
			// repository yet. The latter has no branch or counts to add below.
			add(t("setup.label"), setupCardValue(data));
			if (data.git !== true) return rows;
			// The branch lineage rows (branch, upstream, sync, pull request) moved
			// to the branch NAME's hover — the card is the checkout's verdict, not
			// the branch's CV. The branch name is also the chip's own text, so a
			// card row for it was pure repetition.
			add(t("label.changes"), formatFileBreakdown(data));
			add(t("label.operation"), data.operation === void 0 || data.operation === null ? void 0 : operationLabel(data.operation));
			// WHICH checkout the badge describes, when it is a worktree. The chip shows
			// the branch alone, so this row is the only place the tree is named.
			add(t("label.worktree"), worktreeDetail(data));
			// The linked-but-unregistered state — the on-screen difference between
			// "nothing to follow" and "the registration could not be written". Rides
			// the detail payload, so it appears once the hover has fetched, exactly
			// like the `checkout` row below it.
			add(t("label.worktrees"), linkedWorktreesDetail(data));
			// The conversation's OWN directory, present only when the badge is
			// describing a followed worktree — the chip's branch and counts are the
			// tree's in that case, so this is where the checkout's own state stays
			// visible. Labelled `own checkout` because `checkout` now names the
			// checkout a session-row card describes. Absent until the `detail=1`
			// response lands, like commits/stash.
			if (data.worktreeFollowed === true) add(t("label.ownCheckout"), formatCheckoutDetail(data.checkout));
			add(t("label.stash"), data.stashCount === void 0 ? void 0 : t("file.stashCount", { n: data.stashCount }));
			return rows;
		}

		/**
		 * The chip's ONE card, behind the leading cluster (the action glyph and the
		 * branch name together). It stacks the checkout's verdict rows over the
		 * branch's lineage rows, so one hover answers both "what is this checkout
		 * doing" and "what is on this branch".
		 *
		 * One card, not two: the glyph and the branch are one target, and the branch
		 * is the element that always exists — so a clean checkout, which has no
		 * glyph, still opens the card from its branch name.
		 */
		function ChipCard({ info, detail, sessionId, useSessions, bounded, measure }) {
			const data = detail === void 0 ? info : detail;
			const rows = statusRows(info, detail, sessionId, useSessions);
			const lineage = data.git === true ? lineageRows(data) : [];
			const container = measure === true
				? { ...CARD_CONTAINER, width: "max-content", maxWidth: "100%", padding: "12px 16px", boxSizing: "border-box" }
				: bounded === true
					? { ...CARD_CONTAINER, width: "100%", maxWidth: "100%", padding: "12px 16px", boxSizing: "border-box", maxHeight: "min(55vh, 360px)", overflowY: "auto" }
					: CARD_CONTAINER;
			return react_jsx_runtime.jsx("div", {
				style: container,
				children: [
					...rows,
					lineage.length === 0 ? null : react_jsx_runtime.jsx("div", { style: CARD_DIVIDER, children: t("label.branch") }, "branch-divider"),
					...lineage
				]
			});
		}

		//#region composer chip (upstream additive surface: conversation.input.left)
		/**
		 * The ONE copy of the hover-card wrapper: `label` is the thunk the
		 * plugin-owned Tooltip calls only when it opens, so the card's element tree
		 * stays out of closed tooltips.
		 *
		 * `portal: true` is REQUIRED, not cosmetic. The bubble is
		 * `position: fixed`, and the composer seat sets `will-change: transform`
		 * while a conversation is active (and uses `position: sticky` at the page
		 * bottom). A transformed ancestor becomes the bubble's containing block,
		 * so its viewport coordinates are applied relative to the seat: at the
		 * bottom of the page the card lands below the fold, and the scroll body
		 * clips it. Portaling moves the bubble to `document.body`, which restores
		 * viewport coordinates. The shell's own composer controls portal for the
		 * same reason.
		 *
		 * ALWAYS mount the wrapper — never conditionally, once its data arrives.
		 * The Tooltip is uncontrolled and opens on the CHILD's mouseenter, so a
		 * wrapper mounted after the pointer is already inside can never open for that
		 * visit. Gate the LABEL's content instead.
		 */
		function withTooltip(node, label, maxWidth) {
			return react_jsx_runtime.jsx(Tooltip, { side: "top", portal: true, maxWidth, label, children: node });
		}

		/**
		 * A hidden measurement copy of the card. The preview card reads this
		 * element's width and subtracts its 24px insets, so the card follows the
		 * content. The cap is 360px after the insets. The outer span is zero-size
		 * and clips the copy, so it adds no layout or scroll area.
		 */
		function cardWidthAnchor(ref, content) {
			if (content === void 0 || content === null) return null;
			return react_jsx_runtime.jsx("span", {
				"aria-hidden": true,
				style: { position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "hidden", visibility: "hidden", pointerEvents: "none" },
				children: react_jsx_runtime.jsx("span", {
					ref,
					style: { display: "block", width: "max-content", maxWidth: "min(360px, calc(100vw - 112px))", padding: "0 24px", boxSizing: "content-box" },
					children: content
				})
			}, "card-width-anchor");
		}

		/** The hidden measurement card, only while the interactive card can open. */
		function measureChipCard(info, detail, sessionId, useSessions, hovered) {
			if (hovered !== true || typeof sendGhAction !== "function") return null;
			return react_jsx_runtime.jsx(ChipCard, { info, detail, sessionId, useSessions, measure: true });
		}

		/**
		 * The chip's leading card. When the sessions service gives the card an
		 * action, use the interactive preview card so the pointer may rest on it and
		 * the text has room. Otherwise keep the read-only Tooltip fallback.
		 */
		function withChipCard(anchor, info, detail, sessionId, useSessions, widthAnchorRef) {
			const interactive = typeof sendGhAction === "function";
			const content = react_jsx_runtime.jsx(ChipCard, { info, detail, sessionId, useSessions, bounded: interactive });
			if (interactive) {
				return react_jsx_runtime.jsx(HoverCard, {
					anchor,
					content,
					openDelayMs: 600,
					variant: "preview",
					widthAnchorRef
				});
			}
			return withTooltip(anchor, () => content, 600);
		}

		/**
		 * The chip's leading action glyph, or null when the checkout needs none.
		 * The SAME token the sidebar row draws, in the node half's severity colour.
		 * No token means NO GLYPH: a clean, synced checkout has no action to triage,
		 * so it shows no icon rather than a decorative dot. The glyph is the
		 * keyboard trigger for the chip card. The card's action button stays the
		 * next-step control.
		 */
		function chipGlyphNode(info) {
			const token = info.rowToken;
			if (typeof token !== "string" || token === "") return null;
			const label = t("hover.trigger", { action: actionLabel(token) });
			return react_jsx_runtime.jsx("button", {
				key: "glyph",
				type: "button",
				className: "dsh-git-badge-glyph-button",
				"aria-label": label,
				title: label,
				children: react_jsx_runtime.jsx("span", {
					"aria-hidden": true,
					style: { color: SEVERITY_FILL[info.rowSeverity] ?? META_STYLE.color, flex: "none", ...GLYPH_TEXT, display: "inline-flex", alignItems: "center" },
					children: actionGlyphNode(token)
				})
			});
		}

		/**
		 * The shared anchor for the chip's two links — the branch compare link and
		 * the PR token. Both were near-identical `<a>` elements; this is the one
		 * copy of target, rel, cursor and handler wiring, so they cannot drift.
		 * `underline` is the hover/focus state and `children` is the label.
		 */
		function chipAnchor(props) {
			return react_jsx_runtime.jsx("a", {
				href: props.href,
				target: "_blank",
				rel: "noopener noreferrer",
				"aria-label": props.ariaLabel,
				onPointerEnter: props.onPointerEnter,
				onPointerLeave: props.onPointerLeave,
				onFocus: props.onFocus,
				onBlur: props.onBlur,
				style: {
					color: "inherit",
					textDecoration: props.underline ? "underline" : "none",
					cursor: "pointer",
					...props.style
				},
				children: props.children
			});
		}

		/**
		 * The branch name, as a compare anchor when the detail payload vouches an
		 * http(s) URL. The worktree tree sits between the branch name and the sync
		 * suffix, so it reads with the branch and not with the upstream. The sync
		 * arrows ride WITH the branch: they are the branch's standing against its
		 * upstream, so the same hover and the same link cover them. The ✎n count
		 * keeps its own surface.
		 */
		function chipBranchInner(info, detail, isBranchLink, hoveredLink, setHovered, setHoveredLink, worktreeMark) {
			const sync = formatBaseSync(info);
			// With a tree, the container's 4px gap supplies the separation. Trim the
			// sync string's leading space so the tree does not get two gaps.
			const syncText = worktreeMark === null ? sync : sync.trimStart();
			const branchLabel = worktreeMark === null ? info.branch + sync : [info.branch, worktreeMark, syncText];
			if (!isBranchLink) return branchLabel;
			return chipAnchor({
				href: detail.compareUrl,
				ariaLabel: t("branch.compare", { branch: info.branch, base: baseNameFor(info) }) + (sync === "" ? "" : t("branch.compareCounts", { ahead: info.mainAhead || 0, behind: info.mainBehind || 0, base: baseNameFor(info) })),
				underline: hoveredLink === "branch",
				onPointerEnter: () => setHoveredLink("branch"),
				onPointerLeave: () => setHoveredLink(null),
				onFocus: () => { setHovered(true); setHoveredLink("branch"); },
				onBlur: () => setHoveredLink(null),
				style: { display: "inline-flex", alignItems: "center", gap: "4px" },
				children: branchLabel
			});
		}

		/**
		 * The LEADING CLUSTER — the action glyph (when the checkout needs one) and
		 * the branch name — wrapped in the one hover card. It is the chip card's ONLY
		 * anchor: pointer rest here enables the detail=1 fetch.
		 */
		function chipLeadingHover(info, detail, tokenGlyph, branchInner, isBranchLink, setHovered, sessionId, useSessions, widthAnchorRef, hovered) {
			const measure = measureChipCard(info, detail, sessionId, useSessions, hovered);
			const anchor = react_jsx_runtime.jsx("span", {
				onPointerEnter: () => setHovered(true),
				style: { position: "relative", display: "inline-flex", alignItems: "center", gap: "6px", flex: "none", cursor: isBranchLink ? "pointer" : "default" },
				children: [tokenGlyph, react_jsx_runtime.jsx("span", {
					key: "branch",
					// A flex row aligns the branch name, the worktree tree and the sync
					// suffix on one centre line. The 4px gap is the small breath before
					// the tree; without it the tree touches the branch text.
					style: { display: "inline-flex", alignItems: "center", gap: "4px" },
					children: branchInner
				}), cardWidthAnchor(widthAnchorRef, measure)]
			});
			return withChipCard(anchor, info, detail, sessionId, useSessions, widthAnchorRef);
		}

		/**
		 * The ✎n count as its OWN hover surface: a names-only tooltip. It shares
		 * the mark's lazy detail fetch and renders the plugin-owned Tooltip.
		 */
		function chipCountHover(info, detail, setHovered) {
			const countText = formatFileCount(info);
			const count = react_jsx_runtime.jsx("span", {
				onPointerEnter: () => setHovered(true),
				style: { cursor: "default" },
				children: countText
			});
			const pending = detail === void 0 || detail === null;
			return withTooltip(count, () => react_jsx_runtime.jsx(CountNames, { info: detail ?? info, pending }), 480);
		}

		/**
		 * The PR token: the number, the CI state glyph and the GitHub link, and
		 * nothing else. It has NO hover card of its own — the chip/branch card
		 * already lists the branch's commits. ONE element, split so the STATE GLYPH
		 * can take the CI colour while the number keeps the chip's muted colour.
		 */
		function chipPrTokenHover(info, hoveredLink, setHoveredLink) {
			const prParts = prTokenParts(info);
			const prToken = prParts === null ? null : [
				prParts.number,
				prParts.glyph === "" ? null : react_jsx_runtime.jsx("span", {
					key: "pr-state",
					style: { color: prParts.colour },
					children: " " + prParts.glyph
				}),
				prParts.draft
			];
			const prUrl = prLinkUrl(info);
			if (prUrl === void 0) {
				// plain token: no hover, so it wires no pointer handlers
				return react_jsx_runtime.jsx("span", {
					// the glyph is not the only channel: the token says what the CI state IS
					"aria-label": prTokenLabel(info),
					style: { cursor: "default" },
					children: prToken
				});
			}
			return chipAnchor({
				href: prUrl,
				ariaLabel: prTokenLabel(info) + t("pr.opensNewTab"),
				underline: hoveredLink === "pr",
				onPointerEnter: () => setHoveredLink("pr"),
				onPointerLeave: () => setHoveredLink(null),
				onFocus: () => setHoveredLink("pr"),
				onBlur: () => setHoveredLink(null),
				children: prToken
			});
		}

		/**
		 * The WORKTREE mark: a compact full-colour tree between the branch name
		 * and the sync suffix. It sits with the branch it describes, before the
		 * upstream arrows, the file count and the PR token. WHICH tree it is stays
		 * in the hover card's `worktree` row; the name is only the accessible label
		 * and the native title here.
		 *
		 * The trunk uses `currentColor`, so it follows the chip's secondary text
		 * colour in both themes. The branch nodes keep their hues. The 15px box
		 * stays, so the tree aligns with the status icons; a wider viewBox scales
		 * the drawing to 75% inside that box.
		 */
		function chipWorktreeMark(info) {
			if (info === void 0 || info === null || info.isWorktree !== true) return null;
			const name = typeof info.worktreeName === "string" ? info.worktreeName : "";
			const label = name === "" ? t("worktree.linked") : t("worktree.linkedNamed", { name });
			const ink = "currentColor";
			const path = (key, d, stroke, width = 4) =>
				react_jsx_runtime.jsx("path", {
					d,
					fill: "none",
					stroke,
					strokeWidth: width,
					strokeLinecap: "round",
					strokeLinejoin: "round"
				}, key);
			const node = (key, cx, cy, r, stroke) =>
				react_jsx_runtime.jsx("circle", {
					cx,
					cy,
					r,
					fill: "none",
					stroke,
					strokeWidth: 4
				}, key);
			return react_jsx_runtime.jsx("span", {
				role: "img",
				"aria-label": label,
				title: label,
				style: { display: "inline-flex", alignItems: "center", flex: "none", color: "inherit" },
				children: react_jsx_runtime.jsxs("svg", {
					// The 90-unit drawing centred in a 120-unit viewBox is drawn at
					// 75% inside the same 15px box: a 25% reduction that keeps the
					// icon's top and bottom aligned with the status icons.
					viewBox: "-9 -12 120 120",
					width: 15,
					height: 15,
					"aria-hidden": "true",
					focusable: "false",
					style: { display: "block", overflow: "visible" },
					children: [
						path("trunk", "M50 90V40", ink, 5),
						path("left-stem", "M50 70C45 70 40 70 35 70", ink),
						path("left-branch", "M35 70H22", "#a855f7"),
						node("left-node", 15, 70, 7, "#a855f7"),
						path("upper-stem", "M50 52L40 42H28", ink),
						path("upper-left-branch", "M28 42V34H20", "#f97316"),
						node("upper-left-node", 14, 34, 6, "#f97316"),
						path("top-branch", "M50 40V22", "#fb923c"),
						node("top-node", 50, 14, 8, "#fb923c"),
						path("right-stem", "M50 60L58 52H66L74 46", ink),
						path("upper-right-branch", "M62 46L70 34H78", "#22c55e"),
						node("upper-right-node", 86, 34, 8, "#22c55e"),
						path("lower-stem", "M50 78C55 78 60 78 65 78", ink),
						path("lower-right-branch", "M65 78H76", "#ef4444"),
						node("lower-right-node", 84, 78, 8, "#ef4444")
					]
				}, "tree")
			}, "worktree");
		}

		/** The chip row itself: leading cluster, operation text, count and PR token. */
		function chipAssemble(leadingHover, text, countHover, prTokenHover) {
			return react_jsx_runtime.jsxs("span", {
				style: {
					display: "inline-flex",
					alignItems: "center",
					flex: "none",
					// 6px, not 4px: the PR token leads with a space, and CSS drops leading
					// whitespace at the start of a flex item, so 4px read as no separation
					// at all between the branch and `PR#…`
					gap: "6px",
					color: "var(--dsw-alias-label-secondary, #5b6570)",
					fontSize: "12px",
					lineHeight: "24px",
					whiteSpace: "nowrap",
					cursor: "default"
				},
				children: [
					leadingHover,
					react_jsx_runtime.jsx("span", { key: "text", children: text }),
					countHover,
					prTokenHover
				]
			});
		}

		/**
		 * Chip line in the input row: git state of the workspace the CURRENT
		 * conversation is attached to. It targets the session id and lets the node
		 * half resolve the workspace, so this surface needs no `workspaces`
		 * service, no cwd and no path plumbing at all. `conversation.input.left`
		 * is an upstream additive slot, so it works on every install, and it stays
		 * useful next to the session row because it is context-anchored ("where am
		 * I") rather than surveying.
		 *
		 * This is the ONLY surface that asks the node half for the extras (`pr=1`
		 * always, `detail=1` on hover), because it is the only one that renders
		 * them — see targetQuery.
		 */
		function ComposerGitChip({ sessionId, useSessions }) {
			const target = sessionId === void 0 ? void 0 : { kind: "session", id: sessionId };
			// the PR/CI token is always on the chip, so its fetch is not gated
			const info = useGitStatus(target, { pr: true });
			// The card's extras cost a `log -10` plus a stash list, so they are fetched
			// only once a pointer actually RESTS on the chip. A refresh fires on every
			// file edit, so eagerly asking would add both invocations to every refresh.
			const [hovered, setHovered] = react.useState(false);
			// Which of the chip's two links is hovered/focused — ONE enum, not two
			// booleans: "branch" | "pr" | null. The anchor underlines only when its
			// own value matches, so hovering one link never underlines the other.
			const [hoveredLink, setHoveredLink] = react.useState(null);
			// The interactive chip card sizes itself from this hidden wide anchor.
			const cardWidthRef = react.useRef(null);
			const detail = useGitStatus(target, { pr: true, detail: true, enabled: hovered });
			if (info === void 0) return null;
			if (info.git !== true) {
				if (setupIssues(info).length === 0) return null;
				const setupGlyph = chipGlyphNode(info);
				const setupBody = react_jsx_runtime.jsxs("span", {
					onPointerEnter: () => setHovered(true),
					style: { position: "relative", display: "inline-flex", alignItems: "center", gap: "6px", flex: "none", cursor: "default" },
					children: [setupGlyph, react_jsx_runtime.jsx("span", { children: t("setup.chip") }), cardWidthAnchor(cardWidthRef, measureChipCard(info, detail, sessionId, useSessions, hovered))]
				}, "setup-chip");
				const setupHover = withChipCard(setupBody, info, detail, sessionId, useSessions, cardWidthRef);
				return chipAssemble(setupHover, "", null, null);
			}

			const tokenGlyph = chipGlyphNode(info);
			// The branch name links to the compare view (base...branch). Vouched http(s)
			// only; new tab, never navigating the conversation away.
			const isBranchLink = typeof detail?.compareUrl === "string" && detail.compareUrl.startsWith("https://");
			const worktreeMark = chipWorktreeMark(info);
			const branchInner = chipBranchInner(info, detail, isBranchLink, hoveredLink, setHovered, setHoveredLink, worktreeMark);
			// The card anchor must not change element type once the detail payload
			// lands, so the cluster span is the stable hover surface. ALWAYS wrapped.
			const leadingHover = chipLeadingHover(info, detail, tokenGlyph, branchInner, isBranchLink, setHovered, sessionId, useSessions, cardWidthRef, hovered);
			const text = formatOperationToken(info);
			const countHover = chipCountHover(info, detail, setHovered);
			const prTokenHover = chipPrTokenHover(info, hoveredLink, setHoveredLink);
			return chipAssemble(leadingHover, text, countHover, prTokenHover);
		}

		//#endregion

		// `workspaces` is no longer required: both surfaces target an id and the
		// node half resolves the workspace, so the client never needs a service
		// lookup. Fewer declared services also means fewer ways to fail to load.
		/** The built-in ranking order — what "Reset to default" restores. */
		const DEFAULT_ORDER = ["operation", "unmerged", "conflict", "review", "sync", "publish", "merge", "commit", "checks"];

		/**
		 * Move one category within the ranking order — the card's only reorder
		 * primitive, pure so the suite can drive it without a browser. Out-of-range
		 * moves are no-ops (the buttons disable at the ends, this is the belt).
		 */
		function moveCategory(order, index, delta) {
			const next = [...order];
			const to = index + delta;
			if (index < 0 || index >= next.length || to < 0 || to >= next.length) return next;
			const [moved] = next.splice(index, 1);
			next.splice(to, 0, moved);
			return next;
		}

		/** Category label and help keys, in default order. */
		const CATEGORY_KEYS = {
			operation: ["category.operation", "category.operation.hint"],
			unmerged: ["category.unmerged", "category.unmerged.hint"],
			conflict: ["category.conflict", "category.conflict.hint"],
			review: ["category.review", "category.review.hint"],
			sync: ["category.sync", "category.sync.hint"],
			publish: ["category.publish", "category.publish.hint"],
			merge: ["category.merge", "category.merge.hint"],
			commit: ["category.commit", "category.commit.hint"],
			checks: ["category.checks", "category.checks.hint"]
		};

		/**
		 * The Settings page locale table. It has its own namespace, separate from the
		 * badge UI table.
		 */
		const SETTINGS_MESSAGES = {
			en: {
				title: "Git Badge",
				description: "Which action class the badge suggests first.",
				expand: "Expand",
				collapse: "Collapse",
				intro: "The badge suggests one next action; this is the order it considers the classes in.",
				save: "Save",
				discard: "Discard",
				reset: "Reset to default",
				saving: "Saving…",
				failed: "save failed — try again",
				readOnly: "read-only on this host",
				moveUp: "Move up",
				moveDown: "Move down",
				"category.operation": "operation",
				"category.operation.hint": "resume a paused merge/rebase",
				"category.unmerged": "unmerged",
				"category.unmerged.hint": "resolve conflict markers",
				"category.conflict": "conflict",
				"category.conflict.hint": "a pull request that conflicts with its base",
				"category.review": "review",
				"category.review.hint": "a review to address, or a review to wait for",
				"category.sync": "sync",
				"category.sync.hint": "pull, or rebase + confirmed force-push",
				"category.publish": "publish",
				"category.publish.hint": "push local commits",
				"category.merge": "merge",
				"category.merge.hint": "a merge-ready pull request",
				"category.commit": "commit",
				"category.commit.hint": "stage and commit working changes",
				"category.checks": "checks",
				"category.checks.hint": "watch failing CI"
			},
			zh: {
				title: "Git 徽章",
				description: "徽章优先建议哪一类操作。",
				expand: "展开",
				collapse: "收起",
				intro: "徽章建议一个下一步操作。这里决定它考虑各类操作的顺序。",
				save: "保存",
				discard: "放弃",
				reset: "恢复默认",
				saving: "保存中…",
				failed: "保存失败 — 请重试",
				readOnly: "此主机上只读",
				moveUp: "上移",
				moveDown: "下移",
				"category.operation": "操作",
				"category.operation.hint": "继续暂停的合并或变基",
				"category.unmerged": "未合并",
				"category.unmerged.hint": "解决冲突标记",
				"category.conflict": "冲突",
				"category.conflict.hint": "与基础分支冲突的拉取请求",
				"category.review": "审查",
				"category.review.hint": "处理审查意见，或等待审查",
				"category.sync": "同步",
				"category.sync.hint": "拉取，或变基并在确认后强制推送",
				"category.publish": "发布",
				"category.publish.hint": "推送本地提交",
				"category.merge": "合并",
				"category.merge.hint": "可以合并的拉取请求",
				"category.commit": "提交",
				"category.commit.hint": "暂存并提交工作区的改动",
				"category.checks": "检查",
				"category.checks.hint": "查看失败的 CI 检查"
			}
		};

		/**
		 * The settings page body — Settings → Git Badge, and the bundle page
		 * under Plugins. Reads the shared Config form the registration injects
		 * and writes back one field ("order") via the form's mutate path. Styled
		 * like this plugin's other surfaces rather than the host's card
		 * components, which are not exported to plugins.
		 */
		function GitBadgeOrderCard(props) {
			const state = props.useGitBadgeOrderCard((snapshot) => snapshot);
			const t = props.t;
			// The page opens expanded. A clean save collapses it again, so the
			// section confirms the write the way the old plugin card did.
			const [open, setOpen] = react.useState(true);
			const saveStarted = react.useRef(false);
			react.useEffect(() => {
				if (state.saving) {
					saveStarted.current = true;
					return;
				}
				if (!saveStarted.current) return;
				saveStarted.current = false;
				if (!state.dirty && !state.failed) setOpen(false);
			}, [state.dirty, state.failed, state.saving]);
			if (!state.available) return null;
			const rows = state.order.map((cat, index) => {
				const [labelKey, hintKey] = CATEGORY_KEYS[cat] ?? [cat, ""];
				const label = t(labelKey);
				const hint = hintKey === "" ? "" : t(hintKey);
				return react_jsx_runtime.jsxs("div", {
					style: { display: "flex", alignItems: "center", gap: "8px", padding: "2px 0" },
					children: [
						react_jsx_runtime.jsx("span", {
							style: { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", fontFamily: "monospace", minWidth: "16px", textAlign: "right" },
							children: String(index + 1)
						}),
						react_jsx_runtime.jsx("span", { style: { minWidth: "84px" }, children: label }),
						react_jsx_runtime.jsx("span", { style: { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", flex: "1", minWidth: 0 }, children: hint }),
						react_jsx_runtime.jsx("button", {
							type: "button",
							"aria-label": t("moveUp") + " " + label,
							disabled: state.saving || !state.writable || index === 0,
							onClick: () => props.move(index, -1),
							style: CARD_BUTTON,
							children: "\u2191"
						}),
						react_jsx_runtime.jsx("button", {
							type: "button",
							"aria-label": t("moveDown") + " " + label,
							disabled: state.saving || !state.writable || index === state.order.length - 1,
							onClick: () => props.move(index, 1),
							style: CARD_BUTTON,
							children: "\u2193"
						})
					]
				}, cat);
			});
			// The card chrome matches the host's own plugin cards (its CSS module is
			// not exported to plugins, so the values are reproduced inline): a <section>
			// with the bordered card, a header button that expands, and a body that
			// carries the list and the footer actions.
			return react_jsx_runtime.jsxs("section", {
				style: open ? CARD_OPEN : CARD_CLOSED,
				children: [
					react_jsx_runtime.jsxs("button", {
						type: "button",
						"aria-expanded": open,
						"aria-label": t(open ? "collapse" : "expand") + ": " + t("title"),
						onClick: () => setOpen(!open),
						style: CARD_HEADER,
						children: [
							react_jsx_runtime.jsxs("span", {
								style: { display: "flex", flexDirection: "column", flex: "1", gap: "4px", minWidth: 0 },
								children: [
									react_jsx_runtime.jsx("span", { style: CARD_NAME, children: t("title") }),
									react_jsx_runtime.jsx("span", { style: CARD_DESCRIPTION, children: t("description") })
								]
							}),
							react_jsx_runtime.jsx("span", {
								"aria-hidden": true,
								style: open
									? { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", flex: "none", transform: "rotate(180deg)", transition: "transform .16s" }
									: { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", flex: "none", transition: "transform .16s" },
								children: react_jsx_runtime.jsx("svg", {
									viewBox: "1 1 14 14",
									width: 14,
									height: 14,
									fill: "none",
									"aria-hidden": true,
									focusable: "false",
									style: { display: "block" },
									children: react_jsx_runtime.jsx("path", {
										d: "M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6",
										stroke: "currentColor",
										strokeWidth: 1,
										vectorEffect: "non-scaling-stroke"
									})
								})
							})
						]
					}),
					open
						? react_jsx_runtime.jsxs("div", {
							style: { borderTop: ".5px solid var(--dsw-alias-border-l2, #e4e8eb)", margin: "0 16px", paddingBottom: "8px" },
							children: [
								react_jsx_runtime.jsx("div", { style: { padding: "10px 0 6px" }, children: t("intro") }),
								react_jsx_runtime.jsx("div", { style: { display: "flex", flexDirection: "column" }, children: rows }),
								react_jsx_runtime.jsxs("div", {
									style: { display: "flex", gap: "8px", alignItems: "center", justifyContent: "flex-end", padding: "12px 0 4px" },
									children: [
										state.failed ? react_jsx_runtime.jsx("span", { style: { color: "var(--dsw-alias-label-error, #d13438)", flex: "1", fontSize: "12px" }, children: t("failed") }) : null,
										state.writable ? null : react_jsx_runtime.jsx("span", { style: { color: "var(--dsw-alias-label-tertiary, #9ea7ad)", flex: "1", fontSize: "12px" }, children: t("readOnly") }),
										react_jsx_runtime.jsx("button", {
											type: "button",
											disabled: !state.dirty || state.saving,
											onClick: props.discard,
											style: CARD_BUTTON,
											children: t("discard")
										}),
										react_jsx_runtime.jsx("button", {
											type: "button",
											disabled: !state.dirty || state.saving || !state.writable,
											onClick: props.save,
											style: CARD_BUTTON,
											children: state.saving ? t("saving") : t("save")
										}),
										react_jsx_runtime.jsx("button", {
											type: "button",
											disabled: state.saving || !state.writable,
											onClick: props.reset,
											style: CARD_BUTTON,
											children: t("reset")
										})
									]
								})
							]
						})
						: null
				]
			});
		}

		const inject = ["slots"];

		/**
		 * Register the badge into upstream's own seats. The slot owner hands each
		 * entry the row owner share as props; the row surfaces destructure
		 * `{ sessionId }` and deliberately ignore the cwd they may also be given.
		 */
		function apply(ctx) {
			if (typeof ctx.effect === "function") {
				ctx.effect(() => installHoverStyles(), "dsh-git-badge: hover styles");
			}
				// Register the badge's locale table at apply time. A host without a locale
				// service keeps the English fallback. The settings page registers its own
				// namespace below.
			if (typeof ctx.inject === "function") {
				try {
					ctx.inject(["locale"], (scopeCtx) => {
						scopeCtx.effect(() => {
							try {
								const dispose = scopeCtx.locale.register(BADGE_NS, UI_MESSAGES);
								translate = scopeCtx.locale.bind(BADGE_NS);
								return dispose;
							} catch (error) {
								console.error("[dsh-git-badge] UI locale unavailable:", error);
								return () => {};
							}
						}, "dsh-git-badge: ui locale");
					});
				} catch (error) {
					console.error("[dsh-git-badge] UI locale unavailable:", error);
				}
			}
			// The click-to-act path and the /gh picker share one sender. It sends the
			// invocation as a conversation message, so the agent keeps its approval flow.
			if (typeof ctx.inject === "function") {
				try {
					ctx.inject(["sessions"], (scope) => {
						const send = async (sessionId, args) => {
							const sessions = typeof scope.sessions === "function" ? scope.sessions() : scope.sessions;
							const binding = sessions?.binding?.(sessionId);
							const target = binding?.session;
							if (target?.prompt === void 0) {
								console.error("[dsh-git-badge] /gh: no prompt path (binding missing or session-less)", {
									sessionId,
									hasSessions: sessions !== void 0,
									hasBinding: binding !== void 0
								});
								return { ok: false, error: "no-prompt-path" };
							}
							try {
								const result = await target.prompt([{ type: "text", text: "/gh " + args }], "queue");
								if (result !== void 0 && result !== null && result.ok === false) {
									console.error("[dsh-git-badge] /gh submit refused:", result.error);
									return { ok: false, error: result.error };
								}
								return { ok: true };
							} catch (error) {
								console.error("[dsh-git-badge] /gh submit failed:", error);
								return { ok: false, error: String(error?.message ?? error) };
							}
						};
						scope.effect(() => {
							sendGhAction = send;
							return () => {
								if (sendGhAction === send) sendGhAction = void 0;
							};
						}, "dsh-git-badge: gh sender");
					});
				} catch (error) {
					console.error("[dsh-git-badge] gh sender unavailable:", error);
				}
			}
			// The /gh command contribution (the (+) commands menu): the state-aware
			// entry point to the gh skill. available() gates on the cached git
			// status; options() lists only the sub-actions the checkout justifies;
			// onSelect SENDS the skill invocation ("/gh push") as a conversation
			// message — the agent executes the skill under its own approval flow,
			// and the shell consumes the /gh token afterwards. This is the one
			// blessed route from a menu pick to a git action; it is a SEND, which
			// is why the destructive-step confirmation lives in the skill text.
			// Guarded: a host without commandUi loses the menu entry, never the
			// badges.
			if (typeof ctx.inject === "function") {
				ctx.inject(["commandUi"], (scope) => {
					try {
					scope.effect(() => scope.commandUi.register({
						name: "gh",
						// the contract calls description() as a FUNCTION at menu-build
						// time (candidates: contribution.description()) — a string throws
						// TypeError on every candidates pass and kills the whole menu,
						// (+) button included
						description: () => t("command.description"),
						available: (session) => {
							// called during the host's menu build — a throw here kills the
							// whole menu, so it degrades to "hidden" instead
							try {
								const query = targetQuery({ kind: "session", id: session?.sessionId }, { pr: true });
								if (query === void 0) return false;
								const data = GIT_CACHE.get(query)?.data;
								return data?.git === true || setupIssues(data).length > 0;
							} catch (error) {
								console.error("[dsh-git-badge] /gh available failed:", error);
								return false;
							}
						},
						ui: {
							options: async (session, signal) => {
								try {
									const sessionId = session?.sessionId;
									if (sessionId === void 0) return [];
									const query = targetQuery({ kind: "session", id: sessionId }, { pr: true });
									if (query === void 0) return [];
									// cache-first: the badge's own knowledge opens the picker
									// instantly; a cold session pays one status fetch.
									let info = GIT_CACHE.get(query)?.data;
									if (info === void 0 || info === null) {
										info = await fetch("/api/git-badge?" + query).then((r) => r.json());
									}
									const actions = ghSkillActions(info);
									return actions.map((action) => ({
										label: "/gh " + action.args,
										detail: actionWhy(action, info),
										args: action.args,
										...action.danger === true ? { confirmation: cleanGate() } : {}
									}));
								} catch (error) {
									console.error("[dsh-git-badge] /gh options failed:", error);
									return [];
								}
							},
							onSelect: async (option, session) => {
								// Send the invocation: the message lands in the transcript
								// and the agent executes the gh skill — the approval flow
								// for anything destructive is the agent's, per the skill
								// text. The prompt path is the conversation's own: the
								// sessions service binds a sessionId to { session } and
								// binding.session.prompt(content, "queue") is exactly what
								// the composer's send() calls.
								const sessionId = session?.sessionId;
								if (typeof sendGhAction !== "function") {
									console.error("[dsh-git-badge] /gh: no prompt path (sender unavailable)", { sessionId });
									return;
								}
								await sendGhAction(sessionId, option.args);
							}
						}
					}), "dsh-git-badge: /gh contribution");
					} catch (error) {
						// a failed registration must degrade to "no /gh entry", never to
						// a broken commands menu — the (+) button and the / menu are the
						// host's, and this callback runs inside their boot
						console.error("[dsh-git-badge] /gh contribution failed:", error);
					}
				});
			}

			// The settings page (Settings → Git Badge, and the bundle page under
			// Plugins): the order lives in the plugin's volatile Config field, and
			// this half edits it through the shared Config form. The page registers
			// only while the Host serves the `git-badge` entry. Guarded: a host
			// without configForms loses the page, never the badges.
			if (typeof ctx.inject === "function") {
				try {
					ctx.inject(["configForms", "slots", "locale"], (scopeCtx) => {
						const NS = "dsh-git-badge";
						scopeCtx.effect(() => scopeCtx.locale.register(NS, SETTINGS_MESSAGES), "dsh-git-badge: settings locale");
						const form = scopeCtx.configForms.get("git-badge");
						// draft === null means "mirror the stored order"; any reorder
						// stages a copy, and only a confirmed write clears it — a
						// rejected write leaves the draft for a retry rather than
						// pretending it saved.
						let draft = null;
						let saving = false;
						let failed = false;
						const subscribers = new Set();
						let snapshot = null;
						const storedOrder = () => {
							const view = form.getSnapshot();
							return Array.isArray(view?.value?.order) ? view.value.order : DEFAULT_ORDER;
						};
						const build = () => {
							const view = form.getSnapshot();
							const stored = storedOrder();
							const order = draft ?? stored;
							return {
								available: view?.status === "ready",
								writable: view?.writable === true,
								order,
								dirty: draft !== null && draft.join() !== stored.join(),
								saving,
								failed
							};
						};
						const publish = () => {
							snapshot = build();
							for (const listener of subscribers) listener();
						};
						scopeCtx.effect(() => {
							const off = form.subscribe(publish);
							return () => {
								if (typeof off === "function") off();
							};
						}, "dsh-git-badge: settings form");
						publish();
						const store = {
							getSnapshot: () => snapshot ?? build(),
							subscribe: (listener) => {
								subscribers.add(listener);
								return () => subscribers.delete(listener);
							}
						};
						const save = async () => {
							if (draft === null || saving) return;
							const wanted = [...draft];
							saving = true;
							failed = false;
							publish();
							let accepted = false;
							try {
								accepted = await form.mutate([{ op: "set", path: ["order"], value: wanted }]) === true;
							} catch (error) {
								console.error("[dsh-git-badge] order save failed:", error);
							}
							saving = false;
							if (accepted && storedOrder().join() === wanted.join()) draft = null;
							else failed = true;
							publish();
						};
						const t = scopeCtx.locale.bind(NS);
						scopeCtx.effect(() => scopeCtx.configForms.whileServed(["git-badge"], () =>
							scopeCtx.slots.inject("settings.section", () => scopeCtx.slots.register({
								name: "settings.section",
								id: "git-badge",
								order: 100,
								label: () => t("title"),
								locale: NS,
								inject: () => ({
									hooks: { gitBadgeOrderCard: store },
									move: (index, delta) => {
										draft = moveCategory(draft ?? [...storedOrder()], index, delta);
										failed = false;
										publish();
									},
									save: () => void save(),
									discard: () => {
										draft = null;
										failed = false;
										publish();
									},
									reset: () => {
										draft = [...DEFAULT_ORDER];
										failed = false;
										publish();
									}
								})
							}, GitBadgeOrderCard))
						), "dsh-git-badge: settings page");
					});
				} catch (error) {
					console.error("[dsh-git-badge] settings page unavailable:", error);
				}
			}

			// The row's token rides upstream's OWN `sidebar.session.row.trailing`
			// seat: the per-row icon strip after the time label. It stays mounted in
			// every non-blank state, so no status dot can hide the token, and CSS
			// hides the strip while the row is hovered. No patch and no declaration.
			ctx.slots.inject("sidebar.session.row.trailing", () => ctx.slots.register({
				name: "sidebar.session.row.trailing",
				id: "git-badge-row-token",
				locale: BADGE_NS,
				order: 100
			}, RowTokenGlyph));
			// The row is ALREADY a HoverCard anchor upstream, so a glyph that opened
			// its own tooltip would nest two cards. This renders the explanation
			// inside that card instead, through the hover seat upstream declares
			// itself (sidebar.session.row.hover) — no request of its own.
			ctx.slots.inject("sidebar.session.row.hover", () => ctx.slots.register({
				name: "sidebar.session.row.hover",
				id: "git-badge-row-detail",
				locale: BADGE_NS
			}, SessionGitDetail));
			// Input-row chip: upstream additive slot rendered in the input bar's
			// leading cluster, right after the access picker — the git state sits
			// with the controls that govern the conversation. Present on every
			// install. (Alternative surface if ever needed:
			// conversation.input.dock = the row below the input, shared with the
			// usage-stats entry.)
			ctx.slots.inject("conversation.input.left", () => ctx.slots.register({
				name: "conversation.input.left",
				id: "git-badge-chip",
				locale: BADGE_NS,
				inject: (sessionId) => ({ sessionId })
			}, ComposerGitChip));
			// No seam, no apply step: the trailing seat and the hover seat are both
			// upstream's own. Report the surfaces once, for diagnostics.
			console.info("[dsh-git-badge] surfaces: input chip = on; sidebar row token = on (upstream trailing seat).");
			console.info("[dsh-git-badge] hover controls = on (plugin-owned Tooltip and HoverCard).");
			console.info("[dsh-git-badge] next-step action = on (chip card and row card).");
		}

		exports.apply = apply;
		exports.inject = inject;
		// ---------- test-only exports ----------
		// Additive; the host reads apply/inject and ignores the rest. The suite
		// drives these to assert the REQUEST contract — which surface asks for the
		// expensive extras — without a browser, a fetch or a network.
		exports.__internals = { targetQuery, worktreeDetail, linkedWorktreesDetail, ghSkillActions, cleanGate, moveCategory, nextStepStatusKey, settingsMessages: SETTINGS_MESSAGES, Tooltip, HoverCard, isKeyboardFocus };
		return module.exports;
	}
});
